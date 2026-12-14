import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geocode, kmBetween, NEAR_KM, namesRegion } from './geocode.mjs';

/** Runs geocode with fetch stubbed; returns { result, url }. */
async function withFetch(reply, address, opts) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return reply(); };
  try {
    return { result: await geocode(address, opts), url: calls[0], calls };
  } finally {
    globalThis.fetch = real;
  }
}

const hit = (lat, lon) => () => new Response(JSON.stringify([{ lat, lon }]), { status: 200 });
const empty = () => new Response('[]', { status: 200 });

test('an empty address never reaches the network', async () => {
  for (const a of [undefined, null, '', '   ']) {
    const { result, calls } = await withFetch(empty, a);
    assert.equal(result, null);
    assert.equal(calls.length, 0);
  }
});

test('New Zealand is not filtered out', async () => {
  // The bug this replaces: countrycodes=au is a hard filter, so every NZ
  // address returned no match and the pin silently stayed where it was.
  const { url } = await withFetch(hit('-36.8485', '174.7633'), '1 Queen St, Auckland');
  const cc = new URL(url).searchParams.get('countrycodes').split(',');
  assert.ok(cc.includes('nz'), `nz missing from ${cc}`);
  assert.ok(cc.includes('au'));
});

test('no Sydney viewbox biases a Melbourne address', async () => {
  const { url } = await withFetch(hit('-37.9115', '145.1330'), 'Monash University, Clayton VIC 3800');
  const q = new URL(url).searchParams;
  assert.equal(q.get('viewbox'), null);
  assert.equal(q.get('bounded'), null);
});

test('the country list matches the basemap bbox', async () => {
  // Tonga and Samoa are east of the antimeridian and outside the extract in
  // .github/workflows/basemap.yml, so geocoding there would land on blank map.
  const { url } = await withFetch(hit('0', '0'), 'anywhere');
  const cc = new URL(url).searchParams.get('countrycodes').split(',');
  assert.deepEqual(cc, ['au', 'nz', 'pg', 'fj', 'nc', 'vu', 'sb']);
});

test('a hit is parsed as numbers, not strings', async () => {
  const { result } = await withFetch(hit('-37.9115', '145.1330'), 'x');
  assert.deepEqual(result, { lat: -37.9115, lng: 145.133 });
});

test('no match, a bad status, and a thrown fetch all return null', async () => {
  assert.equal((await withFetch(empty, 'x')).result, null);
  assert.equal((await withFetch(() => new Response('', { status: 429 }), 'x')).result, null);
  assert.equal((await withFetch(() => { throw new Error('offline'); }, 'x')).result, null);
});

test('countryCodes can still be narrowed by a caller', async () => {
  const { url } = await withFetch(hit('0', '0'), 'x', { countryCodes: 'nz' });
  assert.equal(new URL(url).searchParams.get('countrycodes'), 'nz');
});

// ── Around a parish (`near`) ──────────────────────────────────────────────
// /955 (4 Dec 2026): "Church Hall", a lunch at Crows Nest, was looked up with
// nothing to say where, and Nominatim's first Church Hall in Oceania was in
// Papua New Guinea.

const CROWS_NEST = { lat: -33.8254, lng: 151.2053 };
/** Answers a lookup inside the parish's box with `inBox`, and any other with `anywhere`. */
const byBox = (inBox, anywhere) => (url) => {
  const boxed = new URL(url).searchParams.get('bounded') === '1';
  const at = boxed ? inBox : anywhere;
  return new Response(JSON.stringify(at ? [{ lat: String(at.lat), lon: String(at.lng) }] : []), { status: 200 });
};
async function withRouter(answer, address, opts) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return answer(String(url)); };
  try { return { result: await geocode(address, { pauseMs: 0, ...opts }), calls }; } finally { globalThis.fetch = real; }
}

test('near a parish, the box around it is asked first, and kept to', async () => {
  const hall = { lat: -33.83, lng: 151.2 };
  const { result, calls } = await withRouter(byBox(hall, { lat: -6.2, lng: 155.5 }), 'Byblos, Surry Hills', { near: CROWS_NEST });
  assert.deepEqual(result, hall);
  assert.equal(calls.length, 1);
  const q = new URL(calls[0]).searchParams;
  assert.equal(q.get('bounded'), '1');
  const [w, n, e, s] = q.get('viewbox').split(',').map(Number);
  assert.ok(w < CROWS_NEST.lng && e > CROWS_NEST.lng && s < CROWS_NEST.lat && n > CROWS_NEST.lat, 'the box is round the parish');
});

test('found only thousands of km away, it is not used', async () => {
  const { result, calls } = await withRouter(byBox(null, { lat: -6.2, lng: 155.5 }), 'Church Hall', { near: CROWS_NEST });
  assert.equal(result, null);
  assert.equal(calls.length, 2, 'the box, then everywhere');
});

test('found further off but within reach, it is: a retreat at Goulburn from Crows Nest', async () => {
  const goulburn = { lat: -34.7414, lng: 149.7278 };
  const { result } = await withRouter(byBox(null, goulburn), 'Antiochian Village, Goulburn', { near: CROWS_NEST });
  assert.deepEqual(result, goulburn);
});

test('words that name their region may be found anywhere', async () => {
  const auckland = { lat: -36.8485, lng: 174.7633 };
  for (const words of ['1 Queen St, Auckland 1010', 'Holy Trinity, Auckland, New Zealand', 'Hall, Perth WA']) {
    const { result } = await withRouter(byBox(null, auckland), words, { near: CROWS_NEST });
    assert.deepEqual(result, auckland, words);
  }
});

test('the reach and the region test', () => {
  assert.ok(kmBetween(CROWS_NEST, { lat: -6.2, lng: 155.5 }) > NEAR_KM);
  assert.ok(kmBetween(CROWS_NEST, { lat: -34.7414, lng: 149.7278 }) < NEAR_KM);
  assert.ok(namesRegion('13 Kenmore Street, Goulburn 2580'));
  assert.ok(namesRegion('Speedos Cafe, Bondi NSW'));
  assert.ok(!namesRegion('Church Hall'));
  assert.ok(!namesRegion('Byblos, Surry Hills'));
});
