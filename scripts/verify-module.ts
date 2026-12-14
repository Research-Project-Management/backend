/**
 * Per-module verification runner for `backend/`.
 *
 * Usage:
 *   pnpm run verify:module list
 *   pnpm run verify:module <module> [--fast] [--test-only] [--no-test]
 *
 * Runs scoped Oxlint (type-aware unless --fast), AST gates, and Jest unit tests
 * for the selected module.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

interface ModuleSpec {
  src: string[];
  tests: string[];
}

const REPO_ROOT = resolve(__dirname, '..');

const MODULES: Record<string, ModuleSpec> = {
  architecture: { src: ['src'], tests: ['test/architecture'] },
  core: { src: ['src/core'], tests: ['test/unit/core'] },
  ai: { src: ['src/modules/ai'], tests: ['test/unit/ai'] },
  bff: { src: ['src/modules/bff'], tests: ['test/unit/bff'] },
  experiments: {
    src: ['src/modules/experiments'],
    tests: [
      'test/unit/experiments',
      'test/architecture/experiments-boundaries.spec.ts',
    ],
  },
  files: { src: ['src/modules/files'], tests: ['test/unit/files'] },
  identity: { src: ['src/modules/identity'], tests: ['test/unit/identity'] },
  integrations: {
    src: ['src/modules/integrations'],
    tests: ['test/unit/integrations'],
  },
  library: {
    src: ['src/modules/library'],
    tests: [
      'test/unit/library',
      'test/architecture/library-boundaries.spec.ts',
      'test/architecture/library-envelope-contract.spec.ts',
    ],
  },
  pages: {
    src: ['src/modules/pages'],
    tests: ['test/unit/pages', 'test/architecture/pages-boundaries.spec.ts'],
  },
  project: { src: ['src/modules/project'], tests: ['test/unit/project'] },
  call: {
    src: ['src/modules/project/call'],
    tests: ['test/unit/project/call'],
  },
  chat: {
    src: ['src/modules/project/chat'],
    tests: ['test/unit/project/chat'],
  },
  'work-item': {
    src: ['src/modules/project/work-item'],
    tests: ['test/unit/project/work-item'],
  },
  sticky: {
    src: ['src/modules/project/personal/sticky'],
    tests: ['test/unit/project/sticky'],
  },
  realtime: {
    src: ['src/modules/realtime'],
    tests: [
      'test/unit/realtime',
      'test/architecture/realtime-boundaries.spec.ts',
    ],
  },
};

function existing(paths: string[]): string[] {
  return paths.filter((p) => existsSync(join(REPO_ROOT, p)));
}

function collectTsFiles(dirs: string[]): string[] {
  const out: string[] = [];
  const walk = (abs: string): void => {
    for (const entry of readdirSync(abs)) {
      const full = join(abs, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
        out.push(relative(REPO_ROOT, full).replace(/\\/g, '/'));
      }
    }
  };
  for (const d of dirs) {
    const abs = join(REPO_ROOT, d);
    if (existsSync(abs)) {
      if (statSync(abs).isDirectory()) walk(abs);
      else out.push(d);
    }
  }
  return out.sort();
}

function runStep(label: string, cmd: string, args: string[]): number {
  console.log(`\n==> ${label}`);
  const t0 = Date.now();
  const res = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  const dt = ((Date.now() - t0) / 1000).toFixed(2);
  const code = res.status ?? 1;
  console.log(
    `<== ${label}: ${code === 0 ? 'PASS' : `FAIL (exit=${code})`} [${dt}s]`,
  );
  return code;
}

function printList(): void {
  console.log('Available backend modules:');
  for (const [name, spec] of Object.entries(MODULES)) {
    const srcFiles = collectTsFiles(existing(spec.src));
    const testFiles = collectTsFiles(existing(spec.tests));
    console.log(
      `  - ${name.padEnd(13)} src=${String(srcFiles.length).padStart(3)} files  tests=${String(testFiles.length).padStart(2)} files`,
    );
  }
  console.log('\nUsage:');
  console.log(
    '  pnpm run verify:module <name> [--fast] [--test-only] [--no-test]',
  );
}

function main(): number {
  const argv = process.argv.slice(2);
  if (
    argv.length === 0 ||
    argv[0] === 'list' ||
    argv[0] === '--help' ||
    argv[0] === '-h'
  ) {
    printList();
    return 0;
  }

  const name = argv[0].toLowerCase();
  const spec = MODULES[name];
  if (!spec) {
    console.error(
      `Unknown module "${argv[0]}". Valid: ${Object.keys(MODULES).join(', ')}`,
    );
    return 2;
  }

  const flags = new Set(argv.slice(1));
  const fast = flags.has('--fast');
  const testOnly = flags.has('--test-only');
  const noTest = flags.has('--no-test');

  const srcTargets = existing(spec.src);
  const testTargets = existing(spec.tests);
  const tsFiles = collectTsFiles(srcTargets);

  if (!testOnly) {
    if (srcTargets.length > 0) {
      const oxlintArgs = ['exec', 'oxlint', '--config', '.oxlintrc.json'];
      if (!fast) oxlintArgs.push('--type-aware');
      oxlintArgs.push(...srcTargets);
      if (
        runStep(
          `[${name}] oxlint${fast ? ' (fast)' : ' (--type-aware)'}`,
          'pnpm',
          oxlintArgs,
        ) !== 0
      ) {
        return 1;
      }
    }

    if (tsFiles.length > 0) {
      const BATCH_SIZE = 40;
      const totalBatches = Math.ceil(tsFiles.length / BATCH_SIZE);
      for (let i = 0; i < totalBatches; i++) {
        const chunk = tsFiles.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE);
        const batchLabel =
          totalBatches > 1
            ? `[${name}] ast-gates (${i + 1}/${totalBatches})`
            : `[${name}] ast-gates`;
        if (
          runStep(batchLabel, 'pnpm', [
            'exec',
            'ts-node',
            '--transpile-only',
            'scripts/gates/run-gates.ts',
            ...chunk,
          ]) !== 0
        ) {
          return 1;
        }
      }
    }
  }

  if (!noTest && testTargets.length > 0) {
    if (
      runStep(`[${name}] jest`, 'pnpm', [
        'exec',
        'jest',
        ...testTargets,
        '--forceExit',
        '--passWithNoTests',
      ]) !== 0
    ) {
      return 1;
    }
  }

  return 0;
}

process.exit(main());
