-- Canonical invariant: the Personal Space id is the owner's User id.
-- This is a persisted Space identity, not a request-time userId fallback.
DO $$
DECLARE
  legacy RECORD;
  ref RECORD;
BEGIN
  FOR legacy IN
    SELECT id, owner_user_id
    FROM "public"."spaces"
    WHERE type = 'personal'::"public"."SpaceType"
      AND owner_user_id IS NOT NULL
      AND id <> owner_user_id
  LOOP
    UPDATE "public"."spaces"
    SET owner_user_id = NULL
    WHERE id = legacy.id;

    INSERT INTO "public"."spaces" (id, type, owner_user_id, created_at, updated_at)
    VALUES (legacy.owner_user_id, 'personal'::"public"."SpaceType", legacy.owner_user_id, now(), now())
    ON CONFLICT (id) DO NOTHING;

    FOR ref IN
      SELECT ns.nspname AS schema_name, nt.relname AS table_name, na.attname AS column_name
      FROM pg_constraint c
      JOIN pg_class nt ON nt.oid = c.conrelid
      JOIN pg_namespace ns ON ns.oid = nt.relnamespace
      JOIN LATERAL unnest(c.conkey) AS key(attnum) ON true
      JOIN pg_attribute na ON na.attrelid = nt.oid AND na.attnum = key.attnum
      WHERE c.contype = 'f'
        AND c.confrelid = 'public.spaces'::regclass
        AND array_length(c.conkey, 1) = 1
        AND nt.oid <> 'public.spaces'::regclass
    LOOP
      EXECUTE format(
        'UPDATE %I.%I SET %I = $1 WHERE %I = $2',
        ref.schema_name, ref.table_name, ref.column_name, ref.column_name
      ) USING legacy.owner_user_id, legacy.id;
    END LOOP;

    DELETE FROM "public"."spaces" WHERE id = legacy.id;
  END LOOP;
END $$;
