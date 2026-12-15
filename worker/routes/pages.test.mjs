// Every link, answered with the page and that link's head and card, through
// the real route and a real database (the seed, with St George Redfern given
// the acronym it has in production) and the page as it is in public/.
//
// What must hold: the links people send get the page with a head that says
// what they are — title, preview, canonical, robots, structured data — and
// the card they open painted in; a link to nothing is a 404; and any failure
// is the page as deployed, never no page.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { servePage, pageOf, indexedCollections } from './pages.mjs';
import { timetableModel } from '../lib/lite-timetable.mjs';
import { previewImage } from '../lib/page-head.mjs';
import { ROW_THUMB } from '../lib/page-card.mjs';
import collections from '../../public/shared/collections.js';
import urlState from '../../public/shared/url-state.js';
import jurisColors from '../../public/shared/jurisdiction-colors.js';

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
const GREEK_QLD = 'greek-gopssc-buderim';
const COLLECTION_PATHS = new Set([...collections.COLLECTIONS, ...collections.PLACES].map(c => c.path));
// Wednesday 30 September 2026, midday in Sydney.
const NOW = Date.parse('2026-09-30T02:00:00Z');
const SHELL = fs.readFileSync('public/index.html', 'utf8');
const assets = (html = SHELL) => ({ fetch: async () => new Response(html) });

function fresh() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agora-page-')), 'x.db');
  const raw = new Database(file);
  raw.exec(fs.readFileSync('d1/schema.sql', 'utf8'));
  raw.exec(fs.readFileSync('d1/seed-parishes.sql', 'utf8'));
  raw.prepare("UPDATE parishes SET acronym = 'SGR' WHERE id = ?").run(PARISH);
  const env = { DB: new D1(raw), ASSETS: assets() };
  const get = async (p, init = {}) => {
    const res = await servePage(new Request(`https://orthodoxy.au${p}`, init), env, {}, { now: NOW });
    return res ? { res, html: await res.clone().text() } : null;
  };
  return { raw, env, get };
}

const meta = (html, attr, name) => {
  const m = new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`).exec(html);
  return m ? m[1] : null;
};
const canonical = (html) => (/<link rel="canonical" href="([^"]*)"/.exec(html) || [])[1];
const title = (html) => (/<title>([^<]*)<\/title>/.exec(html) || [])[1];
const robots = (html) => meta(html, 'name', 'robots');
/** The card the Worker painted, or '' for none. */
const card = (html) => {
  const at = html.indexOf('<!--page:card-->') + '<!--page:card-->'.length;
  return html.slice(at, html.indexOf('</div>', at)).includes('<section') || html.slice(at).startsWith('<section')
    ? html.slice(at, html.indexOf('</div>\n\n  <script src="/shared/jurisdiction-colors.js"', at)) : '';
};
const between = (html, from, to) => html.slice(html.indexOf(from), to ? html.indexOf(to, html.indexOf(from)) : undefined);
const timesOf = (html) => between(card(html), '<div class="p-times">', '<section class="cu-band"');
const comingUp = (html) => between(card(html), '<section class="cu-band"');
// A Saturday 6pm Vespers beside the seed's Sunday 10am Liturgy: one evening rule, one morning.
const VESPERS = `INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type)
                 VALUES (?, 6, '18:00', 'Vespers', 'prayer')`;
const rule = (raw, parish, dow, time, ruleTitle, extra = {}) => {
  const cols = ['parish_id', 'day_of_week', 'start_time', 'title', 'event_type', ...Object.keys(extra)];
  raw.prepare(`INSERT INTO schedules (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(parish, dow, time, ruleTitle, /liturg/i.test(ruleTitle) ? 'liturgy' : 'prayer', ...Object.values(extra));
};

/** The parishes a filter link lists, by name, from its timetable (as its head and card read it). */
function listed(raw, p) {
  const parishes = raw.prepare("SELECT * FROM parishes WHERE id != '_unassigned'").all();
  const rules = raw.prepare('SELECT * FROM schedules WHERE active = 1').all();
  const m = timetableModel({ parishes, rules, route: urlState.classifyPath(p, { today: '2026-09-30' }), now: NOW, origin: 'https://orthodoxy.au' });
  return m ? m.groups.flatMap(g => g.juris.flatMap(j => j.parishes.filter(x => x.rules.length).map(x => x.parish.name))) : null;
}

test('which kind of page a path is', () => {
  const kinds = {
    '/': 'home',
    '/sgr': 'parish', '/SGR/next-tue': 'parish', '/sgr/wed/liturgy': 'parish', '/sgr/evening': 'parish',
    '/sgr/timetables': 'parish', '/timetables/sgr': 'parish', '/greek/sgr': 'parish', '/sgr/en': 'parish', '/nosuch': 'parish',
    '/102': 'event', '/42:2026-10-04': 'event',
    '/greek': 'timetable', '/qld': 'timetable', '/greek/qld': 'timetable', '/timetables': 'timetable',
    '/liturgy': 'timetable', '/evening': 'timetable', '/wed/evening/vespers': 'timetable', '/en': 'timetable',
    '/smg+sgr': 'timetable', '/services': 'timetable', '/talks': 'timetable', '/social': 'timetable',
    '/monasteries': 'timetable', '/weeknights/services': 'timetable', '/in-arabic': 'timetable',
    '/greek/next-sun': 'other', '/liturgy/2026-10-04': 'other', '/greek/social': 'other', '/2026-10-25': 'other',
    '/donate': 'other', '/greek/donate': 'other', '/sgr/donate': 'other', '/next-week': 'other', '/%E0%A4%A': 'other',
    '/join': 'other', '/greek/join': 'other', '/sgr/join': 'parish', '/join/sgr': 'parish',
    '/admin': null, '/api/bundle': null, '/next': null, '/next/sgr': null, '/apple-touch-icon.png': null, '/sitemap.xml': null,
  };
  for (const [p, want] of Object.entries(kinds)) {
    const page = pageOf(p, NOW);
    assert.equal(page ? page.kind : null, want, p);
  }
  assert.equal(pageOf('/sgr', NOW).indexable, true, 'its plain link');
  assert.equal(pageOf('/greek/sgr', NOW).indexable, false, 'the same card, under another link');
  assert.equal(pageOf('/sgr/join', NOW).indexable, false, 'the sign-up form, over its card');
  assert.equal(pageOf('/sgr/en', NOW).indexable, false);
});

test('a parish link is the page, saying what it is, indexable, with its card painted in', async () => {
  const { get } = fresh();
  const { res, html } = await get('/sgr');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-agora-page'), 'parish');
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.equal(title(html), 'St George Cathedral, Redfern — Antiochian Orthodox service times | orthodoxy.au');
  assert.equal(canonical(html), 'https://orthodoxy.au/sgr');
  assert.equal(robots(html), 'index,follow');
  assert.equal(meta(html, 'property', 'og:url'), 'https://orthodoxy.au/sgr');
  assert.equal(meta(html, 'property', 'og:type'), 'place');
  assert.match(meta(html, 'name', 'description'), /Sun 10am/);
  assert.equal(meta(html, 'property', 'og:image'), 'https://orthodoxy.au/og/antiochian.jpg',
    'no poster and no logo: the jurisdiction card');
  assert.equal(html.match(/<title>/g).length, 1, 'one title: the page\'s own was replaced, not added to');
  assert.equal(html.match(/<meta name="robots"/g).length, 1);
  const ld = JSON.parse(/<script type="application\/ld\+json">([^<]*)<\/script>/.exec(html)[1]);
  assert.equal(ld['@type'], 'Church');
  assert.equal(ld.url, 'https://orthodoxy.au/sgr');
  // The page itself: v3, its scripts and its map.
  assert.match(html, /<script src="\/next\/next\.js"><\/script>/);
  assert.match(html, /<div id="map"><\/div>/);
  assert.doesNotMatch(html, /lite-hero|lite-card|app\.css|\?app/, 'no lite page, no way "into the app"');
  // The card it opens, in the sheet's own class names, closing to the page.
  const c = card(html);
  assert.match(c, /^<section class="sheet parish has-map open ssr" role="dialog" aria-label="St George Cathedral, Redfern"/);
  assert.match(c, /<div class="gtitle"><b>St George Cathedral, Redfern<\/b><small>Antiochian Orthodox<\/small><\/div>/);
  assert.match(c, /<a class="gbtn" href="\/" aria-label="Close">/);
  assert.match(c, /<h1>St George Antiochian Orthodox Cathedral<\/h1>/);
  assert.match(c, /<a class="abtn primary" href="https:\/\/www\.google\.com\/maps\/search\/\?api=1&amp;query=-33\.891,151\.2089" target="_blank" rel="noopener"><svg[^]*?<span>Google Maps<\/span>/,
    'Google Maps, at the place, never directions to it');
  assert.doesNotMatch(c, /maps\/dir\//);
  assert.match(c, /<a class="sum sum-link" href="\/antiochian"><small>Jurisdiction<\/small>/, 'the jurisdiction opens its collection');
  assert.match(c, /<div class="summary"><div class="sum"><small>Next Liturgy<\/small><b class="ok">Sun<br>10am<\/b><\/div>/, 'what is next, a Liturgy first');
  // Nothing today or tomorrow, nothing to say: no Today box, the timetable straight after.
  assert.doesNotMatch(c, /class="today card|Nothing more today/);
  assert.match(c, /<a class="sum sum-link"[^]*?<\/a><\/div>\s*<div class="p-details">[^]*?<\/div>\s*<h2 class="sec">Timetable<\/h2>\s*<div class="p-times">/, 'the details, then the timetable, by that name: it holds every kind');
  assert.match(timesOf(html), /<span class="tt-days">Sun<\/span>\s*<span class="t-time">10<span class="t-mer">am<\/span><\/span>[\s\S]*<span class="tt-title">Sunday Divine Liturgy/);
  assert.match(comingUp(html), /<h3 class="dh sun"><span>Sunday 4 Oct<\/span><\/h3><div class="slot"><a class="erow" href="\/\d+:2026-10-04">/,
    'the next fortnight, day by day, each date its own link, each time its own slot');
});

test("a parish's card keeps room at its top for the page's map, the parish alone on it", async () => {
  const { get } = fresh();
  const c = card((await get('/sgr')).html);
  assert.match(c, /^<section class="sheet parish has-map open ssr"/);
  assert.match(c, /<div class="sheet-scroll"><div class="card-map" aria-hidden="true"><\/div>\s*<div class="ph">/,
    'under its bar, before its name, scrolling with the card (next.js mapToCard moves the map in)');
});

test('a group with nowhere to meet (the run club) has its colour for a head: no map, pin, jurisdiction or "service times"', async () => {
  const { raw, get } = fresh();
  raw.prepare("UPDATE parishes SET jurisdiction = 'other', kind = 'body' WHERE id = ?").run(PARISH);
  raw.prepare('DELETE FROM schedules WHERE parish_id = ?').run(PARISH);
  const { html } = await get('/sgr');
  const c = card(html);
  assert.match(c, /^<section class="sheet parish has-band open ssr"[^>]*style="--j:#888888"/, 'no room kept for a map; grey, with no jurisdiction');
  assert.match(c, /<div class="sheet-scroll"><div class="group-band" aria-hidden="true"><\/div>\s*<div class="ph">/);
  assert.doesNotMatch(c, /card-map|Google Maps|>Jurisdiction</);
  assert.doesNotMatch(html, /GeoCoordinates/, 'no pin in its structured data either');
  assert.match(timesOf(html), /Nothing regular on file yet\./);
});

test("a group's card keeps room for the map once an event has a place, coming or past (Kevin, 14 Dec 2026)", async () => {
  const { raw, get } = fresh();
  raw.prepare("UPDATE parishes SET jurisdiction = 'other', kind = 'body' WHERE id = ?").run(PARISH);
  raw.prepare('DELETE FROM schedules WHERE parish_id = ?').run(PARISH);
  const run = (start, extra) => raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, end_utc, event_type, status,
      mutation_type, location_override, location_lat, location_lng) VALUES (?, 'manual', 'The Bay Run', ?, NULL, 'social', ?, 'headless', ?, ?, ?)`)
    .run(PARISH, start, ...extra);
  // Only in words, or called off: still nowhere.
  run('2026-10-03T19:30:00Z', ['approved', 'Centennial Park', null, null]);
  run('2026-10-10T19:30:00Z', ['cancelled', 'Le Montage', -33.8712, 151.1517]);
  assert.match(card((await get('/sgr')).html), /^<section class="sheet parish has-band /);
  // Weeks ago, with a pin: the map, where it last met.
  run('2026-08-29T19:30:00Z', ['approved', 'Outside Le Montage, Lilyfield', -33.8712, 151.1517]);
  const c = card((await get('/sgr')).html);
  assert.match(c, /^<section class="sheet parish has-map open ssr"/);
  assert.match(c, /<div class="sheet-scroll"><div class="card-map" aria-hidden="true"><\/div><div class="group-band" aria-hidden="true"><\/div>/);
  assert.doesNotMatch(c, /Google Maps/, 'still no pin of its own to open');
});

test('the card says where its details and its times came from, and how long ago (public/shared/source-line.js)', async () => {
  const { raw, get } = fresh();
  raw.prepare(`UPDATE parishes SET info_source_name = 'Antiochian Archdiocese', info_source_ref = 'https://antiochian.org.au/sgr',
    info_checked_at = '2026-08-30' WHERE id = ?`).run(PARISH);
  raw.prepare(`UPDATE schedules SET source_name = 'Admin', source_ref = NULL, source_checked_at = '2026-09-28T05:00:00Z' WHERE parish_id = ?`).run(PARISH);
  const { html } = await get('/sgr');
  assert.match(timesOf(html), /<div class="src-line">Updated yesterday &middot; Admin<\/div>/, 'under the timetable, and no link for a person');
  assert.match(between(card(html), '<div class="p-details">'), /<div class="src-line">Updated 1 month ago &middot; <a href="https:\/\/antiochian\.org\.au\/sgr" target="_blank" rel="noopener nofollow">Antiochian Archdiocese/);
});

test('a rule’s languages sit on its line; a timetable is the morning, then the evening under the moon', async () => {
  const { raw, get } = fresh();
  raw.prepare(VESPERS).run(PARISH);
  raw.prepare(`UPDATE schedules SET languages = '["Arabic","English"]' WHERE parish_id = ? AND title != 'Vespers'`).run(PARISH);
  const times = timesOf((await get('/sgr')).html);
  assert.match(times, /Sunday Divine Liturgy<span class="tt-lang">Arabic, English<\/span>/);
  assert.match(comingUp((await get('/sgr')).html), /<span class="etitle">Sunday Divine Liturgy<\/span><\/span>\s*<span class="esub"><span class="elang">Arabic, English<\/span><\/span>/,
    'and on its dates');
  assert.ok(times.indexOf('Divine Liturgy') < times.indexOf('<div class="eve">'), 'the morning first');
  assert.ok(times.indexOf('<div class="eve">') < times.indexOf('Vespers'), 'then the evening');
});

test('the timetable drops an ended rule and marks one that starts later or ends', async () => {
  const { raw, get } = fresh();
  rule(raw, PARISH, 3, '07:00', 'Old Matins', { effective_to: '2026-09-01' });
  rule(raw, PARISH, 3, '18:00', 'Presanctified Liturgy', { effective_from: '2026-11-04' });
  rule(raw, PARISH, 4, '18:00', 'Paraklesis', { effective_to: '2026-10-15' });
  const { html } = await get('/sgr');
  const times = timesOf(html);
  assert.doesNotMatch(times, /Old Matins/);
  assert.match(times, /Presanctified Liturgy<span class="tt-range">from 4 Nov<\/span>/);
  assert.match(times, /Paraklesis<span class="tt-range">until 15 Oct<\/span>/);
  assert.doesNotMatch(meta(html, 'name', 'description'), /Presanctified/, 'a rule that has not started is not what the times are');
});

test('several days of one service are one line', async () => {
  const { raw, get } = fresh();
  for (const d of [1, 2, 3, 4, 5]) rule(raw, PARISH, d, '18:00', 'Vespers');
  assert.match(timesOf((await get('/sgr')).html), /<span class="tt-days">Mon–Fri<\/span>\s*<span class="t-time">6<span class="t-mer">pm/);
});

test('a relative date settles on its day, starts the card there, and stays out of the index', async () => {
  const { get } = fresh();
  const { html } = await get('/sgr/next-sun');
  assert.equal(canonical(html), 'https://orthodoxy.au/sgr/2026-10-04');
  assert.equal(robots(html), 'noindex,follow');
  assert.match(title(html), /^Sunday Divine Liturgy — Sunday 4 October, 10am/);
  const cu = comingUp(html);
  assert.match(cu, /^<section class="cu-band"[^>]*>[\s\S]*?<h3 class="dh sun"><span>Sunday 4 Oct<\/span>/, 'from that day');
});

test('a service link previews its next occurrence', async () => {
  const { raw, get } = fresh();
  raw.prepare(VESPERS).run(PARISH);
  const { html } = await get('/sgr/vespers');
  assert.match(title(html), /^Vespers — Saturday 3 October, 6pm · St George Cathedral, Redfern/);
  assert.equal(robots(html), 'noindex,follow');
  const eve = (await get('/sgr/evening')).html;
  assert.equal(canonical(eve), 'https://orthodoxy.au/sgr/evening');
  assert.match(title(eve), /^Vespers — Saturday 3 October, 6pm/);
});

test('a kind or a language beside a parish previews the first that answers it, as the page opens it', async () => {
  const { raw, get } = fresh();
  rule(raw, PARISH, 2, '19:00', 'Bible Study', { event_type: 'talk' });
  raw.prepare(`UPDATE schedules SET languages = '["Arabic"]' WHERE parish_id = ? AND title = 'Sunday Divine Liturgy'`).run(PARISH);
  rule(raw, PARISH, 5, '18:00', 'Vespers', { languages: '["English"]' });
  const talks = (await get('/sgr/talks')).html;
  assert.match(title(talks), /^Bible Study — Tuesday 6 October, 7pm · St George Cathedral, Redfern/);
  assert.equal(robots(talks), 'noindex,follow');
  assert.match(card(talks), /^<section class="sheet parish has-map open ssr"/, "the parish's card, which the event opens in front of");
  assert.match(title((await get('/sgr/en')).html), /^Vespers — Friday 2 October, 6pm/, 'its own English, not the parish’s');
});

test('a word nothing else claims, beside a parish, previews the soonest event it names, as the search box reads it', async () => {
  const { raw, get } = fresh();
  const event = (t, start, end, extra = '') => raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, end_utc,
      event_type, status, mutation_type, poster_path) VALUES (?, 'manual', ?, ?, ?, 'social', 'approved', 'headless', ?)`)
    .run(PARISH, t, start, end, extra || null);
  event('Disco Night (Registration Essential)', '2026-10-17T08:00:00Z', '2026-10-17T11:00:00Z', '/posters/disco.jpg');
  event('Disco Night (Registration Essential)', '2026-11-21T08:00:00Z', '2026-11-21T11:00:00Z');
  event('Christmas Carols', '2026-12-20T08:00:00Z', '2026-12-20T10:00:00Z');
  rule(raw, PARISH, 4, '19:30', 'Choir Practice', { parish_scoped: 1 });

  const { res, html } = await get('/sgr/disco');
  assert.equal(res.status, 200);
  assert.match(title(html), /^Disco Night \(Registration Essential\) — Saturday 17 October, 7pm · St George Cathedral, Redfern/, 'the soonest');
  assert.equal(meta(html, 'property', 'og:image'), 'https://orthodoxy.au/cdn-cgi/image/width=1200,quality=80,format=jpeg,fit=scale-down/posters/disco.jpg', 'its poster previews, cut to a size WhatsApp shows');
  assert.equal(robots(html), 'noindex,follow', 'words are anybody’s: never indexed');
  assert.match(card(html), /^<section class="sheet parish has-map open ssr"/, "the parish's card, which the event opens in front of");
  for (const p of ['/disco/sgr', '/sgr/disco-night', '/SGR/Disco']) {
    assert.match(title((await get(p)).html), /^Disco Night \(Registration Essential\) — Saturday 17 October/, p);
  }
  assert.match(title((await get('/sgr/choir')).html), /^Choir Practice — Thursday 1 October, 7:30pm/, 'a rule kept to the parish’s own card is its own');
  assert.match(title((await get('/sgr/carols')).html), /^Christmas Carols — Sunday 20 December/, 'a season ahead, past the card’s usual two months');
  // Words that name nothing there: the parish's own card, still not indexed.
  const none = await get('/sgr/bbq');
  assert.equal(none.res.status, 200);
  assert.match(title(none.html), /^St George Cathedral, Redfern — /);
  assert.equal(robots(none.html), 'noindex,follow');
  // A word the grammar knows is never a search.
  assert.doesNotMatch(title((await get('/sgr/social')).html), /Choir/);
});

/** Words that name no parish, on a fresh database: a Disco Night and a Vigil each side, a bus kept to its parish. */
function wordsFixture(f = fresh()) {
  const event = (parish, t, start, extra = {}) => {
    const cols = ['parish_id', 'source_adapter', 'title', 'start_utc', 'end_utc', 'event_type', 'status', 'mutation_type', ...Object.keys(extra)];
    f.raw.prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(parish, 'manual', t, start, new Date(Date.parse(start) + 3 * 3600000).toISOString(), 'social', 'approved', 'headless', ...Object.values(extra));
  };
  event(PARISH, 'Disco Night', '2026-10-17T08:00:00Z', { poster_path: '/posters/disco.jpg' });
  event(GREEK_QLD, 'Spring Fete', '2026-10-24T00:00:00Z', { description: 'Stalls and a sausage sizzle.' });
  event(PARISH, 'Picnic on the Sunshine Coast', '2026-11-07T00:00:00Z', { poster_path: '/posters/picnic.jpg' });
  event(PARISH, 'Bus to Buderim', '2026-10-24T20:00:00Z', { parish_scoped: 1 });
  rule(f.raw, PARISH, 6, '19:00', 'All-night Vigil');
  rule(f.raw, GREEK_QLD, 6, '18:00', 'Vigil');
  return f;
}

test('words that name no parish are what the site\'s search finds: one parish, one place, several, or nothing', async () => {
  const { get } = wordsFixture();
  // One parish by its name, and nothing found elsewhere: its card. The bus
  // is St George's own business (Parish only), so Buderim is all there is.
  let { res, html } = await get('/buderim');
  assert.equal(res.status, 200);
  assert.match(title(html), /^Sunshine Coast, Buderim — /);
  assert.equal(robots(html), 'noindex,follow', 'words are anybody’s: never indexed');
  assert.match(card(html), /^<section class="sheet parish has-map open ssr"/);
  // All that is found is at one parish: its first, as /sgr/disco would.
  ({ res, html } = await get('/disco'));
  assert.equal(res.status, 200);
  assert.match(title(html), /^Disco Night — Saturday 17 October, 7pm · St George Cathedral, Redfern/);
  assert.equal(meta(html, 'property', 'og:image'), 'https://orthodoxy.au/cdn-cgi/image/width=1200,quality=80,format=jpeg,fit=scale-down/posters/disco.jpg');
  assert.equal(robots(html), 'noindex,follow');
  assert.match(title((await get('/sausage')).html), /^Spring Fete — Saturday 24 October, 10am · Sunshine Coast, Buderim/, 'by its description');
  // Several places: the words and where they were found, and no card (the page builds it).
  ({ res, html } = await get('/vigil'));
  assert.equal(res.status, 200);
  assert.equal(title(html), '“vigil” at St George Cathedral, Redfern and Sunshine Coast, Buderim | orthodoxy.au');
  assert.match(meta(html, 'name', 'description'), /^All-night Vigil · Vigil\. What orthodoxy\.au finds for “vigil”: 2 places/);
  assert.equal(robots(html), 'noindex,follow');
  assert.equal(canonical(html), undefined);
  assert.equal(card(html), '');
  // The link's other words narrow it: a jurisdiction, a region, a day.
  for (const p of ['/greek/vigil', '/qld/vigil', '/vigil/greek']) {
    assert.match(title((await get(p)).html), /^Vigil — Saturday 3 October, 6pm · Sunshine Coast, Buderim/, p);
  }
  assert.equal((await get('/sun/vigil')).res.status, 404, 'no Vigil on a Sunday');
  // One parish by name, and something elsewhere: both (Kevin, 28 Oct 2026).
  ({ html } = await get('/sunshine'));
  assert.equal(title(html), '“sunshine” at Sunshine Coast, Buderim and St George Cathedral, Redfern | orthodoxy.au');
  assert.equal(meta(html, 'property', 'og:image'), 'https://orthodoxy.au/cdn-cgi/image/width=1200,quality=80,format=jpeg,fit=scale-down/posters/picnic.jpg', 'the first poster found');
  // Nothing: a 404, as any link to nothing is.
  for (const p of ['/nosuch', '/antiochian/fete', '/the']) {
    const r = await get(p);
    assert.equal(r.res.status, 404, p);
    assert.equal(robots(r.html), 'noindex,follow', p);
  }
});

// Kevin, 2 Nov 2026: "antiochian michael" missed Kirrawee's feast, which
// says "Michael" while only its parish says "Antiochian". Each word is found
// in what a row says or in where it is, as the search box finds it.
test('words are found in what is on and in where it is: its parish, or one taking part', async () => {
  const f = wordsFixture();
  // Redfern's Vigil: "vigil" is its title, "redfern" its parish's address.
  let { res, html } = await f.get('/redfern-vigil');
  assert.equal(res.status, 200);
  assert.match(title(html), /^All-night Vigil — Saturday 3 October, 7pm · St George Cathedral, Redfern/);
  // Buderim's Fete, which Redfern takes part in: Buderim's, asked what it says.
  const fete = f.raw.prepare("SELECT id FROM events WHERE title = 'Spring Fete'").get().id;
  f.raw.prepare('INSERT INTO event_parishes (event_id, parish_id) VALUES (?, ?)').run(fete, PARISH);
  ({ res, html } = await f.get('/redfern-fete'));
  assert.equal(res.status, 200);
  assert.match(title(html), /^Spring Fete — Saturday 24 October, 10am · Sunshine Coast, Buderim/);
  // Redfern by its name is Redfern still, not the Fete it takes part in.
  assert.match(title((await f.get('/redfern')).html), /^St George Cathedral, Redfern — /);
});

test('a feast beside a parish is a service typed Feast, whatever it is called; /sgr-feast is /sgr/feast', async () => {
  const { raw, get } = fresh();
  raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, feast, start_utc, end_utc, event_type, status, mutation_type)
      VALUES (?, 'manual', 'Great Vespers', 'Archangels Michael and Gabriel', '2026-10-03T07:00:00Z', '2026-10-03T08:30:00Z', 'feast', 'approved', 'headless')`)
    .run(PARISH);
  for (const p of ['/sgr/feast', '/sgr-feast', '/feast-sgr']) {
    const { res, html } = await get(p);
    assert.equal(res.status, 200, p);
    assert.match(title(html), /^Great Vespers — Saturday 3 October, 5pm · St George Cathedral, Redfern/, p);
  }
  // Still the Vespers it is called.
  assert.match(title((await get('/sgr/vespers')).html), /^Great Vespers — Saturday 3 October/);
  // A parish's name alone asks nothing more of it.
  assert.match(title((await get('/sgr-cathedral')).html), /^St George Cathedral, Redfern — /);
});

test('a poster previews as a JPEG cut to size; a logo, an og card and a Preview as they are', () => {
  const o = 'https://orthodoxy.au';
  assert.equal(previewImage(`${o}/posters/a.png`, o), `${o}/cdn-cgi/image/width=1200,quality=80,format=jpeg,fit=scale-down/posters/a.png`);
  for (const url of [`${o}/logos/a.png`, `${o}/og/greek.jpg`, 'https://elsewhere.org/posters/a.png']) assert.equal(previewImage(url, o), url);
  // A workers.dev Preview has no image transformations.
  const pv = 'https://x-agora.kpkevpat.workers.dev';
  assert.equal(previewImage(`${pv}/posters/a.png`, pv), `${pv}/posters/a.png`);
});

test('a painted Today: no count, what is on now first with no heading, Later today after it, This evening, Tomorrow, and the evening divided off', async () => {
  const today = async (setup) => {
    const { raw, get } = fresh();
    raw.prepare('DELETE FROM schedules WHERE parish_id = ?').run(PARISH);
    setup(raw);
    return between(card((await get('/sgr')).html), '<section class="today card ptoday"', '<h2 class="sec">Timetable');
  };
  // Nothing till the evening: this evening, under its own title.
  let c = await today(raw => rule(raw, PARISH, 3, '18:00', 'Vespers'));
  assert.match(c, /<h2>This evening<\/h2><p>Wednesday 30 Sep<\/p>/);
  assert.doesNotMatch(c, /class="tsub"|class="eve"/);
  assert.match(c, /Vespers[\s\S]*<a class="see-all" href="#coming-up">Tomorrow/);
  // The day and the evening (from 2pm, as everywhere): Today, the evening under its divider.
  c = await today(raw => { rule(raw, PARISH, 3, '13:00', 'Paraklesis'); rule(raw, PARISH, 3, '18:00', 'Vespers'); });
  assert.match(c, /<h2>Today<\/h2>/);
  assert.doesNotMatch(c, /class="tsub"/, 'no Later today with nothing on now');
  assert.match(c, /Paraklesis[\s\S]*<div class="eve">[\s\S]*Vespers/);
  // On now: first, each row saying Now, with no heading of its own (Kevin, 12 Nov 2026), then Later today.
  c = await today(raw => { rule(raw, PARISH, 3, '11:00', 'Divine Liturgy'); rule(raw, PARISH, 3, '18:00', 'Vespers'); });
  assert.match(c, /<h2>Today<\/h2><p>Wednesday 30 Sep<\/p><\/div><\/header>\s*<div class="slot"><a class="erow now"[\s\S]*Divine Liturgy[\s\S]*<div class="tsub">Later today<\/div><div class="eve">[\s\S]*Vespers/);
  assert.doesNotMatch(c, /Happening now/);
  assert.doesNotMatch(c, /on now/);
  // At one time, one slot, the time said once (Kevin, 14 Nov 2026): the
  // second row's is there to be read out, not shown (next.css .etime.same).
  c = await today(raw => { rule(raw, PARISH, 3, '18:00', 'Vespers'); rule(raw, PARISH, 3, '18:00', 'Paraklesis'); rule(raw, PARISH, 3, '19:00', 'Talk'); });
  const slots = c.match(/<div class="slot">[\s\S]*?<\/a>\s*<\/div>(?=<div class="slot">|\s*<a class="see-all")/g) || [];
  assert.equal(slots.length, 2, 'the 6pm pair and the 7pm');
  assert.match(slots[0], /<span class="etime">[\s\S]*Vespers[\s\S]*<span class="etime same">[\s\S]*Paraklesis/);
  assert.doesNotMatch(slots[1], /etime same/);
  // On now together, they say Now once.
  c = await today(raw => { rule(raw, PARISH, 3, '11:00', 'Divine Liturgy'); rule(raw, PARISH, 3, '11:30', 'Baptism'); });
  assert.match(c, /<div class="slot"><a class="erow now"[^>]*>\s*<span class="etime"><i class="live"><\/i><span class="t-now">Now<\/span>[\s\S]*Divine Liturgy[\s\S]*<a class="erow now"[^>]*>\s*<span class="etime same">[\s\S]*Baptism/);
  // The day done: tomorrow, by its title and date, going on to the week.
  c = await today(raw => rule(raw, PARISH, 4, '07:00', 'Matins'));
  assert.match(c, /<h2>Tomorrow<\/h2><p>Thursday 1 Oct<\/p><\/div><\/header>\s*<div class="slot"><a class="erow"[\s\S]*Matins/);
  assert.doesNotMatch(c, /Nothing more today|class="tsub"/);
  assert.match(c, /<a class="see-all" href="#coming-up">This week/);
  // Nothing at all ahead: no Today, and no Next on the line above it.
  const { raw, get } = fresh();
  raw.prepare('DELETE FROM schedules WHERE parish_id = ?').run(PARISH);
  c = card((await get('/sgr')).html);
  assert.doesNotMatch(c, /class="today card|<small>Next/);
  // And no services, no languages: the box is what its services are tagged with.
  assert.doesNotMatch(c, /<small>Languages<\/small>/);
  assert.match(c, /<div class="summary">\s*<a class="sum sum-link"/);
});

test('an old /worship, /services-liturgy or /studies link is sent to its name for good, keeping the rest', async () => {
  const { get } = fresh();
  for (const [from, to] of [['/worship', '/services'], ['/greek/worship-liturgy?x=1', '/greek/liturgy?x=1'],
    ['/sgr/services-feast', '/sgr/feast'], ['/worship?app', '/services?app'], ['/studies', '/talks']]) {
    const { res } = await get(from);
    assert.equal(res.status, 301, from);
    assert.equal(res.headers.get('location'), to, from);
  }
});

test("a parish's /timetables link names what it narrows to, noindex, under its own canonical", async () => {
  const { raw, get } = fresh();
  raw.prepare(VESPERS).run(PARISH);
  const all = (await get('/sgr/timetables')).html;
  assert.equal(canonical(all), 'https://orthodoxy.au/sgr/timetables');
  assert.equal(robots(all), 'noindex,follow');
  const eve = (await get('/timetables/sgr/evening')).html;
  assert.equal(canonical(eve), 'https://orthodoxy.au/sgr/evening/timetables');
  assert.match(title(eve), /^Evening services at St George Cathedral, Redfern — service times/);
  assert.match(card(eve), /^<section class="sheet parish has-map open ssr"/, "the parish's card");
});

test('an event link — projected or stored — is its card, never indexed', async () => {
  const { raw, get } = fresh();
  const sid = raw.prepare('SELECT id FROM schedules WHERE parish_id = ? LIMIT 1').get(PARISH).id;
  const proj = (await get(`/${sid}:2026-10-04`));
  assert.equal(proj.res.headers.get('x-agora-page'), 'event');
  assert.match(title(proj.html), /^Sunday Divine Liturgy — Sunday 4 October, 10am/);
  assert.equal(robots(proj.html), 'noindex,follow');
  assert.equal(canonical(proj.html), `https://orthodoxy.au/${sid}:2026-10-04`);
  assert.equal(meta(proj.html, 'property', 'og:type'), 'article');
  const c = card(proj.html);
  assert.match(c, /^<section class="sheet event open ssr"/);
  // Its day, then its time, a line each under its title (Kevin, 9 Nov 2026).
  assert.match(c, /<h1>Sunday Divine Liturgy<\/h1>\s*<div class="ev-facts">\s*<p class="ev-fact ev-day"><svg[^]*?<\/svg><span>Sunday 4 October<\/span><\/p>\s*<p class="ev-fact ev-time"><svg[^]*?<\/svg><span>10am/);
  // At its own church, the parish is the place line, a pill that goes to it,
  // in place of the Parish button (Kevin, 4 Dec 2026).
  assert.match(c, /<p class="ev-fact ev-where"><svg[^]*?<\/svg><span><a class="ev-pill" href="\/sgr"><span class="av xs"[^]*?<\/span><b>St George Cathedral, Redfern<\/b><\/a><button class="ev-addr" type="button" data-copy-text="Cnr Walker &amp; Cooper Streets, Redfern NSW 2016"[^>]*><small>Cnr Walker/, 'the way to its parish, its address to copy under it');
  assert.doesNotMatch(c, /<a class="abtn" href="\/sgr">/, 'and the Parish button gone, its pill having taken the place line');
  // Its Calendar: this date first, outlined, then the Sundays after it.
  const cal = between(c, '<section class="cu-band ev-cal">', '<div class="toolbar-space');
  assert.match(cal, /<h2 class="sec">Calendar<\/h2>/);
  const dates = [...cal.matchAll(/<a class="erow([^"]*)" href="\/(\d+:[\d-]+)"/g)].map(x => [x[2], x[1].trim()]);
  assert.deepEqual(dates[0], [`${sid}:2026-10-04`, 'cur'], 'the date open first, and only it marked');
  assert.ok(dates.length > 1 && dates.slice(1).every(([id, cls]) => id.startsWith(`${sid}:`) && id > `${sid}:2026-10-04` && cls === ''), 'then its own later dates');
  assert.match(cal, /aria-current="true"/);

  const id = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, end_utc,
      event_type, status, mutation_type, poster_path, description)
    VALUES (?, 'manual', 'Feast of St George', '2026-10-10T23:00:00Z', '2026-10-11T01:00:00Z',
      'feast', 'approved', 'headless', '/posters/x.jpg', 'Vespers, then a meal.') RETURNING id`).get(PARISH).id;
  const stored = (await get(`/${id}`)).html;
  assert.match(card(stored), /<a class="ev-poster" href="\/posters\/x\.jpg" target="_blank" rel="noopener" aria-label="The poster, full size"><img src="\/posters\/x\.jpg" alt=""><\/a>/,
    'the poster opens full size');
  assert.match(card(stored), /<h1>Feast of St George<\/h1>\s*<div class="ev-facts">\s*<p class="ev-fact ev-day"><svg[^]*?<\/svg><span>Sunday 11 October<\/span><\/p>\s*<p class="ev-fact ev-time"><svg[^]*?<\/svg><span>10am – 12pm<\/span>/);
  assert.doesNotMatch(card(stored), /ev-cal"/, 'a one-off has no Calendar');
  assert.match(card(stored), /<div class="ev-desc">Vespers, then a meal\.<\/div>/);
  assert.equal(meta(stored, 'property', 'og:image'), 'https://orthodoxy.au/cdn-cgi/image/width=1200,quality=80,format=jpeg,fit=scale-down/posters/x.jpg', 'the poster previews');
  assert.equal(meta(stored, 'name', 'twitter:card'), 'summary_large_image');
});

test('a parish\'s stream and its Donate are pills on its card, its own links last in the same line, and a date\'s card has the stream unless it hides it', async () => {
  const { raw, get } = fresh();
  raw.prepare("UPDATE parishes SET live_url = 'https://youtube.com/@sgr', donation_url = 'https://give.example/sgr' WHERE id = ?").run(PARISH);
  raw.prepare("INSERT INTO parish_links (parish_id, slug, label, url) VALUES (?, 'fund', 'Building fund', 'https://give.example/fund')").run(PARISH);
  const c = card((await get('/sgr')).html);
  const acts = between(c, '<div class="actions">', '<div class="summary">');
  assert.match(acts, /<a class="abtn" href="https:\/\/youtube\.com\/@sgr" target="_blank" rel="noopener"><svg[^]*?<span>Watch live<\/span><\/a>/);
  assert.match(acts, /<a class="abtn" href="https:\/\/give\.example\/sgr" target="_blank" rel="noopener"><svg[^]*?<span>Donate<\/span><\/a>/);
  assert.ok(acts.indexOf('Watch live') < acts.indexOf('Donate'));
  assert.match(acts, /<a class="abtn" href="https:\/\/give\.example\/fund" target="_blank" rel="noopener"><svg[^]*?<span>Building fund<\/span><\/a>\s*<\/div>\s*$/,
    'its own links last in the same line');
  assert.doesNotMatch(c, /p-links|lbtn/, 'no second row of links');

  const sid = raw.prepare('SELECT id FROM schedules WHERE parish_id = ? LIMIT 1').get(PARISH).id;
  assert.match(card((await get(`/${sid}:2026-10-04`)).html), /<span>Watch live<\/span>/);
  const id = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type, hide_live)
    VALUES (?, 'manual', 'Parish picnic', '2026-10-10T23:00:00Z', 'social', 'approved', 'headless', 1) RETURNING id`).get(PARISH).id;
  assert.doesNotMatch(card((await get(`/${id}`)).html), /Watch live/, 'hide_live hides the stream');
});

test('a cancelled occurrence previews as cancelled, and its card says so', async () => {
  const { raw, get } = fresh();
  const sid = raw.prepare('SELECT id FROM schedules WHERE parish_id = ? LIMIT 1').get(PARISH).id;
  raw.prepare(`INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind) VALUES (?, '2026-10-04', 'cancelled')`).run(sid);
  const { html } = await get(`/${sid}:2026-10-04`);
  assert.match(meta(html, 'name', 'description'), /^CANCELLED\./);
  assert.match(card(html), /<div class="ev-band off cancelled"[^>]*>\s*<span class="ev-band-kind"><span class="kpill"[^>]*>Liturgy<\/span><\/span>/);
  assert.match(card(html), /<div class="ev-head off cancelled">\s*<div class="ev-kind"><span class="ev-off">Cancelled<\/span><\/div>/);
  // And on its parish's Coming up, struck through rather than gone.
  assert.match(comingUp((await get('/sgr')).html), /<a class="erow tomb cancelled" href="\/\d+:2026-10-04">[\s\S]*?<span class="etomb">Cancelled<\/span>/);
});

test('a cancelled event is veiled over its poster and its words', async () => {
  const { raw, get } = fresh();
  const id = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, end_utc,
      event_type, status, mutation_type, poster_path, description)
    VALUES (?, 'manual', 'Youth Retreat', '2026-10-10T23:00:00Z', '2026-10-11T01:00:00Z',
      'youth', 'cancelled', 'headless', '/posters/x.jpg', 'Register below.') RETURNING id`).get(PARISH).id;
  const c = card((await get(`/${id}`)).html);
  assert.match(c, /<a class="ev-poster off cancelled" href="\/posters\/x\.jpg"[^>]*><img src="\/posters\/x\.jpg" alt=""><span class="off-veil"><span>This event has been cancelled<\/span><\/span><\/a>/);
  // The words' veil is a label: a tap lifts it, with no script.
  assert.match(c, /<div class="ev-desc off cancelled"><label class="off-veil"><input type="checkbox" hidden aria-label="Read the description"><span>This event has been cancelled<small>Tap to read the description<\/small><\/span><\/label><div class="ev-desc-text">Register below\.<\/div><\/div>/);
});

test('a cancellation’s message is the card’s words, in place of the description, unveiled', async () => {
  const { raw, get } = fresh();
  const id = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status,
      mutation_type, description, cancel_note)
    VALUES (?, 'manual', 'Family Day Retreat', '2026-10-10T23:00:00Z', 'social', 'cancelled', 'headless',
      'Activities for the whole family.', 'Regretfully postponed.
A new date in the new year.') RETURNING id`).get(PARISH).id;
  const c = card((await get(`/${id}`)).html);
  assert.match(c, /<div class="ev-desc ev-cancel-note">Regretfully postponed\.<br>A new date in the new year\.<\/div>/);
  assert.doesNotMatch(c, /Activities for the whole family/);
  assert.doesNotMatch(c, /class="ev-desc off/);
  // A date of a service too, from its override.
  const sid = raw.prepare('SELECT id FROM schedules WHERE parish_id = ? LIMIT 1').get(PARISH).id;
  raw.prepare(`INSERT INTO schedule_overrides (schedule_id, occurrence_date, kind, cancel_note) VALUES (?, '2026-10-04', 'cancelled', 'Father is away.')`).run(sid);
  assert.match(card((await get(`/${sid}:2026-10-04`)).html), /<div class="ev-desc ev-cancel-note">Father is away\.<\/div>/);
});

test('an event and a rule held at another parish, or a place, say where', async () => {
  const { raw, get } = fresh();
  const venue = raw.prepare(`SELECT id, name, address FROM parishes
    WHERE id NOT IN (?, '_unassigned') AND address IS NOT NULL ORDER BY id LIMIT 1`).get(PARISH);
  const at = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status,
      mutation_type, location_parish_id)
    VALUES (?, 'manual', 'Deanery Vespers', '2026-10-03T07:00:00Z', 'vespers', 'approved', 'headless', ?)
    RETURNING id`).get(PARISH, venue.id).id;
  const away = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status,
      mutation_type, location_override, location_lat, location_lng)
    VALUES (?, 'manual', 'Youth retreat', '2026-10-04T00:00:00Z', 'youth', 'approved', 'headless',
      'Antiochian Village, Kangaroo Valley', -34.75, 150.53) RETURNING id`).get(PARISH).id;
  const atPage = await get(`/${at}`);
  const vslug0 = raw.prepare('SELECT acronym FROM parishes WHERE id = ?').get(venue.id).acronym || venue.id;
  assert.match(card(atPage.html), new RegExp(`<a class="ev-pill" href="/${String(vslug0).toLowerCase().replace(/\s+/g, '')}">[^]*?<b>${venue.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;')}</b></a><button class="ev-addr" type="button" data-copy-text="[^"]*"[^>]*><small>${venue.address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;')}<i class="ev-addr-copy">`),
    "the parish it is at, its pill over that parish's own address");
  assert.match(card(atPage.html), /<a class="abtn" href="\/sgr">/, 'and the host still has its Parish button');
  assert.ok(meta(atPage.html, 'name', 'description').includes(venue.address), 'and its preview says that address, not the host\'s');
  assert.match(card(atPage.html), /<h2 class="sec">Parishes<\/h2>[\s\S]*<small>Hosting<\/small>[\s\S]*<small>Held here<\/small>/,
    'both parishes are named, each with its part');
  const vrow = raw.prepare('SELECT jurisdiction, full_name, name FROM parishes WHERE id = ?').get(venue.id);
  const band = between(card(atPage.html), '<div class="ev-band"', '<div class="ev-head');
  assert.ok(band.includes(`--j:${jurisColors.jurisdictionColorFrom({}, vrow.jurisdiction)}`), "its band in the colour of the venue's jurisdiction");
  assert.ok(band.includes(`<span class="ev-at-name">${(vrow.full_name || vrow.name).replace(/&/g, '&amp;')}</span></a>`), 'and naming the church it is held in');
  // And it is on the venue's own card, naming its host.
  const vslug = raw.prepare('SELECT acronym FROM parishes WHERE id = ?').get(venue.id).acronym || venue.id;
  assert.match(comingUp((await get(`/${String(vslug).toLowerCase().replace(/\s+/g, '')}/2026-10-03`)).html),
    new RegExp(`href="/${at}"[\\s\\S]*?Hosted by `), "the venue's Coming up lists it, hosted by its parish");
  const place = card((await get(`/${away}`)).html);
  // Words: the place's name over the rest, the whole a button that copies them.
  assert.match(place, /<p class="ev-fact ev-where"><svg[^]*?<\/svg><span><button class="ev-addr" type="button" data-copy-text="Antiochian Village, Kangaroo Valley"[^>]*><b>Antiochian Village<\/b><small>Kangaroo Valley<i class="ev-addr-copy">/);
  // Google Maps searches the words, not the pin a geocoder made of them (Kevin, 4 Dec 2026).
  assert.match(place, /maps\/search\/\?api=1&amp;query=Antiochian%20Village%2C%20Kangaroo%20Valley"[^>]*>.*<span>Google Maps<\/span>/, 'and Google Maps searches the address, not its coordinates');
});

test("an event at its parish opens the parish's Google Maps place, and a room there stays the parish's", async () => {
  const { raw, get } = fresh();
  raw.prepare("UPDATE parishes SET maps_url = 'https://maps.google.com/?cid=123' WHERE id = ?").run(PARISH);
  const own = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', 'Name day lunch', '2026-10-04T02:00:00Z', 'social', 'approved', 'headless') RETURNING id`).get(PARISH).id;
  // /955: "Church Hall", once put in Papua New Guinea by the geocoder.
  const hall = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status,
      mutation_type, location_override, location_lat, location_lng, lat, lng)
    VALUES (?, 'manual', 'Fish and chips', '2026-10-04T02:00:00Z', 'social', 'approved', 'headless',
      'Church Hall', -6.2, 155.5, -6.2, 155.5) RETURNING id`).get(PARISH).id;
  for (const id of [own, hall]) {
    const c = card((await get(`/${id}`)).html);
    assert.match(c, /<a class="abtn primary" href="https:\/\/maps\.google\.com\/\?cid=123"/, `${id}: the parish's own Maps place, not a pin`);
    assert.match(c, /<a class="ev-pill" href="\/sgr">/, `${id}: the parish is the place line`);
  }
  const c = card((await get(`/${hall}`)).html);
  assert.match(c, /<\/a><small class="ev-room">Church Hall<\/small><button class="ev-addr" type="button" data-copy-text="Cnr Walker &amp; Cooper Streets, Redfern NSW 2016"[^>]*><small>Cnr Walker/, 'the room under the parish, over its address to copy');
  assert.doesNotMatch(c, /-6\.2|155\.5/, 'and nothing of the far-off pin');
});

test("an event's card names the parishes taking part in it", async () => {
  const { raw, get } = fresh();
  const others = raw.prepare(`SELECT id, name FROM parishes WHERE id NOT IN (?, '_unassigned') ORDER BY id LIMIT 2`).all(PARISH);
  const id = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', 'Festival', '2026-10-10T23:00:00Z', 'social', 'approved', 'headless') RETURNING id`).get(PARISH).id;
  for (const o of others) raw.prepare('INSERT INTO event_parishes (event_id, parish_id) VALUES (?, ?)').run(id, o.id);
  const c = card((await get(`/${id}`)).html);
  for (const o of others) assert.ok(c.includes(`<b>${o.name.replace(/&/g, '&amp;')}</b><small>Taking part</small>`), o.name);
  // A lone host needs no list.
  const alone = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', 'Picnic', '2026-10-11T23:00:00Z', 'social', 'approved', 'headless') RETURNING id`).get(PARISH).id;
  assert.doesNotMatch(card((await get(`/${alone}`)).html), /Parishes<\/h2>/);
  assert.doesNotMatch(c, /ev-parishes/, 'three parishes are not folded');
  // Past four, the rest fold under a fade until Show all, with no script.
  const many = raw.prepare(`SELECT id FROM parishes WHERE id NOT IN (?, '_unassigned') ORDER BY id LIMIT 6`).all(PARISH);
  const big = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', 'Deanery Vespers', '2026-10-12T07:00:00Z', 'prayer', 'approved', 'headless') RETURNING id`).get(PARISH).id;
  for (const o of many) raw.prepare('INSERT INTO event_parishes (event_id, parish_id) VALUES (?, ?)').run(big, o.id);
  assert.match(card((await get(`/${big}`)).html),
    /<section class="ev-parishes folded"><div class="lists">[\s\S]*<\/div><label class="ctimes-open"><input type="checkbox" hidden><span>Show all 7 parishes<\/span>/);
});

test("an event's card says its kind in a pill, and its subtitle under its title", async () => {
  const { raw, get } = fresh();
  const id = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, feast, start_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', 'Men''s Group', 'St Joseph the Betrothed', '2026-10-10T08:00:00Z', 'talk', 'approved', 'headless') RETURNING id`).get(PARISH).id;
  const c = card((await get(`/${id}`)).html);
  // No poster: the band says the kind at its head, in the parish's colour, and the church at its foot.
  assert.match(c, /<div class="ev-band" style="--j:#8d52e3">\s*<span class="ev-band-kind"><span class="kpill" style="--k-bg:[^"]+">Talk<\/span><\/span>\s*<a class="ev-at" href="\/sgr"><span class="av [^>]*>[\s\S]*?<\/span><span class="ev-at-name">St George Antiochian Orthodox Cathedral<\/span><\/a><\/div>/);
  assert.match(c, /<div class="ev-head">\s*<h1>Men&#39;s Group<\/h1>\s*<p class="ev-sub">St Joseph the Betrothed<\/p>/, 'and not again over the title');
  // A poster has no band: the pill is over the title.
  const poster = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type, poster_path)
    VALUES (?, 'manual', 'Talk night', '2026-10-11T08:00:00Z', 'talk', 'approved', 'headless', '/posters/t.jpg') RETURNING id`).get(PARISH).id;
  assert.match(card((await get(`/${poster}`)).html), /<div class="ev-kind"><span class="kpill" style="--k-bg:[^"]+">Talk<\/span><\/div>\s*<h1>Talk night<\/h1>/);
});

test("a row's poster is the page's own thumbnail, at the page's address for it", async () => {
  const { raw, get } = fresh();
  raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, event_type, status, mutation_type, poster_path)
    VALUES (?, 'manual', 'Talk night', '2026-10-11T08:00:00Z', 'talk', 'approved', 'headless', '/posters/t.jpg?v=3')`).run(PARISH);
  const c = card((await get('/sgr')).html);
  // Cut to the row's size, the whole poster named for where there is nothing to cut it (a Preview).
  assert.match(c, /<img class="ethumb" src="\/cdn-cgi\/image\/width=160,quality=78,format=auto,fit=scale-down\/posters\/t\.jpg\?v=3" data-full="\/posters\/t\.jpg\?v=3" alt="" loading="lazy" onerror="[^"]+">/);
  // The page's row takes this one's place asking for the same address, so it has the picture already (next.js posterThumb).
  const page = fs.readFileSync(new URL('../../public/next/next.js', import.meta.url), 'utf8');
  assert.ok(page.includes(`/cdn-cgi/image/width=\${width},quality=78,format=auto,fit=scale-down\${p}`), 'next.js cuts its thumbnails the same way');
  assert.ok(page.includes(`posterThumb(e.poster_path, 160, 'ethumb')`), 'and a row\'s to the same width');
  assert.equal(ROW_THUMB, 'width=160,quality=78,format=auto,fit=scale-down');
});

test('the home page is the site, indexable; anything else is the page with its words, noindex', async () => {
  const { get } = fresh();
  const home = await get('/');
  assert.equal(home.res.status, 200);
  assert.equal(title(home.html), 'Orthodox Services &amp; Events — orthodoxy.au');
  assert.equal(robots(home.html), 'index,follow');
  assert.equal(canonical(home.html), 'https://orthodoxy.au/');
  assert.equal(card(home.html), '');
  for (const p of ['/greek/next-sun', '/2026-10-25', '/donate', '/greek/donate', '/greek/social']) {
    const { res, html } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(robots(html), 'noindex,follow', p);
    assert.equal(canonical(html), undefined, `${p}: no claim to be the home page`);
    assert.equal(title(html), 'Orthodox Services &amp; Events — orthodoxy.au', p);
  }
  assert.equal(await get('/sgr', { method: 'POST' }), null, 'only a GET or a HEAD');
  assert.equal(await get('/admin'), null, "a site path is not the page's");
  assert.equal(await get('/apple-touch-icon.png'), null, 'nor is a file');
});

test('a join link says it is the sign-up form, over the parish\'s card, never indexed, never the lite version', async () => {
  const { get } = freshLite();
  const at = await get('/sgr/join');
  assert.equal(at.res.status, 200);
  assert.equal(title(at.html), 'Become an editor · St George Cathedral, Redfern — orthodoxy.au');
  assert.equal(meta(at.html, 'property', 'og:title'), 'Become an editor · St George Cathedral, Redfern');
  assert.match(meta(at.html, 'name', 'description'), /^Sign up to keep this parish's service times/);
  assert.equal(robots(at.html), 'noindex,follow');
  assert.equal(canonical(at.html), undefined);
  assert.equal(meta(at.html, 'property', 'og:image'), 'https://orthodoxy.au/og/antiochian.jpg', "the parish's own picture");
  assert.match(card(at.html), /St George Cathedral/, "the parish's card, painted under the form");
  const any = await get('/join');
  assert.equal(title(any.html), 'Become an editor — orthodoxy.au');
  assert.match(meta(any.html, 'name', 'description'), /which parish, your name and your role there/);
  assert.equal(robots(any.html), 'noindex,follow');
  // The form is the page's script, which the lite version has none of.
  const { env } = freshLite();
  for (const p of ['/sgr/join', '/join']) {
    const res = await servePage(new Request(`https://orthodoxy.au${p}`, { headers: { cookie: 'agora_lite=1' } }), env, {}, { now: NOW });
    assert.match(await res.text(), /<script src="\/next\/next\.js"><\/script>/, `${p}: the full page`);
    assert.equal(res.headers.get('x-agora-page'), p === '/join' ? 'other' : 'parish', p);
  }
});

test('a link to a parish, an event or a list that is not here is a 404, noindex', async () => {
  const { get } = fresh();
  for (const p of ['/nosuch', '/greek/nosuch', '/999999', '/999999:2026-10-04', '/nosuch+other']) {
    const { res, html } = await get(p);
    assert.equal(res.status, 404, p);
    assert.equal(robots(html), 'noindex,follow', p);
    assert.match(html, /<script src="\/next\/next\.js"><\/script>/, `${p}: still the page, to go on from`);
  }
});

test('?app, the old way into the app, is the same page', async () => {
  const { get } = fresh();
  const { res, html } = await get('/sgr?app');
  assert.equal(res.headers.get('x-agora-page'), 'parish');
  assert.equal(canonical(html), 'https://orthodoxy.au/sgr');
  const admin = await get('/sgr', { headers: { cookie: 'agora_admin=1' } });
  assert.equal(admin.res.headers.get('x-agora-page'), 'parish', 'and an admin gets it too: editing is on the page');
});

test('any failure is the page as deployed, which says nothing it cannot know', async () => {
  const broken = { DB: { prepare() { throw new Error('D1 is down'); } }, ASSETS: assets() };
  const res = await servePage(new Request('https://orthodoxy.au/sgr'), broken, {}, { now: NOW });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-agora-page'), 'failed-open');
  const html = await res.text();
  assert.equal(html, SHELL);
  assert.equal(robots(html), 'noindex,follow', 'the page as deployed is kept out of the index');
  assert.equal(canonical(html), undefined);
  const noPage = { DB: broken.DB, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  assert.equal(await servePage(new Request('https://orthodoxy.au/sgr'), noPage, {}, { now: NOW }), null,
    'no page to wrap: the caller hands it to the asset layer');
});

test('a page without the marks is served as it is', async () => {
  const { env } = fresh();
  env.ASSETS = assets('<html><head><title>x</title></head><body></body></html>');
  const res = await servePage(new Request('https://orthodoxy.au/sgr'), env, {}, { now: NOW });
  assert.equal(await res.text(), '<html><head><title>x</title></head><body></body></html>');
});

test('the ETag is the finished page: a 304 for the same, a new one when the page is deployed again', async () => {
  const { env } = fresh();
  const first = await servePage(new Request('https://orthodoxy.au/sgr'), env, {}, { now: NOW });
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const again = await servePage(new Request('https://orthodoxy.au/sgr', { headers: { 'if-none-match': etag } }), env, {}, { now: NOW });
  assert.equal(again.status, 304);
  env.ASSETS = assets(SHELL.replace('</body>', '<!-- deployed again --></body>'));
  const redeployed = await servePage(new Request('https://orthodoxy.au/sgr', { headers: { 'if-none-match': etag } }), env, {}, { now: NOW });
  assert.equal(redeployed.status, 200);
  assert.notEqual(redeployed.headers.get('etag'), etag);
  assert.match(await redeployed.text(), /deployed again/);
});

test('HEAD gets the headers without the body', async () => {
  const { env } = fresh();
  const res = await servePage(new Request('https://orthodoxy.au/sgr', { method: 'HEAD' }), env, {}, { now: NOW });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '');
});

test('a name cannot break out of the page or its structured data', async () => {
  const { raw, get } = fresh();
  raw.prepare('UPDATE parishes SET full_name = ? WHERE id = ?').run('St George </script><b>x</b> "q"', PARISH);
  const { html } = await get('/sgr');
  assert.doesNotMatch(html, /<\/script><b>/);
  assert.match(html, /St George \\u003c\/script>\\u003cb>/, 'JSON-LD escapes <');
  assert.match(card(html), /<h1>St George &lt;\/script&gt;&lt;b&gt;x&lt;\/b&gt; &quot;q&quot;<\/h1>/);
});

test("the card wears the parish's colour: its jurisdiction's, as /admin set it", async () => {
  const { raw, get } = fresh();
  raw.prepare(`INSERT INTO jurisdiction_colors (jurisdiction, color) VALUES ('antiochian', '#123456')`).run();
  const c = card((await get('/sgr')).html);
  assert.match(c, /^<section class="sheet parish has-map open ssr"[^>]*style="--j:#123456"/);
  assert.match(c, /<div class="tt" style="--pc:#123456">/);
});

// ── the sitemap ──────────────────────────────────────────────────────────

test('the sitemap lists every parish, and the collections that list somebody', async () => {
  const { raw, get } = fresh();
  raw.prepare(`UPDATE schedules SET languages = '["Arabic","English"]' WHERE parish_id = ?`).run(PARISH);
  const { res, html } = await get('/sitemap.xml');
  assert.match(res.headers.get('content-type'), /xml/);
  const locs = [...html.matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => m[1]);
  const n = raw.prepare("SELECT COUNT(*) n FROM parishes WHERE id != '_unassigned'").get().n;
  const parishes = locs.filter(l => !COLLECTION_PATHS.has(l.slice('https://orthodoxy.au'.length)));
  assert.equal(parishes.length, n + 1, 'the home page and every parish');
  assert.ok(locs.includes('https://orthodoxy.au/sgr'), 'by acronym where there is one');
  assert.ok(locs.every(l => !/\d+:\d{4}/.test(l)), 'no events');
  const inMap = locs.filter(l => COLLECTION_PATHS.has(l.slice('https://orthodoxy.au'.length)));
  for (const p of ['/services/en', '/sun/liturgy', '/greek', '/antiochian']) {
    assert.ok(inMap.includes(`https://orthodoxy.au${p}`), `${p}: a collection with parishes in it`);
  }
  for (const p of ['/serbian', '/monasteries', '/talks', '/social']) {
    assert.ok(!inMap.includes(`https://orthodoxy.au${p}`), `${p}: nobody in the seed`);
  }
});

test('a monastery on file puts /monasteries in the sitemap, and a talk /talks', () => {
  const { raw } = fresh();
  const parishes = raw.prepare("SELECT * FROM parishes WHERE id != '_unassigned'").all();
  const rules = () => raw.prepare('SELECT * FROM schedules WHERE active = 1').all();
  const ids = (ps) => indexedCollections({ parishes: ps, rules: rules(), overrides: {}, logos: {} }, NOW, 'https://orthodoxy.au')
    .map(c => c.id);
  assert.ok(!ids(parishes).includes('monasteries'));
  const named = parishes.map(p => (p.id === PARISH ? { ...p, name: 'St George Monastery, Redfern' } : p));
  assert.ok(ids(named).includes('monasteries'));
  assert.ok(!ids(parishes).includes('talks'));
  rule(raw, PARISH, 2, '19:00', 'Bible Study');
  raw.prepare("UPDATE schedules SET event_type = 'talk' WHERE title = 'Bible Study'").run();
  assert.ok(ids(parishes).includes('talks'), 'v3 answers /talks as a collection like any other');
});

// ── a filter link: its timetable's heading, and a collection's card ──────

test('/timetables is every parish and its times, under its own heading, noindex, with no card', async () => {
  const { get } = fresh();
  const { res, html } = await get('/timetables');
  assert.equal(res.headers.get('x-agora-page'), 'timetable');
  assert.equal(canonical(html), 'https://orthodoxy.au/timetables');
  assert.equal(robots(html), 'noindex,follow');
  assert.equal(title(html), 'Orthodox parishes and times | orthodoxy.au');
  assert.equal(card(html), '', 'not a collection: the page itself, filtered');
});

test("a jurisdiction and a region narrow the parishes; the canonical is the app's order", async () => {
  const { raw, get } = fresh();
  rule(raw, GREEK_QLD, 0, '09:00', 'Divine Liturgy');
  const { html } = await get('/QLD/timetables/greek');
  assert.equal(canonical(html), 'https://orthodoxy.au/greek/qld', '/timetables is what the page is, not part of its name');
  assert.equal(title(html), 'Greek Orthodox parishes and times in Queensland | orthodoxy.au');
  assert.match(meta(html, 'name', 'description'), /^1 parish: Sunshine Coast, Buderim\.$/);
  assert.deepEqual(listed(raw, '/greek/qld'), ['Sunshine Coast, Buderim']);
  assert.equal(meta((await get('/antiochian/qld')).html, 'name', 'description'), 'Nothing on file for this yet.');
});

test('several jurisdictions or days are one link, said together, in the app\'s order', async () => {
  const { raw, get } = fresh();
  rule(raw, GREEK_QLD, 0, '09:00', 'Divine Liturgy');
  rule(raw, PARISH, 5, '18:00', 'Vespers');
  const { html } = await get('/greek/antiochian');
  assert.equal(canonical(html), 'https://orthodoxy.au/antiochian+greek');
  assert.equal(title(html), 'Antiochian and Greek Orthodox parishes and times | orthodoxy.au');
  const both = listed(raw, '/greek+antiochian');
  assert.ok(both.includes('Sunshine Coast, Buderim') && both.includes('St George Cathedral, Redfern'));
  assert.ok(!both.some(n => /serbian/i.test(n)));
  const days = (await get('/fri/sun')).html;
  assert.equal(canonical(days), 'https://orthodoxy.au/sun+fri');
  assert.equal(title(days), 'Orthodox services on Sundays and Fridays | orthodoxy.au');
  assert.ok(listed(raw, '/sun+fri').includes('St George Cathedral, Redfern'), 'its Friday Vespers');
  assert.ok(!listed(raw, '/mon+tue').includes('St George Cathedral, Redfern'));
});

test('a service, a day and a part of the day narrow the rules', async () => {
  const { raw, get } = fresh();
  rule(raw, PARISH, 6, '18:00', 'Vespers');
  assert.equal(title((await get('/evening')).html), 'Orthodox evening services | orthodoxy.au');
  assert.ok(listed(raw, '/evening').includes('St George Cathedral, Redfern'));
  assert.ok(listed(raw, '/sat/evening').includes('St George Cathedral, Redfern'), 'its Saturday Vespers');
  assert.ok(!listed(raw, '/sun/evening').includes('St George Cathedral, Redfern'), 'a 10am Liturgy is not an evening service');
  assert.equal(title((await get('/sun/liturgy')).html), 'Orthodox Liturgies on Sundays | orthodoxy.au');
  assert.ok(!listed(raw, '/sat/liturgy').length, 'a Saturday evening Vespers is not a Saturday Liturgy');
  assert.equal(title((await get('/services')).html), 'Orthodox service times | orthodoxy.au');
  assert.equal(title((await get('/greek/services/en')).html), 'Greek Orthodox service times in English | orthodoxy.au');
  assert.equal(title((await get('/prayer')).html), 'Orthodox prayer services | orthodoxy.au');
});

test('a language narrows to the services tagged with it, never the parish\'s own claim', async () => {
  const { raw, get } = fresh();
  raw.prepare(`UPDATE schedules SET languages = '["English"]' WHERE parish_id = ?`).run(PARISH);
  rule(raw, 'antiochian-stelias-wollongong', 0, '09:00', 'Divine Liturgy', { languages: '["Arabic","English"]' });
  // A parish that says English and has no service tagged so is not under /en.
  raw.prepare(`UPDATE parishes SET languages = '["English"]' WHERE id = 'antiochian-stmichaelgabriel-ryde'`).run();
  rule(raw, 'antiochian-stmichaelgabriel-ryde', 0, '09:00', 'Divine Liturgy');
  assert.ok(!listed(raw, '/en').includes('Sts Michael & Gabriel, Ryde'));
  const full = listed(raw, '/en-only');
  assert.ok(full.includes('St George Cathedral, Redfern'));
  assert.ok(!full.includes('St Elias, Wollongong'), 'Arabic and English is not English only');
  assert.equal(title((await get('/en-only')).html), 'Orthodox fully-English services | orthodoxy.au');
  for (const p of ['/en', '/english', '/bilingual', '/half-english', '/english-half', '/some-english']) {
    const names = listed(raw, p);
    assert.ok(names.includes('St Elias, Wollongong'), p);
    assert.ok(names.includes('St George Cathedral, Redfern'), p);
    const { html } = await get(p);
    assert.equal(title(html), 'Orthodox services in English | orthodoxy.au', p);
    assert.equal(canonical(html), 'https://orthodoxy.au/en', p);
  }
  for (const p of ['/english-only', '/full-english']) {
    assert.equal(canonical((await get(p)).html), 'https://orthodoxy.au/en-only', p);
  }
  const lit = (await get('/sun/liturgy/full-english')).html;
  assert.equal(title(lit), 'Orthodox fully-English Liturgies on Sundays | orthodoxy.au');
  assert.equal(canonical(lit), 'https://orthodoxy.au/sun/liturgy/en-only');
});

test('several parishes by name are their maker\'s list: named in the title, noindex, no card', async () => {
  const { raw, get } = fresh();
  raw.prepare("UPDATE parishes SET acronym = 'SMG' WHERE id = 'antiochian-stmichaelgabriel-ryde'").run();
  rule(raw, PARISH, 2, '19:00', 'Choir practice', { parish_scoped: 1 });
  const { html } = await get('/smg+sgr');
  assert.equal(canonical(html), 'https://orthodoxy.au/smg+sgr');
  assert.equal(robots(html), 'noindex,follow');
  assert.equal(title(html), 'SMG and SGR | orthodoxy.au', 'a few parishes, said by their acronyms (Kevin, 2 Nov 2026)');
  assert.equal(card(html), '');
  assert.match(timesOf((await get('/sgr')).html), /Choir practice/, 'a parish_scoped rule is on its own card');
});

test('a link that names parishes and asks something previews what is on there next, by its poster', async () => {
  const { raw, get } = fresh();
  raw.prepare("UPDATE parishes SET acronym = 'SMG' WHERE id = 'antiochian-stmichaelgabriel-ryde'").run();
  const feast = raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, end_utc, event_type, status, mutation_type, poster_path)
      VALUES (?, 'manual', ?, ?, ?, 'feast', 'approved', 'headless', ?)`);
  // Saturday 3 October 5pm at Ryde, with its poster; Sunday 4 October 9:45am at Redfern.
  feast.run('antiochian-stmichaelgabriel-ryde', 'Great Vespers', '2026-10-03T07:00:00Z', '2026-10-03T08:30:00Z', '/posters/smg-vespers.jpg');
  feast.run(PARISH, 'Feast of Saint Michael', '2026-10-03T22:45:00Z', '2026-10-04T01:00:00Z', null);
  const { html } = await get('/smg+sgr/feast');
  assert.equal(title(html), 'Feasts at SMG and SGR | orthodoxy.au');
  assert.equal(meta(html, 'name', 'description'),
    'Sat 3 Oct 5pm: Great Vespers at Sts Michael &amp; Gabriel, Ryde · Sun 4 Oct 9:45am: Feast of Saint Michael at St George Cathedral, Redfern.',
    'their timetables hold no feast: what is on is said instead of "Nothing on file"');
  assert.equal(meta(html, 'property', 'og:image'), previewImage('https://orthodoxy.au/posters/smg-vespers.jpg', 'https://orthodoxy.au'));
  assert.equal(meta(html, 'name', 'twitter:card'), 'summary_large_image');
  // Nothing on in the weeks ahead: as before.
  raw.prepare("DELETE FROM events").run();
  assert.equal(meta((await get('/smg+sgr/feast')).html, 'name', 'description'), 'Nothing on file for this yet.');
});

test('a collection is indexed, under its own name, with its own preview and its card', async () => {
  const { raw, get } = fresh();
  raw.prepare(`UPDATE schedules SET languages = '["Arabic","English"]'`).run();
  const en = (await get('/en/services')).html;
  assert.equal(robots(en), 'index,follow');
  assert.equal(canonical(en), 'https://orthodoxy.au/services/en');
  assert.match(meta(en, 'name', 'description'), /^Parishes with services in English\. \d+ parish/, 'what it holds, then who');
  assert.equal(meta(en, 'property', 'og:image'), 'https://orthodoxy.au/og/c-english.jpg');
  const c = card(en);
  assert.match(c, /^<section class="sheet collection has-map open ssr" role="dialog" aria-label="English services">/);
  assert.match(c, /<div class="sheet-scroll"><div class="card-map" aria-hidden="true"><\/div>/, "room for the page's map at its top, under its bar, scrolling with the card");
  assert.match(c, /<div class="chero soft" style="--c:#1d4ed8">\s*<span class="ckicker">Language<\/span>\s*<h1>English services<\/h1>/,
    "in the collection's own look (collections.js)");
  assert.match(c, /<a class="citem-head" href="\/sgr">[\s\S]*?<b>St George Cathedral, Redfern<\/b>/, 'each parish a link to its card');
  assert.match(c, /<div class="tt compact"/, 'with its times');
  assert.match(c, /<section class="ctimes stacked">\s*<label class="cstack"><input type="checkbox" hidden>\s*<span class="stackrow"><span class="av stack"[\s\S]*?<b>\d+ parishes<\/b>/,
    'folded behind a stack of their logos, which opens with no script');

  const sun = (await get('/liturgy/sunday')).html;
  assert.equal(canonical(sun), 'https://orthodoxy.au/sun/liturgy', 'however the link spells it');
  raw.prepare(VESPERS).run(PARISH);
  const times = (h) => between(card(h), '<a class="citem-head" href="/sgr">', '</article>');
  const sunTimes = times((await get('/sun/liturgy')).html);
  assert.match(sunTimes, /Sunday Divine Liturgy/);
  assert.doesNotMatch(sunTimes, /Vespers/, "a collection's timetables are the lines that answer it");
  assert.match(times((await get('/antiochian')).html), /Sunday Divine Liturgy[\s\S]*Vespers/, 'and a jurisdiction asks nothing of them');
  assert.equal(robots(sun), 'index,follow');
  assert.equal(meta(sun, 'property', 'og:image'), 'https://orthodoxy.au/og/c-sunday.jpg');

  const greek = (await get('/greek')).html;
  assert.equal(robots(greek), 'index,follow');
  assert.equal(meta(greek, 'property', 'og:image'), 'https://orthodoxy.au/og/greek.jpg', "the jurisdiction's card, with no logo");
  assert.match(card(greek), /<div class="chero" style="background:radial-gradient\(/, "a jurisdiction's look is its colour");
});

test('every other link stays noindex: a hand-picked list, a mix of filters, an empty collection', async () => {
  const { raw, get } = fresh();
  rule(raw, GREEK_QLD, 0, '09:00', 'Divine Liturgy');
  for (const p of ['/smg+sgr', '/greek/qld', '/greek/en', '/sun', '/timetables', '/serbian', '/in-macedonian']) {
    const { html } = await get(p);
    assert.equal(robots(html), 'noindex,follow', p);
  }
  assert.equal(card((await get('/serbian')).html), '', 'an empty collection has no card to paint');
  assert.equal(meta((await get('/greek/qld')).html, 'property', 'og:image'), 'https://orthodoxy.au/og/greek.jpg');
});

// ── a city's own pages ───────────────────────────────────────────────────

test("a city's English services are a page of their own: indexed, named for the search, its times said", async () => {
  const { raw, get } = fresh();
  raw.prepare(`UPDATE schedules SET languages = '["English"]'`).run();
  const sydney = listed(raw, '/english/syd');
  assert.ok(sydney.length >= 2, 'the seed has Sydney parishes with English services');
  for (const p of ['/english/syd', '/english/sydney', '/syd/en', '/sydney/english']) {
    const { html } = await get(p);
    assert.equal(robots(html), 'index,follow', p);
    assert.equal(canonical(html), 'https://orthodoxy.au/english/sydney', `${p}: the city spelt out, the words people search`);
    assert.equal(title(html), 'English Orthodox churches in Sydney — service times | orthodoxy.au', p);
  }
  const { html } = await get('/english/syd');
  const said = meta(html, 'name', 'description');
  assert.match(said, new RegExp(`^${sydney.length} parishes with services in English\\. `), 'how many, then their times');
  assert.match(said, /: Sun \d+(:\d\d)?(am|pm) [^·]*Liturgy/, "each parish said by its Liturgy, as a parish's own page says its times");
  assert.equal(meta(html, 'property', 'og:image'), 'https://orthodoxy.au/og/c-english.jpg');
  const c = card(html);
  assert.match(c, /^<section class="sheet collection has-map open ssr" role="dialog" aria-label="Orthodox services in English in Sydney">/,
    "titled as the page's card From link is, so nothing changes when the page takes over");
  assert.match(c, /<h1>Orthodox services in English in Sydney<\/h1>/);
  assert.match(c, /<a class="citem-head" href="\/sgr">[\s\S]*?<b>St George Cathedral, Redfern<\/b>/, 'each parish a link to its card');
  assert.match(c, /orthodoxy\.au.*english.*sydney/s, 'its own link under its title');
  // Not "services in English", which a /services link narrows to: the same page, its own link.
  assert.equal(canonical((await get('/services/en/syd')).html), 'https://orthodoxy.au/syd/services/en');
  assert.equal(robots((await get('/services/en/syd')).html), 'noindex,follow');
});

test("a city's own page lists every parish in it, and waits for two with times", async () => {
  const { raw, get } = fresh();
  const { html } = await get('/sydney');
  assert.equal(canonical(html), 'https://orthodoxy.au/sydney');
  assert.equal(title(html), 'Orthodox churches in Sydney — service times | orthodoxy.au');
  const withTimes = listed(raw, '/sydney').length;
  assert.equal(robots(html), withTimes >= 2 ? 'index,follow' : 'noindex,follow');
  assert.match(meta(html, 'name', 'description'), new RegExp(`^\\d+ Orthodox parishes in Sydney, ${withTimes} with their service times\\.`));
  assert.equal(canonical((await get('/syd')).html), 'https://orthodoxy.au/sydney', 'however the link spells it');
  // More parishes than a collection's card paints (30): a city's paints them all.
  const add = raw.prepare("INSERT INTO parishes (id, name, jurisdiction, lat, lng, timezone) VALUES (?, ?, 'greek', ?, 151.1, 'Australia/Sydney')");
  for (let i = 0; i < 32; i++) add.run(`greek-test-${i}`, `Test Parish ${i}, Sydney`, -33.80 - i / 1000);
  const sydneyCard = card((await get('/sydney')).html);
  const items = (sydneyCard.match(/<article class="citem">/g) || []).length;
  assert.ok(items > 32, `${items} painted`);
  assert.equal(items, Number((/<b>(\d+) parishes<\/b>/.exec(sydneyCard) || [])[1]), 'every parish in it painted, not the first 30');

  // Below two parishes with times a city has that parish's page, and its own is noindex.
  raw.prepare('DELETE FROM schedules').run();
  rule(raw, PARISH, 0, '10:00', 'Divine Liturgy', { languages: '["English"]' });
  for (const p of ['/sydney', '/english/sydney']) assert.equal(robots((await get(p)).html), 'noindex,follow', p);
  rule(raw, 'antiochian-stmichaelgabriel-ryde', 0, '09:00', 'Divine Liturgy', { languages: '["English"]' });
  for (const p of ['/sydney', '/english/sydney']) assert.equal(robots((await get(p)).html), 'index,follow', p);
  assert.equal(robots((await get('/greek/sydney')).html), 'noindex,follow', 'a jurisdiction in a city is a mix of filters');
});

test("the sitemap lists a city's pages once they list two parishes with times", () => {
  const { raw } = fresh();
  const parishes = raw.prepare("SELECT * FROM parishes WHERE id != '_unassigned'").all();
  const ids = () => indexedCollections({ parishes, rules: raw.prepare('SELECT * FROM schedules WHERE active = 1').all(), overrides: {}, logos: {} },
    NOW, 'https://orthodoxy.au').map(c => c.id);
  raw.prepare('DELETE FROM schedules').run();
  rule(raw, PARISH, 0, '10:00', 'Divine Liturgy', { languages: '["English"]' });
  assert.ok(!ids().includes('en-syd') && !ids().includes('city-syd'));
  rule(raw, 'antiochian-stmichaelgabriel-ryde', 0, '09:00', 'Divine Liturgy', { languages: '["English"]' });
  assert.ok(ids().includes('en-syd') && ids().includes('city-syd'));
  assert.ok(!ids().includes('en-mel'), 'and only the cities that have them');
});

test("a jurisdiction's logo is its collection's preview once /admin has one", async () => {
  const { raw, get } = fresh();
  raw.prepare("INSERT INTO jurisdiction_logos (jurisdiction, logo_path) VALUES ('greek', '/logos/jurisdiction-greek.png?v=1')").run();
  // A row that is not one of ours is not served.
  raw.prepare("INSERT INTO jurisdiction_logos (jurisdiction, logo_path) VALUES ('antiochian', 'javascript:alert(1)')").run();
  const img = (html) => meta(html, 'property', 'og:image');
  const greek = (await get('/greek')).html;
  assert.equal(img(greek), 'https://orthodoxy.au/logos/jurisdiction-greek.png?v=1');
  assert.equal(meta(greek, 'name', 'twitter:card'), 'summary', 'a logo is square');
  assert.equal(img((await get('/antiochian')).html), 'https://orthodoxy.au/og/antiochian.jpg');
  assert.equal(img((await get('/greek/qld')).html), 'https://orthodoxy.au/og/greek.jpg', 'not a collection, so its card');
  raw.prepare("UPDATE jurisdiction_logos SET logo_path = '/logos/jurisdiction-greek.svg?v=3' WHERE jurisdiction = 'greek'").run();
  assert.equal(img((await get('/greek')).html), 'https://orthodoxy.au/og/greek.jpg', 'an SVG, which no chat app draws, is not the preview');
  raw.exec('DROP TABLE jurisdiction_logos');
  assert.equal(img((await get('/greek')).html), 'https://orthodoxy.au/og/greek.jpg', 'before migration 027, the card');
});

test('/monasteries is the monasteries, convents and sketes, by name', async () => {
  const { raw, get } = fresh();
  raw.prepare("UPDATE parishes SET name = 'Holy Monastery of St George, Redfern' WHERE id = ?").run(PARISH);
  raw.prepare("UPDATE parishes SET full_name = 'Pantanassa Skete' WHERE id = ?").run(GREEK_QLD);
  rule(raw, GREEK_QLD, 0, '09:00', 'Divine Liturgy');
  const { html } = await get('/monasteries');
  assert.equal(title(html), 'Orthodox monasteries and service times | orthodoxy.au');
  assert.deepEqual(listed(raw, '/monasteries').sort(), ['Holy Monastery of St George, Redfern', 'Sunshine Coast, Buderim']);
  assert.equal(canonical(html), 'https://orthodoxy.au/monasteries');
  assert.equal(robots(html), 'index,follow');
  assert.equal(title((await get('/greek/monasteries')).html), 'Greek Orthodox monasteries and service times | orthodoxy.au');
  assert.equal(canonical((await get('/monastery/greek')).html), 'https://orthodoxy.au/greek/monasteries');
  assert.equal(title((await get('/monasteries/sun/liturgy')).html), 'Orthodox Liturgies at monasteries on Sundays | orthodoxy.au');
});

// ── the lite model's helpers the head still reads ────────────────────────

test('a multi-day event says its span; a vigil past midnight does not', async () => {
  const { raw, get } = fresh();
  const add = (t, start, end) => raw.prepare(`INSERT INTO events (parish_id, source_adapter, title, start_utc, end_utc, event_type, status, mutation_type)
    VALUES (?, 'manual', ?, ?, ?, 'social', 'approved', 'headless') RETURNING id`).get(PARISH, t, start, end).id;
  const camp = add('Youth camp', '2026-11-13T07:00:00Z', '2026-11-15T05:00:00Z');
  const said = (c) => [...c.matchAll(/<p class="ev-fact ev-(?:day|time)"><svg[^]*?<\/svg><span>([^<]*)<\/span>/g)].map(x => x[1]);
  assert.deepEqual(said(card((await get(`/${camp}`)).html)), ['Friday 13 – Sunday 15 November', '6pm Fri – 4pm Sun']);
  const vigil = add('Vigil', '2026-11-14T12:00:00Z', '2026-11-14T16:00:00Z');
  assert.deepEqual(said(card((await get(`/${vigil}`)).html)), ['Saturday 14 November', '11pm – 3am']);
});

test('a timetable reads from today round the week', async () => {
  const { weekFrom } = await import('../lib/lite-page.mjs');
  const rules = [[0, '09:00'], [3, '18:00'], [6, '17:00'], [3, '07:00'], [1, '10:00']]
    .map(([day_of_week, start_time]) => ({ day_of_week, start_time }));
  assert.deepEqual([...rules].sort(weekFrom('2026-10-14')).map(r => `${r.day_of_week} ${r.start_time}`),
    ['3 07:00', '3 18:00', '6 17:00', '0 09:00', '1 10:00'], 'Wednesday first, then the week as it comes');
});

// ── the lite version (lib/lite-mode.mjs) ──────────────────────────────────

const LITE = fs.readFileSync('public/lite.html', 'utf8');
/** fresh(), with the asset router answering /lite with the lite shell, and a reader who chose it. */
function freshLite() {
  const f = fresh();
  f.env.ASSETS = { fetch: async (req) => new Response(new URL(req.url).pathname === '/lite' ? LITE : SHELL) };
  const lite = (p, cf) => {
    const req = new Request(`https://orthodoxy.au${p}`, { headers: { cookie: 'x=1; agora_lite=1' } });
    if (cf) Object.defineProperty(req, 'cf', { value: cf });
    return servePage(req, f.env, {}, { now: NOW }).then(async res => ({ res, html: await res.clone().text() }));
  };
  return { ...f, lite };
}

test('?lite=1 and ?lite=0 keep the choice in a cookie and go on to the link without it', async () => {
  const { get } = freshLite();
  for (const v of ['1', '0']) {
    const { res } = await get(`/sgr?lite=${v}&x=2`);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/sgr?x=2');
    assert.match(res.headers.get('set-cookie'), new RegExp(`^agora_lite=${v}; Path=/; Max-Age=\\d+`));
  }
  // Not a page: left to the assets, choice or not.
  assert.equal(await get('/admin?lite=1'), null);
});

test('without the cookie, or with it at 0, a link is the full page', async () => {
  const { env } = freshLite();
  for (const cookie of [null, 'agora_lite=0']) {
    const res = await servePage(new Request('https://orthodoxy.au/sgr', cookie ? { headers: { cookie } } : {}), env, {}, { now: NOW });
    const html = await res.text();
    assert.match(html, /<div id="map"><\/div>/);
    assert.equal(res.headers.get('x-agora-page'), 'parish');
    assert.equal(res.headers.get('vary'), 'cookie');
  }
});

test('the lite version of a parish link: its head and its card, no map, no script, nothing to edit', async () => {
  const { lite } = freshLite();
  const { res, html } = await lite('/sgr');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-agora-page'), 'lite-parish');
  assert.equal(res.headers.get('vary'), 'cookie');
  assert.equal(canonical(html), 'https://orthodoxy.au/sgr', 'the same head as the full page');
  assert.equal(robots(html), 'index,follow');
  assert.match(html, /<div class="lite-card"><!--page:card--><section class="sheet parish/);
  assert.doesNotMatch(html, /<script src=|id="map"|maplibre/);
  assert.match(html, /href="\/sgr\?lite=0"/, 'the way back to the full version of this link');
  assert.match(html, /<link rel="stylesheet" href="\/next\/lite\.css">/);
  assert.doesNotMatch(html, /<!--lite:/, 'every mark filled');
});

test('the lite version of words found at several places lists them; words that find nothing are its search', async () => {
  const { lite } = wordsFixture(freshLite());
  let { res, html } = await lite('/vigil');
  assert.equal(res.status, 200);
  assert.match(html, /<h1>“vigil”<\/h1><div class="lite-list">/);
  assert.match(html, /<a class="lite-row" href="\/sgr">[\s\S]*<a class="lite-row" href="\/greek-gopssc-buderim">/, 'by name, with nobody placed');
  assert.match(html, /value="vigil"/, 'its words in the search box');
  ({ res, html } = await lite('/nosuch'));
  assert.equal(res.status, 404);
  assert.match(html, /Nothing for “nosuch”/);
  // A search typed there is that search, whatever the link.
  ({ html } = await lite('/vigil?q=buderim'));
  assert.doesNotMatch(html, /<h1>“vigil”/);
});

test('the lite home page: the parishes nearest the reader, and the collections as links', async () => {
  const { lite } = freshLite();
  // Cloudflare places the reader in Redfern.
  const { res, html } = await lite('/', { latitude: '-33.893', longitude: '151.204', city: 'Sydney' });
  assert.equal(res.headers.get('x-agora-page'), 'lite-home');
  assert.match(html, /<h1>Nearest to Sydney<\/h1>/);
  const first = /<a class="lite-row" href="\/([^"]+)">/.exec(html)[1];
  assert.equal(first, 'sgr', 'Redfern first');
  assert.match(html, /<a class="lite-link" href="\/services\/en"><b>English services<\/b>/);
  assert.match(html, /class="lite-near"/, 'Near me, for a better place than the connection\'s');
  // Near me's own place wins over the connection's, and needs no button.
  const near = await lite('/?near=-27.47,153.02', { latitude: '-33.893', longitude: '151.204', city: 'Sydney' });
  assert.match(near.html, /<h1>Nearest to you<\/h1>/);
  assert.doesNotMatch(near.html, /class="lite-near"/);
});

test('the lite search: parishes by name, initials or suburb, a language word as their services', async () => {
  const { lite, raw } = freshLite();
  const { html } = await lite('/?q=redfern');
  assert.match(html, /value="redfern"/);
  assert.match(html, /<a class="lite-row" href="\/sgr">/);
  assert.equal((await lite('/?q=SGR')).html.match(/class="lite-row"/g).length >= 1, true);
  const none = await lite('/?q=zzqx');
  assert.match(none.html, /Nothing for “zzqx”/);
  // "english redfern": Redfern only once it holds a service in English.
  assert.doesNotMatch((await lite('/?q=english+redfern')).html, /href="\/sgr"/);
  raw.prepare(`INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type, languages)
               VALUES (?, 0, '08:00', 'Orthros', 'prayer', '["English"]')`).run(PARISH);
  const { html: en } = await lite('/?q=english+redfern');
  assert.match(en, /href="\/sgr"/);
  // A collection by its name.
  assert.match((await lite('/?q=monasteries')).html, /href="\/monasteries"/);
});

test('the lite version paints every filter link as a card, all of its parishes', async () => {
  const { lite } = freshLite();
  const { html } = await lite('/antiochian/nsw');
  assert.match(html, /<section class="sheet collection/, 'a mix of filters is a card here, not the page filtered');
  assert.doesNotMatch(html, /class="lite-row"/);
  const { html: coll } = await lite('/antiochian');
  assert.equal((coll.match(/<article class="citem">/g) || []).length, 9, 'every Antiochian parish in the seed');
});

test('the lite version of a collection lists what is on at its parishes this week', async () => {
  const { lite } = freshLite();
  const { html } = await lite('/sun/liturgy');
  const cu = between(html, '<section class="cu-band" id="coming-up">');
  // Titled with its month, as the page's week bar is (it was Calendar, and Coming up before that).
  assert.match(cu, /<h2 class="sec">(January|February|March|April|May|June|July|August|September|October|November|December)( \d{4})?<\/h2>/);
  // Sunday 4 October: the seed's Sunday Liturgies, each naming its parish; no Vespers.
  assert.match(cu, /<section class="sday" data-date="2026-10-04">/);
  assert.match(cu, /Sunday Divine Liturgy/);
  assert.match(cu, /St George Cathedral, Redfern/);
  assert.doesNotMatch(cu, /Vespers/);
  assert.doesNotMatch(cu, /Hosted by/, 'at its own parish, a row names it plainly');
  // The full page's card has none: next.js draws its own.
  const { html: full } = await freshLite().get('/sun/liturgy');
  assert.doesNotMatch(full, /id="coming-up"/);
});

test('the lite version of a collection colours each row by the jurisdiction it is held in', async () => {
  const { raw, lite } = freshLite();
  // Two Sunday 9ams: one at home in Redfern, one of Redfern's held at a Greek church.
  rule(raw, PARISH, 0, '09:00', 'Liturgy at home');
  rule(raw, PARISH, 0, '09:00', 'Liturgy away', { location_parish_id: 'greek-stparaskevi-blacktown' });
  const cu = between((await lite('/antiochian')).html, '<section class="cu-band" id="coming-up">');
  const slot = cu.match(/<div class="slot rows">(?:(?!<div class="slot)[\s\S])*?Liturgy at home[\s\S]*?<\/div>(?=<div class="slot|<\/section>)/);
  assert.ok(slot, 'one slot, each row its own stretch');
  assert.match(slot[0], /style="--pc:#8d52e3">[\s\S]*?Liturgy at home/, 'at home, in its own jurisdiction\'s colour');
  assert.match(slot[0], /style="--pc:#0d5eaf">[\s\S]*?Liturgy away/, 'away, in the colour of the church it is held in');
  assert.equal((slot[0].match(/<span class="etime">/g) || []).length, 1, 'and 9am said once');
});

test('the lite version shows a Parish only rule at a list that names its parish, and nowhere else', async () => {
  const { raw, lite } = freshLite();
  raw.prepare("UPDATE parishes SET acronym = 'SMG' WHERE id = 'antiochian-stmichaelgabriel-ryde'").run();
  rule(raw, PARISH, 4, '19:30', 'Choir Practice', { parish_scoped: 1 });
  const list = (await lite('/smg+sgr')).html;
  assert.match(between(list, '<section class="sheet collection'), /<div class="tt compact"[\s\S]*Choir Practice/, 'on its line in the list');
  assert.match(between(list, '<section class="cu-band" id="coming-up">'), /Choir Practice/, 'and in what is coming up there');
  const juris = (await lite('/antiochian')).html;
  assert.doesNotMatch(juris, /Choir Practice/, 'a jurisdiction does not name the parish');
});

test('/community is a page of the groups under no jurisdiction, said as groups (Kevin, 14 Dec 2026)', async () => {
  const { raw, get } = fresh();
  raw.prepare("UPDATE parishes SET jurisdiction = 'other', kind = 'body' WHERE id = ?").run(PARISH);
  const { res, html } = await get('/community');
  assert.equal(res.headers.get('x-agora-page'), 'timetable');
  assert.equal(title(html), 'Orthodox community groups and events | orthodoxy.au');
  assert.equal(canonical(html), 'https://orthodoxy.au/community');
  assert.match(card(html), /^<section class="sheet collection open ssr"[^>]*aria-label="Community"/, 'no room for a map nothing on it would be on');
  assert.match(card(html), /<span class="ckicker">Groups<\/span>\s*<h1>Community<\/h1>/);
  assert.equal((card(html).match(/class="citem-head"/g) || []).length, 1, 'the group, and no parish of a jurisdiction');
});
