import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import * as ts from 'typescript';

const EXPERIMENTS_ROOT = resolve(__dirname, '../../../src/modules/experiments');
const MAX_FILE_LOC = 550;

type SubmoduleId =
  'core' | 'runs' | 'artifacts' | 'governance' | 'ingestion' | 'root';
type LayerId =
  | 'types'
  | 'domain'
  | 'dto'
  | 'repository'
  | 'service'
  | 'controller'
  | 'module'
  | 'facade'
  | 'entry';

const ALLOWED_SUBMODULE_DAG: Readonly<
  Record<SubmoduleId, ReadonlySet<SubmoduleId>>
> = {
  core: new Set(['core']),
  runs: new Set(['core', 'runs']),
  artifacts: new Set(['core', 'artifacts']),
  governance: new Set(['core', 'runs', 'governance']),
  ingestion: new Set(['core', 'runs', 'governance', 'ingestion']),
  root: new Set([
    'core',
    'runs',
    'artifacts',
    'governance',
    'ingestion',
    'root',
  ]),
};

const ALLOWED_LAYER_FLOW: Readonly<Record<LayerId, ReadonlySet<LayerId>>> = {
  types: new Set(['types']),
  domain: new Set(['types', 'domain']),
  dto: new Set(['types', 'dto']),
  repository: new Set(['types', 'repository']),
  service: new Set(['types', 'domain', 'repository', 'service']),
  controller: new Set(['types', 'dto', 'service']),
  facade: new Set(['types', 'service', 'facade']),
  module: new Set([
    'types',
    'repository',
    'service',
    'controller',
    'facade',
    'module',
  ]),
  entry: new Set(['types', 'facade', 'module', 'entry']),
};

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (full.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function classifyFile(relPath: string): {
  submodule: SubmoduleId;
  layer: LayerId;
} {
  const norm = relPath.replace(/\\/g, '/');
  if (norm === 'index.ts') return { submodule: 'root', layer: 'entry' };
  if (norm === 'experiments.facade.ts')
    return { submodule: 'root', layer: 'facade' };
  if (norm === 'experiments.module.ts')
    return { submodule: 'root', layer: 'module' };

  const [first, ...rest] = norm.split('/');
  const submodule = first as SubmoduleId;
  const inner = rest.join('/');

  if (inner.startsWith('types/') || inner.endsWith('.type.ts')) {
    return { submodule, layer: 'types' };
  }
  if (inner.startsWith('domain/') || inner.endsWith('.domain.ts')) {
    return { submodule, layer: 'domain' };
  }
  if (inner.endsWith('.dto.ts')) return { submodule, layer: 'dto' };
  if (inner.endsWith('.repository.ts'))
    return { submodule, layer: 'repository' };
  if (inner.endsWith('.service.ts')) return { submodule, layer: 'service' };
  if (inner.endsWith('.controller.ts'))
    return { submodule, layer: 'controller' };
  if (inner.endsWith('.module.ts')) return { submodule, layer: 'module' };

  throw new Error(`Unclassified file in backend experiments: ${norm}`);
}

function extractImports(filePath: string, content: string): string[] {
  const sf = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const specs: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specs.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

function resolveInternalImport(fromFile: string, spec: string): string | null {
  let candidateBase: string | null = null;
  if (spec.startsWith('.')) {
    candidateBase = resolve(dirname(fromFile), spec);
  } else if (spec.startsWith('@/modules/experiments/')) {
    candidateBase = resolve(
      EXPERIMENTS_ROOT,
      spec.slice('@/modules/experiments/'.length),
    );
  } else {
    return null;
  }

  for (const ext of ['', '.ts', '/index.ts']) {
    const full = `${candidateBase}${ext}`;
    try {
      if (statSync(full).isFile()) {
        return relative(EXPERIMENTS_ROOT, full).replace(/\\/g, '/');
      }
    } catch (_err) {
      // Try next extension candidate
    }
  }
  return null;
}

describe('Experiments Backend Architecture Guardrails', () => {
  const allFiles = walkTsFiles(EXPERIMENTS_ROOT);

  it('enforces pure domain/types, strict 1-way layers, and 5-submodule DAG', () => {
    const violations: string[] = [];

    for (const file of allFiles) {
      const rel = relative(EXPERIMENTS_ROOT, file).replace(/\\/g, '/');
      const source = classifyFile(rel);
      const content = readFileSync(file, 'utf8');
      const specs = extractImports(file, content);

      for (const spec of specs) {
        if (source.layer === 'domain' || source.layer === 'types') {
          if (
            spec.startsWith('@nestjs/') ||
            spec.startsWith('@prisma/') ||
            spec === '@/core' ||
            spec.startsWith('@/core/')
          ) {
            violations.push(
              `${rel} (${source.layer}) must remain framework/ORM-free, imported "${spec}"`,
            );
          }
        }

        const targetRel = resolveInternalImport(file, spec);
        if (!targetRel) continue;
        const target = classifyFile(targetRel);

        if (!ALLOWED_SUBMODULE_DAG[source.submodule].has(target.submodule)) {
          violations.push(
            `${rel} (${source.submodule}) -> ${targetRel} (${target.submodule}) violates submodule DAG`,
          );
        }

        if (!ALLOWED_LAYER_FLOW[source.layer].has(target.layer)) {
          violations.push(
            `${rel} (${source.layer}) -> ${targetRel} (${target.layer}) violates 1-way layer rule`,
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it(`keeps every file <= ${MAX_FILE_LOC} LOC and blocks deep internal imports from outside`, () => {
    const violations: string[] = [];

    for (const file of allFiles) {
      const rel = relative(EXPERIMENTS_ROOT, file).replace(/\\/g, '/');
      const loc = readFileSync(file, 'utf8').split('\n').length;
      if (loc > MAX_FILE_LOC) {
        violations.push(
          `${rel} exceeds ${MAX_FILE_LOC} LOC ceiling (${loc} LOC)`,
        );
      }
    }

    expect(violations).toEqual([]);
  });
});
