// What a suggestion changes on the event it was made from, in words.
//
// Somebody suggests an edit from an event's card, and Claude reads what they
// wrote against that event (worker/lib/suggestion-read.mjs):
//
//   { what: 'change' | 'cancelled' | 'other',  // what they are saying about it
//     every: true,                              // of every date of the service, not this one
//     from: { start_time: '09:30' },            // what was on file when it was read
//     to:   { start_time: '10:00' },            // what they say it should be
//     cancel_note: '', left: '' }               // why it is off; what fits no field
//
// Notifications lists it and the event's form is filled in from it, so both
// say it the same way from here. The fields are the form's own
// (next/editing.js eventFieldsHTML): the parish's LOCAL date and times.
//
// Classic script, the dual shape of its neighbours: window.AgoraSuggested,
// and module.exports for the Worker and the tests.
(function (root) {
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const clock = (t) => {
    const [h, m] = String(t || '').split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return '';
    return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
  };
  const day = (iso) => {
    const d = new Date(`${iso}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? '' : `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  };
  const kind = (id) => {
    const T = root && root.AgoraEventTypes;
    const word = T ? T.eventTypeLabel(id) : String(id || '');
    return word.charAt(0).toUpperCase() + word.slice(1);
  };

  // In the order the card says them. `none` is what an empty one says.
  const FIELDS = [
    { key: 'title', label: 'Title' },
    { key: 'feast', label: 'Subtitle' },
    { key: 'event_type', label: 'Kind', say: kind },
    { key: 'date', label: 'Date', say: day },
    { key: 'last', label: 'Last day', say: day },
    { key: 'start_time', label: 'Starts', say: clock },
    { key: 'end_time', label: 'Ends', say: clock, none: 'no end time' },
    { key: 'place', label: 'Where', none: 'at the parish' },
    { key: 'languages', label: 'Languages', say: (v) => (Array.isArray(v) ? v : []).join(', ') },
    { key: 'description', label: 'Description', long: true },
  ];
  const KEYS = FIELDS.map(f => f.key);

  /**
   * Each thing it changes: { key, label, from, to }, as words. A long one (the
   * description) has no `from`: the two side by side say less than the new one.
   */
  function lines(c) {
    const to = (c && c.to) || {}, from = (c && c.from) || {};
    return FIELDS.filter(f => to[f.key] !== undefined).map((f) => {
      const say = (v) => (v == null || v === '' ? '' : f.say ? f.say(v) : String(v)) || f.none || 'nothing';
      return { key: f.key, label: f.label, from: f.long ? null : say(from[f.key]), to: say(to[f.key]) };
    });
  }

  const same = (a, b) => (Array.isArray(a) || Array.isArray(b)
    ? [...(a || [])].sort().join() === [...(b || [])].sort().join()
    : String(a == null ? '' : a).trim() === String(b == null ? '' : b).trim());
  /**
   * The same changes against the event as it is now (`on`, by the same keys):
   * somebody may have made one since it was read, which leaves it nothing to do.
   */
  function against(c, on) {
    const from = {}, to = {};
    for (const k of c && c.what === 'change' ? KEYS : []) {
      if ((c.to || {})[k] === undefined || same(c.to[k], on[k])) continue;
      from[k] = on[k];
      to[k] = c.to[k];
    }
    return { ...(c || {}), from, to };
  }

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  /** `lines` as a list: what it says now struck through, then what they say. '' for none. */
  function listHTML(c) {
    const all = lines(c);
    return all.length ? `<ul class="sgc">${all.map(l => `<li><span>${esc(l.label)}</span> <span>${l.from == null ? '' : `<s>${esc(l.from)}</s> `}<b>${esc(l.to)}</b></span></li>`).join('')}</ul>` : '';
  }

  /** Whether there is anything to fill in, or a cancellation to confirm. */
  const says = (c) => !!c && (c.what === 'cancelled' || KEYS.some(k => (c.to || {})[k] !== undefined));

  const api = { KEYS, lines, against, listHTML, says, clock, day };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AgoraSuggested = api;
})(typeof window !== 'undefined' ? window : null);
