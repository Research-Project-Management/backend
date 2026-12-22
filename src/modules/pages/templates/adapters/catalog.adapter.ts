/**
 * templates/domain/catalog.domain.ts
 * File-backed Template Pack Loader:
 * Reads real LaTeX template packs from `backend/assets/templates/<slug>/`
 * (or `process.env.FLUX_TEMPLATES_DIR`) without hardcoding LaTeX source in TypeScript.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { TemplateFileVo } from '../domain/file.domain';
import { TemplateManifest } from '../domain/manifest.domain';
import { TemplateCategory, TemplateCompiler } from '../domain/policy';

interface TemplatePackMetadata {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly category: TemplateCategory;
  readonly description: string;
  readonly compiler: TemplateCompiler;
  readonly texlive?: string;
  readonly mainFile: string;
  readonly author: string;
  readonly thumbnail?: string | null;
  readonly tags: readonly string[];
  /** Required provenance for built-in templates; prevents unverified demo packs from entering the catalog. */
  readonly sourceUrl?: string;
}

const FIXED_EPOCH = new Date('2026-01-01T00:00:00.000Z');
const METADATA_FILENAME = 'template.json';

function resolveTemplatesRootDir(): string {
  const candidates = [
    process.env.FLUX_TEMPLATES_DIR,
    path.resolve(__dirname, '../../../../../../assets/templates'),
    path.resolve(__dirname, '../../../../../assets/templates'),
    path.resolve(process.cwd(), 'assets/templates'),
    path.resolve(process.cwd(), 'backend/assets/templates'),
  ].filter((p): p is string => Boolean(p && p.trim()));

  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  }
  return candidates[0] ?? path.resolve(process.cwd(), 'assets/templates');
}

function collectPackFiles(
  packRoot: string,
  currentDir: string,
  out: TemplateFileVo[],
): void {
  const entries = fs
    .readdirSync(currentDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectPackFiles(packRoot, absPath, out);
      continue;
    }
    if (currentDir === packRoot && entry.name === METADATA_FILENAME) {
      continue;
    }
    const relPath = path.relative(packRoot, absPath).split(path.sep).join('/');
    const text = fs.readFileSync(absPath, 'utf8');
    out.push(TemplateFileVo.fromText(relPath, text));
  }
}

export function loadTemplatePacksFromDisk(
  rootDir = resolveTemplatesRootDir(),
): readonly TemplateManifest[] {
  if (!fs.existsSync(rootDir)) {
    return Object.freeze([]);
  }

  const dirs = fs
    .readdirSync(rootDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const manifests: TemplateManifest[] = [];
  for (const dir of dirs) {
    const packDir = path.join(rootDir, dir.name);
    const metaPath = path.join(packDir, METADATA_FILENAME);
    if (!fs.existsSync(metaPath)) continue;

    const meta = JSON.parse(
      fs.readFileSync(metaPath, 'utf8'),
    ) as TemplatePackMetadata;
    // Built-in catalog entries must have a verifiable public source. Legacy
    // packs without provenance remain on disk for reference but are not shown
    // as system templates.
    if (!meta.sourceUrl) continue;
    const files: TemplateFileVo[] = [];
    collectPackFiles(packDir, packDir, files);
    if (files.length === 0) continue;

    manifests.push(
      TemplateManifest.create({
        id: meta.id,
        slug: meta.slug || dir.name,
        name: meta.name,
        category: meta.category,
        description: meta.description,
        compiler: meta.compiler,
        texlive: meta.texlive || '2025',
        mainFile: meta.mainFile,
        author: meta.author,
        thumbnail: meta.thumbnail ?? null,
        tags: meta.tags,
        files,
        spaceId: null,
        createdAt: FIXED_EPOCH,
        updatedAt: FIXED_EPOCH,
      }),
    );
  }

  return Object.freeze(manifests);
}

export const BUILTIN_TEMPLATES: readonly TemplateManifest[] =
  loadTemplatePacksFromDisk();

function buildCategoryIndex(
  templates: readonly TemplateManifest[],
): ReadonlyMap<TemplateCategory, readonly TemplateManifest[]> {
  const map = new Map<TemplateCategory, TemplateManifest[]>();
  for (const t of templates) {
    let bucket = map.get(t.category);
    if (!bucket) {
      bucket = [];
      map.set(t.category, bucket);
    }
    bucket.push(t);
  }
  const frozen = new Map<TemplateCategory, readonly TemplateManifest[]>();
  for (const [cat, bucket] of map) {
    frozen.set(cat, Object.freeze(bucket));
  }
  return frozen;
}

export const BUILTIN_CATALOG_INDEX = Object.freeze({
  byId: new Map<string, TemplateManifest>(
    BUILTIN_TEMPLATES.flatMap((t) => [
      [t.id.toLowerCase(), t],
      [t.slug.toLowerCase(), t],
    ]),
  ) as ReadonlyMap<string, TemplateManifest>,
  byCategory: buildCategoryIndex(BUILTIN_TEMPLATES),
});

export function findBuiltinTemplate(
  identifier: string,
): TemplateManifest | null {
  const key = identifier?.trim().toLowerCase();
  if (!key) return null;
  return BUILTIN_CATALOG_INDEX.byId.get(key) ?? null;
}

export function filterBuiltinTemplates(params?: {
  category?: TemplateCategory;
  search?: string;
}): TemplateManifest[] {
  const q = params?.search?.trim().toLowerCase() || '';
  const source: readonly TemplateManifest[] = params?.category
    ? (BUILTIN_CATALOG_INDEX.byCategory.get(params.category) ?? [])
    : BUILTIN_TEMPLATES;

  if (!q) {
    return [...source];
  }

  return source.filter(
    (t) =>
      t.name.toLowerCase().includes(q) ||
      t.slug.toLowerCase().includes(q) ||
      (t.description?.toLowerCase().includes(q) ?? false) ||
      (t.author?.toLowerCase().includes(q) ?? false) ||
      t.tags.some((tag) => tag.includes(q)),
  );
}
