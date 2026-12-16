-- Remove project settings that duplicate canonical columns or membership data.
UPDATE "projects"
SET "settings" = "settings" - ARRAY['identifier', 'cover', 'isPrivate', 'leadId']::text[]
WHERE jsonb_typeof("settings") = 'object'
  AND ("settings" ?| ARRAY['identifier', 'cover', 'isPrivate', 'leadId']);
