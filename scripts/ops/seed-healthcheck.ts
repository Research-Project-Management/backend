/**
 * Reproducible dev dataset orchestration for release/experience validation.
 *
 * This intentionally composes the existing domain seeders instead of creating
 * a second, drifting data model. It must only be run against a dev database.
 *
 * Profiles:
 *   all        main seed + writing + Flux experiments + Personal experiments
 *   baseline   main seed + writing
 *   project    main seed + writing + Flux experiments
 *   personal   main seed + Personal experiments
 */
import { spawnSync } from 'node:child_process';

type Profile = 'all' | 'baseline' | 'project' | 'personal';

const requested = process.argv.find((arg) => arg.startsWith('--profile='));
const profile = (requested?.slice('--profile='.length) || 'all') as Profile;
const validProfiles = new Set<Profile>([
  'all',
  'baseline',
  'project',
  'personal',
]);

if (!validProfiles.has(profile)) {
  throw new Error(
    `Unknown healthcheck profile "${profile}". Use: all, baseline, project, personal.`,
  );
}

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

function run(label: string, args: string[]) {
  console.log(`\n🩺 ${label}`);
  const result = spawnSync(pnpm, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      // Seed orchestration is a data-loading tool; runtime type-checking is
      // intentionally skipped so legacy optional declarations cannot block a
      // dev dataset. Production code and verification gates remain unchanged.
      TS_NODE_TRANSPILE_ONLY: 'true',
    },
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${label} failed with exit code ${result.status ?? 'unknown'}`,
    );
  }
}

console.log(`🧪 Preparing Flux healthcheck dataset profile: ${profile}`);
console.log('⚠️  Intended for the local/dev database only.');

run('Seed core users, spaces, projects and cross-module baseline', [
  'run',
  'seed',
]);
run('Ensure current-schema project fixtures for live use-cases', [
  'run',
  'ops:seed-healthcheck-projects',
]);

if (profile === 'all' || profile === 'baseline' || profile === 'project') {
  run('Seed Writing pages, LaTeX files, revisions and templates', [
    'exec',
    'ts-node',
    '-r',
    'tsconfig-paths/register',
    'scripts/ops/seed-writing.ts',
  ]);
}

if (profile === 'project') {
  run('Seed project Experiments protocols, runs, artifacts and analytics', [
    'run',
    'seed:experiments',
    '--',
    '--only=flux',
  ]);
}

if (profile === 'all' || profile === 'personal') {
  // The Personal pack is intentionally user-scoped and has no project
  // identifier, so the existing seeder selects it only in the full-pack run.
  run('Seed all Experiment packs, including Personal Space isolation cases', [
    'run',
    'seed:experiments',
  ]);
}

console.log('\n✅ Healthcheck dataset is ready.');
console.log(
  'Suggested validation order: Personal → Project → Writing → Library → Experiments → AI → space switch/permissions.',
);
