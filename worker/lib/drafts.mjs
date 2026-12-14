// Drafts: an event somebody is still adding.
//
// The add-event editor (public/shared/event-editor.js) keeps every card here
// as it is edited, and only Publish turns one into an `events` row. That is
// what lets a poster read by Claude be on file before anybody has looked at it
// without being on the site, and what makes closing the dialog lose nothing.
// d1/schema.sql says why these are tables of their own.
//
// Dates and times here are the parish's LOCAL wall clock — the form as the
// person sees it. Publishing converts them (localSpanToUtc in
// public/shared/tz.mjs); nothing in this file needs a zone.

import eventTypes from '../../public/shared/event-types.js';
import langList from '../../public/shared/languages.js';
import checks from '../../public/shared/event-checks.js';
import { isOwnVenue, matchParish } from './parish-match.mjs';
import { isValidOccurrence } from '../../public/shared/project.mjs';
import { localPartsOf } from '../../public/shared/tz.mjs';
import { endOf, lengthText, toMinutes, fromMinutes, servicesNamed } from './durations.mjs';
import signs from '../../public/shared/signs.js';
import timetableLines from '../../public/shared/timetable-lines.js';
import posters from '../../public/shared/posters.js';

const { isEventType } = eventTypes;
const { isLocalDate, isLocalTime } = checks;

/**
 * The tables, made on first use as well as by migration 018 — the same
 * belt-and-braces as claims.mjs. Identical DDL to d1/schema.sql; the test
 * compares them. The add-event dialog depends on these, so a deploy that lands
 * before the migration must not take it down.
 */
export const DRAFTS_DDL = [
  `CREATE TABLE IF NOT EXISTS drafts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  parish_id   TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  poster_path TEXT,
  read_status TEXT CHECK(read_status IN ('reading','read','failed')),
  read_kind   TEXT,
  read_notes  TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  read_parish TEXT,
  read_language TEXT,
  read_services TEXT,
  read_details TEXT,
  source       TEXT,
  message_text TEXT,
  seen_at      TEXT,
  images       TEXT,
  sender_name  TEXT
)`,
  'CREATE INDEX IF NOT EXISTS idx_drafts_parish ON drafts(parish_id)',
  `CREATE TABLE IF NOT EXISTS draft_events (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id          INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  position          INTEGER NOT NULL DEFAULT 0,
  title             TEXT,
  date              TEXT,
  start_time        TEXT,
  end_time          TEXT,
  event_type        TEXT,
  description       TEXT,
  languages         TEXT,
  location_override TEXT,
  also_at           TEXT,
  replaces          TEXT,
  ask_reason        TEXT,
  printed_weekday   TEXT,
  year_printed      INTEGER,
  read_notes        TEXT,
  read_fields       TEXT,
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  occurrence        TEXT,
  feast             TEXT,
  end_date          TEXT,
  location_parish_id TEXT,
  location_lat      REAL,
  location_lng      REAL,
  parish_scoped     INTEGER,
  discard           INTEGER,
  host_parish_id    TEXT,
  host_event_id     INTEGER,
  cancelled         INTEGER,
  follows           TEXT,
  replace_poster_of INTEGER
)`,
  'CREATE INDEX IF NOT EXISTS idx_draft_events_draft ON draft_events(draft_id, position)',
];

// Once per database per isolate: the DDL is a no-op after the first time, but
// it is still a round trip, and Workers Free counts those.
//
// Columns came later (019: read_parish; 020: what a sign or a programme is
// read into), and CREATE TABLE IF NOT EXISTS does not add a column to a table
// that exists — so they are looked for, and added when a database made before
// the migration lacks them. A read rather than a bare ALTER, so the usual
// answer is a query that works rather than one that errors.
const LATER_COLUMNS = {
  drafts: ['read_parish', 'read_language', 'read_services', 'read_details', 'source', 'message_text', 'seen_at',
    'images', 'sender_name'],
  draft_events: ['occurrence', 'feast', 'end_date', 'location_parish_id', 'location_lat', 'location_lng', 'parish_scoped', 'discard',
    'host_parish_id', 'host_event_id', 'cancelled', 'follows', 'replace_poster_of'],
};
const ensured = new WeakSet();
export async function ensureDraftTables(db) {
  if (ensured.has(db)) return;
  await db.batch(DRAFTS_DDL.map(sql => db.prepare(sql)));
  for (const [table, cols] of Object.entries(LATER_COLUMNS)) {
    try {
      await db.prepare(`SELECT ${cols.join(', ')} FROM ${table} LIMIT 0`).all();
    } catch {
      const have = new Set(((await db.prepare(`PRAGMA table_info(${table})`).all()).results || []).map(c => c.name));
      for (const c of cols) {
        // A pin is a number, the pill and the bin a 0 or 1, an event an id; everything else these add is text.
        const type = /_(lat|lng)$/.test(c) ? 'REAL' : FLAG_FIELDS.has(c) || EVENT_ID_FIELDS.has(c) || c === 'cancelled' ? 'INTEGER' : 'TEXT';
        if (!have.has(c)) await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${c} ${type}`).run();
      }
    }
  }
  ensured.add(db);
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

/**
 * What a person can type into a card, and the shape each one is stored in.
 *
 * `occurrence` is "sid:YYYY-MM-DD" when the card is a regular service on its
 * own date — a programme's Sunday with its saint — rather than an event of its
 * own: publishing writes it onto that occurrence (an override), not beside it.
 * It is "new:<key>:YYYY-MM-DD" for a date of a service the same read proposes
 * and the timetable does not have yet (drafts.read_services, by its `key`):
 * St Emilia's Mums Group, first Fridays, and its 6 November meeting, read off
 * one poster (5 Nov 2026). The editor adds that service before it publishes
 * the card, and links the card to the new rule; nothing publishes a "new:".
 * `feast` is the subtitle such a card carries: the commemoration, or the topic.
 * `parish_scoped` is its Public / Parish only pill: 1 or 0 once tapped, null
 * while nobody has, which publishing leaves to the kind (createOneOff).
 * `discard` is the bin on its row (Kevin, 3 Nov 2026): 1 marked to be thrown
 * away at Publish, 0 kept, null while nobody has tapped it — which the editor
 * reads as marked when the date has passed. Nothing publishes a marked card.
 * `host_parish_id` is set when the event is ANOTHER parish's, which this one
 * takes part in (Kevin, 3 Nov 2026: St Andrew, Gladesville's programme lists
 * St Nectarios, Burwood's feast): publishing puts it at that parish with this
 * one taking part — or, with `host_event_id`, the event of theirs already on
 * file, adds this parish to it and makes nothing new.
 * `cancelled` is a programme's "No Liturgy on the 25th": the card is that
 * service on that date, NOT held. 1 as the poster was read, which nothing
 * publishes — a false one keeps somebody from a service that is running, so
 * a person says so first; 2 once they have (CANCEL_CONFIRMED), and Publish
 * writes the tombstone on the occurrence; 0 when they say it is on after
 * all, and the card is an ordinary date of its service. A read only ever
 * gives 1. Only a date of a service on the timetable can be cancelled this
 * way (event-checks.js).
 * `replace_poster_of` is a person's pick on a card that is this parish's own
 * event on file (Kevin, 1 Dec 2026, "Let me pick on the card"): the id of
 * that event when its poster is to give way to the draft's, NULL to keep
 * the one it has. It names the event so a pick never follows the card to
 * another one: matched to something else, the card keeps that one's poster
 * until a person picks again. A read never writes it.
 */
export const CARD_FIELDS = ['title', 'feast', 'date', 'end_date', 'start_time', 'end_time', 'event_type', 'description',
  'languages', 'location_override', 'also_at', 'replaces', 'ask_reason', 'occurrence',
  'location_parish_id', 'location_lat', 'location_lng', 'parish_scoped', 'discard',
  'host_parish_id', 'host_event_id', 'cancelled', 'replace_poster_of'];
/** A cancellation a person has confirmed: the only one Publish writes. */
export const CANCEL_CONFIRMED = 2;
/** A pin's two halves: numbers, where every other field here is text. */
const NUMBER_FIELDS = new Set(['location_lat', 'location_lng']);
/** The pill and the bin: yes, no, or not said. */
const FLAG_FIELDS = new Set(['parish_scoped', 'discard']);
const JSON_FIELDS = new Set(['languages', 'also_at', 'replaces']);
/** An event on file, by its id. */
const EVENT_ID_FIELDS = new Set(['host_event_id', 'replace_poster_of']);

/**
 * The fields a poster read may fill — everything but the ask. The combine only
 * for an event at another parish (placeHosts): whose it is, and this parish's
 * own service the poster puts it at the time of, which it takes the place of.
 */
const READ_FIELDS = ['title', 'feast', 'date', 'end_date', 'start_time', 'end_time', 'event_type', 'description',
  'languages', 'location_override', 'occurrence', 'host_parish_id', 'host_event_id', 'replaces', 'cancelled'];

const MAX_LEN = { title: 200, feast: 200, description: 2000, location_override: 300, ask_reason: 1000 };

/** A rule's occurrence, "sid:YYYY-MM-DD", or one of a service still to be added, "new:<key>:YYYY-MM-DD". */
const OCCURRENCE = /^(\d+|new:[a-z0-9]{1,16}):\d{4}-\d{2}-\d{2}$/i;
/** A date of a service the read proposes, not on the timetable yet. */
export const isNewOccurrence = (v) => typeof v === 'string' && /^new:[a-z0-9]{1,16}:\d{4}-\d{2}-\d{2}$/i.test(v);

/** "sid:YYYY-MM-DD" (a rule's occurrence) or an integer (a stored one-off). */
const isReplaceId = (v) => typeof v === 'string' && (/^\d+$/.test(v) || /^\d+:\d{4}-\d{2}-\d{2}$/.test(v));

const parseList = (v) => {
  if (!v) return [];
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
};
const parseObject = (v) => {
  if (!v) return null;
  try { const o = JSON.parse(v); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
};

/**
 * Check what a PATCH (or a create) wants to write, field by field.
 * Empty strings mean "cleared" and are stored as NULL.
 *
 * @returns {{ok: true, patch: object} | {ok: false, error: string, field: string}}
 */
export function validateCard(body) {
  const b = body && typeof body === 'object' ? body : {};
  const patch = {};
  const bad = (field, error) => ({ ok: false, field, error });
  for (const f of CARD_FIELDS) {
    if (!(f in b)) continue;
    let v = b[f];
    if (v === '' || v === undefined) v = null;
    if (FLAG_FIELDS.has(f)) {
      if (v != null && ![true, false, 0, 1].includes(v)) return bad(f, `${f} is yes or no.`);
      patch[f] = v == null ? null : v ? 1 : 0;
      continue;
    }
    if (NUMBER_FIELDS.has(f)) {
      const n = v == null ? null : Number(v);
      if (n != null && !Number.isFinite(n)) return bad(f, 'A pin is two numbers.');
      if (n != null && Math.abs(n) > (f === 'location_lat' ? 90 : 180)) return bad(f, 'That pin is not on the map.');
      patch[f] = n;
      continue;
    }
    if (JSON_FIELDS.has(f)) {
      if (v == null) { patch[f] = null; continue; }
      if (!Array.isArray(v) || !v.every(x => typeof x === 'string' || typeof x === 'number')) {
        return bad(f, `${f} must be a list.`);
      }
      const list = [...new Set(v.map(x => String(x).trim()).filter(Boolean))];
      if (f === 'replaces' && !list.every(isReplaceId)) return bad(f, 'That is not something an event can replace.');
      if (list.length > 400) return bad(f, 'That list is too long.');
      patch[f] = f === 'languages' ? langList.clean(list) : (list.length ? JSON.stringify(list) : null);
      continue;
    }
    if (f === 'cancelled') {
      if (v != null && ![0, 1, 2].includes(v)) return bad(f, 'A cancellation is read, confirmed, or not one.');
      patch[f] = v;
      continue;
    }
    if (EVENT_ID_FIELDS.has(f)) {
      const n = v == null ? null : Number(v);
      if (n != null && !(Number.isInteger(n) && n > 0)) return bad(f, 'That is not an event on file.');
      patch[f] = n;
      continue;
    }
    if (v != null && typeof v !== 'string') return bad(f, `${f} must be text.`);
    if (v != null) v = v.trim() || null;
    if (v != null) {
      if ((f === 'date' || f === 'end_date') && !isLocalDate(v)) return bad(f, 'That is not a date.');
      if ((f === 'start_time' || f === 'end_time') && !isLocalTime(v)) return bad(f, 'Write the time like 19:30.');
      if (f === 'event_type' && !isEventType(v)) return bad(f, 'That is not one of the kinds of event.');
      if (f === 'occurrence' && !OCCURRENCE.test(v)) return bad(f, 'That is not a service on the timetable.');
      if (f === 'host_parish_id' && !/^[a-z0-9_-]{1,120}$/.test(v)) return bad(f, 'That is not a parish.');
      if (MAX_LEN[f]) v = v.slice(0, MAX_LEN[f]);
    }
    patch[f] = v;
  }
  return { ok: true, patch };
}

/** A card as the editor reads it: JSON columns as lists. */
export function cardOut(r) {
  return {
    id: r.id,
    draft_id: r.draft_id,
    position: r.position,
    title: r.title, feast: r.feast || null, date: r.date, end_date: r.end_date || null,
    start_time: r.start_time, end_time: r.end_time,
    event_type: r.event_type, description: r.description,
    languages: parseList(r.languages),
    location_override: r.location_override,
    also_at: parseList(r.also_at).map(String),
    replaces: parseList(r.replaces).map(String),
    ask_reason: r.ask_reason,
    occurrence: r.occurrence || null,
    location_parish_id: r.location_parish_id || null,
    location_lat: r.location_lat != null ? r.location_lat : null,
    location_lng: r.location_lng != null ? r.location_lng : null,
    parish_scoped: r.parish_scoped == null ? null : r.parish_scoped ? 1 : 0,
    discard: r.discard == null ? null : r.discard ? 1 : 0,
    host_parish_id: r.host_parish_id || null,
    host_event_id: r.host_event_id != null ? Number(r.host_event_id) : null,
    cancelled: r.cancelled == null ? null : Number(r.cancelled),
    follows: r.follows || null,
    replace_poster_of: r.replace_poster_of != null ? Number(r.replace_poster_of) : null,
    printed_weekday: r.printed_weekday,
    year_printed: r.year_printed,
    read_notes: parseList(r.read_notes),
    read_fields: parseList(r.read_fields),
    updated_at: r.updated_at,
  };
}

// A read the Worker never finished: older than this and still 'reading'.
const STALE_READ_MS = 2 * 60 * 1000;

export function draftOut(d, cards = []) {
  const stale = d.read_status === 'reading' && Date.now() - Date.parse(d.updated_at) > STALE_READ_MS;
  return {
    id: d.id,
    parish_id: d.parish_id,
    parish_name: d.parish_name,
    poster_path: d.poster_path,
    read_status: stale ? 'failed' : d.read_status,
    // Five kinds of poster became one (poster-read.mjs READ_KINDS); a draft read
    // before that says which of the five, and is a poster.
    read_kind: d.read_kind == null ? null : (['timetable', 'not_an_event'].includes(d.read_kind) ? d.read_kind : 'poster'),
    // The notes as words, and where a read that stopped part-way stopped.
    read_notes: parseList(d.read_notes).map(n => (n && typeof n === 'object' ? n.note : n)).filter(n => typeof n === 'string'),
    read_cut: readCut(parseList(d.read_notes)),
    read_parish: parseObject(d.read_parish),
    // What the image was written in, when it was not English — and what a
    // sign said: weekly services to add to the timetable and the parish's
    // details, both proposals until a person adds them (public/shared/signs.js).
    read_language: d.read_language || null,
    read_services: parseList(d.read_services),
    read_details: parseObject(d.read_details),
    // Forwarded to Agora's WhatsApp number (routes/ingest.mjs): what was sent
    // with the image, and whether anybody has opened it yet.
    source: d.source || null,
    message_text: d.message_text || null,
    seen_at: d.seen_at || null,
    // The other pictures of a forward from before galleries (migration 037),
    // until it is opened (foldPictures), and the name WhatsApp has for its sender.
    images: parseList(d.images),
    sender_name: d.sender_name || null,
    created_by: d.created_by,
    created_at: d.created_at,
    updated_at: d.updated_at,
    cards: cards.map(cardOut),
  };
}

const DRAFT_SELECT = `SELECT d.*, p.name AS parish_name FROM drafts d JOIN parishes p ON p.id = d.parish_id`;

export async function getDraft(db, id) {
  const d = await db.prepare(`${DRAFT_SELECT} WHERE d.id = ?`).bind(id).first();
  if (!d) return null;
  const cards = await db.prepare('SELECT * FROM draft_events WHERE draft_id = ? ORDER BY position, id')
    .bind(id).all();
  return draftOut(d, cards.results || []);
}

/**
 * Every draft at the given parishes (null = every parish), newest first, with
 * their cards. Two queries, not one per draft — and filtered by parish, never
 * by a list of draft ids, because D1 binds at most 100 values and abandoned
 * drafts accumulate.
 */
export async function listDrafts(db, { parishIds = null } = {}) {
  if (parishIds && !parishIds.length) return [];
  const where = parishIds ? `WHERE d.parish_id IN (${parishIds.map(() => '?').join(',')})` : '';
  const args = parishIds || [];
  const [rows, cards] = await Promise.all([
    db.prepare(`${DRAFT_SELECT} ${where} ORDER BY d.updated_at DESC, d.id DESC`).bind(...args).all(),
    db.prepare(`SELECT c.* FROM draft_events c JOIN drafts d ON d.id = c.draft_id ${where}
      ORDER BY c.position, c.id`).bind(...args).all(),
  ]);
  const drafts = rows.results || [];
  const byDraft = new Map(drafts.map(d => [d.id, []]));
  for (const c of cards.results || []) if (byDraft.has(c.draft_id)) byDraft.get(c.draft_id).push(c);
  return drafts.map(d => draftOut(d, byDraft.get(d.id)));
}

/** A new draft with one card, holding whatever was typed first. */
export async function createDraft(db, { parishId, createdBy, card = {} }) {
  const d = await db.prepare(
    'INSERT INTO drafts (parish_id, created_by) VALUES (?, ?) RETURNING id'
  ).bind(parishId, createdBy).first();
  await insertCard(db, d.id, 0, card);
  return getDraft(db, d.id);
}

function insertStatement(db, draftId, position, fields) {
  const cols = ['draft_id', 'position', ...Object.keys(fields)];
  return db.prepare(
    `INSERT INTO draft_events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING *`
  ).bind(draftId, position, ...Object.values(fields));
}

export async function insertCard(db, draftId, position, fields = {}) {
  const row = await insertStatement(db, draftId, position, fields).first();
  await touchDraft(db, draftId);
  return cardOut(row);
}

export const touchDraft = (db, draftId) =>
  db.prepare(`UPDATE drafts SET updated_at = ${NOW} WHERE id = ?`).bind(draftId).run();

/** The card and its draft, for scoping a card route. */
export async function cardWithDraft(db, cardId) {
  return db.prepare(
    `SELECT c.*, d.parish_id, d.poster_path FROM draft_events c JOIN drafts d ON d.id = c.draft_id WHERE c.id = ?`
  ).bind(cardId).first();
}

/**
 * Write what a person changed. A field they touch stops being "as the poster
 * read it": its mark and the model's note about it go. Touching the date also
 * drops what the poster printed beside it — the weekday and whether it had a
 * year — because the date is now theirs, and a warning about a date nobody
 * still holds would never go away.
 */
export async function updateCard(db, card, patch) {
  const set = { ...patch };
  const touched = Object.keys(patch);
  if (touched.length) {
    const marks = parseList(card.read_fields).filter(f => !touched.includes(f));
    const notes = parseList(card.read_notes).filter(n => !touched.includes(n.field));
    // Made another parish's event by hand ("It is their event"): the same
    // question the read asks of one it made theirs (placeHosts).
    // Not when it is this parish's own, on file here: nothing is replaced by
    // an event that is already what it is.
    if (patch.host_parish_id && patch.host_parish_id !== card.parish_id
        && !('replaces' in patch) && !notes.some(n => n.field === 'replaces')) {
      notes.push({ field: 'replaces', text: REPLACES_PROMPT });
    }
    set.read_fields = marks.length ? JSON.stringify(marks) : null;
    set.read_notes = notes.length ? JSON.stringify(notes) : null;
    if ('date' in patch) { set.printed_weekday = null; set.year_printed = null; }
  }
  const cols = Object.keys(set);
  if (!cols.length) return cardOut(card);
  const row = await db.prepare(
    `UPDATE draft_events SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = ${NOW}
     WHERE id = ? RETURNING *`
  ).bind(...Object.values(set), card.id).first();
  await touchDraft(db, card.draft_id);
  return cardOut(row);
}

const isEmpty = (v) => v == null || v === '' || v === '[]';

/** A read event's value in the column's shape. */
function readColumn(f, v) {
  if (v == null) return null;
  if (f === 'languages') return Array.isArray(v) ? langList.clean(v) : null;
  if (f === 'replaces') return Array.isArray(v) && v.length ? JSON.stringify(v.map(String)) : null;
  return v;
}

const sameWords = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * Which card on the draft each of a read's events goes onto, in the read's
 * order: a card or null (a new one).
 *
 * First the card already there ON THE SAME DATE — the same occasion, read
 * again: a draft started from a suggestion holds its first date only, and
 * the poster read on it (the editor's Read) brings the rest; a poster read
 * twice finds its cards wherever they now are, after one was thrown away.
 * Of two on that date, the one of the same title, then of the same time.
 * Then, for an event no card has the date of, the card in its place, as a
 * first read has always gone (a card typed before the poster was dropped);
 * else a new card. Each card takes one event at most.
 *
 * By place alone, St Mary's, Mays Hill's three Nativity talks (11 Dec 2026)
 * read again after the 13th was thrown away would have put the 13th's into
 * the 20th's card and made the 20th twice.
 */
export function pairCards(events, existing) {
  const taken = new Set();
  const out = events.map(() => null);
  const take = (i, c) => { out[i] = c; taken.add(c); };
  const passes = [
    (ev, c) => sameWords(c.title, ev.title),
    (ev, c) => !!ev.start_time && c.start_time === ev.start_time,
    () => true,
  ];
  for (const fits of passes) {
    events.forEach((ev, i) => {
      if (out[i] || !ev.date) return;
      const c = existing.find(x => !taken.has(x) && x.date === ev.date && fits(ev, x));
      if (c) take(i, c);
    });
  }
  events.forEach((ev, i) => {
    if (!out[i] && existing[i] && !taken.has(existing[i])) take(i, existing[i]);
  });
  return out;
}

/**
 * Put a finished poster read into a draft.
 *
 * FILLS, NEVER OVERWRITES. The read's events go onto the draft's cards (by
 * date, then in order: pairCards), into the fields that are still empty,
 * and whatever is left over becomes new cards. So a title somebody typed
 * before dropping the poster — or while it was being read, which is why the
 * cards are read back from D1 here rather than trusted from when the read
 * began — is kept, and the read fills in around it.
 *
 * Returns the draft as it now stands, or null if it was discarded mid-read.
 */
export async function mergeRead(db, draftId, read, { append = false } = {}) {
  const draft = await db.prepare('SELECT id, read_notes FROM drafts WHERE id = ?').bind(draftId).first();
  if (!draft) return null;
  const existing = (await db.prepare(
    'SELECT * FROM draft_events WHERE draft_id = ? ORDER BY position, id').bind(draftId).all()).results || [];
  const stmts = [];
  let nextPos = existing.reduce((m, c) => Math.max(m, c.position), -1) + 1;
  // The rest of a read that stopped part-way is new cards, after the ones it made.
  const onto = append ? read.events.map(() => null) : pairCards(read.events, existing);

  read.events.forEach((ev, i) => {
    const card = onto[i];
    const filled = [];
    const set = {};
    for (const f of READ_FIELDS) {
      const v = readColumn(f, ev[f]);
      if (v == null || (card && !isEmpty(card[f]))) continue;
      set[f] = v;
      filled.push(f);
    }
    // A note goes with the field it is about — and "check what it replaces"
    // with whose event it is, since nothing need be ticked for it to stand.
    // A time the read left empty, where nobody has typed one, keeps the note
    // that says why: "After the 6:00pm Liturgy … fill in when this starts".
    const noTime = ev.start_time == null && (!card || isEmpty(card.start_time));
    const notes = (ev.read_notes || []).filter(n => filled.includes(n.field)
      || (n.field === 'replaces' && filled.includes('host_parish_id')) || (n.field === 'start_time' && noTime));
    if (filled.includes('date')) {
      set.printed_weekday = ev.printed_weekday;
      set.year_printed = ev.year_printed;
    }
    // The service it follows, as printed (afterServices): kept, so a draft
    // moved to another parish by hand can be squared with that parish's
    // timetable (squareMoved), and is never made that service's date.
    if (ev.after && (!card || isEmpty(card.follows))) set.follows = ev.after;
    // A suggestion (suggestLanguages) is not "from poster": the poster did not say it.
    const read = filled.filter(f => !(ev.suggested || []).includes(f));
    if (card) {
      if (!filled.length && !set.follows) return;
      const marks = [...new Set([...parseList(card.read_fields), ...read])];
      const allNotes = [...parseList(card.read_notes), ...notes];
      set.read_fields = JSON.stringify(marks);
      set.read_notes = allNotes.length ? JSON.stringify(allNotes) : null;
      const cols = Object.keys(set);
      stmts.push(db.prepare(
        `UPDATE draft_events SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = ${NOW} WHERE id = ?`
      ).bind(...Object.values(set), card.id));
    } else {
      set.read_fields = read.length ? JSON.stringify(read) : null;
      set.read_notes = notes.length ? JSON.stringify(notes) : null;
      stmts.push(insertStatement(db, draftId, nextPos++, set));
    }
  });
  // Where a read stopped part-way is kept with its note (readCut), for
  // reading on from there; the rest of it replaces that note with its own.
  const notes = read.notes.map(n => (read.cut && n === read.cut.note ? { cut: cutOf(read.cut), note: n } : n));
  if (append) {
    const before = parseList(draft.read_notes).filter(n => typeof n === 'string');
    const all = [...before, ...notes];
    stmts.push(db.prepare(
      `UPDATE drafts SET read_status = 'read', read_notes = ?, updated_at = ${NOW} WHERE id = ?`
    ).bind(all.length ? JSON.stringify(all) : null, draftId));
  } else {
    stmts.push(db.prepare(
      `UPDATE drafts SET read_status = 'read', read_kind = ?, read_notes = ?, read_parish = ?,
         read_language = ?, read_services = ?, read_details = ?, updated_at = ${NOW} WHERE id = ?`
    ).bind(read.kind, notes.length ? JSON.stringify(notes) : null,
      read.parish ? JSON.stringify(read.parish) : null,
      read.language || null,
      read.services && read.services.length ? JSON.stringify(read.services) : null,
      read.details ? JSON.stringify(read.details) : null, draftId));
  }
  await db.batch(stmts);
  return getDraft(db, draftId);
}

const cutOf = (c) => ({
  after: c.after || null, count: c.count || 0, title: c.title || null, why: c.why || null,
  // Every event read so far, for reading on (poster-read.mjs continuation).
  had: (Array.isArray(c.had) ? c.had : []).slice(0, 400).filter(e => e && typeof e === 'object')
    .map(e => ({ date: e.date || null, start_time: e.start_time || null, title: e.title ? String(e.title).slice(0, 200) : null })),
});

/**
 * Where a draft's read stopped part-way — {after, count, title, why, had}:
 * the last date it read, its event, and every event read so far — or null
 * when it read everything (or nothing). Kept in read_notes beside the note
 * that says so.
 */
export function readCut(notes) {
  const m = (Array.isArray(notes) ? notes : []).find(n => n && typeof n === 'object' && n.cut);
  return m ? cutOf(m.cut) : null;
}

/**
 * A finished read, squared with the parish it was read at — before it is
 * merged, so neither of these reaches a card:
 *
 *   * a venue that is only the parish's own address goes. The reader is told
 *     not to give one and does anyway ("86 Kenny St" at St Elias, whose
 *     address is 86 Kenny Street), and the card then reads as if the event
 *     were somewhere else;
 *   * "this poster is another parish's" is matched to a parish on file, and
 *     set on the read as `parish` {name, place, parish_id}. A match that is
 *     this parish after all means the reader was wrong, and is dropped.
 *   * at no parish (`_unassigned`, an owner's WhatsApp forward), a poster
 *     that does not say whose it is, or names nobody on file, is whose event
 *     on file it is (whoseOnFile), when that is one parish's.
 *
 * @param {object} read  normalizeRead()'s answer, changed in place
 * @param {{id, name, address}} parish  the draft's parish
 */
export async function placeRead(db, read, parish) {
  for (const ev of [...read.events, ...(read.services || [])]) {
    if (isOwnVenue(ev.location_override, parish)) ev.location_override = null;
  }
  read.parish = null;
  const nowhere = parish.id === '_unassigned';
  if (!read.other_parish && !nowhere) return read;
  const list = (await db.prepare(
    "SELECT id, name, full_name, address, jurisdiction FROM parishes WHERE id != '_unassigned'").all()).results || [];
  if (read.other_parish) {
    const venues = read.events.map(e => e.location_override).filter(Boolean);
    const id = matchParish(read.other_parish, venues, list);
    if (id !== parish.id) read.parish = { ...read.other_parish, parish_id: id };
  }
  if (nowhere && !(read.parish && read.parish.parish_id)) {
    const p = await whoseOnFile(db, read, list);
    if (p) read.parish = { name: p.name, place: null, parish_id: p.id };
  }
  return read;
}

/**
 * Whose event on file a poster's cards are, for a poster at no parish that
 * does not say whose it is.
 *
 * St George Cathedral, Redfern's Family Day Retreat (Sat 5 Dec 2026, held at
 * St Michael's Monastery, Goulburn) was on file from one forward; the next
 * forward said it was postponed, named only the monastery, and stayed at no
 * parish, with "nothing like it is on file" at the monastery (Kevin, 3 Dec
 * 2026: "It should have matched St George Cathedral"). Its event on file
 * says whose it is.
 *
 * Each dated card, against every parish's one-offs that day: those at the
 * parish its venue names (its own, or another's held there), as placeHosts
 * looks; with no venue, only one of the very same title, since the whole of
 * Oceania that day has plenty that share a word. The parish they agree on;
 * none when they disagree, or nothing is found.
 *
 * @param {object} read  normalizeRead()'s answer
 * @param {Array<{id, name, address}>} parishes  every parish but `_unassigned`
 * @returns {Promise<{id, name}|null>}
 */
export async function whoseOnFile(db, read, parishes) {
  const cards = (read.events || []).filter(ev => isLocalDate(ev.date) && !ev.end_date);
  if (!cards.length) return null;
  const rows = await eventsAround(db, cards.map(ev => ev.date));
  if (!rows.length) return null;
  const byId = new Map(parishes.map(p => [p.id, p]));
  const whose = new Set();
  for (const ev of cards) {
    const day = rows.filter(e => e.date === ev.date);
    const at = ev.location_override ? venueParish(ev.location_override, parishes) : null;
    const hit = at
      ? checks.sameEventOnFile(ev, day.filter(e => e.parish_id === at || e.location_parish_id === at))
      : (() => { const same = day.filter(e => titleKey(e.title) === titleKey(ev.title)); return same.length === 1 ? same[0].id : null; })();
    if (hit != null) whose.add(day.find(e => e.id === hit).parish_id);
  }
  const [only] = whose;
  return whose.size === 1 && byId.has(only) ? byId.get(only) : null;
}

/**
 * Every parish's one-offs on file around these local dates, each with its
 * own local `date` and `time` (in its parish's zone) and where it is held.
 * A day either side: a local date is never more than that from UTC's.
 *
 * @param {string[]} dates  'YYYY-MM-DD'
 * @param {string[]} [atParishes]  only those of these parishes, or held at them
 */
async function eventsAround(db, dates, atParishes = null) {
  const sorted = [...dates].sort();
  const day = 86400000;
  const from = new Date(Date.parse(`${sorted[0]}T00:00:00Z`) - day).toISOString();
  const to = new Date(Date.parse(`${sorted[sorted.length - 1]}T00:00:00Z`) + 2 * day).toISOString();
  const marks = atParishes ? atParishes.map(() => '?').join(',') : '';
  const rows = (await db.prepare(
    `SELECT e.id, e.parish_id, e.location_parish_id, e.title, e.feast, e.start_utc, e.event_type, p.timezone
     FROM events e JOIN parishes p ON p.id = e.parish_id
     WHERE e.source_adapter != 'schedule' AND e.start_utc >= ? AND e.start_utc < ?
       AND e.status NOT IN ('replaced','rejected','cancelled','hidden') AND e.parish_id != '_unassigned'
       ${atParishes ? `AND (e.parish_id IN (${marks}) OR e.location_parish_id IN (${marks}))` : ''}`
  ).bind(from, to, ...(atParishes ? [...atParishes, ...atParishes] : [])).all()).results || [];
  return rows.map(e => {
    const p = localPartsOf(e.timezone || 'Australia/Sydney', Date.parse(e.start_utc));
    return { ...e, date: p.date, time: p.time };
  });
}

/** "Orthros & Divine Liturgy" and "ORTHROS AND DIVINE LITURGY" are one service. */
const titleKey = (t) => String(t || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z]+/g, ' ').trim();

/** The words of a name that say which service it is: not "the", "and", "service", or a time's "pm". */
const SMALL_WORDS = new Set(['a', 'an', 'the', 'and', 'of', 'in', 'at', 'on', 'for', 'with', 'to', 'service', 'services',
  'am', 'pm']);
const nameWords = (t) => titleKey(t).split(' ').filter(w => w && !SMALL_WORDS.has(w));

/**
 * The words of a name that say WHICH service, less those that only say what
 * kind of one: "Divine", "English", "Great". So "Liturgy" and "Matins &
 * Divine Liturgy" are kin (relatedName), and "English Divine Liturgy" and
 * "Divine Liturgy" are too, but "Great Vespers" and "Great Compline" are not.
 */
const QUALIFIERS = new Set(['divine', 'holy', 'great', 'small', 'little', 'english', 'greek', 'arabic', 'slavonic',
  'church', 'serbian', 'romanian', 'macedonian', 'morning', 'evening', 'online', 'weekly', 'monthly', 'parish',
  'orthodox', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']);
const whichWords = (t) => new Set(nameWords(t).map(w => (w === 'orthros' ? 'matins' : w)).filter(w => !QUALIFIERS.has(w)));
const relatedName = (a, b) => { const x = whichWords(a); return [...whichWords(b)].some(w => x.has(w)); };
/** Does `inner` say nothing `outer` does not? "Liturgy" is within "Matins & Divine Liturgy". */
const nameWithin = (inner, outer) => { const x = whichWords(outer); return [...whichWords(inner)].every(w => x.has(w)); };

/**
 * Does what an event follows, as printed, name this service? "English
 * Liturgy" names "Liturgy" and "Orthros & Divine Liturgy" — a word in common —
 * and "the service" names any.
 */
function namesService(after, title) {
  const said = nameWords(after);
  if (!said.length) return true;
  const its = new Set(nameWords(title));
  return said.some(w => its.has(w));
}

/**
 * The part of the day a name says, and the starts it means: "after the
 * evening Liturgy" is the 6pm one at a parish with a 10am one too.
 */
const TIMES_OF_DAY = {
  morning: (m) => m < 12 * 60,
  afternoon: (m) => m >= 12 * 60 && m < 17 * 60,
  evening: (m) => m >= 15 * 60,
  night: (m) => m >= 18 * 60,
  tonight: (m) => m >= 15 * 60,
};

/**
 * Of the services a name could be, those the part of the day it says.
 *
 * St Mary's, Mays Hill's Seafood Night poster (19 Nov 2026): "Sunday 29
 * November, after evening Liturgy". The parish has a 10am and a 6pm Liturgy
 * on Sundays, and "evening" was one of the words that only say what kind of
 * service a name is (QUALIFIERS), so both were the Liturgy it follows, and
 * the time was left to fill in. Now a service named for it ("Evening Divine
 * Liturgy") is the one, else one that starts in that part of the day. When
 * neither narrows it, or the name says no part of the day, it is as it was.
 */
function byTimeOfDay(after, services) {
  if (services.length < 2) return services;
  const said = nameWords(after).filter(w => Object.hasOwn(TIMES_OF_DAY, w));
  if (!said.length) return services;
  const named = services.filter(s => nameWords(s.title).some(w => said.includes(w)));
  if (named.length) return named;
  const timed = services.filter(s => isLocalTime(s.start_time) && said.some(w => TIMES_OF_DAY[w](toMinutes(s.start_time))));
  return timed.length ? timed : services;
}

/** A time in what an event follows, with its "at": " at 6pm", " 10:30am", " 18:00". */
const TIME_PHRASE = /\s*\b(?:at|from)?\s*\b(?:\d{1,2}(?:[:.]\d{2})?\s*[ap]\.?m\.?|(?:[01]?\d|2[0-3])[:.][0-5]\d)(?![\w])/gi;

/** The time printed in what an event follows: "English Liturgy at 6pm" -> "18:00". */
function timeIn(text) {
  const t = String(text || '');
  const ampm = /\b(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b/i.exec(t);
  if (ampm) {
    const h = Number(ampm[1]) % 12 + (ampm[3].toLowerCase() === 'p' ? 12 : 0);
    return Number(ampm[1]) <= 12 ? fromMinutes(h * 60 + Number(ampm[2] || 0)) : null;
  }
  const h24 = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/.exec(t);
  return h24 ? `${h24[1].padStart(2, '0')}:${h24[2]}` : null;
}

/** A card or rule that is a service: a Liturgy, a Vespers, a feast's services. */
const isServiceKind = (x) => SERVICE_KINDS.has(x && x.event_type);

/**
 * An event held after a service starts when that service ends — never when it
 * starts.
 *
 * Sts Peter & Paul, Doonside's youth poster (3 Nov 2026): "Outdoor Movie
 * Night", "Following English Liturgy at 6pm, Sunday 22 November". The reader
 * gave the movie night 6pm, the Liturgy's time; the 22nd is a fourth Sunday,
 * when Doonside's English Liturgy is at 6pm, so matchOccurrences took the card
 * for that Liturgy and gave it the Liturgy's kind. The reader now says what an
 * event follows (`after`, poster-read.mjs), with the service's time when one
 * is printed ("English Liturgy at 6pm").
 *
 * Which service: the one `after` names that day ON THE POSTER, else on the
 * timetable — in the part of the day it says ("evening", byTimeOfDay), at
 * the time `after` prints, or at the start the reader gave the
 * event, when a service it names starts then (that was the service's time,
 * not the event's). When it ends: the end printed or on file, else its start
 * and its usual length (durations.mjs: a Liturgy 1½ hours), which is a
 * suggestion and says so. Nothing it names, or two at different times, and
 * the time is left as the reader gave it, or empty with a note.
 *
 * An event with no time at all, on a day the poster gives one service for,
 * follows that service whether or not it says so. St John the Baptist,
 * Croydon Park's Christmas Fair poster (4 Nov 2026): "Sunday 13th Dec,
 * Liturgy 10AM", then "a day of delicious food, fun & festivities". The fair
 * starts when that Liturgy ends, 11:30am (Kevin).
 *
 * matchOccurrences never makes such a card the service's own date. Before
 * placeHosts and matchOccurrences, which go by the time.
 *
 * @param {object} read   normalizeRead()'s answer, changed in place
 * @param {Array} rules   the parish's active rules (schedules rows)
 */
export function afterServices(read, rules) {
  const sameDay = (ev, o) => o !== ev && !o.after && o.date === ev.date && !o.end_date && isLocalTime(o.start_time);
  for (const ev of read.events) {
    // Called off, it follows nothing: it is the service itself, not held.
    if (ev.cancelled) { ev.after = null; continue; }
    if (!ev.date || ev.end_date) continue;
    let implied = false;
    if (!ev.after && !ev.start_time && !isServiceKind(ev)) {
      const day = read.events.filter(o => sameDay(ev, o) && isServiceKind(o));
      if (day.length !== 1) continue;
      ev.after = day[0].title;
      implied = true;
    }
    if (!ev.after) continue;
    const printed = timeIn(ev.after);
    // A start of its own: after says so only when there is none, but a
    // reader that gives both has given the event's.
    if (ev.start_time && printed && ev.start_time !== printed) continue;
    const when = printed || ev.start_time;
    const which = (list) => byTimeOfDay(ev.after, list.filter(s => namesService(ev.after, s.title) && (!when || s.start_time === when)));
    const onPoster = read.events.filter(o => sameDay(ev, o));
    let services = which(onPoster);
    // A service of the poster's at the very time printed, by whatever name the
    // reader gave its card: St Andrew, Gladesville's cake stall follows the
    // "Matins and Hierarchical Divine Liturgy at 7am", carded as the "Feast
    // Day of … Saint Andrew" at 7:00–10:30 (one of two reads, 4 Nov 2026).
    if (!services.length && printed) services = onPoster.filter(o => o.start_time === printed && isServiceKind(o));
    if (!services.length) {
      services = which((rules || []).filter(r => r.active !== 0 && isValidOccurrence(r, ev.date)));
    }
    // The service as `after` itself gives it, when nothing else does: Croydon
    // Park's fair follows "Liturgy at 10am", which the reader left off as the
    // parish's regular Sunday (the Liturgy of its 9:00 Matins & Liturgy).
    if (!services.length && printed) {
      const title = String(ev.after).replace(TIME_PHRASE, ' ').replace(/\s+/g, ' ').trim();
      if (title) services = [{ title, start_time: printed, end_time: null }];
    }
    if (!services.length) continue;
    const was = ev.start_time;
    const not = was ? `, not ${clockText(was)}` : '';
    const starts = [...new Set(services.map(s => s.start_time))].sort();
    const ends = services.map(s => endOf(s));
    const end = new Set(ends.map(e => e && e.end)).size === 1 ? ends[0] && ends[0].end : null;
    const what = `${clockText(services[0].start_time)} ${services[0].title}`;
    const lead = implied ? `No time printed, so after the ${what} that day` : `After the ${what}`;
    let text;
    ev.start_time = null;
    if (starts.length > 1) {
      text = `After the ${services[0].title}, but there is more than one that day (${starts.map(clockText).join(', ')}): fill in when this starts.`;
    } else if (!end || (was && end <= was)) {
      text = `${lead}${was ? `, so not ${clockText(was)}` : ''}: nothing gives when that ends, so fill in when this starts.`;
    } else if (ends[0].usual) {
      ev.start_time = end;
      text = `${lead}, which usually runs ${lengthText(ends[0].usual.minutes)}: from ${clockText(end)}${not}. Check it.`;
    } else {
      ev.start_time = end;
      text = `${lead}, so from when that ends, ${clockText(end)}${was ? `; not ${clockText(was)}` : ''}.`;
    }
    // Worked out here, not printed: no "from poster" mark (mergeRead).
    if (ev.start_time && (implied || ends[0].usual)) ev.suggested = [...(ev.suggested || []), 'start_time'];
    ev.read_notes = [...(ev.read_notes || []).filter(n => n.field !== 'start_time'), { field: 'start_time', text }];
  }
  return read;
}

/**
 * Which of a read's events are a regular service on its own date.
 *
 * A month's programme lists every Sunday's Liturgy with that Sunday's saint.
 * Published as events, each would be a second card beside the service it
 * describes — the duplicate the combine exists to prevent. So an event that is
 * an occurrence of one of the parish's rules gets `occurrence` ("sid:date"),
 * and publishing writes it onto that occurrence instead (an override, the way
 * an admin's edit of one Sunday is written).
 *
 * occurrenceOf says which. Cards at a rule's own start go first, so a
 * feast's early Liturgy at 7am cannot take the 8am one a later card gives at
 * 8am. A matched event takes the rule's own title when it names the same
 * service, and the rule's kind, so the override carries only what the
 * programme actually changes — the saint, a time — and not "and" for "&".
 *
 * And a card that is only a later part of its rule keeps the rule's time
 * (Kevin, 4 Nov 2026): St John the Baptist, Croydon Park's "Liturgy 10AM" is
 * the Liturgy of its 9:00–12:00 Matins & Divine Liturgy, the hour of Matins
 * before it. That Sunday stays 9:00 Matins & Divine Liturgy, with the poster.
 *
 * THE READ'S OWN SERVICES TOO (5 Nov 2026). St Emilia's Mums Group's poster
 * at St Nicholas, Punchbowl gave the group (first Fridays, 10am) for the
 * timetable and that month's coaster workshop (Friday 6 November, 10am) for
 * the feed. Only a rule on file could be matched, so the workshop was a
 * one-off: Kevin added the group, threw the draft away and read the poster
 * again to get the date onto it. Now, once the rules on file have had their
 * turn, a card is matched the same way against the services the read
 * proposes that the timetable does not have (compareSign 'new'), and gets
 * "new:<key>:<date>". The editor adds that service before publishing it.
 *
 * A card matched on its time alone (same start, same sort) has a name of its
 * own that is not the service's: "Coaster-making Workshop" on the Mums
 * Group's Friday, "Games Night" on the youth group's. That name is what the
 * day is about, so it becomes the subtitle under the service's name, as a
 * saint does under the Liturgy's — not a new title for that date (Kevin's
 * 6 Nov override had "Coaster-making Workshop" in place of the group's name).
 * Not when the card already has a subtitle, which it would lose.
 *
 * A DATE CALLED OFF (`cancelled`: "No Liturgy on Sunday 25 January") is
 * matched the same way, and by its name alone when the poster prints no time
 * for it (calledOff): the timetable has the time. It takes the service's
 * name and time, since a cancellation changes neither. Unmatched, it is
 * nothing anybody can publish: there is no one-off to cancel
 * (event-checks.js says so on the card).
 *
 * A BREAK (`cancelled` with an `end_date`: "a hiatus from 7 December, back
 * in February", SPP's compline, 3 Dec 2026) is the service off for that
 * stretch, and is matched to the service's line on the timetable (breakOf),
 * whatever weekday its first day is: `occurrence` is that line's first rule
 * on the break's first day, and Publish puts the break on every rule of the
 * line (routes/admin.mjs publishBreak).
 *
 * @param {object} read   normalizeRead()'s answer, changed in place
 * @param {Array} rules   the parish's active rules (schedules rows)
 */
export function matchOccurrences(read, rules) {
  const used = new Set();
  // Another parish's event is not one of this parish's services (placeHosts),
  // and one held after a service is not that service (afterServices).
  const cards = read.events.filter(ev => !ev.host_parish_id && !ev.after);
  for (const ev of read.events) ev.occurrence = null;
  // A break, on the service it is a break in: its name and time, which it
  // changes neither of. Only a service on file: one the read proposes has
  // nothing to be off from.
  for (const ev of cards) {
    if (!ev.cancelled || !ev.end_date) continue;
    const hit = breakOf(ev, rules);
    if (!hit) continue;
    ev.occurrence = `${hit.id}:${ev.date}`;
    if (!ev.start_time || ev.start_time !== hit.start_time) {
      ev.start_time = hit.start_time;
      ev.suggested = [...(ev.suggested || []), 'start_time'];
    }
    ev.end_time = null;
    ev.title = hit.title;
    if (hit.event_type) ev.event_type = hit.event_type;
  }
  // The read's services the timetable does not have, as rules to be.
  const { rows } = signs.compareSign(read.services || [], rules || []);
  const proposed = rows.filter(r => r.status === 'new' && r.service.key)
    .map(r => ({ ...r.service, id: `new:${r.service.key}`, active: 1 }));
  for (const list of [rules, proposed]) {
    for (const exact of [true, false]) {
      for (const ev of cards) {
        if (ev.occurrence) continue;
        const hit = occurrenceOf(ev, list, used, { exact });
        if (!hit) continue;
        used.add(`${hit.id}:${ev.date}`);
        ev.occurrence = `${hit.id}:${ev.date}`;
        if (ev.cancelled) {
          // Called off, it is the service as the timetable has it: its name,
          // and its time when the poster printed none or only a part's.
          if (!ev.start_time) {
            // Matched on its name alone: said, so the person confirming
            // checks it is the service the poster means and not its
            // namesake ("no evening Liturgy" where only the morning's is
            // on file).
            ev.read_notes = [...(ev.read_notes || []), { field: 'cancelled',
              text: `The poster prints no time for this, so it was matched by name to the ${clockText(hit.start_time)} ${hit.title}. Check that is the one it means.` }];
          }
          if (!ev.start_time || partOf(hit, ev)) {
            ev.start_time = hit.start_time;
            ev.end_time = null;
            ev.suggested = [...(ev.suggested || []), 'start_time'];
          }
          if (ev.title && !sameTitle(hit, ev) && !relatedName(hit.title, ev.title) && !String(ev.feast || '').trim()) ev.feast = ev.title;
          ev.title = hit.title;
        } else if (partOf(hit, ev)) {
          const was = `${clockText(ev.start_time)} ${ev.title}`;
          ev.read_notes = [...(ev.read_notes || []).filter(n => n.field !== 'start_time'), { field: 'start_time',
            text: `The poster’s ${was} is part of the regular ${clockText(hit.start_time)} ${hit.title}, so it stays at ${clockText(hit.start_time)}. Change it if the poster moves the whole service.` }];
          ev.start_time = hit.start_time;
          ev.end_time = null;
          ev.suggested = [...(ev.suggested || []), 'start_time'];
          if (nameWithin(ev.title, hit.title)) ev.title = hit.title;
        } else if (sameTitle(hit, ev)) ev.title = hit.title;
        else if (hit.title && ev.title && !relatedName(hit.title, ev.title) && !String(ev.feast || '').trim()) {
          ev.feast = ev.title;
          ev.title = hit.title;
        }
        if (hit.event_type) ev.event_type = hit.event_type;
      }
    }
  }
  return read;
}

const sameTitle = (r, ev) => titleKey(r.title) === titleKey(ev.title);

/** The kinds that are services. A Liturgy, a Vespers and a feast's services are one sort; a talk, a youth night, a meal are another. */
const SERVICE_KINDS = new Set(['liturgy', 'prayer', 'feast']);
/**
 * Are a rule and a card the same sort of thing — both services, or both not?
 * A time alone never takes a card across: Sts Peter & Paul, Doonside's
 * "Outdoor Movie Night" at 6pm on the 22nd (3 Nov 2026) was taken for that
 * Sunday's 6pm English Liturgy, and given its kind. A card or rule with no
 * kind says nothing either way.
 */
const sameSort = (r, ev) => !r.event_type || !ev.event_type
  || SERVICE_KINDS.has(r.event_type) === SERVICE_KINDS.has(ev.event_type);

/**
 * When something runs, in minutes of its day: { s, e }, e === s when nothing
 * says how long (its end, or its usual length: durations.mjs).
 */
const spanOf = (x) => {
  const s = toMinutes(x.start_time);
  const end = endOf(x);
  return { s, e: end ? toMinutes(end.end) : s };
};
/** Do two spans share a minute? One with no length shares its start's. */
const overlaps = (a, b) => {
  if (a.s == null || b.s == null) return false;
  if (a.e > a.s && b.e > b.s) return a.s < b.e && b.s < a.e;
  if (a.e > a.s) return a.s <= b.s && b.s < a.e;
  if (b.e > b.s) return b.s <= a.s && a.s < b.e;
  return a.s === b.s;
};

/**
 * Is a card only a later part of its rule — the Liturgy of a Matins &
 * Liturgy, starting inside it? Then the poster is giving when that part
 * starts, not moving the service.
 */
function partOf(r, ev) {
  const t = toMinutes(ev.start_time);
  const span = spanOf(r);
  if (t == null || !(span.s < t && t < span.e)) return false;
  const mine = servicesNamed(ev.title);
  const its = servicesNamed(r.title);
  return mine.length > 0 && mine.length < its.length && mine.every(w => its.includes(w));
}

/**
 * The rule whose occurrence a dated event is, or null — never one already
 * `used`, never for a run of days, and never a guess between two. In order:
 *
 *   1. a rule that day starting when it does, of the same name or a kin one
 *      ("English Divine Liturgy" and "Liturgy"; relatedName);
 *   2. one whose time it falls in, or that falls in its time, of the same name
 *      or a kin one of the same sort. A poster's "Liturgy 10AM" is the 9:00–
 *      12:00 Matins & Divine Liturgy; until 4 Nov 2026 only the same start
 *      counted, and Croydon Park's 10am Liturgy was taken by name for its
 *      6pm English one instead. A rule or card with no end runs its usual
 *      length (durations.mjs);
 *   3. one starting when it does, of the same sort: a games night is the
 *      youth group's evening, a Vespers never is (sameSort);
 *   4. a programme that moves it: the one rule that day of the same name,
 *      when no other that day is kin to it — never the 6pm "Liturgy" for a
 *      10am one when there is a morning Liturgy too.
 * Two in a step are told apart by the same name, then by which the card
 * starts inside; else none. `exact` asks only the first: a kin rule at its
 * own start.
 */
function occurrenceOf(ev, rules, used = new Set(), { exact = false } = {}) {
  if (!ev.date || ev.end_date) return null;
  if (!ev.start_time) return ev.cancelled && !exact ? calledOff(ev, rules, used) : null;
  const that = (rules || []).filter(r => r.active !== 0 && isValidOccurrence(r, ev.date));
  const same = (r) => sameTitle(r, ev);
  const kin = (r) => same(r) || (sameSort(r, ev) && relatedName(r.title, ev.title));
  const span = spanOf(ev);
  const steps = [
    that.filter(r => r.start_time === ev.start_time && kin(r)),
    ...(exact ? [] : [
      that.filter(r => kin(r) && overlaps(spanOf(r), span)),
      that.filter(r => r.start_time === ev.start_time && sameSort(r, ev)),
    ]),
  ];
  const step = steps.find(list => list.length);
  let hit = null;
  if (step) hit = oneOf(step, ev);
  else if (!exact) {
    const named = that.filter(same);
    if (named.length === 1 && that.filter(kin).length === 1) hit = named[0];
  }
  return hit && !used.has(`${hit.id}:${ev.date}`) ? hit : null;
}

/**
 * The service a card calls off with no time printed: "No Liturgy on Sunday
 * 25 January" names the service and the day, and the timetable has the time.
 * The one rule that day of its name or a kin one of the same sort; of
 * several, the one of the very name; else none — a morning and an evening
 * Liturgy are two, and nobody guesses which is cancelled.
 */
function calledOff(ev, rules, used) {
  const that = (rules || []).filter(r => r.active !== 0 && isValidOccurrence(r, ev.date)
    && !used.has(`${r.id}:${ev.date}`));
  const kin = that.filter(r => sameTitle(r, ev) || (sameSort(r, ev) && relatedName(r.title, ev.title)));
  if (kin.length === 1) return kin[0];
  const named = kin.filter(r => sameTitle(r, ev));
  return named.length === 1 ? named[0] : null;
}

/**
 * The service a break is in: the one line on the timetable of its name or a
 * kin one of the same sort with a date in the break — a nightly compline is
 * seven rules and one line ("Every day 8:50pm"), and a break is off on all of
 * them. Of several lines, the one at its time, if it gives one; then the one
 * of its very name; else none, as calledOff: a morning and an evening Liturgy
 * are two, and nobody guesses which is off.
 *
 * @returns {object|null} the line's first rule
 */
export function breakOf(ev, rules) {
  if (!isLocalDate(ev.date) || !isLocalDate(ev.end_date) || ev.end_date < ev.date) return null;
  const during = (r) => {
    for (let d = ev.date, i = 0; d <= ev.end_date && i < 400; d = nextDay(d), i++) if (isValidOccurrence(r, d)) return true;
    return false;
  };
  const kin = (rules || []).filter(r => r.active !== 0 && (sameTitle(r, ev) || (sameSort(r, ev) && relatedName(r.title, ev.title)))
    && during(r));
  if (!kin.length) return null;
  const ls = lineGroups(kin, ev.date);
  const one = (list) => (list.length === 1 ? list[0] : null);
  const line = one(ls)
    || (isLocalTime(ev.start_time) ? one(ls.filter(l => l.r.start_time === ev.start_time))
      || one(ls.filter(l => overlaps(spanOf(l.r), spanOf(ev)))) : null)
    || one(ls.filter(l => sameTitle(l.r, ev)));
  if (!line) return null;
  return kin.filter(r => line.ids.some(id => String(id) === String(r.id)))
    .sort((a, b) => Number(a.id) - Number(b.id))[0];
}

/** The timetable's lines of these rules (timetable-lines.js), as a parish card shows them on `today`. */
const lineGroups = (rules, today) => timetableLines.linesOf(rules, { today });

/**
 * The rules a timetable shows as one line with this one: the days of a
 * nightly compline, which a break takes off together. The rule alone when it
 * is on no line among these (it is not active).
 */
export function lineOf(rule, rules, today) {
  const l = lineGroups((rules || []).filter(r => r.active !== 0), today)
    .find(x => x.ids.some(id => String(id) === String(rule.id)));
  return l ? (rules || []).filter(r => l.ids.some(id => String(id) === String(r.id))) : [rule];
}

/** 'YYYY-MM-DD' and the day after it. */
const nextDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/** One rule of several for a card: the one of its name, else the one it starts inside; else none. */
function oneOf(list, ev) {
  if (list.length === 1) return list[0];
  const named = list.filter(r => sameTitle(r, ev));
  if (named.length === 1) return named[0];
  const t = toMinutes(ev.start_time);
  const inside = list.filter(r => { const sp = spanOf(r); return sp.s <= t && t < sp.e; });
  return inside.length === 1 ? inside[0] : null;
}

/**
 * An end for each card the poster gives none, from how long such a thing
 * usually runs (durations.mjs: a Liturgy 1½ hours, Matins 1, Vespers 1½, a
 * Bible study 1½, a fair or festival 4). Kevin, 4 Nov 2026: "I do want more
 * ending times inferred in general." A suggestion: never marked "from
 * poster", and said in a note to check. Not for a date of a regular service
 * (`occurrence`), which has its service's end, nor one on file already
 * (`host_event_id`), which has its own; nothing that would run past midnight,
 * and nothing for a name that gives nothing to go by.
 *
 * After afterServices and matchOccurrences: a fair after the Liturgy starts
 * when that ends, then runs its four hours.
 *
 * @param {object} read   normalizeRead()'s answer; changed in place
 */
export function suggestEnds(read) {
  for (const ev of read.events || []) {
    if (!ev.date || !isLocalTime(ev.start_time) || ev.end_time || ev.end_date || ev.occurrence || ev.host_event_id) continue;
    const e = endOf(ev);
    if (!e || !e.usual) continue;
    ev.end_time = e.end;
    ev.suggested = [...(ev.suggested || []), 'end_time'];
    ev.read_notes = [...(ev.read_notes || []), { field: 'end_time',
      text: `No end printed, and ${e.usual.what} usually runs ${lengthText(e.usual.minutes)}: until ${clockText(e.end)}. Check it.` }];
  }
  return read;
}

/**
 * The note that asks what another parish's event replaces here, until a person
 * ticks, unticks or says nothing is (touching `replaces` drops it). The editor
 * asks in words of its own, naming the parish; this marks it unanswered.
 */
export const REPLACES_PROMPT = 'Check replaced services: does this take the place of anything here that day?';

/** "07:30" -> "7:30am", for a note. */
const clockText = (t) => {
  const h = Number(String(t).slice(0, 2));
  return `${h % 12 || 12}:${String(t).slice(3, 5)}${h < 12 ? 'am' : 'pm'}`;
};

/**
 * The parish a venue names, when it is a church on file: "St Nectarios
 * Church, Burwood" is St Nectarios, Burwood. Read as matchParish reads a
 * poster's own parish — the words before the last comma as the name, after
 * it as the place, and the venue itself as the address — so the same three
 * witnesses and the same "nothing on a tie" decide it.
 */
export function venueParish(venue, parishes) {
  const v = String(venue || '').trim();
  if (!v) return null;
  const i = v.lastIndexOf(',');
  const other = i < 0 ? { name: v, place: '' } : { name: v.slice(0, i), place: v.slice(i + 1) };
  return matchParish(other, [v], parishes);
}

/**
 * Events the poster puts at ANOTHER parish's church, as that parish's events
 * with this one taking part (Kevin, 3 Nov 2026).
 *
 * St Andrew, Gladesville's November programme gave "Feast of St Nectarios, at
 * St Nectarios Church, Burwood" on the 9th; read at Gladesville it became
 * Gladesville's event at a place of its own called that, and was moved by
 * hand to Burwood with Gladesville taking part. Now a venue that names a
 * parish on file (venueParish) makes the card that parish's
 * (`host_parish_id`) and drops the venue's words, which named its own church.
 * Then:
 *
 *   * the event already on file there that day (sameEventOnFile in
 *     public/shared/event-checks.js) is `host_event_id`: publishing adds this
 *     parish to it, and makes nothing new;
 *   * else, when their regular service that day is this event, it is ticked
 *     under "replaces", so publishing puts the event there once, not beside it;
 *   * this parish's own service at the time (or of the name) the poster gives
 *     is ticked too: the poster has the parish at the other church instead;
 *   * and every such card asks to have what it replaces here checked — a note
 *     on `replaces` that goes once somebody ticks or unticks anything, or says
 *     nothing is. A parish that closes for another's feast says so in a line
 *     a reader cannot be trusted to turn into the right tick.
 *
 * A venue that is this parish (its own church by name) is left as it is, and
 * so is one at the parish the whole poster is from (placeRead's `parish`):
 * St Elias's youth night, dropped at Punchbowl, is St Elias's own event at
 * its own church, and the answer is to move the draft there — Punchbowl takes
 * no part in it.
 *
 * @param {object} read   normalizeRead()'s answer, after placeRead; changed in place
 * @param {{id, name}} parish  the draft's parish
 * @param {Array} ownRules     its active rules, as readContext gives them
 */
export async function placeHosts(db, read, parish, ownRules = []) {
  // At no parish, nobody takes part in anything: the venue stays as printed
  // until the parish is chosen, and is squared with it then (squareMoved).
  if (parish.id === '_unassigned') return read;
  const at = read.events.filter(ev => ev.location_override);
  if (!at.length && !read.events.some(ev => ev.host_parish_id)) return read;
  const list = (await db.prepare(
    "SELECT id, name, full_name, address, jurisdiction, timezone FROM parishes WHERE id != '_unassigned'").all()).results || [];
  const byId = new Map(list.map(p => [p.id, p]));
  const postersOwn = read.parish && read.parish.parish_id;
  for (const ev of at) {
    const id = venueParish(ev.location_override, list);
    // Its own church by name ("St Nectarios Church, Burwood" on Burwood's
    // poster): at home, as its address is (placeRead).
    if (id && id === parish.id) { ev.location_override = null; continue; }
    if (!id || id === postersOwn) continue;
    ev.host_parish_id = id;
    ev.read_notes = [...(ev.read_notes || []).filter(n => n.field !== 'location_override'),
      { field: 'host_parish_id', text: `Printed as at “${ev.location_override}”.` }];
    ev.location_override = null;
  }
  // Its own, on file here (matchOnFile, before a move), is not one it takes part in.
  const hosted = read.events.filter(ev => ev.host_parish_id && ev.host_parish_id !== parish.id);
  if (!hosted.length) return read;

  const hosts = [...new Set(hosted.map(ev => ev.host_parish_id))];
  const marks = hosts.map(() => '?').join(',');
  const dates = hosted.map(ev => ev.date).filter(Boolean);
  let onFileThere = [], theirRules = [];
  if (dates.length) {
    [onFileThere, theirRules] = await Promise.all([
      eventsAround(db, dates, hosts),
      db.prepare(
        `SELECT id, parish_id, day_of_week, start_time, end_time, title, event_type, active, week_of_month,
                week_parity, effective_from, effective_to FROM schedules
         WHERE parish_id IN (${marks}) AND active = 1`).bind(...hosts).all().then(r => r.results || []),
    ]);
  }

  const usedOwn = new Set();
  for (const ev of hosted) {
    let host = byId.get(ev.host_parish_id);
    const replaces = [];
    const notes = [];
    if (ev.date) {
      // Theirs that day — and any parish's held at their church, whose it is
      // (Where: at another parish): St George Cathedral's retreat at St
      // Michael's Monastery is St George's, not the monastery's (3 Dec 2026).
      const onFile = onFileThere.filter(e => e.date === ev.date
        && (e.parish_id === host.id || e.location_parish_id === host.id));
      // A card already that parish's, squared again at the parish its draft
      // moved to (squareMoved): which of theirs it is was settled at the
      // read, or by the person since ("Not that one"); only this parish's
      // side of it is asked again.
      const hit = ev.settled ? ev.host_event_id : checks.sameEventOnFile(ev, onFile);
      const e = hit == null ? null : onFile.find(x => x.id === Number(hit)) || null;
      // This parish's own, held there: on file here, with nothing to take part in.
      if (e && e.parish_id === parish.id) { onFileAs(ev, e, parish.id); continue; }
      if (hit != null) {
        ev.host_event_id = Number(hit);
        if (e && e.parish_id !== host.id && byId.has(e.parish_id)) host = byId.get(ev.host_parish_id = e.parish_id);
      } else {
        const theirs = occurrenceOf(ev, theirRules.filter(r => r.parish_id === host.id));
        if (theirs) {
          replaces.push(`${theirs.id}:${ev.date}`);
          notes.push(`Ticked: ${host.name}’s regular ${clockText(theirs.start_time)} ${theirs.title} is this.`);
        }
      }
      const mine = occurrenceOf(ev, ownRules, usedOwn);
      if (mine) {
        usedOwn.add(`${mine.id}:${ev.date}`);
        replaces.push(`${mine.id}:${ev.date}`);
        notes.push(`Ticked: ${parish.name}’s own ${clockText(mine.start_time)} ${mine.title}, as the poster has this instead.`);
      }
    }
    if (replaces.length) ev.replaces = replaces;
    if (!notes.length) notes.push(REPLACES_PROMPT);
    ev.read_notes = [...ev.read_notes, ...notes.map(text => ({ field: 'replaces', text }))];
  }
  return read;
}

/**
 * A card that is one of this parish's own one-offs on file (matchOnFile, or
 * placeHosts for one held at another parish's church): whose and which, and
 * what the poster says that the event on file does not. A card the poster
 * gives no time is at the event's: a date called off ("postponed") seldom
 * says when it would have been.
 */
function onFileAs(ev, e, parishId) {
  ev.host_parish_id = parishId;
  ev.host_event_id = Number(e.id);
  const notes = [`Already on file here: ${clockText(e.time)} ${e.title}.`];
  if (!isLocalTime(ev.start_time)) {
    ev.start_time = e.time;
    ev.suggested = [...(ev.suggested || []), 'start_time'];
  } else if (ev.start_time !== e.time) {
    notes.push(`The poster says ${clockText(ev.start_time)}; publishing keeps ${clockText(e.time)}.`);
  }
  ev.read_notes = [...(ev.read_notes || []).filter(n => n.field !== 'host_parish_id'),
    ...notes.map(text => ({ field: 'host_event_id', text }))];
}

/**
 * Which of a parish's OWN one-offs on file a poster's event already is.
 *
 * St Nectarios, Burwood's November poster gives its feast on the 9th, which
 * Burwood already has on file — put up by hand, or published from an earlier
 * read of the same poster. Read again, it would have been a second feast
 * beside the first. A card that IS one on file says so: whose event it is
 * (`host_parish_id`, this parish's own) and which (`host_event_id`), and
 * publishing adds the poster to it, and whatever it is missing, rather than
 * making another (routes/admin.mjs publishOnFile). The same check as an event
 * at another parish's church (placeHosts, event-checks.js sameEventOnFile), so
 * the two cannot disagree about what "the same event" is.
 *
 * After matchOccurrences: a card that is a date of a regular service is that,
 * not a one-off. Not a card already another parish's (placeHosts). One card
 * to an event: two cards are two events, even when they share a saint.
 *
 * @param {object} read    normalizeRead()'s answer; changed in place
 * @param {{id, timezone}} parish  the draft's parish
 */
export async function matchOnFile(db, read, parish) {
  const cards = (read.events || []).filter(ev => ev.date && !ev.occurrence && !ev.host_parish_id);
  if (!cards.length) return read;
  const zone = parish.timezone || 'Australia/Sydney';
  const dates = cards.map(ev => ev.date).sort();
  const day = 86400000;
  const from = new Date(Date.parse(`${dates[0]}T00:00:00Z`) - day).toISOString();
  const to = new Date(Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) + 2 * day).toISOString();
  const rows = (await db.prepare(
    `SELECT id, title, feast, start_utc, event_type FROM events
     WHERE parish_id = ? AND source_adapter != 'schedule' AND start_utc >= ? AND start_utc < ?
       AND status NOT IN ('replaced','rejected','cancelled','hidden')`
  ).bind(parish.id, from, to).all()).results || [];
  if (!rows.length) return read;
  const onFile = rows.map(e => {
    const p = localPartsOf(zone, Date.parse(e.start_utc));
    return { ...e, date: p.date, time: p.time };
  });
  const used = new Set();
  for (const ev of cards) {
    const hit = checks.sameEventOnFile(ev, onFile.filter(e => e.date === ev.date && !used.has(e.id)));
    if (hit == null) continue;
    const e = onFile.find(x => x.id === hit);
    used.add(e.id);
    onFileAs(ev, e, parish.id);
  }
  return read;
}

/** A card that is this parish's own event already on file (matchOnFile). */
export const onFileHere = (card) => !!card.host_event_id && card.host_parish_id === card.parish_id;

// The kinds that are services: only a service is held in a language
// (public/shared/timetable.js isService).
const SERVICE_TYPES = new Set(['liturgy', 'prayer', 'feast', 'vespers', 'matins']);

/**
 * A language for each one-off service the poster gives none for.
 *
 * A one-off service must say its language to be published (event-checks.js),
 * and posters often do not ("Vespers and Liturgy, 6pm"). So the read suggests
 * one from the parish itself: the languages most of its services of the same
 * kind are tagged with, else most of its tagged services, its timetable first
 * and then its past one-offs. Said as a note on the field and never marked
 * "from poster", so the person sees it is a guess and checks it. Not for a date
 * of a regular service (`occurrence`), which has its service's, and nothing
 * for what is not a service: a talk or a social carries no language.
 *
 * @param {object} read   normalizeRead()'s answer, after matchOccurrences; changed in place
 * @param {Array} rules   the parish's active rules, with `languages`
 * @param {Array} past    the parish's past one-off events, with `languages`
 */
export function suggestLanguages(read, rules = [], past = []) {
  const tagged = [...(rules || []), ...(past || [])]
    .filter(r => SERVICE_TYPES.has(r.event_type))
    .map(r => ({ type: r.event_type, langs: langList.names(parseList(r.languages)) }))
    .filter(r => r.langs.length);
  const commonest = (rows) => {
    const n = new Map();
    for (const r of rows) { const k = JSON.stringify(r.langs); n.set(k, (n.get(k) || 0) + 1); }
    let best = null;
    for (const [k, c] of n) if (!best || c > best[1]) best = [k, c];
    return best ? JSON.parse(best[0]) : null;
  };
  for (const ev of read.events || []) {
    if (!SERVICE_TYPES.has(ev.event_type)) { ev.languages = null; continue; }
    // Another parish's: theirs to say, not guessed from here.
    if ((ev.languages && ev.languages.length) || ev.occurrence || ev.host_parish_id) continue;
    const pick = commonest(tagged.filter(r => r.type === ev.event_type)) || commonest(tagged);
    if (!pick) continue;
    ev.languages = pick;
    ev.suggested = [...(ev.suggested || []), 'languages'];
    ev.read_notes = [...(ev.read_notes || []),
      { field: 'languages', text: 'The poster does not say. Suggested from the parish’s other services: check it.' }];
  }
  return read;
}

/**
 * Move a draft to another parish — the poster was dropped at the wrong one.
 *
 * The cards go as they are, less three things that only made sense where they
 * were:
 *   * a venue the read gave that is the NEW parish's own address. St Elias's
 *     address was "somewhere else" from the parish the poster was dropped at;
 *     once the draft is St Elias's, it is just the church. Only while it is
 *     still as read — a venue somebody typed is theirs;
 *   * the new parish in "also appears at": an event is not also at its own;
 *   * the service a card was matched to (`occurrence`): that rule is the old
 *     parish's, so the card is an event of its own again until it is matched
 *     at the new one (draft-read.mjs squareMoved, right after);
 *   * whose event it is (`host_parish_id`), when that is the new parish: it
 *     is the new parish's own event now, not one it takes part in — and,
 *     when it was one on file there, that one on file (matchOnFile). When it
 *     was the OLD parish's own on file, it goes: found there, not here.
 * The read's "whose poster" stays when it named a parish on file — the editor
 * hides it once the draft is there, and shows it again after a wrong pick —
 * and goes when it named none: choosing a parish is the answer to it.
 *
 * @param {object} draft  getDraft()'s answer
 * @param {{id, name, address}} parish  where it goes
 */
export async function moveDraft(db, draft, parish) {
  const stmts = [];
  for (const card of draft.cards) {
    const set = {};
    if (card.also_at.includes(parish.id)) {
      const rest = card.also_at.filter(id => id !== parish.id);
      set.also_at = rest.length ? JSON.stringify(rest) : null;
    }
    if (card.occurrence) set.occurrence = null;
    // Whose event it is. The old parish's own, found on file there: not
    // this parish's, and nothing said it is. The new parish's, not on file:
    // its own new event now. The new parish's, on file: that event, which is
    // now its own on file (publishing fills it in, not a second).
    if (card.host_parish_id === draft.parish_id
        || (card.host_parish_id === parish.id && !card.host_event_id)) {
      set.host_parish_id = null; set.host_event_id = null;
    }
    if (card.read_fields.includes('location_override') && isOwnVenue(card.location_override, parish)) {
      const marks = card.read_fields.filter(f => f !== 'location_override');
      const notes = card.read_notes.filter(n => n.field !== 'location_override');
      set.location_override = null;
      set.read_fields = marks.length ? JSON.stringify(marks) : null;
      set.read_notes = notes.length ? JSON.stringify(notes) : null;
    }
    const cols = Object.keys(set);
    if (cols.length) {
      stmts.push(db.prepare(
        `UPDATE draft_events SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = ${NOW} WHERE id = ?`
      ).bind(...Object.values(set), card.id));
    }
  }
  const hint = draft.read_parish && draft.read_parish.parish_id ? JSON.stringify(draft.read_parish) : null;
  stmts.push(db.prepare(
    `UPDATE drafts SET parish_id = ?, read_parish = ?, updated_at = ${NOW} WHERE id = ?`
  ).bind(parish.id, hint, draft.id));
  await db.batch(stmts);
  return getDraft(db, draft.id);
}

// ── a draft moved by hand, squared with the parish it is at now ──

/** Nothing in it: no value, or an empty list. */
const isBlank = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
const noteOn = (card, f) => card.read_notes.some(n => n.field === f);
/**
 * Is a card's field still the read's to change? Empty, as the poster was read
 * ("from poster"), or a guess nobody has touched (filled, with the note that
 * says so, never marked). A person's edit takes the mark and the note off
 * (updateCard), so what somebody typed is never in either.
 */
const readOwns = (card, f) => isBlank(card[f]) || card.read_fields.includes(f) || noteOn(card, f);
/** Filled by a guess where the draft was (suggestEnds, suggestLanguages) and untouched since. */
const guessed = (card, f) => !isBlank(card[f]) && !card.read_fields.includes(f) && noteOn(card, f);
const sameList = (a, b) => JSON.stringify([...(a || [])].map(String).sort()) === JSON.stringify([...(b || [])].map(String).sort());
const sameValue = (a, b) => (isBlank(a) ? null : a) === (isBlank(b) ? null : b);

/**
 * A moved draft's cards as a read's events, for squaring them with the parish
 * the draft is at now (draft-read.mjs squareMoved): the cards the read
 * filled, as they stand. A card added by hand since, or one in the bin, is
 * left out — nothing read it, so nothing matched it anywhere.
 *
 * Each is what the card says, less
 *   * its venue unless the read gave it: one somebody typed is theirs, and
 *     never makes the card another parish's event;
 *   * a guess made at the old parish — an end, the languages, a start worked
 *     out from what it follows — which is made again here, or not: a date of
 *     a service has its service's;
 * and with what it follows (`follows`, as `after`), so that it is never that
 * service's date. A card already another parish's is `settled`: which event
 * of theirs it is, or none, stays as it is (placeHosts).
 *
 * @param {object} draft  getDraft()'s answer
 * @returns {{read: object, cards: object[]}}  read.events[i] is cards[i]'s
 */
export function cardsAsRead(draft) {
  const cards = draft.cards.filter(c => (c.read_fields.length || c.read_notes.length || c.follows) && c.discard !== 1);
  const events = cards.map(c => {
    const ev = {
      title: c.title, feast: c.feast, date: c.date, end_date: c.end_date,
      start_time: c.start_time, end_time: c.end_time, event_type: c.event_type,
      languages: c.languages.length ? c.languages : null,
      location_override: c.read_fields.includes('location_override') ? c.location_override : null,
      // 1 as read, 2 confirmed. 0 is somebody saying it is on after all: a date like any other.
      cancelled: c.cancelled || null,
      after: c.follows,
      occurrence: c.occurrence,
      host_parish_id: c.host_parish_id, host_event_id: c.host_event_id,
      settled: !!c.host_parish_id,
      // Worked out again at this parish, for a card that is another parish's.
      replaces: [],
      read_notes: [], suggested: [],
    };
    for (const f of ['end_time', 'languages']) if (guessed(c, f)) ev[f] = null;
    if (c.follows && readOwns(c, 'start_time') && noteOn(c, 'start_time')) ev.start_time = null;
    return ev;
  });
  return { read: { events, services: draft.read_services || [], parish: draft.read_parish }, cards };
}

/**
 * What squaring a moved draft's cards found (cardsAsRead, then the read's own
 * steps at the new parish), written onto them as a read is: it fills, and
 * never overwrites what a person typed.
 *
 *   * a link — a date of a service (`occurrence`), whose event it is
 *     (`host_parish_id`, `host_event_id`) — only where the card has none;
 *   * "Check replaced services" on a card that is another parish's event,
 *     asked again here unless somebody has answered it: this parish's own
 *     service that day ticked, the old parish's gone;
 *   * any other field only while the read still owns it (readOwns). A
 *     title and its subtitle go together, since a match can move one into
 *     the other.
 * Each field written takes its notes from this squaring, and loses those of
 * the guess it replaces.
 *
 * @param {object[]} cards   cardsAsRead()'s
 * @param {object} read      its read, squared
 * @param {string} parishId  where the draft is now
 */
export async function writeSquared(db, cards, read, parishId) {
  const stmts = [];
  cards.forEach((card, i) => {
    const ev = read.events[i];
    const set = {};
    let marks = [...card.read_fields];
    let notes = [...card.read_notes];
    const fresh = (f) => (ev.read_notes || []).filter(n => n.field === f);
    const addNotes = (f) => {
      for (const n of fresh(f)) if (!notes.some(m => m.field === f && m.text === n.text)) notes.push(n);
    };
    const write = (f, value, column = value, { drop = false } = {}) => {
      set[f] = isBlank(column) ? null : column;
      // Only ever a field the read owns: marked as a read marks it, unless it is a guess.
      const mark = !(ev.suggested || []).includes(f);
      marks = marks.filter(x => x !== f);
      if (mark && !isBlank(value)) marks.push(f);
      if (drop || fresh(f).length || guessed(card, f)) notes = notes.filter(n => n.field !== f);
      addNotes(f);
    };

    if (!card.occurrence && ev.occurrence) {
      write('occurrence', ev.occurrence);
      addNotes('cancelled');
    }
    const newHost = !card.host_parish_id && ev.host_parish_id;
    if (newHost) {
      write('host_parish_id', ev.host_parish_id);
      write('host_event_id', ev.host_event_id ?? null);
    }
    const host = newHost ? ev.host_parish_id : card.host_parish_id;
    // The venue was the other parish's church: it is said by whose event it
    // is now, or, on file here, by where the event on file is held. One that
    // names this parish stays as moveDraft left it — its address went, and
    // "Parish hall, 86 Kenny St" is a room to find.
    if (newHost && (host !== parishId || ev.host_event_id) && card.location_override && ev.location_override == null) {
      write('location_override', null, null, { drop: true });
    }
    if (host && host !== parishId && (newHost || card.read_fields.includes('replaces') || noteOn(card, 'replaces'))) {
      const v = ev.replaces || [];
      const now = fresh('replaces');
      const was = card.read_notes.filter(n => n.field === 'replaces');
      if (!sameList(v, card.replaces) || JSON.stringify(now) !== JSON.stringify(was)) {
        write('replaces', v, v.length ? JSON.stringify(v.map(String)) : null, { drop: true });
      }
    }
    if ((!sameValue(ev.title, card.title) || !sameValue(ev.feast, card.feast))
        && readOwns(card, 'title') && readOwns(card, 'feast')) {
      if (!sameValue(ev.title, card.title)) write('title', ev.title);
      if (!sameValue(ev.feast, card.feast)) write('feast', ev.feast);
    }
    for (const f of ['event_type', 'start_time', 'end_time']) {
      if (!readOwns(card, f)) continue;
      if (!sameValue(ev[f], card[f])) write(f, ev[f], ev[f], { drop: f === 'start_time' && !!card.follows });
      else addNotes(f);
    }
    if (isBlank(card.languages) || guessed(card, 'languages')) {
      const v = ev.languages || [];
      if (!sameList(v, card.languages)) write('languages', v, v.length ? JSON.stringify(v) : null);
      else addNotes('languages');
    }
    // An event that follows the one service its day has on the poster, said
    // only by having no time (afterServices): kept, as a read keeps it.
    if (ev.after && !card.follows) set.follows = ev.after;

    const marked = JSON.stringify(marks) !== JSON.stringify(card.read_fields);
    const noted = JSON.stringify(notes) !== JSON.stringify(card.read_notes);
    if (!Object.keys(set).length && !marked && !noted) return;
    set.read_fields = marks.length ? JSON.stringify(marks) : null;
    set.read_notes = notes.length ? JSON.stringify(notes) : null;
    const cols = Object.keys(set);
    stmts.push(db.prepare(
      `UPDATE draft_events SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = ${NOW} WHERE id = ?`
    ).bind(...Object.values(set), card.id));
  });
  if (stmts.length) await db.batch(stmts);
}

/** Where reading got to, when it did not finish with a read to merge. */
export const setReadStatus = (db, draftId, status) => db.prepare(
  `UPDATE drafts SET read_status = ?, updated_at = ${NOW} WHERE id = ?`
).bind(status, draftId).run();

/**
 * A WhatsApp forward of several posters as a draft for each (draft-read.mjs
 * readApart, poster-read.mjs keepParts): the draft keeps the first part's pictures and
 * words, and every other part is a draft of its own beside it — at the same
 * parish, from the same sender, unopened — with its pictures and its words.
 * Its pictures are the draft's own, by number: 1 is its poster, then its
 * images in order. A picture the read never saw (one past READ_BYTES) stays
 * with the draft. Nothing is read here; each part is merged into its draft
 * after.
 *
 * St Mary's, Mays Hill's post (19 Nov 2026) was four posters and three of
 * its parts of words: as one draft, every card took the four joined into one
 * picture, and each card's description was offered all of the words.
 *
 * @param {Array<{pictures: number[], text: string|null}>} parts  in order; the first is the draft's
 * @returns {Promise<number[]>} each part's draft, the first this one — [] if it was thrown away while it was read
 */
export async function splitDraft(db, draftId, parts) {
  const d = await db.prepare('SELECT * FROM drafts WHERE id = ?').bind(draftId).first();
  if (!d) return [];
  const all = [...posters.list(d.poster_path), ...parseList(d.images)];
  const seen = new Set(parts.flatMap(p => p.pictures));
  const pathsOf = (p, i) => [
    ...p.pictures.map(n => all[n - 1]),
    ...(i === 0 ? all.filter((x, n) => !seen.has(n + 1)) : []),
  ].filter(Boolean);
  const [first, ...rest] = parts.map((p, i) => ({ ...p, paths: pathsOf(p, i) }));
  // Each poster's pictures are its gallery (public/shared/posters.js).
  await db.prepare(
    `UPDATE drafts SET poster_path = ?, images = NULL, message_text = ?, updated_at = ${NOW} WHERE id = ?`
  ).bind(posters.valueOf(first.paths), first.text, d.id).run();
  const ids = [d.id];
  for (const p of rest) {
    const row = await db.prepare(
      `INSERT INTO drafts (parish_id, created_by, poster_path, read_status, source, message_text, sender_name)
       VALUES (?, ?, ?, 'reading', ?, ?, ?) RETURNING id`
    ).bind(d.parish_id, d.created_by, posters.valueOf(p.paths), d.source, p.text, d.sender_name).first();
    ids.push(row.id);
  }
  return ids;
}

/**
 * A draft from before galleries, opened: a WhatsApp forward's poster and the
 * pictures that waited in `images` (migration 037) for the editor to join
 * them side by side, made the gallery they are now instead (Kevin, 27 Nov
 * 2026, public/shared/posters.js). The read stands: it was of the same
 * pictures. A draft with nothing waiting is returned as it is.
 */
export async function foldPictures(db, draft) {
  if (!draft || !draft.images || !draft.images.length || !draft.poster_path) return draft;
  if (/\.pdf$/i.test(String(draft.poster_path).split('?')[0])) return draft;
  const value = posters.valueOf([...posters.list(draft.poster_path), ...draft.images]);
  await db.prepare(
    `UPDATE drafts SET poster_path = ?, images = NULL WHERE id = ? AND poster_path = ? AND images IS NOT NULL`
  ).bind(value, draft.id, draft.poster_path).run();
  return getDraft(db, draft.id);
}

/**
 * An R2 key for a draft's poster. One path segment, so /posters/:name serves
 * it (routes/assets.mjs), and never derived from an event id, so no single
 * event's poster delete can take it from the others it is shared with.
 */
export function draftPosterKey(parishId, ext) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `posters/${parishId}-${Date.now().toString(36)}-${rand}.${ext}`;
}

/**
 * A card's subtitle as an event's (events.feast, migration 030): the line
 * under the title. Until 030 a one-off had none, and publishing glued it on —
 * "Matins and Divine Liturgy — Holy Protection of the Theotokos". A subtitle
 * the title already says ("Feast of St Nicholas", "St Nicholas") is none.
 */
export function oneOffFeast(card) {
  const title = String(card.title || '').trim();
  const feast = String(card.feast || '').trim();
  if (!feast || titleKey(title).includes(titleKey(feast))) return null;
  return feast.slice(0, 200);
}

/** What a card becomes as a POST /api/admin/events body, less the instants. */
export function publishBody(card, parishId) {
  return {
    parish_id: parishId,
    title: String(card.title || '').trim(),
    feast: oneOffFeast(card),
    event_type: card.event_type || 'other',
    description: card.description || null,
    languages: card.languages && card.languages !== '[]' ? card.languages : null,
    location_override: card.location_override || null,
    location_parish_id: card.location_parish_id || null,
    location_lat: card.location_lat != null ? card.location_lat : null,
    location_lng: card.location_lng != null ? card.location_lng : null,
    additive_parish_ids: parseList(card.also_at).map(String),
    replaced_event_ids: parseList(card.replaces).map(String),
    // The pill, once somebody tapped it; untapped, createOneOff goes by the kind.
    ...(card.parish_scoped != null ? { parish_scoped: !!card.parish_scoped } : {}),
  };
}

/**
 * What an occurrence card writes onto its service, as an applyAdminEdit body
 * (lib/overrides.mjs), less the instants.
 *
 * Only what the card SAYS. An empty field on the card is not "clear it": the
 * occurrence may already carry a note or a poster somebody put there, and a
 * programme that does not mention it has not removed it — the same rule as
 * "a poster read only ever fills empty fields". A field equal to the rule's is
 * written as no patch at all (mergePatch compares).
 */
export function occurrenceBody(card, posterPath) {
  const body = {};
  const has = (v) => v != null && String(v).trim() !== '' && v !== '[]';
  if (has(card.title)) body.title = card.title;
  if (has(card.feast)) body.feast = card.feast;
  if (has(card.description)) body.description = card.description;
  if (has(card.event_type)) body.event_type = card.event_type;
  if (has(card.languages)) body.languages = card.languages;
  // A place, whole (lib/venues.mjs): another parish, or words and a pin.
  if (has(card.location_parish_id) || has(card.location_override) || card.location_lat != null) {
    body.location_parish_id = card.location_parish_id || null;
    body.location_override = card.location_parish_id ? null : (card.location_override || null);
    body.location_lat = card.location_parish_id ? null : card.location_lat ?? null;
    body.location_lng = card.location_parish_id ? null : card.location_lng ?? null;
  }
  // The pill, once tapped; equal to the rule's, it is no patch (mergePatch).
  if (card.parish_scoped != null) body.parish_scoped = !!card.parish_scoped;
  if (posterPath) body.poster_path = posterPath;
  return body;
}
