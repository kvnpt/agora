// Write-side helpers for schedule_overrides — the admin edit of a single
// schedule occurrence. Read side is expand.mjs. Ported from schedule-overrides.js.
//
// CHANGES FROM THE EXPRESS VERSION:
//   1. async, and binds positionally — D1 has no named parameters.
//   2. The UTC -> local 'HH:MM' conversion uses the parish's own zone rather
//      than a hardcoded Australia/Sydney.
//   3. No db.transaction(). Each path here is a single statement, so there is
//      nothing to wrap; D1 offers batch() for the cases that need atomicity.
//
// findInstanceOccurrence() is not ported — its only caller was the WhatsApp
// webhook, which is gone.

import { OffsetCache, offsetAt } from '../../public/shared/tz.mjs';
import langList from '../../public/shared/languages.js';
import { expandOne, isValidOccurrence, parseInstanceId } from './expand.mjs';

const PATCH_COLS = [
  'patch_title', 'patch_start_time', 'patch_end_time', 'patch_event_type',
  'patch_languages', 'patch_feast', 'patch_description', 'patch_location_override',
  'patch_hide_live', 'patch_parish_scoped', 'patch_poster_path',
  'patch_location_parish_id', 'patch_location_lat', 'patch_location_lng',
];
const DISPLAY_FIELDS = [
  'title', 'description', 'start_utc', 'end_utc', 'event_type',
  'languages', 'location_override', 'hide_live', 'parish_scoped', 'feast',
  'poster_path', 'location_parish_id', 'location_lat', 'location_lng',
];

/**
 * What a cancellation says in place of the description (migration 044):
 * trimmed, and held to a WhatsApp message's length. Empty is none.
 */
export const CANCEL_NOTE_MAX = 2000;
export function cleanCancelNote(v) {
  const t = v == null ? '' : String(v).replace(/\r\n?/g, '\n').trim();
  return t ? t.slice(0, CANCEL_NOTE_MAX) : null;
}

/** The four fields that say where (lib/venues.mjs), written as one. */
const LOCATION = ['location_override', 'location_parish_id', 'location_lat', 'location_lng'];

// A UTC instant -> 'HH:MM' on the parish's wall clock.
function localHHMM(zone, utc) {
  const ms = Date.parse(utc);
  const mins = ((ms + offsetAt(zone, ms) * 60000) % 86400000 + 86400000) % 86400000 / 60000;
  const h = Math.floor(mins / 60), m = Math.round(mins % 60);
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

// For each display field PRESENT in body, compute the patch value. NULL means
// "inherit from the rule" — i.e. the submitted value equals the schedule's.
function mergePatch(s, zone, body, cur) {
  if ('title' in body) cur.patch_title = (body.title && body.title !== s.title) ? body.title : null;
  if ('start_utc' in body && body.start_utc) {
    const hhmm = localHHMM(zone, body.start_utc);
    cur.patch_start_time = hhmm !== s.start_time ? hhmm : null;
  }
  if ('end_utc' in body) {
    const hhmm = body.end_utc ? localHHMM(zone, body.end_utc) : null;
    cur.patch_end_time = (hhmm || null) !== (s.end_time || null) ? hhmm : null;
  }
  if ('event_type' in body) cur.patch_event_type = (body.event_type && body.event_type !== s.event_type) ? body.event_type : null;
  if ('languages' in body) {
    const langs = langList.clean(body.languages);
    cur.patch_languages = (langs !== langList.clean(s.languages)) ? langs : null;
  }
  // Against the rule's own subtitle (migration 030), as the description is.
  if ('feast' in body) cur.patch_feast = (body.feast && body.feast !== (s.feast || null)) ? body.feast : null;
  // Against the rule's own words, now that a rule can have some (migration
  // 021): a drawer saved with the inherited text unchanged writes nothing.
  if ('description' in body) cur.patch_description = (body.description && body.description !== (s.description || null)) ? body.description : null;
  // Where, as a unit: a date at the rule's own place patches nothing; anywhere
  // else patches all four, so a place is never half one date's and half the
  // rule's. "At home" is nothing named — which, under a rule held elsewhere,
  // would read as "as the rule says". So that one date says it in so many
  // words: the parish's OWN id as the venue, which placeOf (project.mjs) reads
  // as its own church, the way readVenue reads a host naming itself.
  if (LOCATION.some(k => k in body)) {
    const want = Object.fromEntries(LOCATION.map(k => [k, body[k] == null || body[k] === '' ? null : body[k]]));
    const empty = LOCATION.every(k => want[k] == null);
    const same = LOCATION.every(k => want[k] === (s[k] == null ? null : s[k]));
    for (const k of LOCATION) cur[`patch_${k}`] = same || empty ? null : want[k];
    if (empty && !same) cur.patch_location_parish_id = s.parish_id;
  }
  if ('hide_live' in body) cur.patch_hide_live = ((body.hide_live ? 1 : 0) !== (s.hide_live || 0)) ? (body.hide_live ? 1 : 0) : null;
  if ('parish_scoped' in body) cur.patch_parish_scoped = ((body.parish_scoped ? 1 : 0) !== (s.parish_scoped || 0)) ? (body.parish_scoped ? 1 : 0) : null;
  // Set means this occurrence has a poster of its own (a bulletin, a range);
  // null means it shows the rule's, if the rule has one (migration 021), or
  // none. The rule's own poster is never copied onto a date, so clearing is
  // `poster_path: null`, which is also how it stops being the only thing
  // holding the override open.
  if ('poster_path' in body) cur.patch_poster_path = (body.poster_path && body.poster_path !== (s.poster_path || null)) ? body.poster_path : null;
}

const hasContent = (cur) =>
  PATCH_COLS.some(c => cur[c] != null) || cur.combined_into_event_id != null
  || cur.combined_into_schedule_id != null;

function upsert(db, scheduleId, date, kind, cur) {
  return db.prepare(`
    INSERT INTO schedule_overrides
      (schedule_id, occurrence_date, kind, patch_title, patch_start_time, patch_end_time,
       patch_event_type, patch_languages, patch_feast, patch_description, patch_location_override,
       patch_hide_live, patch_parish_scoped, patch_poster_path, combined_into_event_id,
       patch_location_parish_id, patch_location_lat, patch_location_lng,
       combined_into_schedule_id, combined_into_date, cancel_note, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    ON CONFLICT(schedule_id, occurrence_date) DO UPDATE SET
      kind=excluded.kind,
      patch_title=excluded.patch_title, patch_start_time=excluded.patch_start_time,
      patch_end_time=excluded.patch_end_time, patch_event_type=excluded.patch_event_type,
      patch_languages=excluded.patch_languages, patch_feast=excluded.patch_feast,
      patch_description=excluded.patch_description,
      patch_location_override=excluded.patch_location_override,
      patch_hide_live=excluded.patch_hide_live, patch_parish_scoped=excluded.patch_parish_scoped,
      patch_poster_path=excluded.patch_poster_path,
      combined_into_event_id=excluded.combined_into_event_id,
      patch_location_parish_id=excluded.patch_location_parish_id,
      patch_location_lat=excluded.patch_location_lat,
      patch_location_lng=excluded.patch_location_lng,
      combined_into_schedule_id=excluded.combined_into_schedule_id,
      combined_into_date=excluded.combined_into_date,
      cancel_note=excluded.cancel_note,
      updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
  `).bind(
    scheduleId, date, kind,
    cur.patch_title ?? null, cur.patch_start_time ?? null, cur.patch_end_time ?? null,
    cur.patch_event_type ?? null, cur.patch_languages ?? null, cur.patch_feast ?? null,
    cur.patch_description ?? null, cur.patch_location_override ?? null,
    cur.patch_hide_live ?? null, cur.patch_parish_scoped ?? null,
    cur.patch_poster_path ?? null,
    cur.combined_into_event_id ?? null,
    cur.patch_location_parish_id ?? null, cur.patch_location_lat ?? null, cur.patch_location_lng ?? null,
    cur.combined_into_schedule_id ?? null, cur.combined_into_date ?? null,
    // Only a cancelled date says anything in place of its words.
    kind === 'cancelled' ? (cur.cancel_note ?? null) : null,
  ).run();
}

const loadSchedule = (db, scheduleId) => db.prepare(
  `SELECT s.*, p.timezone AS p_timezone FROM schedules s
   JOIN parishes p ON s.parish_id = p.id WHERE s.id = ?`
).bind(scheduleId).first();

const loadOverride = (db, scheduleId, date) => db.prepare(
  'SELECT * FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?'
).bind(scheduleId, date).first();

/**
 * Apply an admin PATCH against a schedule instance. `body` mirrors PATCH /events/:id.
 * Returns { instance } or { error, code }.
 */
export async function applyAdminEdit(db, scheduleId, date, body, cache = new OffsetCache()) {
  const s = await loadSchedule(db, scheduleId);
  if (!s) return { error: 'Schedule not found', code: 404 };
  if (!isValidOccurrence(s, date)) return { error: 'Not a valid occurrence of this schedule', code: 400 };
  if (body.parish_id && body.parish_id !== s.parish_id) {
    return { error: 'Edit the schedule to move a recurring service to another parish', code: 400 };
  }

  const zone = s.p_timezone || 'Australia/Sydney';
  const existing = await loadOverride(db, scheduleId, date);
  const cur = existing ? { ...existing } : {};
  const hasDisplay = DISPLAY_FIELDS.some(f => f in body);
  mergePatch(s, zone, body, cur);

  const status = body.status;
  if (status && !['approved', 'cancelled', 'hidden'].includes(status)) {
    return { error: 'Unsupported status for a scheduled instance (use approved/cancelled/hidden)', code: 400 };
  }

  // The message a cancellation carries (migration 044): what the card says
  // in place of the description. Uncancel takes it with the cancellation.
  const noteGiven = 'cancel_note' in body;
  if (noteGiven) cur.cancel_note = cleanCancelNote(body.cancel_note);
  if (status === 'approved') cur.cancel_note = null;

  let kind;
  if (status === 'cancelled') kind = 'cancelled';
  else if (status === 'hidden') kind = 'hidden';
  else if (status === 'approved') kind = hasContent(cur) ? 'modified' : '__revert__'; // uncancel/unhide
  // The message alone, on a date already cancelled: it stays cancelled.
  else if (noteGiven && !hasDisplay && existing && existing.kind === 'cancelled') kind = 'cancelled';
  else if (hasDisplay) {
    // No status given — a field edit. KEEP whatever this occurrence already is.
    //
    // This said `'modified'` outright, which quietly revived anything it was
    // applied to: correcting the title of a CANCELLED service dropped the
    // tombstone and put the service back on the feed as if it were running,
    // and so did putting a poster on it. That is the failure this whole area
    // is shaped around, pointing the other way — the asymmetry in tombstone.mjs
    // is about not inventing cancellations, and this was erasing real ones.
    //
    // Reviving is `status: 'approved'`, handled above, and that should be the
    // only thing that does it. A 'combined' occurrence keeps its link for the
    // same reason: the combine is a separate decision from the wording.
    kind = (existing && existing.kind !== 'modified') ? existing.kind : 'modified';
  } else kind = null;

  // A 'modified' write that nets no actual patch (edited back to the rule's own
  // values) is equivalent to having no override — drop it, so the instance is
  // cleanly 'scheduled' again rather than a no-op 'adapted'.
  if (kind === 'modified' && !hasContent(cur)) kind = '__revert__';
  if (kind === null) return { error: 'No changes', code: 400 };

  if (kind === '__revert__') {
    await db.prepare('DELETE FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?')
      .bind(scheduleId, date).run();
  } else {
    await upsert(db, scheduleId, date, kind, cur);
  }

  return { instance: await expandOne(db, scheduleId, date, { cache }) };
}

/** DELETE of a schedule instance: suppress it with a 'hidden' override. The rule lives on. */
export async function hideInstance(db, scheduleId, date) {
  const s = await loadSchedule(db, scheduleId);
  if (!s) return { error: 'Schedule not found', code: 404 };
  if (!isValidOccurrence(s, date)) return { error: 'Not a valid occurrence of this schedule', code: 400 };
  const existing = await loadOverride(db, scheduleId, date);
  await upsert(db, scheduleId, date, 'hidden', existing ? { ...existing } : {});
  return { ok: true };
}

/**
 * Mark a schedule instance as combined into what holds it instead: a one-off
 * event (deanery, feast), by its integer id, or a date of another service
 * ("sid:YYYY-MM-DD", migration 041) — the cathedral's own Liturgy that day.
 * One or the other, never both: the date says where everybody went.
 */
export async function setCombined(db, scheduleId, date, into) {
  const s = await loadSchedule(db, scheduleId);
  if (!s) return { error: 'Schedule not found', code: 404 };
  if (!isValidOccurrence(s, date)) return { error: 'Not a valid occurrence of this schedule', code: 400 };
  const host = parseInstanceId(String(into));
  if (host && String(host.scheduleId) === String(scheduleId) && host.date === date) {
    return { error: 'A date cannot be held at itself', code: 400 };
  }
  const existing = await loadOverride(db, scheduleId, date);
  const cur = existing ? { ...existing } : {};
  cur.combined_into_event_id = host ? null : into;
  cur.combined_into_schedule_id = host ? host.scheduleId : null;
  cur.combined_into_date = host ? host.date : null;
  await upsert(db, scheduleId, date, 'combined', cur);
  return { ok: true };
}

/** Un-combine: drop the override so the instance returns to the feed. */
export async function clearCombined(db, scheduleId, date) {
  await db.prepare(
    "DELETE FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ? AND kind = 'combined'"
  ).bind(scheduleId, date).run();
  return { ok: true };
}
