-- Remove the empty legacy table after the canonical Pages sync table migration.
DO $$
BEGIN
  IF to_regclass('public.experiment_manuscript_syncs') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM "experiment_manuscript_syncs" LIMIT 1) THEN
      RAISE EXCEPTION 'Cannot drop experiment_manuscript_syncs: table is not empty';
    END IF;

    DROP TABLE "experiment_manuscript_syncs";
  END IF;
END $$;
