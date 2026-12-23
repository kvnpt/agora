# Database

The schema, the seed, and migrations. Split out of CLAUDE.md.

The schema is one baseline file, `d1/schema.sql` — not a migration chain.

```bash
npm run db:schema    # apply to remote D1
npm run db:seed      # the dev fixture — see below
npm run db:export    # dump production to backups/ (gitignored)
```

**The seed is a dev fixture, not a picture of production.** It holds 11 parishes
and 9 rules; production serves 293 parishes and 82 schedules, because six
jurisdiction directories — Greek, ROCOR, Antiochian, Serbian, Romanian and
Macedonian — were scraped and written straight to D1 rather than through the
repo.
`/api/parishes` is the answer to "what parishes exist" — `seeds/parishes.js` is
not, and cannot become one: the seed only ever inserts, so it can neither
correct an address nor move a pin. What it still earns its place doing is giving
`npm run dev` a non-empty local database and giving CI a schema smoke test.

Do not resolve that gap by making the seed authoritative. Adding deletes, or a
sync, would destroy 234 rows to match a file that never held them. The gap is
the design: rows come from scraping, and the repo does not track them. That also
means the repo is not a backup — `npm run db:export` and D1's Time Travel are.
`docs/parish-ingestion.md` is the record of how the import was done.

`d1/seed-parishes.sql` is **generated** from `seeds/parishes.js` by
`npm run gen:seed`. Edit the JS, regenerate, commit both. CI fails if they diverge.

**A schema change is two files, and CI now says so.** The baseline cannot
rebuild a live database, so anything structural needs a matching file in
`d1/migrations/`. `npm run check:migrations` builds a database from the previous
baseline, applies the migrations this branch adds, and diffs it against a fresh
one — columns *and their order*, CHECK constraints, indexes. It runs on every
pull request. A comment-only edit to the baseline passes without a migration,
which is most of the edits it gets.

**Apply the migration to production BEFORE merging, not after.** Merging is
deploying, and both orderings of the mistake fail quietly:

- deploy first, and a column named in an `INSERT (cols…)` fails **every** write
  to that table until the migration lands — adding `patch_poster_path` would
  have broken cancel, modify, combine and hide, not just posters;
- migrate first and it is always safe, because the deployed code does not
  reference the new column yet.

**A DROP is the other way round.** Until the code that reads a column is gone
from production, dropping it breaks every query that names it — `parishes.color`
was selected by `/api/bundle`, so dropping it first would have taken the site
down. So it is two pull requests: the first stops every read and write and
deploys; then the column is dropped in production, and the second brings the
baseline and its migration in line.

CI catches the two files disagreeing. It cannot catch production being behind,
so check it: `npx wrangler d1 execute agora --remote --command "SELECT …"`
before the merge.

Five features also create their tables on first use, with the same DDL, so a
deploy that beats its migration does not take them down: `parish_claims`
(016, `worker/lib/claims.mjs`), `drafts` / `draft_events` (018,
`worker/lib/drafts.mjs` — the add-event editor depends on them),
`parish_suggestions` (024, `worker/lib/suggestions.mjs`) and
`suggestion_posters` (025, the same file — a table rather than a column on
`parish_suggestions` so that it could be made on first use),
`saved_items` (029, `worker/lib/saved-items.mjs`), and `adapter_reads` (032,
`worker/lib/pairing-read.mjs` — without it an adapter asks Claude nothing). A test compares
each DDL with the baseline. `CREATE TABLE IF NOT EXISTS` cannot add a
column to a table that exists, so the later columns — `drafts.read_parish`
(019), and what a programme is read into (020: `drafts.read_language`,
`read_services`, `read_details` — written NULL since 18 Dec 2026, when details
stopped being read off pictures; `draft_events.occurrence`, `feast`) — are
looked for and added the same way when they are missing: one cheap read per
isolate, which tests run against databases made before 019 and before 020.
021 (a rule's own `poster_path` and `description`) has no such fallback —
`schedules` is read and written everywhere — so it goes to production before
the merge, like any other. So does 023 (venues: `location_parish_id`,
`location_lat`, `location_lng` on `schedules`, `events` and `draft_events`, and
their `patch_` columns on `schedule_overrides`); its draft columns are also
added on first use, as REAL for the two coordinates. So is 031's
`draft_events.parish_scoped` (the Add event card's Public / Parish only pill), as
INTEGER. So are 037's `drafts.images` (a WhatsApp forward's pictures after the
first, which waited to be joined into its poster; since 27 Nov 2026 a poster
of several pictures is a gallery in `poster_path` itself, and nothing writes
`images` — docs/editing.md) and `drafts.sender_name` (the
sender's WhatsApp name), as TEXT. And 038's `whatsapp_messages.suggestion_id`
and `parish_suggestions.images` (`lib/whatsapp.mjs` `addLaterColumns`): the
webhook reads `suggestion_id` for every message, linked phones' too, so a
deploy ahead of the migration must not stop it. And 046's
`parish_suggestions.event_id` and `changes` (`ensureSuggestionsTable`) and
`whatsapp_tickets.event_id`: the event a change was suggested from, and what
the read says it changes. 023 also backfills: an
event whose words already named a place and whose pin was not its parish's had
been geocoded there, so that pin becomes the place's own, and the event a square.

The seed is safe to re-run — every statement inserts only if the row is missing.
Parishes get `ON CONFLICT(id) DO NOTHING`; schedules have an AUTOINCREMENT id and
no natural key, so they use `WHERE NOT EXISTS` instead. A unique index would be
the tidier guard and is the wrong one: `week_of_month` makes "1st Saturday 9am
Liturgy" and "3rd Saturday 9am Liturgy" distinct rules that agree on parish,
weekday, time and title. Re-running creates missing rows; it never updates
existing ones.

The `*.console.sql` variants exist because the Cloudflare dashboard's SQL console
collapses newlines on paste, which turns a leading `--` comment into one comment
swallowing the whole file. Those have comments stripped and one statement per line.
