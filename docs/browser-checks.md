# Checking the frontend in a browser

CLAUDE.md names the limit: CI covers `public/shared/` and the Worker well,
parses every page script, and opens the main doors in a browser
(`e2e/doors.test.mjs`, below) — but runs nothing else of `next/next.js`,
`next/editing.js`, `next/month.js`, `bundle.js` or `map.js`. So a change to
rendering, filtering or wiring merges on the strength of whatever its author did
to check it. This is how to do that here, and what has already cost time.

Everything below was worked out the hard way. It is written down so the next
session spends its time on the change rather than on the harness.

## Where the bugs actually are

Two shipped-and-caught bugs in one week, both the same shape:

| | The logic | The way in |
|---|---|---|
| Combine asks | correct, tested, 26 passing tests | the parish list came back **empty** for a contact, so the ask was unreachable |
| Parish notices | correct, tested, 6 passing tests | `renderProposals()` early-returned before the new section, so it never rendered for the only person who sees it |

Neither was a logic error and neither could fail a test. **The risk concentrates
at the entry point to a new feature — the control that reveals it — not in the
feature's behaviour.** Test the behaviour, then open the thing and look for the
door.

A useful habit: before writing a browser script that drives a new control,
write one that just asserts the control is *there*, for the role that is
supposed to see it. Both bugs above would have died in thirty seconds.

## The doors CI opens

`e2e/doors.test.mjs` is that habit kept: CI's `doors` job opens the main
screens the way a person does and fails on anything the page throws or logs —
home on a phone and wide (the map, the parishes in view counted, the
collections), a parish's card from the parishes in view and from its link, its
Calendar and Month, the account menu's Notifications, Favourites and Saved,
the Link WhatsApp card a reply's link opens (`/?wa=<token>`), the owner's Whose phone? from a suggestion in Notifications, and, as an owner, Add service and Edit service through to the timetable, the sign-up form from `/join` and `/<parish>/join`, an approved sign-up's Open in People, a done suggestion's, through to Give a role, and a change suggested from an event, through Review change to saved. It builds its own database from the baseline and the seed and
starts its own `wrangler dev` (port 8797, its own `--persist-to`), so it runs
beside `npm run dev` without touching it:

```bash
npm run test:doors      # about 20s; a failure leaves e2e/out/<test>.png
```

It caught, when they were put back: #168's Add service and Edit service
(the weekday ticks gone), a syntax error in `month.js` (Month only) and one in
`next.js` (every door). Keep it to doors — a new main screen gets one there; a
PR's own behaviour is still checked by hand, below.

## Running the page

```bash
npx wrangler d1 execute agora --local --file=d1/schema.sql      # first run only
npx wrangler d1 execute agora --local --file=d1/seed-parishes.sql
npm run dev
```

**Wait for readiness, never a fixed sleep.** `wrangler dev` takes 15–40s here:

```bash
for i in $(seq 1 14); do
  sleep 3
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:8787/api/admin/ping)" = "200" ] && break
done
```

**Stopping it: do not `pkill -f workerd`.** The pattern matches the shell
running the command, which kills the shell mid-command and loses whatever
followed it in the same line. Use:

```bash
ps aux | grep -E "wrangler|worke[r]d" | grep -v grep | awk '{print $2}' \
  | while read pid; do kill "$pid" 2>/dev/null; done
```

**`wrangler dev` flakes.** An empty `✘ [ERROR]` with `Error: Network connection
lost` in `~/.config/.wrangler/logs/` is its proxy dying, not the Worker. Restart
and re-run; it is not your change.

## Playwright

Chromium is preinstalled. **The path is versioned** — `/opt/pw-browsers/chromium`
is a directory that does not contain the binary:

```js
chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' })
```

Check with `ls /opt/pw-browsers` if a launch fails; the version moves.

Install the driver into the scratchpad, not the repo:

```bash
cd "$SCRATCHPAD" && npm init -y >/dev/null && npm install playwright
```

### Console noise that is not yours

Two failures are environmental and appear on every page load. Filter them, or
every run reports errors:

- `ERR_CERT_AUTHORITY_INVALID` — `api.iconify.design` is blocked by the agent
  proxy. /admin still draws its glyphs from it, so a blank button there is
  usually this, not your CSS; the page's icons are inline SVG.
- `404 (Not Found)` for `/tiles/oceania/{z}/{x}/{y}.mvt` — the basemap archive
  is not in local R2, so the Worker has no tiles to give and the map is a grey
  rectangle. `docs/deploy.md` covers it. Worse,
  the map's `load` never fires, so **the map's loader stays up** over it. (The
  page's own layers go on at `style.load` since 30 Oct 2026, so the dots are
  there under the loader.)
  To check anything on the map, drop the archive's source from the base style
  before the page asks for it:

  ```js
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const orig = window.buildBaseStyle;
      window.buildBaseStyle = async (...a) => {
        const st = await orig(...a);
        const bad = Object.keys(st.sources).filter(k => (st.sources[k].tiles || []).some(t => t.includes('/tiles/')));
        bad.forEach(k => delete st.sources[k]);
        st.layers = st.layers.filter(l => !bad.includes(l.source));
        return st;
      };
    });
  });
  ```

  Glyphs and sprites are served locally, so labels and icons still draw.

```js
page.on('console', m => {
  const t = m.text();
  if (m.type() === 'error' &&
      !/ERR_CERT_AUTHORITY_INVALID|\/tiles\/|404 \(Not Found\)/.test(t)) {
    errors.push(t);
  }
});
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
```

Keep `pageerror` **unfiltered** — that is your code throwing.

A 403 from `/api/admin/*` may be the thing under test (a refusal you designed),
so filter it only in scripts where it is expected.

### Waiting for the page to be ready

`networkidle` is not enough. A link's first paint is the Worker's card
(`.sheet.open.ssr`), which next.js replaces with its own once the bundle is in;
a click on the painted one is a plain link. Wait for the page's own:

```js
await page.goto('http://localhost:8787/sgr', { waitUntil: 'load' });
await page.waitForSelector('.sheet.parish.open:not(.ssr)', { timeout: 20000 });
```

The admin ping lands after that, and an editor's controls with it. Wait for the
door itself — `[data-edit-details]` on a parish, `[data-edit-event]` on a date — which is
also the check that it is there for the role that should see it.

## The trap that used to waste an hour

`/api/bundle` was served `max-age=60, stale-while-revalidate=600`, and a bare
`fetch('/api/bundle')` handed back the browser's copy without asking — so a
write you had just made looked like it never happened, in probes and, worse, in
the app after pressing Back to app in /admin.

It is now `no-cache` with an ETag (`worker/lib/data-version.mjs`): the browser
asks every time and gets a 304 when nothing moved. Every successful write under
`/api/admin/` bumps a data version, which is also what the edge cache keys the
body on. So a plain `fetch('/api/bundle')` after a write is current.

Two things can still look stale, and neither is the browser:

- **Another Cloudflare location** trusts its copy of the version for 15
  seconds. The location that took the write updates at once, and a browser
  script talks to one location, so this bites only when comparing two
  machines.
- **A write that never went through the Worker** — an import run from a
  terminal straight into D1 — does not bump the version. Its body stays cached
  for up to ten minutes. Bump by hand (any admin write does it) if you need it
  sooner.

`x-data-version` on the response says which version answered.

## Every link is the page, with its card painted in

Since v3 took `/` (docs/lite-pages.md), every page path is the same page, with
the link's head and card written in by the Worker. Things that follow for a
browser script:

- **A changed head or card renders stale.** They are kept at the edge under the
  data version and the hour, which only an admin write or the clock moves — so
  after editing `page-card.mjs`, `page-head.mjs`, `lite-page.mjs` or
  `lite-timetable.mjs`, bump the version (any admin write) or stop `wrangler dev`,
  `rm -rf .wrangler/state/v3/cache`, and start it again. The page around them is
  read fresh on every request.
- **Check the painted card with JavaScript off too** (`javaScriptEnabled: false`);
  it is meant to read without it.
- `curl -D - http://localhost:8787/sgr` shows `x-agora-page: parish` (or `event`,
  `timetable`, `home`, `other`); `failed-open` means the Worker could not read D1
  and served the page as deployed.
- **A collection's link opens its card over the page** (`/sun/liturgy`, `/greek`),
  covering the filters button. Press Escape first to reach the page under it.
- **The dev bypass makes every browser an admin.** For a visitor, answer
  `/api/admin/ping` with a 403 in the context (`ctx.route`).

## Pictures that blink

A list drawn again must keep its pictures (`paint`,
[architecture.md](architecture.md)). Chromium cannot show you a blink: it draws
a picture it holds the moment its element exists, so a film of production's
map moving shows nothing wrong there, and nor does WebKitGTK. It is Safari on
a phone that draws the new element late. Count the cause instead: `<img>`
elements made while nothing new came into view.

```js
// before the action; then act; then read window.__made
const known = new WeakSet(document.images); window.__made = 0;
new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
  for (const i of n.nodeType !== 1 ? [] : n.tagName === 'IMG' ? [n] : n.querySelectorAll('img'))
    if (!known.has(i)) { known.add(i); window.__made++; }   // a moved one is not made again
}))).observe(document.documentElement, { childList: true, subtree: true });
```

Do the action once unmeasured first, so nothing counted is a first fetch. To
check a paint is right, wrap `AgoraMorph.morph` and compare the box afterwards
with a `<template>` holding the same markup (islands aside): the two must be
`isEqualNode`.

## Useful handles the page exposes

```js
window.openParishSheet(id)        // open a parish card without clicking the map
window.agoraOpenEventSheet(id)    // open an event card by id, synthetic ids too
window.NextEdit.editDetails(pid)  // the details pencil
window.NextEdit.editLine([ruleId])// a date's Edit series
window.NextEdit.editEvent(id)     // an event card's pencil
window.NextEdit.addEvent(pid)     // the add-event editor, as Add + opens it
window.NextEdit.addService(pid)   // Add schedule
window.agoraStateRef              // what map.js reads
```

Each `NextEdit` call checks the capability first, as its control does, so one
that does nothing for a role is the same answer the page gives.

## Driving the roles

`AGORA_DEV_ADMIN=true` makes `adminIdentity()` return `'dev'`, so the role is
whatever `admin_roles` says for `'dev'` — and an **empty table means owner**
(the bootstrap rule, which only `AGORA_DEV_ADMIN` turns on; in production an
empty table is nobody). Switch roles between reloads:

```bash
D1="npx wrangler d1 execute agora --local --command"
$D1 "DELETE FROM admin_roles"                                        # bootstrap owner
$D1 "INSERT INTO admin_roles (email, role, parish_ids)
     VALUES ('dev','parish','[\"antiochian-stgeorge-redfern\"]')"    # parish contact
$D1 "UPDATE admin_roles SET role='owner', parish_ids=NULL WHERE email='dev'"
$D1 "INSERT INTO admin_roles (email, role) VALUES ('someone@else','owner')"  # no role at all
```

A reload is needed after each — the page reads the role once, by `checkSignIn()`.

### Making the client and the server disagree

Several controls predict what the Worker will say (the add-event editor decides
whether a card's publish will be an ask before making it). To exercise the
fallback path you need them to disagree, and the only reliable way is to
**change the role underneath an open dialog**:

```js
// Open as an owner: the client predicts no refusal and sends no `propose`.
await page.locator('.sheet.parish.open .add-box[data-suggest="An event"]').click();
// …type a card and add another parish under "Include other parishes…" → Add parishes…
// Narrow the role in D1, then press. The Worker refuses; the card shows the ask.
execSync(`npx wrangler d1 execute agora --local --command "INSERT INTO admin_roles ..."`);
await page.locator('.new-event-modal [data-ee="publish"]').click();
```

That path found a real bug the first time it was driven: typing the reason
cleared the refusal, so the second press went without the ask and was refused
again.

### Resetting between runs

Event state accumulates and will make the second run of a script behave
differently from the first — a candidate list that was empty is not, an
occurrence that was `approved` is `combined`. Reset first:

```bash
npx wrangler d1 execute agora --local --command \
  "DELETE FROM schedule_overrides; DELETE FROM event_parishes; DELETE FROM event_replaces;
   DELETE FROM events; DELETE FROM admin_proposals; DELETE FROM parish_notices_seen;
   DELETE FROM draft_events; DELETE FROM drafts; DELETE FROM admin_roles;"
```

## The add-event editor and the poster reader

The editor (`public/shared/event-editor.js`) is the same component on the page
(`.new-event-modal`, behind the dotted **Add +** under a card's Calendar) and in
/admin (`#add-event-editor`, behind **Events** → + Event). Its controls carry
`data-ee` hooks — `parish` (the picker's row: tap its `.pp-field` and the list
opens; /admin has no select of its own any more), `suggest` and `move-suggested` (whose poster it is, and the one-tap
move), `poster-input`, `drop`, `status`, `publish`, `save-draft`, `discard`,
`add-card` — and each field `data-ee-field="title"` and so on.

**Reading a poster needs Claude, and a browser check should not.** Point the
Worker at a local stand-in that answers `POST /v1/messages` with a canned
stream, slowly enough to watch the fields fill:

```bash
# A stand-in for the Messages API: replays a canned Haiku stream per mode
# (one event, three events, not_an_event, a 529 — and `elsewhere`, St Elias,
# Wollongong's poster as read at another parish, for the move; two boards of
# service times and a programme; `recurring_croydonpark`, a choir practice's
# weekly flyer; `christmas_croydonpark`, a two-date poster as it was misread
# before 18 Dec 2026; `feast_ignatius`, four dated cards for the list) with a delay
# between deltas. Switch with POST /__mode {"mode": "elsewhere"}.
node scripts/mock-anthropic.mjs 8788 &

# The Worker reads the key through the Secrets Store binding; give the local
# store one (any value — the stand-in does not check it).
npx wrangler secrets-store secret create caf2bffa59d544e88e6649b71c3e6c09 \
  --name ANTHROPIC_API_KEY --scopes workers --value local-test-key

npx wrangler dev --local --var AGORA_DEV_ADMIN:true \
  --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788
```

`setInputFiles` on `[data-ee="poster-input"]` needs a file a canvas can decode
— a `page.screenshot()` written to disk is one. The stream itself can be read
without a browser: create a draft with `POST /api/admin/drafts`, then
`curl -N -X POST localhost:8787/api/admin/drafts/<id>/poster -H 'content-type:
image/jpeg' --data-binary @poster.jpg` prints the frames as they arrive.

Drafts accumulate between runs and fill the "Saved drafts here" strip; clear
them with `DELETE FROM draft_events; DELETE FROM drafts;`.

**A poster forwarded on WhatsApp.** `scripts/mock-whatsapp.mjs` stands in for
Meta: it serves an image as a media id, records the Worker's replies, and sends
the Worker webhook POSTs signed as Meta signs them.

```bash
node scripts/mock-whatsapp.mjs serve 8789 &
npx wrangler dev --local --var AGORA_DEV_ADMIN:true \
  --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788 \
  --var WHATSAPP_GRAPH_URL:http://127.0.0.1:8789 --var WHATSAPP_TOKEN:local \
  --var WHATSAPP_APP_SECRET:local-secret --var WHATSAPP_VERIFY_TOKEN:local \
  --var WHATSAPP_PHONE_NUMBER_ID:111 --var WHATSAPP_NUMBER:15551234567
# Link the stand-in phone, then forward a poster with its words:
CODE=$(curl -s -X POST localhost:8787/api/admin/whatsapp/code | node -pe 'JSON.parse(require("fs").readFileSync(0)).code')
node scripts/mock-whatsapp.mjs send --text "LINK $CODE"
node scripts/mock-whatsapp.mjs send --image poster.png --caption "Mums Group, first Fridays…"
curl -s localhost:8789/__replies
```

`send --pdf programme.pdf --caption …` forwards a PDF as WhatsApp sends one (a
document): it should make one draft whose poster is the `.pdf`, and the reader
stand-in's `/__calls` count it under `pdfs`. Opening the draft's link should
load pdf.js, `PUT …/poster?from=…pdf` with a form of its pages, a `picture`
each, and turn the "PDF" thumbnail into a gallery of them; dropping the same
PDF on Add an image should `POST` it as `application/pdf`, show its pages at
once, then make the same `PUT`.

A forward of several pictures is several `send --image`s at the same
`--at` second, the caption on the first. One poster over several pictures
should make one draft whose poster is a gallery of them (a JSON list in
`drafts.poster_path`), shown so in the editor with no `PUT`; several
posters should make a draft each, with its own picture and its own part of
the caption, and one reply listing them. The stand-in answers the sort
first (from the mode's `posters`; `forward_smmh` has four), then one read
per poster: `/__calls` shows the sort ending "Sort the images." and each
read "announcement n of the k".

**A read that stops part-way.** `POST /__mode {"cut": 2}` makes each read
stop out of room after two events, part-way into the third, and a read on
say the last one again, as a model does. Dropping a PDF with
`feasts_november` should read on by itself ("Reading the rest of the
poster, after Sun 8 Nov…") until all six cards are there, in order, with
no card left over; with `"cut": 1` the reads in a row stop at four and
**Read the rest** shows under the poster's note, and a tap finishes it.
Forwarded on WhatsApp, the reply should say "I read it as far as …", and
the draft's link open with the note and **Read the rest**. `{"cut": 0}`
reads whole again.

**A notice of a break, in words alone.** `POST /__mode {"mode": "notice_break"}`
reads SPP's compline notice (3 Dec 2026): "Tomorrow will be our final small
compline… a hiatus from the 7th of December and be back February 2027". Give
the parish the seven nightly rules first (one per weekday, "Small Compline -
Online", 20:50–21:30, prayer, one timetable line) and the acronym `spp`, then
`send --text` the notice and, after it, `send --text "/spp"`. There should be
one draft, moved to SPP, its card linked to the line's first rule and reading
"The message puts Small Compline - Online on a break, Mon 7 Dec to Sun 31 Jan",
with no "Reader:" lines under it (the notes on both days show when the
date is opened); the reply says "a break in Small
Compline - Online, …". Move the first day to the 5th (the link stays), Confirm
the break, Publish: `schedule_breaks` should get seven rows, one per rule,
5 Dec to 31 Jan, the description as the note, and the parish's Calendar show
BREAK from Sat 5 Dec, with Fri 4 Dec still on.

`break_mayshill` is a notice at no parish: an owner's forward of "Bible
Studies on break for the rest of the year at Saint Marys Mays Hill" (16 Dec
2026), the parish printed without its apostrophe. Give St Mary's, Mays Hill a
Wednesday "Bible Study" rule and `send --text` the words: the reply should
say "a break in Bible Study, Wed 16 Dec to Thu 31 Dec. It's a draft at St.
Mary’s, Mays Hill", and the draft's link open there with its card on that line.
`cancel_smmp` is "SMMP Bible studies cancelled today", read with the
initials not expanded: give St. Mary’s, Mount Pritchard the acronym SMMP and a
Tuesday "Bible Study", and the words land there, the card on that line.

**A read longer than the half-minute.** `wrangler dev` runs the `READS`
queue locally (its line in the bindings table says `Queue local`), so a
forwarded poster is read by `queue()` in `worker/index.mjs`, as in
production. `POST /__mode {"think": 40000}` makes each read think 40 seconds
before its first word, as the real reader did over Cabramatta's timetable.
Forwarding a PDF with `feasts_november` should then answer "still being
read" at 22 seconds and "Read it: Great Vespers, … and 5 more" at about 45,
with the six cards on the draft. A draft opened while it is read says so,
and fills in when it is done. Under `wrangler dev` a read whose editor is
closed is not stopped (the local proxy keeps the connection), so the
hand-off to the queue is checked by the tests only
(`worker/routes/admin.drafts.test.mjs`). `{"think": 0}` answers at once
again.

## A poster of several pictures

A gallery (`public/shared/posters.js`, `.css`) is checked on a phone and a
desktop, light and dark: on the event card it swipes a picture at a time (a
`touchscreen` swipe in Playwright's iPhone profile, or `scrollLeft` on its
`.pg-track` and a `scroll` event), its dots follow, and the card under it
does not move down with the swipe (iOS). On a desktop the arrows come with
the pointer and go at either end; ← → move it when it has the focus. A tap on
a picture opens the full-size viewer at that picture. A link's card painted
by the Worker (`curl` an event's link and look for `class="pg"`) swipes before
next.js has run, and stays on the picture it was on when the page takes it
over and draws the card again. Put a gallery on an event in the local
database by hand: `UPDATE events SET poster_path = '["/posters/a.jpg","/posters/b.jpg"]'`,
with both objects put in local R2 (`npx wrangler r2 object put agora-assets/posters/a.jpg --local --file …`).

Apply `d1/migrations/036-whatsapp.sql` and `037-whatsapp-pictures.sql` to the local database first, and give
the parish an acronym so the reply's link has one. The home page should show
the poster under **From WhatsApp**, the parish card's + a red 1, and the
reply's `?draft=` link open the editor with the words in their box — and,
closed again, the + count gone and the home page's line still there without
its red dot, until the draft is published or discarded. `--forwarded --text …` sends words alone; a mode with
`"delay": 900` on the reader stand-in keeps the read going long enough to open
the link mid-read and watch it fill. Editing a file under `public/` reloads
`wrangler dev`, which drops a message still waiting under `waitUntil`: send
again.

**Boards and programmes.** Three more modes are written from real photos —
`times_rookwood` (St Athanasios, Rookwood's board: Saturdays 8–10, Sundays 8–11,
in Greek), `times_doonside` (Sts Peter & Paul, Doonside's: Sunday 10am in Arabic
and English, 6pm on the 2nd and 4th Sundays in English) and
`programme_rookwood` (St Athanasios's October 2026 programme, nine dates with
their saints). Each is what a good read of that photo says; drop any image with
the mode set. A board's services show their review ("Held regularly — for the
timetable") above an empty, hidden card: **Add to timetable** should ask "keep
it by hand?" at a parish read from a directory and add the rule with no source
of its own (a board has no date on it, so it carries the picture). Rookwood is
not in the seed, and a programme only matches once the board's two rules are on
file — so run the board first. The programme's cards should all carry
**regular service**, and Publish should write nine overrides with
`patch_feast` and the poster and no row in `events`. At Doonside the 10am
Liturgy is on the seed's timetable: it says "✓ On the timetable" and offers
its languages and **Put this poster on it**; the 6pm is **Add to timetable**.

**The list of shut cards.** `christmas_croydonpark` replays St John the
Baptist, Croydon Park's Christmas poster as it was read before 18 Dec 2026
(called a sign, the address as details, a note that the Arabic translates the
English and the year is not printed): the draft should say none of it, title
itself "Add an event", and list Matins and the Liturgy on 24 Dec under
"Thursday 24 Dec" and the Liturgy on 25 Dec under "Friday 25 Dec".
`feast_ignatius` gives four cards over a Saturday and Sunday: each day a
header, the time large ("3PM"), SOCIAL under the first, the parish's
jurisdiction colour as the line, a bin and the language pills on each row. Bin
one and open another: the open one is boxed and keeps its place.

**A one-off that is really weekly.** `weekday_dandenong` is St Paul,
Dandenong's "Sunday" poster as it was read on 31 Oct 2026: Matins and the
Liturgy as events on the coming Sunday, Sunday School and Fellowship as
services. Open a card: **Weekly** beside Date
(`[data-act="regular"]`) should move it under "Held regularly", open, with
English and Arabic still ticked; with both moved the cards go and the bar
says **Done**. **Add to timetable** should write the rule with the poster on
it.

**Dates called off.** `programme_called_off` is a December 2026 programme at
Sts Peter & Paul, Doonside (a seed parish): a Sunday with its saint, "no
evening Liturgy" on the 13th with no time printed, and no Liturgy on the 27th.
Add the evening service first (`INSERT INTO schedules (parish_id, day_of_week,
start_time, end_time, title, event_type, week_of_month) VALUES
('antiochian-stspeterpaul-doonside', 0, '18:00', '19:30', 'English Divine
Liturgy', 'liturgy', 'second,fourth')`) and apply
`d1/migrations/039-draft-cancelled.sql`. The two cards should each show the
dashed red box (`.ee-cancel`) on the shut card, the chip "confirm the
cancellation", and Publish shut. **Confirm: it is cancelled**
(`[data-act="cancel-yes"]`) turns the chip to "cancels this date" and the row
to a struck CANCELLED one; **It is still on** (`[data-act="cancel-no"]`) makes
it an ordinary date. Publish should write `kind = 'cancelled'` with the
description and the poster and no `patch_title` or `patch_start_time` for the
one confirmed, `modified` for the others, and no row in `events`. Unlinking a
confirmed card (`.ee-occ-link`) should say "nothing to cancel" and shut
Publish again.

**Past dates and the bin.** `programme_gladesville` is St Andrew,
Gladesville's November 2026 programme as it was read on 3 Nov 2026, "Sunday 1"
in 2027. The read should put it back in 2026 with a note, and (on or after
2 Nov 2026) its card should start greyed, struck through and dashed, with its
bin (`.ee-bin`) a red disc and Publish counting one fewer. Tapping a bin
toggles `draft_events.discard`; Publish should write every card but the marked
ones and leave no draft behind.

**The move.** With `elsewhere`, drop a poster at St Nicholas, Punchbowl (a seed
parish): the suggestion names St Elias, Wollongong and the venue holds its
address. **Move it there** should leave the picker on St Elias, the suggestion
gone, the venue empty, and `drafts.parish_id` changed; Publish should land the
event on St Elias's sheet. As a contact of Punchbowl alone, the suggestion says
whose it is and offers no button, and the picker is the one parish, with nothing to open.

**Suggest edits with a poster.** The page needs somebody with no role: insert
an owner who is not `dev` (`INSERT INTO admin_roles (email, role) VALUES
('someone@else','owner')`) and open `/admin?suggest=<parish id>`. The door is
**Add an event**; the poster box is `#suggest-poster-pick`, its input
`#suggest-poster-file` (`setInputFiles`), its status `#suggest-poster-status`,
and the which-event select `#suggest-poster-pickone` (`three` mode). Assert the
input and the select are *hidden* too: the form's `display: block` beats
`[hidden]`, which is how they first came out visible. A lapsed Access sign-in is
`page.route('**/api/admin/suggestions/poster**', r => r.abort())` — the form
should offer **Confirm my email again** and bring back what was typed.

**A change suggested from an event.** As that same nobody, open an event's card
and tap **Suggest an edit** at its foot: the event is the chosen topic, and the
suggestion's row holds its `event_id`. `scripts/mock-anthropic.mjs` answers the
read with whatever `POST /__mode {"change": {…}}` last set. Then give `dev` a
role and open Notifications. Drive **Review change** for each shape: a time (its
part is violet), one of every date (the save question says so), a cancellation
(nothing filled in, **Cancel it…** with their reason written), one with a poster
(its switch, and the event's poster after Save), one never read (`changes` NULL:
the button says Reading… first), and one whose event is gone. Closing the form
must leave the suggestion open.

## The parish picker

One list wherever a parish is chosen (`public/shared/parish-picker.js`,
docs/editing.md). Its doors, each to be opened when it changes:

| Door | How to reach it |
|---|---|
| A list's **Add parishes** | home → Your lists → **New list** (a `prompt()`: `page.on('dialog', d => d.accept(d.defaultValue()))`), or `[data-act="addparishes"]` on a list's card |
| Add event's **Parish** | `.new-event-modal [data-ee="parish"] .pp-field` |
| **Where → Another parish** | `[data-vp-mode="parish"]`: with none chosen the list opens at once; chosen, `[data-vp-parish] .pp-field` |
| **Include other parishes** | Add event: `.ee-combine summary`, then `.pp-add`. Edit event: `[data-ev-combine]`, then `.combine-backdrop .pp-add` |
| Edit event's **Parish** | `[data-ev-parish] .pp-field` (a one-off, for somebody with more than one parish) |
| **Become an editor** | the foot's `[data-become-editor]`, as a visitor: `[data-sg-parish] .pp-field`; or its link, `/join` (`/<parish>/join` has the parish chosen) |

The card is `.pp-backdrop` (`dialog.pp-dialog` in /admin), a row
`.pp-row[data-pp-id="<parish id>"]` (`.on` when chosen), the switch
`[data-pp-sort="juris|place"]`, the arrows `[data-pp-order]` (`aria-pressed`
when nearest first), a section's heading `[data-pp-sec]`, the
search `.pp-find input`, a chosen chip's × `[data-pp-drop]`, and Done the bar's
`[data-frame-primary]`. A folded section holds no rows until it is opened or a
search finds one in it. The seed has twenty parishes; the list is only itself
with production's three hundred, which a script can put in the local database
from `https://orthodoxy.au/api/bundle` (parishes, schedules, events: the
columns the bundle carries).

A visitor's lists are sent to the account (`/api/admin/saved`), and under the
dev bypass every browser is `dev`: lists made by one run are there in the
next, so "Parishes to visit" becomes "Parishes to visit (2)".

## Screenshots

Worth taking; they catch layout problems nothing else will (a native date input
clipping to `09/22/2` in a three-column grid, for one). Clip to the region:

```js
const b = await page.locator('#btn-account').boundingBox();
await page.screenshot({ path: 'out.png',
  clip: { x: b.x - 60, y: b.y - 14, width: 130, height: b.height + 28 } });
```

Remember the missing glyphs in /admin — an empty-looking button there is probably iconify.

## What to say in the PR

CLAUDE.md asks for it, and means it: *"Tests pass" is not, when no test ran the
line that changed.* Say which paths you drove and what you observed —
"11 parishes offered with 10 tagged, was 1 and 0" is a check; "verified in the
browser" is not.
