// Agora's WhatsApp number: what the Cloud API sends us, and what we send back.
//
// Parishes announce on WhatsApp — a poster, and its words in the caption or
// in a message beside it. Copying the image into the editor and then the
// words is two trips (Kevin, 6 Nov 2026); forwarding the post to Agora's
// number is one. routes/ingest.mjs turns what arrives into a draft at the
// sender's parish — or, from a phone nobody has linked, a suggestion to
// whoever keeps the parish (Kevin, 6 Nov 2026: WhatsApp alone, no email);
// this file is everything about WhatsApp it needs, kept apart so the tests
// can drive it with a fake Graph API.
//
// Meta's Cloud API (developers.facebook.com/docs/whatsapp/cloud-api):
//   * a webhook: GET to verify it once (hub.verify_token), then a POST per
//     event, signed with the app secret (X-Hub-Signature-256);
//   * an image arrives as a media id, fetched in two steps with the token;
//   * a reply inside 24 hours of their message is a free "service" message.
//
// The phone is WhatsApp's wa_id: digits, country code first, no "+".
// docs/adapters.md ("door 1") and docs/people-and-access.md have the why.

import { PDF_TYPE } from './poster-read.mjs';
import eventChecks from '../../public/shared/event-checks.js';

export const GRAPH = 'https://graph.facebook.com/v23.0';

/** What a forwarded image can be, for the reader (routes/admin.mjs POSTER_TYPES). */
export const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
/** The reader's own limit. WhatsApp sends images far under it. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/**
 * A PDF forwarded as a poster: a parish's programme or bulletin, which is read
 * as the PDF itself (poster-read.mjs) — every page, its words as written
 * rather than a photograph of them. The editor turns its pages into the
 * poster's picture when the draft is opened (docs/editing.md).
 */
export { PDF_TYPE };
/**
 * The most a PDF may be. The reader's request takes 32 MB, and base64 makes
 * 15 MB 20 (READ_BYTES). WhatsApp takes documents up to 100 MB; a parish's
 * programme is a few hundred KB, a phone's scan of one a few MB.
 */
export const MAX_PDF_BYTES = 15 * 1024 * 1024;
/** The file a poster is kept as in R2: a picture's, or a PDF's. */
export const posterExt = (mediaType) => IMAGE_TYPES[mediaType] || (mediaType === PDF_TYPE ? 'pdf' : null);
/** Drafts one phone may make in a day. */
export const DAILY_LIMIT = 30;
/** How long a link code lasts. */
export const CODE_MINUTES = 15;
/**
 * How long the Suggest dialog's code waits to be sent from the phone: long
 * enough to find WhatsApp, or the phone itself when the page is on a laptop.
 */
export const TICKET_MINUTES = 30;
/** Codes the Suggest dialog may hand one address in an hour (the dialog is outside Access). */
export const TICKETS_PER_HOUR = 10;
/** A poster and a text this close together (seconds, each to the next) were sent as one. */
export const GROUP_GAP_S = 5;
/**
 * Pictures in one read. A forward of more is read in runs of this many: one
 * read of several posters makes a draft of each (draft-read.mjs `split`),
 * but one poster over several pictures is joined side by side by the editor,
 * which past six is too small to read.
 */
export const MAX_PICTURES = 6;
/**
 * The most picture bytes sent to the reader at once. Its request takes 32 MB,
 * and base64 makes 15 MB 20. WhatsApp's pictures are a few hundred KB, so
 * this only ever leaves out a picture sent as a large file; it stays on the
 * draft and is in the poster the editor joins.
 */
export const READ_BYTES = 15 * 1024 * 1024;
/** A text this soon after a draft from the same phone (seconds) is added to it. */
export const LATE_TEXT_S = 120;
/** How long received messages are kept. */
const KEEP_DAYS = 30;

/**
 * The tables, made on first use as well as by migration 036 — the same
 * belt-and-braces as drafts.mjs. Identical DDL to d1/schema.sql; the test
 * compares them.
 */
export const WHATSAPP_DDL = [
  `CREATE TABLE IF NOT EXISTS whatsapp_links (
  phone      TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  name       TEXT,
  linked_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
)`,
  'CREATE INDEX IF NOT EXISTS idx_whatsapp_links_email ON whatsapp_links(email)',
  `CREATE TABLE IF NOT EXISTS whatsapp_codes (
  code       TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id          TEXT PRIMARY KEY,
  phone       TEXT NOT NULL,
  type        TEXT NOT NULL,
  body        TEXT,
  media_id    TEXT,
  media_type  TEXT,
  sent_at     INTEGER NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  draft_id    INTEGER,
  outcome     TEXT,
  suggestion_id INTEGER
)`,
  'CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone ON whatsapp_messages(phone, sent_at)',
  `CREATE TABLE IF NOT EXISTS whatsapp_tickets (
  code          TEXT PRIMARY KEY,
  secret        TEXT NOT NULL UNIQUE,
  parish_id     TEXT NOT NULL,
  about         TEXT,
  body          TEXT,
  name          TEXT,
  poster_path   TEXT,
  ip            TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  expires_at    TEXT NOT NULL,
  phone         TEXT,
  suggestion_id INTEGER,
  outcome       TEXT,
  event_id      TEXT
)`,
  'CREATE INDEX IF NOT EXISTS idx_whatsapp_tickets_ip ON whatsapp_tickets(ip, created_at)',
];

// A column a table got later (038: the suggestion a message went into; 046:
// the event a held suggestion was made from) is
// looked for and added when a database made before the migration lacks it —
// CREATE TABLE IF NOT EXISTS adds none — as drafts.mjs does for its own, so a
// deploy ahead of the migration still reads every message.
const LATER_COLUMNS = { whatsapp_messages: { suggestion_id: 'INTEGER' }, whatsapp_tickets: { event_id: 'TEXT' } };
const ensured = new WeakSet();
export async function ensureWhatsappTables(db) {
  if (ensured.has(db)) return;
  await db.batch(WHATSAPP_DDL.map(sql => db.prepare(sql)));
  await addLaterColumns(db, LATER_COLUMNS);
  ensured.add(db);
}

/** Columns added since a table was made, added where missing: a read first, so the usual answer is a query that works. */
export async function addLaterColumns(db, tables) {
  for (const [table, cols] of Object.entries(tables)) {
    try {
      await db.prepare(`SELECT ${Object.keys(cols).join(', ')} FROM ${table} LIMIT 0`).all();
    } catch {
      const have = new Set(((await db.prepare(`PRAGMA table_info(${table})`).all()).results || []).map(c => c.name));
      for (const [c, type] of Object.entries(cols)) {
        if (!have.has(c)) await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${c} ${type}`).run();
      }
    }
  }
}

/** What the number needs to work. Null when any of it is missing: the feature is off. */
export async function whatsappConfig(env, readSecret) {
  const [token, appSecret, verifyToken] = await Promise.all([
    readSecret(env.WHATSAPP_TOKEN), readSecret(env.WHATSAPP_APP_SECRET), readSecret(env.WHATSAPP_VERIFY_TOKEN),
  ]);
  const phoneNumberId = String(env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const number = String(env.WHATSAPP_NUMBER || '').replace(/[^\d]/g, '');
  // WHATSAPP_GRAPH_URL is for `wrangler dev` against a local stand-in
  // (scripts/mock-whatsapp.mjs), as ANTHROPIC_BASE_URL is for the reader.
  const graph = String(env.WHATSAPP_GRAPH_URL || GRAPH).replace(/\/+$/, '');
  return { token, appSecret, verifyToken, phoneNumberId, number, graph,
    ready: !!(token && appSecret && verifyToken && phoneNumberId && number) };
}

// ── the webhook ──

const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/**
 * Is this POST from Meta? X-Hub-Signature-256 is "sha256=" and the HMAC of
 * the raw body under the app secret. Compared in constant time.
 */
export async function verifySignature(secret, raw, header) {
  const want = /^sha256=([0-9a-f]{64})$/i.exec(String(header || '').trim());
  if (!secret || !want) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const body = typeof raw === 'string' ? new TextEncoder().encode(raw) : raw;
  const got = hex(await crypto.subtle.sign('HMAC', key, body));
  const a = want[1].toLowerCase();
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= a.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

/**
 * The messages in a webhook POST, flattened: one per message, for our number
 * only. Status updates (sent, delivered, read) carry no messages and give none.
 *
 * @returns {Array<{id, from, name, type, text, mediaId, mediaType, filename, forwarded, sentAt}>}
 *   `type` is WhatsApp's — 'image', 'text', 'document', 'sticker', … — and
 *   `text` the body or the caption.
 */
export function messagesOf(payload, phoneNumberId) {
  const out = [];
  for (const entry of (payload && payload.entry) || []) {
    for (const change of entry.changes || []) {
      const v = change && change.value;
      if (!v || change.field !== 'messages' || !Array.isArray(v.messages)) continue;
      if (phoneNumberId && v.metadata && String(v.metadata.phone_number_id) !== String(phoneNumberId)) continue;
      const names = new Map((v.contacts || []).map(c => [String(c.wa_id), c.profile && c.profile.name]));
      for (const m of v.messages) {
        if (!m || !m.id || !m.from) continue;
        const media = m[m.type] && typeof m[m.type] === 'object' ? m[m.type] : {};
        out.push({
          id: String(m.id),
          from: String(m.from).replace(/[^\d]/g, ''),
          name: names.get(String(m.from)) || null,
          type: String(m.type || 'unknown'),
          text: m.type === 'text' ? String((m.text && m.text.body) || '') : String(media.caption || ''),
          mediaId: media.id ? String(media.id) : null,
          mediaType: media.mime_type ? String(media.mime_type).split(';')[0].trim().toLowerCase() : null,
          filename: media.filename ? String(media.filename) : null,
          // Forwarded from somewhere — a parish group — rather than typed.
          forwarded: !!(m.context && (m.context.forwarded || m.context.frequently_forwarded)),
          sentAt: Number(m.timestamp) || Math.floor(Date.now() / 1000),
        });
      }
    }
  }
  return out;
}

/** An image sent as a document (to keep its quality) is still an image. */
export const isImage = (m) => (m.type === 'image' || m.type === 'document') && !!IMAGE_TYPES[m.mediaType];

/**
 * A message as the reader takes it: 'image', 'text', 'pdf', 'ignore' (a
 * reaction, a status: nothing to answer) or 'other' (a video, a voice note).
 */
export function kindOf(m) {
  if (isImage(m)) return 'image';
  if (m.type === 'text') return m.text.trim() ? 'text' : 'ignore';
  if (m.type === 'document' && m.mediaType === 'application/pdf') return 'pdf';
  if (['reaction', 'system', 'unsupported', 'request_welcome', 'errors'].includes(m.type)) return 'ignore';
  return 'other';
}

// ── the Graph API ──

/**
 * An image's bytes: the media id gives a short-lived URL, which is fetched
 * with the same token.
 * @returns {Promise<{ok: true, bytes: ArrayBuffer, mediaType: string}|{ok: false, error: string}>}
 */
export async function fetchMedia({ token, mediaId, graph = GRAPH, fetchImpl = fetch, maxBytes = MAX_IMAGE_BYTES }) {
  const auth = { authorization: `Bearer ${token}` };
  const meta = await fetchImpl(`${graph}/${encodeURIComponent(mediaId)}`, { headers: auth }).catch(() => null);
  if (!meta || !meta.ok) return { ok: false, error: `media lookup ${meta ? meta.status : 'failed'}` };
  const m = await meta.json().catch(() => ({}));
  if (!m.url) return { ok: false, error: 'media has no url' };
  if (m.file_size && Number(m.file_size) > maxBytes) return { ok: false, error: 'too large', tooLarge: true };
  const res = await fetchImpl(m.url, { headers: auth }).catch(() => null);
  if (!res || !res.ok) return { ok: false, error: `media download ${res ? res.status : 'failed'}` };
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > maxBytes) return { ok: false, error: 'too large', tooLarge: true };
  const mediaType = String(m.mime_type || res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  return { ok: true, bytes, mediaType };
}

/** A text back to the sender, quoting the message it answers. Never throws. */
export async function sendText({ token, phoneNumberId, to, body, replyTo = null, graph = GRAPH, fetchImpl = fetch }) {
  const res = await fetchImpl(`${graph}/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text',
      text: { body, preview_url: false },
      ...(replyTo ? { context: { message_id: replyTo } } : {}),
    }),
  }).catch(() => null);
  if (!res || !res.ok) {
    // 131030 is the test number's "not on the allowed list": a phone Meta has
    // not been told about can send to it, and is never answered.
    const detail = res ? await res.text().catch(() => '') : 'no response';
    console.error(`[whatsapp] reply to ${maskPhone(to)} failed: ${res ? res.status : ''} ${detail.slice(0, 300)}`);
    return false;
  }
  return true;
}

// ── linking a phone to an account ──

/** Six digits, from the platform's random source. */
export function newCode() {
  const n = new Uint32Array(1);
  crypto.getRandomValues(n);
  return String(n[0] % 1000000).padStart(6, '0');
}

/** "LINK 482193", as the account menu's button writes it — or the six digits alone. */
export function codeIn(text) {
  const m = /^\s*(?:link\s*)?(\d{3})\s*(\d{3})\s*$/i.exec(String(text || ''));
  return m ? m[1] + m[2] : null;
}

/** "+61 4•• ••• 678": enough to tell your phones apart, not enough to ring one. */
export function maskPhone(phone) {
  const d = String(phone || '').replace(/[^\d]/g, '');
  if (d.length < 6) return d ? '•••' : '';
  return `+${d.slice(0, 2)} ${d.slice(2, 3)}•• ••• ${d.slice(-3)}`;
}

/** https://wa.me/<number>?text=LINK%20482193: opens WhatsApp with the message written. */
export const linkUrl = (number, code) => `https://wa.me/${number}?text=${encodeURIComponent(`LINK ${code}`)}`;

// ── a phone with no account behind it ──
//
// Somebody who only has WhatsApp can still suggest: a phone nobody linked
// is its own sender. Its suggestions are filed under this identity where an
// emailed one has the address Access verified. It can never be an Access
// identity (those are addresses, or Access's own ids), so nobody signs in
// as one; and it is not an address, so nothing ever emails it.

const PHONE_ID = 'wa:';

/** The sender a phone is: "wa:61412345678". */
export const phoneIdentity = (phone) => `${PHONE_ID}${String(phone || '').replace(/[^\d]/g, '')}`;

/** The phone a sender is, or null for an address. */
export function phoneOfIdentity(identity) {
  const s = String(identity || '');
  return s.startsWith(PHONE_ID) && /^\d{6,}$/.test(s.slice(PHONE_ID.length)) ? s.slice(PHONE_ID.length) : null;
}

/** A chat with that phone, for whoever keeps the parish to write back. */
export const chatUrl = (phone) => `https://wa.me/${String(phone || '').replace(/[^\d]/g, '')}`;

/**
 * The code in the message the Suggest dialog writes ("Send my suggestion for
 * …. Code: 482 193"), or null. Only that message: a forwarded announcement
 * can carry a "code: 123 456" of its own (a call's), and is a poster's words.
 * Distinct from a link code, which is the message's only words.
 */
export function ticketIn(text) {
  const m = /^\s*send my suggestion\b[\s\S]*?\bcode\b\W{0,3}(\d{3})\s?(\d{3})(?!\d)/i.exec(String(text || ''));
  return m ? m[1] + m[2] : null;
}

/**
 * Gorgon's code (gorgon.orthodoxy.au: "Gorgon code 482 193"): a scan's PDF
 * is on its way for the editor that showed it. Never a link code or a
 * suggestion's, which carry no "Gorgon".
 */
export function gorgonCodeIn(text) {
  const m = /\bgorgon\b\D{0,16}?(\d{3})\s?(\d{3})(?!\d)/i.exec(String(text || ''));
  return m ? m[1] + m[2] : null;
}

/** The most a PDF for Gorgon may be: its own cap (lib/whatsapp.js MAX_FILE there). */
export const GORGON_MAX_BYTES = 25 * 1024 * 1024;

/** The message the Suggest dialog opens WhatsApp with. */
export const ticketText = (parishName, code) =>
  `Send my suggestion for ${parishName || 'the parish'}. Code: ${code.slice(0, 3)} ${code.slice(3)}`;

export const ticketUrl = (number, parishName, code) =>
  `https://wa.me/${number}?text=${encodeURIComponent(ticketText(parishName, code))}`;

/** Thirty-two hex digits: the browser's handle on its code, which nobody else sees. */
export function newSecret() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

// ── what goes with what ──

/**
 * A phone's messages in the order they were sent. WhatsApp stamps them to the
 * second, and the pictures of one forward share it: each comes as a delivery
 * of its own, logged in whatever order they land. It puts the caption on the
 * first picture, so within a second a captioned picture leads; otherwise they
 * stay as they came. The first picture is the draft's poster (run 504, 12 Nov
 * 2026: the uncaptioned one landed first and took its place).
 *
 * @param {Array<{type, body, sent_at}>} rows  in the order they were logged
 */
export function inSentOrder(rows) {
  const lead = (r) => (r.type === 'image' && r.body ? 0 : 1);
  return [...rows].sort((a, b) => a.sent_at - b.sent_at || lead(a) - lead(b));
}

/**
 * A message's group: the run of messages from its phone, each within
 * GROUP_GAP_S of the next. Forwarding a poster and the text under it sends
 * two messages a second apart, which are one announcement.
 *
 * @param {Array<{id, sent_at}>} rows  the phone's recent messages, in the order they came
 */
export function groupOf(rows, id) {
  const i = rows.findIndex(r => r.id === id);
  if (i < 0) return [];
  let a = i, b = i;
  while (a > 0 && rows[a].sent_at - rows[a - 1].sent_at <= GROUP_GAP_S) a--;
  while (b < rows.length - 1 && rows[b + 1].sent_at - rows[b].sent_at <= GROUP_GAP_S) b++;
  return rows.slice(a, b + 1);
}

/**
 * The pictures a forward's draft takes, in the order they were sent: every
 * picture in the group that nobody has taken yet, in runs of MAX_PICTURES —
 * the run this one is in. A forward of two pictures and its caption is one
 * draft, read together (WhatsApp sends each picture as its own message, the
 * caption on the first).
 *
 * @returns the rows, or [] when this picture is taken already
 */
export function picturesFor(group, imageId, isImageRow, max = MAX_PICTURES) {
  const free = group.filter(r => isImageRow(r) && !r.outcome);
  const at = free.findIndex(r => r.id === imageId);
  if (at < 0) return [];
  const start = Math.floor(at / max) * max;
  return free.slice(start, start + max);
}

/**
 * A parish the words name: orthodoxy.au/snp anywhere in them, or words that
 * are only a link — "/snp", "snp". Among `parishes` ({id, acronym}) only.
 */
export function parishNamed(text, parishes) {
  const norm = (a) => String(a || '').toLowerCase().replace(/\s+/g, '');
  const by = new Map(parishes.filter(p => p.acronym).map(p => [norm(p.acronym), p.id]));
  const t = String(text || '');
  for (const m of t.matchAll(/orthodoxy\.au\/([a-z0-9-]{2,16})(?![a-z0-9-])/gi)) {
    if (by.has(norm(m[1]))) return by.get(norm(m[1]));
  }
  const only = /^\s*\/?([a-z0-9-]{2,16})\s*$/i.exec(t);
  return only && by.has(norm(only[1])) ? by.get(norm(only[1])) : null;
}

// Words written in capitals for emphasis, which are never a parish's initials.
const EMPHASIS = new Set(['the', 'and', 'for', 'not', 'all', 'now', 'new', 'our', 'you', 'are', 'one', 'out',
  'off', 'any', 'can', 'has', 'was', 'who', 'why', 'how', 'its', 'his', 'her', 'too', 'yes', 'but', 'get', 'see',
  'this', 'that', 'with', 'from', 'only', 'very', 'must', 'will', 'also', 'free', 'here', 'more', 'most', 'none',
  'once', 'over', 'some', 'what', 'when', 'your', 'just', 'last', 'next', 'open', 'shut', 'stop', 'note']);
// Initials that mean something else to everyone here, whichever parish has
// them too: "lunch at the RSL" is the club, not The Resurrection of St
// Lazarus, Bunurong (RSL); "on SBS" the broadcaster, not St Basil & St
// George, Newcastle; "the OCA" a jurisdiction. Only as a link ("/rsl").
const ELSEWHERE = new Set(['rsl', 'sbs', 'oca', 'abc', 'nsw', 'act', 'cbd', 'pcyc', 'tafe', 'hsc', 'nrl', 'afl',
  'bbq', 'rsvp', 'faq', 'pdf', 'tba', 'tbc', 'atm', 'ymca', 'goa', 'rocor', 'anzac']);

/**
 * A parish whose initials are among the words: "SMMP Bible studies cancelled
 * today" (16 Dec 2026) is St. Mary’s, Mount Pritchard's, as the poster
 * reader would say if it knew the initials. The words are read as a poster
 * is, a source to fill in from, not a link: what this finds fills a parish
 * nothing else has given, and a read may still say otherwise.
 *
 * Some initials are words ("THE", "SEW", "SAG"), so a word counts only when
 * it cannot be one: written in capitals in words that are not all capitals
 * (and not a word as common as "THE", which is written so for emphasis), or
 * with no vowel ("smmp"), or as a link would be ("/smmp"); and never one
 * that means something else here ("RSL"), but as a link. Two parishes
 * named is nobody's. Links to other sites and addresses are not words.
 *
 * @param {string} text
 * @param {Array<{id, acronym}>} parishes
 * @returns {string|null} a parish id
 */
export function parishInitialled(text, parishes) {
  const norm = (a) => String(a || '').toLowerCase().replace(/\s+/g, '');
  const by = new Map(parishes.filter(p => p.acronym).map(p => [norm(p.acronym), p.id]));
  const t = String(text || '')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/gi, ' ')
    .replace(/\S+@\S+/g, ' ');
  const tokens = [...t.matchAll(/(^|[^A-Za-z0-9])(\/)?([A-Za-z]+)(?![A-Za-z0-9])/g)]
    .map(m => ({ word: m[3], slash: !!m[2] }));
  const plain = tokens.filter(w => !w.slash && w.word.length > 1);
  const shouting = plain.filter(w => w.word === w.word.toUpperCase()).length * 2 > plain.length;
  const found = new Set();
  for (const { word, slash } of tokens) {
    const lower = word.toLowerCase();
    const id = by.get(lower);
    if (!id) continue;
    const capitals = word === word.toUpperCase();
    if (slash) { found.add(id); continue; }
    if (ELSEWHERE.has(lower)) continue;
    if (!/[aeiouy]/i.test(word) || (capitals && !shouting && !EMPHASIS.has(lower))) found.add(id);
  }
  return found.size === 1 ? [...found][0] : null;
}

/** Delete what is past keeping: messages, and codes nobody sent. */
export function pruneStatements(db) {
  const cut = new Date(Date.now() - KEEP_DAYS * 86400e3).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return [
    db.prepare('DELETE FROM whatsapp_messages WHERE received_at < ?').bind(cut),
    db.prepare('DELETE FROM whatsapp_codes WHERE expires_at < ?').bind(now),
  ];
}

/** A Suggest dialog's code is kept a day past its end, so the page can still say what became of it. */
export const ticketsPastKeeping = () => new Date(Date.now() - 86400e3).toISOString().replace(/\.\d{3}Z$/, 'Z');

// ── what we say back ──
//
// Plain, short, and always with the link: the person is on their phone.

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function when(card) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(card.date || '');
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  let s = `${WEEKDAY[d.getUTCDay()]} ${+m[3]} ${MONTH[+m[2] - 1]}`;
  const t = /^(\d{2}):(\d{2})$/.exec(card.start_time || '');
  if (t) {
    const h = +t[1];
    s += ` ${h % 12 || 12}${t[2] !== '00' ? `:${t[2]}` : ''}${h < 12 ? 'am' : 'pm'}`;
  }
  return s;
}

/**
 * What a read made, in a line: "Mums Group, Fri 6 Nov 10am, and 2 more", or
 * for a notice that puts a service on a break, "a break in Small Compline,
 * Mon 7 Dec to Sun 31 Jan".
 */
export function readSummary(draft) {
  const cards = (draft.cards || []).filter(c => c.title || c.date);
  const services = (draft.read_services || []).length;
  const parts = [];
  if (cards.length) {
    const first = cards[0];
    const more = cards.length > 1 ? `, and ${cards.length - 1} more` : '';
    // Linked to its service or not yet (a forward at no parish): its days off.
    if (eventChecks.isBreak(first) || (Number(first.cancelled) > 0 && first.end_date && !first.host_event_id)) {
      const to = when({ date: first.end_date });
      parts.push(`a break in ${first.title || 'a service'}, ${when({ date: first.date })}${to ? ` to ${to}` : ''}${more}`);
    } else {
      const w = when(first);
      parts.push(`${first.title || 'an event'}${w ? `, ${w}` : ''}${more}`);
    }
  }
  if (services) parts.push(`${services} ${services === 1 ? 'service' : 'services'} for the timetable`);
  return parts.join('; ');
}

/**
 * How far a read that stopped part-way got — "13 Dec", the last date
 * it read (drafts.mjs readCut) — or null when it read the whole poster.
 */
export function readUpTo(draft) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((draft && draft.read_cut && draft.read_cut.after) || '');
  return m ? `${+m[3]} ${MONTH[+m[2] - 1]}` : null;
}

export const REPLIES = {
  // `adopted`: what it had sent before, made that account's drafts (lib/phone-links.mjs).
  linked: (email, adopted = 0) => `Linked. Posters you send here become drafts for ${email}.${adopted
    ? ` ${adopted === 1 ? 'What you sent before is a draft now' : `The ${adopted} events you sent before are drafts now`}, waiting for you on orthodoxy.au.`
    : ''} Forward a poster with its words and I'll read it.`,
  badCode: () => 'That code didn\'t work. It may have run out: open Link WhatsApp again for a new one.',
  tooManyCodes: () => 'Too many codes that didn\'t work from this phone today. Try again tomorrow.',
  noRole: (email, origin) => `${email} can't add events at any parish yet. To become an editor, open ${origin} and choose Become an editor at the foot of the page.`,
  limit: (origin) => `That's ${DAILY_LIMIT} posters from this phone today, the most for one day. Send it again tomorrow, or add it at ${origin}.`,
  pdfTooLarge: () => `That PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, the most I can read. Send a screenshot of its pages instead.`,
  other: () => 'I can read posters (pictures or PDFs) and text. Send a picture of it instead.',
  tooLarge: () => 'That picture is too large for me to read. Send a screenshot of it instead.',
  mediaFailed: () => 'I couldn\'t download that picture from WhatsApp. Send it again in a minute.',
  pdfFailed: () => 'I couldn\'t download that PDF from WhatsApp. Send it again in a minute.',
  gorgonTooLarge: () => 'That PDF is too large for Gorgon (25 MB at most). Save it to Files and use Upload there instead.',
  gorgonFailed: () => 'I couldn\'t download that PDF from WhatsApp. Send it again in a minute.',
  // `at` is "at St Nicholas, Punchbowl", or "without a parish yet".
  // `upTo`, when the read stopped part-way: the last date it read (readUpTo).
  read: (summary, at, link, upTo = null) => upTo
    ? `Got it: ${summary}. I read it as far as ${upTo}; open the draft and choose Read the rest for the others. It's a draft ${at} until it's published: ${link}`
    : summary
      ? `Got it: ${summary}. It's a draft ${at} until it's published: ${link}`
      : `Got it, but I couldn't find an event in it. It's a draft ${at}, to fill in: ${link}`,
  reading: (at, link) => `Got it. It's still being read, and will be a draft ${at}: ${link}`,
  // After `reading`, a read that stopped part-way: how far it got. `at`,
  // when the read moved the draft since `reading` said where it was.
  readOn: (summary, upTo, link, at = null) => `Read as far as ${upTo}: ${summary}.${movedTo(at)} Open the draft and choose Read the rest for the others: ${link}`,
  // After `reading`, a read that finished: what it found (and `at`, as readOn).
  readLate: (summary, link, at = null) => (summary
    ? `Read it: ${summary}.${movedTo(at)} Check it and publish it here: ${link}`
    : `Read it, but I couldn't find an event in it.${movedTo(at)} Fill it in here: ${link}`),
  // After `reading`, a read that did not work.
  readLateFailed: (error, link) => `Reading it didn't work (${String(error || '').replace(/[.\s]+$/, '')}). Open the draft to read it again or fill it in: ${link}`,
  readFailed: (error, at, link) => `Got it, but reading it didn't work (${String(error || '').replace(/[.\s]+$/, '')}). It's a draft ${at}; open it to read it again or fill it in: ${link}`,
  unread: (at, link) => `Got it. It's a draft ${at}: ${link}`,
  // A forward of several posters, a draft each (routes/ingest.mjs): one
  // line apiece, with its parish when they are not all at one. `late` when
  // the reply that went first said only that it was being read.
  split: (items, { late = false } = {}) => {
    const one = items.every(i => i.at === items[0].at) ? items[0].at : null;
    const n = items.length;
    const head = late
      ? `Read it: ${n} posters, so ${n} drafts${one ? ` ${one}` : ''}:`
      : `Got it: ${n} posters, so ${n} drafts${one ? ` ${one}` : ''}, waiting until they're published:`;
    return [head, ...items.map(i => `• ${i.summary || 'one to fill in'}${i.upTo ? ` (read as far as ${i.upTo}: open it to read the rest)` : ''}${one ? '' : `, ${i.at}`}: ${i.link}`)].join('\n');
  },
  added: (at, link) => `Added that to the draft ${at}: ${link}`,
  moved: (at, link) => `Moved the draft to ${at.replace(/^at /, '')}: ${link}`,

  // A phone with no account: what it sends is a suggestion. `keeper` is
  // "whoever keeps St Nicholas, Punchbowl", or null when no parish is known.
  suggested: (keeper, summary) => keeper
    ? `Thank you. ${summary ? `Got it: ${summary}. ` : ''}It's with ${keeper} now, and nothing on the page changes until one of them has looked.`
    : `Thank you. ${summary ? `Got it: ${summary}. ` : ''}I couldn't tell which parish it's for, so it's with orthodoxy.au's editors. If you know, reply with the parish's link, like orthodoxy.au/snp.`,
  suggestReading: (keeper) => `Thank you. It's still being read, and goes to ${keeper || "orthodoxy.au's editors"} as soon as it is.`,
  suggestionAdded: (keeper) => `Added that to your suggestion. It's with ${keeper || "orthodoxy.au's editors"}.`,
  suggestionMoved: (keeper) => `Thanks. Your suggestion is with ${keeper} now.`,
  // `url`, the phone's own link to the site (lib/phone-links.mjs), when there is one.
  howToSuggest: (origin, url = null) => `This is ${host(origin)}. To tell a parish its page is wrong or something is coming up, send it here with the parish's link (like orthodoxy.au/snp), or forward its poster, and it goes to whoever keeps the parish. If you keep a parish's page, link this phone and your posters become drafts: ${url
    ? `open ${url} and sign in.`
    : `sign in at ${origin}, open the account menu, choose Link WhatsApp, and send the code it shows.`}`,
  // The last lines of an answer to a phone nobody linked: the way to link it,
  // for whoever keeps a parish's page and forwarded before linking (an
  // editor, Dec 2026). Nothing when there is no link to give.
  invite: (url) => (url ? `\n\nKeep a parish's page on orthodoxy.au? Link this phone, and what you send becomes a draft you can publish: ${url}` : ''),
  suggestLimit: (n) => `That's ${n} suggestions from this phone today, the most I read in a day. Send it again tomorrow.`,
  tooManyOpen: (n) => `You have ${n} suggestions waiting already. Once some have been looked at, send more.`,
  badTicket: () => 'That code didn\'t work. It may have run out: send your suggestion from the parish\'s page again.',
};

/** " It's a draft at St Nicholas, Punchbowl now.", after a reply that said it was elsewhere. */
const movedTo = (at) => (at ? ` It's a draft ${at} now.` : '');

/** Who a phone's suggestion goes to, for a reply. */
export const keeperOf = (parish) => (parish && parish.id !== '_unassigned' ? `whoever keeps ${parish.name}` : null);

/** Where a draft is, for a reply. */
export const draftAt = (parish) => (parish && parish.id !== '_unassigned' ? `at ${parish.name}` : 'without a parish yet');

function host(origin) {
  try { return new URL(origin).host; } catch { return 'orthodoxy.au'; }
}

/** The draft's link: its parish's card with the draft open over it. */
export function draftLink(origin, parish, draftId) {
  const slug = parish && parish.acronym ? String(parish.acronym).toLowerCase().replace(/\s+/g, '') : '';
  return `${origin}/${slug ? encodeURIComponent(slug) : ''}?draft=${draftId}`;
}
