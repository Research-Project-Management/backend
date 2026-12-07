-- ============================================================================
-- Library Data Integrity, Partial Unique Indexes, pg_trgm & Full-Text Search
-- ============================================================================

-- 1. Enable pg_trgm for fast ILIKE / substring matching on full-text and bibliographic columns
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 2. Restore partial predicates dropped from baseline indexes (E-1)
DROP INDEX IF EXISTS "public"."uq_attachments_one_primary_per_item";
WITH ranked_primaries AS (
  SELECT "id",
         ROW_NUMBER() OVER (PARTITION BY "item_id" ORDER BY "updated_at" DESC, "created_at" DESC, "id" DESC) AS rn
  FROM "public"."attachments"
  WHERE "is_primary" = true AND "deleted_at" IS NULL
)
UPDATE "public"."attachments" a
SET "is_primary" = false
FROM ranked_primaries rp
WHERE a."id" = rp."id" AND rp.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_attachments_one_primary_per_item"
  ON "public"."attachments"("item_id")
  WHERE "is_primary" = true AND "deleted_at" IS NULL;

DROP INDEX IF EXISTS "public"."attachments_active_item_file_hash_uq";
WITH ranked_hashes AS (
  SELECT "id",
         ROW_NUMBER() OVER (PARTITION BY "item_id", "file_hash" ORDER BY "is_primary" DESC, "updated_at" DESC, "created_at" DESC, "id" DESC) AS rn
  FROM "public"."attachments"
  WHERE "deleted_at" IS NULL AND "file_hash" IS NOT NULL AND "file_hash" <> ''
)
UPDATE "public"."attachments" a
SET "file_hash" = ''
FROM ranked_hashes rh
WHERE a."id" = rh."id" AND rh.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "attachments_active_item_file_hash_uq"
  ON "public"."attachments"("item_id", "file_hash")
  WHERE "deleted_at" IS NULL AND "file_hash" <> '';

DROP INDEX IF EXISTS "public"."library_items_retracted_active_partial_idx";
CREATE INDEX IF NOT EXISTS "library_items_retracted_active_partial_idx"
  ON "public"."library_items"("space_id")
  WHERE "is_retracted" = true AND "deleted_at" IS NULL;

-- 3. Automatic maintenance of full_text_indexes.search_vector + backfill + trigram index (E-3)
CREATE OR REPLACE FUNCTION "public"."library_full_text_indexes_update_search_vector"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW."search_vector" := to_tsvector('english', COALESCE(NEW."text_content", ''));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "trg_full_text_indexes_search_vector" ON "public"."full_text_indexes";
CREATE TRIGGER "trg_full_text_indexes_search_vector"
  BEFORE INSERT OR UPDATE OF "text_content"
  ON "public"."full_text_indexes"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."library_full_text_indexes_update_search_vector"();

UPDATE "public"."full_text_indexes"
SET "search_vector" = to_tsvector('english', COALESCE("text_content", ''))
WHERE "search_vector" IS NULL;

CREATE INDEX IF NOT EXISTS "full_text_indexes_search_vector_idx"
  ON "public"."full_text_indexes"
  USING GIN ("search_vector" tsvector_ops);

CREATE INDEX IF NOT EXISTS "full_text_indexes_text_content_trgm_idx"
  ON "public"."full_text_indexes"
  USING GIN ("text_content" gin_trgm_ops);

-- 4. Conditional active DOI uniqueness per space (E-2): create unique partial index if clean, else supporting lookup index
DROP INDEX IF EXISTS "public"."library_items_space_lower_doi_active_idx";
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "public"."library_items"
    WHERE "deleted_at" IS NULL AND "doi" IS NOT NULL AND btrim("doi") <> ''
    GROUP BY "space_id", lower(btrim("doi"))
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "uq_library_items_space_lower_doi_active"
      ON "public"."library_items"("space_id", lower(btrim("doi")))
      WHERE "deleted_at" IS NULL AND "doi" IS NOT NULL AND btrim("doi") <> '';
  ELSE
    CREATE INDEX IF NOT EXISTS "library_items_space_lower_doi_active_idx"
      ON "public"."library_items"("space_id", lower(btrim("doi")))
      WHERE "deleted_at" IS NULL AND "doi" IS NOT NULL AND btrim("doi") <> '';
  END IF;
END;
$$;
