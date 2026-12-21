// The add-event editor: one component, two hosts.
//
// The app's parish-sheet + button and /admin's Events section both mount this,
// so the two ways of adding an event cannot drift apart — the old dialog lived
// only in app.js, and /admin had none.
//
// WHAT IT EDITS IS A DRAFT (worker/lib/drafts.mjs). Every card saves itself a
// moment after the typing stops, so closing the dialog loses nothing, and only
// Publish writes `events`. A draft is made by the first thing typed or by a
// dropped poster — never by opening the editor, so looking costs nothing.
//
// A POSTER IS READ INTO IT. Dropped, pasted or chosen, the image is shrunk here
// (a Worker has no image pipeline), stored once, and read by Claude; the read
// streams back as Server-Sent Events and the cards fill in as it is written —
// the title typing itself in, then the date, then the times. A poster with
// several events becomes several cards, each collapsed to its row as the feed
// will show it, so they can be checked at a glance — with what still needs a
// person (a missing time, a doubtful date, a service's languages) left open
// under it to answer there. Nothing a person has typed is ever overwritten: the
// read only fills empty fields, here and on the server.
//
// A PROGRAMME'S SUNDAYS ARE THE SUNDAYS ALREADY ON FILE. A month's programme
// gives each regular service with that day's saint; the Worker matches those
// to their occurrences when it reads them (`occurrence`), and such a card
// publishes onto that service — its commemoration and the poster — instead of
// beside it. The card says so where the combine would be, and can be unlinked.
//
// A SIGN IS READ INTO THE TIMETABLE. A photo of the board out the front gives
// weekly services and the parish's details, not events: they are shown beside
// what is on file (public/shared/signs.js) and added one by one through the
// routes a person adding them by hand uses, with the sign as their source.
//
// EVERY CARD CARRIES THE COMBINE the old dialog did — "also appears at" and
// "replaces" — because an event entered because it replaces the 9am liturgy
// should never exist for a round trip beside it (docs/editing.md). A target at
// a parish the person may not write turns that card's publish into an ask.
//
// Model output and everything a person typed reach the page through
// textContent or esc(), never as markup.
//
// Classic script: window.AgoraEventEditor, and module.exports for the pure
// helpers' tests. Needs AgoraEventTypes, AgoraEventChecks, AgoraSSE, AgoraSigns
// and (for the shrink) AgoraLogo loaded first.
(function (root) {
  // ── pure helpers (d1/event-editor.test.mjs) ───────────────────────────────

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const isTime = (v) => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v);

  /** '19:30' -> { text: '7:30', ampm: 'pm' } */
  function clock(t) {
    const h = +t.slice(0, 2), m = t.slice(3, 5);
    return { text: `${h % 12 || 12}:${m}`, ampm: h < 12 ? 'am' : 'pm' };
  }

  /** '19:00','21:30' -> '7:00–9:30 pm'; '11:00','13:00' -> '11:00 am–1:00 pm'. */
  function timeRange(start, end) {
    if (!isTime(start)) return '';
    const s = clock(start);
    if (!isTime(end)) return `${s.text} ${s.ampm}`;
    const e = clock(end);
    return s.ampm === e.ampm ? `${s.text}–${e.text} ${e.ampm}` : `${s.text} ${s.ampm}–${e.text} ${e.ampm}`;
  }

  /** '2026-11-14' -> 'Sat 14 Nov', with the year only when it is not this one. */
  function dateLabel(date, thisYear) {
    if (!isDate(date)) return '';
    const [y, m, d] = date.split('-').map(Number);
    const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${wd} ${d} ${MONTHS[m - 1]}${thisYear && y !== thisYear ? ` ${y}` : ''}`;
  }

  const kindLabel = (id) => {
    if (!id) return '';
    const T = root.AgoraEventTypes;
    return T ? T.eventTypeLabel(id) : id.charAt(0).toUpperCase() + id.slice(1);
  };

  /**
   * A card as one line, for scanning a poster's worth at a glance:
   * "Sat 14 Nov · 7:00–9:30 pm · Youth Night · Youth". A programme's cards
   * share one title — every Sunday is the Liturgy — so the day's saint is what
   * tells them apart, and stands where the kind would.
   */
  function summaryLine(f, { thisYear } = {}) {
    const feast = String(f.feast || '').trim();
    const last = f.end_date && f.end_date > f.date ? dateLabel(f.end_date, thisYear) : '';
    return [
      (dateLabel(f.date, thisYear) || 'No date') + (last ? ` – ${last}` : ''),
      timeRange(f.start_time, f.end_time) || 'No time',
      (f.title || '').trim() || 'Untitled',
      feast ? `✛ ${feast}` : kindLabel(f.event_type),
    ].filter(Boolean).join(' · ');
  }

  /**
   * A card in the parts of its row in the feed (next.js eventRow), for the
   * collapsed card that is drawn like one: the start time and the day under
   * it, the title, and the line under that. Empty where the card is.
   */
  function summaryParts(f, { thisYear } = {}) {
    const t = isTime(f.start_time) ? clock(f.start_time) : null;
    const last = f.end_date && f.end_date > f.date ? dateLabel(f.end_date, thisYear) : '';
    return {
      time: t ? t.text : '',
      ampm: t ? t.ampm : '',
      day: dateLabel(f.date, thisYear) ? dateLabel(f.date, thisYear) + (last ? ` – ${last}` : '') : '',
      title: String(f.title || '').trim(),
      feast: String(f.feast || '').trim(),
    };
  }

  /**
   * What a saved draft is, in a few words, for the lists that offer to
   * continue one: "Youth Night", "3 events", "9 dates of regular services" (a
   * programme), "A church sign · 2 weekly services" (whose one card is empty).
   */
  function draftTitle(d) {
    const cards = (d && d.cards) || [];
    const typed = cards.filter(c => String(c.title || '').trim() || c.date);
    const svcs = ((d && d.read_services) || []).length;
    if (svcs && !typed.length) return `A church sign · ${svcs} weekly service${svcs === 1 ? '' : 's'}`;
    if (cards.length > 1 && cards.every(c => c.occurrence)) return `${cards.length} dates of regular services`;
    if (cards.length > 1) return `${cards.length} events`;
    return (cards[0] && String(cards[0].title || '').trim()) || 'Untitled event';
  }

  const WEEK_WORDS = { every: 'Every', first: '1st', second: '2nd', third: '3rd', fourth: '4th', last: 'Last' };
  const DAY_PLURALS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

  /**
   * A weekly service — a rule on file, or one read off a sign — as one line:
   * "2nd & 4th Sundays · 6:00 pm · Divine Liturgy · English".
   */
  function serviceLine(s) {
    const weeks = root.AgoraSigns ? root.AgoraSigns.weeksLabel(s.week_of_month) : '';
    const day = DAY_PLURALS[s.day_of_week] || 'No day';
    let langs = s.languages;
    if (typeof langs === 'string') { try { langs = JSON.parse(langs); } catch { langs = null; } }
    return [
      weeks ? `${weeks} ${day}` : day,
      timeRange(s.start_time, s.end_time) || 'No time',
      (s.title || '').trim() || 'Untitled',
      Array.isArray(langs) && langs.length ? langs.join(', ') : '',
    ].filter(Boolean).join(' · ');
  }

  /** "1st Fridays, 10:00 am": when a weekly service is held, without its name. */
  function serviceWhen(s) {
    const weeks = root.AgoraSigns ? root.AgoraSigns.weeksLabel(s.week_of_month) : '';
    const day = DAY_PLURALS[s.day_of_week] || 'No day';
    const time = timeRange(s.start_time, s.end_time);
    return `${weeks ? `${weeks} ${day}` : day}${time ? `, ${time}` : ''}`;
  }

  /**
   * What a date's card changes on its service: what its row in the feed
   * shows highlighted, under the timetable's line it is linked to (Kevin,
   * 5 Nov 2026, marking up the words that box had). `base` is the rule on
   * file, or the service the same read proposes; `poster` the draft's, which
   * goes on the date. A field the card leaves empty changes nothing: the
   * date keeps the service's (drafts.mjs occurrenceBody).
   */
  function dateChanges(f, base, poster) {
    const t = (v) => String(v == null ? '' : v).trim();
    const b = base || {};
    const place = (x) => t(x.location_parish_id) || t(x.location_override)
      || (x.location_lat != null && x.location_lat !== '' ? `${x.location_lat},${x.location_lng}` : '');
    const out = new Set();
    for (const k of ['title', 'feast', 'description']) if (t(f[k]) && t(f[k]) !== t(b[k])) out.add(k);
    if (isTime(f.start_time) && f.start_time !== b.start_time) out.add('start_time');
    if (f.event_type && b.event_type && f.event_type !== b.event_type) out.add('event_type');
    if (place(f) && place(f) !== place(b)) out.add('where');
    if (poster && poster !== b.poster_path) out.add('poster');
    return out;
  }

  /**
   * A card's link to a regular service: "sid:YYYY-MM-DD" for a rule on file,
   * or "new:<key>:YYYY-MM-DD" for a service the same read proposes, not on
   * the timetable yet (drafts.mjs matchOccurrences) — St Emilia's Mums
   * Group's first Fridays and its 6 November meeting, off one poster.
   */
  const occDate = (occ) => (occ ? String(occ).slice(String(occ).lastIndexOf(':') + 1) : '');
  const occOf = (occ) => (occ ? String(occ).slice(0, String(occ).lastIndexOf(':')) : '');
  const isNewOcc = (occ) => /^new:/.test(String(occ || ''));

  /**
   * Is a date one of a weekly service's: its weekday, its weeks of the month
   * as project.mjs counts them (the 4th is the 22nd–28th, the last the one
   * with no week after it), inside its From/Until. A proposed service has no
   * fortnight; a rule's week_parity is the Worker's to check on Publish.
   */
  function serviceRunsOn(s, date) {
    if (!s || !isDate(date)) return false;
    const [y, m, d] = date.split('-').map(Number);
    const at = new Date(Date.UTC(y, m - 1, d));
    if (at.getUTCDay() !== Number(s.day_of_week)) return false;
    if (s.effective_from && date < s.effective_from) return false;
    if (s.effective_to && date > s.effective_to) return false;
    const weeks = String(s.week_of_month || '').split(',').map(w => w.trim()).filter(Boolean);
    if (!weeks.length) return true;
    const last = new Date(Date.UTC(y, m - 1, d + 7)).getUTCMonth() !== m - 1;
    return weeks.some(w => (w === 'first' ? d <= 7 : w === 'second' ? d >= 8 && d <= 14
      : w === 'third' ? d >= 15 && d <= 21 : w === 'fourth' ? d >= 22 && d <= 28 : w === 'last' ? last : false));
  }

  /** "Greek, English" <-> ['Greek', 'English']. */
  const textToLangs = (text) => String(text || '').split(',').map(s => s.trim()).filter(Boolean);
  const langsToText = (list) => (Array.isArray(list) ? list.join(', ') : String(list || ''));

  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  /**
   * The weekday a card is held on: its date's, else the weekday the poster
   * printed ("Sunday", "Thu"); null when neither says.
   */
  function cardWeekday(f, hints) {
    if (isDate(f.date)) {
      const [y, m, d] = f.date.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    }
    const printed = String((hints && hints.printed_weekday) || '').trim().slice(0, 3).toLowerCase();
    const k = WEEKDAYS.findIndex(w => w.toLowerCase() === printed);
    return k >= 0 ? k : null;
  }

  // What a card's read doubts can still be about once it is a weekly service:
  // the fields the proposed service's form has (renderSign svcRow). Its date's
  // go — "Printed as Sunday, not every Sunday" is what it no longer is.
  const SERVICE_NOTE_FIELDS = new Set(['title', 'feast', 'start_time', 'end_time', 'event_type', 'languages', 'description']);

  /**
   * A card read as a one-off, as the regular service it really is, in the
   * shape a poster's services are proposed in (signs.js validateServices).
   * Kevin, 31 Oct 2026: St Paul, Dandenong's weekday posters ("Sunday —
   * Matins 9:00am") gave Matins, the Liturgy and Vespers as events on the
   * coming Sunday and Saturday. It keeps the card's weekday, times, kind,
   * words, languages, subtitle, place and Public / Parish only; its date stays
   * behind (blank From starts it now). Null when there is no weekday or no
   * start time, which a rule cannot do without.
   */
  function serviceFromCard(f, hints, notes) {
    const day = cardWeekday(f, hints);
    if (day == null || !isTime(f.start_time)) return null;
    const text = (v) => String(v == null ? '' : v).trim() || null;
    const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
    const langs = Array.isArray(f.languages) ? f.languages : textToLangs(f.languages);
    const scoped = f.parish_scoped;
    return {
      title: text(f.title),
      feast: text(f.feast),
      day_of_week: day,
      start_time: f.start_time,
      end_time: isTime(f.end_time) ? f.end_time : null,
      week_of_month: null,
      languages: langs.length ? langs : null,
      event_type: text(f.event_type),
      description: text(f.description),
      effective_from: null,
      effective_to: null,
      parish_scoped: scoped == null || scoped === '' ? null : Number(scoped) ? 1 : 0,
      location_parish_id: text(f.location_parish_id),
      location_override: text(f.location_override),
      location_lat: num(f.location_lat),
      location_lng: num(f.location_lng),
      read_notes: (notes || []).filter(n => n && SERVICE_NOTE_FIELDS.has(n.field)).map(n => ({ field: n.field, text: n.text })),
    };
  }

  /**
   * Is anything ticked on this card that the person may not write themselves?
   * `parishOf(id)` names the parish of a replace target, from the candidates.
   */
  function askNeeded(fields, may, parishOf) {
    return (fields.also_at || []).some(pid => !may('event.edit', pid))
      || (fields.replaces || []).some(rid => {
        const pid = parishOf(rid);
        return pid != null && !may('event.edit', pid);
      });
  }

  /**
   * The parishes a draft can belong to, for the picker: the ones this person
   * may add events to, by name. Unlike the parishes an event also appears at, this IS narrowed — a
   * draft is somewhere the person can publish, and the Worker refuses a move
   * anywhere else. The current parish is always in it, so the picker can show
   * where the draft is even when the list somehow does not hold it.
   */
  function editableParishes(parishes, may, current) {
    const list = (parishes || []).filter(p => p && p.id && p.id !== '_unassigned' && may('event.edit', p.id));
    if (current && !list.some(p => p.id === current.id)) list.push(current);
    return list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  }

  /**
   * What to say about whose poster this is, from the read's `read_parish`
   * ({name, place, parish_id}, worker/lib/drafts.mjs placeRead):
   *   'move'     — a parish on file this person may add to: one tap moves it
   *   'notYours' — a parish on file they may not: say so, and whose
   *   'named'    — no clear match: the name as printed, and the picker
   *   null       — nothing to say, or the draft is already there.
   */
  function parishSuggestion(readParish, currentId, parishes, may) {
    if (!readParish || !readParish.name) return null;
    const printed = [readParish.name, readParish.place].filter(Boolean).join(', ');
    if (!readParish.parish_id) return { kind: 'named', name: printed };
    if (readParish.parish_id === currentId) return null;
    const p = (parishes || []).find(x => x.id === readParish.parish_id);
    if (!p) return { kind: 'named', name: printed };
    return { kind: may('event.edit', p.id) ? 'move' : 'notYours', parish: p };
  }

  /**
   * May the read put a value into this field? Not if a person has typed in it,
   * and not if it already holds something the read did not put there — the
   * same rule the server applies when it merges (drafts.mjs mergeRead).
   */
  function takesRead(card, field) {
    if (card.touched.has(field)) return false;
    if (card.readFilling.has(field)) return true;
    const v = card.fields[field];
    return v == null || v === '' || (Array.isArray(v) && !v.length);
  }

  // ── the editor ────────────────────────────────────────────────────────────

  const MAX_EDGE = 2048;           // what is stored and shown; Claude reads it smaller
  const SAVE_DELAY = 700;
  const TEXT_FIELDS = ['title', 'feast', 'description', 'languages', 'location_override', 'ask_reason'];
  /** The fields the card's parts say (card-face.js): their checks are its dots, not chips. */
  const FACE_FIELDS = new Set(['title', 'feast', 'description', 'event_type', 'languages', 'date', 'end_date',
    'start_time', 'end_time', 'location_override', 'location_parish_id', 'location_lat', 'location_lng']);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /**
   * Who sent a WhatsApp draft, as the editor names them: their WhatsApp name
   * ("Kevin"), kept with the draft (migration 037); before that, the start of
   * the account's email.
   */
  function senderOf(d) {
    return (d && d.sender_name) || String((d && d.created_by) || '').split('@')[0];
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not open that image'));
      img.src = src;
    });
  }

  /**
   * The poster at the size it is stored and shown: 2048px on the long side,
   * WebP where the browser can write it (AgoraLogo.encodeCanvas says why that
   * needs checking), never scaled up. A photo off a phone is 4–12 MB; this is
   * a few hundred KB, which is the whole upload on a parish hall's mobile data.
   */
  async function shrinkPoster(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const w = img.naturalWidth, h = img.naturalHeight;
      const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
      if (scale === 1 && file.size <= 1.5 * 1024 * 1024 && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let blob = root.AgoraLogo
        ? await root.AgoraLogo.encodeCanvas(canvas)
        : await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
      // A transparent PNG that stayed PNG can still be large; the reader takes 5 MB.
      if (blob && blob.size > 4.5 * 1024 * 1024) {
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
      }
      if (!blob) throw new Error('Could not encode the image');
      return blob;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * The most pictures one poster holds: a gallery to swipe through
   * (shared/posters.js, Kevin, 27 Nov 2026), each its own picture. Until
   * then several were joined side by side into one, six at most, past which
   * each was too small to read; a gallery shows each one whole.
   */
  const MAX_PICTURES = (root.AgoraPosters && root.AgoraPosters.MAX) || 10;
  const AP = () => root.AgoraPosters;
  /** A poster value's pictures, in order. */
  const picturesOf = (value) => (AP() ? AP().list(value) : (value ? [value] : []));
  /** The cover: a gallery's first picture, which a sign's source line and a feed row show. */
  const coverOf = (value) => picturesOf(value)[0] || null;
  /** Pictures as one poster value: one path, or a gallery. */
  const posterOf = (paths) => (AP() ? AP().valueOf(paths) : (paths[0] || null));

  /** A canvas as a poster picture, the way a dropped one is stored (shrinkPoster). */
  async function canvasPicture(canvas) {
    let blob = root.AgoraLogo
      ? await root.AgoraLogo.encodeCanvas(canvas)
      : await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
    if (blob && blob.size > 4.5 * 1024 * 1024) blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.8));
    if (!blob) throw new Error('Could not encode the picture');
    return blob;
  }

  /**
   * What a poster upload sends: one picture as itself, raw, as ever; several
   * as a form, a `picture` each in order (worker/routes/admin.mjs readGallery).
   */
  function pictureBody(blobs) {
    if (blobs.length === 1) return { body: blobs[0], headers: { 'Content-Type': blobs[0].type || 'image/jpeg' } };
    const form = new FormData();
    blobs.forEach((b, i) => form.append('picture', b, `picture-${i + 1}.${/png/.test(b.type) ? 'png' : /webp/.test(b.type) ? 'webp' : 'jpg'}`));
    return { body: form, headers: {} };
  }

  // ── a PDF ──
  //
  // A parish's programme or bulletin is often a PDF. It is read as the PDF
  // itself, every page (worker/lib/poster-read.mjs); what is shown, and what
  // its events carry, is its pages as pictures, a page each, in a gallery to
  // swipe through (Kevin, 27 Nov 2026: "it should convert into images and let
  // users swipe like a gallery with the dots"). pdf.js draws them — Mozilla's,
  // vendored under /lib/pdfjs like MapLibre, and loaded the first time a PDF
  // is opened here, never before.

  const PDF_TYPE = 'application/pdf';
  /** The most a PDF may be: the reader's (worker/lib/whatsapp.mjs MAX_PDF_BYTES). */
  const MAX_PDF_BYTES = 15 * 1024 * 1024;
  /** A poster path, or a File, that is a PDF. */
  const isPdf = (src) => (typeof src === 'string'
    ? src[0] !== '[' && /\.pdf$/i.test(src.split('?')[0])
    : !!src && (src.type === PDF_TYPE || /\.pdf$/i.test(src.name || '')));
  /** What stands for a PDF until its pictures are made: a page, marked PDF. */
  const PDF_THUMB = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 160"><rect x="4" y="4" width="112" height="152" rx="8" fill="#fff" stroke="#b9b9c3" stroke-width="3"/><path d="M24 40h72M24 56h72M24 72h48" stroke="#d6d6de" stroke-width="6" stroke-linecap="round"/><rect x="24" y="100" width="72" height="34" rx="6" fill="#d93025"/><text x="60" y="124" font-family="system-ui,sans-serif" font-size="20" font-weight="700" fill="#fff" text-anchor="middle">PDF</text></svg>')}`;
  /** A poster's thumbnail: its cover, or the PDF mark. */
  const thumbOf = (path) => (isPdf(path) ? PDF_THUMB : coverOf(path));

  let pdfjs = null;
  function loadPdfjs() {
    if (!pdfjs) {
      pdfjs = import('/lib/pdfjs/pdf.min.mjs').then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = '/lib/pdfjs/pdf.worker.min.mjs';
        return lib;
      });
      pdfjs.catch(() => { pdfjs = null; });   // offline, say: the next PDF tries again
    }
    return pdfjs;
  }

  /**
   * A PDF's first MAX_PICTURES pages, each a picture as a poster is stored:
   * drawn on white at MAX_EDGE on its long side, and encoded before the next
   * is drawn — an iPhone holds only so many large canvases at once, so each
   * is let go as soon as it is a picture. `src` is a File or this site's URL.
   * → { pictures: Blob[], total } (total: how many pages the PDF has).
   */
  async function pdfPictures(src) {
    const lib = await loadPdfjs();
    const data = new Uint8Array(typeof src === 'string'
      ? await (await fetch(src)).arrayBuffer()
      : await src.arrayBuffer());
    const doc = await lib.getDocument({ data, wasmUrl: '/lib/pdfjs/wasm/', isEvalSupported: false }).promise;
    try {
      const n = Math.min(doc.numPages, MAX_PICTURES);
      const pictures = [];
      for (let i = 1; i <= n; i++) {
        const page = await doc.getPage(i);
        const one = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: MAX_EDGE / Math.max(one.width, one.height) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, canvas, viewport }).promise;
        page.cleanup();
        pictures.push(await canvasPicture(canvas));
        canvas.width = canvas.height = 0;
      }
      if (!pictures.length) throw new Error('That PDF has no pages');
      return { pictures, total: doc.numPages };
    } finally {
      doc.destroy();
    }
  }

  /**
   * The picture on the clipboard, for the Paste pill under "Add an image".
   *
   * A phone has no Ctrl+V: on an iPhone a page hears a `paste` only while a
   * text field is focused, so a poster copied out of WhatsApp or Photos had to
   * be saved to Photos and chosen from there (Kevin, 3 Nov 2026). The
   * Clipboard API's read() is the way in. Safari answers it with its own small
   * "Paste" bubble by the finger, and hands the picture over only once that is
   * tapped — and only for a read started by the tap itself, so this is called
   * straight from the click handler, with nothing awaited before it. Chrome
   * asks once for permission instead.
   *
   * Resolves { file } or { error }: 'unsupported' (no read() here — the pill
   * is not shown), 'empty' (the clipboard holds no picture, only words or
   * nothing), 'denied' (the bubble was waved away, or the browser refused),
   * 'failed' (anything else).
   */
  const canReadClipboard = (clipboard = root.navigator && root.navigator.clipboard) =>
    !!(clipboard && typeof clipboard.read === 'function');
  function readClipboardImage(clipboard = root.navigator && root.navigator.clipboard) {
    if (!canReadClipboard(clipboard)) return Promise.resolve({ error: 'unsupported' });
    let reading;
    try { reading = clipboard.read(); } catch (e) { reading = Promise.reject(e); }
    return Promise.resolve(reading).then(async (items) => {
      for (const item of items || []) {
        const types = [...(item.types || [])];
        // PNG first: it is the one picture type every browser hands a page.
        const type = types.find(t => t === 'image/png') || types.find(t => /^image\//.test(t));
        if (!type) continue;
        const blob = await item.getType(type);
        const ext = (type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '') || 'png';
        const name = `pasted-poster.${ext}`;
        const file = typeof File === 'function'
          ? new File([blob], name, { type: blob.type || type })
          : Object.assign(blob, { name });
        return { file };
      }
      return { error: 'empty' };
    }).catch((e) => ({ error: e && e.name === 'NotAllowedError' ? 'denied' : 'failed' }));
  }

  /** What to say under the box when Paste brought no picture. */
  const PASTE_NOTES = {
    empty: 'There is no picture on the clipboard. Copy the poster first (press and hold it, then Copy), then tap Paste.',
    denied: 'Nothing was pasted. If no Paste bubble came up, choose the image instead (or press Ctrl+V on a computer).',
    failed: 'The clipboard could not be read here. Choose the image instead.',
  };
  const pasteNote = (error) => PASTE_NOTES[error] || '';

  /** The pill itself, for the boxes that take an image ("Add an image"). */
  const CLIPBOARD_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>';
  const pastePillHTML = (attrs) =>
    `<button type="button" class="paste-pill" aria-label="Paste an image from the clipboard" ${attrs}>${CLIPBOARD_ICON}<span>Paste</span></button>`;

  async function http(method, url, body) {
    try {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.body = JSON.stringify(body);
        init.headers['Content-Type'] = 'application/json';
      }
      const res = await fetch(url, init);
      const json = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, body: json };
    } catch {
      return { ok: false, status: 0, body: null };
    }
  }

  const blankFields = () => ({
    title: '', feast: '', date: '', end_date: '', start_time: '', end_time: '', event_type: '', description: '',
    languages: '', location_override: '', also_at: [], replaces: [], ask_reason: '', occurrence: '',
    location_parish_id: '', location_lat: '', location_lng: '', parish_scoped: null, discard: null, cancelled: null,
    host_parish_id: '', host_event_id: '', replace_poster_of: '',
  });

  // The bin on a card's row: form-sheet.js's, the same bin the edit forms' bar has.
  const BIN = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M10 11v6m4-6v6"/><path d="m6 7 1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/></svg>';

  /** A field's value as the Worker stores it. */
  function toPatchValue(field, v) {
    if (field === 'languages') { const l = textToLangs(v); return l.length ? l : null; }
    if (field === 'also_at' || field === 'replaces') return v && v.length ? v : null;
    if (field === 'host_event_id' || field === 'replace_poster_of') return v === '' || v == null ? null : Number(v);
    return v === '' ? null : v;
  }

  /**
   * Who sees it: a pill at the end of Kind's line, on and "Public" until
   * tapped, then "Parish only" — the edit forms' (rule-form.js scopeHTML),
   * Kevin, 30 Oct 2026. `attrs` places it: a card's, or a proposed service's.
   */
  const scopePillHTML = (scoped = false, attrs = 'data-ee-scope') =>
    `<button type="button" class="scope-pill${scoped ? '' : ' on'}" aria-label="Public" aria-pressed="${!scoped}" ${attrs}>${scoped ? 'Parish only' : 'Public'}</button>`;
  function paintScope(pill, scoped) {
    if (!pill) return;
    pill.classList.toggle('on', !scoped);
    pill.setAttribute('aria-pressed', String(!scoped));
    pill.textContent = scoped ? 'Parish only' : 'Public';
  }
  /**
   * One day or several: a pill at the end of Date's label line, "Single day"
   * until tapped, then on and "Multi day", bringing out the last day (Kevin,
   * 31 Oct 2026; it was a switch under the times). The page's Edit event has
   * the same one (rule-form.js daysHTML).
   */
  const daysPillHTML = () =>
    '<button type="button" class="scope-pill days-pill" aria-label="Multi day" aria-pressed="false" data-ee-multiday>Single day</button>';
  function paintDays(pill, multi) {
    pill.classList.toggle('on', multi);
    pill.setAttribute('aria-pressed', String(multi));
    pill.textContent = multi ? 'Multi day' : 'Single day';
  }
  /**
   * "Weekly": the one-off read off a poster is a service held every week
   * (makeRegular). At the end of Date's label line, where the date is what
   * shows it is not a one-off, beside Single day; shown only where it can be
   * done (refreshRegular). One word so the two pills fit one line on a phone;
   * the aria-label says what it does.
   */
  // A card's link to its regular service, and the link undone (refreshOccurrence).
  const LINK_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
  // A speech bubble: words that came by message (WhatsApp, routes/ingest.mjs).
  const WA_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.5L3 21l2-5.4A8.5 8.5 0 1 1 21 11.5z"/></svg>';
  // The poster's own buttons, floated on it (Kevin, 20 Nov 2026): Replace,
  // which is adding an image so it is drawn as Add an image is, and a bin,
  // as card-face.js has them (ICON.picture, ICON.trash).
  const TICK = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  const ZOOM = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>';
  const PICTURE_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="m21 16-5-5-9 9"/></svg>';
  // Read the poster: a page's text inside a scanner's corners.
  const READ_ICON = '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v2"/><path d="M20 16v2a2 2 0 0 1-2 2h-2"/><path d="M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M8 9h8M8 12h8M8 15h5"/></svg>';
  const BIN_ICON = '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M10 11v6m4-6v6"/><path d="m6 7 1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/></svg>';
  const UNLINK_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m18.84 12.25 1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5 5 0 0 0 7.07 7.07l1.71-1.71"/><path d="M8 2v3M2 8h3M16 19v3M19 16h3"/></svg>';
  const REPEAT_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>';
  const convertPillHTML = () =>
    `<button type="button" class="convert-pill" data-act="regular" hidden>${REPEAT_ICON}<span>Weekly</span></button>`;
  /** "Fill from WhatsApp", at the end of a Description's label line: the words the poster came with, into the box. */
  const waFillPillHTML = (attrs = 'data-act="wa-fill"', label = 'Fill from WhatsApp', shown = false) =>
    `<button type="button" class="convert-pill wa-fill-pill" ${attrs}${shown ? '' : ' hidden'}>${WA_ICON}<span>${label}</span></button>`;
  /** A proposed regular service's pill: as tapped, or by its kind (an Other is Parish only). */
  const svcScoped = (sv) => (sv.parish_scoped != null ? !!sv.parish_scoped : sv.event_type === 'other');

  let editors = 0;

  /**
   * @param {HTMLElement} mount
   * @param {object} opts
   *   parish      {id, name, timezone, lat, lng, jurisdiction, address} — or null,
   *               and the editor asks for one first (/admin, more than one parish)
   *   parishes    every parish: the picker's choices and "also appears at"
   *   may         (capability, parishId) => boolean — the same two questions the Worker asks
   *   draftId     continue this draft instead of starting blank; its parish wins
   *   onPublished ({events, proposals}) once every card is on the site
   *   onClose     () — Save draft, Discard, or nothing left to do
   *   onParishChange (parish) — the picker moved the draft, or a draft was opened
   *   openPoster  (url) — the host's full-screen viewer, if it has one
   *   pickPin     ({lat, lng, title}, done) — a map to place a venue's pin by
   *               hand (the venue picker); without one, a pin is looked up only
   *   keepByHand  (parishId) => Promise<boolean> — the host's "keep it by hand
   *               from now on?" before the first write a sign makes to a parish
   *               still read from a source; false stops the write
   *   onChanged   ({parishId, what: 'timetable'|'details'}) — a sign changed the
   *               parish itself, which the host shows and the cards do not
   *   intent      'event' (the default) or 'timetable': opened from the
   *               timetable's "Add an image" (under Add +), so a photo that
   *               turns out not to be a sign is said to be so (renderIntent)
   *   onRead      (draft) — a read has finished, or a card has been moved up
   *               to the timetable; the host can retitle itself
   */
  function open(mount, opts) {
    const may = opts.may || (() => true);
    const C = root.AgoraEventChecks;
    // The card drawn as the event card, its parts tapped open (card-face.js);
    // without it, the form as it was.
    const FACE = root.AgoraCardFace || null;
    const uid = `ee${++editors}`;

    const state = {
      // Where the draft is. A poster dropped at the wrong parish says whose it
      // is, and the picker moves the draft there — so this is state, not a given.
      parish: opts.parish || null,
      draft: null,            // {id, poster_path, read_status, read_kind, read_notes, read_parish}
      joined: null,           // {from, to}: a PDF's pages, made pictures here, in the PDF's place
      picturing: null,        // that, while it runs: Publish waits for it
      pdfPicture: null,       // {file, blobs}: a dropped PDF's pages, made here, for the poster once the PDF is stored
      creating: null,         // the POST that makes the draft, while it is in flight
      cards: [],
      nextKey: 1,
      multi: false,
      read: null,             // {ctrl, active, kind, items, blob}
      posterUrl: null,        // what the thumbnail shows: a poster value (shared/posters.js)
      objectUrl: null,        // a dropped PDF, shown from this browser: to revoke
      objectUrls: [],         // dropped pictures, shown from this browser: to revoke
      publishing: false,
      moving: false,          // the PATCH that moves the draft, while it is in flight
      closed: false,
      // The parish's timetable, every rule (GET /api/admin/schedules): what a
      // sign is set beside, and what a programme's cards were matched to.
      rules: null,
      // A sign's weekly services, as the person has corrected them, and which
      // rows are open for that.
      services: [],
      svcOpen: new Set(),
      svcTimer: null,
      // "Fill from WhatsApp" just tapped: the description it replaced, for Undo.
      waUndo: null,
      waSvcUndo: null,
      signBusy: false,
      keptByHand: false,
      // A sign's draft shows its (empty) card only once somebody asks to add an event too.
      wantCards: false,
      // Opened from the timetable, expecting a sign; and whether a read has answered yet.
      intent: opts.intent === 'timetable' ? 'timetable' : 'event',
      readFinished: false,
      // Drafts read as they opened (scanByItself): once each while the editor is open.
      scanned: new Set(),
    };
    const zone = () => (state.parish && state.parish.timezone) || 'Australia/Sydney';
    /** At a parish, and not at none yet (`_unassigned`, an owner's WhatsApp forward). */
    const placed = () => !!state.parish && state.parish.id !== '_unassigned';
    const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: zone() }).format(new Date());
    const tzHint = () => `${zone().split('/').pop().replace(/_/g, ' ')} time, the way the parish publishes it.`;
    const parishById = (id) => (opts.parishes || []).find(p => p.id === id)
      || (state.parish && state.parish.id === id ? state.parish : null);

    // ── skeleton ──
    mount.innerHTML = '';
    const el = document.createElement('div');
    el.className = FACE ? 'ee has-face' : 'ee';
    el.innerHTML = `
      <div class="ee-parish">
        <label id="${uid}-parish">Parish</label>
        <div data-ee="parish" role="group" aria-labelledby="${uid}-parish"></div>
      </div>
      <div class="ee-suggest" data-ee="suggest" aria-live="polite" hidden></div>
      <div class="ee-suggest ee-intent" data-ee="intent" aria-live="polite" hidden></div>
      <div class="ee-strip" data-ee="strip" hidden></div>
      <div class="ee-poster">
        <input type="file" accept="image/*,application/pdf" multiple data-ee="poster-input" hidden>
        <div class="drop-box${canReadClipboard() ? ' can-paste' : ''}" data-ee="drop-box">
          <button type="button" class="ee-drop" data-ee="drop">
            <span class="ee-drop-title">Add an image</span>
            <span class="ee-drop-sub">A poster, flyer or programme, as a picture or a PDF: tap to choose one, drop it here, or paste it. Several pictures of one announcement are one poster, to swipe through. The details are read into the form for you to check — nothing is published until you say so.</span>
          </button>
          ${canReadClipboard() ? pastePillHTML('data-ee="paste"') : ''}
        </div>
        <p class="paste-note" data-ee="paste-note" aria-live="polite" hidden></p>
        <div class="ee-poster-card" data-ee="poster" hidden>
          <div class="ee-thumb-wrap">
            <button type="button" class="ee-thumb-btn" data-ee="thumb" aria-label="Look at the poster full size"><img class="ee-thumb" alt="The poster"></button>
            <div class="ee-gallery" data-ee="gallery" hidden></div>
            <div class="cf-fabs">
              <button type="button" class="cf-fab cf-fab-read" data-ee="read" hidden>${READ_ICON}<span>Scan</span></button>
              <button type="button" class="cf-fab" data-ee="replace" aria-label="Replace the poster" title="Replace">${PICTURE_ICON}</button>
              <button type="button" class="cf-fab cf-fab-danger" data-ee="remove-poster" aria-label="Remove the poster" title="Remove">${BIN_ICON}</button>
            </div>
          </div>
          <div class="ee-poster-side">
            <div class="ee-status" data-ee="status" aria-live="polite"></div>
            <div class="ee-read-notes" data-ee="read-notes" hidden></div>
            <div class="ee-poster-actions">
              <button type="button" class="ee-link" data-ee="more" hidden>Read the rest</button>
              <button type="button" class="ee-link" data-ee="retry" hidden>Try again</button>
              <button type="button" class="ee-link" data-ee="stop" hidden>Stop watching</button>
            </div>
          </div>
        </div>
      </div>
      <div class="ee-main">
        <div class="ee-wa" data-ee="whatsapp" hidden></div>
        <div class="ee-sign" data-ee="sign" aria-live="polite" hidden></div>
        <div class="ee-head" data-ee="head" hidden></div>
        <div class="ee-cards" data-ee="cards"></div>
        <button type="button" class="pill-btn ee-add" data-ee="add-card">+ Add another event</button>
        <div class="ee-readiness" data-ee="readiness" aria-live="polite"></div>
        <div class="ee-message" data-ee="error" hidden></div>
        <div class="ee-actions">
          <button type="button" class="ee-btn ee-btn-ghost ee-btn-danger" data-ee="discard">Discard</button>
          <span class="ee-actions-gap"></span>
          <button type="button" class="ee-btn ee-btn-ghost" data-ee="save-draft">Save draft</button>
          <button type="button" class="ee-btn ee-btn-primary" data-ee="publish">Publish</button>
          <button type="button" class="ee-btn ee-btn-primary" data-ee="done" hidden>Done</button>
        </div>
      </div>`;
    mount.appendChild(el);
    const $ = (name) => el.querySelector(`[data-ee="${name}"]`);
    if (state.intent === 'timetable') {
      el.querySelector('.ee-drop-sub').textContent = 'A photo of the board out the front, or a printed timetable. Its services are read for you to check — nothing is added until you say so.';
    }
    const fileInput = $('poster-input');

    // ── status lines ──
    function setStatus(text, tone = '', { retry = false, stop = false } = {}) {
      const s = $('status');
      s.textContent = text || '';
      s.className = `ee-status${tone ? ` ee-status-${tone}` : ''}`;
      $('retry').hidden = !retry;
      $('stop').hidden = !stop;
      // Words from WhatsApp with no poster: the poster panel is not shown, so
      // the line goes in the box that shows the words.
      state.status = { text: text || '', tone, retry };
      renderWhatsappStatus();
    }
    /** The line above the buttons: what publishing or saving has to say. */
    function showMessage(text, tone = 'error') {
      const e = $('error');
      e.textContent = text || '';
      e.className = `ee-message ee-message-${tone}`;
      e.hidden = !text;
    }
    const showError = (text) => showMessage(text, 'error');

    // ── the poster panel ──
    /**
     * The poster as it shows: one picture, or several as a gallery to swipe
     * (shared/posters.js), or a PDF as a page marked PDF until its pages are
     * made pictures. `url` is a poster value: the draft's, or the pictures
     * just chosen, as this browser's own addresses for them.
     */
    function showPoster(url, pdf = isPdf(url || '')) {
      state.posterUrl = url;
      $('drop-box').hidden = !!url;
      $('poster').hidden = !url;
      el.classList.toggle('has-poster', !!url);
      const many = !pdf && picturesOf(url).length > 1;
      $('thumb').hidden = many;
      $('gallery').hidden = !many;
      if (many) {
        $('gallery').innerHTML = AP().galleryHTML(url, { keep: false, link: false, picAttrs: () => 'class="ee-thumb"' });
      } else {
        $('gallery').innerHTML = '';
        if (url) $('thumb').querySelector('img').src = pdf ? PDF_THUMB : coverOf(url);
      }
    }
    /** This browser's own addresses for pictures about to be sent, to show meanwhile. */
    function showLocal(blobs) {
      dropLocal();
      state.objectUrls = blobs.map(b => URL.createObjectURL(b));
      showPoster(posterOf(state.objectUrls));
    }
    function dropLocal() {
      for (const u of state.objectUrls || []) URL.revokeObjectURL(u);
      state.objectUrls = [];
      if (state.objectUrl) { URL.revokeObjectURL(state.objectUrl); state.objectUrl = null; }
    }

    $('drop').addEventListener('click', () => fileInput.click());
    $('replace').addEventListener('click', () => fileInput.click());
    // Paste, for a phone: read() straight from the tap, so Safari offers its
    // Paste bubble (readClipboardImage). Nothing awaited before it.
    if ($('paste')) $('paste').addEventListener('click', () => {
      showPasteNote('');
      readClipboardImage().then((r) => {
        if (state.closed) return;
        if (r.file) dropFile(r.file);
        else showPasteNote(pasteNote(r.error));
      });
    });
    function showPasteNote(text) {
      $('paste-note').textContent = text;
      $('paste-note').hidden = !text;
    }
    /** Full size: the host's viewer, a gallery opened at the picture tapped. */
    const viewPoster = (at = 0) => {
      const url = (state.draft && state.draft.poster_path) || state.posterUrl;
      if (!url) return;
      if (opts.openPoster && !isPdf(url)) opts.openPoster(url, at);
      else window.open(isPdf(url) ? url : picturesOf(url)[at] || coverOf(url), '_blank', 'noopener');
    };
    $('thumb').addEventListener('click', () => viewPoster(0));
    $('gallery').addEventListener('click', (ev) => {
      const pic = ev.target.closest('[data-poster-at]');
      if (pic) viewPoster(Number(pic.dataset.posterAt) || 0);
    });
    fileInput.addEventListener('change', () => {
      const files = [...(fileInput.files || [])];
      fileInput.value = '';
      if (files.length) dropFile(files);
    });
    el.addEventListener('dragover', (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
        e.preventDefault();
        el.classList.add('is-dragging');
      }
    });
    el.addEventListener('dragleave', (e) => { if (e.target === el) el.classList.remove('is-dragging'); });
    el.addEventListener('drop', (e) => {
      el.classList.remove('is-dragging');
      const files = e.dataTransfer ? [...(e.dataTransfer.files || [])].filter(x => /^image\//.test(x.type) || isPdf(x)) : [];
      if (!files.length) return;
      e.preventDefault();
      dropFile(files);
    });
    // A poster copied out of WhatsApp Web or Facebook pastes straight in.
    const onPaste = (e) => {
      const files = e.clipboardData ? [...(e.clipboardData.files || [])].filter(x => /^image\//.test(x.type)) : [];
      if (!files.length) return;
      e.preventDefault();
      dropFile(files);
    };
    document.addEventListener('paste', onPaste);

    $('retry').addEventListener('click', () => {
      if (state.read && state.read.blob) startRead(state.read.blob);
      else startRead(null, { more: !!(state.read && state.read.more) });
    });
    // A read that stopped part-way, read on from where it stopped.
    $('more').addEventListener('click', () => startRead(null, { more: true }));
    // Scan: read the poster the draft has, or read it again (Kevin, 11 Dec
    // 2026): a draft started from a suggestion holds only the first date the
    // suggestion kept (and now reads by itself as it opens, scanByItself).
    // What is typed goes first, so the read fills around it (drafts.mjs mergeRead).
    $('read').addEventListener('click', async () => {
      if (!state.draft || !state.draft.poster_path || (state.read && state.read.active)) return;
      clearTimeout(state.watchTimer);
      await flushAll();
      if (state.closed || (state.read && state.read.active)) return;
      startRead(null);
    });
    // Closes the stream on this side only: the Worker finishes the read and
    // saves it either way, so "stop" is stop WATCHING.
    $('stop').addEventListener('click', () => {
      abortRead();
      // Still read there: not read twice at once from here (Read, Read them again).
      if (state.draft) state.draft.read_status = 'reading';
      setStatus('Still being read on the server — the cards will be filled when you open this draft again.', 'note');
      sync();
    });
    $('remove-poster').addEventListener('click', async () => {
      abortRead();
      if (state.draft && state.draft.poster_path) {
        const r = await http('DELETE', `/api/admin/drafts/${state.draft.id}/poster`);
        if (!r.ok) return showError((r.body && r.body.error) || 'The poster could not be removed.');
        state.draft.poster_path = null;
        state.draft.read_details = null;
        state.draft.read_kind = null;
      }
      // A sign's proposals were the poster's; without it there is nothing to add from.
      clearTimeout(state.svcTimer);
      state.svcTimer = null;
      state.services = [];
      renderSign();
      dropLocal();
      showPoster(null);
      setStatus('');
      renderReadNotes(null);
      sync();
    });

    // ── the draft ──

    /** Make the draft if there is none yet, carrying the first card's typing. */
    function ensureDraft() {
      if (state.draft) return Promise.resolve(true);
      if (state.creating) return state.creating;
      const first = state.cards[0];
      const card = first ? takePending(first) : {};
      state.creating = (async () => {
        const r = await http('POST', '/api/admin/drafts', { parish_id: state.parish.id, card });
        state.creating = null;
        if (!r.ok) {
          if (first) Object.assign(first.pending, card, first.pending);
          showError((r.body && r.body.error) || 'The draft could not be saved — check the connection.');
          return false;
        }
        setDraft(r.body);
        if (first && r.body.cards[0]) first.id = r.body.cards[0].id;
        if (first) setSaved(first, 'saved');
        refreshStrip();
        return true;
      })();
      return state.creating;
    }

    function setDraft(d) {
      // A read that finished while a PDF's pages were being made pictures
      // answers with the draft as it was: the pictures stand.
      const joined = state.joined && d.poster_path === state.joined.from ? state.joined : null;
      state.draft = { id: d.id, poster_path: joined ? joined.to : d.poster_path, read_status: d.read_status,
        read_kind: d.read_kind, read_notes: d.read_notes || [], read_cut: d.read_cut || null, read_parish: d.read_parish || null,
        read_language: d.read_language || null, read_details: d.read_details || null,
        source: d.source || null, message_text: d.message_text || null,
        sender_name: d.sender_name || null,
        created_by: d.created_by || null, created_at: d.created_at || null };
      // What the person is still correcting stays theirs until it has saved.
      if (!state.svcTimer) state.services = (d.read_services || []).map(x => ({ ...x }));
      renderSuggestion();
      renderSign();
      renderWhatsapp();
    }

    // ── a poster that came by WhatsApp ──
    //
    // Forwarded to Agora's number (worker/routes/ingest.mjs): the words it
    // came with, read with it, shown as they were sent — to check the read
    // against, or to put in the description whole. They sit under the open
    // card's Description, whose label line offers "Fill from WhatsApp"
    // (Kevin, 10 Nov 2026), and with no card open, at the head of the column
    // the cards are in. Never a child of .ee itself: on a wide screen that is
    // a grid of the poster and the cards, and a third thing there takes the
    // cards' place beside the poster.

    function sentWhen(iso) {
      const t = Date.parse(iso || '');
      if (!Number.isFinite(t)) return '';
      return new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
        .format(new Date(t)).replace(/\s?(am|pm)$/i, (m) => m.trim().toLowerCase());
    }

    /** What was written with it on WhatsApp, or '' for a draft that did not come that way. */
    const waWords = () => (state.draft && state.draft.source === 'whatsapp' ? String(state.draft.message_text || '').trim() : '');
    /**
     * Those words as a description: WhatsApp's *bold* and _italic_ marks off,
     * as the read fills a card with them (shared/whatsapp-words.js).
     */
    const waDescription = () => {
      const words = waWords();
      const W = root.AgoraWhatsappWords;
      return words && W ? W.plainWords(words) || '' : words;
    };

    function renderWhatsapp() {
      const box = $('whatsapp');
      const d = state.draft;
      const from = !!(d && d.source === 'whatsapp');
      box.hidden = !from;
      if (!from) { box.innerHTML = ''; placeWhatsapp(); return; }
      const words = waWords();
      const who = senderOf(d);
      const at = sentWhen(d.created_at);
      box.innerHTML = `<div class="ee-wa-head">${WA_ICON}<span>From WhatsApp${who ? ` · ${esc(who)}` : ''}${at ? ` · ${esc(at)}` : ''}</span></div>`
        + (words ? `<div class="ee-wa-text" data-ee="wa-text">${esc(words)}</div>` : '<div class="ee-wa-text ee-wa-none">Nothing was written with it.</div>')
        + '<div class="ee-wa-status" data-ee="wa-status" aria-live="polite" hidden></div>'
        + '<div class="ee-wa-actions">'
        + (words ? '<button type="button" class="ee-link" data-act="wa-more" hidden>Show all</button>' : '')
        + (!d.poster_path && words ? '<button type="button" class="ee-link" data-act="wa-read">Read them again</button>' : '')
        + '</div>';
      const more = box.querySelector('[data-act="wa-more"]');
      if (more) more.addEventListener('click', () => { box.querySelector('[data-ee="wa-text"]').classList.add('is-open'); more.hidden = true; });
      const again = box.querySelector('[data-act="wa-read"]');
      if (again) again.addEventListener('click', () => { if (!(state.read && state.read.active)) startRead(null); });
      placeWhatsapp();
      renderWhatsappStatus();
    }

    /**
     * The words to where they can be used: under the Description of the card
     * that is open (the only card, or the one tapped open), else first in the
     * cards' column. And each card's "Fill from WhatsApp" as its description
     * now stands. Called whenever a card is redrawn.
     */
    function placeWhatsapp() {
      const box = $('whatsapp');
      const cards = state.cards.filter(c => c.els);
      const open = !box.hidden
        ? cards.find(c => (!state.multi || c.open) && !c.els.body.hidden && !c.els.root.classList.contains('is-join'))
        : null;
      if (open) {
        if (box.parentElement !== open.els.descRow) open.els.descRow.append(box);
      } else {
        const main = el.querySelector('.ee-main');
        if (main.firstElementChild !== box) main.prepend(box);
      }
      // Long words fold to a few lines, with the way to see them all: measured where they now are.
      const text = box.querySelector('[data-ee="wa-text"]');
      const more = box.querySelector('[data-act="wa-more"]');
      if (text && more && !text.classList.contains('is-open')) {
        requestAnimationFrame(() => { more.hidden = text.scrollHeight <= text.clientHeight + 2; });
      }
      for (const c of cards) refreshWaFill(c, c === open);
    }

    /**
     * A card's "Fill from WhatsApp": offered where the words are shown and
     * the description is not already them. Over a description the read gave
     * it says Replace; just filled, it is Undo, until the box is typed in.
     */
    function refreshWaFill(card, shown) {
      const pill = card.els.waFill;
      if (!pill) return;
      const words = waDescription();
      const now = String(card.fields.description || '').trim();
      const undo = state.waUndo && state.waUndo.key === card.key && now === words ? state.waUndo : null;
      if (!undo && state.waUndo && state.waUndo.key === card.key) state.waUndo = null;
      pill.hidden = !shown || !words || card.publish.state === 'done' || (!undo && now === words);
      pill.querySelector('span').textContent = undo ? 'Undo' : now ? 'Replace with WhatsApp' : 'Fill from WhatsApp';
      pill.setAttribute('aria-label', undo ? 'Put back the description as it was'
        : now ? 'Replace the description with the words sent on WhatsApp' : 'Fill the description with the words sent on WhatsApp');
    }

    function fillFromWhatsapp(card) {
      const box = card.els.inputs.description;
      const words = waDescription();
      if (!box || !words) return;
      const was = box.value;
      const undo = state.waUndo && state.waUndo.key === card.key && was.trim() === words ? state.waUndo : null;
      const next = undo ? undo.was : words;
      state.waUndo = undo ? null : { key: card.key, was };
      box.value = next;
      onInput(card, 'description', next, true);
      flush(card);
    }

    /** The status line, in the WhatsApp box, when there is no poster panel to show it. */
    function renderWhatsappStatus() {
      const line = el.querySelector('[data-ee="wa-status"]');
      if (!line) return;
      const st = state.status || {};
      const show = !state.posterUrl && !!st.text;
      line.hidden = !show;
      line.textContent = show ? st.text : '';
      line.className = `ee-wa-status${st.tone ? ` ee-status-${st.tone}` : ''}`;
      const again = el.querySelector('[data-act="wa-read"]');
      if (again) again.hidden = !!(state.read && state.read.active) || !!(state.draft && state.draft.read_status === 'reading');
    }

    /**
     * A draft being read by somebody else's request — a poster forwarded on
     * WhatsApp, opened from the reply's link while it is still being read:
     * looked at every few seconds, and shown as soon as it is done.
     */
    function watchRead(id) {
      clearTimeout(state.watchTimer);
      let tries = 0;
      const tick = async () => {
        if (state.closed || !state.draft || state.draft.id !== id || (state.read && state.read.active)) return;
        const r = await http('GET', `/api/admin/drafts/${id}`);
        if (state.closed || !state.draft || state.draft.id !== id || (state.read && state.read.active)) return;
        if (r.ok && r.body.read_status !== 'reading') return loadDraft(id);
        // Four minutes: a programme read in the background (the server's
        // queue) takes one, and reading on from where it stops, more.
        if (++tries < 80) state.watchTimer = setTimeout(tick, 3000);
      };
      state.watchTimer = setTimeout(tick, 3000);
    }

    function takePending(card) {
      const p = card.pending;
      card.pending = {};
      return p;
    }

    // ── cards ──

    function newCard(extra = {}) {
      const card = {
        key: `c${state.nextKey++}`,
        id: null,
        fields: blankFields(),
        hints: { printed_weekday: null, year_printed: null },
        fromPoster: new Set(),
        notes: [],
        touched: new Set(),
        readFilling: new Set(),
        pending: {},
        timer: null,
        saving: null,
        saveState: '',
        candidates: null,
        candSeq: 0,
        open: false,
        publish: { state: 'idle', message: '' },
        els: null,
        // The card as the event card (refreshFace): which of its parts is
        // open to change, and the fields somebody has looked at since the
        // read, whose dots go grey.
        editing: null,
        typing: null,
        looked: new Set(),
        parts: {},
        ...extra,
      };
      state.cards.push(card);
      buildCard(card);
      return card;
    }

    function cardFromServer(card, row, { keepLocal = false } = {}) {
      card.id = row.id;
      const server = {
        title: row.title || '', feast: row.feast || '', occurrence: row.occurrence || '',
        date: row.date || '', end_date: row.end_date || '', start_time: row.start_time || '',
        end_time: row.end_time || '', event_type: row.event_type || '', description: row.description || '',
        languages: langsToText(row.languages), location_override: row.location_override || '',
        location_parish_id: row.location_parish_id || '',
        location_lat: row.location_lat != null ? row.location_lat : '', location_lng: row.location_lng != null ? row.location_lng : '',
        also_at: row.also_at || [], replaces: row.replaces || [], ask_reason: row.ask_reason || '',
        parish_scoped: row.parish_scoped == null ? null : row.parish_scoped ? 1 : 0,
        discard: row.discard == null ? null : row.discard ? 1 : 0,
        cancelled: row.cancelled == null ? null : Number(row.cancelled),
        host_parish_id: row.host_parish_id || '', host_event_id: row.host_event_id != null ? row.host_event_id : '',
        replace_poster_of: row.replace_poster_of != null ? row.replace_poster_of : '',
      };
      for (const f of Object.keys(server)) {
        // What a person changed and the server has not heard yet stays.
        if (keepLocal && (f in card.pending)) continue;
        card.fields[f] = server[f];
        setInput(card, f, server[f]);
      }
      // The picker shows what the server holds, unless a place is being chosen.
      if (card.venue && !('location_override' in card.pending) && !('location_parish_id' in card.pending)) {
        card.venue.set(placeOf(card.fields));
      }
      card.fromPoster = new Set((row.read_fields || []).filter(f => !(f in card.pending)));
      card.notes = (row.read_notes || []).filter(n => !(n.field in card.pending));
      card.hints = { printed_weekday: row.printed_weekday, year_printed: row.year_printed };
      card.readFilling = new Set();
    }

    const fieldId = (card, f) => `ee-${card.key}-${f}`;

    function buildCard(card) {
      const node = document.createElement('div');
      node.className = 'ee-card';
      node.dataset.eeCard = card.key;
      node.dataset.tfScope = '';
      const kinds = (window.AgoraEventTypes ? window.AgoraEventTypes.KINDS : [])
        .map(k => `<option value="${esc(k.id)}">${esc(k.label)}</option>`).join('');
      // A time is the app's quarter-hours (time-field.js), as the edit dialog
      // has it, wherever that is loaded; /admin keeps the system's picker.
      const timeInput = (f, label, extra) => (root.AgoraTimeField && root.AgoraTimeField.dress
        ? `<input type="hidden" id="${fieldId(card, f)}" data-ee-field="${f}" data-time-field data-tf-name="${f}" data-tf-label="${label}"${extra}>`
        : `<input type="time" id="${fieldId(card, f)}" data-ee-field="${f}">`);
      const row = (f, label, input, extra = '') =>
        `<div class="ee-row" data-row="${f}"><label for="${fieldId(card, f)}">${label}<span class="ee-mark" hidden>from poster</span></label>${input}<div class="ee-notes"></div>${extra}</div>`;
      // The row, and at its end the bin (Kevin, 3 Nov 2026): one tap marks the
      // card to be thrown away at Publish, greyed where it stands; another
      // keeps it. A card whose date has passed starts marked (discarding).
      node.innerHTML = `
        <div class="ee-sum-row">
          <button type="button" class="ee-sum" aria-expanded="false" aria-describedby="${fieldId(card, 'chips')}">
            <span class="ee-sum-when"><span class="ee-sum-time"></span><span class="ee-sum-day"></span></span>
            <span class="ee-sum-kind"></span>
            <span class="ee-sum-body">
              <span class="ee-sum-title"></span>
              <span class="ee-sum-feast"></span>
              <span class="ee-sum-foot"><span class="ee-chips" id="${fieldId(card, 'chips')}"></span><span class="ee-saved"></span></span>
            </span>
          </button>
          <button type="button" class="ee-bin" aria-pressed="false" aria-label="Discard this event">${BIN}</button>
        </div>
        <div class="ee-body">
          <!-- Another parish's event, this one taking part (refreshHost): first,
               since it says what publishing does with everything under it. -->
          <div class="ee-host" hidden>
            <div class="ee-host-what"></div>
            <!-- The poster the event on file has, beside this one (hostPostersHTML). -->
            <div class="ee-host-posters" hidden></div>
            <div class="ee-section-title">Check replaced services</div>
            <div class="ee-host-ask"></div>
            <div class="ee-host-notes"></div>
            <div class="ee-list" data-list="host-replaces"></div>
            <div class="ee-host-actions">
              <button type="button" class="pill-btn" data-act="none-replaced">Nothing is replaced</button>
              <button type="button" class="pill-btn" data-act="new-there" hidden></button>
              <button type="button" class="pill-btn" data-act="own"></button>
            </div>
          </div>
          <!-- A date the poster calls off (refreshCancel): before everything,
               since nothing under it is published while it stands. -->
          <div class="ee-cancel" hidden>
            <div class="ee-cancel-what"></div>
            <div class="ee-cancel-notes"></div>
            <div class="ee-cancel-actions">
              <button type="button" class="pill-btn pill-btn-danger" data-act="cancel-yes"></button>
              <button type="button" class="pill-btn" data-act="cancel-no">It is still on</button>
            </div>
          </div>
          <!-- A date of a regular service (refreshOccurrence): first, since it
               says where everything under it goes. The timetable's line, a
               link, and the date as its row in the feed will be, what it
               changes highlighted (Kevin, 5 Nov 2026, marking up the
               sentences it had). The link is the way out, and back. -->
          <div class="ee-occ" hidden>
            <div class="ee-occ-rule"></div>
            <button type="button" class="ee-occ-link" data-act="link" aria-pressed="true"></button>
            <div class="ee-occ-row"></div>
            <div class="ee-occ-what" hidden></div>
          </div>
          ${FACE ? `<!-- The card itself (Kevin, 19 Nov 2026; card-face.js): the
               event card's head, each part a button that opens its field
               under it, dotted in the colour of what the reader made of it.
               The fields below stay the form; refreshFace says which shows. -->
          <div class="ee-f cf-kind" data-f="kind"><span class="cf-kslot"></span></div>
          <h2 class="ee-f cf-title" data-f="title"></h2>
          <p class="ee-f cf-sub" data-f="feast"></p>
          <div class="ee-f cf-fact" data-f="date">${FACE.ICON.cal}<span class="cf-fact-t"></span></div>
          <div class="ee-f cf-fact" data-f="time">${FACE.ICON.clock}<span class="cf-fact-t"></span></div>
          <div class="ee-f cf-fact" data-f="where">${FACE.ICON.where}<span class="cf-fact-t"></span></div>
          <div class="ee-f cf-fact" data-f="languages">${FACE.ICON.chat}<span class="cf-fact-t"></span></div>
          <div class="ee-f cf-desc-from" data-f="descfrom" hidden>${WA_ICON}<span>From the WhatsApp message</span></div>
          <div class="ee-f cf-desc" data-f="description"></div>` : ''}
          ${row('title', 'Title', `<input id="${fieldId(card, 'title')}" data-ee-field="title" placeholder="Feast of the Dormition" autocomplete="off">`)}
          ${row('feast', 'Subtitle', `<input id="${fieldId(card, 'feast')}" data-ee-field="feast" placeholder="Optional — the saint or feast of the day, or the topic" autocomplete="off">`,
            '<div class="ee-hint" data-hint="feast"></div>')}
          <!-- Words that came by WhatsApp (renderWhatsapp) sit under this
               field's box, and its label line offers to fill it with them
               (Kevin, 10 Nov 2026: in place of "Copy the words"). -->
          <div class="ee-row" data-row="description">
            <div class="ee-row-head"><label for="${fieldId(card, 'description')}">Description<span class="ee-mark" hidden>from poster</span></label><span class="ee-row-pills">${waFillPillHTML()}</span></div>
            <textarea id="${fieldId(card, 'description')}" data-ee-field="description" rows="2" placeholder="Optional"></textarea>
            <div class="ee-notes"></div>
          </div>
          <div class="ee-row" data-row="event_type">
            <div class="ee-row-head"><label for="${fieldId(card, 'event_type')}">Kind<span class="ee-mark" hidden>from poster</span></label>${scopePillHTML()}</div>
            <select id="${fieldId(card, 'event_type')}" data-ee-field="event_type" data-kind-picker="buttons"><option value="">Choose a kind</option>${kinds}</select>
            <div class="ee-notes"></div>
          </div>
          ${row('languages', 'Languages', `<input id="${fieldId(card, 'languages')}" data-ee-field="languages" data-lang-picker data-lp-jurisdiction="${esc((state.parish && state.parish.jurisdiction) || '')}" autocomplete="off">`)}
          <div class="ee-row" data-row="date">
            <div class="ee-row-head"><label for="${fieldId(card, 'date')}">Date<span class="ee-mark" hidden>from poster</span></label><span class="ee-row-pills">${convertPillHTML()}${daysPillHTML()}</span></div>
            <input type="date" id="${fieldId(card, 'date')}" data-ee-field="date">
            <div class="ee-notes"></div>
          </div>
          <div class="ee-grid">
            ${row('start_time', 'Starts', timeInput('start_time', 'Starts', ''))}
            ${row('end_time', '<span data-ends-label>Ends</span>', timeInput('end_time', 'Ends', ' data-tf-optional data-tf-none="No end time" data-tf-near="start_time"'))}
          </div>
          <!-- One event over several days: Date's Multi day pill brings out its
               last day, and the end time above is the time it ends on that day. -->
          <div class="ee-multiday-row" hidden>
            ${row('end_date', 'Last day', `<input type="date" id="${fieldId(card, 'end_date')}" data-ee-field="end_date">`)}
          </div>
          <div class="ee-hint" data-hint="zone">${esc(tzHint())}</div>
          ${row('location_override', 'Where', `<input type="hidden" id="${fieldId(card, 'location_override')}" data-ee-field="location_override"><div data-ee-venue></div>`,
            '<div class="ee-hint">Another parish, or a place of its own with a pin — it shows on the map where it is held. The parish’s own address and pin are untouched.</div>')}
          <div class="ee-their" hidden>
            <button type="button" class="pill-btn" data-act="their"></button>
          </div>
          <details class="ee-combine">
            <summary>Include other parishes…</summary>
            <div class="ee-section-title">Also appears at</div>
            <div data-list="also"></div>
            <div class="ee-section-title">Replaces at those parishes</div>
            <div class="ee-list" data-list="replaces"><div class="ee-empty">Pick a date to see what it could replace</div></div>
            <div class="ee-hint">Whatever is ticked here stops being its own card and shows as a tombstone pointing at this event — nothing disappears.</div>
          </details>
          <div class="ee-ask" hidden>
            <div class="ee-ask-what"></div>
            <input data-ee-field="ask_reason" placeholder="Why — the owner reads this" autocomplete="off">
          </div>
          <div class="ee-card-error" hidden></div>
        </div>`;
      card.els = {
        root: node,
        sumRow: node.querySelector('.ee-sum-row'),
        sum: node.querySelector('.ee-sum'),
        bin: node.querySelector('.ee-bin'),
        time: node.querySelector('.ee-sum-time'),
        day: node.querySelector('.ee-sum-day'),
        kind: node.querySelector('.ee-sum-kind'),
        title: node.querySelector('.ee-sum-title'),
        feast: node.querySelector('.ee-sum-feast'),
        chips: node.querySelector('.ee-chips'),
        saved: node.querySelector('.ee-saved'),
        body: node.querySelector('.ee-body'),
        combine: node.querySelector('.ee-combine'),
        also: node.querySelector('[data-list="also"]'),
        repl: node.querySelector('[data-list="replaces"]'),
        ask: node.querySelector('.ee-ask'),
        askWhat: node.querySelector('.ee-ask-what'),
        err: node.querySelector('.ee-card-error'),
        zone: node.querySelector('[data-hint="zone"]'),
        feastHint: node.querySelector('[data-hint="feast"]'),
        cancel: node.querySelector('.ee-cancel'),
        cancelWhat: node.querySelector('.ee-cancel-what'),
        cancelNotes: node.querySelector('.ee-cancel-notes'),
        cancelYes: node.querySelector('[data-act="cancel-yes"]'),
        cancelNo: node.querySelector('[data-act="cancel-no"]'),
        occ: node.querySelector('.ee-occ'),
        occWhat: node.querySelector('.ee-occ-what'),
        occRule: node.querySelector('.ee-occ-rule'),
        occRow: node.querySelector('.ee-occ-row'),
        occLink: node.querySelector('.ee-occ-link'),
        host: node.querySelector('.ee-host'),
        hostWhat: node.querySelector('.ee-host-what'),
        hostPosters: node.querySelector('.ee-host-posters'),
        hostAsk: node.querySelector('.ee-host-ask'),
        hostNotes: node.querySelector('.ee-host-notes'),
        hostList: node.querySelector('[data-list="host-replaces"]'),
        noneReplaced: node.querySelector('[data-act="none-replaced"]'),
        ownBtn: node.querySelector('[data-act="own"]'),
        newThere: node.querySelector('[data-act="new-there"]'),
        their: node.querySelector('.ee-their'),
        theirBtn: node.querySelector('[data-act="their"]'),
        whereRow: node.querySelector('[data-row="location_override"]'),
        regular: node.querySelector('[data-act="regular"]'),
        descRow: node.querySelector('[data-row="description"]'),
        waFill: node.querySelector('[data-act="wa-fill"]'),
        scope: node.querySelector('[data-ee-scope]'),
        inputs: {},
      };
      card.els.scope.addEventListener('click', () => setScope(card, !scopedOf(card)));
      node.querySelectorAll('[data-ee-field]').forEach(inp => {
        const f = inp.dataset.eeField;
        card.els.inputs[f] = inp;
        const isText = TEXT_FIELDS.includes(f);
        inp.addEventListener(isText ? 'input' : 'change', () => onInput(card, f, inp.value, isText));
        if (isText) inp.addEventListener('blur', () => flush(card));
      });
      // Where: the venue picker (public/shared/venue-picker.js), writing the
      // card's four place fields as one.
      const vp = node.querySelector('[data-ee-venue]');
      card.venue = root.AgoraVenuePicker ? root.AgoraVenuePicker.mount(vp, {
        value: placeOf(card.fields),
        host: state.parish || {},
        parishes: opts.parishes || [],
        // Google Maps first (POST /api/admin/places), OpenStreetMap after.
        places: async (query, near) => {
          const r = await http('POST', '/api/admin/places', near ? { query, lat: near.lat, lng: near.lng } : { query });
          return r.body || { places: [] };
        },
        geocode: async (address, near) => {
          const r = await http('POST', '/api/admin/geocode', near ? { address, near } : { address });
          return r.ok && r.body && Number.isFinite(r.body.lat) ? { lat: r.body.lat, lng: r.body.lng } : null;
        },
        pickPin: opts.pickPin,
        onChange: (v) => onPlace(card, v),
      }) : null;
      card.els.multi = node.querySelector('[data-ee-multiday]');
      card.els.multiRow = node.querySelector('.ee-multiday-row');
      card.els.endsLabel = node.querySelector('[data-ends-label]');
      card.els.multi.addEventListener('click', () => {
        card.multi = !(card.multi || card.fields.end_date);
        refreshRegular(card);
        if (card.multi) {
          refreshMultiday(card);
          card.els.inputs.end_date.focus({ preventScroll: true });
        } else if (card.fields.end_date) {
          card.els.inputs.end_date.value = '';
          onInput(card, 'end_date', '', false);
        } else refreshMultiday(card);
      });
      card.els.sum.addEventListener('click', () => toggleCard(card));
      // A field shown on a collapsed card stays while it is being filled in,
      // and goes once it is left with nothing more to say (refreshPeek).
      card.els.body.addEventListener('focusout', () => setTimeout(() => refreshCard(card), 0));
      card.els.occLink.addEventListener('click', () => (card.fields.occurrence ? unlinkCard(card, { keep: true }) : relinkCard(card)));
      card.els.cancelYes.addEventListener('click', () => setCancelled(card, calledOff(card) === 2 ? 1 : 2));
      card.els.cancelNo.addEventListener('click', () => setCancelled(card, 0));
      card.els.noneReplaced.addEventListener('click', () => setList(card, 'replaces', []));
      card.els.ownBtn.addEventListener('click', () => unlinkHost(card));
      card.els.newThere.addEventListener('click', () => notThatOne(card));
      card.els.hostPosters.addEventListener('click', (ev) => {
        const pick = ev.target.closest('[data-pick]');
        if (pick) return pickPoster(card, pick.dataset.pick);
        const b = ev.target.closest('[data-cmp]');
        if (!b) return;
        if (b.dataset.cmp === 'mine') return viewPoster(0);
        const on = joined(card);
        const v = on && on.poster_path;
        if (!v) return;
        if (opts.openPoster && !isPdf(v)) opts.openPoster(v, 0);
        else window.open(coverOf(v), '_blank', 'noopener');
      });
      card.els.theirBtn.addEventListener('click', () => makeTheirs(card));
      card.els.regular.addEventListener('click', () => makeRegular(card));
      card.els.waFill.addEventListener('click', () => fillFromWhatsapp(card));
      card.els.combine.addEventListener('toggle', () => { if (card.els.combine.open) renderCombine(card); });
      card.els.bin.addEventListener('click', () => toggleDiscard(card));
      if (FACE) wireFace(card);
      $('cards').appendChild(node);
      for (const f of Object.keys(card.els.inputs)) setInput(card, f, card.fields[f]);
      refreshCard(card);
    }

    /** The card's four place fields, as the picker takes them. */
    function placeOf(f) {
      const n = (x) => (x === '' || x == null ? null : Number(x));
      return { location_parish_id: f.location_parish_id || null, location_override: f.location_override || null,
        location_lat: n(f.location_lat), location_lng: n(f.location_lng) };
    }

    /** A place chosen: all four fields, saved as one. */
    function onPlace(card, v) {
      for (const f of ['location_parish_id', 'location_override', 'location_lat', 'location_lng']) {
        card.fields[f] = v[f] == null ? '' : v[f];
        card.touched.add(f);
        card.fromPoster.delete(f);
        card.pending[f] = v[f] == null ? null : v[f];
      }
      card.notes = card.notes.filter(n => n.field !== 'location_override');
      if (card.publish.state !== 'refused') card.publish = { state: 'idle', message: '' };
      schedule(card, SAVE_DELAY);
      refreshCard(card);
      sync();
    }

    function setInput(card, f, v) {
      const inp = card.els && card.els.inputs[f];
      if (!inp) return;
      // Never under somebody's typing — but a field that merely has the focus
      // (the title does, on open) is still the read's to fill.
      if (inp === document.activeElement && card.touched.has(f)) return;
      if (inp.value !== String(v == null ? '' : v)) inp.value = v == null ? '' : v;
    }

    function onInput(card, f, value, isText) {
      card.fields[f] = value;
      card.touched.add(f);
      card.readFilling.delete(f);
      card.fromPoster.delete(f);
      card.notes = card.notes.filter(n => n.field !== f);
      // Whose event it is was matched on the date, the time and the name.
      if (card.fields.host_parish_id && (f === 'date' || f === 'start_time' || f === 'title')) card.rematch = true;
      if (f === 'date') {
        card.hints = { printed_weekday: null, year_printed: null };
        loadCandidates(card);
        // A programme's Sunday on another date is not that Sunday any more.
        if (card.unlinkedFrom && occDate(card.unlinkedFrom) !== value) card.unlinkedFrom = '';
        if (onBreak(card) && isDateValue(value)) {
          // A break's first day moved: still that service's break, from the new day.
          card.fields.occurrence = `${occOf(card.fields.occurrence)}:${value}`;
          card.touched.add('occurrence');
          card.pending.occurrence = card.fields.occurrence;
        } else if (card.fields.occurrence && occDate(card.fields.occurrence) !== value) {
          unlinkCard(card, { quiet: true });
          card.notes.push({ field: 'date', text: 'A new date, so this is an event of its own now — not a change to the regular service.' });
        }
      }
      card.pending[f] = toPatchValue(f, value);
      if (card.rematch && f !== 'date' && card.candidates) rematchHost(card);
      // An Other is the parish's own business until somebody says otherwise:
      // picking it turns the pill to Parish only, as the edit forms do.
      if (f === 'event_type' && value === 'other') {
        card.fields.parish_scoped = 1;
        card.touched.add('parish_scoped');
        card.pending.parish_scoped = 1;
      }
      // A refusal for scope is about the combine's targets, and stands until
      // they change (setList) — typing the reason it asks for must not clear
      // it, or the next press goes without the ask and is refused again.
      if (card.publish.state !== 'refused') card.publish = { state: 'idle', message: '' };
      schedule(card, isText ? SAVE_DELAY : 0);
      refreshCard(card);
      sync();
    }

    /**
     * Is the card Parish only? What its pill was tapped to; untapped, what
     * publishing does with it: a regular service's date is as its service
     * is, a one-off an Other is Parish only (createOneOff), anything else public.
     */
    function scopedOf(card) {
      const v = card.fields.parish_scoped;
      if (v != null && v !== '') return !!Number(v);
      const occ = card.fields.occurrence;
      if (occ) {
        const sv = isNewOcc(occ) ? linkedService(occ) : null;
        if (sv) return svcScoped(sv);
        const rule = ruleOf(occ);
        return !!(rule && rule.parish_scoped);
      }
      return card.fields.event_type === 'other';
    }
    function setScope(card, scoped) {
      card.fields.parish_scoped = scoped ? 1 : 0;
      card.touched.add('parish_scoped');
      card.pending.parish_scoped = card.fields.parish_scoped;
      if (card.publish.state !== 'refused') card.publish = { state: 'idle', message: '' };
      schedule(card, 0);
      refreshCard(card);
      sync();
    }

    /**
     * Does the card call its date off — a programme's "No Liturgy on the
     * 25th"? 1 as the poster was read, 2 once somebody has confirmed it here,
     * 0 otherwise (drafts.mjs CARD_FIELDS). Nothing publishes a 1: a false
     * cancellation keeps somebody from a service that is running.
     */
    const calledOff = (card) => Number(card.fields.cancelled) || 0;
    /**
     * Is the card a break — its service off for a stretch of days, read off a
     * notice ("a hiatus from 7 December, back in February")? Published as a
     * break on the service's whole line, never a one-off (event-checks.js).
     */
    const onBreak = (card) => !!(C && C.isBreak && C.isBreak(card.fields));
    const isDateValue = (v) => !!(C && C.isLocalDate(v));
    /** The rules a break takes off together: its service's line on the timetable (timetable-lines.js). */
    function breakRules(card) {
      const rule = ruleOf(card.fields.occurrence);
      if (!rule) return [];
      const TL = root.AgoraTimetableLines;
      const live = (state.rules || []).filter(r => r.active !== 0 && r.parish_id === rule.parish_id);
      const line = TL ? TL.linesOf(live, { today: today() }).find(l => l.ids.some(id => String(id) === String(rule.id))) : null;
      return line ? live.filter(r => line.ids.some(id => String(id) === String(r.id))) : [rule];
    }
    /** "Every day 8:50pm Small Compline - Online": the line a break is off on. */
    function breakLine(card) {
      const rules = breakRules(card);
      const TL = root.AgoraTimetableLines;
      if (!rules.length) return '';
      if (rules.length === 1 || !TL) return serviceLine(rules[0]);
      const r = rules[0];
      return [TL.dayList(rules.map(x => x.day_of_week)), timeRange(r.start_time, r.end_time), String(r.title || '').trim()]
        .filter(Boolean).join(' · ');
    }
    function setCancelled(card, v) {
      if (state.publishing || card.publish.state === 'done') return;
      card.fields.cancelled = v;
      card.touched.add('cancelled');
      card.pending.cancelled = v;
      card.publish = { state: 'idle', message: '' };
      schedule(card, 0);
      refreshCard(card);
      sync();
    }

    /**
     * The box at the top of a card that calls its date off: what the poster
     * calls off, and the two answers. Confirm is its own tap on its own card,
     * never part of Publish all: Cancel and a read are both things that can
     * be wrong, and this is both at once. What it calls off is a date of a
     * service, or one of the parish's own one-offs on file (a retreat
     * "postponed"); anything else has nothing on file to cancel, and says
     * only that (Kevin, 3 Dec 2026).
     */
    function refreshCancel(card) {
      const c = calledOff(card);
      card.els.cancel.hidden = !c;
      const occ = card.fields.occurrence;
      const here = !occ && hereOnFile(card);
      // Only on something on file: otherwise the card is an event again,
      // with every field its own (event-editor.css .is-cancel).
      card.els.root.classList.toggle('is-cancel', c > 0 && (!!occ || here));
      card.els.root.classList.toggle('is-cancel-sure', c === 2);
      card.els.root.classList.toggle('is-break', onBreak(card));
      if (!c) return;
      const service = occ ? (isNewOcc(occ) ? linkedService(occ) : ruleOf(occ)) : null;
      const on = here ? joined(card) : null;
      const name = on ? `${onFileTime(card, on)} ${String(on.title || '').trim()}`
        : String((service && service.title) || card.fields.title || '').trim() || 'this service';
      const day = card.fields.date ? dateLabel(card.fields.date) : 'that day';
      const busy = !!state.publishing || card.publish.state === 'done';
      // What the read said of the match itself (drafts.mjs matchOccurrences).
      // A break's also says how its days were read: an end printed only as a
      // month ("back February"), or a last one held before the first day off.
      const noteFields = onBreak(card) ? ['cancelled', 'date', 'end_date'] : ['cancelled'];
      card.els.cancelNotes.innerHTML = occ ? card.notes.filter(n => noteFields.includes(n.field))
        .map(n => `<div class="ee-note ee-note-read">${esc(n.text)}</div>`).join('') : '';
      card.els.cancelYes.hidden = !(occ || here);
      card.els.cancelYes.disabled = busy;
      card.els.cancelNo.disabled = busy;
      card.els.cancelYes.setAttribute('aria-pressed', String(c === 2));
      // A break: the service off for its days, and confirmed only here. Not
      // one after all, it is nothing to publish: the bin discards it.
      const brk = onBreak(card);
      card.els.cancelNo.hidden = brk;
      if (brk) {
        const from = dateLabel(card.fields.date), to = dateLabel(card.fields.end_date);
        const n = breakRules(card).length;
        const every = n > 1 ? `every day of ${esc(name)} on the timetable` : esc(name);
        card.els.cancelWhat.innerHTML = c === 2
          ? `<b>On a break.</b> Publishing shows ${every}, ${esc(from)} to ${esc(to)}, as a break${String(card.fields.description || '').trim() ? ', with the description below as the reason' : ''}, and the timetable says when it is back.`
          : `<b>The ${state.draft && state.draft.poster_path ? 'poster' : 'message'} puts ${esc(name)} on a break, ${esc(from)} to ${esc(to)}.</b>`;
        card.els.cancelYes.textContent = c === 2 ? 'Undo' : 'Confirm the break';
        return;
      }
      if (!occ && !here && isDateValue(card.fields.end_date) && !card.unlinkedFrom) {
        // Days off, and no service on file here to be off from: at no parish
        // yet (an owner's forward), or not one of this parish's services.
        const nowhere = !state.parish || state.parish.id === '_unassigned';
        card.els.cancelWhat.innerHTML = `<b>A break, ${esc(dateLabel(card.fields.date))} to ${esc(dateLabel(card.fields.end_date))}</b>, and ${nowhere
          ? 'no parish chosen yet. Choose whose service it is.' : 'no service on file here to put it on.'}`;
      } else if (!occ && !here) {
        card.els.cancelWhat.innerHTML = card.unlinkedFrom
          ? '<b>Called off.</b> Link it to its service again below to cancel that date.'
          : '<b>Called off</b>, and nothing on file to cancel.';
      } else if (c === 2) {
        card.els.cancelWhat.innerHTML = `<b>Cancelled.</b> Publishing marks ${esc(name)}, ${esc(day)} cancelled. It stays on the page, struck through${String(card.fields.description || '').trim() ? ', with the description below as its message' : ''}.`;
        card.els.cancelYes.textContent = 'Undo';
      } else {
        card.els.cancelWhat.innerHTML = `<b>The poster calls off ${esc(name)}, ${esc(day)}.</b>`;
        card.els.cancelYes.textContent = 'Confirm: it is cancelled';
      }
    }

    /** The rule on file a card is a date of, or null. */
    const ruleOf = (occ) => (occ && !isNewOcc(occ)
      ? (state.rules || []).find(r => String(r.id) === occOf(occ)) || null : null);
    /** Which of the read's services a "new:<key>:date" card is a date of: its index, or -1. */
    const linkedIndex = (occ) => (isNewOcc(occ)
      ? state.services.findIndex(sv => sv.key && `new:${sv.key}` === occOf(occ)) : -1);
    const linkedService = (occ) => state.services[linkedIndex(occ)] || null;

    /**
     * A card matched to a regular service, made an event of its own. By its
     * link (`keep`), it remembers the service, and the link puts it back; a
     * new date or another parish is not that service's any more.
     */
    function unlinkCard(card, { quiet = false, keep = false } = {}) {
      if (!card.fields.occurrence) return;
      card.unlinkedFrom = keep ? card.fields.occurrence : '';
      card.fields.occurrence = '';
      card.touched.add('occurrence');
      card.pending.occurrence = null;
      if (!quiet) {
        card.publish = { state: 'idle', message: '' };
        schedule(card, 0);
        refreshCard(card);
        sync();
        renderSign();
      }
    }

    /** Its link undone, put back: onto the rule its service became, if that has been added since. */
    function relinkCard(card) {
      let occ = card.unlinkedFrom;
      if (!occ || card.publish.state === 'done') return;
      if (isNewOcc(occ) && root.AgoraSigns && state.rules) {
        const row = root.AgoraSigns.compareSign(state.services, state.rules, today()).rows[linkedIndex(occ)];
        if (row && row.status === 'on_file' && row.rule) occ = `${row.rule.id}:${occDate(occ)}`;
      }
      card.unlinkedFrom = '';
      card.fields.occurrence = occ;
      card.touched.add('occurrence');
      card.pending.occurrence = occ;
      card.publish = { state: 'idle', message: '' };
      schedule(card, 0);
      refreshCard(card);
      sync();
      renderSign();
    }

    // ── another parish's event, this one taking part ──
    //
    // A venue naming a parish on file makes the card that parish's event
    // (drafts.mjs placeHosts): the one of theirs already on file, which
    // publishing adds this parish to, or a new one there. Either way the card
    // asks what it replaces here — Kevin's "check replaced services" (3 Nov
    // 2026): St Andrew, Gladesville closed for St Nectarios, Burwood's feast.

    const nameOf = (pid) => { const p = parishById(pid); return p ? p.name : 'another parish'; };

    /** The read's note that nothing has been said about what it replaces yet. */
    const PROMPT = /^Check replaced services/;

    /**
     * Is "Check replaced services" still to answer? Until somebody ticks,
     * unticks or says nothing is — and only while there is something of this
     * parish's that day to tick (or the list has not loaded yet to say so).
     */
    function hostPending(card) {
      if (hereOnFile(card)) return false;
      if (!card.fields.host_parish_id || !card.notes.some(n => n.field === 'replaces')) return false;
      if (card.candidates == null) return isDate(card.fields.date);
      return card.candidates.some(e => e.parish_id === state.parish.id && String(e.id) !== String(card.fields.host_event_id || ''))
        || card.fields.replaces.length > 0;
    }

    /**
     * One of this parish's own one-offs already on file (drafts.mjs
     * matchOnFile): publishing fills it in rather than making a second.
     */
    const hereOnFile = (card) => !!card.fields.host_event_id && !!state.parish
      && card.fields.host_parish_id === state.parish.id;

    /** Their one-off on file that this card is (event-checks.js sameEventOnFile), from the day's candidates. */
    function onFileAt(card) {
      const hid = card.fields.host_parish_id;
      if (!hid || !C || !C.sameEventOnFile || !isDate(card.fields.date)) return null;
      const z = (parishById(hid) || {}).timezone || zone();
      const time = new Intl.DateTimeFormat('en-GB', { timeZone: z, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: z });
      const theirs = (card.candidates || [])
        .filter(e => e.parish_id === hid && /^\d+$/.test(String(e.id)))
        .filter(e => day.format(new Date(e.start_utc)) === card.fields.date)
        .map(e => ({ ...e, time: time.format(new Date(e.start_utc)) }));
      return C.sameEventOnFile(card.fields, theirs);
    }

    /** Matched again once the date, time or title it was matched on changes. */
    function rematchHost(card) {
      card.rematch = false;
      if (!card.fields.host_parish_id || card.candidates == null) return;
      const hit = onFileAt(card);
      const v = hit == null ? '' : Number(hit);
      if (String(v) === String(card.fields.host_event_id)) return;
      // This parish's own, and no longer like the one on file: just its own
      // new event, not "its own, to add at itself".
      if (v === '' && hereOnFile(card)) { forgetOnFile(card); return; }
      card.fields.host_event_id = v;
      card.touched.add('host_event_id');
      card.pending.host_event_id = toPatchValue('host_event_id', v);
      schedule(card, 0);
    }

    /** Not the one on file here after all: the card is this parish's own new event. */
    function forgetOnFile(card) {
      for (const f of ['host_parish_id', 'host_event_id']) {
        card.fields[f] = '';
        card.touched.add(f);
        card.pending[f] = null;
      }
      card.notes = card.notes.filter(n => n.field !== 'host_event_id');
      card.rematch = false;
      schedule(card, 0);
    }

    /** The event of theirs on file the card joins, as the candidates list it. */
    const joined = (card) => (card.candidates || []).find(e => String(e.id) === String(card.fields.host_event_id)) || null;
    /** "9:00 am", on its parish's clock. */
    const onFileTime = (card, on) => new Intl.DateTimeFormat('en-AU', {
      timeZone: (parishById(card.fields.host_parish_id) || {}).timezone || zone(), hour: 'numeric', minute: '2-digit',
    }).format(new Date(on.start_utc));

    /** The draft's poster, or the pictures on their way to being it: '' for none. */
    const draftPoster = () => (state.draft && state.draft.poster_path) || state.posterUrl || '';

    /** A box drawn again, its pictures kept (shared/morph.js) where the page has it. */
    function paintBox(box, html) {
      if (root.AgoraMorph) return root.AgoraMorph.morph(box, html);
      if (box.dataset.painted !== html) { box.innerHTML = html; box.dataset.painted = html; }
    }

    /**
     * The poster the event on file has, beside this one, to compare before
     * publishing (Kevin, 1 Dec 2026: "I'd like the poster that is already on
     * file to be shown so I can compare"). Each says what becomes of it, and
     * each opens full size. Another parish's event stays as they have it
     * (admin.mjs publishJoin). This parish's own, when it has a poster, keeps
     * the one a person picks ("Let me pick on the card", the same day): a tap
     * on a poster picks it, the one on file until somebody taps the draft's
     * (`replace_poster_of`, publishOnFile), and its corner button opens it
     * full size. '' when there is nothing to set side by side.
     */
    function hostPostersHTML(card, on, here) {
      const mine = draftPoster();
      const theirs = on ? String(on.poster_path || '') : '';
      if (!on || (!mine && !theirs)) return '';
      const n = (v) => (AP() ? AP().markHTML(v) : '');
      const choose = here && !!mine && !!theirs;
      const useMine = choose && posterPicked(card);
      const fig = (key, label, fate, pic, aria) => {
        const picked = choose && (key === 'mine') === useMine;
        const cls = `ee-cmp${choose ? (picked ? ' is-picked' : ' is-off') : ''}`;
        if (!pic) return `<figure class="${cls}" data-key="${key}"><div class="ee-cmp-none">No poster</div><figcaption><b>${esc(label)}</b><span>${esc(fate)}</span></figcaption></figure>`;
        const img = `<img src="${esc(pic.src)}" alt="">${pic.mark}`;
        const body = choose
          ? `<div class="ee-cmp-frame"><button type="button" class="ee-cmp-pic" data-pick="${key}" aria-pressed="${picked}" aria-label="${esc(aria)}: keep this one">${img}<span class="ee-cmp-tick" aria-hidden="true">${TICK}</span></button><button type="button" class="ee-cmp-zoom" data-cmp="${key}" aria-label="${esc(aria)}, full size">${ZOOM}</button></div>`
          : `<button type="button" class="ee-cmp-pic" data-cmp="${key}" aria-label="${esc(aria)}, full size">${img}</button>`;
        return `<figure class="${cls}" data-key="${key}">${body}<figcaption><b>${esc(label)}</b><span>${esc(fate)}</span></figcaption></figure>`;
      };
      const onFile = fig('theirs', 'On file',
        !theirs ? 'None yet' : choose && useMine ? 'Replaced' : 'Kept',
        theirs ? { src: thumbOf(theirs), mark: n(theirs) } : null, 'The poster on file');
      const ours = mine ? fig('mine', 'This poster',
        choose ? (useMine ? 'Goes on it' : 'Not added') : here && !theirs ? 'Added to it' : 'Not added',
        { src: thumbOf(mine), mark: isPdf(mine) ? '' : n(mine) }, 'This poster') : '';
      const hint = choose ? '<div class="ee-cmp-hint">Tap the one to keep.</div>' : '';
      return onFile + ours + hint;
    }

    /** The draft's poster picked over the one on file, for the event the card is now. */
    const posterPicked = (card) => !!card.fields.host_event_id
      && String(card.fields.replace_poster_of) === String(card.fields.host_event_id);

    /** A tap on one of the two: the one on file stays, or the draft's goes on in its place. */
    function pickPoster(card, key) {
      if (state.publishing || card.publish.state === 'done') return;
      const v = key === 'mine' ? Number(card.fields.host_event_id) : '';
      if (String(v) === String(card.fields.replace_poster_of)) return;
      card.fields.replace_poster_of = v;
      card.touched.add('replace_poster_of');
      card.pending.replace_poster_of = toPatchValue('replace_poster_of', v);
      schedule(card, 0);
      refreshCard(card);
      sync();
    }

    function refreshHost(card) {
      const hid = card.fields.host_parish_id;
      const own = state.parish ? state.parish.name : 'this parish';
      // Where names another parish and nothing says whose event it is yet: one
      // tap makes it theirs, as a read of the same words would have.
      const venue = !hid && card.fields.location_parish_id && (!state.parish || card.fields.location_parish_id !== state.parish.id)
        ? card.fields.location_parish_id : null;
      card.els.their.hidden = !venue || !!card.fields.occurrence || card.publish.state === 'done';
      if (venue) card.els.theirBtn.textContent = `It is ${nameOf(venue)}’s event — ${own} takes part`;
      // Its own on file, called off: the box that asks about that says it all.
      card.els.host.hidden = !hid || (hereOnFile(card) && !!calledOff(card));
      card.els.whereRow.hidden = !!hid;
      // Joining one on file publishes none of the card's words: they go, and
      // what it was matched on (the date and times) stays.
      card.els.root.classList.toggle('is-join', !!(hid && card.fields.host_event_id));
      // Its own, on file: nothing to take part in and nothing it replaces.
      const here = hereOnFile(card);
      card.els.root.classList.toggle('is-here', here);
      card.els.newThere.hidden = !(hid && card.fields.host_event_id) || !may('event.edit', hid);
      if (!hid) return;
      const name = nameOf(hid);
      const on = joined(card);
      const when = on ? onFileTime(card, on) : '';
      // One line each (Kevin, 3 Dec 2026): whose it is, and what Publish does.
      // The poster: one on file stays unless the draft's is picked over it
      // (hostPostersHTML shows the two).
      const mine = !!draftPoster();
      const theirs = !!(on && on.poster_path);
      card.els.hostWhat.innerHTML = here
        ? `On file${on ? `: <b>${esc(when)} ${esc(on.title)}</b>` : ''}. ${!mine ? 'Publishing fills in what it lacks.'
          : !theirs ? 'Publishing adds this poster to it.'
            : posterPicked(card) ? 'Publishing puts this poster on it in place of its own.' : 'Publishing keeps its own poster.'}`
        : card.fields.host_event_id
        ? `On file at <b>${esc(name)}</b>${on ? `: <b>${esc(when)} ${esc(on.title)}</b>` : ''}. Publishing adds ${esc(own)} as taking part.`
        : !may('event.edit', hid)
          ? `<b>${esc(name)}</b>’s event, and not one of your parishes: make it ${esc(own)}’s own, held there, or ask whoever edits ${esc(name)}.`
          : `<b>${esc(name)}</b>’s event, not on file there. Publishing adds it there, with ${esc(own)} taking part.`;
      const pics = card.fields.host_event_id ? hostPostersHTML(card, on, here) : '';
      card.els.hostPosters.hidden = !pics;
      paintBox(card.els.hostPosters, pics);
      card.els.hostAsk.textContent = `Does it replace anything at ${own} that day?`;
      card.els.hostNotes.innerHTML = card.notes
        .filter(n => (n.field === 'replaces' && !PROMPT.test(n.text)) || n.field === 'host_parish_id'
          // The read's "Already on file here: …" says what the line above does, once it has the event.
          || (n.field === 'host_event_id' && !(on && /^Already on file/.test(n.text))))
        .map(n => `<div class="ee-note ee-note-read">${esc(n.text)}</div>`).join('');
      card.els.noneReplaced.hidden = !hostPending(card) || card.fields.replaces.length > 0;
      card.els.ownBtn.textContent = `Make it ${own}’s own event instead`;
      card.els.newThere.textContent = here ? 'Not that one — add it as a new event' : `Not that one — add it at ${name} as a new event`;
      if (card.candidates == null) { if (isDate(card.fields.date) && !card.loadingCands) { card.loadingCands = true; loadCandidates(card).finally(() => { card.loadingCands = false; }); } }
      else renderReplaces(card);
    }

    /**
     * Not theirs after all: this parish's own event, held at their church —
     * what the read made of it before (Kevin, 3 Nov 2026), with the place as
     * the parish it names rather than its words. Ticks of their services go:
     * this parish's event stands in for nothing of theirs unless they are
     * ticked under "Also appears at".
     */
    function unlinkHost(card) {
      const hid = card.fields.host_parish_id;
      if (!hid) return;
      const of = parishOfTarget(card);
      for (const f of ['host_parish_id', 'host_event_id']) {
        card.fields[f] = '';
        card.touched.add(f);
        card.pending[f] = null;
      }
      card.notes = card.notes.filter(n => n.field !== 'host_parish_id');
      setList(card, 'replaces', card.fields.replaces.filter(id => of(id) !== hid));
      if (card.venue) card.venue.set({ location_parish_id: hid, location_override: null, location_lat: null, location_lng: null });
      onPlace(card, { location_parish_id: hid, location_override: null, location_lat: null, location_lng: null });
    }

    /** Matched to the wrong event of theirs: a new one there instead, with this card's words. */
    function notThatOne(card) {
      if (!card.fields.host_event_id) return;
      if (hereOnFile(card)) forgetOnFile(card);
      else {
        card.fields.host_event_id = '';
        card.touched.add('host_event_id');
        card.pending.host_event_id = null;
        card.rematch = false;
      }
      if (card.publish.state !== 'refused') card.publish = { state: 'idle', message: '' };
      schedule(card, 0);
      refreshCard(card);
      sync();
    }

    /** "It is their event": the parish Where names hosts it, and this one takes part. */
    async function makeTheirs(card) {
      const hid = card.fields.location_parish_id;
      if (!hid || card.fields.host_parish_id) return;
      card.fields.host_parish_id = hid;
      card.touched.add('host_parish_id');
      card.pending.host_parish_id = hid;
      // Their church is where it is: the event is theirs, at home.
      if (card.venue) card.venue.set({ location_parish_id: null, location_override: null, location_lat: null, location_lng: null });
      onPlace(card, { location_parish_id: null, location_override: null, location_lat: null, location_lng: null });
      // The Worker asks the same when it saves this (drafts.mjs updateCard).
      if (!card.notes.some(n => n.field === 'replaces')) card.notes.push({ field: 'replaces', text: 'Check replaced services.' });
      if (card.candidates == null) await loadCandidates(card);
      rematchHost(card);
      schedule(card, 0);
      refreshCard(card);
      sync();
    }

    function setList(card, f, list, { answer = true } = {}) {
      card.fields[f] = list;
      card.touched.add(f);
      // Ticked or unticked, it is a person's answer now (as on the Worker,
      // updateCard) — not a stale tick the list let go of by itself.
      if (answer) {
        card.fromPoster.delete(f);
        card.notes = card.notes.filter(n => n.field !== f);
      }
      card.pending[f] = toPatchValue(f, list);
      card.publish = { state: 'idle', message: '' };
      schedule(card, 0);
      refreshAsk(card);
      refreshCard(card);
    }

    // ── autosave ──

    function schedule(card, delay) {
      clearTimeout(card.timer);
      card.timer = setTimeout(() => save(card), delay);
    }

    function flush(card) {
      clearTimeout(card.timer);
      return save(card);
    }

    function flushAll() {
      return Promise.all(state.cards.map(c => flush(c)));
    }

    function setSaved(card, s, message = '') {
      card.saveState = s;
      if (!card.els) return;
      card.els.saved.textContent = s === 'saving' ? 'Saving…' : s === 'saved' ? 'Saved ✓' : s === 'error' ? 'Not saved' : '';
      card.els.saved.className = `ee-saved${s === 'error' ? ' ee-saved-bad' : s === 'saved' ? ' ee-saved-ok' : ''}`;
      card.els.err.textContent = message;
      card.els.err.hidden = !message;
    }

    async function save(card) {
      // One save per card at a time, in order: two in flight could land the
      // older value of a field last.
      while (card.saving) await card.saving;
      if (!Object.keys(card.pending).length) return;
      // A card the read is still filling gets its id with the read's result;
      // what was typed into it waits for that and goes then.
      if (!card.id && card.provisional) return;
      card.saving = (async () => {
        setSaved(card, 'saving');
        if (!state.draft) {
          const ok = await ensureDraft();
          if (!ok || card.id || !Object.keys(card.pending).length) { if (ok) setSaved(card, 'saved'); return; }
        }
        const patch = takePending(card);
        let r;
        if (card.id) r = await http('PATCH', `/api/admin/draft-events/${card.id}`, patch);
        else {
          r = await http('POST', `/api/admin/drafts/${state.draft.id}/events`, patch);
          if (r.ok) card.id = r.body.id;
        }
        if (r.ok) return setSaved(card, 'saved');
        if (r.status === 400 && r.body && r.body.field) {
          // A value the Worker will never take: say so rather than retry it forever.
          delete patch[r.body.field];
          Object.assign(card.pending, patch, card.pending);
          return setSaved(card, 'error', r.body.error);
        }
        Object.assign(card.pending, patch, card.pending);
        setSaved(card, 'error', r.status === 404 ? 'This draft is gone — published or discarded elsewhere.'
          : 'Not saved yet — check the connection; it will try again on the next change.');
      })();
      try { await card.saving; } finally { card.saving = null; }
      if (Object.keys(card.pending).length && card.saveState !== 'error') schedule(card, SAVE_DELAY);
    }

    // ── showing a card ──

    // The kinds that are services (timetable.js isService): the ones a
    // language is asked of, and must be for a one-off (event-checks.js).
    const SERVICE_KINDS = new Set(['liturgy', 'prayer', 'feast', 'vespers', 'matins']);
    // A phone or a tablet: no field focused unasked, which would bring the keyboard up over the form.
    const touchFirst = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

    function checksFor(card) {
      if (!C) return [];
      return C.checkDraftEvent({ ...card.fields, ...card.hints, parish_id: state.parish ? state.parish.id : '' }, { today: today() });
    }

    /** Nothing typed and nothing read: too early to say what is missing. */
    const isPristine = (card) => !Object.values(card.fields).some(v => (Array.isArray(v) ? v.length : String(v || '').trim()));

    function refreshCard(card) {
      if (!card.els) return;
      const checks = isPristine(card) ? [] : checksFor(card);
      const thisYear = +today().slice(0, 4);
      const s = summaryParts(card.fields, { thisYear });
      const none = (what) => `<span class="ee-sum-none">${what}</span>`;
      card.els.sum.setAttribute('aria-label', summaryLine(card.fields, { thisYear }));
      card.els.time.innerHTML = s.time ? `${esc(s.time)}<span class="ee-sum-mer">${s.ampm}</span>` : none('No time');
      card.els.day.innerHTML = s.day ? esc(s.day) : none('No date');
      card.els.title.innerHTML = s.title ? esc(s.title) : none('Untitled');
      card.els.feast.textContent = s.feast;
      card.els.feast.hidden = !s.feast;
      const T = root.AgoraEventTypes;
      const kind = card.fields.event_type;
      const label = kind ? kindLabel(kind) : 'No kind yet';
      const col = T && kind ? T.kindColors(kind, typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches) : null;
      card.els.kind.textContent = kind ? label.charAt(0) : '?';
      card.els.kind.title = label;
      card.els.kind.style.cssText = col ? `--k-bg:${col.bg};--k-fg:${col.fg}` : '';
      const scoped = scopedOf(card);
      paintScope(card.els.scope, scoped);
      const binned = discarding(card);
      card.els.root.classList.toggle('is-discard', binned);
      card.els.bin.setAttribute('aria-pressed', String(binned));
      card.els.bin.setAttribute('aria-label', binned ? 'Keep this event' : 'Discard this event');
      card.els.bin.title = binned ? 'Marked to discard — tap to keep it' : 'Discard this event';
      // Marked, a card says so and why, and nothing else: what it is missing
      // no longer matters, as it will not be published.
      card.els.chips.innerHTML = binned
        ? `<span class="ee-chip ee-chip-gone">${hasPassed(card) ? 'date has passed · ' : ''}to discard</span>`
        : (calledOff(card) === 2 && card.fields.occurrence ? `<span class="ee-chip ee-chip-gone">${onBreak(card) ? 'a break' : 'cancels this date'}</span>` : '')
        + (card.fields.occurrence ? `<span class="ee-chip ee-chip-occ">${isNewOcc(card.fields.occurrence) ? 'new on the timetable' : 'on the timetable'}</span>` : '')
        + (hereOnFile(card) ? '<span class="ee-chip ee-chip-occ">on file here</span>'
          : card.fields.host_parish_id ? `<span class="ee-chip ee-chip-occ">${card.fields.host_event_id ? 'taking part' : 'to add'} at ${esc(nameOf(card.fields.host_parish_id))}</span>` : '')
        + (hostPending(card) ? '<span class="ee-chip ee-chip-warn">check replaced services</span>' : '')
        + (scoped ? '<span class="ee-chip ee-chip-scope">parish only</span>' : '')
        + checks
        .filter(c => c.level !== 'info' || c.field === 'date')
        // Drawn as the card, its parts' dots say what is missing (refreshFace).
        .filter(c => !FACE || !FACE_FIELDS.has(c.field))
        .map(c => `<span class="ee-chip ee-chip-${c.level}">${esc(chipText(c))}</span>`).join('')
        // A language the reader suggested, the poster saying none (drafts.mjs
        // suggestLanguages): the note is on the field, the chip on the row.
        + (!FACE && card.notes.some(n => n.field === 'languages') ? '<span class="ee-chip ee-chip-warn">check the language</span>' : '')
        + (card.publish.state === 'refused' ? '<span class="ee-chip ee-chip-warn">needs an owner</span>' : '')
        + (card.publish.state === 'error' ? '<span class="ee-chip ee-chip-block">not published</span>' : '');
      for (const [f, inp] of Object.entries(card.els.inputs)) {
        const rowEl = inp.closest('.ee-row');
        if (!rowEl) continue;
        rowEl.querySelector('.ee-mark').hidden = !card.fromPoster.has(f);
        const notes = rowEl.querySelector('.ee-notes');
        const mine = checks.filter(c => c.field === f);
        const read = card.notes.filter(n => n.field === f);
        notes.innerHTML = mine.map(c => `<div class="ee-note ee-note-${c.level}">${esc(c.text)}</div>`).join('')
          + read.map(n => `<div class="ee-note ee-note-read">${esc(n.text)}</div>`).join('');
      }
      if (card.publish.message) {
        card.els.err.textContent = card.publish.message;
        card.els.err.hidden = false;
      }
      // Only a service is held in a language; for any other kind the row goes.
      const langRow = card.els.root.querySelector('[data-row="languages"]');
      if (langRow) langRow.hidden = (!!card.fields.event_type && !SERVICE_KINDS.has(card.fields.event_type)) || !!card.fields.host_event_id;
      refreshCancel(card);
      refreshOccurrence(card);
      refreshHost(card);
      refreshRegular(card);
      refreshMultiday(card);
      const single = !state.multi;
      card.els.sumRow.hidden = single;
      card.els.sum.setAttribute('aria-expanded', String(single || card.open));
      card.els.root.classList.toggle('is-open', single || card.open);
      const peek = !single && !card.open && !binned && refreshPeek(card, checks);
      card.els.root.classList.toggle('is-peek', peek);
      card.els.body.hidden = !single && !card.open && !peek;
      card.els.root.classList.toggle('is-published', card.publish.state === 'done');
      if (FACE) {
        // Open, the card is drawn as the event card; shut, as its row.
        card.els.root.classList.toggle('is-face', (single || card.open) && !peek);
        if (!(single || card.open) && card.editing) card.editing = null;
        refreshFace(card, checks);
      }
      refreshAsk(card);
      placeWhatsapp();
    }

    // ── the card as the event card (card-face.js) ──
    //
    // The head of the event card, each part a button: the kind's pill, the
    // title, the subtitle, the day, the time, the place, the languages and
    // the words. Tapped, a part opens its field right under it (the time its
    // Starts and Ends, with what the reader said of it), or for the kind a
    // menu; the title, subtitle and words are typed where they stand. Every
    // part is dotted in the colour of what the reader made of it.

    /** The fields each part opens, and the form's boxes that change them (wireFace). */
    const GROUP_FIELDS = {
      title: ['title'], feast: ['feast'], description: ['description'], date: ['date', 'end_date'],
      time: ['start_time', 'end_time'], where: ['location_override', 'location_parish_id', 'location_lat', 'location_lng'],
      languages: ['languages'],
    };
    const GROUP_OF = { title: 'title', feast: 'feast', description: 'description', date: 'date',
      start_time: 'time', end_time: 'time', where: 'where', languages: 'languages' };
    /** Which part says a field's colour. */
    const PART_OF = { title: 'title', feast: 'feast', description: 'description', date: 'date', end_date: 'date',
      start_time: 'start', end_time: 'end', location_override: 'where', location_parish_id: 'where',
      location_lat: 'where', location_lng: 'where', languages: 'languages', event_type: 'kind' };

    function wireFace(card) {
      const node = card.els.root;
      const q = (f) => node.querySelector(`.ee-f[data-f="${f}"]`);
      const row = (f) => node.querySelector(`.ee-row[data-row="${f}"]`);
      card.els.face = { kind: q('kind'), kslot: node.querySelector('.cf-kslot'), title: q('title'), feast: q('feast'),
        date: q('date'), time: q('time'), where: q('where'), languages: q('languages'),
        descfrom: q('descfrom'), description: q('description') };
      // Public / Parish only beside the kind's pill, where the card says it.
      card.els.face.kind.append(card.els.scope);
      card.els.groups = {
        title: [row('title')], feast: [row('feast')], description: [card.els.descRow],
        date: [row('date'), card.els.multiRow], time: [node.querySelector('.ee-grid'), card.els.zone],
        where: [card.els.whereRow], languages: [row('languages')],
      };
      node.addEventListener('click', (e) => {
        const b = e.target.closest('[data-face]');
        if (!b || !node.contains(b)) return;
        e.preventDefault();
        openFace(card, b.dataset.face, b);
      });
      // A title or subtitle typed in place is done on Return; anything left
      // open closes when somewhere else on the card is tapped (onFacePointer).
      for (const f of ['title', 'feast']) {
        card.els.inputs[f].addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); closeFace(card); }
        });
      }
      node.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && card.editing && !e.defaultPrevented) { closeFace(card); }
      });
    }

    /**
     * A tap on the editor outside the part that is open closes it: on the
     * click, not the press, so a button under an open panel is still where
     * it was pressed when the panel folds away above it (the click has
     * found its target by then, and goes on to it).
     */
    function onFacePointer(e) {
      for (const c of state.cards) {
        if (!c.editing || !c.els || !c.els.groups) continue;
        const inside = (c.els.groups[c.editing] || []).some(x => x && x.contains(e.target))
          || (c.els.face[c.editing] && c.els.face[c.editing].contains(e.target));
        if (!inside) closeFace(c);
      }
    }
    if (FACE) {
      el.addEventListener('click', onFacePointer, true);
    }

    function openFace(card, key, btn) {
      if (state.publishing || card.publish.state === 'done') return;
      if (key === 'event_type') return kindMenu(card, btn);
      if ((key === 'start_time' || key === 'end_time') && root.AgoraTimeField && root.AgoraTimeField.pickAt) return pickTime(card, key, btn);
      const group = GROUP_OF[key];
      if (!group) return;
      if (card.editing === group) return closeFace(card);
      if (card.editing) closeFace(card);
      card.editing = group;
      refreshCard(card);
      // Typed where it stands: the box takes the caret at the end of what is there.
      if (group === 'title' || group === 'feast' || group === 'description') {
        const inp = card.els.inputs[group];
        inp.focus({ preventScroll: true });
        try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch { /* a type without a caret */ }
      }
      const last = card.els.groups[group].filter(x => x && !x.hidden).pop();
      if (last && last.scrollIntoView) requestAnimationFrame(() => last.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    }

    function closeFace(card) {
      const group = card.editing;
      if (!group) return;
      card.editing = null;
      lookedAt(card, GROUP_FIELDS[group]);
      flush(card);
      refreshCard(card);
    }

    /**
     * Somebody has looked at these: what the reader made of them is theirs
     * now. Read or worked out, their dots go grey, and the draft forgets the
     * mark and the note, as it does for a field typed in (drafts.mjs
     * updateCard) — the same value, sent back. Missing or doubtful stays
     * until it is answered; a change to what is on file, while it is one.
     */
    function lookedAt(card, fields) {
      let any = false;
      for (const f of fields) {
        const was = card.parts[PART_OF[f]];
        if (was !== 'read' && was !== 'guess') continue;
        card.looked.add(f);
        if (card.touched.has(f) || (f in card.pending)) continue;
        if (!card.fromPoster.has(f) && !card.notes.some(n => n.field === f)) continue;
        card.pending[f] = toPatchValue(f, card.fields[f]);
        any = true;
      }
      if (any && card.id) schedule(card, 0);
    }

    /**
     * A time opens its quarter-hours straight out of its words, no drawer
     * (Kevin, 1 Dec 2026: "skip the drawer and just have the time drop downs
     * get summoned straight from the time text"). Over the list, what the
     * drawer said under the box: the checks and the reader's notes on that
     * time, and whose clock it is when it is not the one this device keeps.
     * Custom time… types it where its words were (refreshFace's box).
     */
    function pickTime(card, key, btn) {
      const TF = root.AgoraTimeField;
      if (card.editing) closeFace(card);
      const shown = card.shownTimes || {};
      let here = '';
      try { here = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* no Intl zones */ }
      const notes = (isPristine(card) ? [] : checksFor(card)).filter(c => c.field === key).map(c => c.text)
        .concat(card.notes.filter(n => n.field === key).map(n => n.text))
        .concat(here && here !== zone() ? [tzHint()] : []);
      TF.pickAt(card.els.inputs[key], btn, {
        near: shown[key] || (key === 'end_time' && shown.start_time ? TF.addMinutes(shown.start_time, 60) : null),
        note: notes.join(' '),
        onClose: () => { if (card.typing !== key) { lookedAt(card, [key]); refreshCard(card); } },
        onCustom: () => {
          card.typing = key;
          refreshCard(card);
          const box = card.els.face.time.querySelector(`[data-tf-type="${key}"]`);
          if (!box) { card.typing = null; return; }
          TF.typeIn(box, card.els.inputs[key], { value: shown[key] || '', done: () => { card.typing = null; lookedAt(card, [key]); refreshCard(card); } });
        },
      });
    }

    /** The kind's pill: a menu of the kinds, then Public or Parish only. */
    function kindMenu(card, btn) {
      const T = root.AgoraEventTypes;
      if (!T) return;
      const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
      const sel = card.els.inputs.event_type;
      const scoped = scopedOf(card);
      FACE.menu(btn, T.KINDS.map(k => {
        const c = T.kindColors(k.id, dark);
        return {
          label: k.label, value: k.id, on: card.fields.event_type === k.id,
          icon: `<span class="cf-roundel" style="--k-bg:${c.bg};--k-fg:${c.fg}">${esc(k.label.charAt(0))}</span>`,
          run: (v) => { sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); },
        };
      }).concat([
        { sep: true },
        { label: 'Public', sub: 'In the feed, for everyone', on: !scoped, run: () => setScope(card, false) },
        { label: 'Parish only', sub: 'On its card, and for whoever starred the parish', on: scoped, run: () => setScope(card, true) },
      ]));
    }

    function refreshFace(card, checks) {
      const F = FACE, f = card.fields, E = card.els.face;
      if (!E) return;
      const thisYear = +today().slice(0, 4);
      const occ = f.occurrence;
      const base = occ ? (isNewOcc(occ) ? linkedService(occ) : ruleOf(occ)) : null;
      const changed = base ? dateChanges(f, base, '') : new Set();
      const pristine = isPristine(card);
      const doubtOf = (fs) => checks.some(c => fs.includes(c.field) && (c.level === 'block' || c.level === 'warn'));
      const stateOf = (fs, value, { read = false, chg = false, doubt = null } = {}) => F.stateOf({
        value,
        read: read || fs.some(x => card.fromPoster.has(x)),
        noted: card.notes.some(n => fs.includes(n.field)),
        doubt: doubt != null ? doubt : doubtOf(fs),
        changed: chg,
        looked: fs.some(x => card.looked.has(x) || card.touched.has(x)),
      });
      const P = {};

      // The kind's pill, in its roundel's colours; Choose a kind while there is none.
      const T = root.AgoraEventTypes;
      const kind = f.event_type || (base && base.event_type) || '';
      P.kind = stateOf(['event_type'], !!kind, { chg: changed.has('event_type'), doubt: !kind && !pristine });
      const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
      const col = T && kind ? T.kindColors(kind, dark) : null;
      F.draw(E.kslot, `<button type="button" class="cf-kpill${col ? '' : ' cf-kpill-none'}${P.kind ? ` cf-${P.kind}` : ''}" data-face="event_type" data-key="event_type" aria-haspopup="menu"`
        + `${col ? ` style="--k-bg:${col.bg};--k-fg:${col.fg}"` : ''} aria-label="Kind: ${esc(kind ? kindLabel(kind) : 'none')}. Tap to change.">`
        + `${esc(kind ? kindLabel(kind) : 'Choose a kind')}${F.ICON.down}</button>`);

      const title = String(f.title || '').trim() || String((base && base.title) || '').trim();
      P.title = stateOf(['title'], !!title, { chg: changed.has('title') });
      F.draw(E.title, F.part('title', title || 'Add a title', P.title, { empty: !title, label: 'Title' }));

      const feast = String(f.feast || '').trim();
      P.feast = stateOf(['feast'], !!feast, { chg: changed.has('feast') });
      F.draw(E.feast, F.part('feast', feast || 'Add a subtitle', P.feast, { empty: !feast, label: 'Subtitle' }));

      const day = F.dayText(f.date, f.end_date, thisYear);
      P.date = stateOf(['date', 'end_date'], !!day);
      F.draw(E.date.querySelector('.cf-fact-t'), F.part('date', day || 'Add a date', P.date, { empty: !day, label: 'Date' }));

      // A date of a service keeps the service's time unless the card gives its own.
      const own = isTime(f.start_time);
      const start = own ? f.start_time : (base && isTime(base.start_time) ? base.start_time : '');
      // Its end too, while it starts when the service does.
      const asService = base && (!own || f.start_time === base.start_time);
      const end = isTime(f.end_time) ? f.end_time : (asService && isTime(base.end_time) ? base.end_time : '');
      // A break's days are its service's days off, each at the service's time.
      const days = isDate(f.end_date) && f.end_date > f.date && !onBreak(card);
      P.start = stateOf(['start_time'], !!start, { chg: changed.has('start_time') });
      P.end = stateOf(['end_time'], !!end);
      const was = changed.has('start_time') && base && isTime(base.start_time)
        ? `<span class="cf-was">timetable <s>${esc(F.hm12(base.start_time))}</s></span>` : '';
      // What the card shows, which a list picked from its words opens at.
      card.shownTimes = { start_time: start, end_time: end };
      // Custom time…: the box to type it in, where its words were (pickTime).
      const typeBox = (k, words) => (card.typing !== k ? words
        : `<input type="text" class="tf-inline" data-key="type-${k}" data-tf-type="${k}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" aria-label="${k === 'start_time' ? 'Starts' : 'Ends'}, typed">`);
      F.draw(E.time.querySelector('.cf-fact-t'),
        typeBox('start_time', F.part('start_time', start ? (days ? F.timeWithDay(start, f.date) : F.hm12(start)) : 'Add a start time', P.start, { empty: !start, label: 'Starts' }))
        + '<span class="cf-dash"> – </span>'
        + typeBox('end_time', F.part('end_time', end ? (days ? F.timeWithDay(end, f.end_date) : F.hm12(end)) : (days ? 'when it ends' : 'end'), P.end, { empty: !end, label: 'Ends' }))
        + was);

      // Where: another parish's church by name over its address, a place of
      // its own, or the parish's own address, which nobody has said.
      const pid = String(f.location_parish_id || '').trim();
      const at = pid && (!state.parish || pid !== state.parish.id) ? parishById(pid) : null;
      const placed = String(f.location_override || '').trim();
      const pinned = f.location_lat !== '' && f.location_lat != null;
      const whereText = at ? at.name || 'Another parish'
        : placed || (pinned ? 'A place of its own, by its pin' : (state.parish && state.parish.address) || 'At the parish');
      const whereSub = at && at.address ? at.address : '';
      P.where = stateOf(GROUP_FIELDS.where, true, { chg: changed.has('where') });
      F.draw(E.where.querySelector('.cf-fact-t'), F.part('where', whereText, P.where, { label: 'Where', cls: at ? 'cf-strong' : '' })
        + (whereSub ? `<small>${esc(whereSub)}</small>` : ''));

      // Only a service is held in a language (as the form's row).
      const langsShown = SERVICE_KINDS.has(kind) && !f.host_event_id;
      const langs = String(f.languages || '').trim();
      P.languages = langsShown ? stateOf(['languages'], !!langs) : '';
      E.languages.hidden = !langsShown;
      if (langsShown) {
        F.draw(E.languages.querySelector('.cf-fact-t'), F.part('languages', langs || (occ ? 'As the service' : 'No language'),
          P.languages, { empty: !langs, label: 'Languages' }));
      }

      // The words: the parish's own when they came by WhatsApp, and said so.
      const desc = String(f.description || '').trim();
      const wa = waDescription();
      const fromWa = !!desc && !!wa && wa.includes(desc);
      P.description = stateOf(['description'], !!desc, { read: fromWa, chg: changed.has('description') });
      E.descfrom.hidden = !fromWa;
      E.description.classList.toggle('cf-desc-empty', !desc);
      F.draw(E.description, F.part('description', desc || 'Add a description', P.description, { empty: !desc, label: 'Description' }));

      card.parts = P;
      // What is open: its fields under its line, or for the words, in their place.
      const g = card.editing;
      for (const [name, els] of Object.entries(card.els.groups)) {
        const on = name === g;
        const shown = els.filter(x => x && !x.hidden);
        els.forEach(x => x && x.classList.toggle('ee-edit-on', on));
        shown.forEach((x, i) => {
          x.classList.toggle('ee-edit-first', on && i === 0);
          x.classList.toggle('ee-edit-last', on && i === shown.length - 1);
        });
        if (E[name]) E[name].classList.toggle('is-open', on);
      }
      for (const name of ['title', 'feast', 'description']) E[name].classList.toggle('ee-f-off', g === name);
      E.descfrom.classList.toggle('ee-f-off', g === 'description');

      // Shut, the row says it in dots: one per colour still on the card.
      const shownParts = Object.entries(P).filter(([k]) => k !== 'languages' || langsShown).map(([, v]) => v);
      card.counts = { miss: 0, chg: 0, guess: 0, read: 0 };
      for (const v of shownParts) if (v) card.counts[v] += 1;
      if (state.multi && !discarding(card)) {
        const dots = ['miss', 'chg', 'guess'].filter(k => card.counts[k])
          .map(k => `<i class="cf-dot cf-${k}" title="${esc(F.WORDS[k])}"></i>`).join('');
        if (dots) card.els.chips.insertAdjacentHTML('beforeend', `<span class="cf-dots">${dots}</span>`);
      }
    }

    /**
     * What a collapsed card still shows of its form (Kevin, 27 Oct 2026): a
     * one-off service's first two languages, to tap on and off without opening
     * it, and every field its checks stop or doubt — a missing time, a date
     * the poster's weekday disagrees with — and the kind while none is picked.
     * A field shown stays while somebody is in it, so it does not vanish under
     * the first letter typed; a field merely focused (the title is, on open)
     * is not shown for that. True when there is any.
     */
    function refreshPeek(card, checks) {
      const want = new Set(checks.filter(c => c.level === 'block' || c.level === 'warn').map(c => c.field));
      if (!isPristine(card) && !card.fields.event_type) want.add('event_type');
      if (SERVICE_KINDS.has(card.fields.event_type) && !card.fields.occurrence && !card.fields.host_event_id) want.add('languages');
      const active = document.activeElement;
      let any = false;
      for (const [f, inp] of Object.entries(card.els.inputs)) {
        const rowEl = inp.closest('.ee-row');
        if (!rowEl || !card.els.body.contains(rowEl)) continue;
        const on = !rowEl.hidden && (want.has(f) || (rowEl.classList.contains('ee-peek-on') && !!active && rowEl.contains(active)));
        rowEl.classList.toggle('ee-peek-on', on);
        any = any || on;
      }
      // A row inside a pair (the times) or the last day's box shows its box.
      card.els.body.querySelectorAll('.ee-grid, .ee-multiday-row').forEach(w =>
        w.classList.toggle('ee-peek-on', !!w.querySelector('.ee-row.ee-peek-on')));
      // "Check replaced services", answered right there on the shut card.
      const asking = hostPending(card);
      card.els.host.classList.toggle('ee-peek-on', asking);
      // A date called off, still to be confirmed: asked on the shut card too,
      // with the timetable's line it would cancel.
      const calling = calledOff(card) === 1;
      card.els.cancel.classList.toggle('ee-peek-on', calling);
      card.els.occ.classList.toggle('ee-peek-on', calling && !card.els.occ.hidden);
      return any || asking || calling;
    }

    /** Date's Single day / Multi day pill: Multi day while a last day is set or somebody tapped it. */
    function refreshMultiday(card) {
      if (!card.els || !card.els.multi) return;
      const on = !!card.multi || !!card.fields.end_date;
      paintDays(card.els.multi, on);
      card.els.multiRow.hidden = !on;
      card.els.endsLabel.textContent = on && !onBreak(card) ? 'Ends, last day' : 'Ends';
      // A programme's date is a regular service's: one day, never a run.
      card.els.multi.hidden = !!card.fields.occurrence;
    }

    /**
     * A card that is a date of a regular service shows it first, before
     * Title: the timetable's line, a link, and the date as its row in the
     * feed will be, with what it changes there highlighted (Kevin, 5 Nov
     * 2026: "Make it a separate event instead" had been the one sign that his
     * card was going onto the Mums Group's Friday, and the sentences that
     * replaced it he marked up as this). The link is a button: tapped, the
     * card is an event of its own and the link shows broken, to put back.
     * Publishing writes onto that service, so there is nothing to combine. A
     * service the same read proposes says "new"; one whose day or weeks were
     * changed so this date is no longer among them says that, and Publish
     * leaves the card alone.
     */
    function refreshOccurrence(card) {
      const occ = card.fields.occurrence;
      // Undone by its link, it still shows what it was linked to, to link back.
      const link = occ || card.unlinkedFrom || '';
      card.els.occ.hidden = !link;
      // Another parish's event asks what it replaces in a box of its own (refreshHost).
      card.els.combine.hidden = !!occ || !!card.fields.host_parish_id;
      card.els.feastHint.textContent = occ
        ? 'Shown under the service’s name on that day.'
        : 'Shown under the title.';
      card.els.feastHint.hidden = !String(card.fields.feast || '').trim();
      card.els.occ.classList.remove('is-off');
      card.els.occ.classList.toggle('is-unlinked', !occ);
      card.els.occWhat.hidden = true;
      if (!link) return;
      const date = occDate(link);
      const day = dateLabel(date);
      const isNew = isNewOcc(link);
      const service = isNew ? linkedService(link) : ruleOf(link);
      const name = String((service && service.title) || '').trim() || 'its service';
      // A break is off on the whole line: a nightly compline's every night.
      const lineText = occ && onBreak(card) ? breakLine(card) : '';
      card.els.occRule.innerHTML = service
        ? `<span class="ee-svc-line">${esc(lineText || serviceLine(service))}</span>${isNew ? '<span class="ee-occ-new">new</span>' : ''}`
        : `<span class="ee-svc-line">${isNew ? 'A service no longer in this draft' : 'A regular service'}</span>`;
      card.els.occLink.innerHTML = occ ? LINK_ICON : UNLINK_ICON;
      card.els.occLink.setAttribute('aria-pressed', String(!!occ));
      card.els.occLink.setAttribute('aria-label', occ
        ? `Linked: publishing puts this on ${name}, ${day}. Make it a separate event instead`
        : `A separate event. Put it on ${name}, ${day} instead`);
      card.els.occLink.title = occ ? 'Linked to the timetable: tap to make it a separate event'
        : 'A separate event: tap to link it to the timetable again';
      card.els.occLink.disabled = !!state.publishing || card.publish.state === 'done';
      card.els.occRow.innerHTML = feedRowHTML(card, occ ? service : null);
      // What stops it going on (linkProblem says it again at Publish).
      const off = !occ ? ''
        : isNew && !service ? `${day} is a date of a service no longer in this draft.`
          : isNew && !serviceRunsOn(service, date) ? `${day} is not one of its dates now (${serviceWhen(service)}).`
            : '';
      card.els.occ.classList.toggle('is-off', !!off);
      card.els.occWhat.textContent = off;
      card.els.occWhat.hidden = !off;
    }

    /** Where a card or a service is held, when not at the parish: '' at home. */
    function placeLabel(x) {
      const pid = String(x.location_parish_id || '').trim();
      if (pid && (!state.parish || pid !== state.parish.id)) return `At ${(parishById(pid) || {}).name || 'another parish'}`;
      if (String(x.location_override || '').trim()) return String(x.location_override).trim();
      return x.location_lat != null && x.location_lat !== '' ? 'Its own pin' : '';
    }

    /**
     * The card as its row in the feed will be (next.js eventRow): its time,
     * its day and its kind's word under them, its name, its subtitle, and the
     * poster. Linked (`base`, its service),
     * what it changes on that date is highlighted (dateChanges), with the
     * date's own description and a new place, which the row would not
     * otherwise show.
     */
    function feedRowHTML(card, base) {
      const f = card.fields;
      const poster = (state.draft && state.draft.poster_path) || state.posterUrl || '';
      const mod = base ? dateChanges(f, base, poster) : new Set();
      const m = (k) => (mod.has(k) ? ' is-mod' : '');
      const s = summaryParts(f, { thisYear: +today().slice(0, 4) });
      const T = root.AgoraEventTypes;
      const kind = f.event_type || (base && base.event_type) || '';
      const word = T && T.rowWord ? T.rowWord(kind) : '';
      const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
      const col = word ? T.kindColors(kind, dark).fg : '';
      const title = s.title || String((base && base.title) || '').trim();
      const feast = s.feast || String((base && base.feast) || '').trim();
      // A row in the feed names no place of its own (next.js eventRow): only a new one shows.
      const where = mod.has('where') ? placeLabel(f) : '';
      // Called off: the row as a cancelled one is in the feed, the service's
      // own name and time struck, and nothing of the card's but the reason.
      if (base && calledOff(card)) {
        // A break: each of its days so, from the first to the last.
        const brk = onBreak(card);
        const t = summaryParts({ ...f, start_time: base.start_time, end_time: base.end_time, ...(brk ? {} : { end_date: '' }) },
          { thisYear: +today().slice(0, 4) });
        const why = String(f.description || '').trim();
        return `<div class="ee-feed is-cancelled">
          <span class="ee-feed-when">${t.time ? `<span class="ee-feed-time">${esc(t.time)}<span class="ee-sum-mer">${t.ampm}</span></span>` : ''}<span class="ee-sum-day">${esc(t.day)}</span><span class="ee-feed-kind ee-feed-off">${brk ? 'Break' : 'Cancelled'}</span></span>
          <span class="ee-feed-body">
            <span class="ee-feed-title">${esc(String(base.title || '').trim() || title || 'Untitled')}</span>
            ${why ? `<span class="ee-feed-desc">${esc(why)}</span>` : ''}
          </span>
        </div>`;
      }
      return `<div class="ee-feed">
          <span class="ee-feed-when">${s.time ? `<span class="ee-feed-time${m('start_time')}">${esc(s.time)}<span class="ee-sum-mer">${s.ampm}</span></span>` : ''}<span class="ee-sum-day">${esc(s.day)}</span>${word ? `<span class="ee-feed-kind${m('event_type')}" style="color:${col}">${esc(word)}</span>` : ''}</span>
          <span class="ee-feed-body">
            <span class="ee-feed-title"><span class="${m('title').trim()}">${esc(title || 'Untitled')}</span></span>
            ${feast ? `<span class="ee-feed-feast"><span class="${m('feast').trim()}">${esc(feast)}</span></span>` : ''}
            ${mod.has('description') ? `<span class="ee-feed-desc"><span class="is-mod">${esc(String(f.description).trim())}</span></span>` : ''}
            ${where ? `<span class="ee-feed-where"><span class="${m('where').trim()}">${esc(where)}</span></span>` : ''}
          </span>
          ${poster ? `<span class="ee-feed-pic pg-thumb"><img class="ee-feed-thumb${m('poster')}" src="${esc(thumbOf(poster))}" alt="">${AP() ? AP().markHTML(poster) : ''}</span>` : ''}
        </div>`;
    }

    /**
     * "Weekly", a pill at the end of Date's label line (Kevin, 31
     * Oct 2026: where somebody sees it is not a one-off), on a card read off
     * a poster: the other of the read's two categories, for when the reader
     * took a weekly service for a one-off. Not for a programme's date of a
     * service already on file (it says so above, and unlinks the other way),
     * a run of days, a combine, or someone who cannot add to the timetable.
     */
    function refreshRegular(card) {
      const day = cardWeekday(card.fields, card.hints);
      const show = !!(state.draft && state.draft.poster_path) && day != null
        && !card.fields.occurrence && !card.fields.end_date && !card.multi
        && !card.fields.also_at.length && !card.fields.replaces.length && !card.fields.host_parish_id && !calledOff(card)
        && card.publish.state !== 'done' && !!state.parish && may('schedule.create', state.parish.id);
      card.els.regular.hidden = !show;
      if (show) card.els.regular.setAttribute('aria-label', `Held every ${DAY_NAMES[day]}: put it on the timetable instead`);
      card.els.regular.disabled = !!(state.read && state.read.active) || state.publishing || state.signBusy;
    }

    function chipText(c) {
      if (c.field === 'cancelled') return /^Nothing on file/.test(c.text) ? 'nothing to cancel' : /break/.test(c.text) ? 'confirm the break' : 'confirm the cancellation';
      if (c.level === 'block') return c.text.replace(/^Needs /, 'needs ').replace(/\.$/, '');
      if (c.field === 'date' && c.level === 'warn' && /poster says/.test(c.text)) return 'check the date';
      if (c.field === 'date' && c.level === 'info') return 'year assumed';
      if (/passed/.test(c.text)) return 'date has passed';
      return c.text.replace(/\.$/, '');
    }

    /** A date before the parish's today. */
    const hasPassed = (card) => {
      const last = onBreak(card) ? card.fields.end_date : card.fields.date;
      return !!(C && C.isLocalDate(last) && last < today());
    };

    /**
     * Is the card marked to be thrown away at Publish? What its bin was
     * tapped to; untapped, whether its date has passed — a month's programme
     * read on the 3rd still lists the 1st, and that is not for publishing.
     * Only among several cards: one card alone has the bar's Discard.
     */
    function discarding(card) {
      if (!state.multi || card.publish.state === 'done') return false;
      const v = card.fields.discard;
      if (v != null && v !== '') return !!Number(v);
      return hasPassed(card);
    }

    function toggleDiscard(card) {
      if (state.publishing) return;
      const next = discarding(card) ? 0 : 1;
      card.fields.discard = next;
      card.touched.add('discard');
      card.pending.discard = next;
      if (next) card.open = false;
      schedule(card, 0);
      refreshCard(card);
      sync();
    }

    function toggleCard(card) {
      const opening = !card.open;
      for (const c of state.cards) c.open = false;
      card.open = opening;
      state.cards.forEach(refreshCard);
      if (opening) {
        if (card.fields.also_at.length || card.fields.replaces.length) {
          card.els.combine.open = true;
          renderCombine(card);
        }
        const first = card.els.inputs.title;
        if (first) requestAnimationFrame(() => first.focus({ preventScroll: true }));
        card.els.root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }

    function enterMulti() {
      if (state.multi) return;
      state.multi = true;
      for (const c of state.cards) c.open = false;
      state.cards.forEach(refreshCard);
    }

    function updateHead() {
      const h = $('head');
      const n = state.cards.length;
      h.hidden = !state.multi;
      // A programme's cards are dates of services already on file, not events.
      const what = n && state.cards.every(c => c.fields.occurrence) ? 'dates' : 'events';
      const binned = state.cards.filter(discarding).length;
      h.textContent = state.read && state.read.active ? `${n} ${what} found so far…`
        : `${n} ${what}${state.draft && state.draft.poster_path ? ' read' : ''}${binned ? `, ${binned} marked to discard` : ''} — saved as a draft, not yet published. Tap one to check or change it.`;
    }

    /** A card off the page. The last one leaves a blank card, as a draft continued with none has. */
    function dropCard(card) {
      state.cards = state.cards.filter(c => c !== card);
      card.els.root.remove();
      if (!state.cards.length) newCard();
      if (state.cards.length === 1) { state.multi = false; }
      state.cards.forEach(refreshCard);
    }

    /**
     * The card is a weekly service, not a one-off (refreshRegular): it leaves
     * the events and joins "Held regularly — for the timetable", open there to
     * check, and is added from there like any service the poster gave — with
     * the poster and its words on every date (addServices). Nothing reaches
     * the timetable until that Add, so this is as undoable as the read was.
     */
    async function makeRegular(card) {
      if (state.signBusy || state.publishing || !state.draft) return;
      const fail = (text) => { card.els.err.textContent = text; card.els.err.hidden = false; };
      const sv = serviceFromCard(card.fields, card.hints, card.notes);
      if (!sv) return fail(isTime(card.fields.start_time) ? 'Give it a date first, so it is clear which day it is held on.'
        : 'Give it a start time first — a weekly service needs one.');
      clearTimeout(card.timer);
      while (card.saving) await card.saving;
      clearTimeout(state.svcTimer);
      state.svcTimer = null;
      state.signBusy = true;
      sync();
      let moved = -1;
      try {
        const services = [...state.services, sv];
        const r = await http('PUT', `/api/admin/drafts/${state.draft.id}/services`, { services });
        if (!r.ok) return fail((r.body && r.body.error) || 'It could not be moved — check the connection.');
        state.services = services;
        moved = services.length - 1;
        state.svcOpen.add(moved);
        if (card.id) {
          const d = await http('DELETE', `/api/admin/draft-events/${card.id}`);
          if (!d.ok && d.status !== 404) {
            return fail('It is under “Held regularly” now, but this event could not be taken out — remove it before publishing.');
          }
        }
        card.pending = {};
        dropCard(card);
        if (state.draft.read_status === 'read') setStatus(readSummary(state.draft), 'done');
        // The host's heading says what the draft holds ("Add to the timetable").
        if (opts.onRead) opts.onRead({ ...state.draft, read_services: state.services, cards: state.cards.map(c => c.fields) });
      } finally {
        state.signBusy = false;
        renderSign();
        state.cards.forEach(refreshCard);
        sync();
      }
      const row = moved >= 0 && $('sign').querySelector(`.ee-svc[data-i="${moved}"]`);
      if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    $('add-card').addEventListener('click', async () => {
      // A sign's draft keeps its one empty card out of sight; asking to add
      // an event is asking for that card, not a second one.
      if (signOnly()) {
        state.wantCards = true;
        renderSign();
        sync();
        const t = state.cards[0] && state.cards[0].els.inputs.title;
        if (t && !touchFirst()) requestAnimationFrame(() => t.focus());
        return;
      }
      enterMulti();
      const card = newCard({ open: true });
      for (const c of state.cards) c.open = c === card;
      state.cards.forEach(refreshCard);
      sync();
      if (await ensureDraft()) {
        const r = await http('POST', `/api/admin/drafts/${state.draft.id}/events`, {});
        if (r.ok) card.id = r.body.id;
        if (Object.keys(card.pending).length) schedule(card, 0);
      }
      if (!touchFirst()) requestAnimationFrame(() => card.els.inputs.title.focus());
    });

    // ── the combine, per card ──

    // The parishes it also appears at, as chips, and a tap opens the one
    // list every parish is chosen from (parish-picker.js): every parish, the
    // draft's own in and staying in, and one that is not this person's to
    // write marked, which turns the publish into an ask.
    function renderCombine(card) {
      const o = {
        multiple: true, title: 'Add parishes', add: 'Add parishes',
        parishes: (opts.parishes || []).filter(p => p.id !== '_unassigned'),
        value: card.fields.also_at, fixed: [state.parish.id], fixedTag: 'own',
        origin: originOf(state.parish), first: state.parish.jurisdiction,
        tagOf: (p) => (may('event.edit', p.id) ? '' : 'needs an owner'),
        onChange: (ids) => { setList(card, 'also_at', ids); renderReplaces(card); },
      };
      if (card.alsoField) card.alsoField.update(o);
      else card.alsoField = root.AgoraParishPicker.field(card.els.also, o);
      if (card.candidates == null) loadCandidates(card);
      else renderReplaces(card);
    }

    async function loadCandidates(card) {
      const date = card.fields.date;
      const seq = ++card.candSeq;
      if (!isDate(date)) { card.candidates = []; return renderReplaces(card); }
      card.els.repl.innerHTML = '<div class="ee-empty">Loading…</div>';
      const r = await http('GET', `/api/admin/events/candidates?date=${encodeURIComponent(date)}&tz=${encodeURIComponent(zone())}`);
      if (seq !== card.candSeq) return;
      card.candidates = r.ok && Array.isArray(r.body) ? r.body : [];
      // A date change takes the old day's ticks with it: they named services
      // on a day this event is no longer on.
      const ids = new Set(card.candidates.map(x => String(x.id)));
      const kept = card.fields.replaces.filter(id => ids.has(String(id)));
      if (kept.length !== card.fields.replaces.length) setList(card, 'replaces', kept, { answer: false });
      if (card.rematch) rematchHost(card);
      renderReplaces(card);
      refreshAsk(card);
      refreshCard(card);
    }

    function renderReplaces(card) {
      // Another parish's event asks it under "Check replaced services", this
      // parish's own services first; a new one there may stand in for one of
      // theirs too (drafts.mjs placeHosts), and one already on file is not
      // something it replaces.
      const hid = card.fields.host_parish_id;
      const list = hid ? card.els.hostList : card.els.repl;
      if (!isDate(card.fields.date)) {
        list.innerHTML = '<div class="ee-empty">Pick a date to see what it could replace</div>';
        return;
      }
      if (card.candidates == null) return;
      const at = new Set([state.parish.id, ...card.fields.also_at, ...(hid && !card.fields.host_event_id ? [hid] : [])]);
      const visible = card.candidates
        .filter(e => at.has(e.parish_id) && String(e.id) !== String(card.fields.host_event_id || ''))
        .sort((a, b) => (a.parish_id === state.parish.id ? 0 : 1) - (b.parish_id === state.parish.id ? 0 : 1));
      // A tick on a service this list no longer shows — its parish unticked
      // above, or the draft moved away from it — goes: a hidden tick would
      // still combine that service into this event on Publish.
      const shown = new Set(visible.map(e => String(e.id)));
      const kept = card.fields.replaces.filter(id => shown.has(String(id)));
      if (kept.length !== card.fields.replaces.length) setList(card, 'replaces', kept, { answer: false });
      if (!visible.length) {
        list.innerHTML = `<div class="ee-empty">${hid ? `Nothing on file at ${esc(state.parish.name)} that day` : 'Nothing on file at the ticked parishes that day'}</div>`;
        return;
      }
      const ticked = new Set(card.fields.replaces.map(String));
      const zoneOf = (pid) => ((opts.parishes || []).find(p => p.id === pid) || {}).timezone || zone();
      list.innerHTML = visible.map(e => {
        const when = new Intl.DateTimeFormat('en-AU', { timeZone: zoneOf(e.parish_id), hour: 'numeric', minute: '2-digit' })
          .format(new Date(e.start_utc));
        const tag = may('event.edit', e.parish_id) ? '' : '<em class="ee-tag ee-tag-ask">needs an owner</em>';
        return `<label class="ee-item"><input type="checkbox" value="${esc(String(e.id))}"${ticked.has(String(e.id)) ? ' checked' : ''}>`
          + `<span>${esc(e.title)}${tag}<small>${esc(when)} · ${esc(e.parish_name || '')}</small></span></label>`;
      }).join('');
      list.querySelectorAll('input').forEach(cb => cb.addEventListener('change', () => {
        setList(card, 'replaces', [...list.querySelectorAll('input:checked')].map(x => x.value));
      }));
    }

    const parishOfTarget = (card) => (rid) => {
      const hit = (card.candidates || []).find(x => String(x.id) === String(rid));
      return hit ? hit.parish_id : null;
    };

    function needsAsk(card) {
      return card.publish.state === 'refused' || askNeeded(card.fields, may, parishOfTarget(card));
    }

    function refreshAsk(card) {
      if (!card.els) return;
      const show = needsAsk(card);
      card.els.ask.hidden = !show;
      if (!show) return;
      const outside = card.publish.outside || [];
      card.els.askWhat.innerHTML = outside.length
        ? `These belong to other parishes, so an owner decides:<br>${outside.map(o => `<b>${esc(o.label)}</b>`).join('<br>')}<br>Your event is published at your own parish either way.`
        : 'Some of what is ticked belongs to another parish, so an owner decides that part. Your event is published at your own parish either way.';
    }

    // ── reading a poster ──

    function abortRead() {
      if (state.read && state.read.ctrl) state.read.ctrl.abort();
      if (state.read) { state.read.active = false; state.read.next = null; }
    }

    /**
     * A poster to read: one picture, or several (chosen, dropped or pasted at
     * once), each its own picture in a gallery (shared/posters.js), read
     * together as one announcement.
     */
    async function dropFile(fileOrFiles) {
      // The draft a poster goes on belongs to a parish; until one is chosen
      // there is nowhere to put it (the poster panel is not shown either).
      if (state.publishing || !state.parish) return;
      const all = (Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles]).filter(Boolean);
      // A PDF is a poster of its own, every page of it: read as the PDF.
      const pdf = all.find(f => isPdf(f));
      if (pdf) return dropPdf(pdf, all.length > 1);
      const files = all.filter(f => /^image\//.test(f.type || ''));
      if (!files.length) return showError('That is not an image — a poster has to be a photo, a picture file or a PDF.');
      const some = files.slice(0, MAX_PICTURES);
      state.pdfPicture = null;
      showError(files.length > some.length ? `That is ${files.length} pictures; the first ${MAX_PICTURES} are kept, the most for one poster.` : '');
      showPasteNote('');
      showLocal(some);
      setStatus(some.length > 1 ? `Getting the ${some.length} pictures ready…` : 'Getting the poster ready…', 'busy');
      let blobs;
      try {
        blobs = [];
        for (const f of some) blobs.push(await shrinkPoster(f));
      } catch {
        return setStatus(some.length > 1 ? 'These pictures cannot be opened here — try JPEGs or PNGs.'
          : 'This image cannot be opened here — try a JPEG or PNG.', 'error');
      }
      await flushAll();
      if (!(await ensureDraft())) return setStatus('The poster could not be saved — check the connection.', 'error', { retry: false });
      startRead(blobs.length > 1 ? blobs : blobs[0]);
    }

    /**
     * A PDF, chosen or dropped: its pages made pictures here, to show, and
     * the PDF itself sent to be read; the pictures take the PDF's place as
     * the draft's poster, a gallery, once the PDF is stored (onFrame
     * 'poster', pictureForward).
     */
    async function dropPdf(file, others) {
      showError(others ? 'A PDF is a poster of its own: only the PDF is read. Add the pictures on a draft of their own.' : '');
      showPasteNote('');
      if (file.size > MAX_PDF_BYTES) {
        return showError(`That PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, the most the reader takes. Try a smaller copy, or pictures of its pages.`);
      }
      dropLocal();
      state.objectUrl = URL.createObjectURL(file);
      showPoster(state.objectUrl, true);
      setStatus('Getting the PDF ready…', 'busy');
      let made = null;
      try { made = await pdfPictures(file); } catch { /* read all the same; the draft keeps the PDF */ }
      if (state.closed) return;
      if (made) showLocal(made.pictures);
      await flushAll();
      if (!(await ensureDraft())) return setStatus('The PDF could not be saved — check the connection.', 'error', { retry: false });
      state.pdfPicture = made ? { file, blobs: made.pictures } : null;
      startRead(file);
    }

    /**
     * `blob`: a picture, several (a gallery, read as one), a PDF, or none to
     * read again what the draft has. `more`: read on from where the draft's
     * read stopped part-way (its `read_cut`), the rest added after its cards;
     * `round` counts the reads on that followed each other by themselves.
     */
    async function startRead(blob, { more = false, round = 0 } = {}) {
      abortRead();
      const ctrl = new AbortController();
      const upTo = more && state.draft && state.draft.read_cut ? dateLabel(state.draft.read_cut.after) : '';
      // Reading on, its events are the cards after the ones there are (routes/admin.mjs).
      const base = more ? state.cards.filter(c => c.id).length : 0;
      // Cards with dates already (a draft read again, or started from a
      // suggestion): the Worker puts each event onto the card of its date
      // (drafts.mjs pairCards), which the stream's order does not say — so
      // nothing is written into a card until the read is merged, and the
      // line counts what is found meanwhile.
      const quiet = !more && state.cards.some(c => c.fields.date);
      state.read = { ctrl, active: true, kind: null, items: 0, blob, more, round, next: null, base, quiet };
      state.readFinished = false;
      renderIntent();
      renderReadNotes(null);
      for (const c of state.cards) c.readFilling = new Set();
      setStatus(more ? `Reading the rest of the poster, after ${upTo}…`
        : state.posterUrl || blob ? 'Reading the poster…' : 'Reading the message…', 'busy', { stop: true });
      sync();
      const url = `/api/admin/drafts/${state.draft.id}/poster${blob ? '' : more ? '?reread=1&more=1' : '?reread=1'}`;
      // Several pictures go as a form of them (pictureBody); one as itself.
      const send = !blob ? { body: undefined, headers: {} }
        : Array.isArray(blob) ? pictureBody(blob)
          : { body: blob, headers: { 'Content-Type': isPdf(blob) ? PDF_TYPE : blob.type || 'image/jpeg' } };
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          body: send.body,
          headers: send.headers,
          signal: ctrl.signal,
        });
      } catch {
        if (ctrl.signal.aborted) return;
        state.read.active = false;
        sync();
        return setStatus('The poster could not be sent — check the connection.', 'error', { retry: true });
      }
      if (!res.ok || !String(res.headers.get('content-type') || '').startsWith('text/event-stream')) {
        const b = await res.json().catch(() => null);
        state.read.active = false;
        sync();
        return setStatus((b && b.error) || `The poster was refused (${res.status}).`, 'error');
      }
      const parser = root.AgoraSSE.createSseParser(onFrame);
      try {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          parser.push(decoder.decode(value, { stream: true }));
        }
        parser.push(decoder.decode());
        parser.end();
      } catch {
        if (ctrl.signal.aborted) return;
        // The read goes on, and is saved (routes/admin.mjs): what it read is
        // filled in here once it is.
        setStatus('The connection dropped. The poster is still being read, and will be filled in here when it is done.', 'note');
        if (state.draft) watchRead(state.draft.id);
      } finally {
        const mine = state.read && state.read.ctrl === ctrl;
        if (mine) state.read.active = false;
        $('stop').hidden = true;
        updateHead();
        sync();
        // A read that ran out of room reads on, by itself (readResult).
        const next = mine && !state.closed ? state.read.next : null;
        if (next) startRead(null, next);
      }
    }

    /**
     * Reads on, after one that stopped part-way, that follow by themselves:
     * only a read that ran out of room (`max_tokens`, or the most events one
     * read lists, `cap`), with the editor open,
     * this many in a row. One out of time, or past these, waits for Read the
     * rest.
     */
    const MORE_ROUNDS = 4;

    function onFrame({ event, data }) {
      let d;
      try { d = JSON.parse(data); } catch { return; }
      if (state.closed) return;
      if (event === 'poster') {
        if (state.draft) state.draft.poster_path = d.poster_path;
        // A PDF, stored (dropped here, or read again): its pages, pictures,
        // take its place — the ones made when it was dropped, if this is that PDF.
        if (state.draft && isPdf(d.poster_path)) {
          const made = state.pdfPicture && state.read && state.read.blob === state.pdfPicture.file ? state.pdfPicture.blobs : null;
          pictureForward({ id: state.draft.id, poster_path: d.poster_path }, made);
        }
      } else if (event === 'kind') {
        state.read.kind = d.kind;
        if (d.kind === 'timetable') setStatus('Reading the sign…', 'busy', { stop: true });
      } else if (event === 'service') {
        setStatus(`Reading the sign… ${d.index + 1} service${d.index ? 's' : ''} found so far.`, 'busy', { stop: true });
      } else if (event === 'field') {
        readField(d);
      } else if (event === 'item') {
        state.read.items = Math.max(state.read.items, d.index + 1);
        if (state.read.more) setStatus(`Reading the rest of the poster… ${state.read.items - state.read.base} more so far.`, 'busy', { stop: true });
        else if (state.multi || state.read.quiet) setStatus(`Reading the poster… ${state.read.items} found so far.`, 'busy', { stop: true });
      } else if (event === 'error') {
        if (state.read) state.read.failed = true;
        setStatus(d.error, 'error', { retry: !!d.retry });
      } else if (event === 'result') {
        readResult(d);
      }
    }

    /** A field as the model writes it — into the card, unless a person has it. */
    function readField({ index, name, value, done }) {
      if (state.read && state.read.quiet) return;
      if (index >= 1) enterMulti();
      let card = state.cards[index];
      if (!card) {
        card = newCard({ provisional: true });
        updateHead();
      }
      if (name === 'printed_weekday' || name === 'year_printed') {
        if (takesRead(card, 'date')) card.hints[name] = value;
        return;
      }
      if (!(name in card.fields) || !takesRead(card, name)) return;
      if (!done && name !== 'title' && name !== 'description') return;
      const v = name === 'languages' ? langsToText(value) : (value == null ? '' : String(value));
      card.fields[name] = v;
      card.readFilling.add(name);
      if (done && v !== '') card.fromPoster.add(name);
      setInput(card, name, v);
      refreshCard(card);
    }

    function readResult(d) {
      state.readFinished = true;
      if (!d.draft) {
        setStatus('This draft was discarded while the poster was being read.', 'note');
        return;
      }
      setDraft(d.draft);
      // A flyer's few services open at once: the form to check against the
      // poster is the point of it, where a sign's many read better as a list.
      if (d.draft.read_kind !== 'timetable' && state.services.length <= 2) {
        state.services.forEach((_, i) => state.svcOpen.add(i));
      }
      const rows = d.draft.cards || [];
      rows.forEach((row, i) => {
        const card = state.cards[i] || newCard();
        card.provisional = false;
        cardFromServer(card, row, { keepLocal: true });
        if (!Object.keys(card.pending).length) setSaved(card, 'saved');
      });
      // A card the stream began that the read did not keep: reading on, one
      // it said again of the cards it had (draft-read.mjs onFrom).
      for (const c of state.cards.slice(rows.length)) if (c.provisional && !c.id) dropCard(c);
      // Anything typed into a card while it was being read goes now.
      for (const c of state.cards) if (Object.keys(c.pending).length) schedule(c, 0);
      if (state.cards.length > 1) enterMulti();
      state.cards.forEach(refreshCard);
      if (d.configured === false) {
        setStatus(d.error || 'Reading posters is not set up on this site — fill in the details by hand.', 'note');
      } else if (state.read && state.read.failed) {
        // The error stays said. Reading on that failed keeps what the read
        // before it got, and Read the rest with it.
        renderReadNotes(d.draft);
      } else if (d.draft.read_status === 'read') {
        setStatus(readSummary(d.draft), 'done');
        // More on the poster than one read takes: the rest is read now, once
        // this stream has ended (startRead).
        const cut = d.draft.read_cut;
        const round = (state.read && state.read.round) || 0;
        if (cut && cut.after && (cut.why === 'max_tokens' || cut.why === 'cap') && round + 1 < MORE_ROUNDS && state.read) {
          state.read.next = { more: true, round: round + 1 };
        }
      }
      renderSign();
      renderIntent();
      updateHead();
      sync();
      if (opts.onRead) opts.onRead(d.draft);
    }

    /**
     * The line under the poster: only what the cards cannot say for
     * themselves, and short (Kevin, 20 Nov 2026: "Sometimes the green text is
     * useful, but in this case it was not"). A plain read, one event or a
     * programme of them, says nothing: each card shows what was read in its
     * dots, and a date of a service shows the timetable's line it goes onto.
     * What is said: where a read went other than the feed, a read that found
     * nothing, and an order Publish keeps. What waits on the person is said
     * on the card it waits on, once.
     */
    function readSummary(draft) {
      const kind = draft.read_kind;
      const sign = kind === 'timetable';
      const events = state.cards.filter(c => !isPristine(c));
      const n = events.length;
      const svcs = (draft.read_services || state.services || []).length;
      const plural = (k, one, many) => `${k} ${k === 1 ? one : many}`;
      const said = [];
      // Two categories, whatever the image is (poster-read.mjs): what is held
      // regularly, for the timetable, and what happens once, for the feed.
      if (sign) {
        said.push(svcs ? `Read as the parish’s timetable: ${plural(svcs, 'weekly service', 'weekly services')}${draft.read_details ? ' and its details' : ''}.`
          : 'A sign, but no services could be read from it: add them by hand.');
      } else if (kind === 'not_an_event' && !svcs && !n) {
        said.push('Not an event poster, it seems: fill in the details by hand.');
      } else if (svcs && !n) {
        // No card, and why: it went on the timetable.
        said.push(`Held regularly, so ${svcs === 1 ? 'it goes' : 'they go'} on the timetable, not the feed.`);
      } else if (svcs) {
        // A service and its own dates off one poster (St Emilia's, 5 Nov
        // 2026): each card shows the service it goes onto; what it cannot
        // show is that a new one is added before its dates go onto it.
        const linked = events.filter(c => isNewOcc(c.fields.occurrence));
        if (linked.length) {
          const names = [...new Set(linked.map(c => String((linkedService(c.fields.occurrence) || {}).title || '').trim()))];
          const one = names.length === 1 && names[0];
          said.push(`Publish adds ${one || 'the new services'} to the timetable first, then ${linked.length === 1 ? 'the date' : 'the dates'} onto ${one ? 'it' : 'them'}.`);
        }
      }
      // Another parish's event, one already on file, a date called off: each
      // card says so at its top, so the line says none of them again (Kevin,
      // 3 Dec 2026: "a lot of copy here just to say" what the card does).
      // The read is in English; the poster stays attached in the original.
      if (draft.read_language) said.push(`Translated from ${draft.read_language}.`);
      renderReadNotes(draft);
      return said.join(' ');
    }

    /**
     * What the reader said about the poster as a whole, under the status in
     * lines of its own — not run on after the summary, where a long note made
     * one wall of green text that the reader's own cut-off ended mid-word.
     */
    function renderReadNotes(draft) {
      const box = $('read-notes');
      const notes = (draft && draft.read_notes) || [];
      box.innerHTML = notes.map(n => `<p class="ee-note ee-note-read">${esc(n)}</p>`).join('');
      box.hidden = !notes.length;
      // A read that stopped part-way: the rest, read on from where it stopped.
      $('more').hidden = !(draft && draft.read_cut && draft.read_cut.after);
    }

    // ── the timetable: what a programme was matched to, and what a sign is set beside ──

    async function loadRules() {
      if (!state.parish) return;
      const pid = state.parish.id;
      const r = await http('GET', `/api/admin/schedules?parish=${encodeURIComponent(pid)}`);
      if (state.closed || !state.parish || state.parish.id !== pid) return;
      state.rules = r.ok && Array.isArray(r.body) ? r.body.filter(x => x.parish_id === pid) : [];
      state.cards.forEach(refreshCard);
      renderSign();
    }

    const signShown = () => !!(state.draft && (state.services.length
      || (state.draft.read_kind === 'timetable' && state.draft.read_details)));

    /**
     * Nothing in the cards, and a sign above them — or a photo opened from the
     * timetable, whose empty card is not what it is for either, before the
     * read and after one that found nothing: the cards stay out of the way.
     */
    const signOnly = () => !state.wantCards && state.cards.every(isPristine)
      && (signShown() || state.intent === 'timetable');

    /**
     * The catch, for a photo given to the timetable that is not a sign: a
     * poster for a one-off, or a month's programme. Nothing of it reaches the
     * timetable — it was never going to, since a sign's services are only
     * ever added one by one — but the person dropped it expecting that, so the
     * editor says what it is instead and where it went: the cards below, as
     * the events (or the dates) they are.
     */
    function renderIntent() {
      const box = $('intent');
      let text = '';
      if (state.intent === 'timetable' && state.readFinished && state.draft && !signShown()) {
        const read = state.cards.filter(c => !isPristine(c));
        const n = read.length;
        if (!n) {
          text = 'No weekly services could be read from this photo, so nothing has been added to the timetable. Add the service by hand instead, or try a sharper photo of the sign.';
        } else if (read.every(c => c.fields.occurrence)) {
          text = `This is a programme of dated services, not the weekly timetable, so nothing has been added to the timetable. ${n === 1 ? 'Its date is' : `Its ${n} dates are`} below: publishing writes what it says onto that day’s service.`;
        } else {
          text = `This looks like a poster for ${n === 1 ? 'an event' : `${n} events`}, not the parish’s timetable, so nothing has been added to the timetable. ${n === 1 ? 'It is' : 'They are'} below as a draft: check ${n === 1 ? 'it' : 'them'} and publish, or discard.`;
        }
      }
      box.textContent = text;
      box.hidden = !text;
    }

    /**
     * Does the poster give dates? Then it is those dates' (Kevin, 5 Nov
     * 2026): a service added from it carries its words on every date, and the
     * poster stays on the dates it is for — St Emilia's December meeting
     * would otherwise show November's coaster workshop, as rule 199 did. Only
     * a flyer with no date on it (the choir practice's "7pm every Tuesday")
     * is the rule's own poster (docs/editing.md: a bulletin never goes on the
     * rule).
     */
    const posterIsDated = () => state.cards.some(c => !isPristine(c) && isDate(c.fields.date));

    /** The cards that are dates of the read's service `i`, still to publish. */
    const datesOf = (i) => {
      const sv = state.services[i];
      return sv && sv.key ? state.cards.filter(c => c.publish.state !== 'done' && !discarding(c)
        && isNewOcc(c.fields.occurrence) && occOf(c.fields.occurrence) === `new:${sv.key}`) : [];
    };

    const LANG_SPLIT = (t) => String(t || '').split(',').map(x => x.trim()).filter(Boolean);
    const DETAIL_LABELS = { address: 'Address', phone: 'Phone', email: 'Email', website: 'Website' };

    function signError(text) {
      const e = $('sign').querySelector('.ee-sign-error');
      if (!e) return showError(text);
      e.textContent = text || '';
      e.hidden = !text;
    }

    function renderSign() {
      const box = $('sign');
      const show = signShown();
      box.hidden = !show;
      el.classList.toggle('ee-sign-only', signOnly());
      if (!show) { box.innerHTML = ''; return; }
      const S = root.AgoraSigns;
      if (!S || !state.rules) { box.innerHTML = '<div class="ee-empty">Checking the parish’s timetable…</div>'; return; }
      const pid = state.parish.id;
      const busy = state.signBusy || state.publishing;
      // A flyer for something held every week, rather than the sign out the
      // front: its rules take the poster and its words, it says nothing about
      // the rest of the timetable, and it names no source.
      const flyer = !S.fromSign(state.draft.read_kind);
      const { rows, missing } = S.compareSign(state.services, state.rules, today());
      const canAdd = may('schedule.create', pid);
      const canFill = may('schedule.edit', pid);
      const fresh = rows.map((r, i) => ({ ...r, i })).filter(r => r.status === 'new');
      const dis = busy ? ' disabled' : '';
      const types = (root.AgoraEventTypes ? root.AgoraEventTypes.KINDS : []);
      // Where a service moved up from an event card is held, when not here.
      const svcPlace = (sv) => (sv.location_parish_id
        ? ((parishById(sv.location_parish_id) || {}).name || sv.location_parish_id)
        : sv.location_override || (sv.location_lat != null ? 'its own pin' : ''));

      const svcRow = (r, i) => {
        const sv = r.service;
        const notes = (sv.read_notes || []).map(n => `<div class="ee-note ee-note-read">${esc(n.text)}</div>`).join('');
        if (r.status === 'weeks') {
          const was = S.weeksLabel(r.rule.week_of_month) || 'every';
          const now = S.weeksLabel(sv.week_of_month) || 'every';
          return `<div class="ee-svc is-new" data-i="${i}">
            <div class="ee-svc-top"><span class="ee-svc-line">${esc(serviceLine(sv))}</span></div>
            <div class="ee-svc-state">On the timetable as “${esc(r.rule.title)}” on ${esc(was)} ${esc(DAY_PLURALS[r.rule.day_of_week])}; the sign says ${esc(now)}.</div>
            ${canFill ? `<button type="button" class="ee-btn ee-btn-small" data-act="fill" data-i="${i}"${dis}>Change it to ${esc(now)} ${esc(DAY_PLURALS[sv.day_of_week])}</button>` : ''}
            ${notes}</div>`;
        }
        if (r.status === 'on_file') {
          const fills = Object.keys(r.fills);
          const what = fills.map(f => (f === 'end_time' ? 'end time' : 'languages')).join(' and ');
          const named = r.rule.title && r.rule.title !== sv.title ? ` as “${esc(r.rule.title)}”` : '';
          // A flyer for a service already on file: its poster (and words, where
          // the rule has none) can go onto that rule rather than a second one.
          const posterOn = flyer && r.rule.poster_path === state.draft.poster_path;
          // Not a poster with dates on it: that is those dates' (posterIsDated).
          const offerPoster = flyer && canFill && !posterOn && !posterIsDated();
          // Its dates on this poster, below, which go onto it (St Emilia's next
          // month): each card shows this line over its own row, linked, so
          // here it is only what is left to do to the rule (Kevin, 5 Nov 2026).
          const onDates = state.cards.filter(c => c.publish.state !== 'done' && !discarding(c)
            && [c.fields.occurrence, c.unlinkedFrom].some(o => o && !isNewOcc(o) && occOf(o) === String(r.rule.id)));
          const fillBtn = fills.length && canFill;
          if (onDates.length && !fillBtn && !offerPoster && !notes) return '';
          return `<div class="ee-svc is-on" data-i="${i}">
            <div class="ee-svc-top"><span class="ee-svc-line">${esc(serviceLine(onDates.length ? r.rule : sv))}</span></div>
            ${onDates.length ? (fills.length ? `<div class="ee-svc-state">The ${flyer ? 'poster' : 'sign'} adds its ${what}.</div>` : '')
              : `<div class="ee-svc-state">✓ On the timetable${named}${fills.length ? ` — the ${flyer ? 'poster' : 'sign'} adds its ${what}.` : '.'}${posterOn ? ' It shows this poster.' : ''}</div>`}
            ${fillBtn ? `<button type="button" class="ee-btn ee-btn-small" data-act="fill" data-i="${i}"${dis}>Add its ${what}</button>` : ''}
            ${offerPoster ? `<button type="button" class="ee-btn ee-btn-small" data-act="poster" data-i="${i}"${dis}>Put this poster on it${r.rule.poster_path ? ' instead' : ''}</button>` : ''}
            ${notes}</div>`;
        }
        const open = state.svcOpen.has(i);
        const weeks = String(sv.week_of_month || '').split(',');
        // Its dates on this poster, below: they go onto it once it is added.
        const dates = datesOf(i);
        // Which of the cards below are linked to it, in a link and their days.
        const datesLine = dates.length ? `<div class="ee-svc-state ee-svc-dates" aria-label="Linked below: ${esc(dates.map(c => dateLabel(occDate(c.fields.occurrence))).join(', '))}">${LINK_ICON}${esc(dates.map(c => dateLabel(occDate(c.fields.occurrence))).join(', '))}</div>` : '';
        const field = (label, input) => `<label class="ee-svc-field"><span>${label}</span>${input}</label>`;
        // The quarter-hours box (time-field.js) where it is loaded, as the cards have it.
        const svcTime = (k, f, v, extra) => (root.AgoraTimeField && root.AgoraTimeField.dress
          ? `<input type="hidden" data-sf="${f}" data-i="${k}" value="${esc(v || '')}" data-time-field data-tf-name="${f}"${extra}>`
          : `<input type="time" data-sf="${f}" data-i="${k}" value="${esc(v || '')}">`);
        return `<div class="ee-svc is-new${open ? ' is-open' : ''}" data-i="${i}">
          <div class="ee-svc-top">
            <button type="button" class="ee-svc-sum" data-act="toggle" data-i="${i}" aria-expanded="${open}"><span class="ee-svc-line">${esc(serviceLine(sv))}</span></button>
            ${canAdd ? `<button type="button" class="ee-btn ee-btn-small ee-btn-add" data-act="add" data-i="${i}"${dis}>Add to timetable</button>` : ''}
          </div>
          ${datesLine}
          ${notes}
          <div class="ee-svc-form"${open ? '' : ' hidden'}>
            ${field('Service', `<input data-sf="title" data-i="${i}" value="${esc(sv.title || '')}" placeholder="Divine Liturgy" autocomplete="off">`)}
            ${sv.feast != null ? field('Subtitle', `<input data-sf="feast" data-i="${i}" value="${esc(sv.feast)}" placeholder="Optional — shown under the name on every date" autocomplete="off">`) : ''}
            ${sv.location_parish_id || sv.location_lat != null
              ? `<div class="ee-svc-state">Held at ${esc(svcPlace(sv))}, as the event was.</div>`
              : field('Where', `<input data-sf="location_override" data-i="${i}" value="${esc(sv.location_override || '')}" placeholder="At the parish" autocomplete="off">`)}
            <div class="ee-svc-field"><span class="ee-svc-head"><span>Kind</span>${scopePillHTML(svcScoped(sv), `data-act="scope" data-i="${i}"`)}</span><select data-sf="event_type" data-i="${i}" data-kind-picker="buttons">${types.map(k => `<option value="${esc(k.id)}"${k.id === (sv.event_type || 'liturgy') ? ' selected' : ''}>${esc(k.label)}</option>`).join('')}</select></div>
            <div class="ee-svc-field"><span id="${uid}-day-${i}">Day</span><div class="ee-days" role="radiogroup" aria-labelledby="${uid}-day-${i}">${WEEKDAYS.map((d, k) => `<label class="ee-day"><input type="radio" name="${uid}-day-${i}" data-sf="day_of_week" data-i="${i}" value="${k}"${k === sv.day_of_week ? ' checked' : ''}><span>${d}</span></label>`).join('')}</div></div>
            <div class="ee-grid" data-tf-scope>
              ${field('Starts', svcTime(i, 'start_time', sv.start_time, ' data-tf-label="Starts"'))}
              ${field('Ends', svcTime(i, 'end_time', sv.end_time, ' data-tf-label="Ends" data-tf-optional data-tf-none="No end time" data-tf-near="start_time"'))}
            </div>
            <div class="ee-svc-field"><span>Weeks of the month</span><div class="ee-days ee-svc-weeks" role="group" aria-label="Weeks of the month">${['every', ...S.WEEKS].map(w => `<label class="ee-day"><input type="checkbox" data-sf="week" data-week="${w}" data-i="${i}"${(w === 'every' ? !sv.week_of_month : weeks.includes(w)) ? ' checked' : ''}><span>${WEEK_WORDS[w]}</span></label>`).join('')}</div></div>
            ${!sv.event_type || SERVICE_KINDS.has(sv.event_type) ? `<div class="ee-svc-field"><span>Languages</span><input data-sf="languages" data-i="${i}" value="${esc((sv.languages || []).join(', '))}" data-lang-picker data-lp-jurisdiction="${esc((state.parish && state.parish.jurisdiction) || '')}" autocomplete="off"></div>` : ''}
            ${flyer ? `
            <div class="ee-svc-field"><span class="ee-svc-head"><span>Description</span>${svcWaPillHTML(sv, i)}</span><textarea data-sf="description" data-i="${i}" rows="3" placeholder="Shown on every date" aria-label="Description">${esc(sv.description || '')}</textarea></div>
            <div class="ee-grid">
              ${field('From', `<input type="date" data-sf="effective_from" data-i="${i}" value="${esc(sv.effective_from || '')}">`)}
              ${field('Until', `<input type="date" data-sf="effective_to" data-i="${i}" value="${esc(sv.effective_to || '')}">`)}
            </div>
            <div class="ee-hint">Blank From starts it now; blank Until keeps it going. ${posterIsDated() ? 'The poster stays on its own dates, not every date.' : 'The poster goes on every date.'}</div>` : ''}
          </div>
        </div>`;
      };

      // Nothing to add, and the timetable does not yet say this sign is where
      // it was last checked: a sign that agrees is still somebody having looked.
      const pidRules = state.rules.filter(r => r.active !== 0);
      // Not for a flyer: one activity's poster is no check of the whole timetable.
      const confirmable = !flyer && canFill && rows.length && rows.every(r => r.status === 'on_file' && !Object.keys(r.fills).length)
        && pidRules.some(r => r.source_ref !== signRef());
      const details = S.compareDetails(state.draft.read_details, state.parish);
      const canDetail = may('parish.edit', pid);
      const detailRow = (d) => {
        const label = DETAIL_LABELS[d.field];
        let act = '';
        if (d.status === 'same') act = '<span class="ee-svc-state">✓ Same as on file</span>';
        else if (d.field === 'address') {
          act = `<span class="ee-svc-state">${d.onFile ? `On file: ${esc(d.onFile)}. ` : ''}Change the address in the parish’s details, where its pin moves with it.</span>`;
        } else if (canDetail) {
          act = (d.onFile ? `<span class="ee-svc-state">On file: ${esc(d.onFile)}</span>` : '')
            + `<button type="button" class="ee-btn ee-btn-small" data-act="detail" data-field="${d.field}"${dis}>${d.onFile ? 'Use the sign’s' : 'Add it'}</button>`;
        }
        return `<div class="ee-detail"><span class="ee-detail-label">${label}</span><span class="ee-detail-value">${esc(d.sign)}</span>${act}</div>`;
      };

      const shownRows = rows.map((r, i) => svcRow(r, i)).filter(Boolean);
      // A flyer whose one service is on file, with its date linked below:
      // the card shows the service's line, so there is nothing here to say.
      if (flyer && !shownRows.length && !details.length) { box.hidden = true; box.innerHTML = ''; return; }
      box.innerHTML = `
        ${shownRows.length ? `<div class="ee-section-title">${flyer ? 'Held regularly — for the timetable' : 'Weekly services on the sign'}</div>
        <div class="ee-svcs">${shownRows.join('')}</div>` : ''}
        ${fresh.length > 1 && canAdd ? `<button type="button" class="ee-btn ee-btn-small" data-act="add-all"${dis}>Add all ${fresh.length} to the timetable</button>` : ''}
        ${rows.length && !canAdd && fresh.length ? '<div class="ee-hint">Somebody who edits this parish’s timetable can add these.</div>' : ''}
        ${confirmable ? `<div class="ee-svc-state">Everything on the sign is on the timetable.</div>
          <button type="button" class="ee-btn ee-btn-small" data-act="confirm"${dis}>Mark the timetable as checked against this sign</button>` : ''}
        ${missing.length && rows.length && !flyer ? `<details class="ee-missing"><summary>${missing.length} on the timetable ${missing.length === 1 ? 'is' : 'are'} not on the sign</summary>
          ${missing.map(r => `<div class="ee-svc-line">${esc(serviceLine(r))}</div>`).join('')}
          <div class="ee-hint">Nothing changes for these: a sign often leaves out the weekday services. If one has stopped, end it from the parish’s timetable.</div></details>` : ''}
        ${details.length ? `<div class="ee-section-title">The parish’s details on the sign</div><div class="ee-details">${details.map(detailRow).join('')}</div>` : ''}
        ${!flyer || fresh.some(r => !datesOf(r.i).length) ? `<div class="ee-hint">${!flyer
          ? `What you add shows “${esc(S.SIGN_SOURCE)}” as its source, linking to this photo.`
          : posterIsDated() ? 'What you add carries its description on every date. The poster has dates on it, so it stays on those dates.'
            : 'What you add carries this poster, and its description, on every date.'}</div>` : ''}
        <div class="ee-message ee-message-error ee-sign-error" hidden></div>`;
    }

    // One listener for the panel, which is redrawn whole.
    $('sign').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      const i = Number(b.dataset.i);
      const act = b.dataset.act;
      if (act === 'toggle') {
        if (state.svcOpen.has(i)) state.svcOpen.delete(i); else state.svcOpen.add(i);
        renderSign();
        return;
      }
      if (act === 'wa-fill') { fillServiceFromWhatsapp(i); return; }
      if (act === 'scope') {
        const sv = state.services[i];
        if (!sv) return;
        sv.parish_scoped = svcScoped(sv) ? 0 : 1;
        clearTimeout(state.svcTimer);
        state.svcTimer = setTimeout(saveServices, 0);
        renderSign();
        return;
      }
      signError('');
      state.signBusy = true;
      renderSign();
      try {
        if (act === 'add') await addServices([i]);
        else if (act === 'add-all') {
          const { rows } = root.AgoraSigns.compareSign(state.services, state.rules, today());
          await addServices(rows.map((r, k) => (r.status === 'new' ? k : -1)).filter(k => k >= 0));
        } else if (act === 'fill') await fillRule(i);
        else if (act === 'poster') await posterOntoRule(i);
        else if (act === 'confirm') await confirmTimetable();
        else if (act === 'detail') await useDetail(b.dataset.field);
      } finally {
        state.signBusy = false;
        renderSign();
        sync();
      }
    });

    /**
     * A proposed service's "Fill from WhatsApp", as a card's (refreshWaFill):
     * the words it came with into its Description, Replace over what the read
     * gave it, Undo just after.
     */
    function svcWaPillHTML(sv, i) {
      const words = waDescription();
      const now = String(sv.description || '').trim();
      const undo = state.waSvcUndo && state.waSvcUndo.i === i && now === words;
      if (!words || (!undo && now === words)) return '';
      return waFillPillHTML(`data-act="wa-fill" data-i="${i}"`, undo ? 'Undo' : now ? 'Replace with WhatsApp' : 'Fill from WhatsApp', true);
    }

    function fillServiceFromWhatsapp(i) {
      const box = $('sign').querySelector(`textarea[data-sf="description"][data-i="${i}"]`);
      const words = waDescription();
      if (!box || !words) return;
      const undo = state.waSvcUndo && state.waSvcUndo.i === i && box.value.trim() === words ? state.waSvcUndo : null;
      state.waSvcUndo = undo ? null : { i, was: box.value };
      box.value = undo ? undo.was : words;
      // As leaving the box would: saved, and the panel redrawn with its pill.
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function onServiceEdit(e) {
      const inp = e.target.closest('[data-sf]');
      if (!inp) return;
      const i = Number(inp.dataset.i);
      const sv = state.services[i];
      if (!sv) return;
      const f = inp.dataset.sf;
      if (f === 'week') {
        // "Every week" is none of the others; ticking one of them is some weeks only.
        const box = inp.closest('.ee-svc-weeks');
        const ticked = inp.dataset.week === 'every' ? []
          : [...box.querySelectorAll('input:checked')].map(x => x.dataset.week).filter(w => w !== 'every');
        sv.week_of_month = ticked.length ? ticked.join(',') : null;
      } else if (f === 'day_of_week') sv.day_of_week = Number(inp.value);
      else if (f === 'languages') sv.languages = LANG_SPLIT(inp.value);
      // A subtitle cleared keeps its box until the draft is opened again.
      else if (f === 'feast') sv.feast = inp.value;
      else sv[f] = inp.value || null;
      // Picking Other turns its pill to Parish only, as on the rule form.
      if (f === 'event_type' && sv.event_type === 'other') sv.parish_scoped = 1;
      // A person has checked this field: the model's doubt about it goes.
      sv.read_notes = (sv.read_notes || []).filter(n => n.field !== f && !(f === 'week' && n.field === 'weeks')
        && !(f === 'day_of_week' && n.field === 'day'));
      const line = inp.closest('.ee-svc').querySelector('.ee-svc-line');
      if (line) line.textContent = serviceLine(sv);
      clearTimeout(state.svcTimer);
      state.svcTimer = setTimeout(saveServices, e.type === 'input' ? SAVE_DELAY : 0);
      // Whether it is on file may have changed; redraw once the field is left.
      // Its dates below say whether they are still among its dates.
      if (e.type === 'change') {
        state.svcOpen.add(i);
        renderSign();
        state.cards.filter(c => isNewOcc(c.fields.occurrence)).forEach(refreshCard);
        sync();
      }
    }
    $('done').addEventListener('click', () => doneWithSign());
    $('sign').addEventListener('input', onServiceEdit);
    $('sign').addEventListener('change', onServiceEdit);

    async function saveServices() {
      state.svcTimer = null;
      if (!state.draft) return;
      const r = await http('PUT', `/api/admin/drafts/${state.draft.id}/services`, { services: state.services });
      if (!r.ok) signError((r.body && r.body.error) || 'The changes to the services were not saved — check the connection.');
    }

    /** The first hand edit at a parish still read from a source asks, once (the host's question). */
    async function keepByHand() {
      if (state.keptByHand || !opts.keepByHand) return true;
      const ok = await opts.keepByHand(state.parish.id);
      if (ok) state.keptByHand = true;
      return ok;
    }

    const changed = (what) => { if (opts.onChanged) opts.onChanged({ parishId: state.parish.id, what }); };

    /** Add these services, as read and corrected, to the timetable — the sign as their source. */
    async function addServices(indices) {
      if (state.svcTimer) { clearTimeout(state.svcTimer); await saveServices(); }
      for (const i of indices) {
        const sv = state.services[i];
        if (!sv || !String(sv.title || '').trim()) {
          state.svcOpen.add(i);
          return signError('Give each service a name before adding it.');
        }
      }
      if (!indices.length || !(await keepByHand())) return;
      const flyer = !root.AgoraSigns.fromSign(state.draft.read_kind);
      let added = 0;
      for (const i of indices) {
        const sv = state.services[i];
        const r = await http('POST', '/api/admin/schedules', {
          parish_id: state.parish.id,
          title: sv.title.trim(),
          day_of_week: sv.day_of_week,
          start_time: sv.start_time,
          end_time: sv.end_time || null,
          event_type: sv.event_type || 'liturgy',
          parish_scoped: svcScoped(sv) ? 1 : 0,
          languages: sv.languages && sv.languages.length ? JSON.stringify(sv.languages) : null,
          week_of_month: sv.week_of_month || null,
          effective_from: sv.effective_from || null,
          effective_to: sv.effective_to || null,
          // An event card moved up to the timetable (makeRegular): its subtitle, and where it is held.
          feast: String(sv.feast || '').trim() || null,
          ...(sv.location_parish_id || sv.location_override || sv.location_lat != null ? {
            location_parish_id: sv.location_parish_id || null,
            location_override: sv.location_override || null,
            location_lat: sv.location_lat != null ? sv.location_lat : null,
            location_lng: sv.location_lng != null ? sv.location_lng : null,
          } : {}),
          // A sign names itself as the timetable's source; a flyer goes ON the
          // rule instead, with its words, and names nothing — one flyer is not
          // where the rest of the timetable came from. A poster with dates on
          // it stays on those dates (posterIsDated): only its words go.
          ...(flyer ? {
            poster_path: posterIsDated() ? null : state.draft.poster_path || null,
            description: sv.description || null,
          } : {
            source_name: root.AgoraSigns.SIGN_SOURCE,
            source_ref: signRef(),
          }),
        });
        if (!r.ok) { signError((r.body && r.body.error) || 'That service could not be added — check the connection.'); break; }
        state.svcOpen.delete(i);
        added++;
      }
      if (added) { await loadRules(); await relinkCards(); changed('timetable'); }
    }

    /**
     * Cards that are dates of a service the read proposed ("new:<key>:date")
     * point at its rule once it is on the timetable — Add to timetable, or
     * Publish adding it first — so nothing is read twice: Kevin threw St
     * Emilia's draft away and read the poster again to get its 6 November
     * meeting onto the Mums Group he had just added (5 Nov 2026).
     */
    async function relinkCards() {
      const S = root.AgoraSigns;
      if (!S || !state.rules) return;
      const { rows } = S.compareSign(state.services, state.rules, today());
      const moved = [];
      for (const card of state.cards) {
        const occ = card.fields.occurrence;
        if (!isNewOcc(occ) || card.publish.state === 'done') continue;
        const row = rows[linkedIndex(occ)];
        const date = occDate(occ);
        if (!row || row.status !== 'on_file' || !row.rule || !serviceRunsOn(row.rule, date)) continue;
        card.fields.occurrence = `${row.rule.id}:${date}`;
        card.pending.occurrence = card.fields.occurrence;
        moved.push(card);
      }
      await Promise.all(moved.map(c => flush(c)));
      moved.forEach(refreshCard);
      if (moved.length) renderSign();
    }

    /**
     * Before Publish: the services the cards are dates of that the timetable
     * does not have yet are added, as Add to timetable adds them, and their
     * cards linked to the new rules. Whatever is still a "new:" after that —
     * not added (no right to, or it failed), or its day changed so the date
     * is not one of it — stays a draft and says why.
     */
    async function addLinkedServices(cards) {
      const linked = cards.filter(c => isNewOcc(c.fields.occurrence));
      if (!linked.length || !root.AgoraSigns) return;
      if (state.svcTimer) { clearTimeout(state.svcTimer); await saveServices(); }
      const { rows } = root.AgoraSigns.compareSign(state.services, state.rules || [], today());
      const add = new Set();
      for (const card of linked) {
        const i = linkedIndex(card.fields.occurrence);
        if (i >= 0 && rows[i] && rows[i].status === 'new' && serviceRunsOn(state.services[i], occDate(card.fields.occurrence))) add.add(i);
      }
      if (add.size) {
        state.signBusy = true;
        try { await addServices([...add].sort((a, b) => a - b)); } finally { state.signBusy = false; renderSign(); }
      }
      await relinkCards();
    }

    /** Why a card still linked to a service not on the timetable was not published. */
    function linkProblem(card) {
      const occ = card.fields.occurrence;
      const sv = linkedService(occ);
      const name = sv && String(sv.title || '').trim() ? sv.title.trim() : 'Its service';
      if (!sv) return 'The service this is a date of is no longer in this draft. Tap the link at its top to publish it as an event of its own.';
      if (!serviceRunsOn(sv, occDate(occ))) {
        return `${dateLabel(occDate(occ))} is not one of ${name}’s dates any more. Check its day and weeks above, or tap the link at its top to make it an event of its own.`;
      }
      return `${name} is not on the timetable, so this date cannot go onto it yet. Add it above, or tap the link at its top to make it an event of its own.`;
    }

    /** A flyer's poster onto the rule already on file, and its words where the rule has none. */
    async function posterOntoRule(i) {
      const { rows } = root.AgoraSigns.compareSign(state.services, state.rules, today());
      const row = rows[i];
      if (!row || !row.rule || !state.draft.poster_path) return;
      if (!(await keepByHand())) return;
      const sv = state.services[i];
      const body = { poster_path: state.draft.poster_path };
      if (!row.rule.description && sv && sv.description) body.description = sv.description;
      const r = await http('PATCH', `/api/admin/schedules/${row.rule.id}`, body);
      if (!r.ok) return signError((r.body && r.body.error) || 'It could not be added — check the connection.');
      await loadRules();
      changed('timetable');
    }

    /** What the sign says that a rule on file leaves empty. */
    /**
     * The photo a sign's source line links to: the draft's poster, or of a
     * gallery its first picture, the cover (shared/posters.js) — a source
     * line is one link.
     */
    const signRef = () => coverOf(state.draft && state.draft.poster_path);

    async function fillRule(i) {
      const { rows } = root.AgoraSigns.compareSign(state.services, state.rules, today());
      const row = rows[i];
      if (!row || row.status === 'new' || !Object.keys(row.fills).length) return;
      if (!(await keepByHand())) return;
      const body = { source_name: root.AgoraSigns.SIGN_SOURCE, source_ref: signRef() };
      if (row.fills.end_time) body.end_time = row.fills.end_time;
      if (row.fills.languages) body.languages = JSON.stringify(row.fills.languages);
      // The sign's weeks replace the rule's, and a fortnightly parity with them:
      // a rule holds one or the other.
      if (row.status === 'weeks') { body.week_of_month = row.fills.week_of_month; body.week_parity = null; }
      const r = await http('PATCH', `/api/admin/schedules/${row.rule.id}`, body);
      if (!r.ok) return signError((r.body && r.body.error) || 'It could not be added — check the connection.');
      await loadRules();
      changed('timetable');
    }

    /**
     * The sign agrees with the timetable: say so on its source line. Any rule
     * edit that names a source restamps the whole timetable with it
     * (stampTimetable — one timetable, one source), so naming it on one rule
     * is the whole write.
     */
    async function confirmTimetable() {
      const rule = (state.rules || []).find(r => r.active !== 0);
      if (!rule || !(await keepByHand())) return;
      const r = await http('PATCH', `/api/admin/schedules/${rule.id}`,
        { source_name: root.AgoraSigns.SIGN_SOURCE, source_ref: signRef() });
      if (!r.ok) return signError((r.body && r.body.error) || 'It could not be saved — check the connection.');
      await loadRules();
      changed('timetable');
    }

    /** One of the parish's details, as the sign prints it — a person's choice, the sign its source. */
    async function useDetail(field) {
      const value = state.draft.read_details && state.draft.read_details[field];
      if (!value || field === 'address') return;
      if (!(await keepByHand())) return;
      const r = await http('PATCH', `/api/admin/parishes/${encodeURIComponent(state.parish.id)}`, {
        [field]: value,
        info_source_type: 'person',
        info_source_name: root.AgoraSigns.SIGN_SOURCE,
        info_source_ref: signRef(),
      });
      if (!r.ok) return signError((r.body && r.body.error) || 'It could not be saved — check the connection.');
      // The host's copy of the parish, so its card shows the detail and the
      // source line it now has without a reload.
      const stamp = { [field]: value, info_source_type: 'person', info_source_name: root.AgoraSigns.SIGN_SOURCE,
        info_source_ref: signRef(), info_checked_at: new Date().toISOString() };
      Object.assign(state.parish, stamp);
      const listed = (opts.parishes || []).find(p => p.id === state.parish.id);
      if (listed && listed !== state.parish) Object.assign(listed, stamp);
      changed('details');
    }

    /** Close a sign's draft. The photo stays wherever a service or a detail names it. */
    async function doneWithSign() {
      const { rows } = root.AgoraSigns.compareSign(state.services, state.rules || [], today());
      const left = rows.filter(r => r.status === 'new').length;
      if (left && !confirm(`${left} service${left === 1 ? '' : 's'} on the sign ${left === 1 ? 'is' : 'are'} not on the timetable. Close it anyway?`)) return;
      clearTimeout(state.svcTimer);
      state.svcTimer = null;
      if (state.draft) {
        const r = await http('DELETE', `/api/admin/drafts/${state.draft.id}`);
        if (!r.ok && r.status !== 404) return signError((r.body && r.body.error) || 'It could not be closed — check the connection.');
        state.draft = null;
      }
      close();
      if (opts.onClose) opts.onClose();
    }

    // ── saved drafts at this parish ──

    async function refreshStrip() {
      const strip = $('strip');
      if (!state.parish) { strip.hidden = true; return; }
      const r = await http('GET', `/api/admin/drafts?parish=${encodeURIComponent(state.parish.id)}`);
      const others = (r.ok && Array.isArray(r.body) ? r.body : [])
        .filter(d => !state.draft || d.id !== state.draft.id);
      if (state.closed || !others.length) { strip.hidden = true; strip.innerHTML = ''; return; }
      strip.hidden = false;
      const SHOWN = 3;
      strip.innerHTML = `<div class="ee-section-title">Saved drafts here</div>` + others.map((d, i) => {
        const dates = d.cards.map(c => c.date).filter(Boolean).sort();
        const when = dates.length ? ` · ${dateLabel(dates[0])}${dates.length > 1 ? ` – ${dateLabel(dates[dates.length - 1])}` : ''}` : '';
        return `<div class="ee-strip-row" data-draft="${d.id}"${i >= SHOWN ? ' hidden' : ''}>`
          + (d.poster_path ? `<span class="pg-thumb ee-strip-pic"><img class="ee-strip-thumb" src="${esc(thumbOf(d.poster_path))}" alt="">${AP() ? AP().markHTML(d.poster_path) : ''}</span>` : '<span class="ee-strip-thumb ee-strip-nothumb"></span>')
          + `<span class="ee-strip-text"><b>${esc(draftTitle(d))}</b>${esc(when)}<small>${esc(savedAgo(d))}</small></span>`
          + '<button type="button" class="ee-link" data-act="continue">Continue</button>'
          + '<button type="button" class="ee-link ee-link-danger" data-act="discard">Discard</button></div>';
      }).join('') + (others.length > SHOWN
        ? `<button type="button" class="ee-link" data-act="more">${others.length - SHOWN} more saved draft${others.length - SHOWN > 1 ? 's' : ''}</button>` : '');
      const more = strip.querySelector('[data-act="more"]');
      if (more) more.addEventListener('click', () => {
        strip.querySelectorAll('.ee-strip-row[hidden]').forEach(r => { r.hidden = false; });
        more.remove();
      });
      strip.querySelectorAll('.ee-strip-row').forEach(rowEl => {
        const id = Number(rowEl.dataset.draft);
        rowEl.querySelector('[data-act="continue"]').addEventListener('click', () => loadDraft(id));
        rowEl.querySelector('[data-act="discard"]').addEventListener('click', async () => {
          if (!confirm('Discard that draft? Nothing in it is published, and it cannot be brought back.')) return;
          await http('DELETE', `/api/admin/drafts/${id}`);
          refreshStrip();
        });
      });
    }

    function savedAgo(d) {
      const mins = Math.round((Date.now() - Date.parse(d.updated_at)) / 60000);
      const ago = mins < 2 ? 'just now' : mins < 60 ? `${mins} minutes ago` : mins < 1440
        ? `${Math.round(mins / 60)} hours ago` : `${Math.round(mins / 1440)} days ago`;
      if (d.source === 'whatsapp') {
        const sender = senderOf(d);
        return `From WhatsApp ${ago}${sender ? ` · sent by ${sender}` : ''}`;
      }
      const who = String(d.created_by || '').split('@')[0];
      return `Saved ${ago}${who ? ` · started by ${who}` : ''}`;
    }

    /**
     * A PDF poster made pictures, a page each, in its place (PUT
     * …/poster?from=, worker/routes/admin.mjs): a gallery to swipe through,
     * as a poster of several pictures is. `made` when they are made already
     * (dropPdf). The read stands: it was of the PDF itself. Two tabs making
     * them at once is one; the other is told so and shows it. Publishing
     * waits for it: a PDF is never an event's poster.
     */
    function pictureForward(d, made = null) {
      const run = pictureNow(d, made);
      state.picturing = run;
      run.finally(() => {
        if (state.picturing === run) state.picturing = null;
        // Read shows again once the pages are pictures.
        if (!state.closed) sync();
      });
      return run;
    }
    async function pictureNow(d, made) {
      const from = d.poster_path;
      if (!isPdf(from)) return;
      const prev = state.status || {};
      const busy = 'Making pictures of the PDF\u2019s pages…';
      if (!made) setStatus(busy, 'busy');
      const settle = (text, tone, o) => { if (state.status && state.status.text === busy) setStatus(text, tone, o); };
      let blobs = made;
      if (!blobs || !blobs.length) {
        try {
          blobs = (await pdfPictures(from)).pictures;
        } catch {
          return settle('Pictures of this PDF could not be made here, so its events would go up without the poster. It was read all the same. Open the draft again to try again.', 'note');
        }
      }
      if (state.closed || !state.draft || state.draft.id !== d.id) return;
      const send = blobs.length > 1 ? pictureBody(blobs)
        : { body: blobs[0], headers: { 'Content-Type': blobs[0].type || 'image/jpeg' } };
      let res = null;
      try {
        res = await fetch(`/api/admin/drafts/${d.id}/poster?from=${encodeURIComponent(from)}`, {
          method: 'PUT', body: send.body, headers: send.headers,
        });
      } catch { /* below */ }
      const body = res ? await res.json().catch(() => null) : null;
      if (state.closed || !state.draft || state.draft.id !== d.id) return;
      const now = res && res.ok ? body : res && res.status === 409 && body && body.draft;
      if (!now) return settle('The pictures of the PDF could not be saved — check the connection, then open the draft again.', 'note');
      state.joined = { from, to: now.poster_path };
      state.draft.poster_path = now.poster_path;
      dropLocal();
      showPoster(now.poster_path || null);
      settle(prev.text || '', prev.tone || '', { retry: !!prev.retry });
    }

    async function loadDraft(id) {
      clearTimeout(state.watchTimer);
      await flushAll();
      abortRead();
      const r = await http('GET', `/api/admin/drafts/${id}`);
      if (!r.ok) return showError((r.body && r.body.error) || 'That draft could not be opened.');
      state.joined = null;
      for (const c of state.cards) c.els.root.remove();
      state.cards = [];
      state.multi = false;
      clearTimeout(state.svcTimer);
      state.svcTimer = null;
      state.svcOpen = new Set();
      state.wantCards = false;
      // The draft says where it is — it may have been moved since it was listed.
      const at = parishById(r.body.parish_id) || { id: r.body.parish_id, name: r.body.parish_name };
      if (!state.parish || at.id !== state.parish.id) setParish(at);
      else if (!state.rules) loadRules();
      setDraft(r.body);
      for (const row of r.body.cards) cardFromServer(newCard(), row);
      if (!state.cards.length) newCard();
      if (state.cards.length > 1) enterMulti();
      dropLocal();
      showPoster(r.body.poster_path || null);
      const what = r.body.poster_path ? 'poster' : 'message';
      if (r.body.read_status === 'reading') {
        setStatus(`This ${what} is still being read. It will be filled in here when it is done.`, 'note', { retry: true });
        state.read = { ctrl: null, active: false, blob: null };
        watchRead(r.body.id);
      } else if (r.body.read_status === 'failed') {
        setStatus(`Reading this ${what} did not finish.`, 'error', { retry: true });
        state.read = { ctrl: null, active: false, blob: null };
      } else if (r.body.poster_path) {
        setStatus(readSummary(r.body), 'done');
      } else setStatus('');
      state.readFinished = r.body.read_status === 'read';
      // A PDF: read as the PDF, and pictures of its pages made now. (A
      // WhatsApp forward of several pictures is a gallery already: the
      // server folds an old one's pictures into it, foldPictures.)
      if (isPdf(r.body.poster_path)) pictureForward(r.body);
      state.cards.forEach(refreshCard);
      renderSign();
      renderIntent();
      updateHead();
      sync();
      refreshStrip();
      scanByItself(r.body);
    }

    /**
     * A poster never read as a draft — one started from a suggestion, which
     * kept only the first event its read found (suggestions.mjs
     * fillFromRead) — or whose read failed, is read as the draft opens
     * (Kevin, 11 Dec 2026: "Read the poster by itself if it was a
     * suggestion or the poster wasn't read properly"). Once a draft for
     * each time the editor is open, so a read that fails again waits for
     * Try again; after a PDF's pages are made pictures, which it reads.
     */
    function scanByItself(d) {
      if (!d.poster_path || (d.read_status != null && d.read_status !== 'failed')) return;
      if (state.scanned.has(d.id)) return;
      state.scanned.add(d.id);
      const go = () => {
        if (state.closed || !state.draft || state.draft.id !== d.id || (state.read && state.read.active)) return;
        if (!state.draft.poster_path) return;
        startRead(null);
      };
      if (state.picturing) state.picturing.then(go, go);
      else go();
    }

    // ── the parish ──
    //
    // A poster dropped at the wrong parish is the usual reason to change it:
    // the read says whose poster it is (worker/lib/drafts.mjs placeRead), and
    // the editor offers that parish in one tap. The picker does the rest. The
    // cards move with the draft, on the Worker, which also takes off a venue
    // that was only the new parish's own address (moveDraft).

    // Whose it is: the one list every parish is chosen from
    // (parish-picker.js), holding the parishes this person may add to.
    let parishField = null;
    /** Where "how far" is from in this editor's lists: the parish it is at. */
    const originOf = (p) => (p && p.lat != null ? { lat: p.lat, lng: p.lng, label: p.name } : null);
    function renderPicker() {
      // At no parish yet (an owner's WhatsApp forward), the picker asks for one.
      const at = placed() ? state.parish : null;
      const o = {
        parishes: editableParishes(opts.parishes, may, at),
        value: at ? at.id : null,
        title: 'Choose the parish', placeholder: 'Choose the parish…', lone: true,
        origin: originOf(state.parish) || (opts.pickOrigin ? opts.pickOrigin() : null),
        first: state.parish ? state.parish.jurisdiction : null,
        onChange: (id) => moveTo(id),
      };
      if (parishField) parishField.update(o);
      else parishField = root.AgoraParishPicker.field($('parish'), o);
      el.classList.toggle('ee-no-parish', !state.parish);
    }

    function renderSuggestion() {
      const box = $('suggest');
      const s = state.parish && state.draft
        && parishSuggestion(state.draft.read_parish, state.parish.id, opts.parishes, may);
      box.hidden = !s;
      if (!s) { box.innerHTML = ''; return; }
      const not = placed() ? `, not ${esc(state.parish.name)}` : '';
      if (s.kind === 'move') {
        box.innerHTML = `<span>This poster looks like it is from <b>${esc(s.parish.name)}</b>${not}.</span>`
          + '<button type="button" class="ee-btn ee-btn-small" data-ee="move-suggested">Move it there</button>';
        box.querySelector('[data-ee="move-suggested"]').addEventListener('click', () => moveTo(s.parish.id));
      } else if (s.kind === 'notYours') {
        box.innerHTML = `<span>This poster looks like it is from <b>${esc(s.parish.name)}</b>, which is not one of your parishes — somebody who edits it can add it there.</span>`;
      } else {
        box.innerHTML = placed()
          ? `<span>The poster names <b>${esc(s.name)}</b>. If that is not ${esc(state.parish.name)}, choose its parish above.</span>`
          : `<span>The poster names <b>${esc(s.name)}</b>: choose its parish above.</span>`;
      }
      sync();
    }

    /** Point everything that hangs off the parish at a new one. */
    function setParish(next) {
      state.parish = next;
      // Its languages up front are its jurisdiction's (lang-picker.js).
      if (root.AgoraLangPicker && root.AgoraLangPicker.setJurisdiction) root.AgoraLangPicker.setJurisdiction(el, next && next.jurisdiction);
      // Another parish, another timetable: what a sign is set beside, and what
      // a card can be a change to (the move unlinks them on the Worker).
      state.rules = null;
      state.keptByHand = false;
      loadRules();
      for (const c of state.cards) {
        c.unlinkedFrom = '';
        if (c.els && c.els.zone) c.els.zone.textContent = tzHint();
        // Where it is held is chosen from the other parishes, nearest this one.
        if (c.venue && c.venue.setHost) c.venue.setHost(next || {});
        // The day's services are looked up in the parish's zone, and "replaces"
        // shows the new parish's: both start again, and a tick on a service the
        // list no longer shows goes with them (renderReplaces).
        c.candidates = null;
        if (c.els && c.els.combine.open) renderCombine(c);
        else if (c.fields.replaces.length) loadCandidates(c);
      }
      renderPicker();
      renderSuggestion();
      refreshStrip();
      state.cards.forEach(refreshCard);
      if (opts.onParishChange) opts.onParishChange(next);
    }

    /** Move the draft — or, before there is one, just the editor — to another parish. */
    async function moveTo(pid) {
      const stay = () => parishField.set(state.parish ? state.parish.id : null);
      const next = parishById(pid);
      if (!next || (state.parish && next.id === state.parish.id)) {
        stay();
        return;
      }
      if (!state.parish) { setParish(next); begin(); return; }
      showError('');
      // Nothing saved yet: the draft is made where the editor now is.
      if (!state.draft && !state.creating) { setParish(next); sync(); return; }
      state.moving = true;
      sync();
      // What is typed goes first, to the draft where it is; then the draft goes.
      await flushAll();
      if (state.creating) await state.creating;
      if (state.closed) return;
      if (state.draft) {
        const r = await http('PATCH', `/api/admin/drafts/${state.draft.id}`, { parish_id: next.id });
        state.moving = false;
        if (!r.ok) {
          stay();
          sync();
          return showError((r.body && r.body.error) || 'The draft could not be moved — check the connection.');
        }
        setParish(next);
        setDraft(r.body);
        // Squared with the new parish on the Worker (draft-read.mjs
        // squareMoved): its services' dates, its events on file, what an
        // event elsewhere replaces here. The cards show it.
        for (const row of r.body.cards || []) {
          const card = state.cards.find(c => c.id === row.id);
          if (card) cardFromServer(card, row, { keepLocal: true });
        }
        state.cards.forEach(refreshCard);
        // And the read's summary says it of this parish, not the last.
        if (r.body.poster_path && r.body.read_status === 'read') setStatus(readSummary(r.body), 'done');
      } else {
        state.moving = false;
        setParish(next);
      }
      showMessage(`Moved to ${next.name}.`, 'note');
      sync();
    }

    // ── publishing ──

    function sync() {
      if (state.closed) return;
      const reading = !!(state.read && state.read.active);
      // A card marked to discard is not published, so neither counts nor holds Publish up.
      const n = state.cards.filter(c => c.publish.state !== 'done' && !discarding(c)).length;
      const binned = state.cards.filter(discarding).length;
      const blocked = state.cards.filter(c => !discarding(c) && C && C.blockers(checksFor(c)).length);
      const quiet = state.cards.every(isPristine);
      const pub = $('publish');
      pub.textContent = state.publishing ? 'Publishing…' : n > 1 ? `Publish all ${n}` : 'Publish';
      pub.disabled = reading || state.publishing || !n || blocked.length > 0 || !placed();
      $('save-draft').disabled = state.publishing;
      $('discard').disabled = state.publishing;
      renderReadButton(reading);
      $('add-card').disabled = state.publishing;
      // Each card's "Held every …?" waits for the read, and for whatever is being added or published.
      for (const c of state.cards) if (c.els) refreshRegular(c);
      // Not while the poster is read (the Worker squares the read with the
      // parish it started at), published, or already on its way somewhere.
      const still = reading || state.publishing || state.moving;
      if (parishField) parishField.disable(still);
      const mv = el.querySelector('[data-ee="move-suggested"]');
      if (mv) mv.disabled = still;
      // A sign's draft ends with Done where Publish would be: what it adds is
      // added as it goes, and its one card is empty.
      const only = signOnly();
      el.classList.toggle('ee-sign-only', only);
      $('add-card').textContent = !only ? '+ Add another event'
        : signShown() ? '+ Add an event from it as well' : '+ Add an event instead';
      $('done').hidden = !only;
      $('done').disabled = reading || state.signBusy;
      const ready = $('readiness');
      if (reading) ready.textContent = 'Publish opens once the poster has been read.';
      else if (!placed() && !quiet) ready.textContent = 'Choose its parish to publish it.';
      else if (!n && binned) ready.textContent = 'Every event here is marked to discard — keep one to publish it, or Discard the draft.';
      else if (blocked.length && !quiet) {
        const first = blocked[0];
        // Each as it is written, only its first letter made small ("link it" was not a sentence's start).
        const what = C.blockers(checksFor(first)).map(c => c.text.replace(/\.$/, ''))
          .map(t => t.charAt(0).toLowerCase() + t.slice(1)).join(', ');
        const name = state.multi ? `“${first.fields.title || dateLabel(first.fields.date) || 'An event'}” ` : '';
        const sentence = `${name}${name ? what : what.charAt(0).toUpperCase() + what.slice(1)}`;
        ready.textContent = `${sentence}${blocked.length > 1 ? ` — and ${blocked.length - 1} more` : ''}.`;
      } else ready.textContent = addsLine();
      updateHead();
    }

    /**
     * Scan, on the poster beside Replace and Remove: the poster the draft has,
     * read into its cards — Scan again once it has been. Not while it is being
     * read (here, or on the server: watchRead), while a PDF's pages are made
     * pictures, or while the cards are published or the draft moved.
     */
    function renderReadButton(reading) {
      const b = $('read');
      const d = state.draft;
      b.hidden = !d || !d.poster_path || reading || d.read_status === 'reading'
        || !!state.picturing || state.publishing || state.moving;
      const again = !!d && (d.read_status === 'read' || d.read_status === 'failed');
      b.querySelector('span').textContent = again ? 'Scan again' : 'Scan';
      b.setAttribute('aria-label', again ? 'Scan the poster again' : 'Scan the poster');
      b.title = again ? 'Scan the poster again, for anything not filled in yet' : 'Scan the poster, to fill in its events';
    }

    /**
     * What Publish will do to the timetable, said before it does it: "Publish
     * adds St Emilia's Mums Group to the timetable, then Fri 6 Nov onto it."
     * Empty when it adds nothing there.
     */
    function addsLine() {
      if (!root.AgoraSigns || !state.rules) return '';
      const { rows } = root.AgoraSigns.compareSign(state.services, state.rules, today());
      const parts = [];
      state.services.forEach((sv, i) => {
        const dates = datesOf(i).filter(c => serviceRunsOn(sv, occDate(c.fields.occurrence)));
        if (!dates.length || !rows[i] || rows[i].status !== 'new') return;
        parts.push(`${String(sv.title || '').trim() || 'its service'} to the timetable, then ${dates.map(c => dateLabel(occDate(c.fields.occurrence))).join(', ')} onto it`);
      });
      if (!parts.length) return '';
      if (!state.parish || !may('schedule.create', state.parish.id)) {
        return 'Somebody who edits this parish’s timetable has to add the service first, or each date can be unlinked, by the link at its top, to go up as an event of its own.';
      }
      return `Publish adds ${parts.join('; and ')}.`;
    }

    async function ensureCandidates(card) {
      if (card.fields.replaces.length && card.candidates == null) await loadCandidates(card);
    }

    $('publish').addEventListener('click', async () => {
      showError('');
      await flushAll();
      if (state.cards.some(c => c.saveState === 'error')) {
        return showError('Some changes have not been saved yet — fix what is marked, then publish.');
      }
      if (!(await ensureDraft())) return;
      // The poster being made one picture (a PDF's, a forward's) goes on first.
      if (state.picturing) await state.picturing.catch(() => {});
      state.publishing = true;
      sync();
      const events = [], proposals = [];
      let stopped = null;
      // Decided before anything goes: publishing changes how many cards there are.
      const binned = new Set(state.cards.filter(discarding));
      // A date of a service the poster also gives, not on the timetable yet:
      // that service goes on first, and the date onto it (Kevin, 5 Nov 2026).
      await addLinkedServices(state.cards.filter(c => c.publish.state !== 'done' && !binned.has(c)));
      for (const card of state.cards) {
        if (card.publish.state === 'done' || binned.has(card)) continue;
        if (isNewOcc(card.fields.occurrence)) {
          card.publish = { state: 'error', message: linkProblem(card) };
          refreshCard(card);
          continue;
        }
        if (!card.id) { await save(card); if (!card.id) { card.publish = { state: 'error', message: 'Not saved yet.' }; continue; } }
        await ensureCandidates(card);
        const asking = needsAsk(card);
        card.publish = { state: 'busy', message: '' };
        showMessage(`Publishing ${events.length + 1} of ${state.cards.filter(c => c.publish.state !== 'done' && !binned.has(c)).length + events.length}…`, 'busy');
        const r = await http('POST', `/api/admin/draft-events/${card.id}/publish`,
          asking ? { propose: (card.fields.ask_reason || '').trim() || true } : {});
        if (r.ok) {
          card.publish = { state: 'done', message: '' };
          // A service written onto an occurrence the timetable no longer runs
          // answers with no event to show.
          if (r.body.event) events.push(r.body.event);
          if (r.body.proposal_id) proposals.push(r.body.proposal_id);
        } else if (r.status === 403 && r.body && r.body.proposable) {
          card.publish = { state: 'refused', message: r.body.error || '', outside: r.body.outside || [] };
        } else if (r.body && r.body.gone && hereOnFile(card)) {
          // Its own event on file went since the read: a new one is for a person to say.
          forgetOnFile(card);
          card.publish = { state: 'error', message: 'That event is not on file here any more. Publish again to add it as a new one.' };
        } else if (r.body && r.body.gone && card.fields.host_event_id) {
          // Their event went (cancelled, or taken down) since the read: this
          // card would be a new one there now, which is for a person to say.
          card.fields.host_event_id = '';
          card.touched.add('host_event_id');
          card.pending.host_event_id = null;
          schedule(card, 0);
          card.publish = { state: 'error', message: `That event is not on file at ${nameOf(card.fields.host_parish_id)} any more. Publish again to add it there as a new one, or make it your own.` };
        } else {
          card.publish = { state: 'error', message: (r.body && r.body.error) || (r.status ? `Not published (${r.status}).` : 'Not published — check the connection.') };
          if (!r.status) { stopped = card; break; }
        }
        refreshCard(card);
      }
      state.publishing = false;
      // Everything else published: the marked cards go with the draft, which
      // nothing else holds now (the poster stays, the events name it).
      if (binned.size && state.cards.every(c => binned.has(c) || c.publish.state === 'done') && state.draft) {
        for (const c of binned) clearTimeout(c.timer);
        const r = await http('DELETE', `/api/admin/drafts/${state.draft.id}`);
        if (r.ok || r.status === 404) for (const c of binned) c.publish = { state: 'done', message: '' };
      }
      // Published cards leave the list; what is left is what still needs a person.
      for (const c of state.cards.filter(x => x.publish.state === 'done')) c.els.root.remove();
      state.cards = state.cards.filter(c => c.publish.state !== 'done');
      if (!state.cards.length) {
        state.draft = null;
        showMessage('');
        close();
        if (opts.onPublished) opts.onPublished({ events, proposals });
        return;
      }
      if (state.cards.length === 1) state.multi = false;
      for (const c of state.cards) c.open = c.publish.state !== 'idle' && c === state.cards.find(x => x.publish.state !== 'idle');
      state.cards.forEach(refreshCard);
      const asks = state.cards.filter(c => c.publish.state === 'refused').length;
      showMessage(events.length
        ? `${events.length} published. ${state.cards.length} still to go${asks ? ' — part of it needs an owner, so add a reason and publish again' : ''}.`
        : asks ? 'Part of this needs an owner — add a reason and publish again; your own parish’s half goes up either way.'
          : stopped ? 'Publishing stopped — check the connection and try again.' : 'Nothing was published — see what is marked.',
      asks && !stopped ? 'note' : 'error');
      sync();
    });

    /** Saved and closed, or false (and said why) when something did not save. */
    async function saveDraft() {
      await flushAll();
      if (state.cards.some(c => c.saveState === 'error')) {
        showError('Some changes have not been saved — check the connection, or fix what is marked.');
        return false;
      }
      close();
      if (opts.onClose) opts.onClose();
      return true;
    }
    $('save-draft').addEventListener('click', () => saveDraft());

    const hasAnything = () => !!(state.draft || state.cards.some(c => Object.values(c.fields).some(v => v && v.length)));

    /** `asked`: the person already chose Discard (the app's card bar), so no second question. */
    async function discard({ asked = false } = {}) {
      const poster = state.draft && state.draft.poster_path;
      const question = state.cards.length > 1
        ? `Discard these ${state.cards.length} events${poster ? ' and the poster' : ''}? Nothing is published.`
        : `Discard this event${poster ? ' and its poster' : ''}? Nothing is published.`;
      if (!asked && hasAnything() && !confirm(question)) return false;
      abortRead();
      for (const c of state.cards) clearTimeout(c.timer);
      if (state.creating) await state.creating;
      if (state.draft) {
        const r = await http('DELETE', `/api/admin/drafts/${state.draft.id}`);
        if (!r.ok && r.status !== 404) {
          showError((r.body && r.body.error) || 'It could not be discarded — check the connection.');
          return false;
        }
        state.draft = null;
      }
      close();
      if (opts.onClose) opts.onClose();
      return true;
    }
    $('discard').addEventListener('click', () => discard());

    function close() {
      if (state.closed) return;
      // Whatever is still waiting to save goes now — the page outlives the
      // dialog, so these finish after it has closed.
      for (const c of state.cards) flush(c);
      if (state.svcTimer) { clearTimeout(state.svcTimer); saveServices(); }
      abortRead();
      clearTimeout(state.watchTimer);
      state.closed = true;
      document.removeEventListener('paste', onPaste);
      // Pictures shown from this browser, let go once nothing could still be loading them.
      const local = [...(state.objectUrls || []), state.objectUrl].filter(Boolean);
      if (local.length) setTimeout(() => local.forEach(u => URL.revokeObjectURL(u)), 60000);
    }

    // ── start ──

    /** A blank card at the chosen parish. */
    function begin() {
      newCard();
      loadRules();
      refreshStrip();
      if (!touchFirst()) requestAnimationFrame(() => { const t = state.cards[0] && state.cards[0].els.inputs.title; if (t) t.focus(); });
      sync();
    }

    renderPicker();
    if (opts.draftId) loadDraft(opts.draftId);
    else if (state.parish) begin();
    else if (!touchFirst()) requestAnimationFrame(() => $('parish').focus());
    sync();

    return {
      close,
      dropFile,
      saveDraft: () => saveDraft(),
      discard: () => discard({ asked: true }),
      /** Typed in, read, or saved: something Close would lose or keep. */
      get hasAnything() { return hasAnything(); },
      /** Publishing, or moving parish: not the moment to leave. */
      get busy() { return !!(state.publishing || state.moving); },
      get draftId() { return state.draft && state.draft.id; },
      get parishId() { return state.parish && state.parish.id; },
    };
  }

  // shrinkPoster too: "Suggest edits" adds a poster to a suggested event at
  // the same size the editor stores one (admin.html suggestPage).
  // readClipboardImage and friends too: the timetable's "Add an image"
  // (editing.js addService) has the same Paste pill.
  const api = { open, summaryLine, summaryParts, serviceLine, serviceWhen, dateChanges, draftTitle, timeRange, dateLabel, askNeeded,
    textToLangs, langsToText, takesRead, editableParishes, parishSuggestion, shrinkPoster, pictureBody, senderOf,
    MAX_PICTURES, cardWeekday, serviceFromCard, isPdf, pdfPictures, thumbOf, PDF_THUMB, MAX_PDF_BYTES,
    occDate, occOf, isNewOcc, serviceRunsOn,
    canReadClipboard, readClipboardImage, pasteNote, pastePillHTML };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.AgoraEventEditor = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
