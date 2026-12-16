-- Add an explicit research lead without changing the immutable project creator.
ALTER TABLE "projects" ADD COLUMN "lead_user_id" UUID;

CREATE INDEX "idx_projects_lead_user_id" ON "projects"("lead_user_id");

ALTER TABLE "projects"
  ADD CONSTRAINT "fk_projects_lead_user_id"
  FOREIGN KEY ("lead_user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing projects start with their creator as the lead where possible.
UPDATE "projects"
SET "lead_user_id" = "created_by_id"
WHERE "lead_user_id" IS NULL;
