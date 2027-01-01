-- A cloned run is a user-created run with copied configuration and a fresh lifecycle.
-- Keep it distinct from historical manual backfills and automated system runs.

ALTER TABLE "experiment_runs"
  DROP CONSTRAINT "ck_experiment_runs_capture_source";

ALTER TABLE "experiment_runs"
  ADD CONSTRAINT "ck_experiment_runs_capture_source"
  CHECK ("capture_source" IN ('manual', 'sdk', 'system', 'clone'));
