// Which parish a poster is from, and when a venue is only the parish itself.
// The fixtures are written the way production holds them — "St." and "St",
// "Street" and "St", suburbs with and without their comma.

import test from 'node:test';
import assert from 'node:assert/strict';
import { streetKey, sameStreetAddress, isOwnVenue, matchParish } from './parish-match.mjs';

const PARISHES = [
  { id: 'antiochian-stelias-wollongong', name: 'St. Elias, Wollongong', address: '86 Kenny Street, Wollongong 2500 NSW, Australia' },
  { id: 'antiochian-stelias-westcroydon', name: 'St. Elias, West Croydon', address: '17 Herbert Road, West Croydon 5008 SA, Australia' },
  { id: 'greek-prophetelias-norwood', name: 'Prophet Elias, Norwood', address: '87 Beulah Rd Norwood, SA 5067' },
  { id: 'russian-prophetelias-monartosouth', name: 'Monastery of the Prophet Elias, Monarto South', address: '272 Frahns Farm Road, Monarto South SA 5254' },
  { id: 'antiochian-stgeorge-redfern', name: 'St George Cathedral, Redfern', full_name: 'St George Antiochian Orthodox Cathedral', address: 'Cnr Walker & Cooper Streets, Redfern NSW 2016' },
  { id: 'greek-stgeorge-rosebay', name: 'St George, Rose Bay', address: '2 Wallis St, Woollahra NSW 2025' },
  { id: 'antiochian-stgeorge-thornbury', name: 'St. George, Thornbury', address: '29 Pender Street, Thornbury VIC 3071' },
  { id: 'antiochian-stgeorge-wellington', name: 'St. George Mission, Wellington', address: '10 Hutt Road, Wellington' },
  { id: 'antiochian-stgeorge-howick', name: 'St. George Mission, Howick', address: '5 Picton St, Howick, Auckland' },
  { id: 'greek-st-george-monastery-yellow-rock', name: 'St. George Monastery, Yellow Rock', full_name: 'Holy Monastery of St. George, Yellow Rock', address: '360 Yellow Rock Rd, Yellow Rock NSW 2777' },
  { id: 'russian-stspeterpaul-strathfield', name: 'Sts. Peter and Paul, Strathfield', full_name: 'Sts. Peter and Paul Diocesan Cathedral, Strathfield', address: '17 Fraser St, Strathfield NSW 2135' },
  { id: 'antiochian-stspeterpaul-doonside', name: 'Sts Peter & Paul, Doonside', address: '27 Power St, Doonside NSW 2767' },
  { id: 'greek-annunciation-redfern', name: 'Cathedral of the Annunciation of our Lady, Redfern', address: '242 Cleveland St. Redfern N.S.W, 2016' },
  { id: 'antiochian-stnicholas-punchbowl', name: 'St. Nicholas, Punchbowl', address: '11 Henry St, Punchbowl NSW 2196' },
  { id: 'antiochian-stnicholas-bankstown', name: 'St. Nicholas, Bankstown', address: '2a Weigand Ave, Bankstown 2200 NSW, Australia' },
  { id: 'greek-holytrinity-hobart', name: 'Holy Trinity Greek Orthodox Parish of Hobart, Hobart', address: '50 Warwick Street Hobart, TAS 7000' },
  { id: 'greek-stdimitrios-mooneeponds', name: 'St Dimitrios, Moonee Ponds (Ascot Vale)', address: '1 Gladstone St, Moonee Ponds, VIC 3039' },
  { id: '_unassigned', name: 'Unassigned / Unknown Parish', address: 'Sydney NSW' },
];

test('an address is a number and a street, whatever it is called', () => {
  const k = streetKey('86 Kenny Street, Wollongong 2500 NSW, Australia');
  assert.deepEqual([[...k.numbers], k.street, [...k.places]], [['86'], 'kenny st', ['wollongong']]);
  assert.deepEqual([...streetKey('Koondoola Plaza, 8/34 Burbridge Ave, Koondoola, WA 6064').numbers], ['34'], 'unit 8 of number 34');
  assert.deepEqual([...streetKey('2-4 Parsons Ave Springvale, VIC 3171').numbers], ['2', '4']);
  assert.equal(streetKey('45 St Johns Rd').street, 'st john rd', 'a street called St John(s), not one called St');
  assert.equal(streetKey('75 The Parade St, Island Bay').street, 'the pde');
  assert.equal(streetKey('75 The Parade, Island Bay').street, 'the pde');
  assert.equal(streetKey('Cnr Walker & Cooper Streets, Redfern NSW 2016'), null, 'no number, nothing to compare');
  assert.equal(streetKey('Saint Nicholas St. Coober Pedy, SA 5723'), null);
});

test('two ways of writing one address agree; another number, street or suburb does not', () => {
  assert.ok(sameStreetAddress('86 Kenny St, Wollongong NSW', '86 Kenny Street, Wollongong 2500 NSW, Australia'));
  assert.ok(sameStreetAddress('86 Kenny St', '86 Kenny Street, Wollongong NSW 2500'), 'no suburb is not a disagreement');
  assert.ok(sameStreetAddress('2a Weigand Avenue', '2a Weigand Ave, Bankstown 2200 NSW'));
  assert.ok(sameStreetAddress('12 Parsons Ave', '12-14 Parsons Ave'), 'inside a range at either end');
  assert.ok(!sameStreetAddress('88 Kenny St, Wollongong', '86 Kenny Street, Wollongong'));
  assert.ok(!sameStreetAddress('86 Kenny Rd, Wollongong', '86 Kenny Street, Wollongong'));
  assert.ok(!sameStreetAddress('86 Kenny St, Ryde', '86 Kenny Street, Wollongong'));
  assert.ok(!sameStreetAddress('Church hall', '86 Kenny Street'));
});

test('a venue that only names the parish goes; one that names a room stays', () => {
  const elias = PARISHES[0];
  assert.ok(isOwnVenue('86 Kenny St, Wollongong NSW', elias), 'the card that started this');
  assert.ok(isOwnVenue('St Elias Antiochian Orthodox Church, 86 Kenny St, Wollongong', elias));
  assert.ok(isOwnVenue('86 Kenny Street, Wollongong 2500 NSW, Australia', elias), 'word for word');
  assert.ok(!isOwnVenue('Parish hall, 86 Kenny St', elias), 'a room a visitor has to find');
  assert.ok(!isOwnVenue('Church hall', elias));
  assert.ok(!isOwnVenue('12 Smith St, Wollongong', elias));
  assert.ok(!isOwnVenue('86 Kenny St, Wollongong', PARISHES[6]), 'somebody else’s address is a venue');
  const clayton = { name: 'The Good Shepherd, Clayton', address: 'Religious Centre, 38 Exhibition Walk, Clayton VIC 3168' };
  assert.ok(isOwnVenue('Religious Centre, 38 Exhibition Walk, Clayton', clayton), 'the parish’s own address starts with a name');
  assert.ok(!isOwnVenue('', elias) && !isOwnVenue('86 Kenny St', { name: 'x', address: null }));
});

test('a poster from St Elias, Wollongong is found by its name and its town', () => {
  assert.equal(matchParish({ name: 'St Elias Antiochian Orthodox Church', place: 'Wollongong' }, [], PARISHES),
    'antiochian-stelias-wollongong');
  assert.equal(matchParish({ name: 'St Elias Antiochian Orthodox Church', place: 'Wollongong NSW' },
    ['86 Kenny St, Wollongong NSW'], PARISHES), 'antiochian-stelias-wollongong', 'a state is not a place');
  assert.equal(matchParish({ name: 'St Elias Antiochian Orthodox Church, Wollongong', place: null }, [], PARISHES),
    'antiochian-stelias-wollongong', 'the town inside the name');
  assert.equal(matchParish({ name: 'St Elias', place: null }, ['86 Kenny St'], PARISHES),
    'antiochian-stelias-wollongong', 'the name and the venue’s address');
  assert.equal(matchParish({ name: 'Antiochian Church', place: 'Wollongong' }, ['86 Kenny St'], PARISHES),
    'antiochian-stelias-wollongong', 'the town and the venue’s address');
});

test('one piece of evidence, or a tie, is nobody', () => {
  assert.equal(matchParish({ name: 'St Elias', place: null }, [], PARISHES), null, 'four parishes are Elias');
  assert.equal(matchParish({ name: 'St Nicholas', place: null }, [], PARISHES), null);
  assert.equal(matchParish({ name: 'Greek Orthodox Community', place: 'Redfern' }, [], PARISHES), null, 'two churches in Redfern');
  assert.equal(matchParish({ name: 'St Nicholas', place: 'Wollongong' }, [], PARISHES), null, 'no St Nicholas there');
  assert.equal(matchParish(null, [], PARISHES), null);
  assert.equal(matchParish({ name: '', place: '' }, [], PARISHES), null);
  assert.equal(matchParish({ name: 'Unknown Parish', place: 'Sydney' }, [], PARISHES), null, 'never the unassigned bucket');
});

test('the kind of church counts with its name: the one St George that is a cathedral', () => {
  // Draft 160 (3 Dec 2026): a WhatsApp forward signed by St George, Redfern,
  // read as "St George Cathedral" with no suburb, matched nobody of twenty.
  assert.equal(matchParish({ name: 'St George Cathedral', place: null }, [], PARISHES), 'antiochian-stgeorge-redfern');
  assert.equal(matchParish({ name: 'St George Monastery', place: null }, [], PARISHES),
    'greek-st-george-monastery-yellow-rock');
  assert.equal(matchParish({ name: 'Sts Peter and Paul Cathedral', place: null }, [], PARISHES),
    'russian-stspeterpaul-strathfield', 'a cathedral by its full name');
  assert.equal(matchParish({ name: 'St George Church', place: null }, [], PARISHES), null, 'a church is any of them');
  assert.equal(matchParish({ name: 'St George Mission', place: null }, [], PARISHES), null, 'missions are not a kind here');
  assert.equal(matchParish({ name: 'The Cathedral', place: 'Redfern' }, [], PARISHES), null, 'two cathedrals in Redfern');
  assert.equal(matchParish({ name: 'St Mary’s Cathedral', place: 'Sydney' }, [], PARISHES), null, 'the kind alone is nobody');
});

test('the jurisdiction counts with the name: the one Antiochian Sts Michael and Gabriel', () => {
  // SMG's Nativity poster (13 Dec 2026), forwarded by an owner: its seal says
  // "Sts Michael and Gabriel Antiochian Orthodox Church" and no suburb, and
  // Geraldton's Greek Archangels Michael & Gabriel tied with it, so it was nobody's.
  const michaels = [
    { id: 'antiochian-stmichaelgabriel-ryde', name: 'Sts. Michael & Gabriel, Ryde', jurisdiction: 'antiochian',
      full_name: 'Sts Michael & Gabriel Antiochian Orthodox Church', address: '72 Belmore St, Ryde 2112 NSW, Australia' },
    { id: 'greek-archangels-geraldton', name: 'Archangels Michael & Gabriel, Geraldton', jurisdiction: 'greek',
      address: '13 Mark Street Geraldon, WA 6530' },
    { id: 'antiochian-stmichael-kirrawee', name: 'St. Michael, Kirrawee', jurisdiction: 'antiochian',
      address: '47 Durbar Avenue, Kirrawee 2232 NSW, Australia' },
    { id: 'antiochian-stmichael-southdunedin', name: 'St. Michael the Archangel, South Dunedin', jurisdiction: 'antiochian',
      address: '72 Fingall St, South Dunedin, Dunedin 9012, New Zealand' },
    { id: 'greek-archangelmichael-crowsnest', name: 'Archangel Michael, Crows Nest', jurisdiction: 'greek',
      address: '49-59 Holterman St Crows Nest, NSW 2065' },
    { id: 'russian-archangelmichael-blacktown', name: 'Archangel Michael Church, Blacktown', jurisdiction: 'russian',
      address: '9A Kempsey St, Blacktown, New South Wales, NSW 2148 Australia' },
    { id: 'serbian-stmichael-homebush', name: 'St Michael the Archangel, Homebush', jurisdiction: 'serbian',
      address: '38 Wentworth Rd South, Homebush NSW 2140' },
  ];
  assert.equal(matchParish({ name: 'Sts Michael and Gabriel Antiochian Orthodox Church', place: null }, [], michaels),
    'antiochian-stmichaelgabriel-ryde');
  assert.equal(matchParish({ name: 'Archangels Michael & Gabriel Greek Orthodox Church', place: null }, [], michaels),
    'greek-archangels-geraldton');
  assert.equal(matchParish({ name: 'St Michael Serbian Orthodox Church', place: null }, [], michaels),
    'serbian-stmichael-homebush', 'the one Serbian St Michael');
  assert.equal(matchParish({ name: 'Archangel Michael ROCOR', place: null }, [], michaels),
    'russian-archangelmichael-blacktown', 'ROCOR is the Russian Church');
  assert.equal(matchParish({ name: 'Sts Michael and Gabriel', place: null }, [], michaels), null, 'Ryde or Geraldton');
  assert.equal(matchParish({ name: 'St Michael Antiochian Orthodox Church', place: null }, [], michaels), null,
    'three Antiochian St Michaels');
  assert.equal(matchParish({ name: 'Antiochian Orthodox Church', place: null }, [], michaels), null,
    'the jurisdiction alone is nobody');
  assert.equal(matchParish({ name: 'St Michael Greek Orthodox Church', place: 'Kirrawee' }, [], michaels),
    'antiochian-stmichael-kirrawee', 'the place outweighs a jurisdiction printed wrong');
});

test('the dedication tells a town’s churches apart; aliases and the name’s own place count', () => {
  assert.equal(matchParish({ name: 'St George Antiochian Orthodox Cathedral', place: 'Redfern' }, [], PARISHES),
    'antiochian-stgeorge-redfern');
  assert.equal(matchParish({ name: 'Annunciation of Our Lady', place: 'Redfern' }, [], PARISHES),
    'greek-annunciation-redfern');
  assert.equal(matchParish({ name: 'Prophet Elias Greek Orthodox Church', place: 'Norwood' }, [], PARISHES),
    'greek-prophetelias-norwood');
  assert.equal(matchParish({ name: 'Holy Trinity Greek Orthodox Parish of Hobart', place: null }, [], PARISHES),
    'greek-holytrinity-hobart');
  assert.equal(matchParish({ name: 'St Dimitrios', place: 'Ascot Vale' }, [], PARISHES), 'greek-stdimitrios-mooneeponds');
});

test('more of the name in common breaks a tie; a title that is the whole name counts', () => {
  const towns = [
    { id: 'holycross', name: 'Holy Cross, Wollongong', address: '1 Smith St, Wollongong NSW' },
    { id: 'holydormition', name: 'Holy Dormition Church, Wollongong', address: '9 Jones St, Wollongong NSW' },
    { id: 'archangels-albury', name: 'The Archangels, Albury', address: '5 Kiewa St, Albury NSW' },
    { id: 'archangels-parkdale', name: 'The Archangels, Parkdale', address: '56 The Corso, Parkdale, VIC 3195' },
    { id: 'twin-a', name: 'St George, Thornbury', address: '1 High St, Thornbury VIC' },
    { id: 'twin-b', name: 'St. George, Thornbury', address: '7 Station St, Thornbury VIC' },
  ];
  assert.equal(matchParish({ name: 'Holy Cross Greek Orthodox Church', place: 'Wollongong' }, [], towns), 'holycross');
  assert.equal(matchParish({ name: 'Church of the Holy Dormition', place: 'Wollongong' }, [], towns), 'holydormition');
  assert.equal(matchParish({ name: 'Church of the Archangels', place: 'Albury' }, [], towns), 'archangels-albury');
  assert.equal(matchParish({ name: 'St George', place: 'Thornbury' }, [], towns), null, 'two of them, as production has');
});

test('a possessive printed without its apostrophe is the same name: Saint Marys is St. Mary’s', () => {
  // Draft 179 (16 Dec 2026): "Bible Studies on break for the rest of the year
  // at Saint Marys Mays Hill", read as Saint Marys in Mays Hill. fold() took
  // the 's off "St. Mary’s" and left the s on "Marys", so the name missed and
  // the suburb alone (2 points) was nobody.
  const marys = [
    { id: 'antiochian-stmary-mayshill', name: 'St. Mary’s, Mays Hill', jurisdiction: 'antiochian',
      full_name: 'Nativity of the Theotokos Antiochian Orthodox Parish', address: '139 Burnett Street, Mays Hill 2150 NSW, Australia' },
    { id: 'antiochian-stmarys-mountpritchard', name: 'St. Mary’s, Mount Pritchard', jurisdiction: 'antiochian',
      address: '91 Hemphill Avenue, Mount Pritchard 2170 NSW, Australia' },
    { id: 'greek-stdemetrios-stmarys', name: 'St Demetrios, St Marys', jurisdiction: 'greek', address: '47 Hobart St St Marys, NSW 2760' },
    { id: 'romanian-stmary-croydonpark', name: 'St Mary, Croydon Park', jurisdiction: 'romanian',
      address: '64 Linthorn Avenue, Croydon Park, NSW 2133' },
    { id: 'antiochian-stnicholas-punchbowl', name: 'St. Nicholas, Punchbowl', address: '11 Henry St, Punchbowl NSW 2196' },
    { id: 'antiochian-stnicholas-bankstown', name: 'St. Nicholas, Bankstown', address: '2a Weigand Ave, Bankstown 2200 NSW, Australia' },
    { id: 'russian-stjohn-x', name: 'St John, Johnsville', address: '45 St John’s Rd, Johnsville NSW' },
  ];
  assert.equal(matchParish({ name: 'Saint Marys', place: 'Mays Hill' }, [], marys), 'antiochian-stmary-mayshill', 'the draft as read');
  assert.equal(matchParish({ name: 'St Marys', place: 'Mays Hill' }, [], marys), 'antiochian-stmary-mayshill');
  assert.equal(matchParish({ name: 'Saint Marys, Mays Hill', place: null }, [], marys), 'antiochian-stmary-mayshill',
    'the suburb inside the name');
  assert.equal(matchParish({ name: 'St Marys Antiochian Church', place: 'Mount Pritchard' }, [], marys),
    'antiochian-stmarys-mountpritchard');
  assert.equal(matchParish({ name: 'St Mary', place: 'Croydon Park' }, [], marys), 'romanian-stmary-croydonpark');
  assert.equal(matchParish({ name: 'St Marys', place: null }, [], marys), null, 'three St Marys, and no place');
  assert.equal(matchParish({ name: 'St Demetrios', place: 'St Mary’s' }, [], marys), 'greek-stdemetrios-stmarys',
    'the suburb with an apostrophe it does not have');
  assert.equal(matchParish({ name: 'St Nicholas', place: null }, [], marys), null, 'Nicholas keeps telling nobody apart');
  assert.ok(sameStreetAddress('45 St Johns Road, Johnsville', '45 St John’s Rd, Johnsville NSW'), 'a street’s possessive too');
});
