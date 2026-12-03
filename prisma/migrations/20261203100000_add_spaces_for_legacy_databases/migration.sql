DO $$
BEGIN
  CREATE TYPE "public"."SpaceType" AS ENUM ('personal', 'project');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "public"."spaces" (
  "id" UUID NOT NULL,
  "type" "public"."SpaceType" NOT NULL,
  "owner_user_id" UUID,
  "project_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "spaces_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_spaces_owner_user_id"
  ON "public"."spaces"("owner_user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_spaces_project_id"
  ON "public"."spaces"("project_id");
CREATE INDEX IF NOT EXISTS "idx_spaces_type"
  ON "public"."spaces"("type");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_spaces_owner_user_id'
      AND conrelid = '"public"."spaces"'::regclass
  ) THEN
    ALTER TABLE "public"."spaces"
      ADD CONSTRAINT "fk_spaces_owner_user_id"
      FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_spaces_project_id'
      AND conrelid = '"public"."spaces"'::regclass
  ) THEN
    ALTER TABLE "public"."spaces"
      ADD CONSTRAINT "fk_spaces_project_id"
      FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

INSERT INTO "public"."spaces" (
  "id", "type", "owner_user_id", "project_id", "created_at", "updated_at"
)
SELECT
  "id", 'personal'::"public"."SpaceType", "id", NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "public"."users"
ON CONFLICT DO NOTHING;

INSERT INTO "public"."spaces" (
  "id", "type", "owner_user_id", "project_id", "created_at", "updated_at"
)
SELECT
  "id", 'project'::"public"."SpaceType", NULL, "id", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "public"."projects"
ON CONFLICT DO NOTHING;
