// Every link's calendar twin (.ics), through the real route and a real
// database (the seed): what a phone subscribed to St George's gets, what a
// timetable line's calendar holds, one date's file, and the links that are
// no calendar.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { serveCalendar, calendarPath, dateFileName, feedWindow, savedPath, listPath, BACK_DAYS, AHEAD_DAYS, SAVED_NAME } from './calendar.mjs';
import { tokenFor, newToken } from '../lib/calendar-links.mjs';
import { writeSaved } from '../lib/saved-items.mjs';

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
  _runSync() { const r = this.db.prepare(this.sql).run(...this.args); return { meta: { changes: r.changes } }; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args) }; }
  async first() { const r = this.db.prepare(this.sql).get(...this.args); return r === undefined ? null : r; }
  async run() { return this._runSync(); }
}

const SGR = 'antiochian-stgeorge-redfern';
const SMG = 'antiochian-stmichaelgabriel-ryde';
// Wednesday 30 September 2026, midday in Sydney.
const NOW = Date.parse('2026-09-30T02:00:00Z');

function fresh() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agora-ics-')), 'x.db');
  const raw = new Database(file);
  raw.exec(fs.readFileSync('d1/schema.sql', 'utf8'));
  raw.exec(fs.readFileSync('d1/seed-parishes.sql', 'utf8'));
  raw.prepare("UPDATE parishes SET acronym = 'SGR' WHERE id = ?").run(SGR);
  raw.prepare("UPDATE parishes SET acronym = 'SMG' WHERE id = ?").run(SMG);
  const env = { DB: new D1(raw), _raw: raw };
  const get = async (p) => {
    const res = await serveCalendar(new Request(`https://orthodoxy.au${p}`), env, {}, { now: NOW });
    return res ? { res, text: await res.clone().text() } : null;
  };
  return { raw, env, get };
}

const unfold = (text) => text.replace(/\r\n /g, '').split('\r\n');
/** Each VEVENT as { UID, SUMMARY, DTSTART, … }. */
function eventsOf(text) {
  const out = [];
  let cur = null;
  for (const line of unfold(text)) {
    if (line === 'BEGIN:VEVENT') cur = {};
    else if (line === 'END:VEVENT') { out.push(cur); cur = null; }
    else if (cur) { const i = line.indexOf(':'); cur[line.slice(0, i)] = line.slice(i + 1); }
  }
  return out;
}
const ruleId = (raw, parish, title) => raw.prepare('SELECT id FROM schedules WHERE parish_id = ? AND title = ?').get(parish, title).id;

test('only a link ending in .ics is a calendar', () => {
  assert.equal(calendarPath('/sgr.ics'), '/sgr');
  assert.equal(calendarPath('/sgr/sun/liturgy.ICS'), '/sgr/sun/liturgy');
  assert.equal(calendarPath('/20:2026-11-22.ics'), '/20:2026-11-22');
  assert.equal(calendarPath('/sgr'), null);
  assert.equal(calendarPath('/icon.png'), null);
  assert.equal(dateFileName('20:2026-11-22'), 'orthodoxy-20-2026-11-22.ics');
});

test('the window: a fortnight back, a season ahead', () => {
  const w = feedWindow(NOW);
  assert.equal(new Date(w.from).toISOString().slice(0, 10), '2026-09-16');
  assert.equal(w.days, BACK_DAYS + AHEAD_DAYS);
});

test('a parish’s calendar: every Sunday Liturgy written out, each by its own id, under the parish’s name', async () => {
  const { raw, get } = fresh();
  const { res, text } = await get('/sgr.ics');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/calendar/);
  assert.ok(res.headers.get('etag'));
  assert.ok(unfold(text).includes('X-WR-CALNAME:St George Cathedral\\, Redfern'));
  const id = ruleId(raw, SGR, 'Sunday Divine Liturgy');
  const evs = eventsOf(text);
  // 20 Sep (a fortnight back) to the end of December: fifteen Sundays.
  assert.equal(evs.length, 15);
  assert.equal(evs[0].UID, `${id}:2026-09-20@orthodoxy.au`);
  // 10am in Sydney on 4 October, the day daylight saving starts: 11pm UTC the day before.
  assert.equal(evs.find(e => e.UID === `${id}:2026-10-04@orthodoxy.au`).DTSTART, '20261003T230000Z');
  assert.equal(evs.find(e => e.UID === `${id}:2026-09-27@orthodoxy.au`).DTSTART, '20260927T000000Z');
  assert.ok(evs.every(e => e.SUMMARY === 'Sunday Divine Liturgy'));
  assert.ok(evs.every(e => /^St George Cathedral\\, Redfern\\, Cnr Walker/.test(e.LOCATION)));
  assert.ok(!text.includes('RRULE'));
  assert.equal(new Set(evs.map(e => e.UID)).size, evs.length, 'no date twice');
});

test('a cancelled date stays and says so; a hidden one is not there', async () => {
  const { raw, get } = fresh();
  const id = ruleId(raw, SGR, 'Sunday Divine Liturgy');
  raw.prepare("INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind) VALUES (?, '2026-10-11', 'cancelled')").run(id);
  raw.prepare("INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind) VALUES (?, '2026-10-18', 'hidden')").run(id);
  raw.prepare("INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind, patch_start_time, patch_feast) VALUES (?, '2026-10-25', 'modified', '09:00', 'St James')").run(id);
  const evs = eventsOf((await get('/sgr.ics')).text);
  const on = (d) => evs.find(e => e.UID === `${id}:${d}@orthodoxy.au`);
  assert.equal(on('2026-10-11').SUMMARY, 'Cancelled: Sunday Divine Liturgy');
  assert.equal(on('2026-10-11').TRANSP, 'TRANSPARENT');
  assert.equal(on('2026-10-18'), undefined);
  assert.equal(on('2026-10-25').SUMMARY, 'Sunday Divine Liturgy — St James');
  assert.equal(on('2026-10-25').DTSTART, '20261024T220000Z', 'moved to 9am, the same entry');
});

/** A break on one rule, or (no rule) every rule at the parish, as the Break… menu and a forwarded notice write it. */
const breakOn = (raw, parish, rule, from, to) => raw.prepare(
  "INSERT INTO schedule_breaks (parish_id, schedule_id, from_date, to_date, note) VALUES (?, ?, ?, ?, 'Back in February.')"
).run(parish, rule, from, to);

test('a break’s dates are not in a subscription; a date cancelled, or held, inside it stays', async () => {
  const { raw, get } = fresh();
  const id = ruleId(raw, SGR, 'Sunday Divine Liturgy');
  breakOn(raw, SGR, id, '2026-11-01', '2026-11-29');
  raw.prepare("INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind) VALUES (?, '2026-11-08', 'cancelled')").run(id);
  raw.prepare("INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind, patch_feast) VALUES (?, '2026-11-15', 'modified', 'St Matthew')").run(id);
  const evs = eventsOf((await get('/sgr.ics')).text);
  const dates = evs.map(e => e.UID.split(':')[1].slice(0, 10));
  for (const d of ['2026-11-01', '2026-11-22', '2026-11-29']) assert.ok(!dates.includes(d), `${d} is on the break`);
  assert.ok(!evs.some(e => /^On a break/.test(e.SUMMARY)));
  assert.equal(evs.find(e => e.UID === `${id}:2026-11-08@orthodoxy.au`).SUMMARY, 'Cancelled: Sunday Divine Liturgy');
  assert.equal(evs.find(e => e.UID === `${id}:2026-11-15@orthodoxy.au`).SUMMARY, 'Sunday Divine Liturgy — St Matthew');
  assert.ok(dates.includes('2026-10-25') && dates.includes('2026-12-06'), 'either side of it, as ever');
  assert.equal(evs.length, 15 - 5 + 2);
});

test('a parish’s one-offs are in it, Parish only ones too; another parish’s are not', async () => {
  const { raw, get } = fresh();
  const ev = (parish, title, start, extra = {}) => {
    const cols = ['parish_id', 'source_adapter', 'title', 'start_utc', 'end_utc', 'event_type', 'status', 'mutation_type', ...Object.keys(extra)];
    return raw.prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(parish, 'manual', title, start, null, 'social', 'approved', 'headless', ...Object.values(extra)).lastInsertRowid;
  };
  const fair = ev(SGR, 'Christmas Fair', '2026-12-05T23:00:00Z', { description: 'Stalls, food, carols' });
  ev(SGR, 'Choir dinner', '2026-10-09T08:00:00Z', { parish_scoped: 1 });
  ev(SMG, 'Youth night', '2026-10-09T08:00:00Z');
  const evs = eventsOf((await get('/sgr.ics')).text);
  const f = evs.find(e => e.UID === `${fair}@orthodoxy.au`);
  assert.equal(f.SUMMARY, 'Christmas Fair');
  assert.match(f.DESCRIPTION, /^Stalls\\, food\\, carols\\n\\nhttps:\/\/orthodoxy\.au\/\d+$/);
  assert.equal(f.DTEND, '20261206T003000Z', 'no end on file: 90 minutes');
  assert.ok(evs.some(e => e.SUMMARY === 'Choir dinner'), 'its own Parish only event');
  assert.ok(!evs.some(e => e.SUMMARY === 'Youth night'));
});

test('another parish’s one-off it takes part in, or holds in its church, is in it too, as on its card', async () => {
  const { raw, get } = fresh();
  const ev = (parish, title, start, extra = {}) => {
    const cols = ['parish_id', 'source_adapter', 'title', 'start_utc', 'end_utc', 'event_type', 'status', 'mutation_type', ...Object.keys(extra)];
    return raw.prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(parish, 'manual', title, start, null, 'feast', 'approved', 'headless', ...Object.values(extra)).lastInsertRowid;
  };
  // Mascot's Festal Vespers, with St Spyridon taking part: the bug was that
  // the feed keyed who takes part by the row's number and asked by its text.
  const vespers = ev(SMG, 'Great Festal Vespers', '2026-10-13T07:30:00Z');
  raw.prepare('INSERT INTO event_parishes (event_id, parish_id) VALUES (?, ?)').run(vespers, SGR);
  // Held in St George's church by Ryde, and nobody added as taking part.
  const held = ev(SMG, 'Deanery Paraklesis', '2026-10-14T08:00:00Z', { location_parish_id: SGR });
  ev(SMG, 'Youth night', '2026-10-09T08:00:00Z');
  const evs = eventsOf((await get('/sgr.ics')).text);
  assert.ok(evs.some(e => e.UID === `${vespers}@orthodoxy.au`), 'taking part');
  assert.ok(evs.some(e => e.UID === `${held}@orthodoxy.au`), 'held in its church');
  assert.ok(!evs.some(e => e.SUMMARY === 'Youth night'), 'only those');
  // Both stay Ryde's too.
  const ryde = eventsOf((await get('/smg.ics')).text);
  assert.ok(ryde.some(e => e.UID === `${vespers}@orthodoxy.au`) && ryde.some(e => e.UID === `${held}@orthodoxy.au`));
});

test('a timetable line’s calendar holds that line only, named for it', async () => {
  const { raw, get } = fresh();
  raw.prepare("INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type) VALUES (?, 6, '18:00', 'Vespers', 'prayer')").run(SGR);
  const all = eventsOf((await get('/sgr.ics')).text);
  assert.ok(all.some(e => e.SUMMARY === 'Vespers') && all.some(e => e.SUMMARY === 'Sunday Divine Liturgy'));
  const { text } = await get('/sgr/sat/vespers.ics');
  const evs = eventsOf(text);
  assert.ok(evs.length > 10);
  assert.ok(evs.every(e => e.SUMMARY === 'Vespers'));
  assert.match(unfold(text).find(l => l.startsWith('X-WR-CALNAME:')), /Vespers.*St George Cathedral/);
});

test('a list of parishes is all of theirs, named by their initials', async () => {
  const { get } = fresh();
  const { text } = await get('/sgr+smg.ics');
  const evs = eventsOf(text);
  assert.ok(evs.some(e => /^St George/.test(e.LOCATION)));
  assert.ok(evs.some(e => /^St Michael|^Sts\.? Michael/.test(e.LOCATION)));
  assert.ok(evs.some(e => e.SUMMARY === 'Saturday Vespers'), 'Ryde’s Saturday Vespers');
  assert.ok(unfold(text).includes('X-WR-CALNAME:SGR and SMG'));
});

test('one date is a file to open, not a subscription', async () => {
  const { raw, get } = fresh();
  const id = ruleId(raw, SGR, 'Sunday Divine Liturgy');
  const { res, text } = await get(`/${id}:2026-10-04.ics`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), `inline; filename="orthodoxy-${id}-2026-10-04.ics"`);
  const evs = eventsOf(text);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].UID, `${id}:2026-10-04@orthodoxy.au`);
  assert.ok(!text.includes('REFRESH-INTERVAL'));
  assert.equal((await get(`/${id}:2026-10-05.ics`)).res.status, 404, 'not a Sunday: no such date');
});

test('a link naming no parish here, or none at all, is no calendar', async () => {
  const { get } = fresh();
  assert.equal((await get('/nowhere.ics')).res.status, 404);
  assert.equal((await get('/sun/liturgy.ics')).res.status, 404, 'every parish in Oceania is not a calendar');
  assert.equal((await get('/sgr')), null, 'not a calendar’s address: the page goes on');
});

// ── A person's own calendar: what they Save, one subscription ──────────

const KEVIN = 'someone@example.org';
/** A token for KEVIN, and what he has saved. */
async function savedAs(env, bookmarks) {
  await writeSaved(env.DB, KEVIN, { bookmarks: bookmarks.map((b, i) => ({ at: i + 1, ...b })) });
  return tokenFor(env.DB, KEVIN);
}

test('only /saved/<token>, and a list of theirs under it, is a person\'s calendar', () => {
  const t = newToken();
  assert.deepEqual(savedPath(`/saved/${t}`), { token: t, list: null });
  assert.deepEqual(savedPath(`/saved/${t}/fav`), { token: t, list: 'fav' });
  assert.deepEqual(savedPath(`/saved/${t}/lmk2x9a`), { token: t, list: 'lmk2x9a' });
  assert.equal(savedPath('/saved/short'), null);
  assert.equal(savedPath(`/saved/${t}/a/b`), null);
  assert.equal(savedPath('/sgr'), null);
});

test('a saved service is every date of it; a saved date is that date alone', async () => {
  const { raw, env, get } = fresh();
  const liturgy = ruleId(raw, SGR, 'Sunday Divine Liturgy');
  const vespers = ruleId(raw, SMG, 'Saturday Vespers');
  const token = await savedAs(env, [
    { kind: 'rule', id: String(liturgy) },
    { kind: 'event', id: `${vespers}:2026-10-03` },
  ]);
  const { res, text } = await get(`/saved/${token}.ics`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/calendar/);
  assert.ok(unfold(text).includes(`X-WR-CALNAME:${SAVED_NAME}`));
  assert.ok(text.includes('REFRESH-INTERVAL'), 'a subscription, looked at again');
  const evs = eventsOf(text);
  assert.equal(evs.filter(e => e.SUMMARY === 'Sunday Divine Liturgy').length, 15, 'the whole service, as /sgr.ics has it');
  const v = evs.filter(e => e.SUMMARY === 'Saturday Vespers');
  assert.deepEqual(v.map(e => e.UID), [`${vespers}:2026-10-03@orthodoxy.au`], 'one Saturday, not the rest');
  assert.ok(/^St Michael|^Sts\.? Michael/.test(v[0].LOCATION));
  const starts = evs.map(e => e.DTSTART);
  assert.deepEqual(starts, [...starts].sort(), 'in date order');
});

test('a one-off saved is in it; a date saved beyond the season still comes; a past or hidden one does not', async () => {
  const { raw, env, get } = fresh();
  const vespers = ruleId(raw, SMG, 'Saturday Vespers');
  const fair = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', 'Christmas Fair', '2026-12-05T23:00:00Z', 'social', 'approved', 'headless')`).run(SGR).lastInsertRowid;
  const gone = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', 'Old picnic', '2026-08-01T01:00:00Z', 'social', 'approved', 'headless')`).run(SGR).lastInsertRowid;
  const hid = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', 'Hidden talk', '2026-10-20T08:00:00Z', 'talk', 'hidden', 'headless')`).run(SGR).lastInsertRowid;
  const token = await savedAs(env, [
    { kind: 'event', id: String(fair) },
    { kind: 'event', id: String(gone) },
    { kind: 'event', id: String(hid) },
    { kind: 'event', id: `${vespers}:2027-03-06` },
  ]);
  const evs = eventsOf((await get(`/saved/${token}.ics`)).text);
  assert.deepEqual(evs.map(e => e.UID), [`${fair}@orthodoxy.au`, `${vespers}:2027-03-06@orthodoxy.au`]);
});

test('a saved date called off stays in it, saying so', async () => {
  const { raw, env, get } = fresh();
  const liturgy = ruleId(raw, SGR, 'Sunday Divine Liturgy');
  raw.prepare("INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind) VALUES (?, '2026-10-11', 'cancelled')").run(liturgy);
  const token = await savedAs(env, [{ kind: 'event', id: `${liturgy}:2026-10-11` }]);
  const [e] = eventsOf((await get(`/saved/${token}.ics`)).text);
  assert.equal(e.SUMMARY, 'Cancelled: Sunday Divine Liturgy');
  assert.equal(e.TRANSP, 'TRANSPARENT');
});

test('nothing saved is an empty calendar, not a missing one; a token nobody has is no calendar', async () => {
  const { env, get } = fresh();
  const token = await tokenFor(env.DB, KEVIN);
  const { res, text } = await get(`/saved/${token}.ics`);
  assert.equal(res.status, 200);
  assert.equal(eventsOf(text).length, 0);
  assert.ok(unfold(text).includes(`X-WR-CALNAME:${SAVED_NAME}`));
  assert.equal((await get(`/saved/${newToken()}.ics`)).res.status, 404);
  assert.equal((await get('/saved/nope.ics')).res.status, 404);
});

test('a Save is in the next look, though saving bumps no data version', async () => {
  // The edge cache, as the Worker has it: kept under the version and a name.
  const kept = new Map();
  const had = globalThis.caches;
  globalThis.caches = { default: {
    async match(k) { const r = kept.get(String(k)); return r ? r.clone() : undefined; },
    async put(k, r) { kept.set(String(k), r.clone()); },
  } };
  try {
    const { raw, env, get } = fresh();
    const liturgy = ruleId(raw, SGR, 'Sunday Divine Liturgy');
    const token = await savedAs(env, [{ kind: 'event', id: `${liturgy}:2026-10-04` }]);
    assert.equal(eventsOf((await get(`/saved/${token}.ics`)).text).length, 1);
    assert.equal(eventsOf((await get(`/saved/${token}.ics`)).text).length, 1, 'answered from the edge');
    // A second later: the row's updated_at moves.
    raw.prepare("UPDATE saved_items SET updated_at = '2099-01-01T00:00:00Z'").run();
    await writeSaved(env.DB, KEVIN, { bookmarks: [{ kind: 'event', id: `${liturgy}:2026-10-04`, at: 1 }, { kind: 'event', id: `${liturgy}:2026-10-11`, at: 2 }] });
    raw.prepare("UPDATE saved_items SET updated_at = '2099-01-01T00:00:01Z'").run();
    assert.equal(eventsOf((await get(`/saved/${token}.ics`)).text).length, 2);
  } finally {
    globalThis.caches = had;
  }
});

// ── A person's lists: Favourites, and lists of their own ───────────────

const dbOf = (env) => env._raw;
/** KEVIN's favourites and lists, and his token. */
async function listsAs(env, { favourites = [], lists = [] }) {
  await writeSaved(env.DB, KEVIN, {
    favourites: favourites.map((id, i) => ({ id, at: i + 1 })),
    lists: lists.map((l, i) => ({ at: i + 1, ...l })),
  });
  return tokenFor(env.DB, KEVIN);
}

test('a list’s link is its parishes in one order, whoever made it, and its card’s filters', () => {
  assert.equal(listPath({ ids: [SMG, SGR], filters: null }), `/${SGR}+${SMG}`);
  assert.equal(listPath({ ids: [SGR, SMG, SGR], filters: '/english' }), `/${SGR}+${SMG}/english`);
  assert.equal(listPath({ ids: [SGR], filters: '/' }), `/${SGR}`);
  assert.equal(listPath({ ids: [], filters: null }), null);
});

test('Favourites is every date at each favourite parish, under its own name', async () => {
  const { env, get } = fresh();
  const token = await listsAs(env, { favourites: [SGR, SMG] });
  const { res, text } = await get(`/saved/${token}/fav.ics`);
  assert.equal(res.status, 200);
  assert.ok(unfold(text).includes('X-WR-CALNAME:Favourites · orthodoxy.au'));
  const evs = eventsOf(text);
  assert.ok(evs.some(e => e.SUMMARY === 'Sunday Divine Liturgy' && /^St George/.test(e.LOCATION)));
  assert.ok(evs.some(e => e.SUMMARY === 'Saturday Vespers'));
  assert.ok(text.includes('REFRESH-INTERVAL'));
});

test('a list of their own asks what its card asks, and follows the list as it changes', async () => {
  const kept = new Map();
  const had = globalThis.caches;
  globalThis.caches = { default: {
    async match(k) { const r = kept.get(String(k)); return r ? r.clone() : undefined; },
    async put(k, r) { kept.set(String(k), r.clone()); },
  } };
  try {
    const { env, get } = fresh();
    const token = await listsAs(env, { lists: [{ id: 'lryde', name: 'Ryde', ids: [SMG], filters: '/sat/vespers' }] });
    const one = eventsOf((await get(`/saved/${token}/lryde.ics`)).text);
    assert.ok(one.length > 10);
    assert.ok(one.every(e => e.SUMMARY === 'Saturday Vespers'), 'the card’s filters');
    // St George's joins the list, and has its own Saturday Vespers.
    dbOf(env).prepare("INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type) VALUES (?, 6, '18:00', 'Saturday Vespers', 'prayer')").run(SGR);
    await writeSaved(env.DB, KEVIN, { lists: [{ id: 'lryde', name: 'Ryde', ids: [SMG, SGR], filters: '/sat/vespers', at: 1 }] });
    const two = eventsOf((await get(`/saved/${token}/lryde.ics`)).text);
    assert.ok(two.some(e => /^St George/.test(e.LOCATION)), 'the parish added since');
    assert.ok(two.length > one.length);
  } finally {
    globalThis.caches = had;
  }
});

test('a list removed, or emptied, is an empty calendar; no list by that name at all is the same', async () => {
  const { env, get } = fresh();
  const token = await listsAs(env, { lists: [{ id: 'lnone', name: 'Nothing yet', ids: [] }] });
  const empty = await get(`/saved/${token}/lnone.ics`);
  assert.equal(empty.res.status, 200);
  assert.equal(eventsOf(empty.text).length, 0);
  assert.ok(unfold(empty.text).includes('X-WR-CALNAME:Nothing yet · orthodoxy.au'));
  const gone = await get(`/saved/${token}/lgone.ics`);
  assert.equal(gone.res.status, 200);
  assert.equal(eventsOf(gone.text).length, 0);
  assert.equal((await get(`/saved/${newToken()}/fav.ics`)).res.status, 404, 'a token nobody has');
});

test('a parish-wide break, or one on a saved service, is not in Saved, a list or Favourites either; one date’s file still says it', async () => {
  const { raw, env, get } = fresh();
  const liturgy = ruleId(raw, SGR, 'Sunday Divine Liturgy');
  breakOn(raw, SGR, null, '2026-12-01', '2027-01-31');
  await writeSaved(env.DB, KEVIN, {
    bookmarks: [{ kind: 'rule', id: String(liturgy), at: 1 }, { kind: 'event', id: `${liturgy}:2026-12-13`, at: 2 }],
    favourites: [{ id: SGR, at: 3 }],
    lists: [{ id: 'mine', name: 'Mine', ids: [SGR], at: 4 }],
  });
  const token = await tokenFor(env.DB, KEVIN);
  for (const p of [`/saved/${token}.ics`, `/saved/${token}/fav.ics`, `/saved/${token}/mine.ics`, '/sgr.ics']) {
    const evs = eventsOf((await get(p)).text);
    assert.ok(evs.length, p);
    assert.ok(evs.every(e => e.DTSTART < '20261201'), `${p}: nothing from December on`);
  }
  const [one] = eventsOf((await get(`/${liturgy}:2026-12-13.ics`)).text);
  assert.equal(one.SUMMARY, 'On a break: Sunday Divine Liturgy');
});
