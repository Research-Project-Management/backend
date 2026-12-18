-- Writing document type was not part of the canonical Page model.
ALTER TABLE "pages" DROP COLUMN IF EXISTS "document_type";
DROP TYPE IF EXISTS "WritingDocumentType";
