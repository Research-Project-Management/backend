-- ============================================================================
-- Experiments True Level 4 Complete:
-- 1. Chunked Time-Series Storage (experiment_metric_chunks) with precomputed M4 headers
-- 2. Multimodal, Diagnostics & Qualitative Samples (experiment_evaluations)
-- 3. Distributed DDP Grouping + Benchmark Multi-Task Tag + Camera-Ready Freeze on experiment_runs
-- 4. JSONB GIN indexes on summary_metrics and hyperparameters for server-side query DSL
-- 5. Capsule Attestation Verification & Tamper-Evident Hash-Chain Audit Log (experiment_audit_logs)
-- ============================================================================

ALTER TABLE "experiment_runs"
  ADD COLUMN IF NOT EXISTS "distributed_group" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "world_size" INTEGER,
  ADD COLUMN IF NOT EXISTS "node_rank" INTEGER,
  ADD COLUMN IF NOT EXISTS "benchmark_name" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "is_frozen" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "frozen_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "frozen_reason" VARCHAR(255);

CREATE INDEX IF NOT EXISTS "idx_experiment_runs_ddp_group"
  ON "experiment_runs" ("experiment_id", "distributed_group");

CREATE INDEX IF NOT EXISTS "idx_experiment_runs_summary_metrics_gin"
  ON "experiment_runs" USING GIN ("summary_metrics");

CREATE INDEX IF NOT EXISTS "idx_experiment_runs_hyperparameters_gin"
  ON "experiment_runs" USING GIN ("hyperparameters");

CREATE TABLE IF NOT EXISTS "experiment_metric_chunks" (
  "id" UUID NOT NULL,
  "run_id" UUID NOT NULL,
  "key" VARCHAR(128) NOT NULL,
  "chunk_index" INTEGER NOT NULL,
  "point_count" INTEGER NOT NULL,
  "min_step" INTEGER NOT NULL,
  "max_step" INTEGER NOT NULL,
  "first_step" INTEGER NOT NULL,
  "first_val" DOUBLE PRECISION NOT NULL,
  "last_step" INTEGER NOT NULL,
  "last_val" DOUBLE PRECISION NOT NULL,
  "min_step_at" INTEGER NOT NULL,
  "min_val" DOUBLE PRECISION NOT NULL,
  "max_step_at" INTEGER NOT NULL,
  "max_val" DOUBLE PRECISION NOT NULL,
  "steps" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "values" DOUBLE PRECISION[] NOT NULL DEFAULT ARRAY[]::DOUBLE PRECISION[],
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_metric_chunks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fk_exp_metric_chunks_run_id"
    FOREIGN KEY ("run_id") REFERENCES "experiment_runs"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_exp_metric_chunks_run_key_idx"
  ON "experiment_metric_chunks" ("run_id", "key", "chunk_index");

CREATE INDEX IF NOT EXISTS "idx_exp_metric_chunks_run_key_step"
  ON "experiment_metric_chunks" ("run_id", "key", "min_step");

CREATE TABLE IF NOT EXISTS "experiment_evaluations" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "run_id" UUID NOT NULL,
  "kind" VARCHAR(32) NOT NULL,
  "key" VARCHAR(128) NOT NULL,
  "step" INTEGER NOT NULL DEFAULT 0,
  "payload" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_evaluations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fk_exp_evaluations_space_id"
    FOREIGN KEY ("space_id") REFERENCES "spaces"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "fk_exp_evaluations_run_id"
    FOREIGN KEY ("run_id") REFERENCES "experiment_runs"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_exp_evaluations_run_kind_step"
  ON "experiment_evaluations" ("run_id", "kind", "key", "step");

CREATE INDEX IF NOT EXISTS "idx_exp_evaluations_space_kind"
  ON "experiment_evaluations" ("space_id", "kind");

ALTER TABLE "experiment_capsules"
  ADD COLUMN IF NOT EXISTS "verification_status" VARCHAR(24) NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS "verified_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "attestation_hash" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "attestation_report" JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS "experiment_audit_logs" (
  "id" UUID NOT NULL,
  "space_id" UUID NOT NULL,
  "entity_type" VARCHAR(32) NOT NULL,
  "entity_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "action" VARCHAR(64) NOT NULL,
  "prev_hash" VARCHAR(64) NOT NULL DEFAULT 'GENESIS',
  "entry_hash" VARCHAR(64) NOT NULL,
  "details" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_audit_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fk_exp_audit_logs_space_id"
    FOREIGN KEY ("space_id") REFERENCES "spaces"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_exp_audit_logs_entity"
  ON "experiment_audit_logs" ("space_id", "entity_type", "entity_id", "created_at");

CREATE INDEX IF NOT EXISTS "idx_exp_audit_logs_space_time"
  ON "experiment_audit_logs" ("space_id", "created_at" DESC);
