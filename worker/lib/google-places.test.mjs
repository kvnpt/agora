// lib/google-places.mjs: Google Maps asked for a place in words, a pasted
// Maps link opened, and the save's pin for words kept near the parish.
//
// Kevin, 20 Dec 2026: the Orthodox Run Club's Night Run (/1006) at "Darling
// Square, Darling Harbour" got no pin (OpenStreetMap had nothing for those
// words) and its Where box had no way to ask Google. His share link was
// https://maps.app.goo.gl/htAxVAQH3MSWSrb57?g_st=ic.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchPlaces, readMapsUrl, openMapsLink, placePin, WIDE_M } from './google-places.mjs';

// Where his share link went (read 20 Dec 2026), trimmed of Google's tracking.
const SHARE = 'https://maps.app.goo.gl/htAxVAQH3MSWSrb57?g_st=ic';
const OPENED = 'https://maps.google.com/?q=Darling+Square,+35+Tumbalong+Bvd,+Haymarket+NSW+2000&ftid=0x6b12ae24dc582819:0x68b3e001cca00196&entry=gps&g_st=ic';
const DARLING_SQUARE = { id: 'ChIJ-ds', displayName: { text: 'Darling Square' },
  formattedAddress: '35 Tumbalong Blvd, Haymarket NSW 2000, Australia',
  location: { latitude: -33.8790, longitude: 151.2020 }, googleMapsUri: 'https://maps.google.com/?cid=1' };
const ORC = { lat: -33.8712, lng: 151.1517 };

/** A stand-in for Google: answers by host, and keeps what it was asked. */
function google({ places = [DARLING_SQUARE], status = 200, redirects = { [SHARE]: OPENED } } = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).startsWith('https://places.googleapis.com/')) {
      return new Response(JSON.stringify(status === 200 ? { places } : { error: { message: 'no', details: [{ reason: 'SERVICE_DISABLED' }] } }), { status });
    }
    const to = redirects[String(url)];
    return to ? new Response(null, { status: 302, headers: { Location: to } }) : new Response('<html>', { status: 200 });
  };
  return { calls, impl };
}

test('no key, no search: the caller goes on to OpenStreetMap', async () => {
  const g = google();
  const r = await searchPlaces(null, 'Darling Square', { fetchImpl: g.impl });
  assert.equal(r.configured, false);
  assert.deepEqual(r.places, []);
  assert.equal(g.calls.length, 0);
  assert.equal(await placePin(null, 'Darling Square', { near: ORC, fetchImpl: g.impl }), null);
});

test('a search is biased round the parish and answers name, address and pin', async () => {
  const g = google();
  const r = await searchPlaces('k', 'Darling Square, Darling Harbour', { near: ORC, fetchImpl: g.impl });
  assert.equal(r.places.length, 1);
  assert.deepEqual(r.places[0], { id: 'ChIJ-ds', name: 'Darling Square', address: '35 Tumbalong Blvd, Haymarket NSW 2000, Australia',
    lat: -33.879, lng: 151.202, url: 'https://maps.google.com/?cid=1' });
  const sent = g.calls[0];
  assert.equal(sent.init.headers['X-Goog-Api-Key'], 'k');
  assert.match(sent.init.headers['X-Goog-FieldMask'], /places\.location/);
  assert.equal(sent.body.textQuery, 'Darling Square, Darling Harbour');
  assert.deepEqual(sent.body.locationBias.circle.center, { latitude: ORC.lat, longitude: ORC.lng });
  // Never wider than Places takes.
  await searchPlaces('k', 'x', { near: ORC, radius: 900000, fetchImpl: g.impl });
  assert.equal(g.calls[1].body.locationBias.circle.radius, WIDE_M);
});

test('a refusal says why, and finds nothing', async () => {
  const g = google({ status: 403 });
  const r = await searchPlaces('k', 'Darling Square', { fetchImpl: g.impl });
  assert.deepEqual(r.places, []);
  assert.equal(r.configured, false);
  assert.match(r.error, /not enabled/);
  assert.equal(await placePin('k', 'Darling Square', { near: ORC, fetchImpl: g.impl }), null);
});

test("a share link's opened address says the place's words", () => {
  assert.deepEqual(readMapsUrl(OPENED), { words: 'Darling Square, 35 Tumbalong Bvd, Haymarket NSW 2000', lat: null, lng: null });
  assert.deepEqual(readMapsUrl('https://www.google.com/maps/place/St+George+Greek+Orthodox+Church/@-33.8,151.1,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x1!8m2!3d-33.8921!4d151.2089'),
    { words: 'St George Greek Orthodox Church', lat: -33.8921, lng: 151.2089 }, "a place's page: its name, and its own pin, not where the map looked");
  assert.deepEqual(readMapsUrl('https://maps.google.com/?q=-33.8790,151.2020'), { words: null, lat: -33.879, lng: 151.202 }, 'a dropped pin');
  assert.deepEqual(readMapsUrl('https://www.google.com/maps/search/Byblos+Surry+Hills/'), { words: 'Byblos Surry Hills', lat: null, lng: null });
  assert.equal(readMapsUrl('https://www.google.com/maps?cid=123'), null, 'a cid says nothing until Google is asked');
  assert.equal(readMapsUrl('not a link'), null);
});

test('a short link is followed through Google, and nowhere else', async () => {
  const g = google();
  assert.deepEqual(await openMapsLink(SHARE, { fetchImpl: g.impl }),
    { words: 'Darling Square, 35 Tumbalong Bvd, Haymarket NSW 2000', lat: null, lng: null });
  assert.equal(g.calls.length, 1);
  assert.equal(g.calls[0].init.redirect, 'manual');

  // A long link is read as it is.
  const long = google();
  assert.equal((await openMapsLink(OPENED, { fetchImpl: long.impl })).words, 'Darling Square, 35 Tumbalong Bvd, Haymarket NSW 2000');
  assert.equal(long.calls.length, 0);

  // A redirect off Google is not followed.
  const away = google({ redirects: { 'https://maps.app.goo.gl/away': 'https://evil.example/?q=Darling+Square' } });
  assert.equal(await openMapsLink('https://maps.app.goo.gl/away', { fetchImpl: away.impl }), null);
  assert.equal(away.calls.length, 1);
  // Nor is a link that was never Google's.
  const other = google();
  assert.equal(await openMapsLink('https://evil.example/maps?q=x', { fetchImpl: other.impl }), null);
  assert.equal(other.calls.length, 0);
  // A loop ends.
  const loop = google({ redirects: { 'https://maps.app.goo.gl/a': 'https://maps.app.goo.gl/b', 'https://maps.app.goo.gl/b': 'https://maps.app.goo.gl/a' } });
  assert.equal(await openMapsLink('https://maps.app.goo.gl/a', { fetchImpl: loop.impl }), null);
  assert.ok(loop.calls.length <= 5);
});

test("a save's pin is Google's first answer, kept near the parish", async () => {
  const g = google();
  assert.deepEqual(await placePin('k', 'Darling Square, Darling Harbour', { near: ORC, fetchImpl: g.impl }), { lat: -33.879, lng: 151.202 });
  assert.equal(g.calls[0].body.maxResultCount, 1);
  assert.equal(g.calls[0].body.locationBias.circle.radius, WIDE_M);

  // Perth from Sydney is not "near", unless the words say where they mean.
  const perth = google({ places: [{ ...DARLING_SQUARE, location: { latitude: -31.95, longitude: 115.86 } }] });
  assert.equal(await placePin('k', 'Darling Square', { near: ORC, fetchImpl: perth.impl }), null);
  assert.deepEqual(await placePin('k', 'Darling Square, Perth WA', { near: ORC, fetchImpl: perth.impl }), { lat: -31.95, lng: 115.86 });

  const none = google({ places: [] });
  assert.equal(await placePin('k', 'Nowhere at all', { near: ORC, fetchImpl: none.impl }), null);
});
