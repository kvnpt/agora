// What to check on an event before it is published.
//
// One checker, run in two places: live in the add-event editor as the fields
// change, so a card says what is wrong while the person is looking at it, and
// in the Worker as the gate on Publish, so a card that skipped the browser
// cannot slip past. Two copies would be two opinions about the same event.
//
// It exists mostly because of posters. A model reads the date off a photograph,
// and a misread 7:30 sends somebody to a locked church — the asymmetry
// tombstone.mjs is built around. A poster usually prints the weekday as well as
// the date, which is a free cross-check: "Saturday 15 November" when the 15th
// is a Sunday means one of the two was misread, and the editor should say so
// in so many words rather than leave it to be noticed.
//
// Three levels:
//   block  Publish cannot go ahead (no title, no date, no start time, a value
//          that is not a date or a time)
//   warn   probably wrong, worth a look (the weekday disagrees, the date has
//          passed)
//   info   true and worth knowing (the year was assumed, it ends after midnight)
//
// Dates and times are the parish's LOCAL wall clock, as a draft holds them, so
// nothing here needs a time zone — except "today", which the caller supplies
// as the parish's own calendar date.
//
// Classic script, dual shape: window.AgoraEventChecks, and module.exports for
// the Worker and the tests.
(function (root) {
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /** 'YYYY-MM-DD' that names a real calendar day. */
  function isLocalDate(v) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const [y, m, d] = v.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }

  /** 'HH:MM', 24-hour. */
  const isLocalTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

  /** 0 = Sunday, read off the calendar date itself — no zone involved. */
  function weekdayOf(date) {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  }

  /** '2026-11-15' -> '15 Nov 2026'. */
  function readableDate(date) {
    const [y, m, d] = date.split('-').map(Number);
    return `${d} ${MONTHS[m - 1]} ${y}`;
  }

  /**
   * A weekday as a poster printed it — "SAT.", "Saturday", "sat" — as 0–6, or
   * null for anything that is not one. Only English is attempted: the reader is
   * asked to give the weekday in English whatever language the poster is in.
   */
  function printedWeekday(v) {
    if (typeof v !== 'string') return null;
    const k = v.trim().toLowerCase().replace(/[^a-z]/g, '').slice(0, 3);
    const i = WEEKDAYS.findIndex(w => w.toLowerCase().startsWith(k));
    return k.length === 3 && i >= 0 ? i : null;
  }

  const blank = (v) => v == null || String(v).trim() === '';

  /**
   * @param {object} f  a draft event: title, date, start_time, end_time,
   *                    printed_weekday, year_printed, event_type, languages, occurrence
   * @param {{today?: string}} ctx  the parish's own 'YYYY-MM-DD'
   * @returns {Array<{field: string, level: 'block'|'warn'|'info', text: string}>}
   */
  // The kinds that are services (timetable.js KIND_TYPES.services, and the
  // two that read as prayer).
  const SERVICE_TYPES = new Set(['liturgy', 'prayer', 'feast', 'vespers', 'matins']);
  /** A languages value as the editor ("English, Greek"), a row ('["English"]') or a list has it: any? */
  function hasLangs(v) {
    if (Array.isArray(v)) return v.length > 0;
    const t = String(v == null ? '' : v).trim();
    if (!t) return false;
    if (t[0] === '[') { try { const a = JSON.parse(t); return Array.isArray(a) && a.length > 0; } catch { return false; } }
    return true;
  }
  /** A list as the editor (an array) or a draft's row ('["…"]') has it: anything in it? */
  const hasAny = hasLangs;

  function checkDraftEvent(f, ctx = {}) {
    const out = [];
    const add = (field, level, text) => out.push({ field, level, text });
    f = f || {};

    if (blank(f.title)) add('title', 'block', 'Needs a title.');

    const dateOk = isLocalDate(f.date);
    if (blank(f.date)) add('date', 'block', 'Needs a date.');
    else if (!dateOk) add('date', 'block', 'That is not a date.');

    if (blank(f.start_time)) add('start_time', 'block', 'Needs a start time.');
    else if (!isLocalTime(f.start_time)) add('start_time', 'block', 'Write the time like 19:30.');

    if (!blank(f.end_time) && !isLocalTime(f.end_time)) add('end_time', 'block', 'Write the time like 21:00.');

    // A one-off service says what language it is in: it has no timetable to
    // go by, and the language filters read nothing else. A date of a regular
    // service (occurrence) has its service's. Nothing but a service has one.
    // Nor does a card that joins another parish's event already on file
    // (host_event_id): publishing makes nothing, so there is nothing to tag.
    if (SERVICE_TYPES.has(f.event_type) && blank(f.occurrence) && blank(f.host_event_id) && !hasLangs(f.languages)) {
      add('languages', 'block', 'Needs a language.');
    }

    // Held every week (the Weekly pill): a rule on the date's weekday from
    // that date, which publishing adds to the timetable. One day each week,
    // this parish's own, with nothing combined: a rule has no last day, no
    // other parish, and nothing it stands in for. Its last date, when it has
    // one, is a date on or after the first.
    const weekly = f.repeats === 'weekly';
    if (weekly) {
      const until = f.repeat_until;
      if (!blank(until) && !isLocalDate(until)) add('repeat_until', 'block', 'That is not a date.');
      else if (!blank(until) && dateOk && until < f.date) add('repeat_until', 'block', 'The last date is before the first.');
      if (!blank(f.end_date)) add('end_date', 'block', 'Held every week is one day each week — make it a single day, or not weekly.');
      if (!blank(f.occurrence) || !blank(f.host_parish_id) || !blank(f.host_event_id)) {
        add('repeats', 'block', 'This is a date of something on file, so it cannot be held every week as well — unlink it, or make it one date.');
      } else if (hasAny(f.also_at) || hasAny(f.replaces)) {
        add('repeats', 'block', 'Something held every week cannot include other parishes yet — take them off, or make it one date.');
      }
    }

    // One event over several days: a last day after the first, and the time
    // it ends on it — without one, nobody can say when it is over.
    const multi = !weekly && !blank(f.end_date);
    if (multi) {
      if (!isLocalDate(f.end_date)) add('end_date', 'block', 'That is not a date.');
      else if (dateOk && f.end_date <= f.date) add('end_date', 'block', 'The last day must be after the first.');
      else if (blank(f.end_time)) add('end_time', 'block', 'Needs the time it ends on its last day.');
    }

    if (dateOk) {
      const said = printedWeekday(f.printed_weekday);
      const is = weekdayOf(f.date);
      if (said != null && said !== is) {
        add('date', 'warn',
          `The poster says ${WEEKDAYS[said]}, but ${readableDate(f.date)} is a ${WEEKDAYS[is]}.`);
      }
      if (f.year_printed === 0 || f.year_printed === false) {
        add('date', 'info', `No year on the poster — read as ${f.date.slice(0, 4)}.`);
      }
      // Held every week, only its last date passing is news: a first date
      // gone by is where the rule starts, and it goes on from there.
      const last = weekly ? (isLocalDate(f.repeat_until) && f.repeat_until >= f.date ? f.repeat_until : null) : f.date;
      if (ctx.today && isLocalDate(ctx.today) && last && last < ctx.today) {
        add('date', 'warn', weekly ? 'Every date of it has already passed.' : 'This date has already passed.');
      }
    }

    // "No Liturgy on the 25th", read off a programme (drafts.mjs CARD_FIELDS:
    // 1 as read, 2 once a person has confirmed it, 0 or nothing otherwise).
    // A false cancellation keeps somebody from a service that is running, so
    // nothing publishes one a person has not confirmed; and only a date of a
    // service on the timetable can be cancelled, as a tombstone on it.
    const called = Number(f.cancelled) || 0;
    if (called && blank(f.occurrence)) {
      add('cancelled', 'block', 'This says a service is not held, but it is not linked to one on the timetable. Link it, say it is still on, or discard it.');
    } else if (called === 1) {
      add('cancelled', 'block', 'Confirm the cancellation, or say it is still on.');
    }

    if (!multi && isLocalTime(f.start_time) && isLocalTime(f.end_time) && f.end_time <= f.start_time) {
      add('end_time', 'info', 'Ends after midnight, on the next day.');
    }
    return out;
  }

  /** The checks that stop a Publish. */
  const blockers = (checks) => (checks || []).filter(c => c.level === 'block');

  // Words that say what kind of thing it is, not which one: "Feast of St
  // Nectarios" and "Hierarchical Divine Liturgy — St Nectarios" share only
  // "nectarios", and that is the word that matters.
  const COMMON = new Set(['st', 'saint', 'saints', 'sts', 'the', 'of', 'and', 'a', 'an', 'in', 'at', 'on', 'for',
    'to', 'with', 'by', 'from', 'feast', 'day', 'eve', 'divine', 'liturgy', 'matins', 'orthros', 'vespers',
    'vigil', 'great', 'holy', 'hierarchical', 'archieratical', 'festal', 'service', 'services', 'church',
    'parish', 'orthodox', 'greek', 'english', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday',
    'friday', 'saturday', 'am', 'pm']);
  const wordsOf = (...texts) => texts.join(' ').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean);
  const titleKey = (t) => wordsOf(t).join(' ');

  /**
   * Which of another parish's events on file a card is — the same event,
   * listed on this parish's poster (St Andrew, Gladesville's November
   * programme gives St Nectarios, Burwood's feast on the 9th, which Burwood
   * has on file). One check, run where the poster is read (drafts.mjs) and
   * in the editor when a person says whose event it is, so the two cannot
   * disagree about which event a card joins.
   *
   * `events` are that parish's one-offs on the card's date, each with its
   * local start `time` ('HH:MM'). The one at the same time that is the same
   * kind of thing or shares a name; else the one that shares a name (a word
   * of its title or subtitle that says which feast or saint, or the same
   * title). Never a guess between two: nothing is better than the wrong one,
   * since a card that matches nothing becomes a new event there to check.
   *
   * @param {{title, feast, start_time, event_type}} card
   * @param {Array<{id, title, feast, time, event_type}>} events
   * @returns {number|string|null} the event's id
   */
  function sameEventOnFile(card, events) {
    const list = (events || []).filter(e => e && e.id != null);
    if (!card || !list.length) return null;
    const own = new Set(wordsOf(card.title || '', card.feast || '').filter(w => !COMMON.has(w) && w.length > 2));
    const key = titleKey(card.title);
    const named = (e) => (!!key && titleKey(e.title) === key)
      || wordsOf(e.title || '', e.feast || '').some(w => own.has(w));
    const service = (k) => SERVICE_TYPES.has(k);
    const alike = (e) => e.event_type === card.event_type || (service(e.event_type) && service(card.event_type));
    const at = list.filter(e => isLocalTime(card.start_time) && e.time === card.start_time && (alike(e) || named(e)));
    if (at.length === 1) return at[0].id;
    const hits = (at.length ? at : list).filter(named);
    return hits.length === 1 ? hits[0].id : null;
  }

  const api = { checkDraftEvent, blockers, isLocalDate, isLocalTime, weekdayOf, readableDate,
    printedWeekday, WEEKDAYS, sameEventOnFile };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.AgoraEventChecks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
