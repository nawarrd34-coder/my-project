import { one, q } from '../db/client';
import { publish } from '../core/events';
import type { Workspace } from '../types';
import { ApiError, apiFetch } from './http';
import { credentials, getIntegration, markConnected, markError, markSynced } from './store';

/*
 * WhatsApp Business Platform, Cloud API. Messages arrive only by webhook; Meta offers no history endpoint,
 * so the inbox starts at the moment the webhook is connected.
 *
 * Definitions used everywhere:
 *   message       one inbound or outbound WhatsApp message
 *   conversation  one customer number
 *   turn          from a customer's first unanswered message until our next reply. Five messages in a row
 *                 with no answer are ONE unanswered conversation and ONE response time.
 */
const GRAPH = () => process.env.WHATSAPP_GRAPH_BASE ?? 'https://graph.facebook.com/v27.0';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

/** Types that don't ask for an answer. */
const PASSIVE = new Set(['reaction', 'system', 'unsupported', 'revoke', 'edit']);

function bodyOf(m: Json): string {
  const type = str(m.type) ?? 'text';
  const inner = obj(m[type]);
  const text = str(inner.body) ?? str(inner.caption) ?? str(obj(inner.button_reply).title) ?? str(obj(inner.list_reply).title) ?? str(inner.text) ?? str(inner.emoji);
  return text ?? `[${type}]`;
}
const when = (v: unknown) => { const n = Number(v); return n > 0 ? new Date(n * 1000) : new Date(); };

export async function recordInbound(ws: Workspace, m: { id: string; customer: string; phone: string | null; name: string | null; type: string; body: string; at: Date }) {
  const isNew = await q(
    `insert into hq.messages (workspace, id, conversation_id, direction, type, body, status, at) values ($1,$2,$3,'in',$4,$5,'received',$6::timestamptz) on conflict do nothing returning id`,
    [ws, m.id, m.customer, m.type, m.body, m.at.toISOString()]);
  if (!isNew.length) return false;
  const asks = !PASSIVE.has(m.type);
  await q(
    `insert into hq.conversations as c (workspace, id, customer_name, customer_phone, status, last_in_at, waiting_since, preview, created_at)
     values ($1,$2,$3,$4,'open',$5::timestamptz, case when $7::boolean then $5::timestamptz end, $6, $5::timestamptz)
     on conflict (workspace, id) do update set customer_name = coalesce(excluded.customer_name, c.customer_name), customer_phone = coalesce(excluded.customer_phone, c.customer_phone),
       last_in_at = greatest(c.last_in_at, excluded.last_in_at),
       waiting_since = case when $7::boolean and (c.last_out_at is null or c.last_out_at < $5::timestamptz) then least(c.waiting_since, $5::timestamptz) else c.waiting_since end,
       preview = case when excluded.last_in_at >= coalesce(greatest(c.last_in_at, c.last_out_at), excluded.last_in_at) then excluded.preview else c.preview end,
       status = case when c.status = 'closed' and $7::boolean then 'open' else c.status end, closed_at = case when $7::boolean then null else c.closed_at end`,
    [ws, m.customer, m.name, m.phone, m.at.toISOString(), m.body.slice(0, 200), asks]);
  if (asks) await q(
    `insert into hq.response_turns (workspace, conversation_id, started_at)
     select $1, $2, $3::timestamptz from hq.conversations where workspace = $1 and id = $2 and waiting_since is not null
     on conflict (workspace, conversation_id) where answered_at is null do update set started_at = least(response_turns.started_at, excluded.started_at)`,
    [ws, m.customer, m.at.toISOString()]);
  return true;
}

export async function recordOutbound(ws: Workspace, m: { id: string; customer: string; type: string; body: string; at: Date; by: string | null }) {
  const isNew = await q(
    `insert into hq.messages (workspace, id, conversation_id, direction, type, body, status, sent_by, at) values ($1,$2,$3,'out',$4,$5,'sent',$6,$7::timestamptz) on conflict do nothing returning id`,
    [ws, m.id, m.customer, m.type, m.body, m.by, m.at.toISOString()]);
  if (!isNew.length || PASSIVE.has(m.type)) return false;
  await q(
    `insert into hq.conversations as c (workspace, id, customer_phone, status, last_out_at, preview, created_at) values ($1,$2,$2,'in_progress',$3::timestamptz,$4,$3::timestamptz)
     on conflict (workspace, id) do update set last_out_at = greatest(c.last_out_at, excluded.last_out_at), preview = excluded.preview,
       waiting_since = case when c.waiting_since <= excluded.last_out_at then null else c.waiting_since end,
       status = case when c.status = 'open' then 'in_progress' else c.status end`,
    [ws, m.customer, m.at.toISOString(), m.body.slice(0, 200)]);
  await q(`update hq.response_turns set answered_at = $3::timestamptz, answered_by = $4 where workspace = $1 and conversation_id = $2 and answered_at is null and started_at <= $3::timestamptz`,
    [ws, m.customer, m.at.toISOString(), m.by]);
  return true;
}

export async function handleWhatsappEvent(ws: Workspace, payload: Json): Promise<void> {
  const own = ws === 'live' ? credentials(await getIntegration(ws, 'whatsapp')).phoneNumberId : null;
  for (const entry of arr(payload.entry)) for (const change of arr(entry.changes)) {
    const v = obj(change.value);
    const pid = str(obj(v.metadata).phone_number_id);
    if (own && pid && pid !== own) continue; // another number on the same app
    const contacts = arr(v.contacts);
    for (const m of arr(v.messages)) {
      // Customers who use a WhatsApp username may be identified by a user ID instead of a number.
      const phone = str(m.from), customer = phone ?? str(m.from_user_id), id = str(m.id);
      if (!customer || !id) continue;
      const c = contacts.find((x) => str(x.wa_id) === phone || str(x.user_id) === customer) ?? contacts[0] ?? {};
      await recordInbound(ws, { id, customer, phone, name: str(obj(c.profile).name), type: str(m.type) ?? 'text', body: bodyOf(m), at: when(m.timestamp) });
    }
    // Replies typed in the WhatsApp Business phone app (coexistence) count as answers too.
    for (const m of arr(v.message_echoes)) {
      const customer = str(m.to) ?? str(m.to_user_id), id = str(m.id);
      if (customer && id) await recordOutbound(ws, { id, customer, type: str(m.type) ?? 'text', body: bodyOf(m), at: when(m.timestamp), by: 'WhatsApp Business app' });
    }
    for (const s of arr(v.statuses)) {
      const rank = `array_position(array['sent','delivered','read','failed'], %)`;
      await q(`update hq.messages set status = $3 where workspace = $1 and id = $2 and coalesce(${rank.replace('%', '$3')},0) >= coalesce(${rank.replace('%', 'status')},0)`, [ws, str(s.id), str(s.status)]);
    }
  }
  await publish(ws, 'whatsapp', 'employees');
}

export async function testWhatsapp(ws: Workspace) {
  const c = credentials(await getIntegration(ws, 'whatsapp'));
  if (!c.phoneNumberId || !c.accessToken) throw new ApiError('WhatsApp', 401, 'Phone number ID and access token are needed first.');
  try {
    const { data } = await apiFetch<Json>('WhatsApp', `${GRAPH()}/${encodeURIComponent(c.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`, { headers: { authorization: `Bearer ${c.accessToken}` } });
    await markConnected(ws, 'whatsapp', { name: str(data.verified_name) ?? '', phone: str(data.display_phone_number) ?? '', quality: str(data.quality_rating) ?? '' });
    await markSynced(ws, 'whatsapp');
  } catch (e) { await markError(ws, 'whatsapp', e instanceof Error ? e.message : 'Check failed'); throw e; }
}

/** Sends one free-form text. Only ever called from a person pressing Send. */
export async function sendReply(ws: Workspace, conversationId: string, text: string, by: string) {
  const conv = await one<{ last_in_at: string | null; customer_phone: string | null }>('select last_in_at, customer_phone from hq.conversations where workspace = $1 and id = $2', [ws, conversationId]);
  if (!conv) throw new ApiError('WhatsApp', 404, 'This conversation no longer exists.');
  if (!conv.last_in_at || Date.now() - new Date(conv.last_in_at).getTime() > 24 * 3600_000)
    throw new ApiError('WhatsApp', 400, 'More than 24 hours have passed since the customer wrote. WhatsApp only allows an approved template message now; send it from WhatsApp Manager.');
  let id = `demo-out-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (ws === 'live') {
    const c = credentials(await getIntegration(ws, 'whatsapp'));
    const to = conv.customer_phone ? { to: conv.customer_phone } : { recipient: conversationId };
    const { data } = await apiFetch<{ messages?: { id: string }[] }>('WhatsApp', `${GRAPH()}/${encodeURIComponent(c.phoneNumberId)}/messages`, {
      method: 'POST', headers: { authorization: `Bearer ${c.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...to, type: 'text', text: { body: text } }),
    });
    id = data.messages?.[0]?.id ?? id;
  }
  await recordOutbound(ws, { id, customer: conversationId, type: 'text', body: text, at: new Date(), by });
  await publish(ws, 'whatsapp', 'employees');
}
