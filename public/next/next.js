// orthodoxy.au — v3.
//
// A page around a map rather than a map under a sheet. Borrowed, piece by piece:
//   NextThere   the viewport card: nothing on the map but full screen, and a
//               chip under it that counts what is in view and shows its logos.
//   Apple Maps  the parish card (glass toolbar, a summary line, a floating
//               + ☆ … bar) and Guides: rows of collections that open as cards.
//   App Store   the What's on shelf, poster first.
//   The app     its filter pills, behind a button beside the chips, opening
//               under it with the map still in sight.
//
// Order of the page is the answer to "how do I get into the feed": Today first,
// then the curated shelves, and underneath them, always, every service and
// event day after day for as long as you scroll — the way reviews wait at the
// bottom of a place in Google Maps.
//
// Data is the app's: /api/bundle through bundle.js and the /shared/ projection.
// Lists live in this browser, and Favourites is the same store the old app's
// star wrote. Somebody who may edit does it here (next/editing.js).
//
// Links are the app's too: the filters are url-state.js's, read and written
// in the same grammar (/greek/en, /sun/liturgy, /sgr+snb, /sgr, /102). The
// Worker answers every one with this page, its head saying what the link is
// (worker/routes/pages.mjs). The link shows on the page as it builds.
//
// v3 replaced the app at / (app.js, app.css, filters.js). Where a comment here
// names one of them, it is where a piece came from; git history has them.

(function () {
  'use strict';

  // ── Small things ──────────────────────────────────────────────────────

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;

  // ── Drawing ───────────────────────────────────────────────────────────
  //
  // A box is written as a string, and written again when the map moves, a
  // day is tapped, a sign-in answers. paint() makes the box read as the
  // string says and touches nothing that already does (shared/morph.js): a
  // row still wanted stays the element it was, and a logo or poster on screen
  // is never made a second time. Set whole (innerHTML), every picture was a
  // new one, blank for a frame or more: the flashing (Kevin, 16 Nov 2026).
  // A box a script fills by hand since (the week bar) is an island there:
  // data-keep.
  const paint = (el, html) => window.AgoraMorph.morph(el, html);

  // Which pictures the page has drawn, and which it could not. One not yet
  // drawn waits its turn (lazy, low priority: on a slow phone a logo shared
  // the line with the map's fonts and tiles, and the map is what the page is
  // waiting on). One drawn already is in the browser's hands, and asked for
  // lazily again it was blank until the browser next looked: so it is asked
  // for outright, to be drawn with its row. One that failed is not asked for
  // again for a minute (a thumbnail Cloudflare will not cut, not at all).
  const PIC = { seen: new Set(), bad: new Map(), kept: [] };
  for (const i of document.images) if (i.complete && i.naturalWidth) PIC.seen.add(i.getAttribute('src'));
  const picBad = (src) => { const t = PIC.bad.get(src); return t != null && (src.startsWith('/cdn-cgi/') || Date.now() - t < 60000); };
  /** A picture's address and how it is to be fetched, as its attributes. */
  const pic = (src) => `src="${esc(src)}" alt=""${PIC.seen.has(src) ? ' decoding="sync"' : ' loading="lazy" fetchpriority="low"'}`;
  document.addEventListener('load', (ev) => {
    const i = ev.target;
    if (i && i.tagName === 'IMG') { PIC.seen.add(i.getAttribute('src')); PIC.bad.delete(i.getAttribute('src')); }
  }, true);
  // A picture that did not come. A thumbnail falls back to the whole poster
  // (posterThumb); a logo leaves its initials; a row goes without its poster.
  document.addEventListener('error', (ev) => {
    const i = ev.target;
    if (!i || i.tagName !== 'IMG' || !i.hasAttribute('src')) return;
    PIC.bad.set(i.getAttribute('src'), Date.now());
    const full = i.getAttribute('data-full'), box = i.parentNode;
    if (full) { i.removeAttribute('data-full'); i.setAttribute('src', full); return; }
    if (i.classList.contains('ethumb') || (box && box.classList.contains('av'))) i.remove();
    else if (box && box.classList.contains('pimg')) box.classList.add('noimg');
  }, true);
  // The wide layout (next.css): cards come in from the right, not up from the foot.
  const WIDE = matchMedia('(min-width: 1080px)');
  const DAY = 86400000;
  const TZ = 'Australia/Sydney';

  const JURIS = {
    greek: { short: 'Greek', long: 'Greek Orthodox' },
    antiochian: { short: 'Antiochian', long: 'Antiochian Orthodox' },
    serbian: { short: 'Serbian', long: 'Serbian Orthodox' },
    russian: { short: 'Russian', long: 'Russian Orthodox' },
    romanian: { short: 'Romanian', long: 'Romanian Orthodox' },
    macedonian: { short: 'Macedonian', long: 'Macedonian Orthodox' },
  };
  const JURIS_ORDER = ['greek', 'antiochian', 'serbian', 'russian', 'romanian', 'macedonian'];
  const jColor = (j) => (window.agoraJurisdictionColor ? window.agoraJurisdictionColor(j) : '#888');

  // Kinds, in the groups the app's toolbar already uses: Services, Talks, Socials.
  const kindLabel = (k) => (window.AgoraEventTypes ? window.AgoraEventTypes.eventTypeLabel(k) : k);
  function roundel(kind, big) {
    const c = window.AgoraEventTypes.kindColors(kind || 'other', dark());
    const l = kindLabel(kind || 'other');
    return `<span class="roundel${big ? ' big' : ''}" style="--k-bg:${c.bg};--k-fg:${c.fg}" title="${esc(l)}" aria-label="${esc(l)}">${esc(l[0])}</span>`;
  }
  /** A kind in its roundel's colours, said in full: the pill over an event card's title. `light`: in the light scheme's, on a band of colour. */
  function kindPill(kind, light = false) {
    const c = window.AgoraEventTypes.kindColors(kind || 'other', !light && dark());
    return `<span class="kpill" style="--k-bg:${c.bg};--k-fg:${c.fg}">${esc(kindLabel(kind || 'other'))}</span>`;
  }

  // ── State ─────────────────────────────────────────────────────────────

  const S = {
    mapCard: null,           // the card of parishes the map is in: { el, ids }
    parishes: [],
    byId: new Map(),
    rules: [],               // the bundle's schedules, parish fields joined
    rulesByParish: new Map(),
    loc: null,               // { lat, lng } once the person says where they are
    inView: null,            // Set of parish ids the viewport holds (null before the map)
    fetched: new Map(),      // stored events read on their own, outside the bundle (fetchEvent)
    bounds: null,
    juris: null,             // a jurisdiction, or several from the filters: url-state.js's shape
    f: null,                 // the filters, in the app's shape (blankFilters)
    loadedTo: null,          // the last day the bundle holds
    loads: 0,                // bumped as the bundle widens
    panel: null,             // the filters open under their button: { pushed }
    todayAll: false,         // the page's Today opened in full with Show all (clipToday)
    mineAll: false,          // the same of Saved's or Favourites' month, cut off again as each is turned on
    todayMode: null,         // the page's Today as your bookmarks ('bm') or favourites ('fav'), not the map's (todayMine)
  };

  /**
   * The filters as the app keeps them (state.filters), so the shared readers
   * of a link (url-state.js) and of a timetable (timetable.js) take them as
   * they are. `monasteries` is /monasteries; `listId` names the saved list a
   * set of parishes came from, and `timesOnly` is this page's own, which no
   * link carries.
   */
  const blankFilters = () => ({
    // `day` is one weekday or several, as services.js holds them (null, 3, [3, 5]).
    kind: null, kindSub: null, lang: null, langStrict: false, day: null, dayGroup: null, part: null, service: null,
    location: null, monasteries: false, parishIds: null, listId: null, timesOnly: false,
    // A parish link's own words (/smmp/disco): what is asked of its card, as the search box reads them.
    words: null,
  });
  S.f = blankFilters();

  try {
    const l = JSON.parse(localStorage.getItem('agora_location') || 'null');
    if (l && isFinite(l.lat) && isFinite(l.lng)) S.loc = { lat: +l.lat, lng: +l.lng };
  } catch { /* none */ }

  // ── Time ──────────────────────────────────────────────────────────────

  const fmtCache = new Map();
  function partsIn(zone, ms) {
    let f = fmtCache.get(zone);
    if (!f) {
      f = new Intl.DateTimeFormat('en-AU', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      fmtCache.set(zone, f);
    }
    const o = {};
    for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
    return { date: `${o.year}-${o.month}-${o.day}`, hm: `${o.hour}:${o.minute}` };
  }
  /** An event's wall clock where it is held: { date, hm }. */
  function local(e) {
    if (e.start_local) return { date: e.start_local.slice(0, 10), hm: e.start_local.slice(11, 16) };
    return partsIn(e.timezone || TZ, Date.parse(e.start_utc));
  }
  // Asked thousands of times in a card's drawing, and a new formatter each
  // time (resolvedOptions) is most of what a card cost: the answer kept a second.
  let todayAt = 0, todayWas = '';
  function todayKey() {
    const now = Date.now();
    if (now - todayAt > 1000 || now < todayAt) { todayAt = now; todayWas = partsIn(Intl.DateTimeFormat().resolvedOptions().timeZone || TZ, now).date; }
    return todayWas;
  }
  function addDays(key, n) {
    const d = new Date(key + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  /** "9am", "6:30pm". */
  function hm12(hm) {
    if (!hm) return '';
    let [h, m] = hm.split(':').map(Number);
    const ap = h >= 12 ? 'pm' : 'am';
    h = h % 12 || 12;
    return m ? `${h}:${String(m).padStart(2, '0')}${ap}` : `${h}${ap}`;
  }
  /** The app's time (formatEventTime in app.js): "9", a small ":30", a small "AM". No serif. */
  function timeHTML(hm) {
    if (!hm) return '';
    const [h, m] = hm.split(':').map(Number);
    const mm = m ? `<span class="t-min">:${String(m).padStart(2, '0')}</span>` : '';
    return `<span class="t-time">${h % 12 || 12}${mm}<span class="t-mer">${h >= 12 ? 'pm' : 'am'}</span></span>`;
  }
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WD_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dayLabel(key, long) {
    const t = todayKey();
    const d = new Date(key + 'T00:00:00Z');
    const base = `${(long ? WD_LONG : WD)[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
    if (key === t) return long ? `Today · ${base}` : 'Today';
    if (key === addDays(t, 1)) return long ? `Tomorrow · ${base}` : 'Tomorrow';
    return base;
  }
  /** "Thursday 19 November", with its year when it is not this one. */
  function fullDate(key) {
    const d = new Date(key + 'T00:00:00Z');
    return `${WD_LONG[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_LONG[d.getUTCMonth()]}${key.slice(0, 4) === todayKey().slice(0, 4) ? '' : ` ${key.slice(0, 4)}`}`;
  }
  /**
   * An event's day and time as its card says them, a line each (Kevin,
   * 9 Nov 2026): "Today · Monday 9 November" over "6:30pm – 8:30pm". Over
   * days (a weekend camp), the span over each end's time and day; a vigil
   * past midnight is one night.
   */
  function eventWhen(start, last, overDays) {
    const t = todayKey();
    if (overDays) {
      const a = new Date(start.date + 'T00:00:00Z'), b = new Date(last.date + 'T00:00:00Z');
      // One month's is said once: "Friday 13 – Sunday 15 November".
      const from = start.date.slice(0, 7) === last.date.slice(0, 7) ? `${WD_LONG[a.getUTCDay()]} ${a.getUTCDate()}` : fullDate(start.date);
      return { day: `${from} – ${fullDate(last.date)}`, time: `${hm12(start.hm)} ${WD[a.getUTCDay()]} – ${hm12(last.hm)} ${WD[b.getUTCDay()]}` };
    }
    const rel = start.date === t ? 'Today · ' : start.date === addDays(t, 1) ? 'Tomorrow · ' : '';
    return { day: rel + fullDate(start.date), time: `${hm12(start.hm)}${last && last.hm ? ` – ${hm12(last.hm)}` : ''}` };
  }
  function whenShort(e) {
    const l = local(e);
    const t = todayKey();
    const d = new Date(l.date + 'T00:00:00Z');
    const day = l.date === t ? 'Today' : l.date === addDays(t, 1) ? 'Tomorrow'
      : (Date.parse(l.date) - Date.parse(t) < 6 * DAY) ? WD[d.getUTCDay()] : `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
    return `${day} ${hm12(l.hm)}`;
  }
  /** Two short lines for the summary: "Sun" over "8:30am"; "Today" when it is. */
  function summaryWhen(e) {
    const l = local(e);
    const d = new Date(l.date + 'T00:00:00Z');
    const near = Date.parse(l.date) - Date.parse(todayKey()) < 6 * DAY;
    const day = l.date === todayKey() ? 'Today' : near ? WD[d.getUTCDay()] : `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
    return `${esc(day)}<br>${esc(hm12(l.hm))}`;
  }
  const endMs = (e) => e.end_utc ? Date.parse(e.end_utc) : Date.parse(e.start_utc) + (e.event_type === 'liturgy' ? 2 : 1.25) * 3600000;

  // ── Distance and place ────────────────────────────────────────────────

  function km(a, b) {
    const R = 6371, r = Math.PI / 180;
    const dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
    const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  // Whole kilometres, a decimal only under one (Kevin, 12 Nov 2026): 0.6km, 3km.
  const fmtKm = (d) => (Math.round(d * 10) < 10 ? `${Math.max(1, Math.round(d * 10)) / 10}km` : `${Math.round(d)}km`);
  /** How far, in the app's blues: the nearer, the deeper (app.css .distance-near/-mid/-far). */
  const distClass = (d) => (d <= 5 ? 'distance-near' : d <= 15 ? 'distance-mid' : 'distance-far');
  const distHTML = (d, tag = 'em') => `<${tag} class="dist ${distClass(d)}">${esc(fmtKm(d))}</${tag}>`;
  /** Distance only in location mode, as the summary line asks. */
  const distOf = (p) => (S.loc && p && isFinite(p.lat)) ? km(S.loc, p) : null;
  const sortOrigin = () => S.loc || (map ? (({ lng, lat }) => ({ lat, lng }))(map.getCenter()) : null);
  /** Around you, as the page opens where it knows where you are: degrees east–west and north–south either side. */
  const LOC_BOX = [0.35, 0.28];
  /** How far a row is held from `o`, as its row says it (eventRow): Infinity where it has no place. */
  const rowKm = (e, o) => { const at = e.lat != null ? e : S.byId.get(e.parish_id); return o && at && isFinite(at.lat) ? km(o, at) : Infinity; };
  /**
   * Rows at one time nearest first, to you, else to where the map is looking
   * (Kevin, 14 Nov 2026): three Vespers at 6pm, the one down the road first.
   * The times keep their order.
   */
  function byTimeNear(list, o = S.loc || sortOrigin()) {
    if (!o || list.length < 2) return list;
    const d = new Map(list.map(e => [e, rowKm(e, o)]));
    return list.slice().sort((a, b) => Date.parse(a.start_utc) - Date.parse(b.start_utc) || d.get(a) - d.get(b));
  }
  /** Nearest on, and you somewhere to measure from. */
  const nearOn = () => S.near && !!S.loc;
  /** How far from you, as a row says it (fmtKm): '' where it has no place. */
  const kmLabel = (e) => { const d = rowKm(e, S.loc); return isFinite(d) ? fmtKm(d) : ''; };
  /**
   * Nearest: by how far from you as the rows say it, whatever the time; those
   * that say the same distance by their time; those with no place last.
   */
  function byNear(list) {
    const r = new Map(list.map(e => { const k = kmLabel(e); return [e, k ? parseFloat(k) : Infinity]; }));
    return list.slice().sort((a, b) => (r.get(a) === r.get(b) ? 0 : r.get(a) - r.get(b)) || Date.parse(a.start_utc) - Date.parse(b.start_utc));
  }
  /**
   * Nearest's slots, as the time's are: the rows that say the same distance
   * share it, said once, each still saying its time (Kevin, 14 Nov 2026).
   */
  const kmSlotsOf = (list) => TL.slotsOf(byNear(list), kmLabel);

  const CITIES = [
    ['Sydney', -33.87, 151.21], ['Melbourne', -37.81, 144.96], ['Brisbane', -27.47, 153.03], ['Perth', -31.95, 115.86],
    ['Adelaide', -34.93, 138.6], ['Canberra', -35.28, 149.13], ['Hobart', -42.88, 147.33], ['Darwin', -12.46, 130.84],
    ['Newcastle', -32.93, 151.78], ['Wollongong', -34.42, 150.89], ['Gold Coast', -28.02, 153.4], ['Sunshine Coast', -26.65, 153.07],
    ['Geelong', -38.15, 144.36], ['Townsville', -19.26, 146.82], ['Cairns', -16.92, 145.77], ['Toowoomba', -27.56, 151.95],
    ['Ballarat', -37.56, 143.85], ['Bendigo', -36.76, 144.28], ['Launceston', -41.43, 147.14], ['Auckland', -36.85, 174.76],
    ['Wellington', -41.29, 174.78], ['Christchurch', -43.53, 172.64], ['Dunedin', -45.87, 170.5], ['Albury', -36.08, 146.92],
  ];
  function placeName(lat, lng, zoom) {
    if (zoom < 6.5) return lng > 166 ? 'New Zealand' : 'Oceania';
    let best = null, bd = Infinity;
    for (const [n, la, lo] of CITIES) { const d = km({ lat, lng }, { lat: la, lng: lo }); if (d < bd) { bd = d; best = n; } }
    if (bd > 160) return lng > 166 ? 'New Zealand' : 'Australia';
    return best;
  }

  // ── Parishes: what they hold ──────────────────────────────────────────

  function rulesOf(pid) { return S.rulesByParish.get(pid) || []; }
  function liveRule(r) {
    if (!r.active) return false;
    const t = todayKey();
    return !(r.effective_to && r.effective_to < t);
  }
  /**
   * A parish's services that say what language they are in: its timetable,
   * and the one-offs ahead it holds or hosts. Not one it only takes part in:
   * an English Vespers at Crows Nest with 27 Greek parishes along is not
   * English at those 27 (Kevin, 28 Oct 2026).
   */
  const langRows = (pid) => [...rulesOf(pid).filter(liveRule), ...upcomingOneOffs(pid, { own: true })];
  /**
   * A parish's languages: what its services are tagged with, in any order,
   * and never the parish's own column (a directory's "Greek, English" at
   * every Greek parish). No tagged services, no languages (timetable.js).
   */
  function parishLangs(p) { return window.AgoraTimetable.parishLangsOf(langRows(p.id)); }
  /** Does a parish hold a service in this language (only in it, when strict)? */
  function hasLang(p, lang, strict = false) {
    return !!p && window.AgoraTimetable.parishAnswersLang(langRows(p.id), { lang, strict });
  }

  // ── Lists: collections first, filters second ──────────────────────────
  //
  // Favourites is the current app's star (agora-favourites, [{id, at}]), so a
  // parish starred there is starred here. Every other list is new: a name and
  // its parishes, in this browser.

  const FAV = 'agora-favourites', LISTS = 'agora-lists';
  function readLS(k) { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } }
  function writeLS(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* this page only */ } savedChanged(k); }
  const favIds = () => readLS(FAV).map(f => f.id).filter(id => S.byId.has(id));
  const isFav = (pid) => readLS(FAV).some(f => f.id === pid);
  function toggleFav(pid) {
    const l = readLS(FAV), was = isFav(pid);
    writeLS(FAV, was ? l.filter(f => f.id !== pid) : [{ id: pid, at: Date.now() }, ...l]);
    // Signed in, this star is one of the count; a visitor's is this browser's alone.
    if (syncAs && favCounts.has(pid)) { favCounts.set(pid, Math.max(0, favCounts.get(pid) + (was ? -1 : 1))); paintFavCount(pid); }
    toast(isFav(pid) ? 'Added to Favourites' : 'Removed from Favourites');
    renderLists();
    renderInView();
    // Its Parish only events come and go with the star (scopedOpen).
    renderFeeds();
    syncMap();
    followList();
  }
  const userLists = () => readLS(LISTS);
  function allLists() {
    return [{ id: 'fav', name: 'Favourites', ids: favIds(), fav: true }, ...userLists().map(l => ({ ...l, ids: (l.ids || []).filter(id => S.byId.has(id)) }))];
  }
  function listById(id) { return allLists().find(l => l.id === id); }
  function inList(listId, pid) { return listId === 'fav' ? isFav(pid) : (userLists().find(l => l.id === listId)?.ids || []).includes(pid); }
  function toggleInList(listId, pid) {
    if (listId === 'fav') return toggleFav(pid);
    const ls = userLists();
    const l = ls.find(x => x.id === listId);
    if (!l) return;
    l.ids = l.ids || [];
    const had = l.ids.includes(pid);
    l.ids = had ? l.ids.filter(x => x !== pid) : [pid, ...l.ids];
    writeLS(LISTS, ls);
    toast(had ? `Removed from ${l.name}` : `Added to ${l.name}`);
    renderLists();
    followList();
  }
  /** A list switched on as a filter follows the list as it changes, and so does the link. */
  function followList() {
    if (!S.f.listId) return;
    const l = listById(S.f.listId);
    S.f.parishIds = l && l.ids.length ? new Set(l.ids) : null;
    if (!S.f.parishIds) S.f.listId = null;
    refilter({ url: 'replace' });
  }
  /** The saved list holding exactly these parishes, for a link like /sgr+snb to wear its name. */
  function listMatching(ids) {
    const l = allLists().find(x => x.ids.length === ids.size && x.ids.every(id => ids.has(id)));
    return l ? l.id : null;
  }
  /** A name no other list has: "Parishes to visit", then "Parishes to visit (2)". */
  function freeName(name, exceptId = null) {
    const base = name.trim().slice(0, 80) || 'My list';
    const taken = new Set(allLists().filter(l => l.id !== exceptId).map(l => l.name.toLowerCase()));
    let out = base;
    for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${base} (${i})`;
    return out;
  }
  function newList(name, firstPid) {
    const ls = userLists();
    const l = { id: 'l' + Date.now().toString(36), name: freeName(name), ids: firstPid ? [firstPid] : [], at: Date.now() };
    writeLS(LISTS, [l, ...ls]);
    renderLists();
    return l;
  }
  function renameList(id, name) {
    const ls = userLists();
    const l = ls.find(x => x.id === id);
    if (!l) return null;
    l.name = freeName(name, id);
    writeLS(LISTS, ls);
    renderLists();
    if (S.f.listId === id) refilter({ url: 'replace' });
    return l;
  }
  /** A list, gone: only the list — its parishes, and anything starred, stay as they are. */
  function deleteList(id) {
    writeLS(LISTS, userLists().filter(x => x.id !== id));
    renderLists();
    followList();
  }

  // Bookmarks are the current app's too (agora-bookmarks, [{ id, kind, at }]):
  // a date — a stored event, or one of a rule's by its "<rule>:<date>" id —
  // or a whole service, by its rule. They stay in this browser: a date's
  // link expires, so a list of them is not a link. The page calls them Save
  // and Saved, never "bookmark" (Kevin, 12 Nov 2026); the code and what is
  // stored keep the old word, so nothing kept has to move.
  const BOOKMARKS = 'agora-bookmarks';
  const ruleIdOf = (e) => {
    if (e.schedule_id != null) return String(e.schedule_id);
    const m = String(e.id || '').match(/^(\d+):\d{4}-\d{2}-\d{2}$/);
    return m ? m[1] : null;
  };
  const isMarked = (kind, id) => id != null && readLS(BOOKMARKS).some(b => b.kind === kind && String(b.id) === String(id));
  /** Every bookmark, read once: the dates' ids and the services'. */
  function marks() {
    const ev = new Set(), ru = new Set();
    for (const b of readLS(BOOKMARKS)) (b.kind === 'rule' ? ru : ev).add(String(b.id));
    return { ev, ru };
  }
  /** Is this date bookmarked, itself or as one of its service's? */
  const isBookmarked = (e, m = marks()) => m.ev.has(String(e.id)) || m.ru.has(ruleIdOf(e));
  function toggleMark(kind, id) {
    const l = readLS(BOOKMARKS);
    const had = isMarked(kind, id);
    writeLS(BOOKMARKS, had ? l.filter(b => !(b.kind === kind && String(b.id) === String(id))) : [{ id: String(id), kind, at: Date.now() }, ...l]);
    return !had;
  }
  /** What is bookmarked and still to come: the dates, by day, and the services bookmarked whole. */
  function bookmarked() {
    const now = Date.now();
    const raw = window.agoraBundle.raw;
    const m = marks(), seen = new Set();
    const dates = feedFor(60).concat(raw?.events || [])
      .filter(e => endMs(e) > now && isBookmarked(e, m) && (visible(e) || tombOf(e)) && !seen.has(String(e.id)) && seen.add(String(e.id)))
      .sort((a, b) => Date.parse(a.start_utc) - Date.parse(b.start_utc));
    const rules = S.rules.filter(r => m.ru.has(String(r.id)) && liveRule(r));
    return { dates, rules };
  }

  // Saved views are the current app's saved filters (agora-saved-filters,
  // [{ url, path, at }]): a link to the page as its filters make it, kept to
  // come back to. They sit in Your lists beside the lists of parishes.
  const SAVED = 'agora-saved-filters';
  const savedViews = () => readLS(SAVED).filter(x => x && typeof x.path === 'string' && x.path !== '/').sort((a, b) => b.at - a.at);
  const isSavedView = (path) => savedViews().some(x => x.path === path);
  function toggleSavedView(path) {
    const had = isSavedView(path);
    const rest = readLS(SAVED).filter(x => x && x.path !== path);
    writeLS(SAVED, had ? rest : [{ url: location.origin + path, path, at: Date.now() }, ...rest]);
    return !had;
  }

  // ── Kept on the account ───────────────────────────────────────────────
  //
  // Signed in, favourites, lists, bookmarks and saved views are the account's
  // too (public/shared/saved.js, worker/lib/saved-items.mjs). The first time
  // this browser signs in as somebody, what it kept as a visitor joins their
  // account; after that the account is the copy — the page loads it, and every
  // change here sends the whole of it back. A change the send could not take
  // stays marked, and goes next time rather than being overwritten.

  const SV = window.AgoraSaved;
  const SYNCED_AS = 'agora-saved-account', UNSENT = 'agora-saved-unsent';
  const SYNC_KEYS = new Set(Object.values(SV.KEYS));
  let syncAs = null, sendTimer = null, edits = 0;
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* this page only */ } };
  // Nearest first (Kevin, 14 Nov 2026): one switch, kept on this phone, that
  // sorts Today and a card's Calendar by how far (nearOn, byNear).
  const NEAR_KEY = 'agora_nearest';
  S.near = lsGet(NEAR_KEY) === '1';
  // The Calendar's view on a phone (Kevin, 14 Nov 2026), kept on it as
  // Nearest is: List, the list under a week whose month folds back to the
  // week when a day is tapped, for everyone; or Month, for whoever picks it,
  // the month open for good with only the day tapped under it (next/month.js).
  const VIEW_KEY = 'agora_cal_view';
  S.calView = lsGet(VIEW_KEY) === 'month' ? 'month' : 'list';
  function localSaved() {
    const d = {};
    for (const p of SV.PARTS) d[p] = readLS(SV.KEYS[p]);
    return d;
  }
  /** The account's copy into this browser. True when it changed anything. */
  function adoptSaved(doc) {
    const d = SV.clean(doc);
    if (SV.same(d, localSaved())) return false;
    for (const p of SV.PARTS) {
      const v = p === 'views' ? d.views.map(x => ({ url: location.origin + x.path, ...x })) : d[p];
      try { localStorage.setItem(SV.KEYS[p], JSON.stringify(v)); } catch { /* this page only */ }
    }
    return true;
  }
  function savedChanged(k) {
    if (!SYNC_KEYS.has(k)) return;
    edits++;
    lsSet(UNSENT, '1');
    if (!syncAs) return;
    clearTimeout(sendTimer);
    sendTimer = setTimeout(sendSaved, 800);
  }
  async function putSaved(merge) {
    const res = await fetch('/api/admin/saved', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ saved: SV.clean(localSaved()), merge }),
    }).catch(() => null);
    return res && res.ok ? res.json().catch(() => null) : null;
  }
  async function sendSaved() {
    const at = edits;
    const out = await putSaved(false);
    if (out && at === edits) lsSet(UNSENT, null);
    return out;
  }
  /** What is waiting to go to the account, sent now rather than after the pause. */
  async function flushSaved() {
    if (!syncAs || !lsGet(UNSENT)) return;
    clearTimeout(sendTimer);
    await sendSaved();
  }
  /**
   * Bring this browser and the account level: on load, and on coming back to
   * the tab. Answers who is signed in, or null for a visitor.
   */
  async function syncSaved() {
    const res = await fetch('/api/admin/saved', { cache: 'no-store' }).catch(() => null);
    const got = res && res.ok ? await res.json().catch(() => null) : null;
    if (!got || typeof got.identity !== 'string') return null;
    const who = got.identity.toLowerCase();
    const was = lsGet(SYNCED_AS);
    let doc = null;
    if (was == null) {
      // The first sign-in here: what this browser kept joins the account.
      const out = await putSaved(true);
      if (!out) return got;
      doc = out.saved;
    } else if (was !== who) {
      // Somebody else signed in here before: theirs is on their account.
      doc = got.saved || {};
    } else if (lsGet(UNSENT) || !got.saved) {
      // Changed here while the account could not hear, or the account has
      // nothing: this browser's copy is the newer one.
      await sendSaved();
    } else doc = got.saved;
    lsSet(SYNCED_AS, who);
    syncAs = who;
    if (doc) lsSet(UNSENT, null);
    if (doc && adoptSaved(doc)) {
      renderLists();
      renderInView();
      renderFeeds();
      syncMap();
      followList();
      repaintSheets();
    }
    return got;
  }

  // ── Filters ───────────────────────────────────────────────────────────
  //
  // The app's own readers, where it has them: timetable.js decides a kind,
  // services.js a service and a part of the day, locations.js a region. What
  // is this page's own is "with times". A language is timetable.js's: a
  // service by its own tags, anything else by its parish's services.

  const weekdayOf = (key) => new Date(key + 'T00:00:00Z').getUTCDay();
  /** Does a rule or an event answer what the filters ask: its kind, service, day and part of the day? */
  function whatMatches(row, f, isRule) {
    if (f.words) {
      const Q = wordsQ(f.words);
      if (Q && !window.AgoraSearch.answers(row, Q, whereWhen(row, isRule))) return false;
    }
    if (!window.AgoraTimetable.kindMatches(row, f)) return false;
    if (f.service && !window.AgoraServices.serviceMatches(f.service, row)) return false;
    const dow = isRule ? row.day_of_week : weekdayOf(local(row).date);
    if (!window.AgoraServices.dayMatches(f.day, dow)) return false;
    if (f.dayGroup && !window.AgoraServices.dayGroupMatches(f.dayGroup, dow, row)) return false;
    if (f.part && window.AgoraServices.partOfDayOf(row) !== f.part) return false;
    return true;
  }
  const asksWhat = (f) => !!(f.kind || f.service || f.day != null || f.dayGroup || f.part);
  /**
   * Where and when a row is, as search-words.js asks it: an event's date and
   * time on its parish's clock, whether its parishes hold a service in a
   * language, and the words they answer to (their names, initials,
   * addresses and jurisdictions), in which a search's words are found as
   * much as in its own. A rule happens on a weekday, which it carries.
   */
  function whereWhen(row, isRule) {
    const ids = isRule ? [row.parish_id] : eventParishIds(row);
    const parishLang = (lang) => ids.some(id => hasLang(S.byId.get(id), lang));
    const where = window.AgoraSearch.parishIdsOf(row).map(parishWordsOf).join(' ');
    if (isRule) return { parishLang, where };
    const l = local(row);
    return { date: l.date, hm: l.hm, parishLang, where };
  }
  const parishWordsMemo = new Map();
  /** What a parish answers to in a search (search-words.js parishWords), kept per bundle. */
  function parishWordsOf(id) {
    const p = S.byId.get(id);
    if (!p) return '';
    let m = parishWordsMemo.get(id);
    if (!m || m.p !== p) parishWordsMemo.set(id, m = { p, w: window.AgoraSearch.parishWords(p, JURIS[p.jurisdiction]?.long || '') });
    return m.w;
  }
  const wordsQs = new Map();
  /** What a link's words ask (/smmp/disco → "disco"), or null when they ask nothing ("the"). */
  function wordsQ(words) {
    if (!words || !words.length) return null;
    const SW = window.AgoraSearch, t = todayKey(), k = `${t}|${words.join('/')}`;
    if (!wordsQs.has(k)) {
      const Q = SW.parseQuery(SW.phraseOf(words), t);
      wordsQs.set(k, SW.asks(Q) ? Q : null);
    }
    return wordsQs.get(k);
  }
  const langIs = (l, want) => window.AgoraTimetable.langIs(l, want) || (want === 'Church Slavonic' && /slavonic|russian/i.test(l));
  const regionOf = (f) => (f.location && window.AgoraLocations ? window.AgoraLocations.resolveLocation(f.location) : null);

  /** One jurisdiction or several (url-state.js), as a list. */
  const jList = (j) => window.AgoraUrlState.jurisdictionsOf(j);
  /** Does a parish answer these filters? Collections ask it of their own filters. */
  function parishMatches(p, f, juris) {
    if (juris && !jList(juris).includes(p.jurisdiction)) return false;
    const loc = regionOf(f);
    if (loc && !window.AgoraLocations.locationMatchesParish(loc, p)) return false;
    if (f.monasteries && !window.AgoraTimetable.isMonastery(p)) return false;
    if (f.parishIds && !f.parishIds.has(p.id)) return false;
    if (f.lang && !hasLang(p, f.lang, f.langStrict)) return false;
    if (f.timesOnly && !rulesOf(p.id).some(liveRule)) return false;
    if (asksWhat(f) && !rulesOf(p.id).some(r => liveRule(r) && scopedOpen(r, f, true) && whatMatches(r, f, true))
      && !upcomingOneOffs(p.id).some(e => whatMatches(e, f, false))) return false;
    return true;
  }
  function parishPasses(p) {
    return parishMatches(p, S.f, S.juris);
  }
  const visible = (e) => !e.is_tombstone && (!e.status || e.status === 'approved') && !e.break_from && !e.combined_into_event_id;
  // The three tombstones (public/shared/project.mjs): a date that is off and
  // says so, struck through on its parish's card, as the app's parish page
  // has it. Nothing disappears (docs/editing.md). A suppressed date ('hidden')
  // is the one that goes without notice; only its own link still opens it.
  const TOMB = { cancelled: 'Cancelled', combined: 'Combined', break: 'Break' };
  const tombOf = (e) => (e && TOMB[e.status]) || null;
  // What the veil over an off event's poster and words says (worker/lib/page-card.mjs).
  const OFF_SAYS = { cancelled: 'This event has been cancelled', combined: 'Combined with another event', break: 'On a break', hidden: 'Suppressed' };
  function eventParishIds(e) { return [e.parish_id, ...(e.extra_parishes || []).map(x => x.id || x.parish_id || x)].filter(Boolean); }
  /**
   * May a Parish only row (the pill on its form) show here? It is its
   * parish's own business, so it shows where the parish is named: its own
   * card, and a list or a link that holds the parish (/sgr+snb, Favourites,
   * a list you made). And for whoever starred the parish it is as if it were
   * public, everywhere (Kevin, 30 Oct 2026). A public row is always open.
   */
  function scopedOpen(row, f, isRule = false) {
    if (!row.parish_scoped) return true;
    const ids = isRule ? [row.parish_id] : eventParishIds(row);
    return ids.some(id => isFav(id) || !!(f && f.parishIds && f.parishIds.has(id)));
  }
  /** Does an event answer the page's filters? */
  function eventPasses(e, opts) {
    return eventMatches(e, S.f, S.juris, opts);
  }
  /** Does an event answer these filters? A collection asks it of its own. */
  function eventMatches(e, f, juris, { scoped = true } = {}) {
    if (!visible(e)) return false;
    if (scoped && !scopedOpen(e, f)) return false;
    const pids = eventParishIds(e);
    const ps = pids.map(id => S.byId.get(id)).filter(Boolean);
    if (juris && !ps.some(p => jList(juris).includes(p.jurisdiction))) return false;
    const loc = regionOf(f);
    if (loc && !ps.some(p => window.AgoraLocations.locationMatchesParish(loc, p))) return false;
    if (f.monasteries && !ps.some(p => window.AgoraTimetable.isMonastery(p))) return false;
    if (f.parishIds && !pids.some(id => f.parishIds.has(id))) return false;
    return rowAnswers(e, f, false);
  }
  /**
   * Does a rule or an event answer what the filters ask of it: its kind,
   * service, day, part of the day and language? A collection's timetables
   * keep the lines that do, and a parish's card lights them (its focus).
   * A service answers a language by its own tags; a talk or a social by its
   * parish holding a service in it.
   */
  function rowAnswers(row, f, isRule) {
    if (!whatMatches(row, f, isRule)) return false;
    if (!f.lang) return true;
    const T = window.AgoraTimetable;
    const pids = isRule ? [row.parish_id] : eventParishIds(row);
    return T.rowAnswersLang(row, { lang: f.lang, strict: !!f.langStrict },
      !T.isService(row) && pids.some(id => hasLang(S.byId.get(id), f.lang, f.langStrict)));
  }
  function inViewEvent(e) {
    if (!S.bounds) return true;
    if (isFinite(e.lat) && isFinite(e.lng) && e.lat != null) return S.bounds.contains([e.lng, e.lat]);
    return eventParishIds(e).some(id => S.inView && S.inView.has(id));
  }
  // A chip each: each jurisdiction and each day its own.
  const filterCount = () => { const f = S.f; return jList(S.juris).length + window.AgoraServices.daysOf(f.day).length + [f.kind, f.lang, f.dayGroup, f.part, f.service, f.location, f.monasteries, f.parishIds, f.timesOnly].filter(Boolean).length; };
  const filtersOn = () => filterCount() > 0;

  // ── Links ─────────────────────────────────────────────────────────────
  //
  // The app's grammar (url-state.js), written in the order the app writes it
  // (buildPathSegs in app.js): jurisdiction, region, day, part of the day,
  // service, kind, the parishes, language. /greek/en, /sun/liturgy, /sgr+snb.
  // A card with a link of its own takes the address while it is open, /sgr or
  // /102, and every card is a step the back button undoes.

  const acronymOf = (p) => String(p.acronym || p.id).toLowerCase().replace(/\s+/g, '');
  /** A parish by its acronym, or by its id for one without — as the app reads a link. */
  function parishBySlug(slug) {
    const k = String(slug || '').toLowerCase().replace(/\s+/g, '');
    if (!k) return null;
    return S.parishes.find(p => p.acronym && acronymOf(p) === k)
      || S.parishes.find(p => p.id.toLowerCase() === k) || null;
  }
  /** The path segments for a set of filters, or for one parish or one event. */
  function segsFor({ juris = null, f = blankFilters(), parish = null, focus = null, eventId = null, from = null } = {}) {
    const U = window.AgoraUrlState, SV = window.AgoraServices;
    // A date is where a list of days starts, never one day (/sgr/2026-10-25).
    // What a card lights is the link's too (/sgr/talk, /sgr/wed/liturgy).
    if (parish) {
      const x = focus || {};
      return [acronymOf(parish), ...(x.words || []), x.day != null ? SV.daySegment(x.day) : null, x.dayGroup, x.part, x.service,
        x.kind ? U.kindSegment(x.kind, x.kindSub) : null, from, U.englishSegment(x)].filter(Boolean);
    }
    if (eventId) return [String(eventId)];
    const segs = [];
    if (juris) segs.push(U.jurisdictionSegment(juris));
    if (f.location) segs.push(f.location);
    if (f.monasteries) segs.push('monasteries');
    if (f.day != null) segs.push(SV.daySegment(f.day));
    if (f.dayGroup) segs.push(f.dayGroup);
    if (f.part) segs.push(f.part);
    if (f.service) segs.push(f.service);
    const k = f.kind ? U.kindSegment(f.kind, f.kindSub) : null;
    if (k) segs.push(k);
    if (f.parishIds && f.parishIds.size) {
      const acrs = [...f.parishIds].map(id => S.byId.get(id)).filter(Boolean).map(acronymOf);
      if (acrs.length) segs.push(acrs.join('+'));
    }
    // A search's words, as the link had them (/antiochian/festival).
    if (f.words) segs.push(...f.words);
    if (from) segs.push(from);
    const lang = U.englishSegment(f);
    if (lang) segs.push(lang);
    return segs;
  }
  const pathOf = (segs) => '/' + (segs && segs.length ? segs.join('/') : '');
  const pageSegs = () => segsFor({ juris: S.juris, f: S.f });

  /** What an address asks for: { juris, f, parish, eventId }. Needs the parishes. */
  function readPath(pathname) {
    let r = window.AgoraUrlState.classifyPath(pathname, { today: todayKey() });
    // /disco/smmp: the parish may be any word nothing else claimed, and the
    // rest are what is asked of it (focusOf), as at /smmp/disco.
    if (r.parishSlugs && r.parishSlugs.length === 1 && !parishBySlug(r.parishSlugs[0])) {
      const named = r.words.find(parishBySlug);
      if (named) r = window.AgoraUrlState.parishNamed(r, named);
      // /village, /antiochian/festival: words that name no parish are a
      // search of the site (openWords), under whatever else the link says.
      else if (wordsQ([r.parishSlugs[0], ...r.words])) r = { ...r, parishSlugs: null, words: [r.parishSlugs[0], ...r.words] };
    }
    const f = blankFilters();
    if (r.location) f.location = r.location;
    if (r.monasteries) f.monasteries = true;
    const named = (r.parishSlugs || []).map(parishBySlug).filter(Boolean);
    const parish = r.parishSlugs && r.parishSlugs.length === 1 ? named[0] || null : null;
    if (!parish && named.length) {
      f.parishIds = new Set(named.map(p => p.id));
      f.listId = listMatching(f.parishIds);
    }
    // A kind, a service, a day, a part of the day or a language beside one
    // parish is that card's (focusOf). Across the page, /liturgy is the kind
    // filter with Liturgy chosen, and /vespers a service of its own.
    if (!parish) {
      if (r.kind) { f.kind = r.kind; f.kindSub = r.kindSub || null; }
      if (r.lang) { f.lang = r.lang; f.langStrict = !!r.langStrict; }
      const asKind = r.service && window.AgoraUrlState.kindOfService(r.service);
      if (asKind && !r.kind) [f.kind, f.kindSub] = asKind;
      else if (r.service) f.service = r.service;
      if (r.day != null) f.day = r.day;
      if (r.dayGroup) f.dayGroup = r.dayGroup;
      if (r.part) f.part = r.part;
    }
    // A date already past starts the list today, which is the list with no date.
    const from = r.dateFocus && r.dateFocus > todayKey() ? r.dateFocus : null;
    // /donate and /greek/donate are the parishes that take donations. A
    // parish's own (/smg/donate) went to its page from the Worker, unless it
    // has none on file: then its jurisdiction's, as the app had it.
    // One jurisdiction's donations; a link to several is everybody's.
    const one = typeof r.jurisdiction === 'string' ? r.jurisdiction : null;
    if (r.donate) return { juris: one, f, parish: null, eventId: null, from: null, donate: (parish && parish.jurisdiction) || one || 'all' };
    return { juris: r.jurisdiction || null, f, parish: parish ? parish.id : null, focus: parish ? focusOf(r) : null, eventId: r.eventId || null, from,
      words: !r.parishSlugs && !r.eventId && r.words.length ? r.words : null,
      // The sign-up form's link (/join, /smg/join): the form, over what else it opens (joinFrom).
      join: !!r.join };
  }
  /**
   * What a link asks of one parish, as filters: /sgr/talk, /sgr/wed/liturgy,
   * /sgr/evening, /sgr/en. Its card lights what answers and dims the rest,
   * hiding nothing; null when the link asks nothing of it.
   */
  function focusOf(r) {
    const x = { ...blankFilters(), kind: r.kind || null, kindSub: r.kindSub || null, service: r.service || null,
      day: r.day == null ? null : r.day, dayGroup: r.dayGroup || null, part: r.part || null, lang: r.lang || null, langStrict: !!r.langStrict,
      // Words that ask nothing ("the") are not kept: the link is the parish's.
      words: wordsQ(r.words) ? [...r.words] : null };
    return x.kind || x.service || x.day != null || x.dayGroup || x.part || x.lang || x.words ? x : null;
  }

  // The history. Every card is one entry; a filter changed with no card open
  // is one more, as at /. Closing a card is a step back, which lands later
  // (popstate), so anything that would write the address meanwhile waits for
  // it, or it would be written onto the entry being left.
  let ignorePops = 0, popTimer = null;
  const afterPop = [];
  const whenSettled = (fn) => { if (ignorePops) afterPop.push(fn); else fn(); };
  function settle() {
    ignorePops = 0;
    clearTimeout(popTimer);
    // What waited is written now: a step of its own leaves the
    // entry landed on as it was. With nothing waiting, that entry takes what
    // changed under the card (the filters screen), as the page is now.
    const waiting = afterPop.splice(0);
    if (waiting.length) waiting.forEach(fn => fn());
    else writeURL();
  }
  function goBack(n) {
    ignorePops++;
    try { history.go(-n); } catch { settle(); return; }
    // A step that never lands (nothing to go back to) must not hold the address forever.
    clearTimeout(popTimer);
    popTimer = setTimeout(() => { if (ignorePops) settle(); }, 700);
  }
  /** The address as things stand: the top card with a link of its own, else the page's filters. */
  function urlNow() {
    const top = [...stack].reverse().find(el => el._segs);
    return pathOf(top ? top._segs : pageSegs());
  }
  function writeURL({ push = false, step = false } = {}) {
    const target = urlNow();
    const st = { depth: stack.length };
    // A card is a step even where its address is the page's; a filter only when it changes the link.
    if (target !== location.pathname || step) {
      try { if (push) history.pushState(st, '', target); else history.replaceState(st, '', target); } catch { /* sandboxed */ }
    }
    renderLink();
  }
  const syncURL = (opts) => whenSettled(() => writeURL(opts));
  window.addEventListener('popstate', () => {
    if (ignorePops) { if (--ignorePops === 0) settle(); return; }
    // The back button with a card open closes it.
    const depth = (history.state && history.state.depth) || 0;
    if (depth < stack.length) {
      while (stack.length > depth) dropSheet();
      writeURL();
      return;
    }
    // Forward onto a card: the card its address names, over the page as it
    // is. Back or forward through the map's own filters (an entry with no
    // card): the address is the map's, as it was then.
    while (stack.length) dropSheet();
    const route = readPath(location.pathname);
    if (depth > 0 && opensCard(route, location.pathname)) openRoute(route, location.pathname, { entry: false });
    else applyPage(route);
  });

  /**
   * What a link names, its date aside. A card's date goes into its link
   * (setCardDate: the Greek card from 18 Nov is /greek/2026-11-18), so the
   * link opens that card again from that day, not a card of whatever the
   * map shows.
   */
  const meantAt = (path) => ({ ...window.AgoraUrlState.classifyPath(path, { today: todayKey() }), dateFocus: null, precision: null });
  /** The collection a link names (/en, /greek, /talks), as the page has it, or null. */
  function collectionAt(path) {
    const r = meantAt(path);
    const meant = window.AgoraCollections.collectionFor(r);
    if (meant) return COLL.get(meant.id) || null;
    // /greek/sun/liturgy: Sunday Liturgy under a jurisdiction, as its shelf opens it on /greek.
    const bare = r.jurisdiction && window.AgoraCollections.collectionFor({ ...r, jurisdiction: null });
    const c = bare && COLL.get(bare.id);
    return c ? underJuris(c, readPath(path).juris) : null;
  }
  /**
   * Follow one of this site's links from inside the page, as if it had been
   * opened: the card it names, over the page as it is; a link with no card
   * (/greek/qld) is a step of the map's.
   */
  function go(path) {
    if (panelOpen()) setPanel(false);
    const route = readPath(path);
    // /join from inside the page: the form over the page as it is.
    if (route.join && !route.parish) { becomeEditor({ juris: route.juris }); return; }
    if (opensCard(route, path)) { const opening = openRoute(route, path); if (route.join) joinFrom(route, opening); return; }
    applyPage(route);
    syncURL({ push: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /**
   * A saved view, from Your lists, is a card (Kevin, 6 Nov 2026): the one its
   * link opens, or, for jurisdictions or a place alone (/greek+serbian),
   * which the page's map would only turn to, a card of the parishes it
   * means, as a list's is. Its filters stay in it.
   */
  function openView(path) {
    if (panelOpen()) setPanel(false);
    const route = readPath(path);
    if (opensCard(route, path)) return openRoute(route, path);
    openInView({ link: route, view: path });
  }

  /**
   * Does an address open a card? A parish, an event, the donations, a
   * search's words, a collection (/sun/liturgy, /greek), or parishes asked
   * something (/smg+smk/feast, /wed/evening, a date). A card's filters are
   * that card's alone (Kevin, 5 Nov 2026): they never become the page's, so
   * closing it is the page as it was. A place alone (/greek/qld, /nsw) opens
   * none: it is a view of the map. A city's own page (/sydney; collections.js
   * PLACES) is the exception, a card of its parishes, since a search engine
   * reads the page after its script and found only a map there (Kevin, 10 Nov
   * 2026).
   */
  function opensCard(route, path) {
    const f = route.f;
    return !!(route.parish || route.eventId || route.donate || route.words || collectionAt(path)
      || route.from || f.parishIds || asksWhat(f) || f.lang || placeAt(path));
  }
  /** Is this address a city's own page (/sydney, /english/syd), which a search engine is offered? */
  function placeAt(path) {
    const c = window.AgoraCollections.collectionFor(meantAt(path));
    return !!c && c.group === 'place';
  }
  /** The map's own filters from an address with no card: /greek/qld, /nsw, a step back through them. */
  function applyPage(route, { animate = true } = {}) {
    S.juris = route.juris;
    S.f = route.f;
    refilter({ url: 'none' });
    frameRoute(route, animate);
  }
  /** The map turns to where a link is, its region or its parishes, and takes no filter from it. */
  function frameRoute(route, animate = true) {
    if (route.f.location) frameRegion(route.f.location, animate);
    else if (route.f.parishIds) fitTo(route.f.parishIds, animate);
  }
  /**
   * Open the card an address names, over the page as it is. A link that
   * asks something of one parish (/sgr/talks) opens the first that answers
   * it, in front of the parish's own, plain card.
   */
  function openRoute(route, path, { entry = true, animate = true } = {}) {
    // A parish's card leaves the page's map looking at it; a card of parishes
    // takes the map itself, and a city's leaves it on the city once it closes.
    if (route.parish || route.eventId || route.donate || placeAt(path)) frameRoute(route, animate);
    if (route.parish && route.focus) return openMatch(route.parish, route.focus, { entry, from: route.from });
    if (route.parish) return openParish(route.parish, { entry, from: route.from, focus: null });
    if (route.eventId) return openEvent(route.eventId, { entry });
    if (route.donate) return openDonate(route.donate === 'all' ? null : route.donate, { entry });
    if (route.words) return openWords(route, { entry });
    return openPageCard(route, path, { entry });
  }
  /** A region's parishes fill the small map; its whole box (Queensland reaches Torres Strait) would leave it empty. */
  function frameRegion(slug, animate) {
    const loc = window.AgoraLocations.resolveLocation(slug);
    if (!loc || !map) return;
    const ids = S.parishes.filter(p => window.AgoraLocations.locationMatchesParish(loc, p)).map(p => p.id);
    if (ids.length) return fitTo(ids, animate);
    const b = window.AgoraLocations.locationBbox(loc);
    // Fiji's box crosses the antimeridian, and MapLibre wants west < east.
    if (b && b[0] < b[2]) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 20, duration: animate ? 600 : 0 });
  }

  // The link, as it builds: the host faint, each segment in full, a parish in
  // its colour. Tap to copy. The same chip as the app's (updateModeUrl).
  const COPY_ICON = '<svg class="url-copy" viewBox="0 0 256 256" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M216 32H88a8 8 0 0 0-8 8v40H40a8 8 0 0 0-8 8v128a8 8 0 0 0 8 8h128a8 8 0 0 0 8-8v-40h40a8 8 0 0 0 8-8V40a8 8 0 0 0-8-8m-56 176H48V96h112Zm48-48h-32V88a8 8 0 0 0-8-8H96V48h112Z"/></svg>';
  function linkText(segs) {
    const host = location.host.replace(/^www\./, '');
    const piece = (x) => {
      const p = parishBySlug(x);
      return p ? `<span class="url-seg url-parish" style="color:${shown(jColor(p.jurisdiction))}">${esc(x)}</span>` : `<span class="url-seg">${esc(x)}</span>`;
    };
    let h = `<span class="url-host">${esc(host)}</span>`;
    for (const seg of segs) h += `<span class="url-sep">/</span>${seg.split('+').map(piece).join('<span class="url-sep">+</span>')}`;
    return h;
  }
  function linkChip(segs, id = '') {
    return `<button class="url-chip" type="button" ${id ? `id="${id}"` : ''} data-copy="${esc(pathOf(segs))}" aria-label="Copy this link"><span class="url-text">${linkText(segs)}</span>${COPY_ICON}</button>`;
  }
  /** Long links scroll to their end, faded where they hide something. */
  function fitLinks(root = document) {
    requestAnimationFrame(() => $$('.url-text', root).forEach(el => {
      el.scrollLeft = el.scrollWidth;
      el.classList.toggle('fade-left', el.scrollWidth > el.clientWidth + 1);
    }));
  }
  /**
   * This view's link, in the Filters at their foot (Kevin, 21 Nov 2026): an
   * island of the panel (data-keep), so the panel drawn again keeps it and
   * renderLink says what it now is. Tap to copy.
   */
  const pageLinkHTML = () => `<div class="fpanel-link" data-keep="page-link">${linkChip(pageSegs(), 'page-link')}</div>`;
  let lastLink = null;
  function renderLink() {
    const segs = pageSegs();
    const key = segs.join('/');
    // Remembered with the Filters shut too, so opening them glows at nothing.
    const was = lastLink;
    lastLink = key;
    const btn = $('#page-link');
    if (!btn || btn._copied) return;
    btn.dataset.copy = pathOf(segs);
    const el = btn.querySelector('.url-text');
    el.innerHTML = linkText(segs);
    // The whole link glows when it changes, in the colour of its parish if it names one.
    if (was !== null && key !== was) {
      const p = segs.map(x => x.split('+').map(parishBySlug).find(Boolean)).filter(Boolean).pop();
      el.style.setProperty('--glow', p ? shown(jColor(p.jurisdiction)) : 'var(--accent)');
      el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
    }
    fitLinks(btn.parentNode);
  }
  /** Words to the clipboard, the old way where the new one is refused. */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); } catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* nothing more to try */ }
      ta.remove();
    }
  }
  /** A day's link to the clipboard, and a tick where its icon was. */
  async function copyDay(btn) {
    await copyText(location.origin + btn.dataset.copyDay);
    btn.classList.add('copied');
    btn.innerHTML = CHECK;
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.classList.remove('copied'); btn.innerHTML = COPY_ICON; }, 1200);
  }
  /** A place's words to the clipboard, and a tick where its icon was, as a day's link. */
  async function copyAddress(btn) {
    await copyText(btn.dataset.copyText);
    const i = btn.querySelector('.ev-addr-copy');
    btn.classList.add('copied');
    if (i) i.innerHTML = CHECK;
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.classList.remove('copied'); if (i) i.innerHTML = COPY_ICON; }, 1200);
  }
  async function copyLink(btn) {
    await copyText(location.origin + btn.dataset.copy);
    const el = btn.querySelector('.url-text');
    const was = el.innerHTML;
    btn._copied = true;
    el.innerHTML = '<span class="url-copied">COPIED</span>';
    // Back as it was, unless its card was drawn again meanwhile and it says its link already.
    setTimeout(() => { btn._copied = false; if (el.querySelector('.url-copied')) el.innerHTML = was; if (btn.id === 'page-link') renderLink(); else fitLinks(btn.parentNode); }, 900);
  }

  // ── The feed, from the bundle ─────────────────────────────────────────

  // One list a length asked for: the page's two days, Saved and Favourites'
  // month (todayMine) and Saved's sixty days (bookmarked) are each asked on
  // every draw, and one kept list was each throwing the others' away.
  const feedCache = new Map();
  function feedFor(days) {
    const t = todayKey();
    const from = new Date(Date.now() - 6 * 3600000).toISOString();
    const to = new Date(Date.parse(addDays(t, days) + 'T14:00:00Z')).toISOString();
    const key = `${from.slice(0, 13)}|${to}|${S.loads}`;
    const had = feedCache.get(days);
    if (had && had.key === key) return had.list;
    const list = window.agoraBundle.feed(from, to).sort((a, b) => Date.parse(a.start_utc) - Date.parse(b.start_utc));
    feedCache.set(days, { key, list });
    return list;
  }
  /** A parish's one-offs ahead: its own, those held in its church and, unless `own`, those it takes part in. */
  function upcomingOneOffs(pid, { own = false } = {}) {
    const raw = window.agoraBundle.raw;
    if (!raw) return [];
    const now = Date.now();
    return (raw.events || []).filter(e => visible(e) && (e.parish_id === pid || e.location_parish_id === pid || (!own && (raw.event_parishes || []).some(x => x.event_id === e.id && x.parish_id === pid)))
      && endMs(e) >= now).sort((a, b) => Date.parse(a.start_utc) - Date.parse(b.start_utc));
  }

  // ── Posters, small ────────────────────────────────────────────────────
  //
  // A poster in a list is a thumbnail, cut to size by Cloudflare's image
  // resizing (/cdn-cgi/image/, Images → Transformations on the zone): the
  // poster itself is 250–370 KB, for a picture 44 px wide in Today. `width`
  // is in image pixels, enough for a 3x screen. Where resizing is off the
  // thumbnail's address answers 404, and the image falls back to the whole
  // poster (the page's error listener, by `data-full`); once one has, the
  // whole poster is what is asked for. '' for a poster that will not come.
  function posterThumb(path, width, cls = '') {
    // A poster of several pictures is drawn small as its first (shared/posters.js).
    const p = String(window.AgoraPosters.first(path) || '');
    const thumb = p.startsWith('/posters/') ? `/cdn-cgi/image/width=${width},quality=78,format=auto,fit=scale-down${p}` : '';
    if (picBad(p) && (!thumb || picBad(thumb))) return '';
    const c = cls ? `class="${cls}" ` : '';
    return thumb && !picBad(thumb) ? `<img ${c}${pic(thumb)} data-full="${esc(p)}">` : `<img ${c}${pic(p)}>`;
  }

  // ── Avatars ───────────────────────────────────────────────────────────

  /**
   * The logos nearest where the map is looking, asked for before they are
   * wanted: a parish that comes into view as the map moves has its logo in
   * hand, where it came a moment after its row, a white disc until then.
   * Once the map has drawn and the page is idle, one at a time, at low
   * priority, so the map's tiles never wait on them; and not at all for
   * somebody saving data.
   */
  const WARM = 40;
  let warming = null;
  function warmLogos() {
    if (warming || !map || !S.mapLoaded || (navigator.connection && navigator.connection.saveData)) return;
    const c = map.getCenter(), o = { lat: c.lat, lng: c.lng };
    const want = () => [...new Set(S.parishes.filter(p => p.logo_path && isFinite(p.lat) && p.lat != null)
      .sort((a, b) => km(o, a) - km(o, b)).slice(0, WARM).map(p => p.logo_path))].filter(src => !PIC.seen.has(src) && !picBad(src));
    if (!want().length) return;
    const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 3000 }) : setTimeout(fn, 400));
    const next = () => {
      const src = want()[0];
      if (!src) { warming = null; return; }
      // Kept (warming), so the browser keeps it drawn-ready until a row asks.
      const i = warming = new Image();
      i.fetchPriority = 'low';
      i.onload = () => { PIC.seen.add(src); PIC.kept.push(i); idle(next); };
      i.onerror = () => { PIC.bad.set(src, Date.now()); idle(next); };
      i.src = src;
    };
    warming = true;
    S.mapLoaded.then(() => idle(next));
  }

  function avatar(p, cls = '') {
    if (!p) return `<span class="av ${cls}"></span>`;
    const c = jColor(p.jurisdiction);
    const logo = p.logo_path && !picBad(p.logo_path) ? `<img ${pic(p.logo_path)}>` : '';
    return `<span class="av ${cls}" style="--j:${c}">${logo}<b>${esc((p.acronym || p.name || '?').slice(0, 3))}</b></span>`;
  }

  // ── Icons ─────────────────────────────────────────────────────────────

  const I = {
    x: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    up: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
    share: '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5"/><path d="M8 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-2"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    chat: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.5L3 21l2-5.4A8.5 8.5 0 1 1 21 11.5z"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>',
    signIn: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="M10 16l4-4-4-4M14 12H4"/></svg>',
    signOut: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M16 16l4-4-4-4M20 12H10"/></svg>',
    // The page's Filters button's (index.html), for a card's.
    filters: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 4v6M5 14v6M12 4v10M12 18v2M19 4v2M19 10v10"/><circle cx="5" cy="12" r="2"/><circle cx="12" cy="16" r="2"/><circle cx="19" cy="8" r="2"/></svg>',
    plusSm: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    star: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1-4.5-4.2 6.1-.8z"/></svg>',
    starOn: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor"><path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1-4.5-4.2 6.1-.8z"/></svg>',
    // A card's Calendar menu (calMenuHTML): List's three lines, Month's month, Today's ‹, the menu's tick.
    lines: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6.5h16M4 12h16M4 17.5h16"/></svg>',
    month: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="currentColor"><rect x="3" y="3" width="5" height="5" rx="1.3"/><rect x="9.5" y="3" width="5" height="5" rx="1.3"/><rect x="16" y="3" width="5" height="5" rx="1.3"/><rect x="3" y="9.5" width="5" height="5" rx="1.3"/><rect x="9.5" y="9.5" width="5" height="5" rx="1.3"/><rect x="16" y="9.5" width="5" height="5" rx="1.3"/><rect x="3" y="16" width="5" height="5" rx="1.3"/><rect x="9.5" y="16" width="5" height="5" rx="1.3"/><rect x="16" y="16" width="5" height="5" rx="1.3"/></svg>',
    toStart: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>',
    tick: '<svg class="pm-tick" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    list: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
    more: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
    phone: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/></svg>',
    globe: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>',
    map: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M9 4 3 6.5v13.5l6-2.5 6 2.5 6-2.5V4l-6 2.5z"/><path d="M9 4v13.5M15 6.5V20"/></svg>',
    chev: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>',
    // The footrest rises to the viewer's LEFT, Christ's right and the good
    // thief's side, as on every Orthodox cross (scripts/build-og-images.mjs).
    cross: '<svg viewBox="0 0 40 64" aria-hidden="true" fill="currentColor"><rect x="17" y="0" width="6" height="64" rx="1"/><rect x="9" y="9" width="22" height="5" rx="1"/><rect x="2" y="21" width="36" height="6" rx="1"/><rect x="9" y="44" width="22" height="5" rx="1" transform="rotate(20 20 46.5)"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>',
    place: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>',
    pin: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    // An event's what, when and where (eventFactsHTML), in outline as the clock is.
    cal: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    // Add to calendar (calendarMenu): the calendar with a + where its dates are.
    calAdd: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M12 13v5M9.5 15.5h5"/></svg>',
    where: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 21s-6.5-6.4-6.5-11.3a6.5 6.5 0 0 1 13 0C18.5 14.6 12 21 12 21z"/><circle cx="12" cy="9.7" r="2.3"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6.5 3.5h11v17L12 16.6l-5.5 3.9z"/></svg>',
    bookmarkOn: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6.5 3.5h11v17L12 16.6l-5.5 3.9z"/></svg>',
    live: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="2.3" fill="currentColor" stroke="none"/><path d="M8.3 8.3a5.2 5.2 0 0 0 0 7.4M15.7 8.3a5.2 5.2 0 0 1 0 7.4M5.4 5.4a9.3 9.3 0 0 0 0 13.2M18.6 5.4a9.3 9.3 0 0 1 0 13.2"/></svg>',
    heart: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"/></svg>',
    // Notifications (the account menu's, and its card).
    bell: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/></svg>',
    link: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg>',
  };

  // ── The map: the app's own, in a viewport ─────────────────────────────
  //
  // map.js, unchanged: the same basemap, dots, grapes, labels, halos, squares
  // and favourite stars as the map at /. This page hands it a state shaped
  // like app.js's — the parishes that pass this page's filters (a filter
  // prunes the map, as a jurisdiction or a language does there), the events of
  // today and tomorrow for the halos, the parish whose card is open as the
  // focus, and where the person is — and answers the few things it asks of
  // the page around it.

  let map = null;
  const mapState = {
    parishes: [],
    events: [],
    schedules: [],
    mode: 'events',
    filters: { jurisdiction: null, parishIds: null, lang: null, bookmarked: null, location: null },
    parishSheetFocus: null,
    selectionMode: false,
    locationActive: false,
    userLat: null,
    userLng: null,
    // This page frames the start itself (startMap), so the first load must
    // not fit the whole of Oceania over it.
    cameraOwned: true,
  };
  window.agoraStateRef = mapState;
  // The parish tapped on its own card's map is the card already open.
  window.openParishSheet = (id) => {
    const top = stack[stack.length - 1];
    if (top && top.classList.contains('parish') && top.dataset.pid === id) return;
    openParish(id);
  };
  window.agoraOpenEventSheet = (id) => openEvent(id);
  window.agoraIsFavourite = (id) => isFav(id);
  window.rawJurisColor = (j) => jColor(j);
  // No sheet covers this map, so a fit or a grape's fly-in centres on the
  // whole viewport.
  window.agoraIsDesktop = () => false;
  window.agoraSheetY = () => window.innerHeight;
  // What lights a halo, and which parishes are "active": this page's filters,
  // never the viewport (map.js's own rule).
  // Yours are lit whatever the filters ask, as Today has them.
  window.applyFilters = window.applyNonViewportFilters = (evs) => evs.filter(e => (S.todayMode && !S.mapCard ? visible(e) : eventPasses(e, { scoped: false })));
  window.agoraOnViewportMapPhase = () => onView();

  let dotAt = null;   // where the map last drew you (S.loc is a new object each time it is found)
  function syncMap() {
    if (!map) return;
    // In a card, the card's parishes and nothing of the page's.
    const own = S.mapCard;
    // Yours (Today's bookmark or star): their places only, lit by their own.
    const mode = !own && S.todayMode, mine = mode ? mineIds(mode) : null;
    const dim = S.juris || filtersOn();
    mapState.parishes = own ? S.parishes.filter(p => own.ids.has(p.id)) : mine ? S.parishes.filter(p => mine.has(p.id)) : dim ? S.parishes.filter(parishPasses) : S.parishes;
    mapState.events = own ? feedFor(2).filter(e => eventParishIds(e).some(id => own.ids.has(id))) : mine ? feedFor(2).filter(e => isMine(mode, e)) : feedFor(2);
    mapState.locationActive = !!S.loc;
    mapState.userLat = S.loc ? S.loc.lat : null;
    mapState.userLng = S.loc ? S.loc.lng : null;
    window.updateMap(mapState);
    // The blue dot is the map's own from its start, drawn where you were then:
    // where you are found later (Near me, Nearest) has to be told to it.
    if (S.loc !== dotAt) { dotAt = S.loc; window.agoraUpdateUserLocation(mapState.userLat, mapState.userLng); }
  }
  /** The open parish card's parish wears its logo on the map, as at /. */
  function setMapFocus(pid) {
    if (mapState.parishSheetFocus === (pid || null)) return;
    mapState.parishSheetFocus = pid || null;
    syncMap();
  }
  /** The map starts while the bundle is still on its way; it needs nothing from it. */
  async function startMap() {
    mapState.locationActive = !!S.loc;
    mapState.userLat = S.loc ? S.loc.lat : null;
    mapState.userLng = S.loc ? S.loc.lng : null;
    await window.initMap(mapState);
    map = window.agoraMap;
    // The map's own first full draw. initMap returns before it can happen, so
    // this is never too late to hear it.
    S.mapLoaded = new Promise(resolve => map.once('load', resolve));
    // Back from signing in, where it was looking; else where the person is;
    // else Sydney, where most of the parishes are.
    const back = takeSignInView();
    if (back) map.jumpTo({ center: [back.lng, back.lat], zoom: back.zoom });
    else map.fitBounds(S.loc ? [[S.loc.lng - LOC_BOX[0], S.loc.lat - LOC_BOX[1]], [S.loc.lng + LOC_BOX[0], S.loc.lat + LOC_BOX[1]]]
      : [[150.6, -34.15], [151.35, -33.6]], { animate: false, padding: 0 });
  }

  function onView() {
    if (!map) return;
    warmLogos();
    // In a card, the card's: what it lists follows it (cardMoved).
    if (S.mapCard) return cardMoved();
    S.bounds = map.getBounds();
    S.inView = new Set(S.parishes.filter(p => isFinite(p.lat) && p.lat != null && S.bounds.contains([p.lng, p.lat])).map(p => p.id));
    // Where the map is looking, said in the parish chip under it.
    S.place = placeOfMap();
    renderInView();
    renderFeeds();
  }
  /** Where the map is looking, in words: Near you, a city, Australia. */
  function placeOfMap() {
    const c = map.getCenter();
    return S.loc && km(S.loc, { lat: c.lat, lng: c.lng }) < 15 ? 'Near you' : placeName(c.lat, c.lng, map.getZoom());
  }
  function fitTo(ids, animate = true, around = S.loc, padding = 40) {
    const ps = [...ids].map(id => S.byId.get(id)).filter(p => p && isFinite(p.lat) && p.lat != null);
    if (!ps.length || !map) return;
    const near = around ? ps.filter(p => km(around, p) < 60) : [];
    const use = near.length >= 3 ? near : ps;
    const b = new maplibregl.LngLatBounds();
    use.forEach(p => b.extend([p.lng, p.lat]));
    map.fitBounds(b, { padding, maxZoom: 13, duration: animate ? 600 : 0 });
  }

  // ── A card's own map ──────────────────────────────────────────────────
  //
  // Every card of parishes (a collection, a list, a saved view, a link's, a
  // search's, In view) has the map at its top, showing its parishes and no
  // others, as Google's and Apple's lists open on their map (Kevin, 6 Nov
  // 2026). It scrolls away with the card, not held at its top (Kevin, 7 Nov
  // 2026); out of sight it draws nothing (map.js setupHaloGates). Closing it puts the map back on the
  // page as it was: its view, its filters, its shelves, none of which a card
  // ever touches. One map moved, not a second one: a phone keeps one WebGL
  // map and its tiles. On a wide screen the card is a panel beside the
  // page's map, in full view: the map stays where it is, over the dimmed
  // page, and is the card's until it closes (`beside`).
  //
  // A parish's card has the map too, the parish alone on it, close in on
  // its streets (Kevin, 18 Nov 2026): the same map moved in, under its bar,
  // and beside it on a wide screen. It is the map of one place: no Filters
  // on it (the card has its own) and nothing to show all of.

  let pageView = null, pageScroll = null, pageFull = false;
  const viewOf = () => { const c = map.getCenter(); return { center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() }; };
  const pinned = (ids) => ids.some(id => { const p = S.byId.get(id); return p && p.lat != null && isFinite(p.lat); });
  /** A card's parishes on its map: a collection's, or a parish card's own one. */
  const mapIdsOf = (el) => (el._coll ? el._coll.ids : el.classList.contains('parish') && el.dataset.pid ? [el.dataset.pid] : null);
  const mapsHere = (el) => { const ids = mapIdsOf(el); return !!ids && pinned(ids); };
  /** The map where it belongs: in the top card with parishes to show, else on the page. */
  function mapFollow() {
    if (!map) return;
    const el = stack.filter(mapsHere).pop();
    // A card under another keeps the map's room while the map is away
    // (mapToPage `keep`), so nothing in it moves; one with nowhere to show gives it up.
    for (const x of stack) if (x !== el && !mapsHere(x)) dropMapBox(x);
    if (!el) mapToPage();
    else if (!S.mapCard || S.mapCard.el !== el) mapToCard(el);
  }
  /** A card's room for the map, and what it made room for, gone. */
  function dropMapBox(el) {
    const box = el.querySelector('.sheet-scroll > .card-map');
    if (box) box.remove();
    el.classList.remove('has-map');
  }
  function mapToCard(el) {
    // Full screen is the page's: it comes back with the map (mapToPage).
    if (document.body.classList.contains('map-full')) { setFullscreen(false); pageFull = true; }
    map.stop();
    // Where the map was looking, on the page or in the card it was in: where this one first looks (frameCard).
    const was = { view: viewOf(), box: S.mapCard ? S.mapCard.el._bounds || seenBounds() : map.getBounds() };
    if (S.mapCard) mapToPage({ view: false, keep: true });
    // Where the page's map was looking, kept while cards have it.
    if (!pageView) pageView = was.view;
    const beside = WIDE.matches, one = !el._coll;
    // A parish's own map has no Filters of the page's on it (next.css body.map-one).
    document.body.classList.toggle('map-one', one);
    if (beside) {
      // The page's map in view, above the scrim, its full screen not the card's.
      if (pageScroll == null) pageScroll = window.scrollY;
      window.scrollTo({ top: 0 });
      document.body.classList.add('map-beside');
      besideRoom();
      $('#viewport').appendChild(showAllBtn());
    } else {
      // Its room, where it had it last (mapToPage `keep`), or made now.
      let box = el.querySelector('.sheet-scroll > .card-map');
      if (!box) {
        box = document.createElement('div');
        box.className = 'card-map';
        // The card drawn again leaves it be (paint: an island, CARD_MAP).
        box.dataset.keep = 'map';
        el.querySelector('.sheet-scroll').prepend(box);
      }
      box.appendChild($('#map'));
      // A collection's Filters go with it, and ask the card's (Kevin, 6 Nov 2026).
      if (!one) {
        box.appendChild($('#btn-filters'));
        box.appendChild(showAllBtn());
      }
      el.classList.add('has-map');
    }
    S.mapCard = { el, ids: new Set(mapIdsOf(el)), beside };
    map.resize();
    syncMap();
    // Back on a card it was in, where it was there, listing what it did;
    // else where it first looks (frameCard), listing what it shows. A
    // parish's, close in on it.
    if (el._view) { map.jumpTo(el._view); el._at = viewKey(); }
    else if (one) frameParish(el.dataset.pid, beside);
    else lookedAt(el, frameCard(el, beside, was));
    if (el._shownKey != null && shownKey(shownOf(el)) !== el._shownKey) repaintCollection(el, { keepDays: true });
    syncCounts();
    syncFilterBtns();
  }
  /** How much of the page's map the card beside it covers (next.css: .sheet at 1080px). */
  function besideCover() {
    const r = $('#viewport').getBoundingClientRect();
    return Math.max(0, r.right - (window.innerWidth - 12 - Math.min(460, window.innerWidth - 24)));
  }
  /** Room on the page's map for the card over its right side. */
  const besidePadding = () => ({ top: 40, bottom: 40, left: 40, right: besideCover() + 40 });
  /** The map's own buttons out from under the card (next.css: --beside). */
  function besideRoom() { $('#viewport').style.setProperty('--beside', `${Math.round(besideCover())}px`); }
  window.addEventListener('resize', () => { if (S.mapCard && S.mapCard.beside) besideRoom(); });
  /**
   * The map back on the page, where it was looking (`view`), unless another
   * card takes it next. `keep`: the card keeps the map's room, empty, as
   * does a card closing, so nothing in it moves while it is under the next
   * one or sliding away.
   */
  function mapToPage({ view = true, keep = false } = {}) {
    const own = S.mapCard;
    if (!own) return;
    own.el._view = viewOf();
    S.mapCard = null;
    if (fpop && fpop.btn === $('#btn-filters')) closeFilters();
    document.body.classList.remove('map-beside', 'map-one');
    showAllBtn().hidden = true;
    if (!own.beside) {
      $('#viewport').prepend($('#map'));
      $('#viewport').insertBefore($('#btn-filters'), $('#btn-locate'));
      $('#viewport').appendChild(showAllBtn());
      if (!keep && stack.includes(own.el)) dropMapBox(own.el);
    }
    syncCounts();
    syncFilterBtns();
    map.resize();
    syncMap();
    if (!view) return;
    if (pageView) { map.jumpTo(pageView); pageView = null; }
    if (pageScroll != null) { window.scrollTo({ top: pageScroll }); pageScroll = null; }
    if (pageFull) { pageFull = false; setFullscreen(true); }
    // What it shows again, which it stopped counting while it was away.
    onView();
  }
  /** A parish's own map: on it, close enough in to see its streets; beside a card, in what the card leaves. */
  function frameParish(pid, beside) {
    const p = pinOf(pid);
    if (!p) return;
    const at = [p.lng, p.lat];
    map.fitBounds([at, at], { padding: beside ? besidePadding() : 40, maxZoom: PARISH_ZOOM, duration: 0 });
  }
  const PARISH_ZOOM = 14;
  // A window made wider or narrower than a panel's: the map goes where that one keeps it.
  WIDE.addEventListener('change', () => {
    // The Month view is a phone's: a card's week bar as its view has it on this side of 1080px.
    for (const el of stack) viewWeek(el);
    monthFollow();
    if (!S.mapCard) return;
    const el = S.mapCard.el;
    mapToPage({ view: false });
    // Wide, no card keeps room for a map: it is beside them.
    for (const x of stack) dropMapBox(x);
    el._view = null;
    mapToCard(el);
  });

  // ── What a card's map shows is what the card lists ────────────────────
  //
  // Kevin's friend moved the map to his part of the country, opened
  // Weeknight services, and was shown every state's (13 Nov 2026). The
  // shelf's card is every parish's still, whatever the page's map shows;
  // inside it, its own map says which of them the card is about. Its Today,
  // its parishes, What's on and its Calendar keep to those the map has in
  // view, and follow it as it moves; the map shows the rest of them too, to
  // pan to, and Show all fits them. A parish with no pin is nowhere, so it
  // is never out of view.
  //
  // A collection opens where the page's map was looking, as the shelf
  // counted it ("4 in view"), or on the nearest of it when none was there.
  // What was named opens on all of it: a list, a saved view, a link's
  // parishes or place, a search's finds; and so does a link opened before
  // anybody looked at the page's map, by somebody we cannot place. In view
  // is the map's own card: every parish that answers it, where its map is,
  // and named for where that is.

  /** Is this parish where the map is looking? */
  const inBox = (b, p) => !!p && (p.lat == null || !isFinite(p.lat) || b.contains([p.lng, p.lat]));
  const pinOf = (id) => { const p = S.byId.get(id); return p && p.lat != null && isFinite(p.lat) ? p : null; };
  /** What the map shows: its box, less what a card beside it covers. */
  function seenBounds() {
    const box = map.getContainer();
    const w = box.clientWidth, h = box.clientHeight;
    const right = S.mapCard && S.mapCard.beside ? Math.max(80, w - besideCover()) : w;
    const b = new maplibregl.LngLatBounds();
    for (const pt of [[0, 0], [right, 0], [0, h], [right, h]]) b.extend(map.unproject(pt));
    return b;
  }
  /** Named, it opens on all of it. */
  const wholeOf = (c) => !!(c.listId || c.viewPath || c.id === 'words' || c.id === 'search' || (c.f && (c.f.parishIds || c.f.location)));
  /**
   * Where a card's map first looks, from where the map `was` looking. There,
   * it lists what that map had in view (returned): the count the shelf or
   * the chip said, though the card's map, another shape, shows a little more
   * round it.
   */
  function frameCard(el, beside, was) {
    const c = el._coll, pad = beside ? besidePadding() : 40;
    const pins = c.ids.filter(pinOf);
    if (!c.here && (wholeOf(c) || (S.cold && !S.loc))) { fitTo(pins, false, null, pad); return null; }
    if (c.here || pins.some(id => was.box.contains([pinOf(id).lng, pinOf(id).lat]))) {
      // Beside the card, in what it leaves uncovered.
      map.fitBounds(was.box, { padding: beside ? { top: 0, bottom: 0, left: 0, right: besideCover() } : 0, duration: 0 });
      return was.box;
    }
    nearestIn(c.ids, { lng: was.view.center[0], lat: was.view.center[1] }, false);
    return null;
  }
  /**
   * The map out to the nearest few of a card's parishes, from where it is
   * looking, as showNearest does on the page; but around them alone, or from
   * the middle of nowhere the box is the country, and the list all of it.
   */
  function nearestIn(ids, o, animate = true) {
    const ps = ids.map(pinOf).filter(Boolean);
    if (!ps.length) return;
    const b = new maplibregl.LngLatBounds();
    ps.sort((x, y) => km(o, x) - km(o, y)).slice(0, NEAREST).forEach(p => b.extend([p.lng, p.lat]));
    const pad = S.mapCard && S.mapCard.beside ? { ...besidePadding(), left: 50, top: 50, bottom: 50, right: besideCover() + 50 } : 50;
    map.fitBounds(b, { padding: pad, maxZoom: 13, duration: animate ? 600 : 0 });
  }
  /** Where the card's map is looking now (`by`: what to list for it, else what it shows). */
  function lookedAt(el, by = null) {
    el._bounds = by || seenBounds();
    el._place = placeOfMap();
    el._at = viewKey();
  }
  const viewKey = () => { const c = map.getCenter(); return `${c.lng.toFixed(6)},${c.lat.toFixed(6)},${map.getZoom().toFixed(3)}`; };
  /** A card's collection as its map shows it: those in view, or all of them before it has had the map. */
  function shownOf(el, c = el._coll) {
    const b = el._bounds;
    if (!b) return c;
    const ids = c.ids.filter(id => inBox(b, S.byId.get(id)));
    if (c.here) return { ...withWords({ ...c, ids }, el._place), pool: c.ids.length };
    return ids.length === c.ids.length ? c : { ...c, ids, of: c.ids.length };
  }
  /** The card's map moved: the card again, if what it shows has changed. */
  function cardMoved() {
    const el = S.mapCard.el;
    // A parish's own map lists nothing. Not moved since it was put there: its framing's own end, or its size settling.
    if (!el._coll || !el.isConnected || viewKey() === el._at) return;
    lookedAt(el);
    const c = shownOf(el);
    if (shownKey(c) !== el._shownKey) repaintCollection(el, { keepDays: true });
  }
  const shownKey = (c) => `${c.title}|${c.ids.join(',')}`;
  /** Show all, on a card's map showing only some of its parishes (Kevin, 13 Nov 2026). */
  function showAllBtn() {
    let b = $('#btn-mapall');
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      b.id = 'btn-mapall';
      b.className = 'map-all';
      b.dataset.act = 'map-all';
      b.hidden = true;
    }
    return b;
  }
  function syncShowAll(el) {
    const b = showAllBtn();
    const c = el._shown;
    const on = !!(S.mapCard && S.mapCard.el === el && c && c.of && el._coll.ids.some(pinOf));
    b.hidden = !on;
    if (on) b.textContent = `Show all ${c.of}`;
  }
  function showAllOf(el) {
    const pad = S.mapCard && S.mapCard.beside ? besidePadding() : 40;
    fitTo(el._coll.ids.filter(pinOf), true, null, pad);
  }

  // ── Full screen ───────────────────────────────────────────────────────

  function setFullscreen(on) {
    // The Filters pop out of a button that moves: closed, they open again from where it is.
    closeFilters();
    document.body.classList.toggle('map-full', on);
    $('#btn-fullscreen').setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
    if (on) renderParishRow();
    else clipToday();
    syncDock();
    setTimeout(() => map && map.resize(), 30);
    setTimeout(() => map && map.resize(), 320);
  }

  // ── The dock ──────────────────────────────────────────────────────────
  //
  // Scrolled past the parish chip and the filters, they come down the page
  // with you: a header of their own, holding the chip, the filters' button
  // with its count, search and the account. It is there while the chip under
  // the map is out of sight above, or while the panel is open under it;
  // never over the full-screen map. The days' headers stick under it
  // (--dock-h).

  let pageBarGone = false;
  function syncDock() {
    const dock = $('#dock');
    const on = !document.body.classList.contains('map-full') && (pageBarGone || panelInDock());
    document.body.classList.toggle('docked', on);
    dock.inert = !on;
  }
  new IntersectionObserver(([e]) => {
    pageBarGone = !e.isIntersecting && e.boundingClientRect.top < 0;
    syncDock();
  }).observe($('#inview'));
  new ResizeObserver(() => document.documentElement.style.setProperty('--dock-h', `${$('#dock .dock-head').offsetHeight}px`))
    .observe($('#dock .dock-head'));

  // ── Jurisdiction tabs (above the viewport) ────────────────────────────
  //
  // The app's banner (filters.js): each name in its own colour, underlined
  // while none is chosen; the chosen one filled, the others dimmed. A tab is
  // one jurisdiction at a time, and a second tap lets it go; several at once
  // are the filters' (setFilter), and each of those is filled here too.

  const TAB_ORDER = ['antiochian', 'greek', 'serbian', 'russian', 'romanian', 'macedonian'];
  /** A colour as it is drawn: lifted on the dark scheme, as app.js does. */
  const shown = (hex) => (dark() && window.agoraLiftForDark ? window.agoraLiftForDark(hex) : hex);
  function renderJurisChips() {
    const row = $('#juris-row');
    row.classList.toggle('has-active', !!S.juris);
    row.innerHTML = TAB_ORDER.map(j => {
      const on = jList(S.juris).includes(j);
      return `<button class="jurisdiction-chip${on ? ' active' : ''}" type="button" data-juris="${j}" style="--j:${shown(jColor(j))}" aria-pressed="${on}">${esc(JURIS[j].short)}</button>`;
    }).join('');
  }

  // ── What the viewport holds ───────────────────────────────────────────
  //
  // Under the small map, a chip that says it in words: how many parishes are
  // in view, where the map is looking, and up to seven of their logos. With
  // one parish in view it is that parish, by its full name, and opens its
  // card. Scrolled past, the same chip rides in the dock.
  //
  // Full screen, the app's row instead (renderParishPills), at the foot of the
  // map: each parish its logo, or its acronym in its colour on white, ringed
  // in that colour. Those in view first, nearest first; those out of view
  // faded and grey-ringed. With the person's location on, a small distance
  // under each.
  //
  // The chip, and the count at the row's head, open the parishes in view as a
  // collection.

  function viewParishes() {
    const mine = S.todayMode ? mineIds(S.todayMode) : null;
    return S.parishes.filter(p => (!S.inView || S.inView.has(p.id)) && (mine ? mine.has(p.id) : parishPasses(p)));
  }
  // What the places in view are called: monasteries under /monasteries.
  const placeNoun = (n) => S.f.monasteries ? (n === 1 ? 'monastery' : 'monasteries') : (n === 1 ? 'parish' : 'parishes');
  /**
   * A card of the page's parishes (In view, From link), named for what they
   * are. Asking something, it is called that, as a link's preview says it
   * (shared/link-words.js): "Orthodox youth groups in Sydney", and of a few
   * parishes by name, short: "Feasts at SMG and SMK" (Kevin, 2 Nov 2026).
   * Asking nothing, it is "64 parishes in Sydney". Under that, the parishes'
   * own short names while they are few enough to read. A list saved from it
   * is named for what it holds, not how many.
   */
  const NAMES_SHOWN = 4;
  const namesOf = (ps) => ps.slice(0, NAMES_SHOWN).map(p => p.name).join(' · ') + (ps.length > NAMES_SHOWN ? ` · and ${ps.length - NAMES_SHOWN} more` : '');
  function viewWords(ids, f = S.f, juris = S.juris, { here = true, at = S.place } = {}) {
    const W = window.AgoraLinkWords, n = ids.length;
    // Where the map is, for the parishes it shows; not for a link's, which may be anywhere.
    // `at`: where a card's own map is looking (cardMoved), else the page's.
    const place = !here || !at ? '' : at === 'Near you' ? 'near you' : `in ${at}`;
    const r = window.AgoraUrlState.classifyPath(pathOf(segsFor({ juris, f })), { today: todayKey() });
    const loc = regionOf(f);
    const list = f.listId && listById(f.listId);
    const named = f.parishIds ? [...f.parishIds].map(id => S.byId.get(id)).filter(Boolean) : null;
    // A city's own page (/sydney) is titled by its place, as its head is; the
    // map's parishes where it happens to be looking, by their count.
    const asks = asksWhat(f) || !!f.lang || !!juris || f.monasteries || (!here && !!loc);
    let what = W.headingOf(r, { loc });
    if (list) what += ` from ${list.name}`;
    else if (named) what += ` at ${named.length} parishes`;
    if (!loc && place) what += ` ${place}`;
    let name = W.listNameOf(r, { loc, place: at });
    if (list) name += ` from ${list.name}`;
    else if (named) name = named.map(p => p.acronym || p.name).join(' + ');
    const count = `${n} ${placeNoun(n)}${place ? ` ${place}` : ''}`;
    const title = named && named.length <= W.FEW ? W.shortHeadingOf(r, named) : asks || named ? what : count;
    const ps = ids.map(id => S.byId.get(id)).filter(Boolean);
    return { title, blurb: n && n <= NAMES_SHOWN ? namesOf(ps) : title === count ? what : count, name };
  }
  function pillLogo(p) {
    if (p.logo_path) return `<span class="pill-logo avatar-logo"><img ${pic(p.logo_path)}></span>`;
    const text = String(p.acronym || (p.name || '?')[0]).toUpperCase();
    return `<span class="pill-logo avatar-acronym" style="--avatar-ink:${shown(jColor(p.jurisdiction))}"><span class="avatar-acronym-text" data-len="${Math.min(text.length, 5)}">${esc(text)}</span></span>`;
  }
  function renderInView() {
    renderInViewChip();
    renderParishRow();
  }
  /** Parishes as a stack of logos shows them: logos first, then those with times, then the nearest. */
  const stackRank = (ps, o = sortOrigin()) => ps.slice().sort((a, b) => (!!b.logo_path - !!a.logo_path)
    || (rulesOf(b.id).length > 0) - (rulesOf(a.id).length > 0)
    || (o ? km(o, a) - km(o, b) : 0));
  function renderInViewChip() {
    const ps = viewParishes();
    const ranked = stackRank(ps);
    const logos = (n) => `<span class="stackrow">${ranked.slice(0, n).map(p => avatar(p, 'stack')).join('')}</span>`;
    const place = esc(S.place || '');
    const one = ps.length === 1 ? ps[0] : null;
    const chip = $('#inview');
    chip.classList.toggle('one', !!one);
    // None here: the way to the nearest, or to the filters when none anywhere answers them.
    const away = ps.length ? '' : S.todayMode === 'fav' ? 'Show your favourites' : S.todayMode === 'bm' ? 'Show what you saved' : nearestWords();
    chip.setAttribute('aria-label', one ? `${one.full_name || one.name}: open its card` : !ps.length ? `No ${placeNoun(0)} here: ${away}` : `${ps.length} ${placeNoun(ps.length)} in view`);
    // On a phone, a button on the map (Kevin, 12 Nov 2026): up to three
    // logos in a box of one size, larger the fewer they are, and the count,
    // the number alone (Kevin, 18 Nov 2026), its label saying of what;
    // one parish is its name, the map's width, over Near me.
    const fab = !WIDE.matches;
    chip.classList.toggle('fab', fab);
    $('#viewport').classList.toggle('chip-one', fab && !!one);
    const n = Math.min(3, ps.length);
    paint(chip, fab
      ? one
        ? `<span class="iv-logos n1">${avatar(one, 'stack')}</span><span class="iv-name">${esc(one.full_name || one.name)}</span><span class="inview-go">${I.chev}</span>`
        : ps.length
          ? `<span class="iv-logos n${n}">${ranked.slice(0, n).map(p => avatar(p, 'stack')).join('')}</span><span class="iv-count">${ps.length}</span><span class="inview-go">${I.chev}</span>`
          : `<span class="iv-count">${esc(away)}</span><span class="inview-go">${I.chev}</span>`
      : one
        ? `${logos(1)}<span class="inview-text"><b>${esc(one.full_name || one.name)}</b><small>${place}</small></span><span class="inview-go">${I.chev}</span>`
        : ps.length
          ? `${logos(7)}<span class="inview-text"><span>Viewing <b>${ps.length} ${placeNoun(ps.length)}</b></span><small>${place}</small></span><span class="inview-go">${I.chev}</span>`
          : `<span class="inview-text"><b>No ${placeNoun(0)} here</b><small>${place ? `${place} · ` : ''}${esc(away)}</small></span><span class="inview-go">${I.chev}</span>`);
    // The dock's, in a line: its short name where the chip has room for the full one.
    paint($('.dock-chip'), `${ps.length ? logos(one ? 1 : 3) : ''}<span class="dock-chip-t"><b>${one ? esc(one.name) : ps.length ? `Viewing ${ps.length}` : 'None in view'}</b><small>${ps.length ? place : esc(away)}</small></span>`);
  }
  /**
   * Nothing in view is a way out, not a dead end (Kevin's friend, zoomed in
   * on bush, 28 Oct 2026): the map out to the nearest few that answer the
   * page, from where it is looking — or, with `ids`, the nearest of those.
   */
  const NEAREST = 5;
  const answering = (ids = null) => S.parishes.filter(p => isFinite(p.lat) && p.lat != null && parishPasses(p) && (!ids || ids.has(p.id)));
  function nearestWords() {
    const n = Math.min(NEAREST, answering().length);
    return !n ? 'Change the filters' : n === 1 ? 'Show the nearest' : `Show the nearest ${n}`;
  }
  function showNearest(ids = null) {
    const ps = answering(ids);
    if (!ps.length) { setPanel(true); return; }
    const c = map ? map.getCenter() : null;
    if (!c) return;
    const o = { lat: c.lat, lng: c.lng };
    const b = new maplibregl.LngLatBounds([c.lng, c.lat], [c.lng, c.lat]);
    ps.sort((x, y) => km(o, x) - km(o, y)).slice(0, NEAREST).forEach(p => b.extend([p.lng, p.lat]));
    window.scrollTo({ top: 0, behavior: 'smooth' });
    map.fitBounds(b, { padding: 50, maxZoom: 13, duration: 700 });
  }
  function renderParishRow() {
    $('#inview-n').textContent = viewParishes().length;
    $('#btn-favourites').hidden = !favIds().length;
    // Every parish as a pill is the full-screen map's alone (next.css): three
    // hundred logos are not drawn, each time the map moves, for a row nobody
    // can see. Going full screen draws it (setFullscreen).
    if (!document.body.classList.contains('map-full')) return;
    const o = S.loc || (map ? map.getCenter() : null);
    const vp = S.inView;
    let ps = S.parishes.filter(p => p.id !== '_unassigned' && parishPasses(p));
    ps = o ? ps.map(p => ({ p, d: isFinite(p.lat) && p.lat != null ? km(o, p) : Infinity })).sort((a, b) => a.d - b.d).map(x => x.p)
      : ps.sort((a, b) => String(a.acronym || a.name).localeCompare(String(b.acronym || b.name)));
    if (vp) ps = [...ps.filter(p => vp.has(p.id)), ...ps.filter(p => !vp.has(p.id))];
    paint($('#parish-pills'), ps.map(p => {
      const tone = !vp || vp.has(p.id) ? 'on' : 'off';
      const star = isFav(p.id) ? '<span class="pill-fav" aria-hidden="true">★</span>' : '';
      let dist = '';
      if (S.loc && isFinite(p.lat) && p.lat != null) {
        const k = km(S.loc, p);
        dist = `<span class="pill-dist ${distClass(k)}">${esc(fmtKm(k))}</span>`;
      }
      return `<button class="parish-pill pill-${tone}" type="button" data-parish="${esc(p.id)}" style="--pill-ring:${shown(jColor(p.jurisdiction))}" title="${esc(p.name || '')}" aria-label="${esc(p.name || p.acronym || '')}">${pillLogo(p)}${star}${dist}</button>`;
    }).join(''));
    const list = $('#parish-pills');
    if (list.scrollLeft) list.scrollLeft = 0;
  }

  // ── Active filters, said once beside their button ────────────────────

  /** Each filter that is on, as [its key, what its chip says, and which of several it is]. */
  function activeBits(f) {
    const SV = window.AgoraServices;
    const bits = [];
    const loc = regionOf(f);
    if (loc) bits.push(['location', loc.label]);
    if (f.monasteries) bits.push(['monasteries', 'Monasteries']);
    // Each day its own chip, to let go of one of them.
    SV.daysOf(f.day).forEach(d => bits.push(['day', SV.dayName(d), d]));
    if (f.dayGroup) bits.push(['dayGroup', SV.dayGroupLabel(f.dayGroup)]);
    if (f.part) bits.push(['part', SV.partOfDayLabel(f.part)]);
    if (f.service) bits.push(['service', SV.serviceLabel(f.service)]);
    if (f.kind) bits.push(['kind', f.kindSub ? kindSubLabel(f.kindSub) : KIND_NAMES[f.kind] || f.kind]);
    if (f.lang) bits.push(['lang', f.langStrict ? `${f.lang} only` : f.lang]);
    if (f.timesOnly) bits.push(['timesOnly', 'With service times']);
    if (f.parishIds) {
      const l = f.listId && listById(f.listId);
      bits.push(['parishIds', l ? l.name : [...f.parishIds].map(id => S.byId.get(id)).filter(Boolean).map(p => p.acronym || p.name).join(' + ')]);
    }
    return bits;
  }
  /**
   * The map's filters, said as a count on its button and the dock's (Kevin,
   * 6 Nov 2026): which they are is the panel's, and the map's to show.
   */
  function renderActive() {
    syncCounts();
    renderPanel();
  }
  /** Each Filters button's count: the page's, or the card's the map is in. */
  function syncCounts() {
    const n = filterCount();
    $$('.fcount').forEach(count => {
      const card = count.closest('#sheets > .sheet') || besideCard(count);
      const k = card ? cardFilterCount(card) : n;
      count.hidden = !k;
      count.textContent = k;
    });
  }

  /** Repaint everything the filters touch. `url`: push a step, replace this one, or leave it. */
  function refilter({ url = 'push' } = {}) {
    syncMap();
    renderJurisChips();
    renderInView();
    renderActive();
    renderFeeds();
    if (url === 'none') return renderLink();
    // With the filters open, only their first change is a step of its own.
    const push = url === 'push' && !stack.length && !(S.panel && S.panel.pushed);
    if (S.panel && push) S.panel.pushed = true;
    syncURL({ push });
  }

  // ── Today ─────────────────────────────────────────────────────────────

  /**
   * A language badge says something only where the filters do not already:
   * under a language filter (or a card lit by one), a row in that language
   * alone wears none, and one in two languages still says both.
   */
  const langBadge = (langs, asked) => !!(langs && langs.length) && !(asked && langs.every(l => langIs(l, asked)));
  function eventRow(e, { showDay = false, now = false, here = null, focus = null, lit = false, lang: asked = null, same = false, tint = null, current = null, nearFirst = false } = {}) {
    const p = S.byId.get(e.parish_id);
    const l = local(e);
    const d = distOf(e.lat != null ? e : p);
    // `nearFirst`: sorted by how far, the row says it where its time goes, the time under it.
    const far = nearFirst && d != null;
    const title = e.feast ? `${e.title}` : e.title;
    // Its own languages, as its line in the timetable has them, run on after its name. Services only.
    const langs = window.AgoraTimetable.serviceLangs(e);
    const lang = langBadge(langs, asked || (focus && focus.lang)) ? `<span class="elang">${esc(langs.map(window.AgoraLanguages.shortOf).join(', '))}</span>` : '';
    // On a parish's own card its name is the card's; another parish's is said.
    // Held in another parish's church, each card says the other's part: the
    // venue's names its host, the host's names where it is.
    const venue = e.location_parish_id && e.location_parish_id !== e.parish_id ? S.byId.get(e.location_parish_id) : null;
    // Under its name and its subtitle: whose it is, with how far, all one line that may run to two.
    const sub = here && venue && here === venue.id ? `<span class="esub">${avatar(p, 'xs')}<span class="epar">Hosted by ${esc(p ? p.name : e.parish_name || '')}</span></span>`
      : here && venue && e.parish_id === here ? `<span class="esub">${avatar(venue, 'xs')}<span class="epar">At ${esc(venue.name)}</span></span>`
      : here && e.parish_id === here ? ''
      : `<span class="esub">${avatar(p, 'xs')}<span class="epar">${esc(p ? p.name : e.parish_name || '')}${d != null && !far ? ` ${distHTML(d)}` : ''}</span></span>`;
    const tomb = tombOf(e);
    // A card's focus (/sgr/talk) lights its next and dims what does not answer it.
    const dim = focus && !rowAnswers(e, focus, false);
    // `same`: a row after the first of its time slot, whose time the slot has said.
    // `tint`: the colour of its own stretch of a Calendar's rule.
    // No roundel: its kind is a word under its time where its name does not say it.
    const kind = window.AgoraEventTypes.rowWord(e.event_type);
    // `current`: the date an event's card is open on, first in its Calendar, outlined.
    const cur = current != null && String(current) === String(e.id);
    const when = now ? '<i class="live"></i><span class="t-now">Now</span>' : timeHTML(l.hm);
    return `<button class="erow${now && !far ? ' now' : ''}${far ? ' far' : ''}${tomb ? ` tomb ${e.status}` : ''}${lit ? ' lit' : ''}${dim ? ' dim' : ''}${cur ? ' cur' : ''}" type="button" data-event="${esc(e.id)}"${cur ? ' aria-current="true"' : ''}${tint ? ` style="--pc:${tint}"` : ''}>
        <span class="etime${same ? (far ? ' samekm' : ' same') : ''}">${far ? `${distHTML(d, 'span')}<small class="ewhen${now ? ' on' : ''}">${when}</small>` : when}${showDay ? `<small>${esc(dayLabel(l.date))}</small>` : ''}${kind ? `<span class="ekind" style="color:${window.AgoraEventTypes.kindColors(e.event_type, dark()).fg}">${esc(kind)}</span>` : ''}</span>
        <span class="ebody"><span class="etitle-row"><span class="etitle">${esc(title)}${lang ? ` ${lang}` : ''}</span>${tomb ? `<span class="etomb">${esc(tomb)}</span>` : ''}</span>
          ${e.feast ? `<span class="efeast">${esc(e.feast)}</span>` : ''}
          ${sub}
          ${tomb && e.break_note ? `<span class="enote">${esc(e.break_note)}</span>` : ''}</span>
        ${e.poster_path ? posterThumb(e.poster_path, 160, 'ethumb') : ''}
      </button>`;
  }

  /**
   * Where Today and the parishes in view are. On a phone the map and Today
   * are one card (Kevin, 12 Nov 2026): the parishes in view a button on the
   * map, Today under it. On a wide screen the parishes in view are the
   * page's heading under the map, and Today heads the left column, under
   * any WhatsApp drafts, as they were.
   */
  function placeToday() {
    const t = $('#today'), chip = $('#inview'), on = $('#shelf-whatson');
    if (WIDE.matches) {
      if (t.parentElement !== $('.col-side')) $('#favs').before(t);
      if (chip.parentElement === $('#viewport')) $('#viewport').after(chip);
      // What's on heads the right column, beside Today and your own.
      if (on.parentElement !== $('.col-main')) $('.col-main').prepend(on);
    } else {
      if (t.parentElement !== $('#vc-shell')) $('#vc-shell').append(t);
      if (chip.parentElement !== $('#viewport')) $('#viewport').append(chip);
      // On a phone What's on comes before Favourites and your lists (Kevin, 21 Nov 2026).
      if (on.nextElementSibling !== $('#favs')) $('#favs').before(on);
    }
  }
  placeToday();
  WIDE.addEventListener('change', () => { placeToday(); if (S.parishes.length) { renderInViewChip(); clipToday(); } });

  /**
   * The page's Today is all of the day, cut off under a fade where it runs
   * long, and Show all opens the rest in place; Tomorrow is at its foot once
   * it is open (Kevin, 12 Nov 2026). Open stays open while the map moves.
   * Saved's and Favourites' month is cut off the same, and opened on its own
   * (S.mineAll), afresh each time one is turned on (Kevin, 21 Nov 2026).
   * The cut is next.css's (.today.clipped .tlist), kept to when it hides
   * more than a row or so.
   */
  const TODAY_CUT = 460;
  function clipToday() {
    const box = $('#today'), list = $('.tlist', box), more = $('.tmore', box);
    if (!list || !more) return;
    // Not drawn (the full-screen map hides it): measured again when it is.
    if (!list.getClientRects().length) return;
    const clip = !(S.todayMode ? S.mineAll : S.todayAll) && list.scrollHeight > TODAY_CUT + 100;
    box.classList.toggle('clipped', clip);
    more.hidden = !clip;
  }

  function renderToday() {
    // Yours with none left (the last star taken off) is the map's again.
    if (S.todayMode && !hasMine(S.todayMode)) { setTodayMode(null); return; }
    const mode = S.todayMode;
    let html;
    // Yours goes on for a month, cut off under the same fade (Kevin, 21 Nov 2026).
    if (mode) html = todayHTML(todayMine(mode), { full: true, mode, near: true, ahead: MINE_DAYS, empty: mode === 'bm' ? 'Nothing you saved in the month ahead.' : 'Nothing at your favourites in the month ahead.' });
    else {
      const on = feedFor(2).filter(e => eventPasses(e));
      // Nothing in view but something elsewhere says so, and the way to it,
      // rather than going without a word; nothing anywhere is still no box.
      html = todayHTML(on.filter(inViewEvent), { lang: S.f.lang, full: true, mode, near: true }) || (S.bounds && todayHTML(on) ? todayAwayHTML() : '');
    }
    const box = $('#today');
    paint(box, html);
    box.hidden = !html;
    // Yours, not the map's: the edge between them says whose, a bookmark
    // or a star in their colour for the map's pin (next.css, Kevin 19 Nov 2026).
    box.classList.toggle('mine', !!mode);
    box.classList.toggle('mine-bm', mode === 'bm');
    box.classList.toggle('mine-fav', mode === 'fav');
    // Turned on or off, its sign grows in; drawn again as it was, it stays.
    const edge = mode || 'map';
    if (box.dataset.edge && box.dataset.edge !== edge && html) {
      box.classList.remove('morph');
      void box.offsetWidth;
      box.classList.add('morph');
      const done = (e) => {
        if (e.animationName !== 'edge-morph') return;
        box.classList.remove('morph');
        box.removeEventListener('animationend', done);
        box.removeEventListener('animationcancel', done);
      };
      box.addEventListener('animationend', done);
      box.addEventListener('animationcancel', done);
    }
    box.dataset.edge = edge;
    clipToday();
  }
  /**
   * The page as yours rather than the map's (Kevin, 12 Nov 2026): Today is
   * what you bookmarked, or what is on at the parishes you starred, all of
   * it, wherever the map is looking and whatever its filters ask; the map
   * shows only their places (syncMap), and the parishes button counts those
   * (viewParishes). A cancelled one still says so.
   */
  const isMine = (mode, e, m = marks(), fav = new Set(favIds())) =>
    mode === 'bm' ? isBookmarked(e, m) : [e.location_parish_id, ...eventParishIds(e)].some(id => fav.has(id));
  // Today and the month after it: Saturday 21 November to Monday 21 December.
  const MINE_DAYS = 30;
  function todayMine(mode) {
    const m = marks(), fav = new Set(favIds());
    return feedFor(MINE_DAYS + 1).filter(e => (visible(e) || tombOf(e)) && isMine(mode, e, m, fav));
  }
  /**
   * Yours, read once while nothing changes (a map move asks again; the
   * bookmarks' days ahead are a long read): whether you have any — a parish
   * starred, or a bookmark still to come, as Your lists' Saved row has
   * it — and their places: your favourites, or where what you bookmarked is held.
   */
  const mineCache = new Map();
  function mineOf(mode) {
    const key = `${lsGet(mode === 'bm' ? BOOKMARKS : FAV)}|${S.loads}|${new Date().toISOString().slice(0, 13)}`;
    const had = mineCache.get(mode);
    if (had && had.key === key) return had;
    let ids;
    if (mode === 'fav') ids = new Set(favIds());
    else {
      const { dates, rules } = readLS(BOOKMARKS).length ? bookmarked() : { dates: [], rules: [] };
      ids = new Set([...dates, ...rules].map(x => x.location_parish_id || x.parish_id).filter(id => S.byId.has(id)));
      ids.any = dates.length > 0 || rules.length > 0;
    }
    const out = { key, ids, has: mode === 'fav' ? ids.size > 0 : ids.any };
    mineCache.set(mode, out);
    return out;
  }
  const hasMine = (mode) => mineOf(mode).has;
  const mineIds = (mode) => mineOf(mode).ids;
  function setTodayMode(mode) {
    // Each month of yours opens cut off; the map's day stays as it was left.
    if (mode !== S.todayMode) S.mineAll = false;
    S.todayMode = mode;
    renderToday();
    syncMap();
    renderInView();
  }
  /**
   * The page's Today's buttons, on its right: your bookmarks and your
   * favourites, each only once you have some (Kevin, 12 Nov 2026); a second
   * tap is the map's again.
   */
  const todayModesHTML = (near = false) => {
    const btn = (m, label, off, on) => `<button class="tmode ${m}" type="button" data-today-mode="${m}" aria-pressed="${S.todayMode === m}" aria-label="${label}" title="${label}">${S.todayMode === m ? on : off}</button>`;
    const bs = [near && nearBtnHTML(), hasMine('bm') && btn('bm', 'What you saved', I.bookmark, I.bookmarkOn), hasMine('fav') && btn('fav', 'Your favourites', I.star, I.starOn)].filter(Boolean);
    return bs.length ? `<div class="tmodes" role="group" aria-label="Today">${bs.join('')}</div>` : '';
  };
  function todayAwayHTML() {
    const d = new Date(todayKey() + 'T00:00:00Z');
    return `<header class="card-head"><div><h2>Today</h2><p>${WD_LONG[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}</p></div>${todayModesHTML()}</header>
      <div class="tempty">Nothing on in view.</div>
      <button class="see-all" type="button" data-nearest="on">Show what's on nearest ${I.chev}</button>`;
  }
  /**
   * Today, from the rows given. With something on now, those first, each
   * saying Now, with no heading of their own (Kevin, 12 Nov 2026), then
   * "Later today"; with nothing on now, the rest of the day under the
   * box's own title, "This evening" when it all is; once the day is done,
   * tomorrow, titled so. A day with both has the Evening divider. The page's
   * box is what is in view; a collection's card has one of its own, of its
   * parishes (openCollection), and a parish's card its own (parishTodayHTML).
   * Its button goes on to the days after, in the Events feed or the card's
   * Coming up. Nothing today or tomorrow, and no focus to say, is no box:
   * '', and its place goes with it.
   *
   * At a parish, `here` is it. A `focus` dims what does not answer it, and
   * `next` is the next that does, lit where it already is and under its own
   * day where it is not; 'none' when there is none. `clear` names the focus
   * on the button that lets it go.
   *
   * Yours, Saved's or Favourites' (`ahead`, a number of days), goes on past
   * the day, up to a month (Kevin, 21 Nov 2026): each day after the first
   * under its own header, as a Calendar's are, the whole of it cut off under
   * the page's fade (clipToday). With nothing more today, the first day that
   * has some is the box's own, as tomorrow is the page's.
   */
  function todayHTML(all, { here = null, focus = null, next = null, clear = '', lang = null, full = false, mode, empty = '', near = false, ahead = 0 } = {}) {
    const now = Date.now();
    const t = todayKey();
    // Those at one time nearest first; under Nearest (`near`, the page's and
    // a collection's), each part of the day by how far (Kevin, 14 Nov 2026).
    all = byTimeNear(all);
    const nearby = near && nearOn();
    const live = all.filter(e => Date.parse(e.start_utc) <= now && endMs(e) > now);
    const later = all.filter(e => Date.parse(e.start_utc) > now && local(e).date === t);
    const tomorrow = all.filter(e => local(e).date === addDays(t, 1));
    const seen = [];
    // A slot of rows, as a Calendar's: each row its own stretch of the rule,
    // in the colour of the jurisdiction it is held in; a parish card's one
    // stretch a slot, in the parish's.
    // `key`: what the slot is among the others, so drawn again it is the one it was (paint).
    const slot = (es, o = {}) => `<div class="slot${here ? '' : ' rows'}" data-key="${esc(o.key)}">${es.map((e, i) => {
      seen.push(e.id);
      return eventRow(e, { ...o, now: o.live ? o.live.has(e) : o.now, here, focus, lang, same: i > 0, lit: !!next && next.id === e.id, tint: here ? null : venueColor(e) });
    }).join('')}</div>`;
    // The rows come in order, so the evening starts once: the divider goes
    // there when the morning or afternoon came before it. Those at one time
    // share it, said once, as a Calendar's do (Kevin, 14 Nov 2026); those on
    // now share their Now, the day's apart from the evening's.
    let day = false, eve = false;
    const rows = (es, o = {}) => TL.slotsOf(es, e => o.now ? `now ${isEvening(e)}` : local(e).hm).map(s => {
      let div = '';
      if (!isEvening(s.rows[0])) day = true;
      else if (!eve) { eve = true; if (day) div = EVENING; }
      return div + slot(s.rows, { ...o, key: s.time });
    }).join('');
    // Nearest: each part of the day nearest first, on now or later, each row
    // saying how far and then when, those as far as each other one slot; the
    // morning named when the evening follows it, its times no longer in order.
    const nearRows = (es, live = new Set(), n = Infinity) => {
      const part = (rs, of) => TL.slotsOf(byNear(rs).slice(0, n), kmLabel).map(x => slot(x.rows, { live, nearFirst: true, key: `${of} ${x.time}` })).join('');
      const m = part(es.filter(e => !isEvening(e)), 'day'), ev = part(es.filter(isEvening), 'eve');
      return `${m && ev ? MORNING : ''}${m}${m && ev ? EVENING : ''}${ev}`;
    };
    // The days after today, each its rows in order, the days in theirs.
    const last = addDays(t, ahead), days = new Map();
    if (ahead) {
      for (const e of all) {
        const d = local(e).date;
        if (d <= t || d > last) continue;
        if (!days.has(d)) days.set(d, []);
        days.get(d).push(e);
      }
    }
    const daysAhead = [...days.keys()].sort();
    // A day of its own: its morning and its evening, each in its slots.
    const dayBody = (es) => { day = false; eve = false; return nearby ? nearRows(es) : rows(es); };
    let title = 'Today', k = t, body = '';
    const showsAhead = !live.length && !later.length && daysAhead.length > 0;
    const showsTomorrow = !ahead && !live.length && !later.length && tomorrow.length > 0;
    if (!live.length && !later.length && !showsTomorrow && !showsAhead && !next && !clear && !empty) return '';
    // `full`, the page's: the whole day, cut off by clipToday where it runs long.
    const upTo = (es, n) => (full ? es : es.slice(0, n));
    if (nearby && (live.length || later.length)) {
      const day = [...live, ...later];
      if (day.every(isEvening)) title = 'This evening';
      body += nearRows(day, new Set(live), full ? Infinity : 5);
    } else if (live.length) {
      body += rows(upTo(live, 4), { now: true });
      if (later.length) body += `<div class="tsub">Later today</div>${rows(upTo(later, 3))}`;
    } else if (later.length) {
      if (later.every(isEvening)) title = 'This evening';
      body += rows(upTo(later, 5));
    } else if (showsAhead) {
      // Titled by its day: "Tomorrow · Sunday 22 Nov", or the date alone.
      k = daysAhead[0];
      title = k === addDays(t, 1) ? 'Tomorrow' : '';
      body += dayBody(days.get(k));
    } else if (showsTomorrow) {
      title = 'Tomorrow';
      k = addDays(t, 1);
      body += nearby ? nearRows(tomorrow, undefined, full ? Infinity : 4) : rows(upTo(tomorrow, 4));
    } else body += `<div class="tempty">${esc(empty || 'Nothing more today.')}</div>`;
    // Each day after the box's own, under its header; a day is named by its date (paint).
    for (const d of daysAhead) {
      if (d <= k) continue;
      body += `<section class="tday" data-date="${d}"><h3 class="dh${weekdayOf(d) === 0 ? ' sun' : ''}"><span>${esc(dayLabel(d, true))}</span></h3>${dayBody(days.get(d))}</section>`;
    }
    // The next that answers the focus, by its day, where the rows above do not have it.
    if (next === 'none') body += `<div class="tsub">${esc(clear)}</div><div class="tempty">None on file in the next few months.</div>`;
    else if (next && !seen.includes(next.id)) {
      const nk = local(next).date;
      body += `<div class="tsub tnext">Next · ${esc(nk === addDays(t, 1) ? 'Tomorrow' : dayLabel(nk, true))}</div>${slot([next], { lit: true, key: 'next' })}`;
    }
    const d = new Date(k + 'T00:00:00Z');
    // Tomorrow is the Events feed's, from its day on: the rest of the week,
    // once tomorrow is here already.
    // The page's (`mode` given, null for the map's) has its buttons on the
    // right; as yours, its foot is View Saved or View Favourites, that card (Kevin, 24 Nov 2026).
    // Yours is titled so, its day under it: "Saved", "Today · Sunday 15 Nov".
    const date = `${WD_LONG[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
    const head = mode === 'bm' ? 'Saved' : mode === 'fav' ? 'Favourites' : title;
    return `<header class="card-head"><div><h2>${head}</h2><p>${mode && title ? `${title} · ` : ''}${date}</p></div>${clear ? `<button class="tfocus" type="button" data-act="unfocus" aria-label="${esc(`Show everything, not only ${clear.toLowerCase()}`)}"><span>${esc(clear)}</span>${I.x}</button>` : ''}${mode !== undefined ? todayModesHTML(near) : near ? `<div class="tmodes">${nearBtnHTML()}</div>` : ''}</header>
      ${full ? `<div class="tlist">${body}</div><button class="tmore" type="button" data-act="today-all" hidden>Show all ${I.chev}</button>` : body}
      <button class="see-all" type="button" data-jump="tomorrow"${mode ? ` data-mine="${mode}"` : ''}>${mode === 'bm' ? 'View Saved' : mode === 'fav' ? 'View Favourites' : showsTomorrow ? 'This week' : !live.length && !later.length ? 'Calendar' : 'Tomorrow'} ${I.chev}</button>`;
  }

  // ── The page under Today: Favourites, lists, collections ──────────────
  //
  // Quiet on purpose, the app's white and its hairlines: Favourites open on
  // the page, each starred parish with what is on next there; your other
  // lists as rows; one shelf of collections and one of posters; languages and
  // jurisdictions as links in a row, not two more shelves.

  /**
   * A collection is its link (shared/collections.js, which the Worker's page
   * for it and the sitemap read too): its filters are what the link means,
   * read as any link is, and its parishes the ones that pass them.
   */
  function byFilters(c) {
    if (!c.f && !c.juris) return c;
    const f = { ...blankFilters(), ...(c.f || {}) };
    return { ...c, f, ids: c.ids || S.parishes.filter(p => parishMatches(p, f, c.juris || null)).map(p => p.id), segs: segsFor({ juris: c.juris || null, f }) };
  }
  /** A shared collection with this page's look, and its filters from its link. */
  function fromShared(c, look) {
    const route = readPath(c.path);
    // Its card's own Filters ask again of every parish (pick), and asked
    // something else than its link it is called that: Sunday Liturgy in
    // English is "Orthodox Liturgies on Sundays in English".
    const own = whatPath(route.f), ownJ = jList(route.juris).join('+');
    const say = (ids, f, juris) => (whatPath(f) === own && jList(juris).join('+') === ownJ ? { title: c.title, blurb: c.blurb, name: c.title } : viewWords(ids, f, juris, { here: false }));
    const pick = (f, juris) => S.parishes.filter(p => parishMatches(p, f, juris)).map(p => p.id);
    return byFilters({ ...c, ...look, juris: route.juris, f: route.f, own: route.f, say, pick });
  }
  // The look of each — a tint and its sign, or a jurisdiction's colour — is
  // collections.js's, which the Worker's first paint of a card reads too.
  const lookOf = (c) => window.AgoraCollections.lookOf(c, jColor);
  /** What paints a look: `class` and `style` for its tile or its card's head. */
  const lookAttrs = (c, cls) => `class="${cls}${c.tint ? ' soft' : ''}" style="${esc(window.AgoraCollections.lookStyle(c))}"`;
  /** The curated slices: preset filters that open as a card of parishes. English is the languages'. */
  function curated() {
    return window.AgoraCollections.CURATED.filter(c => c.id !== 'english').map(c => fromShared(c, lookOf(c))).filter(c => c.ids.length);
  }
  const LANGS = Object.keys(window.AgoraCollections.LANGUAGE_LOOK).map(l => [l]);
  /** English first, then the others, as the filters list them. */
  function languageCollections() {
    const en = window.AgoraCollections.byId('english');
    return [{ ...en, short: 'English', ...lookOf(en) }, ...window.AgoraCollections.LANGUAGES.map(c => ({ ...c, ...lookOf(c) }))]
      .map(c => fromShared(c, {})).filter(c => c.ids.length);
  }
  /** A jurisdiction's logo, once /admin has one: the picture on its card. */
  const jurisLogo = (j) => ((window.agoraBundle && window.agoraBundle.raw && window.agoraBundle.raw.jurisdiction_logos) || {})[j] || null;
  function jurisCollections() {
    return JURIS_ORDER.map(j => window.AgoraCollections.byId('j-' + j)).filter(Boolean).map(c => fromShared(c, {
      logo: jurisLogo(c.jurisdiction), ...lookOf(c),
    }));
  }
  let COLL = new Map();
  function remember(cs) { cs.forEach(c => COLL.set(c.id, c)); return cs; }
  /**
   * A collection a link names under a jurisdiction keeps to it:
   * /greek/sun/liturgy is Sunday Liturgy at Greek parishes. A
   * jurisdiction's own, a list and a search keep to themselves. The shelf's
   * cards are every jurisdiction's, whatever the map's tab (Kevin, 5 Nov 2026).
   */
  function underJuris(c, juris) {
    if (!juris || c.juris || c.listId || !c.segs) return c;
    return byFilters({ ...c, ids: null, juris });
  }

  /** A collection's sign: a logo, its letters, its kind's roundel, or the cross. */
  function signOf(c) {
    return c.logo ? `<span class="clogo"><img src="${esc(c.logo)}" alt=""></span>`
      : c.glyph ? `<span class="cglyph">${c.glyph.startsWith('<svg') ? c.glyph : esc(c.glyph)}</span>`
      : c.icon ? roundel(c.kind, true)
      : `<span class="ccross">${I.cross}</span>`;
  }
  function collCard(c) {
    const n = c.ids.length;
    const inView = S.inView ? c.ids.filter(id => S.inView.has(id)).length : null;
    const sub = `${n} ${n === 1 ? 'place' : 'places'}${inView != null && inView && inView !== n ? ` · ${inView} in view` : ''}`;
    const logos = c.ids.map(id => S.byId.get(id)).filter(p => p && p.logo_path).slice(0, 3);
    return `<button class="ccard" type="button" data-coll="${esc(c.id)}">
        <span ${lookAttrs(c, 'cart')}>${signOf(c)}${logos.length ? `<span class="clogos">${logos.map(p => avatar(p, 'xs')).join('')}</span>` : ''}</span>
        <span class="ctext"><span class="ctitle">${esc(c.title)}</span><span class="csub">${esc(sub)}</span></span>
      </button>`;
  }
  const secHead = (title, act = '') => `<header class="shelf-head"><h2>${esc(title)}</h2>${act}</header>`;
  function shelf(el, title, sub, cards) {
    paint(el, `${secHead(title)}${sub ? `<p class="shelf-sub">${esc(sub)}</p>` : ''}<div class="shelf-row">${cards}</div>`);
  }
  function renderCollections() {
    shelf($('#shelf-collections'), 'Collections', null, remember(curated()).map(collCard).join(''));
    // Languages: a chip each, its letters in its own script.
    paint($('#shelf-languages'), `${secHead('Languages')}<div class="lang-row">${remember(languageCollections()).map(c => `<button class="lchip" type="button" data-coll="${esc(c.id)}">
        <span ${lookAttrs(c, 'lglyph')}>${esc(c.glyph || '')}</span><span>${esc(c.short || c.title)}</span><small>${c.ids.length}</small></button>`).join('')}</div>`);
    // Jurisdictions: a row each, in its colour, two to a line.
    paint($('#shelf-jurisdictions'), `${secHead('Jurisdictions')}<div class="juris-grid">${remember(jurisCollections()).map(c => `<button class="jrow" type="button" data-coll="${esc(c.id)}" style="--j:${shown(c.color || '#64748b')}">
        <span class="jmark">${c.logo ? `<img src="${esc(c.logo)}" alt="">` : I.cross}</span>
        <span class="jt"><b>${esc(JURIS[c.jurisdiction]?.short || c.title)}</b><small>${c.ids.length} ${c.ids.length === 1 ? 'parish' : 'parishes'}</small></span></button>`).join('')}</div>`);
    renderLists();
  }
  // Saved (bookmarks), saved views and lists made by hand: a tint and a sign each.
  const BOOKMARK_LOOK = { tint: '#4f46e5', glyph: I.bookmarkOn };
  const VIEW_LOOK = { tint: '#0f766e', glyph: I.sliders };
  const LIST_LOOK = { tint: '#64748b', glyph: '☰' };
  const FAV_LOOK = { tint: '#b45309', glyph: '★' };
  /** A saved view's name: what its link asks for, as its chips say it. */
  function viewTitle(path) {
    const r = readPath(path);
    if (r.parish) return S.byId.get(r.parish)?.name || path;
    const bits = activeBits(r.f).map(b => b[1]);
    if (r.juris) bits.unshift(jList(r.juris).map(j => JURIS[j]?.short || j).join(' + '));
    return bits.join(' · ') || path;
  }

  /**
   * Favourites, open on the page rather than behind a card: each starred
   * parish, in the order starred, with what is on next there. Its card of
   * timetables is a tap away. Nothing starred, no section: the star on a
   * parish's card says what it does.
   */
  function renderFavs() {
    const ps = favIds().map(id => S.byId.get(id)).filter(Boolean);
    const rows = ps.map(p => {
      const nx = nextOf(p.id, e => e.event_type === 'liturgy') || nextOf(p.id);
      const d = distOf(p);
      return `<button class="hrow" type="button" data-parish="${esc(p.id)}">${avatar(p, 'sm')}
          <span class="ht"><b>${esc(p.name)}</b><small>${nx ? `${roundel(nx.event_type)}<span>${esc(nx.title)} · ${esc(whenShort(nx))}</span>` : '<span>No service times on file yet</span>'}</small></span>
          ${d != null ? distHTML(d) : ''}${I.chev}</button>`;
    }).join('');
    const el = $('#favs');
    el.hidden = !rows;
    paint(el, rows ? `${secHead('Favourites', `<button class="shelf-act" type="button" data-coll="list-fav">Timetables${I.chev}</button>`)}
      <div class="hlist">${rows}</div>` : '');
  }
  /** Your other lists, bookmarks and saved views, as rows: only once there is one. */
  /** What a filter set asks of a parish's services, and no more: what, which language, when. */
  const whatOf = (f) => ({ kind: f.kind || null, kindSub: f.kindSub || null, service: f.service || null, day: f.day == null ? null : f.day,
    dayGroup: f.dayGroup || null, part: f.part || null, lang: f.lang || null, langStrict: !!f.langStrict });
  /** A list's filters as it keeps them: a path ('/feast'), '/' for none. */
  const whatPath = (f) => pathOf(segsFor({ f: { ...blankFilters(), ...whatOf(f) } }));
  /**
   * A list's card says who is in it, by their short names; its title is the
   * list's own name, and the filters it was saved with are its pills
   * (Kevin, 2 Nov 2026).
   */
  const listWords = (fav) => (ids) => {
    const ps = ids.map(id => S.byId.get(id)).filter(Boolean);
    return { blurb: ps.length ? namesOf(ps) : fav ? 'Parishes you starred.' : 'A list you made.' };
  };
  function listColl(l) {
    const what = l.filters && l.filters !== '/' ? whatOf(readPath(l.filters).f) : {};
    const f = { ...what, parishIds: new Set(l.ids), listId: l.id };
    // A list of parishes is a link: /sgr+snb, /sgr+snb/feast.
    return withWords({
      id: 'list-' + l.id, listId: l.id, title: l.name, kicker: 'Your list', ...(l.fav ? FAV_LOOK : LIST_LOOK), ids: l.ids,
      say: listWords(l.fav), ...(l.ids.length ? byFilters({ ids: l.ids, f }) : { f: { ...blankFilters(), ...f } }),
    });
  }
  /** A list's card's Filters, kept with the list (saved.js cleanList), so it opens with them. */
  function setListFilters(id, f) {
    const ls = userLists();
    const l = ls.find(x => x.id === id);
    if (!l) return;
    l.filters = whatPath(f);
    writeLS(LISTS, ls);
    renderLists();
  }
  function renderLists() {
    const ls = allLists().map(listColl);
    remember(ls);
    renderFavs();
    const row = (attr, look, title, sub) => `<button class="hrow" type="button" ${attr}><span ${lookAttrs(look, 'hic')}>${look.glyph}</span>
        <span class="ht"><b>${esc(title)}</b><small><span>${esc(sub)}</span></small></span>${I.chev}</button>`;
    const bm = bookmarked();
    const rows = [
      ...ls.filter(c => c.listId !== 'fav').map(c => row(`data-coll="${esc(c.id)}"`, LIST_LOOK, c.title, `${c.ids.length} ${c.ids.length === 1 ? 'place' : 'places'}`)),
      ...(bm.dates.length || bm.rules.length ? [row('data-act="bookmarks"', BOOKMARK_LOOK, 'Saved', `${bm.dates.length} to come`)] : []),
      ...savedViews().map(v => row(`data-view="${esc(v.path)}"`, VIEW_LOOK, viewTitle(v.path), v.path)),
    ];
    $('#shelf-lists').hidden = !rows.length;
    paint($('#shelf-lists'), rows.length ? `${secHead('Your lists')}<div class="hlist">${rows.join('')}
        <button class="hrow new" type="button" data-newlist><span class="hic">${I.plusSm}</span><span class="ht"><b>New list</b></span></button></div>` : '');
    renderPanel();
    // Today's buttons come with your first bookmark or star, and yours
    // (Today and the map) follows them as they change.
    if (S.parishes.length && S.bounds) { renderToday(); if (S.todayMode) { syncMap(); renderInView(); } }
  }

  // ── What's on: the one-offs, poster first ─────────────────────────────

  /**
   * Each thing once, at its soonest: a rule's dates as one card, and one
   * occasion's poster as one (a feast's Vespers and Matins), since the poster
   * says its own times. A poster's dates further apart are things of their
   * own (a talk series' Fridays, two activities on one flyer) and keep theirs.
   */
  const OCCASION = 2 * DAY;
  function oncePerPoster(list) {
    const rules = new Set(), shown = new Map();
    return list.slice().sort((a, b) => Date.parse(a.start_utc) - Date.parse(b.start_utc)).filter(e => {
      const r = e.schedule_id ? `r${e.schedule_id}` : `e${e.id}`, p = String(window.AgoraPosters.first(e.poster_path)).split('?')[0];
      const at = Date.parse(e.start_utc);
      if (rules.has(r) || (shown.has(p) && at - shown.get(p) < OCCASION)) return false;
      rules.add(r);
      shown.set(p, at);
      return true;
    });
  }
  /** A poster on the shelf, and what it is under it: its own words are on it already. */
  // Several pictures: the first, marked as Instagram marks a post of several.
  const posterCard = (e, from, img = posterThumb(e.poster_path, 640)) => `<button class="poster" type="button" data-event="${esc(e.id)}">
          <span class="pimg${img ? '' : ' noimg'}">${img}${img ? window.AgoraPosters.markHTML(e.poster_path) : ''}</span>
          <span class="ptext"><span class="pkicker">${esc(kindLabel(e.event_type))} · ${esc(whenShort(e))}</span><span class="ptitle">${esc(e.title)}</span>
            ${e.feast ? `<span class="pfeast">${esc(e.feast)}</span>` : ''}${from}</span>
        </button>`;

  /**
   * The things with a poster still to come that `pass`: the three weeks the
   * feed holds (one-offs, and rule occurrences that carry their own), then
   * the stored one-offs after them, to `horizon`. Regular services are the
   * timetable's; What's on is for the things that happen once.
   */
  function posterPool(pass, horizon = Infinity) {
    const now = Date.now();
    return feedFor(21)
      .concat((window.agoraBundle.raw.events || []).filter(e => Date.parse(e.start_utc) > now + 21 * DAY && Date.parse(e.start_utc) < horizon))
      .filter(e => e.poster_path && endMs(e) > now && !['liturgy', 'prayer'].includes(e.event_type) && pass(e));
  }
  /** Whose poster it is, under it. */
  const posterFrom = (p, more = '') => `<span class="pfrom">${avatar(p, 'xs')}<span>${esc(p ? p.name : '')}${more}</span></span>`;
  function renderWhatsOn() {
    const el = $('#shelf-whatson');
    if (!window.agoraBundle.raw) return;
    // The map's: where it is looking, and what its tabs and Filters ask, as
    // Today is (Kevin, 6 Nov 2026).
    const uniq = oncePerPoster(posterPool(eventPasses, Date.now() + 60 * DAY));
    let list = uniq.filter(inViewEvent);
    // Too few in view: the nearest a dozen, wherever they are.
    if (list.length < 2) {
      const o = sortOrigin();
      const away = (e) => { const at = e.lat != null ? e : S.byId.get(e.parish_id); return o && at && at.lat != null ? km(o, at) : Infinity; };
      list = uniq.map(e => [e, away(e)]).sort((a, b) => a[1] - b[1]).slice(0, 12).map(x => x[0]);
    }
    list = list.sort((a, b) => Date.parse(a.start_utc) - Date.parse(b.start_utc)).slice(0, 12);
    if (!list.length) { paint(el, ''); return; }
    const cards = list.map(e => {
      const p = S.byId.get(e.parish_id);
      const d = distOf(p);
      return posterCard(e, posterFrom(p, d != null ? ` · ${distHTML(d, 'span')}` : ''));
    }).join('');
    shelf(el, "What's on", whatsOnWords(), cards);
  }
  // The feed's kinds, as What's on says them.
  const ON_KINDS = { services: 'services', talks: 'talks and Bible studies', socials: 'youth groups and socials' };
  const ON_SUBS = { 'bible-study': 'Bible studies', youth: 'youth groups', social: 'social gatherings', feast: 'feasts' };
  /**
   * What's on, said as the filters ask it: "Nearby events", "Nearby talks and
   * Bible studies in Greek", "Nearby Greek Orthodox evening events on
   * Saturdays"; where the filters say where, there instead: "Events in
   * Queensland", "Events at St Savvas".
   */
  function whatsOnWords() {
    const f = S.f, W = window.AgoraLinkWords, SV = window.AgoraServices;
    const full = f.lang && f.langStrict ? (/^english$/i.test(f.lang) ? 'fully-English' : `${f.lang}-only`) : '';
    let noun = f.service ? SV.servicePlural(f.service)
      : f.kindSub ? ON_SUBS[f.kindSub] || `${kindLabel(f.kindSub).toLowerCase()} events`
      : ON_KINDS[f.kind] || 'events';
    if (f.monasteries) noun += ' at monasteries';
    const what = [S.juris ? W.jurisLabel(S.juris) : '', full, f.part || '', noun].filter(Boolean).join(' ')
      + W.daysPhrase(f) + (f.lang && !full ? ` in ${f.lang}` : '');
    const loc = regionOf(f);
    const list = f.listId && listById(f.listId);
    const named = !list && f.parishIds ? [...f.parishIds].map(id => S.byId.get(id)).filter(Boolean) : [];
    const where = loc ? ` in ${loc.label}` : list ? ` from ${list.name}`
      : named.length > 3 ? ` at ${named.length} parishes` : named.length ? ` at ${named.map(p => p.name).join(', ').replace(/, ([^,]*)$/, ' and $1')}` : '';
    const line = where ? what + where : `nearby ${what}`;
    return line.charAt(0).toUpperCase() + line.slice(1);
  }

  // ── Days: the stream's, and a parish's Calendar ───────────────────────
  //
  // The app's dated list: a quiet header for each day with its own link, the
  // morning's services and events, then the evening's under the moon, each in
  // its time slots (the 9am's together, the time said once). A date
  // picked from the calendar is where the list starts — a FROM, as every date
  // in a link is — and it goes in the link: /2026-10-25, /sgr/2026-10-25.

  /** The bundle holds every day to `end`, asking for more when it does not. */
  async function ensureLoaded(end) {
    if (S.loadedTo && end <= S.loadedTo) return;
    await window.agoraBundle.load({ from: new Date().toISOString(), to: new Date(Date.parse(end + 'T14:00:00Z')).toISOString() });
    if (!S.loadedTo || end > S.loadedTo) S.loadedTo = end;
    S.loads++;
  }
  /** Every service and event on a day in [start, start + days), each by its own day. */
  // A few ranges kept, not one: a card draws its Calendar's fortnight and
  // its week bar's week in turn, and each threw the other's away.
  const rangeCache = new Map();
  function feedRange(start, days) {
    // Wide enough for New Zealand's morning and Perth's night; each event's own day decides.
    const from = new Date(Date.parse(start + 'T00:00:00Z') - 14 * 3600000).toISOString();
    const to = new Date(Date.parse(addDays(start, days) + 'T12:00:00Z')).toISOString();
    const key = `${from}|${to}|${S.loads}`;
    let list = rangeCache.get(key);
    if (!list) {
      list = window.agoraBundle.feed(from, to).sort((a, b) => Date.parse(a.start_utc) - Date.parse(b.start_utc));
      if (rangeCache.size >= 6) rangeCache.delete(rangeCache.keys().next().value);
      rangeCache.set(key, list);
    }
    const end = addDays(start, days);
    return list.filter(e => { const k = local(e).date; return k >= start && k < end; });
  }
  const shortDate = (k) => { const d = new Date(k + 'T00:00:00Z'); return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; };
  const CHECK = '<svg viewBox="0 0 256 256" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="m229.66 77.66-128 128a8 8 0 0 1-11.32 0l-56-56a8 8 0 0 1 11.32-11.32L96 188.69 218.34 66.34a8 8 0 0 1 11.32 11.32"/></svg>';
  /** A day's own link, copied with a tap, as the app's day headers have. */
  const dayLink = (k, path) => `<button class="day-link" type="button" data-copy-day="${esc(path)}" aria-label="${esc(`Copy the link from ${shortDate(k)}`)}" title="Copy the link from this day">${COPY_ICON}</button>`;
  /**
   * A day's rows by their time: those at one time on one stretch of the rule,
   * the time said once. `byVenue` (a collection's, In view's): each row its
   * own stretch, in the colour of the jurisdiction it is held in.
   */
  const slotsHTML = (rows, row, byVenue) => TL.slotsOf(rows, e => local(e).hm)
    .map(s => `<div class="slot${byVenue ? ' rows' : ''}" data-key="${esc(s.time)}">${s.rows.map((e, i) => eventRow(e, { ...row, same: i > 0, tint: byVenue ? venueColor(e) : null })).join('')}</div>`).join('');
  /** Where a row is held, as a colour: its venue parish's jurisdiction, or its own parish's. */
  const venueColor = (e) => parishColor(S.byId.get(e.location_parish_id) || S.byId.get(e.parish_id));
  function daysHTML(list, { start, days, linkFor, empty = false, none = 'Nothing in view', row = {}, byVenue = false }) {
    const byDay = new Map();
    // Those at one time nearest first; a collection's under Nearest, each
    // part of each day by how far, those as far one slot (Kevin, 14 Nov 2026).
    const nearby = byVenue && nearOn();
    const nearSlots = (es, of) => kmSlotsOf(es).map(x => `<div class="slot rows" data-key="${esc(`${of} ${x.time}`)}">${x.rows.map((e, i) => eventRow(e, { ...row, nearFirst: true, same: i > 0, tint: venueColor(e) })).join('')}</div>`).join('');
    for (const e of byTimeNear(list)) {
      const k = local(e).date;
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(e);
    }
    const out = [];
    for (let i = 0; i < days; i++) {
      const k = addDays(start, i);
      const es = byDay.get(k) || [];
      if (!es.length && !empty) continue;
      const head = `<h3 class="dh${weekdayOf(k) === 0 ? ' sun' : ''}"><span>${esc(dayLabel(k, true))}</span>${linkFor ? dayLink(k, linkFor(k)) : ''}</h3>`;
      if (!es.length) { out.push(`<section class="sday empty" data-date="${k}">${head}<p>${esc(none)}</p></section>`); continue; }
      const morning = es.filter(e => !isEvening(e)), evening = es.filter(isEvening);
      const part = nearby ? nearSlots : (rs) => slotsHTML(rs, row, byVenue);
      out.push(`<section class="sday" data-date="${k}">${head}${nearby && morning.length && evening.length ? MORNING : ''}${part(morning, 'day')}${evening.length ? EVENING + part(evening, 'eve') : ''}</section>`);
    }
    return out.join('');
  }

  /**
   * The days after Today: the In view card, under the page's filters, at its
   * Coming up from `k` (a date from a link, or tomorrow). One parish in view
   * is that parish's card. The page has no feed of its own.
   */
  function openInView({ at = null, from = null, link = null, view = null, place = false, entry = true } = {}) {
    // From a link (its route), the link's own filters, and the parishes it
    // means wherever they are when it asks something; else (a date alone, or
    // the chip) those the map is showing. From the chip or Today, the map's
    // own filters: it is the map's card.
    // The map as yours (Today's bookmark or star): yours in view, unfiltered, as the map shows them.
    const mine = !link && S.todayMode ? mineIds(S.todayMode) : null;
    const f0 = link ? link.f : mine ? blankFilters() : S.f, j0 = link ? link.juris : mine ? null : S.juris;
    // A saved view (/greek+serbian) is its parishes wherever they are, as a list is.
    // A city's own page (/sydney) is every parish in it, as its head says,
    // and so is any region a link names (/qld/2026-11-18), wherever the map is.
    const everywhere = !!link && !!(view || place || f0.parishIds || asksWhat(f0) || f0.lang || f0.location);
    const yours = (p) => !mine || mine.has(p.id);
    const inView = (p) => (everywhere || !S.inView || S.inView.has(p.id)) && yours(p);
    const ids = S.parishes.filter(p => inView(p) && parishMatches(p, f0, j0)).map(p => p.id);
    // The map's own card holds every parish that answers it, and lists
    // those its map shows (shownOf): moved, it finds others (Kevin, 13 Nov 2026).
    const here = !everywhere && !!map;
    const pick = (f, juris = j0) => S.parishes.filter(p => (here ? yours(p) : inView(p)) && parishMatches(p, f, juris)).map(p => p.id);
    const say = (xs, f, juris, at) => viewWords(xs, f, juris, { here: !everywhere, at });
    // One parish is that parish's card, asked what the card would have been:
    // a link's as the parish's own link asks it (/smg+smk/feast with only
    // SMK's ahead is /smk/feast), the chip's under the map's filters.
    const ask = ids.length === 1 ? focusOf(f0) : null;
    if (ids.length === 1 && link && ask) openMatch(ids[0], ask, { entry, from });
    else if (ids.length === 1) openParish(ids[0], { from, entry, focus: ask });
    else {
      // Its own Filters ask again of the same place (pick). Shared, it is
      // those parishes by name under the same filters (/sgr+snb/en-only), not
      // the map's link; from a link, that link, which its address keeps.
      openCollection(withWords({ id: 'inview', kicker: view ? 'Your list' : link ? 'From link' : 'In view', tint: view ? VIEW_LOOK.tint : '#475569', ids: here ? pick(f0) : ids, f: { ...f0 }, juris: j0,
        here, pick, say, ...(link ? { segs: segsFor({ juris: j0, f: f0 }) } : {}), ...(view ? { viewPath: view } : {}) }), { from, entry });
    }
    if (at || from) toDay(stack[stack.length - 1], at || from);
  }
  /**
   * A card of parishes that says what it holds from its filters (In view,
   * From link, a list): its title and the words under it, and what it is
   * shared as when it has no link of its own.
   */
  function withWords(c, at) {
    if (!c.say) return c;
    const out = { ...c, ...c.say(c.ids, c.f, c.juris || null, at) };
    if (!c.segs && c.id === 'inview') out.shareSegs = segsFor({ juris: c.juris || null, f: { ...c.f, parishIds: new Set(c.ids), listId: null } });
    return out;
  }
  /**
   * A card's Calendar, scrolled to the first day from `k` on: its header just
   * under the card's bar and the week bar held under it. What they hold is
   * measured now (holdWeek), not read from the week bar's observer, which
   * says it a frame late: a card just opened had no week bar yet, so Tomorrow
   * went a week bar too far, its heading and first rows under it; and a month
   * just closed was still its height, so a day picked stopped that much short
   * (Kevin, 12 Nov 2026). Only the card's own list moves.
   *
   * It stays there while what is above it settles (a picture that fails to
   * load is taken out, and its row with less in it), for a few seconds or
   * till the card is touched.
   */
  function toDay(el, k, { smooth = true } = {}) {
    if (!el || !el.querySelector('.cu')) return;
    const sc = el.querySelector('.sheet-scroll');
    const day = [...el.querySelectorAll('.cu [data-date]')].find(d => d.dataset.date >= k);
    const to = day || el.querySelector('.cu-band');
    if (!to || !sc) return;
    const still = !smooth || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const aim = () => {
      const held = holdWeek(el);
      return Math.max(0, Math.round(sc.scrollTop + to.getBoundingClientRect().top - sc.getBoundingClientRect().top - held.bar - (day ? held.wk : 0)));
    };
    let top = aim();
    sc.scrollTo({ top, behavior: still ? 'auto' : 'smooth' });
    if (el._dayHold) el._dayHold();
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!to.isConnected) { stop(); return; }
        const next = aim();
        if (Math.abs(next - top) < 2) return;
        top = next;
        sc.scrollTo({ top, behavior: still ? 'auto' : 'smooth' });
      });
    });
    const touch = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const timer = setTimeout(() => stop(), 5000);
    const stop = () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      touch.forEach(t => el.removeEventListener(t, stop, true));
      if (el._dayHold === stop) el._dayHold = null;
    };
    for (const c of sc.children) ro.observe(c);
    // Anything done in the card (its ↑, a swipe, a key) lets the list go.
    touch.forEach(t => el.addEventListener(t, stop, { capture: true, passive: true }));
    el._dayHold = stop;
  }
  /**
   * A link that names a collection opens its card. One that names parishes
   * or asks something of them (/smg+smk/feast, /wed/evening) opens them as a
   * card From link, as the In view card is (Kevin, 2 Nov 2026), and so does
   * a date and a city's own page (/sydney). Any other place alone
   * (/greek/qld) is the map, framed on it.
   */
  function openPageCard(route, path, { entry = true } = {}) {
    const c = collectionAt(path);
    if (c) {
      // From its date (/greek/2026-11-18), at that day, as In view opens at one.
      openCollection(c, { from: route.from, entry });
      if (route.from) toDay(stack[stack.length - 1], route.from);
      return;
    }
    openInView({ from: route.from, link: route, place: placeAt(path), entry });
  }

  function renderFeeds() {
    renderToday();
    renderWhatsOn();
    // Counts on the shelves are what a tap opens: every jurisdiction's,
    // whatever the map's filters are (Kevin, 5 Nov 2026), and how many are
    // in view. None is grey and not to be tapped (Kevin, 29 Oct 2026).
    $$('.ccard[data-coll], .lchip[data-coll]').forEach(b => {
      const c = COLL.get(b.dataset.coll);
      if (!c) return;
      const n = c.ids.length;
      b.disabled = !n;
      b.title = n ? '' : emptyWords(c);
      if (b.classList.contains('lchip')) { b.querySelector('small').textContent = n; return; }
      const v = S.inView ? c.ids.filter(id => S.inView.has(id)).length : 0;
      const s = b.querySelector('.csub');
      if (s) s.textContent = `${n} ${n === 1 ? 'place' : 'places'}${v && v !== n ? ` · ${v} in view` : ''}`;
    });
  }

  // ── Sheets ────────────────────────────────────────────────────────────

  const stack = [];
  /**
   * A card over the page. `segs` is its own link (/sgr, /102, /sun/liturgy),
   * which the address takes while it is open; `entry: false` when the history
   * already holds its step (forward onto it).
   */
  function pushSheet(html, cls = '', { segs = null, entry = true } = {}) {
    const host = $('#sheets');
    const el = document.createElement('section');
    el.className = `sheet ${cls}`;
    el.setAttribute('role', 'dialog');
    el.innerHTML = html;
    el._segs = segs;
    host.appendChild(el);
    stack.push(el);
    $('#scrim').hidden = false;
    document.body.classList.add('sheet-open');
    // The card the Worker painted for this link (worker/lib/page-card.mjs)
    // gives way to this one where it stands, with no slide.
    const painted = $$(':scope > .ssr', host);
    if (painted.length) {
      // A gallery it painted (shared/posters.js) is taken over as it stands:
      // on the picture it was swiped to, its pictures loaded.
      // Moved, a scroller forgets how far it was scrolled: told again.
      const kept = painted.flatMap(x => $$('.pg[data-keep]', x));
      for (const g of $$('.pg[data-keep]', el)) {
        const was = kept.find(k => k.dataset.keep === g.dataset.keep);
        if (!was) continue;
        const at = window.AgoraPosters.indexOf(was);
        g.replaceWith(was);
        if (at) window.AgoraPosters.go(was, at, false);
      }
      el.classList.add('open', 'instant');
      painted.forEach(x => x.remove());
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('instant')));
    } else {
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
    }
    const scroller = el.querySelector('.sheet-scroll');
    // A card or a collection scrolled a screen down has its way back up, under its bar.
    const tall = scroller && /\b(parish|collection|event)\b/.test(cls);
    if (tall) el.insertAdjacentHTML('beforeend', `<button class="totop" type="button" data-act="totop" aria-label="Back to top" tabindex="-1">${I.up}</button>`);
    // Its bar takes its name once the card's own title has scrolled under it.
    const titled = () => {
      const h = scroller.querySelector('.ph h1, .ev-head h1, .chero h1'), bar = el.querySelector('.glassbar');
      el.classList.toggle('titled', !h || !bar || h.getBoundingClientRect().bottom <= bar.getBoundingClientRect().bottom);
    };
    if (scroller) {
      scroller.addEventListener('scroll', () => {
        el.classList.toggle('scrolled', scroller.scrollTop > 40);
        if (tall) el.classList.toggle('deep', scroller.scrollTop > scroller.clientHeight);
        titled();
        if (el._wkIO) weekScroll(el);
      }, { passive: true });
      // The list moved by hand: a day tapped is no longer held as the day.
      const loose = () => { el._wkPin = null; el._wkGoing = null; };
      scroller.addEventListener('wheel', loose, { passive: true });
      scroller.addEventListener('touchmove', loose, { passive: true });
      titled();
    }
    swipeToClose(el);
    if (entry) syncURL({ push: true, step: true });
    else writeURL();
    fitLinks(el);
    // A card over one in Month: the big month stays beside an event's card, and goes for anything else.
    monthFollow();
    return el;
  }
  /**
   * A card goes the way it came: pulled down by its bar, or anywhere on it
   * once it is scrolled to its top, it follows the finger, and let go far
   * enough down (or flicked) it closes, a step back like its X. Short of
   * that it springs back. A sideways drag is the row under the finger's
   * (the buttons, a link), and an upward one the card's own scroll. The
   * week and the month are swiped sideways, so a drag that starts on them
   * is theirs, whichever way the finger first moves (Kevin, 13 Nov 2026: a
   * swipe to the next month that began a little downward pulled the card).
   * Wide, a card stands at the right and has its X alone.
   */
  function swipeToClose(el) {
    const scroller = el.querySelector('.sheet-scroll');
    let g = null;
    const reset = () => { el.style.transform = ''; $('#scrim').style.opacity = ''; el.classList.remove('dragging'); };
    el.addEventListener('touchstart', (e) => {
      g = null;
      if (WIDE.matches || e.touches.length !== 1 || el !== stack[stack.length - 1]) return;
      if (e.target.closest('input, textarea, select, [contenteditable]')) return;
      const y = e.touches[0].clientY;
      const bar = el.querySelector('.glassbar');
      const onBar = y - el.getBoundingClientRect().top < (bar ? bar.offsetHeight : 64);
      if (!onBar && e.target.closest('.card-map, .wk-strip, .mg-months')) return;
      if (!onBar && scroller && scroller.scrollTop > 0) return;
      g = { y, x: e.touches[0].clientX, t: Date.now(), dy: 0, live: false };
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      if (!g) return;
      const dy = e.touches[0].clientY - g.y, dx = e.touches[0].clientX - g.x;
      if (!g.live) {
        // Decided on the first real move, before the card's own scroll can start.
        if (Math.abs(dy) < 3 && Math.abs(dx) < 3) return;
        if (dy <= 0 || Math.abs(dx) > dy) { g = null; return; }
        g.live = true;
        el.classList.add('dragging');
      }
      if (e.cancelable) e.preventDefault();
      g.dy = Math.max(0, dy);
      el.style.transform = `translateY(${g.dy}px)`;
      $('#scrim').style.opacity = String(Math.max(0.2, 1 - g.dy / el.offsetHeight));
    }, { passive: false });
    const end = () => {
      const was = g;
      g = null;
      if (!was || !was.live) return;
      const fast = was.dy > 40 && was.dy / Math.max(1, Date.now() - was.t) > 0.6;
      // The card slides on from where the finger left it, down or back.
      reset();
      if (was.dy > Math.min(160, el.offsetHeight * 0.25) || fast) popSheet();
    };
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', () => { g = null; reset(); });
  }
  /** Take the top card away, without touching the history. */
  function dropSheet() {
    const el = stack.pop();
    if (!el) return;
    if (fpop && fpop.scope === el) closeFilters();
    mapFollow();
    monthFollow();
    el.classList.remove('open');
    setTimeout(() => el.remove(), 320);
    if (!stack.length) { $('#scrim').hidden = true; document.body.classList.remove('sheet-open'); }
    const under = stack.filter(s => s.classList.contains('parish')).pop();
    setMapFocus(under ? under.dataset.pid : null);
  }
  /** Close the top card: a step back. */
  function popSheet() {
    if (!stack.length) return;
    dropSheet();
    goBack(1);
  }
  function closeAll() {
    const n = stack.length;
    while (stack.length) dropSheet();
    if (n) goBack(n);
  }

  /** A card's name in its bar, and a line under it. */
  const barTitle = (title, sub) => `<b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}`;
  function glassBar(title, sub, { share = true } = {}) {
    return `<div class="glassbar">
        ${share ? `<button class="gbtn" type="button" data-act="share" aria-label="Share">${I.share}</button>` : '<span class="gbtn-sp"></span>'}
        <div class="gtitle">${barTitle(title, sub)}</div>
        <button class="gbtn" type="button" data-act="close" aria-label="Close">${I.x}</button>
      </div>`;
  }

  async function share(title, path) {
    const url = location.origin + path;
    try {
      if (navigator.share) { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url);
      toast('Link copied');
    } catch { /* dismissed */ }
  }

  // ── A parish's timetable, one line per service ────────────────────────
  //
  // Mon, Wed and Fri Vespers is ONE line with three days on it, not three
  // copies of Vespers. Rules that share a title, kind and time merge; what
  // differs between them (the days) is what the line lists. Set in the app's
  // timetable type: the days as quiet as its day names, the time with a small
  // AM, the morning's services before the evening's under the app's moon, and
  // the whole block on a rule in the parish's colour.

  // Which rules make a line, how its days and dates are said, and the order:
  // public/shared/timetable-lines.js, which the Worker's first paint of this
  // card reads too.
  const TL = window.AgoraTimetableLines;
  /**
   * "on a break, back Sun 10 Jan · Christmas break": a rule on a break today
   * says when it runs again (app.js scheduleBreakLine), from the projection's
   * own arithmetic, so the timetable never promises a service that is off.
   */
  function ruleBreak(r) {
    const t = todayKey();
    const b = window.agoraBundle.breaks().find(x => (x.schedule_id != null ? String(x.schedule_id) === String(r.id) : x.parish_id === r.parish_id)
      && t >= x.from_date && t <= x.to_date);
    if (!b) return '';
    const back = window.agoraBundle.nextOccurrenceAfterBreak(r, t);
    return `on a break, ${back ? `back ${shortDate(back)}` : 'no return date set'}${b.note ? ` · ${b.note}` : ''}`;
  }
  /** The app's Evening divider: its moon and the word, as faint as a day's name. */
  const MOON = '<svg class="moon" viewBox="0 0 10 10" width="10" height="10" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M8.5,5 A3.5,3.5 0 1,0 1.5,5 A3.5,3.5 0 1,0 8.5,5Z M9.1,4.5 A2.9,2.9 0 1,0 3.3,4.5 A2.9,2.9 0 1,0 9.1,4.5Z"/></svg>';
  const EVENING = `<div class="eve">${MOON}<span>Evening</span></div>`;
  /** Under Nearest, a day with both has its morning named too: its times are no longer in order. */
  const SUN = '<svg class="moon" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="2.1" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" d="M5 .6v1.1M5 8.3v1.1M.6 5h1.1M8.3 5h1.1M1.9 1.9l.8.8M7.3 7.3l.8.8M1.9 8.1l.8-.8M7.3 2.7l.8-.8"/></svg>';
  const MORNING = `<div class="eve morn">${SUN}<span>Morning</span></div>`;
  /**
   * The Nearest button, its sign a pair of arrows, up and down (Kevin, 14 Nov
   * 2026): round in a Today's head, as Saved and Favourites are beside it;
   * floating on a card's Calendar, the Filters button's twin (`cal`).
   */
  const SORT_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 20V4M4.5 7.5 8 4l3.5 3.5M16 4v16M12.5 16.5 16 20l3.5-3.5"/></svg>';
  const nearBtnHTML = (cal = false) => `<button class="${cal ? 'fpill fbtn ficon nfab' : 'tmode near'}" type="button" data-near-sort aria-pressed="${nearOn()}" aria-label="Nearest first" title="Nearest first">${SORT_ICON}</button>`;
  const isEvening = (row) => TL.isEvening(row);
  /** A parish's colour where it marks the parish: its jurisdiction's, lifted in the dark. */
  const parishColor = (p) => shown(jColor(p ? p.jurisdiction : null));

  /**
   * A parish's week. Its lines carry no pencil (Kevin, 19 Nov 2026): a line
   * opens its next date's card, for an editor as for anybody, and the
   * service is changed from that date's Edit ("Edit series", the line's
   * days together or one of them). `only` keeps the lines that answer those
   * filters, as a collection's card has them (/services is its services); `focus` dims the
   * ones that do not, as a parish's own card has them (/sgr/talk). `among`:
   * a collection's filters, under which a Parish only line shows only where
   * it is open (scopedOpen); its own card shows every line.
   */
  function timetable(pid, { compact = false, only = null, focus = null, among = null } = {}) {
    // One week, as the app's timetable reads: the morning's services, then
    // the evening's under the moon, each from Sunday; the roundels say which kind.
    const rules = rulesOf(pid).filter(r => liveRule(r) && (!only || rowAnswers(r, only, true)) && (!among || scopedOpen(r, among, true)));
    if (!rules.length) return '';
    const byId = new Map(rules.map(r => [r.id, r]));
    const ls = TL.linesOf(rules, { today: todayKey(), offOf: ruleBreak });
    const eve = ls.findIndex(l => l.evening);
    const line = (l) => {
      const { q, range, off } = l;
      const langs = !compact && window.AgoraTimetable.serviceLangs(l.r);
      const asked = (only && only.lang) || (focus && focus.lang);
      const dim = focus && !l.ids.some(id => rowAnswers(byId.get(id), focus, true));
      return `<div class="tt-line${dim ? ' dim' : ''}" data-line="${esc(l.ids.join(','))}" role="button" tabindex="0">
          <span class="tt-days">${esc((q ? q + ' ' : '') + TL.dayList(l.days))}</span>
          ${timeHTML(l.r.start_time)}
          <span class="tt-what">${roundel(l.r.event_type)}<span class="tt-title">${esc(l.r.title)}${langBadge(langs, asked) ? `<span class="tt-lang">${esc(langs.map(window.AgoraLanguages.shortOf).join(', '))}</span>` : ''}${range ? `<span class="tt-range">${esc(range)}</span>` : ''}${off ? `<span class="tt-range tt-break">${esc(off)}</span>` : ''}${(l.notes || []).map(n => `<span class="tt-range tt-except">${esc(n)}</span>`).join('')}</span></span>
        </div>`;
    };
    const out = ls.map((l, i) => (i === eve ? EVENING : '') + line(l));
    return `<div class="tt${compact ? ' compact' : ''}" data-tt="${esc(pid)}" style="--pc:${parishColor(S.byId.get(pid))}">${out.join('')}</div>`;
  }
  function nextOf(pid, pred = () => true) {
    const now = Date.now();
    return feedFor(14).find(e => Date.parse(e.start_utc) > now && eventParishIds(e).includes(pid) && visible(e) && pred(e)) || null;
  }

  // ── Signed in ─────────────────────────────────────────────────────────
  //
  // The app's way of knowing (app.js checkAdmin, adminMay). /api/admin/ping is
  // the Worker reading the Access token Cloudflare put on the request, so its
  // answer IS whether this browser may administer, and `can` is the capability
  // map from worker/lib/roles.mjs that every route re-checks. Signed in is not
  // editing: what this decides is which controls a card offers, never whether
  // a write is allowed.

  const NOBODY = { signedIn: false, identity: null, role: null, parishIds: [], can: {}, openAsks: 0, parishNotices: 0, suggestions: 0,
    whatsapp: { ready: false, drafts: [] } };
  S.who = NOBODY;
  async function checkSignIn() {
    const ping = await fetch('/api/admin/ping', { cache: 'no-store' }).catch(() => null);
    const who = ping && ping.ok ? await ping.json().catch(() => null) : null;
    // A 403 is Access letting the request through and admin_roles not: signed
    // in, with no role. Favourites still go to the account (syncSaved), which
    // also says who it is.
    const noRole = !!ping && ping.status === 403;
    S.who = who ? {
      signedIn: true,
      identity: typeof who.identity === 'string' ? who.identity : null,
      role: who.role || null,
      parishIds: who.parishIds || [],
      can: who.can || {},
      // What is waiting on this person: an owner's asks, a contact's notices,
      // and suggestions at the parishes they may edit (the Worker scopes all three).
      openAsks: who.openAsks || 0,
      parishNotices: who.parishNotices || 0,
      suggestions: who.suggestions || 0,
      // Posters forwarded to the WhatsApp number that nobody has opened
      // (worker/routes/ingest.mjs): the badge on a parish's +, and the
      // sender's own line on the home page.
      whatsapp: who.whatsapp && Array.isArray(who.whatsapp.drafts) ? who.whatsapp : NOBODY.whatsapp,
      // Whether deciding a claim emails the claimant (Notifications says so).
      mail: !!who.mail,
    } : NOBODY;
    syncAccount();
    paintWhatsapp();
    // Somebody who may edit anything: the editor comes now, so the first
    // pencil they press opens at once.
    if (Object.values(S.who.can).some(Boolean)) editing().catch(() => {});
    // A card drawn before the answer came was drawn for a visitor.
    if (S.who.signedIn) repaintSheets();
    return who || noRole;
  }
  /**
   * May this account do `capability`, at this parish? The Worker's two
   * questions in its order: the role's map, then (for a parish contact only)
   * whether the parish is theirs.
   */
  function may(capability, parishId = null) {
    const w = S.who;
    if (!w.signedIn || !w.can[capability]) return false;
    if (w.role !== 'parish') return true;
    return !!parishId && w.parishIds.includes(parishId);
  }
  /**
   * The Admin panel is the owner's alone now, at the foot of the home page
   * (Kevin, 24 Nov 2026: it is being retired for everybody else). Owner by
   * the capability only an owner has, as the Worker asks it.
   */
  const ownsPanel = () => S.who.signedIn && !!S.who.can['people.manage'];
  /**
   * What is waiting, in words, or '': the red dot's, and the account menu's
   * Notifications line. Its card (openNotes) is where each is dealt with.
   */
  function waiting() {
    const { openAsks: a, parishNotices: n, suggestions: g } = S.who;
    return [a && `${a} ${a === 1 ? 'request' : 'requests'} waiting`, n && `${n} new at your ${n === 1 ? 'parish' : 'parishes'}`,
      g && `${g} ${g === 1 ? 'suggestion' : 'suggestions'}`].filter(Boolean).join(', ');
  }
  /**
   * The header's account button and the dock's, with the red dot while
   * something waits (the app's .account-dot), and the faint line at the
   * header's left: who is signed in, or what the site is.
   */
  function syncAccount() {
    const w = waiting();
    const label = !S.who.signedIn ? 'Sign in' : w ? `Account: ${w}` : 'Account';
    for (const btn of $$('[data-account]')) {
      btn.classList.toggle('signed-in', S.who.signedIn);
      btn.querySelector('.account-dot').hidden = !(S.who.signedIn && w);
      btn.setAttribute('aria-label', label);
      btn.title = label;
    }
    const who = $('#top-who');
    if (who) {
      who.textContent = S.who.signedIn && S.who.identity ? S.who.identity : 'Eastern Orthodox events & parishes';
      who.classList.toggle('signed-in', !!(S.who.signedIn && S.who.identity));
    }
    // The foot's Admin panel, for the owner.
    const panel = $('#foot-admin');
    if (panel) panel.hidden = !ownsPanel();
    // A card drawn before the answer said where its list was kept.
    for (const el of $$('[data-kept]')) el.innerHTML = keptHTML();
  }
  /**
   * Where Saved and Favourites are kept, as their cards say it: on the
   * account once signed in (syncSaved), else in this browser, with the way to
   * change that. The sign-in comes back here, where they join the account.
   */
  function keptHTML() {
    if (S.who.signedIn) return 'Saved to your account.';
    return `Kept in this browser. <a href="${esc(signInHref())}" data-sign-in>Sign in</a> to save them to your account.`;
  }
  // Signing in is a redirect Cloudflare owns: /admin is behind Access, so going
  // there is what shows its sign-in, and signing out is its own logout path.
  // Every Sign in comes back to the page it was tapped on (admin.html follows
  // ?back= for anyone Access lets through, role or none); only Admin panel
  // goes to the panel. The address brings back the card and the filters; the
  // map's view rides along in this tab (keepSignInView), so In view is too.
  const signInHref = () => `/admin?back=${encodeURIComponent(location.pathname + location.search)}`;
  const SIGN_IN_VIEW = 'agora-sign-in-view';
  function keepSignInView() {
    if (!map) return;
    const c = map.getCenter();
    // And whether a card with a link was open: a link's address opens its card
    // on a fresh load, which the page shut before Sign in must not do.
    const card = stack.some(el => el._segs);
    try { sessionStorage.setItem(SIGN_IN_VIEW, JSON.stringify({ lng: c.lng, lat: c.lat, zoom: map.getZoom(), card, at: Date.now() })); } catch { /* the page still comes back */ }
  }
  /** The view kept by a Sign in, if it is from this sign-in (a typed code takes minutes, not hours); `take` uses it up. */
  function readSignInView({ take = false } = {}) {
    let v = null;
    try { v = JSON.parse(sessionStorage.getItem(SIGN_IN_VIEW) || 'null'); if (take) sessionStorage.removeItem(SIGN_IN_VIEW); } catch { return null; }
    if (!v || !(Date.now() - v.at < 30 * 60e3) || ![v.lng, v.lat, v.zoom].every(Number.isFinite)) return null;
    return v;
  }
  const takeSignInView = () => readSignInView({ take: true });
  /**
   * The account menu: who this is; Notifications, for anybody with a role,
   * saying what waits (the red dot's words); then Favourites and Saved, a tap
   * from anywhere (Kevin, 24 Nov 2026), signed in or not, since a visitor's
   * are kept in this browser. Admin panel is not here: it is the owner's
   * alone now, at the foot of the home page (syncAccount).
   */
  function openAccount(btn) {
    const w = waiting();
    const nFav = favIds().length, nSaved = bookmarked().dates.length;
    const bell = S.who.role ? `<button class="pm-row" type="button" role="menuitem" data-notes>${I.bell}<span class="pm-t"><b>Notifications</b><small${w ? ' class="pm-wait"' : ''}>${w ? esc(w) : 'Nothing new'}</small></span></button>` : '';
    const mine = `<button class="pm-row" type="button" role="menuitem" data-coll="list-fav">${I.star.replace('<svg', '<svg class="pm-fav"')}<span class="pm-t"><b>Favourites</b>${nFav ? `<small>${nFav} ${nFav === 1 ? 'parish' : 'parishes'}</small>` : ''}</span></button>
         <button class="pm-row" type="button" role="menuitem" data-act="bookmarks">${I.bookmark.replace('<svg', '<svg class="pm-saved"')}<span class="pm-t"><b>Saved</b>${nSaved ? `<small>${nSaved} to come</small>` : ''}</span></button>`;
    const rows = S.who.signedIn
      ? `${S.who.identity ? `<div class="pm-note">${esc(S.who.identity)}</div>` : ''}
         ${bell}
         ${mine}
         ${S.who.whatsapp.ready && S.who.can['event.edit'] ? `<button class="pm-row" type="button" role="menuitem" data-wa-link>${I.chat}<span class="pm-t"><b>Link WhatsApp</b><small>Forward posters as drafts</small></span></button>` : ''}
         <a class="pm-row" role="menuitem" href="/cdn-cgi/access/logout">${I.signOut}<span class="pm-t"><b>Sign out</b></span></a>`
      : `${mine}
         <a class="pm-row" role="menuitem" href="${esc(signInHref())}" data-sign-in>${I.signIn}<span class="pm-t"><b>Sign in</b></span></a>`;
    openMenu(btn, rows);
  }

  // ── WhatsApp: posters forwarded to Agora's number ─────────────────────
  //
  // Somebody who may add events links their phone here once; a poster they
  // forward to the number is then read into a draft at their parish
  // (worker/routes/ingest.mjs), and the reply links to it: /snp?draft=241.
  // Until somebody opens it, it shows as a red count on the parish card's +
  // for whoever may edit the parish, and as a line on the sender's home page.

  // ── Linking a phone (worker/lib/phone-links.mjs) ──
  //
  // One card, three ways in: the account menu's Link WhatsApp; "This is my
  // phone" on a suggestion that came on WhatsApp (Notifications); and the
  // link in the number's reply to a phone nobody linked, /?wa=<token>. It
  // names the account the phone joins in so many words (Kevin, 11 Dec 2026:
  // "show them their email on screen"). With a code to send it turns to
  // Linked by itself: on the test number the reply never comes to a phone
  // Meta was not told about, so this card is the only word they get. Linked,
  // what the phone suggested before is the account's drafts, listed here as
  // the home page lists them.

  let phoneCard = null;   // { el, st, timer }
  const CODE_MS = 15 * 60e3;

  function phoneCardBody(st) {
    const who = st.identity || S.who.identity || '';
    const me = who ? `<b>${esc(who)}</b>` : 'your account';
    const notYou = who ? `<p class="lay-note wa-small">Not ${esc(who)}? <a href="/cdn-cgi/access/logout">Sign out</a></p>` : '';
    const acts = (...b) => `<div class="wa-acts">${b.join('')}</div>`;
    switch (st.kind) {
      case 'looking': return '<p class="lay-note">Looking…</p>';
      case 'signin': return `<p class="lay-note">Sign in, and this phone joins your account: posters you forward from it come here as drafts, for you to check and publish.</p>
        ${acts(`<a class="abtn primary" href="${esc(st.back)}" data-sign-in>Sign in</a>`)}`;
      case 'code': {
        const shown = `${st.code.slice(0, 3)} ${st.code.slice(3)}`;
        const phones = st.phones || [];
        return `<p class="lay-note">Send this on WhatsApp${st.phone ? ` from ${esc(st.phone)}` : ''} to +${esc(st.number)}, in the next 15 minutes:</p>
          <p class="wa-big"><b class="wa-code">LINK ${esc(shown)}</b></p>
          ${acts(`<a class="abtn primary" href="${esc(st.url)}" target="_blank" rel="noopener">${I.chat}<span>Open WhatsApp</span></a>`)}
          <p class="lay-note">It links that phone to ${me}. Posters you forward from it then come here as drafts, for you to check and publish${st.phone ? ', and what it has sent already becomes your drafts too' : ''}.</p>
          ${st.ranOut
            ? '<p class="lay-note wa-wait">That code has run out. Close this, and open it again for a new one.</p>'
            : '<p class="lay-note wa-wait" aria-live="polite"><span class="wa-spin" aria-hidden="true"></span>Waiting for the code…</p>'}
          ${phones.length ? `<h3 class="wa-sub">Linked already</h3>${phones.map(p => `<div class="wa-linked">
              <span>${esc(p.shown)}${p.name ? `<small>${esc(p.name)}</small>` : ''}</span>
              <button class="abtn" type="button" data-wa-unlink="${esc(p.phone)}">Unlink</button></div>`).join('')}` : ''}`;
      }
      case 'ask': {
        const n = st.suggestions || 0;
        return `<p class="lay-note wa-q">Link ${esc(st.phone)}${st.name ? ` (${esc(st.name)})` : ''} to ${me}?</p>
          <p class="lay-note">Posters you forward from it will come here as drafts, for you to check and publish.${n
            ? (n === 1 ? ' What it has sent already becomes your draft now.' : ` The ${n} events it has sent already become your drafts now.`) : ''}</p>
          ${acts(`<button class="abtn primary" type="button" data-wa-claim${st.busy ? ' disabled' : ''}>Link this phone</button>`,
            '<button class="abtn" type="button" data-act="close">Not now</button>')}
          ${notYou}`;
      }
      case 'norole': return `<p class="lay-note wa-q">${me} can't add events yet, so there is nothing to link ${esc(st.phone)} to.</p>
        <p class="lay-note">To keep a parish's page, ask to be its editor.</p>
        ${acts('<button class="abtn primary" type="button" data-become-editor>Become an editor</button>')}
        ${notYou}`;
      case 'done': {
        const ids = st.drafts ? new Set(st.drafts.map(d => String(d.id))) : null;
        const mine = S.who.whatsapp.drafts.filter(d => d.mine && (ids ? ids.has(String(d.id)) : !d.seen));
        const one = mine.length === 1;
        return `<p class="lay-note wa-q">${I.check}<span>Done. ${esc(st.phone)} is linked to ${me}.</span></p>
          <p class="lay-note">Forward a poster to the number, with its words, and it comes here as a draft.</p>
          ${mine.length ? `<h3 class="wa-sub">${ids ? `What it sent before, your ${one ? 'draft' : 'drafts'} now` : `Your ${one ? 'draft' : 'drafts'} from WhatsApp`}</h3>${mine.map(waRowHTML).join('')}` : ''}`;
      }
      // The owner, linking a phone they know to somebody in People.
      case 'whose': {
        const row = (p) => `<button class="wa-row wa-person" type="button" data-wa-whose="${esc(p.email)}">
            <span class="wa-t"><b>${esc(p.email)}${p.email === S.who.identity ? ' (you)' : ''}</b><small>${esc(personWords(p))}</small></span>
            <span class="wa-go">Choose</span></button>`;
        const likely = st.people.filter(p => p.likely), rest = st.people.filter(p => !p.likely);
        return `<p class="lay-note wa-q">${esc(st.shown)}${st.name ? ` (${esc(st.name)} on WhatsApp)` : ''}</p>
          <p class="lay-note">Whose is it? Linked, the posters it sends become their drafts, and what it has sent already becomes theirs to publish at the parishes they keep.</p>
          ${likely.length ? `<h3 class="wa-sub">Likely</h3>${likely.map(row).join('')}` : ''}
          ${rest.length ? `<h3 class="wa-sub">${likely.length ? 'Everyone else' : 'People'}</h3>${rest.map(row).join('')}` : ''}
          ${st.people.length ? '' : '<p class="lay-note">Nobody is in People yet.</p>'}`;
      }
      case 'whoseask': return `<p class="lay-note wa-q">Link ${esc(st.shown)}${st.name ? ` (${esc(st.name)})` : ''} to <b>${esc(st.email)}</b>?</p>
        <p class="lay-note">Posters sent from it will be their drafts, for them to check and publish. What it has sent already becomes their drafts too, where they keep the parish. Nothing is sent to the phone.</p>
        ${acts(`<button class="abtn primary" type="button" data-wa-give${st.busy ? ' disabled' : ''}>Link it</button>`,
          '<button class="abtn" type="button" data-wa-back>Back</button>')}`;
      case 'clash': return `<p class="lay-note wa-q">${esc(st.shown)} is linked to <b>${esc(st.linkedTo)}</b>.</p>
        <p class="lay-note">Move it to <b>${esc(st.email)}</b>? Posters from it will be theirs from now on.</p>
        ${acts(`<button class="abtn primary" type="button" data-wa-give data-move${st.busy ? ' disabled' : ''}>Move it</button>`,
          '<button class="abtn" type="button" data-wa-back>Back</button>')}`;
      case 'given': {
        const n = st.drafts.length;
        return `<p class="lay-note wa-q">${I.check}<span>Done. ${esc(st.shown)} is linked to <b>${esc(st.email)}</b>.</span></p>
          <p class="lay-note">${n ? (n === 1 ? 'What it sent is their draft now, on their home page.' : `The ${n} events it sent are their drafts now, on their home page.`)
            : 'Posters it sends from now on will be their drafts.'}${st.left
            ? ` ${st.left === 1 ? 'One stays a suggestion' : `${st.left} stay suggestions`}, at a parish they don't keep.` : ''}</p>`;
      }
      default: return `<p class="lay-note">${esc(st.error || 'That could not be done. Try again.')}</p>`;
    }
  }
  function paintPhoneCard(st) {
    if (!phoneCard) return;
    phoneCard.st = st;
    if (phoneCard.el.isConnected) paint(phoneCard.el.querySelector('.sheet-scroll'), phoneCardBody(st));
  }
  const phoneCardOpen = () => !!(phoneCard && phoneCard.el.isConnected);

  /**
   * The card. `token`: the reply's link, which asks before it links. Else a
   * code to send, `phone` the one it is for when known ("+61412345678": the
   * suggestion's), the account's linked phones under it.
   */
  async function openPhoneCard({ token = null, phone = null, back = null } = {}) {
    closeMenu();
    if (phoneCard) clearTimeout(phoneCard.timer);
    const st = back ? { kind: 'signin', back } : { kind: 'looking' };
    const el = pushSheet(`<div class="lay-head"><h2>Link WhatsApp</h2><button class="gbtn" type="button" data-act="close" aria-label="Close">${I.x}</button></div>
      <div class="sheet-scroll">${phoneCardBody(st)}</div>`, 'mini wa-card');
    phoneCard = { el, st, timer: null };
    if (back) return;
    const json = (r) => r.json().then(b => ({ ok: r.ok, status: r.status, b }), () => ({ ok: false, status: r.status, b: {} }));
    if (token) {
      const r = await fetch('/api/admin/whatsapp/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) })
        .then(json).catch(() => null);
      if (!r || !r.ok) return paintPhoneCard({ kind: 'gone', error: (r && r.b.error) || 'That could not be read. Check the connection and try again.' });
      const b = r.b;
      if (b.status === 'linked') return paintPhoneCard({ kind: 'done', phone: b.phone, identity: b.identity, drafts: [] });
      return paintPhoneCard({ kind: b.may ? 'ask' : 'norole', token, ...b });
    }
    const [made, linked] = await Promise.all([
      fetch('/api/admin/whatsapp/code', { method: 'POST' }).then(json).catch(() => null),
      fetch('/api/admin/whatsapp', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (!made || !made.ok) return paintPhoneCard({ kind: 'gone', error: (made && made.b.error) || 'Could not make a code. Try again.' });
    const phones = (linked && linked.phones) || [];
    const code = { kind: 'code', ...made.b, phone, phones, until: Date.now() + CODE_MS };
    paintPhoneCard(code);
    watchPhoneLink(code, new Map(phones.map(p => [p.phone, p.linked_at])));
  }
  /** Until the code comes: the account's phones, every few seconds, for one new or linked again. */
  function watchPhoneLink(st, before) {
    const tick = async () => {
      if (!phoneCardOpen() || phoneCard.st !== st) return;
      const got = await fetch('/api/admin/whatsapp', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
      if (!phoneCardOpen() || phoneCard.st !== st) return;
      const fresh = got && (got.phones || []).find(p => before.get(p.phone) !== p.linked_at);
      if (fresh) {
        await refreshWhatsapp();
        paintPhoneCard({ kind: 'done', phone: fresh.shown, drafts: null });
        if (notes) readNotes().then(paintNotes);
        return;
      }
      if (Date.now() > st.until) return paintPhoneCard({ ...st, ranOut: true });
      phoneCard.timer = setTimeout(tick, 3000);
    };
    phoneCard.timer = setTimeout(tick, 3000);
  }
  /** The reply's link, said yes to. */
  async function claimPhone() {
    const st = phoneCard && phoneCard.st;
    if (!st || st.kind !== 'ask' || st.busy) return;
    paintPhoneCard({ ...st, busy: true });
    const r = await fetch('/api/admin/whatsapp/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: st.token, confirm: true }) })
      .then(x => x.json().then(b => ({ ok: x.ok, b }), () => ({ ok: false, b: {} }))).catch(() => null);
    if (!r || !r.ok) return paintPhoneCard({ kind: 'gone', error: (r && r.b.error) || 'That could not be done. Check the connection and try again.' });
    await refreshWhatsapp();
    paintPhoneCard({ kind: 'done', phone: r.b.phone, identity: r.b.identity, drafts: r.b.drafts || [] });
    if (notes) readNotes().then(paintNotes);
  }
  /**
   * ?wa=<token>, the link in the number's reply to a phone nobody linked:
   * the card, once the sign-in has answered. Signed out, it says why to
   * sign in, and the sign-in comes back here.
   */
  async function openPhoneLinkFromReply(signedIn, token, arrivedAt) {
    if (!token || !/^[0-9a-f]{32}$/.test(token)) return;
    const any = await signedIn.catch(() => null);
    if (!any) return openPhoneCard({ back: `/admin?back=${encodeURIComponent(arrivedAt)}` });
    return openPhoneCard({ token });
  }
  async function unlinkWhatsapp(phone) {
    const r = await fetch(`/api/admin/whatsapp/phones/${encodeURIComponent(phone)}`, { method: 'DELETE' }).catch(() => null);
    toast(r && r.ok ? 'Unlinked' : 'Could not unlink it. Try again.');
    const st = phoneCard && phoneCard.st;
    if (r && r.ok && phoneCardOpen() && st.kind === 'code') paintPhoneCard({ ...st, phones: st.phones.filter(p => p.phone !== phone) });
  }

  // ── A phone the owner knows (POST /api/admin/people/:email/phones) ──
  //
  // Until the number is a real one, its reply with the link reaches nobody,
  // so the owner says whose a phone is: "Whose phone?" on a suggestion it
  // sent. The people whose name or parish fits come first.

  /** "+61 411 329 469": a phone in full, as the owner would type it. */
  const phoneShown = (phone) => {
    const d = String(phone || '').replace(/[^\d]/g, '');
    const au = /^61(4\d{2})(\d{3})(\d{3})$/.exec(d);
    return au ? `+61 ${au[1]} ${au[2]} ${au[3]}` : d ? `+${d}` : '';
  };
  /** A person's line under their email: their note, what they keep, their phones. */
  function personWords(p) {
    const keeps = p.role === 'parish'
      ? (p.parishIds || []).map(id => (S.byId.get(id) || {}).name || id).join(', ')
      : p.role === 'owner' ? 'Owner' : 'Editor, every parish';
    const phones = (p.phones || []).map(x => x.shown);
    return [p.note, keeps, phones.length ? `WhatsApp ${phones.join(', ')}` : ''].filter(Boolean).join(' · ');
  }
  async function openWhoseCard(x) {
    closeMenu();
    if (phoneCard) clearTimeout(phoneCard.timer);
    const st = { kind: 'looking' };
    const el = pushSheet(`<div class="lay-head"><h2>Whose phone?</h2><button class="gbtn" type="button" data-act="close" aria-label="Close">${I.x}</button></div>
      <div class="sheet-scroll">${phoneCardBody(st)}</div>`, 'mini wa-card');
    phoneCard = { el, st, timer: null };
    const people = await fetch('/api/admin/people', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (!Array.isArray(people)) return paintPhoneCard({ kind: 'gone', error: 'Could not read People. Check the connection and try again.' });
    const words = String(x.name || '').toLowerCase().split(/[^\p{L}]+/u).filter(w => w.length >= 3);
    const named = (p) => words.some(w => `${p.email} ${p.note || ''}`.toLowerCase().includes(w));
    const keeps = (p) => p.role === 'parish' && (p.parishIds || []).includes(x.parish_id);
    const ranked = people.map(p => ({ ...p, likely: named(p) || keeps(p), first: named(p) ? 0 : 1 }))
      .sort((a, b) => (b.likely - a.likely) || (a.first - b.first) || a.email.localeCompare(b.email));
    paintPhoneCard({ kind: 'whose', phone: x.whatsapp.phone, shown: phoneShown(x.whatsapp.phone), name: x.name || null, people: ranked });
  }
  function chooseWhose(email) {
    const st = phoneCard && phoneCard.st;
    if (!st || st.kind !== 'whose') return;
    paintPhoneCard({ kind: 'whoseask', list: st, phone: st.phone, shown: st.shown, name: st.name, email });
  }
  async function givePhone(move) {
    const st = phoneCard && phoneCard.st;
    if (!st || (st.kind !== 'whoseask' && st.kind !== 'clash') || st.busy) return;
    paintPhoneCard({ ...st, busy: true });
    const r = await fetch(`/api/admin/people/${encodeURIComponent(st.email)}/phones`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: st.phone, move: !!move }) })
      .then(x => x.json().then(b => ({ ok: x.ok, status: x.status, b }), () => ({ ok: false, status: x.status, b: {} }))).catch(() => null);
    if (r && r.status === 409 && r.b.linkedTo) return paintPhoneCard({ ...st, kind: 'clash', busy: false, linkedTo: r.b.linkedTo });
    if (!r || !r.ok) return paintPhoneCard({ kind: 'gone', error: (r && r.b.error) || 'That could not be done. Check the connection and try again.' });
    paintPhoneCard({ kind: 'given', shown: r.b.shown, email: r.b.email, drafts: r.b.drafts || [], left: r.b.left || 0 });
    refreshWhatsapp();
    if (notes) readNotes().then(paintNotes);
  }
  function backToWhose() {
    const st = phoneCard && phoneCard.st;
    if (st && st.list) paintPhoneCard(st.list);
  }

  /** Unopened WhatsApp drafts at this parish. */
  /** Posters from WhatsApp at a parish that nobody has opened: its +'s count. */
  const whatsappAt = (pid) => S.who.whatsapp.drafts.filter(d => d.parish_id === pid && !d.seen);
  /** The red count on a parish card's +: posters waiting there, for whoever may add them. */
  function paintAddBadge(el) {
    const btn = el && el.querySelector('.floatbar [data-act="addevent"]');
    if (!btn) return;
    const pid = el.dataset.pid;
    const n = may('event.edit', pid) ? whatsappAt(pid).length : 0;
    let badge = btn.querySelector('.fab-badge');
    if (!n) { if (badge) badge.remove(); btn.setAttribute('aria-label', may('event.edit', pid) ? 'Add an event' : 'Suggest an event'); return; }
    if (!badge) { badge = document.createElement('span'); badge.className = 'fab-badge'; btn.appendChild(badge); }
    badge.textContent = n > 9 ? '9+' : String(n);
    btn.setAttribute('aria-label', `Add an event: ${n} ${n === 1 ? 'poster' : 'posters'} from WhatsApp to look at`);
  }
  /**
   * The sender's own posters: a line each at the top of the home page, until
   * each is published or discarded (Kevin, 1 Dec 2026), opened or not. The
   * red dot is one nobody has opened yet.
   */
  function paintWhatsappHome() {
    const box = $('#wa-drafts');
    if (!box) return;
    const mine = S.who.whatsapp.drafts.filter(d => d.mine);
    box.hidden = !mine.length;
    paint(box, mine.length ? `<h2 class="sec">From WhatsApp</h2>` + mine.slice(0, 5).map(waRowHTML).join('') : '');
  }
  /** A WhatsApp draft's line: the home page's, and the Link WhatsApp card's once it is linked. */
  function waRowHTML(d) {
    const p = S.byId.get(d.parish_id);
    const what = d.read_status === 'reading' ? 'Still being read' : d.title ? d.title : d.cards > 1 ? `${d.cards} events` : 'A poster to look at';
    return `<button class="wa-row" type="button" data-wa-draft="${d.id}" data-pid="${esc(d.parish_id)}">
        <span class="wa-dot${d.seen ? ' wa-seen' : ''}" aria-hidden="true"></span>
        <span class="wa-t"><b>${esc(what)}</b><small>${esc(p ? p.name : 'Choose its parish')} · a draft until it’s published</small></span>
        <span class="wa-go">Review</span></button>`;
  }
  /**
   * The drafts again, once the editor has closed: one published or
   * discarded leaves the home page's list.
   */
  async function refreshWhatsapp() {
    if (!S.who.signedIn) return;
    const ping = await fetch('/api/admin/ping', { cache: 'no-store' }).catch(() => null);
    const who = ping && ping.ok ? await ping.json().catch(() => null) : null;
    if (!who || !S.who.signedIn || !who.whatsapp || !Array.isArray(who.whatsapp.drafts)) return;
    S.who = { ...S.who, whatsapp: who.whatsapp };
    paintWhatsapp();
  }
  function paintWhatsapp() {
    paintWhatsappHome();
    for (const el of stack) if (el.classList.contains('parish')) paintAddBadge(el);
    if (phoneCardOpen() && phoneCard.st.kind === 'done') paintPhoneCard(phoneCard.st);
  }
  /**
   * Open a draft in the add-event editor: at its parish, or — one with none
   * yet, which the bundle does not hold — at any the person may edit, since
   * the draft's own parish wins once it loads.
   */
  function openDraft(id, pid) {
    const at = S.byId.has(pid) && may('event.edit', pid) ? pid
      : (S.parishes.find(p => p.id !== '_unassigned' && may('event.edit', p.id)) || {}).id;
    if (!at) return toast('That draft is at a parish you cannot edit.');
    // Opened: off the +'s count, and still the sender's to come back to.
    S.who.whatsapp = { ...S.who.whatsapp,
      drafts: S.who.whatsapp.drafts.map(d => (String(d.id) === String(id) ? { ...d, seen: true } : d)) };
    paintWhatsapp();
    return edit('addEvent', at, { draftId: Number(id) });
  }
  /** The +: one poster waiting opens it; several open the editor, which lists them. */
  function addEventAt(pid) {
    const waiting = whatsappAt(pid);
    if (waiting.length === 1) return openDraft(waiting[0].id, pid);
    return edit('addEvent', pid);
  }
  /**
   * ?draft=241, the WhatsApp reply's link: the draft, open in the editor,
   * once the sign-in has answered. Signed out, Sign in first and back here.
   */
  async function openLinkedDraft(signedIn, id, arrivedAt) {
    if (!id || !/^\d+$/.test(id)) return;
    await signedIn.catch(() => null);
    if (!S.who.signedIn) {
      // Once: a sign-in that comes back still signed out is not sent round again.
      let tried = null;
      try { tried = sessionStorage.getItem('agora-draft-sign-in'); sessionStorage.setItem('agora-draft-sign-in', id); } catch { /* storage refused */ }
      if (tried !== id) { location.href = `/admin?back=${encodeURIComponent(arrivedAt)}`; return; }
      return toast('Sign in to open the draft.');
    }
    try { sessionStorage.removeItem('agora-draft-sign-in'); } catch { /* storage refused */ }
    const r = await fetch(`/api/admin/drafts/${id}`, { cache: 'no-store' }).catch(() => null);
    const d = r && r.ok ? await r.json().catch(() => null) : null;
    if (!d) return toast(r && r.status === 404 ? 'That draft is gone: published or discarded already.' : 'That draft could not be opened.');
    return openDraft(d.id, d.parish_id);
  }

  // ── Menus ─────────────────────────────────────────────────────────────
  //
  // The account's and a card's ⋯: a little menu out of the button tapped,
  // as Apple's are, not a card up from the bottom. A tap anywhere else, a
  // scroll or Escape puts it away; a second tap on its button too.

  let menu = null;
  function closeMenu() {
    if (!menu) return;
    const el = menu;
    menu = null;
    el._btn.setAttribute('aria-expanded', 'false');
    el.classList.add('out');
    setTimeout(() => el.remove(), 140);
  }
  /** A menu of `rows` out of `btn`: under it, or above it where it sits low (a card's toolbar). */
  function openMenu(btn, rows) {
    closeMenu();
    const el = document.createElement('div');
    el.className = 'popmenu';
    el.setAttribute('role', 'menu');
    el.innerHTML = rows;
    document.body.appendChild(el);
    const r = btn.getBoundingClientRect();
    const up = r.top > window.innerHeight / 2;
    // Its right edge on the button's, kept on the screen.
    const right = Math.max(10, Math.min(window.innerWidth - r.right, window.innerWidth - el.offsetWidth - 10));
    el.style.right = `${right}px`;
    if (up) el.style.bottom = `${window.innerHeight - r.top + 8}px`;
    else el.style.top = `${r.bottom + 8}px`;
    // It grows out of the button: its origin at the button's middle.
    const fromRight = window.innerWidth - right - (r.left + r.width / 2);
    el.style.transformOrigin = `${Math.round(el.offsetWidth - Math.max(0, fromRight))}px ${up ? '100%' : '0'}`;
    el._btn = btn;
    btn.setAttribute('aria-expanded', 'true');
    menu = el;
  }
  // Any scroll, the page's or a card's.
  document.addEventListener('scroll', closeMenu, { capture: true, passive: true });
  window.addEventListener('resize', closeMenu);

  // ── Contributing, and where things came from ───────────────────────────
  //
  // Wherever somebody could add something, a dotted "Add +". It opens the
  // app's suggest dialog (public/shared/suggest-dialog.js) with the topic
  // already chosen, and the suggestion goes to whoever keeps the parish, the
  // way the app's "Suggest edits" does. Nothing on the page changes.

  const SUGGEST = { service: 'A service time not listed', event: 'An event', details: "The parish's details — address, phone, website" };
  const addBox = (about, label) =>
    `<button class="add-box" type="button" data-suggest="${esc(about)}" aria-label="${esc(label)}">Add${I.plusSm}</button>`;

  // A rule as the suggest page lists it, so the dialog's choice is the one
  // selected there: "Sunday 9:30am · Divine Liturgy".
  const clock = (t) => {
    const [h, m] = String(t || '').split(':').map(Number);
    if (!Number.isFinite(h)) return t || '';
    return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
  };
  const serviceLine = (r) => `${WD_LONG[r.day_of_week]} ${clock(r.start_time)} · ${r.title}`;
  if (window.AgoraSuggest) {
    window.AgoraSuggest.servicesFor = (pid) => [...new Set(rulesOf(pid)
      .filter(r => !(r.effective_to && r.effective_to < todayKey()))
      .sort((a, b) => a.day_of_week - b.day_of_week || String(a.start_time).localeCompare(b.start_time))
      .map(serviceLine))];
  }
  // "Suggest an edit" is for whoever cannot make the edit themselves, as the
  // app's "Suggest edits" is (app.js contributeButtonHTML).
  const suggestsHere = (pid) => !may('schedule.edit', pid);
  const suggestEditHTML = (pid) => (suggestsHere(pid) ? '<button class="wide-btn" type="button" data-suggest="">Suggest an edit</button>' : '');
  function suggest(pid, about = '', event = null) {
    const p = S.byId.get(pid);
    if (!p || !window.AgoraSuggest) return;
    window.AgoraSuggest.open({ parishId: pid, parishName: p.full_name || p.name, services: window.AgoraSuggest.servicesFor(pid), about, event });
  }
  /** An event as a suggestion names it: "Divine Liturgy, Sunday 27 December, 9:30am" (suggestion-read.mjs eventOnFile). */
  function eventLine(e) {
    const l = local(e);
    return `${e.title}, ${fullDate(l.date)}, ${clock(l.hm)}`;
  }

  // The foot of the page's "Become an editor" (index.html): the same form,
  // asking which parish first, from the one list (parish-picker.js), with
  // "Add me as a permanent editor" ticked (Kevin, 27 Oct 2026), and since
  // 14 Dec 2026 with Sign up chosen: only a name and the role at the parish.
  // The only parish in view is chosen already. Its link, /join, opens it
  // too, and /smg/join with Ryde chosen (`parishId`), over Ryde's card;
  // /greek/join lists the Greek parishes first (`juris`).
  async function becomeEditor({ parishId = null, juris = null } = {}) {
    const ps = pickable();
    if (!ps.length || !window.AgoraSuggest) return;
    try { await loadPicker(); } catch (err) { console.error(err); toast('Could not open the form. Check the connection and try again.'); return; }
    // The one parish in view is the one meant; else the list, nearest first.
    const seen = S.inView ? ps.filter(p => S.inView.has(p.id)) : [];
    const one = jList(juris);
    window.AgoraSuggest.open({ title: 'Become an editor', parishes: ps, origin: pickOrigin(), first: one.length === 1 ? one[0] : pickFirst(),
      parishId: parishId || (seen.length === 1 ? seen[0].id : null), about: window.AgoraSuggest.SIGN_UP, editor: true });
  }
  /** A join link (/join, /smg/join): the form, over the parish's card it opened, or over the page. */
  function joinFrom(route, opening) {
    return Promise.resolve(opening).catch(() => {}).then(() => becomeEditor({ parishId: route.parish, juris: route.juris }));
  }
  // The directories the parishes were read from (docs/parish-ingestion.md),
  // each by its jurisdiction, for the Disclaimer.
  const DIRECTORIES = [
    ['Greek Orthodox Archdiocese of Australia', 'https://greekorthodox.org.au/churches/'],
    ['Antiochian Orthodox Archdiocese of Australia, New Zealand & the Philippines', 'https://www.antiochian.org.au/'],
    ['Serbian Orthodox Metropolitanate of Australia & New Zealand', 'https://soc.org.au/web-links/parishes-of-the-metropolitanate-of-australia-and-new-zealand/'],
    ['Russian Orthodox Church Outside Russia, Diocese of Australia & New Zealand', 'https://rocor.org.au/2-directories/directory/',
      'Hard to reach at the moment. Addresses also from orthodox-world.org.'],
    ['Romanian Orthodox Diocese of Australia & New Zealand', 'https://roeanz.com.au/harta-parohiilor'],
    ['Macedonian Orthodox Diocese of Australia & New Zealand', 'https://www.mocdanz.org.au/'],
    ['Macedonian Orthodox Diocese of Australia–Sydney', 'https://www.macedonianorthodoxdiocese.org.au/'],
  ];
  /** The foot's Disclaimer, a card of its own (Kevin's words, 27 Oct 2026). */
  function openDisclaimer() {
    const site = (u) => new URL(u).host.replace(/^www\./, '');
    pushSheet(`<div class="lay-head"><h2>Disclaimer</h2><button class="gbtn" type="button" data-act="close" aria-label="Close">${I.x}</button></div>
      <div class="sheet-scroll">
        <p class="lay-note">Best efforts have been made to aggregate canonical Eastern Orthodox parishes, groups, and associations in Oceania. I read from archdiocesan and jurisdictional directories. Call the parish if you’re unsure of times!</p>
        <p class="lay-note">orthodoxy.au is run by volunteers and does not speak for any jurisdiction.</p>
        <ul class="disc-list">${DIRECTORIES.map(([name, url, note]) => `<li>${esc(name)}
          <a href="${esc(url)}" target="_blank" rel="noopener">${esc(site(url))}</a>${note ? `<small>${esc(note)}</small>` : ''}</li>`).join('')}</ul>
      </div>`, 'mini');
  }

  /** "Updated 3 months ago · Antiochian Archdiocese ↗", as the app has it. */
  const timesSource = (pid) => window.AgoraSourceLine.timetableSourceHTML(rulesOf(pid).filter(liveRule), { cls: 'src-line' });
  const detailsSource = (p) => window.AgoraSourceLine.detailsSourceHTML(p, { cls: 'src-line' });

  // ── The parish card ───────────────────────────────────────────────────

  // The Calendar: this parish's days, from today or from a date picked, a
  // fortnight at a time. The date is in the card's link.
  const CU_DAYS = 14;
  function comingUpHTML(pid, from, days, focus = null) {
    const p = S.byId.get(pid);
    const start = from || todayKey();
    const now = Date.now();
    const list = feedRange(start, days).filter(e => (visible(e) || tombOf(e)) && eventParishIds(e).includes(pid) && endMs(e) > now);
    const body = daysHTML(list, { start, days, ...ONE_DAY(days), row: { here: pid, focus }, linkFor: (k) => pathOf(segsFor({ parish: p, focus, from: k })) });
    return `${body || '<div class="tt-none sm">Nothing on file for these days.</div>'}
      ${MORE(days)}`;
  }
  // Month's one day (Kevin, 14 Nov 2026): its header said even with nothing
  // on it, and no foot, since nothing comes after it.
  const ONE_DAY = (days) => (days === 1 ? { empty: true, none: 'Nothing on file this day.' } : {});
  /**
   * A card's Calendar menu (Kevin, 14 Nov 2026): List, Month and, under a
   * line, Filters and Subscribe to calendar, out of one button beside the
   * month's name, which shows the view it is in, three lines or a month, and
   * how many Filters ask. It is the Filters' button too: their pop-out comes
   * out of it.
   */
  const calMenuHTML = (n, month) => `<button class="fpill fbtn ficon" type="button" data-cal-menu data-card-filters aria-haspopup="menu" aria-expanded="false" aria-label="${month ? 'Month' : 'List'}, and Filters${n ? `, ${n} on` : ''}" title="List, Month and Filters">${month ? I.month : I.lines}${n ? `<span class="fcount-card">${n}</span>` : ''}</button>`;
  /** Is a card's Calendar in Month: on a phone, as picked; wide, while the big month is beside it. */
  const inMonth = (el) => (WIDE.matches ? !!el._month : S.calView === 'month');
  /** What sits beside a card's Calendar title, the month's name: its menu. */
  const calActsHTML = (el) => calMenuHTML(cardFilterCount(el), inMonth(el));
  /** List, Month, Filters, and the card's calendar to subscribe to, out of a card's menu button. */
  function openCalMenu(btn, el) {
    const month = inMonth(el), n = cardFilterCount(el);
    const row = (v, icon, words, on) => `<button class="pm-row" role="menuitemradio" aria-checked="${on}" type="button" data-cal-view="${v}">${icon}<span class="pm-t"><b>${words}</b></span>${on ? I.tick : ''}</button>`;
    openMenu(btn, `${row('list', I.lines, 'List', !month)}${row('month', I.month, 'Month', month)}
        <div class="pm-sep" role="separator"></div>
        <button class="pm-row" role="menuitem" type="button" data-cal-filters>${I.sliders}<span class="pm-t"><b>Filters</b>${n ? `<small>${n} on</small>` : ''}</span></button>
        ${subscribable(el) ? `<button class="pm-row" role="menuitem" type="button" data-cal-subscribe>${I.calAdd}<span class="pm-t"><b>Subscribe to calendar</b></span></button>` : ''}`);
  }
  // The foot of a Calendar, which brings the next fortnight as it scrolls into
  // view: three quiet dots, not words, since it is usually done before it is seen.
  const MORE = (days) => days > 1 && days < 365 ? '<div class="more-days" data-more-days role="status" aria-label="Loading more days"><i></i><i></i><i></i></div>' : '';
  /** A card's Calendar grows as its foot comes into view (moreIO). */
  function watchMore(el) {
    const m = el.querySelector('[data-more-days]');
    if (m) moreIO.observe(m);
  }
  /** Has the bundle every day to `end` already? */
  const holds = (end) => !!S.loadedTo && end <= S.loadedTo;
  /**
   * While the bundle is asked for days it lacks (a date far ahead), what is
   * on screen stays and only fades a little, after a moment, so a quick
   * answer shows no change at all (next.css .cu.waiting).
   */
  async function loadQuietly(box, end) {
    if (holds(end)) return;
    box.classList.add('waiting');
    try { await ensureLoaded(end); } catch (err) { console.warn(err); } finally { box.classList.remove('waiting'); }
  }
  async function refreshComingUp(el, { keep = true } = {}) {
    const box = el.querySelector('.cu');
    if (!box) return;
    await loadQuietly(box, addDays(el._from || todayKey(), el._days));
    const m = box.querySelector('[data-more-days]');
    if (m) moreIO.unobserve(m);
    // Read in the list (its week bar held at the top), the same day is in view after.
    const wk = keep && el.querySelector('.cu-band > .wk'), bar = el.querySelector('.glassbar');
    const stay = wk && bar && wk.getBoundingClientRect().top <= bar.getBoundingClientRect().bottom + 1 ? dayInView(el) : null;
    // The days still wanted stay as they are, rows, logos and posters (paint).
    paint(box, el._coll ? collFeedHTML(collOn(el), el._days, el._from) : comingUpHTML(el.dataset.pid, el._from, el._days, el._focus));
    if (stay) toDay(el, stay, { smooth: false });
    const acts = el.querySelector('.cal-acts');
    if (acts) paint(acts, calActsHTML(el));
    watchMore(el);
    weekAfterList(el);
    if (el._month && window.NextMonth) window.NextMonth.paint(el);
  }
  /**
   * The next fortnight under the days a card's Calendar shows, added below
   * them: nothing on screen is drawn again, its pictures included, and its
   * month stays as it is (Kevin, 7 Nov 2026: the whole Calendar flashed as
   * it grew).
   */
  async function growComingUp(el, want = 0) {
    if (monthView(el)) return;
    const box = el.querySelector('.cu');
    const foot = box && box.querySelector('[data-more-days]');
    if (!foot) return;
    const start = el._from || todayKey(), had = el._days;
    const days = Math.min(365, Math.max(had + CU_DAYS, want));
    try { await ensureLoaded(addDays(start, days)); } catch (err) { console.warn(err); return; }
    if (!foot.isConnected || el._days !== had) return;
    el._days = days;
    const from = addDays(start, had), more = days - had;
    // The rows the card's list draws (collFeedHTML, comingUpHTML), on the new days only.
    const list = cardList(el, from, more), c = el._coll && collOn(el);
    const html = c
      ? daysHTML(list, { start: from, days: more, linkFor: c.segs ? (k) => pathOf(collSegs(c, k)) : null, row: { lang: (c.f || {}).lang || null }, byVenue: true })
      : daysHTML(list, { start: from, days: more, row: { here: el.dataset.pid, focus: el._focus }, linkFor: (k) => pathOf(segsFor({ parish: S.byId.get(el.dataset.pid), focus: el._focus, from: k })) });
    if (html) {
      const none = box.querySelector(':scope > .tt-none');
      if (none) none.remove();
      foot.insertAdjacentHTML('beforebegin', html);
    }
    moreIO.unobserve(foot);
    if (days >= 365) foot.remove();
    // Watched afresh: a foot still in reach asks again for the fortnight after.
    else moreIO.observe(foot);
  }
  /** The card's days from a date, or from today again. The card's link says which. */
  function setCardDate(el, k) {
    el._from = k && k > todayKey() ? k : null;
    el._days = monthView(el) ? 1 : CU_DAYS;
    const c = el._coll;
    // A collection with no link of its own (In view) has no date to put in one.
    if (c && !c.segs) return refreshComingUp(el, { keep: false });
    el._segs = c ? collSegs(c, el._from) : segsFor({ parish: S.byId.get(el.dataset.pid), focus: el._focus, from: el._from });
    const link = el.querySelector('.sheet-link');
    if (link) { link.innerHTML = linkChip(el._segs); fitLinks(link); }
    syncURL();
    return refreshComingUp(el, { keep: false });
  }

  // ── Month: a card's Calendar as a grid (next/month.js) ────────────────
  //
  // Loaded the first time somebody taps Month, as editing.js is for an
  // editor: a visitor who never does downloads none of it. The grid asks this
  // page for its days through the same lists the Calendar draws.

  /** A collection less the parishes its Month has switched off. */
  function collOn(el) {
    const c = el._shown || el._coll;
    return el._off && el._off.size ? { ...c, ids: c.ids.filter(id => !el._off.has(id)) } : c;
  }
  /** What a card's Calendar holds on these days: the rows its list draws. */
  function cardList(el, start, days) {
    const now = Date.now();
    if (el._coll) return feedRange(start, days).filter(e => endMs(e) > now).filter(inCollection(collOn(el)));
    const pid = el.dataset.pid;
    return feedRange(start, days).filter(e => (visible(e) || tombOf(e)) && eventParishIds(e).includes(pid) && endMs(e) > now);
  }
  /** A stylesheet that comes with a script loaded when it is wanted. */
  const loadCss = (href) => new Promise((resolve, reject) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    l.onload = resolve;
    l.onerror = () => { l.remove(); reject(new Error(`Could not load ${href}`)); };
    document.head.appendChild(l);
  });
  let monthReady = null;
  function loadMonth() {
    if (!monthReady) {
      monthReady = Promise.all([loadCss('/next/month.css'), loadScript('/next/month.js')]).then(() => {
        window.NextMonth.init({
          list: cardList,
          parishes: (el) => cardParishes(el),
          ensure: ensureLoaded,
          holds,
          notices: noticesOn,
          isNotice,
          current: (el) => el._wkCur || el._from || todayKey(),
          // Swiped to another month: its name, and in Month, ‹ back to this one.
          title: (el, k) => { setWeekTitle(el, k); if (monthView(el)) syncToday(el); },
          redot: weekAfterList,
          local,
          colour: venueColor,
          dots: dotsHTML,
          tomb: tombOf,
          today: todayKey,
          addDays,
          weekday: weekdayOf,
          timeHTML,
          avatar,
          paint,
          pick: pickMonthDay,
          picked: (el) => (monthView(el) ? el._from || todayKey() : null),
          refresh: refreshComingUp,
          setMonth,
          rows: { swipe: swipePages, wheel: wheelPages, to: slideTo, at: pageAt },
          weekdays: WD_HEAD,
          stack: () => stack,
          wide: () => WIDE.matches,
          viewport: () => $('#viewport'),
          raise: raiseMonth,
        });
        return window.NextMonth;
      });
      monthReady.catch(() => { monthReady = null; });
    }
    return monthReady;
  }
  /** Month on or off on a card. Off, its parishes all come back. */
  async function setMonth(el, on) {
    el._month = !!on;
    const off = !on && el._off && el._off.size;
    if (!on) { el._off = null; el._notices = null; }
    const acts = el.querySelector('.cal-acts');
    if (acts) paint(acts, calActsHTML(el));
    if (on) {
      try { await loadMonth(); } catch (err) {
        console.warn(err);
        el._month = false;
        if (acts) paint(acts, calActsHTML(el));
        toast('Month could not load. Check your connection and try again.');
        return;
      }
      if (!el.isConnected || !el._month) return;
      window.NextMonth.paint(el);
    } else if (window.NextMonth) {
      window.NextMonth.follow();
      if (map) map.resize();
      // The week again: its dots as Notices was, its name the day's.
      if (off) await refreshComingUp(el);
      else weekAfterList(el);
    }
  }
  /** Month's grid wherever it belongs now: in its card, or beside it in the map's place. */
  function monthFollow() { if (window.NextMonth) window.NextMonth.follow(); }
  /** Month, on a phone: the view picked, wherever a card has a Calendar. */
  const oneDay = () => S.calView === 'month' && !WIDE.matches;
  /** Is a card's Calendar the phone's Month: its month open for good, and only the day picked under it. */
  function monthView(el) { return oneDay() && !!(el && el.querySelector('.cu-band > .wk')); }
  /**
   * A card's Calendar as its view has it. Month: the month open in the week
   * bar for good, its name only a name, and under it the one day. List: the
   * week again, and the list going on from that day.
   */
  function viewWeek(el) {
    const wk = el.querySelector('.cu-band > .wk');
    if (!wk) return;
    const big = monthView(el), was = wk.classList.contains('mview');
    wk.classList.toggle('mview', big);
    if (big && !el._month) setMonth(el, true);
    if (big === was) return;
    el._days = big ? 1 : CU_DAYS;
    if (!big && el._month) setMonth(el, false);
    refreshComingUp(el, { keep: false });
  }
  /**
   * List or Month, from a card's menu. On a phone, kept on it, and every open
   * card's Calendar in it. Wide, the big month beside the card, or the map
   * back, as its month's name has them.
   */
  function setCalView(v, el) {
    const month = v === 'month';
    if (WIDE.matches) { if (el && !!el._month !== month) setMonth(el, month); return; }
    S.calView = month ? 'month' : 'list';
    lsSet(VIEW_KEY, month ? 'month' : null);
    for (const c of stack) {
      viewWeek(c);
      const acts = c.querySelector('.cal-acts');
      if (acts) paint(acts, calActsHTML(c));
    }
    monthFollow();
  }
  /** In Month, ‹ shows while the day picked, or the month in view, is not today's. */
  function syncToday(el) {
    const btn = el.querySelector('.cu-band > .wk [data-wk-today]');
    if (!btn) return;
    const t = todayKey(), m = window.NextMonth && window.NextMonth.shown(el);
    btn.hidden = (el._from || t) === t && (!m || m === t.slice(0, 7));
  }
  /**
   * A day picked on a card's month: the card's list goes to it, and the cards
   * opened over it from the big month make way. The month in the week bar
   * closes back to the week (Kevin, 7 Nov 2026); the big one beside the card
   * stays. In Month, the month stays too, and the day's rows are under it.
   */
  async function pickMonthDay(el, k) {
    let n = 0;
    while (stack.length && stack[stack.length - 1] !== el) { dropSheet(); n++; }
    if (n) goBack(n);
    if (monthView(el)) return pickInMonth(el, k);
    if (el._month && !WIDE.matches) await setMonth(el, false);
    return goToDay(el, k);
  }
  /** A day picked in Month: filled in the month, its rows under it, and in the card's link, as a dated link's. */
  async function pickInMonth(el, k) {
    el._wkPin = null;
    await setCardDate(el, k);
    syncToday(el);
  }
  /**
   * Wide, the page's map box holds the big month: over the dimmed page, as
   * the map is beside a card of parishes (mapToCard), clear of the card.
   */
  let monthScroll = null;
  function raiseMonth(on) {
    const body = document.body;
    if (on) {
      if (!body.classList.contains('map-beside') && monthScroll == null) { monthScroll = window.scrollY; window.scrollTo({ top: 0 }); }
      body.classList.add('month-beside');
      besideRoom();
    } else {
      body.classList.remove('month-beside');
      if (monthScroll != null && !body.classList.contains('map-beside')) window.scrollTo({ top: monthScroll });
      monthScroll = null;
    }
  }

  // ── The week bar ──────────────────────────────────────────────────────
  //
  // A card's Calendar, its head held there as its list scrolls under it, as
  // Fantastical's week drawer is (Kevin, 7 Nov 2026): the month's name as
  // its title, Filters beside it, then the week's days Sunday first, swiped
  // a week at a time and following the list. The day the list is on is
  // ringed and bold, the ring sliding from day to day as the list scrolls
  // (Kevin, 24 Dec 2026; till then it stayed on today), and today is red. A day tapped takes
  // the list to it, as Tomorrow does in a Today box. The month's name opens the whole
  // month (next/month.js), and closes it; a day tapped in it closes it too.
  // It is in the card's own scroll, not a box of its own: scrolled back up
  // past the Calendar, the rest of the card is there, and ↑ takes you to it.

  const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  // Up and down: it opens and closes (the iOS picker's chevrons).
  const CHEV = '<svg class="wk-chev" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 9.5 12 5l4.5 4.5M7.5 14.5 12 19l4.5-4.5"/></svg>';
  const sundayOf = (k) => addDays(k, -weekdayOf(k));
  // Over a Calendar's days, its week's and its month's, as Kevin writes them (25 Dec 2026).
  const WD_HEAD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thur', 'Fri', 'Sat'];
  /** "November", or "January 2027" out of this year, the year in a lighter weight (Kevin, 25 Dec 2026). */
  const monthHTML = (k) => `${MONTH_LONG[+k.slice(5, 7) - 1]}${k.slice(0, 4) === todayKey().slice(0, 4) ? '' : ` <span class="yr">${k.slice(0, 4)}</span>`}`;
  /** A day changed or cancelled, or a one-off: what the rhythm does not already say. */
  const isNotice = (e) => !e.schedule_id || e.mutation_type === 'adapted' || !!tombOf(e);
  /** The card's parishes, all those its map shows. */
  const cardParishes = (el) => (el._coll ? (el._shown || el._coll).ids.map(id => S.byId.get(id)).filter(Boolean) : [S.byId.get(el.dataset.pid)].filter(Boolean));
  /** A card of more than four parishes marks only its notices, unless told otherwise (Month's Notices). */
  const noticesOn = (el) => (el._notices != null ? el._notices : cardParishes(el).length > 4);

  /** What a day's dots are: up to four, in the colour of each one's kind, and + for a fifth. */
  const kindColour = (e) => window.AgoraEventTypes.kindColors(e.event_type || 'other', dark()).fg;
  const dotsHTML = (es) => es.slice(0, 4).map(e => `<i class="${tombOf(e) ? 'tomb' : ''}" style="--c:${kindColour(e)}"></i>`).join('') + (es.length > 4 ? '<b>+</b>' : '');

  /** A card's Calendar head: the month's name (it opens the month), Today when the list is elsewhere, its Filters (`acts`), and its weeks. */
  function weekBarHTML(from, acts, kept = false) {
    const t = todayKey(), last = addDays(t, 365);
    // An island (paint): its dots, its swiped week, the month open in it and
    // its listeners are this page's own doing, in no markup. A card drawn
    // again keeps the bar it has (`kept`: only its place is said), until the
    // day turns and its year of weeks starts a day on.
    const keep = `data-keep="wk:${t}"`;
    if (kept) return `<div class="wk" ${keep}></div>`;
    const weeks = [];
    for (let w = sundayOf(t); w <= last; w = addDays(w, 7)) {
      const days = [];
      for (let i = 0; i < 7; i++) {
        const k = addDays(w, i), off = k < t || k > last;
        days.push(`<button class="wk-d${k === t ? ' today' : ''}" type="button" data-wk-day="${k}"${off ? ' disabled' : ''} aria-label="${esc(dayLabel(k, true))}"><b>${+k.slice(8)}</b><span class="wk-dots"></span></button>`);
      }
      weeks.push(`<div class="wk-week" data-week="${w}"><div class="wk-days">${days.join('')}</div></div>`);
    }
    // Month, on a phone: no chevron from the first paint (viewWeek).
    return `<div class="wk${oneDay() ? ' mview' : ''}" ${keep}>
        <div class="wk-head">
          <h2 class="wk-title"><button class="wk-month" type="button" data-wk-month aria-expanded="false" title="The whole month"><span>${monthHTML(from || t)}</span>${CHEV}</button></h2>
          <div class="wk-acts">
            <button class="fpill ficon wk-today" type="button" data-wk-today hidden aria-label="Today" title="Today">${I.toStart}</button>
            <div class="cal-acts">${acts}</div>
          </div>
        </div>
        <div class="wk-names" aria-hidden="true">${WD_HEAD.map((x, i) => `<span${i === 0 ? ' class="sun"' : ''}>${x}</span>`).join('')}</div>
        <div class="wk-strip">${weeks.join('')}<i class="wk-ring" hidden></i></div>
      </div>`;
  }
  /**
   * What is held under a card's bar, measured now: the bar, then the week bar
   * (next.css --bar-h, --wk-h), for the day headers held under them. A parish
   * card's scroller is padded down past its bar, and a sticky top counts from
   * inside that padding (--wk-top). In pixels from the top of the card's list.
   */
  function holdWeek(el) {
    const bar = el.querySelector('.glassbar'), sc = el.querySelector('.sheet-scroll'), wk = el.querySelector('.cu-band > .wk');
    let h = 72;
    if (bar && sc) {
      h = bar.getBoundingClientRect().bottom - sc.getBoundingClientRect().top;
      el.style.setProperty('--bar-h', `${h}px`);
      el.style.setProperty('--wk-top', `${h - (parseFloat(getComputedStyle(sc).paddingTop) || 0)}px`);
    }
    const w = wk ? wk.offsetHeight : 0;
    if (wk) el.style.setProperty('--wk-h', `${w}px`);
    return { bar: h, wk: w };
  }
  // ── A row of pages, a swipe apart: the week bar's weeks, the month's months ──
  //
  // The browser's own landing (scroll snapping) is slow and says nothing till
  // it is over, so a finger's swipe is followed here: the page it goes to is
  // known as the finger lifts, and what follows from it can start then
  // (Kevin, 25 Dec 2026). The row is always scrolled to a page: a drag, and the
  // way in to the next, are only drawn (`translate`), the way in off the main
  // thread, so the list moving under it does not make it stutter; and no
  // scroll is under way to be caught halfway, which Chrome lands past its
  // place. A trackpad still scrolls the row, and snaps it: what is drawn away
  // from its place is what a page holds, never the page, or the browser would
  // snap to it there.

  const LAND_MS = 200;
  const pagesOf = (row) => row.querySelectorAll(':scope > div');
  const pageAt = (row) => Math.round(row.scrollLeft / Math.max(1, row.clientWidth));
  /** What is drawn of a row at page `i`: what it holds, and the pages beside it, and the week bar's ring. */
  const aboutPage = (row, i) => [...[...pagesOf(row)].slice(Math.max(0, i - 1), i + 2).map(p => p.firstElementChild), ...row.querySelectorAll(':scope > .wk-ring')];
  /** How far right of its place a row is drawn just now, in pixels. */
  const drawnOff = (row) => parseFloat(getComputedStyle(row.children[pageAt(row)].firstElementChild).translate) || 0;
  const stopSlide = (row) => { if (row._slide) { row._slide.anims.forEach(a => a.cancel()); row._slide = null; } };
  /** A row to its page `i`: slid in from where it is drawn now, a page's width at most. */
  function slideTo(row, i, smooth = true) {
    const page = row.children[i], left = page.offsetLeft, w = row.clientWidth;
    if (row._slide && row._slide.page === page) return;
    const off = Math.max(-w, Math.min(w, left - row.scrollLeft + drawnOff(row)));
    stopSlide(row);
    if (Math.abs(row.scrollLeft - left) > 1) row.scrollLeft = left;
    if (!smooth || Math.abs(off) < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const slide = row._slide = {
      page,
      anims: aboutPage(row, i).map(x => x.animate({ translate: [`${off}px`, '0px'] }, { duration: LAND_MS, easing: 'cubic-bezier(.2, .7, .3, 1)' })),
    };
    slide.anims[0].onfinish = () => { if (row._slide === slide) row._slide = null; };
  }
  /**
   * A row swiped a page at a time by a finger. `land(page, moved)` as it lifts:
   * the page it is going to, and whether that is another one. Up and down is
   * the card's own (next.css touch-action), and while a finger is on the row
   * (`_held`) nothing else moves it.
   */
  function swipePages(row, land) {
    let g = null;
    const lift = (e) => {
      const was = g;
      g = null;
      if (e.touches.length) return;
      row._held = false;
      const page = pageAt(row);
      let to = page;
      if (was && was.live) {
        // Flicked (by its last tenth of a second), or drawn more than halfway; flicked back, it stays.
        const end = was.trail[was.trail.length - 1].x, dx = end - was.trail[0].x;
        const a = was.trail.filter(p => e.timeStamp - p.t >= 100).pop() || was.trail[0];
        const v = (end - a.x) / Math.max(1, e.timeStamp - a.t);
        const on = Math.abs(v) > 0.12 ? Math.sign(v) === Math.sign(dx) && Math.abs(dx) > 12 : Math.abs(dx) > row.clientWidth / 2;
        if (on) to = Math.max(0, Math.min(was.last, page - Math.sign(dx)));
        slideTo(row, to);
        row.classList.remove('dragged');
        aboutPage(row, page).forEach(x => { x.style.translate = ''; });
      }
      land(row.children[to], to !== page);
    };
    row.addEventListener('touchstart', (e) => {
      row._held = true;
      const p = e.touches[0];
      if (e.touches.length === 1) g = { y: p.clientY, live: false, trail: [{ t: e.timeStamp, x: p.clientX }] };
    }, { passive: true });
    row.addEventListener('touchmove', (e) => {
      if (!g) return;
      const p = e.touches[0];
      if (!g.live) {
        const dx = p.clientX - g.trail[0].x, dy = Math.abs(p.clientY - g.y);
        if (Math.abs(dx) < 4 && dy < 4) return;
        if (Math.abs(dx) <= dy) { g = null; return; }
        // From where a row still landing is drawn, less what the finger went before it was a drag.
        g = { ...g, live: true, off: drawnOff(row) - Math.max(-15, Math.min(15, dx)), last: pagesOf(row).length - 1 };
        stopSlide(row);
        row.classList.add('dragged');
      }
      if (e.cancelable) e.preventDefault();
      // Not the list moved by hand: the day it is held on stays held (pushSheet's loose).
      e.stopPropagation();
      g.trail.push({ t: e.timeStamp, x: p.clientX });
      const page = pageAt(row), w = row.clientWidth;
      let off = g.off + p.clientX - g.trail[0].x;
      // Past either end it gives a little.
      if (off > 0 ? page === 0 : page === g.last) off /= 3;
      off = Math.max(-w, Math.min(w, off));
      aboutPage(row, page).forEach(x => { x.style.translate = `${off}px`; });
    }, { passive: false });
    row.addEventListener('touchend', lift);
    row.addEventListener('touchcancel', lift);
  }
  /** The same by a trackpad, which the browser scrolls and snaps: nothing says it has let go, so `land(page)` once it settles. */
  function wheelPages(row, land) {
    let byHand = false, settle = 0;
    const settled = (ms) => {
      clearTimeout(settle);
      settle = setTimeout(() => { byHand = row._held = false; land(row.children[pageAt(row)]); }, ms);
    };
    // A wheel's scroll may be a moment in coming.
    row.addEventListener('wheel', (e) => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { byHand = row._held = true; settled(400); } }, { passive: true });
    row.addEventListener('scroll', () => { if (byHand) settled(150); }, { passive: true });
  }
  /** Has the card today's week bar already: one a card drawn again keeps (weekBarHTML)? */
  const weekKept = (el) => !!el.querySelector(`.cu-band > .wk[data-keep="wk:${todayKey()}"]`);
  /**
   * A card's week bar wired up: its dots as its weeks come into view, its
   * size for what sticks under it. The bar the card had, kept as the card was
   * drawn again, is wired already: its dots again (the list under it
   * changed), its Filters' count, and the day it is on.
   */
  function initWeek(el) {
    const wk = el.querySelector('.cu-band > .wk');
    if (!wk) return;
    if (el._wk === wk) {
      const acts = wk.querySelector('.cal-acts');
      if (acts) paint(acts, calActsHTML(el));
      el._wkCur = null;
      weekAfterList(el);
      viewWeek(el);
      return;
    }
    el._wk = wk;
    if (el._wkIO) el._wkIO.disconnect();
    if (el._wkRO) el._wkRO.disconnect();
    const strip = wk.querySelector('.wk-strip');
    el._wkIO = new IntersectionObserver((ents) => {
      for (const en of ents) if (en.isIntersecting) fillWeek(el, en.target);
    }, { root: strip, rootMargin: '0px 100%' });
    strip.querySelectorAll('.wk-week').forEach(w => el._wkIO.observe(w));
    // What is held under the card's bar, kept as it changes (holdWeek).
    const bar = el.querySelector('.glassbar');
    el._wkRO = new ResizeObserver(() => holdWeek(el));
    el._wkRO.observe(wk);
    if (bar) el._wkRO.observe(bar);
    // Swiped to another week (Kevin, 14 Nov 2026): the list goes to the next
    // day in it with something on, setting off as the finger lifts and not
    // once the week has landed (25 Dec 2026). Short of another week, the week
    // of the day the list is on, which may have moved on meanwhile.
    swipePages(strip, (w, moved) => (moved ? goToWeek(el, w.dataset.week) : markWeek(el, el._wkCur)));
    wheelPages(strip, (w) => {
      const k = w.dataset.week, cur = el._wkCur;
      if (cur && cur >= k && cur < addDays(k, 7)) markWeek(el, cur); else goToWeek(el, k);
    });
    // Swiped to another week: its month's name, unless the day the list is on is in it.
    let raf = 0;
    strip.addEventListener('scroll', () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (el._month && !WIDE.matches) return;
        const w = strip.children[pageAt(strip)];
        if (!w) return;
        const k = w.dataset.week, cur = el._wkCur;
        setWeekTitle(el, cur && cur >= k && cur < addDays(k, 7) ? cur : addDays(k, 3));
      });
    }, { passive: true });
    el._wkCur = null;
    markWeek(el, dayInView(el), { align: true, smooth: false });
    viewWeek(el);
  }
  function setWeekTitle(el, k) {
    const span = el.querySelector('.wk-month > span');
    const html = monthHTML(k);
    if (span && span.innerHTML !== html) { span.innerHTML = html; placeTop(el); }
  }
  /** A week's dots (dotsHTML): notices only, on Notices. */
  async function fillWeek(el, w) {
    const start = w.dataset.week, end = addDays(start, 7), ver = el._wkVer || 0;
    if (w._filled === ver) return;
    w._filled = ver;
    if (!holds(end)) { try { await ensureLoaded(end); } catch (err) { console.warn(err); } }
    if (!w.isConnected || w._filled !== ver) return;
    const t = todayKey(), byDay = new Map(), only = noticesOn(el);
    for (const e of cardList(el, start < t ? t : start, daysBetween(start < t ? t : start, end))) {
      if (only && !isNotice(e)) continue;
      const k = local(e).date;
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(e);
    }
    for (const b of w.firstElementChild.children) {
      const es = byDay.get(b.dataset.wkDay) || [];
      const html = dotsHTML(es);
      const dots = b.querySelector('.wk-dots');
      if (dots.innerHTML !== html) dots.innerHTML = html;
    }
  }
  /** The list changed (its filters, its parishes, its days): the dots in view again, and the day it is on. */
  function weekAfterList(el) {
    const strip = el.querySelector('.cu-band > .wk .wk-strip');
    if (!strip) return;
    el._wkVer = (el._wkVer || 0) + 1;
    const i = pageAt(strip);
    for (const w of [strip.children[i - 1], strip.children[i], strip.children[i + 1]]) if (w && w.dataset.week) fillWeek(el, w);
    markWeek(el, dayInView(el), { align: true, smooth: false });
  }
  /** The day the list is on: the first whose rows are still below the week bar. */
  function dayInView(el) {
    const wk = el.querySelector('.cu-band > .wk'), box = el.querySelector('.cu');
    const first = el._from || todayKey();
    if (!wk || !box) return first;
    const days = box.querySelectorAll(':scope > .sday');
    const pin = el._wkPin;
    // A day gone to with nothing on from it stays the day: the list has no later one to show.
    if (pin && (!days.length || pin > days[days.length - 1].dataset.date)) return pin;
    if (!days.length) return first;
    const line = wk.getBoundingClientRect().bottom + 2;
    let lo = 0, hi = days.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid].getBoundingClientRect().bottom > line) { at = mid; hi = mid - 1; } else lo = mid + 1;
    }
    if (at < 0) return days[days.length - 1].dataset.date;
    const k = days[at].dataset.date;
    // A day tapped with nothing on it stays the day, while the list shows the next that has.
    if (pin && pin <= k && (at === 0 || days[at - 1].dataset.date < pin)) return pin;
    return k < first ? first : k;
  }
  /**
   * The day the list is on: ringed and bold in its week, its week swiped into
   * view, its month named, and the month open brought to it.
   */
  function markWeek(el, k, { align = true, smooth = true } = {}) {
    const wk = el.querySelector('.cu-band > .wk');
    if (!wk || !k) return;
    const t = todayKey();
    if (el._wkCur !== k) {
      el._wkCur = k;
      if (monthView(el)) syncToday(el);
      else wk.querySelector('[data-wk-today]').hidden = k === t;
      ringDay(wk, k, smooth);
      if (window.NextMonth && el._month) window.NextMonth.mark(el, k);
    }
    // The month open in the week bar has its own name and its own days.
    if (el._month && !WIDE.matches) return;
    setWeekTitle(el, k);
    if (!align) return;
    const strip = wk.querySelector('.wk-strip'), last = pagesOf(strip).length - 1;
    const i = Math.round(daysBetween(sundayOf(t), sundayOf(k)) / 7);
    // Under a finger, it is the finger's till it lifts (initWeek).
    if (!strip._held) slideTo(strip, Math.min(last, Math.max(0, i)), smooth);
  }
  /**
   * The ring and the bold number onto a day of the week bar. The ring is one
   * element for the whole strip of weeks, placed by days from its first
   * Saturday, so it slides to the day after, and into the next week as that
   * is swiped in (next.css .wk-ring); not `smooth`, it is there at once.
   */
  function ringDay(wk, k, smooth) {
    const strip = wk.querySelector('.wk-strip'), ring = strip.querySelector('.wk-ring');
    const was = strip.querySelector('.wk-d.on'), on = strip.querySelector(`[data-wk-day="${k}"]`);
    if (was && was !== on) { was.classList.remove('on'); was.removeAttribute('aria-current'); }
    if (on) { on.classList.add('on'); on.setAttribute('aria-current', 'date'); }
    ring.style.transition = smooth && !ring.hidden ? '' : 'none';
    ring.hidden = !on;
    if (on) ring.style.transform = `translateX(${(daysBetween(strip.firstElementChild.dataset.week, k) - 6) / 7 * 100}%)`;
  }
  /**
   * The card's ↑, while the Calendar's head is held under the card's bar,
   * in the room between the month's name and Today/Filters, not over them.
   */
  function placeTop(el) {
    const wk = el.querySelector('.cu-band > .wk'), bar = el.querySelector('.glassbar');
    if (!wk || !bar || !el.querySelector(':scope > .totop')) return;
    if (wk.getBoundingClientRect().top > bar.getBoundingClientRect().bottom + 1) { el.style.removeProperty('--totop-x'); return; }
    const a = wk.querySelector('.wk-month').getBoundingClientRect().right, b = wk.querySelector('.wk-acts').getBoundingClientRect().left;
    el.style.setProperty('--totop-x', `${Math.round((a + b) / 2 - el.getBoundingClientRect().left)}px`);
  }
  /** As the card scrolls: the day its list is on, once a frame at most. */
  function weekScroll(el) {
    if (el._wkRaf) return;
    el._wkRaf = requestAnimationFrame(() => {
      el._wkRaf = 0;
      const k = dayInView(el);
      // Going to a day (goToDay): the weeks the list passes on the way are
      // not swiped through, back and forth.
      if (el._wkGoing && k !== el._wkGoing) { placeTop(el); return; }
      el._wkGoing = null;
      if (k !== el._wkCur) markWeek(el, k);
      placeTop(el);
    });
  }
  /**
   * A day tapped (the week bar, the month): the list goes to it, as Tomorrow
   * does. Days the list has not reached yet are added under it, with a
   * fortnight more for it to come up under the week bar, and one further
   * out than a couple of months starts the list there; a day before where
   * the list starts starts it there.
   */
  async function goToDay(el, k) {
    const t = todayKey();
    if (!k || k < t) k = t;
    // The last asked for wins: a week swiped to while the days of the one before were still coming.
    const go = el._wkGo = {};
    el._wkPin = k;
    markWeek(el, k);
    if (el._growing) await el._growing;
    if (el._wkGo !== go) return;
    const start = el._from || t, end = addDays(start, el._days);
    if (k < start) await setCardDate(el, k > t ? k : null);
    // A fortnight under it at least, so it can come up under the week bar.
    else if (k >= addDays(end, -CU_DAYS) && el._days < 365) {
      const want = daysBetween(start, k) + 2 * CU_DAYS;
      if (want <= el._days + 60) {
        el._growing = growComingUp(el, want).finally(() => { el._growing = null; });
        await el._growing;
      } else await setCardDate(el, k);
    }
    if (el._wkGo !== go) return;
    el._wkPin = k;
    markWeek(el, k);
    el._wkGoing = k;
    clearTimeout(el._wkGoT);
    el._wkGoT = setTimeout(() => { el._wkGoing = null; weekScroll(el); }, 1500);
    toDay(el, k);
  }

  /**
   * A week swiped to: today in this one, else its first day with something
   * on that is not cancelled, as a month swiped to goes (month.js firstOn).
   * With nothing on all week, its Sunday, the list under it at the next day
   * that has.
   */
  async function goToWeek(el, w) {
    const t = todayKey(), last = addDays(t, 365), end = addDays(w, 7);
    if (w <= t) { goToDay(el, t); return; }
    if (!holds(end)) {
      const go = el._wkGo = {};
      markWeek(el, w);
      try { await ensureLoaded(end); } catch (err) { console.warn(err); }
      if (el._wkGo !== go) return;
    }
    const es = cardList(el, w, Math.min(7, daysBetween(w, last) + 1)), on = es.filter(e => !tombOf(e));
    goToDay(el, (on.length ? on : es).map(e => local(e).date).sort()[0] || w);
  }

  function timesHTML(p, focus = null) {
    const hasTimes = rulesOf(p.id).some(liveRule);
    return `${hasTimes ? timetable(p.id, { focus }) : `<div class="tt-none">No service times on file yet.${p.website ? ` The parish website is the best place to check.` : ''}</div>`}
      ${timesSource(p.id)}
      ${addBox(SUGGEST.service, 'Add a service time')}`;
  }
  /**
   * What's on at a parish: the page's shelf (renderWhatsOn) kept to this
   * parish, under its timetable. The things that happen once, poster first;
   * its name is the card's, so a poster says whose only when it is another
   * parish's. None, no section.
   */
  function parishWhatsOnHTML(pid) {
    if (!window.agoraBundle.raw) return '';
    const list = oncePerPoster(posterPool(e => visible(e) && eventParishIds(e).includes(pid))).slice(0, 12);
    return whatsOnHTML(list, e => (e.parish_id !== pid ? S.byId.get(e.parish_id) : null));
  }
  /** A card's What's on: its posters in a row, each saying whose where `whose` names a parish. None, no section. */
  function whatsOnHTML(list, whose) {
    if (!list.length) return '';
    const cards = list.map(e => { const p = whose(e); return posterCard(e, p ? posterFrom(p) : ''); }).join('');
    return `<h2 class="sec">What's on</h2><div class="shelf-row">${cards}</div>`;
  }
  function detailsHTML(p) {
    // For whoever may change them, the heading's pencil (next/editing.js editDetails).
    const pen = may('parish.edit', p.id)
      ? `<button class="tt-edit" type="button" data-edit-details="${esc(p.id)}" aria-label="Edit details">${I.pencil}</button>` : '';
    return `<h2 class="sec${pen ? ' sec-row' : ''}"><span>Details</span>${pen}</h2>
      <div class="details">
        ${p.phone ? `<div class="drow"><small>Phone</small><a href="tel:${esc(p.phone.replace(/[^\d+]/g, ''))}">${esc(p.phone)}</a></div>` : ''}
        ${p.website ? `<div class="drow"><small>Website</small><a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a></div>` : ''}
        ${p.email ? `<div class="drow"><small>Email</small><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></div>` : ''}
        ${p.address ? `<div class="drow"><small>Address</small><span>${esc(p.address)}</span></div>` : ''}
        ${p.feast_day ? `<div class="drow"><small>Feast day</small><span>${esc(p.feast_day)}</span></div>` : ''}
      </div>
      ${detailsSource(p)}`;
  }
  /** Next, languages, jurisdiction: the line under a parish's buttons. Nothing next, no Next. */
  function summaryHTML(p) {
    const nextLit = nextOf(p.id, e => e.event_type === 'liturgy') || nextOf(p.id);
    const langs = parishLangs(p);
    return [
      nextLit ? `<div class="sum"><small>Next ${esc(kindLabel(nextLit.event_type))}</small><b class="ok">${summaryWhen(nextLit)}</b></div>` : '',
      // What its services are tagged with; none tagged, no box.
      langs.length ? `<div class="sum"><small>Languages</small><b>${esc(langs.slice(0, 2).join(' · '))}</b></div>` : '',
      // The jurisdiction says itself in its colour, as its tab does, and opens
      // its collection, as More's "More … parishes" does.
      `<button class="sum sum-link" type="button" data-act="juris-of"><small>Jurisdiction</small><b style="color:${parishColor(p)}">${esc(JURIS[p.jurisdiction]?.short || p.jurisdiction)}${I.chev}</b></button>`,
    ].join('');
  }
  /** The card's top: its logo, its names and where it is. */
  function parishTopHTML(p) {
    const d = distOf(p);
    return `${avatar(p, 'xl')}
      <div class="ph-text"><h1>${esc(p.full_name || p.name)}</h1><p>${esc(p.address || '')}${d != null ? ` <span class="ph-dist dist ${distClass(d)}">${esc(fmtKm(d))}</span>` : ''}${favCountHTML(p.id)}</p></div>`;
  }
  // How many signed-in people starred a parish (worker saved-items.mjs
  // favouriteCount), beside its distance. Asked once per parish a visit and
  // kept; this browser's own star moves it at once rather than waiting on the
  // send. Nobody yet, no star.
  const favCounts = new Map();
  function favCountHTML(pid) {
    const n = favCounts.get(pid);
    return n ? ` <span class="ph-favs" title="Favourited by ${n} ${n === 1 ? 'person' : 'people'}" aria-label="Favourited by ${n} ${n === 1 ? 'person' : 'people'}">${I.starOn}<b>${n}</b></span>` : '';
  }
  async function loadFavCount(pid) {
    if (favCounts.has(pid)) return;
    favCounts.set(pid, 0);
    const res = await fetch(`/api/parishes/${encodeURIComponent(pid)}/favourites`, { cache: 'no-store' }).catch(() => null);
    const got = res && res.ok ? await res.json().catch(() => null) : null;
    if (!got || !(got.count > 0)) return;
    favCounts.set(pid, got.count);
    paintFavCount(pid);
  }
  function paintFavCount(pid) {
    for (const el of document.querySelectorAll(`[data-pid="${CSS.escape(pid)}"] .ph`)) {
      const p = S.byId.get(pid);
      if (p) paint(el, parishTopHTML(p));
    }
  }
  /**
   * Where Google Maps opens: the parish's own place there, where somebody
   * picked one, else its pin — the place, never directions to it, as the
   * Worker's card has it (lite-page.mjs mapsHref).
   */
  const pinHref = (lat, lng) => (lat != null && lng != null && isFinite(lat) && isFinite(lng) ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` : '');
  const mapsHref = (p) => (p ? p.maps_url || pinHref(p.lat, p.lng) : '');
  /** A parish's own links (parish_links), named by their label: a festival, a building fund. */
  const parishLinks = (pid) => ((window.agoraBundle.raw && window.agoraBundle.raw.parish_links) || []).filter(l => l.parish_id === pid && l.url);
  /**
   * Google Maps, then whatever the parish has: a phone, a website, a live
   * stream, a way to donate, and last its own links (a festival, a youth
   * group's Instagram), all one line of pills. More than fit scroll
   * sideways, as Maps' do (Kevin, 20 Nov 2026).
   */
  function actionsHTML(p) {
    const gmaps = mapsHref(p);
    const out = (href, icon, label) => `<a class="abtn" href="${esc(href)}" target="_blank" rel="noopener">${icon}<span>${esc(label)}</span></a>`;
    return `${gmaps ? `<a class="abtn primary" href="${esc(gmaps)}" target="_blank" rel="noopener">${I.place}<span>Google Maps</span></a>` : ''}
      ${p.phone ? `<a class="abtn" href="tel:${esc(p.phone.replace(/[^\d+]/g, ''))}">${I.phone}<span>Call</span></a>` : ''}
      ${p.website ? out(p.website, I.globe, 'Website') : ''}
      ${p.live_url ? out(p.live_url, I.live, 'Watch live') : ''}
      ${p.donation_url ? out(p.donation_url, I.heart, 'Donate') : ''}
      ${parishLinks(p.id).map(l => out(l.url, I.link, l.label || l.slug)).join('')}`;
  }
  /**
   * An open card again, from the bundle as it now is, where it was scrolled
   * to. A parish that has gone (deleted) takes its card with it.
   */
  function repaintParish(el) {
    const p = S.byId.get(el.dataset.pid);
    if (!p) {
      if (stack[stack.length - 1] === el) popSheet();
      return;
    }
    // Its names, logo, link and buttons, which an edit to its details changes.
    const bar = el.querySelector('.gtitle');
    // Each part written only where it differs (paint): its logo and its posters stay on screen.
    if (bar) paint(bar, barTitle(p.name, JURIS[p.jurisdiction]?.long));
    const top = el.querySelector('.ph');
    if (top) paint(top, parishTopHTML(p));
    const acts = el.querySelector('.actions');
    if (acts) { const html = actionsHTML(p); paint(acts, html); acts.hidden = !html.trim(); }
    el._segs = segsFor({ parish: p, focus: el._focus, from: el._from });
    const link = el.querySelector('.sheet-link');
    if (link) { link.innerHTML = linkChip(el._segs); fitLinks(link); }
    el.style.setProperty('--j', jColor(p.jurisdiction));
    const sum = el.querySelector('.summary');
    if (sum) paint(sum, summaryHTML(p));
    paintParishToday(el);
    const times = el.querySelector('.p-times'), details = el.querySelector('.p-details');
    if (times) paint(times, timesHTML(p, el._focus));
    const on = el.querySelector('.p-whatson');
    if (on) { const html = parishWhatsOnHTML(p.id); paint(on, html); on.hidden = !html; }
    if (details) paint(details, detailsHTML(p));
    const sug = el.querySelector('.p-suggest');
    if (sug) paint(sug, suggestEditHTML(p.id));
    paintAddBadge(el);
    refreshComingUp(el);
  }

  /**
   * A parish's Today, above its timetable: what is on there now and later,
   * as the page's. With a focus (/sgr/talk) it lights the next that answers
   * it, under that day's name when it is not today, and dims the rest.
   */
  function parishTodayHTML(pid, focus, next) {
    const all = feedFor(2).filter(e => eventParishIds(e).includes(pid) && visible(e));
    return todayHTML(all, { here: pid, focus, next, clear: focus ? focusLabel(focus) : '' });
  }
  /** The next event at a parish that answers its card's focus, a season ahead at most. */
  async function nextLit(pid, focus) {
    const now = Date.now();
    const find = (days) => feedRange(todayKey(), days).find(e => Date.parse(e.start_utc) > now && eventParishIds(e).includes(pid) && visible(e) && rowAnswers(e, focus, false)) || null;
    const near = find(CU_DAYS);
    if (near) return near;
    try { await ensureLoaded(addDays(todayKey(), 120)); } catch (err) { console.warn(err); }
    return find(120);
  }
  /** A card's Today again: its focus's next, which may be further out than the bundle had. */
  function paintParishToday(el) {
    const box = el.querySelector('.ptoday');
    if (!box) return;
    const pid = el.dataset.pid, focus = el._focus;
    const html = parishTodayHTML(pid, focus, null);
    paint(box, html);
    box.hidden = !html;
    if (!focus) return;
    const ask = el._todayAsk = {};
    nextLit(pid, focus).then(next => {
      if (el._todayAsk !== ask || !el.isConnected) return;
      paint(box, parishTodayHTML(pid, focus, next || 'none'));
    });
  }
  /** "Talks", "Liturgies on Wednesdays", "Evening services in English": what a focus asks. */
  function focusLabel(x) {
    const SV = window.AgoraServices;
    const sub = { youth: 'Youth groups', social: 'Social gatherings', 'bible-study': 'Bible studies' };
    // A sub-kind that is a service too (/sun/liturgy's Liturgy) is said as one: "Liturgies".
    const noun = (x.service && SV.servicePlural(x.service))
      || (x.kindSub ? sub[x.kindSub] || (SV.resolveService(x.kindSub) ? SV.servicePlural(x.kindSub) : `${kindLabel(x.kindSub)} services`) : null)
      || KIND_NAMES[x.kind] || 'Services';
    const text = (x.part ? `${x.part} ${noun.toLowerCase()}` : noun) + window.AgoraLinkWords.daysPhrase(x)
      + (x.lang ? (x.langStrict ? ` in ${x.lang} only` : ` in ${x.lang}`) : '');
    // A link's words, as typed: “disco”, or Saturday services matching “disco”.
    const said = x.words ? `“${window.AgoraSearch.phraseOf(x.words)}”` : '';
    if (said && !(x.kind || x.service || x.kindSub || x.day != null || x.dayGroup || x.part || x.lang)) return said;
    return text.charAt(0).toUpperCase() + text.slice(1) + (said ? ` matching ${said}` : '');
  }
  // ── A parish card's Filters, beside Pick a date ───────────────────────
  //
  // What the page's panel asks of a service (what, which language, when),
  // asked of one parish: the card's focus, as a link to it would set it
  // (/sgr/talks), lighting what answers and dimming the rest, its link
  // following. Only what the parish has is offered.

  /** How many things a focus asks: each day its own, as the page's count has them. */
  const focusCount = (x) => (x ? window.AgoraServices.daysOf(x.day).length + [x.kind, x.service, x.dayGroup, x.part, x.lang, x.words].filter(Boolean).length : 0);
  /**
   * A card's Filters panel: a parish's (`ids` its one parish), or a
   * collection's, of all its parishes. `n` is how many it asks.
   */
  function cardPanelHTML(ids, focus, n = focusCount(focus), { juris = null, own = null } = {}) {
    const f = { ...blankFilters(), ...(focus || {}) }, SV = window.AgoraServices;
    const here = new Set([].concat(ids));
    const ps = [...here].map(id => S.byId.get(id)).filter(Boolean);
    // What they hold: their running services, and what is on file from today.
    const rows = [...ps.flatMap(p => rulesOf(p.id)).filter(liveRule).map(r => [r, true]),
      ...feedRange(todayKey(), CU_DAYS).filter(e => visible(e) && eventParishIds(e).some(id => here.has(id))).map(e => [e, false])];
    const has = (x) => rows.some(([r, isRule]) => whatMatches(r, { ...blankFilters(), ...x }, isRule));
    const group = fgroup;
    const langs = [...new Set(ps.flatMap(parishLangs))];
    const langPills = own && own.lang
      ? (own.langStrict || !f.lang ? '' : fpill('card:langStrict', '1', f.langStrict, `${esc(f.lang)} only`))
      : langs.length > 1 || f.lang ? langs.map(l => fpill('card:lang', l, f.lang === l, esc(l))
        + (f.lang === l ? fpill('card:langStrict', '1', f.langStrict, 'only', ' fpill-only') : '')).join('') : '';
    const days = own && own.days ? '' : `<span class="fdays">${WD.map((d, i) => fpill('card:day', i, SV.daysOf(f.day).includes(i), d)).join('')}</span>`;
    const spans = own && own.days ? '' : SV.DAY_GROUPS.map(g => fpill('card:dayGroup', g.slug, f.dayGroup === g.slug, esc(g.label))).join('');
    const parts = own && own.part ? '' : SV.PARTS_OF_DAY.map(pt => fpill('card:part', pt.slug, f.part === pt.slug, esc(pt.label))).join('');
    const what = own && own.what ? '' : group('What', ...kindLines(f, SV, 'card:', (x) => has(x) || whatIs(f, x)));
    const when = days || spans || parts ? group('Days', days, spans, parts) : '';
    // A collection's jurisdictions, each in its colour as its tab is: those its parishes are in.
    const jPills = juris ? juris.offer.map(j => fpill('card:juris', j, juris.on.includes(j), esc(JURIS[j].short), ' fpill-j', `--j:${shown(jColor(j))}`)).join('') : '';
    return `${what}${langPills ? group('Language', langPills) : ''}${when}${jPills ? group('Jurisdiction', jPills) : ''}
        <div class="fpanel-foot">${n ? '<button class="fpill fpill-ghost" type="button" data-act="card-filters-clear">Clear all</button>' : '<span></span>'}
          <button class="fpill on" type="button" data-act="card-filters-done">Done</button></div>`;
  }
  /** Is this pill the one a filter has on? It is offered, held or not, so it can be turned off. */
  const whatIs = (f, x) => (x.service ? f.service === x.service : x.kindSub ? f.kind === x.kind && f.kindSub === x.kindSub : f.kind === x.kind);
  /** A card's focus as it now is: its link, its lit and dimmed rows, its Today. */
  function setCardFocus(el, focus) {
    el._focus = focus;
    el._segs = segsFor({ parish: S.byId.get(el.dataset.pid), focus, from: el._from });
    const link = el.querySelector('.sheet-link');
    if (link) { link.innerHTML = linkChip(el._segs); fitLinks(link); }
    syncURL();
    repaintParish(el);
  }
  /** One of a card's pills tapped. */
  function setCardFilter(el, k, v) {
    if (el._coll) {
      const f = { ...blankFilters(), ...(el._coll.f || {}) };
      if (k === 'juris') {
        const js = jList(el._coll.juris);
        setCollFilters(el, f, window.AgoraUrlState.jurisdictionValue(js.includes(v) ? js.filter(j => j !== v) : [...js, v]));
      } else if (flipWhat(f, k, v)) setCollFilters(el, f);
      return;
    }
    const f = { ...blankFilters(), ...(el._focus || {}) };
    if (flipWhat(f, k, v)) setCardFocus(el, focusOf(f));
  }
  /** Light everything at a card again: /sgr/talk becomes /sgr. A collection asks nothing more than its own link, or whose and where. */
  function unfocusCard(el) {
    if (!el._coll) return setCardFocus(el, null);
    const f = el._coll.f || {}, keep = jurisOffer(el._coll) ? null : el._coll.juris || null;
    if (el._coll.own) return setCollFilters(el, { ...blankFilters(), ...el._coll.own }, keep);
    setCollFilters(el, { ...blankFilters(), location: f.location || null, monasteries: !!f.monasteries, parishIds: f.parishIds || null,
      listId: f.listId || null, timesOnly: !!f.timesOnly, words: f.words || null }, keep);
  }

  // ── A parish link that asks something (/sgr/talks, /sgr/wed/liturgy) ──
  //
  // It opens the first that answers, an event's card in front of the
  // parish's own, plain card, so a step back (or the card's Parish) is the
  // parish. Under the event, the others that answer, a season ahead at most.
  // The card's link is the one followed. With none on file, the parish's
  // card is all there is, as if the link had named only the parish.

  const MATCH_DAYS = 120;
  const MATCH_CAP = 10;
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
  /** What answers a parish link, from its date to as far as the bundle holds, a season at most. */
  function matchesAt(m) {
    const { pid, focus, from } = m;
    const start = from || todayKey();
    const last = [addDays(start, MATCH_DAYS), S.loadedTo || todayKey()].sort()[0];
    if (last < start) return [];
    const now = Date.now();
    return feedRange(start, daysBetween(start, last) + 1).filter(e => eventParishIds(e).includes(pid)
      && (visible(e) || tombOf(e)) && endMs(e) > now && (m.rules ? m.rules.has(ruleIdOf(e)) : rowAnswers(e, focus, false)));
  }
  /** A match's link: what it asks of its parish (/sgr/sun/liturgy), or, for a line that no link can ask, its event's own. */
  const matchSegs = (m, id) => (m.focus ? segsFor({ parish: S.byId.get(m.pid), focus: m.focus, from: m.from }) : segsFor({ eventId: id }));
  async function openMatch(pid, focus, { entry = true, from = null } = {}) {
    openParish(pid, { entry, from, focus: null });
    const under = stack[stack.length - 1];
    if (!under || under.dataset.pid !== pid) return;
    const match = { pid, focus, from };
    let e = matchesAt(match).find(visible);
    if (!e) {
      try { await ensureLoaded(addDays(from || todayKey(), MATCH_DAYS)); } catch (err) { console.warn(err); }
      // Closed meanwhile, or something opened over it.
      if (stack[stack.length - 1] !== under) return;
      e = matchesAt(match).find(visible);
    }
    if (e) openEvent(e.id, { entry, match });
  }
  /**
   * What a timetable line asks, as a link to its parish would ask it: its
   * days and its service (/sgr/sun/liturgy), and its language where the
   * parish holds that service on those days in another one too, so the
   * Greek 8am and the English 10am are a link each. Its service as the
   * feed names it (/liturgy), else its kind: Ryde's “Matins & Divine
   * Liturgy” is typed a prayer, so /smg/sun/prayer. Null where no link can
   * ask for the line alone (a choir practice, which is a kind of nothing).
   */
  const LINE_KINDS = { liturgy: ['services', 'liturgy'], prayer: ['services', 'prayer'], feast: ['services', 'feast'],
    talk: ['talks', null], youth: ['socials', 'youth'], social: ['socials', 'social'], festival: ['socials', 'social'], fundraiser: ['socials', 'social'] };
  function lineFocus(pid, rules) {
    const SV = window.AgoraServices, T = window.AgoraTimetable, r = rules[0];
    // Every day of the week is no day at all: /spp/compline.
    const days = [...new Set(rules.map(q => q.day_of_week))];
    const day = days.length === 7 ? null : SV.dayValue(days);
    const answers = (f) => rules.every(q => rowAnswers(q, f, true));
    // What a link reads back as it was written: a service that is a kind
    // (/liturgy) is the kind, so it is asked as one.
    const svc = SV.serviceOf(r), asKind = svc && window.AgoraUrlState.kindOfService(svc);
    const asks = [asKind ? { kind: asKind[0], kindSub: asKind[1] } : svc ? { service: svc } : null,
      LINE_KINDS[r.event_type] ? { kind: LINE_KINDS[r.event_type][0], kindSub: LINE_KINDS[r.event_type][1] } : null];
    const x = asks.filter(Boolean).map(a => ({ ...blankFilters(), day, ...a })).find(answers);
    if (!x) return null;
    const own = new Set(rules.map(q => String(q.id)));
    const langs = T.serviceLangs(r) || [];
    const others = rulesOf(pid).filter(q => liveRule(q) && !own.has(String(q.id)) && whatMatches(q, x, true));
    const theirs = others.map(q => T.serviceLangs(q) || []);
    if (!langs.length || !theirs.some(ls => ls.join() !== langs.join())) return x;
    // A language only this line holds; else its one language, held alone.
    const only = langs.find(l => theirs.every(ls => !ls.some(m => langIs(m, l))));
    const y = only ? { ...x, lang: only } : langs.length === 1 ? { ...x, lang: langs[0], langStrict: true } : x;
    return answers(y) ? y : x;
  }
  /**
   * A timetable line tapped: its next date's card over the card it is on,
   * the dates after it under it, as its link (/sgr/sun/liturgy) opens it.
   * The card it was tapped on stays as it was (Kevin, 5 Nov 2026). Its
   * dates are the line's own, the services merged into it and no others.
   */
  async function openLine(pid, ids) {
    const rules = ids.map(id => rulesOf(pid).find(r => String(r.id) === String(id))).filter(Boolean);
    if (!rules.length) return;
    const match = { pid, focus: lineFocus(pid, rules), from: null, rules: new Set(rules.map(r => String(r.id))) };
    const under = stack[stack.length - 1];
    let e = matchesAt(match).find(visible);
    if (!e) {
      try { await ensureLoaded(addDays(todayKey(), MATCH_DAYS)); } catch (err) { console.warn(err); }
      if (stack[stack.length - 1] !== under) return;
      e = matchesAt(match).find(visible);
    }
    if (e) openEvent(e.id, { match });
    // No date to open, so no Edit to reach the service by: whoever may change
    // it gets its form, as the line's pencil gave it before 19 Nov 2026.
    else if (may('schedule.edit', pid)) edit('editLine', rules.map(r => r.id));
    else toast(`No ${rules[0].title} on file in the next ${Math.round(MATCH_DAYS / 30)} months`);
  }
  /**
   * An event's Calendar (Kevin, 9 Nov 2026): the date its card is open on,
   * first and outlined, then the dates after it, so the card reads as one
   * thing that goes on, not one date and some others. A timetable line's
   * are its own dates, and so are a regular service's however its card was
   * reached (its line's, as openLine has them); a link's (/sgr/talks), what
   * else answers it, a season ahead at most. A one-off reached by itself, or
   * a date with none after it, has none.
   */
  function calendarOf(e, match) {
    const rid = ruleIdOf(e);
    const m = match || (rid ? { pid: e.parish_id, focus: null, from: null, rules: lineRuleIds(e.parish_id, rid) } : null);
    if (!m) return null;
    const at = local(e), t0 = Date.parse(e.start_utc);
    const after = matchesAt({ ...m, from: [at.date, todayKey()].sort().pop() })
      .filter(x => String(x.id) !== String(e.id) && (local(x).date > at.date || (local(x).date === at.date && Date.parse(x.start_utc) > t0)))
      .slice(0, MATCH_CAP);
    return after.length ? { m, list: [e, ...after] } : null;
  }
  /** The rules of the timetable line a service is on (Monday to Friday's Vespers are one line), else its rule alone. */
  function lineRuleIds(pid, rid) {
    const l = TL.linesOf(rulesOf(pid).filter(liveRule), { today: todayKey(), offOf: ruleBreak }).find(x => x.ids.some(id => String(id) === rid));
    return new Set(l ? l.ids.map(String) : [rid]);
  }
  function calendarHTML(e, match) {
    const c = calendarOf(e, match);
    if (!c) return '';
    const { m, list } = c;
    const start = local(list[0]).date;
    const days = daysBetween(start, local(list[list.length - 1]).date) + 1;
    // A link's are what else answers it ("Talks"), which it says under the title.
    const what = m.focus && !m.rules ? focusLabel(m.focus) : '';
    return `<section class="cu-band ev-cal">
        <h2 class="sec">Calendar</h2>${what ? `<p class="ev-cal-what">${esc(what)}</p>` : ''}
        <div class="cu" style="--pc:${parishColor(S.byId.get(m.pid))}">${daysHTML(list, { start, days, row: { here: m.pid, focus: m.focus, current: e.id } })}</div>
      </section>`;
  }
  /**
   * An event's Calendar reaches a season ahead, as a link's matches do: the
   * bundle is asked once for the days it lacks (a monthly men's group has
   * two dates in its first two months), then the Calendar drawn again.
   */
  async function widenCalendar(el) {
    const e = el._event;
    if (!e || (!el._match && !ruleIdOf(e))) return;
    const end = addDays([local(e).date, todayKey()].sort().pop(), MATCH_DAYS);
    if (holds(end)) return;
    try { await ensureLoaded(end); } catch (err) { console.warn(err); return; }
    if (!stack.includes(el)) return;
    const box = el.querySelector('.ev-cal-box');
    if (box) paint(box, calendarHTML(el._event, el._match));
  }

  function openParish(pid, { entry = true, from = null, focus } = {}) {
    const p = S.byId.get(pid);
    if (!p) return;
    // Plain, however it was reached: a tap takes nothing from the card or
    // the page under it (Kevin, 5 Nov 2026). Only its own Filters ask
    // something of it.
    if (focus === undefined) focus = null;
    const segs = segsFor({ parish: p, focus, from });
    const won = parishWhatsOnHTML(pid);
    const html = `${glassBar(p.name, JURIS[p.jurisdiction]?.long)}
      <div class="sheet-scroll">
        <div class="ph">${parishTopHTML(p)}</div>
        <div class="sheet-link">${linkChip(segs)}</div>
        <div class="actions"${actionsHTML(p).trim() ? '' : ' hidden'}>${actionsHTML(p)}</div>
        <div class="summary">${summaryHTML(p)}</div>
        <section class="today card ptoday" aria-label="Today" style="--pc:${parishColor(p)}"></section>
        <div class="p-details">${detailsHTML(p)}</div>
        <div class="p-suggest">${suggestEditHTML(pid)}</div>
        <h2 class="sec">Timetable</h2>
        <div class="p-times">${timesHTML(p, focus)}</div>
        <section class="p-whatson"${won ? '' : ' hidden'}>${won}</section>
        <!-- What is coming up changes; the timetable above is the parish's for good. -->
        <section class="cu-band">
          ${weekBarHTML(from, calMenuHTML(focusCount(focus), oneDay()))}
          <div class="cu" style="--pc:${parishColor(p)}">${comingUpHTML(pid, from, oneDay() ? 1 : CU_DAYS, focus)}</div>
          ${addBox(SUGGEST.event, 'Add an event')}
        </section>
        <div class="toolbar-space"></div>
      </div>
      <div class="floatbar" role="toolbar">
        <button type="button" data-act="addevent" aria-label="${may('event.edit', pid) ? 'Add an event' : 'Suggest an event'}">${I.plus}</button>
        <button type="button" data-act="fav" class="${isFav(pid) ? 'on' : ''}" aria-label="Favourite" aria-pressed="${isFav(pid)}">${isFav(pid) ? I.starOn : I.star}</button>
        <button type="button" data-act="more" aria-label="More" aria-haspopup="menu" aria-expanded="false">${I.more}</button>
      </div>`;
    const el = pushSheet(html, 'parish', { segs, entry });
    el.dataset.pid = pid;
    el._from = from;
    el._focus = focus;
    el._days = oneDay() ? 1 : CU_DAYS;
    watchMore(el);
    initWeek(el);
    paintAddBadge(el);
    paintParishToday(el);
    loadFavCount(pid);
    // A date further out than the bundle holds fills in once it has it.
    if (from) refreshComingUp(el);
    el.style.setProperty('--j', jColor(p.jurisdiction));
    setMapFocus(pid);
    // Its own map at its top, the parish alone on it (Kevin, 18 Nov 2026);
    // beside it on a wide screen. Closing puts the page's back as it was.
    mapFollow();
  }

  // ── A collection's card: a bunch of parishes, with their timetables ───
  //
  // Laid out as a parish's card is (Kevin, 2 Nov 2026): its head, with the
  // filters it asks as an event card's kind pill is and a hairline of its
  // colours over it; Today; its parishes and their timetables, folded behind
  // their logos in a stack, as the chip under the map has them; What's on;
  // and its Calendar, with Date and its own Filters beside the title. The
  // fold is a checkbox in its label (next.css .cstack), so the Worker's
  // first paint of the card opens the same way with no script
  // (worker/lib/page-card.mjs).

  /** Is this event at one of a collection's parishes, and does it answer its filters? */
  function inCollection(c) {
    const ids = new Set(c.ids);
    const f = { ...blankFilters(), ...(c.f || {}) };
    return (e) => eventParishIds(e).some(id => ids.has(id)) && eventMatches(e, f, c.juris || null);
  }
  /** A collection's link, from a date when one is picked. */
  const collSegs = (c, from) => from ? segsFor({ juris: c.juris || null, f: { ...blankFilters(), ...(c.f || {}) }, from }) : c.segs;
  /**
   * A collection's Jurisdiction row, where it asks its parishes again (pick)
   * and is not a jurisdiction's own: the shelf's Sunday Liturgy is every
   * jurisdiction's, and narrowed to Greek inside its card (Kevin, 5 Nov
   * 2026). Offered are the jurisdictions its parishes are in.
   */
  function jurisOffer(c) {
    if (!c.pick || /^j-/.test(c.id || '')) return null;
    // Asked again each time its map moves the card (cardMoved), where it cannot have changed.
    const key = JSON.stringify([S.loads, c.juris || null, c.f || null]);
    let kept = offers.get(c.pick);
    if (!kept) offers.set(c.pick, kept = new Map());
    if (!kept.has(key)) kept.set(key, offerOf(c));
    return kept.get(key);
  }
  const offers = new WeakMap();
  function offerOf(c) {
    const on = jList(c.juris);
    const have = new Set(c.pick({ ...blankFilters(), ...(c.f || {}) }, null).map(id => S.byId.get(id)?.jurisdiction));
    const offer = TAB_ORDER.filter(j => have.has(j) || on.includes(j));
    return offer.length > 1 || on.length ? { on, offer } : null;
  }
  /**
   * The questions a collection's own link answers, which its Filters leave
   * alone, so Sunday Liturgy stays Sunday Liturgy (Kevin, 6 Nov 2026): no
   * What or days on it, and its Filters ask the rest (time of day, language,
   * jurisdiction). A language's own offers "only" still. In view, a link's
   * card and a list ask everything.
   */
  function ownAsks(c) {
    const o = c && c.own;
    if (!o) return null;
    return { what: !!(o.kind || o.kindSub || o.service), lang: !!o.lang, langStrict: !!o.langStrict,
      days: o.day != null || !!o.dayGroup, part: !!o.part };
  }
  /** What a collection's Filters ask beyond its own: what, which language, when, and whose — not its search's words. */
  function collFilterCount(c) {
    const f = { ...blankFilters(), ...(c.f || {}), words: null }, a = ownAsks(c);
    let extra = 0;
    if (a && a.what) { f.kind = f.kindSub = f.service = null; }
    if (a && a.lang) { extra += !a.langStrict && f.langStrict ? 1 : 0; f.lang = null; }
    if (a && a.days) { f.day = null; f.dayGroup = null; }
    if (a && a.part) f.part = null;
    return focusCount(f) + extra + (jurisOffer(c) ? jList(c.juris).length : 0);
  }
  /** What is on at a collection's parishes, by its filters, from today or a date, a fortnight at a time. */
  function collFeedHTML(c, days, from = null) {
    const start = from || todayKey();
    const now = Date.now();
    const f = { ...blankFilters(), ...(c.f || {}) };
    const list = feedRange(start, days).filter(e => endMs(e) > now).filter(inCollection(c));
    // A day's link, where the collection has one of its own.
    const linkFor = c.segs ? (k) => pathOf(collSegs(c, k)) : null;
    const body = daysHTML(list, { start, days, ...ONE_DAY(days), linkFor, row: { lang: f.lang }, byVenue: true });
    return `${body || '<div class="tt-none sm">Nothing on file for these days.</div>'}
      ${MORE(days)}`;
  }
  /**
   * What a collection asks, as pills over its title in their own colours, as
   * an event card's kind is: Feast, Liturgy, English, Wednesdays, Evening.
   */
  function filterBadges(f) {
    const SV = window.AgoraServices, out = [];
    // `ink`, its colour in the head's hairline: a kind's pill is a pastel, so its words' colour.
    const kind = (k, label) => {
      const c = window.AgoraEventTypes.kindColors(k, dark());
      out.push({ label, bg: c.bg, fg: c.fg, ink: shown(window.AgoraEventTypes.kindColors(k, false).fg) });
    };
    const plain = (label, tint = '#64748b') => out.push({ label, bg: shown(tint), fg: '#fff', ink: shown(tint) });
    if (f.service) { const as = window.AgoraUrlState.kindOfService(f.service); kind(as && as[1] ? subColorOf(as[1]) : 'prayer', SV.serviceLabel(f.service)); }
    else if (f.kindSub) kind(subColorOf(f.kindSub), kindSubLabel(f.kindSub));
    else if (f.kind) kind({ services: 'liturgy', talks: 'talk', socials: 'social' }[f.kind] || 'other', KIND_NAMES[f.kind] || f.kind);
    if (f.lang) plain(f.langStrict ? `${f.lang} only` : f.lang, (window.AgoraCollections.LANGUAGE_LOOK[f.lang] || [])[1]);
    const days = SV.daysOf(f.day);
    if (days.length) plain(SV.dayNames(f.day));
    if (f.dayGroup) plain(SV.dayGroupLabel(f.dayGroup));
    if (f.part) plain((SV.PARTS_OF_DAY.find(x => x.slug === f.part) || {}).label || f.part);
    return out;
  }
  const badgeHTML = (b) => `<span class="kpill" style="--k-bg:${b.bg};--k-fg:${b.fg}">${esc(b.label)}</span>`;
  /**
   * The hairline over a collection's head: its parishes' jurisdictions'
   * colours, most first, then its filters' (Kevin, 2 Nov 2026).
   */
  function stripeOf(c, ps) {
    const count = new Map();
    for (const p of ps) count.set(p.jurisdiction, (count.get(p.jurisdiction) || 0) + 1);
    const cs = [...[...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([j]) => shown(jColor(j))),
      ...filterBadges({ ...blankFilters(), ...(c.f || {}) }).map(b => b.ink)];
    if (!cs.length) return '';
    const w = 100 / cs.length;
    return `linear-gradient(90deg, ${cs.map((x, i) => `${x} ${(i * w).toFixed(2)}% ${((i + 1) * w).toFixed(2)}%`).join(', ')})`;
  }
  /** What's on at a collection's parishes: the page's shelf kept to them and to its filters. */
  function collWhatsOnHTML(c) {
    if (!window.agoraBundle.raw || !c.ids.length) return '';
    return whatsOnHTML(oncePerPoster(posterPool(inCollection(c))).slice(0, 12), e => S.byId.get(e.parish_id));
  }
  /**
   * A collection's parishes folded behind their logos, as the chip under the
   * map has them: logos first, then those with times, then the nearest.
   */
  function stackHTML(ps, times, of = 0, o = sortOrigin()) {
    const ranked = stackRank(ps, o);
    const n = ps.length, what = times ? 'timetables' : 'them';
    return `<label class="cstack"><input type="checkbox" hidden>
        <span class="stackrow">${ranked.slice(0, STACK_LOGOS).map(p => avatar(p, 'stack')).join('')}</span>
        <span class="inview-text"><b>${n}${of ? ` of ${of}` : ''} ${n === 1 && !of ? 'parish' : 'parishes'}</b><small><span class="cstack-shut">Show ${what}</span><span class="cstack-open">Hide ${what}</span></small></span>
        <span class="inview-go">${I.chev}</span></label>`;
  }
  const STACK_LOGOS = 5;
  /**
   * A card with nothing in it says what it looked for, and the way on: a
   * list, how to fill it; the parishes in view, the nearest; a collection
   * under a jurisdiction, the same in every one, when that has any.
   */
  function emptyWords(c) {
    if (!c.segs) return 'Nothing here yet.';
    const r = window.AgoraUrlState.classifyPath(pathOf(c.segs), { today: todayKey() });
    return `No ${window.AgoraLinkWords.headingOf(r, {})} on file yet.`;
  }
  function emptyHTML(c) {
    // None where its map is looking: the way to the nearest of them.
    const pool = c.of || c.pool || 0;
    if (pool) {
      const what = c.segs && !c.here ? window.AgoraLinkWords.headingOf(window.AgoraUrlState.classifyPath(pathOf(c.segs), { today: todayKey() }), {}) : placeNoun(0);
      const n = Math.min(NEAREST, pool);
      return `<div class="tt-none">No ${esc(what)} in this map area.</div><button class="wide-btn" type="button" data-act="coll-nearest">${n === 1 ? 'Show the nearest' : `Show the nearest ${n}`}</button>`;
    }
    // A list with nothing in it offers the parishes to put in it (Kevin, 17 Nov 2026).
    if (c.listId) return `<div class="tt-none">${c.listId === 'fav' ? 'Nothing starred yet.' : 'Nothing in this list yet.'}</div><button class="wide-btn solid" type="button" data-act="addparishes">Add parishes</button>`;
    if (c.id === 'inview') return `<div class="tt-none">No ${placeNoun(0)} in view.</div><button class="wide-btn" type="button" data-nearest>${esc(nearestWords())}</button>`;
    const all = c.juris && c.f ? byFilters({ ...c, ids: null, juris: null }) : null;
    const n = all ? all.ids.length : 0;
    return `<div class="tt-none">${esc(emptyWords(c))}</div>${n ? `<button class="wide-btn" type="button" data-act="coll-all">See ${n} in every jurisdiction</button>` : ''}`;
  }

  /** A collection's card as it now is: its bar's title, and everything under the bar. */
  // Where the card's map stands in its markup, while the card has it (mapToCard).
  const CARD_MAP = '<div class="card-map" data-keep="map"></div>';
  /**
   * A collection's card: its bar's words (`title`), what is under the bar
   * (`body`), and the parishes past the first thirty (`rest`). `map`: the
   * card's map is at its top. `on`: the collection less the parishes its
   * Month has switched off, for its Calendar. `keptWeek`: the card has its
   * week bar already (weekKept).
   */
  function collectionHTML(c, { from = null, days = CU_DAYS, origin = null, map: hasMap = false, on = c, keptWeek = false } = {}) {
    const o = origin || sortOrigin();
    // What the collection asks of a parish's services (/services, /sun/liturgy,
    // /en), its timetables and its Next keep to; /greek and /monasteries ask nothing.
    const cf = { ...blankFilters(), ...(c.f || {}) };
    const onlyOf = (x) => (asksWhat(x) || x.lang || x.words ? x : null);
    const only = onlyOf(cf);
    // A parish a search named (/village) is there for itself: all of it.
    const named = new Set(c.named || []);
    const bare = named.size ? onlyOf({ ...cf, words: null }) : null;
    // One list by distance, whatever each holds: times, a one-off, or
    // nothing yet (Kevin, 29 Oct 2026).
    const ps = c.ids.map(id => S.byId.get(id)).filter(Boolean)
      .sort((a, b) => (o ? km(o, a) - km(o, b) : a.name.localeCompare(b.name)));
    const LIMIT = 30;
    const item = (p) => {
      const d = distOf(p);
      // Its Next is its own, held by it or in its church, before one it only
      // takes part in; and its own one-off may be months off, past nextOf's
      // fortnight, which says when for a parish with no timetable (/greek).
      const asked = named.has(p.id) ? bare : only;
      const answers = (e) => scopedOpen(e, cf) && (!asked || rowAnswers(e, asked, false));
      const nx = nextOf(p.id, e => (e.parish_id === p.id || e.location_parish_id === p.id) && answers(e))
        || upcomingOneOffs(p.id, { own: true }).find(e => Date.parse(e.start_utc) > Date.now() && answers(e))
        || nextOf(p.id, answers);
      // Its lines, or nothing: a parish with no times says no more (Kevin, 29 Oct 2026).
      const tt = rulesOf(p.id).some(liveRule) ? timetable(p.id, { compact: true, only: asked, among: cf }) : '';
      return `<article class="citem" data-key="${esc(p.id)}">
          <button class="citem-head" type="button" data-parish="${esc(p.id)}">
            ${avatar(p, 'md')}
            <span class="citem-t"><b>${esc(p.name)}</b><small>${esc(JURIS[p.jurisdiction]?.short || '')}${d != null ? ` · ${distHTML(d, 'span')}` : ''}${parishLangs(p).length ? ` · ${esc(parishLangs(p).slice(0, 2).join(', '))}` : ''}</small>
              ${nx ? `<span class="citem-next">${roundel(nx.event_type)} Next: ${esc(nx.title)} · ${esc(whenShort(nx))}</span>` : ''}</span>
          </button>
          <button class="cadd" type="button" data-quickadd="${esc(p.id)}" aria-label="Add to a list">${I.plus}</button>
          ${tt}
        </article>`;
    };
    const items = ps.slice(0, LIMIT).map(item).join('');
    const today = ps.length ? todayHTML(feedFor(2).filter(inCollection(c)), { lang: cf.lang, near: true }) : '';
    const won = collWhatsOnHTML(c);
    const badges = filterBadges(cf);
    const stripe = stripeOf(c, ps);
    const body = `${hasMap ? CARD_MAP : ''}
        <div ${lookAttrs(c, 'chero')}>
          ${stripe ? `<span class="cstripe" style="background:${stripe}"></span>` : ''}
          <div class="ckind"><span class="ckicker">${esc(c.kicker || '')}</span>${badges.map(badgeHTML).join('')}</div>
          <h1>${esc(c.title)}</h1>
          <div class="actions">
            ${c.listId || c.viewPath ? '' : `<button class="abtn" type="button" data-act="savelist">${I.plus}<span>Create list</span></button>`}
            ${c.listId ? `<button class="abtn" type="button" data-act="addparishes">${I.plus}<span>Add parishes</span></button>` : ''}
            ${c.listId ? `<button class="abtn" type="button" data-act="listcal" aria-haspopup="menu">${I.calAdd}<span>Calendar</span></button>` : ''}
            <button class="abtn" type="button" data-act="share">${I.share}<span>Share</span></button>
            ${c.listId && c.listId !== 'fav' ? `<button class="abtn" type="button" data-act="renamelist">${I.pencil}<span>Rename</span></button>
            <button class="abtn" type="button" data-act="deletelist">${I.x}<span>Delete</span></button>` : ''}
            ${c.viewPath ? `<button class="abtn" type="button" data-act="deleteview">${I.x}<span>Remove</span></button>` : ''}
          </div>
          <p>${esc(c.blurb || '')}${c.listId === 'fav' ? ` <span data-kept>${keptHTML()}</span>` : ''}</p>
        </div>
        ${c.segs ? `<div class="sheet-link">${linkChip(collSegs(c, from))}</div>` : ''}
        ${today ? `<section class="today card ctoday" aria-label="Today">${today}</section>` : ''}
        <section class="ctimes${ps.length > 1 ? ' stacked' : ''}">
          ${ps.length > 1 ? stackHTML(ps, items.includes('class="tt-line'), c.of, o) : ''}
          <div class="clist">${items || emptyHTML(c)}</div>
          ${ps.length > LIMIT ? `<button class="wide-btn" type="button" data-act="more-items">Show ${ps.length - LIMIT} more</button>` : ''}
        </section>
        ${won ? `<section class="p-whatson">${won}</section>` : ''}
        ${ps.length ? `<section class="cu-band">
          ${weekBarHTML(from, calMenuHTML(collFilterCount(c), oneDay()), keptWeek)}
          <div class="near-float">${nearBtnHTML(true)}</div>
          <div class="cu">${collFeedHTML(on, days, from)}</div>
        </section>` : ''}
        <div class="toolbar-space"></div>`;
    return { title: barTitle(c.title, `${ps.length}${c.of ? ` of ${c.of}` : ''} places`), body, rest: () => ps.slice(LIMIT).map(item).join('') };
  }
  function openCollection(c, { entry = true, from = null } = {}) {
    // Its frame and its map first: what it lists is what the map shows (Kevin, 13 Nov 2026).
    const el = pushSheet(`${glassBar(c.title, '')}<div class="sheet-scroll"></div>`, 'collection', { segs: (c.segs && collSegs(c, from)) || null, entry });
    el._coll = c;
    el._from = from;
    el._days = oneDay() ? 1 : CU_DAYS;
    mapFollow();
    repaintCollection(el);
    // Its bar, which took its name with no title under it yet.
    el.querySelector('.sheet-scroll').dispatchEvent(new Event('scroll'));
  }
  /**
   * An open collection's card again, where it was scrolled to: its filters
   * changed, what it holds, or where its map is looking (`keepDays`: as far
   * on as its Calendar had gone).
   */
  function repaintCollection(el, { keepDays = false } = {}) {
    const c = shownOf(el);
    el._shown = c;
    el._shownKey = shownKey(c);
    const days = oneDay() ? 1 : keepDays ? el._days : CU_DAYS;
    // Nearest first: to you; else, kept to its map, to the map's middle;
    // else from where the page's map was looking, as before it had a map.
    const origin = S.loc || (S.mapCard && S.mapCard.el === el && !c.of && !c.here && pageView ? { lng: pageView.center[0], lat: pageView.center[1] } : null);
    const scroller = el.querySelector('.sheet-scroll'), bar = el.querySelector('.gtitle');
    // Only what changed is drawn (paint): the map at its top and the week bar
    // stay as they are, a parish still listed is the row it was, logo and
    // all, and its timetables stay open if they were. Its Calendar is its
    // parishes' less those its Month has switched off.
    const { title, body, rest } = collectionHTML(c, { from: el._from, days, origin, map: !!scroller.querySelector(':scope > .card-map'), on: collOn(el), keptWeek: weekKept(el) });
    const m = scroller.querySelector('[data-more-days]');
    if (m) moreIO.unobserve(m);
    paint(scroller, body);
    if (bar) paint(bar, title);
    el._rest = rest;
    el._days = days;
    fitLinks(el);
    watchMore(el);
    initWeek(el);
    // The map shows all of them, those out of its view too.
    const all = el._coll.ids;
    if (S.mapCard && S.mapCard.el === el && (all.length !== S.mapCard.ids.size || all.some(id => !S.mapCard.ids.has(id)))) { S.mapCard.ids = new Set(all); syncMap(); }
    syncShowAll(el);
    // Filtered down to none on the map, the map goes; widened again, it comes back.
    mapFollow();
    // Its month, and the parishes it has switched off, come back with its days.
    if (el._from || el._month) refreshComingUp(el);
  }
  /**
   * A collection's own Filters changed (Kevin, 2 Nov 2026): its link and its
   * words follow, a card of the page's parishes asks again which it holds,
   * and a list keeps them, so it opens with them next time.
   */
  function setCollFilters(el, f, juris = el._coll.juris || null) {
    let c = { ...el._coll, f, juris };
    if (c.pick) c.ids = c.pick(f, juris);
    if (c.segs) c.segs = segsFor({ juris, f });
    c = withWords(c);
    if (c.listId && c.listId !== 'fav') setListFilters(c.listId, f);
    el._coll = c;
    el._segs = c.segs ? collSegs(c, el._from) : null;
    syncURL();
    repaintCollection(el);
  }

  // ── Words that name no parish (/village, /vigil, /antiochian/festival) ──
  //
  // A search of the site, read as the box reads it (search-words.js), under
  // whatever else the link says: its jurisdiction, its region, a kind or a
  // day. One parish by its name is its card; what is found at one parish
  // only, the first of it over that parish's card, as at /smmp/disco, and
  // words that name a parish ask the rest of it (/smg-feast); several
  // places, a card of them, the parish named and the others alike (Kevin,
  // 28 Oct 2026); nothing, the search box with the words in it. The Worker's preview reaches the same verdict
  // (routes/pages.mjs wordsPage). A Parish only row is its parish's own
  // business and is not found from here.

  async function openWords(route, { entry = true } = {}) {
    const SW = window.AgoraSearch;
    const phrase = SW.phraseOf(route.words);
    const Q = wordsQ(route.words);
    if (!Q) return openSearch(phrase);
    const depth = stack.length;
    try { await ensureLoaded(addDays(todayKey(), MATCH_DAYS)); } catch (err) { console.warn(err); }
    const f = route.f, juris = route.juris;
    const where = { ...blankFilters(), location: f.location, monasteries: f.monasteries };
    const parishes = S.parishes.filter(p => parishMatches(p, where, juris));
    const here = new Set(parishes.map(p => p.id));
    const horizon = Date.parse(addDays(todayKey(), MATCH_DAYS) + 'T14:00:00Z'), now = Date.now();
    const raw = window.agoraBundle.raw || {};
    // Those taking part in a one-off, whose names find it as its own parish's do.
    const takingPart = new Map();
    for (const x of raw.event_parishes || []) {
      if (!takingPart.has(x.event_id)) takingPart.set(x.event_id, []);
      takingPart.get(x.event_id).push(x.parish_id);
    }
    const rows = [
      ...S.rules.filter(r => here.has(r.parish_id) && liveRule(r) && !r.parish_scoped && rowAnswers(r, f, true)),
      ...(raw.events || []).filter(e => here.has(e.parish_id)
        && visible(e) && !e.parish_scoped && endMs(e) >= now && Date.parse(e.start_utc) <= horizon && rowAnswers(e, f, false))
        .map(e => ({ ...e, extra_parishes: takingPart.get(e.id) || [], _at: local(e) })),
    ];
    const v = SW.findAcross({ parishes, rows, Q, hayOf: (p) => JURIS[p.jurisdiction]?.long || '', everyParish: S.parishes,
      parishLang: (pid, lang) => hasLang(S.byId.get(pid), lang) });
    // Something else opened meanwhile (the bundle was a while coming).
    if (stack.length !== depth) return;
    const from = route.from;
    if (v.verdict === 'parish') return openParish(v.pid, { entry, from, focus: null });
    if (v.verdict === 'match') return openMatch(v.pid, focusOf({ ...f, words: v.words || route.words }), { entry, from });
    if (v.verdict === 'none') return openSearch(phrase);
    const cf = { ...f, words: route.words };
    openCollection({
      id: 'words', kicker: 'Search', tint: '#475569', title: `“${phrase}”`,
      ids: v.ids, named: v.named, f: cf, juris, segs: segsFor({ juris, f: cf }),
      blurb: wordsBlurb(v, phrase),
    }, { entry, from });
  }
  /** "1 parish by name, and services and events matching “village” at 1 more": what a search's card holds. */
  function wordsBlurb(v, phrase) {
    const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
    const more = new Set(v.found.map(r => r.parish_id).filter(id => !v.named.includes(id))).size;
    const found = more ? `services and events matching “${phrase}” at ${v.named.length ? `${more} more` : n(more, 'place', 'places')}` : '';
    const line = [v.named.length ? `${n(v.named.length, 'parish', 'parishes')} by name` : '', found].filter(Boolean).join(', and ');
    return line.charAt(0).toUpperCase() + line.slice(1) + '.';
  }

  // ── Donate: the parishes that take donations online ───────────────────
  //
  // /donate, and /greek/donate for one jurisdiction's: what the app's picker
  // listed (app.js openDonateDialog), as a card. A parish's own Donate is on
  // its card, and /smg/donate goes straight to its page from the Worker.

  const DONATE_LOOK = { tint: '#be185d' };
  function donateBodyHTML(juris) {
    const o = sortOrigin();
    const all = S.parishes.filter(p => p.donation_url);
    const ps = all.filter(p => !juris || p.jurisdiction === juris)
      .sort((a, b) => (o ? km(o, a) - km(o, b) : a.name.localeCompare(b.name)));
    const tabs = JURIS_ORDER.filter(j => all.some(p => p.jurisdiction === j));
    const item = (p) => {
      const d = distOf(p);
      return `<article class="citem" data-key="${esc(p.id)}">
          <button class="citem-head" type="button" data-parish="${esc(p.id)}">${avatar(p, 'md')}
            <span class="citem-t"><b>${esc(p.name)}</b><small>${esc(JURIS[p.jurisdiction]?.short || '')}${d != null ? ` · ${distHTML(d, 'span')}` : ''}</small></span></button>
          <a class="cgive" href="${esc(p.donation_url)}" target="_blank" rel="noopener" aria-label="${esc(`Donate to ${p.name}`)}">${I.heart}</a>
        </article>`;
    };
    return `<div ${lookAttrs(DONATE_LOOK, 'chero')}>
          <span class="ckicker">Give</span>
          <h1>Donate</h1>
          <p>Parishes that take donations online.</p>
        </div>
        <div class="sheet-link">${linkChip(donateSegs(juris))}</div>
        ${tabs.length > 1 ? `<div class="frow donate-tabs">${fpill('donate', '', !juris, 'All')}${tabs.map(j => fpill('donate', j, juris === j, esc(JURIS[j].short))).join('')}</div>` : ''}
        <div class="clist">${ps.map(item).join('') || '<div class="tt-none">No parish here takes donations online yet.</div>'}</div>
        <div class="toolbar-space sm"></div>`;
  }
  const donateSegs = (juris) => (juris ? [juris, 'donate'] : ['donate']);
  function openDonate(juris, { entry = true } = {}) {
    const el = pushSheet(`${glassBar('Donate', juris ? JURIS[juris]?.long : null)}<div class="sheet-scroll">${donateBodyHTML(juris)}</div>`, 'donate', { segs: donateSegs(juris), entry });
    el._juris = juris;
    return el;
  }
  /** One jurisdiction's, or all: the card and its link change where they are. */
  function setDonate(el, juris) {
    el._juris = juris || null;
    el._segs = donateSegs(el._juris);
    paint(el.querySelector('.gtitle'), barTitle('Donate', el._juris ? JURIS[el._juris]?.long : null));
    paint(el.querySelector('.sheet-scroll'), donateBodyHTML(el._juris));
    fitLinks(el);
    syncURL();
  }

  // ── An event ──────────────────────────────────────────────────────────

  function findEvent(id) {
    const s = String(id);
    return feedFor(14).find(e => String(e.id) === s)
      || (window.agoraBundle.raw?.events || []).find(e => String(e.id) === s)
      || window.agoraBundle.resolveEvent(s)
      || S.fetched.get(s);
  }
  /**
   * A stored event the bundle does not hold — one already over, which is what
   * a link shared last week is — read on its own, as the Worker painted it.
   * A date of a service needs no read: resolveEvent projects it.
   */
  async function fetchEvent(id) {
    if (!/^\d+$/.test(String(id))) return null;
    const r = await fetch(`/api/events/${encodeURIComponent(id)}`).catch(() => null);
    const e = r && r.ok ? await r.json().catch(() => null) : null;
    if (!e || e.status === 'hidden' || e.status === 'rejected') return null;
    S.fetched.set(String(e.id), e);
    return e;
  }
  /**
   * An event's card, inside its bar: drawn when it opens, and again after a
   * write. Opened by a parish link (`match`), its link is that one, and the
   * others that answer it follow.
   */
  /**
   * Every parish an event is at, once each, with its part in it: the host,
   * the parish whose church it is held in when that is another's
   * (location_parish_id), then the parishes a combine added (event_parishes).
   */
  function eventParishes(e) {
    const venueId = e.location_parish_id && e.location_parish_id !== e.parish_id ? e.location_parish_id : null;
    // A feed event carries its combine's parishes; one read from the bundle or
    // /api/events does not, and the bundle's rows say the same.
    const added = e.combined_parishes || (window.agoraBundle.raw?.event_parishes || [])
      .filter(x => String(x.event_id) === String(e.id)).map(x => x.parish_id);
    const seen = new Set();
    const out = [];
    for (const [id, role] of [[e.parish_id, 'Hosting'], [venueId, 'Held here'], ...added.map(id => [id, 'Taking part'])]) {
      const p = id && !seen.has(id) && S.byId.get(id);
      if (!p) continue;
      seen.add(id);
      out.push({ p, role });
    }
    return out;
  }
  /**
   * More parishes than a glance takes (a deanery's vespers has dozens) are
   * folded to the first few under a fade, with Show all, as a collection's
   * timetables are: a checkbox in its label (next.css .ev-parishes), so the
   * Worker's first paint opens the same way with no script (page-card.mjs).
   */
  const PARISH_FOLD = 4;
  const parishFold = (n, list) => (n > PARISH_FOLD
    ? `<section class="ev-parishes folded">${list}<label class="ctimes-open"><input type="checkbox" hidden><span>Show all ${n} parishes</span>${I.chev}</label></section>`
    : list);
  function eventBodyHTML(e, match = null) {
    const segs = match ? matchSegs(match, e.id) : segsFor({ eventId: e.id });
    const p = S.byId.get(e.parish_id);
    const l = local(e);
    const last = e.end_local ? { date: e.end_local.slice(0, 10), hm: e.end_local.slice(11, 16) } : (e.end_utc ? partsIn(e.timezone || TZ, Date.parse(e.end_utc)) : null);
    const end = last ? last.hm : null;
    // Over days (a weekend camp), each end says its day. A vigil past midnight is one night.
    const overDays = last && last.date > l.date && endMs(e) - Date.parse(e.start_utc) >= 12 * 3600000;
    const venue = e.location_parish_id && e.location_parish_id !== e.parish_id ? S.byId.get(e.location_parish_id) : null;
    // Where (shared/places.js): the parish's own church, or a room in it, is
    // its pill and its address; another parish's church is that parish's
    // pill; a place of its own is its words, to copy. Google Maps opens the
    // parish's own place there, or searches the words.
    const place = window.AgoraPlaces.whereOf(e, (id) => S.byId.get(id));
    const where = whereHTML(place);
    const gmaps = window.AgoraPlaces.mapsHref(place) || pinHref(e.lat, e.lng);
    // The host alone needs no list: its button is in the actions.
    const parishes = eventParishes(e);
    // What the date is, when it is not on: in its kicker, and the title struck through.
    const off = tombOf(e) || (e.status === 'hidden' ? 'Suppressed' : null);
    // A date combined into another event, or another date, points at it under
    // the title, with where it is held when that is another parish's church.
    const into = e.status === 'combined' && e.combined_into_event_id ? findEvent(e.combined_into_event_id) : null;
    const intoAt = into ? S.byId.get(into.location_parish_id || into.parish_id) : null;
    const replaced = into ? `<p class="ev-replaced">Replaced by <button class="ev-link" type="button" data-event="${esc(into.id)}">${esc(into.title)}</button>${intoAt && intoAt.id !== e.parish_id ? ` at ${esc(intoAt.name)}` : ''}</p>` : '';
    const edits = p && may('event.edit', p.id);
    // The parish's stream, unless this date hides it (hide_live).
    const live = !e.hide_live && (e.parish_live_url || p?.live_url);
    // What it is said in: a service's own tags, never its parish's.
    const langs = window.AgoraTimetable.serviceLangs(e) || [];
    // Off, a quiet veil over the poster and the words, which still say it is on.
    const offCls = off ? ` off ${esc(e.status)}` : '';
    const stamp = off ? `<span class="off-veil"><span>${esc(OFF_SAYS[e.status] || off)}</span></span>` : '';
    // With no poster, a band in the colour of the jurisdiction it is held in,
    // as its stretch of a Calendar's line is: its kind said in full at the
    // head, and the church it is held in, by logo and full name, at the foot.
    const at = venue || p;
    const band = `<div class="ev-band${offCls}" style="--j:${jColor(at?.jurisdiction)}">
        <span class="ev-band-kind">${kindPill(e.event_type, true)}</span>
        ${at ? `<button class="ev-at" type="button" data-parish="${esc(at.id)}">${avatar(at)}<span class="ev-at-name">${esc(at.full_name || at.name)}</span></button>` : ''}${stamp}</div>`;
    // Said in the band, the kind is not said again over the title.
    const kind = e.poster_path ? kindPill(e.event_type) : '';
    // Several pictures: the gallery to swipe, drawn as the Worker paints it
    // (worker/lib/page-card.mjs posterHTML), so the one it painted is kept.
    const poster = !e.poster_path ? band
      : window.AgoraPosters.isGallery(e.poster_path)
        ? `<div class="ev-poster ev-gallery${offCls}">${window.AgoraPosters.galleryHTML(e.poster_path)}${stamp}</div>`
        : `<button class="ev-poster${offCls}" type="button" data-poster="${esc(e.poster_path)}" aria-label="The poster, full size"><img src="${esc(e.poster_path)}" alt="">${stamp}</button>`;
    return `${poster}
        <div class="ev-head${off ? ` off ${esc(e.status)}` : ''}">
          ${off || kind ? `<div class="ev-kind">${off ? `<span class="ev-off">${esc(off)}</span>` : ''}${kind}</div>` : ''}
          <h1>${esc(e.title)}</h1>
          ${e.feast ? `<p class="ev-sub">${esc(e.feast)}</p>` : ''}
          ${replaced}
          ${eventFactsHTML(eventWhen(l, end ? last : null, overDays), where, langs)}
          ${off && e.break_note ? `<p class="ev-note">${esc(e.break_note)}</p>` : ''}
        </div>
        <div class="sheet-link">${linkChip(segs)}</div>
        <div class="actions">
          ${gmaps ? `<a class="abtn primary" href="${esc(gmaps)}" target="_blank" rel="noopener">${I.place}<span>Google Maps</span></a>` : ''}
          ${live ? `<a class="abtn" href="${esc(live)}" target="_blank" rel="noopener">${I.live}<span>Watch live</span></a>` : ''}
          ${place.kind === 'home' && place.at ? '' : `<button class="abtn" type="button" data-parish="${esc(e.parish_id)}">${avatar(p, 'xs')}<span>Parish</span></button>`}
          ${edits ? `<button class="abtn" type="button" data-edit-event="${esc(e.id)}">${I.pencil}<span>Edit</span></button>` : ''}
        </div>
        ${eventWordsHTML(e, off)}
        ${parishes.length > 1 ? `<h2 class="sec">Parishes</h2>${parishFold(parishes.length, `<div class="lists">${parishes.map(({ p: x, role }) => `<button class="lrow" type="button" data-parish="${esc(x.id)}">${avatar(x, 'sm')}
          <span class="ln"><b>${esc(x.name)}</b><small>${esc(role)}</small></span>${I.chev}</button>`).join('')}</div>`)}` : ''}
        ${!edits && p ? `<button class="wide-btn" type="button" data-suggest="" data-suggest-event="${esc(e.id)}" data-pid="${esc(p.id)}">Suggest an edit</button>` : ''}
        <div class="ev-cal-box">${calendarHTML(e, match)}</div>
        <div class="toolbar-space"></div>`;
  }
  /**
   * The place line's words (Kevin, 4 Dec 2026). At a parish's church, that
   * parish as a pill to tap — the host's own takes the place of the Parish
   * button — with a room in it ("Church Hall") and its address under it, a
   * tap copying the address; a
   * place of its own, its name over the rest of its address, the whole a
   * button that copies it. Markup, escaped; page-card.mjs whereHTML paints
   * the same.
   */
  function whereHTML(w) {
    const copy = `<i class="ev-addr-copy">${COPY_ICON}</i>`;
    const addressHTML = (a) => `<button class="ev-addr" type="button" data-copy-text="${esc(a)}" aria-label="${esc(`Copy the address: ${a}`)}"><small>${esc(a)}${copy}</small></button>`;
    if (w.kind === 'words') {
      const [head, ...rest] = w.words.split(',');
      const named = rest.length && !/\d/.test(head);
      return `<button class="ev-addr" type="button" data-copy-text="${esc(w.words)}" aria-label="${esc(`Copy the address: ${w.words}`)}">${named
        ? `<b>${esc(head.trim())}</b><small>${esc(rest.join(',').trim())}${copy}</small>` : `<span>${esc(w.words)}${copy}</span>`}</button>`;
    }
    const p = w.at;
    if (!p) return '';
    // Its address copies too, under the pill (Kevin, 11 Dec 2026).
    return `<button class="ev-pill" type="button" data-parish="${esc(p.id)}">${avatar(p, 'xs')}<b>${esc(p.name)}</b></button>${w.room ? `<small class="ev-room">${esc(w.room)}</small>` : ''}${p.address ? addressHTML(p.address) : ''}`;
  }
  /**
   * An event's words, in their box. Cancelled with a message, the message in
   * their place (Kevin, 4 Dec 2026: "show it in place of the description",
   * migration 044). Off with none, the words under the veil, which a tap
   * lifts: the veil is a label, and its box ticked hides it (next.css), so
   * the Worker's first paint opens the same way with no script
   * (worker/lib/page-card.mjs eventWordsHTML).
   */
  function eventWordsHTML(e, off) {
    const words = (t) => window.AgoraLinkify.linkify(t).replace(/\n/g, '<br>');
    if (e.status === 'cancelled' && e.cancel_note) return `<div class="ev-desc ev-cancel-note">${words(e.cancel_note)}</div>`;
    if (!e.description) return '';
    if (!off) return `<div class="ev-desc">${words(e.description)}</div>`;
    return `<div class="ev-desc off ${esc(e.status)}"><label class="off-veil"><input type="checkbox" hidden aria-label="Read the description"><span>${esc(OFF_SAYS[e.status] || off)}<small>Tap to read the description</small></span></label><div class="ev-desc-text">${words(e.description)}</div></div>`;
  }
  /**
   * Under an event's title, what a person needs to go (Kevin, 9 Nov 2026):
   * the day, the time, the place and what it is said in, a line each with
   * its sign, the day and the time brightest, the place free to wrap.
   * `where` is markup, already escaped.
   */
  function eventFactsHTML(when, where, langs) {
    return `<div class="ev-facts">
            <p class="ev-fact ev-day">${I.cal}<span>${esc(when.day)}</span></p>
            <p class="ev-fact ev-time">${I.clock}<span>${esc(when.time)}</span></p>
            ${where ? `<p class="ev-fact ev-where">${I.where}<span>${where}</span></p>` : ''}
            ${langs.length ? `<p class="ev-fact ev-langs">${I.chat}<span>${esc(langs.join(', '))}</span></p>` : ''}
          </div>`;
  }
  /** An event card's toolbar: its bookmark, its calendar, and its pencil for whoever may edit it. */
  function eventTools(e) {
    const rule = e.schedule_id != null;
    return bookmarkButton(e) + addDateButton(e) + (S.byId.has(e.parish_id) && may('event.edit', e.parish_id)
      ? `<button type="button" data-edit-event="${esc(e.id)}" aria-label="${rule ? 'Edit this date' : 'Edit this event'}">${I.pencil}</button>` : '');
  }
  function openEvent(id, { entry = true, match = null } = {}) {
    const e = findEvent(id);
    if (!e) {
      if (S.fetched.has(String(id))) return null;
      return fetchEvent(id).then(x => (x ? openEvent(id, { entry, match }) : null));
    }
    const p = S.byId.get(e.parish_id);
    // Its bookmark floats, as a parish's star does, and its pencil beside it.
    const html = `${glassBar(e.title, p ? p.name : '')}<div class="sheet-scroll">${eventBodyHTML(e, match)}</div>
      <div class="floatbar" role="toolbar">${eventTools(e)}</div>`;
    const el = pushSheet(html, 'event', { segs: match ? matchSegs(match, e.id) : segsFor({ eventId: e.id }), entry });
    el._event = e;
    el._match = match;
    widenCalendar(el);
  }
  /**
   * An open event card again, from the bundle as it now is. A date that has
   * gone (a deleted event, a service that has ended) takes its card with it.
   */
  function repaintEvent(el) {
    const e = findEvent(el._event.id);
    if (!e) {
      if (stack[stack.length - 1] === el) popSheet();
      return;
    }
    el._event = e;
    el._segs = el._match ? matchSegs(el._match, e.id) : segsFor({ eventId: e.id });
    const p = S.byId.get(e.parish_id);
    const bar = el.querySelector('.gtitle');
    if (bar) paint(bar, barTitle(e.title, p ? p.name : ''));
    // Where it differs only (paint): its poster stays on screen, and the card where it was scrolled to.
    paint(el.querySelector('.sheet-scroll'), eventBodyHTML(e, el._match));
    const tools = el.querySelector('.floatbar');
    if (tools) paint(tools, eventTools(e));
    fitLinks(el);
  }
  // ── Bookmarks (Save, Saved on the page) ───────────────────────────────

  /** An event card's bookmark: on for the date, or for its whole service. */
  function bookmarkButton(e) {
    const on = isBookmarked(e);
    return `<button class="bm${on ? ' on' : ''}" type="button" data-act="bookmark" aria-pressed="${on}" aria-label="${on ? 'Saved' : 'Save'}">${on ? I.bookmarkOn : I.bookmark}</button>`;
  }
  /**
   * A one-off is bookmarked with a tap. A date of a regular service asks
   * which: this date, or every date of the service, as the app's pair of
   * buttons did.
   */
  function bookmarkEvent(e) {
    const rid = ruleIdOf(e);
    const r = rid && S.rules.find(x => String(x.id) === rid);
    if (!r) {
      toast(toggleMark('event', e.id) ? 'Saved' : 'Removed from Saved');
      return afterMarks();
    }
    const html = `<div class="lay-head"><h2>Save</h2><button class="gbtn" type="button" data-act="close" aria-label="Close">${I.x}</button></div>
      <div class="sheet-scroll">
        <p class="lay-note">${esc(e.title)}</p>
        <div class="lists">
          <button class="lrow${isMarked('event', e.id) ? ' on' : ''}" type="button" data-mark="event" data-id="${esc(e.id)}">
            <span class="lic">${I.bookmark}</span><span class="ln"><b>${esc(dayLabel(local(e).date, true))}</b><small>This date</small></span><span class="lck">${I.check}</span></button>
          <button class="lrow${isMarked('rule', rid) ? ' on' : ''}" type="button" data-mark="rule" data-id="${esc(rid)}">
            <span class="lic">${I.bookmark}</span><span class="ln"><b>Every ${esc(WD_LONG[r.day_of_week])}, ${esc(clock(r.start_time))}</b><small>Every date of this service</small></span><span class="lck">${I.check}</span></button>
        </div>
        <div class="savecal" data-savecal></div>
      </div>`;
    pushSheet(html, 'mini');
  }
  /** After a bookmark changes: the cards that show one, and Your lists. */
  function afterMarks() {
    for (const el of stack) {
      if (el._event) { const b = el.querySelector('[data-act="bookmark"]'); if (b) b.outerHTML = bookmarkButton(el._event); }
      if (el.classList.contains('bookmarks')) paint(el.querySelector('.sheet-scroll'), bookmarksBodyHTML());
    }
    renderLists();
  }
  function bookmarksBodyHTML() {
    const { dates, rules } = bookmarked();
    const byDay = new Map();
    for (const e of dates) {
      const k = local(e).date;
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(e);
    }
    const days = [...byDay].map(([k, es]) => `<section class="sday" data-date="${k}"><h3 class="dh${weekdayOf(k) === 0 ? ' sun' : ''}"><span>${esc(dayLabel(k, true))}</span></h3>${es.map(e => eventRow(e)).join('')}</section>`).join('');
    // A service bookmarked whole: its line, and its parish, which opens.
    const services = rules.map(r => {
      const p = S.byId.get(r.parish_id);
      return `<button class="lrow" type="button" data-parish="${esc(r.parish_id)}">${avatar(p, 'sm')}
          <span class="ln"><b>${esc(r.title)}</b><small>${esc(`${WD_LONG[r.day_of_week]}s, ${clock(r.start_time)}`)} · ${esc(p ? p.name : '')}</small></span>${I.chev}</button>`;
    }).join('');
    return `<div ${lookAttrs(BOOKMARK_LOOK, 'chero')}>
          <span class="ckicker">Your list</span>
          <h1>Saved</h1>
          <div class="actions">
            <button class="abtn" type="button" data-act="savedcal" aria-haspopup="menu">${I.calAdd}<span>Add to calendar</span></button>
          </div>
          <p data-kept>${keptHTML()}</p>
        </div>
        ${services ? `<h2 class="sec">Services</h2><div class="lists">${services}</div>` : ''}
        <h2 class="sec">Calendar</h2>
        <div class="cu">${days || '<div class="tt-none sm">Nothing you saved is coming up.</div>'}</div>
        <div class="toolbar-space sm"></div>`;
  }
  function openBookmarks() {
    const el = pushSheet(`${glassBar('Saved', null, { share: false })}<div class="sheet-scroll">${bookmarksBodyHTML()}</div>`, 'bookmarks');
    // Its calendar's link asked for now, so the menu has it at the tap.
    if (S.who.signedIn) savedCalendarPath();
    return el;
  }

  // ── Notifications: what the admin panel's Asks held, as a card ────────
  //
  // Kevin, 25 Nov 2026: the panel is being retired for everybody but the
  // owner, so what waits on a person comes out of it into the app, a row in
  // the account menu and a card of its own. The same routes the panel's Asks
  // read and write (worker/routes/admin.mjs), each re-checking what this
  // account may do; the card asks only for what the account may see:
  //   People asking to keep a parish (claims), for the owner.
  //   Suggestions at the parishes this account may edit.
  //   Requests (the panel's asks; Kevin, 27 Nov 2026: "requests" on the page):
  //     every open one for the owner, who decides; your own for anybody else.
  //   At your parishes: another parish's event listed at yours, or holding
  //     one of your services (a contact's).
  //   Lately: what was decided, so a decision is not just a row vanishing.
  // A decline, a dismiss and an approve ask in the row itself, never in a
  // dialog (the form cards' rule): the row's buttons give way to the
  // question, with a box for the word the other person will read.

  const NOTES_LOOK = { tint: '#475569', glyph: I.bell };
  let notes = null;      // the last read: { claims, suggestions, asks, mine, notices }
  let noteAsk = null;    // the row asking: { key: 'claim:3', act: 'decline' }

  async function readNotes() {
    const get = (url) => fetch(url, { cache: 'no-store' }).then(r => (r.ok ? r.json() : [])).catch(() => []);
    const can = S.who.can;
    const [claims, suggestions, asks, mine, notices] = await Promise.all([
      can['people.manage'] ? get('/api/admin/claims') : [],
      can['parish.edit'] ? get('/api/admin/suggestions') : [],
      get('/api/admin/proposals'),
      get('/api/admin/proposals?mine=1'),
      get('/api/admin/parish-notices'),
      // What a suggestion changes, in words (suggestedHTML).
      can['parish.edit'] ? loadScript('/shared/suggested-change.js').catch(() => {}) : null,
    ]);
    const arr = (x) => (Array.isArray(x) ? x : []);
    notes = { claims: arr(claims), suggestions: arr(suggestions), asks: arr(asks), mine: arr(mine), notices: arr(notices) };
  }

  /** "3 hours ago", "yesterday", "12 Nov": when, for a row. SQLite's own times are UTC without a zone. */
  function agoWords(when) {
    if (!when) return '';
    const s = String(when);
    const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
    if (!Number.isFinite(ms)) return '';
    const min = Math.round((Date.now() - ms) / 60e3);
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    if (h < 24) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
    const d = Math.round(h / 24);
    if (d === 1) return 'yesterday';
    if (d < 7) return `${d} days ago`;
    const at = new Date(ms);
    return `${at.getDate()} ${MON[at.getMonth()]}`;
  }

  // What each act asks first, in the row: a question, and whether it takes a
  // word for the other person. Anything not here happens at the tap.
  const NOTE_ASKS = {
    claim: {
      // At once: they signed in to ask, and Access keeps them signed in for a month.
      approve: (k) => ({ q: `Approve? ${k.email} can edit ${k.parish_name || 'the parish'} (its details, service times and events) from their next visit, signed in as that address.${S.who.mail ? ' They will get an email saying so.' : ' Nothing tells them, so let them know.'}`, go: 'Approve' }),
      decline: () => ({ q: S.who.mail ? 'Why not? It goes to them in the email saying so.' : 'Why not? It is kept with their request.', go: 'Decline', word: true }),
    },
    sugg: {
      dismiss: (x) => ({ q: x.whatsapp ? 'Why not? It is kept with the suggestion. They sent it on WhatsApp, so write back there if they should know.' : 'Why not? They will see this.', go: 'Dismiss', word: true }),
    },
    ask: {
      approve: (p) => ({ q: `Approve? ${p.summary}`, go: 'Approve' }),
      decline: () => ({ q: 'Why not? The person who asked will see this.', go: 'Decline', word: true }),
    },
    notice: {
      out: () => ({ q: 'Take your parish out of their event? Their event stays as it is, and any service of yours it held comes back.', go: 'Take it out' }),
    },
  };

  /** One row: what it is, what was said, who and when, then what can be done, or the question an act asks. */
  function noteRow(kind, id, { what, said = [], more = '', meta = '', acts = [], done = '', then = '', item = null, parish = null, pics = [] }) {
    const key = `${kind}:${id}`;
    const asking = !done && noteAsk && noteAsk.key === key ? noteAsk : null;
    const ask = asking && NOTE_ASKS[kind] && NOTE_ASKS[kind][asking.act] ? NOTE_ASKS[kind][asking.act](item) : null;
    const p = parish && S.byId.get(parish);
    const btn = (a) => (a.parish
      ? `<button class="abtn" type="button" data-parish="${esc(a.parish)}">${esc(a.label)}</button>`
      : `<button class="abtn${a.primary ? ' primary' : ''}" type="button" data-nt-do="${a.act}">${esc(a.label)}</button>`);
    return `<div class="nt${done ? ' nt-done' : ''}" data-nt="${kind}" data-nt-id="${esc(String(id))}">
        <div class="nt-what">${p ? avatar(p, 'xs') : ''}<b>${esc(what)}</b></div>
        ${said.filter(Boolean).map(x => `<p class="nt-said">${x}</p>`).join('')}${more}
        ${pics.length ? `<div class="nt-pics">${pics.map((src, i) => `<a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="${i ? 'Another of their pictures' : 'Their poster'}" loading="lazy"></a>`).join('')}</div>` : ''}
        ${meta ? `<p class="nt-meta">${meta}</p>` : ''}
        ${done ? `<p class="nt-meta nt-status">${done}</p>${then}`
          : ask ? `<div class="nt-ask"><p>${esc(ask.q)}</p>
              ${ask.word ? '<textarea class="nt-word" rows="2" maxlength="1000" aria-label="Your word to them"></textarea>' : ''}
              <div class="nt-acts"><button class="abtn primary${ask.word ? ' warn' : ''}" type="button" data-nt-do="${asking.act}" data-nt-sure>${esc(ask.go)}</button><button class="abtn" type="button" data-nt-do="cancel">Cancel</button></div></div>`
          : acts.length ? `<div class="nt-acts">${acts.map(btn).join('')}</div>` : ''}
      </div>`;
  }
  const quoted = (t) => `“${esc(t)}”`;
  /** What a suggestion's words change on the event it was made from, as Claude read them (suggestion-read.mjs). */
  function suggestedHTML(x) {
    const c = x.changes, G = window.AgoraSuggested;
    if (!x.event_id || !c || !G) return '';
    const note = (t) => (t ? `<p class="nt-said">${esc(t)}</p>` : '');
    return `${c.what === 'cancelled' ? note('They say it is cancelled.') : G.listHTML(c)}${c.every ? note('For every date, not only this one.') : ''}${note(c.left)}`;
  }
  const openInPeople = (email) => `<div class="nt-acts"><a class="abtn" href="/admin#people/${encodeURIComponent(email)}">Open in People</a></div>`;
  const decidedWords = (status, by, note) => `<b>${esc(status[0].toUpperCase() + status.slice(1))}</b>${by ? ` by ${esc(by)}` : ''}${note ? ` · ${quoted(note)}` : ''}`;

  function notesBodyHTML() {
    const head = `<div ${lookAttrs(NOTES_LOOK, 'chero')}>
          <span class="ckicker">Your account</span>
          <h1>Notifications</h1>
          <p>What is waiting for you at the parishes you keep.</p>
        </div>`;
    if (!notes) return `${head}<div class="tt-none nt-none">Looking…</div>`;
    const { claims, suggestions, asks, mine, notices } = notes;
    const decider = !!S.who.can['people.manage'];
    const secs = [];

    const openClaims = claims.filter(k => k.status === 'open');
    if (openClaims.length) secs.push(['People asking to keep a parish', openClaims.map(k => noteRow('claim', k.id, {
      item: k, parish: k.parish_id, what: k.summary, said: [k.note && quoted(k.note)],
      meta: `${esc(k.email)}${k.phone ? ` · ${esc(k.phone)}` : ''} · ${agoWords(k.created_at)}`,
      acts: [{ act: 'approve', label: 'Approve', primary: true }, { act: 'decline', label: 'Decline' }],
    }))]);

    const openSugg = suggestions.filter(x => x.status === 'open');
    const whenOf = (x) => [x.date ? dayLabel(x.date, true) : '', [x.start_time, x.end_time].filter(Boolean).map(clock).join('–'), x.place || ''].filter(Boolean).join(' · ');
    // A suggested event's own words, its day and time on the line under them
    // as the page says them, rather than the panel's "2026-12-18 19:00".
    const suggWhat = (x) => (x.kind === 'event'
      ? `${x.name || (x.whatsapp ? 'Somebody on WhatsApp' : 'Somebody')} suggests an event at ${x.parish_name || x.parish_id}: ${x.title || 'see their poster'}.`
      : x.summary);
    if (openSugg.length) secs.push(['Suggestions', openSugg.map(x => noteRow('sugg', x.id, {
      item: x, parish: x.parish_id, what: suggWhat(x),
      said: [x.kind === 'event' && whenOf(x) && esc(whenOf(x)), x.body && quoted(x.body),
        x.link && `<a href="${esc(x.link)}" target="_blank" rel="noopener nofollow">${esc(x.link)}</a>`],
      more: suggestedHTML(x),
      pics: x.poster_path ? [x.poster_path, ...(x.images || [])] : [],
      meta: `${x.whatsapp ? `On WhatsApp, <a href="${esc(x.whatsapp.url)}" target="_blank" rel="noopener">${esc(x.whatsapp.phone)}</a>` : esc(x.email || '')} · ${agoWords(x.created_at)}`,
      acts: [
        // Made from an event's card: that event's form, with what they say
        // filled in, and the event itself (Kevin, 23 Dec 2026).
        ...(x.event_id ? [...(may('event.edit', x.parish_id) ? [{ act: 'review', label: 'Review change', primary: true }] : []), { act: 'event', label: 'Open the event' }] : []),
        ...(x.kind === 'event' && may('event.edit', x.parish_id) ? [{ act: 'draft', label: 'Start a draft', primary: true }] : []),
        // The poster they sent with it may be a new event's all the same.
        ...(x.event_id && x.poster_path && may('event.edit', x.parish_id) ? [{ act: 'draft', label: 'Start a draft' }] : []),
        // Sent from a phone nobody has linked, which may be this person's
        // own: forwarded before they linked it (lib/phone-links.mjs).
        // The owner, who keeps People, says whose it is instead, themselves
        // among them.
        ...(x.whatsapp && !x.whatsapp.linked && S.who.can['people.manage'] ? [{ act: 'whose', label: 'Whose phone?' }]
          : x.whatsapp && !x.whatsapp.linked && S.who.whatsapp.ready && S.who.can['event.edit'] ? [{ act: 'phone', label: 'This is my phone' }] : []),
        { act: 'done', label: 'Done', primary: x.kind !== 'event' && !x.event_id },
        { act: 'dismiss', label: 'Dismiss' },
        ...(S.byId.has(x.parish_id) && !x.event_id ? [{ parish: x.parish_id, label: 'Open the parish' }] : []),
      ],
    }))]);

    // An owner decides every open ask; anybody else sees their own waiting.
    const openAsks = decider ? asks.filter(a => a.status === 'open') : mine.filter(a => a.status === 'open');
    if (openAsks.length) secs.push([decider ? 'Requests' : 'Your requests', openAsks.map(a => noteRow('ask', a.id, {
      item: a, parish: S.byId.has(a.subject) ? a.subject : null, what: a.summary || 'This request cannot be read, so it cannot be approved.',
      said: [a.reason && quoted(a.reason)],
      meta: `${a.mine ? 'You asked' : `Asked by ${esc(a.proposedBy || 'somebody')}`} · ${agoWords(a.createdAt)}`,
      acts: [
        ...(decider && a.summary ? [{ act: 'approve', label: 'Approve', primary: true }, { act: 'decline', label: 'Decline' }] : []),
        ...(a.mine ? [{ act: 'withdraw', label: 'Withdraw' }] : []),
      ],
    }))]);

    if (notices.length) secs.push(['At your parishes', notices.map(n => noteRow('notice', `${n.parish_id}|${n.event_id}`, {
      item: n, parish: n.parish_id, what: n.detail,
      meta: n.seen ? '' : '<b class="nt-new">New</b>',
      acts: [{ act: 'out', label: 'Take my parish out' }, ...(n.seen ? [] : [{ act: 'read', label: 'Mark read' }])],
    }))]);

    // Lately: what was decided, newest first, a few of each.
    const lately = [
      // Who sent it stays once it is decided: that is when the owner thinks of
      // giving them a role, and their entry in People is where (Kevin, 23 Dec
      // 2026). A source's own suggestion has no address to show.
      ...suggestions.filter(x => x.status !== 'open' && x.status !== 'withdrawn').slice(0, 5)
        .map(x => {
          const email = !x.whatsapp && String(x.email || '').includes('@') ? x.email : '';
          return { at: x.decided_at, html: noteRow('sugg', x.id, {
            parish: x.parish_id, what: suggWhat(x), done: decidedWords(x.status, x.decided_by, x.decision_note),
            meta: x.whatsapp ? `On WhatsApp, <a href="${esc(x.whatsapp.url)}" target="_blank" rel="noopener">${esc(x.whatsapp.phone)}</a>` : esc(email),
            then: email && decider ? openInPeople(email) : '',
          }) };
        }),
      // An approved claim is somebody in People now: their row, a tap away,
      // where their WhatsApp number is linked (Kevin, 14 Dec 2026).
      ...claims.filter(k => k.status !== 'open').slice(0, 5)
        .map(k => ({ at: k.decided_at, html: noteRow('claim', k.id, { parish: k.parish_id, what: k.summary, done: decidedWords(k.status, k.decided_by, k.decision_note),
          then: k.status === 'approved' ? openInPeople(k.email) : '' }) })),
      ...mine.filter(a => a.status !== 'open').slice(0, 5)
        .map(a => ({ at: a.decidedAt, html: noteRow('ask', a.id, { what: a.summary || a.capability, done: decidedWords(a.status, a.decidedBy, a.decisionNote) }) })),
    ].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    if (lately.length) secs.push(['Lately', lately.map(l => l.html)]);

    if (!secs.length) return `${head}<div class="tt-none nt-none">Nothing is waiting for you.</div><div class="toolbar-space sm"></div>`;
    return `${head}${secs.map(([t, rows]) => `<h2 class="sec">${esc(t)}</h2><div class="nts">${rows.join('')}</div>`).join('')}<div class="toolbar-space sm"></div>`;
  }
  function paintNotes() {
    for (const el of stack) if (el.classList.contains('notes')) paint(el.querySelector('.sheet-scroll'), notesBodyHTML());
  }
  /** The account menu's Notifications: the card at once, its rows once they are read. */
  function openNotes() {
    noteAsk = null;
    const el = pushSheet(`${glassBar('Notifications', null, { share: false })}<div class="sheet-scroll">${notesBodyHTML()}</div>`, 'notes');
    readNotes().then(paintNotes);
    return el;
  }

  /** The event a suggestion was made from, wherever it is now; said when it is gone. */
  async function suggestedEvent(x) {
    const e = findEvent(x.event_id) || await fetchEvent(x.event_id);
    if (!e) toast('That event is no longer on the site.');
    return e;
  }
  /** Review change: the event's own form, with what they say filled in. Read first, if nobody has. */
  async function reviewChange(x, b) {
    const row = b.closest('[data-nt]'), label = b.textContent;
    const still = (on) => { for (const el of row.querySelectorAll('button')) el.disabled = on; };
    still(true);
    try {
      if (!(await suggestedEvent(x))) return;
      if (!x.changes) {
        b.textContent = 'Reading…';
        const r = await fetch(`/api/admin/suggestions/${x.id}/read`, { method: 'POST' }).then(res => (res.ok ? res.json() : null)).catch(() => null);
        if (r && r.changes) x.changes = r.changes;
      }
      await edit('editEvent', x.event_id, { suggestion: x });
    } finally {
      still(false);
      b.textContent = label;
      paintNotes();
    }
  }
  /** The form's word that a suggestion has been acted on: Done, for everybody who sees it. */
  async function settleSuggestion(id) {
    const r = await fetch(`/api/admin/suggestions/${id}/decide`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'done', note: 'The event’s page has been updated.' }),
    }).catch(() => null);
    await Promise.all([readNotes(), checkSignIn()]);
    paintNotes();
    return !!(r && r.ok);
  }

  /** A row's button: ask first where NOTE_ASKS says to, then do it, and read everything again. */
  async function noteAct(b) {
    const row = b.closest('[data-nt]');
    if (!row || !notes) return;
    const kind = row.dataset.nt, id = row.dataset.ntId, act = b.dataset.ntDo;
    if (act === 'cancel') { noteAsk = null; paintNotes(); return; }
    if (kind === 'sugg' && act === 'phone') {
      const x = notes.suggestions.find(s => String(s.id) === id);
      if (x && x.whatsapp) openPhoneCard({ phone: x.whatsapp.phone });
      return;
    }
    if (kind === 'sugg' && act === 'whose') {
      const x = notes.suggestions.find(s => String(s.id) === id);
      if (x && x.whatsapp) openWhoseCard(x);
      return;
    }
    if (kind === 'sugg' && (act === 'review' || act === 'event')) {
      const x = notes.suggestions.find(s => String(s.id) === id);
      if (!x) return;
      if (act === 'review') reviewChange(x, b);
      else if (await suggestedEvent(x)) openEvent(x.event_id);
      return;
    }
    if (NOTE_ASKS[kind] && NOTE_ASKS[kind][act] && !('ntSure' in b.dataset)) {
      noteAsk = { key: `${kind}:${id}`, act };
      paintNotes();
      const box = row.isConnected && row.querySelector('.nt-word');
      if (box) box.focus();
      return;
    }
    const wordBox = row.querySelector('.nt-word');
    const word = wordBox ? wordBox.value.trim() || null : null;
    for (const x of row.querySelectorAll('button')) x.disabled = true;
    const post = (url, body) => fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    }).then(async r => ({ ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) })).catch(() => ({ ok: false, body: {} }));
    let r, said = '', changed = false, then = null;
    if (kind === 'claim') {
      r = await post(`/api/admin/claims/${id}/decide`, { decision: act, note: word });
      const told = r.body.mailed ? ', and emailed them' : '';
      said = act === 'approve' ? (r.body.grant === 'none' ? `Approved: they could already edit it${told}` : `Approved: added to People${told}`) : `Declined${told}`;
    } else if (kind === 'sugg' && act === 'draft') {
      r = await post(`/api/admin/suggestions/${id}/draft`);
      if (r.ok) then = () => openDraft(r.body.id, r.body.parish_id);
      said = 'A draft, for you to check and publish';
    } else if (kind === 'sugg') {
      r = await post(`/api/admin/suggestions/${id}/decide`, { decision: act, note: word });
      said = act === 'done' ? 'Marked done' : 'Dismissed';
    } else if (kind === 'ask' && act === 'withdraw') {
      r = await post(`/api/admin/proposals/${id}/withdraw`);
      said = 'Withdrawn';
    } else if (kind === 'ask') {
      r = await post(`/api/admin/proposals/${id}/decide`, { decision: act, note: word });
      said = act === 'approve' ? 'Approved and done' : 'Declined';
      changed = act === 'approve';
    } else if (kind === 'notice') {
      const [pid, ev] = id.split('|');
      const eventId = /^\d+$/.test(ev) ? Number(ev) : ev;
      if (act === 'out') {
        r = await post(`/api/admin/parishes/${encodeURIComponent(pid)}/withdraw`, { event_id: eventId });
        said = r.body.restored ? `Taken out: ${r.body.restored} of your services back` : 'Taken out';
        changed = true;
      } else {
        r = await post('/api/admin/parish-notices/seen', { parish_id: pid, event_id: eventId });
        said = '';
      }
    }
    if (!r || !r.ok) {
      toast((r && r.body && r.body.error) || 'That did not go through. Try again.');
      for (const x of row.querySelectorAll('button')) x.disabled = false;
      return;
    }
    noteAsk = null;
    if (said) toast(said);
    // The dot and the menu's words, and the rows, as they are now.
    await Promise.all([readNotes(), checkSignIn()]);
    paintNotes();
    if (changed) reload().catch(() => {});
    if (then) then();
  }

  // ── Add to calendar ───────────────────────────────────────────────────
  //
  // Saved is the home for subscriptions (Kevin, 19 Nov 2026): one calendar a
  // person, collected by Save, never one per service. So:
  //   An event card adds THAT date, a file the phone's calendar opens once.
  //   Every week of a service is Save: the date's menu offers "Every Sunday",
  //   which saves it into the Saved calendar (/saved/<token>.ics).
  //   A list of parishes, Favourites or one of your own, is a calendar of its
  //   own that follows the list (/saved/<token>/<list>.ics).
  //   A parish's own link (/sgr.ics) is for a poster or a QR code, for people
  //   who never open the app; asked for here, Favourites or a list comes first.
  // Every one of them is the lens's dates (worker/routes/calendar.mjs).

  const UA = navigator.userAgent || '';
  // An iPad says it is a Mac; a Mac has no touch screen.
  const APPLE = /iPhone|iPad|iPod|Macintosh/.test(UA);
  const ANDROID = /Android/.test(UA);
  /** '2026-11-22T23:30:00.000Z' → '20261122T233000Z', as a calendar writes a time. */
  const calStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  /** As the .ics says it (lib/ics.mjs): its own end, else the 90 minutes of a Liturgy. */
  const calEnd = (e) => {
    const start = Date.parse(e.start_utc), end = e.end_utc ? Date.parse(e.end_utc) : NaN;
    return end > start ? end : start + 90 * 60000;
  };
  /** Where, in words a calendar's location line takes: a place of its own, the church, or the parish. */
  function calWhere(e) {
    return window.AgoraPlaces.calendarText(window.AgoraPlaces.whereOf(e, (id) => S.byId.get(id)));
  }
  /** A date a calendar wants: on, and not over. */
  const addable = (e) => !tombOf(e) && e.status !== 'hidden' && calEnd(e) > Date.now();
  function addDateButton(e) {
    return addable(e) ? `<button type="button" data-act="adddate" aria-haspopup="menu" aria-label="Add this date to your calendar">${I.calAdd}</button>` : '';
  }
  const calRow = (attrs, title, note) =>
    `<a class="pm-row" role="menuitem" ${attrs}>${I.cal}<span class="pm-t"><b>${esc(title)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span></a>`;
  /** The phone's own calendar first: Apple's on an Apple, Google's on an Android. */
  const calOrder = (apple, google, rest) => (ANDROID ? [google, apple, ...rest] : APPLE ? [apple, google, ...rest] : [google, apple, ...rest]).join('');
  const menuNote = (title, says) => `<div class="pm-note wa-link"><b>${esc(title)}</b><span>${esc(says)}</span></div>`;

  /**
   * One date into a calendar: its .ics to open, or Google's own add page.
   * A date of a regular service also offers every week of it, which is Save.
   */
  function openAddDate(btn, e) {
    const file = `/${e.id}.ics`;
    const title = e.feast && e.feast !== e.title ? `${e.title} — ${e.feast}` : e.title;
    const g = new URLSearchParams({
      action: 'TEMPLATE', text: title || 'Event',
      dates: `${calStamp(Date.parse(e.start_utc))}/${calStamp(calEnd(e))}`,
      location: calWhere(e),
      details: [e.description, `${location.origin}/${e.id}`].filter(Boolean).join('\n\n'),
    });
    const rid = ruleIdOf(e);
    const r = rid && S.rules.find(x => String(x.id) === rid);
    const on = r && isMarked('rule', rid);
    const series = r ? `<div class="pm-sep"></div>
      <button class="pm-row" role="menuitem" type="button" data-act="cal-series" data-id="${esc(rid)}">${on ? I.bookmarkOn : I.bookmark}<span class="pm-t"><b>Every ${esc(WD_LONG[r.day_of_week])}</b><small>${on ? 'Saved, so it is in your Saved calendar' : 'Save it into your Saved calendar'}</small></span></button>` : '';
    openMenu(btn, `<div class="pm-note">This date only</div>${calOrder(
      calRow(`href="${esc(file)}"`, 'Apple Calendar', 'iPhone, iPad and Mac'),
      calRow(`href="https://calendar.google.com/calendar/render?${esc(g.toString())}" target="_blank" rel="noopener"`, 'Google Calendar', ''),
      [calRow(`href="${esc(file)}" download`, 'Outlook or another', 'A file your calendar opens')],
    )}${series}`);
  }

  /** A subscription's menu: what it is (`head`), then the phone's calendars and the link itself. */
  function subscribeMenu(btn, { head, https, name, copyNote = 'For another calendar app' }) {
    const webcal = https.replace(/^https?:/, 'webcal:');
    openMenu(btn, `${head}${calOrder(
      calRow(`href="${esc(webcal)}"`, 'Apple Calendar', 'iPhone, iPad and Mac'),
      calRow(`href="https://calendar.google.com/calendar/r?cid=${esc(encodeURIComponent(webcal))}" target="_blank" rel="noopener"`, 'Google Calendar', 'Google looks again about once a day'),
      [calRow(`href="https://outlook.live.com/calendar/0/addfromweb?url=${esc(encodeURIComponent(https))}&amp;name=${esc(encodeURIComponent(name))}" target="_blank" rel="noopener"`, 'Outlook', ''),
        `<button class="pm-row" role="menuitem" type="button" data-act="cal-copy" data-url="${esc(https)}">${I.link}<span class="pm-t"><b>Copy link</b><small>${esc(copyNote)}</small></span></button>`],
    )}`);
  }
  /**
   * Signed out: a calendar that follows what you keep is the account's. Kept
   * in this browser alone, nothing a calendar app fetches could know it.
   */
  function signInForCalendar(btn, what) {
    openMenu(btn, `${menuNote('Sign in first', `${what} lives on your account, so it keeps up as you change things. What you kept here comes with you.`)}
      <a class="pm-row" role="menuitem" href="${esc(signInHref())}" data-sign-in>${I.signIn}<span class="pm-t"><b>Sign in</b></span></a>`);
  }

  // The account's calendar link, asked for once a page.
  let savedCal = null;
  function savedCalendarPath() {
    if (!savedCal) {
      savedCal = fetch('/api/admin/saved/calendar', { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : null)).then(j => (j && j.path) || null).catch(() => null);
      savedCal.then(p => { if (!p) savedCal = null; });   // asked again next time
    }
    return savedCal;
  }
  /** The account's link, with what is kept here sent first: a calendar app may fetch it at once. */
  async function accountCalendar() {
    await flushSaved();
    const path = await savedCalendarPath();
    if (!path) toast('Could not get your calendar. Try again.');
    return path;
  }

  /** The Saved card's calendar: one subscription that follows what you save. */
  async function openSavedCalendar(btn) {
    if (!S.who.signedIn) return signInForCalendar(btn, 'Your Saved calendar');
    const path = await accountCalendar();
    if (!path) return;
    subscribeMenu(btn, {
      head: menuNote('One calendar of what you save', 'It keeps up as you save and remove things. The link is yours alone.'),
      https: location.origin + path, name: 'Saved · orthodoxy.au',
    });
  }
  /**
   * In the Save sheet, the moment a whole service is saved: the Saved
   * calendar's links right there, so nobody has to go to the Saved card for
   * them (Kevin, 20 Nov 2026).
   */
  async function offerSavedCalendar(box) {
    const row = (attrs, icon, title, note) =>
      `<a class="lrow" ${attrs}><span class="lic">${icon}</span><span class="ln"><b>${esc(title)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span></a>`;
    if (!S.who.signedIn) {
      paint(box, `<p class="lay-note">It is in your Saved list. Sign in, and Saved becomes one calendar on your phone that keeps up with everything you save.</p>
        <div class="lists">${row(`href="${esc(signInHref())}" data-sign-in`, I.signIn, 'Sign in', '')}</div>`);
      return;
    }
    const path = await accountCalendar();
    if (!path || !box.isConnected) return;
    const https = location.origin + path, webcal = https.replace(/^https?:/, 'webcal:');
    paint(box, `<p class="lay-note">It is in your Saved calendar. Add that to your phone's calendar once, and everything you save comes with it.</p>
      <div class="lists">${calOrder(
        row(`href="${esc(webcal)}"`, I.calAdd, 'Apple Calendar', 'iPhone, iPad and Mac'),
        row(`href="https://calendar.google.com/calendar/r?cid=${esc(encodeURIComponent(webcal))}" target="_blank" rel="noopener"`, I.calAdd, 'Google Calendar', 'Google looks again about once a day'),
        [row(`href="https://outlook.live.com/calendar/0/addfromweb?url=${esc(encodeURIComponent(https))}&amp;name=${esc(encodeURIComponent('Saved · orthodoxy.au'))}" target="_blank" rel="noopener"`, I.calAdd, 'Outlook', ''),
          `<button class="lrow" type="button" data-act="cal-copy" data-url="${esc(https)}"><span class="lic">${I.link}</span><span class="ln"><b>Copy link</b><small>For another calendar app</small></span></button>`],
      )}</div>`);
  }
  /** A list's calendar, Favourites ('fav') or one of your own: its parishes, following the list. */
  async function openListCalendar(btn, listId) {
    const l = listId === 'fav' ? { name: 'Favourites' } : userLists().find(x => x.id === listId);
    if (!l) return;
    if (!S.who.signedIn) return signInForCalendar(btn, listId === 'fav' ? 'Your Favourites calendar' : `The calendar of “${l.name}”`);
    const path = await accountCalendar();
    if (!path) return;
    subscribeMenu(btn, {
      head: menuNote(listId === 'fav' ? 'One calendar of your Favourites' : `One calendar of “${l.name}”`,
        'Every service and event at its parishes. It follows the list as you change it. The link is yours alone.'),
      https: location.origin + path.replace(/\.ics$/, `/${listId}.ics`), name: `${l.name} · orthodoxy.au`,
    });
  }
  /**
   * A parish's own calendar is a link for anyone, for a poster or a QR code.
   * Asked for here, one calendar for all your parishes comes first: Favourites,
   * or a list (Kevin, 19 Nov 2026).
   */
  function openParishCalendar(btn, pid) {
    const p = S.byId.get(pid);
    if (!p) return;
    const head = `${menuNote('One calendar for all your parishes', `Add ${p.name} to Favourites or a list, then add that to your calendar.`)}
      ${isFav(pid)
        ? `<button class="pm-row" role="menuitem" type="button" data-act="cal-list" data-id="fav">${I.starOn}<span class="pm-t"><b>Your Favourites calendar</b><small>${esc(p.name)} is in it</small></span></button>`
        : `<button class="pm-row" role="menuitem" type="button" data-act="cal-fav" data-pid="${esc(pid)}">${I.star}<span class="pm-t"><b>Add to Favourites</b><small>And add Favourites to your calendar</small></span></button>`}
      <button class="pm-row" role="menuitem" type="button" data-act="addlist">${I.list}<span class="pm-t"><b>Add to a list</b><small>Then add the list to your calendar</small></span></button>
      <div class="pm-sep"></div>
      <div class="pm-note">Or ${esc(p.name)} alone</div>`;
    subscribeMenu(btn, {
      head, https: `${location.origin}${pathOf(segsFor({ parish: p }))}.ics`,
      name: `${p.name} · orthodoxy.au`, copyNote: 'For a poster or a QR code',
    });
  }

  /** A card's parishes made a list of yours, with what the card asks of them. */
  function listFrom(c, ids = c.ids) {
    // Named for what it holds ("English Antiochian parishes in Sydney"),
    // never "64 parishes in Sydney" twice over for two different views.
    const l = newList(c.name || c.title);
    // Its parishes, and what its card asks of them (/feast), which its
    // card opens with and its pills say (Kevin, 2 Nov 2026).
    const ls = userLists(); const mine = ls.find(x => x.id === l.id); mine.ids = ids.slice(); mine.filters = whatPath(c.f || {}); writeLS(LISTS, ls);
    renderLists();
    toast(`Saved “${l.name}” to your lists`);
    return l;
  }
  // The most parishes one calendar holds (worker/routes/calendar.mjs MAX_PARISHES).
  const CAL_PARISHES = 40;
  /** Can a card's Calendar be subscribed to: a parish's, a list's, or one of few enough parishes to be a list? */
  const subscribable = (el) => {
    if (!el._coll) return !!el.dataset.pid;
    const n = cardParishes(el).length;
    return !!el._coll.listId || (n > 0 && n <= CAL_PARISHES);
  };
  /**
   * A card's calendar, from its Calendar's menu (Kevin, 25 Dec 2026): a
   * parish's and a list's as their own buttons have them. Any other card's
   * parishes are made a list first, since what is subscribed to is what a
   * person keeps.
   */
  function subscribeCard(btn, el) {
    const c = el._coll;
    if (!c) return openParishCalendar(btn, el.dataset.pid);
    if (c.listId) return openListCalendar(btn, c.listId);
    const n = cardParishes(el).length;
    openMenu(btn, `${menuNote('One calendar for all your parishes', `Make a list of ${n === 1 ? 'this one' : `these ${n}`}, and its calendar keeps up as you change the list.`)}
      <button class="pm-row" role="menuitem" type="button" data-act="cal-newlist">${I.list}<span class="pm-t"><b>Create list</b><small>And add it to your calendar</small></span></button>`);
  }

  /**
   * A poster, as big as the screen allows: a tap, or Escape, puts it away.
   * Copy and Share hand over the picture itself. Safari's own long press on
   * the image often hands over its address instead, and pasting that gives a
   * link, so these two are the sure way to the image.
   *
   * Several pictures (shared/posters.js) are a gallery here too, opened at
   * the one tapped (`at`): a swipe, an arrow or ← → moves between them, the
   * dots say where, and Copy and Share are of the one showing.
   */
  function openPoster(value, at = 0) {
    const P = window.AgoraPosters;
    const pics = P.list(value);
    if (!pics.length) return;
    const many = pics.length > 1;
    const el = document.createElement('div');
    el.className = `poster-view${many ? ' is-gallery' : ''}`;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', many ? `Poster, ${pics.length} pictures` : 'Poster');
    const canCopy = !!(navigator.clipboard && navigator.clipboard.write && window.ClipboardItem);
    el.innerHTML = `${many ? P.galleryHTML(value, { cls: 'pg-view', keep: false, link: false }) : `<img src="${esc(pics[0])}" alt="">`}<button class="gbtn" type="button" aria-label="Close">${I.x}</button>
      <div class="poster-acts">
        ${canCopy ? '<button class="pbtn" type="button" data-pv="copy">Copy image</button>' : ''}
        ${navigator.share ? `<button class="pbtn" type="button" data-pv="share">${I.share}<span>Share</span></button>` : ''}
      </div>`;
    const g = many ? el.querySelector('.pg') : null;
    const shown = () => pics[g ? P.indexOf(g) : 0];
    // Fetched now, so Share has the file at the tap: Safari lets a share go
    // only straight from the tap, not after a wait for the network. In a
    // gallery, the one showing, fetched as it comes into view.
    const blobs = new Map(), files = new Map();
    const fetchOne = (src) => {
      if (!blobs.has(src)) {
        const b = fetch(src).then(r => (r.ok ? r.blob() : null)).catch(() => null);
        blobs.set(src, b);
        b.then(x => { if (x) files.set(src, new File([x], `poster.${/png/.test(x.type) ? 'png' : 'jpg'}`, { type: x.type || 'image/jpeg' })); });
      }
      return blobs.get(src);
    };
    fetchOne(pics[Math.min(Math.max(0, at), pics.length - 1)]);
    // A clipboard takes PNG everywhere; a JPEG only in some browsers.
    const png = (src) => fetchOne(src).then(b => new Promise((ok, no) => {
      if (!b) return no(new Error('no image'));
      const img = new Image();
      const url = URL.createObjectURL(b);
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        c.toBlob(x => (x ? ok(x) : no(new Error('no png'))), 'image/png');
      };
      img.onerror = () => { URL.revokeObjectURL(url); no(new Error('no image')); };
      img.src = url;
    }));
    const close = () => { el.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); close(); return; }
      if (g && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
        ev.stopPropagation();
        ev.preventDefault();
        P.go(g, P.indexOf(g) + (ev.key === 'ArrowRight' ? 1 : -1));
      }
    };
    el.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-pv]');
      if (!b) return close();
      ev.stopPropagation();
      const src = shown();
      try {
        if (b.dataset.pv === 'copy') {
          // The item is made in the tap, its picture filled in after (Safari's rule).
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': png(src) })]);
          toast('Image copied');
        } else if (files.get(src) && navigator.canShare && navigator.canShare({ files: [files.get(src)] })) {
          await navigator.share({ files: [files.get(src)] });
        } else {
          await navigator.share({ url: new URL(src, location.href).href });
        }
      } catch (e) {
        if (b.dataset.pv === 'copy') toast('Could not copy the image');
      }
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(el);
    if (g) {
      P.go(g, at, false);
      P.sync(g);
      g.querySelector('.pg-track').addEventListener('scroll', () => fetchOne(shown()), { passive: true });
    }
  }

  /** Every open card, redrawn. */
  function repaintSheets() {
    for (const el of [...stack]) {
      if (el.classList.contains('parish')) repaintParish(el);
      else if (el.classList.contains('event')) repaintEvent(el);
    }
  }

  // ── Filters: the app's pills, behind a button beside the chips ─────────
  //
  // The app's toolbar pills (app.css .mode-bar-pill), laid out in rows that
  // open under the button rather than on a screen of their own: the map and
  // the chips stay in sight, and every tap applies. Tapping a pill that is on
  // turns it off, so no row needs an "Any". A language wears its "only" once
  // chosen.
  //
  // What: a line per kind, its name and then every type it holds, each in
  // its roundel's colour, all in sight (no compact roundels to open). One of
  // them at a time: Services lights everything it covers, as Prayer does the
  // prayer services, so what a kind matches is plain before it is narrowed.

  const KIND_NAMES = { services: 'Services', talks: 'Talks', socials: 'Socials' };
  const KIND_SUBS = { services: ['liturgy', 'prayer', 'feast'], talks: ['bible-study'], socials: ['social', 'youth'] };
  /** The type a sub-kind's colour is: Bible studies are a talk's. */
  const subColorOf = (id) => (id === 'bible-study' ? 'talk' : id);
  /** A sub-kind's name. Bible studies are Talks' one, and a title, not a type. */
  const kindSubLabel = (id) => (id === 'bible-study' ? 'Bible Studies' : kindLabel(id));
  // The services a link can name that are not a kind's own: Services' prayers, by name.
  const PANEL_SERVICES = ['vespers', 'matins', 'paraklesis', 'compline', 'confession'];
  const REGIONS = ['nsw', 'vic', 'qld', 'wa', 'sa', 'tas', 'act', 'nt', 'nz'];
  const regionShort = (slug) => (REGIONS.includes(slug) ? slug.toUpperCase() : window.AgoraLocations.resolveLocation(slug)?.label || slug);

  const fpill = (set, val, on, label, cls = '', style = '') =>
    `<button class="fpill${cls}${on ? ' on' : ''}" type="button" data-set="${set}" data-val="${esc(val)}"${style ? ` style="${style}"` : ''} aria-pressed="${on}">${label}</button>`;
  /** A type's pill, in its colour: on, or lit as one of what the chosen kind covers (`match`). */
  function typePill(set, val, color, label, on, match) {
    const c = window.AgoraEventTypes.kindColors(color, dark());
    return `<button class="fpill ftype${on ? ' on' : match ? ' match' : ''}" type="button" data-set="${set}" data-val="${esc(val)}" style="--k-bg:${c.bg};--k-fg:${c.fg}" aria-pressed="${on}">${esc(label)}</button>`;
  }
  /**
   * What: a line per kind, its name first, then each type it holds. A
   * card's (`pre` 'card:') offers only what its parish has (`has`, asked of
   * a filter of one kind, type or service).
   */
  function kindLines(f, SV, pre = '', has = () => true) {
    return Object.entries(KIND_NAMES).filter(([k]) => has({ kind: k })).map(([k, l]) => {
      const whole = f.kind === k && !f.kindSub;
      const head = `<button class="fpill fcat${whole ? ' on' : f.kind === k ? ' part' : ''}" type="button" data-set="${pre}kind" data-val="${k}" aria-pressed="${whole}">${esc(l)}</button>`;
      const subs = KIND_SUBS[k].filter(id => has({ kind: k, kindSub: id }))
        .map(id => typePill(`${pre}kindSub`, `${k}:${id}`, subColorOf(id), kindSubLabel(id), f.kind === k && f.kindSub === id, whole));
      // Services' prayers by name, lit by Services and by Prayer.
      const prayers = k === 'services' ? PANEL_SERVICES.filter(sv => has({ service: sv })).map(sv => typePill(`${pre}service`, sv, 'prayer', SV.serviceLabel(sv), f.service === sv,
        f.kind === 'services' && (!f.kindSub || f.kindSub === 'prayer'))) : [];
      return `<span class="fkind">${head}${subs.join('')}${prayers.join('')}</span>`;
    });
  }
  function panelHTML() {
    const f = S.f, SV = window.AgoraServices;
    // A heading per question: what, which language, when, whose, where,
    // which parishes. A break starts a line of its pills.
    const group = fgroup;
    const langs = LANGS.map(([l]) => l).map(l => fpill('lang', l, f.lang === l, esc(l))
      + (f.lang === l ? fpill('langStrict', '1', f.langStrict, 'only', ' fpill-only') : '')).join('');
    const days = `<span class="fdays">${WD.map((d, i) => fpill('day', i, SV.daysOf(f.day).includes(i), d)).join('')}</span>`;
    // Jurisdictions, as many as you like; each in its colour, as its tab is.
    const juris = TAB_ORDER.map(j => fpill('juris', j, jList(S.juris).includes(j), esc(JURIS[j].short), ' fpill-j', `--j:${shown(jColor(j))}`)).join('');
    const spans = SV.DAY_GROUPS.map(g => fpill('dayGroup', g.slug, f.dayGroup === g.slug, esc(g.label))).join('');
    const parts = SV.PARTS_OF_DAY.map(pt => fpill('part', pt.slug, f.part === pt.slug, esc(pt.label))).join('');
    const regions = [...REGIONS, ...(f.location && !REGIONS.includes(f.location) ? [f.location] : [])]
      .map(r => fpill('location', r, f.location === r, esc(regionShort(r)))).join('');
    const lists = allLists().filter(l => l.ids.length);
    const parishes = fpill('monasteries', '1', f.monasteries, 'Monasteries')
      + fpill('timesOnly', '1', f.timesOnly, 'With service times')
      + lists.map(l => fpill('list', l.id, f.listId === l.id, `${l.fav ? '<span class="fstar" aria-hidden="true">★</span>' : ''}${esc(l.name)}`)).join('');
    return group('What', ...kindLines(f, SV)) + group('Language', langs) + group('Days', days, spans, parts)
      + group('Jurisdiction', juris) + group('Where', regions) + group('Parishes', parishes)
      + pageLinkHTML()
      + `<div class="fpanel-foot">${filterCount() ? '<button class="fpill fpill-ghost" type="button" data-act="clear-filters">Clear all</button>' : '<span></span>'}
          <span class="fpanel-end">${saveViewHTML()}<button class="fpill on" type="button" data-act="filters-done">Done</button></span></div>`;
  }
  /** What a saved view keeps: the page's filters, without a date, which would pass. */
  const viewSegs = () => segsFor({ juris: S.juris, f: S.f });
  /**
   * Create list: the page as its filters make it, kept in Your lists, as a
   * collection's card has it. In your lists: tap to let it go. Not Save,
   * which is an event's, kept on the Saved card (Kevin, 12 Nov 2026).
   */
  function saveViewHTML() {
    const path = pathOf(viewSegs());
    if (path === '/') return '';
    const on = isSavedView(path);
    return `<button class="fpill fpill-ghost${on ? ' fpill-saved' : ''}" type="button" data-act="save-view" aria-pressed="${on}">${on ? `${CHECK}<span>In your lists</span>` : `${I.plusSm}<span>Create list</span>`}</button>`;
  }
  // ── Filters, popped out ───────────────────────────────────────────────
  //
  // The map's Filters (its button, the dock's) and a card's (its Filters, or
  // the map's button in it, which goes where the map goes) open as a pop-out
  // from the button, as the toolbar's ⋯ does: a heading per question saying
  // what it is set to, opened one at a time (Kevin, 6 Nov 2026).

  let fpop = null;        // { scope: 'page' or a card, btn }
  let fpopSec = null;     // the question open in it
  const fpopEl = () => $('#filter-panel');
  /** A question: its heading, what it is set to (renderFilters), and its pills when open. */
  function fgroup(label, ...lines) {
    const open = fpopSec === label;
    return `<div class="frow fsec${open ? ' open' : ''}" role="group" aria-label="${label}">
        <button class="fhead" type="button" data-fsec="${label}" aria-expanded="${open}"><b>${label}</b><span class="fsum"></span>${I.chev}</button>
        <div class="fbody">${lines.filter(Boolean).join('<span class="fbreak"></span>')}</div></div>`;
  }
  /** Whose a Filters button is: the card it is in, or the page's. */
  const besideCard = (b) => (S.mapCard && S.mapCard.beside && b.closest('#btn-filters') ? S.mapCard.el : null);
  const scopeOf = (b) => b.closest('#sheets > .sheet') || besideCard(b) || 'page';
  /** How many a card's Filters ask. */
  const cardFilterCount = (el) => (el._coll ? collFilterCount(el._coll) : focusCount(el._focus));
  function openFilters(btn, scope) {
    closeMenu();
    const el = fpopEl();
    if (el.parentNode !== document.body) document.body.appendChild(el);
    if (!fpop || fpop.scope !== scope) fpopSec = null;
    fpop = { scope, btn };
    el.classList.toggle('card-fpanel', scope !== 'page');
    el.hidden = false;
    syncFilterBtns();
    renderFilters();
  }
  function closeFilters() {
    if (!fpop) return;
    const was = fpop;
    fpop = null;
    const el = fpopEl();
    el.hidden = true;
    el.innerHTML = '';
    if (was.scope === 'page') S.panel = null;
    syncFilterBtns();
    syncDock();
  }
  function cardFiltersHTML(el) {
    if (!el._coll) return cardPanelHTML([el.dataset.pid], el._focus);
    const c = el._coll;
    return cardPanelHTML(c.ids, { ...blankFilters(), ...(c.f || {}) }, collFilterCount(c), { juris: jurisOffer(c), own: ownAsks(c) });
  }
  function renderFilters() {
    if (!fpop) return;
    const sc = fpop.scope, el = fpopEl();
    if (sc !== 'page' && !stack.includes(sc)) return closeFilters();
    paint(el, sc === 'page' ? panelHTML() : cardFiltersHTML(sc));
    if (sc === 'page') fitLinks(el);
    el.querySelectorAll('.fsec').forEach(sec => {
      const on = [...sec.querySelectorAll('.fbody .fpill.on')].map(x => x.textContent.trim());
      sec.querySelector('.fsum').textContent = on.join(', ').replace(/, only\b/g, ' only') || 'Any';
    });
    syncFilterBtns();
    placeFilters();
  }
  /** Out of its button, under it or above it as there is room, its right edge on the button's. */
  function placeFilters() {
    if (!fpop) return;
    const sc = fpop.scope;
    // A card's Calendar head is drawn again as it changes: its Filters pill with it.
    if (!fpop.btn.isConnected) fpop.btn = (sc === 'page' ? pageFiltersBtn() : sc.querySelector('[data-card-filters]') || sc.querySelector('[data-filters]')) || fpop.btn;
    const el = fpopEl(), r = fpop.btn.getBoundingClientRect();
    const w = Math.min(380, window.innerWidth - 20);
    const up = r.top > window.innerHeight * 0.55;
    el.style.width = `${w}px`;
    el.style.right = `${Math.max(10, Math.min(window.innerWidth - r.right, window.innerWidth - w - 10))}px`;
    el.style.top = el.style.bottom = '';
    if (up) { el.style.bottom = `${Math.max(10, window.innerHeight - r.top + 8)}px`; el.style.maxHeight = `${Math.max(200, r.top - 18)}px`; }
    else { el.style.top = `${Math.max(10, r.bottom + 8)}px`; el.style.maxHeight = `${Math.max(200, window.innerHeight - Math.max(10, r.bottom + 8) - 10)}px`; }
  }
  window.addEventListener('resize', () => placeFilters());
  document.addEventListener('scroll', (e) => { if (fpop && !(e.target instanceof Node && fpopEl().contains(e.target))) placeFilters(); }, { capture: true, passive: true });
  function syncFilterBtns() {
    $$('[data-filters], [data-card-filters]').forEach(b => b.setAttribute('aria-expanded', String(!!fpop && fpop.scope === scopeOf(b))));
  }
  /** The page's own Filters button: the map's, unless the map is in a card, then the dock's. */
  const pageFiltersBtn = () => (S.mapCard || document.body.classList.contains('docked') ? $('#dock [data-filters]') : $('#btn-filters'));

  // Open, the page's Filters are one step: the first change in them is a
  // step back, the rest are written onto it, so back undoes a whole go.
  const panelOpen = () => !!fpop && fpop.scope === 'page';
  // Opened from the dock, the panel opens under it, where you are, and goes
  // back under the page's button when it closes.
  const panelInDock = () => panelOpen() && !!fpop.btn.closest('#dock');
  function setPanel(open, { btn = null } = {}) {
    if (!open) { if (panelOpen()) closeFilters(); return; }
    if (!S.panel) S.panel = { pushed: false };
    openFilters(btn || pageFiltersBtn(), 'page');
    syncDock();
  }
  function renderPanel() {
    if (panelOpen()) renderFilters();
  }
  /**
   * One pill of what, which language or when, tapped on `f`: on if it was
   * off, off if it was on. The page's filters and a parish card's (its
   * focus) ask these alike. False for any other pill.
   */
  function flipWhat(f, k, v) {
    const flip = (key, val) => { f[key] = f[key] === val ? null : val; };
    // One kind, type or service at a time: each replaces the others.
    if (k === 'kind') { f.kind = f.kind === v && !f.kindSub ? null : v; f.kindSub = null; f.service = null; }
    else if (k === 'kindSub') {
      const [kind, sub] = v.split(':');
      const was = f.kind === kind && f.kindSub === sub;
      f.kind = was ? null : kind; f.kindSub = was ? null : sub; f.service = null;
    }
    else if (k === 'service') { flip('service', v); f.kind = null; f.kindSub = null; }
    else if (k === 'lang') { flip('lang', v); f.langStrict = false; }
    else if (k === 'langStrict') f.langStrict = !f.langStrict;
    // Days, as many as you like. A day and a span of the week are one
    // question, asked one way at a time.
    else if (k === 'day') {
      const SV = window.AgoraServices, ds = SV.daysOf(f.day);
      f.day = SV.dayValue(ds.includes(+v) ? ds.filter(d => d !== +v) : [...ds, +v]);
      f.dayGroup = null;
    }
    else if (k === 'dayGroup') { flip('dayGroup', v); f.day = null; }
    else if (k === 'part') flip(k, v);
    else return false;
    return true;
  }
  /** One pill tapped: on if it was off, off if it was on. */
  function setFilter(k, v) {
    const f = S.f;
    const flip = (key, val) => { f[key] = f[key] === val ? null : val; };
    if (flipWhat(f, k, v)) { /* what, language, when */ }
    else if (k === 'juris') {
      const js = jList(S.juris);
      S.juris = window.AgoraUrlState.jurisdictionValue(js.includes(v) ? js.filter(j => j !== v) : [...js, v]);
    }
    else if (k === 'location') flip(k, v);
    else if (k === 'timesOnly' || k === 'monasteries') f[k] = !f[k];
    else if (k === 'list') {
      const l = f.listId === v ? null : listById(v);
      f.parishIds = l && l.ids.length ? new Set(l.ids) : null;
      f.listId = f.parishIds ? l.id : null;
    }
    refilter();
    // A region or a list chosen is shown, as a link to one is.
    if (k === 'location' && f.location) frameRegion(f.location, true);
    if (k === 'list' && f.parishIds) fitTo([...f.parishIds]);
  }

  // ── Add to a list ─────────────────────────────────────────────────────

  function openAddToList(pid) {
    const p = S.byId.get(pid);
    const html = `<div class="lay-head"><h2>Add to a list</h2><button class="gbtn" type="button" data-act="close" aria-label="Close">${I.x}</button></div>
      <div class="sheet-scroll">
        <p class="lay-note">${esc(p ? p.name : '')}. A list is a collection you can open, and a filter you can switch on.</p>
        <div class="lists">${allLists().map(l => `<button class="lrow${inList(l.id, pid) ? ' on' : ''}" type="button" data-inlist="${esc(l.id)}">
            <span class="lic">${l.fav ? '★' : '☰'}</span><span class="ln"><b>${esc(l.name)}</b><small>${l.ids.length} places</small></span><span class="lck">${I.check}</span></button>`).join('')}
          <button class="lrow new" type="button" data-act="newlist"><span class="lic">${I.plus}</span><span class="ln"><b>New list…</b></span></button>
        </div>
      </div>`;
    const el = pushSheet(html, 'mini');
    el.dataset.pid = pid;
  }
  // ── Choosing parishes (shared/parish-picker.js) ───────────────────────
  //
  // The one list wherever a parish is chosen: here for a list of your own,
  // and in the forms an editor opens (editing.js, the add-event editor).
  // Loaded when it is first wanted, with its stylesheet, as Month is.

  let pickerReady = null;
  function loadPicker() {
    if (!pickerReady) {
      pickerReady = Promise.all([loadCss('/shared/parish-picker.css'), loadScript('/shared/parish-picker.js')]).then(() => window.AgoraParishPicker);
      pickerReady.catch(() => { pickerReady = null; });
    }
    return pickerReady;
  }
  /** Where "how far" is from, as the page's rows measure it: you, else where the map is looking. */
  function pickOrigin() {
    if (S.loc) return { ...S.loc, label: 'you' };
    const o = sortOrigin();
    return o ? { ...o, label: 'the middle of the map' } : null;
  }
  /** The page's one jurisdiction, when it is under one (/greek): the picker's first section. */
  const pickFirst = () => { const js = jList(S.juris); return js.length === 1 ? js[0] : null; };
  const pickable = () => S.parishes.filter(p => p.id !== '_unassigned');
  /** A list's card again, wherever it is open: it has other parishes now. */
  function refreshListCards(listId) {
    renderLists();
    followList();
    const c = COLL.get('list-' + listId);
    if (!c) return;
    for (const el of stack) {
      if (!el._coll || el._coll.listId !== listId) continue;
      el._coll = c;
      el._segs = c.segs ? collSegs(c, el._from) : null;
      repaintCollection(el);
    }
    syncURL();
  }
  /** A list's parishes, chosen from all of them: each tap is kept as it is made. */
  async function addParishes(listId) {
    let P;
    try { P = await loadPicker(); } catch (err) { console.error(err); toast('Could not open the list. Check the connection and try again.'); return; }
    const l = listById(listId);
    if (!l) return;
    let changed = false;
    P.open({
      title: 'Add parishes', sub: l.name, closeLabel: 'Close', multiple: true,
      parishes: pickable(), value: l.ids, origin: pickOrigin(), first: pickFirst(),
      onChange: (ids) => {
        changed = true;
        const now = new Set(ids);
        if (listId === 'fav') {
          // A star each, as its card's star is: the count and the map follow.
          const was = new Set(favIds());
          for (const id of [...ids.filter(x => !was.has(x)), ...[...was].filter(x => !now.has(x))]) toggleFav(id);
          return;
        }
        const ls = userLists();
        const mine = ls.find(x => x.id === listId);
        if (!mine) return;
        // The newest first, as + on a parish's card adds them.
        const had = mine.ids || [];
        mine.ids = [...ids.filter(x => !had.includes(x)).reverse(), ...had.filter(x => now.has(x))];
        writeLS(LISTS, ls);
      },
      onClose: () => { if (changed) refreshListCards(listId); },
    });
  }

  /** A parish card's ⋯: a menu out of the button, over the card. */
  function openMore(pid, btn) {
    const p = S.byId.get(pid);
    openMenu(btn, `<button class="pm-row" role="menuitem" type="button" data-act="share-parish">${I.share}<span class="pm-t"><b>Share</b></span></button>
        <button class="pm-row" role="menuitem" type="button" data-act="addlist">${I.list}<span class="pm-t"><b>Add to list</b></span></button>
        <button class="pm-row" role="menuitem" type="button" data-act="parishcal">${I.calAdd}<span class="pm-t"><b>Add to calendar</b></span></button>
        ${mapsHref(p) ? `<a class="pm-row" role="menuitem" href="${esc(mapsHref(p))}" target="_blank" rel="noopener">${I.place}<span class="pm-t"><b>Google Maps</b></span></a>` : ''}
        ${p.website ? `<a class="pm-row" role="menuitem" href="${esc(p.website)}" target="_blank" rel="noopener">${I.globe}<span class="pm-t"><b>Website</b></span></a>` : ''}
        <button class="pm-row" role="menuitem" type="button" data-act="juris-of">${jurisLogo(p.jurisdiction)
          ? `<span class="pm-ic"><img src="${esc(jurisLogo(p.jurisdiction))}" alt=""></span>`
          : `<span class="pm-ic">${I.cross.replace('<svg', '<svg width="14" height="22"')}</span>`}<span class="pm-t"><b>More ${esc(JURIS[p.jurisdiction]?.short || '')} parishes</b></span></button>
        ${may('parish.edit', pid) ? `<button class="pm-row" role="menuitem" type="button" data-edit-details="${esc(pid)}">${I.pencil}<span class="pm-t"><b>Edit</b></span></button>` : ''}
        ${suggestsHere(pid) ? `<button class="pm-row" role="menuitem" type="button" data-suggest="">${I.pencil}<span class="pm-t"><b>Suggest an edit</b></span></button>` : ''}`);
  }

  // ── Search ────────────────────────────────────────────────────────────
  //
  // One field, answered as you type, in four kinds of result: parishes, places
  // (a suburb, a postcode, a city — the map goes there), services and events,
  // and collections. A few words are read as intent rather than text, so
  // "english liturgy sunday" or "vespers tonight" ask the timetable a question
  // instead of looking for those words in titles.

  // What words mean, and whether a row answers them, is search-words.js's: a
  // link's own words (/smmp/disco) are read there too, so the two agree.
  const SW = window.AgoraSearch;
  const { norm, hasWord, DAY_WORDS, LANG_WORDS, FILLER } = SW;
  const parseQuery = (q) => SW.parseQuery(q, todayKey());

  let parishHay = null;
  function hayOf(p) {
    if (!parishHay) {
      parishHay = new Map(S.parishes.map(x => [x.id, {
        name: norm(`${x.name} ${x.full_name || ''}`),
        acr: norm(x.acronym || ''),
        addr: norm(x.address || ''),
        rest: norm(`${JURIS[x.jurisdiction]?.long || ''} ${parishLangs(x).join(' ')}`),
      }]));
    }
    return parishHay.get(p.id);
  }

  function searchParishes(Q) {
    const o = sortOrigin();
    // Language words are read as intent (hasLang), never matched as text: every
    // parish lists English, so the text match would hand back all of them.
    const toks = Q.text.filter(w => !(w in LANG_WORDS));
    const res = [];
    for (const p of S.parishes) {
      const h = hayOf(p);
      let score = 0;
      if (toks.length) {
        const all = `${h.name} ${h.acr} ${h.addr} ${h.rest}`;
        if (!toks.every(w => hasWord(all, w))) continue;
        if (Q.lang && !hasLang(p, Q.lang)) continue;
        const q = toks.join(' ');
        if (h.acr === q) score += 100;
        if (h.name.startsWith(q)) score += 50;
        score += toks.filter(w => hasWord(h.name, w)).length * 12;
        score += toks.filter(w => hasWord(h.addr, w)).length * 6;
      } else if (Q.kind || Q.prayer || Q.lang || Q.days) {
        // A pure question ("english liturgy sunday"): parishes whose timetable answers it.
        const ok = rulesOf(p.id).some(r => liveRule(r)
          && (!Q.kind || r.event_type === Q.kind)
          && (!Q.prayer || r.event_type === 'prayer')
          && (!Q.days || [...Q.days].some(k => new Date(k + 'T00:00:00Z').getUTCDay() === r.day_of_week))
          && (!Q.lang || window.AgoraTimetable.rowAnswersLang(r, { lang: Q.lang }, hasLang(p, Q.lang))));
        if (!ok && !(Q.lang && !Q.kind && !Q.prayer && !Q.days && hasLang(p, Q.lang))) continue;
        score = 10;
      } else if (Q.nearMe) {
        score = 1;
      } else continue;
      if (rulesOf(p.id).some(liveRule)) score += 3;
      res.push({ p, score, d: o ? km(o, p) : 0 });
    }
    return res.sort((a, b) => b.score - a.score || a.d - b.d).map(x => x.p);
  }

  function searchPlaces(Q) {
    const q = Q.text.join(' ');
    if (!q) return [];
    const out = [];
    for (const [n, la, lo] of CITIES) {
      if (norm(n).startsWith(q)) out.push({ label: n, sub: 'City', lat: la, lng: lo, zoom: 10.5 });
    }
    // A suburb or a postcode: the parishes whose ADDRESS holds it (not their name).
    const ids = S.parishes.filter(p => Q.text.every(w => hasWord(hayOf(p).addr, w))).map(p => p.id);
    if (ids.length && !out.some(c => norm(c.label) === q)) {
      const label = /^\d{4}$/.test(q) ? `Postcode ${q}` : q.replace(/\b\w/g, c => c.toUpperCase());
      out.push({ label, sub: `${ids.length} ${ids.length === 1 ? 'parish' : 'parishes'}`, ids });
    }
    return out.slice(0, 4);
  }

  function searchEvents(Q) {
    const intent = Q.kind || Q.prayer || Q.lang || Q.days;
    if (!Q.text.length && !intent) return [];
    const now = Date.now();
    // Each word in what it says or in where it is: its parishes' names,
    // initials, suburbs and jurisdictions (search-words.js answers). So
    // "kirrawee" is all that is on at Kirrawee, "antiochian michael" its
    // feast and Ryde's vespers, and "ryde vespers" Ryde's vespers.
    const res = feedFor(42).filter(e => visible(e) && scopedOpen(e, null) && endMs(e) >= now && SW.answers(e, Q, whereWhen(e)));
    // What says the words itself first ("Feast of St Michael"), then what is
    // found by where it is (Kirrawee's other Sundays). Within each, by day;
    // within a day, what is near you first (when we know where you are),
    // then by time. A Liturgy in Perth at 8 should not sit between two in
    // Sydney at 8 and 9.
    const o = S.loc;
    const far = (e) => { if (!o) return 0; const at = e.lat != null ? e : S.byId.get(e.parish_id); return at && km(o, at) > 40 ? 1 : 0; };
    return res.map(e => ({ e, says: SW.saysCount(e, Q), day: local(e).date, far: far(e), t: Date.parse(e.start_utc) }))
      .sort((a, b) => b.says - a.says || a.day.localeCompare(b.day) || a.far - b.far || a.t - b.t).map(x => x.e);
  }

  function searchCollections(Q) {
    const q = Q.raw.filter(w => !FILLER.has(w));
    if (!q.length) return [];
    return [...COLL.values()].filter(c => c.id !== 'inview' && q.every(w => hasWord(norm(`${c.title} ${c.kicker || ''} ${c.lang || ''}`), w)
      || (w === 'english' && c.id === 'english') || (w in DAY_WORDS && c.id === (DAY_WORDS[w] === 0 ? 'sunday' : DAY_WORDS[w] === 6 ? 'vespers' : '')))).slice(0, 4);
  }

  const RECENT = 'agora-next-recent';
  function rememberQuery(q) {
    q = q.trim();
    if (!q) return;
    writeLS(RECENT, [q, ...readLS(RECENT).filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 6));
  }

  function parishResult(p) {
    const d = distOf(p);
    const nx = nextOf(p.id);
    return `<button class="sr-row" type="button" data-parish="${esc(p.id)}">
        ${avatar(p, 'sm')}
        <span class="sr-t"><b>${esc(p.name)}</b><small>${esc(JURIS[p.jurisdiction]?.short || '')}${d != null ? ` · ${distHTML(d, 'span')}` : ''}${nx ? ` · Next: ${esc(nx.title)} ${esc(whenShort(nx))}` : ' · No times on file'}</small></span>
      </button>`;
  }
  function placeResult(pl, i) {
    return `<button class="sr-row" type="button" data-place="${i}">
        <span class="sr-ic">${I.pin}</span>
        <span class="sr-t"><b>${esc(pl.label)}</b><small>${esc(pl.sub)} · Show on the map</small></span>
      </button>`;
  }

  let lastPlaces = [];
  function searchResultsHTML(q) {
    if (!q.trim()) {
      const recent = readLS(RECENT);
      const sugg = ['Liturgy this Sunday', 'Vespers tonight', 'English liturgy', 'Talks', 'Youth', 'Near me'];
      return `<h3 class="sr-sec">Try</h3><div class="sr-chips">${sugg.map(s => `<button class="sr-chip" type="button" data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div>
        ${recent.length ? `<h3 class="sr-sec">Recent</h3><div class="sr-group">${recent.map(s => `<button class="sr-row" type="button" data-q="${esc(s)}"><span class="sr-ic">${I.clock}</span><span class="sr-t"><b>${esc(s)}</b></span></button>`).join('')}</div>` : ''}
        <h3 class="sr-sec">Collections</h3><div class="sr-group">${[...COLL.values()].filter(c => !c.listId && c.id !== 'inview').slice(0, 7).map(collResult).join('')}</div>`;
    }
    const Q = parseQuery(q);
    const ps = searchParishes(Q);
    lastPlaces = searchPlaces(Q);
    const es = searchEvents(Q);
    const cs = searchCollections(Q);
    const intent = Q.kind || Q.prayer || Q.days || (Q.lang && !Q.text.some(w => !(w in LANG_WORDS)));
    const sections = [];
    const evSec = es.length ? `<h3 class="sr-sec">Services & events<span>${es.length > 60 ? '60+' : es.length}</span></h3>
      <div class="sr-group">${es.slice(0, intent ? 8 : 5).map(e => eventRow(e, { showDay: true })).join('')}</div>
      ${es.length > (intent ? 8 : 5) ? `<button class="sr-more" type="button" data-more-events>Show ${Math.min(es.length, 60) - (intent ? 8 : 5)} more</button>` : ''}` : '';
    const parSec = ps.length ? `<h3 class="sr-sec">Parishes<span>${ps.length}</span></h3><div class="sr-group">${ps.slice(0, 6).map(parishResult).join('')}</div>
      ${ps.length > 6 ? `<button class="sr-more" type="button" data-act="search-coll">See all ${ps.length} as a collection</button>` : ''}` : '';
    const placeSec = lastPlaces.length ? `<h3 class="sr-sec">Places</h3><div class="sr-group">${lastPlaces.map(placeResult).join('')}</div>` : '';
    const collSec = cs.length ? `<h3 class="sr-sec">Collections</h3><div class="sr-group">${cs.map(collResult).join('')}</div>` : '';
    // A question about the timetable answers with services first; a name, with parishes.
    if (intent) sections.push(evSec, parSec, collSec, placeSec);
    else sections.push(placeSec, parSec, collSec, evSec);
    const body = sections.join('');
    searchState = { q, Q, es, ps };
    return body || `<div class="sr-empty"><b>Nothing for “${esc(q)}”</b><p>Try a suburb, a parish’s name or initials, or a service like “vespers tonight”.</p></div>`;
  }
  function collResult(c) {
    const sign = c.glyph ? (c.glyph.startsWith('<svg') ? c.glyph : esc(c.glyph)) : c.kind ? esc(kindLabel(c.kind)[0]) : '☦';
    const art = `<span ${lookAttrs(c, 'sr-art')}>${sign}</span>`;
    return `<button class="sr-row" type="button" data-coll="${esc(c.id)}">${art}<span class="sr-t"><b>${esc(c.title)}</b><small>${esc(c.kicker || '')} · ${c.ids.length} places</small></span></button>`;
  }
  let searchState = null;

  function openSearch(initial = '') {
    const el = pushSheet(`<div class="sr-head">
        <label class="sr-field">${I.search}<input type="search" id="sr-input" placeholder="Parishes, suburbs, services…" autocomplete="off" enterkeyhint="search" value="${esc(initial)}"></label>
        <button class="sr-cancel" type="button" data-act="close">Cancel</button>
      </div>
      <div class="sheet-scroll"><div class="sr-results" id="sr-results">${searchResultsHTML(initial)}</div></div>`, 'search');
    const input = el.querySelector('#sr-input');
    let t = null;
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { paint(el.querySelector('#sr-results'), searchResultsHTML(input.value)); }, 70); });
    // Enter searches and puts the keyboard away, so the results are in sight; a result opens with a tap.
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      clearTimeout(t);
      paint(el.querySelector('#sr-results'), searchResultsHTML(input.value));
      rememberQuery(input.value);
      input.blur();
    });
    // Ready to type: focused inside the tap that opened it, which is the only
    // focus a phone brings its keyboard up for; again once the card is up.
    try { input.focus({ preventScroll: true }); } catch { /* not focusable yet */ }
    setTimeout(() => { if (document.activeElement !== input) input.focus({ preventScroll: true }); }, 340);
  }
  function setSearch(q) {
    const el = stack[stack.length - 1];
    const input = el && el.querySelector('#sr-input');
    if (!input) return;
    input.value = q;
    paint(el.querySelector('#sr-results'), searchResultsHTML(q));
  }

  // ── Toast ─────────────────────────────────────────────────────────────

  let toastT = null;
  function toast(msg) {
    let t = $('#toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('show'), 1600);
  }

  // ── Location ──────────────────────────────────────────────────────────

  /**
   * Nearest on or off, kept on this phone: the page's Today and every open
   * collection's Today and Calendar sorted again. On with nowhere to measure
   * from asks where you are first, as Near me does, and comes on once it knows.
   */
  let nearAsked = false;
  function setNear(on) {
    if (on && !S.loc) { nearAsked = true; locate({ wide: true }); return; }
    S.near = on;
    lsSet(NEAR_KEY, on ? '1' : null);
    renderToday();
    for (const el of stack) if (el._coll) resortCard(el);
  }
  /** A collection's Today and Calendar in the new order; read in its Calendar, the same day stays in view. */
  async function resortCard(el) {
    const wk = el.querySelector('.cu-band > .wk'), bar = el.querySelector('.glassbar');
    const stay = wk && bar && wk.getBoundingClientRect().top <= bar.getBoundingClientRect().bottom + 1 ? dayInView(el) : null;
    const c = el._shown || shownOf(el);
    const box = el.querySelector('.ctoday');
    if (box) paint(box, todayHTML(feedFor(2).filter(inCollection(c)), { lang: (c.f || {}).lang || null, near: true }));
    for (const b of el.querySelectorAll('[data-near-sort]')) b.setAttribute('aria-pressed', String(nearOn()));
    await refreshComingUp(el, { keep: false });
    if (stay) toDay(el, stay, { smooth: false });
  }
  /**
   * Where you are, and the map there: close in for Near me; for Nearest
   * (`wide`), the page's located start view around you, so Today still has
   * a neighbourhood's worth to sort.
   */
  function locate({ wide = false } = {}) {
    if (!('geolocation' in navigator)) { nearAsked = false; return toast('Location isn’t available here'); }
    navigator.geolocation.getCurrentPosition((pos) => {
      S.loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      try { localStorage.setItem('agora_location', JSON.stringify(S.loc)); } catch { /* fine */ }
      document.body.classList.add('located');
      syncMap();
      renderInView();
      renderFavs();
      if (map && wide) map.fitBounds([[S.loc.lng - LOC_BOX[0], S.loc.lat - LOC_BOX[1]], [S.loc.lng + LOC_BOX[0], S.loc.lat + LOC_BOX[1]]], { padding: 0, duration: 900 });
      else if (map) map.flyTo({ center: [S.loc.lng, S.loc.lat], zoom: 11.5, duration: 900 });
      if (nearAsked) { nearAsked = false; setNear(true); }
    }, () => { nearAsked = false; toast('Couldn’t get your location'); }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  }

  // ── Wiring ────────────────────────────────────────────────────────────

  document.addEventListener('click', (ev) => {
    const t = ev.target;
    const top = stack[stack.length - 1];
    let b;

    // A Sign in is a link away and back: the map's view goes with it.
    if (t.closest('a[data-sign-in]')) keepSignInView();

    // An open menu goes with any tap: off it, that is all the tap does (on
    // its own button, it closes it); on one of its rows, the row does its part.
    let fromMenu = null;
    if (menu) {
      const own = menu._btn.contains(t), inside = menu.contains(t);
      fromMenu = menu._btn;
      closeMenu();
      if (own || !inside) return;
    }
    // The Filters pop-out the same: a tap off it closes it, and does no more.
    if (fpop && !fpopEl().contains(t) && !t.closest('[data-filters], [data-card-filters]')) { closeFilters(); return; }
    if ((b = t.closest('[data-fsec]'))) { fpopSec = fpopSec === b.dataset.fsec ? null : b.dataset.fsec; renderFilters(); return; }
    // A card's Calendar menu: List, Month and Filters (openCalMenu). Its
    // Filters open out of its button; with them open, the button puts them away.
    if ((b = t.closest('[data-cal-menu]'))) {
      const el = b.closest('.sheet');
      if (!el) return;
      if (fpop && fpop.scope === el) closeFilters();
      else if (fromMenu !== b) openCalMenu(b, el);
      return;
    }
    if ((b = t.closest('[data-cal-view]')) && fromMenu) { const el = fromMenu.closest('.sheet'); if (el) setCalView(b.dataset.calView, el); return; }
    if (t.closest('[data-cal-filters]') && fromMenu) { const el = fromMenu.closest('.sheet'); if (el) openFilters(fromMenu, el); return; }
    if (t.closest('[data-cal-subscribe]') && fromMenu) { const el = fromMenu.closest('.sheet'); if (el) subscribeCard(fromMenu, el); return; }

    // Search: a tap on any result remembers what was typed.
    if (top && top.classList.contains('search') && t.closest('[data-parish],[data-event],[data-coll],[data-place]')) {
      rememberQuery(top.querySelector('#sr-input').value);
    }
    if ((b = t.closest('[data-copy]'))) { copyLink(b); return; }
    if (t.closest('[data-search]')) { openSearch(); return; }
    if ((b = t.closest('[data-account]'))) { openAccount(b); return; }
    // Link WhatsApp opens out of the account button its menu came from.
    if (t.closest('[data-wa-link]')) { openPhoneCard(); return; }
    if (t.closest('[data-wa-claim]')) { claimPhone(); return; }
    if ((b = t.closest('[data-wa-unlink]'))) { unlinkWhatsapp(b.dataset.waUnlink); return; }
    if ((b = t.closest('[data-wa-whose]'))) { chooseWhose(b.dataset.waWhose); return; }
    if ((b = t.closest('[data-wa-give]'))) { givePhone('move' in b.dataset); return; }
    if (t.closest('[data-wa-back]')) { backToWhose(); return; }
    if ((b = t.closest('[data-wa-draft]'))) { openDraft(b.dataset.waDraft, b.dataset.pid); return; }
    // Notifications: the account menu's row, and its card's buttons.
    if (t.closest('[data-notes]')) { openNotes(); return; }
    if ((b = t.closest('[data-nt-do]'))) { noteAct(b); return; }
    if ((b = t.closest('[data-q]'))) {
      setSearch(b.dataset.q);
      if (/near me/i.test(b.dataset.q) && !S.loc) locate();
      return;
    }
    if ((b = t.closest('[data-place]'))) {
      const pl = lastPlaces[+b.dataset.place];
      if (!pl) return;
      closeAll();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (pl.ids) fitTo(pl.ids); else if (map) map.flyTo({ center: [pl.lng, pl.lat], zoom: pl.zoom, duration: 800 });
      return;
    }
    if ((b = t.closest('[data-more-events]')) && searchState) {
      paint(b.previousElementSibling, searchState.es.slice(0, 60).map(e => eventRow(e, { showDay: true })).join(''));
      b.remove();
      return;
    }

    if ((b = t.closest('[data-juris]'))) {
      S.juris = S.juris === b.dataset.juris ? null : b.dataset.juris;
      renderJurisChips();
      refilter();
      return;
    }
    if (t.closest('#btn-favourites')) { const c = COLL.get('list-fav'); if (c) openCollection(c); return; }
    if (t.closest('#inview, [data-inview]')) { if (viewParishes().length) openInView(); else if (S.todayMode) { window.scrollTo({ top: 0, behavior: 'smooth' }); fitTo(mineIds(S.todayMode)); } else showNearest(); return; }
    if (t.closest('[data-act="today-all"]')) { if (S.todayMode) S.mineAll = true; else S.todayAll = true; clipToday(); return; }
    if (t.closest('[data-near-sort]')) { setNear(!nearOn()); return; }
    if ((b = t.closest('[data-today-mode]'))) { const m = b.dataset.todayMode; setTodayMode(S.todayMode === m ? null : m); return; }
    if ((b = t.closest('[data-nearest]'))) {
      closeAll();
      // Today's: the nearest with something on, today or tomorrow.
      showNearest(b.dataset.nearest === 'on' ? new Set(feedFor(2).filter(e => eventPasses(e) && endMs(e) > Date.now()).flatMap(eventParishIds)) : null);
      return;
    }
    // A shelf's card is its own, whatever the map's filters are (Kevin, 5 Nov 2026).
    if ((b = t.closest('[data-coll]'))) { const c = COLL.get(b.dataset.coll); if (c) openCollection(c); return; }
    if (t.closest('[data-newlist]')) {
      const name = prompt('Name your list', 'Parishes to visit');
      // Its card, and over it the parishes to put in it: a new list was a
      // blank card with nothing to add from (Kevin, 17 Nov 2026).
      if (name) { const l = newList(name); const c = COLL.get('list-' + l.id); if (c) openCollection(c); addParishes(l.id); }
      return;
    }
    if ((b = t.closest('[data-quickadd]'))) { openAddToList(b.dataset.quickadd); return; }
    // A timetable line opens its own card, and leaves the one it is on as it was.
    if ((b = t.closest('[data-line]'))) { openLine(b.closest('[data-tt]').dataset.tt, b.dataset.line.split(',')); return; }
    if ((b = t.closest('[data-edit-event]'))) { edit('editEvent', b.dataset.editEvent); return; }
    if ((b = t.closest('[data-edit-details]'))) { edit('editDetails', b.dataset.editDetails); return; }
    if ((b = t.closest('[data-suggest]'))) {
      const under = stack.filter(x => x.dataset.pid).pop();
      const pid = b.dataset.pid || (under && under.dataset.pid);
      // Somebody who may add it adds it, in the app's editor; anybody else suggests it.
      if (b.classList.contains('add-box') && b.dataset.suggest === SUGGEST.event && may('event.edit', pid)) {
        edit('addEvent', pid);
        return;
      }
      if (b.classList.contains('add-box') && b.dataset.suggest === SUGGEST.service && may('schedule.create', pid)) {
        edit('addService', pid);
        return;
      }
      // From an event's card, that event is what it is about.
      const from = b.dataset.suggestEvent && findEvent(b.dataset.suggestEvent);
      suggest(pid, b.dataset.suggest, from ? { id: String(from.id), label: eventLine(from) } : null);
      return;
    }
    if (t.closest('[data-become-editor]')) { becomeEditor(); return; }
    if (t.closest('[data-disclaimer]')) { openDisclaimer(); return; }
    // A link on the page to one of the site's own (/smg), opened in place as
    // a link inside it is; a new tab, or a parish not loaded yet, follows it.
    if ((b = t.closest('a[data-go]'))) {
      const path = b.getAttribute('href');
      const r = readPath(path);
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || !(r.parish || r.join)) return;
      ev.preventDefault();
      go(path);
      return;
    }
    // A gallery's picture is a link to itself, for a card painted before
    // this script came: here it opens the viewer, at that picture.
    if ((b = t.closest('[data-poster]'))) {
      if (b.tagName === 'A') {
        if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        ev.preventDefault();
      }
      openPoster(b.dataset.poster, Number(b.dataset.posterAt) || 0);
      return;
    }
    if ((b = t.closest('[data-mark]'))) {
      toggleMark(b.dataset.mark, b.dataset.id);
      const on = isMarked(b.dataset.mark, b.dataset.id);
      b.classList.toggle('on', on);
      afterMarks();
      // A whole service just saved: its calendar link there and then.
      const box = b.dataset.mark === 'rule' && b.closest('.sheet')?.querySelector('[data-savecal]');
      if (box) { if (on) offerSavedCalendar(box); else paint(box, ''); }
      return;
    }
    if ((b = t.closest('[data-view]'))) { openView(b.dataset.view); return; }
    if ((b = t.closest('[data-parish]'))) {
      // An event's Parish, over that parish's own card, is a step back to it.
      const top = stack[stack.length - 1], under = stack[stack.length - 2];
      if (top && top._event && b.closest('.sheet') === top && under && under.dataset.pid === b.dataset.parish) { popSheet(); return; }
      openParish(b.dataset.parish);
      return;
    }
    if ((b = t.closest('[data-event]'))) {
      // The date its card is open on, in its own Calendar: back up to it, not a second card of it.
      if (b.getAttribute('aria-current') === 'true') { const sc = b.closest('.sheet-scroll'); if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      openEvent(b.dataset.event);
      return;
    }
    // Month: its pill beside a Calendar's title, and its grid's own buttons (next/month.js).
    // In the Month view the month is open for good: its name is only its name.
    if ((b = t.closest('[data-wk-month]'))) { const el = b.closest('.sheet'); if (el && !monthView(el)) setMonth(el, !el._month); return; }
    if ((b = t.closest('[data-wk-day]'))) { const el = b.closest('.sheet'); if (el) goToDay(el, b.dataset.wkDay); return; }
    if ((b = t.closest('[data-wk-today]'))) {
      const el = b.closest('.sheet');
      if (el && monthView(el)) { if (window.NextMonth) window.NextMonth.mark(el, todayKey()); pickInMonth(el, todayKey()); return; }
      if (el) goToDay(el, todayKey());
      return;
    }
    if (window.NextMonth && window.NextMonth.click(t)) return;
    if ((b = t.closest('[data-jump]'))) {
      // Tomorrow on: a card's Today goes on in the card's own Calendar, the
      // page's in the In view card's.
      // Your Today's goes on in your Favourites' card, or your Saved.
      const sheet = b.closest('.sheet');
      const k = addDays(todayKey(), 1);
      if (sheet) toDay(sheet, k);
      else if (b.dataset.mine === 'fav') { const c = COLL.get('list-fav'); if (c) { openCollection(c); toDay(stack[stack.length - 1], k); } }
      else if (b.dataset.mine === 'bm') toDay(openBookmarks(), k);
      else openInView({ at: k });
      return;
    }

    // Days: a day's own link.
    if ((b = t.closest('[data-copy-day]'))) { copyDay(b); return; }
    if ((b = t.closest('[data-copy-text]'))) { copyAddress(b); return; }

    // The filters apply as you tap; the map is above them.
    // From the page's button or the dock's: a second tap on the same one puts it away.
    if ((b = t.closest('[data-filters], [data-card-filters]'))) {
      const scope = scopeOf(b);
      if (fpop && fpop.scope === scope && fpop.btn === b) closeFilters();
      else if (scope === 'page') setPanel(true, { btn: b });
      else openFilters(b, scope);
      return;
    }
    if ((b = t.closest('[data-set="donate"]')) && top) { setDonate(top, b.dataset.val); return; }
    // A card's own Filters' pills.
    if ((b = t.closest('[data-set^="card:"]')) && (fpop || top)) {
      const el = fpop && fpop.scope !== 'page' ? fpop.scope : top;
      setCardFilter(el, b.dataset.set.slice(5), b.dataset.val);
      syncCounts();
      renderFilters();
      return;
    }
    if ((b = t.closest('[data-set]'))) { setFilter(b.dataset.set, b.dataset.val); return; }

    if ((b = t.closest('[data-inlist]'))) {
      const pid = top.dataset.pid;
      toggleInList(b.dataset.inlist, pid);
      b.classList.toggle('on', inList(b.dataset.inlist, pid));
      return;
    }

    if ((b = t.closest('[data-act]'))) {
      const a = b.dataset.act;
      if (a === 'close') return popSheet();
      if (a === 'totop' && top) {
        const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
        top.querySelector('.sheet-scroll').scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
        return;
      }
      if (a === 'unfocus' && top) return unfocusCard(top);
      if (a === 'card-filters-done') { closeFilters(); return; }
      if (a === 'card-filters-clear' && (fpop || top)) { unfocusCard(fpop && fpop.scope !== 'page' ? fpop.scope : top); syncCounts(); renderFilters(); return; }
      if (a === 'search-coll' && searchState) {
        rememberQuery(searchState.q);
        return openCollection({ id: 'search', title: `“${searchState.q}”`, kicker: 'Search', blurb: `Parishes matching “${searchState.q}”.`, tint: '#475569', ids: searchState.ps.map(p => p.id) });
      }
      if (a === 'clear-filters') { S.f = blankFilters(); S.juris = null; refilter(); return; }
      if (a === 'filters-done') { setPanel(false); return; }
      if (a === 'save-view') {
        const path = pathOf(viewSegs());
        toast(toggleSavedView(path) ? 'Saved to your lists' : 'Removed from your lists');
        renderLists();
        return;
      }
      if (a === 'bookmark' && top && top._event) return bookmarkEvent(top._event);
      if (a === 'bookmarks') return openBookmarks();
      if (a === 'adddate' && top && top._event) return openAddDate(b, top._event);
      if (a === 'savedcal') return openSavedCalendar(b);
      if (a === 'listcal' && top && top._coll && top._coll.listId) return openListCalendar(b, top._coll.listId);
      if (a === 'parishcal' && top && top.dataset.pid) return openParishCalendar(fromMenu || b, top.dataset.pid);
      if (a === 'cal-list') return openListCalendar(fromMenu || b, b.dataset.id);
      if (a === 'cal-fav') {
        if (!isFav(b.dataset.pid)) toggleFav(b.dataset.pid);
        return openListCalendar(fromMenu || b, 'fav');
      }
      // Every week of a service is Save, and so the Saved calendar.
      if (a === 'cal-series') {
        if (!isMarked('rule', b.dataset.id)) { toggleMark('rule', b.dataset.id); afterMarks(); toast('Saved'); }
        return openSavedCalendar(fromMenu || b);
      }
      if (a === 'cal-copy') {
        navigator.clipboard.writeText(b.dataset.url).then(() => toast('Link copied'), () => toast('Could not copy'));
        return;
      }
      if (a === 'share') {
        if (top && top._segs) return share(top._coll ? (top._shown || top._coll).title : top._event ? top._event.title : S.byId.get(top.dataset.pid)?.name || '', pathOf(top._segs));
        if (top && top._coll) { const c = top._shown || top._coll; return share(c.title, pathOf(c.shareSegs || pageSegs())); }
        return;
      }
      if (a === 'share-parish') { const p = S.byId.get(top.dataset.pid); return share(p.name, pathOf(segsFor({ parish: p }))); }
      if (a === 'fav') {
        const pid = top.dataset.pid;
        toggleFav(pid);
        b.classList.toggle('on', isFav(pid));
        b.innerHTML = isFav(pid) ? I.starOn : I.star;
        return;
      }
      if (a === 'addlist') return openAddToList(top.dataset.pid);
      if (a === 'addparishes') return addParishes(top._coll.listId);
      // The bar's +: whoever may add an event adds one; anybody else suggests one.
      if (a === 'addevent') return may('event.edit', top.dataset.pid) ? addEventAt(top.dataset.pid) : suggest(top.dataset.pid, SUGGEST.event);
      if (a === 'more') return openMore(top.dataset.pid, b);
      if (a === 'juris-of') { const p = S.byId.get(top.dataset.pid); const c = COLL.get('j-' + p.jurisdiction); if (c) openCollection(c); return; }
      if (a === 'newlist') {
        const name = prompt('Name your list', 'Parishes to visit');
        if (!name) return;
        const l = newList(name, top.dataset.pid);
        toast(`Added to “${l.name}”`);
        popSheet();
        return;
      }
      if (a === 'deleteview') {
        const path = top._coll.viewPath;
        if (path && isSavedView(path)) toggleSavedView(path);
        renderLists();
        popSheet();
        toast('Removed from your lists');
        return;
      }
      if (a === 'savelist') {
        listFrom(top._coll);
        return;
      }
      // From a card's Subscribe: its parishes as a list, whose calendar it then is.
      if (a === 'cal-newlist' && top && top._coll) return openListCalendar(fromMenu || b, listFrom(top._coll, cardParishes(top).map(p => p.id)).id);
      if (a === 'renamelist') {
        const l = listById(top._coll.listId);
        if (!l) return;
        const name = prompt('Rename your list', l.name);
        if (!name || !name.trim() || name.trim() === l.name) return;
        const now = renameList(l.id, name);
        if (!now) return;
        top._coll = { ...top._coll, title: now.name };
        $$('h1, .gtitle b', top).forEach(h => { if (h.textContent === l.name) h.textContent = now.name; });
        toast(`Renamed to “${now.name}”`);
        return;
      }
      if (a === 'deletelist') {
        const l = listById(top._coll.listId);
        if (!l || !confirm(`Delete “${l.name}”? The parishes in it are not touched.`)) return;
        deleteList(l.id);
        popSheet();
        toast(`Deleted “${l.name}”`);
        return;
      }
      if (a === 'more-items') { top.querySelector('.clist').insertAdjacentHTML('beforeend', top._rest()); b.remove(); return; }
      if (a === 'coll-all') { const c = top._coll; openCollection(byFilters({ ...c, ids: null, juris: null })); return; }
      // A card's map out to all its parishes, or to the nearest of them.
      if (a === 'map-all' && S.mapCard) { showAllOf(S.mapCard.el); return; }
      if (a === 'coll-nearest' && S.mapCard) {
        const el = S.mapCard.el, o = map.getCenter();
        el.querySelector('.sheet-scroll').scrollTo({ top: 0, behavior: 'smooth' });
        nearestIn(el._coll.ids, { lat: o.lat, lng: o.lng });
        return;
      }
    }
  });
  $('#scrim').addEventListener('click', () => popSheet());
  document.addEventListener('keydown', (e) => {
    const line = (e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-line]') ? e.target : null;
    if (line) { e.preventDefault(); line.click(); return; }
    if (e.key !== 'Escape') return;
    if (fpop) closeFilters();
    else if (menu) closeMenu();
    else if (stack.length) popSheet();
    else if (document.body.classList.contains('map-full')) setFullscreen(false);
    else if (panelOpen()) setPanel(false);
  });
  $('#btn-fullscreen').addEventListener('click', () => setFullscreen(!document.body.classList.contains('map-full')));
  document.addEventListener('keydown', (e) => {
    // "/" opens search on a keyboard, as most sites do.
    if (e.key === '/' && !stack.length && !/input|textarea/i.test(document.activeElement?.tagName || '')) { e.preventDefault(); openSearch(); }
  });
  $('#btn-locate').addEventListener('click', locate);

  // A card's Calendar goes on as it is scrolled, a fortnight at a time, to a year.
  const moreIO = new IntersectionObserver((ents) => {
    for (const en of ents) {
      const el = en.isIntersecting && en.target.closest('.sheet');
      if (!el || el._growing || el._days >= 365) continue;
      el._growing = growComingUp(el).finally(() => { el._growing = null; });
    }
  }, { rootMargin: '400px' });

  // ── The bundle, held and re-read ──────────────────────────────────────

  /** What the page reads from the bundle it has just been given. */
  function adopt() {
    S.parishes = window.agoraBundle.parishes();
    S.byId = new Map(S.parishes.map(p => [p.id, p]));
    S.rules = window.agoraBundle.schedules();
    S.rulesByParish = new Map();
    for (const r of S.rules) {
      if (!S.rulesByParish.has(r.parish_id)) S.rulesByParish.set(r.parish_id, []);
      S.rulesByParish.get(r.parish_id).push(r);
    }
  }
  /**
   * After a write: the bundle again, past the browser's copy, as the app does
   * (app.js fetchSchedules({ fresh })), then the page and every open card
   * drawn from it. `through` is a day the page must now hold, such as the
   * last date of an event just published.
   */
  async function reload({ through = null } = {}) {
    const end = [S.loadedTo, through, addDays(todayKey(), 60)].filter(Boolean).sort().pop();
    await window.agoraBundle.load({ from: new Date().toISOString(), to: new Date(Date.parse(end + 'T14:00:00Z')).toISOString(), fresh: true });
    S.loadedTo = end;
    S.loads++;
    adopt();
    renderInView();
    renderFeeds();
    renderLists();
    syncMap();
    repaintSheets();
    // A card that followed its date onto a new rule has a new link.
    syncURL();
  }

  // ── The editor, loaded when it is wanted ──────────────────────────────
  //
  // next/editing.js and what it rests on, in /admin's order: the app's
  // add-event editor and its helpers, a rule's form, a parish's details (the
  // short link it suggests). Not in index.html: no visitor uses any of it, and
  // its ~100 KB stood between every visitor and the map. It loads as soon as
  // the sign-in says this account may edit something (checkSignIn), and every
  // editing control goes through edit(), which waits for it, so a tap that
  // beats the download still opens its form.
  const EDITING_SCRIPTS = [
    '/shared/read-from.js', '/shared/acronym-suggest.js', '/shared/logo-image.js',
    '/shared/kind-picker.js', '/shared/lang-picker.js', '/shared/event-checks.js',
    '/shared/sse.js', '/shared/signs.js', '/shared/parish-picker.js', '/shared/venue-picker.js',
    '/shared/whatsapp-words.js', '/shared/suggested-change.js', '/shared/card-face.js', '/shared/event-editor.js', '/shared/time-field.js', '/shared/rule-form.js',
    '/next/editing.js',
  ];
  const editingScripts = new Map();   // src → its load; a failed one is tried again
  let editingReady = null;
  function loadScript(src) {
    if (!editingScripts.has(src)) {
      const p = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.async = false;   // fetched together, run in this order
        s.onload = resolve;
        s.onerror = () => reject(new Error(`Could not load ${src}`));
        document.body.appendChild(s);
      });
      p.catch(() => editingScripts.delete(src));
      editingScripts.set(src, p);
    }
    return editingScripts.get(src);
  }
  function editing() {
    if (!editingReady) {
      editingReady = Promise.all([...EDITING_SCRIPTS.map(loadScript), loadPicker()]).then(() => {
        // What editing.js works on: this page, through the same questions it asks itself.
        window.NextEdit.init({
          parish: (id) => S.byId.get(id),
          parishes: () => S.parishes,
          rule: (id) => S.rules.find(r => String(r.id) === String(id)),
          // The rules of the timetable line a rule is on: a date's "Edit series" edits the line.
          line: (id) => {
            const r = S.rules.find(x => String(x.id) === String(id));
            return r ? [...lineRuleIds(r.parish_id, String(r.id))] : [String(id)];
          },
          event: findEvent,
          retarget: (from, to) => {
            const e = findEvent(to);
            for (const el of stack) if (el._event && String(el._event.id) === String(from)) el._event = e || { ...el._event, id: to };
          },
          today: todayKey,
          may,
          reload,
          openParish: (id) => openParish(id),
          // The page's own viewer, a gallery's pictures to swipe through.
          openPoster: (value, at) => openPoster(value, at),
          avatar,
          toast,
          recheck: checkSignIn,
          draftsChanged: refreshWhatsapp,
          settleSuggestion,
        });
        return window.NextEdit;
      });
      editingReady.catch(() => { editingReady = null; });
    }
    return editingReady;
  }
  /** An editing control: `name` of editing.js's, with these, once it is here. */
  function edit(name, ...args) {
    return editing().then(E => E[name](...args)).catch(err => {
      console.error(err);
      toast('Could not open the editor. Check the connection and try again.');
    });
  }

  // ── Boot ──────────────────────────────────────────────────────────────

  async function boot() {
    // A page kept for no signal (sw.js) can be older than this file: one from
    // before morph.js names no such script, and nothing here draws without it.
    if (!window.AgoraMorph) await loadScript('/shared/morph.js');
    // Nor, from before galleries, posters.js and its styles: a poster of
    // several pictures. The styles are not waited for: a gallery without
    // them is its pictures in a row, still there to see.
    if (!window.AgoraPosters) {
      loadCss('/shared/posters.css').catch(() => {});
      await loadScript('/shared/posters.js');
    }
    // The WhatsApp reply's ?draft=241, and its ?wa=<token> to a phone nobody
    // linked, before the address is tidied.
    const linkedDraft = new URLSearchParams(location.search).get('draft');
    const phoneToken = new URLSearchParams(location.search).get('wa');
    const arrivedAt = location.pathname + location.search;
    // Back from a Sign in: read before the map uses it up (startMap).
    const kept = readSignInView();
    // Who is looking, alongside everything else; the cards ask it as they open.
    const signedIn = checkSignIn();
    const mapStarted = startMap().catch(err => console.warn('map', err));
    const t = todayKey();
    // The loader's tree grows with each real step, as it does at / (app.js).
    const step = (line, p) => { if (window.lsLog) window.lsLog(line); if (window.lsProgress) window.lsProgress(p); };
    step('GET /api/bundle …', 0.15);
    await window.agoraBundle.load({ from: new Date().toISOString(), to: new Date(Date.parse(addDays(t, 60) + 'T14:00:00Z')).toISOString() });
    S.loadedTo = addDays(t, 60);
    // Widened from nothing: a list read before the bundle came (the map's
    // first move) is not kept (feedFor, feedRange).
    S.loads++;
    adopt();
    step(`✓ ${S.parishes.length} parishes, ${S.rules.length} service times`, 0.6);
    if (S.loc) document.body.classList.add('located');
    // What the address asks for. The older /#sgr is /sgr. The address
    // becomes the page's own below, so the link is read here, once.
    const path = location.pathname;
    const route = readPath(path);
    const h = decodeURIComponent(location.hash.slice(1));
    if (h && !route.parish) { const p = parishBySlug(h); if (p) route.parish = p.id; }
    // The shelves first: a link to one of them (/sun/liturgy, /greek) is its card.
    renderCollections();
    // greek.orthodoxy.au never gets here: the Worker sends it to /greek (lib/admin-host.mjs).
    // A link that opens a card keeps its filters to the card, over a plain
    // page; one that opens none (/greek/qld), or the map's own address kept by
    // a Sign in with no card open, is the map's.
    const asCard = !(kept && !kept.card) && opensCard(route, path);
    if (!asCard) { S.juris = route.juris; S.f = route.f; }
    renderJurisChips();
    renderInView();
    renderActive();
    renderFeeds();
    // The sign-in can answer before the parishes are here to name.
    paintWhatsapp();
    // The page's own address first, so a card opened from a link is one step
    // back from the page rather than from wherever the person came from.
    // ?app was the old lite card's way into the app, and means nothing now.
    const q = new URLSearchParams(location.search);
    q.delete('app');
    q.delete('draft');
    q.delete('wa');
    try { history.replaceState({ depth: 0 }, '', pathOf(pageSegs()) + (q.toString() ? `?${q}` : '')); } catch { /* sandboxed */ }
    renderLink();
    step('✓ page drawn', 0.7);
    // Signed in, role or not: the account's favourites and lists, once the
    // parishes they name are here to draw.
    signedIn.then(any => any && syncSaved()).then(got => {
      if (!got) return;
      if (!S.who.signedIn) { S.who = { ...NOBODY, signedIn: true, identity: got.identity }; syncAccount(); }
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncSaved(); });
    }).catch(() => {});
    await mapStarted;
    // What the map shows, counted now the parishes are here. Its first count
    // can come before them (map.js counts 150ms after its style is read) and
    // find none, and a date's card (/2026-11-18) is the parishes in view: it
    // opened on "0 parishes in Sydney" (Kevin, 12 Nov 2026).
    onView();
    // The card a link names, one step on from the plain page: closing it is
    // that page, whose map is drawn first.
    if (asCard) refilter({ url: 'none' });
    // A link opened before anybody looked at the page's map (frameCard): back
    // from signing in, the map is where they had it.
    S.cold = asCard && !kept;
    const opening = asCard ? openRoute(route, path, { animate: false }) : applyPage(route, { animate: false });
    // A card painted for a link this page did not open (a parish since gone),
    // once an event the bundle did not hold has been read.
    Promise.resolve(opening).catch(() => {}).then(() => { S.cold = false; $$('#sheets > .ssr').forEach(x => x.remove()); });
    // /admin's New parish asks only what the row needs, then sends its maker
    // here to finish it: the logo, the buttons, the links, the Maps place.
    let made = null;
    try { made = sessionStorage.getItem('agora-edit-parish'); sessionStorage.removeItem('agora-edit-parish'); } catch { /* storage refused */ }
    if (made && made === route.parish) {
      signedIn.then(() => { if (may('parish.edit', made)) edit('editDetails', made); }).catch(() => {});
    }
    // The WhatsApp reply's link: its draft, over the parish card it opened.
    openLinkedDraft(signedIn, linkedDraft, arrivedAt);
    // The reply's link to a phone nobody linked: the card that links it.
    openPhoneLinkFromReply(signedIn, phoneToken, arrivedAt);
    // A join link (/join, /smg/join): the sign-up form, over the card it opened.
    if (route.join) joinFrom(route, opening);
    // The map a link framed (/greek/qld) shows other parishes: count again.
    onView();
    // The loader is the map's: it goes when the map has drawn, its tiles in
    // and its dots on. Not on 'idle', which a ringing halo never lets come.
    if (map) {
      step('Drawing the map…', 0.85);
      await S.mapLoaded;
      if (!map.areTilesLoaded()) {
        await new Promise(resolve => {
          const done = () => { if (map.areTilesLoaded()) { map.off('render', done); resolve(); } };
          map.on('render', done);
        });
      }
    }
    if (window.lsHide) window.lsHide();
  }
  boot().catch(err => {
    console.error(err);
    if (window.lsHide) window.lsHide();
    $('#today').innerHTML = `<div class="tempty">Couldn’t load the parishes. ${esc(err.message)}</div>`;
    $('#today').hidden = false;
  });
  // map.js rebuilds its own style on a scheme change; the colours this page
  // stamps inline are lifted for the dark scheme, so they are stamped again.
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    renderJurisChips();
    renderInView();
  });
})();
