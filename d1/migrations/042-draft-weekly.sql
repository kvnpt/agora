-- 042 — a draft card held every week
--
-- Kevin, 1 Dec 2026: St John the Baptist, Croydon Park's Christmas
-- fundraiser, every Sunday in December, was read as one date, and the card
-- could not be made to repeat. The date's Weekly pill now turns the card into
-- a weekly rule where it stands, with a last date; Publish adds it to the
-- timetable (schedules) instead of making an event.
--
-- repeats:      'weekly', or NULL for the usual one date.
-- repeat_until: the last date it is held ('YYYY-MM-DD'), NULL running on.
-- Two new nullable columns, appended, so applying this before the merge is
-- safe: nothing deployed names them yet. The Worker adds them itself if they
-- are missing (drafts.mjs ensureDraftTables).

ALTER TABLE draft_events ADD COLUMN repeats TEXT;
ALTER TABLE draft_events ADD COLUMN repeat_until TEXT;
