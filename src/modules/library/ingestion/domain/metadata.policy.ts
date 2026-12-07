import { BaseDomainException } from '@/modules/library/core/errors/domain.exception';
import { isIpLiteral } from '@/modules/library/core/domain/regex.domain';
import {
  ProviderName,
  QueryType,
  CreatorInput,
} from '@/modules/library/ingestion/types/metadata.types';
import {
  SsrfGuardService,
  isInstitutionName,
  splitAuthorString,
  parseCreatorString,
  cleanBibliographicText,
} from '@/modules/library/core';
import {
  resolveCanonicalCreatorRole,
  getPrimaryCreatorRoleForType,
} from '@/modules/library/core/domain/field-harmonizer.domain';

export class SsrfBlockedDomainException extends BaseDomainException {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedDomainException';
  }
}

export const METADATA_POLICY_VERSION = 3;

interface RoutingOptions {
  includeCitations?: boolean;
  includeReferences?: boolean;
  aggressive?: boolean;
}

interface RoutingTiers {
  authoritative: ProviderName[];
  enrichment: ProviderName[];
  fallback: ProviderName[];
}

const ssrfGuardInstance = new SsrfGuardService();

export const MetadataRoutingPolicy = {
  PARALLEL_LIMIT: 2,

  getTiers(queryType: QueryType, options?: RoutingOptions): RoutingTiers {
    const wantsGraph = Boolean(
      options?.includeCitations ||
      options?.includeReferences ||
      options?.aggressive,
    );

    switch (queryType) {
      case 'DOI':
        return {
          authoritative: ['CrossRef'],
          enrichment: wantsGraph ? ['OpenAlex', 'SemanticScholar'] : [],
          fallback: ['OpenAlex', 'DBLP'],
        };

      case 'ARXIV':
        return {
          authoritative: ['arXiv'],
          enrichment: wantsGraph ? ['OpenAlex', 'SemanticScholar'] : [],
          fallback: ['CrossRef', 'OpenAlex'],
        };

      case 'PMID':
        return {
          authoritative: ['PubMed'],
          enrichment: wantsGraph ? ['OpenAlex', 'SemanticScholar'] : [],
          fallback: ['OpenAlex'],
        };

      case 'ISBN':
        return {
          authoritative: ['OpenLibrary'],
          enrichment: [],
          fallback: ['OpenAlex'],
        };

      case 'URL':
        return {
          authoritative: ['CrossRef'],
          enrichment: [],
          fallback: ['OpenAlex'],
        };

      case 'TITLE':
      default:
        return {
          authoritative: ['CrossRef'],
          enrichment: wantsGraph ? ['OpenAlex', 'SemanticScholar'] : [],
          fallback: ['OpenAlex', 'DBLP'],
        };
    }
  },

  async assertSafeUrl(
    rawUrl: string,
    ssrfGuard?: SsrfGuardService,
  ): Promise<void> {
    const guard = ssrfGuard ?? ssrfGuardInstance;
    try {
      await guard.assertSafeUrl(rawUrl);
    } catch (err: unknown) {
      throw new SsrfBlockedDomainException(
        err instanceof Error
          ? err.message
          : 'SSRF Protection: Destination blocked by security policy',
      );
    }
  },

  validateUrl(rawUrl: string, ssrfGuard?: SsrfGuardService): void {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new SsrfBlockedDomainException(
        `SSRF Protection: Malformed or invalid URL "${rawUrl}"`,
      );
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new SsrfBlockedDomainException(
        `SSRF Protection: Blocked unsupported protocol "${parsed.protocol}" in URL: ${rawUrl}`,
      );
    }

    if (parsed.username || parsed.password) {
      throw new SsrfBlockedDomainException(
        'SSRF Protection: URLs containing credentials are not permitted.',
      );
    }

    const hostname = parsed.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
    if (
      !hostname ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.cluster.local') ||
      hostname === 'metadata.google.internal'
    ) {
      throw new SsrfBlockedDomainException(
        `SSRF Protection: Blocked request to restricted host "${hostname}"`,
      );
    }

    if (/^(0x[0-9a-f]+|\d+)$/i.test(hostname)) {
      throw new SsrfBlockedDomainException(
        `SSRF Protection: Blocked numeric/hexadecimal IP notation "${hostname}"`,
      );
    }

    const guard = ssrfGuard ?? ssrfGuardInstance;
    if (isIpLiteral(hostname) && guard.isPrivateOrReservedIp(hostname)) {
      throw new SsrfBlockedDomainException(
        `SSRF Protection: Blocked request to restricted IP "${hostname}"`,
      );
    }
  },
};

// ============================================================================
// Creator Normalization Policy
// ============================================================================

function cleanCreatorString(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string') return cleanBibliographicText(val);
  if (
    typeof val === 'number' ||
    typeof val === 'boolean' ||
    typeof val === 'bigint'
  ) {
    return String(val).trim();
  }
  return undefined;
}

export function normalizeCreators(
  creatorsInput?: readonly unknown[],
  authorsInput?: readonly unknown[],
  editorsInput?: readonly unknown[],
  itemType?: string,
): CreatorInput[] {
  const list: CreatorInput[] = [];
  const toCreatorInput = (raw: unknown): CreatorInput | null => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: CreatorInput = {};
    if ('creatorType' in raw && typeof raw.creatorType === 'string') {
      out.creatorType = raw.creatorType;
    }
    if ('firstName' in raw && typeof raw.firstName === 'string') {
      out.firstName = raw.firstName;
    }
    if ('lastName' in raw && typeof raw.lastName === 'string') {
      out.lastName = raw.lastName;
    }
    if ('fullName' in raw && typeof raw.fullName === 'string') {
      out.fullName = raw.fullName;
    }
    if ('name' in raw && typeof raw.name === 'string') {
      out.name = raw.name;
    }
    if ('shortName' in raw && typeof raw.shortName === 'string') {
      out.shortName = raw.shortName;
    }
    if ('fieldMode' in raw && typeof raw.fieldMode === 'number') {
      out.fieldMode = raw.fieldMode;
    }
    return out;
  };

  const append = (creator: CreatorInput) => {
    const creatorType = resolveCanonicalCreatorRole(creator.creatorType, {
      itemType,
    });
    let firstName = (creator.firstName || '').trim();
    let lastName = (creator.lastName || '').trim();
    let fullName = (creator.fullName || creator.name || '').trim();
    let fieldMode: number | undefined = creator.fieldMode;
    const shortName = cleanCreatorString(creator.shortName);

    if (fieldMode === 1) {
      const single = cleanCreatorString(lastName || fullName || firstName);
      if (!single) return;
      list.push({
        creatorType,
        name: single,
        fullName: single,
        lastName: single,
        fieldMode: 1,
        ...(shortName ? { shortName } : {}),
      });
      return;
    }

    const looksLikeOrg =
      !firstName && !!fullName && isInstitutionName(fullName);

    if (
      fullName &&
      !looksLikeOrg &&
      !firstName &&
      !lastName &&
      (fullName.includes(';') || /\s+(?:and|&)\s+/i.test(fullName))
    ) {
      const parts = splitAuthorString(fullName);
      if (parts.length > 1) {
        for (const part of parts) {
          append({ creatorType, fullName: part });
        }
        return;
      }
    }

    if (fullName && (fullName.includes(',') || (!firstName && !lastName))) {
      const parsed = parseCreatorString(fullName, 0, creatorType);
      if (parsed.fieldMode === 1) {
        fieldMode = 1;
        firstName = '';
        lastName = parsed.lastName || fullName;
        fullName = parsed.fullName || fullName;
      } else {
        firstName = parsed.firstName || firstName;
        lastName = parsed.lastName || lastName;
        fullName = parsed.fullName || fullName;
      }
    } else if (!fullName && (firstName || lastName)) {
      fullName = `${firstName} ${lastName}`.trim();
    }

    const cleanFirst = cleanCreatorString(firstName) || '';
    const cleanLast = cleanCreatorString(lastName) || '';
    const cleanFull = cleanCreatorString(fullName) || '';

    if (!cleanFull && !cleanFirst && !cleanLast) return;

    const effectiveName = cleanFull || `${cleanFirst} ${cleanLast}`.trim();

    list.push({
      creatorType,
      name: effectiveName,
      fullName: effectiveName,
      firstName: fieldMode === 1 ? undefined : cleanFirst || undefined,
      lastName: cleanLast || (fieldMode === 1 ? effectiveName : undefined),
      fieldMode: fieldMode === 1 ? 1 : 0,
      ...(shortName ? { shortName } : {}),
    });
  };

  const hasStructuredCreators =
    Array.isArray(creatorsInput) && creatorsInput.length > 0;
  const primaryRole = getPrimaryCreatorRoleForType(itemType);

  if (hasStructuredCreators) {
    for (const c of creatorsInput) {
      const parsedObj = toCreatorInput(c);
      if (!parsedObj) continue;
      append(parsedObj);
    }
  }

  if (Array.isArray(authorsInput) && authorsInput.length > 0) {
    const existingList = [...list];
    list.length = 0;
    for (const a of authorsInput) {
      const obj = toCreatorInput(a);
      if (obj) {
        append({ ...obj, creatorType: obj.creatorType || primaryRole });
        continue;
      }
      if (typeof a !== 'string') continue;
      for (const author of splitAuthorString(a)) {
        const cleanA = cleanCreatorString(author);
        if (!cleanA) continue;
        const parsed = parseCreatorString(cleanA, 0, primaryRole);
        append({
          creatorType: primaryRole,
          name: parsed.fullName,
          fullName: parsed.fullName,
          firstName: parsed.firstName,
          lastName: parsed.lastName,
          fieldMode: parsed.fieldMode,
        });
      }
    }
    const parsedAuthors = [...list];
    list.length = 0;

    if (!hasStructuredCreators) {
      list.push(...parsedAuthors);
    } else if (parsedAuthors.length > 0) {
      const isPrimaryRole = (role?: string) => {
        const r = (role || 'author').toLowerCase();
        return r === 'author' || r === primaryRole.toLowerCase();
      };
      const existingPrimary = existingList.filter((c) =>
        isPrimaryRole(c.creatorType),
      );
      const existingNonPrimary = existingList.filter(
        (c) => !isPrimaryRole(c.creatorType),
      );
      const existingPrimaryNames = new Set(
        existingPrimary.map((c) => (c.fullName || c.name || '').toLowerCase()),
      );
      const parsedAuthorNames = new Set(
        parsedAuthors.map((c) => (c.fullName || c.name || '').toLowerCase()),
      );
      const allExistingInParsed =
        existingPrimary.length > 0 &&
        existingPrimary.every((c) =>
          parsedAuthorNames.has((c.fullName || c.name || '').toLowerCase()),
        );
      if (existingPrimary.length === 0) {
        list.push(...parsedAuthors, ...existingNonPrimary);
      } else if (allExistingInParsed) {
        list.push(...existingPrimary);
        for (const pa of parsedAuthors) {
          if (
            !existingPrimaryNames.has(
              (pa.fullName || pa.name || '').toLowerCase(),
            )
          ) {
            list.push(pa);
          }
        }
        list.push(...existingNonPrimary);
      } else {
        list.push(...parsedAuthors, ...existingNonPrimary);
      }
    } else {
      list.push(...existingList);
    }
  }

  const hasStructuredEditors =
    hasStructuredCreators &&
    creatorsInput.some(
      (c) =>
        Boolean(c) &&
        typeof c === 'object' &&
        'creatorType' in c &&
        c.creatorType === 'editor',
    );

  if (!hasStructuredEditors && Array.isArray(editorsInput)) {
    for (const editor of editorsInput) {
      const obj = toCreatorInput(editor);
      if (obj) {
        append({ ...obj, creatorType: 'editor' });
        continue;
      }
      if (typeof editor !== 'string') continue;
      for (const singleEditor of splitAuthorString(editor)) {
        const cleanEditor = cleanCreatorString(singleEditor);
        if (!cleanEditor) continue;
        const parsed = parseCreatorString(cleanEditor, 0, 'editor');
        append({
          creatorType: 'editor',
          name: parsed.fullName,
          fullName: parsed.fullName,
          firstName: parsed.firstName,
          lastName: parsed.lastName,
          fieldMode: parsed.fieldMode,
        });
      }
    }
  }

  const seen = new Set<string>();
  const deduped: CreatorInput[] = [];
  for (const c of list) {
    const key = `${(c.creatorType || 'author').toLowerCase()}::${(c.fullName || c.name || '').toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(c);
    }
  }
  return deduped;
}
