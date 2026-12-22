// The add-event editor's pure parts. The rest of it is DOM, and is driven in a
// browser (docs/browser-checks.md) — CI runs no page.

import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.AgoraEventTypes = require('../public/shared/event-types.js');
const E = require('../public/shared/event-editor.js');

test('a card in one line: date, time, title, kind', () => {
  assert.strictEqual(E.summaryLine({ date: '2026-11-14', start_time: '19:00', end_time: '21:30',
    title: ' Youth Night ', event_type: 'youth' }, { thisYear: 2026 }),
  'Sat 14 Nov · 7:00–9:30 pm · Youth Night · Youth');
  assert.strictEqual(E.summaryLine({}, { thisYear: 2026 }), 'No date · No time · Untitled');
  assert.strictEqual(E.dateLabel('2027-01-07', 2026), 'Thu 7 Jan 2027', 'another year says which');
});

test('times read the way the cards print them', () => {
  assert.strictEqual(E.timeRange('19:00', '21:30'), '7:00–9:30 pm');
  assert.strictEqual(E.timeRange('11:00', '13:00'), '11:00 am–1:00 pm');
  assert.strictEqual(E.timeRange('00:30', ''), '12:30 am');
  assert.strictEqual(E.timeRange('', '10:00'), '');
});

test('languages travel as a list and are typed as a line', () => {
  assert.deepStrictEqual(E.textToLangs(' Greek,, English ,'), ['Greek', 'English']);
  assert.strictEqual(E.langsToText(['Greek', 'English']), 'Greek, English');
});

test('an ask is needed when anything ticked is somebody else’s', () => {
  const may = (cap, pid) => pid === 'mine';
  const parishOf = (rid) => ({ '7': 'mine', '3:2026-11-15': 'theirs' }[rid]);
  assert.strictEqual(E.askNeeded({ also_at: ['mine'], replaces: ['7'] }, may, parishOf), false);
  assert.strictEqual(E.askNeeded({ also_at: ['theirs'], replaces: [] }, may, parishOf), true);
  assert.strictEqual(E.askNeeded({ also_at: [], replaces: ['3:2026-11-15'] }, may, parishOf), true);
  assert.strictEqual(E.askNeeded({ also_at: [], replaces: ['99'] }, may, parishOf), false, 'unknown waits for the Worker');
});

test('the read fills only what nobody has typed — or what it is filling itself', () => {
  const card = { touched: new Set(['title']), readFilling: new Set(['description']),
    fields: { title: 'Mine', date: '', description: 'Bring a pl', location_override: 'Hall' } };
  assert.strictEqual(E.takesRead(card, 'title'), false, 'typed');
  assert.strictEqual(E.takesRead(card, 'date'), true, 'empty');
  assert.strictEqual(E.takesRead(card, 'description'), true, 'its own partial');
  assert.strictEqual(E.takesRead(card, 'location_override'), false, 'already holds something');
});

test('the parish picker lists where this person can publish, by name, and always where the draft is', () => {
  const ps = [
    { id: 'b', name: 'St Elias, Wollongong' }, { id: 'a', name: 'St Nicholas, Punchbowl' },
    { id: 'c', name: 'Holy Cross, Wollongong' }, { id: '_unassigned', name: 'Unassigned' },
  ];
  const contact = (cap, pid) => pid === 'a' || pid === 'b';
  assert.deepStrictEqual(E.editableParishes(ps, contact, ps[1]).map(p => p.id), ['b', 'a']);
  assert.deepStrictEqual(E.editableParishes(ps, () => true, null).map(p => p.id), ['c', 'b', 'a'], 'never the unassigned bucket');
  const elsewhere = { id: 'z', name: 'A parish not in the list' };
  assert.deepStrictEqual(E.editableParishes(ps, contact, elsewhere).map(p => p.id), ['z', 'b', 'a']);
});

test('whose poster: move it, say whose it is, or name it as printed — and nothing once it is there', () => {
  const ps = [{ id: 'elias', name: 'St Elias, Wollongong' }, { id: 'nick', name: 'St Nicholas, Punchbowl' }];
  const read = { name: 'St Elias Antiochian Orthodox Church', place: 'Wollongong', parish_id: 'elias' };
  const all = () => true;
  assert.deepStrictEqual(E.parishSuggestion(read, 'nick', ps, all), { kind: 'move', parish: ps[0] });
  assert.strictEqual(E.parishSuggestion(read, 'elias', ps, all), null, 'already there');
  assert.deepStrictEqual(E.parishSuggestion(read, 'nick', ps, (c, pid) => pid === 'nick'),
    { kind: 'notYours', parish: ps[0] });
  assert.deepStrictEqual(E.parishSuggestion({ ...read, parish_id: null }, 'nick', ps, all),
    { kind: 'named', name: 'St Elias Antiochian Orthodox Church, Wollongong' });
  assert.deepStrictEqual(E.parishSuggestion({ ...read, parish_id: 'gone' }, 'nick', ps, all),
    { kind: 'named', name: 'St Elias Antiochian Orthodox Church, Wollongong' }, 'a parish since removed');
  assert.strictEqual(E.parishSuggestion(null, 'nick', ps, all), null);
});

test('several cards read as the Calendar: a header a day, its rows by time, the time said as a row says it', () => {
  // Kevin, 18 Dec 2026: "the list should be designed like how calendar
  // items show in the feed, with day headers, large times and the coloured line".
  assert.strictEqual(E.dayHead('2026-12-19', '2026-12-18'), 'Tomorrow · Saturday 19 Dec');
  assert.strictEqual(E.dayHead('2026-12-18', '2026-12-18'), 'Today · Friday 18 Dec');
  assert.strictEqual(E.dayHead('2026-12-20', '2026-12-18'), 'Sunday 20 Dec');
  assert.strictEqual(E.dayHead('2027-01-01', '2026-12-18'), 'Friday 1 Jan 2027', 'another year says so');
  assert.strictEqual(E.dayHead('', '2026-12-18'), '');
  assert.strictEqual(E.rowTimeHTML('15:00'), '3<span class="ee-sum-mer">pm</span>');
  assert.strictEqual(E.rowTimeHTML('07:30'), '7<span class="ee-sum-min">:30</span><span class="ee-sum-mer">am</span>');
  assert.strictEqual(E.rowTimeHTML('00:15'), '12<span class="ee-sum-min">:15</span><span class="ee-sum-mer">am</span>');
  assert.strictEqual(E.rowTimeHTML(''), '');
  // By day, then time, then as read; no time after the day's timed ones, no date last.
  assert.deepStrictEqual(E.listOrder([
    { date: '2026-12-20', start_time: '10:00' }, { date: '2026-12-19', start_time: '18:00' },
    { date: '', start_time: '09:00' }, { date: '2026-12-19', start_time: '' },
    { date: '2026-12-19', start_time: '15:00' }, { date: '2026-12-20', start_time: '10:00' },
  ]), [4, 1, 3, 0, 5, 2]);
});

test('a saved draft says what it is: an event, several, a programme’s dates, or regular services', () => {
  assert.strictEqual(E.draftTitle({ cards: [{ title: ' Youth Night ' }] }), 'Youth Night');
  assert.strictEqual(E.draftTitle({ cards: [{ title: '' }] }), 'Untitled event');
  assert.strictEqual(E.draftTitle({ cards: [{ title: 'a' }, { title: 'b' }] }), '2 events');
  assert.strictEqual(E.draftTitle({ cards: [{ title: 'L', occurrence: '7:2026-10-03' }, { title: 'L', occurrence: '8:2026-10-04' }] }),
    '2 dates of regular services');
  assert.strictEqual(E.draftTitle({ read_services: [{}, {}], cards: [{ title: null, date: null }] }), '2 regular services');
  assert.strictEqual(E.draftTitle({ read_services: [{}], cards: [{ title: 'Typed too' }] }), 'Typed too');
});

test('a programme’s card puts the day’s saint where the kind would be; a weekly service reads as people say it', () => {
  assert.strictEqual(E.summaryLine({ date: '2026-10-18', start_time: '08:00', end_time: '11:00',
    title: 'Orthros and Divine Liturgy', event_type: 'liturgy', feast: 'Luke the Evangelist' }, { thisYear: 2026 }),
  'Sun 18 Oct · 8:00–11:00 am · Orthros and Divine Liturgy · ✛ Luke the Evangelist');
  globalThis.AgoraSigns = require('../public/shared/signs.js');
  try {
    assert.strictEqual(E.serviceLine({ day_of_week: 0, start_time: '18:00', end_time: null, title: 'Divine Liturgy',
      week_of_month: 'second,fourth', languages: '["English"]' }), '2nd & 4th Sundays · 6:00 pm · Divine Liturgy · English');
    assert.strictEqual(E.serviceLine({ day_of_week: 6, start_time: '08:00', end_time: '10:00', title: 'Orthros' }),
      'Saturdays · 8:00–10:00 am · Orthros');
  } finally { delete globalThis.AgoraSigns; }
});

test('a collapsed card is drawn from its feed row’s parts, and what is missing is empty', () => {
  assert.deepStrictEqual(E.summaryParts({ date: '2026-11-09', start_time: '07:30', title: ' Divine Liturgy ',
    feast: 'Nektarios the Wonderworker' }, { thisYear: 2026 }),
  { time: '7:30', ampm: 'am', day: 'Mon 9 Nov', title: 'Divine Liturgy', feast: 'Nektarios the Wonderworker' });
  assert.deepStrictEqual(E.summaryParts({ date: '2026-11-13', end_date: '2026-11-15', start_time: '18:00' }, { thisYear: 2026 }),
    { time: '6:00', ampm: 'pm', day: 'Fri 13 Nov – Sun 15 Nov', title: '', feast: '' });
  assert.deepStrictEqual(E.summaryParts({}, { thisYear: 2026 }), { time: '', ampm: '', day: '', title: '', feast: '' });
});

test('a card read as a one-off becomes the weekly service it is (the Weekly pill)', () => {
  // St Paul, Dandenong's Sunday poster, 31 Oct 2026: "Divine Liturgy
  // (Bilingual: English & Arabic) | 10:15am", read as Sunday 1 November's.
  const card = { title: 'Divine Liturgy', feast: '', date: '2026-11-01', end_date: '', start_time: '10:15', end_time: '',
    event_type: 'liturgy', description: '', languages: 'English, Arabic', location_override: '', also_at: [], replaces: [],
    ask_reason: '', occurrence: '', location_parish_id: '', location_lat: '', location_lng: '', parish_scoped: null };
  const notes = [
    { field: 'date', text: 'Printed as “Sunday”, not every Sunday; dated from the poster’s 1 Nov.' },
    { field: 'languages', text: 'Bilingual on the poster.' },
  ];
  assert.deepStrictEqual(E.serviceFromCard(card, { printed_weekday: 'Sunday', year_printed: 0 }, notes), {
    title: 'Divine Liturgy', feast: null, day_of_week: 0, start_time: '10:15', end_time: null, week_of_month: null,
    languages: ['English', 'Arabic'], event_type: 'liturgy', description: null, effective_from: null, effective_to: null,
    parish_scoped: null, location_parish_id: null, location_override: null, location_lat: null, location_lng: null,
    read_notes: [{ field: 'languages', text: 'Bilingual on the poster.' }],
  }, 'its date and the doubt about it stay behind');
  // Its subtitle, place and pill go with it.
  const hall = E.serviceFromCard({ ...card, title: 'Bible Study', feast: ' John 1 ', date: '2026-11-05', start_time: '18:45',
    end_time: '20:00', event_type: 'talk', languages: '', location_override: 'Church hall', location_lat: '-37.98',
    location_lng: '145.21', parish_scoped: 1 }, {}, []);
  assert.deepStrictEqual([hall.day_of_week, hall.feast, hall.end_time, hall.languages, hall.location_override,
    hall.location_lat, hall.location_lng, hall.parish_scoped], [4, 'John 1', '20:00', null, 'Church hall', -37.98, 145.21, 1]);
});

test('which weekday a card is held on: its date, else the weekday printed', () => {
  assert.strictEqual(E.cardWeekday({ date: '2026-10-31' }, {}), 6);
  assert.strictEqual(E.cardWeekday({ date: '' }, { printed_weekday: 'Thursday' }), 4);
  assert.strictEqual(E.cardWeekday({ date: '' }, { printed_weekday: 'thu' }), 4);
  assert.strictEqual(E.cardWeekday({ date: '' }, { printed_weekday: null }), null);
  // Without a weekday or a start time there is no rule to make.
  assert.strictEqual(E.serviceFromCard({ date: '', start_time: '09:00' }, {}, []), null);
  assert.strictEqual(E.serviceFromCard({ date: '2026-11-01', start_time: '' }, {}, []), null);
});

// The Paste pill (Kevin, 3 Nov 2026): an iPhone has no Ctrl+V, so the picture
// comes off the clipboard through read(). A stand-in clipboard here; Safari's
// own bubble is checked on a phone.
test('Paste takes the picture off the clipboard, PNG first', async () => {
  const item = (types) => ({
    types,
    getType: async (t) => new Blob([t], { type: t }),
  });
  const clip = (items) => ({ read: () => Promise.resolve(items) });
  const r = await E.readClipboardImage(clip([item(['text/plain']), item(['image/jpeg', 'image/png'])]));
  assert.ok(r.file, 'a file');
  assert.strictEqual(r.file.type, 'image/png', 'PNG when the clipboard offers it');
  assert.strictEqual(r.file.name, 'pasted-poster.png');
  const j = await E.readClipboardImage(clip([item(['image/jpeg'])]));
  assert.strictEqual(j.file.type, 'image/jpeg', 'any picture when there is no PNG');
  assert.strictEqual(j.file.name, 'pasted-poster.jpeg');
});

test('Paste with no picture says why, and is not offered without read()', async () => {
  const words = { read: () => Promise.resolve([{ types: ['text/plain'], getType: async () => new Blob(['x']) }]) };
  assert.deepStrictEqual(await E.readClipboardImage(words), { error: 'empty' });
  assert.deepStrictEqual(await E.readClipboardImage({ read: () => Promise.resolve([]) }), { error: 'empty' });
  const waved = { read: () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })) };
  assert.deepStrictEqual(await E.readClipboardImage(waved), { error: 'denied' });
  const throws = { read: () => { throw new TypeError('bad'); } };
  assert.deepStrictEqual(await E.readClipboardImage(throws), { error: 'failed' });
  assert.deepStrictEqual(await E.readClipboardImage({}), { error: 'unsupported' });
  assert.strictEqual(E.canReadClipboard({ writeText() {} }), false);
  assert.strictEqual(E.canReadClipboard({ read() {} }), true);
  assert.match(E.pasteNote('empty'), /no picture on the clipboard/);
  assert.strictEqual(E.pasteNote('unsupported'), '', 'nothing to say where there is no pill');
});

test('Paste starts the read in the tap itself, before anything is awaited', () => {
  // Safari shows its Paste bubble only for a read() the tap started: a read
  // begun after an await is refused.
  let called = false;
  E.readClipboardImage({ read: () => { called = true; return Promise.resolve([]); } });
  assert.strictEqual(called, true, 'read() runs synchronously');
});

test('a card’s link to a service: a rule on file, or one the same poster gives', () => {
  assert.strictEqual(E.occDate('199:2026-11-06'), '2026-11-06');
  assert.strictEqual(E.occOf('199:2026-11-06'), '199');
  assert.strictEqual(E.occDate('new:s1:2026-11-06'), '2026-11-06');
  assert.strictEqual(E.occOf('new:s1:2026-11-06'), 'new:s1');
  assert.strictEqual(E.isNewOcc('new:s1:2026-11-06'), true);
  assert.strictEqual(E.isNewOcc('199:2026-11-06'), false);
  assert.strictEqual(E.isNewOcc(''), false);
  assert.strictEqual(E.occDate(''), '');
});

test('a date is one of a weekly service’s by its weekday, its weeks of the month and its period', () => {
  // St Emilia's Mums Group: the first Friday of each month (5 Nov 2026).
  const mums = { day_of_week: 5, week_of_month: 'first' };
  assert.strictEqual(E.serviceRunsOn(mums, '2026-11-06'), true);
  assert.strictEqual(E.serviceRunsOn(mums, '2026-11-13'), false, 'the second Friday');
  assert.strictEqual(E.serviceRunsOn(mums, '2026-11-07'), false, 'a Saturday');
  assert.strictEqual(E.serviceRunsOn({ ...mums, effective_from: '2026-12-01' }, '2026-11-06'), false, 'before it starts');
  assert.strictEqual(E.serviceRunsOn({ ...mums, effective_to: '2026-10-31' }, '2026-11-06'), false, 'after it ends');
  // project.mjs's positions: the 4th is the 22nd–28th, and the last has no week after it.
  const liturgy = { day_of_week: 0, week_of_month: 'second,fourth' };
  assert.strictEqual(E.serviceRunsOn(liturgy, '2026-12-27'), true, 'the 4th Sunday of a four-Sunday month');
  assert.strictEqual(E.serviceRunsOn({ day_of_week: 0, week_of_month: 'last' }, '2026-11-29'), true);
  assert.strictEqual(E.serviceRunsOn({ day_of_week: 0, week_of_month: 'last' }, '2026-11-22'), false);
  assert.strictEqual(E.serviceRunsOn({ day_of_week: 0 }, '2026-11-22'), true, 'every week');
  assert.strictEqual(E.serviceRunsOn(null, '2026-11-22'), false);
});

test('when a service is held, without its name', () => {
  globalThis.AgoraSigns = require('../public/shared/signs.js');
  try {
    assert.strictEqual(E.serviceWhen({ day_of_week: 5, start_time: '10:00', week_of_month: 'first' }), '1st Fridays, 10:00 am');
    assert.strictEqual(E.serviceWhen({ day_of_week: 2, start_time: '19:00', end_time: '20:30' }), 'Tuesdays, 7:00–8:30 pm');
  } finally { delete globalThis.AgoraSigns; }
});

// Kevin, 5 Nov 2026: the date drawn as its feed row, under its service, with
// what it changes highlighted — and nothing that only repeats the service.
test('what a date changes on its service', () => {
  const rule = { title: 'St Emilia’s Mums Group', feast: null, description: 'A mums group, on the first Friday of each month.',
    start_time: '10:00', event_type: 'social', location_override: 'Antiochian Youth Centre, 8 Henry St', poster_path: null };
  const card = { title: 'St Emilia’s Mums Group', feast: 'Christmas Ornaments', description: 'Make a Christmas ornament for the tree.',
    start_time: '10:00', event_type: 'social', location_override: '', location_parish_id: '', location_lat: '', location_lng: '' };
  assert.deepStrictEqual([...E.dateChanges(card, rule, '/posters/dec.png')].sort(), ['description', 'feast', 'poster']);
  // Its own poster already on the rule, and an empty field, change nothing.
  assert.deepStrictEqual([...E.dateChanges({ ...card, feast: '', description: '' }, { ...rule, poster_path: '/posters/dec.png' }, '/posters/dec.png')], []);
  // A new time, name or place is a change; the same words as the rule are not.
  assert.deepStrictEqual([...E.dateChanges({ ...card, feast: '', description: rule.description, start_time: '10:30',
    title: 'Mums & Bubs', location_override: 'Church hall' }, rule, null)].sort(), ['start_time', 'title', 'where']);
});

// Kevin, 27 Nov 2026: several pictures are a gallery, never joined into one.
// A gallery's value is a JSON list of paths (shared/posters.js), and nothing
// reads it as a PDF, whatever its pictures are called.
test('a gallery is pictures, its thumbnail its first, and a PDF stays a PDF', () => {
  globalThis.AgoraPosters = require('../public/shared/posters.js');
  try {
    const gallery = JSON.stringify(['/posters/a.jpg', '/posters/b.jpg']);
    assert.strictEqual(E.isPdf(gallery), false);
    assert.strictEqual(E.isPdf('/posters/programme.pdf'), true);
    assert.strictEqual(E.isPdf('/posters/programme.PDF?v=2'), true);
    assert.strictEqual(E.thumbOf(gallery), '/posters/a.jpg', 'the cover');
    assert.strictEqual(E.thumbOf('/posters/one.jpg'), '/posters/one.jpg', 'one picture as ever');
    assert.strictEqual(E.thumbOf('/posters/programme.pdf'), E.PDF_THUMB);
    assert.strictEqual(E.MAX_PICTURES, 10, 'Instagram\u2019s ten');
  } finally {
    delete globalThis.AgoraPosters;
  }
});

test('several pictures go as a form, a picture each in order; one goes as itself', () => {
  const one = new Blob(['x'], { type: 'image/png' });
  const single = E.pictureBody([one]);
  assert.strictEqual(single.body, one);
  assert.deepStrictEqual(single.headers, { 'Content-Type': 'image/png' });
  const many = E.pictureBody([one, new Blob(['y'], { type: 'image/jpeg' }), new Blob(['z'], { type: 'image/webp' })]);
  assert.ok(many.body instanceof FormData);
  assert.deepStrictEqual(many.headers, {}, 'the browser writes the form\u2019s own type');
  assert.deepStrictEqual(many.body.getAll('picture').map(f => f.name), ['picture-1.png', 'picture-2.jpg', 'picture-3.webp']);
});

test('a WhatsApp draft names who sent it by their WhatsApp name', () => {
  assert.strictEqual(E.senderOf({ sender_name: 'Kevin', created_by: 'kpkevpat@gmail.com' }), 'Kevin');
  assert.strictEqual(E.senderOf({ created_by: 'kpkevpat@gmail.com' }), 'kpkevpat', 'one made before 037');
});
