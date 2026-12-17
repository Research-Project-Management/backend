-- Normalize the project module contract. The Pages domain remains `pages`; the
-- user-facing shell label is Writing.
ALTER TABLE "projects"
  ALTER COLUMN "modules"
  SET DEFAULT ARRAY['overview', 'analytics', 'work-items', 'milestones', 'pages', 'chat']::TEXT[];

-- Normalize the only legacy keys currently emitted by the baseline schema.
UPDATE "projects"
SET "modules" = ARRAY(
  SELECT CASE value
    WHEN 'work_items' THEN 'work-items'
    WHEN 'messages' THEN 'chat'
    ELSE value
  END
  FROM unnest("modules") AS module(value)
)
WHERE 'work_items' = ANY("modules") OR 'messages' = ANY("modules");
