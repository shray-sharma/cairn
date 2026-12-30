-- Late-night reasons became editable (2026-12-14): answers store the reason's text, not an id.
-- Renames only; nothing is removed. Tags are a JSON array of strings, e.g. ["work"].
UPDATE `checkins` SET `tags` =
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(`tags`,
    '"gaming"', '"Gaming"'),
    '"scrolling"', '"Scrolling"'),
    '"work"', '"Work"'),
    '"cant_sleep"', '"Can''t sleep"'),
    '"other"', '"Other"')
WHERE `tags` IS NOT NULL;
