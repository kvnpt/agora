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

test("Find asks for the full name and the address's suburb, else the suburb the short name ends with", () => {
  assert.equal(P.findQuery({ name: 'Holy Cross, Wollongong', full_name: 'Holy Cross Greek Orthodox Church', address: '1 Church St, Wollongong, NSW 2500' }),
    'Holy Cross Greek Orthodox Church Wollongong');
  // /admin's Find pass, 14 Dec 2026: no address, so no suburb, and a church of another name 24 km off came first.
  assert.equal(P.findQuery({ name: 'Entrance of the Most Holy Theotokos, Mawson', full_name: 'Entrance of the Most Holy Theotokos Serbian Orthodox Parish', address: null }),
    'Entrance of the Most Holy Theotokos Serbian Orthodox Parish Mawson');
  assert.equal(P.findQuery({ name: 'Holy Cross Mission, Kalkallo', full_name: null, address: null }), 'Holy Cross Mission, Kalkallo', 'the name already says it');
  assert.equal(P.findQuery({ name: 'St Nectarios, Crows Nest', full_name: 'St Nectarios Crows Nest', address: '' }), 'St Nectarios Crows Nest');
  assert.equal(P.findQuery({ name: 'Orthodox Run Club', full_name: null, address: null }), 'Orthodox Run Club');
  assert.equal(P.findQuery(null), '');
});

// Kevin, 20 Dec 2026: the Night Run at "Darling Square, Darling Harbour" was
// found on Google Maps, and its words became Google's name and address.
test('a place picked on Google Maps is its name over its address, without the country', () => {
  assert.equal(P.placeWords({ name: 'Darling Square', address: '35 Tumbalong Blvd, Haymarket NSW 2000, Australia' }),
    'Darling Square, 35 Tumbalong Blvd, Haymarket NSW 2000');
  assert.equal(P.placeWords({ name: '35 Tumbalong Blvd', address: '35 Tumbalong Blvd, Haymarket NSW 2000, Australia' }),
    '35 Tumbalong Blvd, Haymarket NSW 2000', 'a street address found as itself is said once');
  assert.equal(P.placeWords({ name: 'Te Papa', address: '55 Cable St, Te Aro, Wellington 6011, New Zealand' }),
    'Te Papa, 55 Cable St, Te Aro, Wellington 6011, New Zealand');
  assert.equal(P.placeWords({ name: 'Darling Square' }), 'Darling Square');
  assert.equal(P.placeWords({ address: 'Darling Square, 35 Tumbalong Bvd, Haymarket NSW 2000' }),
    'Darling Square, 35 Tumbalong Bvd, Haymarket NSW 2000', "a link's own words, when Google could not be asked");
  assert.equal(P.placeWords({ name: null, address: null }), '');
  // The card's place line puts the name over the rest.
  const w = P.whereOf({ parish_id: SGR.id, location_override: P.placeWords({ name: 'Darling Square', address: '35 Tumbalong Blvd, Haymarket NSW 2000, Australia' }) }, of);
  assert.equal(w.kind, 'words', 'a place found on Google Maps is never read as a room');
});

test('a Google Maps link is told from words', () => {
  for (const link of [
    'https://maps.app.goo.gl/htAxVAQH3MSWSrb57?g_st=ic',
    'https://goo.gl/maps/abc123',
    'https://www.google.com/maps/place/St+George/@-33.89,151.2,17z',
    'https://google.com.au/maps?q=Darling+Square',
    'https://maps.google.com/?q=Darling+Square,+35+Tumbalong+Bvd',
    '  https://maps.app.goo.gl/x  ',
  ]) assert.ok(P.isMapsLink(link), link);
  for (const words of [
    'Darling Square, Darling Harbour',
    'https://example.com/maps/x',
    'https://www.google.com/search?q=darling+square',
    'https://maps.app.goo.gl.evil.example/x',
    '',
    null,
  ]) assert.ok(!P.isMapsLink(words), String(words));
});
