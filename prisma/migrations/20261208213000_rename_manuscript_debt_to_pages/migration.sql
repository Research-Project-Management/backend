-- Migration: Rename legacy manuscript sync table and bucket defaults to canonical Pages naming (zero data loss)

DO $$
BEGIN
  IF to_regclass('public.experiment_manuscript_syncs') IS NOT NULL THEN
    ALTER TABLE "experiment_manuscript_syncs" RENAME TO "experiment_page_syncs";
  END IF;

  IF to_regclass('public.experiment_page_syncs') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'experiment_manuscript_syncs_pkey'
    ) THEN
      ALTER TABLE "experiment_page_syncs"
        RENAME CONSTRAINT "experiment_manuscript_syncs_pkey" TO "experiment_page_syncs_pkey";
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'fk_exp_manuscript_syncs_space_id'
    ) THEN
      ALTER TABLE "experiment_page_syncs"
        RENAME CONSTRAINT "fk_exp_manuscript_syncs_space_id" TO "fk_exp_page_syncs_space_id";
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'fk_exp_manuscript_syncs_exp_id'
    ) THEN
      ALTER TABLE "experiment_page_syncs"
        RENAME CONSTRAINT "fk_exp_manuscript_syncs_exp_id" TO "fk_exp_page_syncs_exp_id";
    END IF;
  END IF;

  IF to_regclass('public.uq_exp_manuscript_sync_target') IS NOT NULL THEN
    ALTER INDEX "uq_exp_manuscript_sync_target" RENAME TO "uq_exp_page_sync_target";
  END IF;

  IF to_regclass('public.idx_exp_manuscript_sync_page') IS NOT NULL THEN
    ALTER INDEX "idx_exp_manuscript_sync_page" RENAME TO "idx_exp_page_sync_page";
  END IF;

  IF to_regclass('public.idx_exp_manuscript_sync_exp') IS NOT NULL THEN
    ALTER INDEX "idx_exp_manuscript_sync_exp" RENAME TO "idx_exp_page_sync_exp";
  END IF;
END $$;

ALTER TABLE "page_files" ALTER COLUMN "bucket_name" SET DEFAULT 'page-files';
UPDATE "page_files" SET "bucket_name" = 'page-files' WHERE "bucket_name" = 'manuscript-files';
UPDATE "template_blobs" SET "bucket_name" = 'page-files' WHERE "bucket_name" = 'manuscript-files';

UPDATE "projects" SET "settings" = "settings" - 'manuscript' WHERE jsonb_typeof("settings") = 'object' AND "settings" ? 'manuscript';
