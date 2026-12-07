-- ============================================================================
-- Migration: Complete Experiments Lifecycle & Level 4 Living Manuscript Figures
-- ============================================================================

ALTER TABLE "experiments"
  ADD COLUMN IF NOT EXISTS "conclusion_status" VARCHAR(24) NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS "conclusion_summary" TEXT;

ALTER TABLE "experiment_sweeps"
  ADD COLUMN IF NOT EXISTS "secondary_objectives" JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "experiment_manuscript_syncs"
  ADD COLUMN IF NOT EXISTS "artifact_type" VARCHAR(16) NOT NULL DEFAULT 'table';
