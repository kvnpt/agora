// A stand-in for the Claude Messages API, for driving the poster reader under
// `wrangler dev` without a key or a bill: it answers POST /v1/messages with a
// canned Haiku stream, slowly, so the editor's fields can be watched filling
// in. docs/browser-checks.md has the recipe.
//
//   node scripts/mock-anthropic.mjs [port]          # default 8788
//   wrangler dev ... --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788
//
//   POST /__mode   {"mode":"one"|"three"|"elsewhere"|"not_an_event"|"busy"
//                   |"times_rookwood"|"times_doonside"|"programme_rookwood"
//                   |"recurring_croydonpark"|"festival_mixed"|"weekday_dandenong"
//                   |"programme_gladesville"|"feast_at_burwood"|"mums_group"
//                   |"mums_group_december"|"programme_called_off"|"forward_smmh"
//                   |"postponed_retreat"|"notice_break"|"break_mens_sjb"|"break_mayshill"|"cancel_smmp"
//                   |"nativity_smmh"|"christmas_croydonpark"|"feast_ignatius","delay":60}
//                  elsewhere: St Elias, Wollongong's poster, read as if dropped at another parish
//                  times_*: the board out the front of St Athanasios, Rookwood and of
//                    Sts Peter & Paul, Doonside — weekly services, as the reader reads
//                    a list of service times with no date on it
//                  programme_rookwood: St Athanasios's October 2026 programme, in
//                    Greek, read in English — its Saturdays and Sundays with their saints
//                  recurring_croydonpark: St John the Baptist, Croydon Park's flyer for
//                    its choir practice, 7pm every Tuesday — a rule, not an event
//                  festival_mixed: a poster with both categories — a parish festival over
//                    a weekend (one event, three days) and a Paraklesis every Friday in
//                    November (a regular service, for a period)
//                  feasts_november: five services and a lunch, each with its saint —
//                    for the collapsed cards: one with no time, one whose weekday
//                    disagrees with its date, two that say no language
//                  weekday_dandenong: St Paul, Dandenong's "Sunday" poster as it was read
//                    on 31 Oct 2026 — Matins and the Liturgy as events on the coming
//                    Sunday, Sunday School and Fellowship as weekly services: for
//                    the cards' "Weekly"
//                  programme_gladesville: St Andrew, Gladesville's "November 2026"
//                    programme as it was read on 3 Nov 2026: "Sunday 1" put in 2027
//                    (sameYear puts it back; the 1st has passed, so its card starts
//                    marked for discard), and the rest of the month
//                  feast_at_burwood: St Andrew, Gladesville's November services around
//                    St Nectarios, Burwood's feast — its own Sunday Liturgy, the eve's
//                    Vespers at Burwood (not on file there: added there) and the feast
//                    at Burwood (on file there: joined), each with Gladesville taking part
//                  mums_group: St Emilia's Mums Group's poster at St Nicholas, Punchbowl
//                    (5 Nov 2026) — the group, now on the first Friday of each month at
//                    the youth centre, for the timetable, and its 6 November coaster
//                    workshop: a date of that group, linked to it before it is added
//                  mums_group_december: next month's, the group on file — its 4 December
//                    meeting goes onto the rule
//                  nativity_smmh: St Mary's, Mays Hill's Nativity talks (11 Dec 2026) — three
//                    dates, each after a 6pm service: for a draft started from a
//                    suggestion, which holds the first date, read again with Read
//                  christmas_croydonpark: St John the Baptist, Croydon Park's Christmas
//                    poster (18 Dec 2026) as it was read: two dated services, called a sign,
//                    with a note about the Arabic and the year: read now, two events, no note
//                  feast_ignatius: a feast weekend, four events over two days, the Sunday
//                    Liturgy the one on file at St George, Redfern: the shut cards' days
//                  forward_smmh: St Mary's, Mays Hill's WhatsApp post (19 Nov 2026) — four
//                    posters forwarded at once, told apart: a draft for each, each with
//                    its own picture and its part of the caption (send four pictures at
//                    one --at, the caption on the first)
//                  programme_called_off: a December programme at Sts Peter & Paul,
//                    Doonside — a Sunday's saint, and two dates called off, which
//                    nothing publishes until each is confirmed on its card
//                  postponed_retreat: St George Cathedral, Redfern's Family Day Retreat,
//                    "postponed" (a WhatsApp forward, 3 Dec 2026): the poster names only
//                    the monastery it is held at, never the parish, and calls the day off
//                    with no time — St George's retreat on file there is what it is
//                  notice_break: Sts Peter & Paul, Doonside's WhatsApp notice (3 Dec 2026),
//                    words only: the final small compline, then "a hiatus from the 7th of
//                    December" and "back February 2027" — a break in the nightly compline
//                    (add its seven rules first: docs/browser-checks.md)
//                  break_mens_sjb: SJB's men's group off "from this Tuesday" to its
//                    restart on 23 Feb, with the two notes that only explained the days
//                  break_mayshill: "Bible Studies on break for the rest of the year at
//                    Saint Marys Mays Hill" (16 Dec 2026), words only, read as it was:
//                    the parish printed with no apostrophe, so an owner's forward finds
//                    St. Mary's, Mays Hill only if "Marys" is "Mary's"
//                  cancel_smmp: "SMMP Bible studies cancelled today" (15 Dec 2026), words
//                    only, read as it was: the initials not expanded, so no parish — the
//                    Worker finds St. Mary's, Mount Pritchard by them
//                  unplaced_doonside: Sts Peter & Paul, Doonside's December, on a poster
//                    that never names the parish (a WhatsApp forward that stays at no
//                    parish): a Sunday's saint, carols after the Liturgy, a Sunday
//                    at St Nicholas, Punchbowl's church, and a Sunday called off —
//                    nothing is matched until the parish is chosen by hand
//                  (each written from the photo by hand: what a good read of it says,
//                  except weekday_dandenong and programme_gladesville, the reads that went wrong)
//                  A forward's sort (poster-read.mjs sortPosters) is answered from the
//                  mode's `posters`, or one poster of every picture; a read of one of
//                  them ("announcement n of the k") with its own events (`poster: n`).
//   POST /__mode   {"cut": 3}  each read stops out of room (max_tokens) after 3 events,
//                  part-way into the next; reading on ("goes on from one that stopped")
//                  answers the ones after, the last one before them said again, as a
//                  model does. {"cut": 0} reads whole again.
//   POST /__mode   {"think": 40000}  each read thinks that long before its first
//                  word, as Haiku 5.5 did over Cabramatta's two-page timetable
//                  (1 Dec 2026): longer than a WhatsApp read's half-minute, so
//                  only a queued one (lib/read-queue.mjs) gets an answer.
//                  {"think": 0} answers at once again.
//   POST /__mode   {"change": {"changes": [{"field": "start_time", "to": "10:00"}]}}
//                  what it answers a change suggested from an event's card
//                  (worker/lib/suggestion-read.mjs): `what` (change | cancelled |
//                  other), `applies_to` (this_date | every_date), `changes`,
//                  `cancel_note` and `left`, each as it is when not given.
//   GET  /__calls  what the Worker sent: model, top-level keys, headers, image, pdfs
//
// Dev tooling only — nothing deployed imports it.
import http from 'node:http';

const port = Number(process.argv[2] || 8788);
let mode = 'one', delay = 60, cut = 0, given = 0, think = 0;
// What it answers a suggestion made from an event's card (worker/lib/suggestion-read.mjs), set by __mode's `change`.
let change = { what: 'change', applies_to: 'this_date', changes: [{ field: 'start_time', to: '10:00' }], cancel_note: '', left: '' };
const calls = [];

/** St Emilia's Mums Group's poster, a month's meeting of it (St Nicholas, Punchbowl, 5 Nov 2026). */
function mumsGroup(topic, date, words) {
  const venue = 'Antiochian Youth Centre, 8 Henry St, Punchbowl NSW 2234';
  return {
    kind: 'poster', other_parish: null, notes: [],
    services: [{ title: 'St Emilia’s Mums Group', every: 'first Friday of each month', day: 'Friday', start_time: '10:00',
      end_time: '', weeks: ['first'], languages: [], event_type: 'social', venue,
      description: 'A mums group, meeting on the first Friday of each month.', starts: '', until: '', notes: [] }],
    events: [{ title: 'St Emilia’s Mums Group', feast: topic, date, weekday_printed: 'Friday', year_printed: true, after: '',
      start_time: '10:00', end_time: null, end_date: '', event_type: 'social', languages: [], venue,
      description: words, notes: [] }],
  };
}

const DOCS = {
  one: {
    kind: 'poster',
    other_parish: null,
    events: [{
      title: 'Youth Night: Faith and Film', date: '2026-11-14', weekday_printed: 'Saturday', year_printed: false,
      start_time: '19:00', end_time: '21:30', event_type: 'youth', languages: ['English'], venue: 'Church hall',
      description: 'A film and a short talk for young adults, followed by supper. Bring a plate to share.',
      notes: [{ field: 'start_time', text: 'Doors 6:30, film 7:00; used 7:00.' }],
    }],
    notes: [],
  },
  three: {
    kind: 'poster',
    other_parish: null,
    events: [
      { title: 'Lenten Talk: The Ladder of Divine Ascent', date: '2026-11-18', weekday_printed: 'Wednesday', year_printed: false,
        start_time: '19:30', end_time: '20:30', event_type: 'talk', languages: [], venue: null,
        description: 'Fr Nicholas on the first steps of the Ladder.', notes: [] },
      { title: 'Lenten Talk: Watchfulness', date: '2026-11-25', weekday_printed: 'Thursday', year_printed: false,
        start_time: '19:30', end_time: '20:30', event_type: 'talk', languages: [], venue: null,
        description: null, notes: [] },
      { title: 'Feast of St Nicholas', date: '2026-12-06', weekday_printed: 'Sunday', year_printed: false,
        start_time: '09:00', end_time: null, event_type: 'feast', languages: ['Greek', 'English'], venue: null,
        description: 'Divine Liturgy followed by a parish lunch.', notes: [] },
    ],
    notes: [],
  },
  // Dropped at a parish other than St Elias: the reader says whose it is, and
  // gives St Elias's address as the venue — somewhere else, from there.
  elsewhere: {
    kind: 'poster',
    other_parish: { name: 'St Elias Antiochian Orthodox Church', place: 'Wollongong' },
    events: [{
      title: 'Youth Movie Night', date: '2026-11-13', weekday_printed: 'Friday', year_printed: false,
      start_time: '19:00', end_time: '21:30', event_type: 'youth', languages: [], venue: '86 Kenny St, Wollongong NSW',
      description: 'A movie and pizza for the youth of the parish. Bring a friend.', notes: [],
    }],
    notes: [],
  },
  not_an_event: { kind: 'not_an_event', other_parish: null, events: [], notes: ['The image is a photo of the church with no event on it.'] },

  // The board out the front of St Athanasios, Rookwood: Greek, with the
  // church's name in English. Two weekly services, and no date anywhere.
  times_rookwood: {
    kind: 'poster', written_in: 'Greek', other_parish: null, events: [], notes: [],
    services: [
      { title: 'Orthros and Divine Liturgy', day: 'Saturday', start_time: '08:00', end_time: '10:00', weeks: [],
        languages: [], event_type: 'liturgy', every: "on the parish's timetable", notes: [] },
      { title: 'Orthros and Divine Liturgy', day: 'Sunday', start_time: '08:00', end_time: '11:00', weeks: [],
        languages: [], event_type: 'liturgy', every: "on the parish's timetable", notes: [] },
    ],
  },
  // Sts Peter & Paul, Doonside's board, from a photo somebody sent on WhatsApp.
  times_doonside: {
    kind: 'poster', written_in: 'English', other_parish: null, events: [], notes: [],
    services: [
      { title: 'Divine Liturgy', day: 'Sunday', start_time: '10:00', end_time: '', weeks: [],
        languages: ['Arabic', 'English'], event_type: 'liturgy', every: "on the parish's timetable", notes: [] },
      { title: 'Divine Liturgy', day: 'Sunday', start_time: '18:00', end_time: '', weeks: ['second', 'fourth'],
        languages: ['English'], event_type: 'liturgy', every: '2nd and 4th Sundays', notes: [] },
    ],
  },
  // "Church Choir Practice (Arabic & English), led by Simon Yazbek, 7:00 pm
  // every Tuesday" — held every week and dated nowhere.
  recurring_croydonpark: {
    kind: 'poster', written_in: 'English', other_parish: null, events: [], notes: [],
    services: [
      { title: 'Church Choir Practice', day: 'Tuesday', start_time: '19:00', end_time: '', weeks: [],
        languages: ['Arabic', 'English'], event_type: 'other',
        description: 'Led by Simon Yazbek. No prior experience or beautiful voice needed; all are welcome. For more information, contact Essa on 0426 700 720.',
        starts: '', notes: [] },
    ],
    details: { address: '', phone: '', email: '', website: '' },
  },
  festival_mixed: {
    kind: 'poster', written_in: 'English', other_parish: null, notes: [],
    events: [{
      title: 'Parish Festival', feast: '', date: '2026-11-13', weekday_printed: 'Friday', year_printed: true,
      start_time: '18:00', end_time: '16:00', end_date: '2026-11-15', event_type: 'social',
      languages: [], venue: null, description: 'Food, music and dancing over the weekend. All are welcome.', notes: [],
    }],
    services: [{
      title: 'Paraklesis', day: 'Friday', start_time: '19:00', end_time: '', weeks: [], languages: [],
      event_type: 'prayer', description: 'Every Friday in November.', starts: '2026-11-06', until: '2026-11-27', notes: [],
    }],
    details: { address: '', phone: '', email: '', website: '' },
  },
  // A Greek parish's November feasts, each service with its commemoration:
  // what the collapsed cards are for (event-editor.js refreshPeek).
  feasts_november: {
    kind: 'poster', written_in: 'Greek', other_parish: null, notes: [], services: [],
    details: { address: '', phone: '', email: '', website: '' },
    events: [
      { title: 'Great Vespers', feast: 'Synaxis of the Archangels', date: '2026-11-07', weekday_printed: 'Saturday', year_printed: false,
        start_time: '19:00', end_time: '20:00', end_date: '', event_type: 'prayer', languages: ['Greek'], venue: null, description: null, notes: [] },
      { title: 'Matins and Divine Liturgy', feast: 'Synaxis of the Archangels Michael and Gabriel', date: '2026-11-08', weekday_printed: 'Sunday', year_printed: false,
        start_time: '07:30', end_time: '10:30', end_date: '', event_type: 'liturgy', languages: ['Greek', 'English'], venue: null, description: null, notes: [] },
      { title: 'Divine Liturgy', feast: 'Nektarios the Wonderworker', date: '2026-11-09', weekday_printed: 'Tuesday', year_printed: false,
        start_time: null, end_time: null, end_date: '', event_type: 'liturgy', languages: ['Greek'], venue: null, description: null,
        notes: [{ field: 'start_time', text: 'The time is cut off at the edge of the poster.' }] },
      { title: 'Paraklesis to the Theotokos', feast: '', date: '2026-11-13', weekday_printed: 'Friday', year_printed: false,
        start_time: '19:00', end_time: null, end_date: '', event_type: 'prayer', languages: [], venue: null, description: null, notes: [] },
      { title: 'Divine Liturgy', feast: 'John Chrysostom', date: '2026-11-13', weekday_printed: 'Friday', year_printed: false,
        start_time: '07:30', end_time: '09:30', end_date: '', event_type: 'liturgy', languages: [], venue: null, description: null, notes: [] },
      { title: 'Parish lunch', feast: '', date: '2026-11-08', weekday_printed: 'Sunday', year_printed: false,
        start_time: '12:00', end_time: '14:00', end_date: '', event_type: 'social', languages: [], venue: 'The church hall', description: 'After the Liturgy. Bring a plate to share.', notes: [] },
    ],
  },
  // A weekday heading and nothing else to date it: "Sunday — Matins | 9:00am,
  // Divine Liturgy (Bilingual: English & Arabic) | 10:15am, Sunday School |
  // 11:30am, Fellowship | 12:00pm". Half of it came back as events.
  programme_gladesville: {
    kind: 'poster', written_in: 'English', other_parish: null, notes: [], services: [],
    details: { address: '', phone: '', email: '', website: '' },
    events: [
      { title: 'Matins and Liturgy', feast: 'Fifth Sunday of Luke (Holy Physicians Kosmas and Damian)', date: '2027-11-01', weekday_printed: 'Sunday', year_printed: true,
        start_time: '07:30', end_time: '10:30', end_date: '', event_type: 'liturgy', languages: [], venue: null, description: null, notes: [] },
      { title: 'Sausage Sizzle BBQ & Cold Drinks', feast: '', date: '2026-11-08', weekday_printed: 'Sunday', year_printed: true,
        start_time: '10:30', end_time: null, end_date: '', event_type: 'social', languages: [], venue: null,
        description: 'After the Liturgy. All proceeds support the church.', notes: [{ field: 'start_time', text: 'After the Liturgy, which ends at 10:30am.' }] },
      { title: 'Matins and Liturgy', feast: 'Saint John Chrysostom', date: '2026-11-13', weekday_printed: 'Friday', year_printed: true,
        start_time: '07:30', end_time: '09:30', end_date: '', event_type: 'liturgy', languages: [], venue: null, description: null, notes: [] },
      { title: 'Matins and Liturgy', feast: 'Entry into the Temple of the Most Holy Virgin Mary', date: '2026-11-21', weekday_printed: 'Saturday', year_printed: true,
        start_time: '07:30', end_time: '09:30', end_date: '', event_type: 'liturgy', languages: [], venue: null, description: null, notes: [] },
      { title: 'Cake Stall', feast: '', date: '2026-11-29', weekday_printed: 'Sunday', year_printed: true,
        start_time: '19:30', end_time: null, end_date: '', event_type: 'social', languages: [], venue: null,
        description: 'After Vespers. All proceeds support the church.', notes: [{ field: 'start_time', text: 'After Vespers, which ends at 7:30pm.' }] },
    ],
  },
  feast_at_burwood: {
    kind: 'poster', written_in: 'English', other_parish: null, notes: [], services: [],
    details: { address: '', phone: '', email: '', website: '' },
    events: [
      { title: 'Matins and Liturgy', feast: 'Seventh Sunday of Luke', date: '2026-11-08', weekday_printed: 'Sunday', year_printed: true,
        start_time: '07:30', end_time: '10:30', end_date: '', event_type: 'liturgy', languages: [], venue: null, description: null, notes: [] },
      { title: 'Great Hierarchical Vespers', feast: 'Eve of St Nectarios', date: '2026-11-08', weekday_printed: 'Sunday', year_printed: true,
        start_time: '19:00', end_time: '21:00', end_date: '', event_type: 'prayer', languages: [], venue: 'St Nectarios Church, Burwood',
        description: null, notes: [] },
      { title: 'Feast of St Nectarios', feast: '', date: '2026-11-09', weekday_printed: 'Monday', year_printed: true,
        start_time: '07:00', end_time: '10:30', end_date: '', event_type: 'feast', languages: [], venue: 'St Nectarios Church, Burwood',
        description: 'St Andrew’s is closed this day so its parishioners can attend.', notes: [] },
    ],
  },
  weekday_dandenong: {
    kind: 'poster', other_parish: null, notes: [],
    events: [
      { title: 'Matins', date: '2026-11-01', weekday_printed: 'Sunday', year_printed: false,
        start_time: '09:00', end_time: null, end_date: '', event_type: 'prayer', languages: [], venue: null, description: null, notes: [] },
      { title: 'Divine Liturgy', date: '2026-11-01', weekday_printed: 'Sunday', year_printed: false,
        start_time: '10:15', end_time: null, end_date: '', event_type: 'liturgy', languages: ['English', 'Arabic'], venue: null,
        description: 'Bilingual: English & Arabic.', notes: [] },
    ],
    services: [
      { title: 'Sunday School', every: 'Sundays', day: 'Sunday', start_time: '11:30', end_time: '', weeks: [], languages: [],
        event_type: 'other', description: null, starts: '', until: '', notes: [] },
      { title: 'Fellowship', every: 'Sundays', day: 'Sunday', start_time: '12:00', end_time: '', weeks: [], languages: [],
        event_type: 'social', description: null, starts: '', until: '', notes: [] },
    ],
  },
  // ΠΡΟΓΡΑΜΜΑ ΜΗΝΟΣ ΟΚΤΩΒΡΙΟΥ: every Saturday and Sunday of October 2026,
  // Orthros and Divine Liturgy, with the day's saint.
  programme_rookwood: {
    kind: 'poster', written_in: 'Greek', other_parish: null, notes: [], services: [],
    details: { address: 'Cnr Weekes & Carpenter Ave, Rookwood NSW 2141', phone: '(02) 9643 2850',
      email: 'stathanasiosrookwood@gmail.com', website: '' },
    events: [
      ['2026-10-03', 'Saturday', 'Dionysios the Areopagite'],
      ['2026-10-04', 'Sunday', 'Hierotheos, Bishop of Athens'],
      ['2026-10-10', 'Saturday', 'Eulampios the Martyr'],
      ['2026-10-11', 'Sunday', 'Sunday of the Holy Fathers'],
      ['2026-10-17', 'Saturday', 'Translation of the Relics of St Lazarus'],
      ['2026-10-18', 'Sunday', 'Luke the Evangelist'],
      ['2026-10-24', 'Saturday', 'Arethas the Great Martyr'],
      ['2026-10-25', 'Sunday', 'Sixth Sunday of Luke'],
      ['2026-10-31', 'Saturday', 'Stachys the Apostle'],
    ].map(([date, day, feast]) => ({
      title: 'Orthros and Divine Liturgy', feast, date, weekday_printed: day, year_printed: true,
      start_time: '08:00', end_time: day === 'Saturday' ? '10:00' : '11:00', event_type: 'liturgy',
      languages: [], venue: null, description: null, notes: [],
    })),
  },
  // Sts Peter & Paul, Doonside (a seed parish): a December programme that
  // gives one Sunday's saint and calls two dates off, one with no time
  // printed — the timetable has it — and one with its reason.
  programme_called_off: {
    kind: 'poster', other_parish: null, notes: [],
    events: [
      { title: 'Sunday Divine Liturgy', feast: 'Nicholas the Wonderworker', date: '2026-12-06', weekday_printed: 'Sunday',
        year_printed: true, start_time: '10:00', end_time: null, event_type: 'liturgy',
        languages: [], venue: null, description: null, notes: [] },
      { title: 'English Divine Liturgy', date: '2026-12-13', weekday_printed: 'Sunday', year_printed: true,
        cancelled: true, start_time: null, end_time: null, event_type: 'liturgy',
        languages: [], venue: null, description: 'No evening Liturgy: carols at the cathedral instead.', notes: [] },
      { title: 'Sunday Divine Liturgy', date: '2026-12-27', weekday_printed: 'Sunday', year_printed: true,
        cancelled: true, start_time: '10:00', end_time: null, event_type: 'liturgy',
        languages: [], venue: null, description: null, notes: [] },
    ],
  },
  postponed_retreat: {
    kind: 'poster', other_parish: null,
    notes: ['The WhatsApp message says the retreat will be rescheduled to a date in the new year, which the image does not give.'],
    events: [
      { title: 'Family Day Retreat', feast: 'Nativity themed', date: '2026-12-05', weekday_printed: 'Saturday',
        year_printed: false, cancelled: true, after: '', start_time: null, end_time: null, event_type: 'social',
        languages: [], venue: 'St Michael’s Monastery, Antiochian Village, Goulburn',
        description: 'Activities for the whole family. Donation on the day: kids $20, adults $35. Registration is essential via the link in the bio. Postponed; a new date will be announced.',
        notes: [] },
    ],
  },
  // Sts Peter & Paul, Doonside's notice (forwarded on WhatsApp, 3 Dec 2026),
  // words only: as a good read of it says — the break, from the day printed,
  // with what is back when and which was the last one held in its notes.
  notice_break: {
    kind: 'poster', other_parish: null, notes: [],
    events: [
      { title: 'Small Compline - Online', date: '2026-12-07', date_printed: true, weekday_printed: null, year_printed: false,
        cancelled: true, after: '', start_time: '20:00', end_time: null, end_date: '2027-01-31', event_type: 'prayer',
        languages: [], venue: null, description: 'A break over summer; back in February, in time for youth month.',
        notes: [
          { field: 'end_date', text: 'Printed only as “back February 2027”, so read as off through 31 January.' },
          { field: 'date', text: 'The message calls “tomorrow” the final small compline, before the 7th.' },
        ] },
    ],
  },
  // St John the Baptist, Croydon Park's men's group taking a break "from
  // this Tuesday", restarting Tuesday 23 February (27 Dec 2026), as the reader
  // gave it back: two notes that only say how it worked the days out.
  break_mens_sjb: {
    kind: 'poster', written_in: 'English', other_parish: null, notes: [], services: [],
    events: [
      { title: "Men's Group - St. Joseph the Betrothed", date: '2026-12-29', date_printed: false, weekday_printed: 'Tuesday',
        cancelled: true, after: '', start_time: '19:00', end_time: null, end_date: '2027-02-22', event_type: 'other',
        languages: [], venue: null, description: 'A holiday break. The group restarts on Tuesday 23 February 2027 at 7.00pm.',
        notes: [
          { field: 'date', text: "Printed only as 'this Tuesday'; taken as Tuesday 29 December 2026, the coming Tuesday." },
          { field: 'end_date', text: "The message gives the restart date as Tuesday 23 February, so the last day off is Monday 22 February 2027's Tuesday before it, 22 February 2027." },
        ] },
    ],
  },
  // St Mary's, Mays Hill's Bible study break (forwarded on WhatsApp, 16 Dec
  // 2026), words only, as the reader gave it back: the parish as printed.
  break_mayshill: {
    kind: 'poster', other_parish: { name: 'Saint Marys', place: 'Mays Hill' }, notes: [],
    events: [
      { title: 'Bible Studies', date: '2026-12-16', date_printed: false, weekday_printed: null, year_printed: false,
        cancelled: true, after: '', start_time: null, end_time: null, end_date: '2026-12-31', event_type: 'talk',
        languages: [], venue: null, description: 'On break for the rest of the year, over the Christmas break.',
        notes: [
          { field: 'date', text: 'No day or year is printed. Date taken as today, the first day off.' },
          { field: 'end_date', text: 'The message says “the rest of the year”, taken as 31 December 2026.' },
        ] },
    ],
  },
  // St Mary's, Mount Pritchard's Bible study called off (WhatsApp, 15 Dec
  // 2026), words only, as the reader gave it back: SMMP not expanded.
  cancel_smmp: {
    kind: 'poster', other_parish: null,
    notes: ['The message is from SMMP, an abbreviation that is not expanded, so the parish is not identified.'],
    events: [
      { title: 'Bible Study', date: '2026-12-15', date_printed: false, weekday_printed: null, year_printed: false,
        cancelled: true, after: '', start_time: null, end_time: null, event_type: 'talk',
        languages: [], venue: null, description: 'Bible studies cancelled today.',
        notes: [{ field: 'date', text: '“Today” is the day the message was sent.' }] },
    ],
  },
  unplaced_doonside: {
    kind: 'poster', other_parish: null, notes: [],
    events: [
      { title: 'Divine Liturgy', feast: 'Nicholas the Wonderworker', date: '2026-12-06', weekday_printed: 'Sunday',
        year_printed: true, after: '', start_time: '10:00', end_time: null, event_type: 'liturgy',
        languages: [], venue: null, description: null, notes: [] },
      { title: 'Hierarchical Divine Liturgy', feast: 'Spyridon the Wonderworker', date: '2026-12-13', weekday_printed: 'Sunday',
        year_printed: true, after: '', start_time: '09:30', end_time: '12:00', event_type: 'liturgy',
        languages: [], venue: 'St Nicholas Church, Punchbowl', description: 'With Metropolitan Basilios. One Liturgy for both parishes.', notes: [] },
      { title: 'Christmas Carols', date: '2026-12-20', weekday_printed: 'Sunday', year_printed: true,
        after: 'the Liturgy', start_time: null, end_time: null, event_type: 'social',
        languages: [], venue: null, description: 'Carols in the hall after the Liturgy, with supper.', notes: [] },
      { title: 'Divine Liturgy', date: '2026-12-27', weekday_printed: 'Sunday', year_printed: true,
        cancelled: true, start_time: null, end_time: null, event_type: 'liturgy',
        languages: [], venue: null, description: 'No Liturgy: the priest is away.', notes: [] },
    ],
  },
  // St Mary's, Mays Hill's Nativity talks (a WhatsApp suggestion, 11 Dec
  // 2026): three dates, each after a service on file — read again on the
  // draft Start a draft made, which held the first date only.
  nativity_smmh: {
    kind: 'several_events', other_parish: null, notes: [],
    events: [
      ['2026-11-28', 'Saturday', 'Great Vespers'], ['2026-12-13', 'Sunday', 'Divine Liturgy'], ['2026-12-20', 'Sunday', 'Divine Liturgy'],
    ].map(([date, day, after], i) => ({
      title: 'A Series on the Feast of The Nativity', feast: null, date, weekday_printed: day, year_printed: false,
      after: `6pm ${after}`, start_time: null, end_time: null, event_type: 'talk', languages: [], venue: null,
      description: `The ${['first', 'second', 'third'][i]} of three talks on the Feast of the Nativity, following the 6pm ${after}.`,
      notes: [] })),
  },
  // St John the Baptist, Croydon Park's Christmas poster (a WhatsApp forward,
  // 18 Dec 2026), English over Arabic, as it was read: two dated services,
  // but called a sign, with the church's address as its details and a note
  // that the Arabic is a translation and the year is not printed. Read now,
  // it is a poster of two events and nothing else is said.
  christmas_croydonpark: {
    kind: 'timetable', written_in: 'English', other_parish: null, services: [],
    details: { address: '12/14 Balmoral Ave, Croydon Park, NSW 2133', phone: '', email: '', website: '' },
    notes: ['The Arabic text on the image is a translation of the English, and the year is not printed.'],
    events: [
      { title: 'Matins and Divine Liturgy', feast: '', date_printed: true, date: '2026-12-24', weekday_printed: 'Thursday', year_printed: false,
        cancelled: false, after: '', start_time: '19:00', end_time: null, end_date: '', event_type: 'liturgy', languages: [], venue: null,
        description: null, notes: [{ field: 'date', text: 'The year is not printed; read as 2026.' }] },
      { title: 'Divine Liturgy', feast: '', date_printed: true, date: '2026-12-25', weekday_printed: 'Friday', year_printed: false,
        cancelled: false, after: '', start_time: '10:00', end_time: null, end_date: '', event_type: 'liturgy', languages: [], venue: null,
        description: null, notes: [] },
    ],
  },
  // A feast weekend's programme (17 Dec 2026, as Kevin forwarded one for
  // Melbourne): activities and Vespers on the Saturday, Matins and the
  // Liturgy on the Sunday, the Liturgy the one on file at St George,
  // Redfern (Sundays 10am). For the shut cards: day headers, one time per slot.
  feast_ignatius: {
    kind: 'poster', written_in: 'English', other_parish: null, services: [], notes: [],
    events: [
      { title: 'Feast Day Activities', feast: '', date_printed: true, date: '2026-12-19', weekday_printed: 'Saturday',
        cancelled: false, after: '', start_time: '15:00', end_time: null, end_date: '', event_type: 'social', languages: [], venue: null,
        description: 'Activities for the children and families of the parish.', notes: [] },
      { title: 'Vespers Service', feast: 'Ignatius of Antioch', date_printed: true, date: '2026-12-19', weekday_printed: 'Saturday',
        cancelled: false, after: '', start_time: '18:00', end_time: null, end_date: '', event_type: 'prayer', languages: [], venue: null,
        description: null, notes: [] },
      { title: 'Matins', feast: 'Ignatius of Antioch', date_printed: true, date: '2026-12-20', weekday_printed: 'Sunday',
        cancelled: false, after: '', start_time: '09:00', end_time: null, end_date: '', event_type: 'prayer', languages: [], venue: null,
        description: null, notes: [] },
      { title: 'Divine Liturgy', feast: 'Ignatius of Antioch', date_printed: true, date: '2026-12-20', weekday_printed: 'Sunday',
        cancelled: false, after: '', start_time: '10:00', end_time: null, end_date: '', event_type: 'liturgy', languages: [], venue: null,
        description: null, notes: [] },
    ],
  },
  forward_smmh: {
    kind: 'poster', other_parish: null,
    posters: [
      { pictures: [1], words: [2], parish: 'St Mary’s', place: 'Mays Hill' },
      { pictures: [2], words: [3], parish: 'St Mary’s', place: 'Mays Hill' },
      { pictures: [3], words: [4], parish: 'St Mary’s', place: 'Mays Hill' },
      { pictures: [4], words: [], parish: 'St Mary’s', place: 'Mays Hill' },
    ],
    events: [
      { poster: 1, title: 'St Basil’s Men’s Group', date: '2026-11-19', weekday_printed: 'Thursday', year_printed: false,
        after: '', start_time: '18:30', end_time: null, event_type: 'social', languages: [], venue: null,
        description: 'A brotherhood of Orthodox men, aged 25 to 65. Dinner and fellowship.', notes: [] },
      { poster: 2, title: 'Seafood Night', date: '2026-11-29', weekday_printed: 'Sunday', year_printed: false,
        after: 'Evening Liturgy', start_time: null, end_time: null, event_type: 'social', languages: [], venue: null,
        description: 'After the evening Liturgy. $15 a plate: fish and chips or prawn stir fry.', notes: [] },
      { poster: 3, title: 'Fruit Picking Trip', date: '2027-01-16', weekday_printed: 'Saturday', year_printed: false,
        after: '', start_time: '08:00', end_time: null, event_type: 'social', languages: [], venue: null,
        description: '$80 per person, including entry, bus and breakfast. Contact Eva on 0414 871 292.', notes: [] },
      { poster: 4, title: 'Lunch Cruise on Sydney Harbour', date: '2027-02-06', weekday_printed: 'Saturday', year_printed: true,
        after: '', start_time: '12:00', end_time: '16:00', event_type: 'social', languages: [],
        venue: 'Huntleys Point Wharf, Huntleys Point Road, Huntleys Point',
        description: 'Bus from St Mary’s at 10:30am, or meet at the wharf at 11:30am. $160 with transport, $150 without.', notes: [] },
    ],
  },
  mums_group: mumsGroup('Coaster-making Workshop', '2026-11-06',
    'Coaster-making workshop: create your very own coaster.'),
  mums_group_december: mumsGroup('Christmas Ornaments', '2026-12-04',
    'Make a Christmas ornament for the tree.'),
};

// Every answer in the schema's full shape (worker/lib/poster-read.mjs), as
// structured output always gives it.
for (const d of Object.values(DOCS)) {
  d.written_in ??= 'English';
  d.services ??= [];
  d.details ??= { address: '', phone: '', email: '', website: '' };
  for (const e of d.events) { e.feast ??= ''; e.cancelled ??= false; }
}

/**
 * What this request is answered with: a forward's sort, one of its posters,
 * the whole of the mode's read — or, with `cut`, as much of it as one read
 * gets through, stopped out of room.
 */
function answer(parsed, context) {
  const doc = DOCS[mode];
  const schema = parsed.output_config && parsed.output_config.format && parsed.output_config.format.schema;
  if (schema && schema.properties && schema.properties.posters && !schema.properties.events) {
    const pictures = parsed.messages[0].content.filter(c => c.type === 'image' || c.type === 'document').length;
    const posters = doc.posters || [{ pictures: Array.from({ length: pictures }, (_, i) => i + 1), words: [], parish: '', place: '' }];
    return { text: JSON.stringify({ posters }), stop: 'end_turn' };
  }
  const { posters, ...read } = doc;
  const part = /announcement (\d+) of the (\d+) forwarded together/.exec(context || '');
  let events = read.events.filter(e => !part || e.poster === Number(part[1])).map(({ poster, ...e }) => e);
  if (!cut) return { text: JSON.stringify({ ...read, events }), stop: 'end_turn' };
  // Reading on: the ones after what was given, the last of those said again.
  if (/goes on from one that stopped part-way/.test(context || '')) events = events.slice(Math.max(0, given - 1));
  else given = 0;
  if (events.length <= cut + (given ? 1 : 0)) {
    given = read.events.length;
    return { text: JSON.stringify({ ...read, events }), stop: 'end_turn' };
  }
  const shown = events.slice(0, cut + (given ? 1 : 0));
  given += cut;
  const whole = JSON.stringify({ kind: read.kind, other_parish: read.other_parish, events: [...shown, events[shown.length]] });
  // Part-way into the next event: its title, and no more.
  const into = whole.lastIndexOf('"title"');
  return { text: whole.slice(0, into + 20), stop: 'max_tokens' };
}

const frame = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  if (req.url === '/__mode') {
    const m = JSON.parse(body || '{}');
    if (m.mode) mode = m.mode;
    if (m.delay != null) delay = m.delay;
    if (m.cut != null) cut = m.cut;
    if (m.think != null) think = m.think;
    if (m.change) change = { what: 'change', applies_to: 'this_date', changes: [], cancel_note: '', left: '', ...m.change };
    res.end(JSON.stringify({ mode, delay, cut, think, calls: calls.length }));
    return;
  }
  if (req.url === '/__calls') { res.end(JSON.stringify(calls)); return; }
  if (req.method !== 'POST' || req.url !== '/v1/messages') { res.statusCode = 404; res.end(); return; }
  const parsed = JSON.parse(body);
  // Words alone (a WhatsApp message, routes/ingest.mjs) come with no image.
  const content = parsed.messages[0].content;
  const img = content.find(c => c.type === 'image');
  calls.push({ model: parsed.model, keys: Object.keys(parsed), headers: { key: req.headers['x-api-key'], version: req.headers['anthropic-version'] },
    image: img ? img.source.media_type : null, bytes: img ? img.source.data.length : 0,
    images: content.filter(c => c.type === 'image').length,
    // A PDF, read as itself (poster-read.mjs): a document block.
    pdfs: content.filter(c => c.type === 'document' && c.source && c.source.media_type === 'application/pdf').length,
    context: content[content.length - 1].text });
  if (mode === 'busy') {
    res.writeHead(529, { 'content-type': 'application/json' });
    res.end('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}');
    return;
  }
  // A suggested change is asked for whole, not streamed.
  if (parsed.output_config && parsed.output_config.format.schema.properties.applies_to) {
    await sleep(delay);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(change) }] }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const { text, stop } = answer(parsed, calls[calls.length - 1].context);
  res.write(frame('message_start', { message: { model: parsed.model, usage: { input_tokens: 1700 } } }));
  // Thinking: a block whose words are left out, then nothing until it is done.
  // A read stopped meanwhile (its request aborted) is gone, and so is this.
  let gone = false;
  req.on('close', () => { gone = true; });
  res.on('close', () => { gone = true; });
  // A forward's sort is a small request, and thinks little.
  const sorting = !(parsed.output_config && parsed.output_config.format.schema.properties.events);
  const thinking = think && !sorting ? think : 0;
  if (thinking) {
    res.write(frame('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }));
    for (let t = 0; t < thinking && !gone; t += 250) await sleep(250);
    if (gone) return;
    res.write(frame('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'c2ln' } }));
    res.write(frame('content_block_stop', { index: 0 }));
  }
  const at = thinking ? 1 : 0;
  res.write(frame('content_block_start', { index: at, content_block: { type: 'text', text: '' } }));
  for (let i = 0; i < text.length && !gone; i += 9) {
    await sleep(delay);
    res.write(frame('content_block_delta', { index: at, delta: { type: 'text_delta', text: text.slice(i, i + 9) } }));
  }
  res.write(frame('content_block_stop', { index: at }));
  res.write(frame('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 380 } }));
  res.write(frame('message_stop', {}));
  res.end();
}).listen(port, '127.0.0.1', () => console.log(`mock anthropic on ${port}`));
