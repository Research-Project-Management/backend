import { createHash } from 'crypto';
import {
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  Inject,
} from '@nestjs/common';
import { plugins as citationJsPlugins } from '@citation-js/core';
import '@citation-js/plugin-csl';
import { RedisCacheService } from '@/core';
import {
  HttpClient,
  ExtractionProcessException,
  ExternalProviderException,
  LIBRARY_REDIS_KEYS,
  SingleFlightCoalescer,
  getArrayField,
  getErrorMessage,
  getRecordField,
  getStringField,
  isRecord,
  toStringArray,
} from '@/modules/library/core';
import { ExportsRepository } from '../repositories/exports.repository';
import {
  IEEE_CSL,
  NATURE_CSL,
  CHICAGO_CSL,
  MLA_CSL,
  VI_VN_LOCALE,
} from '@/modules/library/citation/domain/official-styles.lexicon';
import {
  BUILTIN_SPECIAL_STYLES,
  MAX_DYNAMIC_CSL_STYLES,
  normalizeEngineStyleId,
} from '@/modules/library/citation/domain/citation.domain';

import {
  CslStyleMetadata,
  parseCslCategory,
  POPULAR_STYLES,
  REMOTE_STYLE_SLUG_ALIASES,
} from '@/modules/library/citation/domain/csl-styles.lexicon';

export type { CslStyleMetadata };
export { POPULAR_STYLES, REMOTE_STYLE_SLUG_ALIASES };

@Injectable()
export class CslRepositoryService implements OnModuleInit {
  private readonly logger = new Logger(CslRepositoryService.name);
  private static readonly ZOTERO_STYLES_JSON_URL =
    'https://www.zotero.org/styles-files/styles.json';
  private static readonly ZOTERO_STYLE_XML_BASE =
    'https://www.zotero.org/styles/';
  private static readonly GITHUB_RAW_CSL_BASE =
    'https://raw.githubusercontent.com/citation-style-language/styles/master/';

  private static readonly REMOTE_INDEX_TTL_MS = 30 * 60 * 1000; // 30 minutes
  private static readonly MAX_CUSTOM_STYLES_PER_SCOPE = 100;

  /** In-memory cached index of 10,000+ CSL styles from Zotero/CSL repo */
  private remoteStylesIndex: CslStyleMetadata[] | null = null;
  private remoteStylesIndexExpiresAt = 0;
  private readonly singleFlight = new SingleFlightCoalescer();

  constructor(
    @Optional()
    @Inject(RedisCacheService)
    private readonly cache?: RedisCacheService,
    @Optional()
    private readonly httpClient?: HttpClient,
    @Optional()
    private readonly exportsRepo?: ExportsRepository,
  ) {}

  onModuleInit() {
    this.logger.log(
      `CSL Repository initialized with ${POPULAR_STYLES.length} popular academic styles (remote 10,000+ catalog lazy-loaded on demand).`,
    );
  }

  /**
   * Search across the 10,000+ CSL Style repository.
   * Matches against title, short title, journal name, and category.
   */
  public async searchStyles(
    query: string = '',
    limit: number = 30,
    spaceId?: string,
  ): Promise<CslStyleMetadata[]> {
    const q = query.trim().toLowerCase();

    // 1. Get custom user styles from cache if any
    const customStyles = await this.getCustomStyles(spaceId);

    // 2. If query is empty, return popular presets + any custom styles
    if (!q) {
      return [...customStyles, ...POPULAR_STYLES].slice(0, limit);
    }

    // 3. Search in popular list and custom styles first
    const localMatches = [...customStyles, ...POPULAR_STYLES].filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        (s.titleShort && s.titleShort.toLowerCase().includes(q)),
    );

    // Fast-path: If local popular matches satisfy the limit, return immediately without loading 10,000 remote styles
    if (localMatches.length >= limit) {
      return localMatches.slice(0, limit);
    }

    // 4. Search in the 10,000+ remote styles catalog
    const catalog = await this.getStylesCatalog();
    const remoteMatches: CslStyleMetadata[] = [];

    const seenIds = new Set<string>();
    for (const s of localMatches) {
      seenIds.add(s.id.toLowerCase());
      if (s.name) seenIds.add(s.name.toLowerCase());
    }

    for (const item of catalog) {
      const lowerId = item.id.toLowerCase();
      const lowerName = item.name?.toLowerCase() || lowerId;
      if (seenIds.has(lowerId) || seenIds.has(lowerName)) continue;

      const titleMatch = item.title.toLowerCase().includes(q);
      const idMatch = lowerId.includes(q);
      const shortMatch = item.titleShort?.toLowerCase().includes(q);

      if (titleMatch || idMatch || shortMatch) {
        remoteMatches.push(item);
        seenIds.add(lowerId);
        seenIds.add(lowerName);
        if (localMatches.length + remoteMatches.length >= limit * 2) {
          break;
        }
      }
    }

    // Rank exact/prefix matches first
    const all = [...localMatches, ...remoteMatches];
    all.sort((a, b) => {
      const aStarts =
        a.title.toLowerCase().startsWith(q) || a.id.toLowerCase().startsWith(q);
      const bStarts =
        b.title.toLowerCase().startsWith(q) || b.id.toLowerCase().startsWith(q);
      if (aStarts && !bStarts) return -1;
      if (!aStarts && bStarts) return 1;
      return a.title.localeCompare(b.title);
    });

    return all.slice(0, limit);
  }

  /**
   * Fetches official CSL XML stylesheet content for the given styleId.
   * Checks:
   * 1. In-process official static data (IEEE, Nature, Chicago, MLA)
   * 2. Redis/Memory Cache
   * 3. Zotero Style Repository API (https://www.zotero.org/styles/:styleId)
   * 4. GitHub CSL Repository Raw Fallback
   */
  public async fetchCslXml(
    styleId: string,
    spaceId?: string,
    depth: number = 0,
  ): Promise<string | null> {
    if (depth > 2) return null;
    const rawNormalized = styleId.trim().toLowerCase();
    const normalized =
      REMOTE_STYLE_SLUG_ALIASES[rawNormalized] ?? rawNormalized;
    if (!/^[a-z0-9][a-z0-9._-]{0,100}$/.test(normalized)) {
      return null;
    }
    const cacheKey = LIBRARY_REDIS_KEYS.cslStyleXml(normalized);

    // 1. Built-in bundled high-performance styles
    if (normalized === 'ieee') return IEEE_CSL;
    if (normalized === 'nature') return NATURE_CSL;
    if (normalized === 'chicago' || normalized === 'chicago-author-date')
      return CHICAGO_CSL;
    if (
      normalized === 'mla' ||
      normalized === 'mla-9th' ||
      normalized === 'modern-language-association'
    )
      return MLA_CSL;

    // 2. Cache & DB lookup (scoped custom style lookup first, then global official cache)
    const scopeKey = spaceId?.trim() || 'global';
    if (this.cache) {
      const scopedKey = LIBRARY_REDIS_KEYS.cslStyleXml(normalized, scopeKey);
      const legacyKey = !spaceId
        ? LIBRARY_REDIS_KEYS.cslStyleXml(normalized, 'custom')
        : null;
      const [scoped, legacyCustom, cached] = await Promise.all([
        this.cache.get<string>(scopedKey),
        legacyKey
          ? this.cache.get<string>(legacyKey)
          : Promise.resolve(undefined),
        scopedKey !== cacheKey
          ? this.cache.get<string>(cacheKey)
          : Promise.resolve(undefined),
      ]);
      for (const candidate of [scoped, legacyCustom, cached]) {
        if (
          candidate &&
          typeof candidate === 'string' &&
          candidate.includes('<style')
        ) {
          return candidate;
        }
      }
    }

    if (this.exportsRepo) {
      let dbRow: Awaited<
        ReturnType<ExportsRepository['findCustomStyle']>
      > | null = null;
      try {
        dbRow =
          (await this.exportsRepo.findCustomStyle(scopeKey, normalized)) ??
          (!scopeKey.startsWith('proj:') && scopeKey !== 'global'
            ? await this.exportsRepo.findCustomStyle(
                `proj:${scopeKey}`,
                normalized,
              )
            : null);
      } catch (_err) {
        // Non-fatal fallback
      }
      if (dbRow?.xmlContent && dbRow.xmlContent.includes('<style')) {
        if (this.cache) {
          await this.cache.set(
            LIBRARY_REDIS_KEYS.cslStyleXml(normalized, scopeKey),
            dbRow.xmlContent,
            86400 * 365,
          );
        }
        return dbRow.xmlContent;
      }
    }

    const resolveOrValidateFetchedXml = async (
      xml: string,
    ): Promise<string | null> => {
      if (this.isValidCslXml(xml)) {
        if (this.cache) await this.cache.set(cacheKey, xml, 86400 * 30);
        return xml;
      }
      const parentSlug = this.extractDependentParentSlug(xml);
      if (parentSlug && parentSlug !== normalized) {
        // Resolve public parent styles in global scope so private custom styles never overwrite global Redis cache.
        const parentXml = await this.fetchCslXml(
          parentSlug,
          undefined,
          depth + 1,
        );
        if (parentXml && this.isValidCslXml(parentXml)) {
          if (this.cache) await this.cache.set(cacheKey, parentXml, 86400 * 30);
          return parentXml;
        }
      }
      return null;
    };

    return this.singleFlight.execute(
      `xml:${scopeKey}:${normalized}:${depth}`,
      async () => {
        // 3. Remote Fetch from Zotero Style Repository
        try {
          const zoteroUrl = `${CslRepositoryService.ZOTERO_STYLE_XML_BASE}${encodeURIComponent(normalized)}`;
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 6000);
          const headers = {
            Accept:
              'application/vnd.citationstyles.style+xml, application/xml, text/xml',
          };
          const res = this.httpClient
            ? (
                await this.httpClient.request(zoteroUrl, {
                  headers,
                  signal: controller.signal,
                  timeoutMs: 6000,
                })
              ).response
            : await fetch(zoteroUrl, { headers, signal: controller.signal });
          clearTimeout(timeout);
          if (res.ok) {
            const resolved = await resolveOrValidateFetchedXml(
              await res.text(),
            );
            if (resolved) return resolved;
          } else {
            await res.body?.cancel().catch(() => {});
          }
        } catch (err: unknown) {
          this.logger.debug(
            `Zotero style fetch for "${normalized}" failed: ${err instanceof Error ? err.message : String(err)}. Trying GitHub raw...`,
          );
        }

        // 4. Remote Fetch Fallback from GitHub CSL Repository
        try {
          const githubUrl = `${CslRepositoryService.GITHUB_RAW_CSL_BASE}${encodeURIComponent(normalized)}.csl`;
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 6000);
          const res = this.httpClient
            ? (
                await this.httpClient.request(githubUrl, {
                  signal: controller.signal,
                  timeoutMs: 6000,
                })
              ).response
            : await fetch(githubUrl, { signal: controller.signal });
          clearTimeout(timeout);
          if (res.ok) {
            const resolved = await resolveOrValidateFetchedXml(
              await res.text(),
            );
            if (resolved) return resolved;
          } else {
            await res.body?.cancel().catch(() => {});
          }
        } catch (err: unknown) {
          this.logger.warn(
            `GitHub CSL fetch for "${normalized}" failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        return null;
      },
    );
  }

  /**
   * Registers a custom CSL XML stylesheet uploaded by user.
   */
  public async registerCustomStyle(
    cslXml: string,
    customTitle?: string,
    spaceId?: string,
    actorUserId?: string,
  ): Promise<CslStyleMetadata> {
    if (!cslXml || typeof cslXml !== 'string' || cslXml.length > 512 * 1024) {
      throw new ExtractionProcessException(
        'Invalid CSL XML content: must be a non-empty string under 512KB',
        { cslXmlLength: typeof cslXml === 'string' ? cslXml.length : 0 },
      );
    }
    if (!this.isValidCslXml(cslXml)) {
      throw new ExtractionProcessException(
        'Invalid CSL XML content: must contain valid <style> definition with required <title>, <id>, and <citation> or <bibliography> elements',
      );
    }

    const titleMatch = cslXml.match(/<title>([^<]+)<\/title>/i);
    const idMatch = cslXml.match(/<id>([^<]+)<\/id>/i);
    const rawTitle =
      customTitle || titleMatch?.[1]?.trim() || 'Custom CSL Style';
    const title =
      rawTitle
        .replace(/<[^>]*>/g, '')
        .replace(/[<>]/g, '')
        .trim()
        .slice(0, 200) || 'Custom CSL Style';
    const rawId = idMatch?.[1]?.trim() || `custom-${Date.now()}`;
    const slug = rawId
      .replace(/^https?:\/\/www\.zotero\.org\/styles\//i, '')
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .toLowerCase();

    const RESERVED_OFFICIAL_STYLES = new Set([
      'ieee',
      'nature',
      'science',
      'chicago',
      'chicago-author-date',
      'mla',
      'mla-9th',
      'apa',
      'apa-7th',
      'vancouver',
      'harvard',
      'harvard1',
      'harvard-cite-them-right',
      'bibtex',
      'ris',
      'cell',
      'the-lancet',
      'plos',
      'plos-one',
      'pnas',
      'frontiers',
      'springer',
      'elsevier',
      'tcvn',
      'tcvn-author-date',
      'tcvn-numeric',
      'bo-giao-duc',
      'vietnam',
      'auto',
      'auto-numeric',
    ]);
    const normalizedEngineId = normalizeEngineStyleId(slug);
    if (
      RESERVED_OFFICIAL_STYLES.has(slug) ||
      RESERVED_OFFICIAL_STYLES.has(normalizedEngineId)
    ) {
      throw new ExtractionProcessException(
        `Cannot overwrite official built-in or standard CSL style ID: '${slug}'`,
      );
    }

    const formatMatch = cslXml.match(/citation-format="([^"]+)"/i);
    const category = parseCslCategory(formatMatch?.[1]);
    const meta: CslStyleMetadata = {
      id: slug,
      name: slug,
      title,
      category,
      isCustom: true,
      updated: new Date().toISOString(),
    };
    const resolvedSpaceId = spaceId?.trim() || undefined;
    const scopeKey = resolvedSpaceId || 'global';
    const sha256 = createHash('sha256').update(cslXml).digest('hex');

    if (this.exportsRepo) {
      await this.exportsRepo.upsertCustomStyle({
        spaceId: resolvedSpaceId,
        scopeKey,
        slug,
        title,
        xmlContent: cslXml,
        sha256,
        userId: actorUserId,
        projectId: scopeKey.startsWith('proj:') ? scopeKey.slice(5) : undefined,
      });
    }

    if (this.cache) {
      const xmlKey = LIBRARY_REDIS_KEYS.cslStyleXml(slug, scopeKey);
      const listKey = LIBRARY_REDIS_KEYS.cslCustomStylesList(scopeKey);
      const [, existing] = await Promise.all([
        this.cache.set(xmlKey, cslXml, 86400 * 365),
        this.getCustomStyles(scopeKey),
      ]);
      const updated = [meta, ...existing.filter((s) => s.id !== slug)].slice(
        0,
        CslRepositoryService.MAX_CUSTOM_STYLES_PER_SCOPE,
      );
      await this.cache.set(listKey, updated, 86400 * 365);
    }

    return meta;
  }

  /**
   * Retrieves user-defined custom styles.
   */
  public async getCustomStyles(spaceId?: string): Promise<CslStyleMetadata[]> {
    const scopeKey = spaceId?.trim() || 'global';
    if (this.cache) {
      let styles: CslStyleMetadata[] | null | undefined;
      try {
        styles = await this.cache.get<CslStyleMetadata[]>(
          LIBRARY_REDIS_KEYS.cslCustomStylesList(scopeKey),
        );
      } catch (_err) {
        // Fallback to DB
      }
      if (Array.isArray(styles) && styles.length > 0) {
        return styles.slice(
          0,
          CslRepositoryService.MAX_CUSTOM_STYLES_PER_SCOPE,
        );
      }
    }
    if (this.exportsRepo) {
      try {
        const rows = await this.exportsRepo.findCustomStylesByScope(
          scopeKey,
          CslRepositoryService.MAX_CUSTOM_STYLES_PER_SCOPE,
        );
        const mapped: CslStyleMetadata[] = rows.map((r) => {
          const formatMatch =
            typeof r.xmlContent === 'string'
              ? r.xmlContent.match(/citation-format="([^"]+)"/i)
              : null;
          return {
            id: r.slug,
            name: r.slug,
            title: r.title,
            category: parseCslCategory(formatMatch?.[1]),
            isCustom: true,
            updated: r.updatedAt.toISOString(),
          };
        });
        if (mapped.length > 0 && this.cache) {
          await this.cache.set(
            LIBRARY_REDIS_KEYS.cslCustomStylesList(scopeKey),
            mapped,
            86400 * 365,
          );
        }
        return mapped;
      } catch {
        return [];
      }
    }
    return [];
  }

  /**
   * Loads the 10,000+ CSL Styles index (cached in memory & Redis).
   */
  private async getStylesCatalog(): Promise<CslStyleMetadata[]> {
    const now = Date.now();
    if (
      this.remoteStylesIndex &&
      this.remoteStylesIndex.length > 0 &&
      now < this.remoteStylesIndexExpiresAt
    ) {
      return this.remoteStylesIndex;
    }

    // Check Redis
    if (this.cache) {
      const cached = await this.cache.get<CslStyleMetadata[]>(
        LIBRARY_REDIS_KEYS.cslStylesCatalogIndex(),
      );
      if (Array.isArray(cached) && cached.length > 1000) {
        this.remoteStylesIndex = cached;
        this.remoteStylesIndexExpiresAt =
          now + CslRepositoryService.REMOTE_INDEX_TTL_MS;
        return cached;
      }
    }

    // Trigger on-demand refresh coalesced via SingleFlight so concurrent callers await the same load
    try {
      await this.refreshStylesCatalog();
      if (this.remoteStylesIndex && this.remoteStylesIndex.length > 0) {
        return this.remoteStylesIndex;
      }
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e);
      this.logger.debug(`On-demand CSL refresh error: ${errMsg}`);
    }

    return [...POPULAR_STYLES];
  }

  /**
   * Refreshes the styles.json catalog from Zotero repository.
   */
  public async refreshStylesCatalog(): Promise<number> {
    return this.singleFlight.execute('catalog:styles.json', async () => {
      try {
        this.logger.log(
          'Fetching official CSL 10,000+ styles index from Zotero...',
        );
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);

        const res = this.httpClient
          ? (
              await this.httpClient.request(
                CslRepositoryService.ZOTERO_STYLES_JSON_URL,
                { signal: controller.signal, timeoutMs: 12000 },
              )
            ).response
          : await fetch(CslRepositoryService.ZOTERO_STYLES_JSON_URL, {
              signal: controller.signal,
            });
        clearTimeout(timeout);

        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          throw new ExternalProviderException(
            `Zotero styles.json responded with HTTP ${res.status}`,
            {
              url: CslRepositoryService.ZOTERO_STYLES_JSON_URL,
              status: res.status,
            },
          );
        }

        const rawList: unknown = await res.json();

        if (!Array.isArray(rawList) || rawList.length === 0) {
          throw new ExternalProviderException('Received empty styles list', {
            url: CslRepositoryService.ZOTERO_STYLES_JSON_URL,
          });
        }

        const parsed: CslStyleMetadata[] = rawList
          .filter((item): item is Record<string, unknown> => isRecord(item))
          .map((item) => {
            const categories = getRecordField(item, 'categories');
            const validCategory = parseCslCategory(
              getStringField(categories, 'format'),
            );
            const rawFields = getArrayField(categories, 'fields');
            const name = getStringField(item, 'name') ?? '';

            return {
              id: name,
              name,
              title: getStringField(item, 'title') ?? name,
              titleShort: getStringField(item, 'titleShort'),
              category: validCategory,
              fields: rawFields ? toStringArray(rawFields) : undefined,
              updated: getStringField(item, 'updated'),
            };
          });

        this.remoteStylesIndex = parsed;
        this.remoteStylesIndexExpiresAt =
          Date.now() + CslRepositoryService.REMOTE_INDEX_TTL_MS;
        this.logger.log(
          `Successfully indexed ${parsed.length} official CSL styles from repository.`,
        );

        if (this.cache) {
          // Cache index for 7 days
          await this.cache.set(
            LIBRARY_REDIS_KEYS.cslStylesCatalogIndex(),
            parsed,
            86400 * 7,
          );
        }

        return parsed.length;
      } catch (err: unknown) {
        const errMsg = getErrorMessage(err, 'Unknown error');
        this.logger.warn(
          `Could not refresh remote CSL catalog: ${errMsg}. Using offline fallback.`,
        );
        return POPULAR_STYLES.length;
      }
    });
  }

  private extractDependentParentSlug(xml?: string): string | null {
    if (!xml || typeof xml !== 'string') return null;
    const linkTags = xml.match(/<link\b[^>]*>/gi);
    if (!linkTags) return null;
    for (const tag of linkTags) {
      if (!/\brel\s*=\s*["']independent-parent["']/i.test(tag)) continue;
      const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
      const href = hrefMatch?.[1]?.trim();
      if (!href) continue;
      const slug = href
        .replace(/^https?:\/\/(?:www\.)?zotero\.org\/styles\//i, '')
        .replace(/\.csl$/i, '')
        .trim()
        .toLowerCase();
      if (/^[a-z0-9][a-z0-9._-]{0,100}$/.test(slug)) {
        return slug;
      }
    }
    return null;
  }

  public isValidCslXml(xml?: string): boolean {
    if (!xml || typeof xml !== 'string') return false;
    if (xml.length > 512 * 1024) return false;
    const trimmed = xml.trim();
    if (!trimmed || trimmed.length > 512 * 1024) return false;
    if (/<!(?:doctype|entity)\b|<script\b/i.test(trimmed)) return false;
    const lower = trimmed.toLowerCase();
    return (
      (lower.startsWith('<?xml') || lower.startsWith('<style')) &&
      lower.includes('<style') &&
      lower.includes('</style>') &&
      (lower.includes('<info') ||
        (lower.includes('<title') &&
          lower.includes('</title>') &&
          lower.includes('<id') &&
          lower.includes('</id>'))) &&
      lower.includes('<title') &&
      lower.includes('</title>') &&
      lower.includes('<id') &&
      lower.includes('</id>') &&
      ((lower.includes('<citation') && lower.includes('</citation>')) ||
        (lower.includes('<bibliography') && lower.includes('</bibliography>')))
    );
  }
}

interface CitationJsTemplateStore {
  has(id: string): boolean;
  add(id: string, xml: string): void;
  get?(id: string): string | undefined;
  remove?(id: string): void;
  delete?(id: string): boolean;
  data?: Record<string, string>;
}

interface CitationJsPluginConfig {
  format?: { useIdAsLabel?: boolean };
  templates?: CitationJsTemplateStore;
  locales?: CitationJsTemplateStore;
}

function parseTemplateStore(raw: unknown): CitationJsTemplateStore | undefined {
  if (!isRecord(raw)) return undefined;
  const rawHas = raw.has;
  const rawAdd = raw.add;
  if (typeof rawHas !== 'function' || typeof rawAdd !== 'function') {
    return undefined;
  }
  const rawGet = raw.get;
  const rawRemove = raw.remove;
  const rawDelete = raw.delete;
  const dataObj = isRecord(raw.data)
    ? Object.fromEntries(
        Object.entries(raw.data).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    : undefined;
  return {
    has: (id: string): boolean => Boolean(Reflect.apply(rawHas, raw, [id])),
    add: (id: string, xml: string): void => {
      Reflect.apply(rawAdd, raw, [id, xml]);
    },
    get:
      typeof rawGet === 'function'
        ? (id: string): string | undefined => {
            const val: unknown = Reflect.apply(rawGet, raw, [id]);
            return typeof val === 'string' ? val : undefined;
          }
        : undefined,
    remove:
      typeof rawRemove === 'function'
        ? (id: string): void => {
            Reflect.apply(rawRemove, raw, [id]);
          }
        : undefined,
    delete:
      typeof rawDelete === 'function'
        ? (id: string): boolean => Boolean(Reflect.apply(rawDelete, raw, [id]))
        : undefined,
    data: dataObj,
  };
}

function getPluginConfig(name: string): CitationJsPluginConfig | undefined {
  const raw: unknown = citationJsPlugins.config.get(name);
  if (!isRecord(raw)) return undefined;
  const formatObj = isRecord(raw.format) ? raw.format : undefined;
  return {
    format: formatObj,
    templates: parseTemplateStore(raw.templates),
    locales: parseTemplateStore(raw.locales),
  };
}

@Injectable()
export class CslLocaleLoaderService {
  private readonly logger = new Logger(CslLocaleLoaderService.name);
  private templatesInitialized = false;
  private readonly staticTemplateIds = new Set<string>([
    'apa',
    'vancouver',
    'harvard1',
    'ieee',
    'nature',
    'chicago',
    'chicago-author-date',
    'mla',
    'mla-9th',
    'tcvn',
    'tcvn-author-date',
    'tcvn-numeric',
  ]);
  private readonly dynamicTemplateIds = new Set<string>();
  private readonly templateDigestMap = new Map<string, string>();

  constructor(
    @Optional()
    @Inject(CslRepositoryService)
    private readonly cslRepo?: CslRepositoryService,
  ) {}

  public getTemplateDigest(scopedStyleId: string): string {
    return this.templateDigestMap.get(scopedStyleId) || '';
  }

  private evictTemplateFromStore(
    templates: CitationJsTemplateStore,
    id: string,
  ): void {
    if (typeof templates.remove === 'function') {
      templates.remove(id);
    } else if (typeof templates.delete === 'function') {
      templates.delete(id);
    } else if (templates.data && typeof templates.data === 'object') {
      delete templates.data[id];
    }
  }

  public initTemplates(): void {
    if (this.templatesInitialized) return;
    try {
      const bibtexConfig = getPluginConfig('@bibtex');
      if (bibtexConfig?.format) bibtexConfig.format.useIdAsLabel = true;
      const csl = getPluginConfig('@csl');
      if (csl?.templates) {
        const templateBindings: ReadonlyArray<[string, string]> = [
          ['ieee', IEEE_CSL],
          ['nature', NATURE_CSL],
          ['chicago', CHICAGO_CSL],
          ['chicago-author-date', CHICAGO_CSL],
          ['mla', MLA_CSL],
          ['mla-9th', MLA_CSL],
        ];
        for (const [id, xml] of templateBindings) {
          this.staticTemplateIds.add(id);
          if (!csl.templates.has(id)) csl.templates.add(id, xml);
        }
      }
      if (csl?.locales) {
        for (const loc of ['vi-VN', 'vi']) {
          if (!csl.locales.has(loc)) csl.locales.add(loc, VI_VN_LOCALE);
        }
      }
      this.templatesInitialized = true;
    } catch (err: unknown) {
      const errMsg = getErrorMessage(err, 'Unknown error');
      this.logger.error(`Failed to register CSL templates: ${errMsg}`);
    }
  }

  public getScopedStyleId(styleId: string, spaceId?: string): string {
    const normalized = this.normalizeStyle(styleId);
    if (
      this.staticTemplateIds.has(normalized) ||
      BUILTIN_SPECIAL_STYLES.has(normalized)
    ) {
      return normalized;
    }
    const scopeKey = spaceId?.trim() || 'global';
    return `${scopeKey}::${normalized}`;
  }

  public getEffectiveTemplateId(styleId: string, spaceId?: string): string {
    this.initTemplates();
    const normalized = this.normalizeStyle(styleId);
    if (
      this.staticTemplateIds.has(normalized) ||
      BUILTIN_SPECIAL_STYLES.has(normalized)
    ) {
      return normalized;
    }
    const scopedId = this.getScopedStyleId(normalized, spaceId);
    const digest = this.templateDigestMap.get(scopedId);
    return digest ? `${scopedId}@${digest}` : scopedId;
  }

  public isStyleSupported(styleId: string, spaceId?: string): boolean {
    if (!styleId) return false;
    this.initTemplates();
    const normalized = this.normalizeStyle(styleId);
    if (BUILTIN_SPECIAL_STYLES.has(normalized)) return true;
    const scopedId = this.getScopedStyleId(normalized, spaceId);
    try {
      const csl = getPluginConfig('@csl');
      return Boolean(csl?.templates?.has(scopedId));
    } catch {
      return false;
    }
  }

  public async ensureTemplate(
    styleId: string,
    spaceId?: string,
    rawXml?: string,
  ): Promise<boolean> {
    this.initTemplates();
    const normalized = this.normalizeStyle(styleId);
    if (
      BUILTIN_SPECIAL_STYLES.has(normalized) ||
      this.staticTemplateIds.has(normalized)
    )
      return true;
    const scopedId = this.getScopedStyleId(normalized, spaceId);
    try {
      const csl = getPluginConfig('@csl');
      const xml =
        rawXml ||
        (this.cslRepo
          ? await this.cslRepo.fetchCslXml(normalized, spaceId)
          : null);
      if (!xml) {
        if (csl?.templates?.has(scopedId)) {
          this.dynamicTemplateIds.delete(scopedId);
          this.dynamicTemplateIds.add(scopedId);
          return true;
        }
        return false;
      }
      if (csl?.templates) {
        const digest = createHash('sha256')
          .update(xml)
          .digest('hex')
          .slice(0, 12);
        const versionedId = `${scopedId}@${digest}`;
        if (
          this.templateDigestMap.get(scopedId) === digest &&
          csl.templates.has(versionedId)
        ) {
          this.dynamicTemplateIds.delete(scopedId);
          this.dynamicTemplateIds.add(scopedId);
          return true;
        }
        const prevDigest = this.templateDigestMap.get(scopedId);
        if (prevDigest && prevDigest !== digest) {
          this.evictTemplateFromStore(
            csl.templates,
            `${scopedId}@${prevDigest}`,
          );
        }
        if (
          !this.dynamicTemplateIds.has(scopedId) &&
          this.dynamicTemplateIds.size >= MAX_DYNAMIC_CSL_STYLES
        ) {
          const oldestId = this.dynamicTemplateIds.values().next().value;
          if (oldestId) {
            const oldestDigest = this.templateDigestMap.get(oldestId);
            this.dynamicTemplateIds.delete(oldestId);
            this.templateDigestMap.delete(oldestId);
            this.evictTemplateFromStore(csl.templates, oldestId);
            if (oldestDigest) {
              this.evictTemplateFromStore(
                csl.templates,
                `${oldestId}@${oldestDigest}`,
              );
            }
          }
        }
        this.evictTemplateFromStore(csl.templates, scopedId);
        csl.templates.add(scopedId, xml);
        csl.templates.add(versionedId, xml);
        this.dynamicTemplateIds.delete(scopedId);
        this.dynamicTemplateIds.add(scopedId);
        this.templateDigestMap.set(scopedId, digest);
        this.logger.log(
          `Dynamically registered on-demand scoped CSL template: "${versionedId}"`,
        );
        return true;
      }
    } catch (err: unknown) {
      const errMsg = getErrorMessage(err, 'Unknown error');
      this.logger.warn(
        `Could not dynamically load CSL template for "${scopedId}": ${errMsg}`,
      );
    }
    return false;
  }

  public normalizeStyle(styleId: string): string {
    return normalizeEngineStyleId(styleId);
  }

  public getStyleDefaultLocale(styleId: string, spaceId?: string): string {
    this.initTemplates();
    const scopedId = this.getScopedStyleId(styleId, spaceId);
    const effectiveId = this.getEffectiveTemplateId(styleId, spaceId);
    let csl: ReturnType<typeof getPluginConfig> | undefined;
    try {
      csl = getPluginConfig('@csl');
    } catch (_err) {
      // Fallback to en-US
    }
    const xml =
      typeof csl?.templates?.get === 'function'
        ? (csl.templates.get(effectiveId) ?? csl.templates.get(scopedId))
        : (csl?.templates?.data?.[effectiveId] ??
          csl?.templates?.data?.[scopedId]);
    if (typeof xml === 'string') {
      const match = xml.match(/\bdefault-locale\s*=\s*["']([^"']+)["']/i);
      if (match?.[1]?.trim()) return match[1].trim();
    }
    return 'en-US';
  }
}
