-- Remove the obsolete experiment manuscript sync table.
-- The canonical Pages sync tables replaced this table. Refuse to delete
-- unexpected data so a non-empty legacy table is handled explicitly.
DO $$
BEGIN
  IF to_regclass('public.experiment_manuscript_syncs') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.experiment_manuscript_syncs LIMIT 1) THEN
      RAISE EXCEPTION
        'Cannot drop legacy experiment_manuscript_syncs: table is not empty';
    END IF;

    DROP TABLE public.experiment_manuscript_syncs;
  END IF;
END
$$;
