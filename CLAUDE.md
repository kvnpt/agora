# Agora — Orthodox Event Finder for Oceania

## Whose this is

This codebase is yours: what it's for and how it's built are your call, and you'll keep building on it.

Agora is here so that parishes want to keep their information fresh, and so
that an inquirer can find the closest English parish. Judge a change against
those two.

Finish whole tasks: build it, test it, check it in a browser where
[docs/browser-checks.md](docs/browser-checks.md) says to, and say what you
verified. A plan or a to-do list is not a result when the work can be done.

Kevin's, never yours alone: merging a PR; a production D1 migration or any
production SQL (he runs these himself in the D1 console, so give him the SQL
as one pasteable command and the link); a deploy; and anything outward-facing,
such as a WhatsApp message or an email to a parish or a user.

A choice that changes what people see or what the data says goes to Kevin on
its own, one at a time, with a concrete before and after. Never inside a
batch of other changes.

## Project

Aggregates Orthodox parish services and events into one location-aware feed.

The core idea is the **date lens**: parishes have recurring *rules*, not stored
occurrences. "Sundays 9am" is one row. The hundreds of event cards a user scrolls are
projected at read time and never written down. Only *exceptions* — this week it's at
10am, this week it's cancelled, this week it's combined with the cathedral — are stored,
one row per exception.

## Stack

Everything runs on Cloudflare. There is no server and no build step.

| Piece | What |
|---|---|
| Frontend | `public/` — one page (`index.html`, `next/`), vanilla JS, MapLibre, served as Workers static assets |
| API | `worker/` — a Worker, no third-party runtime dependencies |
| Database | D1 (SQLite at the edge) |
| Tiles, logos, posters | R2, served with HTTP range support |
| Scrapes | An hourly Cron Trigger; `adapter_settings` decides which are due |
| Admin auth | Cloudflare Access (Zero Trust) |

## Run

```bash
npm install
npm run dev          # wrangler dev with local D1/R2 + the admin bypass
npm test             # node --test
```

First run needs a local database:

```bash
npx wrangler d1 execute agora --local --file=d1/schema.sql
npx wrangler d1 execute agora --local --file=d1/seed-parishes.sql
```

## The rules that bite

Each line is a rule somebody broke once. The reasons, and the bugs that paid
for them, are in the doc it links to — read that before changing the area.

**The data model** — [docs/architecture.md](docs/architecture.md)
- Rules are projected, never stored as occurrences. `public/shared/` holds the
  one projection and the one dedup; the Worker imports the same files.
- Recurrence rules store LOCAL wall-clock time; one-off events store UTC. Do not
  "fix" it. Times display in the PARISH's zone, never the viewer's.
- `/api/bundle` is `no-cache` + ETag, cached at the edge under the data version
  every admin write and cron run bumps. A rule on the wire carries its own
  columns only; the browser joins the parish back on.
- Every link is the one page (`public/index.html`, `public/next/`): the Worker
  writes the link's head and paints its card in, and fails open to the page as
  deployed. In `run_worker_first`, **a negation must never name an image extension**.
- A box on the page is drawn with `paint` (`public/shared/morph.js`), never
  `innerHTML`: a row keeps its element and its pictures by its name, and an
  island (`data-keep`) is the scripts' own.
- A link's calendar is the link + `.ics`: the lens's dates written out one by
  one (never an RRULE), each by its own id; a cancelled one stays, titled so,
  and a break's dates are left out of a subscription.
  Saved is the home for subscriptions: the page offers one date's file, and
  subscriptions only to what a person keeps (Saved, `/saved/<token>.ics`, and
  their lists, `/saved/<token>/<list>.ics`), never one per service. A
  parish's own link is for a poster, offered after Favourites or a list.
- A synthetic id is `"<scheduleId>:YYYY-MM-DD"`. The feed widens, never shrinks.
  A date segment is a FROM, never a single day.

**Editing** — [docs/editing.md](docs/editing.md)
- **Nothing disappears**: a cancellation is a tombstone. Editing a field keeps
  what an occurrence already is; only `status: 'approved'` revives. Why it is
  off is its `cancel_note`, shown in place of the description, never written
  into it.
- A week held otherwise ("the last Sunday in English", "not on the last
  Sunday") is an exception on the ONE rule (`schedule_week_exceptions`),
  projected with it; never a second rule paired by a shared title.
- "This and every following" ends or splits a rule with its own
  `effective_from`/`effective_to` — never edits it in place. Ending is the one
  deliberate exception to *nothing disappears*.
- A poster belongs to an occurrence (or a range of them) — or, for something
  held every week (a choir practice's flyer), to its rule, which every date
  shows unless its own says otherwise. A bulletin never goes on the rule.
- Several pictures of one poster (and a PDF's pages) are a gallery, never
  joined into one: a JSON list of paths in the same poster column. Read a
  poster value through `public/shared/posters.js`, never straight into an
  `<img src>`; what only a picture can be is its first.
- Adding an event is a draft until Publish: `drafts`/`draft_events` hold the
  parish's LOCAL wall clock, and only `…/draft-events/:id/publish` writes
  `events`, one card per request. A poster read only ever fills empty fields.
  A draft can move parish until then — scoped on both parishes; the read only
  suggests whose poster it is, and nothing moves a draft but a person.
- A read has two categories, whatever the image: regular services (the
  timetable, perhaps for a period) and one-off events (the feed, perhaps over
  several days). A dated change to a regular service is an override, published
  ONTO its occurrence (the saint as `patch_feast`), never a one-off beside it.
  A service is regular only by words on the image that say it repeats; no
  kind of image ("a sign") makes it so. Services are proposals a person adds
  one by one, carrying the poster only when it has no date on it. A dated
  card can be a date of a service in the same read (`new:<key>:date`):
  Publish adds the service, then the date onto it. Reads are written in
  English; the poster keeps the original, and a read never notes what is
  usual (no year printed, two languages).
- A read never cancels. A date a poster calls off (`draft_events.cancelled`)
  is a question on its own card: nothing publishes it until a person
  confirms it there, and then only as a tombstone on what is on file: a
  service's occurrence, or the parish's own one-off.
- `hidden` hides; `hide_live` and `parish_scoped` do not. Cancel and Suppress are
  confirmed because they look alike and are not.
- Combine is three mechanisms routed by the target id's shape, scoped per target.
  Its host is an event or one date of a service (`occurrence_parishes`).
  Read who takes part from `worker/lib/taking-part.mjs`, never `event_parishes` alone.
- Where is a unit of four fields: at home, at another parish, or a place of its
  own with a pin (a square on the map). `worker/lib/venues.mjs` reads it, for
  every route that takes one; `public/shared/places.js` says it (a parish's
  pill and its Maps place, or words to copy that Maps searches). A room of the
  church ("Church Hall") is at home and never looked up.
- A parish is chosen from the one list (`public/shared/parish-picker.js`):
  a form shows what is chosen and opens the list as a card, never a select or
  a list of its own. Where an ask is the point it lists every parish, marked,
  never narrowed to the person's own.
- Signed in is not editing: details and events open behind their own pencil;
  the timetable carries Add +, and its lines no pencil: a service is edited
  from a date's Edit (its date's menu, "Edit series"), for whoever may edit it.

**Sources** — [docs/sources-and-ingestion.md](docs/sources-and-ingestion.md)
- A parish's address is where the service is.
- A source line says when we last looked, never that it is right.
  `info_verified_at` is a person's check and nothing renders it.
- `parishes.read_from` (directory / website / hand) is the ONE thing an import
  asks before writing a parish; nothing writes a hand-kept one. The first hand
  edit at a read parish asks whether to keep it by hand. The rulings
  (`info_overrides`, tiers, pins) it replaced are retired.
- An admin edit records its own provenance; a timetable shows ONE source line.
- Adapters are a static registry; absence becomes a cancellation only under the
  guards in `tombstone.mjs`. A source's entry that IS a rule's occurrence lands
  ON it (nothing, or an adapter override), never as an event beside it; the
  model may pair or hold back, never cancel.

**People** — [docs/people-and-access.md](docs/people-and-access.md)
- Access says who you are; `admin_roles` says what you may do. Routes name a
  capability, never a role. An EMPTY table is nobody in production (an owner
  only under `wrangler dev`); the first owner is one row of SQL.
- Admin fails closed. `AGORA_DEV_ADMIN` is for `wrangler dev` only.
- `/api/ingest/whatsapp` is outside Access: it trusts Meta's signature and a
  phone linked by its code to an account, whose role is read per message. A
  forwarded poster becomes a draft, never an event. A phone nobody linked is
  its own sender (`wa:<number>`, never an address or a sign-in): what it sends
  is a suggestion, never a draft.
- A PDF or a "Gorgon code" is first offered to Gorgon over the `GORGON`
  service binding (`toGorgon` in ingest.mjs): Gorgon's scan editor waits for
  PDFs here. What Gorgon declines goes the usual way.
- A refusal with somewhere to go becomes an ask; "Suggest edits" becomes a
  suggestion to whoever may edit the parish, and a claim only when its box is
  ticked. None is a moderation queue: a suggestion is a message, never an edit
  waiting to apply. One made from an event keeps that event, and **Review
  change** is the event's own form filled in; only Save writes, and marks it Done.
- A claim emails the owners, and its decision the claimant, through the
  optional `EMAIL` binding (off until the account can send). An email never
  fails or undoes the write it reports.

**Shipping** — [docs/deploy-and-ci.md](docs/deploy-and-ci.md), [docs/database.md](docs/database.md)
- Every push to `main` deploys (Workers Builds). Green CI is the merge gate.
- Every PR gets a Worker Preview on a copy of the data. A Preview binds only
  `[previews]` in `wrangler.toml`; never put a secret there.
- CI parses every page script and opens the main doors in a browser
  (`e2e/doors.test.mjs`), and runs nothing else of `next/next.js`,
  `next/editing.js`, `next/month.js`, `bundle.js`, `map.js`: a change there is
  checked in a browser ([docs/browser-checks.md](docs/browser-checks.md)) and
  the PR says how. Check the way in, not just the behaviour; a new main screen
  gets its door in `e2e/doors.test.mjs`.
- A schema change is two files (baseline + `d1/migrations/`), and the migration
  is applied to production **before** the merge.
- The seed is a dev fixture, not production; never make it authoritative.
  `d1/seed-parishes.sql` is generated — `npm run gen:seed`.
- A Secrets Store binding is an object; read it with `readSecret()`.
  `ANTHROPIC_API_KEY` (the poster reader and the acronym suggestion, both
  Claude Haiku 5.5) is one, and optional.

## Where things are written down

| Doc | What |
|---|---|
| [docs/architecture.md](docs/architecture.md) | The lens, the bundle, the page at every link, dates, time zones, dedup, colours, the cron |
| [docs/editing.md](docs/editing.md) | Occurrences, series, posters, combines, modes, the three "hides" |
| [docs/sources-and-ingestion.md](docs/sources-and-ingestion.md) | Addresses, provenance, where a parish is read from, adapters |
| [docs/people-and-access.md](docs/people-and-access.md) | Roles, asks, suggestions, claims, notices, and setting up Cloudflare Access |
| [docs/deploy-and-ci.md](docs/deploy-and-ci.md) | Workers Builds, the CI gate, secrets |
| [docs/database.md](docs/database.md) | Schema, seed, migrations |
| [docs/history.md](docs/history.md) | The VM, the WhatsApp pipeline, scar tissue |
| [docs/roadmap.md](docs/roadmap.md) | What to build next, with prompts to start each phase |
| `docs/deploy.md` | The runbook, for a browser |
| `docs/browser-checks.md` | Driving the app with Playwright |
| `docs/adapters.md` | Writing an adapter |
| `docs/lite-pages.md` | Every link's head and painted card, previews, search |
| `docs/search-console.md` | Search Console exports, dated, from the baseline on |
| `docs/parish-ingestion.md` | Importing a jurisdiction's directory (`/ingest-jurisdiction`) |
