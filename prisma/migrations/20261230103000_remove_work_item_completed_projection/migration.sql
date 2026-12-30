-- WorkItemState.group is the canonical lifecycle source.
-- Normalize the legacy projection before removing it so this migration is
-- safe on databases that still contain historical mismatches.
UPDATE "work_items" AS wi
SET "completed" = (wis."group" = 'completed')
FROM "work_item_states" AS wis
WHERE wis."id" = wi."state_id"
  AND wi."completed" IS DISTINCT FROM (wis."group" = 'completed');

DROP INDEX IF EXISTS "work_items_space_id_completed_deleted_at_idx";
ALTER TABLE "work_items" DROP COLUMN IF EXISTS "completed";
