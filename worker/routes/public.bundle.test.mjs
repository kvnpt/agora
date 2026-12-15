// /api/bundle through the real Worker entry: what it sends, what it withholds,
// and the thing the caching change exists for — an edit in /admin is what the
// very next load of the app gets.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import worker from '../index.mjs';
import { fakeBucket, fakeCache } from '../lib/test-fakes.mjs';
import { joinParishes, PARISH_JOIN, PARISH_JOIN_SQL } from '../../public/shared/parish-join.mjs';
import { PARISH_COLOR_SQL } from '../lib/juris-colors.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

class D1 {
  constructor(db) { this.db = db; this.reads = 0; }
  prepare(sql) { return new S(this, sql, []); }
  async batch(stmts) { return this.db.transaction(() => stmts.map(s => s._runSync()))(); }
}
class S {
  constructor(d1, sql, a) { this.d1 = d1; this.sql = sql; this.args = a; }
  bind(...a) { return new S(this.d1, this.sql, a); }
  _runSync() { const r = this.d1.db.prepare(this.sql).run(...this.args); return { meta: { changes: r.changes } }; }
  async all() { this.d1.reads++; return { results: this.d1.db.prepare(this.sql).all(...this.args) }; }
  async first() { this.d1.reads++; const r = this.d1.db.prepare(this.sql).get(...this.args); return r === undefined ? null : r; }
  async run() { return this._runSync(); }
}

function fresh() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agora-bundle-')), 'x.db');
  const raw = new Database(file);
  raw.pragma('foreign_keys = ON');
  raw.exec(fs.readFileSync('d1/schema.sql', 'utf8'));
  raw.exec(fs.readFileSync('d1/seed-parishes.sql', 'utf8'));
  // A rule an admin has touched, so there is an author to withhold.
  raw.exec("UPDATE schedules SET updated_by = 'someone@example.org' WHERE id = (SELECT MIN(id) FROM schedules)");
  const db = new D1(raw);
  const env = { DB: db, ASSETS_BUCKET: fakeBucket(), AGORA_DEV_ADMIN: 'true' };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const call = async (method, url, { body, headers = {} } = {}) => {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
    const res = await worker.fetch(new Request(`https://orthodoxy.au${url}`, init), env, ctx);
    await Promise.all(pending.splice(0));
    return res;
  };
  return { raw, db, env, call };
}

test('a rule travels with its own columns only — no parish copies, no author', async () => {
  const { call } = fresh();
  const res = await call('GET', '/api/bundle');
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.ok(b.schedules.length, 'the seed has rules');
  for (const s of b.schedules) {
    for (const [, as] of PARISH_JOIN) assert.ok(!(as in s), `${as} was sent on a rule`);
    assert.ok(!('updated_by' in s), 'an admin email reached the public bundle');
    // Its own two that can differ from the parish's are still there.
    assert.ok('location_override' in s && 'languages' in s);
  }
  assert.ok(!('generated_at' in b), 'a clock in the body would change the ETag on every rebuild');
});

test('joined in the browser, a rule reads exactly as the Worker joins it — colour included', async () => {
  const { raw, call } = fresh();
  raw.prepare("INSERT INTO jurisdiction_colors (jurisdiction, color) VALUES ('antiochian', '#123456')").run();
  const b = await (await call('GET', '/api/bundle')).json();
  assert.ok(b.parishes.every(p => !('color' in p)), 'a parish has no colour of its own to send');
  // What bundle.js does before it joins: every parish wears its jurisdiction's.
  const J = require('../../public/shared/jurisdiction-colors.js');
  const parishes = b.parishes.map(p => ({ ...p, color: J.jurisdictionColorFrom(b.jurisdiction_colors, p.jurisdiction) }));
  const joined = joinParishes(b.schedules, parishes);
  assert.ok(joined.some(s => s.parish_color === '#123456'), "the seed's rules wear the override");
  for (const s of joined) {
    const viaSql = raw.prepare(`SELECT ${PARISH_JOIN_SQL}, ${PARISH_COLOR_SQL} AS parish_color FROM parishes p WHERE p.id = ?`)
      .get(s.parish_id);
    for (const [, as] of PARISH_JOIN) assert.equal(s[as], viaSql[as], `${as} for rule ${s.id}`);
  }
});

test("the bundle carries the jurisdictions' logos, and none before migration 027", async () => {
  const { raw, call } = fresh();
  assert.deepEqual((await (await call('GET', '/api/bundle')).json()).jurisdiction_logos, {});
  raw.prepare("INSERT INTO jurisdiction_logos (jurisdiction, logo_path) VALUES ('serbian', '/logos/jurisdiction-serbian.png?v=5')").run();
  const b = await (await call('GET', '/api/bundle')).json();
  assert.deepEqual(b.jurisdiction_logos, { serbian: '/logos/jurisdiction-serbian.png?v=5' });
});

test('the browser is made to ask every time, and an unchanged bundle is a 304', async () => {
  const { call } = fresh();
  const a = await call('GET', '/api/bundle');
  assert.equal(a.headers.get('cache-control'), 'no-cache');
  const etag = a.headers.get('etag');
  assert.ok(etag);
  const b = await call('GET', '/api/bundle', { headers: { 'If-None-Match': etag } });
  assert.equal(b.status, 304);
});

test('an edit in /admin is what the next load of the app gets', async () => {
  const { raw, call } = fresh();
  const first = await call('GET', '/api/bundle');
  const etag = first.headers.get('etag');
  const version = first.headers.get('x-data-version');
  const id = raw.prepare('SELECT MIN(id) AS id FROM schedules').get().id;

  const w = await call('PATCH', `/api/admin/schedules/${id}`, { body: { title: 'Renamed in admin' } });
  assert.equal(w.status, 200);

  // The browser revalidates with the ETag it holds, as it now always does.
  const next = await call('GET', '/api/bundle', { headers: { 'If-None-Match': etag } });
  assert.equal(next.status, 200, 'the old body was treated as still current');
  assert.notEqual(next.headers.get('x-data-version'), version);
  const b = await next.json();
  assert.equal(b.schedules.find(s => s.id === id).title, 'Renamed in admin');
});

test('a refused admin write leaves the version alone', async () => {
  const { call } = fresh();
  const v = (await call('GET', '/api/bundle')).headers.get('x-data-version');
  const bad = await call('PATCH', '/api/admin/schedules/999999', { body: { title: 'x' } });
  assert.ok(bad.status >= 400);
  assert.equal((await call('GET', '/api/bundle')).headers.get('x-data-version'), v);
});

test('with an edge cache, a repeat load does not reach the database at all', async () => {
  const { db, call } = fresh();
  const had = globalThis.caches;
  globalThis.caches = { default: fakeCache() };
  try {
    const a = await call('GET', '/api/bundle');
    const reads = db.reads;
    const b = await call('GET', '/api/bundle', { headers: { 'If-None-Match': a.headers.get('etag') } });
    assert.equal(b.status, 304);
    assert.equal(db.reads, reads, 'a cached bundle still queried D1');

    // …and after a write, it does, once.
    const id = (await (await call('GET', '/api/bundle')).json()).schedules[0].id;
    await call('PATCH', `/api/admin/schedules/${id}`, { body: { title: 'After' } });
    const c = await call('GET', '/api/bundle', { headers: { 'If-None-Match': a.headers.get('etag') } });
    assert.equal(c.status, 200);
  } finally {
    if (had === undefined) delete globalThis.caches; else globalThis.caches = had;
  }
});

test('/api/schedules withholds the author too', async () => {
  const { call } = fresh();
  const rows = await (await call('GET', '/api/schedules')).json();
  assert.ok(rows.length);
  for (const r of rows) assert.ok(!('updated_by' in r));
});

test('a group travels with no pin of its own, and keeps its point stored', async () => {
  const { raw, call } = fresh();
  const id = raw.prepare("SELECT id FROM parishes WHERE id != '_unassigned' LIMIT 1").get().id;
  raw.prepare("UPDATE parishes SET kind = 'body' WHERE id = ?").run(id);
  const b = await (await call('GET', '/api/bundle')).json();
  const p = b.parishes.find(x => x.id === id);
  assert.equal(p.lat, null);
  assert.equal(p.lng, null);
  assert.equal(p.kind, 'body');
  assert.ok(b.parishes.some(x => x.id !== id && x.lat != null), 'every other row keeps its pin');
  assert.notEqual(raw.prepare('SELECT lat FROM parishes WHERE id = ?').get(id).lat, null);
  // The Worker's own join says the same.
  const j = raw.prepare(`SELECT ${PARISH_JOIN_SQL} FROM parishes p WHERE p.id = ?`).get(id);
  assert.equal(j.p_lat, null);
});

test("a group's last event with a place, before the window, rides on its row for its card's map (lib/groups.mjs)", async () => {
  const { raw, call } = fresh();
  const [id, venue] = raw.prepare("SELECT id FROM parishes WHERE id != '_unassigned' ORDER BY id LIMIT 2").all().map(r => r.id);
  raw.prepare("UPDATE parishes SET kind = 'body', jurisdiction = 'other' WHERE id = ?").run(id);
  const ev = (start, extra) => raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status,
      mutation_type, location_parish_id, location_override, location_lat, location_lng)
    VALUES (?, 'manual', ?, ?, 'social', ?, 'headless', ?, ?, ?, ?) RETURNING id`).get(id, ...extra.slice(0, 1), start, ...extra.slice(1)).id;
  const old = ev('2020-03-07T19:30:00Z', ['The first run', 'approved', null, 'Le Montage', -33.8712, 151.1517]);
  const held = ev('2020-04-04T19:30:00Z', ['At the cathedral', 'approved', venue, null, null, null]);
  ev('2020-05-02T19:30:00Z', ['Called off', 'cancelled', null, 'Le Montage', -33.8712, 151.1517]);
  ev('2020-06-06T19:30:00Z', ['Somewhere in words', 'approved', null, 'Centennial Park', null, null]);
  const b = await (await call('GET', '/api/bundle')).json();
  const g = b.parishes.find(x => x.id === id);
  assert.equal(g.last_event.id, held, 'the latest with a pin: at another parish; not the cancelled one, nor words alone');
  assert.equal(g.last_event.location_parish_id, venue);
  assert.ok(!('last_event' in b.parishes.find(x => x.id === venue)), 'a parish carries none');
  assert.ok(old < held);
});
