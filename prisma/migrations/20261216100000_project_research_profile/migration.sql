-- Replace the old free-form project researchField setting with the structured
-- researchProfile shape while preserving existing values as controlled legacy
-- subfields.
UPDATE "projects"
SET "settings" = CASE
  WHEN jsonb_typeof("settings" -> 'researchProfile') = 'object' THEN
    "settings" - 'researchField'
  ELSE
    ("settings" - 'researchField') || jsonb_build_object(
      'researchProfile',
      jsonb_build_object(
        'domains', '[]'::jsonb,
        'subfields', jsonb_build_array(
          jsonb_build_object(
            'scheme', 'custom',
            'code', 'legacy',
            'label', btrim("settings" ->> 'researchField')
          )
        )
      )
    )
END
WHERE jsonb_typeof("settings") = 'object'
  AND "settings" ? 'researchField'
  AND jsonb_typeof("settings" -> 'researchField') = 'string'
  AND btrim("settings" ->> 'researchField') <> '';

UPDATE "projects"
SET "settings" = "settings" - 'researchField'
WHERE jsonb_typeof("settings") = 'object'
  AND "settings" ? 'researchField';
