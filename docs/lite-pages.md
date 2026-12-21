# Shared links: the page, with its head and card

A link somebody sends — `/sgr`, `/sgr/next-tue`, `/sgr/wed/liturgy`, `/sgr/evening`,
`/sgr/timetables`, `/102`, `/42:2026-10-04`, `/en`, `/greek/qld` — is answered with the
page: v3, one page that reads its own address (`public/index.html`,
`public/next/next.js`). A chat app previewing the link and a search engine reading it run
no JavaScript, so the Worker writes what the link is into the page before it leaves —
its title, description, preview image, canonical URL, robots line and structured data —
and paints the card the link opens (the parish's, the event's, the collection's) into it.
A person sees that card at once, before the bundle has arrived; next.js takes its place
the moment it opens its own.

Until October 2026 these links were answered with **lite pages**: a separate
server-rendered card over a hero picture (`public/og/hero.jpg`), wearing the old app's
`/app.css`, with `?app` and an `agora_admin` cookie as ways past it into the app, and
**page mode** for an admin, the app laying its sheet out as that page so the editors
were there. v3 replaced both the app and the lite pages: every link gets the one page,
which edits in place for whoever may, so there is nothing to step past and no cookie to
read. The lite pages' models stayed (`lite-page.mjs`, `lite-timetable.mjs`); their
markup went.

## How a request finds it

1. **`run_worker_first = ["/*", …negations]`** in `wrangler.toml` sends every page path
   to the Worker. The negations keep static files off it, and they are the load-bearing
   part: `*` matches across `/` and negative rules are tested first, so they must name
   directories and **text** extensions only. An image extension (`!/*.png`) would send
   `/posters/x.png` to the asset router, which has no posters.
2. The API, the R2 proxy (`/tiles`, `/logos`, `/posters`) and the payment links
   (`/smg/donate`) match first. `/next/…`, where v3 was built, is sent to the same path
   without it, for good (`nextRedirect` in `worker/index.mjs`); so are the old service
   names (`renamedPath` in `url-state.js`).
3. `servePage` (`worker/routes/pages.mjs`) classifies the path with
   `public/shared/url-state.js` — **the same grammar the page parses with** — in
   `pageOf`: one parish (with any day / part of the day / service / date focus, and
   `/timetables`), a bare event id, a collection or any other filter link (a
   timetable), the home page, the sign-up form (`/join`, `/smg/join`: its own words,
   noindex, over the home page or the parish's card, and never the lite version), and
   anything else (`/2026-10-25`, `/donate`). A site path or a file is not a page and
   goes to the assets.
4. It fetches the page as deployed (`SHELL`, `/`, from `ASSETS`) and fills its marks: `<!--page:head-->…<!--/page:head-->` with the link's head
   (`worker/lib/page-head.mjs`), and `<!--page:card-->` inside `#sheets` with its card
   (`worker/lib/page-card.mjs`). `withPage` does both.
5. **It fails open.** A read that throws serves the page as deployed, whose own head is
   the home page's, noindex and with no canonical, so a failure never tells a search
   engine that one link is another. A parish or an event that is not there is a 404
   with the home page's words.

## What the head says

- **A parish** (`/sgr` and every focus on it): its name, its address and its next
  services as the description, its logo as the preview, its Church structured data
  (`churchJsonLd`). Indexable at its plain link alone; `/greek/sgr` and `/sgr/en` open
  the same card under the same canonical, and are not offered to a search engine.
- **An event** (`/102`, `/42:2026-10-04`): its title, when and where, its poster as the
  preview. Never indexed (below). A poster previews as a JPEG at
  most 1200px wide, cut by the zone's image transformations (`previewImage`): a
  1.4 MB PNG may show no picture in WhatsApp, which is said to drop images over about
  300 KB. A workers.dev Preview, which cannot transform, sends the poster itself.
- **A filter link**: the timetable's heading (`timetableHeading`, whose words are
  `public/shared/link-words.js`, which the page's parishes in view read too), a collection
  indexable once its page lists somebody, every other mix noindex.
- **Words that name no parish** (`/vigil`, `wordsPage`): what the site's search
  finds for them (`findAcross`, as the page reads it). A parish by its name is its
  card, and all found at one parish is its first, as above; several places are “the
  words” at those places, the first poster found as the preview, no card (the page
  builds the Search card), and the lite version lists the places. Nothing is a
  404, its words in the lite search box. Never indexed.
- **The home page**: the site's own words. **Anything else**: the home page's words,
  noindex.

The words come from the models: `liteMeta` for a parish or an event, `timetableMeta`
for a filter link. `page-head.mjs` writes them.

## The card painted in

`worker/lib/page-card.mjs`, pure (models in, markup out; covered by `node --test`).
The same sheet next.js draws, in the same class names (`public/next/next.css`), with
what a first paint needs: a parish's names and address, its line of pills (Google Maps,
Call, Website, the stream, Donate, then its own links), its Today (as the page's: what is on now, each row
saying Now, then "Later today", else the rest of the day under "This evening" when it is all the
evening, else "Tomorrow"; the Evening divider where the day has both; nothing today or
tomorrow, no box), its timetable, what is
coming up and its details; an event's day, time, place and languages, a line each under its
title, its poster, its description with its links as links (`public/shared/linkify.js`), and,
for a date of a regular service, its Calendar (that date outlined, then its timetable line's
dates in the window); a collection's parishes and their times. Nothing
on it is a control that needs the page's script, except Close, which is a link home.
While it is up the page's scrim shows under it (`.ssr` in `next.css`), and next.js
replaces it with its own sheet (`pushSheet`) with no slide.

What the two cards read is shared: the timetable's lines are
`public/shared/timetable-lines.js`, the source lines `source-line.js`, a collection's
look `collections.js`. The markup is written twice, in `page-card.mjs` and `next.js`;
keep them saying the same thing.

**What a parish's or an event's card holds** is `worker/lib/lite-page.mjs`
(`liteModel`), pure:

- the occurrences come from `expandFrom` + `buildFeed`, the same functions `bundle.js`
  runs in the browser, over one parish's rows (`fetchWindowRows({ parishId })`);
- the pin follows the page's rules (`firstEventOnDay` in `url-state.js`): an id pins its
  event, a day pins only an event ON that day, a service, weekday, part of the day
  (`/sgr/evening`, split at 2pm on the parish's clock), kind (`/sgr/talks`) or
  language (`/sgr/en`) or a word nothing else claims (`/smmp/disco`, read as the
  search box reads it, a season ahead, noindex) pins the next that answers, which is the event the page
  opens in front of the parish's card, and its head names it; the card painted is
  still the parish's; a synthetic id lists the other dates of the same rule;
- times in the parish's zone. An event over more than one day reads as its span ("Friday
  13 – Sunday 15 November" over "6pm Fri – 4pm Sun"); one that only runs past midnight
  keeps its day ("Saturday 14 November" over "11pm – 3am").

**Its colours are the page's.** `/admin`'s overrides (`jurisdiction_colors`) over the
shared table — the jurisdiction's, since a parish has no colour of its own — and the
OKLab dark-mode lift in `public/shared/jurisdiction-colors.js` (`liftForDark`).

## Timetables: a link that names no single parish

`/greek/qld`, `/liturgy`, `/wed/evening`, `/en`, `/smg+sgr`, `/timetables` — the
aggregated schedules. A collection among them (`/en`, `/greek`, `/sun/liturgy`, the list
in `public/shared/collections.js`) opens its card, painted from the model
(`collectionCardHTML`): the parishes by name (by distance on the page), each with the lines of
its timetable that answer the link (all of them, for a link that asks nothing of a
parish's services), folded behind a stack of their logos, as the chip under the map
has them (a checkbox in its label, so it opens with no script); then its Calendar
(Coming up until 2 Nov 2026). A parish with no lines there says nothing in
their place (Kevin, 29 Oct 2026): the page's card gives it a Next, its own one-off
however far ahead before one it takes part in, and, for a link that asks something,
lists every parish by distance, since each one answers it.

The page's card of a collection, a list, a search or the parishes in view is laid
out as a parish's (Kevin, 2 Nov 2026): its head, with the filters it asks as pills
over its title (Feast, English, Wednesdays) and a hairline over it in its parishes'
jurisdiction colours and the pills'; Today; the parishes behind their logos; What's
on (their posters, under its filters); and the Calendar, with the card's own
**Filters** and **Month** (where a day is picked) beside the title. Changing them changes the card's link and words: a
collection's parishes are asked again, a list keeps them (`filters`, a path, in
`saved.js`) and opens with them, and Clear all leaves only whose and where.

Any other mix of filters is the page itself, filtered, and gets only its head; the
page opens a card **From link** over it when the link names parishes or asks
something of them (`/smg+smk/feast`, `/wed/evening`), or has a date, and so does a
city's own page (`/sydney`, below). Any other place alone (`/greek/qld`, `/nsw`) is
the map, framed on it. A few parishes by name (three at
most) are said by their acronyms, with no "Orthodox": "Feasts at SMG and SMK"
(`shortHeadingOf` in `link-words.js`), in its head and on its card; under the title,
the parishes' short names while there are four or fewer.

**A link that names parishes and asks something of them previews what is on
there next** (`m.upcoming`, the next three weeks): "Sat 7 Nov 6pm: Great Vespers at
Sts. Michael & Gabriel, Ryde · Sun 8 Nov 8:45am: Feast of Saint Michael at St.
Michael, Kirrawee", under the first one's poster, cut small for WhatsApp. A feast is a
one-off, which a timetable never holds: until 2 Nov 2026 `/smg+smk/feast` previewed
"Nothing on file for this yet." with the site's card.

`worker/lib/lite-timetable.mjs` (`timetableModel`), pure like the card's:

- **Rules, not occurrences.** What each parish does week by week, so there is no
  projection and 293 parishes cost two D1 reads (parishes, active rules). A link with a
  date ("what is on next Sunday") is a list of dates, and is left to the page.
- **Which parishes and rules a link means is `public/shared/timetable.js`** — the same
  module the page's collections ask, so the painted card and the page cannot list
  different services for one link. A `parish_scoped` (Parish only) rule stays on its
  own card and a link naming its parish, `/sgr+snb` (docs/editing.md); an ended rule is
  off, one that starts later is marked "from".
- **Grouped by state, then jurisdiction, alphabetical all the way down.** Australian
  states first (by address — `locations.js` says why), then other countries by pin.
- **A link that asks nothing of the rules lists every parish** (`/timetables`, `/greek`,
  `/qld`): one with no times on file is listed too, after those with times, as "No
  service times on file yet." "No times" means no rules at all, not none matching.
- **A link that asks something of the rules lists only those it found an answer at** —
  a service, a day, a part of the day, a language (`narrowsRules` in `timetable.js`).
  Nothing on file is not "no Bible study": until October 2026 `/antiochian/bible-study`
  read "4 parishes with times … 1 parish without service times on file", Howick's
  mission in Auckland, while the 19 with rules but no Bible study fell out uncounted.
  The model still counts them (`withoutTimes`), for the empty page's words.
- The canonical is the link's filters in the page's order, without `/timetables`,
  except bare `/timetables`, which keeps it; a collection's is its own link, however
  this one spelt it (`/liturgy/sun` is `/sun/liturgy`).
- **Two languages, many spellings.** `/en`, `/english`, `/bilingual`, `/half-english`,
  `/english-half` and `/some-english` are *English services* — any service with English
  in it, alone or beside another language. `/en-only`, `/english-only` and
  `/full-english` are *fully-English services* — English and nothing else. The
  spellings live in `public/shared/slugs.js` (an acronym may not take one); a link
  writes, and a canonical names, only `/en` and `/en-only`. Any other language is
  `/in-greek`, or `/in-greek-only` for nothing but Greek, and its heading says
  "Greek-only". The server and the page count it alike (`public/shared/timetable.js`):
  only a service (a Liturgy, prayers, a feast) carries a language, by its own tags,
  in any order; a talk or a social answers when its parish holds a service in that
  language. A parish's languages are what its services are tagged with: its own
  `languages` column (a directory's boilerplate) is no longer read, and a parish
  with no tagged services shows no Languages box (Kevin, 22 Oct 2026). Its
  services are its timetable and the one-offs it holds or hosts, never one it
  only takes part in (`event_parishes`): an English Vespers with 27 Greek
  parishes along made 22 of them "English" until Kevin ruled it out (28 Oct 2026). A one-off
  service cannot be published without a language (`event-checks.js`).

## The lite version, for a phone the page is too much for

The page is a map and a 3,500-line script, and a 2GB phone stalls on it (Kevin's
RUIO Joy, October 2026). The lite version is every link's painted card in a
shell of its own, `public/lite.html` with `public/next/lite.css`: no map, no app
script, nothing to edit (the dotted Add and the ways into `/admin` are hidden), and
a search box the Worker answers. `worker/lib/lite-mode.mjs` holds it, pure.

- **Who gets it** is the `agora_lite` cookie: `1` lite, `0` full. `?lite=1` and
  `?lite=0` on any page link set it and redirect to the link without it (the
  "Lite version" link at the foot of the page, "Full version" at the top of
  every lite one). With no cookie, the check at the top of `public/index.html`
  sets `1` and reloads when the phone cannot draw the map (no WebGL), reports
  2GB of memory or less (`navigator.deviceMemory`, Chrome on Android only;
  Safari never reports it, so an iPhone is never switched), or has Data Saver
  on. A crawler is never switched. A choice made by hand is never second-guessed.
  Kevin chose the 2GB line (25 Oct 2026).
- **Every link keeps its head**: a lite page says what the full one says to a
  search engine; responses carry `Vary: cookie`.
- **Every filter link is a card** in the lite version, not just a collection
  (there is no page to filter), and lists all of its parishes, not the first 30.
  It is cached apart from the full page's (`lite-page/…`).
- **The home page** (and any link that is no card) is the search, the ten
  parishes nearest the reader and the collections as links. Nearest is from
  `?near=lat,lng` (Use my location, the shell's one script), else Cloudflare's
  `request.cf` place for the connection; nobody is shown a list whose nearest
  parish is over 1,000 km away. The parishes it reads (`liteIndex`) are kept
  at the edge per data version and hour (`lite-index@…`).
- **Search** (`/?q=`) is next.js's parish search cut down: every word in the
  names, initials, address or jurisdiction; a language word ("english") as the
  services a parish holds; and collections by name.

## Caching

`cachedText` (beside `cachedJson` in `worker/lib/data-version.mjs`) keeps what D1 said
about a link — its head and its card, as JSON — at the edge, keyed by data version +
path + UTC hour. An admin write moves the version, so an edit shows on the next load;
the hour bounds how long "today" can be stale. Repeat fetches by crawlers and chat apps
never reach D1. The page around them is read from the assets on every request, so a
deploy is live at once; the finished page carries an ETag and `no-cache`. A head or
card whose markup a deploy changed can stay the old one for up to ten minutes (the
edge copy's life, `BODY_TTL`), or until the data moves. `/sitemap.xml` is `cachedHtml`, the same way.

## Previews

`og:image` is the pinned event's poster, else the parish logo, else
`public/og/<jurisdiction>.jpg` — branded cards rendered once by
`scripts/build-og-images.mjs` (Playwright) and committed. JPEG because the gradient made
PNGs ~300 KB, where chat previews start dropping images.

Not done yet, pending a real WhatsApp send: a small JPEG preview variant for posters
(the Crows Nest flyer is a 986 KB PNG). If WhatsApp shows it, nothing is needed.

## Search

The parish pages and the collections are for indexing: `index,follow` + self-canonical
on `/<acronym>`, and on each collection's own link — `/en`, `/sun/liturgy`,
`/greek`, `/in-arabic`, `/monasteries`, the list in `public/shared/collections.js` —
once its page lists somebody. `/sitemap.xml` lists both. A collection is what a link
*means*, so `/liturgy/sunday` is `/sun/liturgy` and canonicalises to it. Everything
else — event pages, date, day and service variants, a list picked by hand
(`/smg+sgr`), every other mix of filters (`/greek/qld`) — is `noindex,follow`; the
variants are an infinite URL space, and the collections are the ones somebody chose.
That was the owner's ruling for v3 (October 2026); before it, only the parish pages
were indexed, and the timetable pages waited on Search Console.

**A city's own pages** are indexed too (Kevin, 10 Nov 2026): `/sydney`, "Orthodox
churches in Sydney", every parish there with its times; and `/english/sydney`,
"English Orthodox churches in Sydney", those with services in English. They are
`PLACES` in `collections.js`, one pair per city in `locations.js`, named by the
city spelt out, which are the words people search, and answered as a collection
is (`/syd/en` and `/sydney/english` canonicalise to `/english/sydney`). Until
then `/english/syd` was a mix of filters: noindex, canonical to another noindex
page, nothing painted and in no sitemap, so a search for "English Orthodox
Sydney" had no page here to find, while each parish ranked for its own name
because its head and card say its times. What makes them pages:

- **Indexed once they list two parishes with times** (`minParishes`,
  `timetableIndexable`); a city with one has that parish's page. In November 2026
  that was Sydney, Melbourne, Brisbane, Adelaide and Wollongong, and English in the
  first four. The sitemap lists those that are.
- **Their own words** (`placeWords` in `lite-timetable.mjs`): the title says what is
  searched for, and the description says the times as a parish's does — "14
  parishes with services in English. St. George Cathedral, Redfern: Sun 8am Matins
  & Divine Liturgy · …", each parish by its Liturgy line, the fullest timetables
  first.
- **Their card painted, every parish in it** (not a collection's first 30), titled
  as the page's own card From link is, which the page opens for them (`placeAt` in
  next.js), so a search engine reads a list before the script and after it. That
  card is the one change a person sees: `/sydney` was the map alone before.
- **Linked from every page**: the foot of `index.html` names the four cities' pages,
  so they are found from more than the sitemap. A city whose page is not indexed
  is better left off it.

They stay a fixed handful, picked as the collections were. A jurisdiction in a
city (`/greek/sydney`), a state (`/nsw`), English only (`/english-only/syd`) and
every other mix stay noindex.

**Each collection previews with its own card**, `public/og/c-<id>.jpg`, drawn by
`scripts/build-og-images.mjs c-` in the colour of its card on the page's shelves. A
jurisdiction's is its card (`/og/greek.jpg`) until `/admin` has a logo for it
(Colours → Jurisdiction logos; table `jurisdiction_logos`, migration 027), and then
the logo, as a parish previews with its own — except an SVG, which no chat app draws.
`public/robots.txt` points at the sitemap. The owner verifies orthodoxy.au in Google
Search Console and submits the sitemap.

**Why events are not indexed yet.** Of 76 stored one-offs in production (September
2026), 68 were Good Shepherd's Google Calendar republishing its weekly Vespers,
Confession, Matins and Liturgy as single events, and posters sit on routine Sundays too
(the Crows Nest bulletin) — so neither "stored" nor "has a poster" means special. The
rule tried: *a one-off whose title does not recur at that parish within 8 weeks, or of
type feast/talk/social/youth*. It picked 11 — the Crows Nest feasts, the Conception of
St John the Baptist, a talk, the Entrance Vesperal Liturgy, St John Chrysostom Vespers,
an AGM — and two that should never be search results: a "Marriage blessing" (a private
rite) and "NATIVITY FAST" (an all-day marker). Doing it properly wants that rule, a
private-rite stoplist (wedding, marriage, baptism, funeral, memorial, trisagion) and an
admin in/out override (a nullable column on `events` and on `schedule_overrides`).
Revisit with Search Console data.

## Costs and limits

- Every page view now invokes the Worker once (Workers Free: 100k requests/day).
- An uncached render is a handful of D1 reads for one parish and a projection over
  eight weeks — estimated at a few ms of CPU against the 10 ms limit. Measure it in
  Workers Observability after a deploy rather than trusting the estimate.
- Chat apps cache previews for a long time; Facebook's Sharing Debugger can refresh
  one, WhatsApp cannot.
