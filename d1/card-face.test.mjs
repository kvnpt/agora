// The event's form as its card (public/shared/card-face.js): the parts'
// words and the colour of their dots. The taps are DOM, driven in a browser
// (docs/browser-checks.md).

import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const F = require('../public/shared/card-face.js');

test('the clock and the day read as the event card says them', () => {
  assert.strictEqual(F.hm12('18:00'), '6pm');
  assert.strictEqual(F.hm12('08:15'), '8:15am');
  assert.strictEqual(F.hm12('00:00'), '12am');
  assert.strictEqual(F.hm12('12:30'), '12:30pm');
  assert.strictEqual(F.hm12(''), '');
  assert.strictEqual(F.dayText('2026-11-29', '', 2026), 'Sunday 29 November');
  assert.strictEqual(F.dayText('2027-01-03', '', 2026), 'Sunday 3 January 2027', 'another year says which');
  assert.strictEqual(F.dayText('2026-11-27', '2026-11-29', 2026), 'Friday 27 – Sunday 29 November', 'one month said once');
  assert.strictEqual(F.dayText('2026-11-30', '2026-12-01', 2026), 'Monday 30 November – Tuesday 1 December');
  assert.strictEqual(F.dayText('2026-11-29', '2026-11-29', 2026), 'Sunday 29 November', 'a last day on the first is one day');
  assert.strictEqual(F.timeWithDay('19:00', '2026-11-27'), '7pm Fri');
});

test('held every week, the day line says every which day, from when and to when', () => {
  assert.strictEqual(F.weeklyText('2026-12-06', '2026-12-27', 2026), 'Every Sunday, 6 – 27 December', 'one month said once');
  assert.strictEqual(F.weeklyText('2026-12-27', '2027-01-03', 2026), 'Every Sunday, 27 December – 3 January 2027');
  assert.strictEqual(F.weeklyText('2026-12-06', '', 2026), 'Every Sunday from 6 December', 'no last date: it runs on');
  assert.strictEqual(F.weeklyText('2026-12-06', '2026-11-29', 2026), 'Every Sunday from 6 December', 'a last date before the first is none');
  assert.strictEqual(F.weeklyText('', '2026-12-27', 2026), '');
});

test('a part\'s colour: doubt, then a change, then what the reader made of it', () => {
  assert.strictEqual(F.stateOf({ value: true, read: true }), 'read');
  assert.strictEqual(F.stateOf({ value: true, read: true, noted: true }), 'guess', 'a note says it was worked out');
  assert.strictEqual(F.stateOf({ value: true, read: true, looked: true }), '', 'looked at, it is grey');
  assert.strictEqual(F.stateOf({ value: false, doubt: true, looked: true }), 'miss', 'missing stays red though looked at');
  assert.strictEqual(F.stateOf({ value: true, changed: true, looked: true }), 'chg', 'a change stays while it differs');
  assert.strictEqual(F.stateOf({ value: true, doubt: true, changed: true }), 'miss', 'doubt before a change');
  assert.strictEqual(F.stateOf({ value: false, read: true }), '', 'nothing there and nothing wanted is grey');
  assert.strictEqual(F.stateOf({ value: true }), '', 'on file or typed is grey');
});

test('a part is a button in its colour, and says so to a screen reader', () => {
  const h = F.part('start_time', 'Add a start time', 'miss', { empty: true, label: 'Starts' });
  assert.match(h, /^<button type="button" class="cf-u cf-miss cf-empty" data-face="start_time"/);
  assert.match(h, /aria-label="Starts: none\. Missing or doubtful\. Tap to change\."/);
  const t = F.part('title', 'Fish <& chips>', 'read', { label: 'Title' });
  assert.ok(t.includes('>Fish &lt;&amp; chips&gt;</button>'), 'what the poster says is escaped');
  assert.ok(!F.part('title', 'x', '').includes('cf-  '), 'grey has no colour class');
});
