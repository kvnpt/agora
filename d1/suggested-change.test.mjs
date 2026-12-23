// What a suggestion changes on its event, in the words Notifications and the
// event's form both say it in (public/shared/suggested-change.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import C from '../public/shared/suggested-change.js';

const change = {
  what: 'change', every: false, cancel_note: '', left: '',
  from: { start_time: '09:00', place: '', end_time: '10:30', description: 'Old words' },
  to: { start_time: '09:30', place: 'Church Hall', end_time: '', description: 'New words' },
};

test('each thing it changes is said as the card says it, in the card’s order', () => {
  assert.deepEqual(C.lines(change), [
    { key: 'start_time', label: 'Starts', from: '9am', to: '9:30am' },
    { key: 'end_time', label: 'Ends', from: '10:30am', to: 'no end time' },
    { key: 'place', label: 'Where', from: 'at the parish', to: 'Church Hall' },
    { key: 'description', label: 'Description', from: null, to: 'New words' },
  ]);
  assert.deepEqual(C.lines({ to: { date: '2027-01-03', languages: ['English', 'Arabic'] }, from: { date: '2026-12-27', languages: [] } }), [
    { key: 'date', label: 'Date', from: 'Sun 27 Dec', to: 'Sun 3 Jan' },
    { key: 'languages', label: 'Languages', from: 'nothing', to: 'English, Arabic' },
  ]);
  assert.deepEqual(C.lines(null), []);
});

test('against the event as it is now, what somebody has already changed is left out', () => {
  const now = C.against(change, { start_time: '09:30', place: '', end_time: '10:45', description: 'Old words' });
  assert.deepEqual(now.to, { end_time: '', place: 'Church Hall', description: 'New words' });
  assert.equal(now.from.end_time, '10:45', 'what is struck through is what is on file, not what was when it was read');
  assert.deepEqual(C.against({ what: 'change', to: { languages: ['Arabic', 'English'] } }, { languages: ['English', 'Arabic'] }).to, {},
    'the same languages in another order are no change');
  assert.deepEqual(C.against({ ...change, what: 'cancelled' }, {}).to, {}, 'a cancellation fills nothing in');
  assert.ok(!C.says(C.against(change, change.to)), 'nothing left to do says nothing');
  assert.ok(C.says({ what: 'cancelled', to: {} }), 'a cancellation is something to confirm');
});

test('a stranger’s words are text in the list, never markup', () => {
  const html = C.listHTML({ what: 'change', from: { title: 'Vespers' }, to: { title: '<img src=x onerror=alert(1)>' } });
  assert.ok(!html.includes('<img'), html);
  assert.match(html, /<s>Vespers<\/s> <b>&lt;img/);
  assert.equal(C.listHTML({ to: {} }), '');
});
