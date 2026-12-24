// How a reader writes an event down, whoever is reading: one copy.
//
// Two readers turn people's words into an event's fields, and they ask
// different questions. The poster reader (poster-read.mjs, a WhatsApp forward's
// too) asks what is announced, and finds whole events and services in it. The
// suggestion reader (suggestion-read.mjs) is given one event and asks what
// should be different about it: "it's in the hall now" announces nothing, and
// says everything. So each has its own instructions. How a title, a time, a
// language, a kind and a description are WRITTEN is the same for both, and is
// said here (Kevin, 24 Dec 2026: one logic for plain words, wherever they came
// from), so a rule changed for one is changed for the other.
//
// The words below stand inside sentences of both prompts. Changing one changes
// what both are told: read both before you do.

import types from '../../public/shared/event-types.js';

/** Claude Haiku reads both. */
export const READER_MODEL = 'claude-haiku-5-5';

export const RULES = {
  /** Agora is read in English: what a translated name is written as. */
  saints: 'give saints and feasts the names English-speaking Orthodox use ("Dionysios the Areopagite", "Sunday of the Holy Fathers", "Orthros and Divine Liturgy")',
  capitals: '("Feast of St Nicholas", not "FEAST OF ST NICHOLAS")',
  title: "Do not add the parish's name unless it is part of the event's name.",
  clock: "24-hour HH:MM in the parish's local time",
  slavonic: 'Russian is Church Slavonic',
  named: 'A service named for its language says it: "English Vigil", "Greek Liturgy" and "Liturgy in English and Greek" are held in those languages.',
  description: 'what someone deciding whether to come needs to know: what it is, who is speaking, what to bring, the cost, how to RSVP',
  plain: 'No exclamation marks, no emojis',
};

/** The kinds an event may be, each with what it means. */
export const kindsText = () => types.KINDS.map(k => `- ${k.id}: ${k.hint}`).join('\n');

/**
 * "FEAST OF ST NICHOLAS" -> "Feast Of St Nicholas". The prompts ask for normal
 * capitalisation; this is the floor under them, for a title with no lower case
 * at all, because a shouted card in the feed is worse than an imperfect "Of".
 */
export function unshout(title) {
  if (!title || /[a-z]/.test(title) || !/[A-Z]{4}/.test(title)) return title;
  return title.toLowerCase().replace(/(^|[\s(“"'-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
}

/** '7:30' -> '07:30'; anything that is not a time -> null. */
export function hhmm(v) {
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}
