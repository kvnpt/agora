# People, roles and access

Who can get in (Cloudflare Access), what they may do once in (admin_roles), and how somebody asks. Split out of CLAUDE.md, which keeps the rules that bite and links here for the reasons.

**Who may do what lives in `admin_roles`.** Cloudflare Access decides who
reaches `/admin`; that table decides what they may touch once inside —
owner, editor, or a parish contact scoped to their own parishes. Routes name
a *capability*, never a role, so a control the panel greys out and a route
that refuses read the same map. **In production an empty table is nobody**:
every request is refused, and so is a table D1 cannot read. Under `wrangler
dev` (`AGORA_DEV_ADMIN`) an empty table makes the signed-in user an owner, so
a fresh local database has someone to add the first row (the bootstrap rule).
Either way, once a row exists, absence means no access. That is the opposite
of `adapter_settings`, where absence must never stop a scrape, and
deliberately so: a missed scrape is fixed by the next one, a wrongly-granted
delete is not.

It used to be every authenticated user, in production too — right for the
deploy that introduced roles, when that was already the behaviour, and wrong
ever after. Access is "Include: Everyone" with a one-time PIN, so an emptied
table (a bad migration, a restore, a `DELETE` aimed at the local database)
would have made everybody with an email address an owner. Locked out is
recoverable with one row:

```bash
npx wrangler d1 execute agora --remote --command \
  "INSERT INTO admin_roles (email, role) VALUES ('you@example.org', 'owner')"
```

**Told, not asked.** An owner may combine across parishes without waiting on
the parishes it touches, because a quorum of contacts who mostly do not exist
would mean a deanery liturgy never gets published. The parish it happens TO
still hears about it: `/api/admin/parish-notices` reads `event_parishes` and the
`combined` overrides back for the parishes an account holds, and **Take my
parish out** is a veto after the fact — fast to act on, impossible to deadlock.
The notice is *derived*, like the feed and the source tiers; `parish_notices_seen`
holds only the one thing that cannot be, which is whether a person has looked.

**An ask is a refusal with somewhere to go.** `admin_proposals` holds the four
things somebody was refused and the panel could carry for them — a parish
delete, an acronym, a jurisdiction colour, and a combine reaching another
parish. The first three are *capability* refusals and the fourth is a *scope*
refusal, which is why nothing in `roles.mjs` grants `event.combine` and the
events routes raise it themselves. An owner decides; `/api/admin/ping` counts
what is open and the main app puts a red dot on the account icon, for a
decider only — a dot on somebody who can only look at it is noise. It is still
**not a moderation queue**: ordinary edits are never proposed, they just
happen.

**Admin fails closed.** With `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` unset, every
`/api/admin/*` request is refused. The Access JWT's signature is verified against the
team's published keys — a forged `Cf-Access-Jwt-Assertion` header gets nothing.

`AGORA_DEV_ADMIN=true` bypasses that, and exists only for `wrangler dev`. It is
deliberately absent from `wrangler.toml` so it cannot ship by accident.

**"Suggest edits" is the way in.** Coverage is the bottleneck — far more
parishes than timetables — and the person who notices a wrong time is most
likely to be reading the page. The parish card carries a **Suggest an edit**
button under the parish's source line — where the page says where its details
came from and how old they are, so the natural place to offer to put them right —
and an event card and the card's More menu carry one too. It began as "Is this your parish?" under the timetable, where
it read as a note about the service times alone, and then became "Become a
contributor", which asked for a role before anybody could say what was wrong:
most people who spot a mistake want it fixed, not a login to fix it. It is
shown to anybody who cannot already edit the parish, and links to
`/admin?suggest=<parish id>` (`?claim=` still works), which is behind Access,
so the person signs in first and what they send carries the address Access
verified — never one typed into the form. The page is answered before the
panel, because the person arriving usually has no role at all.

**It asks before it signs in.** The button opens a dialog on the page itself
first (`public/shared/suggest-dialog.js`; a card's dotted **Add +** boxes open
it with its topic chosen, except for somebody who may make the change, whose box
makes it): what it
is about, the details, a name, and **Add me as a permanent editor** — the
claim, with its role field. Its fields name themselves as placeholders, with
no lead or labels. Only then **Confirm
email and submit** goes to `/admin?suggest=`, through Access; what was typed
waits in this browser's `localStorage` for two hours and the suggest page fills
it in and sends it the moment it loads (`takeDraft`), so the person writes once.
Somebody with no email has **No email? Confirm on WhatsApp** beside it, which
sends the same thing through Agora's number instead (below).
Going straight to the sign-in lost most people at an email box from a company
they had not heard of, before they had said anything.

**Sign up is the request alone** (Kevin, 14 Dec 2026: somebody on WhatsApp
offering to keep their parish's page, sent a link). It is the first choice of
**What is it about?**: Details and the poster go, **Add me as a permanent
editor** is the choice itself and goes too, and the dialog asks only a name
(required) and the role at the parish. The suggest page receives it as a claim
with nothing to suggest, and sends just that. **Become an editor** (the home
page's foot, and the Link WhatsApp card for somebody with no role) opens with
it chosen, and so does its link: **`/join`** asks which parish, **`/smg/join`**
opens over the parish's card with it chosen, and `/greek/join` lists the Greek
parishes first. `/signup` and `/sign-up` are read too; all three are reserved
words (`url-state.js` `JOIN_SEGMENTS`, `slugs.js`). A join link's preview says
"Become an editor · <parish>" (`joinMeta`, noindex), and it is always the full
page, never the lite version, since the form is the page's script.

**A poster goes the same way.** The dialog takes one (pick, paste or drop) and
shows it at once, as if it were on the suggestion already, but uploads nothing:
the image waits in this browser's IndexedDB on the draft's two-hour clock
(`savePoster`/`takePoster`). Once Access has confirmed the address the suggest
page uploads it to `/api/admin/suggestions/poster` with what they wrote as
`?note=` (the reader gets it beside the image, so a programme's event is
theirs), fills the event from the read and sends it as an event with no step
to check it (Kevin, 20 Oct 2026): an event with a poster needs no title or
date, since whoever keeps the parish reads them off the image. Each step says
what it is doing, and the thank-you shows what went: the poster, what was read,
their words. A poster the site refuses (the day's limit) leaves what they wrote
to go as a change, and the thank-you says why the poster did not. This only
works because there is one origin: every subdomain redirects to `orthodoxy.au`
(`worker/lib/admin-host.mjs`).

**Signing in comes back to the page.** Every Sign in on the page (the account
menu's, and the one on the Saved and Favourites cards) is
`/admin?back=<path>`, and `admin.html` sends anybody Access lets through, role
or none, straight back to that path on this site; only **Admin panel** goes
to the panel (Kevin, 4 Nov 2026). The path brings back
the card and the filters; the map's view goes along in this tab's
`sessionStorage` (`agora-sign-in-view`, half an hour), so In view is what it
was, with whether a card was open: a collection's link opens its card on a
fresh load, and one shut before Sign in stays shut.

The form is for what they came with: **Fix something** (optionally naming one
of the parish's service times, then what it should say) or **Add an event** (a
title, the parish's local date and times, a place in words, details, a link,
and its poster). **Become a parish contact** is a box on the same form,
unticked; ticking it shows the claim's own fields (role at the parish, phone, a
note for the owner) and sends a claim beside the suggestion — or alone, when
there is nothing to suggest.

**A suggested event can carry its poster, and the poster fills in the form.**
Everybody on this page has confirmed their email — Access let them in — so it
is offered to all of them. The image is shrunk in the browser like the
editor's, stored in R2, read by the same reader (`worker/lib/poster-read.mjs`,
answered whole rather than streamed), and what it read fills the fields that
are still **empty**; a poster with several events asks which one is theirs.
Without `ANTHROPIC_API_KEY` the poster still goes along and the form says the
details are typed by hand. Each upload is a row in `suggestion_posters`
(migration 025), which is what holds three lines:

- **Ten a day per address.** Anybody with an inbox can sign in and every read
  is paid for. A row is deleted only once it is a day old, so taking a poster
  off the form does not give the read back.
- **Only your own, at that parish, once.** A suggestion carries a poster only
  if its sender added it there and it has not gone with another.
- **Nothing left behind.** Taking it off the form deletes it at once; a poster
  added to a form nobody sent is swept on a later upload, a day on; withdrawing
  or dismissing the suggestion lets it go; **Done** keeps it, since it is what
  the change was made from. **Start a draft** hands it to the draft, which owns
  it from then — the editor opens with it and reads it again at once, for
  everything the suggestion left out (a suggestion keeps only its read's
  first event; **Scan again** on the poster reads it once more), and
  publishing puts it on the event.

Access's sign-in lasts as long as its session, and a page left open past that
cannot read a poster or send. The form catches that — the request fails rather
than answering — and says so: confirming the email again unlocks it, and what
was typed is kept in the browser's session storage and put back after the
round trip through Access. It is the one place somebody could be left typing by
hand for want of a confirmed email.

**A suggestion is a message, not an edit waiting to apply.** It lives in
`parish_suggestions` (migration 024; `worker/lib/suggestions.mjs`) and nothing
reads it into the feed. It shows in **Notifications** for everybody who may edit that
parish — its contacts, and every editor and owner, by the same `mayTouchParish`
line the edit routes draw — and counts towards the red dot for them, since
unlike an ask a contact can act on it. Whoever reads it makes the change with
the usual tools and presses **Done**, or **Dismiss**es it with a word; one made
from an event opens that event with the change filled in (below); a
suggested event can **Start a draft**, which is an ordinary draft from then on,
holding the parish's local wall clock until somebody publishes it. The sender
sees each one back on the same page with what became of it and any note. One
address may leave 20 open at a time. It is not a moderation queue: an edit by
somebody who may edit never goes through it, and nothing in it is applied by
pressing a button.

**A change suggested from an event's card stays with that event** (Kevin, 23
Dec 2026: a suggestion about one event led only to its parish, so the change
had to be remembered and made by hand). The card's **Suggest an edit** opens
the form with that event as **What is it about?**, and the suggestion keeps its
id (`parish_suggestions.event_id`, migration 046: `events.id`, or a service's
date `<rule>:<date>`), over email and **Confirm on WhatsApp** alike. Another
topic lets go of it. The route checks that the event is that parish's own and
names it from what is on file, never from what was sent.

- **It is read against the event** (`worker/lib/suggestion-read.mjs`, Claude
  Haiku 5.5), after the sender has their answer: their words, and their poster
  if they added one, beside the event as it is, into only what differs
  (`parish_suggestions.changes`: `from`, `to`, whether it is of every date, why
  it is off, and what fits no field). An address has as many of these read a
  day as it may add posters. One nobody has read (no key, over the limit, an
  answer that failed) is read when somebody taps **Review change**, and opens
  as it is when it still cannot be.
- **It is its own reader, with the poster reader's rules.** A WhatsApp forward
  or a poster is read for what it announces (`poster-read.mjs`), and then
  matched to what is on file. Here the event is known, and the question is what
  should be different about it: "it's in the hall now" announces nothing. How
  the answer is written (titles, times, languages, kinds, descriptions, names
  of saints) is one copy both are told, `worker/lib/reader-rules.mjs` (Kevin,
  24 Dec 2026). A poster on a suggestion can still go to the poster reader
  whole, by **Start a draft**.
- **Notifications says what it changes**, old struck through beside new
  (`public/shared/suggested-change.js`), over **Review change** and **Open the
  event**, in place of Open the parish.
- **Review change is the event's own form, filled in** (`editEvent(id,
  { suggestion })`): their words at its head, what they changed in violet as a
  poster's read is, their poster under a switch. The form is the draft: closing
  it writes nothing and leaves the suggestion waiting. What somebody has
  changed on the event since is left out.
- **Save makes the change and marks it Done**, and its sender sees that the
  event's page has been updated. A service's date asks what it always asks,
  only this one or every following, and says so when they meant every date.
- **A cancellation is never filled in.** The form says they say it is off,
  with **Cancel it…**, which opens the usual message with their reason in it.

**Whoever suggested by email has an entry in People** (Kevin, 23 Dec 2026: a
suggestion marked Done took with it the only place its sender's address
showed, just when the owner wanted to make them an editor). Under everybody
with a role, and behind the **Suggesters** pill, People lists each address that
has suggested something and has no role: what they suggested, where, and
**Give a role…**, which opens the person dialog with their address, their name
as the note, and a parish contact at the parishes they wrote about. It is read
from `parish_suggestions` each time (`GET /api/admin/people/suggesters`,
`people.manage`; `suggestersFrom` in lib/suggestions.mjs), never a row in
`admin_roles`: **listed is not let in**. A role given takes them off it. A
phone, a source's own suggestion and one its sender took back are not in it.
In Notifications a decided suggestion keeps its sender's address under Lately,
and for the owner **Open in People** under it.

Claims live in `parish_claims` (migration 016; `worker/lib/claims.mjs`), not
`admin_proposals`: that table's capability CHECK would need a rebuild to widen,
and a stranger asking to be let in is not an ask an editor was refused. A few
routes are reachable WITHOUT a role — `GET /api/admin/whoami`,
`POST /api/admin/suggestions`, `POST|DELETE /api/admin/suggestions/poster` and
`POST /api/admin/claims` (plus withdrawing your own) — through `signedIn`,
which is `guarded` minus the "and you are on the list" half. Everything else
still refuses a role-less person.

An owner sees open claims at the top of **Asks**, and they count towards the
red dot. Approving writes `admin_roles` and **only ever grants**: no row
becomes a parish contact for that parish, a contact gains it beside the ones
they hold, an owner or editor is left as they are. With an empty People list
a claim is refused — in production there is nobody to approve it, under
`wrangler dev` everybody already is an owner, and the first row would lock
everybody else out.

A newly approved contact sees a one-time guide on their own parish's sheet —
details, service times, one-week changes, one-offs, a monthly bulletin — kept
per browser in localStorage, since it is a convenience.

**What a person keeps follows the account.** Favourites, lists of parishes,
bookmarks and saved views are written to localStorage as they always were, and
for anybody signed in — role or not — also to `saved_items`, one row per
verified address (`/api/admin/saved`, `worker/lib/saved-items.mjs`). The first
time a browser signs in as somebody, what it kept as a visitor is merged into
the account (`public/shared/saved.js`: everything in either, a list matched by
id or name); after that the account is the copy, so an unstar on the phone is
an unstar on the laptop. A change made while the account could not be reached
is marked and sent next time rather than overwritten. A browser that was signed
in as somebody else takes the new account's copy instead of merging, since the
last person's things are already on theirs. The page tells a person with no role
from a visitor by `/api/admin/ping`'s 403 (Access let the request through,
`admin_roles` did not); their account menu is Favourites, Saved and Sign out.
The account's bookmarks and lists are also its calendars: `/api/admin/saved/calendar`
hands it one private link, `/saved/<token>.ics` (and `/saved/<token>/<list>.ics`
for Favourites or a list), made the first time it asks (docs/architecture.md,
"Saved is the home for subscriptions").

**The account menu** is who you are, then **Notifications** for anybody with
a role, then **Favourites** and **Saved** (the Favourites list card and the
Saved card, a tap from anywhere; a visitor has them too, kept in the browser),
**Link WhatsApp** for whoever may add events, and Sign out (Kevin, 24–25 Nov
2026). **Admin panel is not in it.** The panel is being retired for everybody
but the owner, so its link is at the foot of the home page, after Disclaimer,
shown only to whoever holds `people.manage` (the owner's alone). `/admin`
itself still lets in every role; only the way to it went.

**Notifications** is what the panel's Asks held, brought into the app so it
stays in reach once the panel is gone (Kevin, 25 Nov 2026). The menu's row
says what waits in the red dot's words ("2 requests waiting, 1 suggestion"), and
opens a card of its own (`openNotes` in next.js) reading the panel's own
routes: people asking to keep a parish (the owner's, Approve or Decline),
suggestions at the parishes you may edit (Review change on an event's, Start a
draft, Done, Dismiss, Open the event or the parish), **Requests** — the panel's asks, called requests on the page
(Kevin, 27 Nov 2026) — (every open one for the owner to decide, your own to
withdraw for anybody else), what another parish's event is doing at yours (a
contact's: Take my parish out, Mark read), and Lately, what was decided. A
decline, a dismiss and an approve ask in the row itself, never in a dialog,
with a box for the word the other person reads. Each route re-checks what the
account may do, so the card shows only what the panel would have. An approved
claim in Lately (and a decided suggestion sent by email, above) carries **Open
in People** (Kevin, 14 Dec 2026): the admin panel at
`#people/<email>`, their row lit with its ⋯ open at **Link a WhatsApp
number…**. The address is in the hash, so it reaches no log. Approval works
at once: they signed in to ask, so their next visit is as an editor.

## A phone on WhatsApp

`/api/ingest/whatsapp` is **outside Access** — Meta calls it — and trusts two
things only: the app secret's signature on the POST, and a phone that has been
linked to an account (`whatsapp_links`). Linking is a six-digit code the
account menu's **Link WhatsApp** shows to somebody signed in who may add events,
sent from the phone within 15 minutes; it proves the same person holds both. A
linked phone is its account for drafting and nothing else, and what the
account may do is `admin_roles`', read again for every message: a role taken
away stops the phone at the next poster. It decides where a poster starts,
too: a parish contact at their parish, an owner or editor — who may edit every
parish — at none, until the words or the read say whose it is
(docs/editing.md, "A poster forwarded on WhatsApp"). Unlinking is the same card. Five codes
that did not work in a day and a phone is told to stop.

**Nothing links a phone by its number** (`worker/lib/phone-links.mjs`). An
editor forwarded posters for a week from a phone they had never linked, while
signed in on the site; each became a suggestion they could not publish, and the
test number could not reply to say why (Kevin, 11 Dec 2026). A WhatsApp message
names a phone and no browser, so a match would be a guess, and a wrong one
drafts a stranger's posters as you. Instead the way to link is put in front of
the person at both ends, and **Link WhatsApp is a card** that names the account
the phone joins, in so many words:

- **On the site:** the account menu's Link WhatsApp, and **This is my phone**
  on a suggestion in Notifications that came from a phone nobody linked. The
  card shows the code, opens WhatsApp with it written, and turns to Done by
  itself when the code comes, since the reply may never reach the phone.
- **On the phone:** every answer to a phone nobody linked ends with a link to
  the site, `/?wa=<token>`. Opened (signed in first, if need be), the card asks
  "Link +61 4•• ••• 469 to you@example.org?" and links it on a tap
  (`POST /api/admin/whatsapp/claim`). The token is a row of `whatsapp_codes`
  under the phone's own identity, a day long, used once, and only for a phone
  nobody has linked. Only that phone was sent it. It needs replies that reach
  people, so it waits on a real number: the test number answers only phones on
  Meta's allowed list.
- **By the owner, who knows the number** (Kevin, 11 Dec 2026: "before I get a
  real number, I need a way to match numbers that I know to my users"):
  **Whose phone?** on that suggestion in Notifications lists People, those
  whose name or parish fits first, and links it to the one picked; People in
  the admin panel has Link a WhatsApp number (typed as 0411 329 469, or with
  + and its country code) and Unlink. `people.manage` only
  (`POST`/`DELETE /api/admin/people/:email/phones`), since a phone linked to
  an account sends as it. A phone linked to somebody else moves only when
  told to, so a digit typed wrong cannot take another person's phone without
  a word. Nothing is sent to the phone.

Every way, **what the phone suggested becomes the account's drafts**: its
open suggested events at parishes the account may add events to, unopened, on
the home page and the parish's +, each read again whole on the queue (a
suggestion keeps a read's first event, a draft every one). A suggested change
stays a suggestion.

**A phone nobody linked suggests** (Kevin, 6 Nov 2026: "what if they just
solely used WhatsApp for their verification and suggestion flow?"). Linking
needs an account and an account needs an email, and plenty of the people who
know a parish's times have WhatsApp and no wish for either. So what an unlinked
phone sends is a **suggestion** (below), never a draft: a poster — read, and
filed at the parish its words link (`/snp`), else whose the read says it is,
else at none, where owners and editors see it and the reply asks for the link —
or words that link a parish, or that a read finds an event or a service in.
Anything else (a greeting, a question) is told how, once an hour. WhatsApp is
what vouches for the sender: Meta signed the message, and the number is the one
it came from. So it is filed under the phone itself, `wa:61412345678`
(`lib/whatsapp.mjs` `phoneIdentity`), where an emailed suggestion has the
address Access verified. That is never an address and never an Access identity:
nobody signs in as it and nothing emails it. Asks shows the number as a WhatsApp
link to write back on, and its dismiss note says they will not see it; **Start
a draft** opens it as a forwarded poster, with their words in the editor's
WhatsApp box and a forward's other pictures to join. Every read is paid for and
anybody can message a number, so a phone has an emailed sender's limits: ten
reads a day, twenty suggestions waiting. A phone-only person can tell a parish
something this way; keeping its page still takes an account.

**"Confirm on WhatsApp"** is the Suggest dialog's other way to send, beside
**Confirm email and submit**, for anybody without an email to hand. What they
wrote is held under a six-digit code (`POST /api/suggest/whatsapp`, outside
Access, so it holds nothing but that: `whatsapp_tickets`, half an hour, ten
codes an hour to an address) and WhatsApp opens with "Send my suggestion for St
Nicholas, Punchbowl. Code: 482 193" written. Whichever phone sends it is the
sender, and the suggestion is filed the moment it arrives — under the phone, or
its account when the phone is linked. A poster goes up with it and waits in R2
**unread** until the code comes, then is read like the suggest page's; a code
nobody sends takes its poster with it. The card waits for the message, says when
it went, and can be closed without stopping anything. It is not offered with
**Add me as a permanent editor** ticked: a claim is for an account.

**Gorgon's PDFs.** Gorgon (gorgon.orthodoxy.au, the chant notation editor)
can't take a pasted PDF on an iPhone, so its editor waits a minute for one at
this number instead. The webhook asks Gorgon, over the `GORGON` service binding
(its `GorgonWhatsApp` entrypoint, never reachable from the web), about every PDF
and every "Gorgon code 482 193": Gorgon takes a PDF whose caption or phone
carries a live code, or that comes from a phone linked to the Gorgon account
waiting (this table's email, passed along: Access tells Gorgon only the email).
A PDF Gorgon takes is downloaded here (up to 25 MB) and handed over; nothing is
filed in Agora. Any other PDF, or one sent while Gorgon is down, goes the
usual way: a poster, read into a draft or a suggestion (docs/editing.md, "A
PDF is a poster too").

## Emails about claims

Without them a claimant learned the outcome only by signing in again, and an
owner learned of a claim only from the red dot. `worker/lib/mail.mjs` sends two
plain-text messages:

- **A claim is made** → each owner, separately (an editor decides nothing):
  who asked, for which parish, their role, phone and note, and a link to Asks.
- **A claim is decided** → the claimant, at the address Access verified:
  approved, with a link to `/admin?suggest=<parish>` — behind Access, so it
  signs them in on the way, and for somebody who may now edit the parish it
  says so and opens it — or declined, with the owner's note, if any, and the
  parish page, where they can still suggest changes.

The panel and the Suggest edits page promise an email only when this
deployment sends one (`mail` on `/api/admin/ping` and `/whoami`), and the
toast after a decision says *emailed them* only when it did. A send that fails
is a log line and nothing more: the approval is a write to `admin_roles`, and a
bounce must never undo it or show the owner an error.

It is **Cloudflare Email Sending**, through a `send_email` binding named
`EMAIL` — no API key stored anywhere, the same reason deploys go through
Workers Builds. What it asks of the account instead, and why it is off until
then:

1. **The Workers Paid plan.** On Free, Email Sending reaches only addresses
   verified under Email Routing; a claimant's address is never one of those.
2. **orthodoxy.au onboarded as a sending domain** — dashboard → Compute →
   Email Service → Email Sending → Onboard Domain, which adds the bounce MX,
   SPF, DKIM and DMARC records itself (the zone is on Cloudflare DNS). The mail
   is from `noreply@orthodoxy.au` (`MAIL_FROM` in lib/mail.mjs; a `MAIL_FROM`
   var overrides it).
3. **Uncomment `[[send_email]] name = "EMAIL"` in `wrangler.toml`** and merge.
   It is commented out, not declared early, because an account that cannot
   send yet might refuse the binding at deploy, and every merge deploys.

Suggestions do not email anybody yet: their sender sees what became of each one
on the Suggest edits page, and the people who keep the parish see the red dot.

## Setting up Cloudflare Access so People is the only list

Access answers **who are you**; `admin_roles` (the **People** tab) answers
**what may you do**. Since a signed-in person with no row is refused by every
guarded route, Access does not need its own list of people — keeping one there
too means every new person is two edits in two places, and the one in the
Zero Trust dashboard is the awkward one.

So, once, in **Zero Trust → Access → Applications → (the orthodoxy.au app)**:

1. **Login methods**: enable **One-time PIN** (a code emailed to the address —
   it works for anybody with an inbox, no account needed). Keep Google too if
   you like.
2. **Policies → edit the Allow policy → Include: "Everyone"**, replacing the
   list of emails. Save.

From then on, adding a person is: they sign in (or tick **Become a parish
contact** under **Suggest edits** on their parish), and an owner gives them a
role under **People** or approves their claim under **Asks**. Removing one is deleting their People row.

Before you switch, check **People has rows** — at least your own, as owner.
An empty table no longer means everybody is an owner in production — it means
nobody is, so with "Everyone" an empty list locks the panel rather than opening
it — but nobody can add the first row from the panel either. That takes the
`INSERT` above.

Two costs to know. Each person who signs in takes an Access **seat**, and the
free plan has 50; a seat can be removed under **Zero Trust → Users**. And the
`/admin` page itself loads for anybody signed in — it holds no data, every
request it makes is refused without a role, and it tells them so.

The alternative considered and not built: the Worker editing an Access group
through the Cloudflare API on approval. It would need an Access-editing API
token stored as a secret, and it would keep two lists that can disagree — the
thing this setup exists to stop.
