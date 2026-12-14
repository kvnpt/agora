-- 045 — groups: a row with a card, links and events, and no place of its own
--
-- Agora's rows were all places: a dot on the map, a distance, a city. Some
-- things people look for are not. The Orthodox Run Club and ACOY have a card,
-- links and events, and meet wherever each event says. Their card's map
-- follows them instead: the next event's place, else the last one's
-- (Kevin, 14 Dec 2026; public/shared/places.js groupPlace).
--
--   kind   'parish' (the default: a place people go to pray, monasteries
--          included) or 'body' (a group)
--
-- A body's stored lat/lng are never shown: every public read selects the pin
-- through pinSql (public/shared/parish-join.mjs), which says NULL for one.
-- lat/lng stay NOT NULL because SQLite cannot drop a NOT NULL without
-- rebuilding the table, and dropping `parishes` cascade-deletes parish_links
-- (README.md). One appended column costs nothing a later rebuild would undo.
--
-- Safe before the merge: an appended column with a default, which nothing
-- deployed names. The UPDATE marks the run club; deployed code ignores it.
--
-- Not idempotent: a second run fails on `duplicate column name: kind`, which
-- means it is already in. The UPDATE is safe to run again.

ALTER TABLE parishes ADD COLUMN kind TEXT NOT NULL DEFAULT 'parish';

UPDATE parishes SET kind = 'body' WHERE id = 'other-orthodox-run-club';
