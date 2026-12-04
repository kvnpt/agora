// Address -> { lat, lng } via OpenStreetMap Nominatim. Free, no key.
//
// Nominatim asks for 1 req/sec and a real User-Agent. Admin edits are occasional
// and one-at-a-time, so no throttle is needed here.

// The countries Agora covers. This is a HARD filter in Nominatim, not a
// preference: an address in a country missing from this list returns no result
// at all. It read 'au' until the first non-Australian parish was in sight,
// which would have failed silently — the address saves, the pin does not move,
// and nothing says why.
//
// Matches the basemap's bbox (110,-50,180,0) rather than "Oceania" loosely:
// Tonga and Samoa sit east of the antimeridian, so an address there would
// geocode onto a map that has no tiles for it. Add them here and to the bbox
// together, or not at all.
const OCEANIA = 'au,nz,pg,fj,nc,vu,sb';

/** Kilometres between two pins, along the ground. */
export function kmBetween(a, b) {
  const rad = (d) => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// How far from the parish a place in words may be found, unless the words say
// which region they mean. A family retreat at Goulburn from Redfern is 195 km,
// a youth camp at Jindabyne 400; "Church Hall" in Papua New Guinea (/955, 4 Dec
// 2026) was 2,900.
export const NEAR_KM = 500;
// The box searched first around the parish: about 70 km each way.
const BOX = 0.65;
// Words that name a region: a postcode, a state, a country.
const REGION = /\b(\d{4}|nsw|vic|qld|tas|act|nt|sa|wa|new south wales|victoria|queensland|tasmania|south australia|western australia|northern territory|australia|new zealand|nz|aotearoa|fiji|papua new guinea|png|new caledonia|vanuatu|solomon islands)\b/i;

/** Do the words say which region they are in? */
export const namesRegion = (words) => REGION.test(String(words || ''));

/**
 * Address -> { lat, lng }, or null.
 *
 * `near` ({lat, lng}, the parish's pin) is for a place an event or a service
 * is held at, typed or read off a poster: often a name and no more ("Byblos,
 * Surry Hills"). It is looked for around the parish first; found only further
 * away, it is kept within NEAR_KM, or anywhere when the words name a state, a
 * postcode or a country. A parish's own address (no `near`) is looked up as it
 * always was: every directory address carries its state and postcode.
 */
export async function geocode(address, { countryCodes = OCEANIA, near = null, pauseMs = 1000 } = {}) {
  if (!address || !address.trim()) return null;
  const at = near && Number.isFinite(Number(near.lat)) && Number.isFinite(Number(near.lng))
    ? { lat: Number(near.lat), lng: Number(near.lng) } : null;
  if (!at) return lookup(address, { countryCodes });
  const close = await lookup(address, { countryCodes, box: at });
  if (close) return close;
  // Nominatim asks for one request a second at most.
  if (pauseMs) await new Promise(r => setTimeout(r, pauseMs));
  const far = await lookup(address, { countryCodes });
  if (!far) return null;
  if (kmBetween(at, far) <= NEAR_KM || namesRegion(address)) return far;
  console.error(`[geocode] ${address}: the only match is ${Math.round(kmBetween(at, far))} km from the parish; not used`);
  return null;
}

async function lookup(address, { countryCodes, box = null }) {
  // No viewbox for an address on its own. This used to bias toward Sydney (150.5,-34.2,151.5,-33.4),
  // which was harmless while every parish was in Sydney and wrong the moment
  // one was not — Nominatim ranks by distance from it, and with limit=1 a
  // near-miss in Sydney can outrank the real answer in Clayton or Auckland.
  // Every seeded address carries a state and postcode, so it needs no help.
  const params = new URLSearchParams({
    q: address,
    format: 'json',
    limit: '1',
    countrycodes: countryCodes,
  });
  // Around a parish, and only there: a box it may not leave (`bounded`).
  if (box) {
    params.set('viewbox', [box.lng - BOX, box.lat + BOX, box.lng + BOX, box.lat - BOX].map(n => n.toFixed(4)).join(','));
    params.set('bounded', '1');
  }

  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: { 'User-Agent': 'Agora-OrthodoxEventFinder/1.0 (orthodoxy.au)' },
    });
    if (!res.ok) {
      console.error(`[geocode] ${res.status} for ${address}`);
      return null;
    }
    const results = await res.json();
    if (!results.length) {
      console.error(`[geocode] no match for ${address}`);
      return null;
    }
    return { lat: parseFloat(results[0].lat), lng: parseFloat(results[0].lon) };
  } catch (err) {
    console.error('[geocode] failed:', err.message);
    return null;
  }
}
