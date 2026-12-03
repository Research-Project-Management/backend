-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_doc_changes_doc_created" ON "doc_changes"("doc_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_doc_comments_doc_created_id" ON "doc_comments"("doc_id", "deleted_at", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_page_snapshot_labels_page_created" ON "page_snapshot_labels"("page_id", "created_at" DESC);
