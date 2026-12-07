-- ============================================================================
-- Migration: 20261206150000_experiments_level_1_to_4_complete
-- Extends Experiments tables for Level 1-4 full capabilities:
--   - Run tags, heartbeat lease, exit reason, system metadata & provenance patches
--   - Sweep active HPO search space, ASHA pruner config, max trials & status
--   - Capsule reproduction command, git diff patch & environment lockfile
--   - Manuscript table provenance & stale-data drift ledger
-- ============================================================================

ALTER TABLE "experiment_runs"
  ADD COLUMN IF NOT EXISTS "system_metadata" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "git_diff_patch" TEXT,
  ADD COLUMN IF NOT EXISTS "env_lock_text" TEXT,
  ADD COLUMN IF NOT EXISTS "cli_command" TEXT,
  ADD COLUMN IF NOT EXISTS "exit_reason" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "last_heartbeat_at" TIMESTAMPTZ(6);

CREATE INDEX IF NOT EXISTS "idx_experiment_runs_tags_gin"
  ON "experiment_runs" USING GIN ("tags");

ALTER TABLE "experiment_sweeps"
  ADD COLUMN IF NOT EXISTS "status" VARCHAR(24) NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS "max_trials" INTEGER,
  ADD COLUMN IF NOT EXISTS "search_space" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "pruner_config" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "experiment_capsules"
  ADD COLUMN IF NOT EXISTS "repro_command" TEXT,
  ADD COLUMN IF NOT EXISTS "git_diff_patch" TEXT,
  ADD COLUMN IF NOT EXISTS "env_lock_text" TEXT;

CREATE TABLE IF NOT EXISTS "experiment_manuscript_syncs" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "experiment_id" UUID,
  "page_id" UUID NOT NULL,
  "doc_id" UUID,
  "target_path" VARCHAR(255) NOT NULL,
  "table_label" VARCHAR(128) NOT NULL,
  "run_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "metric_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "options_json" JSONB NOT NULL DEFAULT '{}',
  "content_hash" VARCHAR(64) NOT NULL,
  "synced_by_id" UUID NOT NULL,
  "synced_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_manuscript_syncs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_exp_manuscript_sync_target"
  ON "experiment_manuscript_syncs"("space_id", "page_id", "target_path");

CREATE INDEX IF NOT EXISTS "idx_exp_manuscript_sync_page"
  ON "experiment_manuscript_syncs"("space_id", "page_id");

CREATE INDEX IF NOT EXISTS "idx_exp_manuscript_sync_exp"
  ON "experiment_manuscript_syncs"("space_id", "experiment_id");

DO $$ BEGIN
  ALTER TABLE "experiment_manuscript_syncs"
    ADD CONSTRAINT "fk_exp_manuscript_syncs_space_id"
    FOREIGN KEY ("space_id") REFERENCES "spaces"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_manuscript_syncs"
    ADD CONSTRAINT "fk_exp_manuscript_syncs_exp_id"
    FOREIGN KEY ("experiment_id") REFERENCES "experiments"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
