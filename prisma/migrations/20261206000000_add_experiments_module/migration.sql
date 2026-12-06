-- ============================================================================
-- Migration: 20261206000000_add_experiments_module
-- Creates 6 enums and 10 tables for the Experiments bounded context
-- ============================================================================

DO $$ BEGIN
  CREATE TYPE "RunStatus" AS ENUM ('running', 'completed', 'failed', 'cancelled');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ArtifactKind" AS ENUM ('dataset', 'checkpoint', 'notebook', 'output');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ArtifactStage" AS ENUM ('staging', 'production', 'archived');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ArtifactRole" AS ENUM ('input', 'output');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SweepMethod" AS ENUM ('grid', 'random', 'bayesian', 'manual');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "MetricDirection" AS ENUM ('maximize', 'minimize');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "experiment_protocols" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "code" VARCHAR(32) NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "version" VARCHAR(32) NOT NULL DEFAULT '1.0',
  "doi" VARCHAR(128),
  "abstract" TEXT,
  "steps" JSONB NOT NULL DEFAULT '[]',
  "created_by_id" UUID NOT NULL,
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_protocols_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiments" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "code" VARCHAR(32) NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "domain" VARCHAR(32) NOT NULL DEFAULT 'ai-ml',
  "hypothesis" TEXT,
  "paper_ref_id" UUID,
  "protocol_id" UUID,
  "created_by_id" UUID NOT NULL,
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiment_sweeps" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "experiment_id" UUID NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "method" "SweepMethod" NOT NULL DEFAULT 'manual',
  "objective_key" VARCHAR(128) NOT NULL,
  "objective_direction" "MetricDirection" NOT NULL DEFAULT 'maximize',
  "best_run_id" UUID,
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_sweeps_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiment_runs" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "experiment_id" UUID NOT NULL,
  "sweep_id" UUID,
  "protocol_id" UUID,
  "name" VARCHAR(255) NOT NULL,
  "status" "RunStatus" NOT NULL DEFAULT 'running',
  "device" VARCHAR(128),
  "git_branch" VARCHAR(128),
  "git_commit" VARCHAR(64),
  "duration_ms" INTEGER,
  "hyperparameters" JSONB NOT NULL DEFAULT '{}',
  "summary_metrics" JSONB NOT NULL DEFAULT '{}',
  "notes" TEXT,
  "is_starred" BOOLEAN NOT NULL DEFAULT false,
  "is_baseline" BOOLEAN NOT NULL DEFAULT false,
  "is_sota" BOOLEAN NOT NULL DEFAULT false,
  "created_by_id" UUID NOT NULL,
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMPTZ(6),
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiment_metrics" (
  "id" UUID NOT NULL,
  "run_id" UUID NOT NULL,
  "key" VARCHAR(128) NOT NULL,
  "step" INTEGER NOT NULL,
  "value" DOUBLE PRECISION NOT NULL,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_metrics_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiment_logs" (
  "id" UUID NOT NULL,
  "run_id" UUID NOT NULL,
  "seq" INTEGER NOT NULL,
  "level" VARCHAR(16) NOT NULL DEFAULT 'info',
  "message" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiment_artifacts" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "file_node_id" UUID,
  "kind" "ArtifactKind" NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "version" VARCHAR(32) NOT NULL DEFAULT 'v1',
  "format" VARCHAR(32),
  "size_bytes" BIGINT NOT NULL DEFAULT 0,
  "sha256" VARCHAR(64),
  "stage" "ArtifactStage" NOT NULL DEFAULT 'staging',
  "description" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "created_by_id" UUID NOT NULL,
  "deleted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_artifacts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiment_run_artifacts" (
  "id" UUID NOT NULL,
  "run_id" UUID NOT NULL,
  "artifact_id" UUID NOT NULL,
  "role" "ArtifactRole" NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_run_artifacts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiment_capsules" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "run_id" UUID NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "git_commit" VARCHAR(64),
  "docker_digest" VARCHAR(128),
  "base_image" VARCHAR(255),
  "python_version" VARCHAR(32),
  "cuda_version" VARCHAR(32),
  "manifest" JSONB NOT NULL DEFAULT '{}',
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_capsules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "experiment_tokens" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "name" VARCHAR(128) NOT NULL,
  "prefix" VARCHAR(24) NOT NULL,
  "token_hash" VARCHAR(128) NOT NULL,
  "created_by_id" UUID NOT NULL,
  "last_used_at" TIMESTAMPTZ(6),
  "expires_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_tokens_pkey" PRIMARY KEY ("id")
);

-- Ensure domain column exists on experiments for idempotent upgrades
ALTER TABLE "experiments" ADD COLUMN IF NOT EXISTS "domain" VARCHAR(32) NOT NULL DEFAULT 'ai-ml';

-- Indexes & Unique Constraints
CREATE UNIQUE INDEX IF NOT EXISTS "uq_experiment_protocols_space_code_ver" ON "experiment_protocols"("space_id", "code", "version");
CREATE INDEX IF NOT EXISTS "idx_experiment_protocols_space_deleted" ON "experiment_protocols"("space_id", "deleted_at");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_experiments_space_code" ON "experiments"("space_id", "code");
CREATE INDEX IF NOT EXISTS "idx_experiments_space_deleted" ON "experiments"("space_id", "deleted_at");

CREATE INDEX IF NOT EXISTS "idx_experiment_sweeps_space_exp" ON "experiment_sweeps"("space_id", "experiment_id");

CREATE INDEX IF NOT EXISTS "idx_experiment_runs_space_active" ON "experiment_runs"("space_id", "deleted_at", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_experiment_runs_exp_status" ON "experiment_runs"("experiment_id", "status");
CREATE INDEX IF NOT EXISTS "idx_experiment_runs_sweep_id" ON "experiment_runs"("sweep_id");

CREATE INDEX IF NOT EXISTS "idx_experiment_metrics_run_key_step" ON "experiment_metrics"("run_id", "key", "step");
CREATE INDEX IF NOT EXISTS "idx_experiment_logs_run_seq" ON "experiment_logs"("run_id", "seq");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_experiment_artifacts_space_kind_name_ver" ON "experiment_artifacts"("space_id", "kind", "name", "version");
CREATE INDEX IF NOT EXISTS "idx_experiment_artifacts_space_kind" ON "experiment_artifacts"("space_id", "kind", "deleted_at");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_experiment_run_artifacts_link" ON "experiment_run_artifacts"("run_id", "artifact_id", "role");
CREATE INDEX IF NOT EXISTS "idx_experiment_run_artifacts_artifact_role" ON "experiment_run_artifacts"("artifact_id", "role");

CREATE INDEX IF NOT EXISTS "idx_experiment_capsules_space_run" ON "experiment_capsules"("space_id", "run_id");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_experiment_tokens_hash" ON "experiment_tokens"("token_hash");
CREATE INDEX IF NOT EXISTS "idx_experiment_tokens_space_revoked" ON "experiment_tokens"("space_id", "revoked_at");

-- Foreign Keys
DO $$ BEGIN
  ALTER TABLE "experiment_protocols" ADD CONSTRAINT "fk_experiment_protocols_space_id" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiments" ADD CONSTRAINT "fk_experiments_space_id" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiments" ADD CONSTRAINT "fk_experiments_protocol_id" FOREIGN KEY ("protocol_id") REFERENCES "experiment_protocols"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_sweeps" ADD CONSTRAINT "fk_experiment_sweeps_space_id" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_sweeps" ADD CONSTRAINT "fk_experiment_sweeps_experiment_id" FOREIGN KEY ("experiment_id") REFERENCES "experiments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_runs" ADD CONSTRAINT "fk_experiment_runs_space_id" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_runs" ADD CONSTRAINT "fk_experiment_runs_experiment_id" FOREIGN KEY ("experiment_id") REFERENCES "experiments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_runs" ADD CONSTRAINT "fk_experiment_runs_sweep_id" FOREIGN KEY ("sweep_id") REFERENCES "experiment_sweeps"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_runs" ADD CONSTRAINT "fk_experiment_runs_protocol_id" FOREIGN KEY ("protocol_id") REFERENCES "experiment_protocols"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_sweeps" ADD CONSTRAINT "fk_experiment_sweeps_best_run_id" FOREIGN KEY ("best_run_id") REFERENCES "experiment_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_metrics" ADD CONSTRAINT "fk_experiment_metrics_run_id" FOREIGN KEY ("run_id") REFERENCES "experiment_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_logs" ADD CONSTRAINT "fk_experiment_logs_run_id" FOREIGN KEY ("run_id") REFERENCES "experiment_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_artifacts" ADD CONSTRAINT "fk_experiment_artifacts_space_id" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_run_artifacts" ADD CONSTRAINT "fk_experiment_run_artifacts_run_id" FOREIGN KEY ("run_id") REFERENCES "experiment_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_run_artifacts" ADD CONSTRAINT "fk_experiment_run_artifacts_artifact_id" FOREIGN KEY ("artifact_id") REFERENCES "experiment_artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_capsules" ADD CONSTRAINT "fk_experiment_capsules_space_id" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_capsules" ADD CONSTRAINT "fk_experiment_capsules_run_id" FOREIGN KEY ("run_id") REFERENCES "experiment_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "experiment_tokens" ADD CONSTRAINT "fk_experiment_tokens_space_id" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
