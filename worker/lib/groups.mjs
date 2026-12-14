// Groups: rows of `parishes` with kind = 'body' (d1/migrations/045) — the
// Orthodox Run Club, ACOY. A group has a card, links and events, and no
// place of its own: pinSql (public/shared/parish-join.mjs) keeps its stored
// point out of every public read. Its card's map follows its events instead,
// the next one with a pin, else the last (Kevin, 14 Dec 2026). The choice is
// public/shared/places.js groupPlace; this reads what it chooses from.

import places from '../../public/shared/places.js';
import { PIN_COLS_SQL } from '../../public/shared/parish-join.mjs';

/** What groupPlace reads of an event, and what a card says of the one it picks. */
const COLS = `e.id, e.parish_id, e.title, e.event_type, e.start_utc, e.end_utc,
  e.location_parish_id, e.location_lat, e.location_lng, e.location_override`;

// An event with somewhere to put a pin: another parish's church, or a pin of
// its own. Cancelled, hidden and replaced ones are not where a group meets.
const PLACED = `e.source_adapter != 'schedule' AND e.status = 'approved'
  AND (e.location_parish_id IS NOT NULL OR e.location_lat IS NOT NULL)`;

const isGroup = (p) => !!p && p.kind === 'body';

/**
 * Each group's last event with a place before `before` (the bundle's window,
 * which holds everything from then on), by group id. The bundle sends it on
 * the group's row as `last_event`, so its card's map has somewhere to look
 * when nothing is coming and the last run was weeks ago.
 *
 * @param {D1Database} db
 * @param {object[]} parishes  the bundle's rows, pins already through pinSql
 * @param {string} before  an ISO time
 * @returns {Promise<Map<string, object>>}
 */
export async function lastGroupEvents(db, parishes, before) {
  const out = new Map();
  if (!parishes.some(isGroup)) return out;
  const r = await db.prepare(
    `SELECT ${COLS} FROM events e JOIN parishes p ON p.id = e.parish_id
     WHERE p.kind = 'body' AND ${PLACED} AND e.start_utc < ?
     ORDER BY e.start_utc DESC LIMIT 200`
  ).bind(before).all();
  const byId = new Map(parishes.map(p => [p.id, p]));
  const of = new Map();
  for (const e of r.results || []) {
    if (!of.has(e.parish_id)) of.set(e.parish_id, []);
    of.get(e.parish_id).push(e);
  }
  for (const [id, es] of of) {
    const g = places.groupPlace(es, (x) => byId.get(x), Date.parse(before));
    if (g) out.set(id, g.event);
  }
  return out;
}

/**
 * Where a group's painted card looks: its next event with a place, else its
 * last (places.groupPlace), or null, when its head is its colour. `feed` is
 * the page's own projection (its rules' dates in the window), which a weekly
 * run with a place of its own is found in.
 *
 * @param {D1Database} db
 * @param {object} parish  the group's row
 * @param {object[]} feed
 * @param {number} now
 */
export async function groupPlaceOf(db, parish, feed, now) {
  if (!isGroup(parish)) return null;
  const r = await db.prepare(
    `SELECT ${COLS} FROM events e WHERE e.parish_id = ? AND ${PLACED} ORDER BY e.start_utc DESC LIMIT 100`
  ).bind(parish.id).all();
  const own = (feed || []).filter(e => e.parish_id === parish.id && !e.is_tombstone && (!e.status || e.status === 'approved'));
  const events = [...(r.results || []), ...own];
  const ids = [...new Set(events.map(e => e.location_parish_id).filter(Boolean))];
  const venues = ids.length
    ? (await db.prepare(`SELECT id, name, full_name, ${PIN_COLS_SQL}, maps_url FROM parishes WHERE id IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(ids)).all()).results || []
    : [];
  const byId = new Map([[parish.id, parish], ...venues.map(p => [p.id, p])]);
  return places.groupPlace(events, (x) => byId.get(x), now);
}
