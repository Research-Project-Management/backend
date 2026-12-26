-- Personal Space is a required scope for every active user.
-- Use the database-generated UUID; user_id is ownership, never the Space identity.
INSERT INTO "public"."spaces" ("id", "type", "owner_user_id", "created_at", "updated_at")
SELECT md5(u."id"::text || clock_timestamp()::text)::uuid,
       'personal'::"public"."SpaceType",
       u."id",
       now(),
       now()
FROM "public"."users" AS u
WHERE u."deleted_at" IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "public"."spaces" AS s
    WHERE s."owner_user_id" = u."id"
      AND s."type" = 'personal'::"public"."SpaceType"
  );
