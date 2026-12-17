// Drafts: adding an event through the editor, with or without a poster.
//
// Through the real Router, like the events tests, because the risks here are
// the ones a unit test cannot see: a route scoped on the body instead of the
// draft's own parish, a read that overwrites what a person typed while it was
// running, a publish that loses the combine the old dialog carried.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Router } from '../lib/router.mjs';
import { registerAdminRoutes } from './admin.mjs';
import { expandWindow } from '../lib/expand.mjs';
import { DRAFTS_DDL, ensureDraftTables, matchOccurrences, pairCards } from '../lib/drafts.mjs';
import { isDataWrite } from '../lib/data-version.mjs';
import { haikuStream, fakeFetch } from '../lib/test-fakes.mjs';
import sse from '../../public/shared/sse.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

class D1 {
  constructor(db) { this.db = db; }
  prepare(sql) { return new S(this.db, sql, []); }
  async batch(stmts) { return this.db.transaction(() => stmts.map(s => s._runSync()))(); }
}
class S {
  constructor(db, sql, a) { this.db = db; this.sql = sql; this.args = a; }
  bind(...a) { return new S(this.db, this.sql, a); }
  _runSync() {
    const st = this.db.prepare(this.sql);
    if (st.reader) return { results: st.all(...this.args) };   // INSERT … RETURNING in a batch
    const r = st.run(...this.args);
    return { meta: { changes: r.changes } };
  }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args) }; }
  async first() { const r = this.db.prepare(this.sql).get(...this.args); return r === undefined ? null : r; }
  async run() { return this._runSync(); }
}

/** R2, enough for a poster: put, get (with its type), delete. */
function bucket() {
  const store = new Map();
  const deleted = [];
  return {
    store, deleted,
    async put(key, body, opts) { store.set(key, { bytes: new Uint8Array(body), opts }); },
    async get(key) {
      const o = store.get(key);
      return o ? { arrayBuffer: async () => o.bytes.buffer, httpMetadata: o.opts.httpMetadata } : null;
    },
    async delete(keys) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) { deleted.push(k); store.delete(k); }
    },
  };
}

function fresh(roleRow, { key = 'test-key', goneMs, pingMs } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agora-dr-')), 'x.db');
  const raw = new Database(file);
  raw.pragma('foreign_keys = ON');
  raw.exec(fs.readFileSync('d1/schema.sql', 'utf8'));
  raw.exec(fs.readFileSync('d1/seed-parishes.sql', 'utf8'));
  if (roleRow) {
    raw.prepare('INSERT INTO admin_roles (email, role, parish_ids) VALUES (?,?,?)')
      .run('dev', roleRow.role, roleRow.parishIds ? JSON.stringify(roleRow.parishIds) : null);
  }
  const router = new Router();
  registerAdminRoutes(router, { ...(goneMs ? { goneMs } : {}), ...(pingMs ? { pingMs } : {}) });
  const b = bucket();
  const env = { DB: new D1(raw), AGORA_DEV_ADMIN: 'true', ASSETS_BUCKET: b };
  if (key) env.ANTHROPIC_API_KEY = key;

  const send = async (method, url, init = {}) => {
    const res = await router.handle(new Request(`https://orthodoxy.au${url}`, { method, ...init }), env, {});
    assert.ok(res, `no route matched ${method} ${url}`);
    return res;
  };
  const call = async (method, url, body) => {
    const res = await send(method, url, body === undefined ? {} : {
      body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    });
    let parsed = null;
    try { parsed = await res.json(); } catch { /* not json */ }
    return { status: res.status, body: parsed };
  };
  /** POST a poster; the SSE answer, parsed into frames. */
  const poster = async (draftId, bytes = jpeg(), type = 'image/jpeg', qs = '') => {
    const res = await send('POST', `/api/admin/drafts/${draftId}/poster${qs}`, {
      body: bytes, headers: { 'Content-Type': type },
    });
    if (!res.headers.get('content-type').startsWith('text/event-stream')) {
      return { status: res.status, body: await res.json(), frames: [] };
    }
    const frames = [];
    const p = sse.createSseParser(e => frames.push({ event: e.event, ...JSON.parse(e.data) }));
    p.push(await res.text());
    p.end();
    return { status: res.status, frames };
  };
  return { raw, env, bucket: b, call, poster, send };
}

const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9]);

/** Run `fn` with a fake global fetch; restore it after. */
async function withFetch(impl, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = real; }
}

/** A seeded parish in Sydney time that has rules, and another. */
function parishes(raw) {
  const rows = raw.prepare(
    `SELECT DISTINCT p.id FROM parishes p JOIN schedules s ON s.parish_id = p.id
     WHERE p.id != '_unassigned' AND p.timezone = 'Australia/Sydney' ORDER BY p.id`).all();
  assert.ok(rows.length >= 2);
  return [rows[0].id, rows[1].id];
}

const TWO = {
  kind: 'several_events',
  events: [
    { title: 'Youth Night', date: '2026-11-14', weekday_printed: 'Saturday', year_printed: false,
      start_time: '19:00', end_time: null, event_type: 'youth', languages: [], venue: null,
      description: 'Bring a plate.', notes: [{ field: 'start_time', text: 'Doors 6:30.' }] },
    { title: 'Talk on prayer', date: '2026-11-21', weekday_printed: 'Saturday', year_printed: false,
      start_time: '18:30', end_time: '20:00', event_type: 'talk', languages: ['Greek'], venue: 'Church hall',
      description: null, notes: [] },
  ],
  notes: [],
};

// ── who may ──

test('no role is refused; a contact drafts at their own parish only', async () => {
  // Somebody else on the list and not 'dev': signed in, with no role.
  const none = fresh();
  none.raw.prepare("INSERT INTO admin_roles (email, role) VALUES ('someone@else', 'owner')").run();
  const [a, b] = parishes(none.raw);
  assert.equal((await none.call('POST', '/api/admin/drafts', { parish_id: a })).status, 403);

  const f = fresh({ role: 'parish', parishIds: [a] });
  assert.equal((await f.call('POST', '/api/admin/drafts', { parish_id: a })).status, 201);
  assert.equal((await f.call('POST', '/api/admin/drafts', { parish_id: b })).status, 403);
});

test('a draft at another parish is out of reach by its id — read, edit, read a poster, publish, discard', async () => {
  const f = fresh({ role: 'owner' });
  const [a, b] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: b, card: { title: 'Theirs' } })).body;
  f.raw.prepare("UPDATE admin_roles SET role = 'parish', parish_ids = ? WHERE email = 'dev'").run(JSON.stringify([a]));

  const cid = d.cards[0].id;
  assert.equal((await f.call('GET', `/api/admin/drafts/${d.id}`)).status, 403);
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${cid}`, { title: 'Mine now' })).status, 403);
  assert.equal((await f.poster(d.id)).status, 403);
  assert.equal((await f.call('POST', `/api/admin/draft-events/${cid}/publish`, {})).status, 403);
  assert.equal((await f.call('DELETE', `/api/admin/drafts/${d.id}`)).status, 403);
  assert.deepEqual((await f.call('GET', '/api/admin/drafts')).body, [], 'and it is not listed');
  assert.equal(f.raw.prepare('SELECT title FROM draft_events WHERE id = ?').get(cid).title, 'Theirs');
});

// ── autosave ──

test('a card saves field by field, in the shapes the form holds', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a, card: { title: 'Feast' } })).body;
  assert.equal(d.cards.length, 1);
  const cid = d.cards[0].id;

  for (const [patch, field] of [[{ date: '2026-02-30' }, 'date'], [{ start_time: '7pm' }, 'start_time'],
    [{ event_type: 'vespers' }, 'event_type'], [{ replaces: ['abc'] }, 'replaces'], [{ also_at: 'x' }, 'also_at']]) {
    const r = await f.call('PATCH', `/api/admin/draft-events/${cid}`, patch);
    assert.equal(r.status, 400, JSON.stringify(patch));
    assert.equal(r.body.field, field);
  }
  const r = await f.call('PATCH', `/api/admin/draft-events/${cid}`, {
    date: '2026-12-19', start_time: '17:00', end_time: '', event_type: 'feast',
    languages: ['English', 'Greek'], also_at: ['x', 'x'], replaces: ['12', '3:2026-12-19'],
  });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.date, r.body.start_time, r.body.end_time, r.body.languages, r.body.also_at, r.body.replaces],
    ['2026-12-19', '17:00', null, ['English', 'Greek'], ['x'], ['12', '3:2026-12-19']]);
  assert.deepEqual((await f.call('GET', '/api/admin/drafts')).body.map(x => x.id), [d.id]);
});

// ── the poster ──

test('only an image, and not a huge one', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  assert.equal((await f.poster(d.id, new Uint8Array([1, 2]), 'text/plain')).status, 415);
  assert.equal((await f.poster(d.id, new Uint8Array(5 * 1024 * 1024 + 1), 'image/png')).status, 413);
  assert.equal(f.bucket.store.size, 0, 'nothing stored for a refused upload');
});

test('with no key the poster is still stored and attached, and the editor is told why nothing was read', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const { frames } = await f.poster(d.id);
  assert.deepEqual(frames.map(x => x.event), ['poster', 'result']);
  const [key] = [...f.bucket.store.keys()];
  assert.match(key, new RegExp(`^posters/${a}-[a-z0-9]+-[a-z0-9]+\\.jpg$`), 'one path segment under posters/');
  assert.equal(frames[0].poster_path, `/${key}`);
  assert.equal(frames[1].configured, false);
  assert.match(frames[1].error, /not set up/);
  assert.equal(frames[1].draft.poster_path, `/${key}`);
  assert.equal(frames[1].draft.cards.length, 1, 'the blank card is still there to type into');
});

test('a read streams into the cards: empty fields filled, the rest appended, a typed title kept', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a, card: { title: 'Our Youth Night' } })).body;
  const fetchImpl = fakeFetch(haikuStream(JSON.stringify(TWO)));
  const { frames } = await withFetch(fetchImpl, () => f.poster(d.id));

  const sent = fetchImpl.calls[0];
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.body.model, 'claude-haiku-5-5');
  assert.match(sent.body.messages[0].content[1].text, /Its regular services:\n- /);

  const kinds = frames.map(x => x.event);
  assert.equal(kinds[0], 'poster');
  assert.equal(kinds[1], 'kind');
  assert.ok(kinds.indexOf('item') > kinds.indexOf('field'));
  assert.equal(kinds[kinds.length - 1], 'result');
  assert.deepEqual(frames.filter(x => x.event === 'item').map(x => x.index), [0, 1]);

  const cards = frames[frames.length - 1].draft.cards;
  assert.equal(cards.length, 2);
  assert.equal(cards[0].title, 'Our Youth Night', 'what the person typed stays');
  assert.deepEqual([cards[0].date, cards[0].start_time, cards[0].event_type], ['2026-11-14', '19:00', 'youth']);
  assert.ok(!cards[0].read_fields.includes('title') && cards[0].read_fields.includes('date'));
  assert.deepEqual(cards[0].read_notes, [{ field: 'start_time', text: 'Doors 6:30.' }]);
  assert.equal(cards[0].printed_weekday, 'Saturday');
  assert.ok(!('year_printed' in cards[0]), 'a year printed or not is never said (Kevin, 18 Dec 2026)');
  // A talk carries no language, whatever the poster says: only a service is held in one.
  assert.deepEqual([cards[1].title, cards[1].location_override, cards[1].languages], ['Talk on prayer', 'Church hall', []]);
  assert.equal(frames[frames.length - 1].draft.read_status, 'read');
  assert.equal(frames[frames.length - 1].draft.read_kind, 'poster');
});

test('an edit that lands while the poster is being read wins over the read', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const cid = d.cards[0].id;
  const body = new TextEncoder().encode(haikuStream(JSON.stringify(TWO)));
  // A stream that, halfway through, waits for the person's PATCH to land.
  const slow = async () => new Response(new ReadableStream({
    async start(c) {
      c.enqueue(body.slice(0, body.length >> 1));
      const r = await f.call('PATCH', `/api/admin/draft-events/${cid}`, { start_time: '18:45' });
      assert.equal(r.status, 200);
      c.enqueue(body.slice(body.length >> 1));
      c.close();
    },
  }), { status: 200 });
  const { frames } = await withFetch(slow, () => f.poster(d.id));
  const card = frames[frames.length - 1].draft.cards[0];
  assert.equal(card.start_time, '18:45');
  assert.equal(card.title, 'Youth Night', 'the fields nobody touched are filled');
  assert.ok(!card.read_fields.includes('start_time'));
});

test('a busy reader says to try again, marks the read failed and leaves the cards alone', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a, card: { title: 'Kept' } })).body;
  const { frames } = await withFetch(fakeFetch('{"type":"error"}', { status: 429 }), () => f.poster(d.id));
  assert.deepEqual(frames.map(x => x.event), ['poster', 'error', 'result']);
  assert.equal(frames[1].retry, true);
  assert.equal(frames[2].draft.read_status, 'failed');
  assert.deepEqual(frames[2].draft.cards.map(c => c.title), ['Kept']);

  // …and reading again uses the poster already stored, with no upload.
  const again = await withFetch(fakeFetch(haikuStream(JSON.stringify(TWO))), () => f.poster(d.id, undefined, '', '?reread=1'));
  assert.equal(again.frames[again.frames.length - 1].draft.read_status, 'read');
  assert.equal(f.bucket.store.size, 1);
});

test('pairCards: the card of the same date (of the same title, then time), else the card in its place, else a new one', () => {
  const ev = (date, title, start_time = null) => ({ date, title, start_time });
  const typed = { id: 1, date: null, title: 'Typed first' };
  // A first read: a card typed before the poster was dropped takes the first event, as always.
  assert.deepEqual(pairCards([ev('2026-12-13', 'Talk'), ev('2026-12-20', 'Talk')], [typed]), [typed, null]);
  // Two on one date: by title, then by time.
  const vespers = { id: 2, date: '2026-12-19', title: 'Vespers', start_time: '18:00' };
  const talk = { id: 3, date: '2026-12-19', title: 'A talk', start_time: '19:30' };
  assert.deepEqual(pairCards([ev('2026-12-19', 'Talk on the feast', '19:30'), ev('2026-12-19', 'vespers ')], [vespers, talk]), [talk, vespers]);
  // A card of another date is still the one in its place when no event has its date.
  const other = { id: 4, date: '2027-11-28', title: 'Misread year' };
  assert.deepEqual(pairCards([ev('2026-11-28', 'Talk'), ev('2026-12-13', 'Talk')], [other]), [other, null]);
  // …but never taken from the event that has its date.
  const first = { id: 5, date: '2026-12-20', title: 'Talk' };
  assert.deepEqual(pairCards([ev('2026-12-13', 'Talk'), ev('2026-12-20', 'Talk')], [first]), [null, first]);
});

test('read again, each event goes onto the card of its date: a card thrown away comes back, none is made twice', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const THREE = { ...TWO, events: [TWO.events[0], { ...TWO.events[1], description: 'On the Jesus Prayer.' },
    { ...TWO.events[1], title: 'Supper', date: '2026-11-28', start_time: '19:00', description: 'Bring a plate.' }] };
  await withFetch(fakeFetch(haikuStream(JSON.stringify(THREE))), () => f.poster(d.id));
  let cards = (await f.call('GET', `/api/admin/drafts/${d.id}`)).body.cards;
  assert.deepEqual(cards.map(c => c.date), ['2026-11-14', '2026-11-21', '2026-11-28']);
  // The 21st thrown away, and the 28th's time and description changed by hand.
  await f.call('DELETE', `/api/admin/draft-events/${cards[1].id}`);
  await f.call('PATCH', `/api/admin/draft-events/${cards[2].id}`, { start_time: '19:15', description: '' });

  await withFetch(fakeFetch(haikuStream(JSON.stringify(THREE))), () => f.poster(d.id, undefined, '', '?reread=1'));
  cards = (await f.call('GET', `/api/admin/drafts/${d.id}`)).body.cards;
  assert.deepEqual(cards.map(c => [c.date, c.title, c.start_time]), [
    ['2026-11-14', 'Youth Night', '19:00'],
    ['2026-11-28', 'Supper', '19:15'],
    ['2026-11-21', 'Talk on prayer', '18:30'],
  ], 'by date: the 28th keeps its time, the 21st is a card again, after them');
  assert.equal(cards[1].description, 'Bring a plate.', 'its own words again: by place, the 21st’s would have filled it');
});

// Cabramatta's two-page timetable (28 Nov 2026): out of room after 56
// seconds, and nothing kept. Now what it finished is the cards, and the rest
// is read on from where it stopped.
const SUNDAYS = ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27'].map((date, i) => ({
  title: i === 3 ? 'Sunday School picnic' : 'Divine Liturgy', date, weekday_printed: 'Sunday', year_printed: true,
  start_time: i === 3 ? '12:00' : '09:00', end_time: null, event_type: i === 3 ? 'social' : 'liturgy', languages: [], venue: null,
  description: null, notes: [] }));
const asFar = (events) => `{"kind":"poster","written_in":"English","other_parish":null,"events":[${events.map(e => JSON.stringify(e)).join(',')},{"title":"Divine Litur`;

test('a read out of room keeps the cards it finished, and the rest is read on from where it stopped', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const first = await withFetch(fakeFetch(haikuStream(asFar(SUNDAYS.slice(0, 2)), { stop: 'max_tokens' })), () => f.poster(d.id));
  const done = first.frames[first.frames.length - 1].draft;
  assert.equal(done.read_status, 'read');
  assert.deepEqual(done.cards.map(c => c.date), ['2026-12-06', '2026-12-13']);
  assert.deepEqual(done.read_cut, { after: '2026-12-13', count: 2, title: 'Divine Liturgy', why: 'max_tokens',
    had: [{ date: '2026-12-06', start_time: '09:00', title: 'Divine Liturgy' }, { date: '2026-12-13', start_time: '09:00', title: 'Divine Liturgy' }] });
  assert.deepEqual(done.read_notes, ['Read up to 13 December, when there was more on the poster than one read takes: the rest is still to read.']);

  // Reading on: told where it stopped, and the 13th's Liturgy said again is dropped.
  const rest = fakeFetch(haikuStream(JSON.stringify({ ...TWO, kind: 'poster', events: SUNDAYS.slice(1) })));
  const more = await withFetch(rest, () => f.poster(d.id, undefined, '', '?reread=1&more=1'));
  assert.match(rest.calls[0].body.messages[0].content.at(-1).text,
    /goes on from one that stopped part-way, after “Divine Liturgy” on 13 December\. The events it read are on the draft already:\n- Sunday 6 December 2026 09:00: Divine Liturgy\n- Sunday 13 December 2026 09:00: Divine Liturgy\n/);
  assert.equal(more.frames[0].event, 'poster');
  // Its fields reach the cards after the two there are.
  assert.deepEqual([...new Set(more.frames.filter(x => x.event === 'item').map(x => x.index))], [2, 3, 4],
    'as the reader wrote them, the one said again among them');
  const after = more.frames[more.frames.length - 1].draft;
  assert.deepEqual(after.cards.map(c => [c.date, c.title]), [
    ['2026-12-06', 'Divine Liturgy'], ['2026-12-13', 'Divine Liturgy'], ['2026-12-20', 'Divine Liturgy'], ['2026-12-27', 'Sunday School picnic'],
  ]);
  assert.equal(after.read_cut, null, 'read to the end');
  assert.deepEqual(after.read_notes, []);
  assert.equal(after.read_status, 'read');

  // Nothing more to read: refused, and nothing asked of the reader.
  const none = fakeFetch(haikuStream('{}'));
  const again = await withFetch(none, () => f.poster(d.id, undefined, '', '?reread=1&more=1'));
  assert.equal(again.status, 400);
  assert.match(again.body.error, /nothing more to read/);
  assert.equal(none.calls.length, 0);
});

test('reading on that fails keeps the read before it, and where it stopped', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  await withFetch(fakeFetch(haikuStream(asFar(SUNDAYS.slice(0, 2)), { stop: 'max_tokens' })), () => f.poster(d.id));
  const { frames } = await withFetch(fakeFetch('{"type":"error"}', { status: 429 }), () => f.poster(d.id, undefined, '', '?reread=1&more=1'));
  assert.deepEqual(frames.map(x => x.event), ['poster', 'error', 'result']);
  const kept = frames[2].draft;
  assert.equal(kept.read_status, 'read');
  assert.equal(kept.cards.length, 2);
  assert.equal(kept.read_cut.after, '2026-12-13');
});

// The editor gone while the reader is still thinking (Kevin's "connection
// was lost", 28 Nov 2026): noticed by the stream's keep-alive, stopped, and
// handed to the queue, which reads it whole (lib/read-queue.mjs).
test('a read whose editor has gone goes to the queue, marked reading', async () => {
  const f = fresh({ role: 'editor' }, { goneMs: 20, pingMs: 10 });
  const jobs = [];
  f.env.READS = { send: async (job) => { jobs.push(job); } };
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const enc = new TextEncoder();
  let asked = 0;
  // Thinking, with nothing written, until it is stopped.
  const thinking = async (url, init) => {
    asked++;
    return new Response(new ReadableStream({
      start(ctrl) {
        ctrl.enqueue(enc.encode('event: message_start\ndata: {"type":"message_start","message":{"model":"claude-haiku-5-5","usage":{"input_tokens":10}}}\n\n'));
        init.signal.addEventListener('abort', () => ctrl.error(new DOMException('stopped', 'AbortError')));
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const real = globalThis.fetch;
  globalThis.fetch = thinking;
  try {
    const res = await f.send('POST', `/api/admin/drafts/${d.id}/poster`, { body: jpeg(), headers: { 'Content-Type': 'image/jpeg' } });
    await res.body.cancel();   // the editor closed
    for (let i = 0; i < 200 && !jobs.length; i++) await new Promise(r => setTimeout(r, 10));
  } finally { globalThis.fetch = real; }
  assert.equal(asked, 1);
  assert.deepEqual(jobs, [{ type: 'draft', id: d.id }]);
  assert.equal(f.raw.prepare('SELECT read_status FROM drafts WHERE id = ?').get(d.id).read_status, 'reading');
});

test('without a queue, a read whose editor has gone stops and says it failed, as before', async () => {
  const f = fresh({ role: 'editor' }, { goneMs: 20, pingMs: 10 });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => new Response(new ReadableStream({
    start(ctrl) { init.signal.addEventListener('abort', () => ctrl.error(new DOMException('stopped', 'AbortError'))); },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  try {
    const res = await f.send('POST', `/api/admin/drafts/${d.id}/poster`, { body: jpeg(), headers: { 'Content-Type': 'image/jpeg' } });
    await res.body.cancel();
    for (let i = 0; i < 200; i++) {
      if (f.raw.prepare('SELECT read_status FROM drafts WHERE id = ?').get(d.id).read_status === 'failed') break;
      await new Promise(r => setTimeout(r, 10));
    }
  } finally { globalThis.fetch = real; }
  assert.equal(f.raw.prepare('SELECT read_status FROM drafts WHERE id = ?').get(d.id).read_status, 'failed');
});

// ── publishing ──

test('publishing turns local wall-clock into instants, puts the poster on, and spends the card', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  await f.poster(d.id);
  const [key] = [...f.bucket.store.keys()];
  const second = (await f.call('POST', `/api/admin/drafts/${d.id}/events`, { title: 'Vigil' })).body;
  // Sydney's clocks go forward at 02:00 on 4 Oct 2026: 01:30 is +10, 03:30 is +11.
  await f.call('PATCH', `/api/admin/draft-events/${d.cards[0].id}`,
    { title: 'Early', date: '2026-10-04', start_time: '01:30', end_time: '03:30', event_type: 'prayer', languages: ['English'] });
  await f.call('PATCH', `/api/admin/draft-events/${second.id}`,
    { date: '2026-11-14', start_time: '23:00', end_time: '02:00' });

  const one = await f.call('POST', `/api/admin/draft-events/${d.cards[0].id}/publish`, {});
  assert.equal(one.status, 201);
  assert.equal(one.body.remaining, 1);
  const e1 = one.body.event;
  assert.deepEqual([e1.start_utc, e1.end_utc, e1.event_type, e1.source_adapter, e1.poster_path],
    ['2026-10-03T15:30:00.000Z', '2026-10-03T16:30:00.000Z', 'prayer', 'manual', `/${key}`]);

  const two = await f.call('POST', `/api/admin/draft-events/${second.id}/publish`, {});
  assert.equal(two.status, 201);
  assert.equal(two.body.event.end_utc, '2026-11-14T15:00:00.000Z', 'an end before the start is the next morning');
  assert.equal(two.body.event.event_type, 'other', 'no kind chosen reads as Other, as the create always did');
  assert.equal(two.body.remaining, 0);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM drafts').get().n, 0, 'the last card takes the draft');
  assert.ok(f.bucket.store.has(key), 'the poster stays — the events show it');
  assert.deepEqual(f.bucket.deleted, []);
});

test('the card\'s Public / Parish only pill is kept and published; untapped, the kind decides', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  assert.equal(d.cards[0].parish_scoped, null, 'nobody has tapped it');
  const card = async (fields) => (await f.call('POST', `/api/admin/drafts/${d.id}/events`, {
    title: 'Card', date: '2026-11-14', start_time: '19:00', ...fields })).body;
  const scopedOf = async (c) => {
    const r = await f.call('POST', `/api/admin/draft-events/${c.id}/publish`, {});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return f.raw.prepare('SELECT parish_scoped FROM events WHERE id = ?').get(r.body.event.id).parish_scoped;
  };
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${d.cards[0].id}`, { parish_scoped: 'yes' })).status, 400);
  const tapped = await f.call('PATCH', `/api/admin/draft-events/${d.cards[0].id}`, { parish_scoped: true });
  assert.equal(tapped.body.parish_scoped, 1);
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${d.cards[0].id}`, { parish_scoped: null })).body.parish_scoped, null);
  assert.equal(await scopedOf(await card({ event_type: 'other' })), 1, 'an untapped Other is Parish only, as ever');
  assert.equal(await scopedOf(await card({ event_type: 'talk' })), 0, 'an untapped talk is public');
  assert.equal(await scopedOf(await card({ event_type: 'other', parish_scoped: false })), 0, 'tapped to Public');
  assert.equal(await scopedOf(await card({ event_type: 'youth', parish_scoped: true })), 1, 'tapped to Parish only');
});

test('a card over several days publishes its end on the last day, and never matches one Sunday', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const r = await f.call('PATCH', `/api/admin/draft-events/${d.cards[0].id}`,
    { title: 'Parish festival', date: '2026-11-13', end_date: '2026-11-15', start_time: '18:00', end_time: '16:00' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.end_date, '2026-11-15');
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${d.cards[0].id}`, { end_date: 'Sunday' })).status, 400);
  const pub = await f.call('POST', `/api/admin/draft-events/${d.cards[0].id}/publish`, {});
  assert.equal(pub.status, 201, JSON.stringify(pub.body));
  assert.deepEqual([pub.body.event.start_utc, pub.body.event.end_utc],
    ['2026-11-13T07:00:00.000Z', '2026-11-15T05:00:00.000Z']);
  const read = matchOccurrences({ events: [{ title: 'Divine Liturgy', date: '2026-11-15', end_date: '2026-11-16', start_time: '09:00' }] },
    [{ id: 1, title: 'Divine Liturgy', day_of_week: 0, start_time: '09:00', active: 1 }]);
  assert.equal(read.events[0].occurrence, null, 'a run of days is an event of its own');
});

test('a card that is not ready to publish says what is missing and stays a draft', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a, card: { title: 'No time yet' } })).body;
  await f.call('PATCH', `/api/admin/draft-events/${d.cards[0].id}`, { date: '2026-11-14' });
  const r = await f.call('POST', `/api/admin/draft-events/${d.cards[0].id}/publish`, {});
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Needs a start time/);
  assert.deepEqual(r.body.checks.map(c => c.field), ['start_time']);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM draft_events').get().n, 1);
});

test('the combine travels with the card, and an out-of-reach part becomes an ask', async () => {
  const f = fresh({ role: 'owner' });
  const [a, b] = parishes(f.raw);
  const occ = (await expandWindow(f.env.DB, '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'))
    .find(e => e.parish_id === b);
  assert.ok(occ, 'parish b has a service in November');
  const date = occ.id.split(':')[1];

  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a, card: {
    title: 'Deanery Liturgy', date, start_time: '09:30', also_at: [b], replaces: [occ.id],
  } })).body;
  const r = await f.call('POST', `/api/admin/draft-events/${d.cards[0].id}/publish`, {});
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.event.additional_parishes, [b]);
  const [sid] = occ.id.split(':');
  const ov = f.raw.prepare('SELECT kind, combined_into_event_id FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?')
    .get(Number(sid), date);
  assert.deepEqual(ov, { kind: 'combined', combined_into_event_id: r.body.event.id });

  // A parish contact asking for the same thing: refused without `propose`…
  f.raw.prepare("UPDATE admin_roles SET role = 'parish', parish_ids = ? WHERE email = 'dev'").run(JSON.stringify([a]));
  const d2 = (await f.call('POST', '/api/admin/drafts', { parish_id: a, card: {
    title: 'Pan-Orthodox Vespers', date, start_time: '17:00', also_at: [b], ask_reason: 'Sunday of Orthodoxy',
  } })).body;
  const no = await f.call('POST', `/api/admin/draft-events/${d2.cards[0].id}/publish`, {});
  assert.equal(no.status, 403);
  assert.equal(no.body.proposable, true);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM draft_events WHERE id = ?').get(d2.cards[0].id).n, 1, 'still a draft');
  // …and with it, their half is published and the rest is an ask carrying the card's reason.
  const yes = await f.call('POST', `/api/admin/draft-events/${d2.cards[0].id}/publish`, { propose: true });
  assert.equal(yes.status, 201);
  assert.ok(yes.body.proposal_id);
  const ask = f.raw.prepare('SELECT capability, reason FROM admin_proposals WHERE id = ?').get(yes.body.proposal_id);
  assert.deepEqual(ask, { capability: 'event.combine', reason: 'Sunday of Orthodoxy' });
});

// ── discarding ──

test('discarding deletes the draft and its poster — unless an event published from it shows it', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  await f.poster(d.id);
  const [key] = [...f.bucket.store.keys()];
  assert.equal((await f.call('DELETE', `/api/admin/drafts/${d.id}`)).status, 200);
  assert.deepEqual(f.bucket.deleted, [key]);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM draft_events').get().n, 0, 'the cards go with it');

  const g = fresh({ role: 'editor' }, { key: null });
  const d2 = (await g.call('POST', '/api/admin/drafts', { parish_id: a, card: { title: 'One', date: '2026-11-14', start_time: '10:00' } })).body;
  await g.poster(d2.id);
  const [key2] = [...g.bucket.store.keys()];
  await g.call('POST', `/api/admin/drafts/${d2.id}/events`, { title: 'Two' });
  assert.equal((await g.call('POST', `/api/admin/draft-events/${d2.cards[0].id}/publish`, {})).status, 201);
  assert.equal((await g.call('DELETE', `/api/admin/drafts/${d2.id}`)).status, 200);
  assert.deepEqual(g.bucket.deleted, [], 'the published event still shows the poster');
});

// ── a poster of several pictures: a gallery ──

/** A draft as a forward of three pictures left it before galleries: the first its poster, the rest waiting. */
function forwarded(f, parishId) {
  const put = (k) => f.bucket.store.set(k, { bytes: jpeg(), opts: { httpMetadata: { contentType: 'image/jpeg' } } });
  ['posters/p1.jpg', 'posters/p2.jpg', 'posters/p3.jpg'].forEach(put);
  const { id } = f.raw.prepare(
    `INSERT INTO drafts (parish_id, created_by, poster_path, images, source, message_text, sender_name, read_status, read_kind)
     VALUES (?, 'dev', '/posters/p1.jpg', '["/posters/p2.jpg","/posters/p3.jpg"]', 'whatsapp', 'ORC - Cronulla Beach', 'Kevin', 'read', 'poster')
     RETURNING id`).get(parishId);
  f.raw.prepare("INSERT INTO draft_events (draft_id, position, title) VALUES (?, 0, 'Run club')").run(id);
  return id;
}

const GALLERY = '["/posters/p1.jpg","/posters/p2.jpg","/posters/p3.jpg"]';

/** Several pictures at once, as the editor sends them: a form, one `picture` each. */
function pictures(n, type = 'image/jpeg') {
  const form = new FormData();
  for (let i = 0; i < n; i++) form.append('picture', new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, i, i])], { type }), `p${i}.jpg`);
  return form;
}

test('a forward from before galleries opens as one: its pictures each its own, in order, the read standing', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const id = forwarded(f, a);
  const got = (await f.call('GET', `/api/admin/drafts/${id}`)).body;
  assert.equal(got.poster_path, GALLERY);
  assert.deepEqual(got.images, []);
  assert.equal(got.read_status, 'read', 'read already, together: not read again');
  assert.equal(got.sender_name, 'Kevin');
  assert.equal(got.cards.length, 1, 'the cards stay');
  assert.deepEqual(f.bucket.deleted, [], 'every picture is still shown');
  assert.equal(f.raw.prepare('SELECT images FROM drafts WHERE id = ?').get(id).images, null);
  // Nothing is joined any more: there is nothing to put in their place.
  const join = await f.send('PUT', `/api/admin/drafts/${id}/poster?from=${encodeURIComponent('/posters/p1.jpg')}`,
    { body: jpeg(), headers: { 'Content-Type': 'image/jpeg' } });
  assert.equal(join.status, 409);
  assert.equal(f.bucket.store.size, 3);
});

test('several pictures chosen at once are a gallery, read together as one announcement', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const calls = [];
  const res = await withFetch(async (url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(haikuStream(JSON.stringify(TWO)), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }, async () => {
    const r = await f.send('POST', `/api/admin/drafts/${d.id}/poster`, { body: pictures(3) });
    return { status: r.status, text: await r.text() };
  });
  assert.equal(res.status, 200);
  const keys = [...f.bucket.store.keys()];
  assert.equal(keys.length, 3, 'each picture stored as itself');
  const now = (await f.call('GET', `/api/admin/drafts/${d.id}`)).body;
  assert.deepEqual(JSON.parse(now.poster_path), keys.map(k => `/${k}`), 'in the order chosen');
  assert.equal(now.cards.length, 2);
  assert.deepEqual(calls[0].messages[0].content.map(c => c.type), ['image', 'image', 'image', 'text']);
  assert.match(calls[0].messages[0].content[3].text, /There are 3 images, sent together as one announcement/);

  // Read again: every picture, together.
  const again = [];
  await withFetch(async (url, init) => {
    again.push(JSON.parse(init.body));
    return new Response(haikuStream(JSON.stringify(TWO)), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }, () => f.poster(d.id, null, 'image/jpeg', '?reread=1'));
  assert.deepEqual(again[0].messages[0].content.map(c => c.type), ['image', 'image', 'image', 'text']);

  // A gallery is a picture of each: a PDF, or eleven, is refused.
  const pdfs = new FormData();
  pdfs.append('picture', new Blob([pdfBytes()], { type: 'application/pdf' }), 'a.pdf');
  assert.equal((await f.send('POST', `/api/admin/drafts/${d.id}/poster`, { body: pdfs })).status, 415);
  assert.equal((await f.send('POST', `/api/admin/drafts/${d.id}/poster`, { body: pictures(11) })).status, 400);
  assert.equal(f.bucket.store.size, 3, 'nothing stored for a refusal');
});

test('a gallery is published whole, and its pictures stay while anything shows them', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const id = forwarded(f, a);
  const d = (await f.call('GET', `/api/admin/drafts/${id}`)).body;
  await f.call('POST', `/api/admin/drafts/${id}/events`, { title: 'Two' });
  const cards = (await f.call('GET', `/api/admin/drafts/${id}`)).body.cards;
  for (const c of cards) {
    await f.call('PATCH', `/api/admin/draft-events/${c.id}`,
      { title: c.title || 'Run club', date: '2026-12-05', start_time: '06:30', end_time: '08:00', event_type: 'social' });
  }
  const one = await f.call('POST', `/api/admin/draft-events/${cards[0].id}/publish`, {});
  assert.equal(one.status, 201);
  assert.equal(one.body.event.poster_path, d.poster_path, 'every picture, in order');
  // The other card thrown away with its draft: the event still shows all three.
  assert.equal((await f.call('DELETE', `/api/admin/drafts/${id}`)).status, 200);
  assert.deepEqual(f.bucket.deleted, []);
  // Taken off the event, nothing shows them: they go.
  assert.equal((await f.call('DELETE', `/api/admin/events/${one.body.event.id}/poster`)).status, 200);
  for (const k of ['posters/p1.jpg', 'posters/p2.jpg', 'posters/p3.jpg']) assert.ok(f.bucket.deleted.includes(k), k);
});

test('a forward’s waiting pictures go with the draft, or with the poster replaced or taken off', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  assert.equal((await f.call('DELETE', `/api/admin/drafts/${forwarded(f, a)}`)).status, 200);
  assert.deepEqual(f.bucket.deleted.sort(), ['posters/p1.jpg', 'posters/p2.jpg', 'posters/p3.jpg']);

  const g = fresh({ role: 'editor' }, { key: null });
  const off = (await g.call('DELETE', `/api/admin/drafts/${forwarded(g, a)}/poster`)).body;
  assert.equal(off.poster_path, null);
  assert.deepEqual(off.images, []);
  assert.deepEqual(g.bucket.deleted.sort(), ['posters/p1.jpg', 'posters/p2.jpg', 'posters/p3.jpg']);

  const h = fresh({ role: 'editor' }, { key: null });
  const id = forwarded(h, a);
  await h.poster(id);
  const d = (await h.call('GET', `/api/admin/drafts/${id}`)).body;
  assert.deepEqual(d.images, []);
  assert.deepEqual(h.bucket.deleted.sort(), ['posters/p1.jpg', 'posters/p2.jpg', 'posters/p3.jpg']);
});

test('reading a forward again before its pictures are joined reads them all', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const id = forwarded(f, a);
  const calls = [];
  await withFetch(async (url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(haikuStream(JSON.stringify(TWO)), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }, () => f.poster(id, null, 'image/jpeg', '?reread=1'));
  assert.deepEqual(calls[0].messages[0].content.map(c => c.type), ['image', 'image', 'image', 'text']);
  assert.match(calls[0].messages[0].content[3].text, /There are 3 images, sent together/);
});

// ── a PDF ──

const PDF_TEXT = '%PDF-1.4\n% a programme\n';
const pdfBytes = () => new TextEncoder().encode(PDF_TEXT);

/** The reader, answering `doc` to every read; the requests it got. */
async function reading(doc, fn) {
  const calls = [];
  const out = await withFetch(async (url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(haikuStream(JSON.stringify(doc)), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }, fn);
  return { calls, out };
}

test('a PDF is a poster too: kept as the PDF, and read as one, every page — again too', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  const { calls, out } = await reading(TWO, () => f.poster(d.id, pdfBytes(), 'application/pdf'));
  const [key] = [...f.bucket.store.keys()];
  assert.match(key, new RegExp(`^posters/${a}-[a-z0-9]+-[a-z0-9]+\\.pdf$`));
  assert.equal(f.bucket.store.get(key).opts.httpMetadata.contentType, 'application/pdf');
  assert.equal(out.frames[0].poster_path, `/${key}`);
  const [doc, words] = calls[0].messages[0].content;
  assert.equal(doc.type, 'document');
  assert.deepEqual([doc.source.type, doc.source.media_type], ['base64', 'application/pdf']);
  assert.equal(Buffer.from(doc.source.data, 'base64').toString(), PDF_TEXT);
  assert.match(words.text, /The image is a PDF, of one page or several/);
  assert.deepEqual(out.frames.at(-1).draft.cards.map(c => c.title), ['Youth Night', 'Talk on prayer']);

  // Read again, it is read as the PDF still.
  const again = await reading(TWO, () => f.poster(d.id, null, 'image/jpeg', '?reread=1'));
  assert.equal(again.calls[0].messages[0].content[0].type, 'document');

  assert.equal((await f.poster(d.id, new Uint8Array(15 * 1024 * 1024 + 1), 'application/pdf')).status, 413);
  assert.equal(f.bucket.store.size, 1, 'nothing stored for the refused one');
});

test('the editor makes a PDF’s pages pictures: a gallery takes the PDF’s place, and the read stands', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  await reading(TWO, () => f.poster(d.id, pdfBytes(), 'application/pdf'));
  const pdf = (await f.call('GET', `/api/admin/drafts/${d.id}`)).body.poster_path;
  const res = await f.send('PUT', `/api/admin/drafts/${d.id}/poster?from=${encodeURIComponent(pdf)}`, { body: pictures(3) });
  assert.equal(res.status, 200);
  const now = await res.json();
  const pages = JSON.parse(now.poster_path);
  assert.equal(pages.length, 3, 'a picture a page');
  assert.ok(pages.every(p => /^\/posters\/.+\.jpg$/.test(p) && f.bucket.store.has(p.slice(1))));
  assert.equal(now.read_status, 'read', 'read already, as the PDF: not read again');
  assert.deepEqual(f.bucket.deleted, [pdf.slice(1)]);
  // Made already (another tab): these are thrown away, nothing left behind.
  const again = await f.send('PUT', `/api/admin/drafts/${d.id}/poster?from=${encodeURIComponent(pdf)}`, { body: pictures(3) });
  assert.equal(again.status, 409);
  assert.equal(f.bucket.store.size, 3);
});

test('the editor makes a PDF’s picture: it takes the PDF’s place, and the read stands', async () => {
  const f = fresh({ role: 'editor' });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  await reading(TWO, () => f.poster(d.id, pdfBytes(), 'application/pdf'));
  const pdf = (await f.call('GET', `/api/admin/drafts/${d.id}`)).body.poster_path;
  assert.match(pdf, /\.pdf$/);
  const put = (from, bytes = jpeg(), type = 'image/jpeg') => f.send('PUT',
    `/api/admin/drafts/${d.id}/poster?from=${encodeURIComponent(from)}`, { body: bytes, headers: { 'Content-Type': type } });

  assert.equal((await put(pdf, pdfBytes(), 'application/pdf')).status, 415, 'what takes its place is a picture');
  const res = await put(pdf);
  assert.equal(res.status, 200);
  const now = await res.json();
  assert.match(now.poster_path, /^\/posters\/.+\.jpg$/);
  assert.equal(now.read_status, 'read', 'read already, as the PDF: not read again');
  assert.equal(now.cards.length, 2);
  assert.deepEqual(f.bucket.deleted, [pdf.slice(1)]);
  // Made already (another tab), and a picture poster is not replaced this way.
  assert.equal((await put(pdf)).status, 409);
  assert.equal((await put(now.poster_path)).status, 409);
  assert.equal(f.bucket.store.size, 1);
});

test('a PDF still on its draft is never an event’s or a rule’s poster, and goes with the draft', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a })).body;
  await f.poster(d.id, pdfBytes(), 'application/pdf');
  const [key] = [...f.bucket.store.keys()];
  await f.call('PATCH', `/api/admin/draft-events/${d.cards[0].id}`,
    { title: 'Fair', date: '2026-12-05', start_time: '10:00', end_time: '14:00', event_type: 'social' });
  const one = await f.call('POST', `/api/admin/draft-events/${d.cards[0].id}/publish`, {});
  assert.equal(one.status, 201);
  assert.equal(one.body.event.poster_path, null);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM drafts').get().n, 0);
  assert.deepEqual(f.bucket.deleted, [key], 'the PDF goes with its draft');

  const rule = f.raw.prepare('SELECT id FROM schedules WHERE parish_id = ? LIMIT 1').get(a);
  const patch = await f.call('PATCH', `/api/admin/schedules/${rule.id}`, { poster_path: `/${key}` });
  assert.equal(patch.status, 400);
});

// ── plumbing ──

test('draft writes leave the public data version alone; publishing moves it', () => {
  const ok = new Response('{}', { status: 200 });
  const w = (method, p) => isDataWrite(new Request(`https://orthodoxy.au${p}`, { method }), ok);
  assert.equal(w('POST', '/api/admin/drafts'), false);
  assert.equal(w('PATCH', '/api/admin/draft-events/4'), false);
  assert.equal(w('POST', '/api/admin/drafts/3/poster'), false);
  assert.equal(w('PATCH', '/api/admin/drafts/3'), false, 'moving a draft is still a draft');
  assert.equal(w('DELETE', '/api/admin/drafts/3'), false);
  assert.equal(w('PUT', '/api/admin/drafts/3/poster'), false, 'a PDF’s pages made pictures is still a draft');
  assert.equal(w('POST', '/api/admin/draft-events/4/publish'), true);
  assert.equal(w('POST', '/api/admin/events'), true);
  assert.equal(w('POST', '/api/admin/draftsman'), true, 'only the draft routes themselves');
});

test('the first-use DDL builds the same tables as the baseline', () => {
  const base = new Database(':memory:');
  base.exec(fs.readFileSync('d1/schema.sql', 'utf8'));
  const lazy = new Database(':memory:');
  lazy.exec('CREATE TABLE parishes (id TEXT PRIMARY KEY)');
  for (const sql of DRAFTS_DDL) lazy.exec(sql);
  for (const t of ['drafts', 'draft_events']) {
    const cols = (db) => db.prepare(`PRAGMA table_info(${t})`).all();
    assert.deepEqual(cols(lazy), cols(base), t);
  }
  const idx = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('drafts','draft_events') ORDER BY name").all();
  assert.deepEqual(idx(lazy), idx(base));
});

test('a database made before 019 gets read_parish on first use', async () => {
  const raw = new Database(':memory:');
  raw.exec('CREATE TABLE parishes (id TEXT PRIMARY KEY)');
  raw.exec(fs.readFileSync('d1/migrations/018-drafts.sql', 'utf8'));
  const has = () => raw.prepare('PRAGMA table_info(drafts)').all().some(c => c.name === 'read_parish');
  assert.equal(has(), false);
  await ensureDraftTables(new D1(raw));
  assert.equal(has(), true);
  await ensureDraftTables(new D1(raw));   // and again, as the next isolate would: no duplicate column
  assert.equal(has(), true);
});

// ── moving a draft: the poster was another parish's ──

const ELIAS = 'antiochian-stelias-wollongong';      // 86 Kenny Street, Wollongong NSW 2500
const PUNCHBOWL = 'antiochian-stnicholas-punchbowl';
const RYDE = 'antiochian-stmichaelgabriel-ryde';

/** St Elias's youth night, dropped while another parish's editor was open. */
const ELSEWHERE = {
  kind: 'event',
  other_parish: { name: 'St Elias Antiochian Orthodox Church', place: 'Wollongong' },
  events: [{ title: 'Youth Movie Night', date: '2026-11-13', weekday_printed: 'Friday', year_printed: false,
    start_time: '19:00', end_time: null, event_type: 'youth', languages: [], venue: '86 Kenny St, Wollongong NSW',
    description: 'A movie and pizza.', notes: [{ field: 'venue', text: 'Address from the foot of the poster.' }] }],
  notes: [],
};

const readAt = async (f, parishId, doc) => {
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: parishId })).body;
  const { frames } = await withFetch(fakeFetch(haikuStream(JSON.stringify(doc))), () => f.poster(d.id));
  return frames[frames.length - 1].draft;
};

test('another parish’s poster names that parish, and moving there drops the venue that was only its address', async () => {
  const f = fresh({ role: 'editor' });
  const read = await readAt(f, PUNCHBOWL, ELSEWHERE);
  assert.deepEqual(read.read_parish,
    { name: 'St Elias Antiochian Orthodox Church', place: 'Wollongong', parish_id: ELIAS });
  const cid = read.cards[0].id;
  assert.equal(read.cards[0].location_override, '86 Kenny St, Wollongong NSW', 'somewhere else, seen from Punchbowl');
  assert.ok(read.cards[0].read_fields.includes('location_override'));
  // Ticked before anybody noticed whose poster it was.
  await f.call('PATCH', `/api/admin/draft-events/${cid}`, { also_at: [ELIAS, RYDE] });

  const moved = await f.call('PATCH', `/api/admin/drafts/${read.id}`, { parish_id: ELIAS });
  assert.equal(moved.status, 200);
  assert.deepEqual([moved.body.parish_id, moved.body.parish_name], [ELIAS, 'St Elias, Wollongong']);
  const card = moved.body.cards[0];
  assert.equal(card.id, cid, 'the same card, moved — not a copy');
  assert.equal(card.location_override, null, 'just the church, now the draft is the church’s');
  assert.ok(!card.read_fields.includes('location_override'));
  assert.deepEqual(card.read_notes.filter(n => n.field === 'location_override'), []);
  assert.deepEqual(card.also_at, [RYDE], 'not also at its own parish');
  assert.deepEqual([card.title, card.date, card.start_time], ['Youth Movie Night', '2026-11-13', '19:00']);
  assert.ok(card.read_fields.includes('title'), 'the rest is still as read, marks and all');
  assert.equal(moved.body.read_parish.parish_id, ELIAS, 'kept: the editor hides it once the draft is there');
  assert.equal((await f.call('GET', `/api/admin/drafts?parish=${ELIAS}`)).body.length, 1);
  assert.equal((await f.call('GET', `/api/admin/drafts?parish=${PUNCHBOWL}`)).body.length, 0);
});

test('a venue somebody typed, or a room at the address, survives a move', async () => {
  const f = fresh({ role: 'editor' });
  const typed = (await f.call('POST', '/api/admin/drafts',
    { parish_id: PUNCHBOWL, card: { title: 'Picnic', location_override: '86 Kenny St, Wollongong' } })).body;
  const moved = (await f.call('PATCH', `/api/admin/drafts/${typed.id}`, { parish_id: ELIAS })).body;
  assert.equal(moved.cards[0].location_override, '86 Kenny St, Wollongong', 'a person’s words are theirs');

  const hall = await readAt(f, PUNCHBOWL, { ...ELSEWHERE,
    events: [{ ...ELSEWHERE.events[0], venue: 'Parish hall, 86 Kenny St, Wollongong' }] });
  const movedHall = (await f.call('PATCH', `/api/admin/drafts/${hall.id}`, { parish_id: ELIAS })).body;
  assert.equal(movedHall.cards[0].location_override, 'Parish hall, 86 Kenny St, Wollongong', 'a room to find');
});

test('read at the parish itself: its own address is no venue, and "another parish" that is this one is dropped', async () => {
  const f = fresh({ role: 'editor' });
  const read = await readAt(f, ELIAS, ELSEWHERE);
  assert.equal(read.read_parish, null, 'the reader was wrong that it was somebody else’s');
  assert.equal(read.cards[0].location_override, null, 'the card that started this: 86 Kenny St at 86 Kenny Street');
  assert.ok(!read.cards[0].read_fields.includes('location_override'));
  assert.deepEqual(read.cards[0].read_notes.filter(n => n.field === 'location_override'), []);
  assert.equal(read.cards[0].title, 'Youth Movie Night');
});

test('a parish the read cannot place is kept as printed, and choosing one answers it', async () => {
  const f = fresh({ role: 'editor' });
  const read = await readAt(f, PUNCHBOWL, { ...ELSEWHERE,
    other_parish: { name: 'Holy Archangels Mission', place: 'Toowoomba' },
    events: [{ ...ELSEWHERE.events[0], venue: 'Showground pavilion' }] });
  assert.deepEqual(read.read_parish, { name: 'Holy Archangels Mission', place: 'Toowoomba', parish_id: null });
  const moved = (await f.call('PATCH', `/api/admin/drafts/${read.id}`, { parish_id: RYDE })).body;
  assert.equal(moved.read_parish, null);
  assert.equal(moved.cards[0].location_override, 'Showground pavilion');
});

test('moving is scoped on both parishes, and refused mid-read or to nowhere', async () => {
  const f = fresh({ role: 'parish', parishIds: [PUNCHBOWL] });
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: PUNCHBOWL, card: { title: 'Ours' } })).body;
  assert.equal((await f.call('PATCH', `/api/admin/drafts/${d.id}`, { parish_id: ELIAS })).status, 403,
    'not one of theirs to move it to');
  assert.equal(f.raw.prepare('SELECT parish_id FROM drafts WHERE id = ?').get(d.id).parish_id, PUNCHBOWL);

  f.raw.prepare("UPDATE admin_roles SET parish_ids = ? WHERE email = 'dev'").run(JSON.stringify([PUNCHBOWL, ELIAS]));
  assert.equal((await f.call('PATCH', `/api/admin/drafts/${d.id}`, {})).status, 400);
  assert.equal((await f.call('PATCH', `/api/admin/drafts/${d.id}`, { parish_id: PUNCHBOWL })).body.parish_id, PUNCHBOWL,
    'where it already is: nothing to do');
  f.raw.prepare("UPDATE drafts SET read_status = 'reading' WHERE id = ?").run(d.id);
  assert.equal((await f.call('PATCH', `/api/admin/drafts/${d.id}`, { parish_id: ELIAS })).status, 409);
  f.raw.prepare('UPDATE drafts SET read_status = NULL WHERE id = ?').run(d.id);
  assert.equal((await f.call('PATCH', `/api/admin/drafts/${d.id}`, { parish_id: ELIAS })).status, 200);

  f.raw.prepare("UPDATE admin_roles SET parish_ids = ? WHERE email = 'dev'").run(JSON.stringify([PUNCHBOWL]));
  assert.equal((await f.call('PATCH', `/api/admin/drafts/${d.id}`, { parish_id: PUNCHBOWL })).status, 403,
    'and not back out of a parish that is not theirs');

  const o = fresh({ role: 'owner' });
  const od = (await o.call('POST', '/api/admin/drafts', { parish_id: PUNCHBOWL })).body;
  assert.equal((await o.call('PATCH', `/api/admin/drafts/${od.id}`, { parish_id: 'nowhere' })).status, 400);
  assert.equal((await o.call('PATCH', `/api/admin/drafts/${od.id}`, { parish_id: '_unassigned' })).status, 400);
});

// ── a month's programme: its Saturdays and Sundays are the regular services ──

const ROOKWOOD = 'greek-stathanasios-rookwood';
const DOONSIDE = 'antiochian-stspeterpaul-doonside';

/** St Athanasios, Rookwood, with the two rules its sign gives. Not in the seed. */
function addRookwood(raw) {
  raw.prepare(`INSERT INTO parishes (id, name, jurisdiction, address, lat, lng, timezone)
    VALUES (?, 'St Athanasios, Rookwood', 'greek', 'Cnr Weekes & Carpenter Ave, Rookwood NSW 2141', -33.874, 151.054, 'Australia/Sydney')`)
    .run(ROOKWOOD);
  const rule = (day, end) => raw.prepare(
    `INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type)
     VALUES (?, ?, '08:00', ?, 'Orthros & Divine Liturgy', 'liturgy') RETURNING id`).get(ROOKWOOD, day, end).id;
  return { sat: rule(6, '10:00'), sun: rule(0, '11:00') };
}

/**
 * A programme in Greek, read in English: three of the parish's own services
 * with their saints, and one service that is not on the timetable.
 * (2030, so no date has passed whenever this runs.)
 */
const PROGRAMME = {
  kind: 'bulletin', written_in: 'Greek', other_parish: null, notes: [], services: [],
  details: { address: '', phone: '', email: '', website: '' },
  events: [
    { title: 'Orthros and Divine Liturgy', feast: 'Dionysios the Areopagite', date: '2030-11-02', weekday_printed: 'Saturday',
      year_printed: true, start_time: '08:00', end_time: '10:00', event_type: 'feast', languages: [], venue: null, description: null, notes: [] },
    { title: 'Orthros and Divine Liturgy', feast: 'Hierotheos, Bishop of Athens', date: '2030-11-03', weekday_printed: 'Sunday',
      year_printed: true, start_time: '08:00', end_time: '11:00', event_type: 'liturgy', languages: [], venue: null, description: null, notes: [] },
    { title: 'Orthros and Divine Liturgy', feast: 'Luke the Evangelist', date: '2030-11-10', weekday_printed: 'Sunday',
      year_printed: true, start_time: '08:00', end_time: '11:00', event_type: 'liturgy', languages: [], venue: null, description: null, notes: [] },
    { title: 'Great Vespers', feast: 'Luke the Evangelist', date: '2030-11-09', weekday_printed: 'Saturday',
      year_printed: true, start_time: '18:00', end_time: null, event_type: 'prayer', languages: [], venue: null, description: null, notes: [] },
  ],
};

test('a programme’s dated services are matched to their occurrences, in English, with each day’s saint', async () => {
  const f = fresh({ role: 'editor' });
  const { sat, sun } = addRookwood(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: ROOKWOOD })).body;
  const fetchImpl = fakeFetch(haikuStream(JSON.stringify(PROGRAMME)));
  const { frames } = await withFetch(fetchImpl, () => f.poster(d.id));
  assert.match(fetchImpl.calls[0].body.messages[0].content[1].text,
    /- Sundays 08:00–11:00 Orthros & Divine Liturgy\n- Saturdays 08:00–10:00 Orthros & Divine Liturgy/);

  const draft = frames[frames.length - 1].draft;
  assert.equal(draft.read_language, 'Greek');
  assert.deepEqual(draft.cards.map(c => c.occurrence),
    [`${sat}:2030-11-02`, `${sun}:2030-11-03`, `${sun}:2030-11-10`, null]);
  assert.deepEqual(draft.cards.map(c => c.feast),
    ['Dionysios the Areopagite', 'Hierotheos, Bishop of Athens', 'Luke the Evangelist', 'Luke the Evangelist']);
  // The rule's own title and kind, so the override says only what changed.
  assert.deepEqual([draft.cards[0].title, draft.cards[0].event_type], ['Orthros & Divine Liturgy', 'liturgy']);
  assert.equal(draft.cards[3].title, 'Great Vespers');
});

test('publishing a matched card writes onto that occurrence: its saint and the poster, nothing beside it', async () => {
  const f = fresh({ role: 'editor' });
  const { sat, sun } = addRookwood(f.raw);
  // The first Sunday is already cancelled, with a note somebody wrote.
  f.raw.prepare(`INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind, patch_description)
    VALUES (?, '2030-11-03', 'cancelled', 'The priest is away.')`).run(sun);
  const draft = await readAt(f, ROOKWOOD, PROGRAMME);
  const poster = draft.poster_path;
  const events = () => f.raw.prepare('SELECT COUNT(*) n FROM events').get().n;
  const before = events();

  // Its pill, tapped to Parish only, is a patch on that date alone.
  await f.call('PATCH', `/api/admin/draft-events/${draft.cards[0].id}`, { parish_scoped: true });
  const one = await f.call('POST', `/api/admin/draft-events/${draft.cards[0].id}/publish`, {});
  assert.equal(one.status, 201);
  assert.equal(one.body.occurrence, true);
  assert.equal(one.body.event.id, `${sat}:2030-11-02`);
  assert.deepEqual([one.body.event.title, one.body.event.feast, one.body.event.poster_path, one.body.event.status],
    ['Orthros & Divine Liturgy', 'Dionysios the Areopagite', poster, 'approved']);
  const o = f.raw.prepare('SELECT * FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?').get(sat, '2030-11-02');
  assert.deepEqual([o.kind, o.patch_title, o.patch_start_time, o.patch_end_time, o.patch_event_type, o.patch_feast, o.patch_poster_path],
    ['modified', null, null, null, null, 'Dionysios the Areopagite', poster], 'only what the programme changes');
  assert.equal(o.patch_parish_scoped, 1, 'and the pill, which somebody tapped');

  // Nothing disappears, and a field the card leaves empty is not "clear it".
  const two = await f.call('POST', `/api/admin/draft-events/${draft.cards[1].id}/publish`, {});
  assert.equal(two.status, 201);
  const c = f.raw.prepare('SELECT * FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?').get(sun, '2030-11-03');
  assert.deepEqual([c.kind, c.patch_description, c.patch_feast], ['cancelled', 'The priest is away.', 'Hierotheos, Bishop of Athens']);
  assert.equal(c.patch_parish_scoped, null, 'an untapped pill is no patch');
  assert.equal(events(), before, 'no event written beside the services');

  // A service not on the timetable is an event, with its saint as its subtitle
  // (events.feast, migration 030), not glued onto its title.
  // It must say its language first: a one-off service has no timetable to go by.
  const bare = await f.call('POST', `/api/admin/draft-events/${draft.cards[3].id}/publish`, {});
  assert.equal(bare.status, 400);
  assert.match(bare.body.error, /Needs a language/);
  await f.call('PATCH', `/api/admin/draft-events/${draft.cards[3].id}`, { languages: ['Greek'] });
  const vespers = await f.call('POST', `/api/admin/draft-events/${draft.cards[3].id}/publish`, {});
  assert.equal(vespers.status, 201);
  assert.deepEqual([vespers.body.event.title, vespers.body.event.feast], ['Great Vespers', 'Luke the Evangelist']);
  assert.equal(vespers.body.event.poster_path, poster);
  assert.equal(events(), before + 1);
});

test('a one-off service the poster gives no language for is suggested the parish\'s usual, unmarked', async () => {
  const f = fresh({ role: 'editor' });
  addRookwood(f.raw);
  f.raw.prepare(`UPDATE schedules SET languages = '["Greek","English"]' WHERE parish_id = ?`).run(ROOKWOOD);
  // On a Friday: a Saturday Vespers at 5pm would be the programme's 6pm
  // Great Vespers that day, moved (matchOccurrences, by its usual 1½ hours).
  f.raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type, languages)
    VALUES (?, 5, '17:00', 'Vespers', 'prayer', '["English"]')`).run(ROOKWOOD);
  const draft = await readAt(f, ROOKWOOD, PROGRAMME);
  const vespers = draft.cards[3];
  assert.equal(vespers.occurrence, null);
  assert.deepEqual(vespers.languages, ['English'], 'its kind first: the parish\'s prayers are in English');
  assert.ok(!(vespers.read_fields || []).includes('languages'), 'not from the poster');
  assert.ok((vespers.read_notes || []).some(n => n.field === 'languages' && /Suggested/.test(n.text)));
  assert.deepEqual(draft.cards[1].languages, [], 'a date of a regular service has its service\'s');
});

test('a matched card whose date moved, or whose service is gone, is not written onto it', async () => {
  const f = fresh({ role: 'editor' });
  const { sun } = addRookwood(f.raw);
  const draft = await readAt(f, ROOKWOOD, PROGRAMME);
  const card = draft.cards[2];
  await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { date: '2030-11-17' });
  const moved = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(moved.status, 400);
  assert.match(moved.body.error, /date has changed/);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM schedule_overrides WHERE schedule_id = ?').get(sun).n, 0);

  // Unlinked, it is an event of its own.
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { occurrence: '', languages: ['Greek'] })).status, 200);
  assert.equal((await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {})).status, 201);

  // Only a rule's occurrence can be linked, and only this parish's.
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${draft.cards[1].id}`, { occurrence: 'next sunday' })).body.field,
    'occurrence');
  const other = f.raw.prepare("SELECT id FROM schedules WHERE parish_id = ? LIMIT 1").get(DOONSIDE).id;
  await f.call('PATCH', `/api/admin/draft-events/${draft.cards[1].id}`, { occurrence: `${other}:2030-11-03` });
  const theirs = await f.call('POST', `/api/admin/draft-events/${draft.cards[1].id}/publish`, {});
  assert.equal(theirs.status, 400);
  assert.match(theirs.body.error, /not on this parish/);
});

test('moving a programme’s draft unlinks its cards from the old parish’s services, and matches them at the new one', async () => {
  const f = fresh({ role: 'editor' });
  const { sat } = addRookwood(f.raw);
  const draft = await readAt(f, ROOKWOOD, PROGRAMME);
  assert.equal(draft.cards[0].occurrence, `${sat}:2030-11-02`);
  const moved = (await f.call('PATCH', `/api/admin/drafts/${draft.id}`, { parish_id: DOONSIDE })).body;
  // Doonside has one rule, its 10:00–12:00 Sunday Divine Liturgy: the two
  // Sundays fall in it, as a read at Doonside would have had them.
  const [doonside] = f.raw.prepare('SELECT id FROM schedules WHERE parish_id = ?').all(DOONSIDE).map(r => r.id);
  assert.deepEqual(moved.cards.map(c => c.occurrence), [null, `${doonside}:2030-11-03`, `${doonside}:2030-11-10`, null]);
  assert.deepEqual(moved.cards.map(c => c.feast).slice(0, 1), ['Dionysios the Areopagite'], 'what it says stays');
});

// ── something held after a service: not that service, and not at its time ──

/** Doonside's English Liturgy, 6pm on the second and fourth Sundays, as on file. */
const addEnglishLiturgy = (raw, end = null) => raw.prepare(
  `INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type, languages, week_of_month)
   VALUES (?, 0, '18:00', ?, 'Liturgy', 'liturgy', '["English"]', 'second,fourth') RETURNING id`).get(DOONSIDE, end).id;

/**
 * SPP Youth's poster (3 Nov 2026): "Outdoor Movie Night", "Following English
 * Liturgy at 6pm", "Sunday 22 November" — here 22 December 2030, a fourth
 * Sunday with a fifth after it — as the reader answered: the Liturgy's 6pm
 * for the movie night's.
 */
const MOVIE_NIGHT = (ev = {}) => ({
  kind: 'poster', written_in: 'English', other_parish: null, notes: [], services: [],
  details: { address: '', phone: '', email: '', website: '' },
  events: [{ title: 'Outdoor Movie Night', feast: '', date: '2030-12-22', weekday_printed: 'Sunday', year_printed: false,
    after: 'English Liturgy', start_time: '18:00', end_time: null, end_date: '', event_type: 'youth', languages: [],
    venue: null, description: 'After the Liturgy. Home Alone, $25 a head with dinner.', notes: [], ...ev }],
});

test('an event after a service is never that service, and does not start when it does', async () => {
  // As it came back on 3 Nov 2026, kind and all: Liturgy, at the Liturgy's 6pm.
  const f = fresh({ role: 'editor' });
  addEnglishLiturgy(f.raw);
  const card = (await readAt(f, DOONSIDE, MOVIE_NIGHT({ event_type: 'liturgy' }))).cards[0];
  assert.equal(card.occurrence, null, 'not that Sunday’s Liturgy');
  assert.equal(card.title, 'Outdoor Movie Night');
  assert.equal(card.start_time, '19:30', 'not the Liturgy’s 6pm: when a Liturgy usually ends');
  assert.ok(!card.read_fields.includes('start_time'), 'worked out, not printed');
  assert.deepEqual(card.read_notes.filter(n => n.field === 'start_time').map(n => n.text),
    ['After the 6:00pm Liturgy, which usually runs 1½ hours: from 7:30pm, not 6:00pm. Check it.']);

  // With the Liturgy's end on file, it starts then.
  const g = fresh({ role: 'editor' });
  addEnglishLiturgy(g.raw, '19:30');
  const ended = (await readAt(g, DOONSIDE, MOVIE_NIGHT())).cards[0];
  assert.deepEqual([ended.occurrence, ended.start_time, ended.event_type], [null, '19:30', 'youth']);
  assert.ok(ended.read_fields.includes('start_time'));
  assert.match(ended.read_notes.find(n => n.field === 'start_time').text, /from when that ends, 7:30pm; not 6:00pm/);

  // The poster's own service, with its end, goes first: "Cake Stall after the
  // Service" under Vespers 6:00–7:30pm, read at 6pm.
  const h = fresh({ role: 'editor' });
  const stall = (await readAt(h, DOONSIDE, { ...MOVIE_NIGHT(), events: [
    { ...MOVIE_NIGHT().events[0], title: 'Vespers', after: '', start_time: '18:00', end_time: '19:30', event_type: 'prayer' },
    { ...MOVIE_NIGHT().events[0], title: 'Cake Stall', after: 'the Service', start_time: '18:00', event_type: 'social' },
  ] })).cards;
  assert.deepEqual(stall.map(c => c.start_time), ['18:00', '19:30']);

  // A time of its own stays, and so does one after a service at another time.
  const i = fresh({ role: 'editor' });
  addEnglishLiturgy(i.raw);
  const own = (await readAt(i, DOONSIDE, MOVIE_NIGHT({ start_time: '19:45' }))).cards[0];
  assert.deepEqual([own.start_time, own.occurrence], ['19:45', null]);
  assert.ok(!(own.read_notes || []).some(n => n.field === 'start_time'));
});

test('a time alone never makes a youth night a service’s date — a service at that time still is', async () => {
  // An answer with nothing to say the movie night follows the Liturgy: its
  // own kind keeps it off the Liturgy's date, though not off its 6pm.
  const f = fresh({ role: 'editor' });
  const sid = addEnglishLiturgy(f.raw);
  const card = (await readAt(f, DOONSIDE, MOVIE_NIGHT({ after: '' }))).cards[0];
  assert.deepEqual([card.occurrence, card.event_type, card.start_time], [null, 'youth', '18:00']);

  // That Sunday's 6pm Liturgy with its saint, by any name, is the Liturgy.
  const g = fresh({ role: 'editor' });
  const sid2 = addEnglishLiturgy(g.raw);
  const liturgy = (await readAt(g, DOONSIDE, MOVIE_NIGHT({ title: 'English Divine Liturgy', feast: 'Apostle Philip',
    after: '', event_type: 'feast' }))).cards[0];
  assert.equal(liturgy.occurrence, `${sid2}:2030-12-22`);
  assert.deepEqual([liturgy.title, liturgy.event_type, liturgy.feast], ['English Divine Liturgy', 'liturgy', 'Apostle Philip']);

  // And a youth night on a youth group's evening is that evening's.
  const yg = f.raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type)
    VALUES (?, 5, '19:00', 'Youth Group', 'youth') RETURNING id`).get(DOONSIDE).id;
  const read = matchOccurrences({ events: [
    { title: 'Great Vespers', date: '2030-11-22', start_time: '19:00', event_type: 'prayer' },
    { title: 'Games Night', date: '2030-11-22', start_time: '19:00', event_type: 'social' },
    { title: 'Youth Group', date: '2030-11-29', start_time: '19:00', event_type: 'prayer' },
  ] }, [{ id: sid, parish_id: DOONSIDE, day_of_week: 0, start_time: '18:00', title: 'Liturgy', event_type: 'liturgy', active: 1,
    week_of_month: 'second,fourth' }, { id: yg, parish_id: DOONSIDE, day_of_week: 5, start_time: '19:00', title: 'Youth Group',
    event_type: 'youth', active: 1 }]);
  assert.deepEqual(read.events.map(e => e.occurrence), [null, `${yg}:2030-11-22`, `${yg}:2030-11-29`],
    'Vespers at its time is not; a social at its time is; its own name is, whatever the kind');
  // A name of its own on that evening is what the evening is about: the subtitle, under the group's.
  assert.deepEqual([read.events[1].title, read.events[1].feast], ['Youth Group', 'Games Night']);
});

// ── a service by the time it runs, not only when it starts ──

const CROYDON_PARK = 'antiochian-stjohnbaptist-croydonpark';

/** St John the Baptist, Croydon Park's Sundays, as on file on 4 Nov 2026. */
function addCroydonPark(raw) {
  raw.prepare('DELETE FROM schedules WHERE parish_id = ?').run(CROYDON_PARK);
  const rule = (start, end, title, type, langs) => raw.prepare(
    `INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type, languages)
     VALUES (?, 0, ?, ?, ?, ?, ?) RETURNING id`).get(CROYDON_PARK, start, end, title, type, langs).id;
  return {
    matins: rule('09:00', '12:00', 'Matins & Divine Liturgy', 'liturgy', '["Arabic"]'),
    english: rule('18:00', null, 'Liturgy', 'liturgy', '["English"]'),
    school: rule('10:00', null, 'Sunday School', 'other', '["Arabic"]'),
  };
}

/**
 * Its Christmas Fair poster (4 Nov 2026): "Sunday 13th Dec, Liturgy 10AM",
 * then "a day of delicious food, fun & festivities" — here 15 December 2030,
 * a Sunday. The fair as the reader may give it: no time, and nothing to say
 * it follows the Liturgy.
 */
const CHRISTMAS_FAIR = (fair = {}) => ({
  kind: 'poster', written_in: 'English', other_parish: null, notes: [], services: [],
  details: { address: '', phone: '', email: '', website: '' },
  events: [
    { title: 'Liturgy', feast: '', date: '2030-12-15', weekday_printed: 'Sunday', year_printed: false, after: '',
      start_time: '10:00', end_time: null, end_date: '', event_type: 'liturgy', languages: [], venue: null,
      description: null, notes: [] },
    { title: 'Christmas Fair', feast: '', date: '2030-12-15', weekday_printed: 'Sunday', year_printed: false, after: '',
      start_time: null, end_time: null, end_date: '', event_type: 'social', languages: [], venue: null,
      description: 'A day of delicious food, fun and festivities.', notes: [], ...fair },
  ],
});

test('a poster’s 10am Liturgy is the 9am Matins & Liturgy it falls in, not the 6pm Liturgy of its name', async () => {
  const f = fresh({ role: 'editor' });
  const { matins, english } = addCroydonPark(f.raw);
  const draft = await readAt(f, CROYDON_PARK, CHRISTMAS_FAIR());
  const [liturgy, fair] = draft.cards;
  assert.equal(liturgy.occurrence, `${matins}:2030-12-15`, 'the one it falls in, not the 6pm one by name');
  // Kevin, 4 Nov 2026: that Sunday stays 9:00 Matins & Divine Liturgy.
  assert.deepEqual([liturgy.title, liturgy.start_time, liturgy.end_time], ['Matins & Divine Liturgy', '09:00', null]);
  assert.ok(!liturgy.read_fields.includes('start_time'), 'not the time the poster printed');
  assert.deepEqual(liturgy.read_notes.filter(n => n.field === 'start_time').map(n => n.text),
    ['The poster’s 10:00am Liturgy is part of the regular 9:00am Matins & Divine Liturgy, so it stays at 9:00am. Change it if the poster moves the whole service.']);

  // The fair starts when that Liturgy usually ends, and runs a fair's four hours.
  assert.deepEqual([fair.occurrence, fair.start_time, fair.end_time, fair.event_type], [null, '11:30', '15:30', 'social']);
  assert.ok(!fair.read_fields.includes('start_time') && !fair.read_fields.includes('end_time'), 'suggestions, not the poster');
  assert.deepEqual(fair.read_notes.filter(n => /_time$/.test(n.field)).map(n => n.text), [
    'No time printed, so after the 10:00am Liturgy that day, which usually runs 1½ hours: from 11:30am. Check it.',
    'No end printed, and a fair or festival usually runs 4 hours: until 3:30pm. Check it.',
  ]);

  // Published, the 9am service carries the poster and nothing else changes:
  // the 6pm English Liturgy that evening is where it was.
  const one = await f.call('POST', `/api/admin/draft-events/${liturgy.id}/publish`, {});
  assert.equal(one.status, 201);
  assert.deepEqual([one.body.event.id, one.body.event.title], [`${matins}:2030-12-15`, 'Matins & Divine Liturgy']);
  const o = f.raw.prepare('SELECT * FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?').get(matins, '2030-12-15');
  assert.deepEqual([o.patch_title, o.patch_start_time, o.patch_end_time, o.patch_poster_path],
    [null, null, null, draft.poster_path]);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM schedule_overrides WHERE schedule_id = ?').get(english).n, 0);
});

test('an event after a service follows the one on the poster first, at the time it prints', async () => {
  // The reader saying so, with the Liturgy's time: the same fair.
  const f = fresh({ role: 'editor' });
  addCroydonPark(f.raw);
  const fair = (await readAt(f, CROYDON_PARK, CHRISTMAS_FAIR({ after: 'Liturgy at 10am' }))).cards[1];
  assert.deepEqual([fair.start_time, fair.end_time], ['11:30', '15:30']);
  assert.match(fair.read_notes.find(n => n.field === 'start_time').text, /^After the 10:00am Liturgy, which usually runs 1½ hours/);

  // The reader leaving the Liturgy off as the regular Sunday (2 of 3 real
  // reads, 4 Nov 2026): what the fair follows still says when.
  const k = fresh({ role: 'editor' });
  addCroydonPark(k.raw);
  const alone = CHRISTMAS_FAIR({ after: 'Liturgy at 10am' });
  const only = (await readAt(k, CROYDON_PARK, { ...alone, events: [alone.events[1]] })).cards[0];
  assert.deepEqual([only.start_time, only.end_time], ['11:30', '15:30']);
  assert.match(only.read_notes.find(n => n.field === 'start_time').text, /^After the 10:00am Liturgy, which usually runs 1½ hours: from 11:30am/);

  // The poster's service at the time printed, whatever the reader called it.
  const m = fresh({ role: 'editor' });
  addCroydonPark(m.raw);
  const feast = CHRISTMAS_FAIR({ title: 'Cake Stall', after: 'Matins and Hierarchical Divine Liturgy at 7am' });
  const stall = (await readAt(m, CROYDON_PARK, { ...feast, events: [
    { ...feast.events[0], title: 'Feast of St John', start_time: '07:00', end_time: '10:30', event_type: 'feast' },
    feast.events[1],
  ] })).cards[1];
  assert.equal(stall.start_time, '10:30');

  // "After the English Liturgy at 6pm", with nothing for it on the poster: the
  // timetable's 6pm one, never the morning's.
  const g = fresh({ role: 'editor' });
  addCroydonPark(g.raw);
  const doc = CHRISTMAS_FAIR({ title: 'Youth Night', after: 'English Liturgy at 6pm', event_type: 'youth' });
  const night = (await readAt(g, CROYDON_PARK, { ...doc, events: [doc.events[1]] })).cards[0];
  assert.deepEqual([night.start_time, night.end_time, night.occurrence], ['19:30', null, null]);

  // "After the Liturgy" with two Liturgies that day and no time: which one is
  // not guessed.
  const h = fresh({ role: 'editor' });
  addCroydonPark(h.raw);
  const which = (await readAt(h, CROYDON_PARK, { ...doc, events: [{ ...doc.events[1], after: 'the Liturgy' }] })).cards[0];
  assert.equal(which.start_time, null);
  assert.match(which.read_notes.find(n => n.field === 'start_time').text,
    /more than one that day \(9:00am, 6:00pm\): fill in when this starts/);

  // "After the evening Liturgy" (St Mary's, Mays Hill's Seafood Night, 19 Nov
  // 2026): of the two, the evening's, though neither is named for it; and
  // "after the morning Liturgy", the morning's.
  const ev = fresh({ role: 'editor' });
  addCroydonPark(ev.raw);
  const evening = (await readAt(ev, CROYDON_PARK, { ...doc, events: [{ ...doc.events[1], after: 'evening Liturgy' }] })).cards[0];
  assert.deepEqual([evening.start_time, evening.occurrence], ['19:30', null]);
  assert.match(evening.read_notes.find(n => n.field === 'start_time').text, /^After the 6:00pm Liturgy, which usually runs 1½ hours: from 7:30pm/);
  const mo = fresh({ role: 'editor' });
  addCroydonPark(mo.raw);
  const morning = (await readAt(mo, CROYDON_PARK, { ...doc, events: [{ ...doc.events[1], after: 'the morning Liturgy' }] })).cards[0];
  assert.equal(morning.start_time, '12:00', 'when the 9:00–12:00 Matins & Divine Liturgy ends');

  // A service named for it is the one, whatever its time: "Evening Divine
  // Liturgy" beside "Sunday Divine Liturgy", as at Mays Hill.
  const named = fresh({ role: 'editor' });
  addCroydonPark(named.raw);
  named.raw.prepare("UPDATE schedules SET title = 'Evening Divine Liturgy', start_time = '17:00', end_time = '18:30' WHERE parish_id = ? AND start_time = '18:00'").run(CROYDON_PARK);
  const byName = (await readAt(named, CROYDON_PARK, { ...doc, events: [{ ...doc.events[1], after: 'Evening Liturgy' }] })).cards[0];
  assert.equal(byName.start_time, '18:30');

  // A time of its own on an untimed... a fair with its own time keeps it.
  const i = fresh({ role: 'editor' });
  addCroydonPark(i.raw);
  const own = (await readAt(i, CROYDON_PARK, CHRISTMAS_FAIR({ start_time: '12:00' }))).cards[1];
  assert.deepEqual([own.start_time, own.end_time], ['12:00', '16:00']);
  assert.ok(own.read_fields.includes('start_time'));
});

test('services are matched by the time they run: the exact start first, never a guess between two', () => {
  const rules = [
    { id: 1, day_of_week: 0, start_time: '08:00', end_time: '10:00', title: 'Divine Liturgy', event_type: 'liturgy', active: 1 },
    { id: 2, day_of_week: 0, start_time: '18:00', end_time: null, title: 'Liturgy', event_type: 'liturgy', active: 1 },
    { id: 3, day_of_week: 6, start_time: '17:00', end_time: null, title: 'Vespers', event_type: 'prayer', active: 1 },
    { id: 4, day_of_week: 6, start_time: '18:00', end_time: null, title: 'Paraklesis', event_type: 'prayer', active: 1 },
  ];
  const read = matchOccurrences({ events: [
    // A feast's early Liturgy, listed before the usual one: the 8am card has
    // the 8am Liturgy, and the 7am one is a Liturgy of its own.
    { title: 'Divine Liturgy', date: '2030-12-15', start_time: '07:00', event_type: 'liturgy' },
    { title: 'Divine Liturgy', date: '2030-12-15', start_time: '08:00', event_type: 'liturgy' },
    // A 6pm Great Vespers on a Saturday is that evening's Vespers, moved; not
    // the Paraklesis that starts at six.
    { title: 'Great Vespers', date: '2030-12-14', start_time: '18:00', event_type: 'prayer' },
    // Moved by a programme: the one Vespers that day, by name.
    { title: 'Vespers', date: '2030-12-21', start_time: '16:00', event_type: 'prayer' },
    // Two Liturgies that day and neither in its time: not the 6pm one by name.
    { title: 'Liturgy', date: '2030-12-22', start_time: '11:00', event_type: 'liturgy' },
  ] }, rules);
  assert.deepEqual(read.events.map(e => e.occurrence),
    [null, '1:2030-12-15', '3:2030-12-14', '3:2030-12-21', null]);
  // Moved, not a part of it: the poster's time stands.
  assert.deepEqual([read.events[2].title, read.events[2].start_time], ['Great Vespers', '18:00']);
});

test('a card the poster gives no end is given its usual length, as a suggestion', async () => {
  const f = fresh({ role: 'editor' });
  addCroydonPark(f.raw);
  const doc = CHRISTMAS_FAIR();
  const base = doc.events[1];
  const cards = (await readAt(f, CROYDON_PARK, { ...doc, events: [
    { ...base, title: 'Bible Study', date: '2030-12-17', start_time: '19:30', event_type: 'talk' },
    { ...base, title: 'Orthros and Divine Liturgy', date: '2030-12-18', start_time: '08:00', event_type: 'feast', languages: ['Arabic'] },
    { ...base, title: 'Great Vespers', date: '2030-12-18', start_time: '18:00', end_time: '19:00', event_type: 'prayer' },
    { ...base, title: 'Talk on the Nativity', date: '2030-12-19', start_time: '19:00', event_type: 'talk' },
    { ...base, title: 'New Year Festival', date: '2030-12-31', start_time: '21:00', event_type: 'social' },
  ] })).cards;
  assert.deepEqual(cards.map(c => c.end_time), ['21:00', '10:30', '19:00', null, null],
    'its own end stays; nothing for a talk, or past midnight');
  assert.ok(!cards[0].read_fields.includes('end_time'));
  assert.ok(cards[2].read_fields.includes('end_time'), 'printed');
  assert.deepEqual(cards[1].read_notes.filter(n => n.field === 'end_time').map(n => n.text),
    ['No end printed, and Matins and Liturgy usually runs 2½ hours: until 10:30am. Check it.']);
});

// ── a list of service times: the timetable ──

/**
 * Sts Peter & Paul, Doonside's service times, as a person photographed the
 * board out the front. A sign is no kind of its own (Kevin, 18 Dec 2026):
 * what it says repeats is regular, as on any poster, and the church's
 * address printed on it is not read.
 */
const SIGN = {
  kind: 'poster', written_in: 'English', other_parish: null, events: [], notes: [],
  services: [
    { title: 'Divine Liturgy', every: "on the parish's timetable", day: 'Sunday', start_time: '10:00', end_time: '', weeks: [],
      languages: ['Arabic', 'English'], event_type: 'liturgy', notes: [] },
    { title: 'Divine Liturgy', every: '2nd and 4th Sundays', day: 'Sunday', start_time: '18:00', end_time: '', weeks: ['second', 'fourth'],
      languages: ['English'], event_type: 'liturgy', notes: [] },
  ],
};

test('service times are read into proposed services, and nothing is written to the timetable', async () => {
  const f = fresh({ role: 'editor' });
  const rules = () => f.raw.prepare('SELECT COUNT(*) n FROM schedules WHERE parish_id = ?').get(DOONSIDE).n;
  const before = rules();
  const draft = await readAt(f, DOONSIDE, SIGN);
  assert.equal(draft.read_kind, 'poster');
  assert.deepEqual(draft.read_services.map(s => [s.day_of_week, s.start_time, s.week_of_month, s.languages]),
    [[0, '10:00', null, ['Arabic', 'English']], [0, '18:00', 'second,fourth', ['English']]]);
  assert.ok(!('read_details' in draft), 'the parish’s details are no read’s');
  assert.equal(draft.cards.length, 1, 'the blank card, untouched');
  assert.equal(rules(), before);

  // A person corrects what was read; the list is checked as a whole.
  const fixed = draft.read_services.map((s, i) => (i === 1 ? { ...s, end_time: '19:30' } : s));
  const put = await f.call('PUT', `/api/admin/drafts/${draft.id}/services`, { services: fixed });
  assert.equal(put.status, 200);
  assert.equal(put.body.read_services[1].end_time, '19:30');
  const bad = await f.call('PUT', `/api/admin/drafts/${draft.id}/services`,
    { services: [{ ...fixed[0], start_time: '10am' }] });
  assert.deepEqual([bad.status, bad.body.index], [400, 0]);
  assert.equal(rules(), before, 'still nothing on the timetable');
});

// A rule stamped with a photo as its source — a church sign's, from before
// signs stopped being a kind of their own — keeps the photo it links to.
test('a service added with a photo as its source names it as the timetable’s source, and keeps the photo', async () => {
  const f = fresh({ role: 'editor' });
  const draft = await readAt(f, DOONSIDE, SIGN);
  const [key] = [...f.bucket.store.keys()];
  const add = await f.call('POST', '/api/admin/schedules', {
    parish_id: DOONSIDE, day_of_week: 0, start_time: '18:00', title: 'Divine Liturgy', event_type: 'liturgy',
    week_of_month: 'second,fourth', languages: '["English"]',
    source_name: 'Church signage', source_ref: draft.poster_path,
  });
  assert.equal(add.status, 201);
  const stamps = f.raw.prepare('SELECT DISTINCT source_name, source_ref FROM schedules WHERE parish_id = ?').all(DOONSIDE);
  assert.deepEqual(stamps, [{ source_name: 'Church signage', source_ref: `/${key}` }], 'one timetable, one source');

  // Done with the draft: it goes, the photo the source line links to stays.
  assert.equal((await f.call('DELETE', `/api/admin/drafts/${draft.id}`)).status, 200);
  assert.ok(f.bucket.store.has(key));
  assert.deepEqual(f.bucket.deleted, []);
});

test('a card\'s bin is kept as yes, no or untapped, and the draft goes with its marked cards once the rest is published', async () => {
  const f = fresh({ role: 'editor' }, { key: null });
  const [a] = parishes(f.raw);
  const d = (await f.call('POST', '/api/admin/drafts', { parish_id: a, card: { title: 'Keep', date: '2026-11-14', start_time: '10:00' } })).body;
  assert.equal(d.cards[0].discard, null, 'nobody has tapped it');
  const gone = (await f.call('POST', `/api/admin/drafts/${d.id}/events`, { title: 'Gone', date: '2026-11-01', start_time: '07:30', discard: true })).body;
  assert.equal(gone.discard, 1);
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${gone.id}`, { discard: 'yes' })).status, 400);
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${gone.id}`, { discard: false })).body.discard, 0, 'kept');
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${gone.id}`, { discard: 1 })).body.discard, 1, 'marked again');
  // The editor publishes the rest, then discards the draft and the marked card with it.
  assert.equal((await f.call('POST', `/api/admin/draft-events/${d.cards[0].id}/publish`, {})).status, 201);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM drafts WHERE id = ?').get(d.id).n, 1, 'the marked card still holds the draft');
  assert.equal((await f.call('DELETE', `/api/admin/drafts/${d.id}`)).status, 200);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM draft_events').get().n, 0);
  assert.equal(f.raw.prepare("SELECT COUNT(*) n FROM events WHERE title = 'Gone'").get().n, 0, 'never published');
});

test('a database made before 020 gets the sign and programme columns (and 022’s last day, 023’s place) on first use', async () => {
  const raw = new Database(':memory:');
  raw.exec('CREATE TABLE parishes (id TEXT PRIMARY KEY)');
  raw.exec(fs.readFileSync('d1/migrations/018-drafts.sql', 'utf8'));
  raw.exec(fs.readFileSync('d1/migrations/019-draft-read-parish.sql', 'utf8'));
  const cols = (t) => raw.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  assert.ok(!cols('drafts').includes('read_services') && !cols('draft_events').includes('occurrence'));
  await ensureDraftTables(new D1(raw));
  assert.deepEqual(cols('drafts').slice(-9), ['read_parish', 'read_language', 'read_services', 'read_details',
    'source', 'message_text', 'seen_at', 'images', 'sender_name']);
  assert.deepEqual(cols('draft_events').slice(-13), ['occurrence', 'feast', 'end_date', 'location_parish_id', 'location_lat', 'location_lng', 'parish_scoped', 'discard',
    'host_parish_id', 'host_event_id', 'cancelled', 'follows', 'replace_poster_of']);
  const types = Object.fromEntries(raw.prepare('PRAGMA table_info(draft_events)').all().map(c => [c.name, c.type]));
  assert.deepEqual([types.location_lat, types.location_lng, types.end_date, types.parish_scoped, types.discard, types.host_parish_id, types.host_event_id, types.cancelled, types.follows, types.replace_poster_of],
    ['REAL', 'REAL', 'TEXT', 'INTEGER', 'INTEGER', 'TEXT', 'INTEGER', 'INTEGER', 'TEXT', 'INTEGER'],
    'a pin is a number, and so are the pill, the bin and an event on file');
});

// ── a programme that calls a date off ──
//
// The last piece of the bulletin ingest (docs/roadmap.md, phase 1): "No
// Liturgy on Sunday 10 November". The reader had no field for it. A false
// one keeps somebody from a service that is running, so nothing publishes a
// cancellation a person has not confirmed.

const ev = (o) => ({ feast: '', weekday_printed: null, year_printed: true, cancelled: false, after: '', end_time: null,
  end_date: '', languages: [], venue: null, description: null, notes: [], ...o });
/** Rookwood's programme, with a Sunday called off (no time printed) and a Saturday still on. */
const CALLED_OFF = {
  kind: 'poster', written_in: 'English', other_parish: null, notes: [], services: [],
  details: { address: '', phone: '', email: '', website: '' },
  events: [
    ev({ title: 'Orthros and Divine Liturgy', feast: 'Dionysios the Areopagite', date: '2030-11-02', start_time: '08:00', event_type: 'liturgy' }),
    ev({ title: 'Divine Liturgy', date: '2030-11-10', cancelled: true, start_time: null, event_type: 'liturgy',
      description: 'Father is away.' }),
    ev({ title: 'Youth Group', date: '2030-11-08', cancelled: true, start_time: null, event_type: 'youth' }),
  ],
};

test('a date a programme calls off is matched to its service by name, and takes the service’s time', async () => {
  const f = fresh({ role: 'editor' });
  const { sat, sun } = addRookwood(f.raw);
  const draft = await readAt(f, ROOKWOOD, CALLED_OFF);
  const [on, off, none] = draft.cards;
  assert.deepEqual([on.occurrence, on.cancelled], [`${sat}:2030-11-02`, null]);
  assert.deepEqual([off.occurrence, off.cancelled, off.title, off.start_time],
    [`${sun}:2030-11-10`, 1, 'Orthros & Divine Liturgy', '08:00'], 'the Sunday on file, as the timetable has it');
  assert.ok(!off.read_fields.includes('start_time'), 'a time the poster did not print is not "from poster"');
  assert.deepEqual([none.occurrence, none.cancelled], [null, 1], 'nothing on the timetable is a youth group');

  // Two services of the name that day: nobody guesses which is off.
  const read = { events: [{ title: 'Liturgy', date: '2030-11-10', start_time: null, cancelled: 1, event_type: 'liturgy' }] };
  const two = [
    { id: 1, parish_id: 'p', day_of_week: 0, start_time: '08:00', title: 'Divine Liturgy', event_type: 'liturgy', active: 1 },
    { id: 2, parish_id: 'p', day_of_week: 0, start_time: '18:00', title: 'English Liturgy', event_type: 'liturgy', active: 1 },
  ];
  assert.equal(matchOccurrences(read, two).events[0].occurrence, null);
  // Without the cancellation, no time is no match, as it always was.
  const plain = { events: [{ title: 'Divine Liturgy', date: '2030-11-10', start_time: null, event_type: 'liturgy' }] };
  assert.equal(matchOccurrences(plain, two.slice(0, 1)).events[0].occurrence, null);
});

test('a cancellation is published only once a person confirms it, as a tombstone on the occurrence', async () => {
  const f = fresh({ role: 'editor' });
  const { sun } = addRookwood(f.raw);
  const draft = await readAt(f, ROOKWOOD, CALLED_OFF);
  const [, off, none] = draft.cards;
  const events = () => f.raw.prepare('SELECT COUNT(*) n FROM events').get().n;
  const before = events();
  const override = () => f.raw.prepare('SELECT * FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?').get(sun, '2030-11-10');

  // As read: refused, and nothing written.
  const unconfirmed = await f.call('POST', `/api/admin/draft-events/${off.id}/publish`, {});
  assert.equal(unconfirmed.status, 400);
  assert.match(unconfirmed.body.error, /Confirm the cancellation/);
  assert.equal(override(), undefined);

  // With no service to cancel, it cannot be published at all, confirmed or not.
  await f.call('PATCH', `/api/admin/draft-events/${none.id}`, { cancelled: 2, start_time: '19:00' });
  const loose = await f.call('POST', `/api/admin/draft-events/${none.id}/publish`, {});
  assert.equal(loose.status, 400);
  assert.match(loose.body.error, /^Nothing on file to cancel/);
  assert.equal(events(), before, 'never a one-off beside it');

  // Only read, confirmed, or not one.
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${off.id}`, { cancelled: 3 })).body.field, 'cancelled');

  // Confirmed: the tombstone, with the reason as its cancellation message
  // (shown in place of the description, migration 044) and the poster, and
  // the service's own name, time and words untouched.
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${off.id}`, { cancelled: 2 })).body.cancelled, 2);
  const done = await f.call('POST', `/api/admin/draft-events/${off.id}/publish`, {});
  assert.equal(done.status, 201);
  assert.deepEqual([done.body.occurrence, done.body.cancelled, done.body.event.status], [true, true, 'cancelled']);
  const o = override();
  assert.deepEqual([o.kind, o.patch_title, o.patch_start_time, o.patch_end_time, o.patch_description, o.patch_poster_path],
    ['cancelled', null, null, null, null, draft.poster_path]);
  assert.equal(o.cancel_note, 'Father is away.');
  assert.equal(done.body.event.cancel_note, 'Father is away.');
  assert.equal(events(), before);
});

// ── a notice that puts a service on a break ──
//
// Sts Peter & Paul, Doonside's compline (a WhatsApp forward, 3 Dec 2026):
// "we will be taking a hiatus from the 7th of December and be back February
// 2027". A nightly service is seven rules, one line on the timetable; the
// break is off on all of them, published once a person confirms it.

/** Doonside's nightly compline, a rule a night, as on file in production (rules 177–183). */
function addCompline(raw) {
  return [1, 0, 2, 3, 4, 5, 6].map(day => raw.prepare(
    `INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type, languages)
     VALUES (?, ?, '20:50', '21:30', 'Small Compline - Online', 'prayer', '["English"]') RETURNING id`).get(DOONSIDE, day).id);
}
const HIATUS = {
  kind: 'poster', written_in: 'English', other_parish: null, notes: [], services: [],
  details: { address: '', phone: '', email: '', website: '' },
  events: [
    ev({ title: 'Small Compline', date: '2030-12-07', end_date: '2031-01-31', cancelled: true, start_time: null,
      event_type: 'prayer', description: 'A summer break; back in February for youth month.',
      notes: [{ field: 'end_date', text: 'Printed only as “back February 2031”.' }] }),
  ],
};

test('a break in a nightly service is matched to its line, and published once confirmed as a break on every night of it', async () => {
  const f = fresh({ role: 'editor' });
  const nights = addCompline(f.raw);
  const draft = await readAt(f, DOONSIDE, HIATUS);
  const [card] = draft.cards;
  assert.deepEqual([card.occurrence, card.cancelled, card.title, card.start_time, card.date, card.end_date],
    [`${Math.min(...nights)}:2030-12-07`, 1, 'Small Compline - Online', '20:50', '2030-12-07', '2031-01-31'],
    'the service as the timetable has it, off from its first day to its last');
  assert.ok(!card.read_fields.includes('start_time'), 'its time is the timetable’s, not the notice’s');
  const breaks = () => f.raw.prepare('SELECT * FROM schedule_breaks ORDER BY schedule_id').all();
  const events = () => f.raw.prepare('SELECT COUNT(*) n FROM events').get().n;
  const before = events();

  const unconfirmed = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(unconfirmed.status, 400);
  assert.match(unconfirmed.body.error, /Confirm the break/);
  assert.deepEqual(breaks(), []);

  await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { cancelled: 2, description: '' });
  const why = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(why.status, 400, 'each date shows the reason, so it needs one');
  assert.match(why.body.error, /Say why/);

  await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { description: 'Back in February for youth month.' });
  const done = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(done.status, 201);
  assert.deepEqual([done.body.on_break.added, done.body.remaining], [7, 0]);
  const rows = breaks();
  assert.deepEqual(rows.map(b => b.schedule_id), [...nights].sort((a, b) => a - b), 'every night of the line');
  assert.ok(rows.every(b => b.parish_id === DOONSIDE && b.from_date === '2030-12-07' && b.to_date === '2031-01-31'
    && b.note === 'Back in February for youth month.' && b.updated_by === 'dev'));
  assert.equal(events(), before, 'never a one-off beside it');
  const other = f.raw.prepare("SELECT COUNT(*) n FROM schedule_breaks WHERE schedule_id NOT IN (SELECT id FROM schedules WHERE title = 'Small Compline - Online')").get().n;
  assert.equal(other, 0, 'the Sunday Liturgy is not on a break');

  // The same notice again: nothing new, the nights are on that break already.
  const again = await readAt(f, DOONSIDE, HIATUS);
  await f.call('PATCH', `/api/admin/draft-events/${again.cards[0].id}`, { cancelled: 2 });
  const twice = await f.call('POST', `/api/admin/draft-events/${again.cards[0].id}/publish`, {});
  assert.deepEqual([twice.status, twice.body.on_break.added], [201, 0]);
  assert.equal(breaks().length, 7);
});

test('a break read at no parish is matched to the service once its parish is picked', async () => {
  // An owner's forward starts at no parish (routes/ingest.mjs parishFor), and
  // SPP's notice never names the parish: Kevin picks it, or sends "/spp".
  const f = fresh({ role: 'owner' });
  const nights = addCompline(f.raw);
  const read = await readAt(f, '_unassigned', HIATUS);
  assert.deepEqual([read.cards[0].occurrence, read.cards[0].cancelled], [null, 1]);
  const moved = await f.call('PATCH', `/api/admin/drafts/${read.id}`, { parish_id: DOONSIDE });
  assert.equal(moved.status, 200);
  const card = moved.body.cards[0];
  assert.deepEqual([card.occurrence, card.title, card.start_time, card.end_date],
    [`${Math.min(...nights)}:2030-12-07`, 'Small Compline - Online', '20:50', '2031-01-31']);
});

test('a break is never a guess between two lines, and is another parish’s to set on theirs', async () => {
  // Two complines of the name, morning and evening, and no time printed: neither.
  const two = [
    { id: 1, parish_id: 'p', day_of_week: 3, start_time: '07:00', title: 'Small Compline', event_type: 'prayer', active: 1 },
    { id: 2, parish_id: 'p', day_of_week: 3, start_time: '20:00', title: 'Small Compline', event_type: 'prayer', active: 1 },
  ];
  const read = (o) => ({ events: [{ title: 'Compline', date: '2030-12-07', end_date: '2031-01-31', cancelled: 1, event_type: 'prayer', ...o }] });
  assert.equal(matchOccurrences(read({ start_time: null }), two).events[0].occurrence, null);
  assert.equal(matchOccurrences(read({ start_time: '20:00' }), two).events[0].occurrence, '2:2030-12-07', 'its time says which');
  // A service with no date in the break is not what it is off from.
  assert.equal(matchOccurrences(read({ start_time: '20:00', date: '2030-12-08', end_date: '2030-12-09' }), two).events[0].occurrence, null);
  // Read where no such service is on file: nothing to put on a break.
  const f = fresh({ role: 'parish', parishIds: [DOONSIDE] });
  const card = (await readAt(f, DOONSIDE, HIATUS)).cards[0];
  assert.deepEqual([card.occurrence, card.cancelled], [null, 1]);
  await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { cancelled: 2 });
  const loose = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(loose.status, 400);
  assert.match(loose.body.error, /^Nothing on file to cancel/);
  // Pointed by hand at another parish's rule: refused, and nothing written.
  const theirs = f.raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type)
    VALUES (?, 1, '20:50', 'Small Compline', 'prayer') RETURNING id`).get(PUNCHBOWL).id;
  await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { occurrence: `${theirs}:2030-12-07` });
  const refused = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(refused.status, 400);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM schedule_breaks').get().n, 0);
});

test('a cancellation a person says is still on publishes as an ordinary date; one on a combined date is refused', async () => {
  const f = fresh({ role: 'editor' });
  const { sun } = addRookwood(f.raw);
  const draft = await readAt(f, ROOKWOOD, CALLED_OFF);
  const off = draft.cards[1];
  const override = () => f.raw.prepare('SELECT * FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?').get(sun, '2030-11-10');

  // Combined into another event that day: the combine says where it is held.
  const other = f.raw.prepare(`INSERT INTO events (parish_id, title, start_utc, event_type, status, source_adapter)
    VALUES (?, 'Deanery Liturgy', '2030-11-09T21:00:00Z', 'liturgy', 'approved', 'admin') RETURNING id`).get(ROOKWOOD).id;
  f.raw.prepare(`INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind, combined_into_event_id)
    VALUES (?, '2030-11-10', 'combined', ?)`).run(sun, other);
  await f.call('PATCH', `/api/admin/draft-events/${off.id}`, { cancelled: 2 });
  const refused = await f.call('POST', `/api/admin/draft-events/${off.id}/publish`, {});
  assert.equal(refused.status, 409);
  assert.equal(override().kind, 'combined');
  f.raw.prepare('DELETE FROM schedule_overrides WHERE schedule_id = ?').run(sun);

  // "It is still on": an ordinary date of its service, with what the card says.
  await f.call('PATCH', `/api/admin/draft-events/${off.id}`, { cancelled: 0 });
  const on = await f.call('POST', `/api/admin/draft-events/${off.id}/publish`, {});
  assert.equal(on.status, 201);
  assert.deepEqual([on.body.cancelled, on.body.event.status], [false, 'approved']);
  assert.deepEqual([override().kind, override().patch_description], ['modified', 'Father is away.']);
});

// ── an event at another parish: theirs, with this parish taking part ──
//
// St Andrew, Gladesville's November programme listed St Nectarios, Burwood's
// feast "at St Nectarios Church, Burwood". Read at Gladesville it was
// Gladesville's own event at a place of that name, and was moved to Burwood by
// hand (Kevin, 3 Nov 2026). (2030, so no date has passed whenever this runs.)

const SAG = 'greek-standrew-gladesville';
const SBU = 'greek-stnectarios-burwood';

function addGladesvilleBurwood(raw) {
  const parish = raw.prepare(`INSERT INTO parishes (id, name, jurisdiction, address, lat, lng, timezone)
    VALUES (?, ?, 'greek', ?, ?, ?, 'Australia/Sydney')`);
  parish.run(SAG, 'St Andrew, Gladesville', '20 Wharf Rd Gladesville, NSW, 2111', -33.8348, 151.1265);
  parish.run(SBU, 'St Nectarios, Burwood', '26 Railway Parade Burwood NSW 2134', -33.8777, 151.1045);
  const rule = (pid, day, start, end, title, type) => raw.prepare(
    `INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`).get(pid, day, start, end, title, type).id;
  return {
    sagSunday: rule(SAG, 0, '07:30', '10:30', 'Matins and Liturgy', 'liturgy'),
    sbuSeniors: rule(SBU, 4, '10:00', '12:00', "Seniors' Group", 'social'),
  };
}

/** One of Burwood's own events, as Kevin's SQL left the 9 Nov feast: Burwood's, Gladesville taking part. */
function burwoodFeast(raw, { at = '2030-11-08T20:00:00.000Z', title = 'Feast of St Nectarios' } = {}) {
  return raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, end_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', ?, ?, '2030-11-08T23:30:00.000Z', 'feast', 'approved', 'headless') RETURNING id`).get(SBU, title, at).id;
}

const GLADESVILLE_NOV = (events) => ({
  kind: 'poster', written_in: 'English', other_parish: null, notes: [], services: [],
  details: { address: '', phone: '', email: '', website: '' },
  events: events.map(e => ({ feast: '', weekday_printed: null, year_printed: true, end_time: null, end_date: '',
    languages: [], description: null, notes: [], ...e })),
});
const FEAST_AT_BURWOOD = { title: 'Feast of St Nectarios', date: '2030-11-09', weekday_printed: 'Saturday',
  start_time: '07:30', end_time: '10:30', event_type: 'feast', venue: 'St Nectarios Church, Burwood' };

test('an event the poster puts at another parish on file is theirs: the one already there is joined, nothing new made', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  // Somebody else already takes part: joining must not take them off.
  f.raw.prepare('INSERT INTO event_parishes (event_id, parish_id) VALUES (?, ?)').run(feast, ELIAS);

  const read = await readAt(f, SAG, GLADESVILLE_NOV([FEAST_AT_BURWOOD]));
  const card = read.cards[0];
  assert.deepEqual([card.host_parish_id, card.host_event_id], [SBU, feast]);
  assert.equal(card.location_override, null, 'the venue named their church: it is theirs, not a place of its own');
  assert.ok(card.read_notes.some(n => n.field === 'host_parish_id' && /St Nectarios Church, Burwood/.test(n.text)));
  assert.ok(card.read_notes.some(n => n.field === 'replaces' && /^Check replaced services/.test(n.text)),
    'what it replaces at Gladesville is asked about');
  assert.deepEqual(card.replaces, [], 'nothing of Gladesville’s on a Saturday morning to tick');
  assert.deepEqual(card.languages, [], 'no language guessed for another parish’s service');

  const count = () => f.raw.prepare('SELECT COUNT(*) n FROM events').get().n;
  const before = count();
  const r = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(r.status, 201);
  assert.equal(r.body.joined, true);
  assert.equal(r.body.event.id, feast);
  assert.deepEqual(r.body.event.additional_parishes.sort(), [ELIAS, SAG].sort());
  assert.equal(count(), before, 'nothing new');
  assert.deepEqual(f.raw.prepare('SELECT title, start_utc, poster_path FROM events WHERE id = ?').get(feast),
    { title: 'Feast of St Nectarios', start_utc: '2030-11-08T20:00:00.000Z', poster_path: null },
    'Burwood’s event stays as Burwood has it');
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM drafts WHERE id = ?').get(read.id).n, 0, 'the card took its draft with it');
  assert.ok(f.bucket.deleted.includes(read.poster_path.slice(1)), 'and the poster, which nothing published carries');
});

test('not on file there yet, it is added THERE, with this parish taking part and the poster on it', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const read = await readAt(f, SAG, GLADESVILLE_NOV([{ ...FEAST_AT_BURWOOD, title: 'Great Vespers', feast: 'St Nectarios',
    date: '2030-11-08', weekday_printed: 'Friday', start_time: '19:00', end_time: '21:00', event_type: 'prayer',
    languages: ['Greek'], venue: 'St Nectarios Greek Orthodox Church, 26 Railway Parade, Burwood NSW 2134' }]));
  const card = read.cards[0];
  assert.deepEqual([card.host_parish_id, card.host_event_id], [SBU, null]);
  const r = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(r.status, 201);
  const ev = r.body.event;
  assert.deepEqual([ev.parish_id, ev.title, ev.feast, ev.start_utc, ev.location_override, ev.location_parish_id],
    [SBU, 'Great Vespers', 'St Nectarios', '2030-11-08T08:00:00.000Z', null, null], 'at their own church, on their clock');
  assert.deepEqual(ev.additional_parishes, [SAG]);
  assert.equal(ev.poster_path, read.poster_path);
});

test('this parish’s own service at that time is ticked as replaced, and so is theirs that it is', async () => {
  const f = fresh({ role: 'owner' });
  const { sagSunday } = addGladesvilleBurwood(f.raw);
  const sbuSunday = f.raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type)
    VALUES (?, 0, '07:30', '11:00', 'Matins and Divine Liturgy', 'liturgy') RETURNING id`).get(SBU).id;
  const read = await readAt(f, SAG, GLADESVILLE_NOV([{ title: 'Matins and Divine Liturgy', feast: 'Sunday after St Nectarios',
    date: '2030-11-10', weekday_printed: 'Sunday', start_time: '07:30', end_time: '11:00', event_type: 'liturgy',
    languages: ['Greek', 'English'], venue: 'St Nectarios, Burwood' }]));
  const card = read.cards[0];
  assert.equal(card.occurrence, null, 'not Gladesville’s own Sunday with a venue');
  assert.deepEqual(card.replaces, [`${sbuSunday}:2030-11-10`, `${sagSunday}:2030-11-10`]);
  assert.ok(card.read_notes.some(n => /Gladesville’s own 7:30am Matins and Liturgy/.test(n.text)));
  assert.ok(!card.read_notes.some(n => /^Check replaced services/.test(n.text)), 'ticked says it instead');

  const r = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(r.status, 201);
  const ov = (sid) => f.raw.prepare('SELECT kind, combined_into_event_id FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?')
    .get(sid, '2030-11-10');
  assert.deepEqual(ov(sagSunday), { kind: 'combined', combined_into_event_id: r.body.event.id }, 'Gladesville’s Sunday points at it');
  assert.deepEqual(ov(sbuSunday), { kind: 'combined', combined_into_event_id: r.body.event.id }, 'and it is shown once at Burwood');
});

test('ticking or saying nothing is replaced answers the prompt', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const read = await readAt(f, SAG, GLADESVILLE_NOV([FEAST_AT_BURWOOD]));
  const r = await f.call('PATCH', `/api/admin/draft-events/${read.cards[0].id}`, { replaces: null });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.read_notes.filter(n => n.field === 'replaces'), []);
  assert.equal(r.body.host_parish_id, SBU, 'still theirs');
});

test('a parish contact joins another parish’s event as their own, and cannot add one there', async () => {
  const f = fresh({ role: 'parish', parishIds: [SAG] });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  const join = await readAt(f, SAG, GLADESVILLE_NOV([FEAST_AT_BURWOOD]));
  // Another parish ticked as well is not theirs to add: an ask, as any combine.
  await f.call('PATCH', `/api/admin/draft-events/${join.cards[0].id}`, { also_at: [ELIAS] });
  const no = await f.call('POST', `/api/admin/draft-events/${join.cards[0].id}/publish`, {});
  assert.equal(no.status, 403);
  assert.equal(no.body.proposable, true);
  const yes = await f.call('POST', `/api/admin/draft-events/${join.cards[0].id}/publish`, { propose: 'Deanery feast' });
  assert.equal(yes.status, 201);
  assert.deepEqual(yes.body.event.additional_parishes, [SAG], 'their own half now');
  const ask = f.raw.prepare('SELECT payload FROM admin_proposals WHERE id = ?').get(yes.body.proposal_id);
  assert.deepEqual(JSON.parse(ask.payload).additive_parish_ids.sort(), [ELIAS, SAG].sort(), 'the whole state, for the owner');

  f.raw.prepare('DELETE FROM events WHERE id = ?').run(feast);
  const make = await readAt(f, SAG, GLADESVILLE_NOV([FEAST_AT_BURWOOD]));
  assert.equal(make.cards[0].host_event_id, null);
  await f.call('PATCH', `/api/admin/draft-events/${make.cards[0].id}`, { languages: ['Greek'] });
  const refused = await f.call('POST', `/api/admin/draft-events/${make.cards[0].id}/publish`, {});
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /St Nectarios, Burwood is not one of your parishes/);
});

test('an event that has gone from their parish is said so, not joined', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  const read = await readAt(f, SAG, GLADESVILLE_NOV([FEAST_AT_BURWOOD]));
  f.raw.prepare("UPDATE events SET status = 'cancelled' WHERE id = ?").run(feast);
  const r = await f.call('POST', `/api/admin/draft-events/${read.cards[0].id}/publish`, {});
  assert.equal(r.status, 400);
  assert.equal(r.body.gone, true);
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM event_parishes WHERE event_id = ?').get(feast).n, 0);
});

test('the whole poster being theirs is a move, not taking part; and moving there makes it theirs outright', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const theirs = await readAt(f, SAG, { ...GLADESVILLE_NOV([FEAST_AT_BURWOOD]),
    other_parish: { name: 'Holy Church of St Nectarios', place: 'Burwood' } });
  assert.equal(theirs.read_parish.parish_id, SBU);
  assert.equal(theirs.cards[0].host_parish_id, null, 'Gladesville takes no part in Burwood’s own poster');

  const ours = await readAt(f, SAG, GLADESVILLE_NOV([FEAST_AT_BURWOOD]));
  assert.equal(ours.cards[0].host_parish_id, SBU);
  const moved = (await f.call('PATCH', `/api/admin/drafts/${ours.id}`, { parish_id: SBU })).body;
  assert.deepEqual([moved.cards[0].host_parish_id, moved.cards[0].host_event_id], [null, null]);
});

// ── an event at this parish's own church, already on file ──
//
// Burwood's own November poster gives its 9 Nov feast, which Burwood already
// has on file (put up by hand, or published from an earlier read). Read at
// Burwood it was a second feast beside the first (Kevin, 3 Nov 2026).

const BURWOOD_NOV = (events) => GLADESVILLE_NOV(events.map(({ venue, ...e }) => e));

test('a poster’s event this parish already has on file is that one: filled in on Publish, not made twice', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  // As printed: "at St Nectarios Church, Burwood" — its own church, so at home.
  const read = await readAt(f, SBU, GLADESVILLE_NOV([{ ...FEAST_AT_BURWOOD, start_time: '07:00', feast: 'St Nectarios of Aegina',
    description: 'Hierarchical Divine Liturgy, then lunch in the hall.' }]));
  const card = read.cards[0];
  assert.deepEqual([card.host_parish_id, card.host_event_id], [SBU, feast], 'its own, on file');
  assert.equal(card.location_override, null, 'its own church by name is home, not a place of its own');
  assert.ok(card.read_notes.some(n => n.field === 'host_event_id' && /Already on file here: 7:00am Feast of St Nectarios/.test(n.text)));
  assert.ok(!card.read_notes.some(n => n.field === 'replaces'), 'nothing to ask about what it replaces');

  const count = () => f.raw.prepare('SELECT COUNT(*) n FROM events').get().n;
  const before = count();
  const r = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(r.status, 201);
  assert.equal(r.body.on_file, true);
  assert.equal(count(), before, 'nothing new');
  assert.deepEqual(f.raw.prepare('SELECT title, start_utc, end_utc, feast, description, poster_path FROM events WHERE id = ?').get(feast), {
    title: 'Feast of St Nectarios', start_utc: '2030-11-08T20:00:00.000Z', end_utc: '2030-11-08T23:30:00.000Z',
    feast: 'St Nectarios of Aegina', description: 'Hierarchical Divine Liturgy, then lunch in the hall.',
    poster_path: read.poster_path,
  }, 'the poster and what it was missing; its title and times as they were');
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM event_parishes WHERE event_id = ?').get(feast).n, 0, 'nobody set as taking part');
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM drafts WHERE id = ?').get(read.id).n, 0);
  assert.deepEqual(f.bucket.deleted, [], 'the poster is on the event now');
});

test('on file at another time, the card says so and Publish keeps the time on file; what it has stays', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  f.raw.prepare("UPDATE events SET poster_path = '/posters/old.png', description = 'As put up by hand.' WHERE id = ?").run(feast);
  const read = await readAt(f, SBU, BURWOOD_NOV([{ ...FEAST_AT_BURWOOD, description: 'From the poster.' }]));
  const card = read.cards[0];
  assert.equal(card.host_event_id, feast, 'the same feast, at 7:30 rather than 7:00');
  assert.ok(card.read_notes.some(n => n.field === 'host_event_id'
    && /poster says 7:30am; publishing keeps 7:00am/.test(n.text)));
  const r = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.filled, []);
  assert.deepEqual(f.raw.prepare('SELECT start_utc, description, poster_path FROM events WHERE id = ?').get(feast),
    { start_utc: '2030-11-08T20:00:00.000Z', description: 'As put up by hand.', poster_path: '/posters/old.png' });
  assert.ok(f.bucket.deleted.includes(read.poster_path.slice(1)), 'the new poster, which nothing carries, goes');
});

test('picked on the card, the draft’s poster goes on in place of the one on file, and the old one goes', async () => {
  // Kevin, 1 Dec 2026: the card shows both posters and a person picks which
  // stays. The pick names the event, so it is that event's and no other's.
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  f.raw.prepare("UPDATE events SET poster_path = '/posters/old.png', description = 'As put up by hand.' WHERE id = ?").run(feast);
  const read = await readAt(f, SBU, BURWOOD_NOV([{ ...FEAST_AT_BURWOOD, description: 'From the poster.' }]));
  const card = read.cards[0];
  assert.equal(card.host_event_id, feast);
  assert.equal(card.replace_poster_of, null, 'a read never picks');

  const bad = await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { replace_poster_of: 'the new one' });
  assert.equal(bad.status, 400);
  const picked = await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { replace_poster_of: feast });
  assert.equal(picked.status, 200);
  assert.equal(picked.body.replace_poster_of, feast);

  const r = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(r.status, 201);
  assert.equal(r.body.on_file, true);
  assert.deepEqual(r.body.filled, ['poster_path']);
  assert.deepEqual(f.raw.prepare('SELECT start_utc, description, poster_path FROM events WHERE id = ?').get(feast),
    { start_utc: '2030-11-08T20:00:00.000Z', description: 'As put up by hand.', poster_path: read.poster_path },
    'the new poster; everything else as it was');
  assert.ok(f.bucket.deleted.includes('posters/old.png'), 'the old poster, which nothing shows now, goes');
  assert.ok(!f.bucket.deleted.includes(read.poster_path.slice(1)), 'the new one stays: the event shows it');
});

test('a pick for another event keeps the poster on file', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  f.raw.prepare("UPDATE events SET poster_path = '/posters/old.png' WHERE id = ?").run(feast);
  const read = await readAt(f, SBU, BURWOOD_NOV([FEAST_AT_BURWOOD]));
  const card = read.cards[0];
  // Picked when the card was matched to something else, since rematched.
  await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { replace_poster_of: feast + 1000 });
  const r = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.filled, []);
  assert.equal(f.raw.prepare('SELECT poster_path FROM events WHERE id = ?').get(feast).poster_path, '/posters/old.png');
  assert.ok(!f.bucket.deleted.includes('posters/old.png'));
});

test('something else that day is not it, and "not that one" makes it the parish’s own new event', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  burwoodFeast(f.raw, { title: 'Parish Fete' });
  const other = await readAt(f, SBU, BURWOOD_NOV([{ ...FEAST_AT_BURWOOD, start_time: '18:00', end_time: '20:00',
    title: 'Youth Night', event_type: 'youth' }]));
  assert.equal(other.cards[0].host_event_id, null, 'a different event, not the fete');

  const feast = burwoodFeast(f.raw);
  const read = await readAt(f, SBU, BURWOOD_NOV([FEAST_AT_BURWOOD]));
  const card = read.cards[0];
  assert.equal(card.host_event_id, feast);
  const r = await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { host_parish_id: null, host_event_id: null, languages: ['Greek'] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.read_notes.filter(n => n.field === 'host_event_id'), []);
  const made = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(made.status, 201);
  assert.notEqual(made.body.event.id, feast);
  assert.equal(made.body.event.parish_id, SBU);
});

test('gone since the read: said so, not filled in', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  const read = await readAt(f, SBU, BURWOOD_NOV([FEAST_AT_BURWOOD]));
  f.raw.prepare("UPDATE events SET status = 'cancelled' WHERE id = ?").run(feast);
  const r = await f.call('POST', `/api/admin/draft-events/${read.cards[0].id}/publish`, {});
  assert.equal(r.status, 400);
  assert.equal(r.body.gone, true);
  assert.equal(f.raw.prepare('SELECT poster_path FROM events WHERE id = ?').get(feast).poster_path, null);
});

test('moving a draft: the old parish’s event on file goes, and another parish’s it joined is its own on file', async () => {
  const f = fresh({ role: 'editor' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  const own = await readAt(f, SBU, BURWOOD_NOV([FEAST_AT_BURWOOD]));
  const away = (await f.call('PATCH', `/api/admin/drafts/${own.id}`, { parish_id: SAG })).body;
  assert.deepEqual([away.cards[0].host_parish_id, away.cards[0].host_event_id], [null, null], 'found at Burwood, not Gladesville');

  const joined = await readAt(f, SAG, GLADESVILLE_NOV([FEAST_AT_BURWOOD]));
  const there = (await f.call('PATCH', `/api/admin/drafts/${joined.id}`, { parish_id: SBU })).body;
  assert.deepEqual([there.cards[0].host_parish_id, there.cards[0].host_event_id], [SBU, feast]);
  const r = await f.call('POST', `/api/admin/draft-events/${there.cards[0].id}/publish`, {});
  assert.equal(r.status, 201);
  assert.equal(r.body.on_file, true, 'filled in, not joined by its own parish');
});

// ── a service and its own dates, off one poster ──

/**
 * St Emilia's Mums Group's poster at St Nicholas, Punchbowl (5 Nov 2026):
 * the group, now on the first Friday of every month at the youth centre
 * across the road, and this month's meeting, a coaster workshop. The group
 * was not on the timetable, so the workshop could only be a one-off: Kevin
 * added the group, threw the draft away and read the poster again to get
 * the 6th onto it. (2030: 1 November 2030 is a first Friday.)
 */
const MUMS_GROUP = (event = {}) => ({
  kind: 'poster', written_in: 'English', other_parish: null, notes: [],
  details: { address: '', phone: '', email: '', website: '' },
  services: [{ title: 'St Emilia’s Mums Group', every: 'first Friday of each month', day: 'Friday', start_time: '10:00',
    end_time: '', weeks: ['first'], languages: [], event_type: 'social',
    venue: 'Antiochian Youth Centre, 8 Henry St, Punchbowl NSW 2234',
    description: 'A mums group on the first Friday of each month. All mums welcome, and stay-at-home dads too.',
    starts: '', until: '', notes: [] }],
  events: [{ title: 'Coaster-making Workshop', feast: '', date: '2030-11-01', weekday_printed: 'Friday', year_printed: true,
    after: '', start_time: '10:00', end_time: null, end_date: '', event_type: 'social', languages: [],
    venue: 'Antiochian Youth Centre, 8 Henry St, Punchbowl NSW 2234',
    description: 'This month: make your own sparkly coaster. All mums welcome.', notes: [], ...event }],
});

test('a dated meeting of a service the same poster gives is linked to that service, before it is on the timetable', async () => {
  const f = fresh({ role: 'editor' });
  const draft = await readAt(f, PUNCHBOWL, MUMS_GROUP());
  const [svc] = draft.read_services;
  assert.equal(svc.key, 's1');
  assert.equal(svc.location_override, 'Antiochian Youth Centre, 8 Henry St, Punchbowl NSW 2234', 'where it is held every time');
  const card = draft.cards[0];
  assert.equal(card.occurrence, 'new:s1:2030-11-01');
  // The group's name, with the day's own under it — not "Coaster-making Workshop" in its place.
  assert.deepEqual([card.title, card.feast, card.event_type], ['St Emilia’s Mums Group', 'Coaster-making Workshop', 'social']);

  // Nothing publishes it half-linked, as a one-off beside the group.
  const early = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(early.status, 409);
  assert.equal(early.body.unlinked, true);
  assert.equal(f.raw.prepare("SELECT COUNT(*) n FROM events WHERE parish_id = ? AND title LIKE '%Mums%'").get(PUNCHBOWL).n, 0);

  // What the editor does at Publish: add the group (without the poster,
  // which is the 1st's), link the card to it, publish the card onto it.
  const rule = await f.call('POST', '/api/admin/schedules', {
    parish_id: PUNCHBOWL, title: svc.title, day_of_week: svc.day_of_week, start_time: svc.start_time,
    event_type: svc.event_type, week_of_month: svc.week_of_month, description: svc.description,
    location_override: svc.location_override, poster_path: null });
  assert.equal(rule.status, 201);
  const rid = rule.body.id;
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { occurrence: `${rid}:2030-11-01` })).status, 200);
  const pub = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(pub.status, 201);
  assert.equal(pub.body.occurrence, true);
  const o = f.raw.prepare('SELECT * FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?').get(rid, '2030-11-01');
  assert.equal(o.patch_feast, 'Coaster-making Workshop');
  assert.equal(o.patch_title, null, 'the group’s own name, as the rule has it');
  assert.equal(o.patch_poster_path, draft.poster_path, 'the poster is the 1st’s');
  assert.match(o.patch_description, /sparkly coaster/);
  const r = f.raw.prepare('SELECT poster_path, location_override FROM schedules WHERE id = ?').get(rid);
  assert.deepEqual([r.poster_path, r.location_override], [null, 'Antiochian Youth Centre, 8 Henry St, Punchbowl NSW 2234']);
});

test('next month, the group on file: its date is matched to the rule, not to the poster’s copy of it', async () => {
  const f = fresh({ role: 'editor' });
  const rid = f.raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type, week_of_month)
    VALUES (?, 5, '10:00', 'St Emilia’s Mums Group', 'social', 'first') RETURNING id`).get(PUNCHBOWL).id;
  const draft = await readAt(f, PUNCHBOWL, MUMS_GROUP({ title: 'Christmas Ornaments', date: '2030-12-06', weekday_printed: 'Friday' }));
  assert.equal(draft.cards[0].occurrence, `${rid}:2030-12-06`);
  assert.deepEqual([draft.cards[0].title, draft.cards[0].feast], ['St Emilia’s Mums Group', 'Christmas Ornaments']);
});

test('a date that is not one of the proposed service’s, or a run of days, is not linked to it', () => {
  const services = [{ key: 's1', title: 'Mums Group', day_of_week: 5, start_time: '10:00', week_of_month: 'first', event_type: 'social' }];
  const read = matchOccurrences({ services, events: [
    { title: 'Coaster-making Workshop', date: '2030-11-08', start_time: '10:00', event_type: 'social' },
    { title: 'Mums Group', date: '2030-11-01', start_time: '10:00', event_type: 'social' },
    { title: 'Mums Group camp', date: '2030-12-06', end_date: '2030-12-07', start_time: '10:00', event_type: 'social' },
    { title: 'Bible study', date: '2030-12-06', start_time: '10:00', event_type: 'talk', feast: 'Romans 8' },
  ] }, []);
  assert.deepEqual(read.events.map(e => e.occurrence), [null, 'new:s1:2030-11-01', null, 'new:s1:2030-12-06'],
    'the second Friday is not a first; a run of days never is');
  // A card with a subtitle of its own keeps its name: it would lose one or the other.
  assert.deepEqual([read.events[3].title, read.events[3].feast], ['Bible study', 'Romans 8']);
  // A service without its key (an older draft) is never a target.
  const old = matchOccurrences({ services: [{ ...services[0], key: undefined }],
    events: [{ title: 'Mums Group', date: '2030-11-01', start_time: '10:00', event_type: 'social' }] }, []);
  assert.equal(old.events[0].occurrence, null);
});

test('a card’s link to a service still to be added is a link the autosave takes, and nothing else like it', async () => {
  const f = fresh({ role: 'editor' });
  const draft = await readAt(f, PUNCHBOWL, MUMS_GROUP());
  const id = draft.cards[0].id;
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${id}`, { occurrence: 'new:s1:2030-11-01' })).status, 200);
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${id}`, { occurrence: 'new:s 1:2030-11-01' })).body.field, 'occurrence');
  assert.equal((await f.call('PATCH', `/api/admin/draft-events/${id}`, { occurrence: 'new:2030-11-01' })).body.field, 'occurrence');
  // Saving the services back keeps each one's key, which its cards point at.
  const put = await f.call('PUT', `/api/admin/drafts/${draft.id}/services`, { services: draft.read_services });
  assert.equal(put.body.read_services[0].key, 's1');
});

// ── a parish chosen by hand: matched there, as a read there would be ──
//
// A WhatsApp forward from somebody who may edit every parish starts at no
// parish, and stays there when the poster does not say whose it is. Read
// against no timetable, nothing on it was matched to anything, and choosing
// the parish by hand matched nothing either (Kevin, 25 Nov 2026). Moving the
// draft now squares its cards with the parish chosen (draft-read.mjs
// squareMoved), without reading the poster again.

const NOWHERE = '_unassigned';
/** What a card is, for comparing a read at a parish with one moved there. */
const squared = (c) => ({
  occurrence: c.occurrence, title: c.title, feast: c.feast, event_type: c.event_type,
  start_time: c.start_time, end_time: c.end_time, languages: c.languages, location_override: c.location_override,
  host_parish_id: c.host_parish_id, host_event_id: c.host_event_id, replaces: c.replaces,
  read_fields: [...c.read_fields].sort(), read_notes: [...c.read_notes].sort((a, b) => `${a.field}${a.text}`.localeCompare(`${b.field}${b.text}`)),
});
const move = async (f, draft, parishId) => {
  const r = await f.call('PATCH', `/api/admin/drafts/${draft.id}`, { parish_id: parishId });
  assert.equal(r.status, 200);
  return r.body;
};

test('a programme read at no parish is matched to the timetable of the parish chosen, as a read there is', async () => {
  const f = fresh({ role: 'owner' });
  const { sat, sun } = addRookwood(f.raw);
  const there = await readAt(f, ROOKWOOD, PROGRAMME);
  const nowhere = await readAt(f, NOWHERE, PROGRAMME);
  assert.deepEqual(nowhere.cards.map(c => c.occurrence), [null, null, null, null], 'no timetable to match');

  const moved = await move(f, nowhere, ROOKWOOD);
  assert.deepEqual(moved.cards.map(c => c.occurrence),
    [`${sat}:2030-11-02`, `${sun}:2030-11-03`, `${sun}:2030-11-10`, null]);
  assert.deepEqual(moved.cards.map(squared), there.cards.map(squared), 'card for card what the read at Rookwood gave');
  // A date of a service has its service's end: not the guess made with no timetable to go by.
  assert.ok(nowhere.cards[2].read_notes.some(n => n.field === 'end_time') || nowhere.cards[2].end_time === '11:00');
  assert.ok(!moved.cards.slice(0, 3).some(c => c.read_notes.some(n => /usually runs/.test(n.text))));
});

test('what somebody typed before choosing the parish stays; a card added by hand, or a draft with no read, is not matched', async () => {
  const f = fresh({ role: 'owner' });
  const { sat, sun } = addRookwood(f.raw);
  const nowhere = await readAt(f, NOWHERE, PROGRAMME);
  await f.call('PATCH', `/api/admin/draft-events/${nowhere.cards[0].id}`, { title: 'Saturday Liturgy', event_type: 'feast' });
  await f.call('PATCH', `/api/admin/draft-events/${nowhere.cards[1].id}`, { end_time: '10:45' });
  const added = (await f.call('POST', `/api/admin/drafts/${nowhere.id}/events`,
    { title: 'Orthros & Divine Liturgy', date: '2030-11-17', start_time: '08:00', event_type: 'liturgy' })).body;

  const moved = await move(f, nowhere, ROOKWOOD);
  const [first, second] = moved.cards;
  assert.equal(first.occurrence, `${sat}:2030-11-02`, 'linked all the same');
  assert.deepEqual([first.title, first.feast, first.event_type], ['Saturday Liturgy', 'Dionysios the Areopagite', 'feast'],
    'their name and kind, not the rule’s');
  assert.deepEqual([second.occurrence, second.end_time], [`${sun}:2030-11-03`, '10:45'], 'their end');
  assert.equal(moved.cards.find(c => c.id === added.id).occurrence, null, 'nothing read it, so nothing matches it');

  const typed = (await f.call('POST', '/api/admin/drafts', { parish_id: NOWHERE,
    card: { title: 'Orthros & Divine Liturgy', date: '2030-11-03', start_time: '08:00', event_type: 'liturgy' } })).body;
  assert.equal((await move(f, typed, ROOKWOOD)).cards[0].occurrence, null, 'a hand-typed draft is the person’s');
});

test('another parish’s feast asks what it replaces at the parish chosen: its own service ticked, unless somebody answered', async () => {
  const f = fresh({ role: 'owner' });
  const { sagSunday } = addGladesvilleBurwood(f.raw);
  const sbuSunday = f.raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type)
    VALUES (?, 0, '07:30', '11:00', 'Matins and Divine Liturgy', 'liturgy') RETURNING id`).get(SBU).id;
  const poster = GLADESVILLE_NOV([{ title: 'Matins and Divine Liturgy', feast: 'Sunday after St Nectarios',
    date: '2030-11-10', weekday_printed: 'Sunday', start_time: '07:30', end_time: '11:00', event_type: 'liturgy',
    languages: ['Greek', 'English'], venue: 'St Nectarios, Burwood' }]);
  const there = await readAt(f, SAG, poster);
  // At no parish nobody takes part in anything (Kevin, 3 Dec 2026: the card
  // said "Unassigned / Unknown Parish taking part"): the venue waits, as
  // printed, for the parish to be chosen.
  const nowhere = await readAt(f, NOWHERE, poster);
  assert.deepEqual([nowhere.cards[0].host_parish_id, nowhere.cards[0].replaces, nowhere.cards[0].location_override],
    [null, [], 'St Nectarios, Burwood']);

  const moved = (await move(f, nowhere, SAG)).cards[0];
  assert.deepEqual([moved.host_parish_id, moved.location_override], [SBU, null]);
  assert.deepEqual(moved.replaces, [`${sbuSunday}:2030-11-10`, `${sagSunday}:2030-11-10`]);
  assert.ok(moved.read_notes.some(n => /Gladesville’s own 7:30am Matins and Liturgy/.test(n.text)));
  assert.deepEqual(squared(moved), squared(there.cards[0]), 'as the read at Gladesville had it');

  // Said to replace nothing at one parish, and moved on: that is still the answer.
  const answered = await readAt(f, SAG, poster);
  await f.call('PATCH', `/api/admin/draft-events/${answered.cards[0].id}`, { replaces: null });
  assert.deepEqual((await move(f, answered, RYDE)).cards[0].replaces, []);

  // Moved on from a parish chosen wrongly: that parish's tick goes, and the
  // next one's own Sunday Liturgy, 9:00–11:30, is ticked in its place.
  const rydeSunday = f.raw.prepare('SELECT id FROM schedules WHERE parish_id = ? AND day_of_week = 0').get(RYDE).id;
  const wrong = await readAt(f, SAG, poster);
  const ryde = (await move(f, wrong, RYDE)).cards[0];
  assert.deepEqual(ryde.replaces, [`${sbuSunday}:2030-11-10`, `${rydeSunday}:2030-11-10`]);
  assert.ok(!ryde.read_notes.some(n => /Gladesville’s own/.test(n.text)), 'Gladesville’s Sunday is not Ryde’s');
  assert.ok(ryde.read_notes.some(n => /Ryde’s own 9:00am Sunday Divine Liturgy/.test(n.text)));
});

test('an event the parish chosen has on file is that one', async () => {
  const f = fresh({ role: 'owner' });
  addGladesvilleBurwood(f.raw);
  const feast = burwoodFeast(f.raw);
  const there = await readAt(f, SBU, BURWOOD_NOV([FEAST_AT_BURWOOD]));
  const moved = (await move(f, await readAt(f, NOWHERE, BURWOOD_NOV([FEAST_AT_BURWOOD])), SBU)).cards[0];
  assert.deepEqual([moved.host_parish_id, moved.host_event_id], [SBU, feast]);
  assert.deepEqual(squared(moved), squared(there.cards[0]));
});

// St George Cathedral, Redfern's Family Day Retreat, held at St Michael's
// Monastery, Goulburn, was on file from one WhatsApp forward. The next said it
// was postponed, named only the monastery, and stayed at no parish — "this is
// St Michael's event, and nothing like it is on file there", with "Unassigned /
// Unknown Parish taking part" (Kevin, 3 Dec 2026: "It should have matched St
// George Cathedral"). (2030, so no date has passed whenever this runs.)

const SGR = 'antiochian-stgeorge-redfern';
const SMG = 'antiochian-stmichaels-goulburn';
function addRetreat(raw) {
  raw.prepare(`INSERT INTO parishes (id, name, jurisdiction, address, lat, lng, timezone)
    VALUES (?, ?, 'antiochian', ?, ?, ?, 'Australia/Sydney')`).run(SMG, 'St. Michael’s Monastery, Antiochian Village, Goulburn',
    '13 Kenmore Street, Goulburn 2580 NSW, Australia', -34.7413863, 149.7278238);
  raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type)
    VALUES (?, 6, '17:00', '18:00', 'Vespers', 'vespers')`).run(SMG);
  // Where: at another parish — St George's own event, held at the monastery.
  return raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, description, start_utc, end_utc, event_type,
      status, mutation_type, location_parish_id, poster_path)
    VALUES (?, 'manual', 'Family Day Retreat', 'Please see the details of our Parish Day Retreat.', '2030-12-06T22:00:00.000Z',
      '2030-12-07T06:00:00.000Z', 'social', 'approved', 'headless', ?, '/posters/retreat.jpg') RETURNING id`).get(SGR, SMG).id;
}
const POSTPONED = GLADESVILLE_NOV([{ title: 'Family Day Retreat', feast: 'Nativity themed', date: '2030-12-07',
  weekday_printed: 'Saturday', cancelled: true, start_time: null, event_type: 'social',
  venue: 'St Michael’s Monastery, Antiochian Village, Goulburn',
  description: 'Activities for the whole family. Postponed; a new date will be announced.' }]);

test('a poster at no parish is whose event on file it is — held at the church its venue names — and nobody takes part meanwhile', async () => {
  const f = fresh({ role: 'owner' });
  const retreat = addRetreat(f.raw);
  const nowhere = await readAt(f, NOWHERE, POSTPONED);
  assert.deepEqual(nowhere.read_parish, { name: 'St George Cathedral, Redfern', place: null, parish_id: SGR },
    'St George’s, by its retreat on file at the monastery');
  const card = nowhere.cards[0];
  assert.deepEqual([card.host_parish_id, card.host_event_id, card.replaces],
    [null, null, []], 'not the monastery’s event, with nobody taking part');
  assert.equal(card.location_override, 'St Michael’s Monastery, Antiochian Village, Goulburn', 'the venue waits for the parish');

  const there = (await readAt(f, SGR, POSTPONED)).cards[0];
  const moved = (await move(f, nowhere, SGR)).cards[0];
  assert.deepEqual([moved.host_parish_id, moved.host_event_id, moved.location_override, moved.cancelled],
    [SGR, retreat, null, 1], 'St George’s own, on file');
  assert.equal(moved.start_time, '09:00', 'at the time on file: the poster gave none');
  assert.ok(!moved.read_fields.includes('start_time'), 'not “from poster”');
  assert.ok(moved.read_notes.some(n => n.field === 'host_event_id' && n.text === 'Already on file here: 9:00am Family Day Retreat.'));
  assert.ok(!moved.read_notes.some(n => n.field === 'replaces' || n.field === 'host_parish_id'), 'nothing to take part in');
  assert.deepEqual(squared(moved), squared(there), 'as the read at St George had it');

  // Nobody else’s that day names the poster’s parish: a word in common is not enough.
  const other = GLADESVILLE_NOV([{ title: 'Family Picnic', date: '2030-12-07', weekday_printed: 'Saturday',
    start_time: '12:00', event_type: 'social' }]);
  assert.equal((await readAt(f, NOWHERE, other)).read_parish, null);
});

test('a parish’s own event on file, called off: Publish cancels it once a person confirms, and nothing else of it changes', async () => {
  const f = fresh({ role: 'owner' });
  const retreat = addRetreat(f.raw);
  const card = (await readAt(f, SGR, POSTPONED)).cards[0];
  assert.deepEqual([card.host_parish_id, card.host_event_id, card.cancelled], [SGR, retreat, 1]);

  const early = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(early.status, 400);
  assert.match(early.body.error, /Confirm the cancellation/);
  assert.equal(f.raw.prepare('SELECT status FROM events WHERE id = ?').get(retreat).status, 'approved');

  await f.call('PATCH', `/api/admin/draft-events/${card.id}`, { cancelled: 2 });
  const r = await f.call('POST', `/api/admin/draft-events/${card.id}/publish`, {});
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.cancelled, r.body.event.id, r.body.event.status], [true, retreat, 'cancelled']);
  assert.deepEqual(f.raw.prepare(`SELECT title, description, start_utc, poster_path, location_parish_id FROM events WHERE id = ?`).get(retreat),
    { title: 'Family Day Retreat', description: 'Please see the details of our Parish Day Retreat.',
      start_utc: '2030-12-06T22:00:00.000Z', poster_path: '/posters/retreat.jpg', location_parish_id: SMG },
    'the tombstone, as Cancel on its card leaves it');
  // What called it off is its message, in place of the description (migration 044).
  assert.equal(f.raw.prepare('SELECT cancel_note FROM events WHERE id = ?').get(retreat).cancel_note,
    'Activities for the whole family. Postponed; a new date will be announced.');
  assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM events').get().n, 1, 'nothing new');

  // Somebody else’s event held at the monastery is theirs: joined, and not this parish’s to cancel.
  const g = fresh({ role: 'owner' });
  const theirs = addRetreat(g.raw);
  const joined = (await readAt(g, RYDE, POSTPONED)).cards[0];
  assert.deepEqual([joined.host_parish_id, joined.host_event_id], [SGR, theirs], 'St George’s, held at the monastery, not the monastery’s');
  await g.call('PATCH', `/api/admin/draft-events/${joined.id}`, { cancelled: 2 });
  const refused = await g.call('POST', `/api/admin/draft-events/${joined.id}/publish`, {});
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /^Nothing on file to cancel/);
  assert.equal(g.raw.prepare('SELECT status FROM events WHERE id = ?').get(theirs).status, 'approved');
});

test('an event after a service, read at no parish, starts when the chosen parish’s service ends, and is never its date', async () => {
  const f = fresh({ role: 'owner' });
  addEnglishLiturgy(f.raw);
  // As it came back on 3 Nov 2026: the Liturgy's kind, at the Liturgy's 6pm.
  const there = (await readAt(f, DOONSIDE, MOVIE_NIGHT({ event_type: 'liturgy' }))).cards[0];
  const nowhere = (await readAt(f, NOWHERE, MOVIE_NIGHT({ event_type: 'liturgy' })));
  assert.equal(nowhere.cards[0].follows, 'English Liturgy', 'what it follows is kept');
  assert.equal(nowhere.cards[0].start_time, '18:00', 'nothing to say when that ends');

  const moved = (await move(f, nowhere, DOONSIDE)).cards[0];
  assert.equal(moved.occurrence, null, 'not that Sunday’s Liturgy');
  assert.equal(moved.start_time, '19:30');
  assert.deepEqual(squared(moved), squared(there));

  // Worked out at one parish, worked out again at the next: "after the
  // evening Liturgy" is Doonside's 6pm, or Ryde's 5pm.
  const g = fresh({ role: 'owner' });
  addEnglishLiturgy(g.raw);
  g.raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type)
    VALUES (?, 0, '17:00', '18:00', 'English Liturgy', 'liturgy')`).run(RYDE);
  const evening = MOVIE_NIGHT({ after: 'evening Liturgy', start_time: null });
  const atDoonside = await readAt(g, DOONSIDE, evening);
  assert.equal(atDoonside.cards[0].start_time, '19:30');
  const atRyde = (await move(g, atDoonside, RYDE)).cards[0];
  assert.equal(atRyde.start_time, '18:00', 'when Ryde’s English Liturgy ends');
  assert.deepEqual(squared(atRyde), squared((await readAt(g, RYDE, evening)).cards[0]), 'as a read at Ryde has it');
});

test('a dated meeting of a service the poster proposes is linked to it at the parish chosen — or to its rule, once on file', async () => {
  const f = fresh({ role: 'owner' });
  const there = await readAt(f, PUNCHBOWL, MUMS_GROUP());
  const moved = await move(f, await readAt(f, NOWHERE, MUMS_GROUP()), PUNCHBOWL);
  assert.equal(moved.cards[0].occurrence, 'new:s1:2030-11-01');
  assert.deepEqual([moved.cards[0].title, moved.cards[0].feast], ['St Emilia’s Mums Group', 'Coaster-making Workshop']);
  assert.deepEqual(squared(moved.cards[0]), squared(there.cards[0]));

  const rid = f.raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type, week_of_month)
    VALUES (?, 5, '10:00', 'St Emilia’s Mums Group', 'social', 'first') RETURNING id`).get(PUNCHBOWL).id;
  const later = await move(f, await readAt(f, NOWHERE, MUMS_GROUP()), PUNCHBOWL);
  assert.equal(later.cards[0].occurrence, `${rid}:2030-11-01`);
});
