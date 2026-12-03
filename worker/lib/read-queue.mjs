// Poster reads that need longer than a request has, on a Cloudflare Queue.
//
// WHY. A request's work after its response — WhatsApp's webhook answers Meta
// at once and reads after, and the editor's read once its connection has
// gone — gets 30 seconds (waitUntil). A long programme needs more: the
// reader thinks for about 40 seconds before it writes the first service of
// Cabramatta's two-page timetable, and is done at about a minute (1 Dec
// 2026, the real reader). Stopped at 25 seconds, such a read keeps nothing.
// A queue's consumer has minutes, so a read sent here is read whole, read
// on while it stops out of room (draft-read.mjs readThrough), and answered.
//
// WHAT. The READS binding (wrangler.toml, queue `agora-reads`) carries a
// job, never a poster: the pictures are in R2 already, and a message holds
// 128 KB. Two kinds:
//   { type: 'whatsapp', … }  a forward's read and its replies (routes/ingest.mjs runWhatsappRead)
//   { type: 'draft', id }    a draft's poster read again, or on from where it
//                            stopped, after the editor that asked went (routes/admin.mjs)
// worker/index.mjs's queue() hands each one to consumeRead.
//
// WITHOUT IT — a Preview, `wrangler dev` without the queue, the tests — a
// read goes on as before: in waitUntil, stopped in time, keeping what it has.

import { getDraft, setReadStatus } from './drafts.mjs';
import { draftPictures, readThrough } from './draft-read.mjs';
import { readSecret } from './secrets.mjs';

/** Is there a queue to send reads to? */
export const canQueue = (env) => !!(env && env.READS && typeof env.READS.send === 'function');

/**
 * Send a read to the queue. False when there is none, or the send failed:
 * the caller reads it itself, as before.
 */
export async function queueRead(env, job) {
  if (!canQueue(env)) return false;
  try {
    await env.READS.send(job);
    return true;
  } catch (e) {
    console.error(`[read-queue] send ${job && job.type}: ${e && (e.message || e)}`);
    return false;
  }
}

/**
 * A draft's read, handed over by the editor that asked once it had gone: read
 * on from where its read stopped, or — if it stopped with nothing — read
 * again whole. Marked 'reading' at once, so an editor opened meanwhile waits
 * for it rather than offer to read it again.
 */
export async function handOffDraftRead(env, id) {
  await setReadStatus(env.DB, id, 'reading').catch(() => {});
  const sent = await queueRead(env, { type: 'draft', id });
  if (!sent) await setReadStatus(env.DB, id, 'failed').catch(() => {});
  return sent;
}

/** The 'draft' job: the stored poster, read through, with nobody watching. */
export async function runDraftRead(env, job) {
  const draft = await getDraft(env.DB, job.id);
  if (!draft) return;   // discarded since
  const apiKey = await readSecret(env.ANTHROPIC_API_KEY);
  if (!apiKey) { await setReadStatus(env.DB, draft.id, 'failed'); return; }
  const pictures = env.ASSETS_BUCKET ? await draftPictures(env, draft) : [];
  const wordsOnly = !draft.poster_path && draft.source === 'whatsapp' && !!draft.message_text;
  if (!pictures.length && !wordsOnly) { await setReadStatus(env.DB, draft.id, 'failed'); return; }
  const whatsapp = draft.source === 'whatsapp';
  const after = draft.read_cut && draft.read_cut.after ? draft.read_cut : null;
  await readThrough(env, draft, {
    apiKey, images: pictures, whatsapp, note: whatsapp ? draft.message_text || '' : '', after,
  });
}

/**
 * One queued job, whatever it is. Never throws: a read that fails says so on
 * its draft (and to its sender), and is not tried again by the queue, which
 * would read — and pay for — the same poster over.
 *
 * @param {object} handlers  { whatsapp: (env, job) => Promise } (routes/ingest.mjs)
 */
export async function consumeRead(env, job, handlers = {}) {
  try {
    if (job && job.type === 'whatsapp' && handlers.whatsapp) await handlers.whatsapp(env, job);
    else if (job && job.type === 'draft') await runDraftRead(env, job);
    else console.error(`[read-queue] unknown job ${JSON.stringify(job).slice(0, 200)}`);
  } catch (e) {
    console.error(`[read-queue] ${job && job.type}: ${e && (e.stack || e.message)}`);
    if (job && job.type === 'draft' && job.id) await setReadStatus(env.DB, job.id, 'failed').catch(() => {});
  }
}
