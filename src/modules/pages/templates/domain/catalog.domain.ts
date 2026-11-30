/**
 * templates/domain/catalog.domain.ts
 * GoF Flyweight Pool: Immutable pre-built `TemplateManifest` prototypes indexed
 * by `id`/`slug` (`byId`) and category (`byCategory`) for O(1) lookup.
 */

import { TemplateFileVo } from './file.domain';
import { TemplateManifest } from '../specifications/manifest.domain';
import { TemplateCategory } from './policy';
import { CATALOG_SEEDS } from './catalog.seeds';

const FIXED_EPOCH = new Date('2026-01-01T00:00:00.000Z');

export const BUILTIN_TEMPLATES: readonly TemplateManifest[] = Object.freeze(
  CATALOG_SEEDS.map((seed) =>
    TemplateManifest.create({
      id: seed.id,
      slug: seed.slug,
      name: seed.name,
      category: seed.category,
      description: seed.description,
      compiler: seed.compiler,
      texlive: '2025',
      mainFile: seed.mainFile,
      author: seed.author,
      tags: seed.tags,
      files: Object.entries(seed.files).map(([p, text]) =>
        TemplateFileVo.fromText(p, text),
      ),
      spaceId: null,
      createdAt: FIXED_EPOCH,
      updatedAt: FIXED_EPOCH,
    }),
  ),
);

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
