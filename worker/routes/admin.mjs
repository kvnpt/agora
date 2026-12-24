// Admin API. Ported from routes/admin.js, which was 847 lines and 32 endpoints
// before phase 1 removed the WhatsApp moderation queues.
//
// Every route is behind requireAdmin (Cloudflare Access). The Express version
// carried a comment warning NOT to add Express-level auth because Caddy's
// forward_auth handled it — that hook died with the VM, so the guard lives here
// now and fails closed.

import { json, readJson } from '../lib/router.mjs';
import { requireAdmin, adminIdentity } from '../lib/auth.mjs';
import { geocode } from '../lib/geocode.mjs';
import { searchPlaces, openMapsLink, placePin, placesRefusal } from '../lib/google-places.mjs';
import { readSecret } from '../lib/secrets.mjs';
import { expandWindow, expandOne, parseInstanceId, fetchWindowRows, isValidOccurrence } from '../lib/expand.mjs';
import { exactLocalToEpoch, localDateOf, localSpanToUtc } from '../../public/shared/tz.mjs';
import { applyAdminEdit, hideInstance, setCombined, clearCombined, cleanCancelNote } from '../lib/overrides.mjs';
import { takingPartIn } from '../lib/taking-part.mjs';
import { validateClaim, alreadyCovers, planGrant, describeClaim, ensureClaimsTable } from '../lib/claims.mjs';
import { validateSuggestion, describeSuggestion, scopeClause, ensureSuggestionsTable,
  formFromRead, suggestionPosterKey, imagesOf, mayReadChange, SUGGESTERS_SQL, suggestersFrom, OPEN_LIMIT, POSTER_DAILY_LIMIT, POSTER_SWEEP_MS } from '../lib/suggestions.mjs';
import { eventOnFile, readSuggestedChange, changesOf } from '../lib/suggestion-read.mjs';
import { ruleChangesFrom, planCarry, carryQuestion, continuation, hasPastBefore, dayBefore, RULE_COLS }
  from '../lib/series.mjs';
import { readRange, ruleTargets, oneOffTargets, overrideStatements, releaseUnused, posterKeyOf,
  posterKeysOf, posterValue, namesSamePoster, isPdfPoster }
  from '../lib/poster-range.mjs';
import { PDF_TYPE } from '../lib/poster-read.mjs';
import { MAX_PDF_BYTES } from '../lib/whatsapp.mjs';
import { PENDING_PARISHES, ADAPTERS, getAdapter, runAdapter,
         adapterPacing, isDue, DEFAULT_INTERVAL_MINUTES } from '../lib/adapters.mjs';
import { inferSchedules } from '../lib/infer.mjs';
import { pdfSourceStatus, fileIsNewerThanRun } from '../lib/pdf-status.mjs';
import { dispatchExtraction, recentExtractionRuns } from '../lib/github-actions.mjs';
import { pdfSourceOverrides, applyOverride, isHttpUrl } from '../lib/pdf-source-overrides.mjs';
import { resolveRole, can, mayTouchParish, denial, rolePayload, ROLES, parseParishIds } from '../lib/roles.mjs';
import { validateProposal, describeProposal, readPayload, PROPOSABLE, isOpen } from '../lib/proposals.mjs';
import { adminEditProvenance, adminSourceName } from '../lib/provenance.mjs';
import readFromShared from '../../public/shared/read-from.js';
import { JURISDICTION_SOURCES, isRerunnable, automationNote,
         daysSince, staleness } from '../lib/jurisdictions.mjs';
import { jurisdictionColorOverrides, JURISDICTIONS, HEX } from '../lib/juris-colors.mjs';
import { jurisdictionLogos, jurisdictionLogoKey, LOGO_JURISDICTIONS } from '../lib/juris-logos.mjs';
import slugs from '../../public/shared/slugs.js';
import savedShared from '../../public/shared/saved.js';
import { readSaved, writeSaved } from '../lib/saved-items.mjs';
import { tokenFor } from '../lib/calendar-links.mjs';
import langList from '../../public/shared/languages.js';
import timezones from '../../public/shared/timezones.js';
import eventChecks from '../../public/shared/event-checks.js';
import sse from '../../public/shared/sse.js';
import { ensureDraftTables, validateCard, getDraft, listDrafts, createDraft, insertCard, cardWithDraft,
  updateCard, touchDraft, setReadStatus, draftPosterKey, publishBody,
  placeRead, afterServices, moveDraft, onFileHere, oneOffFeast,
  suggestEnds, occurrenceBody, isNewOccurrence, CANCEL_CONFIRMED, foldPictures, lineOf } from '../lib/drafts.mjs';
import signs from '../../public/shared/signs.js';
import posterList from '../../public/shared/posters.js';
import places from '../../public/shared/places.js';
import { readVenue, sameVenue, venueOf } from '../lib/venues.mjs';
import { matchesWeekOfMonth } from '../../public/shared/recurrence.mjs';
import { readPoster, posterContext } from '../lib/poster-read.mjs';
import { readContext, readIntoDraft, squareMoved, draftPictures } from '../lib/draft-read.mjs';
import { canQueue, handOffDraftRead } from '../lib/read-queue.mjs';
import { whatsappConfig, ensureWhatsappTables, newCode, maskPhone, linkUrl, CODE_MINUTES, phoneOfIdentity, chatUrl,
  phoneIdentity, sendText, REPLIES } from '../lib/whatsapp.mjs';
import { draftFromSuggestion, linkPhoneTo, phoneOfToken, takeToken, adoptable, phoneTyped, phoneShown } from '../lib/phone-links.mjs';
import { sendMail, canMail, isEmail, claimFiledMail, claimDecidedMail } from '../lib/mail.mjs';
import { suggestAcronym } from '../lib/acronym-suggest.mjs';

const { normaliseSlug, reservedSlugReason } = slugs;
const { isResolvableTimezone, DEFAULT_TIMEZONE } = timezones;
const { checkDraftEvent, blockers, isBreak } = eventChecks;
const { sseFrame } = sse;

// A zone the runtime cannot resolve makes every one of that parish's service
// times meaningless, and the row looks fine. Refused rather than stored,
// because `schedules.start_time` is LOCAL to this column and there is nothing
// downstream that can notice.
const timezoneProblem = (tz) => (tz === undefined || isResolvableTimezone(tz))
  ? null
  : `"${tz}" is not a timezone this runtime knows. Use an IANA name like Australia/Brisbane.`;

// The four links that are columns on `parishes`. A parish_links row may not
// take one of these slugs: /smg/donate has to keep answering from the column,
// and two places to set one link is how they come to disagree.
const PAY_KINDS = new Set(['donate', 'raffle', 'payment', 'gala']);

// An acronym is a URL segment, so saving one is a namespace change.
//
// Enforced here rather than in either editor: the in-app parish form and
// /admin both PATCH this endpoint, so a rule that lives here is a rule both
// obey and neither can be updated out of step with. Two ways it can collide —
// with a reserved link (/greek, /qld, /services, /42), and with another
// parish that already answers to it.
async function acronymConflict(db, acronym, parishId) {
  const slug = normaliseSlug(acronym);
  if (!slug) return null;   // clearing it is always allowed
  const reserved = reservedSlugReason(slug);
  if (reserved) return reserved;
  // Compare the way index.mjs resolves a payment deep link, so "St M G" and
  // "stmg" are recognised as the same link rather than saved as two.
  const clash = await db.prepare(
    `SELECT id, name FROM parishes
     WHERE id != '_unassigned' AND id != ? AND lower(replace(acronym, ' ', '')) = ?`
  ).bind(parishId || '', slug).first();
  return clash ? `"${slug}" is already the acronym for ${clash.name}.` : null;
}

// Wrap a handler so the guard runs first.
//
// TWO GATES, not one. requireAdmin is Cloudflare Access: who got through the
// door. `capability` is this codebase's own question: what they may touch now
// that they are inside. That was a single boolean until roles existed, so
// everybody who could sign in could delete any parish.
//
// The capability is named at the route, never a role — a route that asked for
// "owner" would have to be revisited every time the role table changed, and the
// panel could not grey out the same control the API refuses.
//
// Omitting the capability means "any recognised role", which is right for the
// reads: a parish contact needs the parish list to render their own card.
// The bootstrap rule — an empty admin_roles makes the caller an owner — is for
// `wrangler dev` only, the same switch that skips Access there. In production
// an empty table is nobody (lib/roles.mjs).
const roleOf = (c, identity) =>
  resolveRole(c.env.DB, identity, { bootstrap: c.env.AGORA_DEV_ADMIN === 'true' });

/**
 * What the app needs about WhatsApp for this person: whether the number is
 * set up (the account menu's Link WhatsApp), and the drafts it made at the
 * parishes they may add events to — those nobody has opened (the red count
 * on a parish's +), and the person's own, opened or not, until each is
 * published or discarded (their home page's From WhatsApp; Kevin, 1 Dec
 * 2026: opened once, a forward with no parish yet was nowhere to be found).
 * Never fails the ping it is part of: a database without migration 036
 * answers none.
 */
async function whatsappPing(c) {
  if (!can(c.who.role, 'event.edit')) return { ready: false, drafts: [] };
  const ready = (await whatsappConfig(c.env, readSecret)).ready;
  const scoped = c.who.role === 'parish';
  const ids = scoped ? c.who.parishIds : [];
  if (scoped && !ids.length) return { ready, drafts: [] };
  const me = String(c.who.identity || '').toLowerCase();
  const rows = await c.env.DB.prepare(
    `SELECT d.id, d.parish_id, d.created_by, d.created_at, d.read_status, d.seen_at,
       (SELECT e.title FROM draft_events e WHERE e.draft_id = d.id AND e.title IS NOT NULL AND e.title != ''
         ORDER BY e.position, e.id LIMIT 1) AS title,
       (SELECT COUNT(*) FROM draft_events e WHERE e.draft_id = d.id) AS cards
     FROM drafts d WHERE d.source = 'whatsapp' AND (d.seen_at IS NULL OR lower(d.created_by) = ?)
     ${scoped ? `AND d.parish_id IN (${ids.map(() => '?').join(',')})` : ''}
     ORDER BY d.id DESC LIMIT 50`
  ).bind(me, ...ids).all().catch(() => null);
  return {
    ready,
    drafts: ((rows && rows.results) || []).map(r => ({
      id: r.id, parish_id: r.parish_id, title: r.title || null, cards: r.cards, read_status: r.read_status,
      created_at: r.created_at, mine: String(r.created_by || '').toLowerCase() === me, seen: !!r.seen_at,
    })),
  };
}

const guarded = (capability, fn) => {
  // Called as guarded(fn) by every route that predates roles.
  if (typeof capability === 'function') { fn = capability; capability = null; }

  return async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;

    const identity = await adminIdentity(c);
    const who = await roleOf(c, identity);
    // Stash it: handlers need the role for parish scoping and for the audit
    // line, and resolving it twice is a second query for the same answer.
    c.who = { ...who, identity };

    if (!who.role) return json({ error: denial(null, capability), role: null }, 403);
    if (capability && !can(who.role, capability)) {
      // A refusal that offers the way forward. These three are exactly the
      // capabilities an owner keeps, and exactly the ones with nowhere else to
      // go — so rather than ending at "you cannot", the panel turns this into
      // an ask the owner sees with its reason attached.
      return json({
        error: denial(who.role, capability),
        role: who.role,
        proposable: PROPOSABLE.includes(capability),
        capability,
      }, 403);
    }
    return fn(c);
  };
};

// A parish-scoped person acting on somebody else's parish.
//
// Separate from the capability check because it is a different question — the
// verb is allowed, the object is not — and because the answer needs the row,
// which only the handler has.
const outOfScope = (c, parishId) => mayTouchParish(c.who, parishId)
  ? null
  : json({
      error: 'That parish is not one of yours. Ask an owner if you need it added.',
      role: c.who.role,
    }, 403);

// Who to attribute an edit to. Null under the dev bypass is fine — the column
// is nullable and "dev" is not a person.
const editor = async (c) => (await adminIdentity(c)) || null;
const NOW = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
// A week exception's own columns, as a split copies them to the changed rule.
const WEEK_EXCEPTION_COPY = `weeks, kind, patch_title, patch_start_time, patch_end_time, patch_languages,
  patch_feast, patch_description, patch_location_override, patch_location_parish_id, patch_location_lat, patch_location_lng`;



/**
 * What a combine body is asking for, split by whose parishes it touches.
 *
 * Only the `parish` role is scoped, so an owner or an editor gets the whole ask
 * back as `mine` without a single lookup. For a parish contact each target has
 * to be resolved to a parish: an additive id IS one, an integer names a stored
 * event, a "sid:date" names a rule's occurrence. A target that no longer exists
 * resolves to no parish, which reads as not-theirs — the right answer, and the
 * reason the label says so rather than naming a parish.
 *
 * @returns {{ wanted, mine, outside: Array<{id: string, label: string}> }}
 *   `wanted` is everything asked for, `mine` the subset this account may write,
 *   `outside` the rest with a sentence apiece.
 */
async function scopeSplit(c, event, body) {
  const db = c.env.DB;
  const { additive_parish_ids = [], replaced_event_ids = [], approve = false } = body;

  // Targets split by id shape: integers are stored one-offs (event_replaces),
  // "sid:date" are schedule instances (v26 combined overrides).
  const synths = new Set(), ints = new Set();
  for (const rid of replaced_event_ids) {
    if (parseInstanceId(rid)) synths.add(String(rid));
    else if (/^\d+$/.test(String(rid))) ints.add(Number(rid));
  }
  const parishes = new Set(
    additive_parish_ids.filter(pid => typeof pid === 'string' && pid !== event.parish_id)
  );
  const wanted = { parishes, ints, synths, approve };

  if (c.who.role !== 'parish') return { wanted, mine: wanted, outside: [] };

  const outside = [];
  const mine = { parishes: new Set(), ints: new Set(), synths: new Set(), approve };

  for (const pid of parishes) {
    if (mayTouchParish(c.who, pid)) { mine.parishes.add(pid); continue; }
    const p = await db.prepare('SELECT name FROM parishes WHERE id = ?').bind(pid).first();
    outside.push({ id: pid, label: p ? p.name : pid });
  }
  for (const rid of ints) {
    const row = await db.prepare(
      `SELECT e.title, e.parish_id, p.name AS parish_name FROM events e
       LEFT JOIN parishes p ON p.id = e.parish_id WHERE e.id = ?`).bind(rid).first();
    if (row && mayTouchParish(c.who, row.parish_id)) { mine.ints.add(rid); continue; }
    outside.push({
      id: String(rid),
      label: row ? `${row.title} at ${row.parish_name || row.parish_id}` : `event ${rid}`,
    });
  }
  for (const sid of synths) {
    const { scheduleId, date } = parseInstanceId(sid);
    const row = await db.prepare(
      `SELECT s.title, s.parish_id, p.name AS parish_name FROM schedules s
       LEFT JOIN parishes p ON p.id = s.parish_id WHERE s.id = ?`).bind(scheduleId).first();
    if (row && mayTouchParish(c.who, row.parish_id)) { mine.synths.add(sid); continue; }
    outside.push({
      id: sid,
      label: row ? `${row.title} at ${row.parish_name || row.parish_id} on ${date}` : `service ${sid}`,
    });
  }
  return { wanted, mine, outside };
}

/**
 * The refusal, with the way forward attached.
 *
 * Shaped like the capability refusals in `guarded`, and for the same reason:
 * a bare 403 turns the owner into a help desk reached by some other channel,
 * and the request arrives stripped of the context that produced it. `outside`
 * travels so the panel can name what it would be asking about, rather than
 * repeating "some parish is not yours".
 */
const combineRefusal = (c, event, split) => json({
  error: split.outside.length === 1
    ? `${split.outside[0].label} is not one of yours — ask an owner to combine it.`
    : `${split.outside.length} of those belong to other parishes — ask an owner to combine them.`,
  role: c.who.role,
  // The panel reads this to offer "ask an owner" instead of just the refusal.
  proposable: true,
  capability: 'event.combine',
  subject: String(event.id),
  outside: split.outside,
}, 403);

/**
 * What a combine hangs on, by its id: a stored event (its row), or a date of a
 * service ("sid:YYYY-MM-DD", migration 041), which is the rule's parish's and
 * carries `occurrence`. Null when there is no such event, or the rule does not
 * run that day.
 */
async function combineHost(db, id) {
  const inst = parseInstanceId(String(id));
  if (!inst) return db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first();
  const rule = await db.prepare('SELECT * FROM schedules WHERE id = ?').bind(inst.scheduleId).first();
  if (!rule || !isValidOccurrence(rule, inst.date)) return null;
  return {
    id: `${inst.scheduleId}:${inst.date}`, parish_id: rule.parish_id, title: rule.title,
    schedule_id: rule.id, date: inst.date, occurrence: true,
  };
}

/**
 * A date of a service as host (migration 041): its parishes are
 * `occurrence_parishes`, and what it stands in for are other services' dates,
 * each a 'combined' override naming it by combined_into_schedule_id +
 * combined_into_date. A stored one-off it cannot stand in for: `event_replaces`
 * points from an event, and the routes refuse that before this.
 */
async function writeDateCombine(db, host, { parishes, synths }) {
  const [curP, curC] = await Promise.all([
    db.prepare('SELECT parish_id FROM occurrence_parishes WHERE schedule_id = ? AND occurrence_date = ?')
      .bind(host.schedule_id, host.date).all(),
    db.prepare(
      `SELECT schedule_id, occurrence_date FROM schedule_overrides
       WHERE combined_into_schedule_id = ? AND combined_into_date = ? AND kind = 'combined'`
    ).bind(host.schedule_id, host.date).all(),
  ]);
  const currentParishes = (curP.results || []).map(r => r.parish_id);
  const currentCombined = (curC.results || []).map(r => `${r.schedule_id}:${r.occurrence_date}`);

  const stmts = [];
  for (const pid of parishes) {
    if (pid === host.parish_id || currentParishes.includes(pid)) continue;
    stmts.push(db.prepare('INSERT OR IGNORE INTO occurrence_parishes (schedule_id, occurrence_date, parish_id) VALUES (?,?,?)')
      .bind(host.schedule_id, host.date, pid));
  }
  for (const pid of currentParishes) {
    if (!parishes.has(pid)) {
      stmts.push(db.prepare('DELETE FROM occurrence_parishes WHERE schedule_id = ? AND occurrence_date = ? AND parish_id = ?')
        .bind(host.schedule_id, host.date, pid));
    }
  }
  // One batch, so a bad parish id rolls the whole change back.
  if (stmts.length) await db.batch(stmts);

  for (const sid of synths) {
    if (sid === host.id || currentCombined.includes(sid)) continue;
    const p = parseInstanceId(sid);
    await setCombined(db, p.scheduleId, p.date, host.id);
  }
  for (const sid of currentCombined) {
    if (!synths.has(sid)) {
      const p = parseInstanceId(sid);
      await clearCombined(db, p.scheduleId, p.date);
    }
  }
}

/**
 * What a date of a service cannot be the host of, said before anything is
 * written: a stored one-off in its place (event_replaces points from an
 * event, so that one is an event's to hold), and anything at all while the
 * date is itself held somewhere else — it says where everybody went, and a
 * second place would contradict it.
 */
async function dateHostRefusal(db, host, body) {
  const ints = (body.replaced_event_ids || []).filter(r => !parseInstanceId(r) && /^\d+$/.test(String(r)));
  if (ints.length) {
    return json({ error: 'A date of a service can stand in for other services’ dates, not for an event. Include its parish instead, or combine the event into it from the event.' }, 400);
  }
  const own = await db.prepare(
    "SELECT kind FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ? AND kind = 'combined'"
  ).bind(host.schedule_id, host.date).first();
  const asks = (body.additive_parish_ids || []).length || (body.replaced_event_ids || []).length;
  if (own && asks) {
    return json({ error: 'This date is held at another event or service that day. Undo that first, or include the parishes there.' }, 409);
  }
  return null;
}

/**
 * The dates of a rule from `fromDate` on that host a combine (migration 041):
 * other parishes taking part, or other services' dates held at them. One row
 * per date, shaped as an override for planCarry (kind 'hosting'), since "this
 * and every following" has to ask about them as it asks about its overrides.
 */
async function dateCombinesFrom(db, ruleId, fromDate) {
  const r = await db.prepare(
    `SELECT occurrence_date FROM occurrence_parishes WHERE schedule_id = ? AND occurrence_date >= ?
     UNION
     SELECT combined_into_date FROM schedule_overrides
     WHERE combined_into_schedule_id = ? AND combined_into_date >= ? AND kind = 'combined'`
  ).bind(ruleId, fromDate, ruleId, fromDate).all().catch(() => ({ results: [] }));
  return (r.results || []).map(x => ({ occurrence_date: x.occurrence_date, kind: 'hosting' }));
}

/** The statements that move a date's combine onto the rule that now has the date. */
function moveDateCombines(db, fromId, toId, dates) {
  return dates.flatMap(d => [
    db.prepare('UPDATE occurrence_parishes SET schedule_id = ? WHERE schedule_id = ? AND occurrence_date = ?')
      .bind(toId, fromId, d),
    db.prepare("UPDATE schedule_overrides SET combined_into_schedule_id = ? WHERE combined_into_schedule_id = ? AND combined_into_date = ? AND kind = 'combined'")
      .bind(toId, fromId, d),
  ]);
}

/**
 * A date that has stopped being a date of its rule takes its combine with it:
 * who took part goes, and every service held at it comes back on its own
 * parish's card, rather than staying a tombstone pointing at nothing.
 */
async function dropDateCombines(db, ruleId, dates) {
  for (const d of dates) {
    await db.prepare('DELETE FROM occurrence_parishes WHERE schedule_id = ? AND occurrence_date = ?').bind(ruleId, d).run()
      .catch(() => null);
    const held = await db.prepare(
      "SELECT schedule_id, occurrence_date FROM schedule_overrides WHERE combined_into_schedule_id = ? AND combined_into_date = ? AND kind = 'combined'"
    ).bind(ruleId, d).all().catch(() => ({ results: [] }));
    for (const r of held.results || []) await clearCombined(db, r.schedule_id, r.occurrence_date);
  }
}

/** Carry out one combine target state. Idempotent: what is not named is removed. */
async function writeCombine(db, event, target) {
  if (event.occurrence) return writeDateCombine(db, event, target);
  const { parishes, ints, synths, approve } = target;

  const [curP, curR, curC] = await Promise.all([
    db.prepare('SELECT parish_id FROM event_parishes WHERE event_id = ?').bind(event.id).all(),
    db.prepare('SELECT replaced_event_id FROM event_replaces WHERE replacing_event_id = ?').bind(event.id).all(),
    db.prepare("SELECT schedule_id, occurrence_date FROM schedule_overrides WHERE combined_into_event_id = ? AND kind = 'combined'").bind(event.id).all(),
  ]);
  const currentParishes = (curP.results || []).map(r => r.parish_id);
  const currentReplaces = (curR.results || []).map(r => r.replaced_event_id);
  const currentCombined = (curC.results || []).map(r => `${r.schedule_id}:${r.occurrence_date}`);

  const stmts = [];
  if (approve) {
    stmts.push(db.prepare(
      "UPDATE events SET status='approved', updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?"
    ).bind(event.id));
  }

  // Additive parishes.
  for (const pid of parishes) {
    if (!currentParishes.includes(pid)) {
      stmts.push(db.prepare('INSERT OR IGNORE INTO event_parishes (event_id, parish_id) VALUES (?,?)').bind(event.id, pid));
    }
  }
  for (const pid of currentParishes) {
    if (!parishes.has(pid)) {
      stmts.push(db.prepare('DELETE FROM event_parishes WHERE event_id=? AND parish_id=?').bind(event.id, pid));
    }
  }

  // Stored one-off bases.
  for (const rid of ints) {
    if (!currentReplaces.includes(rid)) {
      stmts.push(db.prepare('INSERT OR IGNORE INTO event_replaces (replacing_event_id, replaced_event_id) VALUES (?,?)').bind(event.id, rid));
      stmts.push(db.prepare(
        "UPDATE events SET status='replaced', mutation_type='replaced', updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?"
      ).bind(rid));
    }
  }
  for (const rid of currentReplaces) {
    if (!ints.has(rid)) {
      stmts.push(db.prepare('DELETE FROM event_replaces WHERE replacing_event_id=? AND replaced_event_id=?').bind(event.id, rid));
      stmts.push(db.prepare(
        `UPDATE events SET status='approved',
           mutation_type = CASE WHEN schedule_id IS NOT NULL THEN 'scheduled' ELSE 'headless' END,
           updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id=? AND mutation_type='replaced'`
      ).bind(rid));
    }
  }

  // One batch, so a bad parish id rolls the whole change back rather than
  // leaving half a combine behind.
  if (stmts.length) await db.batch(stmts);

  // Schedule instances go through the override helpers (multi-step each).
  for (const sid of synths) {
    if (!currentCombined.includes(sid)) {
      const p = parseInstanceId(sid);
      await setCombined(db, p.scheduleId, p.date, event.id);
    }
  }
  for (const sid of currentCombined) {
    if (!synths.has(sid)) {
      const p = parseInstanceId(sid);
      await clearCombined(db, p.scheduleId, p.date);
    }
  }
}

/**
 * Apply a combine to one event: which parishes it also appears at, and which
 * existing occurrences it absorbs.
 *
 * Lifted out of POST /events/:id/escalate so the create path can take the same
 * three arguments. An event entered *because* it replaces the 9am liturgy has
 * no moment where it exists without that fact, and two requests would give it
 * one — the window where the deanery liturgy is on file and the liturgy it
 * stands in for is still showing beside it.
 *
 * A combine is also the only write whose target is not the parish in the URL,
 * so for a parish contact it is the one that can reach out of their own scope.
 * Three outcomes, not two:
 *
 *   everything theirs        -> written, `ask` null
 *   some not, `propose` off  -> 403 with the way forward attached, nothing written
 *   some not, `propose` on   -> their half written now, the WHOLE desired state
 *                               returned as `ask` for the caller to file
 *
 * The third is the point: their own parish's half of a deanery liturgy should
 * not sit unpublished for however long an owner takes to answer, and the half
 * that is not theirs should not happen because they ticked a box.
 *
 * @returns {{ refused: Response|null, ask: object|null }}
 */
async function applyEscalation(c, event, body) {
  const split = await scopeSplit(c, event, body);
  const asking = split.outside.length > 0;
  // A reason is what makes an ask worth reading, but an ask with none still
  // beats a refusal nobody can act on — so `propose` is the flag and the
  // reason rides beside it.
  const wantsToAsk = asking && !!body.propose;

  if (asking && !wantsToAsk) return { refused: combineRefusal(c, event, split), ask: null };

  await writeCombine(c.env.DB, event, wantsToAsk ? split.mine : split.wanted);

  return {
    refused: null,
    // The whole desired state, not the refused half — worker/lib/proposals.mjs
    // says why at length. Approving replays this through writeCombine as the
    // owner, and that call removes anything the payload does not name.
    ask: wantsToAsk ? {
      capability: 'event.combine',
      subject: String(event.id),
      payload: {
        additive_parish_ids: [...split.wanted.parishes],
        replaced_event_ids: [...split.wanted.ints, ...split.wanted.synths].map(String),
      },
      reason: typeof body.propose === 'string' ? body.propose : (body.reason || ''),
    } : null,
  };
}

/** Store an ask. One place, so the events routes and /proposals write one shape. */
async function insertProposal(env, { capability, subject, payload, reason }, who) {
  const row = await env.DB.prepare(
    `INSERT INTO admin_proposals (capability, subject, payload, reason, proposed_by)
     VALUES (?,?,?,?,?) RETURNING id`
  ).bind(capability, String(subject).trim(), JSON.stringify(payload),
         String(reason || '').trim() || null, who).first();
  return row.id;
}

/**
 * Names for a combine ask, resolved against the database as it is NOW.
 *
 * Not stored with the payload on purpose: a proposal can sit for a week, and a
 * sentence naming a parish by the name it had when somebody asked is a sentence
 * about a parish that may since have been renamed. An id that no longer
 * resolves keeps its id, which is what tells the owner the ask has gone stale.
 */
async function combineNames(db, payload) {
  const parishes = [];
  for (const pid of payload.additive_parish_ids || []) {
    const p = await db.prepare('SELECT name FROM parishes WHERE id = ?').bind(pid).first();
    parishes.push(p ? p.name : pid);
  }
  const targets = [];
  for (const rid of payload.replaced_event_ids || []) {
    const inst = parseInstanceId(rid);
    if (inst) {
      const row = await db.prepare(
        `SELECT s.title, p.name AS parish_name FROM schedules s
         LEFT JOIN parishes p ON p.id = s.parish_id WHERE s.id = ?`).bind(inst.scheduleId).first();
      targets.push(row ? `${row.title} at ${row.parish_name || '?'} on ${readableDate(inst.date)}` : rid);
      continue;
    }
    const row = await db.prepare(
      `SELECT e.title, p.name AS parish_name FROM events e
       LEFT JOIN parishes p ON p.id = e.parish_id WHERE e.id = ?`).bind(rid).first();
    targets.push(row ? `${row.title} at ${row.parish_name || '?'}` : rid);
  }
  return { parishes, targets };
}

/**
 * A subtitle as it is stored (migration 030): the line under the title — the
 * saint or feast of the day, or the week's topic — trimmed, or null.
 */
const subtitle = (v) => (v == null ? null : String(v).trim().slice(0, 200) || null);

/**
 * Write a one-off — the body of POST /api/admin/events, shared with publishing
 * a draft so that one-offs are made one way.
 *
 * The combine travels in the same call. An event entered because it replaces
 * the 9am liturgy should not exist for a round trip alongside the liturgy it
 * replaces — see applyEscalation.
 *
 * `posterPath` is the draft's poster, and an argument rather than a body field
 * on purpose: a client that could name any R2 key here could point an event at
 * somebody else's poster without going through the upload route.
 *
 * @returns {Promise<{response: Response} | {id: number, proposalId: number|null}>}
 *   `response` is the refusal or the 400, ready to return as it stands.
 */
async function createOneOff(c, b, { posterPath = null } = {}) {
  const { env } = c;
  const { parish_id, title } = b;
  if (!parish_id || !title || !b.start_utc) {
    return { response: json({ error: 'parish_id, title and start_utc are required' }, 400) };
  }
  // Scoped on the parish being written TO — for a create there is no existing
  // row to read the scope off.
  const scoped = outOfScope(c, parish_id);
  if (scoped) return { response: scoped };

  // A one-off stores a real instant, so the caller does the timezone work and
  // this only checks that what arrived is a moment. `schedules.start_time` is
  // the opposite and deliberately so; d1/schema.sql says why at length.
  const instant = (v) => {
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  };
  const startUtc = instant(b.start_utc);
  if (!startUtc) return { response: json({ error: 'start_utc must be an instant, e.g. 2026-09-27T23:00:00.000Z' }, 400) };
  const endUtc = b.end_utc ? instant(b.end_utc) : null;
  if (b.end_utc && !endUtc) return { response: json({ error: 'end_utc must be an instant' }, 400) };
  if (endUtc && Date.parse(endUtc) < Date.parse(startUtc)) {
    return { response: json({ error: 'end_utc is before start_utc' }, 400) };
  }

  const parish = await env.DB.prepare('SELECT id, lat, lng FROM parishes WHERE id = ?')
    .bind(parish_id).first();
  if (!parish) return { response: json({ error: 'Invalid parish_id' }, 400) };
  // Where, when it is not here (lib/venues.mjs): another parish, or a place
  // with a pin of its own. Distance is measured from the venue.
  const v = await readVenue(env.DB, b, { hostParishId: parish_id });
  if (v.error) return { response: json({ error: v.error }, 400) };
  const venue = v.present ? v.venue : { location_parish_id: null, location_override: null, location_lat: null, location_lng: null };
  const pin = v.pin || { lat: parish.lat, lng: parish.lng };

  // `source_adapter` is what the bundle query filters on ('schedule' is scar
  // tissue from the nightly generator), and 'manual' is what says a person
  // typed this. 'headless' is the mutation_type for a one-off with no rule
  // behind it, matching what the adapters write.
  // An "Other" is the parish's own business — a council meeting, a working
  // bee — until somebody says otherwise, so it is parish-only unless the body
  // says which it is. The add-event editor has no box for it; the forms that
  // do tick it when Other is picked.
  const kind = b.event_type || 'other';
  const parishOnly = b.parish_scoped != null ? !!b.parish_scoped : kind === 'other';
  const row = await env.DB.prepare(
    `INSERT INTO events (parish_id, source_adapter, title, description, start_utc, end_utc,
       location_override, lat, lng, event_type, status, mutation_type, languages,
       hide_live, parish_scoped, poster_path, location_parish_id, location_lat, location_lng, feast)
     VALUES (?,'manual',?,?,?,?,?,?,?,?,'approved','headless',?,?,?,?,?,?,?,?) RETURNING *`
  ).bind(
    parish_id, title, b.description || null, startUtc, endUtc,
    venue.location_override, pin.lat, pin.lng,
    kind, langList.clean(b.languages),
    b.hide_live ? 1 : 0, parishOnly ? 1 : 0, posterPath,
    venue.location_parish_id, venue.location_lat, venue.location_lng, subtitle(b.feast),
  ).first();

  // A place given in words and no pin: looked up. Best-effort — a geocoder
  // that cannot find it leaves the words, and the parish's coordinates.
  if (venue.location_override && venue.location_lat == null) await pinFromWords(env, row.id, venue.location_override);

  const { refused, ask } = await applyEscalation(c, row, b);
  if (refused) {
    // The event is written and the combine is not, which is the one outcome
    // worth undoing: it would leave a card beside the service it was entered
    // to replace, with nothing saying the combine had been asked for.
    //
    // Undone rather than kept, even though the refusal now offers to carry
    // the ask: the panel re-sends the whole thing with `propose` set, and a
    // half-made event waiting for that second press is a row nothing on
    // screen accounts for.
    await env.DB.prepare('DELETE FROM events WHERE id = ?').bind(row.id).run();
    return { response: refused };
  }

  // The event exists at their own parish either way — only the half that
  // reaches another parish waits on an owner.
  const proposalId = ask ? await insertProposal(env, ask, await editor(c)) : null;
  return { id: row.id, proposalId };
}

/** An event's row plus the two halves of its combine, as both routes answer. */
async function eventWithEscalation(db, id) {
  const inst = parseInstanceId(String(id));
  if (inst) {
    // A date of a service: the date as projected, its parishes, and the
    // dates of other services held at it.
    const [row, combined] = await Promise.all([
      expandOne(db, inst.scheduleId, inst.date),
      db.prepare(
        `SELECT schedule_id, occurrence_date FROM schedule_overrides
         WHERE combined_into_schedule_id = ? AND combined_into_date = ? AND kind = 'combined'`
      ).bind(inst.scheduleId, inst.date).all(),
    ]);
    return {
      ...(row || { id: String(id) }),
      additional_parishes: await takingPartIn(db, id),
      replaces: (combined.results || []).map(r => `${r.schedule_id}:${r.occurrence_date}`),
    };
  }
  const [row, addl, repl] = await Promise.all([
    db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first(),
    db.prepare('SELECT parish_id FROM event_parishes WHERE event_id = ?').bind(id).all(),
    db.prepare('SELECT replaced_event_id FROM event_replaces WHERE replacing_event_id = ?').bind(id).all(),
  ]);
  return {
    ...row,
    additional_parishes: (addl.results || []).map(r => r.parish_id),
    replaces: (repl.results || []).map(r => r.replaced_event_id),
  };
}

/**
 * 'YYYY-MM-DD' as a person reads it — "27 Sep 2026".
 *
 * Formatted in UTC because an occurrence_date is a bare calendar date in the
 * parish's own local time, not an instant: reading it in any other zone would
 * shift some of them by a day.
 */
function readableDate(date) {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(t)) return date;
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
  }).format(new Date(t));
}

// Why Google refused a Places search: lib/google-places.mjs, where the search is.
export { placesRefusal };

/**
 * How many asks are open — admin_proposals and parish claims together, since
 * both wait on an owner. A missing table reads as none, never as an error.
 */
async function openAskCount(db) {
  const [p, c] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM admin_proposals WHERE status = 'open'").first().catch(() => null),
    db.prepare("SELECT COUNT(*) AS n FROM parish_claims WHERE status = 'open'").first().catch(() => null),
  ]);
  return (p ? p.n : 0) + (c ? c.n : 0);
}

/**
 * How many suggestions are open at the parishes this person may edit — their
 * own for a contact, all of them for an editor or owner. Somebody with no role
 * can act on none. A missing table reads as none.
 */
async function openSuggestionCount(db, who) {
  if (!who || !who.role) return 0;
  const { where, binds } = scopeClause(who);
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM parish_suggestions WHERE status = 'open' AND ${where}`)
    .bind(...binds).first().catch(() => null);
  return r ? r.n : 0;
}

/** What a poster may be, and the extension it is stored under. */
const POSTER_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

/** Is this upload several pictures, a form of them (readGallery)? */
const isGalleryUpload = (request) =>
  (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() === 'multipart/form-data';

/** The most one gallery upload may weigh in all: ten pictures the editor made, with room. */
const GALLERY_BYTES = 30 * 1024 * 1024;
/** How long a poster read goes on once the editor that asked has gone: inside the runtime's 30 seconds, with room to save it. */
const GONE_MS = 18000;
/** How often a poster read's stream says it is still reading, so a gone editor is noticed while the reader thinks. */
const PING_MS = 4000;

/**
 * The pictures of a poster of several (Kevin, 27 Nov 2026: Instagram's
 * several pictures, never joined into one — public/shared/posters.js): a
 * multipart form, one `picture` field each, in the order they show. Each is
 * an image the editor has made 2048px on its long side already, so each is
 * held to `maxBytes` like a single poster.
 * → { pictures: [{bytes, mediaType, ext}] } or { error, status }.
 */
async function readGallery(request, { maxBytes = 5 * 1024 * 1024 } = {}) {
  let form;
  try { form = await request.formData(); } catch { return { error: 'The pictures could not be read.', status: 400 }; }
  const files = form.getAll('picture').filter(f => f && typeof f === 'object' && typeof f.arrayBuffer === 'function');
  if (!files.length) return { error: 'No image received', status: 400 };
  if (files.length > posterList.MAX) return { error: `A poster holds ${posterList.MAX} pictures at most.`, status: 400 };
  const pictures = [];
  let total = 0;
  for (const f of files) {
    const mediaType = String(f.type || '').split(';')[0].trim().toLowerCase();
    const ext = POSTER_TYPES[mediaType];
    if (!ext) return { error: 'A poster has to be a JPEG, PNG, WebP or GIF image.', status: 415 };
    const bytes = await f.arrayBuffer();
    if (!bytes.byteLength) return { error: 'No image received', status: 400 };
    if (bytes.byteLength > maxBytes) return { error: `One of the pictures is over ${Math.round(maxBytes / 1024 / 1024)} MB.`, status: 413 };
    total += bytes.byteLength;
    if (total > GALLERY_BYTES) return { error: 'Those pictures are too large together. Try fewer of them.', status: 413 };
    pictures.push({ bytes, mediaType, ext });
  }
  return { pictures };
}

/**
 * Pictures into R2, each under the key `keyOf(n, ext)` gives it (n from 1),
 * → the poster value that holds them: one path, or a gallery.
 */
async function storePictures(env, pictures, keyOf) {
  const paths = [];
  for (let i = 0; i < pictures.length; i++) {
    const p = pictures[i];
    const key = keyOf(i + 1, p.ext);
    await env.ASSETS_BUCKET.put(key, p.bytes, {
      httpMetadata: { contentType: p.mediaType, cacheControl: 'public, max-age=86400' },
    });
    paths.push(`/${key}`);
  }
  return posterValue(paths);
}


/**
 * Signed in, role or not. For the few routes a person with NO role must reach:
 * saying who they are, suggesting an edit, and asking for a parish. Access has
 * still verified the address — this only skips the "and you are on the list"
 * half of `guarded`.
 */
const signedIn = (fn) => async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  const identity = await adminIdentity(c);
  if (!identity) return json({ error: 'Unauthorized' }, 401);
  c.who = { ...(await roleOf(c, identity)), identity };
  return fn(c);
};

/**
 * Work the response need not wait for — an email — under waitUntil, so the
 * person's screen is not held up by somebody else's inbox. Without a ctx (the
 * tests) it is the promise itself, for the route to await.
 */
const afterResponse = (c, promise) => {
  if (c.ctx && typeof c.ctx.waitUntil === 'function') { c.ctx.waitUntil(promise); return null; }
  return promise;
};

/** Who a suggester's poster belongs to: the address Access verified, as one case. */
const posterOwner = (c) => String(c.who.identity).trim().toLowerCase();

/**
 * A suggestion's poster, let go: off the suggestion, and out of R2 unless
 * something else shows it (a draft started from it holds its own reference).
 */
async function releaseSuggestionPoster(env, suggestionId) {
  // A WhatsApp forward's other pictures (`images`) go the same way.
  const s = await env.DB.prepare('SELECT images FROM parish_suggestions WHERE id = ?')
    .bind(suggestionId).first().catch(() => null);
  const images = imagesOf(s);
  if (images.length) {
    await env.DB.prepare('UPDATE parish_suggestions SET images = NULL WHERE id = ?').bind(suggestionId).run();
  }
  const sp = await env.DB.prepare(
    'SELECT poster_path FROM suggestion_posters WHERE suggestion_id = ? AND poster_path IS NOT NULL'
  ).bind(suggestionId).first().catch(() => null);
  if (sp) {
    await env.DB.prepare('UPDATE suggestion_posters SET poster_path = NULL WHERE suggestion_id = ?')
      .bind(suggestionId).run();
  }
  const paths = [...(sp ? [sp.poster_path] : []), ...images];
  if (paths.length) await releaseUnused(env, paths);
}

/**
 * Posters added to a form nobody sent, a day on: out of R2 unless something
 * shows them, and their rows gone — which is also when they stop counting
 * towards the day's limit, so the sweep can never reset it early. Rows a
 * suggestion let go of go too. A few at a time, on the next upload.
 */
async function sweepSuggestionPosters(env, before) {
  const old = (await env.DB.prepare(
    `SELECT id, poster_path FROM suggestion_posters
     WHERE created_at <= ? AND (suggestion_id IS NULL OR poster_path IS NULL) LIMIT 20`
  ).bind(before).all()).results || [];
  if (!old.length) return;
  const paths = old.map(r => r.poster_path).filter(Boolean);
  if (paths.length) await releaseUnused(env, paths);
  await env.DB.prepare('DELETE FROM suggestion_posters WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(old.map(r => r.id))).run();
}

// Keep an event's coordinates in step with its parish, unless it is elsewhere.
async function syncEventCoordsForParish(db, parishId) {
  if (!parishId || parishId === '_unassigned') return;
  const p = await db.prepare('SELECT lat, lng FROM parishes WHERE id = ?').bind(parishId).first();
  if (!p || p.lat == null) return;
  await db.prepare(
    `UPDATE events SET lat = ?, lng = ? WHERE parish_id = ?
     AND (location_override IS NULL OR location_override = '')
     AND location_parish_id IS NULL AND location_lat IS NULL`
  ).bind(p.lat, p.lng, parishId).run();
}

/**
 * A place given in words: its pin looked up around the parish, and kept as the
 * place's own (Google Maps first, lib/google-places.mjs, then OpenStreetMap,
 * lib/geocode.mjs; each says how far it may be). Words that only name a
 * room of the parish's church ("Church Hall", public/shared/places.js) are
 * never looked up: /955's lunch in the Church Hall at Crows Nest was put in
 * Papua New Guinea that way. Not found, or a room, it is measured from the
 * parish's own pin.
 */
async function pinFromWords(env, eventId, words) {
  const db = env.DB;
  const at = await db.prepare(
    'SELECT p.name, p.full_name, p.lat, p.lng FROM events e JOIN parishes p ON p.id = e.parish_id WHERE e.id = ?'
  ).bind(eventId).first();
  const near = at && at.lat != null && at.lng != null ? { lat: at.lat, lng: at.lng } : null;
  // Google Maps first, then OpenStreetMap (Kevin, 20 Dec 2026: "Darling
  // Square, Darling Harbour" is a place Google knows and OpenStreetMap does
  // not). A deployment with no key goes straight to OpenStreetMap, as before.
  const coords = places.roomOf(words, at) == null
    ? (await placePin(await readSecret(env.GOOGLE_API_KEY), words, { near })) || await geocode(words, { near })
    : null;
  if (coords) {
    await db.prepare('UPDATE events SET lat = ?, lng = ?, location_lat = ?, location_lng = ? WHERE id = ?')
      .bind(coords.lat, coords.lng, coords.lat, coords.lng, eventId).run();
  } else if (near) {
    await db.prepare('UPDATE events SET lat = ?, lng = ? WHERE id = ?').bind(near.lat, near.lng, eventId).run();
  }
}

/**
 * @param {Router} router
 * @param {object} [o]  for the tests: `goneMs` (GONE_MS) and `pingMs` (PING_MS)
 */
export function registerAdminRoutes(router, { goneMs = GONE_MS, pingMs = PING_MS, fetchImpl = null } = {}) {
  // ── liveness ──
  // Answers "am I signed in", and now also "as whom". The panel prints it in
  // the header: with one admin that was noise, but the moment a second person
  // has a login, "which account am I editing as" is a question worth being able
  // to answer without opening a Cloudflare dashboard.
  router.get('/api/admin/ping', guarded(async (c) => json({
    ok: true,
    identity: await adminIdentity(c),
    // The panel renders itself from this: a control it greys out and a route
    // that refuses consult the same capability map, so a disabled button and a
    // 403 cannot disagree. It is convenience, never enforcement — every guard
    // above re-checks server-side.
    ...rolePayload(c.who),
    // How many asks are waiting on THIS person, which is what the main app's
    // account icon puts a dot on.
    //
    // Here rather than in a poll of its own: ping is already the one request
    // that answers "who am I and what does this browser need to know", it runs
    // on every load, and the count is a covering read of
    // idx_admin_proposals_open. A dot nobody can act on is noise, so it is
    // zero for everybody but a decider — the same boundary
    // /proposals/:id/decide draws with `people.manage`.
    openAsks: can(c.who.role, 'people.manage') ? await openAskCount(c.env.DB) : 0,
    // …and what has been done TO this account's parishes that they have not
    // looked at. A parish contact decides nothing, so `openAsks` is zero for
    // them — this is the half of the dot that is theirs.
    parishNotices: (await parishNotices(c.env.DB, myParishes(c), c.who.identity))
      .filter(n => !n.seen).length,
    // "Suggest edits" waiting at the parishes this person may edit. Unlike an
    // ask, a contact can act on these, so it counts for them too.
    suggestions: await openSuggestionCount(c.env.DB, c.who),
    // Whether deciding a claim emails the claimant (lib/mail.mjs), so the
    // panel says so only when it does.
    mail: canMail(c.env),
    // Posters forwarded to the WhatsApp number that nobody has opened, at the
    // parishes this person may add events to: the red badge on a parish's +,
    // and the sender's own line on the home page (routes/ingest.mjs).
    whatsapp: await whatsappPing(c),
  })));

  // ── "Suggest edits": suggestions, and claims behind its box ──
  //
  // worker/lib/suggestions.mjs and worker/lib/claims.mjs have the why. The
  // person here is signed in but usually has no role, so sending a suggestion,
  // making a claim and withdrawing your own use `signedIn`, not `guarded`.

  /** Who am I, for a page that must work for somebody with no role. */
  router.get('/api/admin/whoami', signedIn(async (c) => {
    // The list below joins the posters table, which a deploy ahead of
    // migration 025 has not got yet — and without it the list would read as
    // empty rather than fail.
    await ensureSuggestionsTable(c.env.DB).catch(() => {});
    const mine = await c.env.DB.prepare(
      `SELECT k.id, k.parish_id, p.name AS parish_name, k.status, k.created_at, k.decided_at, k.decision_note
       FROM parish_claims k LEFT JOIN parishes p ON p.id = k.parish_id
       WHERE lower(k.email) = lower(?) ORDER BY k.created_at DESC LIMIT 20`
    ).bind(c.who.identity).all().catch(() => ({ results: [] }));
    // What you suggested and what became of it — the form shows them back, so
    // a note left on one is read by the person it was written for.
    const sent = await c.env.DB.prepare(
      `SELECT s.id, s.parish_id, p.name AS parish_name, s.kind, s.about, s.body, s.title, s.date, s.start_time,
              s.status, s.created_at, s.decided_at, s.decision_note, sp.poster_path
       FROM parish_suggestions s LEFT JOIN parishes p ON p.id = s.parish_id
       LEFT JOIN suggestion_posters sp ON sp.suggestion_id = s.id
       WHERE lower(s.email) = lower(?) ORDER BY s.created_at DESC, s.id DESC LIMIT 20`
    ).bind(c.who.identity).all().catch(() => ({ results: [] }));
    return json({
      identity: c.who.identity,
      role: c.who.role || null,
      parishIds: c.who.parishIds || [],
      bootstrap: !!c.who.bootstrap,
      claims: mine.results || [],
      suggestions: sent.results || [],
      // What adding a poster to a suggested event does here: 'read' fills the
      // form from it, 'store' only sends it along, null offers no poster.
      posters: !c.env.ASSETS_BUCKET ? null : (await readSecret(c.env.ANTHROPIC_API_KEY)) ? 'read' : 'store',
      // Whether a claim's outcome will reach them by email, so the page only
      // promises it when it is true.
      mail: canMail(c.env),
    });
  }));

  // ── What a person keeps: favourites, lists, bookmarks, saved views ──
  //
  // lib/saved-items.mjs has the why. Anybody signed in, role or not: starring
  // a parish is not administering one.
  router.get('/api/admin/saved', signedIn(async (c) => {
    const had = await readSaved(c.env.DB, c.who.identity);
    return json({ identity: c.who.identity, saved: had ? had.saved : null, updated_at: had ? had.updated_at : null });
  }));

  // The whole copy, every time. `merge: true` is a browser's first sign-in:
  // what it kept as a visitor joins the account rather than replacing it.
  router.put('/api/admin/saved', signedIn(async (c) => {
    const text = await c.request.text();
    if (text.length > savedShared.MAX_BYTES) return json({ error: 'Too much to save' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: 'Not JSON' }, 400); }
    if (!body || typeof body.saved !== 'object' || body.saved === null) return json({ error: 'Nothing to save' }, 400);
    const out = await writeSaved(c.env.DB, c.who.identity, body.saved, { merge: body.merge === true });
    return json({ identity: c.who.identity, ...out });
  }));

  // The account's own calendar: its private link, made the first time it is
  // asked for (lib/calendar-links.mjs). What it holds is what this account
  // Saves, read from saved_items whenever the calendar is fetched.
  router.get('/api/admin/saved/calendar', signedIn(async (c) => {
    const token = await tokenFor(c.env.DB, c.who.identity);
    return json({ path: `/saved/${token}.ics` }, 200, { 'cache-control': 'no-store' });
  }));

  router.post('/api/admin/suggestions', signedIn(async (c) => {
    const { env, request } = c;
    const v = validateSuggestion(await readJson(request));
    if (!v.ok) return json({ error: v.error, field: v.field }, 400);
    const parish = await env.DB.prepare("SELECT id, name FROM parishes WHERE id = ? AND id != '_unassigned'")
      .bind(v.suggestion.parish_id).first();
    if (!parish) return json({ error: 'That parish was not found.' }, 404);
    // Somebody who may edit it has the pencil; a suggestion would be a note
    // to themselves.
    if (alreadyCovers(c.who, parish.id)) {
      return json({ error: `You can already edit ${parish.name} — open it and use the pencils.`, covered: true }, 409);
    }
    await ensureSuggestionsTable(env.DB);
    const open = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM parish_suggestions WHERE lower(email) = lower(?) AND status = 'open'"
    ).bind(c.who.identity).first();
    if (open && open.n >= OPEN_LIMIT) {
      return json({ error: `You have ${open.n} suggestions waiting already. Once some have been looked at, send more.` }, 429);
    }
    const s = v.suggestion;
    // The event it was made from, as it is on file: what it is about, in the
    // same words whoever wrote it. One that has gone since, or is another
    // parish's, leaves the words alone (and a poster, a suggested event).
    const onFile = s.event_id ? await eventOnFile(env.DB, s.event_id) : null;
    if (onFile && onFile.parish_id === parish.id) s.about = onFile.label.slice(0, 200);
    else {
      s.event_id = null;
      if (s.poster_path) s.kind = 'event';
    }
    // A poster goes only with the suggestion of the person who added it, at
    // the parish they added it at, and only once.
    let upload = null;
    if (s.poster_path) {
      upload = await env.DB.prepare(
        `SELECT id FROM suggestion_posters
         WHERE email = ? AND parish_id = ? AND poster_path = ? AND suggestion_id IS NULL`
      ).bind(posterOwner(c), parish.id, s.poster_path).first();
      if (!upload) {
        return json({ error: 'That poster is no longer on file — add it again, or send this without it.', field: 'poster' }, 400);
      }
    }
    const row = await env.DB.prepare(
      `INSERT INTO parish_suggestions (parish_id, email, name, kind, about, body, title, date, start_time, end_time, place, link, event_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`
    ).bind(parish.id, c.who.identity, s.name, s.kind, s.about, s.body, s.title, s.date,
      s.start_time, s.end_time, s.place, s.link, s.event_id).first();
    if (upload) {
      await env.DB.prepare('UPDATE suggestion_posters SET suggestion_id = ? WHERE id = ?').bind(row.id, upload.id).run();
    }
    // What the words change on the event, read once they have their thank-you.
    if (s.event_id && await mayReadChange(env.DB, c.who.identity)) {
      await afterResponse(c, readSecret(env.ANTHROPIC_API_KEY).then(apiKey => readSuggestedChange(env, row.id, { apiKey }))
        .catch(e => console.error(`[suggestion-read] ${row.id}: ${e && e.message}`)));
    }
    return json({ id: row.id, status: 'open', poster_path: upload ? s.poster_path : null }, 201);
  }));

  // ── a poster on a suggested event ──
  //
  // Added to the form before it is sent: stored, read by Claude, and answered
  // with what the form can fill in — whole, not streamed; the form shows one
  // line while it waits. lib/suggestions.mjs and suggestion_posters in
  // d1/schema.sql have the why. Every upload is counted, read or not, and a
  // poster added to a form nobody sent is swept a day later.
  router.post('/api/admin/suggestions/poster', signedIn(async (c) => {
    const { env, request } = c;
    if (!env.ASSETS_BUCKET) return json({ error: 'Poster storage is not set up on this site.' }, 503);
    const parishId = c.query.get('parish') || '';
    const parish = await env.DB.prepare("SELECT id, name FROM parishes WHERE id = ? AND id != '_unassigned'")
      .bind(parishId).first();
    if (!parish) return json({ error: 'That parish was not found.' }, 404);
    // Somebody who may edit it has the add-event editor, which reads posters
    // into drafts of their own.
    if (alreadyCovers(c.who, parish.id)) {
      return json({ error: `You can already edit ${parish.name} — add the event from its page.`, covered: true }, 409);
    }
    const mediaType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const ext = POSTER_TYPES[mediaType];
    if (!ext) return json({ error: 'A poster has to be a JPEG, PNG, WebP or GIF image.' }, 415);

    await ensureSuggestionsTable(env.DB);
    const owner = posterOwner(c);
    const since = new Date(Date.now() - POSTER_SWEEP_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const key = suggestionPosterKey(parish.id, ext);
    const posterPath = `/${key}`;
    // Counted and claimed in ONE statement, so ten uploads sent at once
    // cannot all pass a count taken before any of them was written.
    const slot = await env.DB.prepare(
      `INSERT INTO suggestion_posters (parish_id, email, poster_path)
       SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM suggestion_posters WHERE email = ? AND created_at > ?) < ?
       RETURNING id`
    ).bind(parish.id, owner, posterPath, owner, since, POSTER_DAILY_LIMIT).first();
    if (!slot) {
      return json({ error: `You have added ${POSTER_DAILY_LIMIT} posters today, the most for one day. Fill in the details by hand, or add it again tomorrow.`, limit: true }, 429);
    }

    const bytes = await request.arrayBuffer();
    // Nothing was stored or read, so the slot is given back.
    const refuse = async (body, status) => {
      await env.DB.prepare('DELETE FROM suggestion_posters WHERE id = ?').bind(slot.id).run();
      return json(body, status);
    };
    if (!bytes.byteLength) return refuse({ error: 'No image received' }, 400);
    if (bytes.byteLength > 5 * 1024 * 1024) {
      return refuse({ error: 'That image is over 5 MB, the most the reader takes.' }, 413);
    }

    await sweepSuggestionPosters(env, since);
    await env.ASSETS_BUCKET.put(key, bytes, {
      httpMetadata: { contentType: mediaType, cacheControl: 'public, max-age=86400' },
    });

    // A picture of an event already on file (`?read=no`) is read with the
    // words it was sent with, against that event (lib/suggestion-read.mjs).
    if (c.query.get('read') === 'no') return json({ poster_path: posterPath, configured: true, events: [] }, 201);

    const apiKey = await readSecret(env.ANTHROPIC_API_KEY);
    if (!apiKey) return json({ poster_path: posterPath, configured: false, events: [] }, 201);

    const { parish: at, zone, today, rules } = await readContext(env.DB, parish.id);
    // What they wrote beside it (the dialog before the sign-in sends it), so
    // the reader knows which event on a programme is theirs.
    const note = (c.query.get('note') || '').slice(0, 2000);
    const read = await readPoster({
      apiKey,
      baseUrl: env.ANTHROPIC_BASE_URL,
      image: bytes,
      mediaType,
      today,
      context: posterContext({ ...at, timezone: zone }, today, rules, note),
    });
    console.log(JSON.stringify({ poster_read: {
      suggestion: true, parish: parish.id, ok: read.ok, ms: read.ms,
      ...(read.usage || {}), ...(read.ok ? { events: read.read.events.length } : { error: read.error }),
    } }));
    if (!read.ok) {
      return json({ poster_path: posterPath, configured: true, events: [], error: read.error, retry: read.retry }, 201);
    }
    // The parish's own address is not a "where", and a poster for another
    // parish is worth telling the person about before they send it.
    await placeRead(env.DB, read.read, at);
    // "Following the Liturgy at 6pm" is the Liturgy's 6pm, not the event's.
    afterServices(read.read, rules);
    // And an end where none is printed, from how long such a thing usually runs.
    suggestEnds(read.read);
    return json({
      poster_path: posterPath,
      configured: true,
      events: formFromRead(read.read),
      services: read.read.services.length,
      other_parish: read.read.parish || null,
      language: read.read.language,
    }, 201);
  }));

  // Take a poster off the form before sending: it goes from R2 at once. The
  // row stays until the sweep, still counting towards the day's limit.
  router.delete('/api/admin/suggestions/poster', signedIn(async (c) => {
    const b = await readJson(c.request);
    const path = typeof b.poster_path === 'string' ? b.poster_path : '';
    await ensureSuggestionsTable(c.env.DB);
    const r = await c.env.DB.prepare(
      `UPDATE suggestion_posters SET poster_path = NULL
       WHERE email = ? AND poster_path = ? AND suggestion_id IS NULL RETURNING id`
    ).bind(posterOwner(c), path).first();
    if (!r) return json({ error: 'Nothing to take off.' }, 404);
    await releaseUnused(c.env, [path]);
    return json({ ok: true });
  }));

  router.post('/api/admin/suggestions/:id/withdraw', signedIn(async (c) => {
    const r = await c.env.DB.prepare(
      `UPDATE parish_suggestions SET status = 'withdrawn', decided_at = ?
       WHERE id = ? AND lower(email) = lower(?) AND status = 'open'`
    ).bind(NOW(), c.params.id, c.who.identity).run().catch(() => null);
    if (!(r && r.meta && r.meta.changes)) return json({ error: 'Nothing to withdraw.' }, 404);
    await releaseSuggestionPoster(c.env, c.params.id);
    return json({ ok: true });
  }));

  // The suggestions at the parishes this person may edit — every one for an
  // editor or owner, their own parishes' for a contact.
  router.get('/api/admin/suggestions', guarded('parish.edit', async (c) => {
    const { where, binds } = scopeClause(c.who, 's.parish_id');
    await ensureSuggestionsTable(c.env.DB).catch(() => {});
    await ensureWhatsappTables(c.env.DB).catch(() => {});
    const r = await c.env.DB.prepare(
      `SELECT s.*, p.name AS parish_name, p.acronym AS parish_acronym, sp.poster_path,
         (SELECT 1 FROM whatsapp_links wl WHERE 'wa:' || wl.phone = s.email) AS phone_linked
       FROM parish_suggestions s
       LEFT JOIN parishes p ON p.id = s.parish_id
       LEFT JOIN suggestion_posters sp ON sp.suggestion_id = s.id
       WHERE ${where}
       ORDER BY (s.status = 'open') DESC, s.created_at DESC, s.id DESC LIMIT 100`
    ).bind(...binds).all().catch(() => ({ results: [] }));
    return json((r.results || []).map(({ phone_linked: linked, ...s }) => {
      // Sent on WhatsApp alone: the number to write back to, in place of an
      // address, and whether anybody has linked it since (Notifications
      // offers "This is my phone" while nobody has).
      const phone = phoneOfIdentity(s.email);
      return {
        ...s, images: imagesOf(s), changes: changesOf(s), summary: describeSuggestion(s, s.parish_name),
        ...(phone ? { whatsapp: { phone: `+${phone}`, url: chatUrl(phone), linked: !!linked } } : {}),
      };
    }));
  }));

  /** A suggestion this person may act on, or the response saying why not. */
  async function openSuggestionInScope(c) {
    const s = await c.env.DB.prepare('SELECT * FROM parish_suggestions WHERE id = ?')
      .bind(c.params.id).first().catch(() => null);
    if (!s) return { response: json({ error: 'Suggestion not found' }, 404) };
    const scoped = outOfScope(c, s.parish_id);
    if (scoped) return { response: scoped };
    if (s.status !== 'open') return { response: json({ error: `That suggestion is already ${s.status}.` }, 409) };
    return { suggestion: s };
  }

  // Done (somebody made the change) or dismissed (nobody will). Either way it
  // is a person's word about it; nothing here edits the parish.
  router.post('/api/admin/suggestions/:id/decide', guarded('parish.edit', async (c) => {
    const b = await readJson(c.request);
    if (b.decision !== 'done' && b.decision !== 'dismiss') {
      return json({ error: "decision must be 'done' or 'dismiss'" }, 400);
    }
    const r = await openSuggestionInScope(c);
    if (r.response) return r.response;
    const status = b.decision === 'done' ? 'done' : 'dismissed';
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 1000) || null : null;
    await c.env.DB.prepare(
      'UPDATE parish_suggestions SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?'
    ).bind(status, await editor(c), NOW(), note, r.suggestion.id).run();
    // Nobody will act on a dismissed one, so its poster has no use left. A
    // done one keeps its poster: it is what the change was made from.
    if (status === 'dismissed') await releaseSuggestionPoster(c.env, r.suggestion.id);
    return json({ ok: true, status });
  }));

  // What a suggestion made from an event's card changes on it, read when
  // somebody opens one nobody has read: past the sender's reads for a day, or
  // the read after they sent it failed. `changes` null: the words say it alone.
  router.post('/api/admin/suggestions/:id/read', guarded('event.edit', async (c) => {
    await ensureSuggestionsTable(c.env.DB);
    const r = await openSuggestionInScope(c);
    if (r.response) return r.response;
    if (!r.suggestion.event_id) return json({ error: 'That suggestion is not about one event.' }, 400);
    const apiKey = await readSecret(c.env.ANTHROPIC_API_KEY);
    return json({ changes: changesOf(r.suggestion) || await readSuggestedChange(c.env, r.suggestion.id, { apiKey }) });
  }));

  // A suggested event, as a draft: the same draft "+ Event" starts, holding
  // the parish's local wall clock, which a person then checks and publishes.
  // The suggestion is done once the draft exists — what happens next is the
  // draft's business, and the drafts list is where it waits.
  router.post('/api/admin/suggestions/:id/draft', guarded('event.edit', async (c) => {
    const r = await openSuggestionInScope(c);
    if (r.response) return r.response;
    const s = r.suggestion;
    await ensureDraftTables(c.env.DB);
    await ensureSuggestionsTable(c.env.DB);
    // A poster sent from another event's card can still be of a new one.
    const poster = s.kind !== 'event' && await c.env.DB.prepare(
      'SELECT 1 FROM suggestion_posters WHERE suggestion_id = ? AND poster_path IS NOT NULL').bind(s.id).first();
    if (s.kind !== 'event' && !poster) return json({ error: 'Only a suggested event can become a draft.' }, 400);
    // lib/phone-links.mjs, which a phone linked after it suggested uses too.
    const made = await draftFromSuggestion(c.env, s, { createdBy: (await editor(c)) || 'unknown' });
    if (!made.ok) return json({ error: made.error, field: made.field }, 400);
    return json(made.draft, 201);
  }));

  router.post('/api/admin/claims', signedIn(async (c) => {
    const { env, request } = c;
    // With nobody listed there is nobody to approve a claim (in production) or
    // everybody already is an owner (under `wrangler dev`), and approving one
    // would be the first row, which locks everybody else out. Refuse rather
    // than queue an ask no one can answer, or start that by accident.
    if (c.who.empty) {
      return json({ error: 'This site has no People list yet, so there is nothing to claim onto. Ask the owner to add themselves first.' }, 409);
    }
    const v = validateClaim(await readJson(request));
    if (!v.ok) return json({ error: v.error }, 400);
    const parish = await env.DB.prepare("SELECT id, name FROM parishes WHERE id = ? AND id != '_unassigned'")
      .bind(v.claim.parish_id).first();
    if (!parish) return json({ error: 'That parish was not found.' }, 404);
    if (alreadyCovers(c.who, parish.id)) {
      return json({ error: `You can already edit ${parish.name}.`, covered: true }, 409);
    }
    await ensureClaimsTable(env.DB);
    const open = await env.DB.prepare(
      "SELECT id FROM parish_claims WHERE lower(email) = lower(?) AND parish_id = ? AND status = 'open'"
    ).bind(c.who.identity, parish.id).first();
    if (open) return json({ id: open.id, status: 'open', already: true });
    const row = await env.DB.prepare(
      `INSERT INTO parish_claims (parish_id, email, name, relation, phone, note)
       VALUES (?,?,?,?,?,?) RETURNING id`
    ).bind(parish.id, c.who.identity, v.claim.name, v.claim.relation, v.claim.phone, v.claim.note).first();
    // The owners hear of it — they are the ones who decide — rather than
    // only from the red dot the next time they happen to open the site.
    if (canMail(env)) {
      const owners = (await env.DB.prepare("SELECT email FROM admin_roles WHERE role = 'owner'").all()).results || [];
      const to = owners.map(o => o.email).filter(e => e.toLowerCase() !== String(c.who.identity).toLowerCase());
      await afterResponse(c, sendMail(env, {
        to, ...claimFiledMail({ ...v.claim, email: c.who.identity }, parish, new URL(request.url).origin),
      }));
    }
    return json({ id: row.id, status: 'open' }, 201);
  }));

  router.post('/api/admin/claims/:id/withdraw', signedIn(async (c) => {
    const r = await c.env.DB.prepare(
      `UPDATE parish_claims SET status = 'withdrawn', decided_at = ?
       WHERE id = ? AND lower(email) = lower(?) AND status = 'open'`
    ).bind(NOW(), c.params.id, c.who.identity).run().catch(() => null);
    return r && r.meta && r.meta.changes ? json({ ok: true }) : json({ error: 'Nothing to withdraw.' }, 404);
  }));

  router.get('/api/admin/claims', guarded('people.manage', async ({ env }) => {
    const r = await env.DB.prepare(
      `SELECT k.*, p.name AS parish_name, p.acronym AS parish_acronym FROM parish_claims k
       LEFT JOIN parishes p ON p.id = k.parish_id
       ORDER BY (k.status = 'open') DESC, k.created_at DESC LIMIT 100`
    ).all().catch(() => ({ results: [] }));
    return json((r.results || []).map(k => ({ ...k, summary: describeClaim(k, k.parish_name) })));
  }));

  // Approving writes admin_roles — the same table People edits — and only
  // ever adds: a contact gains this parish beside the ones they hold, and an
  // owner or editor who claimed one is left as they are.
  router.post('/api/admin/claims/:id/decide', guarded('people.manage', async (c) => {
    const { env, params, request } = c;
    const b = await readJson(request);
    const approve = b.decision === 'approve';
    if (!approve && b.decision !== 'decline') return json({ error: "decision must be 'approve' or 'decline'" }, 400);
    const k = await env.DB.prepare('SELECT * FROM parish_claims WHERE id = ?').bind(params.id).first().catch(() => null);
    if (!k) return json({ error: 'Claim not found' }, 404);
    if (k.status !== 'open') return json({ error: `That claim is already ${k.status}.` }, 409);
    const who = await editor(c);
    let grant = { action: 'none' };
    if (approve) {
      const parish = await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(k.parish_id).first();
      if (!parish) return json({ error: 'That parish no longer exists.' }, 409);
      const email = String(k.email).trim().toLowerCase();
      const row = await env.DB.prepare('SELECT email, role, parish_ids FROM admin_roles WHERE lower(email) = ?')
        .bind(email).first();
      grant = planGrant(row ? { role: row.role, parishIds: parseParishIds(row.parish_ids) } : null, k.parish_id);
      // A parish with a contact is kept by hand: nothing scraped overwrites
      // what they keep. They can turn reading back on from its sheet.
      await env.DB.prepare("UPDATE parishes SET read_from = 'hand' WHERE id = ?").bind(k.parish_id).run();
      if (grant.action === 'insert') {
        await env.DB.prepare(
          'INSERT INTO admin_roles (email, role, parish_ids, note, added_by) VALUES (?,?,?,?,?)'
        ).bind(email, grant.role, JSON.stringify(grant.parishIds),
          [k.name, k.relation].filter(Boolean).join(' — ') || null, who).run();
      } else if (grant.action === 'update') {
        await env.DB.prepare('UPDATE admin_roles SET parish_ids = ? WHERE lower(email) = ?')
          .bind(JSON.stringify(grant.parishIds), email).run();
      }
    }
    const note = (b.note || '').trim() || null;
    await env.DB.prepare(
      'UPDATE parish_claims SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?'
    ).bind(approve ? 'approved' : 'declined', who, NOW(), note, params.id).run();
    // The claimant hears what was decided — before this they found out only
    // by signing in again. After the write, and never able to undo it.
    let mailed = false;
    if (canMail(env)) {
      const parish = await env.DB.prepare('SELECT id, name, acronym FROM parishes WHERE id = ?').bind(k.parish_id).first();
      if (parish && isEmail(k.email)) {
        await afterResponse(c, sendMail(env, {
          to: k.email, ...claimDecidedMail(k, parish, { approved: approve, note }, new URL(request.url).origin),
        }));
        mailed = true;
      }
    }
    return json({ ok: true, status: approve ? 'approved' : 'declined', grant: grant.action, mailed });
  }));

  // ── people ──
  //
  // Who may sign in and what they may do. Owner-only, because an editor who
  // could edit this table could make themselves an owner.
  router.get('/api/admin/people', guarded('people.manage', async ({ env }) => {
    const r = await env.DB.prepare(
      'SELECT email, role, parish_ids, note, added_by, created_at FROM admin_roles ORDER BY role, email'
    ).all().catch(() => ({ results: [] }));
    // Their phones on WhatsApp, in full: the owner links them by number.
    await ensureWhatsappTables(env.DB);
    const links = (await env.DB.prepare('SELECT phone, email, name, linked_at FROM whatsapp_links ORDER BY linked_at').all()
      .catch(() => ({ results: [] }))).results || [];
    const phonesOf = (email) => links.filter(l => String(l.email).toLowerCase() === String(email).toLowerCase())
      .map(l => ({ phone: l.phone, shown: phoneShown(l.phone), name: l.name || null, linkedAt: l.linked_at }));
    return json((r.results || []).map(row => ({
      email: row.email,
      role: row.role,
      parishIds: parseParishIds(row.parish_ids),
      note: row.note || null,
      addedBy: row.added_by || null,
      createdAt: row.created_at,
      phones: phonesOf(row.email),
    })));
  }));

  // Who has suggested something by email and has no role: an entry the owner
  // can look over and give a role from (lib/suggestions.mjs, SUGGESTERS_SQL).
  // Its own route rather than rows in the list above, which is who may do
  // something and is read as that (Whose phone? links a phone to one of them).
  router.get('/api/admin/people/suggesters', guarded('people.manage', async ({ env }) => {
    await ensureSuggestionsTable(env.DB);
    const r = await env.DB.prepare(SUGGESTERS_SQL).all();
    return json(suggestersFrom(r.results));
  }));

  // A phone the owner knows is somebody's (lib/phone-links.mjs): linked as
  // the person's own code would link it, what it suggested becoming their
  // drafts where they may add events. A phone linked to somebody else moves
  // only when told to (`move`), since a digit typed wrong would otherwise
  // take another person's phone without a word. Nothing is sent to the phone.
  router.post('/api/admin/people/:email/phones', guarded('people.manage', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c.request);
    const phone = phoneTyped(b.phone);
    if (!phone) return json({ error: 'That is not a phone number. Type it as 0411 329 469, or with + and its country code.', field: 'phone' }, 400);
    const person = await db.prepare('SELECT email FROM admin_roles WHERE lower(email) = lower(?)')
      .bind(decodeURIComponent(c.params.email).trim()).first();
    if (!person) return json({ error: 'Nobody in People has that email. Add them first.' }, 404);
    const email = person.email;
    await ensureWhatsappTables(db);
    await ensureSuggestionsTable(db);
    const now = await db.prepare('SELECT email FROM whatsapp_links WHERE phone = ?').bind(phone).first();
    const elsewhere = now && String(now.email).toLowerCase() !== String(email).toLowerCase() ? now.email : null;
    if (elsewhere && !b.move) {
      return json({ error: `${phoneShown(phone)} is linked to ${elsewhere}.`, linkedTo: elsewhere, phone, shown: phoneShown(phone) }, 409);
    }
    const id = phoneIdentity(phone);
    const named = await db.prepare(
      "SELECT name FROM parish_suggestions WHERE email = ? AND name IS NOT NULL ORDER BY id DESC LIMIT 1"
    ).bind(id).first().catch(() => null);
    const waiting = (await db.prepare(
      "SELECT COUNT(*) AS n FROM parish_suggestions WHERE email = ? AND status = 'open' AND kind = 'event'"
    ).bind(id).first()).n;
    const name = (named && named.name) || null;
    const { drafts } = await linkPhoneTo(c.env, { phone, email, name });
    return json({
      phone, shown: phoneShown(phone), name, email, drafts,
      // What it suggested at a parish they may not add events to stays a
      // suggestion, to whoever keeps it.
      left: Math.max(0, waiting - drafts.length),
      ...(elsewhere ? { movedFrom: elsewhere } : {}),
    }, 201);
  }));

  router.delete('/api/admin/people/:email/phones/:phone', guarded('people.manage', async (c) => {
    await ensureWhatsappTables(c.env.DB);
    const r = await c.env.DB.prepare('DELETE FROM whatsapp_links WHERE phone = ? AND lower(email) = lower(?) RETURNING phone')
      .bind(String(c.params.phone).replace(/[^\d]/g, ''), decodeURIComponent(c.params.email).trim()).first();
    return r ? json({ ok: true }) : json({ error: 'That phone is not linked to them.' }, 404);
  }));

  router.put('/api/admin/people/:email', guarded('people.manage', async (c) => {
    const { env, params, request } = c;
    // Whatever adminIdentity() returns is what this table is keyed on, and that
    // is NOT always an email: the claims fall back to `sub` when the identity
    // provider supplies no address, and the dev bypass returns 'dev'. Requiring
    // an '@' would make exactly those accounts unaddable, so the check is that
    // it is a plausible single identifier rather than that it is an email.
    const email = decodeURIComponent(params.email).trim().toLowerCase();
    if (!email || /\s/.test(email) || email.length > 320) {
      return json({ error: 'An identity is required — the email or subject Access signs in with.' }, 400);
    }

    const b = await readJson(request);
    if (!ROLES.includes(b.role)) {
      return json({ error: `role must be one of ${ROLES.join(', ')}.`, field: 'role' }, 400);
    }
    const parishIds = Array.isArray(b.parishIds) ? b.parishIds.filter(x => typeof x === 'string' && x) : [];
    // A parish contact with no parishes can touch nothing, which is a role
    // that looks granted and is not. Refuse it here rather than let somebody
    // discover it from a 403 on their own parish.
    if (b.role === 'parish' && !parishIds.length) {
      return json({ error: 'A parish contact needs at least one parish.', field: 'parishIds' }, 400);
    }

    // The last owner cannot demote themselves, because the table would then
    // have rows and no one able to edit it — locked out with no way back in
    // except SQL.
    const lastOwner = await wouldStrandTheTable(env.DB, email, b.role);
    if (lastOwner) return json({ error: lastOwner }, 409);

    // …and the FIRST row cannot be somebody else's, for the same reason one
    // press earlier. See wouldEndYourOwnAccess.
    const lockout = await wouldEndYourOwnAccess(env.DB, email, b.role, c.who.identity);
    if (lockout) return json({ error: lockout, field: 'role' }, 409);

    await env.DB.prepare(
      `INSERT INTO admin_roles (email, role, parish_ids, note, added_by)
       VALUES (?,?,?,?,?)
       ON CONFLICT(email) DO UPDATE SET
         role = excluded.role, parish_ids = excluded.parish_ids, note = excluded.note`
    ).bind(email, b.role, parishIds.length ? JSON.stringify(parishIds) : null,
           (b.note || '').trim() || null, await editor(c)).run();

    return json({ email, role: b.role, parishIds, note: b.note || null });
  }));

  router.delete('/api/admin/people/:email', guarded('people.manage', async ({ env, params }) => {
    const email = decodeURIComponent(params.email).trim().toLowerCase();
    const stranded = await wouldStrandTheTable(env.DB, email, null);
    if (stranded) return json({ error: stranded }, 409);
    await env.DB.prepare('DELETE FROM admin_roles WHERE lower(email) = ?').bind(email).run();
    return json({ email, removed: true });
  }));

  /**
   * Would changing this person's role leave the table with no owner?
   *
   * Returns a sentence when it would, null when it is fine. The failure it
   * prevents is total: with rows present and no owner, nobody can edit
   * admin_roles and nobody can be added, so the only way back is SQL against
   * production.
   */
  /**
   * The bootstrap flip, guarded.
   *
   * An empty `admin_roles` means everybody Access lets in is an owner. The
   * FIRST row ends that rule, and if it is not the caller's own they have just
   * removed their own access in one press — recoverable only with SQL against
   * production. The panel says "add yourself as an owner first" in an orange
   * box, which is a sentence asking somebody to remember rather than a guard.
   *
   * `wouldStrandTheTable` below does not cover this: with no rows there are no
   * owners, so its first test passes and it returns nothing to say.
   *
   * Three presses instead of one for the case where somebody genuinely means
   * to hand the site over — add yourself, add them, remove yourself — and each
   * of the three is reversible.
   */
  async function wouldEndYourOwnAccess(db, email, newRole, caller) {
    let n = 0;
    try {
      const r = await db.prepare('SELECT COUNT(*) AS n FROM admin_roles').first();
      n = r ? r.n : 0;
    } catch { return null; }
    if (n > 0) return null;                       // not the flip

    const me = String(caller || '').trim().toLowerCase();
    if (me && email === me && newRole === 'owner') return null;
    if (!me) {
      // Nothing identifies this caller, so there is no row that would keep
      // them in — whatever is written here locks them out.
      return 'Access is not telling this site who you are, so no row here can '
        + 'keep you in. An owner row has to be created in D1 directly.';
    }
    return 'This is the first row, and writing it ends the rule that makes '
      + `everybody an owner. Add yourself (${caller}) as an owner first, or `
      + 'nobody will be able to edit this list again.';
  }

  async function wouldStrandTheTable(db, email, newRole) {
    let owners = [];
    try {
      const r = await db.prepare("SELECT email FROM admin_roles WHERE role = 'owner'").all();
      owners = (r.results || []).map(x => String(x.email).toLowerCase());
    } catch { return null; }
    if (!owners.includes(email)) return null;      // not an owner; nothing to strand
    if (newRole === 'owner') return null;          // still an owner afterwards
    if (owners.length > 1) return null;            // somebody else can still get in
    return 'This is the only owner. Make somebody else an owner first, or the '
      + 'admin list becomes uneditable by anyone.';
  }

  // ── "I have stood in front of this place" ──
  //
  // info_verified_at is the one field that stops a re-import moving a pin
  // somebody checked: scripts/parish-import.mjs guards its UPDATE on it. It
  // was in PARISH_EDITABLE and in no form, so the only way to set it was SQL
  // against production.
  //
  // Its own endpoint rather than a field on the edit form, because it is not a
  // value somebody types — it is an assertion about having been there, and it
  // is stamped with who made it.
  router.post('/api/admin/parishes/:id/verify', guarded('parish.edit', async (c) => {
    const { env, params } = c;
    const scoped = outOfScope(c, params.id);
    if (scoped) return scoped;
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(params.id).first()) {
      return json({ error: 'Parish not found' }, 404);
    }
    const who = await editor(c);
    const now = NOW();
    await env.DB.prepare(
      `UPDATE parishes SET info_verified_at = ?, updated_at = ?, updated_by = ? WHERE id = ?`
    ).bind(now, now, who, params.id).run();
    return json({ id: params.id, info_verified_at: now, verified_by: who });
  }));

  router.delete('/api/admin/parishes/:id/verify', guarded('parish.edit', async (c) => {
    const { env, params } = c;
    const scoped = outOfScope(c, params.id);
    if (scoped) return scoped;
    await env.DB.prepare(
      `UPDATE parishes SET info_verified_at = NULL, updated_at = ?, updated_by = ? WHERE id = ?`
    ).bind(NOW(), await editor(c), params.id).run();
    return json({ id: params.id, info_verified_at: null });
  }));

  // ── events ──

  // Candidates for a combine on one local date: stored one-offs plus schedule
  // instances.
  //
  // Each with its poster: a poster draft's card that IS one of them on file
  // shows the poster it has beside the draft's own, to compare before
  // publishing (event-editor.js hostPostersHTML).
  //
  // `tz` is the parish's IANA zone and gives the exact local day, using the
  // same tz module the projection does. Without it the range is the original
  // [prev-day 13:00, day 14:00] UTC, which is a Sydney day plus slop — good
  // enough from Perth to Sydney and NOT good enough in New Zealand, where it
  // starts at 02:00 local and so cannot see the midnight Paschal liturgy that
  // is the single most likely service anybody combines against. The fallback
  // stays because the parameter is optional and a caller without a parish in
  // hand should still get an answer.
  router.get('/api/admin/events/candidates', guarded(async ({ env, query }) => {
    const date = query.get('date');
    const excludeId = query.get('exclude_id');
    if (!date) return json({ error: 'date required (YYYY-MM-DD)' }, 400);
    const tz = query.get('tz');
    let from, to;
    if (tz && isResolvableTimezone(tz)) {
      from = new Date(exactLocalToEpoch(tz, date, '00:00')).toISOString();
      // Local midnight the next day, exclusive — the queries below are
      // [from, to).
      to = new Date(exactLocalToEpoch(tz, date, '23:59') + 60000).toISOString();
    } else {
      const [y, m, d] = date.split('-').map(Number);
      from = new Date(Date.UTC(y, m - 1, d - 1, 13, 0, 0)).toISOString();
      to = new Date(Date.UTC(y, m - 1, d, 14, 0, 0)).toISOString();
    }

    const oneOffs = await env.DB.prepare(
      `SELECT e.id, e.title, e.start_utc, e.end_utc, e.parish_id, p.name AS parish_name,
              e.mutation_type, e.status, e.event_type, e.poster_path
       FROM events e JOIN parishes p ON e.parish_id = p.id
       WHERE e.source_adapter != 'schedule' AND e.start_utc >= ? AND e.start_utc < ?
         AND e.status NOT IN ('replaced','rejected','cancelled','hidden')
         AND e.id != COALESCE(?, -1)
       ORDER BY e.start_utc`
    ).bind(from, to, /^\d+$/.test(String(excludeId)) ? Number(excludeId) : null).all();

    const instances = (await expandWindow(env.DB, from, to))
      .filter(e => e.id !== excludeId && e.status === 'approved')
      .map(e => ({
        id: e.id, title: e.title, start_utc: e.start_utc, end_utc: e.end_utc,
        parish_id: e.parish_id, parish_name: e.parish_name,
        mutation_type: e.mutation_type, status: e.status, event_type: e.event_type,
        poster_path: e.poster_path || null,
      }));

    return json([...(oneOffs.results || []), ...instances]
      .sort((a, b) => Date.parse(a.start_utc) - Date.parse(b.start_utc)));
  }));

  // POST an event — the one-off somebody types in, as against the ones a scrape
  // writes and the ones a rule projects.
  //
  // It closes a gap: every other way into `events` was an adapter or a PATCH of
  // a row that already existed, so the only way to put a deanery liturgy or a
  // parish feast on the site was to write an adapter for it. The parish sheet's
  // add button is the caller.
  //
  // `event.edit` rather than an `event.create` of its own. A new capability that
  // all three roles held would carry no information and would be one more thing
  // to keep in step; what actually needs saying about a create is WHICH parish,
  // and that is `outOfScope` below rather than a capability.
  //
  // The combine travels in the same request. An event entered because it
  // replaces the 9am liturgy should not exist for a round trip alongside the
  // liturgy it replaces — see applyEscalation.
  router.post('/api/admin/events', guarded('event.edit', async (c) => {
    const made = await createOneOff(c, await readJson(c.request));
    if (made.response) return made.response;
    return json({ ...await eventWithEscalation(c.env.DB, made.id), proposal_id: made.proposalId }, 201);
  }));

  // PATCH an event. A synthetic id writes an override instead of mutating a row.
  //
  // Scoped both ways round, which took two lookups rather than one. A synthetic
  // id names a RULE's occurrence, so the parish is the rule's; an integer names
  // a stored row, so it is the row's. Neither is in the URL, and without this a
  // parish contact could rename any event at any parish — `event.edit` is on
  // all three role lists precisely because the scoping is supposed to be what
  // holds them to their own.
  router.patch('/api/admin/events/:id', guarded('event.edit', async (c) => {
    const { env, params, request } = c;
    const body = await readJson(request);
    // Languages keep to the fixed list (public/shared/languages.js).
    if (body.languages !== undefined) body.languages = langList.clean(body.languages);

    const inst = parseInstanceId(params.id);
    if (inst) {
      const rule = await env.DB.prepare('SELECT parish_id FROM schedules WHERE id = ?')
        .bind(inst.scheduleId).first();
      if (!rule) return json({ error: 'Event not found' }, 404);
      const scopedRule = outOfScope(c, rule.parish_id);
      if (scopedRule) return scopedRule;
      // One date's place, read like any other (lib/venues.mjs) and written as
      // a unit of the override's patch_location_* (lib/overrides.mjs).
      const v = await readVenue(env.DB, body, { hostParishId: rule.parish_id });
      if (v.error) return json({ error: v.error }, 400);
      if (v.present) Object.assign(body, v.venue);
      const r = await applyAdminEdit(env.DB, inst.scheduleId, inst.date, body);
      return r.error ? json({ error: r.error }, r.code || 400) : json(r.instance);
    }

    const event = await env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(params.id).first();
    if (!event) return json({ error: 'Event not found' }, 404);
    const scoped = outOfScope(c, event.parish_id);
    if (scoped) return scoped;

    const {
      status, parish_id, title, description, start_utc, end_utc, event_type,
      languages, hide_live, parish_scoped, feast,
    } = body;

    if (status && !['approved', 'rejected', 'cancelled', 'hidden'].includes(status)) {
      return json({ error: 'Invalid status' }, 400);
    }

    const sets = [], vals = [];
    const put = (col, v) => { sets.push(`${col} = ?`); vals.push(v); };
    if (status) put('status', status);
    // What it says in place of its description while it is cancelled
    // (migration 044). Uncancel takes it with the cancellation; a message
    // for an event that is not cancelled is nothing to keep.
    const nowCancelled = (status || event.status) === 'cancelled';
    if (nowCancelled && body.cancel_note !== undefined) put('cancel_note', cleanCancelNote(body.cancel_note));
    else if (!nowCancelled && status && event.cancel_note != null) put('cancel_note', null);
    if (title) put('title', title);
    if (description !== undefined) put('description', description || null);
    if (feast !== undefined) put('feast', subtitle(feast));
    if (start_utc) put('start_utc', start_utc);
    if (end_utc !== undefined) put('end_utc', end_utc || null);
    if (event_type) put('event_type', event_type);
    if (languages !== undefined) put('languages', languages || null);
    // Where: another parish, a place with a pin, or home again (lib/venues.mjs).
    const v = await readVenue(env.DB, body, { hostParishId: parish_id || event.parish_id });
    if (v.error) return json({ error: v.error }, 400);
    if (v.present) for (const [k, val] of Object.entries(v.venue)) put(k, val);
    if (hide_live !== undefined) put('hide_live', hide_live ? 1 : 0);
    if (parish_scoped !== undefined) put('parish_scoped', parish_scoped ? 1 : 0);

    if (parish_id && parish_id !== event.parish_id) {
      // Checked against where it is GOING as well as where it is: handing an
      // event to a parish that is not yours is a write to that parish, and
      // handing one away is how a scope is escaped in a single PATCH.
      const scopedMove = outOfScope(c, parish_id);
      if (scopedMove) return scopedMove;
      const p = await env.DB.prepare('SELECT id, lat, lng FROM parishes WHERE id = ?').bind(parish_id).first();
      if (!p) return json({ error: 'Invalid parish_id' }, 400);
      put('parish_id', parish_id); put('lat', p.lat); put('lng', p.lng);
    }
    if (!sets.length) return json({ error: 'No fields to update' }, 400);

    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')");
    await env.DB.prepare(`UPDATE events SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...vals, params.id).run();

    // Distance is from where it is: the venue's pin, a place's words looked
    // up, or the parish's own pin once it is home again.
    if (v.present) {
      if (v.pin) {
        await env.DB.prepare('UPDATE events SET lat = ?, lng = ? WHERE id = ?')
          .bind(v.pin.lat, v.pin.lng, params.id).run();
      } else if (v.venue.location_override) {
        await pinFromWords(env, params.id, v.venue.location_override);
      } else {
        const p = await env.DB.prepare('SELECT lat, lng FROM parishes WHERE id = ?')
          .bind(parish_id || event.parish_id).first();
        if (p) {
          await env.DB.prepare('UPDATE events SET lat = ?, lng = ? WHERE id = ?')
            .bind(p.lat, p.lng, params.id).run();
        }
      }
    }

    return json(await env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(params.id).first());
  }));

  // DELETE. A synthetic id is suppressed with a 'hidden' override — the rule lives on.
  //
  // Scoped the same two ways as the PATCH above, and it is the one that matters
  // most: this is the only route here that destroys a row outright.
  router.delete('/api/admin/events/:id', guarded('event.edit', async (c) => {
    const { env, params } = c;
    const inst = parseInstanceId(params.id);
    if (inst) {
      const rule = await env.DB.prepare('SELECT parish_id FROM schedules WHERE id = ?')
        .bind(inst.scheduleId).first();
      if (!rule) return json({ error: 'Event not found' }, 404);
      const scopedRule = outOfScope(c, rule.parish_id);
      if (scopedRule) return scopedRule;
      const r = await hideInstance(env.DB, inst.scheduleId, inst.date);
      return r.error ? json({ error: r.error }, r.code || 400) : json({ ok: true });
    }
    const event = await env.DB.prepare('SELECT id, parish_id FROM events WHERE id = ?')
      .bind(params.id).first();
    if (!event) return json({ error: 'Event not found' }, 404);
    const scoped = outOfScope(c, event.parish_id);
    if (scoped) return scoped;
    await env.DB.prepare('DELETE FROM events WHERE id = ?').bind(params.id).run();
    return json({ ok: true });
  }));

  // ── posters ──
  //
  // `events.poster_path` is the one piece of the WhatsApp ingestor still doing
  // its job: a parish sent a flyer, Claude Vision read it, and the image stayed
  // with the row. The pipeline went with the VM; the column, the R2 prefix and
  // the rendering all survived, and until now nothing could put a new one up.
  //
  // ONE ROUTE FOR BOTH SHAPES, like every other event route here. An integer
  // id writes the column; a "sid:date" writes patch_poster_path on that
  // occurrence's override, which is the only place a projected instance can
  // hold anything — a rule has no poster because a weekly liturgy has no flyer.
  const POSTER_EXTS = ['png', 'jpg', 'webp', 'gif'];
  const posterKey = (id, ext) => `posters/${String(id).replace(':', '-')}.${ext}`;
  const posterKeys = (id) => POSTER_EXTS.map(e => posterKey(id, e));

  /** Point an event or an occurrence at a poster path (or null to clear it). */
  async function setPosterPath(env, id, path) {
    const inst = parseInstanceId(id);
    if (inst) {
      // Through applyAdminEdit so the override gets the right `kind`, and so
      // clearing the only patch on it drops the row rather than leaving a
      // 'modified' override that modifies nothing.
      const r = await applyAdminEdit(env.DB, inst.scheduleId, inst.date, { poster_path: path });
      return r.error ? r : { ok: true };
    }
    await env.DB.prepare(
      "UPDATE events SET poster_path = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?"
    ).bind(path, id).run();
    return { ok: true };
  }

  /**
   * Where a poster upload is going: the anchor (the service it was made from),
   * its parish and zone, its local date, and the poster it has now. Null when
   * the id names nothing.
   */
  async function posterAnchor(db, id) {
    const inst = parseInstanceId(id);
    if (inst) {
      const s = await db.prepare(
        `SELECT s.parish_id, p.timezone FROM schedules s JOIN parishes p ON p.id = s.parish_id WHERE s.id = ?`
      ).bind(inst.scheduleId).first();
      if (!s) return null;
      const o = await db.prepare(
        'SELECT patch_poster_path FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?'
      ).bind(inst.scheduleId, inst.date).first();
      return { parishId: s.parish_id, zone: s.timezone || 'Australia/Sydney', date: inst.date,
        scheduleId: inst.scheduleId, previous: (o && o.patch_poster_path) || null };
    }
    const e = await db.prepare(
      `SELECT e.parish_id, e.start_utc, e.poster_path, p.timezone FROM events e
       JOIN parishes p ON p.id = e.parish_id WHERE e.id = ?`
    ).bind(id).first();
    if (!e) return null;
    const zone = e.timezone || 'Australia/Sydney';
    return { parishId: e.parish_id, zone, date: localDateOf(zone, Date.parse(e.start_utc)),
      scheduleId: null, previous: e.poster_path || null };
  }

  router.post('/api/admin/events/:id/poster', guarded('event.edit', async (c) => {
    const { env, params, request } = c;
    if (!env.ASSETS_BUCKET) return json({ error: 'Asset storage not configured' }, 503);

    const anchor = await posterAnchor(env.DB, params.id);
    if (!anchor) return json({ error: 'Event not found' }, 404);
    const parishId = anchor.parishId;
    const scoped = outOfScope(c, parishId);
    if (scoped) return scoped;

    // ?scope=rule|parish&from=&until= puts ONE poster on every service in the
    // range (lib/poster-range.mjs). Validated before the body is read, so a
    // bad range costs nothing in R2.
    const q = new URL(request.url).searchParams;
    let range = null;
    if (q.has('scope')) {
      range = readRange(
        { scope: q.get('scope'), from: q.get('from'), until: q.get('until') },
        { anchorDate: anchor.date, anchorIsRule: !!anchor.scheduleId });
      if (range.error) return json({ error: range.error }, 400);
    }

    // Several pictures at once are a gallery (public/shared/posters.js),
    // each its own picture, in order — never joined into one.
    if (isGalleryUpload(request)) {
      const g = await readGallery(request, { maxBytes: 8 * 1024 * 1024 });
      if (g.error) return json({ error: g.error }, g.status);
      if (g.pictures.length > 1) {
        if (range) return putRangePoster(env, anchor, range, g.pictures, params.id);
        // Its own, as a single upload is (`posters/<id>.…`), and a new key
        // each time, so nobody keeps yesterday's from the day-long cache.
        const stamp = Date.now().toString(36);
        const base = posterKey(params.id, '').slice(0, -1);
        const value = await storePictures(env, g.pictures, (n, ext) => `${base}.${stamp}-${n}.${ext}`);
        const r = await setPosterPath(env, params.id, value);
        if (r.error) return json({ error: r.error }, r.code || 400);
        await releaseUnused(env, [anchor.previous], { keep: value });
        return json({ id: params.id, poster_path: value, count: 1 });
      }
      const one = g.pictures[0];
      return putOwnPoster(env, anchor, range, params.id, one.bytes, one.mediaType, one.ext);
    }

    const contentType = request.headers.get('content-type') || '';
    const ext = contentType.includes('png') ? 'png'
              : contentType.includes('webp') ? 'webp'
              : contentType.includes('gif') ? 'gif' : 'jpg';

    const body = await request.arrayBuffer();
    if (!body.byteLength) return json({ error: 'No data received' }, 400);
    // Bigger than a logo on purpose: a poster is a full-bleed image somebody
    // photographs off a noticeboard, and the client already squares a logo down
    // before upload while a poster keeps its shape.
    if (body.byteLength > 8 * 1024 * 1024) return json({ error: 'Poster too large (8 MB max)' }, 413);

    return putOwnPoster(env, anchor, range, params.id, body, contentType, ext);
  }));

  /** One picture on an event or a date, or on a range of them. */
  async function putOwnPoster(env, anchor, range, id, body, contentType, ext) {
    if (range) return putRangePoster(env, anchor, range, [{ bytes: body, mediaType: contentType || 'image/jpeg', ext }], id);

    const key = posterKey(id, ext);
    await env.ASSETS_BUCKET.put(key, body, {
      httpMetadata: { contentType: contentType || 'image/jpeg', cacheControl: 'public, max-age=86400' },
    });
    const stale = posterKeys(id).filter(k => k !== key);
    if (stale.length) await env.ASSETS_BUCKET.delete(stale);

    // ?v= for the same reason a logo carries one: assets.mjs caches posters for
    // a day, a replacement usually overwrites the same key, and without this
    // everybody keeps yesterday's flyer for 24 hours.
    const posterPath = `/${key}?v=${Date.now()}`;
    const r = await setPosterPath(env, id, posterPath);
    if (r.error) return json({ error: r.error }, r.code || 400);
    // A bulletin this service was sharing is released if this was the last
    // service still showing it.
    await releaseUnused(env, [anchor.previous], { keep: key });
    return json({ id: id, poster_path: posterPath, count: 1 });
  }

  /**
   * One object for the whole range, under a key of its own — never derived
   * from an event id, so no single service's poster delete can take it out
   * from under the others. Every occurrence in range is pointed at it in one
   * batch, then whatever those services showed before is released if nothing
   * else still shows it (a corrected bulletin replacing the first one).
   */
  async function putRangePoster(env, anchor, range, pictures, anchorId) {
    const { scope, from, until } = range;
    const fromUtc = new Date(Date.parse(from + 'T00:00:00Z') - 86400000).toISOString();
    const toUtc = new Date(Date.parse(until + 'T00:00:00Z') + 2 * 86400000).toISOString();

    const rows = await fetchWindowRows(env.DB, fromUtc, toUtc,
      scope === 'rule' ? { scheduleId: anchor.scheduleId } : { parishId: anchor.parishId });
    // fetchWindowRows keeps a parish-wide break when narrowed to one rule,
    // which is right — it speaks for that rule too.
    const targets = ruleTargets(rows, from, until);

    let events = [];
    if (scope === 'parish') {
      const r = await env.DB.prepare(
        `SELECT id, start_utc, poster_path FROM events
         WHERE parish_id = ? AND source_adapter != 'schedule'
           AND status NOT IN ('hidden', 'rejected')
           AND start_utc >= ? AND start_utc <= ?`
      ).bind(anchor.parishId, fromUtc, toUtc).all();
      events = oneOffTargets(r.results || [], anchor.zone, from, until);
    }
    if (!targets.length && !events.length) {
      return json({ error: `Nothing at this parish runs between ${from} and ${until}` }, 400);
    }

    const stamp = Date.now().toString(36);
    // A bulletin of several pages is a gallery, its pictures numbered.
    const base = `posters/${anchor.parishId}-${from}-${until}-${stamp}`;
    const posterPath = await storePictures(env, pictures,
      (n, ext) => (pictures.length > 1 ? `${base}-${n}.${ext}` : `${base}.${ext}`));

    const stmts = overrideStatements(env.DB, targets, posterPath);
    if (events.length) {
      stmts.push(env.DB.prepare(
        `UPDATE events SET poster_path = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id IN (${events.map(() => '?').join(',')})`
      ).bind(posterPath, ...events.map(e => e.id)));
    }
    await env.DB.batch(stmts);

    await releaseUnused(env, [
      ...targets.map(t => t.previous), ...events.map(e => e.poster_path),
    ], { keep: posterPath });
    return json({
      id: anchorId, poster_path: posterPath, scope, from, until,
      count: targets.length + events.length,
    });
  }

  router.delete('/api/admin/events/:id/poster', guarded('event.edit', async (c) => {
    const { env, params, request } = c;
    const anchor = await posterAnchor(env.DB, params.id);
    if (!anchor) return json({ error: 'Event not found' }, 404);
    const scoped = outOfScope(c, anchor.parishId);
    if (scoped) return scoped;

    // ?everywhere: off every service AT THIS PARISH that shows the same
    // poster — the bulletin taken down in one go rather than Sunday by Sunday.
    // Only this parish's: the same object somewhere else is not this
    // contact's to remove, and it is released only if nothing names it.
    const everywhere = new URL(request.url).searchParams.has('everywhere');
    let count = 1;
    if (everywhere && posterKeysOf(anchor.previous).length) {
      // The same picture, or the same gallery (lib/poster-range.mjs).
      const ovName = namesSamePoster('patch_poster_path', anchor.previous);
      const evName = namesSamePoster('poster_path', anchor.previous);
      const [ov, ev] = await env.DB.batch([
        env.DB.prepare(
          `DELETE FROM schedule_overrides
           WHERE ${ovName.sql} AND kind = 'modified'
             AND schedule_id IN (SELECT id FROM schedules WHERE parish_id = ?)
             AND patch_title IS NULL AND patch_start_time IS NULL AND patch_end_time IS NULL
             AND patch_event_type IS NULL AND patch_languages IS NULL AND patch_feast IS NULL
             AND patch_description IS NULL AND patch_location_override IS NULL
             AND patch_location_parish_id IS NULL AND patch_location_lat IS NULL
             AND patch_hide_live IS NULL AND patch_parish_scoped IS NULL
             AND combined_into_event_id IS NULL`
        ).bind(...ovName.args, anchor.parishId),
        env.DB.prepare(
          `UPDATE schedule_overrides SET patch_poster_path = NULL,
             updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
           WHERE ${ovName.sql}
             AND schedule_id IN (SELECT id FROM schedules WHERE parish_id = ?)`
        ).bind(...ovName.args, anchor.parishId),
      ]);
      const evr = await env.DB.prepare(
        `UPDATE events SET poster_path = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE ${evName.sql} AND parish_id = ?`
      ).bind(...evName.args, anchor.parishId).run();
      count = ((ov && ov.meta && ov.meta.changes) || 0) + ((ev && ev.meta && ev.meta.changes) || 0)
        + ((evr && evr.meta && evr.meta.changes) || 0);
    } else {
      const r = await setPosterPath(env, params.id, null);
      if (r.error) return json({ error: r.error }, r.code || 400);
    }

    // The objects go too, not just the column — a flyer put up by mistake
    // should stop being served, and nulling the path alone leaves it fetchable
    // at a URL derivable from the event id. Same reasoning as the logo delete.
    // A shared bulletin goes only once nothing else shows it.
    if (env.ASSETS_BUCKET) {
      await env.ASSETS_BUCKET.delete(posterKeys(params.id));
      await releaseUnused(env, [anchor.previous]);
    }
    return json({ id: params.id, poster_path: null, count });
  }));

  // ── drafts: adding an event ──
  //
  // The add-event editor (public/shared/event-editor.js), in the app and in
  // /admin, keeps every card as a draft while it is edited, and only Publish
  // writes `events` — one card per request. worker/lib/drafts.mjs has the
  // storage; docs/editing.md has the why.
  //
  // Every route here is scoped on the DRAFT's parish, read off the row, never
  // off the body: a draft is the parish's, not the person's, so anybody who
  // may edit that parish may continue it, and nobody else can see it.
  //
  // These writes do not move the public data version — nothing public reads a
  // draft — except publishing, which writes `events` (lib/data-version.mjs).

  /** The draft, if this person may touch it; otherwise the response saying why. */
  async function draftInScope(c, id) {
    await ensureDraftTables(c.env.DB);
    const draft = await getDraft(c.env.DB, id);
    if (!draft) return { response: json({ error: 'That draft is gone — published or discarded already.' }, 404) };
    const scoped = outOfScope(c, draft.parish_id);
    return scoped ? { response: scoped } : { draft };
  }

  /** The card and its draft's parish and poster, if this person may touch it. */
  async function cardInScope(c, id) {
    await ensureDraftTables(c.env.DB);
    const card = await cardWithDraft(c.env.DB, id);
    if (!card) return { response: json({ error: 'That event is gone from the draft.' }, 404) };
    const scoped = outOfScope(c, card.parish_id);
    return scoped ? { response: scoped } : { card };
  }

  router.get('/api/admin/drafts', guarded('event.edit', async (c) => {
    await ensureDraftTables(c.env.DB);
    const only = c.query.get('parish');
    if (only) {
      const scoped = outOfScope(c, only);
      if (scoped) return scoped;
    }
    const parishIds = only ? [only] : (c.who.role === 'parish' ? c.who.parishIds : null);
    return json(await listDrafts(c.env.DB, { parishIds }));
  }));

  // A draft is made by the first thing a person types, or by a dropped poster
  // — never by opening the editor, so looking costs nothing.
  router.post('/api/admin/drafts', guarded('event.edit', async (c) => {
    const { env } = c;
    await ensureDraftTables(env.DB);
    const b = await readJson(c.request);
    const parishId = typeof b.parish_id === 'string' ? b.parish_id : '';
    if (!parishId) return json({ error: 'Which parish is the event at?' }, 400);
    const scoped = outOfScope(c, parishId);
    if (scoped) return scoped;
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(parishId).first()) {
      return json({ error: 'Invalid parish_id' }, 400);
    }
    const v = validateCard(b.card || {});
    if (!v.ok) return json({ error: v.error, field: v.field }, 400);
    return json(await createDraft(env.DB, {
      parishId, createdBy: (await editor(c)) || 'unknown', card: v.patch,
    }), 201);
  }));

  router.get('/api/admin/drafts/:id', guarded('event.edit', async (c) => {
    const r = await draftInScope(c, c.params.id);
    if (r.response) return r.response;
    // A forward from before galleries: its pictures made one, as they are now.
    const draft = await foldPictures(c.env.DB, r.draft);
    // A poster from WhatsApp, opened: off the badge on its parish's +, and off
    // the home page of whoever sent it — whoever it is that opens it.
    if (draft.source === 'whatsapp' && !draft.seen_at) {
      await c.env.DB.prepare(`UPDATE drafts SET seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ? AND seen_at IS NULL`)
        .bind(draft.id).run();
      return json(await getDraft(c.env.DB, draft.id));
    }
    return json(draft);
  }));

  // ── a phone on WhatsApp, linked to this account ──
  //
  // routes/ingest.mjs reads what the phone sends as this account's. Linking
  // is a code shown here and sent from the phone, so only somebody holding
  // both the account and the phone can do it. Anybody who may add events at
  // a parish may link one; what a draft may then do is still their role's.

  router.get('/api/admin/whatsapp', guarded('event.edit', async (c) => {
    const cfg = await whatsappConfig(c.env, readSecret);
    await ensureWhatsappTables(c.env.DB);
    const phones = (await c.env.DB.prepare(
      'SELECT phone, name, linked_at FROM whatsapp_links WHERE lower(email) = lower(?) ORDER BY linked_at'
    ).bind(c.who.identity || '').all()).results || [];
    return json({
      ready: cfg.ready,
      number: cfg.ready ? cfg.number : null,
      phones: phones.map(p => ({ phone: p.phone, shown: maskPhone(p.phone), name: p.name, linked_at: p.linked_at })),
    });
  }));

  router.post('/api/admin/whatsapp/code', guarded('event.edit', async (c) => {
    const cfg = await whatsappConfig(c.env, readSecret);
    if (!cfg.ready) return json({ error: 'WhatsApp is not set up on this site yet.' }, 503);
    const email = c.who.identity;
    if (!email) return json({ error: 'Sign in again, then link your phone.' }, 401);
    await ensureWhatsappTables(c.env.DB);
    const expires = new Date(Date.now() + CODE_MINUTES * 60e3).toISOString().replace(/\.\d{3}Z$/, 'Z');
    // One code per account: a new one replaces the last. A clash with
    // somebody else's live code is drawn again.
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      const row = await c.env.DB.prepare(
        `INSERT INTO whatsapp_codes (code, email, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at
         RETURNING code`
      ).bind(code, email, expires).first().catch(() => null);
      if (row) return json({ code, expires_at: expires, number: cfg.number, url: linkUrl(cfg.number, code) }, 201);
    }
    return json({ error: 'Could not make a code — try again.' }, 503);
  }));

  // ── a phone linked from its own reply ──
  //
  // The reply to a phone nobody linked carries /?wa=<token>
  // (lib/phone-links.mjs). Opened and signed in, the page asks here what it
  // would link (the phone, as much of it as tells it apart, its WhatsApp
  // name, and to whom) and links it when told to: `confirm`. Signed in with
  // no role is answered too, so the page can say why it cannot. A POST, so
  // the token is in no address but the one the reply carried.
  router.post('/api/admin/whatsapp/claim', signedIn(async (c) => {
    const db = c.env.DB;
    const b = await readJson(c.request);
    await ensureWhatsappTables(db);
    const gone = () => json({ error: 'This link has run out. Send the poster to the number again, and use the link in the new reply.', expired: true }, 410);
    const phone = await phoneOfToken(db, b.token);
    if (!phone) return gone();
    const identity = c.who.identity;
    const same = (a) => String(a || '').trim().toLowerCase() === String(identity || '').trim().toLowerCase();
    const linked = await db.prepare('SELECT email FROM whatsapp_links WHERE phone = ?').bind(phone).first();
    if (linked && !same(linked.email)) return json({ error: 'That phone is linked to another account.' }, 409);
    const named = await db.prepare(
      "SELECT name FROM parish_suggestions WHERE email = ? AND name IS NOT NULL ORDER BY id DESC LIMIT 1"
    ).bind(phoneIdentity(phone)).first().catch(() => null);
    const may = can(c.who.role, 'event.edit');
    const out = {
      phone: maskPhone(phone), name: (named && named.name) || null, identity, may,
      suggestions: (await adoptable(db, c.who, phone)).length,
    };
    if (!b.confirm) return json({ ...out, status: linked ? 'linked' : 'ready' });
    if (!may) return json({ ...out, error: denial(c.who.role, 'event.edit') }, 403);
    if (!await takeToken(db, b.token)) return gone();
    const { drafts } = await linkPhoneTo(c.env, { phone, email: identity, name: out.name });
    // Said on WhatsApp too, where the link came from. On the test number it
    // reaches only Meta's allowed list; the page has said it already.
    const cfg = await whatsappConfig(c.env, readSecret);
    if (cfg.ready) {
      await afterResponse(c, sendText({ token: cfg.token, phoneNumberId: cfg.phoneNumberId, to: phone,
        body: REPLIES.linked(identity, drafts.length), graph: cfg.graph, fetchImpl: fetchImpl || fetch }));
    }
    return json({ ...out, status: 'linked', drafts, suggestions: 0 }, 201);
  }));

  router.delete('/api/admin/whatsapp/phones/:phone', guarded('event.edit', async (c) => {
    await ensureWhatsappTables(c.env.DB);
    const r = await c.env.DB.prepare('DELETE FROM whatsapp_links WHERE phone = ? AND lower(email) = lower(?) RETURNING phone')
      .bind(String(c.params.phone).replace(/[^\d]/g, ''), c.who.identity || '').first();
    return r ? json({ ok: true }) : json({ error: 'That phone is not linked to this account.' }, 404);
  }));

  // Move a draft to another parish: the poster was dropped at the wrong one.
  // Scoped on BOTH parishes — the one it is at (draftInScope) and the one it
  // goes to — so a parish contact moves drafts between their own parishes and
  // nowhere else. lib/drafts.mjs moveDraft says what the cards lose on the way,
  // and lib/draft-read.mjs squareMoved what they are matched to at the new one.
  router.patch('/api/admin/drafts/:id', guarded('event.edit', async (c) => {
    const r = await draftInScope(c, c.params.id);
    if (r.response) return r.response;
    const b = await readJson(c.request);
    const parishId = typeof b.parish_id === 'string' ? b.parish_id : '';
    if (!parishId) return json({ error: 'Which parish should it move to?' }, 400);
    const scoped = outOfScope(c, parishId);
    if (scoped) return scoped;
    if (parishId === r.draft.parish_id) return json(r.draft);
    // The read squares its venues with the parish it started at; moving under
    // it would merge the answer for the wrong one.
    if (r.draft.read_status === 'reading') {
      return json({ error: 'The poster is still being read — move it once that has finished.' }, 409);
    }
    const parish = await c.env.DB.prepare('SELECT id, name, address FROM parishes WHERE id = ?')
      .bind(parishId).first();
    if (!parish || parish.id === '_unassigned') return json({ error: 'Invalid parish_id' }, 400);
    // And squared with the parish it is at now, as a read there would have
    // been: its services' dates, its events on file, what it replaces here.
    return json(await squareMoved(c.env.DB, await moveDraft(c.env.DB, r.draft, parish)));
  }));

  // Discard. The poster goes too unless something still shows it — an event
  // published from this draft already, say.
  router.delete('/api/admin/drafts/:id', guarded('event.edit', async (c) => {
    const r = await draftInScope(c, c.params.id);
    if (r.response) return r.response;
    await c.env.DB.prepare('DELETE FROM drafts WHERE id = ?').bind(r.draft.id).run();
    await releaseUnused(c.env, [r.draft.poster_path, ...r.draft.images]);
    return json({ ok: true });
  }));

  router.post('/api/admin/drafts/:id/events', guarded('event.edit', async (c) => {
    const r = await draftInScope(c, c.params.id);
    if (r.response) return r.response;
    const v = validateCard(await readJson(c.request));
    if (!v.ok) return json({ error: v.error, field: v.field }, 400);
    const last = r.draft.cards.reduce((m, x) => Math.max(m, x.position), -1);
    return json(await insertCard(c.env.DB, r.draft.id, last + 1, v.patch), 201);
  }));

  // What a sign said, as the person has corrected it: the weekly services the
  // editor offers to add to the timetable (public/shared/signs.js). The whole
  // list, because it is a handful of rows and the editor holds all of them.
  // Nothing here touches the timetable — adding one is POST /api/admin/schedules,
  // the route a person adding it by hand uses.
  router.put('/api/admin/drafts/:id/services', guarded('event.edit', async (c) => {
    const r = await draftInScope(c, c.params.id);
    if (r.response) return r.response;
    const b = await readJson(c.request);
    const v = signs.validateServices(b.services);
    if (!v.ok) return json({ error: v.error, index: v.index }, 400);
    await c.env.DB.prepare(
      `UPDATE drafts SET read_services = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`
    ).bind(v.services.length ? JSON.stringify(v.services) : null, r.draft.id).run();
    return json(await getDraft(c.env.DB, r.draft.id));
  }));

  // Take the poster off the draft. The cards stay — they are the person's now.
  router.delete('/api/admin/drafts/:id/poster', guarded('event.edit', async (c) => {
    const r = await draftInScope(c, c.params.id);
    if (r.response) return r.response;
    await c.env.DB.prepare(
      `UPDATE drafts SET poster_path = NULL, images = NULL, read_status = NULL, read_kind = NULL, read_notes = NULL,
         read_parish = NULL, read_language = NULL, read_services = NULL, read_details = NULL,
         updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`
    ).bind(r.draft.id).run();
    await releaseUnused(c.env, [r.draft.poster_path, ...r.draft.images]);
    return json(await getDraft(c.env.DB, r.draft.id));
  }));

  // A PDF's pages, made pictures by the editor (public/shared/event-editor.js
  // pdfPages), take the PDF's place as the draft's poster: a gallery, a
  // picture a page (Kevin, 27 Nov 2026: "it should convert into images and
  // let users swipe like a gallery"). The PDF was read whole, so the read
  // stands, and the PDF goes once nothing shows it. One picture, raw, as
  // before; several, a form of them (readGallery). `?from=` is the poster the
  // editor made them from; a draft that has moved on since — done already in
  // another tab, or given another poster — is 409, and these are thrown away.
  router.put('/api/admin/drafts/:id/poster', guarded('event.edit', async (c) => {
    const { env, request } = c;
    if (!env.ASSETS_BUCKET) return json({ error: 'Asset storage not configured' }, 503);
    const r = await draftInScope(c, c.params.id);
    if (r.response) return r.response;
    const draft = r.draft;
    const from = c.query.get('from') || '';
    if (!isPdfPoster(draft.poster_path) || from !== draft.poster_path) {
      return json({ error: 'This draft’s pictures were made already.', draft }, 409);
    }
    let pictures;
    if (isGalleryUpload(request)) {
      const g = await readGallery(request);
      if (g.error) return json({ error: g.error }, g.status);
      pictures = g.pictures;
    } else {
      const mediaType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const ext = POSTER_TYPES[mediaType];
      if (!ext) return json({ error: 'A poster has to be a JPEG, PNG, WebP or GIF image.' }, 415);
      const bytes = await request.arrayBuffer();
      if (!bytes.byteLength) return json({ error: 'No image received' }, 400);
      if (bytes.byteLength > 5 * 1024 * 1024) return json({ error: 'That image is over 5 MB.' }, 413);
      pictures = [{ bytes, mediaType, ext }];
    }
    const value = await storePictures(env, pictures, (n, ext) => draftPosterKey(draft.parish_id, ext));
    const done = await env.DB.prepare(
      `UPDATE drafts SET poster_path = ?, images = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
       WHERE id = ? AND poster_path = ? AND lower(poster_path) LIKE '%.pdf'`
    ).bind(value, draft.id, from).run();
    if (!(done.meta && done.meta.changes)) {
      await env.ASSETS_BUCKET.delete(posterKeysOf(value));
      return json({ error: 'This draft’s pictures were made already.', draft: await getDraft(env.DB, draft.id) }, 409);
    }
    await releaseUnused(env, [from, ...draft.images]);
    return json(await getDraft(env.DB, draft.id));
  }));

  // Store a poster on a draft and read it, streaming what is read.
  //
  // The body is the image (raw, like the poster upload above), already shrunk
  // to 2048px by the editor. `?reread=1` with no body reads the poster the
  // draft already has — a read that failed, or one the Worker never finished;
  // `?more=1` reads on from where its read stopped part-way (`read_cut`), and
  // adds the rest after its cards.
  //
  // The answer is text/event-stream from the first byte: `poster`, then
  // `kind`, `field` and `item` as Claude writes them, then `result` with the
  // draft as merged — or `error` and then `result`. The read runs under
  // waitUntil, so closing the dialog does not lose it: the cards are there
  // when the draft is continued. lib/poster-read.mjs has the model side.
  router.post('/api/admin/drafts/:id/poster', guarded('event.edit', async (c) => {
    const { env, request, ctx } = c;
    if (!env.ASSETS_BUCKET) return json({ error: 'Asset storage not configured' }, 503);
    const r = await draftInScope(c, c.params.id);
    if (r.response) return r.response;
    const draft = r.draft;

    let bytes = null, mediaType = null, images = null;
    // `more`: read on from where the last read stopped part-way (its
    // `read_cut`), the rest added after the cards it made.
    const more = c.query.get('more') === '1';
    const after = more ? draft.read_cut : null;
    if (more && !(after && after.after)) {
      return json({ error: 'This poster’s read did not stop part-way: there is nothing more to read.' }, 400);
    }
    if (more || c.query.get('reread') === '1') {
      // Every picture of a gallery, read together as one announcement, as
      // they came — and a draft from before galleries, its pictures waiting
      // in `images`, the same way. As many as one read holds (READ_BYTES).
      const got = await draftPictures(env, draft);
      // Words alone, from WhatsApp, are read again without an image.
      const wordsOnly = !draft.poster_path && draft.source === 'whatsapp' && !!draft.message_text;
      if (!got.length && !wordsOnly) return json({ error: 'This draft has no poster to read.' }, 400);
      if (got.length) ({ bytes, mediaType } = got[0]);
      if (got.length > 1) images = got;
    } else if (isGalleryUpload(request)) {
      // Several pictures chosen at once: a gallery, read as one announcement.
      const g = await readGallery(request);
      if (g.error) return json({ error: g.error }, g.status);
      const previous = [draft.poster_path, ...draft.images].filter(Boolean);
      draft.poster_path = await storePictures(env, g.pictures, (n, ext) => draftPosterKey(draft.parish_id, ext));
      await env.DB.prepare(
        `UPDATE drafts SET poster_path = ?, images = NULL, read_status = NULL, read_kind = NULL, read_notes = NULL,
           read_parish = NULL, read_language = NULL, read_services = NULL, read_details = NULL,
           updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`
      ).bind(draft.poster_path, draft.id).run();
      if (previous.length) await releaseUnused(env, previous, { keep: draft.poster_path });
      ({ bytes, mediaType } = g.pictures[0]);
      if (g.pictures.length > 1) images = g.pictures.map(p => ({ bytes: p.bytes, mediaType: p.mediaType }));
    } else {
      mediaType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      // A PDF is read as itself, every page; the editor makes its picture.
      const pdf = mediaType === PDF_TYPE;
      const ext = pdf ? 'pdf' : POSTER_TYPES[mediaType];
      if (!ext) return json({ error: 'A poster has to be a JPEG, PNG, WebP or GIF image, or a PDF.' }, 415);
      bytes = await request.arrayBuffer();
      if (!bytes.byteLength) return json({ error: pdf ? 'No PDF received' : 'No image received' }, 400);
      // The reader's own limit. The editor sends 2048px, which is far under it.
      if (!pdf && bytes.byteLength > 5 * 1024 * 1024) {
        return json({ error: 'That image is over 5 MB, the most the reader takes.' }, 413);
      }
      if (pdf && bytes.byteLength > MAX_PDF_BYTES) {
        return json({ error: `That PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, the most the reader takes.` }, 413);
      }
      const key = draftPosterKey(draft.parish_id, ext);
      await env.ASSETS_BUCKET.put(key, bytes, {
        httpMetadata: { contentType: mediaType, cacheControl: 'public, max-age=86400' },
      });
      const previous = [draft.poster_path, ...draft.images].filter(Boolean);
      draft.poster_path = `/${key}`;
      await env.DB.prepare(
        `UPDATE drafts SET poster_path = ?, images = NULL, read_status = NULL, read_kind = NULL, read_notes = NULL,
           read_parish = NULL, read_language = NULL, read_services = NULL, read_details = NULL,
           updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`
      ).bind(draft.poster_path, draft.id).run();
      // A replaced poster (and any pictures waiting to join it) goes once nothing shows it.
      if (previous.length) await releaseUnused(env, previous);
    }

    const apiKey = await readSecret(env.ANTHROPIC_API_KEY);
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    let open = true;
    // The editor gone (closed, or its connection lost), the runtime gives
    // the read half a minute more: it stops before then and keeps what it
    // has (poster-read.mjs `stop`), rather than be cut off with nothing —
    // and the rest goes to the queue, which has the time to read it
    // (lib/read-queue.mjs): Cabramatta's timetable takes a minute.
    const stopper = new AbortController();
    let leaving = null;
    const gone = () => { if (!leaving) leaving = setTimeout(() => stopper.abort(), goneMs); };
    // Never awaited: the writes queue in order, and a reader that has gone
    // away (the dialog closed) must not stop the read from being saved.
    const put = (text) => {
      if (open) writer.write(encoder.encode(text)).catch(() => { open = false; gone(); });
    };
    const write = (event, payload) => put(sseFrame(event, payload));
    // The reader thinks before it writes — about 40 seconds over a long
    // programme — and a write is how a gone editor is noticed: a comment
    // every few seconds (the parser skips it, public/shared/sse.js) notices
    // it in time to stop and hand the read over inside the half-minute.
    const pinging = setInterval(() => put(': reading\n\n'), pingMs);
    // Reading on, the read's events are the cards after the ones there are.
    const offset = after ? draft.cards.length : 0;
    const send = (event, payload) => write(event,
      offset && (event === 'field' || event === 'item') ? { ...payload, index: payload.index + offset } : payload);
    const finish = () => {
      clearTimeout(leaving);
      clearInterval(pinging);
      if (open) { open = false; writer.close().catch(() => {}); }
    };

    const pump = (async () => {
      send('poster', { poster_path: draft.poster_path });
      if (!apiKey) {
        send('result', { configured: false, draft: await getDraft(env.DB, draft.id),
          error: 'Reading posters is not set up on this site — fill in the details by hand.' });
        return finish();
      }
      // A poster forwarded on WhatsApp is read again with what came with it.
      const whatsapp = draft.source === 'whatsapp';
      const read = await readIntoDraft(env, draft, {
        apiKey, bytes, mediaType, images, send, whatsapp, note: whatsapp ? draft.message_text || '' : '',
        after, stop: stopper.signal,
      });
      // Stopped because nobody was there: unless it was all read, the rest
      // is read in the background, on from where it stopped or whole again.
      if (stopper.signal.aborted && canQueue(env) && (!read.ok || (read.draft && read.draft.read_cut))) {
        await handOffDraftRead(env, draft.id);
        return finish();
      }
      if (!read.ok) {
        send('error', { error: read.error, retry: read.retry });
        send('result', { draft: await getDraft(env.DB, draft.id) });
        return finish();
      }
      // Null when the draft was discarded while it was being read.
      send('result', { draft: read.draft });
      finish();
    })().catch(async (e) => {
      console.error(`[poster-read] ${e && (e.stack || e.message)}`);
      await setReadStatus(env.DB, draft.id, 'failed').catch(() => {});
      send('error', { error: 'Something went wrong reading the poster — try again.', retry: true });
      finish();
    });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(pump);

    return new Response(readable, {
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
    });
  }));

  // Autosave. What a person sets is theirs: its "from poster" mark goes, and a
  // new date drops the weekday the poster printed beside the old one.
  router.patch('/api/admin/draft-events/:id', guarded('event.edit', async (c) => {
    const r = await cardInScope(c, c.params.id);
    if (r.response) return r.response;
    const v = validateCard(await readJson(c.request));
    if (!v.ok) return json({ error: v.error, field: v.field }, 400);
    return json(await updateCard(c.env.DB, r.card, v.patch));
  }));

  router.delete('/api/admin/draft-events/:id', guarded('event.edit', async (c) => {
    const r = await cardInScope(c, c.params.id);
    if (r.response) return r.response;
    await c.env.DB.prepare('DELETE FROM draft_events WHERE id = ?').bind(r.card.id).run();
    await touchDraft(c.env.DB, r.card.draft_id);
    return json({ ok: true });
  }));

  // Publish one card: the draft becomes an event.
  //
  // ONE CARD PER REQUEST. Workers Free allows fifty subrequests a request, D1
  // queries among them, and a combine costs several per target — a poster of
  // eight events published in one call could run out halfway through. So the
  // editor publishes the cards in order, one call each, and a card the Worker
  // refuses stays a draft with the refusal on it while the rest go ahead.
  //
  // The card's local date and times become instants here, with the parish's
  // zone; then it is written exactly as POST /api/admin/events writes one,
  // combine and ask included, with the draft's poster on it.
  router.post('/api/admin/draft-events/:id/publish', guarded('event.edit', async (c) => {
    const { env } = c;
    const r = await cardInScope(c, c.params.id);
    if (r.response) return r.response;
    // A draft's PDF is never an event's poster. The editor makes its picture
    // when the draft is opened, and waits for it before publishing; only if
    // that could not be done does the event go up without one. The PDF goes
    // with the draft (spendCard).
    const card = isPdfPoster(r.card.poster_path)
      ? { ...r.card, poster_path: null, draft_poster_path: r.card.poster_path } : r.card;

    const parish = await env.DB.prepare('SELECT timezone FROM parishes WHERE id = ?').bind(card.parish_id).first();
    const zone = (parish && parish.timezone) || DEFAULT_TIMEZONE;
    const problems = blockers(checkDraftEvent(card, { today: localDateOf(zone, Date.now()) }));
    if (problems.length) {
      return json({ error: problems.map(p => p.text).join(' '), checks: problems }, 400);
    }

    // A date of a service the read proposed: the editor adds the service and
    // links the card to it first. Never written half-linked, as a one-off.
    if (isNewOccurrence(card.occurrence)) {
      return json({ error: 'This is a date of a service that is not on the timetable yet. Add it to the timetable first, or make this a separate event.', unlinked: true }, 409);
    }
    if (isBreak(card)) return publishBreak(c, card, zone);
    if (card.occurrence) return publishOccurrence(c, card, zone);

    const b = await readJson(c.request);
    // `propose` is the flag and the reason, as on POST /api/admin/events; the
    // card keeps the reason it was given, so a bare `true` uses that.
    const propose = b.propose ? (typeof b.propose === 'string' ? b.propose : (card.ask_reason || true)) : null;
    if (onFileHere(card)) return publishOnFile(c, card, zone);
    if (card.host_parish_id && card.host_event_id) return publishJoin(c, card, propose);

    // Another parish's event, not on file there yet: it goes up THERE, with
    // this parish taking part — so it is made by somebody who may add events
    // at that parish, at that parish's wall clock.
    let host = null;
    if (card.host_parish_id && card.host_parish_id !== card.parish_id) {
      host = await env.DB.prepare('SELECT id, name, timezone FROM parishes WHERE id = ?').bind(card.host_parish_id).first();
      if (!host || host.id === '_unassigned') {
        return json({ error: 'The parish this was read as being at is not on file — make it your own event instead.' }, 400);
      }
      if (!mayTouchParish(c.who, host.id)) {
        return json({ error: `${host.name} is not one of your parishes, so this cannot be added there. Make it your own event, held at ${host.name}, or ask somebody who edits ${host.name} to add it.`, role: c.who.role }, 403);
      }
    }
    const span = localSpanToUtc(host ? (host.timezone || DEFAULT_TIMEZONE) : zone,
      card.date, card.start_time, card.end_time, card.end_date);
    const body = { ...publishBody(card, host ? host.id : card.parish_id), ...span };
    if (host) {
      body.additive_parish_ids = [...new Set([card.parish_id, ...body.additive_parish_ids])].filter(id => id !== host.id);
    }
    if (propose) body.propose = propose;

    const made = await createOneOff(c, body, { posterPath: card.poster_path });
    if (made.response) return made.response;

    const remaining = await spendCard(env, card);
    return json({
      event: await eventWithEscalation(env.DB, made.id),
      proposal_id: made.proposalId,
      remaining,
    }, 201);
  }));

  /**
   * A card published: it goes, and the last one takes its draft with it. The
   * poster goes too once nothing names it — which happens only when every card
   * joined an event already on file (publishJoin) and so published nothing
   * that carries it.
   */
  async function spendCard(env, card) {
    await env.DB.prepare('DELETE FROM draft_events WHERE id = ?').bind(card.id).run();
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM draft_events WHERE draft_id = ?')
      .bind(card.draft_id).first();
    if (left.n) {
      await touchDraft(env.DB, card.draft_id);
      return left.n;
    }
    await env.DB.prepare('DELETE FROM drafts WHERE id = ?').bind(card.draft_id).run();
    await releaseUnused(env, [card.draft_poster_path || card.poster_path]);
    return 0;
  }

  /**
   * Publish a card that IS another parish's event already on file
   * (`host_event_id`, matched when the poster was read — drafts.mjs
   * placeHosts — or when a person said whose it is): add this parish to it as
   * taking part, with what it replaces here. Nothing new is made, and the
   * event itself stays as its own parish has it — title, time, poster.
   *
   * ADDS ONLY. writeCombine sets a whole target state and removes what it is
   * not told, so the state on file is read first and this card's targets are
   * added to it: joining Burwood's feast must not take off the parishes
   * Burwood itself listed. Scoped on what is added, as a combine is — this
   * parish is the person's own (cardInScope), and so are its services; another
   * parish ticked as well is an ask, with `propose`, as on any combine. Not on
   * the event's own parish, unlike "Include other parishes…" on its pencil:
   * that route can strip what it does not name, and this cannot.
   */
  async function publishJoin(c, card, propose) {
    const { env } = c;
    const db = env.DB;
    const event = await db.prepare('SELECT * FROM events WHERE id = ?').bind(card.host_event_id).first();
    if (!event || event.parish_id !== card.host_parish_id
        || ['replaced', 'rejected', 'cancelled', 'hidden'].includes(event.status)) {
      return json({ error: 'That event is not on file there any more.', gone: true }, 400);
    }
    const [curP, curR, curC] = await Promise.all([
      db.prepare('SELECT parish_id FROM event_parishes WHERE event_id = ?').bind(event.id).all(),
      db.prepare('SELECT replaced_event_id FROM event_replaces WHERE replacing_event_id = ?').bind(event.id).all(),
      db.prepare("SELECT schedule_id, occurrence_date FROM schedule_overrides WHERE combined_into_event_id = ? AND kind = 'combined'").bind(event.id).all(),
    ]);
    const cur = {
      parishes: new Set((curP.results || []).map(r => r.parish_id)),
      ints: new Set((curR.results || []).map(r => Number(r.replaced_event_id))),
      synths: new Set((curC.results || []).map(r => `${r.schedule_id}:${r.occurrence_date}`)),
    };
    const asked = publishBody(card, event.parish_id);
    const split = await scopeSplit(c, event, {
      additive_parish_ids: [card.parish_id, ...asked.additive_parish_ids].filter(pid => !cur.parishes.has(pid)),
      replaced_event_ids: asked.replaced_event_ids.filter(rid => !cur.ints.has(Number(rid)) && !cur.synths.has(rid)),
    });
    const asking = split.outside.length > 0;
    if (asking && !propose) return combineRefusal(c, event, split);
    const take = asking ? split.mine : split.wanted;
    const union = (a, b) => new Set([...a, ...b]);
    await writeCombine(db, event, {
      parishes: union(cur.parishes, take.parishes),
      ints: union(cur.ints, take.ints),
      synths: union(cur.synths, take.synths),
      approve: false,
    });
    // The ask carries the whole desired state, as applyEscalation's does:
    // approving replays it through writeCombine, which removes what it is not told.
    const proposalId = asking ? await insertProposal(env, {
      capability: 'event.combine',
      subject: String(event.id),
      payload: {
        additive_parish_ids: [...union(cur.parishes, split.wanted.parishes)],
        replaced_event_ids: [...union(cur.ints, split.wanted.ints), ...union(cur.synths, split.wanted.synths)].map(String),
      },
      reason: typeof propose === 'string' ? propose : '',
    }, await editor(c)) : null;

    const remaining = await spendCard(env, card);
    return json({ event: await eventWithEscalation(db, event.id), joined: true, proposal_id: proposalId, remaining }, 201);
  }

  /**
   * Publish a card that IS one of this parish's own one-offs already on file
   * (matchOnFile): fill it in, rather than make a second. The poster goes on
   * it, and the subtitle, description, end and languages the card has — each
   * only where the event has none, since a poster read only ever fills empty
   * fields. Its title, time, kind and place stay as they are on file; a
   * poster that disagrees says so on the card, and the person changes the
   * event if the poster is right.
   *
   * The poster is the one exception, and only by a person's pick: the card
   * shows the two side by side, and `replace_poster_of` naming this event
   * puts the draft's on in place of its own (Kevin, 1 Dec 2026). The old
   * one goes once nothing shows it, as a date's replaced poster does.
   */
  async function publishOnFile(c, card, zone) {
    const { env } = c;
    const db = env.DB;
    const event = await db.prepare('SELECT * FROM events WHERE id = ?').bind(card.host_event_id).first();
    if (!event || event.parish_id !== card.parish_id
        || ['replaced', 'rejected', 'cancelled', 'hidden'].includes(event.status)) {
      return json({ error: 'That event is not on file here any more.', gone: true }, 400);
    }
    const blank = (v) => v == null || String(v).trim() === '' || v === '[]';
    // Called off on the poster ("postponed"), and confirmed by a person (the
    // checks refuse one that is not): the tombstone, as Cancel on the
    // event's own card writes it. It stays on the page, struck through, with
    // everything it says; the card's words (the reason, or the forward that
    // called it off) are its cancellation message, shown in place of the
    // description (migration 044), and a poster goes on only where it has none.
    if (Number(card.cancelled) === CANCEL_CONFIRMED) {
      const sets = ["status = 'cancelled'"], vals = [];
      const note = cleanCancelNote(card.description);
      if (note) { sets.push('cancel_note = ?'); vals.push(note); }
      if (blank(event.poster_path) && card.poster_path) { sets.push('poster_path = ?'); vals.push(card.poster_path); }
      await db.prepare(`UPDATE events SET ${sets.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
        .bind(...vals, event.id).run();
      const remaining = await spendCard(env, card);
      return json({ event: await eventWithEscalation(db, event.id), on_file: true, cancelled: true, remaining }, 201);
    }
    const fill = {};
    const picked = Number(card.replace_poster_of) === Number(event.id);
    if (card.poster_path && (blank(event.poster_path) || picked) && card.poster_path !== event.poster_path) {
      fill.poster_path = card.poster_path;
    }
    const feast = oneOffFeast(card);
    if (blank(event.feast) && feast) fill.feast = feast;
    if (blank(event.description) && !blank(card.description)) fill.description = String(card.description).trim();
    if (blank(event.end_utc) && card.end_time) {
      fill.end_utc = localSpanToUtc(zone, card.date, card.start_time, card.end_time, card.end_date).end_utc;
    }
    if (blank(event.languages) && !blank(card.languages)) fill.languages = card.languages;
    const cols = Object.keys(fill);
    if (cols.length) {
      await db.prepare(
        `UPDATE events SET ${cols.map(k => `${k} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`
      ).bind(...Object.values(fill), event.id).run();
    }
    // The poster it had, if this one replaced it, goes once nothing shows it.
    if (fill.poster_path && !blank(event.poster_path)) await releaseUnused(env, [event.poster_path]);
    const remaining = await spendCard(env, card);
    return json({ event: await eventWithEscalation(db, event.id), on_file: true, filled: cols, remaining }, 201);
  }

  /**
   * Publish a card that is a regular service on its own date: write it onto
   * that occurrence, as an admin's edit of one Sunday is written
   * (applyAdminEdit), with the draft's poster on it.
   *
   * A programme's Sunday was matched to its occurrence when it was read
   * (matchOccurrences); the card can have changed since, so it is checked
   * again: the rule is still this parish's, and the date is still the
   * occurrence's. An occurrence keeps what it already is — a cancelled
   * Sunday that a programme gives a saint stays cancelled — and a field the
   * card leaves empty leaves the occurrence's own alone (occurrenceBody).
   */
  async function publishOccurrence(c, card, zone) {
    const { env } = c;
    const inst = parseInstanceId(card.occurrence);
    if (!inst || inst.date !== card.date) {
      return json({ error: 'The date has changed from the service this was matched to — check it, or make it an event of its own.' }, 400);
    }
    const rule = await env.DB.prepare('SELECT parish_id FROM schedules WHERE id = ?').bind(inst.scheduleId).first();
    if (!rule || rule.parish_id !== card.parish_id) {
      return json({ error: 'That service is not on this parish’s timetable any more — make it an event of its own.' }, 400);
    }
    const before = await env.DB.prepare(
      'SELECT kind, patch_poster_path FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?'
    ).bind(inst.scheduleId, inst.date).first();
    const span = localSpanToUtc(zone, card.date, card.start_time, card.end_time);
    let body;
    if (Number(card.cancelled) === CANCEL_CONFIRMED) {
      // "No Liturgy on the 25th", confirmed by a person (the checks above
      // refuse one that is not): the tombstone on that occurrence, as Cancel
      // on its own card writes it. The service is still what it is, so
      // nothing of the card is written but the reason, if the poster gave
      // one, as the date's cancellation message (shown in place of the
      // description, migration 044), and the poster itself — never a time,
      // a name or the service's own words. Not onto a date
      // already combined into another event: that says where everybody went,
      // and a cancellation would take it down.
      if (before && before.kind === 'combined') {
        return json({ error: 'That date is already combined into another event, which says where it is held instead. Discard this, or undo the combine first.' }, 409);
      }
      body = { status: 'cancelled' };
      if (card.description && String(card.description).trim()) body.cancel_note = card.description;
      if (card.poster_path) body.poster_path = card.poster_path;
    } else {
      body = { ...occurrenceBody(card, card.poster_path), start_utc: span.start_utc };
      const v = await readVenue(env.DB, body, { hostParishId: card.parish_id });
      if (v.error) return json({ error: v.error }, 400);
      if (v.present) Object.assign(body, v.venue);
      if (card.end_time) body.end_utc = span.end_utc;
    }
    const r = await applyAdminEdit(env.DB, inst.scheduleId, inst.date, body);
    if (r.error) return json({ error: r.error }, r.code || 400);
    // The poster it had, if this one replaced it, goes once nothing shows it.
    const previous = before && before.patch_poster_path;
    if (previous && previous !== card.poster_path) await releaseUnused(env, [previous]);

    const remaining = await spendCard(env, card);
    return json({ event: r.instance, occurrence: true, cancelled: body.status === 'cancelled', remaining }, 201);
  }

  /**
   * Publish a break read off a notice — "a hiatus from the 7th of December,
   * back February 2027" (Sts Peter & Paul, Doonside's compline, forwarded on
   * WhatsApp, 3 Dec 2026) — confirmed by a person (the checks refuse one that
   * is not): the service off from the card's date to its last day, as Break…
   * on one of its dates sets it (POST /api/admin/breaks), and with the same
   * capability. On every rule of the service's line on the timetable: a
   * nightly compline is a rule a night, and a break on one night alone would
   * split its line in two (drafts.mjs lineOf). The card's description is the
   * note each date shows in the service's place; nothing else of it is
   * written, since a break changes no time and carries no poster. A rule
   * already on a break over the whole stretch (its own, or the parish's) is
   * left as it is, so publishing the same notice twice adds nothing.
   */
  async function publishBreak(c, card, zone) {
    const { env } = c;
    const db = env.DB;
    if (!can(c.who.role, 'override.edit')) {
      return json({ error: denial(c.who.role, 'override.edit'), role: c.who.role }, 403);
    }
    const inst = parseInstanceId(card.occurrence);
    const rule = inst && await db.prepare('SELECT * FROM schedules WHERE id = ?').bind(inst.scheduleId).first();
    if (!rule || rule.parish_id !== card.parish_id || !rule.active) {
      return json({ error: 'That service is not on this parish’s timetable any more, so there is nothing to put on a break. Discard this.' }, 400);
    }
    const scoped = outOfScope(c, rule.parish_id);
    if (scoped) return scoped;
    const from = card.date, to = card.end_date;
    const note = String(card.description || '').trim().slice(0, 300);
    const rules = (await db.prepare('SELECT * FROM schedules WHERE parish_id = ? AND active = 1')
      .bind(rule.parish_id).all()).results || [];
    const line = lineOf(rule, rules, localDateOf(zone, Date.now()));
    const covering = (await db.prepare(
      'SELECT schedule_id FROM schedule_breaks WHERE parish_id = ? AND from_date <= ? AND to_date >= ?'
    ).bind(rule.parish_id, from, to).all()).results || [];
    const covered = new Set(covering.map(b => (b.schedule_id == null ? '*' : String(b.schedule_id))));
    const adding = covered.has('*') ? [] : line.filter(r => !covered.has(String(r.id)));
    const by = await editor(c);
    if (adding.length) {
      await db.batch(adding.map(r => db.prepare(
        `INSERT INTO schedule_breaks (parish_id, schedule_id, from_date, to_date, note, updated_by)
         VALUES (?,?,?,?,?,?)`
      ).bind(r.parish_id, r.id, from, to, note, by)));
    }
    const remaining = await spendCard(env, card);
    return json({
      on_break: { schedule_ids: line.map(r => r.id), from_date: from, to_date: to, note, added: adding.length },
      remaining,
    }, 201);
  }

  // ── combine ──

  router.get('/api/admin/events/:id/escalation', guarded(async ({ env, params }) => {
    // A date of a service (migration 041): its parishes, and the other
    // services' dates held at it, in the same shape.
    const inst = parseInstanceId(params.id);
    if (inst) {
      const replaced = [];
      const combined = await env.DB.prepare(
        `SELECT schedule_id, occurrence_date FROM schedule_overrides
         WHERE combined_into_schedule_id = ? AND combined_into_date = ? AND kind = 'combined'`
      ).bind(inst.scheduleId, inst.date).all().catch(() => ({ results: [] }));
      for (const r of combined.results || []) {
        const one = await expandOne(env.DB, r.schedule_id, r.occurrence_date);
        if (one) replaced.push({
          id: one.id, title: one.title, parish_id: one.parish_id,
          parish_name: one.parish_name, start_utc: one.start_utc, end_utc: one.end_utc,
        });
      }
      return json({ additive_parish_ids: await takingPartIn(env.DB, params.id), replaced_events: replaced });
    }
    const additive = await env.DB.prepare('SELECT parish_id FROM event_parishes WHERE event_id = ?')
      .bind(params.id).all();
    // Stored one-off bases (event_replaces)…
    const replaced = (await env.DB.prepare(
      `SELECT e.id, e.title, e.parish_id, p.name AS parish_name, e.start_utc, e.end_utc
       FROM event_replaces er JOIN events e ON e.id = er.replaced_event_id
       JOIN parishes p ON p.id = e.parish_id WHERE er.replacing_event_id = ?`
    ).bind(params.id).all()).results || [];
    // …plus schedule instances combined into this event (the v26 override path).
    const combined = await env.DB.prepare(
      "SELECT schedule_id, occurrence_date FROM schedule_overrides WHERE combined_into_event_id = ? AND kind = 'combined'"
    ).bind(params.id).all();
    for (const r of combined.results || []) {
      const inst = await expandOne(env.DB, r.schedule_id, r.occurrence_date);
      if (inst) replaced.push({
        id: inst.id, title: inst.title, parish_id: inst.parish_id,
        parish_name: inst.parish_name, start_utc: inst.start_utc, end_utc: inst.end_utc,
      });
    }
    return json({
      additive_parish_ids: (additive.results || []).map(r => r.parish_id),
      replaced_events: replaced,
    });
  }));

  // Set the desired combine state. Idempotent: the body is the target state,
  // and anything not named is removed.
  router.post('/api/admin/events/:id/escalate', guarded('event.edit', async (c) => {
    const db = c.env.DB;
    // An event, or a date of a service (migration 041), by the shape of its id.
    const event = await combineHost(db, c.params.id);
    if (!event) return json({ error: 'Event not found' }, 404);
    // The EVENT, before its targets. applyEscalation scopes what a combine
    // reaches; this scopes whose combine it is. Without it the body's own
    // semantics were the hole — "anything not named is removed", so an empty
    // body named nothing and stripped every parish and every absorbed service
    // off any event on the site, targets it never had to be allowed to touch
    // included. A refusal here and not an ask: somebody else's event is not
    // theirs to ask about, which is the same answer POST /proposals gives.
    const scoped = outOfScope(c, event.parish_id);
    if (scoped) return scoped;

    const body = await readJson(c.request);
    if (event.occurrence) {
      const refusal = await dateHostRefusal(db, event, body);
      if (refusal) return refusal;
    }
    const { refused, ask } = await applyEscalation(c, event, body);
    if (refused) return refused;
    const proposalId = ask ? await insertProposal(c.env, ask, await editor(c)) : null;

    return json({ ...await eventWithEscalation(db, event.id), proposal_id: proposalId });
  }));

  // ── what was done to your parish ──
  //
  // A combine reaches parishes that are not the event's own, and an owner may
  // do it without asking — waiting on a quorum of parish contacts, most of whom
  // do not exist, would mean a deanery liturgy never gets published. The parish
  // it happens TO should still hear about it from the panel rather than by
  // noticing their own Sunday struck through.
  //
  // So: told, not asked. And a veto after the fact rather than a gate before
  // it — fast to act on, impossible to deadlock.
  //
  // The notices are DERIVED from the rows that already exist. Nothing is
  // written when a combine happens; this reads `event_parishes` and the
  // 'combined' overrides back for the parishes this account holds. A stored
  // copy would be a second answer to a question the rows already answer, and it
  // would go stale the moment somebody withdrew.

  /** Which parishes this account is a contact for. Empty for most accounts. */
  const myParishes = (c) => (c.who.parishIds || []).filter(Boolean);

  /**
   * Everything another parish's event is doing at yours.
   *
   * Two shapes, because a combine is two mechanisms: `listed` is an
   * `event_parishes` row putting their event on your card, `absorbed` is a
   * 'combined' override turning one of your occurrences into a tombstone
   * pointing at it.
   */
  async function parishNotices(db, parishIds, identity) {
    if (!parishIds.length) return [];
    const marks = parishIds.map(() => '?').join(',');

    const listed = await db.prepare(
      `SELECT ep.parish_id, ep.event_id, e.title, e.start_utc, e.parish_id AS owner_parish,
              p.name AS owner_name, e.updated_at
       FROM event_parishes ep
       JOIN events e ON e.id = ep.event_id
       JOIN parishes p ON p.id = e.parish_id
       WHERE ep.parish_id IN (${marks})`
    ).bind(...parishIds).all().catch(() => ({ results: [] }));

    const absorbed = await db.prepare(
      `SELECT s.parish_id, o.combined_into_event_id AS event_id, o.occurrence_date,
              s.title AS mine_title, e.title, e.start_utc, e.parish_id AS owner_parish,
              p.name AS owner_name, o.updated_at
       FROM schedule_overrides o
       JOIN schedules s ON s.id = o.schedule_id
       JOIN events e ON e.id = o.combined_into_event_id
       JOIN parishes p ON p.id = e.parish_id
       WHERE o.kind = 'combined' AND s.parish_id IN (${marks})`
    ).bind(...parishIds).all().catch(() => ({ results: [] }));

    // The same two, where what does it is a date of another parish's service
    // (migration 041): listed by occurrence_parishes, absorbed by an override
    // naming that date.
    const listedDates = await db.prepare(
      `SELECT op.parish_id, op.schedule_id, op.occurrence_date, s.title, s.parish_id AS owner_parish,
              p.name AS owner_name
       FROM occurrence_parishes op
       JOIN schedules s ON s.id = op.schedule_id
       JOIN parishes p ON p.id = s.parish_id
       WHERE op.parish_id IN (${marks})`
    ).bind(...parishIds).all().catch(() => ({ results: [] }));
    const absorbedDates = await db.prepare(
      `SELECT s.parish_id, o.occurrence_date, s.title AS mine_title,
              o.combined_into_schedule_id AS host_schedule, o.combined_into_date AS host_date,
              h.title, h.parish_id AS owner_parish, p.name AS owner_name, o.updated_at
       FROM schedule_overrides o
       JOIN schedules s ON s.id = o.schedule_id
       JOIN schedules h ON h.id = o.combined_into_schedule_id
       JOIN parishes p ON p.id = h.parish_id
       WHERE o.kind = 'combined' AND s.parish_id IN (${marks})`
    ).bind(...parishIds).all().catch(() => ({ results: [] }));

    const seen = await db.prepare(
      `SELECT parish_id, event_id FROM parish_notices_seen WHERE seen_by = ? AND parish_id IN (${marks})`
    ).bind(identity || '', ...parishIds).all().catch(() => ({ results: [] }));
    const seenKeys = new Set((seen.results || []).map(r => `${r.parish_id}|${r.event_id}`));

    const rows = [];
    for (const r of (listed.results || [])) {
      rows.push({
        kind: 'listed', parish_id: r.parish_id, event_id: r.event_id,
        title: r.title, start_utc: r.start_utc,
        owner_parish: r.owner_parish, owner_name: r.owner_name,
        detail: `“${r.title}” at ${r.owner_name} is listed at your parish.`,
        seen: seenKeys.has(`${r.parish_id}|${r.event_id}`),
        updated_at: r.updated_at,
      });
    }
    for (const r of (absorbed.results || [])) {
      rows.push({
        kind: 'absorbed', parish_id: r.parish_id, event_id: r.event_id,
        title: r.title, start_utc: r.start_utc, occurrence_date: r.occurrence_date,
        owner_parish: r.owner_parish, owner_name: r.owner_name,
        detail: `Your “${r.mine_title}” on ${readableDate(r.occurrence_date)} is combined into ` +
                `“${r.title}” at ${r.owner_name}, so it renders as a tombstone pointing there.`,
        seen: seenKeys.has(`${r.parish_id}|${r.event_id}`),
        updated_at: r.updated_at,
      });
    }
    // A date's are never "new": parish_notices_seen keeps events' ids only, so
    // a date could not be marked read, and a dot that never clears means nothing.
    for (const r of (listedDates.results || [])) {
      rows.push({
        kind: 'listed', parish_id: r.parish_id, event_id: `${r.schedule_id}:${r.occurrence_date}`,
        title: r.title, occurrence_date: r.occurrence_date,
        owner_parish: r.owner_parish, owner_name: r.owner_name,
        detail: `“${r.title}” at ${r.owner_name} on ${readableDate(r.occurrence_date)} is listed at your parish.`,
        seen: true,
        updated_at: null,
      });
    }
    for (const r of (absorbedDates.results || [])) {
      rows.push({
        kind: 'absorbed', parish_id: r.parish_id, event_id: `${r.host_schedule}:${r.host_date}`,
        title: r.title, occurrence_date: r.occurrence_date,
        owner_parish: r.owner_parish, owner_name: r.owner_name,
        detail: `Your “${r.mine_title}” on ${readableDate(r.occurrence_date)} is combined into ` +
                `“${r.title}” at ${r.owner_name}, so it renders as a tombstone pointing there.`,
        seen: true,
        updated_at: r.updated_at,
      });
    }
    // Newest first: the thing somebody has not seen is the thing just done.
    return rows.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }
  // The identity is an ARGUMENT and never module state: a Worker isolate is
  // shared across requests, so a `let` up here would let one caller's identity
  // decide what another caller has already seen.
  router.get('/api/admin/parish-notices', guarded(async (c) =>
    json(await parishNotices(c.env.DB, myParishes(c), c.who.identity))));

  /** Mark one involvement read, so the dot can mean something. */
  router.post('/api/admin/parish-notices/seen', guarded(async (c) => {
    const b = await readJson(c.request);
    const scoped = outOfScope(c, b.parish_id);
    if (scoped) return scoped;
    if (!/^\d+$/.test(String(b.event_id))) return json({ error: 'event_id is required' }, 400);
    await c.env.DB.prepare(
      `INSERT INTO parish_notices_seen (parish_id, event_id, seen_by) VALUES (?,?,?)
       ON CONFLICT(parish_id, event_id, seen_by) DO NOTHING`
    ).bind(b.parish_id, Number(b.event_id), c.who.identity || '').run();
    return json({ ok: true });
  }));

  /**
   * Take my parish out of somebody else's event.
   *
   * The veto. Both halves at once, because "take my parish out of this" is one
   * thing to a person and two rows to the database: the `event_parishes` row
   * that lists it, and any 'combined' override of THEIR OWN rules pointing at
   * it. The event itself is untouched — this is not a delete, and it reaches
   * nothing at the parish that owns it.
   */
  router.post('/api/admin/parishes/:id/withdraw', guarded('event.edit', async (c) => {
    const { env, params } = c;
    const scoped = outOfScope(c, params.id);
    if (scoped) return scoped;
    const b = await readJson(c.request);
    // A date of another parish's service (migration 041): the same veto, on
    // occurrence_parishes and the overrides naming that date.
    const date = parseInstanceId(String(b.event_id || ''));
    if (date) {
      const host = await env.DB.prepare('SELECT parish_id FROM schedules WHERE id = ?').bind(date.scheduleId).first();
      if (!host) return json({ error: 'Service not found' }, 404);
      if (host.parish_id === params.id) {
        return json({ error: 'That service belongs to this parish. Change its date instead of withdrawing it.' }, 400);
      }
      await env.DB.prepare('DELETE FROM occurrence_parishes WHERE schedule_id = ? AND occurrence_date = ? AND parish_id = ?')
        .bind(date.scheduleId, date.date, params.id).run();
      const held = await env.DB.prepare(
        `SELECT o.schedule_id, o.occurrence_date FROM schedule_overrides o
         JOIN schedules s ON s.id = o.schedule_id
         WHERE o.kind = 'combined' AND o.combined_into_schedule_id = ? AND o.combined_into_date = ? AND s.parish_id = ?`
      ).bind(date.scheduleId, date.date, params.id).all().catch(() => ({ results: [] }));
      for (const r of (held.results || [])) await clearCombined(env.DB, r.schedule_id, r.occurrence_date);
      return json({ ok: true, parish_id: params.id, event_id: `${date.scheduleId}:${date.date}`, restored: (held.results || []).length });
    }
    if (!/^\d+$/.test(String(b.event_id))) return json({ error: 'event_id is required' }, 400);
    const eventId = Number(b.event_id);

    const event = await env.DB.prepare('SELECT id, parish_id FROM events WHERE id = ?')
      .bind(eventId).first();
    if (!event) return json({ error: 'Event not found' }, 404);
    if (event.parish_id === params.id) {
      // Withdrawing the event's OWN parish would leave it belonging nowhere.
      // Deleting it is a different act with a different button.
      return json({ error: 'That event belongs to this parish. Delete it instead of withdrawing it.' }, 400);
    }

    await env.DB.prepare('DELETE FROM event_parishes WHERE event_id = ? AND parish_id = ?')
      .bind(eventId, params.id).run();

    // Their own absorbed occurrences come back, one at a time through the
    // override helper so a restored instance is a deleted row rather than a
    // lingering 'combined' with nothing to combine into.
    const mine = await env.DB.prepare(
      `SELECT o.schedule_id, o.occurrence_date FROM schedule_overrides o
       JOIN schedules s ON s.id = o.schedule_id
       WHERE o.kind = 'combined' AND o.combined_into_event_id = ? AND s.parish_id = ?`
    ).bind(eventId, params.id).all().catch(() => ({ results: [] }));
    for (const r of (mine.results || [])) {
      await clearCombined(env.DB, r.schedule_id, r.occurrence_date);
    }

    return json({ ok: true, parish_id: params.id, event_id: eventId, restored: (mine.results || []).length });
  }));

  // ── a parish's own links ──
  //
  // The four payment kinds are columns on `parishes` and stay there; these are
  // the ones it does not have a column for. Both editors show them in one
  // place, because "where do I change the raffle link" should have one answer.

  // Every parish's links in one response, so the admin list can show a count
  // per parish without a request each.
  router.get('/api/admin/parish-links', guarded(async ({ env }) => {
    const r = await env.DB.prepare(
      'SELECT parish_id, slug, label, url, sort_order FROM parish_links ORDER BY parish_id, sort_order, slug'
    ).all().catch(() => ({ results: [] }));
    return json(r.results || []);
  }));

  router.get('/api/admin/parishes/:id/links', guarded(async ({ env, params }) => {
    const r = await env.DB.prepare(
      'SELECT slug, label, url, sort_order FROM parish_links WHERE parish_id = ? ORDER BY sort_order, slug'
    ).bind(params.id).all().catch(() => ({ results: [] }));
    return json(r.results || []);
  }));

  // PUT the whole set for one parish. A link list is short, is edited as a
  // list, and is saved by one button — so a replace is what the editor
  // actually does, and a per-row API would make the UI reconstruct it anyway.
  router.put('/api/admin/parishes/:id/links', guarded('links.edit', async (c) => {
    const { env, params, request } = c;
    const scoped = outOfScope(c, params.id);
    if (scoped) return scoped;
    const id = params.id;
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(id).first()) {
      return json({ error: 'Parish not found' }, 404);
    }
    const b = await readJson(request);
    const links = Array.isArray(b && b.links) ? b.links : null;
    if (!links) return json({ error: 'links must be an array' }, 400);

    const seen = new Set();
    const clean = [];
    for (const l of links) {
      const slug = normaliseSlug(l && l.slug);
      const url = String((l && l.url) || '').trim();
      if (!slug || !url) continue;                       // a blank row is a deletion
      // The slug is a URL segment in the same namespace as an acronym, a
      // jurisdiction, a location and a service. /smg/liturgy means the service
      // and must keep meaning it, so the same list refuses it here.
      const reserved = reservedSlugReason(slug);
      if (reserved) return json({ error: reserved, field: slug }, 409);
      if (PAY_KINDS.has(slug)) {
        return json({ error: `"${slug}" is one of the four built-in links — set it on the parish itself.`, field: slug }, 409);
      }
      if (seen.has(slug)) return json({ error: `"${slug}" is listed twice`, field: slug }, 409);
      if (!/^https?:\/\//i.test(url)) {
        return json({ error: `"${slug}" needs a full http(s) URL`, field: slug }, 400);
      }
      seen.add(slug);
      clean.push({ slug, url, label: (l.label || '').trim() || null, sort_order: clean.length });
    }

    const stmts = [env.DB.prepare('DELETE FROM parish_links WHERE parish_id = ?').bind(id)];
    for (const l of clean) {
      stmts.push(env.DB.prepare(
        `INSERT INTO parish_links (parish_id, slug, label, url, sort_order, updated_at)
         VALUES (?,?,?,?,?,?)`
      ).bind(id, l.slug, l.label, l.url, l.sort_order, new Date().toISOString()));
    }
    await env.DB.batch(stmts);
    return json(clean);
  }));

  // ── jurisdiction colours ──
  //
  // Six colours chosen one at a time, in code, that had never been looked at
  // together. The admin panel shows them side by side; these two endpoints are
  // what lets an adjustment be a save rather than a deploy.

  // PATCH /api/admin/jurisdiction-colors
  //
  // Body { colors: { greek: '#00508f', russian: null, ... } }. A hex sets an
  // override; null clears one, and clearing is how a jurisdiction goes back to
  // the colour in public/shared/jurisdiction-colors.js — that file stays the
  // default table and this endpoint never writes to it.
  //
  // PATCH and not PUT, and the distinction is the point: only named keys are
  // written. Two admins with the page open would each send the six colours
  // they last loaded, and a whole-table replace would let the second silently
  // undo the first's change to a jurisdiction they never touched.
  router.patch('/api/admin/jurisdiction-colors', guarded('colors.edit', async ({ env, request }) => {
    const b = await readJson(request);
    const colors = b && b.colors;
    if (!colors || typeof colors !== 'object') return json({ error: 'colors is required' }, 400);

    const stmts = [];
    for (const [jurisdiction, value] of Object.entries(colors)) {
      if (!JURISDICTIONS.has(jurisdiction)) {
        return json({ error: `Not a jurisdiction: ${jurisdiction}` }, 400);
      }
      if (value === null || value === '') {
        stmts.push(env.DB.prepare('DELETE FROM jurisdiction_colors WHERE jurisdiction = ?')
          .bind(jurisdiction));
        continue;
      }
      const hex = String(value).trim();
      if (!HEX.test(hex)) return json({ error: `Not a colour: ${value}`, field: jurisdiction }, 400);
      stmts.push(env.DB.prepare(
        `INSERT INTO jurisdiction_colors (jurisdiction, color, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(jurisdiction) DO UPDATE SET color = excluded.color, updated_at = excluded.updated_at`
      ).bind(jurisdiction, hex, new Date().toISOString()));
    }
    if (!stmts.length) return json({ error: 'No colours to write' }, 400);
    await env.DB.batch(stmts);
    return json(await jurisdictionColorOverrides(env.DB));
  }));

  // ── parishes ──

  // The panel's own read of the parish table.
  //
  // It used to use the PUBLIC /api/parishes, which was fine until rows started
  // carrying `updated_by` — an admin's email address, which has no business on
  // an endpoint anybody can curl. The public list stays exactly as it was; this
  // one is behind the guard and carries the whole row.
  //
  // Not scoped to a parish contact's own parishes: everything here is already
  // on the public site, minus the audit line, and every admin is trusted with
  // that. Scoping happens where it matters, on the writes.
  router.get('/api/admin/parishes', guarded(async ({ env }) => {
    const r = await env.DB.prepare(
      "SELECT * FROM parishes WHERE id != '_unassigned' ORDER BY name"
    ).all();
    return json(r.results || []);
  }));


  // Geocode an address WITHOUT writing anything.
  //
  // The browser cannot call Nominatim itself: it sends no usable User-Agent
  // from a page, and the service asks for one. So the Worker proxies the one
  // lookup — the same `geocode()` the PATCH above uses, which is the point.
  // A preview that consulted a different geocoder from the save would show a
  // dot the save then moved.
  //
  // `event.edit`, not a capability of its own: it answers "where would saving
  // this address put the pin", for a parish's address or for the place an
  // event or a service is held (lib/venues.mjs) — and every role that may
  // edit a parish may edit its events.
  //
  // Deliberately a read. It is pressed while somebody is still typing, and a
  // route that wrote would turn a preview into a half-finished save.
  router.post('/api/admin/geocode', guarded('event.edit', async ({ request }) => {
    const b = await readJson(request);
    const address = typeof b.address === 'string' ? b.address.trim() : '';
    if (!address) return json({ error: 'An address is required' }, 400);
    // A place an event or a service is held at is looked for around its
    // parish (`near`, its pin), as the save looks it up (pinFromWords).
    const near = b.near && Number.isFinite(Number(b.near.lat)) && Number.isFinite(Number(b.near.lng))
      ? { lat: Number(b.near.lat), lng: Number(b.near.lng) } : null;
    const coords = await geocode(address, { near });
    // 404 rather than 200-with-null: "no match" is the answer to a lookup, and
    // the caller has to tell it apart from a match at 0,0 in the Gulf of Guinea.
    if (!coords) return json({ error: 'No match for that address', address }, 404);
    return json({ ...coords, address });
  }));

  // Find a place on Google Maps, WITHOUT writing anything.
  //
  // The sheet's Google Maps button is better pointed at the church's own place
  // entry than at the pin it sits on, and nobody should have to go and copy a
  // share link to do that. So this searches Places (New) with the key the
  // Calendar adapter already holds, biased to the parish's pin, and the panel
  // offers what comes back. Since 20 Dec 2026 the Where box asks it too, for
  // a place an event or a service is held at (lib/google-places.mjs): the
  // Night Run at "Darling Square, Darling Harbour" that OpenStreetMap could
  // not find.
  //
  // A query that is a Google Maps link is opened instead (openMapsLink): a
  // share link from the phone app is a short one, and only its redirect says
  // which place it is. Its words are then searched, so what comes back is
  // Google's place with its pin; with no key, the link's own words and pin.
  //
  // It fails SOFT, the way github-actions.mjs does: a key without the Places
  // API enabled answers 403, and the panel then falls back to a pasted link or
  // to the pin itself — which is what the button opens anyway.
  //
  // `event.edit`, not `parish.edit`: the Where box is an event's and a rule's,
  // and every role that may edit a parish may edit its events.
  router.post('/api/admin/places', guarded('event.edit', async ({ env, request }) => {
    const b = await readJson(request);
    const q = typeof b.query === 'string' ? b.query.trim() : '';
    if (!q) return json({ error: 'Say what to search for.' }, 400);
    const key = await readSecret(env.GOOGLE_API_KEY);
    // A parish with no pin sends nulls, which are not 0,0 in the Gulf of Guinea.
    const num = (v) => (v == null || v === '' ? NaN : Number(v));
    let near = Number.isFinite(num(b.lat)) && Number.isFinite(num(b.lng)) ? { lat: num(b.lat), lng: num(b.lng) } : null;
    let query = q;
    let link = null;
    if (places.isMapsLink(q)) {
      link = await openMapsLink(q);
      if (!link) {
        return json({ configured: !!key, link: true, places: [],
          error: 'That link does not say which place it is. Search for the place by its name instead.' });
      }
      if (link.lat != null) near = { lat: link.lat, lng: link.lng };
      // A dropped pin, with no words: the pin is the answer.
      if (!link.words) {
        return json({ configured: !!key, link: true, places: [{ id: null, name: null, address: null, lat: link.lat, lng: link.lng, url: q }] });
      }
      query = link.words;
    }
    const found = await searchPlaces(key, query, { near });
    if (link && !found.places.length) {
      // Google could not be asked, or found nothing for the link's words:
      // they, and its pin if it has one, are still what the link says.
      return json({ configured: found.configured, link: true,
        places: [{ id: null, name: null, address: link.words, lat: link.lat, lng: link.lng, url: q }] });
    }
    return json(link ? { ...found, link: true } : found);
  }));

  // An acronym for a parish, suggested from its names (lib/acronym-suggest.mjs).
  // A read in all but verb: the panel fills the field with it, and a person
  // saves it or not. For whoever may set one — on a new parish (parish.create),
  // or on any (parish.acronym).
  router.post('/api/admin/acronym-suggestion', guarded(async (c) => {
    const { env, request } = c;
    if (!can(c.who.role, 'parish.create') && !can(c.who.role, 'parish.acronym')) {
      return json({ error: denial(c.who.role, 'parish.acronym'), role: c.who.role }, 403);
    }
    const b = await readJson(request);
    const str = (v) => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
    const name = str(b.name), fullName = str(b.full_name);
    if (!name && !fullName) return json({ error: 'A name is needed to suggest an acronym' }, 400);
    return json(await suggestAcronym(
      { name, fullName, jurisdiction: str(b.jurisdiction), parishId: str(b.parish_id) || null },
      { db: env.DB, apiKey: await readSecret(env.ANTHROPIC_API_KEY), baseUrl: env.ANTHROPIC_BASE_URL },
    ));
  }));

  router.post('/api/admin/parishes', guarded('parish.create', async (c) => {
    const { env, request } = c;
    const b = await readJson(request);
    const { name, jurisdiction, lat, lng } = b;
    if (!name || !jurisdiction || lat == null || lng == null) {
      return json({ error: 'name, jurisdiction, lat, and lng are required' }, 400);
    }
    const tzBad = timezoneProblem(b.timezone);
    if (tzBad) return json({ error: tzBad, field: 'timezone' }, 400);
    const id = jurisdiction + '-' + name.toLowerCase()
      .replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

    if (await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(id).first()) {
      return json({ error: 'Parish already exists', id }, 409);
    }
    if (b.acronym !== undefined) {
      const conflict = await acronymConflict(env.DB, b.acronym, id);
      if (conflict) return json({ error: conflict, field: 'acronym' }, 409);
    }
    // A parish somebody typed in is theirs to keep: no directory listed it, so
    // the column's 'directory' default would say something untrue, and its
    // first edit would ask "keep it by hand?" of the person who just made it.
    if (b.read_from !== undefined && !readFromShared.READ_FROM.includes(b.read_from)) {
      return json({ error: `read_from must be one of ${readFromShared.READ_FROM.join(', ')}`, field: 'read_from' }, 400);
    }
    const sourceGiven = b.info_source_type || b.info_source_name || b.info_source_ref;

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO parishes (id, name, full_name, jurisdiction, address, lat, lng, timezone,
          website, email, phone, acronym, languages, live_url, donation_url, raffle_url, payment_url, gala_url,
          info_source_type, info_source_ref, info_source_name, info_checked_at, read_from,
          updated_at, updated_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(
        id, name, b.full_name || null, jurisdiction, b.address || null, lat, lng,
        b.timezone || DEFAULT_TIMEZONE,
        // Was accepted and dropped — the column was missing from the INSERT,
        // so a create that set an acronym came back without one.
        b.website || null, b.email || null, b.phone || null, b.acronym || null,
        langList.clean(b.languages) || '["English"]',
        b.live_url || null, b.donation_url || null, b.raffle_url || null,
        b.payment_url || null, b.gala_url || null,
        // Who says so: the person adding it, as an edit would record them
        // (lib/provenance.mjs), unless the caller names the source itself.
        sourceGiven ? (b.info_source_type || null) : 'person',
        b.info_source_ref || null,
        sourceGiven ? (b.info_source_name || null) : adminSourceName(c.who && c.who.role),
        // Adding a parish by hand IS reading its source, so the row is stamped
        // now unless the caller says when they actually looked. It stamps the
        // CHECK, never info_verified_at — nobody has stood in front of the
        // place because somebody typed its address into a form.
        b.info_checked_at || NOW(),
        b.read_from || 'hand',
        NOW(), await editor(c),
      ),
      // A generic inactive rule so the parish shows up in the schedules list.
      env.DB.prepare(
        `INSERT INTO schedules (parish_id, day_of_week, start_time, title, event_type, active)
         VALUES (?, 0, '09:00', 'Divine Liturgy', 'liturgy', 0)`
      ).bind(id),
    ]);

    return json(await env.DB.prepare('SELECT * FROM parishes WHERE id = ?').bind(id).first(), 201);
  }));

  const PARISH_EDITABLE = [
    'name', 'full_name', 'jurisdiction', 'address', 'website', 'email', 'phone',
    'acronym', 'chant_style', 'languages', 'lat', 'lng', 'live_url',
    'donation_url', 'raffle_url', 'payment_url', 'gala_url', 'timezone',
    'info_source_type', 'info_source_ref', 'info_source_name', 'info_checked_at',
    'info_verified_at', 'maps_url', 'read_from',
  ];

  router.patch('/api/admin/parishes/:id', guarded('parish.edit', async (c) => {
    const { env, params, request } = c;
    const id = params.id;
    if (id === '_unassigned') return json({ error: 'Cannot edit sentinel parish' }, 400);
    const parish = await env.DB.prepare('SELECT * FROM parishes WHERE id = ?').bind(id).first();
    if (!parish) return json({ error: 'Parish not found' }, 404);

    const b = await readJson(request);
    // Languages keep to the fixed list (public/shared/languages.js); the column
    // is NOT NULL, so none is an empty list.
    if (b.languages !== undefined) b.languages = langList.clean(b.languages) || '[]';

    const scoped = outOfScope(c, id);
    if (scoped) return scoped;

    // Only when it actually changes. The in-app form posts every field on
    // every save, so checking on presence alone would block an edit to the
    // phone number of a parish whose acronym predates a slug that now exists.
    if (b.acronym !== undefined && normaliseSlug(b.acronym) !== normaliseSlug(parish.acronym)) {
      // An acronym is a URL segment, so changing one takes a link away from
      // everybody holding it. That is a different act from editing a phone
      // number, and it is the reason `parish.edit` is not enough on its own.
      if (!can(c.who.role, 'parish.acronym')) {
        return json({ error: denial(c.who.role, 'parish.acronym'), field: 'acronym', role: c.who.role }, 403);
      }
      const conflict = await acronymConflict(env.DB, b.acronym, id);
      if (conflict) return json({ error: conflict, field: 'acronym' }, 409);
    }
    const tzBad = timezoneProblem(b.timezone);
    if (tzBad) return json({ error: tzBad, field: 'timezone' }, 400);
    // A link the Google Maps button opens as-is, so only a web link — a
    // javascript: URL here would run on every visitor's tap.
    if (b.maps_url && !/^https:\/\/([a-z0-9-]+\.)*(google\.[a-z.]+|goo\.gl|maps\.app\.goo\.gl)\//i.test(String(b.maps_url))) {
      return json({ error: 'That is not a Google Maps link.', field: 'maps_url' }, 400);
    }

    // Where its details and times come from (public/shared/read-from.js). A
    // parish contact may set it for their own parish — whether anything is
    // scraped there is theirs to decide.
    if (b.read_from !== undefined && !readFromShared.READ_FROM.includes(b.read_from)) {
      return json({ error: `read_from must be one of ${readFromShared.READ_FROM.join(', ')}`, field: 'read_from' }, 400);
    }

    // Who says so, and when we last looked — worked out from what this save
    // actually changes, since both forms post every field every time.
    // lib/provenance.mjs has the reasoning.
    const sourceName = adminSourceName(c.who && c.who.role);
    const provenance = adminEditProvenance(parish, b, { now: NOW(), sourceName });

    const sets = [], vals = [];
    for (const k of PARISH_EDITABLE) {
      if (b[k] === undefined && provenance.sets[k] === undefined) continue;
      sets.push(`${k} = ?`);
      vals.push(provenance.sets[k] !== undefined ? provenance.sets[k] : b[k]);
    }
    if (!sets.length) return json({ error: 'No valid fields to update' }, 400);

    // Who typed this, and when. Appended rather than offered as an editable
    // field: an audit line somebody can set is not an audit line.
    sets.push('updated_at = ?', 'updated_by = ?');
    vals.push(NOW(), await editor(c));

    await env.DB.prepare(`UPDATE parishes SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...vals, id).run();

    if (b.lat !== undefined || b.lng !== undefined) await syncEventCoordsForParish(env.DB, id);

    // Only an address that CHANGED is looked up again. The in-app form posts
    // every field on every save, so re-geocoding on presence alone moved a pin
    // placed by hand (or taken from Google Maps) back onto the street's
    // geocode the next time anybody fixed a phone number. "Locate pin" is how
    // somebody asks for the address's pin again on purpose.
    const addressChanged = String(b.address || '').trim() !== String(parish.address || '').trim();
    if (b.address && b.lat === undefined && addressChanged) {
      const coords = await geocode(b.address);
      if (coords) {
        await env.DB.prepare('UPDATE parishes SET lat = ?, lng = ? WHERE id = ?')
          .bind(coords.lat, coords.lng, id).run();
        await syncEventCoordsForParish(env.DB, id);
      }
    }

    return json(await env.DB.prepare('SELECT * FROM parishes WHERE id = ?').bind(id).first());
  }));

  // What deleting this parish would take with it.
  //
  // A GET, deliberately, rather than a `dry_run=1` on the DELETE. The delete
  // route removes a parish outright when nothing references it, so a dry run
  // expressed as a flag on that verb is one dropped query parameter away from
  // being the real thing. A GET that loses its parameters is still a GET.
  router.get('/api/admin/parishes/:id/deletion', guarded(async ({ env, params }) => {
    const parish = await env.DB.prepare('SELECT id, name FROM parishes WHERE id = ?')
      .bind(params.id).first();
    if (!parish) return json({ error: 'Parish not found' }, 404);
    const [{ n: events }, { n: schedules }] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) AS n FROM events WHERE parish_id = ?').bind(params.id).first(),
      env.DB.prepare('SELECT COUNT(*) AS n FROM schedules WHERE parish_id = ?').bind(params.id).first(),
    ]);
    return json({ id: parish.id, name: parish.name, event_count: events, schedule_count: schedules });
  }));

  router.delete('/api/admin/parishes/:id', guarded('parish.delete', async ({ env, params, query }) => {
    const id = params.id;
    if (id === '_unassigned') return json({ error: 'Cannot delete sentinel parish' }, 400);
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(id).first()) {
      return json({ error: 'Parish not found' }, 404);
    }
    const transferTo = query.get('transfer_to');
    const deleteEvents = query.get('delete_events') === '1';

    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM events WHERE parish_id = ?').bind(id).first();
    if (n > 0 && !transferTo && !deleteEvents) {
      return json({ error: `${n} events reference this parish`, event_count: n }, 400);
    }

    const stmts = [];
    if (transferTo) {
      if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(transferTo).first()) {
        return json({ error: 'Transfer target parish not found' }, 400);
      }
      stmts.push(env.DB.prepare('UPDATE events SET parish_id = ? WHERE parish_id = ?').bind(transferTo, id));
      stmts.push(env.DB.prepare('UPDATE schedules SET parish_id = ? WHERE parish_id = ?').bind(transferTo, id));
    } else if (deleteEvents) {
      stmts.push(env.DB.prepare('DELETE FROM events WHERE parish_id = ?').bind(id));
    }
    stmts.push(env.DB.prepare('DELETE FROM schedules WHERE parish_id = ?').bind(id));
    stmts.push(env.DB.prepare('DELETE FROM parishes WHERE id = ?').bind(id));
    await env.DB.batch(stmts);
    return json({ ok: true });
  }));

  const VALID_WEEKS = new Set(['first', 'second', 'third', 'fourth', 'last']);
  const VALID_PARITIES = new Set(['a', 'b']);

  /**
   * The two week qualifiers a rule may carry, and why it may not carry both.
   *
   * Together they over-constrain: "1st and 3rd Saturday" AND "week B" matches
   * roughly a quarter of the Saturdays it appears to name, which reads as a
   * broken projection rather than as a contradiction somebody typed. This is
   * the check because `schedules` cannot take one — SQLite would have to
   * rebuild the table to add a CHECK, and schedule_overrides references it ON
   * DELETE CASCADE, so the rebuild would cascade-delete every override.
   *
   * `have` is what the row will hold AFTER the write, so a PATCH clearing one
   * and setting the other in the same body is allowed.
   */
  function weekQualifierError(have) {
    const wom = have.week_of_month;
    const parity = have.week_parity;
    if (wom && wom.split(',').some(w => !VALID_WEEKS.has(w.trim()))) {
      return 'week_of_month values must be: first, second, third, fourth, last';
    }
    if (parity && !VALID_PARITIES.has(String(parity).toLowerCase())) {
      return "week_parity must be 'a' or 'b' — which of the two alternating weeks";
    }
    if (wom && parity) {
      return 'A rule is either week-of-month or fortnightly, not both. Together they '
           + 'match about a quarter of the days they name, which looks like a bug '
           + 'rather than a decision. Clear one.';
    }
    return null;
  }

  // ── schedule proposals ──
  //
  // Scraped events say what is on inside whatever window the source covered.
  // Rules say what is on afterwards. This is the bridge, and it is deliberately
  // two endpoints rather than one: inference proposes, a person accepts.
  //
  // Nothing here writes on its own. A proposal that turns out wrong becomes a
  // rule the feed projects indefinitely and — once reconciliation lands —
  // absence from a scrape starts marking real services cancelled. That is not
  // a decision to make on a cron.

  router.get('/api/admin/parishes/:id/schedule-proposals', guarded(async ({ env, params, query }) => {
    const parish = await env.DB.prepare(
      'SELECT id, name, timezone FROM parishes WHERE id = ?'
    ).bind(params.id).first();
    if (!parish) return json({ error: 'Parish not found' }, 404);

    // Only what was ingested. source_adapter='schedule' is scar tissue from the
    // nightly generator: those rows ARE projections, so inferring rules from
    // them would be reading our own output back in.
    const where = ["parish_id = ?", "source_adapter != 'schedule'", "status = 'approved'"];
    const binds = [params.id];
    if (query.get('from')) { where.push('start_utc >= ?'); binds.push(query.get('from')); }
    if (query.get('to'))   { where.push('start_utc <= ?'); binds.push(query.get('to')); }

    const { results: events = [] } = await env.DB.prepare(
      `SELECT title, start_utc, end_utc, event_type, location_override
       FROM events WHERE ${where.join(' AND ')} ORDER BY start_utc`
    ).bind(...binds).all();

    const { proposals, unexplained } = inferSchedules(events, {
      timezone: parish.timezone || 'Australia/Sydney',
      minSupport: Number(query.get('min_support')) || 3,
    });

    // Flag anything already on file. Rules have an AUTOINCREMENT id and no
    // natural key, so accepting twice would silently double a parish's feed —
    // the same trap the seed had before WHERE NOT EXISTS.
    const { results: existing = [] } = await env.DB.prepare(
      'SELECT id, day_of_week, start_time, title, week_of_month FROM schedules WHERE parish_id = ?'
    ).bind(params.id).all();
    const key = (r) => `${r.day_of_week}|${r.start_time}|${r.title}|${r.week_of_month || ''}`;
    const onFile = new Map(existing.map(r => [key(r), r.id]));

    return json({
      parish: { id: parish.id, name: parish.name, timezone: parish.timezone },
      events_considered: events.length,
      proposals: proposals.map(p => ({ ...p, existing_schedule_id: onFile.get(key(p.rule)) ?? null })),
      unexplained,
    });
  }));

  router.post('/api/admin/parishes/:id/schedule-proposals/accept', guarded('schedule.create', async (c) => {
    const { env, params, request } = c;
    const scoped = outOfScope(c, params.id);
    if (scoped) return scoped;
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(params.id).first()) {
      return json({ error: 'Parish not found' }, 404);
    }
    const { rules } = await readJson(request);
    if (!Array.isArray(rules) || !rules.length) return json({ error: 'rules[] is required' }, 400);

    // Where these rules came from. An inferred rule IS a claim about the
    // future, exactly like an imported one, so it needs the same three columns
    // — otherwise the parish sheet shows a timetable with no provenance beside
    // the ones that have it, which reads as "nobody knows" rather than "a
    // calendar said so".
    //
    // The adapter is asked, not the events: an event's own source_url is a
    // deep link to ONE occurrence, and a rule inferred from dozens of them
    // would end up citing an arbitrary Sunday instead of the calendar that
    // says it happens every Sunday.
    //
    // `source_checked_at` is now, because accepting a proposal IS the read:
    // a person has just looked at what the source published and said yes.
    const adapter = ADAPTERS.find(a => a.parishId === params.id);
    const source = {
      name: adapter?.sourceName || null,
      ref: adapter?.sourceUrl || null,
    };
    const checkedAt = new Date().toISOString();

    const created = [], skipped = [];
    for (const r of rules) {
      if (r.day_of_week == null || !r.start_time || !r.title) {
        return json({ error: 'each rule needs day_of_week, start_time and title' }, 400);
      }
      if (r.week_of_month && !r.week_of_month.split(',').every(w => VALID_WEEKS.has(w.trim()))) {
        return json({ error: `invalid week_of_month: ${r.week_of_month}` }, 400);
      }

      // Idempotent by the same identity the seed uses. `x IS NULL` rather than
      // `x = NULL`, which is never true in SQL — get that wrong and every rule
      // looks absent, so accepting twice doubles the feed.
      const dup = await env.DB.prepare(
        `SELECT id FROM schedules WHERE parish_id = ? AND day_of_week = ? AND start_time = ?
           AND title = ? AND (week_of_month IS ? OR week_of_month = ?)`
      ).bind(params.id, r.day_of_week, r.start_time, r.title,
             r.week_of_month || null, r.week_of_month || '').first();
      if (dup) {
        // Already on file — but the person has just confirmed the source still
        // publishes it, which is precisely what this timestamp records. Leaving
        // it stale would make re-running the inference look like it did
        // nothing, when what it actually did was re-check.
        await env.DB.prepare(
          'UPDATE schedules SET source_name = ?, source_ref = ?, source_checked_at = ? WHERE id = ?'
        ).bind(source.name, source.ref, checkedAt, dup.id).run();
        skipped.push({ title: r.title, existing_schedule_id: dup.id, rechecked: true });
        continue;
      }

      const row = await env.DB.prepare(
        `INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title,
           event_type, week_of_month, languages,
           source_name, source_ref, source_checked_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`
      ).bind(
        params.id, r.day_of_week, r.start_time, r.end_time || null, r.title,
        r.event_type || 'liturgy', r.week_of_month || null, langList.clean(r.languages),
        source.name, source.ref, checkedAt,
      ).first();
      created.push(row);
    }
    return json({ created, skipped }, created.length ? 201 : 200);
  }));

  // ── schedules ──

  /**
   * A parish's timetable has ONE source: whoever changed it last.
   *
   * Every rule carried its own source_name/ref/checked_at, so a timetable that
   * had been read off a directory and then corrected by hand rendered three
   * provenance lines, and a rule a person added said nothing at all. A person
   * changing any rule — adding, editing, deleting — is vouching for the
   * timetable as it now stands, so every rule of that parish takes the edit's
   * name and date, and the sheet shows the most recent stamp (scheduleSourceHTML
   * in app.js). An import that later re-reads one rule restamps that rule and
   * becomes the most recent change, which is also true.
   */
  //
  // A write that names its own source (the /admin table can) keeps it, and it
  // still becomes the whole timetable's: one timetable, one source.
  async function stampTimetable(c, parishId, given = null) {
    const named = given && given.source_name;
    await c.env.DB.prepare(
      'UPDATE schedules SET source_name = ?, source_ref = ?, source_checked_at = ? WHERE parish_id = ?'
    ).bind(
      named ? given.source_name : adminSourceName(c.who && c.who.role),
      named ? (given.source_ref || null) : null,
      named ? (given.source_checked_at || NOW()) : NOW(),
      parishId,
    ).run();
  }


  // Every rule, ended ones included — the bundle drops those, and the
  // Add schedule dialog lists them so an end date can be cleared. `?parish=`
  // narrows to one parish, which is all that view needs.
  router.get('/api/admin/schedules', guarded(async ({ env, query }) => {
    const parish = query.get('parish');
    const r = await env.DB.prepare(
      `SELECT s.*, p.name AS parish_name, p.jurisdiction AS parish_jurisdiction, p.timezone
       FROM schedules s JOIN parishes p ON s.parish_id = p.id
       ${parish ? 'WHERE s.parish_id = ?' : ''}
       ORDER BY s.parish_id, s.day_of_week, s.start_time`
    ).bind(...(parish ? [parish] : [])).all();
    return json(r.results || []);
  }));

  // A service held on several days is a rule for each day: `days` names them
  // (Compline every night is seven), `day_of_week` the one. The timetable reads
  // them back as one line (timetable-lines.js). The answer is the first day's
  // rule, with every day's under `rules`.
  router.post('/api/admin/schedules', guarded('schedule.create', async (c) => {
    const { env, request } = c;
    const b = await readJson(request);
    const { parish_id, day_of_week, start_time, title } = b;
    const days = Array.isArray(b.days) && b.days.length ? b.days : (day_of_week == null ? [] : [day_of_week]);
    if (!parish_id || !days.length || !start_time || !title) {
      return json({ error: 'parish_id, day_of_week (or days), start_time, and title are required' }, 400);
    }
    if (!days.every(d => Number.isInteger(Number(d)) && Number(d) >= 0 && Number(d) <= 6)) {
      return json({ error: 'A day is 0 (Sunday) to 6 (Saturday)' }, 400);
    }
    const dows = [...new Set(days.map(Number))];
    // Scoped on the parish being written TO, which for a create is the only
    // place the scope can be checked — there is no existing row to read it off.
    const scoped = outOfScope(c, parish_id);
    if (scoped) return scoped;
    const qErr = weekQualifierError({
      week_of_month: b.week_of_month || null,
      week_parity: b.week_parity || null,
    });
    if (qErr) return json({ error: qErr }, 400);
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(parish_id).first()) {
      return json({ error: 'Invalid parish_id' }, 400);
    }
    for (const k of ['effective_from', 'effective_to']) {
      if (b[k] && !/^\d{4}-\d{2}-\d{2}$/.test(b[k])) return json({ error: `${k} must be a date (YYYY-MM-DD)` }, 400);
    }
    if (b.effective_from && b.effective_to && b.effective_to < b.effective_from) {
      return json({ error: 'The service ends before it starts' }, 400);
    }
    if (b.poster_path != null && b.poster_path !== '' && !isPosterPath(b.poster_path)) {
      return json({ error: 'poster_path must be a poster already uploaded (/posters/…)' }, 400);
    }
    // Where it is held, when not here (lib/venues.mjs).
    const v = await readVenue(env.DB, b, { hostParishId: parish_id });
    if (v.error) return json({ error: v.error }, 400);
    const place = v.present ? v.venue : { location_parish_id: null, location_override: null, location_lat: null, location_lng: null };
    const parity = b.week_parity ? String(b.week_parity).toLowerCase() : null;
    const rules = [];
    let made = 0;
    for (const dow of dows) {
      // The same rule twice is one rule. A double-tapped Add made two Thursday
      // Choir Practices at St George; deleting the spare with a reason then
      // refused the slot the survivor sits in. Matching on everything that makes
      // a rule distinct — week_of_month and parity included, since "1st" and
      // "3rd Saturday 9am Liturgy" are two real rules — and answering with the
      // one already there makes the second press harmless.
      const same = await env.DB.prepare(
        `SELECT * FROM schedules WHERE parish_id = ? AND day_of_week = ? AND start_time = ? AND title = ?
           AND active = 1 AND effective_to IS NULL
           AND IFNULL(week_of_month, '') = ? AND IFNULL(week_parity, '') = ?`
      ).bind(parish_id, dow, start_time, title, b.week_of_month || '', parity || '').first();
      if (same) { rules.push(same); continue; }
      rules.push(await env.DB.prepare(
        `INSERT INTO schedules (parish_id, day_of_week, start_time, end_time, title, event_type,
          languages, week_of_month, hide_live, parish_scoped, location_override, week_parity,
          effective_from, effective_to, poster_path, description, location_parish_id, location_lat, location_lng, feast)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`
      ).bind(
        parish_id, dow, start_time, b.end_time || null, title,
        b.event_type || 'liturgy', langList.clean(b.languages), b.week_of_month || null,
        b.hide_live ? 1 : 0, b.parish_scoped ? 1 : 0, place.location_override,
        parity, b.effective_from || null, b.effective_to || null,
        b.poster_path || null, (b.description && String(b.description).trim()) || null,
        place.location_parish_id, place.location_lat, place.location_lng, subtitle(b.feast),
      ).first());
      made++;
    }
    if (!made) return json({ ...rules[0], rules, duplicate: true }, 200);
    // A rule added with a source names it, and that becomes the timetable's
    // line. (A church sign was one, "Church signage" linking to the photo,
    // until signs stopped being a kind of their own on 18 Dec 2026.)
    await stampTimetable(c, parish_id, b);
    const rows = [];
    for (const r of rules) rows.push(await env.DB.prepare('SELECT * FROM schedules WHERE id = ?').bind(r.id).first());
    return json({ ...rows[0], rules: rows }, 201);
  }));

  // `source_*` joins the list. A recurrence rule is a claim about the FUTURE
  // that never expires on its own — "Sundays 9am" keeps projecting cards
  // forever, looking as current on the day the parish changes its times as it
  // did the day it was typed. schema.sql calls these three the only signal that
  // anybody has looked since, and until now the API refused them, so the field
  // the schema treats as load-bearing could not be filled in from anywhere.
  const SCHEDULE_EDITABLE = ['day_of_week', 'start_time', 'end_time', 'title', 'event_type',
    'active', 'languages', 'week_of_month', 'week_parity', 'concurrent', 'hide_live',
    'parish_scoped', 'effective_from', 'effective_to', 'location_override',
    'source_name', 'source_ref', 'source_checked_at', 'description', 'poster_path',
    'location_parish_id', 'location_lat', 'location_lng', 'feast'];
  const BOOL_FIELDS = new Set(['active', 'concurrent', 'hide_live', 'parish_scoped']);

  /** A path naming a poster already in R2 under /posters/ — never a URL elsewhere. */
  // A picture: a draft's PDF is turned into pictures before it is anything's poster.
  const isPicturePath = (v) => typeof v === 'string' && /^\/posters\/[A-Za-z0-9._-]+(\?v=\d+)?$/.test(v) && !isPdfPoster(v);
  /** One such path, or a gallery of them (public/shared/posters.js), as it is stored. */
  const isPosterPath = (v) => {
    if (typeof v !== 'string') return false;
    if (v[0] !== '[') return isPicturePath(v);
    const l = posterList.list(v);
    return l.length > 1 && l.length <= posterList.MAX && l.every(isPicturePath) && posterValue(l) === v;
  };

  router.patch('/api/admin/schedules/:id', guarded('schedule.edit', async (c) => {
    const { env, params, request } = c;
    const row = await env.DB.prepare('SELECT id, parish_id, poster_path FROM schedules WHERE id = ?')
      .bind(params.id).first();
    if (!row) return json({ error: 'Schedule not found' }, 404);
    const scoped = outOfScope(c, row.parish_id);
    if (scoped) return scoped;
    const b = await readJson(request);
    if (b.languages !== undefined) b.languages = langList.clean(b.languages);
    if (b.poster_path !== undefined) {
      if (b.poster_path === '') b.poster_path = null;
      if (b.poster_path !== null && !isPosterPath(b.poster_path)) {
        return json({ error: 'poster_path must be a poster already uploaded (/posters/…)' }, 400);
      }
    }
    if (b.description !== undefined) b.description = (b.description && String(b.description).trim()) || null;
    if (b.feast !== undefined) b.feast = subtitle(b.feast);
    // A place is written whole: naming any part of it sets all four.
    const v = await readVenue(env.DB, b, { hostParishId: row.parish_id });
    if (v.error) return json({ error: v.error }, 400);
    if (v.present) Object.assign(b, v.venue);
    // Checked against what the row will HOLD, not against what the body names,
    // so a body that clears week_of_month and sets week_parity in one go is a
    // legal move from one qualifier to the other rather than a moment where
    // both are set.
    if (b.week_of_month !== undefined || b.week_parity !== undefined) {
      const at = await env.DB.prepare(
        'SELECT week_of_month, week_parity FROM schedules WHERE id = ?'
      ).bind(params.id).first();
      const qErr = weekQualifierError({
        week_of_month: (b.week_of_month !== undefined ? b.week_of_month : at.week_of_month) || null,
        week_parity: (b.week_parity !== undefined ? b.week_parity : at.week_parity) || null,
      });
      if (qErr) return json({ error: qErr }, 400);
      if (b.week_parity) b.week_parity = String(b.week_parity).toLowerCase();
    }

    // A rule's dates: optional, inclusive, local to the parish. An end before
    // the start is a rule that never runs, which is a typo far more often than
    // an intention — say so rather than store it.
    if (b.effective_from !== undefined || b.effective_to !== undefined) {
      for (const k of ['effective_from', 'effective_to']) {
        if (b[k] === '') b[k] = null;
        if (b[k] != null && !/^\d{4}-\d{2}-\d{2}$/.test(b[k])) return json({ error: `${k} must be a date (YYYY-MM-DD)` }, 400);
      }
      const at = await env.DB.prepare('SELECT effective_from, effective_to FROM schedules WHERE id = ?')
        .bind(params.id).first();
      const from = b.effective_from !== undefined ? b.effective_from : at.effective_from;
      const to = b.effective_to !== undefined ? b.effective_to : at.effective_to;
      if (from && to && to < from) return json({ error: 'The service ends before it starts' }, 400);
    }

    const sets = [], vals = [];
    for (const k of SCHEDULE_EDITABLE) {
      if (b[k] !== undefined) {
        sets.push(`${k} = ?`);
        vals.push(BOOL_FIELDS.has(k) ? (b[k] ? 1 : 0) : b[k]);
      }
    }
    if (!sets.length) return json({ error: 'No valid fields to update' }, 400);
    sets.push('updated_at = ?', 'updated_by = ?');
    vals.push(NOW(), await editor(c));
    // v26: the edit shows up on the next read. No regeneration, no orphaned rows.
    await env.DB.prepare(`UPDATE schedules SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...vals, params.id).run();
    // A poster the rule no longer shows goes once nothing else does.
    if (b.poster_path !== undefined && row.poster_path && row.poster_path !== b.poster_path) {
      await releaseUnused(env, [row.poster_path], { keep: b.poster_path });
    }
    await stampTimetable(c, row.parish_id, b);
    return json(await env.DB.prepare('SELECT * FROM schedules WHERE id = ?').bind(params.id).first());
  }));

  // POST /api/admin/events/:sid:date/following
  //
  // "This and every following" from an occurrence's drawer: the question a
  // calendar asks, answered with the rule's own dates (lib/series.mjs).
  //
  //   { action: 'end' }                       the rule stops before this date
  //   { action: 'edit', ...drawer fields,     the rule changes from this date:
  //     keep: 'carry' | 'discard' }           old one closes, a new one opens
  //
  // An edit with later decisions to carry and no `keep` is refused with a 409
  // that lists them, so the panel can ask before anything is written. It is a
  // rule write, so it needs the rule capability, not the event one.
  router.post('/api/admin/events/:id/following', guarded('schedule.edit', async (c) => {
    const { env, params, request } = c;
    const inst = parseInstanceId(params.id);
    if (!inst) return json({ error: 'Only a recurring service has following dates' }, 400);
    const rule = await env.DB.prepare(
      `SELECT s.*, p.timezone AS p_timezone FROM schedules s JOIN parishes p ON p.id = s.parish_id
       WHERE s.id = ?`
    ).bind(inst.scheduleId).first();
    if (!rule) return json({ error: 'Schedule not found' }, 404);
    const scoped = outOfScope(c, rule.parish_id);
    if (scoped) return scoped;
    if (!isValidOccurrence(rule, inst.date)) {
      return json({ error: `${inst.date} is not a date this service runs on` }, 400);
    }
    const b = await readJson(request);
    const who = await editor(c);
    const zone = rule.p_timezone || 'Australia/Sydney';

    if (b.action === 'end') {
      const last = dayBefore(inst.date);
      await env.DB.prepare('UPDATE schedules SET effective_to = ?, updated_at = ?, updated_by = ? WHERE id = ?')
        .bind(last, NOW(), who, rule.id).run();
      // Its dates from here on are gone, and so are their combines.
      await dropDateCombines(env.DB, rule.id, (await dateCombinesFrom(env.DB, rule.id, inst.date)).map(x => x.occurrence_date));
      await stampTimetable(c, rule.parish_id);
      return json({ ok: true, action: 'end', schedule_id: rule.id, effective_to: last });
    }
    if (b.action !== 'edit') return json({ error: "action must be 'end' or 'edit'" }, 400);

    const v = await readVenue(env.DB, b, { hostParishId: rule.parish_id });
    if (v.error) return json({ error: v.error }, 400);
    if (v.present) Object.assign(b, v.venue);
    const changes = ruleChangesFrom(b, zone);
    const target = { ...rule, ...changes };
    const qErr = weekQualifierError({ week_of_month: target.week_of_month || null, week_parity: target.week_parity || null });
    if (qErr) return json({ error: qErr }, 400);

    // Nothing before this date to protect: the rule only starts here. Change
    // it whole, and its overrides stay where they are.
    if (!hasPastBefore(rule, inst.date)) {
      const cols = Object.keys(changes);
      if (cols.length) {
        await env.DB.prepare(
          `UPDATE schedules SET ${cols.map(k => `${k} = ?`).join(', ')}, updated_at = ?, updated_by = ? WHERE id = ?`
        ).bind(...cols.map(k => changes[k]), NOW(), who, rule.id).run();
      }
      await alignAnchor(env.DB, rule.id, inst.date, b);
      // A combine on a date the changed rule no longer has goes with the date.
      const changed = await env.DB.prepare('SELECT * FROM schedules WHERE id = ?').bind(rule.id).first();
      const lost = (await dateCombinesFrom(env.DB, rule.id, inst.date))
        .filter(x => !changed || !isValidOccurrence(changed, x.occurrence_date)).map(x => x.occurrence_date);
      await dropDateCombines(env.DB, rule.id, lost);
      await stampTimetable(c, rule.parish_id);
      return json({ ok: true, action: 'edit', mode: 'whole', schedule_id: rule.id });
    }

    const next = continuation(rule, changes, inst.date);
    const [laterOv, laterBr] = await Promise.all([
      env.DB.prepare('SELECT * FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date >= ? ORDER BY occurrence_date')
        .bind(rule.id, inst.date).all(),
      env.DB.prepare('SELECT * FROM schedule_breaks WHERE schedule_id = ? AND to_date >= ? ORDER BY from_date')
        .bind(rule.id, inst.date).all().catch(() => ({ results: [] })),
    ]);
    const hosting = await dateCombinesFrom(env.DB, rule.id, inst.date);
    const plan = planCarry([...(laterOv.results || []), ...hosting], laterBr.results || [], next);
    // A date's combine is asked about with the overrides, and moved or let go
    // by the same answer, but it is no override row of its own.
    const isRow = (o) => o.kind !== 'hosting';
    const hostMove = plan.movable.filter(o => !isRow(o)).map(o => o.occurrence_date);
    const hostDrop = plan.stranded.filter(o => !isRow(o)).map(o => o.occurrence_date);
    plan.movable = plan.movable.filter(isRow);
    plan.stranded = plan.stranded.filter(isRow);
    const anyHosting = hostMove.length + hostDrop.length;
    const anyLater = plan.movable.length || plan.stranded.length || plan.breaks.length || anyHosting;
    if (anyLater && !['carry', 'discard'].includes(b.keep)) {
      return json(carryQuestion({
        ...plan,
        movable: [...plan.movable, ...hostMove.map(d => ({ occurrence_date: d, kind: 'hosting' }))],
        stranded: [...plan.stranded, ...hostDrop.map(d => ({ occurrence_date: d, kind: 'hosting' }))],
      }), 409);
    }
    const carry = b.keep === 'carry';

    const created = await env.DB.prepare(
      `INSERT INTO schedules (${RULE_COLS.join(', ')}, updated_at, updated_by)
       VALUES (${RULE_COLS.map(() => '?').join(', ')}, ?, ?) RETURNING id`
    ).bind(...RULE_COLS.map(k => next[k] ?? null), NOW(), who).first();
    const newId = created.id;

    const stmts = [
      env.DB.prepare('UPDATE schedules SET effective_to = ?, updated_at = ?, updated_by = ? WHERE id = ?')
        .bind(dayBefore(inst.date), NOW(), who, rule.id),
    ];
    if (carry && plan.movable.length) {
      stmts.push(env.DB.prepare(
        `UPDATE schedule_overrides SET schedule_id = ? WHERE id IN (${plan.movable.map(() => '?').join(',')})`
      ).bind(newId, ...plan.movable.map(o => o.id)));
    }
    // Whatever did not move is past the old rule's end now and could never
    // show again — gone rather than left as rows nothing can reach.
    const dropped = carry ? plan.stranded : [...plan.movable, ...plan.stranded];
    if (dropped.length) {
      stmts.push(env.DB.prepare(
        `DELETE FROM schedule_overrides WHERE id IN (${dropped.map(() => '?').join(',')})`
      ).bind(...dropped.map(o => o.id)));
    }
    for (const br of plan.breaks) {
      if (carry) {
        stmts.push(env.DB.prepare(
          `INSERT INTO schedule_breaks (parish_id, schedule_id, from_date, to_date, note, updated_by)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(br.parish_id, newId, br.from_date > inst.date ? br.from_date : inst.date, br.to_date, br.note, who));
      }
      // The old rule's share of the break ends with the old rule.
      stmts.push(br.from_date < inst.date
        ? env.DB.prepare('UPDATE schedule_breaks SET to_date = ? WHERE id = ?').bind(dayBefore(inst.date), br.id)
        : env.DB.prepare('DELETE FROM schedule_breaks WHERE id = ?').bind(br.id));
    }
    if (carry && hostMove.length) stmts.push(...moveDateCombines(env.DB, rule.id, newId, hostMove));
    await env.DB.batch(stmts);
    // What did not move went with the old rule's dates.
    await dropDateCombines(env.DB, rule.id, carry ? hostDrop : [...hostMove, ...hostDrop]);
    // A rule's week exceptions are its pattern, not later decisions: the
    // changed service keeps them ("still English on the last Sunday").
    await env.DB.prepare(
      `INSERT INTO schedule_week_exceptions (schedule_id, ${WEEK_EXCEPTION_COPY}, updated_by)
       SELECT ?, ${WEEK_EXCEPTION_COPY}, ? FROM schedule_week_exceptions WHERE schedule_id = ?`
    ).bind(newId, who, rule.id).run().catch(() => null);

    await alignAnchor(env.DB, newId, inst.date, b);
    await stampTimetable(c, rule.parish_id);
    return json({
      ok: true, action: 'edit', mode: 'split', schedule_id: newId, ended_id: rule.id,
      carried: carry ? plan.movable.length : 0,
      dropped: dropped.length,
    }, 201);
  }));

  /**
   * The date the edit was made from says what the person typed, on the rule
   * that now owns it. A carried override that pinned this date to the old
   * time would otherwise win over the change they just made — so the drawer's
   * fields are applied to that one date too, where applyAdminEdit drops any
   * patch that now equals the rule, and the description, which a rule does
   * not have, lands here. So does the subtitle: the drawer's is this date's
   * saint as often as not, and one Sunday's saint is no rule's subtitle — the
   * rule's own is the timetable pencil's (rule-form.js).
   */
  async function alignAnchor(db, scheduleId, date, b) {
    const s = await db.prepare('SELECT * FROM schedules WHERE id = ?').bind(scheduleId).first();
    if (!s || !isValidOccurrence(s, date)) return;
    const has = await db.prepare('SELECT 1 FROM schedule_overrides WHERE schedule_id = ? AND occurrence_date = ?')
      .bind(scheduleId, date).first();
    if (!has && !b.description && !b.feast) return;
    const body = {};
    for (const k of ['title', 'start_utc', 'end_utc', 'event_type', 'languages', 'location_override',
      'location_parish_id', 'location_lat', 'location_lng', 'hide_live', 'parish_scoped', 'description', 'feast']) {
      if (b[k] !== undefined) body[k] = b[k];
    }
    await applyAdminEdit(db, scheduleId, date, body);
  }

  // DELETE /api/admin/schedules/:id
  //
  // Just a delete. It used to carry an optional "why" that became a ruling
  // refusing the slot to future imports; imports are now decided per parish
  // (`read_from`), and the panel asks on the first hand edit whether to stop
  // reading the parish at all — which is what stops a deleted rule returning.
  router.delete('/api/admin/schedules/:id', guarded('schedule.delete', async (c) => {
    const { env, params } = c;
    const row = await env.DB.prepare(
      'SELECT id, parish_id, day_of_week, start_time, title, source_name, source_ref, poster_path FROM schedules WHERE id = ?'
    ).bind(params.id).first();
    if (!row) return json({ error: 'Schedule not found' }, 404);
    const scoped = outOfScope(c, row.parish_id);
    if (scoped) return scoped;

    // schedule_overrides cascade via FK.
    await env.DB.prepare('DELETE FROM schedules WHERE id = ?').bind(params.id).run();
    // Its own poster, and the photo it was read from, go once nothing else
    // names them — the sign's photo is usually still another rule's source.
    await releaseUnused(env, [row.poster_path, row.source_ref]);
    await stampTimetable(c, row.parish_id);
    return json({ ok: true });
  }));

  // ── A rule's week exceptions (migration 035) ──
  //
  // "Every last Sunday it is in English, until 11:30", or "not on the last
  // Sunday": one row on the rule, projected with it (project.mjs
  // withException), never a row per date. The body is the card whole: the
  // weeks, `kind`, and the fields as they are held those weeks. A field the
  // same as the rule's is stored NULL, "as the service", so changing the rule
  // later reaches those weeks too. A rule edit, so it asks the rule's
  // capability and stamps the timetable like one.

  const WEEK_ORDER = ['first', 'second', 'third', 'fourth', 'last'];
  const WEEK_WORD = { first: '1st', second: '2nd', third: '3rd', fourth: '4th', last: 'last' };
  const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
  const EXCEPTION_COLS = ['weeks', 'kind', 'patch_title', 'patch_start_time', 'patch_end_time', 'patch_languages',
    'patch_feast', 'patch_description', 'patch_location_override', 'patch_location_parish_id',
    'patch_location_lat', 'patch_location_lng'];

  /** Does the rule ever run on these weeks? Two years of its weekday is enough to say. */
  function weeksEverHeld(rule, weeks) {
    const start = Date.parse(`${NOW().slice(0, 10)}T00:00:00Z`);
    for (let i = 0; i < 731; i++) {
      const d = new Date(start + i * 86400000).toISOString().slice(0, 10);
      if (isValidOccurrence({ ...rule, effective_from: null, effective_to: null }, d) && matchesWeekOfMonth(d, weeks)) return true;
    }
    return false;
  }

  /** The row a card's body makes for this rule, checked: { row } or { error }. */
  async function weekExceptionRow(env, rule, b, { id = null } = {}) {
    const asked = (Array.isArray(b.weeks) ? b.weeks : String(b.weeks || '').split(',')).map(w => String(w).trim()).filter(Boolean);
    if (!asked.length) return { error: 'Which weeks? Pick at least one.' };
    if (asked.some(w => !VALID_WEEKS.has(w))) return { error: 'weeks must be: first, second, third, fourth, last' };
    const weeks = WEEK_ORDER.filter(w => asked.includes(w)).join(',');
    const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][rule.day_of_week];
    if (!weeksEverHeld(rule, weeks)) return { error: `${rule.title} is not held on those ${day}s.` };
    // One exception to a week: two saying different things about the last
    // Sunday would leave it to an ordering nobody chose.
    const others = await env.DB.prepare('SELECT id, weeks FROM schedule_week_exceptions WHERE schedule_id = ? AND id IS NOT ?')
      .bind(rule.id, id).all();
    for (const o of others.results || []) {
      const shared = o.weeks.split(',').filter(w => weeks.split(',').includes(w));
      if (shared.length) return { error: `The ${shared.map(w => WEEK_WORD[w]).join(' & ')} ${day} already has an exception. Change that one instead.` };
    }
    const kind = b.kind === 'not_held' ? 'not_held' : 'modified';
    const row = { weeks, kind };
    for (const k of EXCEPTION_COLS.slice(2)) row[k] = null;
    if (kind === 'not_held') return { row };

    const differs = (v, was) => (v != null && v !== '' && v !== (was ?? null) ? v : null);
    const title = b.title == null ? null : String(b.title).trim().slice(0, 200);
    row.patch_title = differs(title, rule.title);
    for (const [k, col] of [['start_time', 'patch_start_time'], ['end_time', 'patch_end_time']]) {
      if (b[k] == null || b[k] === '') continue;
      if (!HM.test(b[k])) return { error: `${k === 'start_time' ? 'The start' : 'The end'} is not a time (HH:MM).` };
      row[col] = differs(b[k], rule[k]);
    }
    if (b.languages !== undefined) row.patch_languages = differs(langList.clean(b.languages), rule.languages);
    if (b.feast !== undefined) row.patch_feast = differs(subtitle(b.feast), rule.feast);
    if (b.description !== undefined) row.patch_description = differs((b.description && String(b.description).trim()) || null, rule.description);
    const v = await readVenue(env.DB, b, { hostParishId: rule.parish_id });
    if (v.error) return { error: v.error };
    if (v.present && !sameVenue(v.venue, venueOf(rule))) {
      const home = !v.venue.location_parish_id && !v.venue.location_override && v.venue.location_lat == null;
      // Back at its own church, under a rule held elsewhere: its own parish, as an override says it.
      if (home) row.patch_location_parish_id = rule.parish_id;
      else {
        row.patch_location_override = v.venue.location_override;
        row.patch_location_parish_id = v.venue.location_parish_id;
        row.patch_location_lat = v.venue.location_lat;
        row.patch_location_lng = v.venue.location_lng;
      }
    }
    if (EXCEPTION_COLS.slice(2).every(k => row[k] == null)) {
      return { error: 'Nothing those weeks differs from the service. Change what is different, or choose Not held.' };
    }
    return { row };
  }

  async function ruleForException(c, scheduleId) {
    const rule = await c.env.DB.prepare('SELECT * FROM schedules WHERE id = ?').bind(scheduleId).first();
    if (!rule) return { res: json({ error: 'Schedule not found' }, 404) };
    const scoped = outOfScope(c, rule.parish_id);
    if (scoped) return { res: scoped };
    return { rule };
  }

  router.post('/api/admin/schedules/:id/exceptions', guarded('schedule.edit', async (c) => {
    const { env, params, request } = c;
    const { rule, res } = await ruleForException(c, params.id);
    if (res) return res;
    const made = await weekExceptionRow(env, rule, await readJson(request));
    if (made.error) return json({ error: made.error }, 400);
    const row = await env.DB.prepare(
      `INSERT INTO schedule_week_exceptions (schedule_id, ${EXCEPTION_COLS.join(', ')}, updated_by)
       VALUES (?, ${EXCEPTION_COLS.map(() => '?').join(', ')}, ?) RETURNING *`
    ).bind(rule.id, ...EXCEPTION_COLS.map(k => made.row[k]), await editor(c)).first();
    await stampTimetable(c, rule.parish_id);
    return json(row, 201);
  }));

  router.patch('/api/admin/week-exceptions/:id', guarded('schedule.edit', async (c) => {
    const { env, params, request } = c;
    const cur = await env.DB.prepare('SELECT * FROM schedule_week_exceptions WHERE id = ?').bind(params.id).first();
    if (!cur) return json({ error: 'Exception not found' }, 404);
    const { rule, res } = await ruleForException(c, cur.schedule_id);
    if (res) return res;
    const made = await weekExceptionRow(env, rule, await readJson(request), { id: cur.id });
    if (made.error) return json({ error: made.error }, 400);
    await env.DB.prepare(
      `UPDATE schedule_week_exceptions SET ${EXCEPTION_COLS.map(k => `${k} = ?`).join(', ')},
         updated_at = ?, updated_by = ? WHERE id = ?`
    ).bind(...EXCEPTION_COLS.map(k => made.row[k]), NOW(), await editor(c), cur.id).run();
    await stampTimetable(c, rule.parish_id);
    return json(await env.DB.prepare('SELECT * FROM schedule_week_exceptions WHERE id = ?').bind(cur.id).first());
  }));

  router.delete('/api/admin/week-exceptions/:id', guarded('schedule.edit', async (c) => {
    const { env, params } = c;
    const cur = await env.DB.prepare('SELECT * FROM schedule_week_exceptions WHERE id = ?').bind(params.id).first();
    if (!cur) return json({ error: 'Exception not found' }, 404);
    const { rule, res } = await ruleForException(c, cur.schedule_id);
    if (res) return res;
    await env.DB.prepare('DELETE FROM schedule_week_exceptions WHERE id = ?').bind(cur.id).run();
    await stampTimetable(c, rule.parish_id);
    return json({ ok: true });
  }));

  // ── A rule's own poster ──
  //
  // The flyer of something that happens every week ("Church Choir Practice,
  // every Tuesday 7pm"), shown on every occurrence that has none of its own
  // (project.mjs). Raw body, like the event poster: the extension comes off
  // the content type. A key of its own with a stamp, never derived from the
  // rule's id alone, so a replacement is a new URL and nobody keeps
  // yesterday's flyer from the day-long cache.
  router.post('/api/admin/schedules/:id/poster', guarded('schedule.edit', async (c) => {
    const { env, params, request } = c;
    if (!env.ASSETS_BUCKET) return json({ error: 'Asset storage not configured' }, 503);
    const row = await env.DB.prepare('SELECT id, parish_id, poster_path FROM schedules WHERE id = ?')
      .bind(params.id).first();
    if (!row) return json({ error: 'Schedule not found' }, 404);
    const scoped = outOfScope(c, row.parish_id);
    if (scoped) return scoped;
    let pictures;
    // Several pictures at once are a gallery (public/shared/posters.js).
    if (isGalleryUpload(request)) {
      const g = await readGallery(request, { maxBytes: 8 * 1024 * 1024 });
      if (g.error) return json({ error: g.error }, g.status);
      pictures = g.pictures;
    } else {
      const contentType = request.headers.get('content-type') || '';
      const ext = contentType.includes('png') ? 'png'
                : contentType.includes('webp') ? 'webp'
                : contentType.includes('gif') ? 'gif' : 'jpg';
      const body = await request.arrayBuffer();
      if (!body.byteLength) return json({ error: 'No data received' }, 400);
      if (body.byteLength > 8 * 1024 * 1024) return json({ error: 'Poster too large (8 MB max)' }, 413);
      pictures = [{ bytes: body, mediaType: contentType || 'image/jpeg', ext }];
    }
    const base = `posters/rule-${row.id}-${Date.now().toString(36)}`;
    const posterPath = await storePictures(env, pictures,
      (n, ext) => (pictures.length > 1 ? `${base}-${n}.${ext}` : `${base}.${ext}`));
    await env.DB.prepare('UPDATE schedules SET poster_path = ?, updated_at = ?, updated_by = ? WHERE id = ?')
      .bind(posterPath, NOW(), await editor(c), row.id).run();
    await releaseUnused(env, [row.poster_path], { keep: posterPath });
    return json({ id: row.id, poster_path: posterPath });
  }));

  router.delete('/api/admin/schedules/:id/poster', guarded('schedule.edit', async (c) => {
    const { env, params } = c;
    const row = await env.DB.prepare('SELECT id, parish_id, poster_path FROM schedules WHERE id = ?')
      .bind(params.id).first();
    if (!row) return json({ error: 'Schedule not found' }, 404);
    const scoped = outOfScope(c, row.parish_id);
    if (scoped) return scoped;
    await env.DB.prepare('UPDATE schedules SET poster_path = NULL, updated_at = ?, updated_by = ? WHERE id = ?')
      .bind(NOW(), await editor(c), row.id).run();
    await releaseUnused(env, [row.poster_path]);
    return json({ id: row.id, poster_path: null });
  }));

  // ── breaks ──
  //
  // A stretch of dates a service is not running. One row per decision, and it
  // RENDERS — a covered occurrence comes back as a BREAK tombstone with the
  // note under it, not as a gap. The reasoning is the one cancellation already
  // makes: somebody who would otherwise turn up at church is told.
  //
  // Scoped on the parish, like every other write here. `schedule_id` NULL means
  // every rule at that parish, which is the case a Christmas closure actually
  // is — so the scope is checked against `parish_id`, which is present either
  // way, rather than against the rule.

  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

  /** Validate a break body against the parish it claims, or return an error. */
  async function readBreak(env, b, { parishId = null } = {}) {
    const from = String(b.from_date || '').slice(0, 10);
    const to = String(b.to_date || '').slice(0, 10);
    if (!isDate(from) || !isDate(to)) {
      return { error: 'from_date and to_date are required, as YYYY-MM-DD' };
    }
    if (to < from) return { error: 'The break ends before it starts.' };
    // NOT NULL in the schema, and refused here rather than defaulted: a break
    // with no reason is indistinguishable from a mistake, and this note is the
    // whole of what a visitor is told about why the service is off.
    const note = String(b.note || '').trim();
    if (!note) {
      return { error: 'Say why — it is what the card shows in place of the service.' };
    }

    let scheduleId = b.schedule_id == null || b.schedule_id === '' ? null : Number(b.schedule_id);
    let parish = parishId;
    if (scheduleId != null) {
      if (!Number.isInteger(scheduleId)) return { error: 'schedule_id must be a rule id or null' };
      const rule = await env.DB.prepare('SELECT id, parish_id FROM schedules WHERE id = ?')
        .bind(scheduleId).first();
      if (!rule) return { error: 'Schedule not found' };
      // The rule decides the parish, so a body cannot put one parish's break on
      // another parish's rule by naming both.
      parish = rule.parish_id;
    }
    if (!parish) return { error: 'parish_id or schedule_id is required' };
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(parish).first()) {
      return { error: 'Invalid parish_id' };
    }
    return { row: { parish_id: parish, schedule_id: scheduleId, from_date: from, to_date: to, note } };
  }

  // Public-side reads live on the bundle; this is the panel's own list.
  router.get('/api/admin/breaks', guarded(async ({ env, query }) => {
    const parish = query.get('parish');
    const r = await env.DB.prepare(
      `SELECT b.*, s.title AS schedule_title, p.name AS parish_name
       FROM schedule_breaks b
       JOIN parishes p ON b.parish_id = p.id
       LEFT JOIN schedules s ON b.schedule_id = s.id
       ${parish ? 'WHERE b.parish_id = ?' : ''}
       ORDER BY b.from_date DESC`
    ).bind(...(parish ? [parish] : [])).all();
    return json(r.results || []);
  }));

  router.post('/api/admin/breaks', guarded('override.edit', async (c) => {
    const { env, request } = c;
    const b = await readJson(request);
    const v = await readBreak(env, b, { parishId: b.parish_id || null });
    if (v.error) return json({ error: v.error }, 400);
    const scoped = outOfScope(c, v.row.parish_id);
    if (scoped) return scoped;
    const row = await env.DB.prepare(
      `INSERT INTO schedule_breaks (parish_id, schedule_id, from_date, to_date, note, updated_by)
       VALUES (?,?,?,?,?,?) RETURNING *`
    ).bind(v.row.parish_id, v.row.schedule_id, v.row.from_date, v.row.to_date,
           v.row.note, await editor(c)).first();
    return json(row, 201);
  }));

  router.patch('/api/admin/breaks/:id', guarded('override.edit', async (c) => {
    const { env, params, request } = c;
    const cur = await env.DB.prepare('SELECT * FROM schedule_breaks WHERE id = ?')
      .bind(params.id).first();
    if (!cur) return json({ error: 'Break not found' }, 404);
    const scoped = outOfScope(c, cur.parish_id);
    if (scoped) return scoped;
    const b = await readJson(request);
    // Merged onto the existing row, so a body that moves only the end date does
    // not have to restate the reason.
    const v = await readBreak(env, {
      from_date: b.from_date ?? cur.from_date,
      to_date: b.to_date ?? cur.to_date,
      note: b.note ?? cur.note,
      schedule_id: b.schedule_id === undefined ? cur.schedule_id : b.schedule_id,
      parish_id: cur.parish_id,
    }, { parishId: cur.parish_id });
    if (v.error) return json({ error: v.error }, 400);
    const moved = outOfScope(c, v.row.parish_id);
    if (moved) return moved;
    await env.DB.prepare(
      `UPDATE schedule_breaks
       SET parish_id = ?, schedule_id = ?, from_date = ?, to_date = ?, note = ?,
           updated_at = ?, updated_by = ?
       WHERE id = ?`
    ).bind(v.row.parish_id, v.row.schedule_id, v.row.from_date, v.row.to_date, v.row.note,
           NOW(), await editor(c), params.id).run();
    return json(await env.DB.prepare('SELECT * FROM schedule_breaks WHERE id = ?')
      .bind(params.id).first());
  }));

  // Lifting a break is a plain delete: it is a statement about a stretch of
  // dates, and a lifted one leaves nothing behind to record — the services it
  // was covering simply run again, which is what the rule said all along.
  router.delete('/api/admin/breaks/:id', guarded('override.edit', async (c) => {
    const { env, params } = c;
    const cur = await env.DB.prepare('SELECT parish_id FROM schedule_breaks WHERE id = ?')
      .bind(params.id).first();
    if (!cur) return json({ error: 'Break not found' }, 404);
    const scoped = outOfScope(c, cur.parish_id);
    if (scoped) return scoped;
    await env.DB.prepare('DELETE FROM schedule_breaks WHERE id = ?').bind(params.id).run();
    return json({ ok: true });
  }));

  // Every extension a logo has ever been stored under. A re-upload that
  // changes format writes a new key, so the old one has to go — otherwise
  // /logos/<id>.jpg lingers in R2 after the parish moved to PNG, paid for
  // and served to anyone who still holds the old path.
  const LOGO_EXTS = ['png', 'jpg', 'svg', 'webp'];
  const logoKeys = (id) => LOGO_EXTS.map(e => `logos/${id}.${e}`);

  // POST /api/admin/parishes/:id/logo — raw image body, stored in R2.
  //
  // The Express version wrote to /opt/agora/data/logos on the VM's disk. The
  // stored logo_path stays '/logos/<id>.<ext>', so nothing downstream changes.
  router.post('/api/admin/parishes/:id/logo', guarded('logo.edit', async (c) => {
    const { env, params, request } = c;
    const scoped = outOfScope(c, params.id);
    if (scoped) return scoped;
    if (!env.ASSETS_BUCKET) return json({ error: 'Asset storage not configured' }, 503);
    const id = params.id;
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(id).first()) {
      return json({ error: 'Parish not found' }, 404);
    }

    const contentType = request.headers.get('content-type') || '';
    const ext = contentType.includes('png') ? 'png'
              : contentType.includes('svg') ? 'svg'
              : contentType.includes('webp') ? 'webp' : 'jpg';

    const body = await request.arrayBuffer();
    if (!body.byteLength) return json({ error: 'No data received' }, 400);
    if (body.byteLength > 5 * 1024 * 1024) return json({ error: 'Logo too large (5 MB max)' }, 413);

    const key = `logos/${id}.${ext}`;
    await env.ASSETS_BUCKET.put(key, body, {
      httpMetadata: { contentType: contentType || 'image/jpeg', cacheControl: 'public, max-age=86400' },
    });
    const stale = logoKeys(id).filter(k => k !== key);
    if (stale.length) await env.ASSETS_BUCKET.delete(stale);

    // ?v= is a cache buster, not part of the R2 key. assets.mjs caches logos
    // for a day and a replacement usually overwrites the same key, so without
    // this an admin who changes a logo keeps seeing yesterday's for 24 hours
    // and so does everyone else. The router matches on pathname, so the query
    // never reaches the bucket — see registerAssetRoutes.
    const logoPath = `/${key}?v=${Date.now()}`;
    await env.DB.prepare('UPDATE parishes SET logo_path = ? WHERE id = ?').bind(logoPath, id).run();
    return json({ logo_path: logoPath });
  }));

  // DELETE /api/admin/parishes/:id/logo — back to the coloured initial.
  //
  // Clearing has to drop the objects as well as the column: a logo put up by
  // mistake (the wrong parish's crest, someone's face) should stop being
  // served, and nulling logo_path alone leaves it fetchable at a URL that is
  // guessable from the parish id.
  router.delete('/api/admin/parishes/:id/logo', guarded('logo.edit', async (c) => {
    const { env, params } = c;
    const scoped = outOfScope(c, params.id);
    if (scoped) return scoped;
    const id = params.id;
    if (!await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(id).first()) {
      return json({ error: 'Parish not found' }, 404);
    }
    // The column clears whether or not R2 is bound — a Worker without the
    // binding should still be able to take a wrong logo off the site.
    if (env.ASSETS_BUCKET) await env.ASSETS_BUCKET.delete(logoKeys(id));
    await env.DB.prepare('UPDATE parishes SET logo_path = NULL WHERE id = ?').bind(id).run();
    return json({ logo_path: null });
  }));

  // POST /api/admin/jurisdictions/:j/logo — raw image body, as a parish's.
  //
  // The picture on the jurisdiction's collection card and its link preview
  // (/greek). Kept at logos/jurisdiction-<j>.<ext>, so the /logos/ route
  // serves it as it serves a parish's, and recorded in jurisdiction_logos —
  // a table of its own rather than a column of jurisdiction_colors, whose
  // rows exist only where a colour was changed.
  router.post('/api/admin/jurisdictions/:j/logo', guarded('jurisdiction.logo', async ({ env, params, request }) => {
    const j = params.j;
    if (!LOGO_JURISDICTIONS.has(j)) return json({ error: `Not a jurisdiction: ${j}` }, 400);
    if (!env.ASSETS_BUCKET) return json({ error: 'Asset storage not configured' }, 503);

    const contentType = request.headers.get('content-type') || '';
    const ext = contentType.includes('png') ? 'png'
              : contentType.includes('svg') ? 'svg'
              : contentType.includes('webp') ? 'webp' : 'jpg';
    const body = await request.arrayBuffer();
    if (!body.byteLength) return json({ error: 'No data received' }, 400);
    if (body.byteLength > 5 * 1024 * 1024) return json({ error: 'Logo too large (5 MB max)' }, 413);

    const key = jurisdictionLogoKey(j, ext);
    const logoPath = `/${key}?v=${Date.now()}`;
    // The row first: without migration 027 there is nowhere to record the
    // logo, and an image put in R2 that nothing names is one nobody can remove.
    try {
      await env.DB.prepare(
        `INSERT INTO jurisdiction_logos (jurisdiction, logo_path, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(jurisdiction) DO UPDATE SET logo_path = excluded.logo_path, updated_at = excluded.updated_at`
      ).bind(j, logoPath, new Date().toISOString()).run();
    } catch (err) {
      if (/no such table/i.test(String(err && err.message))) {
        return json({ error: 'Jurisdiction logos need migration 027 (d1/migrations/027-jurisdiction-logos.sql).' }, 503);
      }
      throw err;
    }
    await env.ASSETS_BUCKET.put(key, body, {
      httpMetadata: { contentType: contentType || 'image/jpeg', cacheControl: 'public, max-age=86400' },
    });
    const stale = LOGO_EXTS.map(e => jurisdictionLogoKey(j, e)).filter(k => k !== key);
    await env.ASSETS_BUCKET.delete(stale);
    return json(await jurisdictionLogos(env.DB));
  }));

  // DELETE /api/admin/jurisdictions/:j/logo — back to the card's cross.
  // The objects go as well as the row, as a parish's do.
  router.delete('/api/admin/jurisdictions/:j/logo', guarded('jurisdiction.logo', async ({ env, params }) => {
    const j = params.j;
    if (!LOGO_JURISDICTIONS.has(j)) return json({ error: `Not a jurisdiction: ${j}` }, 400);
    if (env.ASSETS_BUCKET) await env.ASSETS_BUCKET.delete(LOGO_EXTS.map(e => jurisdictionLogoKey(j, e)));
    await env.DB.prepare('DELETE FROM jurisdiction_logos WHERE jurisdiction = ?').bind(j).run().catch(() => {});
    return json(await jurisdictionLogos(env.DB));
  }));

  // ── jurisdictions ──
  //
  // WHAT THIS ANSWERS. Six directories were scraped into D1 over four days and
  // then nothing watched them. Parishes move, close, build a website and change
  // their service times, and the only signal would be somebody noticing a wrong
  // card. `info_checked_at` and `source_checked_at` have recorded when we last
  // looked all along; nothing ever read them back, so "which of these is most
  // overdue" had no answer short of a SQL console.
  //
  // Everything here is computed from rows that already exist. It is useful
  // before any re-scrape has ever run, which is the point — the re-scrape is
  // the action this prompts, not the thing it reports.
  //
  // Owner-only: it names every jurisdiction, so it is not a parish contact's
  // screen, and it is the doorway to a job that rewrites a few hundred rows.
  router.get('/api/admin/jurisdictions', guarded('people.manage', async ({ env }) => {
    const now = Date.now();

    // Two grouped queries rather than one per jurisdiction. Both scan small
    // tables — 293 parishes and 97 rules — and the panel asks for all six at
    // once, so there is nothing to gain by splitting them.
    const [{ results: pRows = [] }, { results: sRows = [] }] = await Promise.all([
      env.DB.prepare(
        `SELECT jurisdiction,
                COUNT(*)                                                   AS parishes,
                SUM(CASE WHEN website IS NULL OR website = '' THEN 1 ELSE 0 END)   AS no_website,
                SUM(CASE WHEN address IS NULL OR address = '' THEN 1 ELSE 0 END)   AS no_address,
                SUM(CASE WHEN info_verified_at IS NOT NULL THEN 1 ELSE 0 END)      AS verified,
                MIN(info_checked_at)                                       AS oldest_check,
                MAX(info_checked_at)                                       AS newest_check
         FROM parishes WHERE id != '_unassigned' GROUP BY jurisdiction`
      ).all(),
      env.DB.prepare(
        `SELECT p.jurisdiction,
                COUNT(*)                                                   AS rules,
                COUNT(DISTINCT s.parish_id)                                AS parishes_with_rules,
                SUM(CASE WHEN s.active = 1 THEN 1 ELSE 0 END)              AS active_rules,
                SUM(CASE WHEN s.source_name IS NULL OR s.source_name = '' THEN 1 ELSE 0 END) AS no_source,
                MIN(s.source_checked_at)                                   AS oldest_check,
                MAX(s.source_checked_at)                                   AS newest_check
         FROM schedules s JOIN parishes p ON s.parish_id = p.id
         GROUP BY p.jurisdiction`
      ).all(),
    ]);

    // Which page a jurisdiction's rules actually cite. The distinction the
    // owner asked for: a rule citing the ARCHDIOCESE means one directory page
    // changing can move a whole jurisdiction's timetable, while a rule citing a
    // parish website has to be re-read one parish at a time.
    const { results: srcRows = [] } = await env.DB.prepare(
      `SELECT p.jurisdiction, s.source_name, COUNT(*) AS n
       FROM schedules s JOIN parishes p ON s.parish_id = p.id
       GROUP BY p.jurisdiction, s.source_name`
    ).all();

    const byJ = (rows) => new Map(rows.map(r => [r.jurisdiction, r]));
    const parishBy = byJ(pRows);
    const schedBy = byJ(sRows);

    return json(JURISDICTION_SOURCES.map(j => {
      const p = parishBy.get(j.slug) || {};
      const s = schedBy.get(j.slug) || {};
      const parishDays = daysSince(p.oldest_check, now);
      // The SCHEDULE staleness is measured from the OLDEST rule, not the
      // newest: one rule re-read yesterday says nothing about the sixty beside
      // it that nobody has looked at since September.
      const ruleDays = daysSince(s.oldest_check, now);

      const sources = srcRows
        .filter(r => r.jurisdiction === j.slug)
        .map(r => ({ name: r.source_name || null, count: r.n }))
        .sort((a, b) => b.count - a.count);

      const parishes = p.parishes || 0;
      return {
        slug: j.slug,
        label: j.label,
        directory: j.directory || null,
        notes: j.notes,
        automation: j.automation,
        automationNote: automationNote(j),
        rerunnable: isRerunnable(j),
        parishScripts: j.parishScripts,
        scheduleScripts: j.scheduleScripts,
        scheduleSource: j.scheduleSource || null,

        parishes: {
          total: parishes,
          noWebsite: p.no_website || 0,
          noAddress: p.no_address || 0,
          verified: p.verified || 0,
          lastChecked: p.oldest_check || null,
          daysSinceChecked: parishDays,
          staleness: staleness(parishDays),
        },
        rules: {
          total: s.rules || 0,
          active: s.active_rules || 0,
          // The ratio docs/parish-ingestion.md calls a finding rather than a
          // shortfall: 8 of 135 Greek parishes publish a service time anywhere.
          parishesWithRules: s.parishes_with_rules || 0,
          parishesWithoutRules: Math.max(0, parishes - (s.parishes_with_rules || 0)),
          // Rules typed by hand in /admin cite nothing, and a re-run must leave
          // them alone — a scrape has nothing to say about a claim it did not
          // make.
          noSource: s.no_source || 0,
          sources,
          lastChecked: s.oldest_check || null,
          daysSinceChecked: ruleDays,
          staleness: s.rules ? staleness(ruleDays) : null,
        },
      };
    }));
  }));

  // ── proposals ──
  //
  // A refusal that offers to carry the ask. An editor who needs a parish
  // deleted has nowhere to put that request except some other channel, where it
  // arrives without the context that produced it; this keeps the ask, the exact
  // change and the reason together, and lets the owner act on it in one press.
  //
  // Anybody with a role may propose. Only an owner may decide — which is the
  // same boundary the three capabilities already draw, expressed once more.
  // `mine=1` returns THIS account's own asks whatever their status, which is
  // the only way a proposer ever learns the outcome: the default is open-only,
  // so the moment an owner decided one it vanished from the list — and
  // `decision_note` exists precisely because "a decline with no note is a
  // refusal the proposer cannot learn anything from". It was written and never
  // read by anybody.
  router.get('/api/admin/proposals', guarded(async ({ env, query, ...c }) => {
    const mine = query.get('mine') === '1';
    const status = query.get('status') || 'open';
    const r = mine
      ? await env.DB.prepare(
          `SELECT * FROM admin_proposals WHERE proposed_by = ? ORDER BY created_at DESC LIMIT 200`
        ).bind(c.who.identity || '').all().catch(() => ({ results: [] }))
      : await env.DB.prepare(
          `SELECT * FROM admin_proposals WHERE status = ? ORDER BY created_at DESC LIMIT 200`
        ).bind(status).all().catch(() => ({ results: [] }));

    const parishes = new Map(((await env.DB.prepare(
      "SELECT id, name FROM parishes").all().catch(() => ({ results: [] }))).results || [])
      .map(p => [p.id, p.name]));

    // Resolved per row rather than per table: a combine's subject is an event
    // and its targets are other parishes' events and rules, and there is no
    // point loading every one of those to describe the handful that are asked
    // about. Names come from the database as it is NOW — a sentence naming a
    // parish by the name it had a week ago describes something else.
    const rows = [];
    for (const row of (r.results || [])) {
      const payload = readPayload(row.payload);
      let subjectName = parishes.get(row.subject) || row.subject;
      let names = { transferTo: payload ? parishes.get(payload.transferTo) || payload.transferTo : null };
      if (row.capability === 'event.combine') {
        const ev = await combineHost(env.DB, row.subject).catch(() => null);
        // A gone event keeps its id, which is what tells the owner the ask has
        // gone stale rather than quietly reading as being about nothing. A
        // date of a service says its day (migration 041).
        subjectName = ev ? (ev.occurrence ? `${ev.title} on ${readableDate(ev.date)}` : ev.title) : `event ${row.subject}`;
        if (payload) names = { ...names, ...await combineNames(env.DB, payload) };
      }
      rows.push({ row, payload, subjectName, names });
    }

    return json(rows.map(({ row, payload, subjectName, names }) => {
      return {
        id: row.id,
        capability: row.capability,
        subject: row.subject,
        subjectName,
        payload,
        // Null when the row is unreadable — the list still renders, and that
        // one proposal simply cannot be approved.
        summary: payload
          ? describeProposal(row.capability, payload, { ...names, subject: subjectName })
          : null,
        reason: row.reason || null,
        status: row.status,
        proposedBy: row.proposed_by,
        createdAt: row.created_at,
        decidedBy: row.decided_by || null,
        decidedAt: row.decided_at || null,
        decisionNote: row.decision_note || null,
        // Whether the person reading this is the one who can act on it.
        mine: row.proposed_by === c.who.identity,
      };
    }));
  }));

  router.post('/api/admin/proposals', guarded(async (c) => {
    const { env, request } = c;
    const b = await readJson(request);

    // Proposing something you could simply do is a confusing dead end: the ask
    // would sit waiting for an owner to approve what the proposer could have
    // pressed themselves.
    //
    // 'event.combine' is not a capability — `can()` answers false for every
    // role, owner included — so the question there is not "may you" but "is
    // any of it out of your reach", answered below once the event is known.
    if (b.capability !== 'event.combine' && can(c.who.role, b.capability)) {
      return json({
        error: `You can do that yourself — no need to propose it.`,
        capability: b.capability,
      }, 400);
    }
    const v = validateProposal(b);
    if (!v.ok) return json({ error: v.error }, 400);

    if (b.capability === 'event.combine') {
      // The subject is an event, so the scope question is about the parish the
      // event belongs to: asking to combine somebody else's event is not an
      // ask, it is the thing they were refused wearing a different hat.
      const ev = await combineHost(env.DB, b.subject);
      if (!ev) return json({ error: 'That event no longer exists.' }, 404);
      const scoped = outOfScope(c, ev.parish_id);
      if (scoped) return scoped;
      // And if every target is already theirs, there is nothing to ask for.
      const split = await scopeSplit(c, ev, v.payload);
      if (!split.outside.length) {
        return json({
          error: 'You can do that yourself — no need to ask.',
          capability: b.capability,
        }, 400);
      }
    } else if (b.capability !== 'colors.edit') {
      // A parish contact may only propose about their own parishes, for the
      // same reason they may only edit them.
      const scoped = outOfScope(c, b.subject);
      if (scoped) return scoped;
    }

    const id = await insertProposal(env, {
      capability: b.capability, subject: b.subject, payload: v.payload, reason: b.reason,
    }, await editor(c));

    return json({ id, status: 'open' }, 201);
  }));

  // Withdraw your own. Not a decision — it is the proposer saying never mind,
  // and it needs no owner.
  router.post('/api/admin/proposals/:id/withdraw', guarded(async (c) => {
    const { env, params } = c;
    const row = await env.DB.prepare('SELECT * FROM admin_proposals WHERE id = ?')
      .bind(params.id).first();
    if (!row) return json({ error: 'Proposal not found' }, 404);
    if (!isOpen(row)) return json({ error: `That proposal is already ${row.status}.` }, 409);

    const who = await editor(c);
    if (row.proposed_by !== who && !can(c.who.role, 'people.manage')) {
      return json({ error: 'You can only withdraw your own proposals.' }, 403);
    }
    await env.DB.prepare(
      `UPDATE admin_proposals SET status='withdrawn', decided_by=?, decided_at=? WHERE id=?`
    ).bind(who, NOW(), params.id).run();
    return json({ id: Number(params.id), status: 'withdrawn' });
  }));

  router.post('/api/admin/proposals/:id/decide', guarded('people.manage', async (c) => {
    const { env, params, request } = c;
    const b = await readJson(request);
    const approve = b.decision === 'approve';
    if (!approve && b.decision !== 'decline') {
      return json({ error: "decision must be 'approve' or 'decline'." }, 400);
    }

    const row = await env.DB.prepare('SELECT * FROM admin_proposals WHERE id = ?')
      .bind(params.id).first();
    if (!row) return json({ error: 'Proposal not found' }, 404);
    if (!isOpen(row)) return json({ error: `That proposal is already ${row.status}.` }, 409);

    const who = await editor(c);
    const close = async (status, note) => {
      await env.DB.prepare(
        `UPDATE admin_proposals SET status=?, decided_by=?, decided_at=?, decision_note=? WHERE id=?`
      ).bind(status, who, NOW(), (note || '').trim() || null, params.id).run();
    };

    if (!approve) {
      await close('declined', b.note);
      return json({ id: Number(params.id), status: 'declined' });
    }

    // ── approving ──
    //
    // RE-VALIDATE EVERYTHING. This row may have been sitting for a week: the
    // parish could have been renamed, deleted, or given the very acronym being
    // asked for, and the transfer target could be gone. Trusting a stored
    // payload is how an approval quietly does something nobody asked for.
    const payload = readPayload(row.payload);
    if (!payload) return json({ error: 'This proposal is unreadable and cannot be approved.' }, 422);

    const applied = await applyProposal(env, row, payload, who);
    if (applied.error) return json({ error: applied.error }, applied.status || 409);

    await close('approved', b.note);
    return json({ id: Number(params.id), status: 'approved', ...applied });
  }));

  /** Carry out an approved proposal, re-checking the world as it is now. */
  async function applyProposal(env, row, payload, who) {
    const now = NOW();

    if (row.capability === 'event.combine') {
      // An event, or a date of a service (migration 041).
      const event = await combineHost(env.DB, row.subject);
      // A week is long enough for the event to have been deleted, and a
      // combine with nothing to combine into would write rows pointing at a
      // row that is gone.
      if (!event) return { error: parseInstanceId(row.subject) ? 'The service this was about no longer runs that day.' : 'The event this was about no longer exists.', status: 410 };

      // Every target re-checked against the database as it is now, for the
      // same reason an acronym's clash is checked here and not when the ask
      // was made: a parish can be deleted, and a rule can be deleted, while a
      // proposal waits. A target that has gone is dropped rather than failing
      // the approval — the rest of the ask is still what was wanted, and a
      // service that no longer exists does not need absorbing.
      const gone = [];
      const parishIds = [];
      for (const pid of payload.additive_parish_ids || []) {
        const p = await env.DB.prepare('SELECT id FROM parishes WHERE id = ?').bind(pid).first();
        if (p) parishIds.push(pid); else gone.push(pid);
      }
      const targetIds = [];
      for (const rid of payload.replaced_event_ids || []) {
        const inst = parseInstanceId(rid);
        const found = inst
          ? await env.DB.prepare('SELECT id FROM schedules WHERE id = ?').bind(inst.scheduleId).first()
          : await env.DB.prepare('SELECT id FROM events WHERE id = ?').bind(rid).first();
        if (found) targetIds.push(rid); else gone.push(rid);
      }

      // Written as the DECIDER, whose role is owner — so the scope split that
      // refused the proposer does not run, which is the whole point of their
      // having asked. `writeCombine` takes the target state directly for the
      // same reason: applyEscalation's job is deciding whether somebody may,
      // and that has just been decided by a person.
      await writeCombine(env.DB, event, {
        parishes: new Set(parishIds.filter(pid => pid !== event.parish_id)),
        ints: new Set(targetIds.filter(r => !parseInstanceId(r)).map(Number)),
        synths: new Set(targetIds.filter(r => parseInstanceId(r)).map(String)),
        approve: false,
      });
      return { applied: 'combined', dropped: gone.length ? gone : undefined };
    }

    if (row.capability === 'colors.edit') {
      if (!HEX.test(payload.color)) return { error: 'That is no longer a valid colour.' };
      if (!JURISDICTIONS.has(row.subject)) return { error: `${row.subject} is not a jurisdiction.` };
      await env.DB.prepare(
        `INSERT INTO jurisdiction_colors (jurisdiction, color) VALUES (?,?)
         ON CONFLICT(jurisdiction) DO UPDATE SET color = excluded.color,
           updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`
      ).bind(row.subject, payload.color).run();
      return { applied: 'colour changed' };
    }

    const parish = await env.DB.prepare('SELECT id, name FROM parishes WHERE id = ?')
      .bind(row.subject).first();
    if (!parish) return { error: 'That parish no longer exists.', status: 410 };

    if (row.capability === 'parish.acronym') {
      // The clash check deliberately happens HERE and not when the proposal was
      // made: another parish may have taken that acronym in the meantime, and
      // the reserved-slug list can change with a deploy.
      const conflict = await acronymConflict(env.DB, payload.acronym, row.subject);
      if (conflict) return { error: `Cannot approve: ${conflict}` };
      await env.DB.prepare(
        'UPDATE parishes SET acronym = ?, updated_at = ?, updated_by = ? WHERE id = ?'
      ).bind(payload.acronym || null, now, who, row.subject).run();
      return { applied: 'acronym changed' };
    }

    // parish.delete
    const { n: eventCount } = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM events WHERE parish_id = ?').bind(row.subject).first();
    const stmts = [];
    if (payload.disposition === 'transfer') {
      const target = await env.DB.prepare('SELECT id FROM parishes WHERE id = ?')
        .bind(payload.transferTo).first();
      if (!target) return { error: 'The parish those events were to move to no longer exists.' };
      stmts.push(env.DB.prepare('UPDATE events SET parish_id = ? WHERE parish_id = ?')
        .bind(payload.transferTo, row.subject));
      stmts.push(env.DB.prepare('UPDATE schedules SET parish_id = ? WHERE parish_id = ?')
        .bind(payload.transferTo, row.subject));
    } else {
      stmts.push(env.DB.prepare('DELETE FROM events WHERE parish_id = ?').bind(row.subject));
    }
    stmts.push(env.DB.prepare('DELETE FROM schedules WHERE parish_id = ?').bind(row.subject));
    stmts.push(env.DB.prepare('DELETE FROM parishes WHERE id = ?').bind(row.subject));
    await env.DB.batch(stmts);
    return { applied: 'parish deleted', events: eventCount };
  }

  // ── overrides ──
  //
  // WHAT THIS EXISTS FOR. Every exception to the rhythm is a row in
  // schedule_overrides — this Sunday cancelled, moved to 10am, combined with the

  // cathedral — and nothing anywhere listed them. There was no way to answer
  // "what have we cancelled", no way to find a tombstone set by mistake, and no
  // way to see what the machine decided on its own: applyTombstones writes
  // cancellations from ABSENCE, which is the most consequential thing in this
  // codebase that happens without anybody pressing a button.
  //
  // `source` is what tells those apart. A human edit writes 'human'; a scrape
  // writes the adapter's own id. Both are shown, because a person looking for a
  // wrong cancellation does not know in advance which kind it is.
  router.get('/api/admin/overrides', guarded(async ({ env, query, ...c }) => {
    // Default to a window around now rather than the whole table: the useful
    // question is almost always "what is in force", and a cancellation from
    // 2024 is history rather than something to act on.
    const from = query.get('from') || new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
    const to = query.get('to') || new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);

    const r = await env.DB.prepare(
      `SELECT o.*, s.title AS schedule_title, s.start_time, s.day_of_week,
              s.parish_id, p.name AS parish_name, p.timezone
       FROM schedule_overrides o
       JOIN schedules s ON o.schedule_id = s.id
       JOIN parishes p ON s.parish_id = p.id
       WHERE o.occurrence_date BETWEEN ? AND ?
       ORDER BY o.occurrence_date, s.start_time`
    ).bind(from, to).all();

    const rows = (r.results || [])
      // A parish contact sees their own parishes here too, for the same reason
      // the other lists are scoped: it is their parish's exceptions they are
      // responsible for.
      .filter(row => mayTouchParish(c.who, row.parish_id))
      .map(row => ({
        id: row.id,
        scheduleId: row.schedule_id,
        // The synthetic id the public site addresses an occurrence by, so the
        // panel can link straight at the card rather than describing where it is.
        instanceId: `${row.schedule_id}:${row.occurrence_date}`,
        date: row.occurrence_date,
        kind: row.kind,
        note: row.note || null,
        // 'human', or the adapter id that wrote it. The distinction is the
        // whole point of the list.
        source: row.source,
        byMachine: row.source !== 'human',
        updatedBy: row.updated_by || null,
        updatedAt: row.updated_at || null,
        createdAt: row.created_at,
        parishId: row.parish_id,
        parishName: row.parish_name,
        title: row.schedule_title,
        startTime: row.start_time,
        // Only the patches that actually say something, so the panel can render
        // "10:00 instead of 09:00" without inspecting fourteen null columns.
        patch: Object.fromEntries(Object.entries({
          title: row.patch_title,
          start_time: row.patch_start_time,
          end_time: row.patch_end_time,
          event_type: row.patch_event_type,
          languages: row.patch_languages,
          feast: row.patch_feast,
          description: row.patch_description,
          location_override: row.patch_location_override,
          location_parish_id: row.patch_location_parish_id,
        }).filter(([, v]) => v != null && v !== '')),
        // An event's id, or the date of a service it is held at (migration 041).
        combinedIntoEventId: row.combined_into_event_id
          || (row.combined_into_schedule_id != null ? `${row.combined_into_schedule_id}:${row.combined_into_date}` : null),
      }));

    return json({ from, to, overrides: rows });
  }));

  // Undo one.
  //
  // Deleting the row IS the undo: the lens projects from rules, so removing an
  // exception restores whatever the rule always said. Nothing to regenerate.
  router.delete('/api/admin/overrides/:id', guarded('override.edit', async (c) => {
    const { env, params } = c;
    const row = await env.DB.prepare(
      `SELECT o.id, s.parish_id FROM schedule_overrides o
       JOIN schedules s ON o.schedule_id = s.id WHERE o.id = ?`
    ).bind(params.id).first();
    if (!row) return json({ error: 'Override not found' }, 404);
    const scoped = outOfScope(c, row.parish_id);
    if (scoped) return scoped;

    await env.DB.prepare('DELETE FROM schedule_overrides WHERE id = ?').bind(params.id).run();
    return json({ id: Number(params.id), removed: true });
  }));

  // ── adapters ──

  // `pending` is why the panel can say "this cannot run" before you click Run,
  // instead of letting you discover it from a failed run's error message.
  router.get('/api/admin/adapters', guarded(async ({ env }) => {
    const pacing = await adapterPacing(env.DB);
    const now = Date.now();
    const today = new Date().toISOString().slice(0, 10);
    const overrides = await pdfSourceOverrides(env.DB);

    // The last run of ANY status, which is not what pacing tracks — pacing
    // measures from the last SUCCESS so a broken adapter retries soon. Here the
    // question is different: is the file in R2 newer than our last attempt to
    // read it, whatever that attempt did?
    const { results: lastRuns = [] } = await env.DB.prepare(
      `SELECT adapter_id, MAX(started_at) AS last_run FROM adapter_runs GROUP BY adapter_id`
    ).all();
    const lastRunById = new Map(lastRuns.map(r => [r.adapter_id, r.last_run]));

    // One R2 read per PDF adapter, in parallel. These are admin-only requests
    // over a handful of small objects; pdfSourceStatus never throws, so a bad
    // object costs one card its detail rather than the whole list.
    const sources = new Map(await Promise.all(
      ADAPTERS.filter(a => a.sourceType === 'parish-pdf').map(async (a) => {
        // The EFFECTIVE source: the file's URL, or whatever /admin changed it
        // to. applyOverride returns a copy — PDF_SOURCES is module state shared
        // across every request in the isolate and must not be written to.
        const resolved = applyOverride(a.source, overrides);
        const status = await pdfSourceStatus(env.ASSETS_BUCKET, resolved, today);
        return [a.id, {
          ...status,
          sourceKey: a.source.key,
          // What the next fetch will ask for, which is not necessarily what
          // the last one did — the extracted document reports that separately.
          willFetch: resolved.sourceUrl,
          overridden: resolved.overridden,
          overrideUpdatedAt: resolved.overrideUpdatedAt || null,
          overrideUpdatedBy: resolved.overrideUpdatedBy || null,
          // The file's own value, so a reset has something to say.
          fileUrl: a.source.sourceUrl,
          followsIndex: !!a.source.indexUrl,
        }];
      })
    ));

    return json(ADAPTERS.map(a => {
      const setting = pacing.setting(a.id);
      const source = sources.get(a.id) || null;
      return {
        id: a.id, parishId: a.parishId, sourceType: a.sourceType, schedule: a.schedule,
        pending: PENDING_PARISHES.get(a.id) || null,
        // No row means enabled at the default. Absence should never be the
        // thing that stops a scrape happening.
        enabled: setting ? setting.enabled === 1 : true,
        intervalMinutes: setting?.interval_minutes ?? DEFAULT_INTERVAL_MINUTES,
        next: isDue(setting, pacing.lastSuccess(a.id), now).why,
        // What the parish's FILE says, as opposed to what our last read of it
        // said. Null for an adapter that does not read a file.
        source,
        // The Blacktown case: a card reporting a failure that a later
        // extraction has already overtaken. Computed here rather than in the
        // browser so the comparison lives with its test.
        sourceNewerThanRun: source?.present
          ? fileIsNewerThanRun(source.fetchedAt, lastRunById.get(a.id))
          : false,
      };
    }));
  }));

  // ── a PDF parish's source URL ──
  //
  // The one thing about a PDF source that /admin may change. Same contract as
  // the jurisdiction colours: absence means the file's value, a PUT writes an
  // override, a DELETE removes it and the file's URL comes back. Changing this
  // takes effect on the next extraction, not the next adapter run, because it
  // is the Action that does the fetching.
  router.put('/api/admin/pdf-sources/:key', guarded('adapter.source', async (c) => {
    const { env, params, request } = c;
    const adapter = ADAPTERS.find(a => a.source?.key === params.key);
    if (!adapter) return json({ error: 'No PDF source with that key' }, 404);

    const b = await readJson(request);
    const url = typeof b.source_url === 'string' ? b.source_url.trim() : '';
    if (!isHttpUrl(url)) {
      return json({ error: 'source_url must be an http or https URL.', field: 'source_url' }, 400);
    }

    // Setting it back to what the file already says is a reset, not an
    // override. Otherwise the row would sit there claiming somebody changed
    // something, and a later edit to pdf-sources.mjs would be silently ignored
    // in favour of a row that agrees with its old value.
    if (url === adapter.source.sourceUrl) {
      await env.DB.prepare('DELETE FROM pdf_source_overrides WHERE source_key = ?')
        .bind(params.key).run();
      return json({ key: params.key, source_url: url, overridden: false });
    }

    const who = await adminIdentity(c);
    await env.DB.prepare(
      `INSERT INTO pdf_source_overrides (source_key, source_url, updated_by)
       VALUES (?,?,?)
       ON CONFLICT(source_key) DO UPDATE SET
         source_url = excluded.source_url,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`
    ).bind(params.key, url, who).run();

    return json({ key: params.key, source_url: url, overridden: true, updated_by: who });
  }));

  router.delete('/api/admin/pdf-sources/:key', guarded('adapter.source', async ({ env, params }) => {
    const adapter = ADAPTERS.find(a => a.source?.key === params.key);
    if (!adapter) return json({ error: 'No PDF source with that key' }, 404);
    await env.DB.prepare('DELETE FROM pdf_source_overrides WHERE source_key = ?')
      .bind(params.key).run();
    return json({ key: params.key, source_url: adapter.source.sourceUrl, overridden: false });
  }));

  // The state of the extraction workflow itself — the half of a PDF parish's
  // pipeline that /admin could not see at all. Separate from the adapter list
  // because it is one call to GitHub for every PDF adapter rather than one
  // each, and because a card should still render when GitHub is unreachable.
  router.get('/api/admin/pdf-workflow', guarded(async ({ env }) =>
    json(await recentExtractionRuns(env))));

  // Go and look at the parish's website again.
  //
  // THE DISTINCTION THIS ENDPOINT EXISTS FOR. `/run` re-reads an R2 object; it
  // cannot make that object newer, because only the Action writes it. So a card
  // warning "out of dates" had exactly one button and it was the wrong one.
  // This is the right one.
  router.post('/api/admin/adapters/:id/refresh-source', guarded('adapter.run', async ({ env, params }) => {
    const adapter = getAdapter(params.id);
    if (!adapter) return json({ error: 'Adapter not found' }, 404);
    if (adapter.sourceType !== 'parish-pdf' || !adapter.source?.key) {
      return json({
        error: 'This adapter reads its source directly, so there is nothing to re-fetch. Use Run now.',
      }, 400);
    }

    const r = await dispatchExtraction(env, adapter.source.key);
    if (r.started) return json({ started: true, dispatchUrl: r.dispatchUrl }, 202);

    // 501 when the deployment simply has no token: that is a configuration
    // gap, not a bad request, and the panel turns it into a link rather than
    // an error. A genuine refusal from GitHub is a 502 — we asked and were
    // turned down.
    return json({ error: r.error, configured: r.configured, dispatchUrl: r.dispatchUrl },
      r.configured ? 502 : 501);
  }));

  // Pacing lives in the database because a Cron Trigger cannot be changed by
  // the Worker that it fires. wrangler.toml ticks hourly; this decides what an
  // hour is allowed to do.
  const MIN_INTERVAL = 60;      // the heartbeat — asking for less has no effect
  const MAX_INTERVAL = 20160;   // a fortnight; past that, the adapter is off

  router.patch('/api/admin/adapters/:id/settings', guarded('adapter.pace', async ({ env, params, request }) => {
    if (!getAdapter(params.id)) return json({ error: 'Adapter not found' }, 404);
    const b = await readJson(request);

    let interval;
    if (b.intervalMinutes !== undefined) {
      interval = Number(b.intervalMinutes);
      if (!Number.isInteger(interval) || interval < MIN_INTERVAL || interval > MAX_INTERVAL) {
        return json({ error: `intervalMinutes must be between ${MIN_INTERVAL} and ${MAX_INTERVAL}` }, 400);
      }
    }
    if (b.enabled === undefined && interval === undefined) {
      return json({ error: 'enabled or intervalMinutes is required' }, 400);
    }

    const row = await env.DB.prepare(
      'SELECT enabled, interval_minutes FROM adapter_settings WHERE adapter_id = ?'
    ).bind(params.id).first();

    const enabled = b.enabled === undefined ? (row ? row.enabled : 1) : (b.enabled ? 1 : 0);
    const minutes = interval ?? (row ? row.interval_minutes : DEFAULT_INTERVAL_MINUTES);

    await env.DB.prepare(
      `INSERT INTO adapter_settings (adapter_id, enabled, interval_minutes)
       VALUES (?,?,?)
       ON CONFLICT(adapter_id) DO UPDATE SET
         enabled = excluded.enabled,
         interval_minutes = excluded.interval_minutes,
         updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`
    ).bind(params.id, enabled, minutes).run();

    const pacing = await adapterPacing(env.DB);
    return json({
      id: params.id,
      enabled: enabled === 1,
      intervalMinutes: minutes,
      next: isDue(pacing.setting(params.id), pacing.lastSuccess(params.id), Date.now()).why,
    });
  }));

  router.post('/api/admin/adapters/:id/run', guarded('adapter.run', async ({ env, params }) => {
    const adapter = getAdapter(params.id);
    if (!adapter) return json({ error: 'Adapter not found' }, 404);
    try {
      return json({ status: 'success', ...(await runAdapter(adapter, env)) });
    } catch (err) {
      return json({ status: 'failed', error: err.message }, 500);
    }
  }));
}
