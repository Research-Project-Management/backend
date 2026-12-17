CREATE TABLE "project_closures" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "project_id" UUID NOT NULL,
  "summary" TEXT NOT NULL DEFAULT '',
  "outcomes" TEXT NOT NULL DEFAULT '',
  "deliverables" JSONB NOT NULL DEFAULT '[]',
  "closed_at" TIMESTAMPTZ(6),
  "closed_by_id" UUID,
  "reopened_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "project_closures_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_closures_project_id_key" UNIQUE ("project_id"),
  CONSTRAINT "fk_project_closures_project_id"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
