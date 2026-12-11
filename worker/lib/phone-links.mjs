// A phone on WhatsApp, linked to an account, and what it sent before it was.
//
// WHY THIS FILE. An editor forwarded posters for a week from a phone nobody
// had linked (Kevin, 11 Dec 2026). Each became a suggestion, which they
// could not publish, and the test number could not reply to say why: it
// answers only phones on Meta's allowed list. They were signed in all along. Nothing links a phone by its number: a WhatsApp
// message names a phone and no browser, so any match would be a guess, and a
// wrong one drafts a stranger's posters as you. So the person proves both
// halves, the account (Access) and the phone, and is asked at both ends:
//
//   * ON THE SITE: the account menu's Link WhatsApp, or "This is my phone" on
//     a suggestion the phone sent, shows a code for the phone to send
//     (routes/ingest.mjs). The card names the account it links to, and turns
//     to Linked by itself, since the reply may never come.
//   * ON THE PHONE: the reply to a phone nobody linked carries a link to the
//     site, `/?wa=<token>`. Opened and signed in, it asks "Link +61 4•• ••• 469
//     to you@example.org?" (routes/admin.mjs POST /api/admin/whatsapp/claim).
//     Only the phone was sent the link. This one needs replies to reach
//     people, so it waits on a real number.
//
// THE LINK'S TOKEN is a row of whatsapp_codes under the phone's own identity,
// `wa:61412345678`, as its suggestions are filed (lib/whatsapp.mjs
// phoneIdentity). An account's code is six digits for 15 minutes; a phone's
// token is 32 hex digits for a day. The two never meet: a code is the only
// words of a message, and no message is 32 hex digits. One per phone, the
// live one reused while it has an hour left, so every reply in a day carries
// the same link; used once, and gone the moment the phone is linked either
// way. No migration: the table already says whose a code is.
//
// WHAT IT SENT BEFORE. Linked, its open suggestions of an event, at parishes
// the account may add events to, become the account's drafts, unopened, so
// they wait on its home page and the parish's + as a forward does. Each is
// read again, whole, on the queue where there is one: a suggestion keeps the
// read's first event only, and a draft every one (a parish's Nativity series
// printed three dates; the suggestion kept the first, already past). With no
// queue (a Preview, the tests) it keeps the suggestion's one card, as Start
// a draft does. A suggested change stays a suggestion: it is a message to
// whoever keeps the parish, and they can still read it.

import { phoneIdentity, phoneOfIdentity, newSecret } from './whatsapp.mjs';
import { createDraft, getDraft, validateCard } from './drafts.mjs';
import { cardFromSuggestion, imagesOf, ensureSuggestionsTable, POSTER_DAILY_LIMIT } from './suggestions.mjs';
import { posterValue } from './poster-range.mjs';
import { canQueue, handOffDraftRead } from './read-queue.mjs';
import { resolveRole, can, mayTouchParish } from './roles.mjs';
import { readSecret } from './secrets.mjs';

// ── a phone the owner knows ──
//
// Until the number is a real one, its replies reach only Meta's allowed
// list, so the link in a reply reaches nobody (Kevin, 11 Dec 2026: "before I
// get a real number, I need a way to match numbers that I know to my
// users"). The owner, who keeps People, links a phone to a person there, or
// from a suggestion it sent ("Whose phone?" in Notifications): the same
// link, and the same drafts from what it sent, as the person's own.

/**
 * A number as somebody typed it, as WhatsApp sends it: digits, country code
 * first. "0411 329 469" is Australian, as it is written there; any other
 * country is typed with its "+" (or "00").
 */
export function phoneTyped(typed) {
  const t = String(typed || '').trim();
  let d = t.replace(/[^\d]/g, '');
  if (!t.startsWith('+')) {
    if (d.startsWith('00')) d = d.slice(2);
    else if (d.startsWith('0')) d = `61${d.slice(1)}`;
  }
  return /^[1-9]\d{7,14}$/.test(d) ? d : null;
}

/** "+61 411 329 469": a phone in full, for the owner, who typed it. */
export function phoneShown(phone) {
  const d = String(phone || '').replace(/[^\d]/g, '');
  const au = /^61(4\d{2})(\d{3})(\d{3})$/.exec(d);
  return au ? `+61 ${au[1]} ${au[2]} ${au[3]}` : d ? `+${d}` : '';
}

/** How long the link in a reply works. */
export const TOKEN_HOURS = 24;

const iso = (t = Date.now()) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Thirty-two hex digits: what a reply's link carries, and nothing else is. */
export const isToken = (t) => /^[0-9a-f]{32}$/.test(String(t || ''));

/** The reply's link: the home page, which asks once it is signed in. */
export const tokenUrl = (origin, token) => `${origin}/?wa=${token}`;

/**
 * The token for a reply to this phone: its live one while that has an hour
 * left, so a day's replies share a link, or a new one.
 */
export async function phoneToken(db, phone) {
  const id = phoneIdentity(phone);
  const live = await db.prepare('SELECT code FROM whatsapp_codes WHERE email = ? AND expires_at > ?')
    .bind(id, iso(Date.now() + 3600e3)).first();
  if (live && isToken(live.code)) return live.code;
  const row = await db.prepare(
    `INSERT INTO whatsapp_codes (code, email, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at RETURNING code`
  ).bind(newSecret(), id, iso(Date.now() + TOKEN_HOURS * 3600e3)).first();
  return row ? row.code : null;
}

/** The phone a live token is for, or null. */
export async function phoneOfToken(db, token) {
  if (!isToken(token)) return null;
  const row = await db.prepare('SELECT email FROM whatsapp_codes WHERE code = ? AND expires_at >= ?')
    .bind(token, iso()).first();
  return row ? phoneOfIdentity(row.email) : null;
}

/** The token, used: its phone, or null when it had run out or been used. */
export async function takeToken(db, token) {
  if (!isToken(token)) return null;
  const row = await db.prepare(
    "DELETE FROM whatsapp_codes WHERE code = ? AND expires_at >= ? AND email LIKE 'wa:%' RETURNING email"
  ).bind(token, iso()).first();
  return row ? phoneOfIdentity(row.email) : null;
}

/**
 * The phone, linked to the account, and what it suggested made its drafts.
 * Linked again to another account, it is that one's from now on: the code
 * came from the phone. `name` is the one WhatsApp has for it.
 *
 * @returns {Promise<{ drafts: {id: number, parish_id: string}[] }>}
 */
export async function linkPhoneTo(env, { phone, email, name = null }) {
  const db = env.DB;
  await db.batch([
    db.prepare(
      `INSERT INTO whatsapp_links (phone, email, name) VALUES (?, ?, ?)
       ON CONFLICT(phone) DO UPDATE SET email = excluded.email, name = COALESCE(excluded.name, whatsapp_links.name),
         linked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`
    ).bind(phone, email, name),
    // A reply's link, if it had one: there is nothing left for it to link.
    db.prepare('DELETE FROM whatsapp_codes WHERE email = ?').bind(phoneIdentity(phone)),
  ]);
  return { drafts: await adoptSuggestions(env, { phone, email }) };
}

/**
 * What the phone suggested before it was linked, that the account may draft:
 * its open suggested events at parishes the account may add events to.
 */
export async function adoptable(db, who, phone) {
  if (!can(who.role, 'event.edit')) return [];
  await ensureSuggestionsTable(db);
  const rows = (await db.prepare(
    "SELECT * FROM parish_suggestions WHERE email = ? AND status = 'open' AND kind = 'event' ORDER BY id"
  ).bind(phoneIdentity(phone)).all()).results || [];
  return rows.filter(s => mayTouchParish(who, s.parish_id));
}

/** Those suggestions, each the account's draft now, read again whole where it can be. */
async function adoptSuggestions(env, { phone, email }) {
  const db = env.DB;
  const who = await resolveRole(db, email, { bootstrap: env.AGORA_DEV_ADMIN === 'true' });
  const open = await adoptable(db, who, phone);
  if (!open.length) return [];
  const reread = canQueue(env) && !!(await readSecret(env.ANTHROPIC_API_KEY));
  const out = [];
  for (const [i, s] of open.entries()) {
    // Each read is paid for: a phone's day of them at most, as it had.
    const r = await draftFromSuggestion(env, s, {
      createdBy: email, seen: false, reread: reread && i < POSTER_DAILY_LIMIT,
      note: 'Their phone was linked to their account, and this became their draft.',
    }).catch(e => {
      console.error(`[whatsapp] suggestion ${s.id} to a draft: ${e && (e.stack || e.message)}`);
      return { ok: false };
    });
    if (r.ok) out.push({ id: r.draft.id, parish_id: r.draft.parish_id });
  }
  return out;
}

/**
 * A suggested event, as a draft: the same draft "+ Event" starts, holding the
 * parish's local wall clock, which a person then checks and publishes. The
 * suggestion is done once the draft exists, and hands it its poster.
 *
 * Sent on WhatsApp alone, it opens as a forwarded poster does: their words in
 * the editor's WhatsApp box, read again with the poster, rather than poured
 * into the event's description.
 *
 * @param {object} o
 * @param {string}  o.createdBy  whose draft it is
 * @param {boolean} [o.seen]     opened already (Start a draft: whoever pressed it is looking at it)
 * @param {boolean} [o.reread]   read its poster again, whole, on the queue, rather than keep the suggestion's one card
 * @param {string}  [o.note]     the suggestion's decision note
 * @returns {Promise<{ok: true, draft: object}|{ok: false, error: string, field?: string}>}
 */
export async function draftFromSuggestion(env, s, { createdBy, seen = true, reread = false, note = 'Started a draft from it.' }) {
  const db = env.DB;
  const onWhatsapp = !!phoneOfIdentity(s.email);
  const sp = await db.prepare(
    'SELECT poster_path FROM suggestion_posters WHERE suggestion_id = ? AND poster_path IS NOT NULL'
  ).bind(s.id).first();
  // A forward's pictures, all of them, are the draft's gallery (public/shared/posters.js).
  const poster = posterValue([...(sp ? [sp.poster_path] : []), ...imagesOf(s)]);
  // Read again, the poster fills the draft as a forward's does, from nothing.
  const fresh = reread && !!poster;
  let id;
  if (fresh) {
    id = (await db.prepare('INSERT INTO drafts (parish_id, created_by) VALUES (?, ?) RETURNING id')
      .bind(s.parish_id, createdBy).first()).id;
  } else {
    const v = validateCard(onWhatsapp ? { ...cardFromSuggestion(s), description: s.link || null } : cardFromSuggestion(s));
    if (!v.ok) return v;
    id = (await createDraft(db, { parishId: s.parish_id, createdBy, card: v.patch })).id;
  }
  // Its poster goes with it, and is the draft's from now on. The suggestion
  // lets go of it, so a draft discarded later takes the poster with it
  // rather than leaving it to nobody.
  if (poster || onWhatsapp) {
    await db.batch([
      db.prepare(
        `UPDATE drafts SET poster_path = ?, images = ?, source = ?, message_text = ?, sender_name = ?,
           seen_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`
      ).bind(poster, null,
        onWhatsapp ? 'whatsapp' : null, onWhatsapp ? s.body : null, onWhatsapp ? s.name : null,
        // Started by hand it is open in front of them: not one for the + badge.
        onWhatsapp && seen ? iso() : null, id),
      db.prepare('UPDATE suggestion_posters SET poster_path = NULL WHERE suggestion_id = ?').bind(s.id),
      db.prepare('UPDATE parish_suggestions SET images = NULL WHERE id = ?').bind(s.id),
    ]);
  }
  await db.prepare(
    `UPDATE parish_suggestions SET status = 'done', decided_by = ?, decided_at = ?, decision_note = ?, draft_id = ?
     WHERE id = ?`
  ).bind(createdBy, iso(), note, id, s.id).run();
  if (fresh) await handOffDraftRead(env, id);
  return { ok: true, draft: await getDraft(db, id) };
}
