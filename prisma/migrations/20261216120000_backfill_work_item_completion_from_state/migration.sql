-- State group is the canonical Work Item lifecycle signal.
-- Keep the legacy completed flag as a synchronized projection for compatibility.
UPDATE "work_items" AS wi
SET "completed" = (wis."group" = 'completed')
FROM "work_item_states" AS wis
WHERE wi."state_id" = wis."id"
  AND wi."completed" IS DISTINCT FROM (wis."group" = 'completed');
