import { one, q } from '../db/client';
import { hmac256, open, safeEqual, seal, sha256 } from '../core/crypto';
import type { Provider, Workspace } from '../types';
import { handleSallaEvent } from './salla';
import { markEvent } from './store';
import { handleWhatsappEvent } from './whatsapp';

export type Verdict = { ok: true } | { ok: false; status: number; reason: string };

/** Salla signs the raw body with the app's webhook secret (X-Salla-Signature), or sends it as a token. */
export function verifySalla(raw: string, headers: Headers, secret: string | undefined): Verdict {
  if (!secret) return { ok: false, status: 503, reason: 'Salla webhook secret is not configured' };
  const sig = headers.get('x-salla-signature');
  if (sig) return safeEqual(sig, hmac256(secret, raw)) ? { ok: true } : { ok: false, status: 401, reason: 'Bad signature' };
  const tok = headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (headers.get('x-salla-security-strategy')?.toLowerCase() === 'token' && tok && safeEqual(tok, secret)) return { ok: true };
  return { ok: false, status: 401, reason: 'Missing signature' };
}
export function verifyMeta(raw: string, headers: Headers, appSecret: string | undefined): Verdict {
  if (!appSecret) return { ok: false, status: 503, reason: 'WhatsApp app secret is not configured' };
  const sig = headers.get('x-hub-signature-256')?.replace(/^sha256=/, '');
  return sig && safeEqual(sig, hmac256(appSecret, raw)) ? { ok: true } : { ok: false, status: 401, reason: 'Bad signature' };
}
/** Our own Meta app: its signature. A partner's app: the secret address the owner gave to the partner. */
export function verifyWhatsapp(raw: string, headers: Headers, c: Record<string, string | undefined>, key: string | null): Verdict {
  if (c.deliveryKey && key && safeEqual(key, c.deliveryKey)) return { ok: true };
  return verifyMeta(raw, headers, c.appSecret);
}

/** Stores the delivery, encrypted, before it is acknowledged. The same delivery twice is stored once. */
export async function receive(ws: Workspace, provider: Provider, raw: string, payload: Record<string, unknown>): Promise<string | null> {
  const row = await one<{ id: string }>(
    `insert into hq.webhook_events (workspace, provider, dedupe_key, type, payload) values ($1,$2,$3,$4,$5::text::jsonb) on conflict do nothing returning id`,
    [ws, provider, sha256(raw), String(payload.event ?? payload.object ?? 'event'), JSON.stringify({ sealed: seal(payload) })]);
  return row?.id ?? null;
}

const MAX_ATTEMPTS = 6;
export async function processEvent(id: string): Promise<boolean> {
  // Claiming with an update keeps two instances from processing the same event at once.
  const e = await one<{ workspace: Workspace; provider: Provider; payload: { sealed: string }; attempts: number }>(
    `update hq.webhook_events set status = 'processing', attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes'
     where id = $1::uuid and status in ('received','failed','processing') and (status <> 'processing' or next_attempt_at < now()) returning workspace, provider, payload, attempts`, [id]);
  if (!e) return false;
  try {
    const payload = open<Record<string, unknown>>(e.payload.sealed);
    if (e.provider === 'salla') await handleSallaEvent(e.workspace, payload);
    else if (e.provider === 'whatsapp') await handleWhatsappEvent(e.workspace, payload);
    // The payload can hold tokens and customer data that now live in their own tables.
    await q(`update hq.webhook_events set status = 'processed', processed_at = now(), error = null, payload = '{}' where id = $1::uuid`, [id]);
    await markEvent(e.workspace, e.provider);
    return true;
  } catch (err) {
    const dead = e.attempts >= MAX_ATTEMPTS;
    await q(`update hq.webhook_events set status = $2, error = $3, next_attempt_at = now() + make_interval(secs => $4::int) where id = $1::uuid`,
      [id, dead ? 'dead' : 'failed', (err instanceof Error ? err.message : 'failed').slice(0, 400), 30 * 2 ** e.attempts]);
    return false;
  }
}
/** Gives an event that was given up on a fresh set of attempts, starting now. */
export async function retryEvent(ws: Workspace, id: string): Promise<boolean> {
  const r = await q(`update hq.webhook_events set status = 'failed', attempts = 0, next_attempt_at = now() where workspace = $1 and id = $2::uuid and status in ('dead','failed') returning id`, [ws, id]);
  return r.length ? processEvent(id) : false;
}
export async function retryDue(ws: Workspace, limit = 25): Promise<number> {
  const due = await q<{ id: string }>(`select id from hq.webhook_events where workspace = $1 and status in ('received','failed','processing') and next_attempt_at < now() and received_at < now() - interval '20 seconds' order by received_at limit $2::int`, [ws, limit]);
  let n = 0;
  for (const d of due) if (await processEvent(d.id)) n++;
  return n;
}
