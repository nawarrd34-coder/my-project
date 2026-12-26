import { safeEqual } from '../core/crypto';
import { one, q, tx } from '../db/client';
import { publish } from '../core/events';
import type { Workspace } from '../types';
import { modeOf } from '../workspace';
import { ApiError, apiFetch } from './http';
import { claim, credentials, getIntegration, hookPath, markConnected, markError, markSynced, patchAccount, setWhatsappOff } from './store';

/*
 * WhatsApp Business Platform, Cloud API. Messages arrive only by webhook, so the inbox starts at the moment the
 * webhook is connected. The one exception is a number that is also used in the WhatsApp Business phone app,
 * connected through a Meta partner (Meta calls this coexistence): Meta then sends up to six months of its chats as
 * `history` webhooks, its contacts as `smb_app_state_sync`, and what staff type on the phone as `smb_message_echoes`.
 *
 * Nothing in this file registers, deregisters, moves or deletes a number. Doing that by mistake would end its use in the phone app.
 *
 * Definitions used everywhere:
 *   message       one inbound or outbound WhatsApp message
 *   conversation  one customer, known by phone number, by business-scoped user ID, or by both
 *   turn          from a customer's first unanswered message until our next reply. Five messages in a row
 *                 with no answer are ONE unanswered conversation and ONE response time.
 */
const GRAPH = () => process.env.WHATSAPP_GRAPH_BASE ?? 'https://graph.facebook.com/v27.0';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
const digits = (v: unknown) => str(v)?.replace(/\D/g, '') || null;

/** Types that don't ask for an answer. */
const PASSIVE = new Set(['reaction', 'system', 'unsupported', 'revoke', 'edit']);
const MEDIA = new Set(['image', 'audio', 'video', 'document', 'sticker']);

function bodyOf(m: Json): string {
  const type = str(m.type) ?? 'text', inner = obj(m[type]);
  if (type === 'location') return ['Location', str(inner.name), str(inner.address), `${inner.latitude}, ${inner.longitude}`].filter(Boolean).join(' · ');
  if (type === 'contacts') return `Contact: ${arr(m.contacts).map((c) => [str(obj(c.name).formatted_name), ...arr(c.phones).map((p) => str(p.phone))].filter(Boolean).join(' ')).join(', ')}`;
  const text = str(inner.body) ?? str(inner.caption) ?? str(obj(inner.button_reply).title) ?? str(obj(inner.list_reply).title) ?? str(inner.text) ?? str(inner.emoji);
  return text ?? str(inner.filename) ?? `[${type}]`;
}
const when = (v: unknown) => { const n = Number(v); return n > 0 ? new Date(n * 1000) : new Date(); };

export interface MediaRef { id: string; mime: string | null; filename: string | null; voice: boolean }
function mediaOf(m: Json): MediaRef | null {
  const type = str(m.type) ?? '', x = obj(m[type]), id = str(x.id);
  return MEDIA.has(type) && id ? { id, mime: str(x.mime_type)?.split(';')[0] ?? null, filename: str(x.filename), voice: x.voice === true } : null;
}
const noteMedia = (ws: Workspace, message: string, m: MediaRef) => q(
  `insert into hq.media (workspace, message_id, media_id, mime, filename, voice) values ($1,$2,$3,$4,$5,$6::boolean) on conflict do nothing`, [ws, message, m.id, m.mime, m.filename, m.voice]);

/* ---------- who the customer is ---------- */
export interface Customer { phone: string | null; userId?: string | null; username?: string | null; name?: string | null }

/** The conversation of this customer, whichever way Meta identified them this time. New customers get their phone number or user ID as its key. */
async function conversationFor(ws: Workspace, c: Customer): Promise<string | null> {
  if (!c.phone && !c.userId) return null;
  const found = await q<{ id: string }>(
    `select id from hq.conversations where workspace = $1 and (id in ($2,$3) or customer_phone = $2 or user_id = $3) order by created_at, id`, [ws, c.phone ?? c.userId, c.userId ?? c.phone]);
  if (!found.length) return c.phone ?? c.userId!;
  // First seen by phone, later by user ID only, and now with both: it is one person, so one conversation.
  for (const other of found.slice(1)) await merge(ws, found[0].id, other.id);
  await q(`update hq.conversations set customer_phone = coalesce($3, customer_phone), user_id = coalesce($4, user_id), username = coalesce($5, username), customer_name = coalesce($6, customer_name) where workspace = $1 and id = $2`,
    [ws, found[0].id, c.phone, c.userId ?? null, c.username ?? null, c.name ?? null]);
  return found[0].id;
}
const merge = (ws: Workspace, into: string, from: string) => tx(async (d) => {
  await d.q('update hq.messages set conversation_id = $2 where workspace = $1 and conversation_id = $3', [ws, into, from]);
  const [a] = await d.q<{ started_at: string }>(`delete from hq.response_turns where workspace = $1 and conversation_id = $2 and answered_at is null and exists (select 1 from hq.response_turns where workspace = $1 and conversation_id = $3 and answered_at is null) returning started_at`, [ws, from, into]);
  if (a) await d.q('update hq.response_turns set started_at = least(started_at, $3::timestamptz) where workspace = $1 and conversation_id = $2 and answered_at is null', [ws, into, new Date(a.started_at).toISOString()]);
  await d.q('update hq.response_turns set conversation_id = $2 where workspace = $1 and conversation_id = $3', [ws, into, from]);
  await d.q(`update hq.tasks set entity_id = $2 where workspace = $1 and entity_type = 'conversation' and entity_id = $3`, [ws, into, from]);
  await d.q(
    `update hq.conversations a set preview = case when greatest(b.last_in_at, b.last_out_at) > greatest(a.last_in_at, a.last_out_at) then b.preview else a.preview end,
       last_in_at = greatest(a.last_in_at, b.last_in_at), last_out_at = greatest(a.last_out_at, b.last_out_at), waiting_since = least(a.waiting_since, b.waiting_since),
       escalated = a.escalated or b.escalated, assigned_to = coalesce(a.assigned_to, b.assigned_to), status = case when b.waiting_since is not null and a.status = 'closed' then 'open' else a.status end,
       customer_phone = coalesce(a.customer_phone, b.customer_phone), user_id = coalesce(a.user_id, b.user_id), username = coalesce(a.username, b.username), customer_name = coalesce(a.customer_name, b.customer_name)
     from hq.conversations b where a.workspace = $1 and b.workspace = $1 and a.id = $2 and b.id = $3`, [ws, into, from]);
  await d.q('delete from hq.conversations where workspace = $1 and id = $2', [ws, from]);
});

/* ---------- recording ---------- */
export async function recordInbound(ws: Workspace, m: { id: string; from: Customer; type: string; body: string; at: Date; media?: MediaRef | null }) {
  const conv = await conversationFor(ws, m.from);
  if (!conv) return false;
  const isNew = await q(
    `insert into hq.messages (workspace, id, conversation_id, direction, type, body, status, at) values ($1,$2,$3,'in',$4,$5,'received',$6::timestamptz) on conflict do nothing returning id`,
    [ws, m.id, conv, m.type, m.body, m.at.toISOString()]);
  if (!isNew.length) return false;
  if (m.media) await noteMedia(ws, m.id, m.media);
  const asks = !PASSIVE.has(m.type);
  await q(
    `insert into hq.conversations as c (workspace, id, customer_name, customer_phone, user_id, username, status, last_in_at, waiting_since, preview, created_at)
     values ($1,$2,$3,$4,$8,$9,'open',$5::timestamptz, case when $7::boolean then $5::timestamptz end, $6, $5::timestamptz)
     on conflict (workspace, id) do update set customer_name = coalesce(excluded.customer_name, c.customer_name), customer_phone = coalesce(excluded.customer_phone, c.customer_phone),
       last_in_at = greatest(c.last_in_at, excluded.last_in_at),
       waiting_since = case when $7::boolean and (c.last_out_at is null or c.last_out_at < $5::timestamptz) then least(c.waiting_since, $5::timestamptz) else c.waiting_since end,
       preview = case when excluded.last_in_at >= coalesce(greatest(c.last_in_at, c.last_out_at), excluded.last_in_at) then excluded.preview else c.preview end,
       status = case when c.status = 'closed' and $7::boolean then 'open' else c.status end, closed_at = case when $7::boolean then null else c.closed_at end`,
    [ws, conv, m.from.name ?? null, m.from.phone, m.at.toISOString(), m.body.slice(0, 200), asks, m.from.userId ?? null, m.from.username ?? null]);
  if (asks) await q(`update hq.messages m set unread = true from hq.conversations c where m.workspace = $1 and m.id = $2 and c.workspace = m.workspace and c.id = m.conversation_id and (c.last_out_at is null or c.last_out_at < m.at)`, [ws, m.id]);
  if (asks) await q(
    `insert into hq.response_turns (workspace, conversation_id, started_at)
     select $1, $2, $3::timestamptz from hq.conversations where workspace = $1 and id = $2 and waiting_since is not null
     on conflict (workspace, conversation_id) where answered_at is null do update set started_at = least(response_turns.started_at, excluded.started_at)`,
    [ws, conv, m.at.toISOString()]);
  return true;
}

export async function recordOutbound(ws: Workspace, m: { id: string; to: Customer; type: string; body: string; at: Date; by: string | null; media?: MediaRef | null }) {
  const conv = await conversationFor(ws, m.to);
  if (!conv) return false;
  const isNew = await q(
    `insert into hq.messages (workspace, id, conversation_id, direction, type, body, status, sent_by, at) values ($1,$2,$3,'out',$4,$5,'sent',$6,$7::timestamptz) on conflict do nothing returning id`,
    [ws, m.id, conv, m.type, m.body, m.by, m.at.toISOString()]);
  if (isNew.length && m.media) await noteMedia(ws, m.id, m.media);
  if (!isNew.length || PASSIVE.has(m.type)) return false;
  await q(
    `insert into hq.conversations as c (workspace, id, customer_phone, user_id, username, status, last_out_at, preview, created_at) values ($1,$2,$5,$6,$7,'in_progress',$3::timestamptz,$4,$3::timestamptz)
     on conflict (workspace, id) do update set last_out_at = greatest(c.last_out_at, excluded.last_out_at), preview = excluded.preview,
       waiting_since = case when c.waiting_since <= excluded.last_out_at then null else c.waiting_since end,
       status = case when c.status = 'open' then 'in_progress' else c.status end`,
    [ws, conv, m.at.toISOString(), m.body.slice(0, 200), m.to.phone, m.to.userId ?? null, m.to.username ?? null]);
  // Whoever answers, here or on the phone, has read what came before.
  await q(`update hq.messages set unread = false where workspace = $1 and conversation_id = $2 and unread and at <= $3::timestamptz`, [ws, conv, m.at.toISOString()]);
  await q(`update hq.response_turns set answered_at = $3::timestamptz, answered_by = $4 where workspace = $1 and conversation_id = $2 and answered_at is null and started_at <= $3::timestamptz`,
    [ws, conv, m.at.toISOString(), m.by]);
  return true;
}

const RANK = (v: string) => `coalesce(array_position(array['sent','delivered','read','failed'], ${v}),0)`;
async function recordStatus(ws: Workspace, s: Json, retry = true): Promise<void> {
  const id = str(s.id), status = str(s.status), e = arr(s.errors)[0];
  if (!id || !status) return;
  const reason = e ? [str(obj(e.error_data).details) ?? str(e.message) ?? str(e.title), str(e.code) && `(code ${e.code})`].filter(Boolean).join(' ') : null;
  const [m] = await q<{ conversation_id: string; at: string }>(
    `update hq.messages set status = $3, error = coalesce($4, error) where workspace = $1 and id = $2 and direction = 'out' and ${RANK('$3')} >= ${RANK('status')} and status is distinct from $3 returning conversation_id, at`, [ws, id, status, reason]);
  if (!m) {
    // Meta can report on a message before our own send request has returned and been written down.
    if (retry && status === 'failed' && !(await one('select 1 from hq.messages where workspace = $1 and id = $2', [ws, id]))) { await new Promise((r) => setTimeout(r, 2000)); await recordStatus(ws, s, false); }
    return;
  }
  if (status === 'failed') await undoAnswer(ws, m.conversation_id, new Date(m.at).toISOString());
}

/** A reply that never reached the customer answered nothing: they are waiting again, since their own first message. */
async function undoAnswer(ws: Workspace, conv: string, at: string) {
  const next = await one<{ at: string; sent_by: string | null }>(
    `select at, sent_by from hq.messages where workspace = $1 and conversation_id = $2 and direction = 'out' and status <> 'failed' and type <> 'reaction' and at >= $3::timestamptz order by at limit 1`, [ws, conv, at]);
  const later = next && [new Date(next.at).toISOString(), next.sent_by];
  await tx(async (d) => {
    const turns = await d.q<{ id: string; started_at: string }>('select id, started_at from hq.response_turns where workspace = $1 and conversation_id = $2 and answered_at = $3::timestamptz', [ws, conv, at]);
    for (const t of turns) {
      if (later) { await d.q('update hq.response_turns set answered_at = $2::timestamptz, answered_by = $3 where id = $1::uuid', [t.id, ...later]); continue; }
      const since = new Date(t.started_at).toISOString();
      const open = await d.q(`update hq.response_turns set started_at = least(started_at, $3::timestamptz) where workspace = $1 and conversation_id = $2 and answered_at is null returning id`, [ws, conv, since]);
      await d.q(open.length ? 'delete from hq.response_turns where id = $1::uuid' : 'update hq.response_turns set answered_at = null, answered_by = null where id = $1::uuid', [t.id]);
      await d.q(`update hq.conversations set waiting_since = least(waiting_since, $3::timestamptz), status = 'open', closed_at = null where workspace = $1 and id = $2`, [ws, conv, since]);
    }
    await d.q(`update hq.conversations set last_out_at = (select max(at) from hq.messages where workspace = $1 and conversation_id = $2 and direction = 'out' and status <> 'failed') where workspace = $1 and id = $2`, [ws, conv]);
  });
}

/** Chats from before the connection. They fill the threads; they are never timed, counted as waiting or turned into tasks. */
async function importHistory(ws: Workspace, v: Json, business: string | null) {
  for (const h of arr(v.history)) for (const t of arr(h.threads)) {
    const c = obj(t.context), who: Customer = { phone: digits(c.wa_id) ?? digits(t.id), userId: str(c.user_id), username: str(c.username) };
    const conv = await conversationFor(ws, who), msgs = arr(t.messages).filter((m) => str(m.id));
    if (!conv || !msgs.length) continue;
    const rows = msgs.map((m) => {
      const out = !m.from_user_id && !!m.from && digits(m.from) === business;
      return { id: str(m.id), direction: out ? 'out' : 'in', type: str(m.type) ?? 'text', body: bodyOf(m), status: out ? str(obj(m.history_context).status)?.toLowerCase() ?? 'sent' : 'received', at: when(m.timestamp).toISOString(), media: mediaOf(m) };
    }).sort((a, b) => a.at.localeCompare(b.at));
    const last = rows[rows.length - 1], lastOf = (d: string) => rows.filter((r) => r.direction === d).pop()?.at ?? null;
    await q(
      `insert into hq.conversations as c (workspace, id, customer_phone, user_id, username, status, last_in_at, last_out_at, preview, created_at) values ($1,$2,$3,$4,$5,'closed',$6::timestamptz,$7::timestamptz,$8,$9::timestamptz)
       on conflict (workspace, id) do update set preview = case when greatest(excluded.last_in_at, excluded.last_out_at) > greatest(c.last_in_at, c.last_out_at) then excluded.preview else c.preview end,
         last_in_at = greatest(c.last_in_at, excluded.last_in_at), last_out_at = greatest(c.last_out_at, excluded.last_out_at), created_at = least(c.created_at, excluded.created_at)`,
      [ws, conv, who.phone, who.userId, who.username, lastOf('in'), lastOf('out'), last.body.slice(0, 200), rows[0].at]);
    await q(
      `insert into hq.messages (workspace, id, conversation_id, direction, type, body, status, at, historic)
       select $1, r.id, $2, r.direction, r.type, r.body, r.status, r.at, true from jsonb_to_recordset($3::text::jsonb) as r(id text, direction text, type text, body text, status text, at timestamptz)
       on conflict (workspace, id) do update set type = excluded.type, body = excluded.body where messages.historic and messages.type = 'media_placeholder'`,
      [ws, conv, JSON.stringify(rows)]);
    for (const r of rows) if (r.media) await noteMedia(ws, r.id!, r.media);
  }
}

/** The phone app's address book. It names conversations; a contact who never wrote is not a conversation. */
async function syncContacts(ws: Workspace, rows: Json[]) {
  for (const r of rows) {
    const c = obj(r.contact), phone = digits(c.phone_number), userId = str(c.user_id), id = phone ?? userId, name = str(c.full_name) ?? str(c.first_name);
    if (str(r.type) !== 'contact' || !id) continue;
    if (str(r.action) === 'remove') await q('delete from hq.contacts where workspace = $1 and (phone = $2 or user_id = $3)', [ws, phone, userId]);
    else if (name) await q(`insert into hq.contacts (workspace, id, phone, user_id, name) values ($1,$2,$3,$4,$5) on conflict (workspace, id) do update set phone = excluded.phone, user_id = coalesce(excluded.user_id, contacts.user_id), name = excluded.name`, [ws, id, phone, userId, name]);
  }
}
const nameFromContacts = (ws: Workspace) => q(`update hq.conversations c set customer_name = k.name from hq.contacts k where c.workspace = $1 and k.workspace = $1 and c.customer_name is null and (k.phone = c.customer_phone or k.user_id = c.user_id)`, [ws]);

const LOST: Record<string, string> = {
  PRIMARY_INACTIVITY: 'The WhatsApp Business phone app was not opened for about 14 days.', COMPANION_INACTIVITY: 'The connection was not used for about 30 days.',
  USER_RE_REGISTERED: 'The number was set up again on another phone.', CHANGE_NUMBER: 'The phone app changed to another number.',
  BUSINESS_DOWNGRADE: 'The number was moved to the personal WhatsApp app.', ACCOUNT_DISCONNECTED: 'The WhatsApp account was disconnected or deleted.',
};
/** Meta tells the app that owns the connection when it ends. Through a partner that message goes to the partner, so testWhatsapp also asks. */
async function accountChanged(ws: Workspace, v: Json) {
  const event = str(v.event), d = obj(v.disconnection_info);
  if (event === 'PARTNER_REMOVED') await markError(ws, 'whatsapp', `Meta disconnected the number from the headquarters. ${LOST[str(d.reason) ?? ''] ?? 'It was disconnected in the phone app.'} The phone app keeps working. Connect the number again to receive messages here.`);
  if (event === 'ACCOUNT_OFFBOARDED') await markError(ws, 'whatsapp', 'The WhatsApp Business app was set up on another phone, which paused the connection. On that phone, keep the connected app ticked during setup and it returns by itself within minutes.');
  if (event === 'ACCOUNT_RECONNECTED') await markSynced(ws, 'whatsapp');
}

export async function handleWhatsappEvent(ws: Workspace, payload: Json): Promise<void> {
  const cred: Record<string, string> = modeOf(ws) === 'live' ? credentials(await getIntegration(ws, 'whatsapp')) : {}, own = cred.phoneNumberId;
  if (cred.off) return; // disconnected by the owner
  for (const entry of arr(payload.entry)) for (const change of arr(entry.changes)) {
    const v = obj(change.value), meta = obj(v.metadata), pid = str(meta.phone_number_id);
    if (own && pid && pid !== own) continue; // another number on the same app
    if (own && pid) await claim(ws, 'whatsapp', { id: own, name: str(meta.display_phone_number) ?? '' }); // refused events are stored and run again
    if (str(change.field) === 'account_update') {
      if ((str(obj(v.waba_info).waba_id) ?? str(entry.id)) === cred.businessAccountId) await accountChanged(ws, v);
      continue;
    }
    const contacts = arr(v.contacts), business = digits(meta.display_phone_number);
    // Files of old chats come as single messages, after the chats themselves. They belong to the past, not to today's replies.
    if (str(change.field) === 'history') for (const m of [...arr(v.messages), ...arr(v.message_echoes)]) {
      const out = digits(m.from) === business, id = str(out ? m.to : m.from);
      await importHistory(ws, { history: [{ threads: [{ id, context: { wa_id: id, user_id: out ? m.to_user_id : m.from_user_id }, messages: [m] }] }] }, business);
    }
    if (v.state_sync) { await syncContacts(ws, arr(v.state_sync)); await nameFromContacts(ws); }
    if (str(change.field) === 'history' && !v.history) continue;
    const who = (phone: string | null, userId: string | null): Customer => {
      const c = contacts.find((x) => (userId && str(x.user_id) === userId) || (phone && digits(x.wa_id) === phone)) ?? (contacts.length === 1 ? contacts[0] : {}), p = obj(c.profile);
      return { phone: phone ?? digits(c.wa_id), userId: userId ?? str(c.user_id), username: str(p.username), name: str(p.name) };
    };
    for (const m of arr(v.messages)) {
      const id = str(m.id), type = str(m.type) ?? 'text', from = who(digits(m.from), str(m.from_user_id));
      if (!id) continue;
      if (type === 'system') { await identityChanged(ws, from, obj(m.system)); }
      await recordInbound(ws, { id, from, type, body: bodyOf(m), at: when(m.timestamp), media: mediaOf(m) });
    }
    // Replies typed in the WhatsApp Business phone app (coexistence) count as answers too.
    for (const m of arr(v.message_echoes)) {
      const id = str(m.id);
      if (id) await recordOutbound(ws, { id, to: who(digits(m.to), str(m.to_user_id)), type: str(m.type) ?? 'text', body: bodyOf(m), at: when(m.timestamp), by: 'WhatsApp Business app', media: mediaOf(m) });
    }
    for (const s of arr(v.statuses)) await recordStatus(ws, s);
    if (v.history) {
      await importHistory(ws, v, business);
      await nameFromContacts(ws);
      const h = arr(v.history), progress = Math.max(0, ...h.map((x) => Number(obj(x.metadata).progress) || 0));
      if (h.some((x) => arr(x.errors).some((e) => Number(e.code) === 2593109))) await patchAccount(ws, 'whatsapp', { importProgress: 'declined' });
      else if (progress > (Number((await getIntegration(ws, 'whatsapp')).account.importProgress) || 0)) await patchAccount(ws, 'whatsapp', { importProgress: String(progress) });
    }
  }
  await publish(ws, 'whatsapp', 'employees');
}
/** The customer moved to a new number, which also changes their user ID. The conversation stays theirs. */
async function identityChanged(ws: Workspace, from: Customer, s: Json) {
  const phone = digits(s.wa_id), userId = str(s.user_id), before = str(s.previous_user_id);
  if (!phone && !userId) return;
  await q(`update hq.conversations set customer_phone = coalesce($2, customer_phone), user_id = coalesce($3, user_id)
    where workspace = $1 and id = (select id from hq.conversations where workspace = $1 and (user_id in ($4,$5) or customer_phone = $6 or id in ($4,$5,$6)) order by created_at limit 1)`, [ws, phone, userId, before, from.userId ?? null, from.phone]);
  from.phone = phone ?? from.phone; from.userId = userId ?? from.userId;
}

/* ---------- the Graph API ---------- */
async function graph<T = Json>(ws: Workspace, path: (c: Record<string, string>) => string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const c = credentials(await getIntegration(ws, 'whatsapp'));
  if (c.off) throw new ApiError('WhatsApp', 401, 'WhatsApp was disconnected here. The owner can connect it again in Settings > Integrations.');
  if (!c.phoneNumberId || !c.accessToken) throw new ApiError('WhatsApp', 401, 'Phone number ID and access token are needed first.');
  const { data } = await apiFetch<T>('WhatsApp', `${GRAPH()}/${path(c)}`, {
    method: init.method, headers: { authorization: `Bearer ${c.accessToken}`, ...(init.body ? { 'content-type': 'application/json' } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return data;
}
const waba = (c: Record<string, string>) => {
  if (!c.businessAccountId) throw new ApiError('WhatsApp', 400, 'Add the WhatsApp Business Account ID in Settings > Integrations first.');
  return encodeURIComponent(c.businessAccountId);
};

/** Where Meta really delivers this number's messages: the most specific address wins. Null when Meta doesn't say. */
function deliversHere(ws: Workspace, v: unknown, key: string | undefined): boolean | null {
  const w = obj(v), url = str(w.phone_number) ?? str(w.whatsapp_business_account) ?? str(w.application);
  if (!url) return null;
  try { const u = new URL(url), base = process.env.HQ_PUBLIC_URL; return safeEqual(u.pathname.replace(/\/$/, ''), key ? `${hookPath(ws, 'whatsapp')}/${key}` : hookPath(ws, 'whatsapp')) && (!base || u.host === new URL(base).host); } catch { return false; }
}

/** `subscribe` is only set when the owner presses Connect: it asks Meta to send this account's messages to our app. Through a partner nothing is changed, because the subscription is the partner's. */
export async function testWhatsapp(ws: Workspace, subscribe = false) {
  try {
    const data = await graph(ws, (c) => `${encodeURIComponent(c.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating,is_on_biz_app,platform_type,webhook_configuration`);
    const row = await getIntegration(ws, 'whatsapp'), prev = row.account, cred = credentials(row), platform = str(data.platform_type);
    if (platform && platform !== 'CLOUD_API') throw new ApiError('WhatsApp', 400, 'This number is not connected to the WhatsApp Cloud API. If it was, open the WhatsApp Business app on the phone and check Settings > Account > Business Platform.');
    await claim(ws, 'whatsapp', { id: cred.phoneNumberId, name: str(data.display_phone_number) ?? '' });
    let webhooks = prev.webhooks ?? 'unknown';
    if (subscribe && cred.businessAccountId && !cred.deliveryKey) {
      const subscribed = async () => arr((await graph(ws, (c) => `${waba(c)}/subscribed_apps`)).data).length > 0;
      if (!(await subscribed())) await graph(ws, (c) => `${waba(c)}/subscribed_apps`, { method: 'POST' });
      webhooks = (await subscribed()) ? 'subscribed' : 'missing';
    }
    const here = deliversHere(ws, data.webhook_configuration, cred.deliveryKey);
    if (here !== null && webhooks !== 'missing') webhooks = here ? 'subscribed' : 'elsewhere';
    await markConnected(ws, 'whatsapp', { ...prev, name: str(data.verified_name) ?? '', phone: str(data.display_phone_number) ?? '', quality: str(data.quality_rating) ?? '', webhooks, phoneApp: data.is_on_biz_app === true ? 'yes' : 'no' });
    await markSynced(ws, 'whatsapp');
  } catch (e) { await markError(ws, 'whatsapp', e instanceof Error ? e.message : 'Check failed'); throw e; }
}

/** Contacts and up to six months of chats from the phone app. Meta allows each request once, within 24 hours of connecting. */
export async function importPhoneApp(ws: Workspace) {
  const { account } = await getIntegration(ws, 'whatsapp');
  if (account.phoneApp !== 'yes') throw new ApiError('WhatsApp', 400, 'This number is not used in the WhatsApp Business phone app, so there is nothing to bring over.');
  if (account.importAsked) throw new ApiError('WhatsApp', 400, 'Meta allows this only once per connection, and it was already asked for.');
  if (account.webhooks !== 'subscribed') throw new ApiError('WhatsApp', 400, 'Messages are not delivered to the headquarters yet. Fix that first, because the chats are sent only once.');
  for (const sync_type of account.contactsAsked ? ['history'] : ['smb_app_state_sync', 'history']) {
    await graph(ws, (c) => `${encodeURIComponent(c.phoneNumberId)}/smb_app_data`, { method: 'POST', body: { messaging_product: 'whatsapp', sync_type } });
    await patchAccount(ws, 'whatsapp', sync_type === 'history' ? { importAsked: new Date().toISOString() } : { contactsAsked: 'yes', importProgress: '0' });
  }
}

/** Meta opens the 24 hours for free text only for messages that reached the connected number, never for older chats. */
export const WINDOW_FROM = `(select max(x.at) from hq.messages x where x.workspace = c.workspace and x.conversation_id = c.id and x.direction = 'in' and not x.historic)`;
export const windowOpen = (from: string | null) => !!from && Date.now() - new Date(from).getTime() < 24 * 3600_000;

interface Target { id: string; window_from: string | null; customer_phone: string | null; user_id: string | null }
async function target(ws: Workspace, conversationId: string): Promise<Target> {
  const t = await one<Target>(`select id, ${WINDOW_FROM} as window_from, customer_phone, user_id from hq.conversations c where workspace = $1 and id = $2`, [ws, conversationId]);
  if (!t) throw new ApiError('WhatsApp', 404, 'This conversation no longer exists.');
  return t;
}
async function send(ws: Workspace, t: Target, message: Json, body: string, by: string) {
  let id = `demo-out-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (modeOf(ws) === 'live') {
    const own = credentials(await getIntegration(ws, 'whatsapp')).phoneNumberId;
    if (own) await claim(ws, 'whatsapp', { id: own, name: '' });
    const to = t.customer_phone ? { to: t.customer_phone } : { recipient: t.user_id ?? t.id };
    const r = await graph<{ messages?: { id: string }[] }>(ws, (c) => `${encodeURIComponent(c.phoneNumberId)}/messages`, { method: 'POST', body: { messaging_product: 'whatsapp', recipient_type: 'individual', ...to, ...message } });
    id = r.messages?.[0]?.id ?? id;
  }
  await recordOutbound(ws, { id, to: { phone: t.customer_phone, userId: t.user_id ?? (t.customer_phone ? null : t.id) }, type: String(message.type), body, at: new Date(), by });
  await publish(ws, 'whatsapp', 'employees');
}

/** Sends one free-form text. Only ever called from a person pressing Send. */
export async function sendReply(ws: Workspace, conversationId: string, text: string, by: string) {
  const t = await target(ws, conversationId);
  if (!windowOpen(t.window_from))
    throw new ApiError('WhatsApp', 400, 'More than 24 hours have passed since the customer wrote. WhatsApp only allows an approved template message now.');
  await send(ws, t, { type: 'text', text: { body: text } }, text, by);
}

/** The owner presses Connect. Only that ends a disconnection, and only if it works or leads to the question about the previous number (409). */
export async function connectWhatsapp(ws: Workspace) {
  const off = !!credentials(await getIntegration(ws, 'whatsapp')).off;
  if (off) await setWhatsappOff(ws, false);
  await testWhatsapp(ws, true).catch(async (e) => { if (off && !(e instanceof ApiError && e.status === 409)) await setWhatsappOff(ws, true); throw e; });
}

/* ---------- templates ---------- */
export interface Template { name: string; language: string; category: string; header: string | null; body: string; footer: string | null; buttons: string[]; fields: { key: string; part: 'header' | 'body'; name: string; example: string | null }[]; named: boolean }
const VARIABLE = /\{\{\s*([\w]+)\s*\}\}/g;
/** Null when the template needs something a form of text fields can't give it: a picture, a coupon code, a changing link. */
export function readTemplate(raw: unknown): Template | null {
  const t = obj(raw), parts = arr(t.components), part = (k: string) => parts.find((c) => str(c.type)?.toUpperCase() === k);
  const h = part('HEADER'), b = part('BODY'), buttons = arr(part('BUTTONS')?.buttons), name = str(t.name), language = str(t.language);
  const known = new Set(['HEADER', 'BODY', 'FOOTER', 'BUTTONS']);
  if (!name || !language || !b || str(t.status) !== 'APPROVED' || str(t.category) === 'AUTHENTICATION' || parts.some((c) => !known.has(str(c.type)?.toUpperCase() ?? ''))) return null;
  if (h && str(h.format)?.toUpperCase() !== 'TEXT') return null;
  if (buttons.some((x) => !['QUICK_REPLY', 'PHONE_NUMBER', 'URL'].includes(str(x.type)?.toUpperCase() ?? '') || /\{\{/.test(str(x.url) ?? ''))) return null;
  const named = str(t.parameter_format)?.toUpperCase() === 'NAMED';
  const read = (p: 'header' | 'body', text: string, ex: Json) => {
    const names = [...new Set([...text.matchAll(VARIABLE)].map((m) => m[1]))], pos = p === 'header' ? ex.header_text : Array.isArray(ex.body_text) ? ex.body_text[0] : null;
    return names.map((n, i) => ({ key: `${p}.${n}`, part: p, name: n, example: named ? str(arr(ex[`${p}_text_named_params`]).find((x) => str(x.param_name) === n)?.example) : Array.isArray(pos) ? str(pos[i]) : null }));
  };
  const header = h ? str(h.text) : null, text = str(b.text) ?? '';
  return { name, language, category: (str(t.category) ?? '').toLowerCase(), header, body: text, footer: str(part('FOOTER')?.text), buttons: buttons.map((x) => str(x.text) ?? ''), named, fields: [...read('header', header ?? '', obj(h?.example)), ...read('body', text, obj(b.example))] };
}
const DEMO_TEMPLATES = [
  { name: 'order_update', language: 'ar', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'مرحباً {{1}}، طلبك رقم {{2}} جاهز. أرسلنا لك الملفات على البريد.', example: { body_text: [['سارة', '10234']] } }] },
  { name: 'follow_up', language: 'en', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hello, you wrote to us earlier. Do you still need help? Reply to this message and we will continue.' }] },
];
export async function listTemplates(ws: Workspace): Promise<{ templates: Template[]; hidden: number }> {
  const raw: unknown[] = modeOf(ws) === 'demo' ? [...DEMO_TEMPLATES] : [];
  if (modeOf(ws) === 'live') for (let after: string | null = '', page = 0; after !== null && page < 10; page++) {
    const r: Json = await graph(ws, (c) => `${waba(c)}/message_templates?fields=name,language,status,category,components,parameter_format&limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`);
    raw.push(...arr(r.data));
    after = obj(r.paging).next ? str(obj(obj(r.paging).cursors).after) : null;
  }
  const templates = raw.map(readTemplate).filter((t) => t !== null);
  return { templates, hidden: raw.filter((t) => str(obj(t).status) === 'APPROVED').length - templates.length };
}
/** Sends one approved template with the values a person filled in. Allowed at any time, unlike free text. */
export async function sendTemplate(ws: Workspace, conversationId: string, name: string, language: string, values: Record<string, string>, by: string) {
  const t = await target(ws, conversationId), tpl = (await listTemplates(ws)).templates.find((x) => x.name === name && x.language === language);
  if (!tpl) throw new ApiError('WhatsApp', 404, 'This template is not approved any more. Reload the list.');
  const missing = tpl.fields.filter((f) => !values[f.key]?.trim());
  if (missing.length) throw new ApiError('WhatsApp', 400, `Fill in every field of the template: ${missing.map((f) => f.name).join(', ')}.`);
  const value = (f: Template['fields'][number]) => values[f.key].trim().replace(/\s+/g, ' '); // Meta refuses line breaks in a parameter
  const components = (['header', 'body'] as const).flatMap((p) => {
    const f = tpl.fields.filter((x) => x.part === p);
    return f.length ? [{ type: p, parameters: f.map((x) => ({ type: 'text', ...(tpl.named ? { parameter_name: x.name } : {}), text: value(x) })) }] : [];
  });
  const fill = (p: 'header' | 'body', text: string) => text.replace(VARIABLE, (_, n) => { const f = tpl.fields.find((x) => x.key === `${p}.${n}`); return f ? value(f) : ''; });
  await send(ws, t, { type: 'template', template: { name, language: { code: language }, ...(components.length ? { components } : {}) } }, [tpl.header && fill('header', tpl.header), fill('body', tpl.body), tpl.footer].filter(Boolean).join('\n'), by);
}

/* ---------- pictures, voice notes, documents ---------- */
export const MEDIA_LIMIT = 16 * 1024 * 1024;
const KEPT_BY_META = 7 * 86_400_000;

async function openMedia(ws: Workspace, mediaId: string): Promise<{ url: string; size: number; mime: string | null; token: string }> {
  const d = await graph(ws, (c) => `${encodeURIComponent(mediaId)}?phone_number_id=${encodeURIComponent(c.phoneNumberId)}`), url = str(d.url);
  if (!url) throw new ApiError('WhatsApp', 502, 'WhatsApp gave no address for this file.');
  return { url, size: Number(d.file_size) || 0, mime: str(d.mime_type)?.split(';')[0] ?? null, token: credentials(await getIntegration(ws, 'whatsapp')).accessToken };
}
/** Meta deletes received files after seven days, so each one is copied into our own database soon after it arrives. */
export async function saveMedia(ws: Workspace, limit = 10): Promise<number> {
  const rows = await q<{ message_id: string; media_id: string; attempts: number; created_at: string }>(
    `update hq.media set attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => (2 ^ least(attempts, 8))::int)
     where (workspace, message_id) in (select workspace, message_id from hq.media where workspace = $1 and state = 'pending' and next_attempt_at <= now() order by created_at limit $2::int) returning message_id, media_id, attempts, created_at`, [ws, limit]);
  let n = 0;
  for (const r of rows) {
    const done = (state: string, error: string | null) => q('update hq.media set state = $3, error = $4 where workspace = $1 and message_id = $2', [ws, r.message_id, state, error]);
    try {
      const f = await openMedia(ws, r.media_id);
      if (f.size > MEDIA_LIMIT) { await done('too_large', null); continue; }
      const res = await fetch(f.url, { headers: { authorization: `Bearer ${f.token}` }, signal: AbortSignal.timeout(45_000) });
      if (!res.ok) throw new Error(`WhatsApp answered ${res.status} for the file`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > MEDIA_LIMIT) { await done('too_large', null); continue; }
      await q(`update hq.media set state = 'saved', error = null, bytes = decode($3, 'base64'), size = $4::int, mime = coalesce(mime, $5) where workspace = $1 and message_id = $2`, [ws, r.message_id, bytes.toString('base64'), bytes.length, f.mime]);
      n++;
    } catch (e) {
      const old = Date.now() - new Date(r.created_at).getTime() > KEPT_BY_META;
      await done(old ? 'expired' : 'pending', e instanceof Error ? e.message.slice(0, 300) : 'failed');
    }
  }
  if (n) await publish(ws, 'whatsapp');
  return n;
}
/** A file too large to keep, straight from Meta while it still has it. */
export async function streamMedia(ws: Workspace, mediaId: string): Promise<Response> {
  const f = await openMedia(ws, mediaId);
  return fetch(f.url, { headers: { authorization: `Bearer ${f.token}` } });
}
