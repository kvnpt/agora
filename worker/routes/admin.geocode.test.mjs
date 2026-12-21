// Where the pin ends up, through the real router.
//
// The panel gained two controls — "Locate pin", which previews what an address
// resolves to, and "Move pin location", which places the dot by hand — and
// both make a promise this file is here to keep: THE DOT PREVIEWED IS THE DOT
// SAVED. That promise is not a property of either control on its own. It lives
// in the contract between them and PATCH /api/admin/parishes/:id, which
// re-geocodes an address only when no coordinates came with it.
//
// Nominatim is stubbed. What is under test is the routing and that contract,
// never OpenStreetMap's opinion of a street.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { Router } from '../lib/router.mjs';
import { registerAdminRoutes } from './admin.mjs';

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

const PARISH = 'antiochian-stgeorge-redfern';

/**
 * A stubbed Nominatim.
 *
 * `calls` is the interesting half: several tests below are assertions about a
 * lookup NOT happening, which is the whole point of sending coordinates.
 */
function stubNominatim(answer) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const body = answer ? [{ lat: String(answer.lat), lon: String(answer.lng) }] : [];
    return new Response(JSON.stringify(body), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

function fresh(roleRow) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agora-geo-')), 'x.db');
  const raw = new Database(file);
  raw.pragma('foreign_keys = ON');
  raw.exec(fs.readFileSync('d1/schema.sql', 'utf8'));
  raw.exec(fs.readFileSync('d1/seed-parishes.sql', 'utf8'));
  if (roleRow) {
    raw.prepare('INSERT INTO admin_roles (email, role, parish_ids) VALUES (?,?,?)')
      .bind(roleRow.email || 'dev', roleRow.role,
            roleRow.parishIds ? JSON.stringify(roleRow.parishIds) : null).run();
  }
  const router = new Router();
  registerAdminRoutes(router);
  const env = { DB: new D1(raw), AGORA_DEV_ADMIN: 'true' };
  const call = async (method, url, body) => {
    const init = { method };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { 'Content-Type': 'application/json' };
    }
    const res = await router.handle(new Request(`https://orthodoxy.au${url}`, init), env, {});
    assert.ok(res, `no route matched ${method} ${url}`);
    let parsed = null;
    try { parsed = await res.clone().json(); } catch { /* not json */ }
    return { status: res.status, body: parsed };
  };
  return { raw, call };
}

// ── The preview ────────────────────────────────────────────────────────

test('a lookup answers with coordinates and writes nothing', async () => {
  const { raw, call } = fresh();
  const before = raw.prepare('SELECT lat, lng FROM parishes WHERE id = ?').get(PARISH);
  const nom = stubNominatim({ lat: -34.7612, lng: 138.6702 });
  try {
    const res = await call('POST', '/api/admin/geocode', { address: '27 Saints Road, Salisbury Plain SA' });
    assert.equal(res.status, 200);
    assert.equal(res.body.lat, -34.7612);
    assert.equal(res.body.lng, 138.6702);
  } finally { nom.restore(); }
  // The button is pressed mid-edit, with the rest of the form unsaved. A
  // preview that wrote would be a half-finished save.
  const after = raw.prepare('SELECT lat, lng FROM parishes WHERE id = ?').get(PARISH);
  assert.deepEqual(after, before);
});

test('no match is a 404, not a 200 carrying null', async () => {
  const { call } = fresh();
  const nom = stubNominatim(null);
  try {
    const res = await call('POST', '/api/admin/geocode', { address: 'nowhere at all' });
    // The caller has to tell "no match" apart from a match, and a null lat
    // reaching a map is a dot in the Gulf of Guinea.
    assert.equal(res.status, 404);
  } finally { nom.restore(); }
});

test('an empty address is refused before anybody is asked', async () => {
  const { call } = fresh();
  const nom = stubNominatim({ lat: 1, lng: 2 });
  try {
    assert.equal((await call('POST', '/api/admin/geocode', { address: '   ' })).status, 400);
    assert.equal((await call('POST', '/api/admin/geocode', {})).status, 400);
    assert.equal(nom.calls.length, 0, 'an empty box should not reach Nominatim');
  } finally { nom.restore(); }
});

test('somebody with no role cannot use it to probe', async () => {
  // A table with rows in it and nothing for 'dev' — the "no access" case.
  const { call } = fresh({ email: 'someone@else.test', role: 'owner' });
  const nom = stubNominatim({ lat: 1, lng: 2 });
  try {
    assert.equal((await call('POST', '/api/admin/geocode', { address: 'x' })).status, 403);
    assert.equal(nom.calls.length, 0);
  } finally { nom.restore(); }
});

// ── The contract the preview depends on ────────────────────────────────

test('coordinates sent with an address suppress the re-geocode', async () => {
  const { raw, call } = fresh();
  const nom = stubNominatim({ lat: -34.7602933, lng: 138.6596568 });  // the road centroid
  try {
    const res = await call('PATCH', `/api/admin/parishes/${PARISH}`, {
      address: '27 Saints Road Salisbury Plain, SA 5109',
      lat: -34.76121, lng: 138.67015,                                  // the church
    });
    assert.equal(res.status, 200);
    assert.equal(nom.calls.length, 0, 'the save re-geocoded an address it was given a pin for');
  } finally { nom.restore(); }
  const row = raw.prepare('SELECT address, lat, lng FROM parishes WHERE id = ?').get(PARISH);
  // The point of the whole feature: a hand-placed pin survives its own save.
  assert.equal(row.lat, -34.76121);
  assert.equal(row.lng, 138.67015);
});

test('an address sent alone still geocodes, exactly as before', async () => {
  const { raw, call } = fresh();
  const nom = stubNominatim({ lat: -33.9, lng: 151.2 });
  try {
    await call('PATCH', `/api/admin/parishes/${PARISH}`, { address: '1 Some Street, Sydney NSW' });
    assert.equal(nom.calls.length, 1);
  } finally { nom.restore(); }
  const row = raw.prepare('SELECT lat, lng FROM parishes WHERE id = ?').get(PARISH);
  assert.equal(row.lat, -33.9);
  assert.equal(row.lng, 151.2);
});

test('an address that did not change is not looked up again, so a pin placed earlier stays', async () => {
  // The form posts every field on every save. Before this, fixing a phone
  // number re-geocoded the unchanged address and dragged a pin placed by hand
  // (or taken from Google Maps) back onto the street's geocode.
  const { raw, call } = fresh();
  raw.prepare('UPDATE parishes SET lat = ?, lng = ? WHERE id = ?').run(-33.891937, 151.208812, PARISH);
  const { address } = raw.prepare('SELECT address FROM parishes WHERE id = ?').get(PARISH);
  const nom = stubNominatim({ lat: -33.9, lng: 151.2 });
  try {
    const res = await call('PATCH', `/api/admin/parishes/${PARISH}`, { address: ` ${address} `, phone: '02 9000 0000' });
    assert.equal(res.status, 200);
    assert.equal(nom.calls.length, 0, 'an unchanged address was geocoded again');
  } finally { nom.restore(); }
  const row = raw.prepare('SELECT lat, lng, phone FROM parishes WHERE id = ?').get(PARISH);
  assert.equal(row.lat, -33.891937);
  assert.equal(row.lng, 151.208812);
  assert.equal(row.phone, '02 9000 0000');
});

test('a pin placed by hand is saved where it was placed, not where the geocoder puts it', async () => {
  // What stops a later import moving it is the parish's read_from — an edit
  // like this one asks, in the panel, whether to stop reading the parish.
  const { raw, call } = fresh();
  const nom = stubNominatim({ lat: 0, lng: 0 });
  try {
    const res = await call('PATCH', `/api/admin/parishes/${PARISH}`, {
      address: '27 Saints Road Salisbury Plain, SA 5109',
      lat: -34.76121, lng: 138.67015,
    });
    assert.equal(res.status, 200);
  } finally { nom.restore(); }
  const row = raw.prepare('SELECT lat, lng FROM parishes WHERE id = ?').get(PARISH);
  assert.equal(row.lat, -34.76121);
  assert.equal(row.lng, 138.67015);
});

// ── The details form's wiring ──────────────────────────────────────────
//
// Read as TEXT, and that is a real limit worth naming rather than papering
// over: nothing here executes public/next/editing.js, so these prove the
// form is wired to the route above and not that pressing the button works.
// What they do catch is the regression that would be silent: the address row
// losing its pin controls, or a staged pin not reaching the save.

test('the details form has one Save, which says it is working while it saves', () => {
  const ed = fs.readFileSync('public/next/editing.js', 'utf8');
  const form = ed.slice(ed.indexOf('data-pd-locate'));
  assert.equal((form.match(/data-pd-save/g) || []).length >= 1, true, 'the details form lost its Save');
  assert.doesNotMatch(form.slice(0, form.indexOf('data-pd-save')), />Done</, 'a Done beside Save is the pair that differed only by discarding');
  assert.ok(/save\.disabled = true;\s*try \{\s*const res = await fetch\(`\/api\/admin\/parishes\//.test(ed),
    'Save no longer guards against a second press while saving');
});

test('the address row carries both pin controls, and they reach the route', () => {
  const ed = fs.readFileSync('public/next/editing.js', 'utf8');
  assert.ok(ed.includes('data-pd-locate'), 'no Locate pin button');
  assert.ok(ed.includes('data-pd-move'), 'no Move pin button');
  assert.ok(ed.includes("fetch('/api/admin/geocode'"), 'Locate pin does not call the route this file tests');
  // The same lookup as the save, which is why the preview can be trusted.
  assert.ok(/if \(pin\) \{ data\.lat = pin\.lat; data\.lng = pin\.lng; \}/.test(ed),
    'a staged pin is not sent with the save, so the server would re-geocode over it');
  assert.ok(ed.includes('<div class="pin-map">'), 'Move pin has no map to place the pin on');
});

// ── The pin from a Google Maps place ───────────────────────────────────
//
// Kevin, 2 Nov 2026: /sjf's place was picked on Google Maps and its pin stayed
// 2 km away on the Princes Highway. Choosing a place now stages its location
// as the pin, which the save sends as lat/lng like any other staged pin.

test('choosing a Google Maps place stages its location as the pin', () => {
  const ed = fs.readFileSync('public/next/editing.js', 'utf8');
  const pick = ed.slice(ed.indexOf('results.onclick'), ed.indexOf("on('[data-pd-find]'"));
  assert.match(pick, /pinFromPlace\(at\)/, 'picking a place no longer moves the pin');
  assert.match(ed, /pin = \{ lat: c\.lat, lng: c\.lng, manual: true, from: 'maps' \}/,
    'a place\'s pin should be kept like one placed by hand, so editing the address does not drop it');
  // The route's search (lib/google-places.mjs) must keep handing the place's location back.
  const search = fs.readFileSync('worker/lib/google-places.mjs', 'utf8');
  assert.ok(search.includes('places.location'), 'Places search no longer asks Google for the location');
});

function mapsLinkCoords() {
  const ed = fs.readFileSync('public/next/editing.js', 'utf8');
  const start = ed.indexOf('  function mapsLinkCoords(');
  const end = ed.indexOf('\n  }\n', start) + 4;
  assert.ok(start > 0 && end > start, 'mapsLinkCoords is gone from editing.js');
  const ctx = {};
  vm.runInNewContext(`${ed.slice(start, end)}; this.f = mapsLinkCoords;`, ctx);
  // Its objects belong to the other context; bring them back as plain ones.
  return (link) => JSON.parse(JSON.stringify(ctx.f(link)));
}

test('a pasted place link moves the pin to the place, not to where the map was looking', () => {
  const f = mapsLinkCoords();
  // A desktop share link: @ is the view (shifted to clear the side panel), !3d!4d the place.
  assert.deepEqual(f('https://www.google.com/maps/place/St+John/@-35.6901,150.1901,17z/data=!3m1!4b1!4m6!3m5!1s0x6b1!8m2!3d-35.688938!4d150.195437!16s%2Fg%2F11'),
    { lat: -35.688938, lng: 150.195437 });
  assert.deepEqual(f('https://maps.google.com/?q=-33.891937,151.208812'), { lat: -33.891937, lng: 151.208812 });
  assert.deepEqual(f('https://www.google.com/maps/search/?api=1&query=-33.8919%2C151.2088'), { lat: -33.8919, lng: 151.2088 });
});

test('a link that does not say where the place is leaves the pin alone', () => {
  const f = mapsLinkCoords();
  assert.equal(f('https://maps.google.com/?cid=3134501034489291327&g_mp=Cidnb29n'), null);
  assert.equal(f('https://maps.app.goo.gl/aDH4LcS6o23hmG6o9?g_st=ic'), null);
  assert.equal(f('https://www.google.com/maps/@-33.89,151.20,15z'), null, 'a bare view is not a place');
  assert.equal(f('https://maps.google.com/?q=852+Caoura+Rd,+Tallong+NSW+2579'), null);
  assert.equal(f('https://maps.google.com/?q=123,456'), null, 'out of range');
  assert.equal(f(''), null);
});
