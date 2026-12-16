-- Standardize WorkItem, WorkItemState, ProjectMilestone, ProjectUpdate, and ActivityEvent onto space_id (FK -> spaces.id)

-- 1. Ensure every project has a corresponding Space row before adding FK -> spaces(id)
INSERT INTO "public"."spaces" ("id", "type", "project_id", "created_at", "updated_at")
SELECT p."id", 'project'::"SpaceType", p."id", p."created_at", p."updated_at"
FROM "public"."projects" p
WHERE NOT EXISTS (
  SELECT 1 FROM "public"."spaces" s WHERE s."id" = p."id" OR s."project_id" = p."id"
);

-- 2. activity_events: backfill space_id from project_id and drop legacy project_id
UPDATE "public"."activity_events"
SET "space_id" = "project_id"
WHERE "space_id" IS NULL AND "project_id" IS NOT NULL;

ALTER TABLE "public"."activity_events" DROP CONSTRAINT IF EXISTS "activity_events_project_id_fkey";
DROP INDEX IF EXISTS "activity_events_project_id_created_at_idx";
DROP INDEX IF EXISTS "activity_events_project_id_actor_id_created_at_idx";
ALTER TABLE "public"."activity_events" DROP COLUMN IF EXISTS "project_id";
CREATE INDEX IF NOT EXISTS "activity_events_space_id_actor_id_created_at_idx" ON "public"."activity_events"("space_id", "actor_id", "created_at");

-- 3. work_item_states: rename project_id -> space_id and point FK to spaces(id)
ALTER TABLE "public"."work_item_states" DROP CONSTRAINT IF EXISTS "work_item_states_project_id_fkey";
DROP INDEX IF EXISTS "work_item_states_project_id_name_key";
DROP INDEX IF EXISTS "work_item_states_project_id_group_sequence_idx";
ALTER TABLE "public"."work_item_states" RENAME COLUMN "project_id" TO "space_id";
ALTER TABLE "public"."work_item_states" ADD CONSTRAINT "work_item_states_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS "work_item_states_space_id_name_key" ON "public"."work_item_states"("space_id", "name");
CREATE INDEX IF NOT EXISTS "work_item_states_space_id_group_sequence_idx" ON "public"."work_item_states"("space_id", "group", "sequence");

-- 4. work_items: rename project_id -> space_id and point FK to spaces(id)
ALTER TABLE "public"."work_items" DROP CONSTRAINT IF EXISTS "work_items_project_id_fkey";
DROP INDEX IF EXISTS "work_items_project_id_state_id_rank_idx";
DROP INDEX IF EXISTS "work_items_project_id_state_id_deleted_at_rank_idx";
DROP INDEX IF EXISTS "work_items_project_id_deleted_at_archived_at_rank_idx";
DROP INDEX IF EXISTS "work_items_project_id_deleted_at_archived_at_state_id_rank_idx";
DROP INDEX IF EXISTS "work_items_project_id_deleted_at_archived_at_priority_rank_idx";
DROP INDEX IF EXISTS "work_items_project_id_deleted_at_archived_at_created_at_idx";
DROP INDEX IF EXISTS "work_items_project_id_deleted_at_archived_at_assignee_id_idx";
DROP INDEX IF EXISTS "work_items_project_id_deleted_at_archived_at_updated_at_idx";
DROP INDEX IF EXISTS "work_items_project_id_milestone_id_deleted_at_idx";
DROP INDEX IF EXISTS "work_items_project_id_deleted_at_updated_at_idx";
DROP INDEX IF EXISTS "work_items_project_id_deleted_at_due_date_idx";
DROP INDEX IF EXISTS "work_items_project_id_parent_work_item_id_rank_idx";
DROP INDEX IF EXISTS "work_items_project_id_completed_deleted_at_idx";
DROP INDEX IF EXISTS "work_items_project_id_identifier_idx";
DROP INDEX IF EXISTS "work_items_project_id_sequence_number_idx";

ALTER TABLE "public"."work_items" RENAME COLUMN "project_id" TO "space_id";
ALTER TABLE "public"."work_items" ADD CONSTRAINT "work_items_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "work_items_space_id_state_id_rank_idx" ON "public"."work_items"("space_id", "state_id", "rank");
CREATE INDEX IF NOT EXISTS "work_items_space_id_state_id_deleted_at_rank_idx" ON "public"."work_items"("space_id", "state_id", "deleted_at", "rank");
CREATE INDEX IF NOT EXISTS "work_items_space_id_deleted_at_archived_at_rank_idx" ON "public"."work_items"("space_id", "deleted_at", "archived_at", "rank");
CREATE INDEX IF NOT EXISTS "work_items_space_id_deleted_at_archived_at_state_id_rank_idx" ON "public"."work_items"("space_id", "deleted_at", "archived_at", "state_id", "rank");
CREATE INDEX IF NOT EXISTS "work_items_space_id_deleted_at_archived_at_priority_rank_idx" ON "public"."work_items"("space_id", "deleted_at", "archived_at", "priority", "rank");
CREATE INDEX IF NOT EXISTS "work_items_space_id_deleted_at_archived_at_created_at_idx" ON "public"."work_items"("space_id", "deleted_at", "archived_at", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "work_items_space_id_deleted_at_archived_at_assignee_id_idx" ON "public"."work_items"("space_id", "deleted_at", "archived_at", "assignee_id");
CREATE INDEX IF NOT EXISTS "work_items_space_id_deleted_at_archived_at_updated_at_idx" ON "public"."work_items"("space_id", "deleted_at", "archived_at", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "work_items_space_id_milestone_id_deleted_at_idx" ON "public"."work_items"("space_id", "milestone_id", "deleted_at");
CREATE INDEX IF NOT EXISTS "work_items_space_id_deleted_at_updated_at_idx" ON "public"."work_items"("space_id", "deleted_at", "updated_at" DESC);
CREATE INDEX IF NOT EXISTS "work_items_space_id_deleted_at_due_date_idx" ON "public"."work_items"("space_id", "deleted_at", "due_date");
CREATE INDEX IF NOT EXISTS "work_items_space_id_parent_work_item_id_rank_idx" ON "public"."work_items"("space_id", "parent_work_item_id", "rank");
CREATE INDEX IF NOT EXISTS "work_items_space_id_completed_deleted_at_idx" ON "public"."work_items"("space_id", "completed", "deleted_at");
CREATE INDEX IF NOT EXISTS "work_items_space_id_identifier_idx" ON "public"."work_items"("space_id", "identifier");
CREATE INDEX IF NOT EXISTS "work_items_space_id_sequence_number_idx" ON "public"."work_items"("space_id", "sequence_number" DESC);

-- 5. project_milestones: rename project_id -> space_id and point FK to spaces(id)
ALTER TABLE "public"."project_milestones" DROP CONSTRAINT IF EXISTS "fk_project_milestones_project_id";
DROP INDEX IF EXISTS "idx_project_milestones_project_seq";
DROP INDEX IF EXISTS "idx_project_milestones_target_date";
ALTER TABLE "public"."project_milestones" RENAME COLUMN "project_id" TO "space_id";
ALTER TABLE "public"."project_milestones" ADD CONSTRAINT "fk_project_milestones_space_id" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS "idx_project_milestones_space_seq" ON "public"."project_milestones"("space_id", "sequence");
CREATE INDEX IF NOT EXISTS "idx_project_milestones_target_date" ON "public"."project_milestones"("space_id", "target_date");

-- 6. project_updates: rename project_id -> space_id and point FK to spaces(id)
ALTER TABLE "public"."project_updates" DROP CONSTRAINT IF EXISTS "fk_project_updates_project_id";
DROP INDEX IF EXISTS "idx_project_updates_timeline";
ALTER TABLE "public"."project_updates" RENAME COLUMN "project_id" TO "space_id";
ALTER TABLE "public"."project_updates" ADD CONSTRAINT "fk_project_updates_space_id" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS "idx_project_updates_timeline" ON "public"."project_updates"("space_id", "created_at" DESC);
