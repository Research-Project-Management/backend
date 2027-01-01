-- Harden Experiment invariants that are enforced by the application contract.
-- The existing data was checked before this migration:
--   * every experiment has a supported, non-empty domain;
--   * every existing git commit has a branch;
--   * no existing row uses capture_source because that column is introduced
--     by the preceding migration and defaults to 'manual'.

ALTER TABLE "experiments"
  ALTER COLUMN "domain" DROP DEFAULT;

ALTER TABLE "experiments"
  ADD CONSTRAINT "ck_experiments_domain"
  CHECK ("domain" IN (
    'ai-ml',
    'systems',
    'networks',
    'databases',
    'security',
    'software-eng'
  ));

ALTER TABLE "experiments"
  ADD CONSTRAINT "ck_experiments_conclusion_status"
  CHECK ("conclusion_status" IN ('open', 'validated', 'refuted', 'inconclusive'));

ALTER TABLE "experiment_sweeps"
  ADD CONSTRAINT "ck_experiment_sweeps_status"
  CHECK ("status" IN ('active', 'paused', 'completed'));

ALTER TABLE "experiment_runs"
  ADD CONSTRAINT "ck_experiment_runs_capture_source"
  CHECK ("capture_source" IN ('manual', 'sdk', 'system'));

ALTER TABLE "experiment_runs"
  ADD CONSTRAINT "ck_experiment_runs_git_reference"
  CHECK (
    ("git_repository" IS NULL AND "git_branch" IS NULL AND "git_commit" IS NULL)
    OR ("git_repository" IS NULL AND "git_branch" IS NOT NULL AND "git_commit" IS NOT NULL)
    OR ("git_repository" IS NOT NULL AND "git_branch" IS NOT NULL AND "git_commit" IS NOT NULL)
  );
