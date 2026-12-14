-- Agora — D1 baseline schema
--
-- Replaces the 29 sequential user_version migrations in db.js with the end
-- state they arrived at, minus everything the WhatsApp ingestor and the AI
-- vision pipeline needed. Seven tables survive; two have since been added,
-- for the jurisdiction colour overrides and a parish's own short links.
--
-- Apply with:
--   wrangler d1 execute agora --remote --file=d1/schema.sql
--
-- DESIGN NOTE — local time vs UTC. This split is deliberate; see
-- docs/cloudflare-migration.md. Recurrence rules (schedules.start_time,
-- schedule_overrides.patch_*_time) store LOCAL wall-clock time plus the
-- parish's IANA zone, because for a recurring service the wall clock is the
-- invariant — a 9am liturgy stays 9am across a DST boundary. One-off events
-- store UTC, because there the instant is the intent. Do not "fix" the former
-- into the latter; it introduces an hour of drift twice a year.

-- ─────────────────────────────────────────────────────────────────────────
-- parishes
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE parishes (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  full_name        TEXT,
  jurisdiction     TEXT NOT NULL CHECK(jurisdiction IN
                     ('antiochian','greek','serbian','russian','romanian','macedonian','other')),
  address          TEXT,
  lat              REAL NOT NULL,
  lng              REAL NOT NULL,

  -- IANA zone. orthodoxy.au covers Oceania, where offsets and DST rules differ
  -- per state: Perth +08:00 no DST, Brisbane +10:00 no DST, Adelaide +09:30/
  -- +10:30, Auckland +12:00/+13:00 switching on different dates to Sydney.
  -- start_time on a schedule is meaningless without this.
  timezone         TEXT NOT NULL DEFAULT 'Australia/Sydney',

  website          TEXT,
  phone            TEXT,
  email            TEXT,
  logo_path        TEXT,
  acronym          TEXT,
  chant_style      TEXT,

  -- Patronal feast, as the parish itself states it ("26th October"). Free text
  -- on purpose: jurisdictions split across Old and New Calendar, so this is the
  -- parish's own answer, not a date Agora computes or resolves to a year.
  feast_day        TEXT,
  languages        TEXT NOT NULL DEFAULT '["English"]',
  -- No colour: a parish wears its jurisdiction's (jurisdiction_colors below,
  -- over public/shared/jurisdiction-colors.js). `color` was dropped in 026.
  live_url         TEXT,

  -- Payment deep links: /<acronym>/donate|raffle|payment|gala 302 to these.
  -- Any OTHER short link a parish hands out is a `parish_links` row instead —
  -- these four have columns because they were the four every parish was asked
  -- for, not because the list is closed.
  donation_url     TEXT,
  raffle_url       TEXT,
  payment_url      TEXT,
  gala_url         TEXT,

  -- Provenance: where this parish's details came from, when WE last read that
  -- source, and — separately — whether a person has ever confirmed the row.
  -- The first three are the same trio `schedules` carries, and are shown the
  -- same way: see info_checked_at below.
  info_source_type TEXT CHECK(info_source_type IN ('website','person','import')),
  info_source_ref  TEXT,   -- the URL, or a person as "First L."

  -- What to CALL that source, because a URL is not a name. The ref for a
  -- directory-imported parish is a hundred characters of path
  -- ("orthodox-world.org/en/i/24479/australia/new-south-wales/croydon/..."),
  -- which answers "where did this come from" only if you read URLs for a
  -- living. This is the short label to show instead: "Greek Orthodox
  -- Archdiocese of Australia", "Parish website", "OpenStreetMap".
  --
  -- It names the SOURCE, not the parish, so parishes from one directory share
  -- one name — that is the point, since it makes a jurisdiction's whole import
  -- legible at a glance and a stale source findable in one query.
  info_source_name TEXT,

  -- When WE last read that source. Not when the source last changed, and not a
  -- claim that the details are right — `schedules.source_checked_at` carries the
  -- same reasoning at length, and this is deliberately the same field for the
  -- same reason. A parish's address is a claim about the present that nothing
  -- in the row expires: an address entered in 2019 renders exactly as
  -- confidently as one read this morning unless something says how old it is.
  -- This is that something, and the sheet renders it as "Updated 3 months ago
  -- · Greek Archdiocese" under the parish's details.
  --
  -- Every writer stamps it: a directory import writes the moment it read the
  -- directory, and an admin editing the source in the parish sheet writes the
  -- date they looked.
  info_checked_at TEXT,

  -- When a PERSON confirmed this row against the place itself — not a scrape,
  -- however recent. It is deliberately NOT info_checked_at: every import
  -- stamps that one, so a guard on it would freeze every row after the first
  -- run. This is the guard scripts/parish-import.mjs uses to refuse to move a
  -- pin somebody has stood in front of, which is what stopped a re-geocode
  -- shifting a confirmed parish 784m (docs/parish-ingestion.md).
  --
  -- Nothing renders it. It is a fact about the row, not about the source, and
  -- the provenance line above speaks only for the source.
  info_verified_at TEXT,

  -- Who last edited this row, and when.
  --
  -- Anonymous rows were fine while one person had a login. With several, "is
  -- this address newer than the scrape, and who says so" becomes the question
  -- asked of every field, and nothing could answer it — adminIdentity() existed
  -- and was called from nowhere.
  --
  -- Distinct from info_source_*, which is about the SOURCE: that says a parish
  -- website published this and when we last read it. This says which of us
  -- typed it in. A scrape writes the first and never the second, because a
  -- scrape is not a person.
  updated_at  TEXT,
  updated_by  TEXT,

  -- The parish's own entry on Google Maps, as a link, when somebody has picked
  -- it. NULL means none was picked and the sheet's Google Maps button opens the
  -- pin (lat/lng) instead.
  --
  -- A place entry is worth more than the coordinates it sits on: it carries the
  -- church's name, photos, and the entrance Google routes to, where a bare pin
  -- opens as "dropped pin" in a car park. Chosen in the sheet's edit mode from
  -- a Places search (POST /api/admin/places) or pasted as a link.
  --
  -- Last, because it arrived by ALTER (d1/migrations/015) and ALTER appends.
  maps_url    TEXT,

  -- Where this parish's details and times come from — public/shared/read-from.js.
  --   directory  the jurisdiction directory import may write it (the stopgap)
  --   website    its own website / PDF / calendar may; the directory may not
  --   hand       a person keeps it; nothing automated writes to it
  -- Replaced the info_overrides rulings as the thing an import asks. Last,
  -- because it arrived by ALTER (d1/migrations/017) and ALTER appends.
  read_from   TEXT NOT NULL DEFAULT 'directory' CHECK(read_from IN ('directory','website','hand')),

  -- What the row is (d1/migrations/045). 'parish' is a place people go to
  -- pray, monasteries included. 'body' is a group with a card, links and
  -- events of its own but no place of its own: an inter-parish youth body
  -- (ACOY), a run club. Its lat/lng stay stored (NOT NULL, and rebuilding
  -- this table would cascade-delete parish_links) and nothing public reads
  -- them: every public read selects the pin through pinSql
  -- (public/shared/parish-join.mjs), which says NULL for a body. Its card's
  -- map follows its events instead (public/shared/places.js groupPlace). No CHECK,
  -- so another kind costs no rebuild: the routes say what they take.
  kind        TEXT NOT NULL DEFAULT 'parish'
);

-- Sentinel parish for events whose parish is unknown.
INSERT INTO parishes (id, name, jurisdiction, address, lat, lng, info_source_type, info_source_ref)
VALUES ('_unassigned', 'Unassigned / Unknown Parish', 'other', 'Sydney NSW',
        -33.8688, 151.2093, 'import', 'schema baseline');

-- ─────────────────────────────────────────────────────────────────────────
-- schedules — recurrence RULES, never occurrences
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE schedules (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id      TEXT NOT NULL REFERENCES parishes(id),
  day_of_week    INTEGER NOT NULL CHECK(day_of_week BETWEEN 0 AND 6),  -- 0=Sun
  start_time     TEXT NOT NULL,   -- 'HH:MM' LOCAL to parishes.timezone
  end_time       TEXT,            -- 'HH:MM' LOCAL
  title          TEXT NOT NULL,
  event_type     TEXT NOT NULL DEFAULT 'liturgy',
  active         INTEGER NOT NULL DEFAULT 1,
  languages      TEXT,

  -- NULL = every matching weekday. Otherwise a comma-separated subset of
  -- first,second,third,fourth,last — see recurrence.js.
  week_of_month  TEXT,

  -- Genuinely simultaneous services never collapse into one another in the
  -- read-path dedup (routes/events.js partitionKey).
  concurrent     INTEGER NOT NULL DEFAULT 0,

  hide_live      INTEGER NOT NULL DEFAULT 0,
  parish_scoped  INTEGER NOT NULL DEFAULT 0,
  effective_from TEXT,   -- 'YYYY-MM-DD' local; NULL = open-ended
  effective_to   TEXT,

  -- Where this rule meets, when that is not the parish's own address.
  --
  -- NULL means the parish address, which is the usual case and the reason this
  -- is not NOT NULL. A parish without its own building is the reason it exists
  -- at all: Good Shepherd serves in a university religious centre and the
  -- Sunshine Coast parish in a borrowed Anglican church, and a parish that has
  -- a building still holds a weekday service in a hall down the road, a
  -- monthly liturgy at a cemetery chapel, or a Vespers at another parish.
  --
  -- It is the same field `events.location_override` is, and an occurrence-level
  -- `schedule_overrides.patch_location_override` still wins over it: the rule
  -- says where the service normally is, the override says where it is this
  -- once. project.mjs resolves the three in that order.
  --
  -- Text, not coordinates. The pin stays the parish's — an address here is for
  -- a reader to find the door, and geocoding every rule would put a second
  -- class of unverified pin on the map for no gain.
  location_override TEXT,

  -- Where this rule came from, and when we last read it there.
  --
  -- A recurrence rule is a claim about the FUTURE, and unlike a scraped event it
  -- never expires on its own: "Sundays 9am" keeps projecting cards forever,
  -- looking exactly as current on the day the parish changes its times as it did
  -- the day it was entered. There is no signal in the row itself that anyone has
  -- looked since. These three are that signal, and each answers a different
  -- question: the name is who says so, the ref is where to check, and the
  -- timestamp is how long ago we looked.
  --
  -- `source_checked_at` is OUR READ, not the source's own last-modified date.
  -- That is the weaker claim and the only honest one: a page's modified date is
  -- the publisher's assertion about itself, and a parish that changes its times
  -- without touching the page would carry a date saying the times are current.
  -- What we can actually vouch for is when we looked. This records freshness,
  -- never veracity.
  --
  -- Parishes carry the same three as info_source_name/_ref/_verified_at. They
  -- are separate here on purpose: a parish's address and its service times go
  -- stale independently and are very often published in different places.
  source_name       TEXT,
  source_ref        TEXT,
  source_checked_at TEXT,   -- ISO 8601 UTC, when WE last read the source

  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),

  -- As on parishes: which of US last edited the rule, as opposed to which
  -- source the rule came from. source_* is the claim's origin; these two are
  -- the edit's author.
  --
  -- After created_at rather than beside the other metadata, for the reason
  -- schedule_overrides.source gives at length: these arrived by ALTER TABLE
  -- (d1/migrations/009) and ALTER can only append, so a database migrated
  -- forward and one built from this file have to agree down to column order.
  updated_at        TEXT,
  updated_by        TEXT,

  -- The fortnight. NULL = not a fortnightly rule, and every week that
  -- week_of_month allows. 'a' or 'b' = alternate weeks, forever.
  --
  -- `week_of_month` was the only qualifier a rule had and it cannot spell a
  -- fortnight. docs/parish-ingestion.md records the cost: Coburg's Compline and
  -- its Youth Group both alternate with St Vasilios Brunswick, and both rules
  -- were dropped rather than written as month positions that would put a
  -- service at Coburg on the Tuesdays it is at Brunswick.
  --
  -- A PARITY, NOT A START DATE. Calendar apps anchor a fortnight to its first
  -- occurrence; there is nowhere here to put one. `effective_from` is a
  -- validity window — "this rule has been true since" — and making it double as
  -- the phase would mean recording a rule's history moved which week the
  -- service falls on. A parity is a property of the date instead, which is what
  -- the lens wants: no anchor, and right looking backwards as well as forwards,
  -- which a deep link to a date years ago needs.
  --
  -- Which weeks are A is public/shared/recurrence.mjs, per ISO year through
  -- 2126 and generated so the alternation carries across a 53-week year. It is
  -- mutually exclusive with week_of_month — the two together over-constrain —
  -- and that is enforced in the routes, not by a CHECK, because adding one
  -- would mean rebuilding `schedules` and schedule_overrides references it ON
  -- DELETE CASCADE. See d1/migrations/014.
  week_parity       TEXT,    -- NULL | 'a' | 'b'

  -- The rule's own flyer and words, for something that happens every week and
  -- has a poster saying so: "Church Choir Practice, every Tuesday 7pm, all are
  -- welcome". Every occurrence shows them unless its override says otherwise
  -- (project.mjs). A BULLETIN never goes here — it is for a period, and lives
  -- on the occurrences it covers (patch_poster_path). d1/migrations/021.
  poster_path       TEXT,
  description       TEXT,

  -- Where, when it is not the parish's own church (migration 023): at ANOTHER
  -- parish on file (the venue's own name, address and pin), or at a place of
  -- its own — location_override's words and this pin, which the map draws
  -- as a square marker of its own.
  location_parish_id TEXT,
  location_lat      REAL,
  location_lng      REAL,

  -- The line under the title on every date (migration 030): "Men's Group" is
  -- the title and "St Joseph the Betrothed" what it is under. A date's own
  -- (schedule_overrides.patch_feast, that day's saint or topic) wins over it.
  feast             TEXT
);

CREATE INDEX idx_schedules_parish ON schedules(parish_id);
CREATE INDEX idx_schedules_active ON schedules(active);

-- ─────────────────────────────────────────────────────────────────────────
-- events — one-off, stored occurrences (adapter-scraped or hand-entered)
--
-- Schedule occurrences are NOT stored here. They are projected at read time by
-- schedule-expand.js and carry synthetic ids of the form "scheduleId:YYYY-MM-DD".
-- routes/events.js guards this table with `source_adapter != 'schedule'`.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE events (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id         TEXT NOT NULL REFERENCES parishes(id),
  source_adapter    TEXT NOT NULL,
  schedule_id       INTEGER REFERENCES schedules(id),
  title             TEXT NOT NULL,
  description       TEXT,
  start_utc         TEXT NOT NULL,   -- a real instant; the intent IS the moment
  end_utc           TEXT,
  location_override TEXT,
  lat               REAL,
  lng               REAL,
  event_type        TEXT NOT NULL DEFAULT 'other',
  source_url        TEXT,
  source_hash       TEXT,            -- dedup key; UNIQUE below makes re-scrapes idempotent

  -- 'replaced' is set by the combine flow, not by moderation. 'pending_review'
  -- is gone with the AI pipeline that was its only producer.
  status            TEXT NOT NULL DEFAULT 'approved'
                      CHECK(status IN ('approved','replaced','cancelled','hidden','rejected')),
  mutation_type     TEXT NOT NULL DEFAULT 'scheduled',

  languages         TEXT,
  poster_path       TEXT,
  hide_live         INTEGER NOT NULL DEFAULT 0,
  parish_scoped     INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),

  -- Where, when it is not the parish's own church (migration 023): at ANOTHER
  -- parish on file (the venue's own name, address and pin), or at a place of
  -- its own — location_override's words and this pin, which the map draws
  -- as a square marker of its own.
  -- lat/lng above stay what distance is measured from: the venue's, when
  -- there is one.
  location_parish_id TEXT,
  location_lat      REAL,
  location_lng      REAL,

  -- The line under the title (migration 030): the saint or feast the date
  -- commemorates, or a talk's topic. "Matins and Divine Liturgy" is the title
  -- and "Holy Protection of the Theotokos" this. Before 030 a one-off had no
  -- such line, so publishing glued it on: "Matins and Divine Liturgy — …".
  feast             TEXT,

  -- What a cancelled event says in place of its description (migration 044):
  -- why, or where to go instead. Its own column, so the description stays
  -- what the event was, and Uncancel clears it. Read only while 'cancelled'.
  cancel_note       TEXT
);

-- Multiple NULLs are permitted by SQLite, so hand-entered events without a
-- source_hash don't collide. Re-running a scrape updates rather than duplicates.
CREATE UNIQUE INDEX idx_events_source_hash ON events(source_hash);
CREATE INDEX idx_events_parish   ON events(parish_id);
CREATE INDEX idx_events_start    ON events(start_utc);
CREATE INDEX idx_events_status   ON events(status);
CREATE INDEX idx_events_schedule ON events(schedule_id);

-- ─────────────────────────────────────────────────────────────────────────
-- schedule_overrides — the exception store for the date lens
--
-- One row per (schedule, occurrence date) that departs from the rule. Nothing
-- disappears: every occurrence in a window still emits exactly one instance,
-- and an override only changes how it renders.
--   modified  -> patched instance (mutation_type 'adapted')
--   cancelled -> CANCELLED tombstone, still visible
--   combined  -> tombstone linking to the combining event
--   hidden    -> dropped from the default filter; not a tombstone
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE schedule_overrides (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id             INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  occurrence_date         TEXT NOT NULL,   -- 'YYYY-MM-DD' LOCAL to the parish; join key
  kind                    TEXT NOT NULL CHECK(kind IN ('modified','cancelled','combined','hidden')),

  patch_title             TEXT,
  patch_start_time        TEXT,            -- 'HH:MM' LOCAL
  patch_end_time          TEXT,            -- 'HH:MM' LOCAL
  patch_event_type        TEXT,
  patch_languages         TEXT,
  patch_feast             TEXT,
  patch_description       TEXT,
  patch_location_override TEXT,
  patch_hide_live         INTEGER,
  patch_parish_scoped     INTEGER,

  combined_into_event_id  INTEGER REFERENCES events(id) ON DELETE CASCADE,

  note                    TEXT,

  created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),

  -- Who decided this. 'human' or 'adapter:<id>'.
  --
  -- An adapter may cancel an occurrence a source has stopped publishing, and
  -- must withdraw that cancellation when it reappears — so its own rows have to
  -- be findable. A person's never are: UNIQUE below means writing over one
  -- replaces it, and a deliberate cancellation silently undone by a scrape is
  -- the worst outcome this table has.
  --
  -- Last, not beside the other metadata, because ALTER TABLE ADD COLUMN can
  -- only append: a database migrated with d1/migrations/001 and one created
  -- from this file must come out identical, down to column order.
  source                  TEXT NOT NULL DEFAULT 'human',

  -- Which person, when `source` is 'human'. Null for one the machine wrote:
  -- applyTombstones cancels services from absence, and attributing that to
  -- whoever happened to be signed in would be a lie.
  --
  -- After `source` for the same reason `source` is after `updated_at`: it
  -- arrived later, by ALTER (d1/migrations/009), and ALTER appends.
  updated_by              TEXT,

  -- A poster for THIS occurrence, as '/posters/<key>' in R2.
  --
  -- Unlike every other patch_* above it has nothing to fall back to: a RULE has
  -- no poster, because a weekly liturgy does not have a flyer. So this is not
  -- "the rule's value, overridden" — it is the only place an occurrence's
  -- poster can live, and NULL means there isn't one rather than "inherit".
  --
  -- Last, by the same append rule as `source` and `updated_by` above: it
  -- arrived by ALTER (d1/migrations/012) and ALTER appends.
  patch_poster_path       TEXT,
  -- This date's venue, as a unit with patch_location_override (migration 023):
  -- an override that names any part of a place names all of it.
  patch_location_parish_id TEXT,
  patch_location_lat      REAL,
  patch_location_lng      REAL,
  -- A 'combined' date held at a date of another service rather than at an
  -- event (migration 041): St Spyridon's Liturgy on the 25th, held at St
  -- Catherine's Liturgy that day. Set together, or neither; an override names
  -- an event (combined_into_event_id) or a date, never both.
  combined_into_schedule_id INTEGER REFERENCES schedules(id) ON DELETE CASCADE,
  combined_into_date      TEXT,
  -- What a cancelled date says in place of its description (migration 044),
  -- as events.cancel_note. Not a patch_*: a rule has none to fall back to.
  -- Not `note` above either, which is the machine's own (an adapter's
  -- "Absent from …") and never shown.
  cancel_note             TEXT,

  UNIQUE(schedule_id, occurrence_date)
);

CREATE INDEX idx_overrides_schedule ON schedule_overrides(schedule_id);
CREATE INDEX idx_overrides_combined ON schedule_overrides(combined_into_event_id);
CREATE INDEX idx_overrides_date     ON schedule_overrides(occurrence_date);
CREATE INDEX idx_overrides_combined_occ ON schedule_overrides(combined_into_schedule_id, combined_into_date);

-- ─────────────────────────────────────────────────────────────────────────
-- schedule_breaks — a stretch of dates a service is not running
--
-- A parish shut between Christmas and Theophany, a hall closed for works, a
-- priest away for a month. This is to a RANGE what schedule_overrides is to a
-- DATE, and the reason it is not just a range of those rows: a six-week break
-- on a daily rule would be forty-two of them, editing the window would mean
-- deleting and rewriting them, UNIQUE(schedule_id, occurrence_date) would
-- clobber any per-date override already there, and nothing would record that
-- the forty-two were ONE decision with one reason.
--
-- It renders. project.mjs gives a covered occurrence status 'break' and
-- is_tombstone 1, filterByStatus passes it, and the card reads BREAK with the
-- note under it — the same bargain cancellation makes, for the same reason:
-- somebody who would otherwise turn up at church is told, rather than finding
-- the service quietly absent. It is NOT 'hidden', which is for something that
-- should never have been published.
--
-- Living outside schedule_overrides also makes it immune to tombstone.mjs,
-- which withdraws an adapter's cancellation when a service reappears in a
-- scrape. A break is a person's decision about the future, and a scrape that
-- cannot see it must not be able to lift it.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE schedule_breaks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id   TEXT NOT NULL REFERENCES parishes(id),

  -- NULL = every rule at this parish, which is the common case: a parish
  -- shutting for Christmas shuts all of it, and naming each rule would be a row
  -- per service and one of them forgotten. Set = that one rule.
  schedule_id INTEGER REFERENCES schedules(id) ON DELETE CASCADE,

  -- 'YYYY-MM-DD' LOCAL to the parish, inclusive at both ends — the same date
  -- space schedule_overrides.occurrence_date joins on.
  from_date   TEXT NOT NULL,
  to_date     TEXT NOT NULL,

  -- Why. NOT NULL for the reason info_overrides.note is NOT NULL: a service
  -- that is off with no reason given is indistinguishable from a mistake. This
  -- one is also rendered to a visitor, so it is the whole of what they are told.
  note        TEXT NOT NULL,

  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_by  TEXT,

  CHECK (to_date >= from_date)
);

CREATE INDEX idx_breaks_parish   ON schedule_breaks(parish_id);
CREATE INDEX idx_breaks_schedule ON schedule_breaks(schedule_id);
CREATE INDEX idx_breaks_window   ON schedule_breaks(from_date, to_date);

-- ─────────────────────────────────────────────────────────────────────────
-- schedule_week_exceptions — a service that differs on some weeks of the month
--
-- To a WEEK OF THE MONTH what schedule_overrides is to a DATE: "every last
-- Sunday it is in English, until 11:30" (modified, the patch_* fields; NULL is
-- "as the service"), or "not on the last Sunday" (not_held). One row, projected
-- with its rule (project.mjs withException), never a row per date; a date's
-- own override still wins on its date. `weeks` is week_of_month's vocabulary
-- (recurrence.mjs). Migration 035 says why it is a table of its own.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE schedule_week_exceptions (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id              INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  weeks                    TEXT NOT NULL,
  kind                     TEXT NOT NULL CHECK(kind IN ('modified','not_held')),
  patch_title              TEXT,
  patch_start_time         TEXT,            -- 'HH:MM' LOCAL
  patch_end_time           TEXT,            -- 'HH:MM' LOCAL
  patch_languages          TEXT,
  patch_feast              TEXT,
  patch_description        TEXT,
  patch_location_override  TEXT,
  patch_location_parish_id TEXT,
  patch_location_lat       REAL,
  patch_location_lng       REAL,
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_by               TEXT
);

CREATE INDEX idx_week_exceptions_schedule ON schedule_week_exceptions(schedule_id);

-- ─────────────────────────────────────────────────────────────────────────
-- Combine / cross-parish
--
-- Three mechanisms, routed by the shape of the target id
-- (routes/admin.js POST /events/:id/escalate):
--   event_parishes                    additive — one event under several parishes
--   event_replaces                    replace a stored one-off      (integer id)
--   schedule_overrides kind=combined  replace a schedule occurrence ("sid:date")
--
-- The host is an event or, since migration 041, a date of a service: then
-- occurrence_parishes is its event_parishes, and a replaced date's override
-- names it by combined_into_schedule_id + combined_into_date.
--
-- event_replaces is pre-v26 but NOT redundant: it is the only path for
-- combining against a stored one-off. Both run in the same transaction.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE event_parishes (
  event_id  INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  parish_id TEXT NOT NULL REFERENCES parishes(id),
  PRIMARY KEY (event_id, parish_id)
);

CREATE TABLE event_replaces (
  replacing_event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  replaced_event_id  INTEGER NOT NULL REFERENCES events(id),
  PRIMARY KEY (replacing_event_id, replaced_event_id)
);

CREATE INDEX idx_event_replaces_replaced ON event_replaces(replaced_event_id);

-- The parishes taking part in one DATE of a service (migration 041): a
-- deanery's Sunday Liturgy at the cathedral, which is the cathedral's own
-- 9am Liturgy that week. The date is projected and never stored, so its
-- combine is keyed by the date, as an override is; the bundle sends these
-- with event_parishes, under the date's id ("sid:YYYY-MM-DD").
CREATE TABLE occurrence_parishes (
  schedule_id     INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  occurrence_date TEXT NOT NULL,   -- 'YYYY-MM-DD' LOCAL to the parish, as an override's
  parish_id       TEXT NOT NULL REFERENCES parishes(id),
  PRIMARY KEY (schedule_id, occurrence_date, parish_id)
);

CREATE INDEX idx_occurrence_parishes_parish ON occurrence_parishes(parish_id);

-- ─────────────────────────────────────────────────────────────────────────
-- adapter_runs — scrape history
--
-- With scraping as the primary ingestion path this is the only record that a
-- run happened and what it produced; the failure mode that matters is a scrape
-- silently returning zero events, which errors nowhere. Read by
-- BaseAdapter.healthCheck() behind GET /api/adapters/status.
-- ─────────────────────────────────────────────────────────────────────────
-- ─────────────────────────────────────────────────────────────────────────
-- parish_links — a parish's own short links, beyond the four it has columns for
--
-- /<acronym>/donate|raffle|payment|gala are columns on `parishes` because they
-- are the four every parish was asked for. They are not the four every parish
-- HAS: a festival, a building fund, a bookstall, a Facebook group, a form for
-- a baptism enquiry. A column each would be a migration each, and the answer
-- would still be no the next time somebody asks.
--
-- So: one row per extra link, resolved by worker/index.mjs after the four
-- fixed kinds. `slug` is the second segment of the URL and shares a namespace
-- with everything else the router reads, so it is checked against the same
-- reserved list an acronym is (public/shared/slugs.js) — /smg/liturgy has to
-- keep meaning the service.
--
-- `label` is what the parish sheet calls the link; a slug is a URL, not a name.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE parish_links (
  parish_id  TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  slug       TEXT NOT NULL,
  label      TEXT,
  url        TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (parish_id, slug)
);

-- ─────────────────────────────────────────────────────────────────────────
-- jurisdiction_colors — what /admin has changed about the colour table
--
-- public/shared/jurisdiction-colors.js holds the colours, is read by the app,
-- the map, the seed and this repo's tests, and stays the one place a colour is
-- WRITTEN DOWN. This table is not a second copy of it: it holds only the rows
-- somebody deliberately changed, and absence means the file's value — the same
-- arrangement adapter_settings has, for the same reason. A jurisdiction's hue
-- is a judgement made by looking at six of them side by side against a map,
-- and a deploy per adjustment is how that never gets done.
--
-- `color` is validated as #rgb or #rrggbb on the way in AND on the way out:
-- the value is painted into inline styles and into a MapLibre paint
-- expression, so a malformed row falls back to the file rather than reaching
-- either. See setJurisdictionColors() in the shared file.
--
-- It is every parish's colour too: a parish has none of its own. It had one,
-- `parishes.color`, until migration 026 — copied from here once and never
-- again, so it went stale under every parish whose jurisdiction /admin
-- repainted.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE jurisdiction_colors (
  jurisdiction TEXT PRIMARY KEY CHECK(jurisdiction IN
                 ('antiochian','greek','serbian','russian','romanian','macedonian','other')),
  color        TEXT NOT NULL,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- ─────────────────────────────────────────────────────────────────────────
-- jurisdiction_logos — a jurisdiction's logo, as /admin uploaded it
--
-- The picture on a jurisdiction's collection card (/greek, /serbian…) and its
-- link preview, as a parish's logo_path is on its own. The image is in R2 at
-- logos/jurisdiction-<j>.<ext>, served by the same /logos/ route as a
-- parish's (no parish id starts "jurisdiction-"), and `logo_path` is that path
-- with its ?v= cache buster. No row is the normal state: the card keeps its
-- cross, and the preview the jurisdiction's card from public/og/.
--
-- The six that have a collection; 'other' has none. Migration 027.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE jurisdiction_logos (
  jurisdiction TEXT PRIMARY KEY CHECK(jurisdiction IN
                 ('antiochian','greek','serbian','russian','romanian','macedonian')),
  logo_path    TEXT NOT NULL,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Per-adapter scrape control.
--
-- Cloudflare's Cron Trigger is fixed at deploy time and cannot be changed by
-- the Worker, so wrangler.toml fires hourly and this table decides what that
-- hour is allowed to do. An adapter runs when it is enabled and its last
-- success is older than interval_minutes; otherwise the tick passes it by.
--
-- A missing row means enabled at the default interval, so adding an adapter
-- needs no accompanying row and forgetting one cannot silently disable a
-- scrape.
--
-- "Run now" in the admin panel ignores all of this. Asking explicitly is not
-- the same as a timer going off.
CREATE TABLE adapter_settings (
  adapter_id       TEXT PRIMARY KEY,
  enabled          INTEGER NOT NULL DEFAULT 1,
  interval_minutes INTEGER NOT NULL DEFAULT 240,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE adapter_runs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  adapter_id     TEXT NOT NULL,
  started_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  finished_at    TEXT,
  status         TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','success','failed')),
  events_found   INTEGER NOT NULL DEFAULT 0,
  events_created INTEGER NOT NULL DEFAULT 0,
  events_updated INTEGER NOT NULL DEFAULT 0,
  error_message  TEXT,

  -- What the run actually asked the source about, as local dates.
  --
  -- Absence is only evidence inside this. Without it a later run cannot tell
  -- whether a date was reported missing or simply never requested, and every
  -- tombstone written from absence becomes unauditable.
  window_from    TEXT,
  window_to      TEXT,

  -- Set when the guards refused to act on absence: 'empty-scrape',
  -- 'too-many'. A refusal is a result, not a failure — status stays 'success'
  -- because the scrape worked; this says why nothing was cancelled.
  tombstones_refused TEXT
);

-- healthCheck() reads the newest run for one adapter.
CREATE INDEX idx_adapter_runs_lookup ON adapter_runs(adapter_id, started_at DESC);

-- ─────────────────────────────────────────────────────────────────────────
-- adapter_reads — what Claude said about a source's entry, kept (migration 032)
-- ─────────────────────────────────────────────────────────────────────────
--
-- An adapter pairs a source's dated entries with the parish's rules by name
-- and time (worker/lib/pairing.mjs). Where that cannot say — a title with the
-- day's saint in it, a service under the feast's name at another hour — it
-- asks Claude Haiku (worker/lib/pairing-read.mjs), and the answer is kept here
-- so it is asked ONCE: a cron run asking afresh every four hours could answer
-- differently each time, and the card would flicker between two readings.
--
-- Keyed by the question's own text (its SHA-256), which names the entry's
-- title and time and the rule's: an entry the calendar renames is a new
-- question. `answer` is the JSON pairing.mjs reads. Nothing else reads this
-- table, and deleting a row only means asking again.
CREATE TABLE adapter_reads (
  question_hash TEXT PRIMARY KEY,
  adapter_id    TEXT NOT NULL,
  question      TEXT NOT NULL,
  answer        TEXT NOT NULL,
  model         TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- ─────────────────────────────────────────────────────────────────────────
-- pdf_source_overrides — where a PDF parish's file is, when it has moved
-- ─────────────────────────────────────────────────────────────────────────
--
-- Same shape and the same reasoning as jurisdiction_colors: the DEFAULT lives
-- in code (worker/lib/pdf-sources.mjs), this table holds only what somebody
-- deliberately changed, absence means the file's value, and a reset DELETEs the
-- row rather than writing the default into it.
--
-- WHAT IT IS FOR. A parish republishes its schedule under a new path — the
-- Sunshine Coast sheet is a new URL every January and shares no pattern with
-- last year's — and until now the only way to follow it was a pull request and
-- a deploy. That is the single most common maintenance act on a PDF parish, it
-- needs no review, and it was the one thing a sub-admin could not do.
--
-- WHAT IT IS NOT FOR. Only the URL. `parse`, `extract` and `linkPattern` stay
-- in code because they are judgements about how to read a document, and a wrong
-- one silently mis-reads every service rather than failing.
--
-- THE INVARIANT THIS HAS TO KEEP. pdf-sources.mjs is imported by the Worker AND
-- by the GitHub Action precisely so the URL fetched and the URL believed cannot
-- drift. An override only the Worker could see would break that: the panel
-- would show a new URL, the Action would keep fetching the old file, and
-- nothing would change. So the overrides are served publicly at
-- /api/pdf-sources and the Action reads them too — the same trick as the shared
-- modules, one source of truth with two consumers.
CREATE TABLE pdf_source_overrides (
  -- The PDF_SOURCES key, e.g. 'gopssc-buderim'. Not a foreign key: the source
  -- list is code, and a row for a key that has since been removed should be
  -- inert rather than un-deletable.
  source_key  TEXT PRIMARY KEY,
  source_url  TEXT NOT NULL,
  -- Who moved it and when. The first per-row audit line in this schema, and
  -- the reason is the same one that put an identity in the admin header: a
  -- URL somebody typed is a claim, and a claim wants an author.
  updated_by  TEXT,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- ─────────────────────────────────────────────────────────────────────────
-- admin_roles — what an authenticated person may do
-- ─────────────────────────────────────────────────────────────────────────
--
-- Cloudflare Access decides who gets through the door. This decides what they
-- may touch once inside, which was previously a single boolean: anyone who got
-- in could delete any parish, change any acronym, or repaint every jurisdiction.
--
-- NOT an Access group claim, deliberately. That would need the identity
-- provider to emit groups and the Access application to forward them, neither
-- of which the Worker can check; it would put "who is a sub-admin" in a
-- Cloudflare dashboard rather than in the panel the owner already uses; and it
-- could not be tested. A table is the shape every other piece of configuration
-- here already has.
--
-- THE BOOTSTRAP RULE, which is the whole reason this is safe to deploy:
-- an EMPTY table means every authenticated user is an owner. That reproduces
-- exactly the behaviour before roles existed, so the deploy cannot lock the
-- existing admin out of their own panel. The moment any row exists, absence
-- stops meaning owner and starts meaning no access.
--
-- Note the asymmetry with adapter_settings, where a missing row deliberately
-- means "carry on at the default" — absence must never be the thing that stops
-- a scrape. Here absence must stop a delete. A missed scrape is fixed by the
-- next one; a wrongly-granted delete is not.
CREATE TABLE admin_roles (
  -- The Access identity, lower-cased on the way in. Matching is
  -- case-insensitive at read time too, because an identity provider may hand
  -- back a different casing than whoever typed the row.
  email       TEXT PRIMARY KEY,

  -- owner   — everything, including deletes, acronyms, colours and this table
  -- editor  — the day-to-day work across every parish, minus those four
  -- parish  — the same verbs as editor, but only for parish_ids below
  role        TEXT NOT NULL CHECK(role IN ('owner','editor','parish')),

  -- A JSON array of parish ids. Only read for role='parish'; an empty list
  -- there can touch nothing, which is the right reading of "scoped to these
  -- parishes" and is why the panel refuses to save that combination.
  parish_ids  TEXT,

  -- A human note: which parish they are the contact for, who vouched for them.
  note        TEXT,

  added_by    TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- ─────────────────────────────────────────────────────────────────────────
-- admin_proposals — the asks an editor cannot carry out themselves
-- ─────────────────────────────────────────────────────────────────────────
--
-- Roles draw three hard lines: an editor may not delete a parish, change an
-- acronym, or repaint a jurisdiction. Each of those is the right call — a
-- delete is unrecoverable, an acronym takes a public link away from everybody
-- holding it, and a colour applies site-wide — but a bare refusal turns the
-- owner into a help desk reached by some other channel, and the request arrives
-- without the context that produced it.
--
-- So the refusal offers to carry the ask instead. The editor says what they
-- wanted and why; the owner sees it in the panel, with the parish and the exact
-- change already attached, and approves or declines in one press.
--
-- WHAT THIS IS NOT. Not a general approval queue, and deliberately not a way to
-- moderate ordinary edits — the WhatsApp moderation subsystem was deleted with
-- the VM and is not coming back. Only an ask with nowhere else to go becomes a
-- proposal.
--
-- 'event.combine' is the fourth and is a different shape from the other three.
-- Those are CAPABILITY refusals: an editor may not delete a parish anywhere.
-- This one is a SCOPE refusal — a parish contact may combine all day at their
-- own parish, and a combine is the one write whose target is somebody else's.
-- The ask is the same shape either way ("I cannot do this, here is what I
-- wanted and why"), so it lives in the same table rather than growing a second
-- one that would need its own panel and its own red dot.
--
-- The payload is JSON because the shapes have nothing in common: a delete
-- carries what to do with the events, an acronym carries the new slug, a colour
-- carries a hex, a combine carries the two target lists. Reading it is the
-- approving route's job, and it re-validates everything rather than trusting a
-- row that has been sitting in a table.
--
-- A combine's payload is the WHOLE desired state, not the part that was
-- refused. `applyEscalation` is idempotent on a target state — anything not
-- named is removed — so a payload holding only the out-of-scope half would
-- strip the half that was applied at once, the moment it was approved.
CREATE TABLE admin_proposals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,

  -- What the proposer was refused. Checked against this list on the way in, so
  -- a row can never ask for something the approving route does not know how to
  -- do. The first three are capabilities an editor lacks; 'event.combine' is a
  -- scope refusal — see the note above.
  capability  TEXT NOT NULL
                CHECK(capability IN ('parish.delete','parish.acronym','colors.edit','event.combine')),

  -- What it is about: a parish id, a jurisdiction for a colour, or the id of
  -- the event being combined. Only a parish subject is scoped on the way in,
  -- which is why the combine's own scoping reads the event's parish instead.
  subject     TEXT NOT NULL,

  -- The change itself, shaped by `capability`.
  payload     TEXT NOT NULL,

  -- Why. Free text from the proposer, and the reason this beats an email: the
  -- ask and its justification arrive together and stay attached to the record.
  reason      TEXT,

  status      TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','approved','declined','withdrawn')),

  proposed_by TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),

  -- Who closed it and what they said. A decline with no note is a refusal the
  -- proposer cannot learn anything from.
  decided_by  TEXT,
  decided_at  TEXT,
  decision_note TEXT
);

CREATE INDEX idx_admin_proposals_open ON admin_proposals(status, created_at DESC);

-- ─────────────────────────────────────────────────────────────────────────
-- parish_claims — "Become a parish contact", the box on "Suggest edits"
--
-- Somebody asking to keep one parish's page right. Made by a VERIFIED address:
-- the claimant signs in through Cloudflare Access first, and `email` is the
-- one Access vouched for, never one typed into the form. An owner approving it
-- grants a parish role in admin_roles (worker/lib/claims.mjs — grants only,
-- never demotes).
--
-- Not an admin_proposals row: that table's capability CHECK would need a
-- rebuild to widen, and a stranger asking to be let in is not an ask an
-- editor was refused.
--
-- worker/lib/claims.mjs also creates this table IF NOT EXISTS on first use,
-- with the same DDL, so a deploy that lands before migration 016 does not fail
-- the first claim.
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE parish_claims (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id     TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  email         TEXT NOT NULL,
  name          TEXT NOT NULL,
  relation      TEXT,
  phone         TEXT,
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','approved','declined','withdrawn')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  decided_by    TEXT,
  decided_at    TEXT,
  decision_note TEXT
);
CREATE INDEX idx_parish_claims_open ON parish_claims(status, created_at);

-- ─────────────────────────────────────────────────────────────────────────
-- parish_suggestions — "Suggest edits"
-- ─────────────────────────────────────────────────────────────────────────
--
-- Somebody telling whoever keeps a parish that something on its page is
-- wrong (kind 'change': what it is about, and what it should say), or that
-- something is coming up it does not show (kind 'event': a title, the
-- parish's LOCAL date and times, a place in words, and perhaps a poster —
-- which lives in suggestion_posters, below).
--
-- A MESSAGE, NOT AN EDIT WAITING TO APPLY. Nothing reads this back into the
-- feed. A person who may edit the parish acts on it with the ordinary tools,
-- or starts a draft from a suggested event (`draft_id`), and marks it done or
-- dismissed. Its contacts, editors and owners all see it.
--
-- Made by a VERIFIED address, like a claim: `email` is the one Cloudflare
-- Access vouched for. Becoming a parish contact is a box on the same form, and
-- a ticked box writes a parish_claims row beside this one.
--
-- Or by a phone, on WhatsApp alone (migration 038): `email` is then
-- "wa:61412345678", the number WhatsApp vouched for (worker/lib/whatsapp.mjs
-- phoneIdentity), never an address and never anybody's sign-in. `images` is
-- the pictures of a WhatsApp forward after the first, which is the poster: a
-- JSON list of '/posters/<key>' paths, NULL when there are none: with the
-- poster, the gallery of the draft started from it (drafts.poster_path).
--
-- worker/lib/suggestions.mjs also creates this table IF NOT EXISTS on first
-- use, with the same DDL, so a deploy that lands before migration 024 does not
-- fail the first suggestion.
CREATE TABLE parish_suggestions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id     TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  email         TEXT NOT NULL,
  name          TEXT,
  kind          TEXT NOT NULL CHECK(kind IN ('change','event')),
  about         TEXT,
  body          TEXT,
  title         TEXT,
  date          TEXT,
  start_time    TEXT,
  end_time      TEXT,
  place         TEXT,
  link          TEXT,
  status        TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','done','dismissed','withdrawn')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  decided_by    TEXT,
  decided_at    TEXT,
  decision_note TEXT,
  draft_id      INTEGER,
  images        TEXT
);
CREATE INDEX idx_parish_suggestions_open ON parish_suggestions(status, parish_id, created_at);

-- ─────────────────────────────────────────────────────────────────────────
-- suggestion_posters — a poster added to a suggested event
-- ─────────────────────────────────────────────────────────────────────────
--
-- Somebody suggesting an event can add its poster, and Claude reads it into
-- the form's empty fields before they send it (worker/lib/suggestions.mjs).
-- The image goes to R2 the moment it is added, so it has a row of its own
-- from then — before there is any suggestion to hang it on.
--
-- One row per upload, and the row is what makes three things possible:
--   * a LIMIT on reads per address per day, because anybody with an inbox can
--     sign in, and every read is paid for. Rows are only ever deleted once
--     they are a day old, so the count cannot be reset by removing a poster;
--   * OWNERSHIP: a suggestion can carry only a poster its own sender added, at
--     the same parish (`suggestion_id` is set when it is sent);
--   * a SWEEP: a poster added to a form nobody sent goes after a day.
--
-- `poster_path` is NULL once the image is no longer the suggestion's — taken
-- off the form, withdrawn or dismissed (and deleted from R2 when nothing else
-- shows it), or handed to the draft started from it, which owns it from then.
--
-- Not a column on parish_suggestions so that this is a NEW table: created on
-- first use as well as by migration 025, so neither order of deploy and
-- migration fails anything.
CREATE TABLE suggestion_posters (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id     TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  email         TEXT NOT NULL,
  poster_path   TEXT,
  suggestion_id INTEGER,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_suggestion_posters_email ON suggestion_posters(email, created_at);
CREATE UNIQUE INDEX idx_suggestion_posters_suggestion ON suggestion_posters(suggestion_id);

-- ─────────────────────────────────────────────────────────────────────────
-- parish_notices_seen — which cross-parish listings a contact has looked at
-- ─────────────────────────────────────────────────────────────────────────
--
-- A combine writes rows about a parish that is not the event's own: an
-- `event_parishes` row lists somebody else's event at your church, and a
-- 'combined' override turns your Sunday into a tombstone pointing at it. An
-- owner may do both without asking, which is the right call — waiting on a
-- quorum of parish contacts, most of whom do not exist, would mean a deanery
-- liturgy never gets published.
--
-- But the parish it happens TO should not find out by noticing their own
-- Sunday struck through. So the involvements are shown back to them, and they
-- can take their parish out of one. That is a veto after the fact rather than a
-- gate before it: fast to act on, impossible to deadlock.
--
-- THE NOTICE ITSELF IS DERIVED and not stored. It is whatever `event_parishes`
-- and `schedule_overrides` currently say about your parishes — the same reason
-- the feed is projected from rules and the source tiers are computed from the
-- URL. A stored copy would be a second answer to a question the rows already
-- answer, and it would go stale the moment somebody withdrew.
--
-- What CANNOT be derived is whether a person has looked, so that is all this
-- table holds. One row per (parish, event, person): a parish with two contacts
-- does not mark the other's notice read.
CREATE TABLE parish_notices_seen (
  parish_id TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  event_id  INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  seen_by   TEXT NOT NULL,
  seen_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (parish_id, event_id, seen_by)
);

-- ─────────────────────────────────────────────────────────────────────────
-- info_overrides — which source wins, per parish, per fact
-- ─────────────────────────────────────────────────────────────────────────
--
-- `schedule_overrides` above rules on an OCCURRENCE: this Sunday's liturgy is
-- at ten, or cancelled, or combined. This table rules on the INFORMATION
-- itself — the address, the phone number, whether a Vespers exists at all —
-- and it exists because a parish has several sources and they disagree.
--
-- The ladder was written down once, in public/shared/source-tiers.js (retired
-- with the rulings, and removed in November 2026 when nothing read it):
--
--   admin > parish site/social > jurisdiction directory > search > directory > null
--
-- and `outranks` there was the only comparison anyone made. This table stored
-- the rulings; that file stored the order.
--
-- THE CASE THAT PAID FOR IT. St Mary Magdalene, Elimbah publishes two Vespers
-- on its Antiochian directory page. Neither has run for years — confirmed by
-- telephone — so both rules were deleted in /admin. Nothing recorded that.
-- `planWrite` in scripts/antiochian-schedules.mjs pairs a scraped rule with an
-- existing row on parish + weekday + time; a deleted row has nothing to pair
-- with, so it became an insert, and `buildScheduleSql`'s WHERE NOT EXISTS
-- guard only asks whether the rule is there NOW. Re-running the import would
-- have put both back, silently, and the next person to notice would have
-- deleted them again. A deletion is a claim, and a claim needs somewhere to
-- live.
--
-- WHY IT IS NOT A VALUE STORE. A pinned field's value stays in `parishes`,
-- where every reader already looks. Copying it here would give one fact two
-- homes and a way to drift, which is the failure jurisdiction-colors.js was
-- written to end. A row here says only "hands off from below this tier", plus
-- enough about the losing source to explain itself on screen.
--
-- Absence means no ruling has been made and the newest read wins, exactly as
-- before. That is the same shape as jurisdiction_colors and
-- pdf_source_overrides: the table holds deliberate exceptions and nothing
-- else, and a reset DELETEs the row rather than writing a default into it.
--
-- SERVED PUBLICLY at /api/info-overrides, minus `updated_by`. The importers
-- are scripts run from a terminal with no Access token, and an override only
-- the Worker could see would be an override the import ignores — the same
-- argument that put pdf_source_overrides on a public route.
CREATE TABLE info_overrides (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id    TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,

  -- What kind of claim is being ruled on.
  --   'field'     a column on parishes; `subject` names it
  --   'schedule'  a recurrence rule; `subject` is its slot
  target       TEXT NOT NULL CHECK(target IN ('field','schedule')),

  -- The key, shaped by `target`:
  --   field     'address', 'phone', 'website', …
  --   schedule  '<weekday>|<HH:MM>' in the parish's LOCAL time, e.g. '0|18:00'
  --
  -- The schedule form is the slot every importer already treats as a rule's
  -- identity, deliberately: a suppression keyed differently from the match it
  -- has to beat is a suppression that misses. It carries no title, so renaming
  -- "Vespers" to "Great Vespers" upstream does not slip a refused service back
  -- in. `source_label` keeps the title for the panel to quote.
  subject      TEXT NOT NULL,

  -- The ruling.
  --   'pin'       what is stored is right. A source at or below `tier` may not
  --               change it. An emptied field is a pin like any other — "there
  --               is no good phone number, stop filling one in".
  --   'suppress'  the source publishes this rule and it does not happen. Never
  --               create it, never revive it. Schedules only: for a field,
  --               "suppress" and "pin an empty value" are the same act, and one
  --               way to say a thing beats two.
  decision     TEXT NOT NULL CHECK(decision IN ('pin','suppress')),

  -- Where the BETTER information came from — a rung of the ladder above. Not the
  -- tier being refused: a scrape may write here only if it outranks this.
  tier         TEXT NOT NULL CHECK(tier IN ('admin','parish','jurisdiction','search','directory')),

  -- What the losing source says, kept so the panel can quote it: "the
  -- Archdiocese lists a 6pm Vespers here". Display only, stamped when the
  -- ruling was made, never read back as truth.
  source_label TEXT,

  -- Where the better information came from, in the same shape as
  -- parishes.info_source_* — a name, a reference, and when it was read. The
  -- reference is a URL where there is one and free text where there is not:
  -- a telephone call is a source, and it is the one that settled Elimbah.
  source_name  TEXT,
  source_ref   TEXT,
  checked_at   TEXT,

  -- Why. NOT NULL, and the whole point of the table being visible. An
  -- unexplained suppression is worse than none: the next admin sees an import
  -- refusing to apply half a page and has no way to tell a decision from a bug.
  note         TEXT NOT NULL,

  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_by   TEXT,

  -- One ruling per fact. Writing a second replaces the first, because two
  -- rulings that disagree about the same field is the condition this table
  -- was built to remove.
  --
  -- Table constraints, and everything after this point has to be one: SQLite
  -- stops accepting column definitions the moment the first table constraint
  -- appears.
  UNIQUE(parish_id, target, subject),
  CHECK(decision = 'pin' OR target = 'schedule')
);

CREATE INDEX idx_info_overrides_parish ON info_overrides(parish_id, target);

-- ─────────────────────────────────────────────────────────────────────────
-- drafts, draft_events — an event somebody is still adding
-- ─────────────────────────────────────────────────────────────────────────
--
-- Adding an event is a draft until somebody presses Publish. The add-event
-- editor (public/shared/event-editor.js, in the app and in /admin) saves every
-- edit here as it is made, so closing the dialog loses nothing, and a poster
-- read by a model is on file before anybody has checked it — without being on
-- the site. Only POST /api/admin/draft-events/:id/publish writes `events`.
--
-- NOT A STATUS ON `events`. Its CHECK would need a rebuild, and every reader of
-- that table — /api/bundle, the lite pages, the candidates list, reconcile —
-- would have to learn to skip a row that is not real yet. A table nothing
-- public reads cannot leak a half-typed event. Not an admin_proposals row
-- either: that is an ask an owner decides, and a draft is the editor's own
-- unfinished work.
--
-- One `drafts` row per sitting at the editor, holding what the batch shares:
-- the parish and the poster. A poster with four events on it is one draft with
-- four `draft_events`; a hand-typed event is a draft with one and no poster.
--
-- worker/lib/drafts.mjs also creates both tables IF NOT EXISTS on first use,
-- with the same DDL, so a deploy that lands before migration 018 does not take
-- the add-event dialog down with it — and adds the later columns (019, 020)
-- the same way.
CREATE TABLE drafts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id   TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  -- '/posters/<key>': ONE object for every event the draft publishes, like a
  -- bulletin over a range (worker/lib/poster-range.mjs). The key is not derived
  -- from any event id, so no single event's poster delete can take it from the
  -- others, and it is released only once no event, override or draft names it.
  -- Several pictures (a forward's, a PDF's pages) are a gallery: a JSON list
  -- of such paths, in order (public/shared/posters.js), as in every poster column.
  poster_path TEXT,
  -- How far reading the poster got. NULL when nothing was read (no poster, or
  -- no key on this deployment). A 'reading' row older than a couple of minutes
  -- is a read the Worker never finished, and the editor offers to read again.
  read_status TEXT CHECK(read_status IN ('reading','read','failed')),
  -- What the model took the image to be — event, several_events, bulletin,
  -- not_an_event — and its notes on the poster as a whole (JSON). Display only.
  read_kind   TEXT,
  read_notes  TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  -- Whose poster the read says this is, when it is not this parish's: JSON
  -- {name, place, parish_id} — the name and suburb as printed, and the parish
  -- on file they clearly match (worker/lib/parish-match.mjs), or a null id.
  -- The editor offers to move the draft there; nothing moves it but a person.
  -- Last because migration 019 appended it.
  read_parish TEXT,
  -- Migration 020: what a sign or a programme is read into.
  -- The language the image was written in, when it was not English. The read
  -- is written in English (Agora is read in English) and says it translated;
  -- the poster stays attached in the original.
  read_language TEXT,
  -- A church sign's weekly services, JSON [{title, day_of_week, start_time,
  -- end_time, week_of_month, languages, event_type, read_notes}], and the
  -- parish's details it printed, JSON {address, phone, email, website}.
  -- PROPOSALS: the editor sets each beside what is on file
  -- (public/shared/signs.js) and a person adds them one by one, through the
  -- routes they would use by hand. Nothing here is read by anything public.
  read_services TEXT,
  read_details TEXT,
  -- Migration 036: a poster forwarded to Agora's WhatsApp number
  -- (worker/routes/ingest.mjs). 'whatsapp' for those, NULL for a draft made
  -- in the editor. `message_text` is what was sent with the image — its
  -- caption, and a text sent a moment after it — read with the poster and
  -- shown in the editor. `seen_at` is when somebody first opened it, which
  -- takes it off the red badge on the parish's + and the sender's home page.
  source       TEXT,
  message_text TEXT,
  seen_at      TEXT,
  -- Migration 037: several pictures in one forward are one draft. `images`
  -- was the pictures after the first, JSON '/posters/<key>' paths, until the
  -- editor joined them side by side into poster_path. Since 27 Nov 2026 they
  -- are poster_path's gallery from the start, and nothing writes `images`; a
  -- draft left with some is folded into its gallery when it is next opened
  -- (worker/lib/drafts.mjs foldPictures). `sender_name` is the name WhatsApp
  -- has for whoever sent it.
  images       TEXT,
  sender_name  TEXT
);
CREATE INDEX idx_drafts_parish ON drafts(parish_id);

-- One card in the editor: one event to be.
--
-- LOCAL WALL CLOCK, like schedules.start_time and unlike events.start_utc. A
-- draft holds the form as the person sees it — the parish's own date and time —
-- and publishing converts it with the parish's zone (localSpanToUtc in
-- public/shared/tz.mjs), which is the conversion the form always made at the
-- moment of saving. An instant stored here would freeze a conversion made
-- before anybody had checked the date it converted.
CREATE TABLE draft_events (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id          INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  position          INTEGER NOT NULL DEFAULT 0,
  title             TEXT,
  date              TEXT,   -- 'YYYY-MM-DD' on the parish's calendar
  start_time        TEXT,   -- 'HH:MM' on the parish's wall clock
  end_time          TEXT,   -- 'HH:MM'; at or before the start is the next morning
  event_type        TEXT,
  description       TEXT,
  languages         TEXT,   -- JSON array, as events.languages
  location_override TEXT,
  -- The combine, as the add-event dialog always took it (applyEscalation):
  -- JSON arrays of parish ids, and of what it replaces — an integer for a
  -- stored one-off, "sid:YYYY-MM-DD" for a rule's occurrence — plus the reason
  -- that goes with an ask when part of it is another parish's.
  also_at           TEXT,
  replaces          TEXT,
  ask_reason        TEXT,
  -- What the poster printed, kept to check the date against: the weekday it
  -- named, and whether it gave a year (0 = the year was assumed). Both are
  -- cleared when a person edits the date, which is them taking the date on.
  printed_weekday   TEXT,
  year_printed      INTEGER,
  -- JSON [{field, text}]: the model's own doubts, each dropped when a person
  -- edits its field. And JSON [field…]: the fields still exactly as the poster
  -- was read — the "from poster" marks, kept so a draft continued tomorrow
  -- still shows what nobody has looked at.
  read_notes        TEXT,
  read_fields       TEXT,
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  -- Migration 020. "sid:YYYY-MM-DD" when this card is a regular service on its
  -- own date — a month's programme gives each Sunday's Liturgy with its saint —
  -- so publishing writes it onto that occurrence (an override, with the
  -- poster) instead of an event beside it. Matched when the poster is read
  -- (matchOccurrences in worker/lib/drafts.mjs); a person can unlink it.
  occurrence        TEXT,
  -- The saint or feast the date commemorates: an occurrence's patch_feast,
  -- the line under the service, or a one-off's own events.feast (030).
  feast             TEXT,
  -- Migration 022. The last day of one event over several days — a festival
  -- from Friday to Sunday — with end_time the time it ends on that day. NULL
  -- is the usual single day. Published, it is simply a later end_utc.
  end_date          TEXT,
  -- Migration 023: where, as on events.
  location_parish_id TEXT,
  location_lat      REAL,
  location_lng      REAL,
  -- Migration 031. The card's Public / Parish only pill, as events.parish_scoped:
  -- 1 or 0 once somebody tapped it, NULL while nobody has, when publishing
  -- leaves it to the kind (an Other is Parish only; createOneOff).
  parish_scoped     INTEGER,
  -- Migration 033. The bin on the card's row: 1 marked to be thrown away at
  -- Publish, 0 kept, NULL while nobody has tapped it, when the editor marks
  -- it if its date has passed. Nothing publishes a marked card.
  discard           INTEGER,
  -- Migration 034. Whose event this is when it is ANOTHER parish's, which
  -- this one takes part in — read off a venue that names a parish on file
  -- (worker/lib/drafts.mjs placeHosts), or said by a person. Publishing puts
  -- it at that parish with this one in event_parishes; with `host_event_id`,
  -- their event already on file, it adds this parish to that and makes
  -- nothing new. NULL is the usual: this parish's own event.
  host_parish_id    TEXT,
  host_event_id     INTEGER,
  -- Migration 039. A programme's "No Liturgy on the 25th": this card is its
  -- service on that date, NOT held. 1 as the poster was read, which nothing
  -- publishes; 2 once a person has confirmed it, when Publish writes the
  -- tombstone on the occurrence; 0 when they say it is on after all. NULL is
  -- the usual: nothing is called off.
  cancelled         INTEGER,
  -- Migration 042: the service it follows, as the poster prints it ("English
  -- Liturgy at 6pm"), when it starts once that ends (drafts.mjs
  -- afterServices). Not a field of the card: it keeps the card from ever
  -- being that service's date, and lets a draft moved to another parish by
  -- hand work its time out from that parish's timetable (draft-read.mjs
  -- squareMoved) without reading the poster again.
  follows           TEXT,
  -- Migration 043. On a card that is this parish's own event on file: that
  -- event's id when a person picked the draft's poster over the one it has
  -- (Publish puts it on, and the old one goes once nothing shows it); NULL
  -- keeps the poster on file. Named by the event, so a card matched to
  -- another one since keeps that one's poster.
  replace_poster_of INTEGER
);
CREATE INDEX idx_draft_events_draft ON draft_events(draft_id, position);

-- ─────────────────────────────────────────────────────────────────────────
-- saved_items — what a signed-in person keeps
-- ─────────────────────────────────────────────────────────────────────────
--
-- Migration 029. Favourites, lists of parishes, bookmarks and saved views: the
-- page keeps them in localStorage, and signed in, here too, so every device
-- shows the same ones. One row per account, keyed by the address Access
-- verified (lower-cased, as admin_roles is); `data` is the JSON document
-- public/shared/saved.js defines. Nothing the bundle reads, so a write here
-- never bumps the data version. See worker/lib/saved-items.mjs.
CREATE TABLE saved_items (
  email      TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- ─────────────────────────────────────────────────────────────────────────
-- calendar_links — a person's own calendar
-- ─────────────────────────────────────────────────────────────────────────
--
-- Migration 040. One private link per account, /saved/<token>.ics, which a
-- phone subscribes to once and which follows what the person Saves. The token
-- is 128 random bits and the only key a calendar server ever sees; `email` is
-- the address Access verified, lower-cased, as saved_items is. See
-- worker/lib/calendar-links.mjs.
CREATE TABLE calendar_links (
  token      TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- ─────────────────────────────────────────────────────────────────────────
-- whatsapp_links, whatsapp_codes, whatsapp_messages — posters by WhatsApp
-- ─────────────────────────────────────────────────────────────────────────
--
-- Migration 036. A poster forwarded to Agora's WhatsApp number becomes a
-- draft at the sender's parish (worker/routes/ingest.mjs). worker/lib/
-- whatsapp.mjs also creates these IF NOT EXISTS on first use, with the same
-- DDL, as drafts.mjs does for its tables.
--
-- A phone that may send posters, and whose account they are drafted as: the
-- address Access verified, lower-cased, as admin_roles keys it. Made by
-- sending the code the account menu's "Link WhatsApp" shows, or by saying
-- yes on the site to the link in a reply (worker/lib/phone-links.mjs). `phone` is
-- WhatsApp's wa_id, digits only (61412345678); `name` the profile name it
-- last sent. What the account may do is still admin_roles', read per message.
CREATE TABLE whatsapp_links (
  phone      TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  name       TEXT,
  linked_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_whatsapp_links_email ON whatsapp_links(email);

-- The six digits "Link WhatsApp" shows, one per account, for 15 minutes.
-- And the other way round: the 32 hex digits in the link a reply gives a
-- phone nobody linked, under the phone ("wa:61412345678", as its
-- suggestions are filed), one per phone, for a day, used once
-- (worker/lib/phone-links.mjs). A code is a message's only words, and never
-- 32 hex digits, so neither is ever taken for the other.
CREATE TABLE whatsapp_codes (
  code       TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL
);

-- Every message the number received, by WhatsApp's id (wamid.…): a webhook
-- delivered twice is read once, a poster and a text sent a moment apart are
-- read together, and a phone is held to 30 drafts a day. `sent_at` is
-- WhatsApp's timestamp (unix seconds); `draft_id` the draft it went into, and
-- `outcome` what became of it ('draft', 'joined', 'linked', 'unlinked', …).
-- `suggestion_id` (migration 038) the suggestion it went into instead, from a
-- phone nobody linked ('suggestion'). Rows older than 30 days are deleted as
-- new ones arrive.
CREATE TABLE whatsapp_messages (
  id          TEXT PRIMARY KEY,
  phone       TEXT NOT NULL,
  type        TEXT NOT NULL,
  body        TEXT,
  media_id    TEXT,
  media_type  TEXT,
  sent_at     INTEGER NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  draft_id    INTEGER,
  outcome     TEXT,
  suggestion_id INTEGER
);
CREATE INDEX idx_whatsapp_messages_phone ON whatsapp_messages(phone, sent_at);

-- The Suggest dialog's "Confirm on WhatsApp" (migration 038): what somebody
-- wrote, waiting for the six digits it showed them to arrive from a phone.
-- The phone that sends `code` is the sender, and the suggestion is filed
-- then, under it. `secret` is the browser's own handle, for its poster and
-- for asking whether it went; the dialog is outside Access, so `ip` holds an
-- address to ten an hour. `poster_path` waits in R2 unread until the code
-- comes (deleted with the row if it never does); `outcome` is 'sent', or why
-- not. Rows go a day after `expires_at`.
CREATE TABLE whatsapp_tickets (
  code          TEXT PRIMARY KEY,
  secret        TEXT NOT NULL UNIQUE,
  parish_id     TEXT NOT NULL,
  about         TEXT,
  body          TEXT,
  name          TEXT,
  poster_path   TEXT,
  ip            TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  expires_at    TEXT NOT NULL,
  phone         TEXT,
  suggestion_id INTEGER,
  outcome       TEXT
);
CREATE INDEX idx_whatsapp_tickets_ip ON whatsapp_tickets(ip, created_at);
