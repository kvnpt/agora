-- 044 — a message with a cancellation
--
-- Cancelling St George's Family Day Retreat (event 939, 5 Dec 2026), there
-- was nowhere to say why: the parish's notice went into the description by
-- hand, and the card drew it blurred under "This event has been cancelled".
-- Now Cancel offers a message, and the card shows it in place of the
-- description, which stays what the event was.
--
--   events.cancel_note              a cancelled one-off's message
--   schedule_overrides.cancel_note  a cancelled date of a service's message
--
-- New nullable columns, appended, as d1/schema.sql has them last. Applying
-- this before the merge is safe: nothing deployed names them yet.

ALTER TABLE events ADD COLUMN cancel_note TEXT;
ALTER TABLE schedule_overrides ADD COLUMN cancel_note TEXT;
