-- Align the physical database with the Prisma schema (the schema is the source of truth).
--
-- Idempotent and guarded: environments diverged historically, so every statement
-- tolerates objects that are already gone, and the one destructive table drop
-- aborts if the legacy table unexpectedly holds data.

-- ── Legacy table superseded by page_github_links / page_reference_links ───────
DO $$
BEGIN
  IF to_regclass('public.project_integration_links') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM "project_integration_links" LIMIT 1) THEN
      RAISE EXCEPTION 'Cannot drop project_integration_links: table is not empty';
    END IF;
    DROP TABLE "project_integration_links";
  END IF;
END $$;

-- ── Unused enum left behind by the pages template refactor ────────────────────
DROP TYPE IF EXISTS "PageTemplateCategory";

-- ── Index declared in the schema but never created by a migration ─────────────
CREATE INDEX IF NOT EXISTS "idx_entity_attachments_space_type"
  ON "entity_attachments"("space_id", "entity_type", "entity_id");

-- ── Defaults that Prisma generates client-side (@updatedAt / uuid(7)) ─────────
-- The schema does not declare DB defaults for these columns, so drop them to
-- keep the database and schema identical.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'experiment_artifacts',
    'experiment_capsules',
    'experiment_metric_chunks',
    'experiment_page_syncs',
    'experiment_protocols',
    'experiment_runs',
    'experiment_sweeps',
    'experiments',
    'page_git_repos',
    'page_templates'
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN "updated_at" DROP DEFAULT', t);
    END IF;
  END LOOP;

  FOREACH t IN ARRAY ARRAY[
    'project_closures',
    'transition_approval_rules',
    'work_item_approval_requests'
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN "id" DROP DEFAULT', t);
    END IF;
  END LOOP;
END $$;
