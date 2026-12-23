// "Suggest edits" — somebody telling whoever keeps a parish what is wrong with
// its page, or what is coming up that it does not show.
//
// THE FAST WAY IN. A claim ("let me keep this parish") asks the owner for a
// role and waits on them; most people who notice a wrong time do not want a
// role, they want the time fixed. So the parish sheet's button opens a form
// for the thing they came with — a change to something listed, or an event the
// page does not have — and becoming a parish contact is a box on the same
// form, unticked, behind which the claim's own fields wait (claims.mjs).
//
// A SUGGESTION IS A MESSAGE, NOT AN EDIT WAITING TO APPLY. Nothing here writes
// a rule, an override or an event. A person who may edit the parish reads it
// and makes the change with the tools they already have — or, for a suggested
// event, starts a draft from it, which is then an ordinary draft: checked in
// the editor and published one card at a time like any other. So this is not
// a moderation queue, and an edit by somebody who may edit is never routed
// through it.
//
// WHO HEARS IT is whoever may edit that parish: its contacts, and every editor
// and owner. The same mayTouchParish line the edit routes draw, so the list a
// contact sees is exactly the parishes they could act on.
//
// The door is the same as a claim's: Cloudflare Access verifies the address
// first, and the email on a suggestion is the one Access vouched for, never
// one typed into the form. That is what lets whoever reads it write back.
//
// OR A PHONE (Kevin, 6 Nov 2026: WhatsApp alone, no email). Somebody with
// only WhatsApp sends it to Agora's number — forwarded, written, or the
// dialog's own message with its code — and WhatsApp is what vouches for the
// sender: `email` is then "wa:61412345678" (lib/whatsapp.mjs phoneIdentity),
// and whoever reads it writes back on WhatsApp. routes/ingest.mjs files
// those; everything after (the list, Done, Start a draft) is the same.
//
// Dates and times are the parish's LOCAL wall clock, as the person sees the
// page — the same as a draft's, which is what one becomes.
//
// A SUGGESTED EVENT CAN CARRY ITS POSTER. Whoever adds one has confirmed their
// address with Access like everybody else here, and Claude reads it into the
// form's EMPTY fields before they send it — the same reader the add-event
// editor uses, answered whole rather than streamed. Each upload is a row in
// suggestion_posters (d1/schema.sql has why it is a table of its own): the
// daily limit on reads, which suggestion it went with, and the sweep of
// posters added to a form nobody sent. Starting a draft from the suggestion
// hands the poster to the draft, which owns it from then on.
//
// A CHANGE CAN NAME ITS EVENT (migration 046). "Suggest an edit" on an
// event's card sends which event it is, and the words are read against it
// (lib/suggestion-read.mjs), so whoever keeps the parish opens that event's
// own form with the change filled in. A picture sent with one is of that
// event, so the suggestion stays a change rather than becoming a new event.

import checks from '../../public/shared/event-checks.js';
import { posterKeyOf } from './poster-range.mjs';
import { phoneOfIdentity, addLaterColumns } from './whatsapp.mjs';
import { eventIdOf } from './suggestion-read.mjs';

const { isLocalDate, isLocalTime } = checks;

export const KINDS = ['change', 'event'];

/** How many open suggestions one address may have waiting, across parishes. */
export const OPEN_LIMIT = 20;

/**
 * How many posters one address may add in a day. Every one is read, and every
 * read is paid for; anybody with an inbox can sign in.
 */
export const POSTER_DAILY_LIMIT = 10;

/** A poster nobody sent goes after this long — and only then does its row stop counting. */
export const POSTER_SWEEP_MS = 24 * 3600 * 1000;

const MAX = { name: 120, about: 200, body: 2000, title: 200, place: 300, link: 500 };

const clean = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

const isHttpLink = (v) => {
  try { return /^https?:$/.test(new URL(v).protocol); } catch { return false; }
};

/** Which upload goes with it; the route checks it is this sender's, at this parish. */
const posterIn = (b) => (posterKeyOf(b.poster_path) ? clean(b.poster_path, 300) : null);

/**
 * Check a suggestion before it is stored. Returns { ok, suggestion } or
 * { ok: false, field, error }. The email is NOT read from the body — the route
 * supplies the verified one.
 */
export function validateSuggestion(body) {
  const b = body && typeof body === 'object' ? body : {};
  const bad = (field, error) => ({ ok: false, field, error });
  const parishId = clean(b.parish_id, 200);
  if (!parishId) return bad('parish_id', 'Which parish is this about?');
  const kind = KINDS.includes(b.kind) ? b.kind : null;
  if (!kind) return bad('kind', 'Is this a change to something listed, or a new event?');

  const s = {
    parish_id: parishId,
    kind,
    name: clean(b.name, MAX.name) || null,
    about: null, body: null, title: null, date: null, start_time: null, end_time: null, place: null, poster_path: null,
    link: clean(b.link, MAX.link) || null,
    // The event its card was open at; the route checks it is one, at this parish.
    event_id: kind === 'change' ? eventIdOf(b.event_id) : null,
  };
  if (s.link && !isHttpLink(s.link)) return bad('link', 'A link starts with https://');

  if (kind === 'change') {
    s.about = clean(b.about, MAX.about) || null;
    s.body = clean(b.body, MAX.body) || null;
    // An event's new poster says what should change by itself.
    if (s.event_id) s.poster_path = posterIn(b);
    if (!s.body && !s.poster_path) return bad('body', 'Say what should change.');
    return { ok: true, suggestion: s };
  }

  s.poster_path = posterIn(b);
  s.title = clean(b.title, MAX.title) || null;
  s.date = clean(b.date, 10) || null;
  s.start_time = clean(b.start_time, 5) || null;
  s.end_time = clean(b.end_time, 5) || null;
  s.place = clean(b.place, MAX.place) || null;
  s.body = clean(b.body, MAX.body) || null;
  // With its poster, the poster says what and when: an event sent from the
  // dialog before the sign-in goes even when the read found neither, and
  // whoever keeps the parish reads it off the image.
  if (!s.poster_path) {
    if (!s.title) return bad('title', 'What is the event called?');
    if (!s.date) return bad('date', 'Which day is it?');
  }
  if (s.date && !isLocalDate(s.date)) return bad('date', 'That is not a date.');
  if (s.start_time && !isLocalTime(s.start_time)) return bad('start_time', 'Write the time like 19:30.');
  if (s.end_time && !isLocalTime(s.end_time)) return bad('end_time', 'Write the time like 21:00.');
  return { ok: true, suggestion: s };
}

/** One line for the list it lands in. */
export function describeSuggestion(s, parishName) {
  const who = s.name || (phoneOfIdentity(s.email) ? 'Somebody on WhatsApp' : 'Somebody');
  const at = parishName || s.parish_id;
  if (s.kind === 'event') {
    const when = [s.date, s.start_time].filter(Boolean).join(' ');
    return `${who} suggests an event at ${at}: ${s.title || 'see their poster'}${when ? `, ${when}` : ''}.`;
  }
  // From an event's card: `about` is that event, by name, day and time.
  if (s.event_id && s.about) return `${who} suggests a change to ${s.about}, at ${at}.`;
  return `${who} suggests a change at ${at}${s.about ? ` — ${s.about}` : ''}.`;
}

/** How many of somebody's suggestions their entry in People spells out. */
const SUGGESTER_SHOWS = 3;

/**
 * Who has suggested something by email and has no role yet: People's
 * suggesters (Kevin, 23 Dec 2026: Gabriella's suggestion was marked Done, and
 * with it went the only place their address showed). Read back from the
 * suggestions each time, so there is no list to keep: somebody given a role
 * is in People as that role and leaves this one. Nobody here may do anything;
 * they are listed so the owner can look, and give them a role.
 *
 * An address has an '@'. A phone's identity ("wa:61…") and a source's
 * ("adapter:…") have none, and neither is somebody who could sign in. A
 * suggestion they took back is not a reason to be listed.
 */
export const SUGGESTERS_SQL = `
  SELECT s.id, s.email, s.name, s.parish_id, p.name AS parish_name, s.kind, s.about, s.title, s.date,
         s.start_time, s.status, s.created_at
  FROM parish_suggestions s LEFT JOIN parishes p ON p.id = s.parish_id
  WHERE s.status != 'withdrawn' AND instr(s.email, '@') > 0
    AND NOT EXISTS (SELECT 1 FROM admin_roles r WHERE lower(r.email) = lower(s.email))
  ORDER BY s.created_at DESC, s.id DESC LIMIT 1000`;

/** Those rows, newest first, as one entry a person: the last to write comes first. */
export function suggestersFrom(rows) {
  const people = new Map();
  for (const s of rows || []) {
    const email = String(s.email || '').trim().toLowerCase();
    if (!people.has(email)) people.set(email, { email, name: null, parishes: [], count: 0, open: 0, lastAt: s.created_at, suggestions: [] });
    const p = people.get(email);
    p.name = p.name || s.name || null;
    p.count += 1;
    if (s.status === 'open') p.open += 1;
    // A parish since deleted, or none (a forward nobody could place), is not
    // one they could be given.
    if (s.parish_name && s.parish_id !== '_unassigned' && !p.parishes.some(x => x.id === s.parish_id)) {
      p.parishes.push({ id: s.parish_id, name: s.parish_name });
    }
    if (p.suggestions.length < SUGGESTER_SHOWS) {
      p.suggestions.push({ id: s.id, summary: describeSuggestion(s, s.parish_name), status: s.status, at: s.created_at });
    }
  }
  return [...people.values()];
}

/**
 * A suggested event as a draft card (worker/lib/drafts.mjs CARD_FIELDS), for
 * the person who starts a draft from it. A place in words is a place of its
 * own with no pin yet, which the editor offers to pin. The link goes on its
 * own line in the description, where links are drawn as links.
 */
export function cardFromSuggestion(s) {
  const description = [s.body, s.link].filter(Boolean).join('\n\n') || null;
  const card = { title: s.title, date: s.date, description };
  if (s.start_time) card.start_time = s.start_time;
  if (s.end_time) card.end_time = s.end_time;
  if (s.place) card.location_override = s.place;
  return card;
}

/**
 * What a poster read offers the suggestion form: each event as the form's own
 * fields, in the order the poster gives them. A dated regular service is an
 * event to the person sending it — the editor works out later that it is an
 * occurrence. The read is in English (the poster keeps the original).
 */
export function formFromRead(read) {
  return (read.events || []).map(e => ({
    title: e.title || '',
    date: e.date || '',
    start_time: e.start_time || '',
    end_time: e.end_time || '',
    place: e.location_override || '',
    body: e.description || '',
  })).filter(e => e.title || e.date);
}

/**
 * A suggestion's empty fields, filled from a read's first event — what the
 * suggest page does with a poster sent from the dialog before the sign-in.
 * Only what is empty: what the sender wrote stands.
 */
export function fillFromRead(s, read) {
  const [first] = formFromRead(read || {});
  if (!first) return s;
  const out = { ...s };
  const fits = {
    title: (v) => clean(v, MAX.title),
    date: (v) => (isLocalDate(v) ? v : ''),
    start_time: (v) => (isLocalTime(v) ? v : ''),
    end_time: (v) => (isLocalTime(v) ? v : ''),
    place: (v) => clean(v, MAX.place),
  };
  for (const [k, fit] of Object.entries(fits)) {
    if (!out[k] && first[k]) out[k] = fit(first[k]) || out[k] || null;
  }
  return out;
}

/** The pictures after a suggestion's poster, from its `images` (a JSON list of paths). */
export function imagesOf(s) {
  try {
    const v = JSON.parse((s && s.images) || '[]');
    return Array.isArray(v) ? v.filter(p => typeof p === 'string' && posterKeyOf(p)) : [];
  } catch { return []; }
}

/**
 * Whether what they send is read by itself. Anybody with an inbox can sign in
 * and every read is paid for, so an address has as many of these in a day as
 * it has posters; past that, whoever opens the suggestion has it read.
 */
export async function mayReadChange(db, email) {
  const since = new Date(Date.now() - POSTER_SWEEP_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const r = await db.prepare(
    'SELECT COUNT(*) AS n FROM parish_suggestions WHERE lower(email) = lower(?) AND event_id IS NOT NULL AND created_at > ?'
  ).bind(email, since).first();
  return !r || r.n <= POSTER_DAILY_LIMIT;
}

/** An R2 key for a suggester's poster: one path segment, like a draft's. */
export function suggestionPosterKey(parishId, ext) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `posters/suggested-${parishId}-${Date.now().toString(36)}-${rand}.${ext}`;
}

/**
 * The scope clause for "suggestions this person may act on": every parish for
 * an owner or editor, their own for a contact. Bound as one JSON array so the
 * statement is the same whatever the list's length.
 *
 * @returns {{ where: string, binds: any[] }}
 */
export function scopeClause(who, column = 'parish_id') {
  if (who && who.role === 'parish') {
    return { where: `${column} IN (SELECT value FROM json_each(?))`, binds: [JSON.stringify(who.parishIds || [])] };
  }
  return { where: '1 = 1', binds: [] };
}

/**
 * The table, made on first use as well as by migration 024 — the same
 * belt-and-braces as claims.mjs. Identical DDL to d1/schema.sql; a test
 * compares them.
 */
export const SUGGESTIONS_DDL = [
  `CREATE TABLE IF NOT EXISTS parish_suggestions (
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
  images        TEXT,
  event_id      TEXT,
  changes       TEXT
)`,
  'CREATE INDEX IF NOT EXISTS idx_parish_suggestions_open ON parish_suggestions(status, parish_id, created_at)',
  `CREATE TABLE IF NOT EXISTS suggestion_posters (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id     TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  email         TEXT NOT NULL,
  poster_path   TEXT,
  suggestion_id INTEGER,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
)`,
  'CREATE INDEX IF NOT EXISTS idx_suggestion_posters_email ON suggestion_posters(email, created_at)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_suggestion_posters_suggestion ON suggestion_posters(suggestion_id)',
];

// Once per database per isolate, like drafts.mjs: the reads join the posters
// table, so they make sure of it too, and a round trip each time is a cost.
// 038's `images` (a WhatsApp forward's other pictures) and 046's `event_id`
// and `changes` are added where a database made before the migration lacks
// them, as whatsapp.mjs does.
const ensured = new WeakSet();
export async function ensureSuggestionsTable(db) {
  if (ensured.has(db)) return;
  await db.batch(SUGGESTIONS_DDL.map(sql => db.prepare(sql)));
  await addLaterColumns(db, { parish_suggestions: { images: 'TEXT', event_id: 'TEXT', changes: 'TEXT' } });
  ensured.add(db);
}
