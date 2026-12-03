-- 043 — which poster an event on file keeps, picked on the draft's card
--
-- A poster draft's card that is the parish's own event already on file
-- (drafts.mjs matchOnFile) filled in only what the event lacked, so an event
-- with a poster kept it and the draft's was dropped. Kevin, 1 Dec 2026, on
-- St Nicholas, Punchbowl's Night Markets: the card shows both posters, and a
-- person picks which stays ("Let me pick on the card"). This is the pick: the
-- event's id when the draft's poster goes on in place of its own
-- (admin.mjs publishOnFile), NULL to keep the one on file.
--
-- A new nullable column, appended, so applying this before the merge is safe:
-- nothing deployed names it yet. The Worker adds it itself if it is missing
-- (drafts.mjs ensureDraftTables).

ALTER TABLE draft_events ADD COLUMN replace_poster_of INTEGER;
