// Where an event is (public/shared/places.js): the one reading the event
// card, the Worker's painted card, a calendar's location line, the map and the
// save's lookup share. Kevin, 4 Dec 2026, after /955's "Church Hall" was put
// in Papua New Guinea: an event at the parish takes the parish's own Google
// Maps place and its pill; at another parish, that parish's; words stay words
// to copy, and Google Maps searches them rather than a guessed pin.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../public/shared/places.js');

const SGR = { id: 'antiochian-stgeorge-redfern', name: 'St. George Cathedral, Redfern', full_name: 'St George Antiochian Orthodox Cathedral',
  address: 'Cnr Walker & Cooper Sts, Redfern 2016 NSW, Australia', lat: -33.892, lng: 151.2089, maps_url: 'https://maps.google.com/?cid=1' };
const AMC = { id: 'greek-archangelmichael-crowsnest', name: 'Archangel Michael, Crows Nest', address: '49-59 Holterman St Crows Nest, NSW 2065',
  lat: -33.8254, lng: 151.2053 };
const SMG = { id: 'antiochian-stmichaels-goulburn', name: "St. Michael's Monastery, Antiochian Village, Goulburn",
  address: '13 Kenmore Street, Goulburn 2580 NSW, Australia', lat: -34.7414, lng: 149.7278 };
const byId = new Map([SGR, AMC, SMG].map(p => [p.id, p]));
const of = (id) => byId.get(id);

test('words that only name a room of the church are a room, kept as typed', () => {
  for (const w of ['Church Hall', 'the hall', 'Parish Hall', 'Church grounds', 'Upstairs hall', 'Car park', 'Youth Centre', 'Community Centre']) {
    assert.equal(P.roomOf(w, AMC), w, w);
  }
  // Its own dedication counts as the church's.
  assert.equal(P.roomOf('St George Hall', SGR), 'St George Hall');
  assert.equal(P.roomOf('St George Hall', AMC), null, "another saint's hall is somewhere else");
});

test('words that only name the church itself are the church, with nothing to add', () => {
  assert.equal(P.roomOf('Church', AMC), '');
  assert.equal(P.roomOf('Archangel Michael Church', AMC), '');
  assert.equal(P.roomOf('St George Cathedral', SGR), '');
});

test('anything else is a place of its own: a number, a name, a suburb, another kind of church', () => {
  for (const w of ['Byblos, Surry Hills', 'Bowlarama, Wetherill Park', 'Antiochian Village, Goulburn', 'Hall, 86 Kenny St',
    'QRCC Hall, 19 Lotus Street, Woolloongabba QLD 4102', 'Memorial Hall', 'Opera House', 'St Nicholas Church', 'Bankstown Sports Club']) {
    assert.equal(P.roomOf(w, AMC), null, w);
  }
  // "The Cathedral" from a parish that is not one is the archdiocese's.
  assert.equal(P.roomOf('The Cathedral', AMC), null);
  assert.equal(P.roomOf('The Cathedral', SGR), '');
  assert.equal(P.roomOf('', AMC), null);
});

test('at home: the parish, its own Maps place, its calendar line, its pin', () => {
  const w = P.whereOf({ parish_id: AMC.id }, of);
  assert.deepEqual(w, { kind: 'home', at: AMC, room: null });
  assert.equal(P.mapsHref(w), 'https://www.google.com/maps/search/?api=1&query=-33.8254,151.2053', 'its pin while it has no Maps place');
  assert.equal(P.mapsHref(P.whereOf({ parish_id: SGR.id }, of)), SGR.maps_url, 'its Maps place once it has one');
  assert.equal(P.calendarText(w), 'Archangel Michael, Crows Nest, 49-59 Holterman St Crows Nest, NSW 2065');
  // The host named as its own venue is home too (a date put back at home).
  assert.equal(P.whereOf({ parish_id: AMC.id, location_parish_id: AMC.id }, of).kind, 'home');
});

test("/955: a room is at home, whatever pin a geocoder once gave its words", () => {
  const e = { parish_id: AMC.id, location_override: 'Church Hall', location_lat: -6.2, location_lng: 155.5 };
  const w = P.whereOf(e, of);
  assert.deepEqual(w, { kind: 'home', at: AMC, room: 'Church Hall' });
  assert.equal(P.mapsHref(w), P.parishHref(AMC));
  assert.deepEqual(P.pinOf(w), { lat: AMC.lat, lng: AMC.lng });
  assert.equal(P.calendarText(w), 'Church Hall, Archangel Michael, Crows Nest, 49-59 Holterman St Crows Nest, NSW 2065');
});

test("at another parish: that parish, and its Maps place", () => {
  const w = P.whereOf({ parish_id: SGR.id, location_parish_id: SMG.id }, of);
  assert.equal(w.kind, 'parish');
  assert.equal(w.at, SMG);
  assert.equal(P.mapsHref(w), 'https://www.google.com/maps/search/?api=1&query=-34.7414,149.7278');
  assert.equal(P.mapsHref(P.whereOf({ parish_id: AMC.id, location_parish_id: SGR.id }, of)), SGR.maps_url);
});

test('words: kept as typed, and Google Maps searches them, never their pin', () => {
  const e = { parish_id: SGR.id, location_override: 'Byblos, Surry Hills', location_lat: -33.88, location_lng: 151.21 };
  const w = P.whereOf(e, of);
  assert.deepEqual(w, { kind: 'words', words: 'Byblos, Surry Hills', lat: -33.88, lng: 151.21 });
  assert.equal(P.mapsHref(w), 'https://www.google.com/maps/search/?api=1&query=Byblos%2C%20Surry%20Hills');
  assert.equal(P.calendarText(w), 'Byblos, Surry Hills');
  assert.deepEqual(P.pinOf(w), { lat: -33.88, lng: 151.21 });
  assert.equal(P.pinOf(P.whereOf({ parish_id: SGR.id, location_override: 'Speedos Cafe, North Bondi' }, of)), null, 'no pin, none made up');
});

test('a parish nobody has on file leaves only the words', () => {
  assert.equal(P.whereOf({ parish_id: 'gone', location_override: 'Church Hall' }, of).kind, 'words');
  assert.deepEqual(P.whereOf({ parish_id: 'gone' }, of), { kind: 'home', at: null, room: null });
  assert.equal(P.mapsHref(P.whereOf({ parish_id: 'gone' }, of)), '');
});

// ── A group's card follows its events (Kevin, 14 Dec 2026) ───────────────

const ORC = { id: 'other-orthodox-run-club', name: 'Orthodox Run Club', lat: null, lng: null, kind: 'body' };
const SNP = { id: 'antiochian-stnicholas-punchbowl', name: 'St Nicholas, Punchbowl', lat: -33.93, lng: 151.05 };
const groupOf = (id) => ({ [ORC.id]: ORC, [SNP.id]: SNP })[id];
const NOW = Date.parse('2026-12-14T06:00:00Z');
const run = (id, start, extra = {}) => ({ id, parish_id: ORC.id, start_utc: start, end_utc: null, ...extra });
const LE_MONTAGE = { location_override: 'Outside Le Montage, 38 Frazer St, Lilyfield NSW 2040', location_lat: -33.8712, location_lng: 151.1517 };

test("a group's card looks at its next event's place, not its last", () => {
  const g = P.groupPlace([
    run(1, '2026-11-27T19:30:00Z', LE_MONTAGE),
    run(2, '2027-01-09T19:30:00Z', { location_parish_id: SNP.id }),
    run(3, '2027-02-06T19:30:00Z', LE_MONTAGE),
  ], groupOf, NOW);
  assert.equal(g.event.id, 2);
  assert.deepEqual(g.pin, { lat: SNP.lat, lng: SNP.lng });
  assert.equal(g.where.kind, 'parish');
  assert.equal(g.past, false);
});

test('with nothing coming, it looks at the last one; on now counts as next', () => {
  const past = [run(1, '2026-11-27T19:30:00Z', LE_MONTAGE), run(2, '2026-10-01T19:30:00Z', { location_parish_id: SNP.id })];
  const g = P.groupPlace(past, groupOf, NOW);
  assert.equal(g.event.id, 1);
  assert.deepEqual(g.pin, { lat: -33.8712, lng: 151.1517 });
  assert.equal(g.past, true);
  const on = P.groupPlace([...past, run(3, '2026-12-14T05:30:00Z', { ...LE_MONTAGE, end_utc: '2026-12-14T07:00:00Z' })], groupOf, NOW);
  assert.equal(on.event.id, 3);
  assert.equal(on.past, false);
});

test('a place only in words, a room, or the group itself is no place: no map', () => {
  assert.equal(P.groupPlace([
    run(1, '2027-01-09T19:30:00Z', { location_override: 'Centennial Park' }),
    run(2, '2027-01-10T19:30:00Z', { location_override: 'the hall' }),
    run(3, '2027-01-11T19:30:00Z'),
  ], groupOf, NOW), null);
  assert.equal(P.groupPlace([], groupOf, NOW), null);
});

test('one without a pin coming up does not hide the last one that had a place', () => {
  const g = P.groupPlace([run(1, '2027-01-09T19:30:00Z', { location_override: 'TBA' }), run(2, '2026-11-27T19:30:00Z', LE_MONTAGE)], groupOf, NOW);
  assert.equal(g.event.id, 2);
  assert.equal(g.past, true);
});
