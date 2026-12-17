-- Project lifecycle is represented only by Project.stateId.
-- ProjectUpdate is a narrative journal entry and must not carry a second status.
-- Repair legacy projects that lost their current state before the lifecycle was
-- made mandatory. Existing custom states are preferred; otherwise create Ideation.
INSERT INTO "project_states" (
  "id", "project_id", "name", "description", "color", "group",
  "sequence", "is_default", "created_at", "updated_at"
)
SELECT
  gen_random_uuid(),
  p."id",
  'Ideation',
  'Formulating research ideas, preliminary inquiry, hypothesis generation, and literature exploration.',
  '#64748b',
  'conception',
  0,
  true,
  NOW(),
  NOW()
FROM "projects" p
WHERE NOT EXISTS (
  SELECT 1 FROM "project_states" ps WHERE ps."project_id" = p."id"
);

UPDATE "projects" p
SET "state_id" = (
  SELECT ps."id"
  FROM "project_states" ps
  WHERE ps."project_id" = p."id"
  ORDER BY ps."is_default" DESC, ps."sequence" ASC, ps."created_at" ASC
  LIMIT 1
)
WHERE p."state_id" IS NULL;

ALTER TABLE "project_updates" DROP COLUMN "status";

DROP TYPE "ProjectUpdateStatus";
