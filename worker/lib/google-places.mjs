// Google Maps places: searched for a person to pick from, opened from a
// pasted link, and asked for a save that has only words.
//
// Kevin, 20 Dec 2026: the Orthodox Run Club's Night Run (/1006) was at
// "Darling Square, Darling Harbour". OpenStreetMap (Nominatim, geocode.mjs)
// has nothing for those words, since it wants a street address or a bare
// name, not a place and the area round it. So the event kept its parish's
// pin, 5 km away at Lilyfield, and the Where box had no way to ask Google,
// which the parish form's Find has done since October.
//
// So a place in words is now asked of Google Maps first:
//
//   searchPlaces   what Google has for the words, near the parish, for a
//                  person to pick (the parish form's Find, the Where box's)
//   openMapsLink   a pasted Google Maps link, read for the place it names: a
//                  share link from the phone app is a short maps.app.goo.gl
//                  one that says nothing until its redirect is read, which
//                  only the Worker can do
//   placePin       a save with words and no pin: Google's first answer, kept
//                  only near the parish (NEAR_KM) unless the words name a
//                  region, as geocode() keeps OpenStreetMap's
//
// Each fails soft: no key, a key Google refuses, or Google busy all answer
// "nothing", and the caller goes on to OpenStreetMap, a pasted link or a pin
// placed by hand.

import { kmBetween, NEAR_KM, namesRegion } from './geocode.mjs';

/** How far round the parish Google is asked to look first, as the parish form's Find. */
export const RADIUS_M = 5000;
/** The widest bias Places takes: for a save's one answer, which may be a retreat a long drive away. */
export const WIDE_M = 50000;

/**
 * Why Google refused a Places search, in words that say where to fix it.
 *
 * Every 403 used to read "not enabled for the Places API", which sent an owner
 * who HAD enabled it hunting in the wrong place. Google's body names the
 * reason, and the three common ones are each fixed somewhere different in the
 * Cloud console — so say which, and quote Google after it.
 */
export function placesRefusal(status, body) {
  const err = (body && body.error) || {};
  const reasons = (err.details || []).map(d => d && d.reason).filter(Boolean);
  const has = (r) => reasons.includes(r) || String(err.message || '').includes(r);
  const google = err.message ? ` Google said: “${err.message}”` : '';
  let why;
  if (has('SERVICE_DISABLED')) {
    why = 'Places API (New) is not enabled in the Google Cloud project this key belongs to — check it is the same project as the key (Credentials shows which).';
  } else if (has('API_KEY_SERVICE_BLOCKED')) {
    why = 'The key has API restrictions that do not include Places API (New). Credentials → this key → API restrictions → add it, keeping the Calendar API beside it.';
  } else if (has('API_KEY_HTTP_REFERRER_BLOCKED') || has('API_KEY_IP_ADDRESS_BLOCKED')
      || has('API_KEY_ANDROID_APP_BLOCKED') || has('API_KEY_IOS_APP_BLOCKED')) {
    why = 'The key is restricted to certain websites or addresses, and this search runs on Cloudflare\u2019s servers. Credentials → this key → Application restrictions → None.';
  } else if (has('API_KEY_INVALID')) {
    why = 'Google does not recognise the key on this deployment.';
  } else if (status === 403) {
    why = 'Google refused the key for the Places API.';
  } else if (status === 429) {
    why = 'Google\u2019s limit on searches a minute, set in the Google Cloud project this key belongs to, was reached. Try again in a minute.';
  } else {
    why = `Google answered ${status}.`;
  }
  return `${why}${google} You can paste a Maps link instead.`;
}

const finite = (n) => n != null && n !== '' && Number.isFinite(Number(n));
const pinOk = (p) => !!p && finite(p.lat) && finite(p.lng);

/**
 * Search Google Maps (Places API, New) for words.
 *
 * @param {string|null} key   GOOGLE_API_KEY, read
 * @param {string} query
 * @param {object} [o]
 *   near    {lat, lng}: where to look first (a bias, never a fence)
 *   radius  metres round `near`, at most WIDE_M
 *   max     how many places
 * @returns {Promise<{configured: boolean, places: object[], error?: string, busy?: true}>}
 *   places: {id, name, address, lat, lng, url}
 *   busy: Google's searches-a-minute limit (429), which passes in a minute;
 *   /admin's Find pass waits and asks again.
 */
export async function searchPlaces(key, query, { near = null, radius = RADIUS_M, max = 6, fetchImpl = null } = {}) {
  const q = String(query || '').trim();
  if (!key) return { configured: false, places: [], error: 'No Google API key on this deployment.' };
  if (!q) return { configured: true, places: [], error: 'Say what to search for.' };
  const body = { textQuery: q, maxResultCount: max };
  if (pinOk(near)) {
    body.locationBias = { circle: {
      center: { latitude: Number(near.lat), longitude: Number(near.lng) },
      radius: Math.min(Math.max(Number(radius) || RADIUS_M, 1), WIDE_M),
    } };
  }
  let res;
  try {
    res = await (fetchImpl || fetch)('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.location,places.googleMapsUri',
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    return { configured: true, places: [], error: `Could not reach Google: ${e.message}` };
  }
  if (!res.ok) {
    const g = await res.json().catch(() => null);
    return { configured: res.status !== 403, places: [], error: placesRefusal(res.status, g),
      ...(res.status === 429 ? { busy: true } : {}) };
  }
  const data = await res.json().catch(() => ({}));
  return {
    configured: true,
    places: (data.places || []).map(p => ({
      id: p.id,
      name: p.displayName && p.displayName.text,
      address: p.formattedAddress || null,
      lat: p.location ? p.location.latitude : null,
      lng: p.location ? p.location.longitude : null,
      url: p.googleMapsUri || null,
    })),
  };
}

/** A host a Google Maps link may pass through on its way to the place. */
const googleHost = (h) => /(^|\.)(goo\.gl|google\.[a-z.]{2,8})$/i.test(String(h || ''));

/**
 * What a Google Maps link's own address says: the place's words, and where
 * it is when the link carries that.
 *
 *   ?q=Darling+Square,+35+Tumbalong+Bvd,+Haymarket+NSW+2000&ftid=…   a share link, opened
 *   /maps/place/St+George+Greek+Orthodox+Church/@…!3d-33.9!4d151.2   a place's page
 *   /maps/search/<words>/                                           a search
 *   ?q=-33.87,151.20                                                a dropped pin
 *
 * `@lat,lng` is only where the map was looking, often beside the place to
 * clear the side panel, so it is never read (editing.js mapsLinkCoords).
 *
 * @returns {{words: string|null, lat: number|null, lng: number|null}|null}
 */
export function readMapsUrl(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  const num = '(-?\\d{1,3}(?:\\.\\d+)?)';
  const pair = new RegExp(`^\\s*${num},\\s*${num}\\s*$`);
  let words = null, lat = null, lng = null;
  const take = (a, b) => {
    const x = Number(a), y = Number(b);
    if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 90 && Math.abs(y) <= 180 && !(x === 0 && y === 0)) { lat = x; lng = y; }
  };
  for (const k of ['q', 'query', 'daddr', 'destination']) {
    const v = url.searchParams.get(k);
    if (!v || !v.trim()) continue;
    const m = v.match(pair);
    if (m) take(m[1], m[2]);
    else if (!words) words = v.trim();
  }
  const ll = (url.searchParams.get('ll') || '').match(pair);
  if (ll && lat == null) take(ll[1], ll[2]);
  const path = url.pathname.match(/\/maps\/(?:place|search)\/([^/]+)/);
  if (path && !words) {
    let w = path[1].replace(/\+/g, ' ');
    try { w = decodeURIComponent(w); } catch { /* keep it as it is */ }
    if (w.match(pair)) { const m = w.match(pair); take(m[1], m[2]); } else if (w.trim()) words = w.trim();
  }
  let full = url.href;
  try { full = decodeURIComponent(full); } catch { /* keep it as it is */ }
  const at = full.match(new RegExp(`!3d${num}!4d${num}`));
  if (at) take(at[1], at[2]);
  if (!words && lat == null) return null;
  return { words, lat, lng };
}

/**
 * Open a pasted Google Maps link far enough to say which place it names.
 *
 * A short link is followed one redirect at a time, and only through Google's
 * own hosts: this is a fetch of somebody's pasted text, so it goes nowhere
 * else. A long link is read as it is.
 */
export async function openMapsLink(link, { fetchImpl = null, hops = 4 } = {}) {
  let url;
  try { url = new URL(String(link || '').trim()); } catch { return null; }
  for (let i = 0; i <= hops; i++) {
    if (!/^https?:$/.test(url.protocol) || !googleHost(url.hostname)) return null;
    // A consent page in front of the place carries it in `continue`.
    if (/^consent\.google\./i.test(url.hostname) && url.searchParams.get('continue')) {
      try { url = new URL(url.searchParams.get('continue')); } catch { return null; }
      continue;
    }
    if (!/goo\.gl$/i.test(url.hostname)) break;
    if (i === hops) return null;
    let res;
    try {
      res = await (fetchImpl || fetch)(url.href, { method: 'GET', redirect: 'manual' });
    } catch { return null; }
    const next = res.headers && res.headers.get('location');
    if (!next) return null;
    try { url = new URL(next, url); } catch { return null; }
  }
  return readMapsUrl(url.href);
}

/**
 * A pin for a place given only in words, from Google Maps: its first answer
 * round the parish, or null.
 *
 * Kept by the rule geocode() keeps OpenStreetMap's by: within NEAR_KM of the
 * parish, or anywhere when the words name a state, a postcode or a country.
 */
export async function placePin(key, words, { near = null, fetchImpl = null } = {}) {
  if (!key || !String(words || '').trim()) return null;
  const r = await searchPlaces(key, words, { near, radius: WIDE_M, max: 1, fetchImpl });
  const p = r.places[0];
  if (!pinOk(p)) return null;
  const pin = { lat: Number(p.lat), lng: Number(p.lng) };
  if (pinOk(near) && kmBetween({ lat: Number(near.lat), lng: Number(near.lng) }, pin) > NEAR_KM && !namesRegion(words)) {
    console.error(`[places] ${words}: Google's answer is ${Math.round(kmBetween(near, pin))} km from the parish; not used`);
    return null;
  }
  return pin;
}
