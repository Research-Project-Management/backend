ALTER TABLE "pages"
  ALTER COLUMN "document_type" DROP NOT NULL,
  ALTER COLUMN "document_type" DROP DEFAULT;
