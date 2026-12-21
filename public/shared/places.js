// Where an event is, as its card says it and as Google Maps is asked.
//
// Kevin, 4 Dec 2026: an event at the parish should open the parish's own
// Google Maps place, not a pair of coordinates; the line that says where
// should be the parish itself, a pill to tap, when that is where it is (and
// the other parish's pill when it is held there); and words typed for a place
// of its own should stay words to copy, with Google Maps asked for those
// words rather than for the pin a geocoder guessed from them. The prompt was
// /955, a lunch "in the Church Hall" at Crows Nest that the geocoder put in
// Papua New Guinea: Nominatim's first "Church Hall" anywhere in Oceania.
//
// The four stored fields (worker/lib/venues.mjs) are read here as one of
// three answers, the same everywhere a place is shown or looked up:
//
//   home     at the parish's own church — nothing named, the host itself, or
//            words that only name a part of it ("Church Hall", "the hall",
//            "St George Hall" at St George's): a ROOM, shown under the
//            parish, never looked up, its pin and Maps place the parish's
//   parish   at another parish's church (location_parish_id)
//   words    a place of its own: the words, to copy; Maps searches them
//
// A room is decided by the words alone, at read time, so nothing stored has
// to change and a row written before this file reads the same way. Words with
// a number in them are an address and never a room ("Parish hall, 86 Kenny
// St" is somewhere a visitor can be sent; lib/parish-match.mjs isOwnVenue
// drops the ones that are only the parish's own address).
//
// Classic script, dual shape: window.AgoraPlaces for the page, the map and
// /admin, module.exports for the Worker (page-card.mjs paints the same card,
// ics.mjs writes the same location line, admin.mjs never looks a room up).
(function (root) {
  // A part of a church's grounds, and the words around one.
  const ROOM = new Set(['hall', 'halls', 'room', 'rooms', 'centre', 'center', 'courtyard', 'yard',
    'garden', 'gardens', 'grounds', 'carpark', 'parking', 'kitchen', 'library', 'office', 'offices',
    'school', 'classroom', 'classrooms', 'gym', 'gymnasium', 'auditorium', 'lounge', 'foyer', 'narthex',
    'nave', 'crypt', 'basement', 'chapel', 'canteen', 'cafeteria', 'annex', 'annexe', 'marquee', 'stage',
    'premises', 'oval', 'playground', 'boardroom', 'bookshop', 'bookstore', 'veranda', 'verandah',
    'balcony', 'terrace', 'undercroft', 'building', 'house', 'presbytery', 'rectory']);
  // Words that go with a room without saying it is elsewhere.
  const AROUND = new Set(['the', 'our', 'its', 'a', 'an', 'at', 'in', 'inside', 'of', 'on', 'and', 'by', 'to',
    'next', 'behind', 'beside', 'upstairs', 'downstairs', 'upper', 'lower', 'ground', 'first', 'second',
    'floor', 'level', 'main', 'old', 'new', 'small', 'big', 'large', 'little', 'side', 'back', 'front', 'rear',
    'church', 'churches', 'parish', 'community', 'function', 'functions', 'youth', 'sunday',
    'meeting', 'fellowship', 'social', 'multipurpose', 'multi', 'purpose',
    'st', 'saint', 'saints', 'sts', 'ss', 'holy', 'orthodox', 'cathedral', 'monastery', 'convent',
    'greek', 'antiochian', 'russian', 'serbian', 'romanian', 'macedonian', 'ukrainian', 'bulgarian',
    'georgian', 'syrian', 'coptic']);
  // The kind of church: "the Cathedral" from a parish that is not one is the
  // archdiocese's, somewhere else.
  const KINDS = new Set(['cathedral', 'monastery', 'convent']);

  /** Lower case, no accents, "Mary's" → "mary", words only. */
  const words = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[‘’ʼ]/g, "'").replace(/'s\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

  /** "St George Cathedral, Redfern" → the words of "St George Cathedral": the dedication, never the suburb. */
  const nameWords = (p) => {
    const n = String((p && p.name) || '');
    const i = n.lastIndexOf(',');
    return words(i < 0 ? n : n.slice(0, i));
  };

  /**
   * Do these words only name the parish's own church, or a part of it?
   *
   * @param {string} text  the place in words, as typed or read off a poster
   * @param {{name?: string}} [parish]  the host: its dedication counts as the church's
   * @returns {string|null}
   *   null  somewhere else, or not sure: the words stand as a place of their own
   *   ''    the church itself ("St George Cathedral", "the church")
   *   text  a room there ("Church Hall"), as typed, to say under the parish
   */
  function roomOf(text, parish) {
    const t = String(text || '').trim();
    const w = words(t.replace(/\bcar\s+park\b/ig, 'carpark'));
    if (!w.length || w.some(x => /\d/.test(x))) return null;
    const own = new Set(nameWords(parish));
    const ownKinds = new Set(words(`${(parish && parish.name) || ''} ${(parish && parish.full_name) || ''}`).filter(x => KINDS.has(x)));
    let rooms = 0;
    for (const x of w) {
      if (KINDS.has(x) && !ownKinds.has(x)) return null;
      if (ROOM.has(x)) rooms++;
      else if (!AROUND.has(x) && !own.has(x)) return null;
    }
    return rooms ? t : '';
  }

  /**
   * Where an event (or a date of a service) is, as one of the three.
   *
   * @param {object} e  location_parish_id, location_override, location_lat/lng, parish_id
   * @param {(id: string) => object|undefined} parishOf
   * @returns {{kind: 'home', at: object|null, room: string|null}
   *   | {kind: 'parish', at: object}
   *   | {kind: 'words', words: string, lat: number|null, lng: number|null}}
   */
  function whereOf(e, parishOf) {
    const host = (e && e.parish_id && parishOf(e.parish_id)) || null;
    const vid = e && e.location_parish_id && e.location_parish_id !== e.parish_id ? e.location_parish_id : null;
    const venue = vid ? parishOf(vid) : null;
    if (venue) return { kind: 'parish', at: venue };
    const text = e && typeof e.location_override === 'string' ? e.location_override.trim() : '';
    if (text) {
      const room = roomOf(text, host);
      if (room == null || !host) {
        return { kind: 'words', words: text,
          lat: e.location_lat != null ? Number(e.location_lat) : null, lng: e.location_lng != null ? Number(e.location_lng) : null };
      }
      return { kind: 'home', at: host, room: room || null };
    }
    return { kind: 'home', at: host, room: null };
  }

  const ok = (lat, lng) => lat != null && lng != null && lat !== '' && lng !== '' && isFinite(lat) && isFinite(lng);
  /** Google Maps at a pin: the place there, never directions to it. */
  const pinHref = (lat, lng) => (ok(lat, lng) ? `https://www.google.com/maps/search/?api=1&query=${Number(lat)},${Number(lng)}` : '');
  /** Google Maps asked for words, as a person would type them. */
  const searchHref = (text) => (String(text || '').trim() ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(String(text).trim())}` : '');
  /** A parish's Google Maps: its own place where somebody picked one, else its pin (lite-page.mjs mapsHref). */
  const parishHref = (p) => (!p ? '' : p.maps_url || pinHref(p.lat, p.lng));

  /** Where Google Maps opens for a place: the parish's place, or the words. */
  function mapsHref(w) {
    if (!w) return '';
    if (w.kind === 'words') return searchHref(w.words);
    return parishHref(w.at);
  }

  /** The place as a calendar's location line takes it, whole enough for its own map to find. */
  function calendarText(w) {
    if (!w) return '';
    if (w.kind === 'words') return w.words;
    const p = w.at;
    if (!p) return w.room || '';
    return [w.room, p.name, p.address].filter(Boolean).join(', ');
  }

  /** The pin a place is at: its own, or its parish's. Null when only words say where. */
  function pinOf(w) {
    if (!w) return null;
    if (w.kind === 'words') return ok(w.lat, w.lng) ? { lat: w.lat, lng: w.lng } : null;
    return w.at && ok(w.at.lat, w.at.lng) ? { lat: Number(w.at.lat), lng: Number(w.at.lng) } : null;
  }

  /**
   * What a parish's Find asks Google for (its details' Find, and /admin's
   * Find pass): its full name and the suburb from its address. With no
   * address, the suburb its short name ends with ("…, Mawson"), unless the
   * name already says it: without it, a parish with no address found a
   * church of another name 24 km off (Find pass, 14 Dec 2026).
   */
  function findQuery(p) {
    if (!p) return '';
    const base = String(p.full_name || p.name || '').trim();
    let where = String(p.address || '').split(',').slice(-2, -1)[0] || '';
    if (!where.trim()) {
      const tail = String(p.name || '').split(',').slice(1).pop() || '';
      const said = ` ${words(base).join(' ')} `;
      if (words(tail).length && !said.includes(` ${words(tail).join(' ')} `)) where = tail;
    }
    return `${base} ${where.trim()}`.trim();
  }

  /**
   * A place found on Google Maps, as the words a place of its own keeps: its
   * name over its address, the way the card's place line says it (the name
   * before the first comma, the rest under it) and the way Google Maps finds
   * it again when the card's button searches for the words. Kevin, 20 Dec
   * 2026: "Darling Square, Darling Harbour" became "Darling Square, 35
   * Tumbalong Blvd, Haymarket NSW 2000". The country goes for Australia,
   * where nearly every place is; it stays for anywhere else.
   */
  function placeWords(pl) {
    const name = String((pl && pl.name) || '').trim();
    const addr = String((pl && pl.address) || '').trim().replace(/,\s*Australia$/i, '');
    if (!name) return addr;
    if (!addr) return name;
    // A street address found as itself: its name is the address's first part.
    if (addr.toLowerCase().startsWith(name.toLowerCase())) return addr;
    return `${name}, ${addr}`;
  }

  /**
   * A Google Maps link, pasted where a place's words go: a share link from
   * the phone app (maps.app.goo.gl), an old goo.gl/maps one, or a link off
   * google.com/maps or maps.google.com. The Worker opens it (POST
   * /api/admin/places), since only Google's redirect says which place it is.
   */
  const MAPS_LINK = /^https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]{2,8}\/maps|maps\.google\.[a-z.]{2,8})(?:[/?#]|$)/i;
  const isMapsLink = (s) => MAPS_LINK.test(String(s || '').trim());

  const api = { roomOf, whereOf, mapsHref, parishHref, pinHref, searchHref, calendarText, pinOf, placeWords, isMapsLink, findQuery };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.AgoraPlaces = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
