CREATE TYPE "WritingDocumentType" AS ENUM (
  'manuscript',
  'thesis',
  'report',
  'research_note',
  'project_document',
  'other'
);

ALTER TABLE "pages"
  ADD COLUMN "document_type" "WritingDocumentType" NOT NULL DEFAULT 'manuscript';
