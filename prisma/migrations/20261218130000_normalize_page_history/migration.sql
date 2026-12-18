-- Normalize the Pages history domain and add the page integration link tables.
--
-- Idempotent on purpose: environments diverged (e.g. production already has
-- history_blobs, local did not), so every statement is safe to re-run.
-- Destructive column drops are guarded and abort if the table holds data, because
-- the legacy `files` JSON snapshots would need an explicit backfill first.

-- ── Safety guard: legacy snapshot columns must be empty before they are dropped ──
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'page_snapshots' AND column_name = 'files'
  ) AND EXISTS (SELECT 1 FROM "page_snapshots" LIMIT 1) THEN
    RAISE EXCEPTION 'page_snapshots has rows using the legacy "files" JSON layout; backfill page_snapshot_files before applying this migration';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'page_snapshot_labels' AND column_name = 'version'
  ) AND EXISTS (SELECT 1 FROM "page_snapshot_labels" LIMIT 1) THEN
    RAISE EXCEPTION 'page_snapshot_labels has rows using the legacy layout; migrate them before applying this migration';
  END IF;
END $$;

-- ── history_blobs ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "history_blobs" (
    "content_hash" CHAR(64) NOT NULL,
    "content" TEXT,
    "size_bytes" INTEGER NOT NULL DEFAULT 0,
    "in_storage" BOOLEAN NOT NULL DEFAULT false,
    "storage_key" VARCHAR(512),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "history_blobs_pkey" PRIMARY KEY ("content_hash")
);

-- ── page_snapshots: move from JSON `files` to normalized page_snapshot_files ──
ALTER TABLE "page_snapshots" ADD COLUMN IF NOT EXISTS "total_bytes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "page_snapshots"
  DROP COLUMN IF EXISTS "files",
  DROP COLUMN IF EXISTS "in_storage",
  DROP COLUMN IF EXISTS "size_bytes",
  DROP COLUMN IF EXISTS "storage_key";

CREATE INDEX IF NOT EXISTS "idx_page_snapshots_compaction"
  ON "page_snapshots"("space_id", "is_automatic", "created_at");

-- ── page_snapshot_files ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "page_snapshot_files" (
    "id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "pathname" VARCHAR(512) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "is_root" BOOLEAN NOT NULL DEFAULT false,
    "entity_id" UUID,
    "content_hash" CHAR(64) NOT NULL,

    CONSTRAINT "page_snapshot_files_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_page_snapshot_files_blob_hash" ON "page_snapshot_files"("content_hash");
CREATE INDEX IF NOT EXISTS "idx_page_snapshot_files_pathname" ON "page_snapshot_files"("pathname");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_page_snapshot_files_snapshot_path" ON "page_snapshot_files"("snapshot_id", "pathname");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_page_snapshot_files_snapshot') THEN
    ALTER TABLE "page_snapshot_files"
      ADD CONSTRAINT "fk_page_snapshot_files_snapshot"
      FOREIGN KEY ("snapshot_id") REFERENCES "page_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_page_snapshot_files_blob') THEN
    ALTER TABLE "page_snapshot_files"
      ADD CONSTRAINT "fk_page_snapshot_files_blob"
      FOREIGN KEY ("content_hash") REFERENCES "history_blobs"("content_hash") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- ── page_snapshot_labels: drop denormalized columns, align foreign keys ───────
ALTER TABLE "page_snapshot_labels" DROP CONSTRAINT IF EXISTS "fk_page_snapshot_labels_page_space";
ALTER TABLE "page_snapshot_labels" DROP CONSTRAINT IF EXISTS "fk_page_snapshot_labels_snapshot_id";
ALTER TABLE "page_snapshot_labels"
  DROP COLUMN IF EXISTS "space_id",
  DROP COLUMN IF EXISTS "version";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_page_snapshot_labels_snapshot_same_page')
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_page_snapshot_labels_snapshot_page') THEN
    ALTER TABLE "page_snapshot_labels"
      RENAME CONSTRAINT "fk_page_snapshot_labels_snapshot_same_page" TO "fk_page_snapshot_labels_snapshot_page";
  END IF;
END $$;

-- ── page_reference_links ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "page_reference_links" (
    "id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "user_integration_id" UUID NOT NULL,
    "collection_id" VARCHAR(255) NOT NULL,
    "collection_name" VARCHAR(255) NOT NULL,
    "target_bib_file" VARCHAR(255) NOT NULL DEFAULT 'references.bib',
    "last_synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "page_reference_links_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "page_reference_links_page_id_idx" ON "page_reference_links"("page_id");
CREATE INDEX IF NOT EXISTS "page_reference_links_user_integration_id_idx" ON "page_reference_links"("user_integration_id");
CREATE UNIQUE INDEX IF NOT EXISTS "page_reference_links_page_id_user_integration_id_collection_key"
  ON "page_reference_links"("page_id", "user_integration_id", "collection_id");

-- ── page_github_links ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "page_github_links" (
    "id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "user_integration_id" UUID NOT NULL,
    "repo_full_name" VARCHAR(255) NOT NULL,
    "branch" VARCHAR(255) NOT NULL DEFAULT 'main',
    "last_synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "page_github_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "page_github_links_page_id_key" ON "page_github_links"("page_id");
CREATE INDEX IF NOT EXISTS "page_github_links_user_integration_id_idx" ON "page_github_links"("user_integration_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'page_reference_links_page_id_fkey') THEN
    ALTER TABLE "page_reference_links"
      ADD CONSTRAINT "page_reference_links_page_id_fkey"
      FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'page_reference_links_user_integration_id_fkey') THEN
    ALTER TABLE "page_reference_links"
      ADD CONSTRAINT "page_reference_links_user_integration_id_fkey"
      FOREIGN KEY ("user_integration_id") REFERENCES "user_integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'page_github_links_page_id_fkey') THEN
    ALTER TABLE "page_github_links"
      ADD CONSTRAINT "page_github_links_page_id_fkey"
      FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'page_github_links_user_integration_id_fkey') THEN
    ALTER TABLE "page_github_links"
      ADD CONSTRAINT "page_github_links_user_integration_id_fkey"
      FOREIGN KEY ("user_integration_id") REFERENCES "user_integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
