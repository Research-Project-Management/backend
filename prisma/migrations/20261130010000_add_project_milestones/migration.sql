-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "MilestoneStatus" AS ENUM ('active', 'completed', 'cancelled');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "project_milestones" (
  "id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "name" VARCHAR(150) NOT NULL,
  "description" TEXT DEFAULT '',
  "target_date" DATE,
  "status" "MilestoneStatus" NOT NULL DEFAULT 'active',
  "sequence" INTEGER NOT NULL DEFAULT 0,
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "project_milestones_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "work_items" ADD COLUMN IF NOT EXISTS "milestone_id" UUID;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_project_milestones_project_seq" ON "project_milestones"("project_id", "sequence");
CREATE INDEX IF NOT EXISTS "idx_project_milestones_target_date" ON "project_milestones"("project_id", "target_date");
CREATE INDEX IF NOT EXISTS "idx_work_items_milestone_id" ON "work_items"("milestone_id");

-- AddForeignKey
ALTER TABLE "project_milestones" ADD CONSTRAINT "fk_project_milestones_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "project_milestones" ADD CONSTRAINT "fk_project_milestones_created_by_id" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_milestone_id_fkey" FOREIGN KEY ("milestone_id") REFERENCES "project_milestones"("id") ON DELETE SET NULL ON UPDATE CASCADE;
