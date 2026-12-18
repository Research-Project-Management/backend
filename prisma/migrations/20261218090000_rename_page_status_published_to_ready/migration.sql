-- `published` described storage readiness, not external scholarly publication.
-- Rename the enum value without changing existing Page rows.
ALTER TYPE "PageStatus" RENAME VALUE 'published' TO 'ready';
