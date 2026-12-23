-- 046 — a suggestion that knows its event
--
-- Somebody suggested an edit from one event's card, and all the parish's
-- keeper got was the words and "Open the parish": which event it was had to
-- be worked out, and the change made by hand (Kevin, 23 Dec 2026). Now the
-- suggestion carries the event it was made from, and what the words change
-- on it, so Notifications opens that event's own form with the change filled
-- in, for a person to check and save.
--
--   parish_suggestions.event_id  the event: "951", or a service's date, "34:2026-12-27"
--   parish_suggestions.changes   what the words change on it, read (JSON); NULL while unread
--   whatsapp_tickets.event_id    the same event, held with a suggestion being confirmed on WhatsApp
--
-- New nullable columns, appended, as d1/schema.sql has them last. Applying
-- this before the merge is safe: nothing deployed names them yet. (The Worker
-- also adds them itself where they are missing: ensureSuggestionsTable and
-- ensureWhatsappTables.)

ALTER TABLE parish_suggestions ADD COLUMN event_id TEXT;
ALTER TABLE parish_suggestions ADD COLUMN changes TEXT;
ALTER TABLE whatsapp_tickets ADD COLUMN event_id TEXT;
