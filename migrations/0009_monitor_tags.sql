-- Free-form tags per monitor (comma-separated, normalized lowercase).
-- Power the dashboard tag filter; no extra tables or infra.
ALTER TABLE monitors ADD COLUMN tags TEXT NOT NULL DEFAULT '';
