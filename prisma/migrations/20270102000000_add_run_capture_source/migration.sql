ALTER TABLE "experiment_runs"
ADD COLUMN "capture_source" VARCHAR(16) NOT NULL DEFAULT 'manual';
