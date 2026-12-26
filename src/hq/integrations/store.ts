import { randomBytes } from 'node:crypto';
import { one, q, tx } from '../db/client';
import { ApiError } from './http';
import { open, seal } from '../core/crypto';
import { publish } from '../core/events';
import { putSetting } from '../core/settings';
import type { Provider, Workspace } from '../types';
import { companyOf, FIRST } from '../workspace';

export interface IntegrationRow {
  workspace: Workspace;  provider: Provider; status: 'not_configured' | 'configured' | 'connected' | 'error';
  credentials_enc: string | null; tokens_enc: string | null; scopes: string;
  account: Record<string, string>; cursor: Record<string, unknown>;
  connected_at: string | null; token_expires_at: string | null; last_sync_at: string | null; last_event_at: string | null;
  last_error: string | null; last_error_at: string | null;
}
export interface Tokens { access: string; refresh?: string; expiresAt?: number }

/** Where each app credential can come from: the environment, or the encrypted Settings form. */
export const CREDENTIAL_FIELDS: Record<Provider, { key: string; env: string; label: string; secret: boolean; hint: string }[]> = {
  salla: [
    { key: 'clientId', env: 'SALLA_CLIENT_ID', label: 'Client ID', secret: false, hint: 'Salla Partners > your app > App keys' },
    { key: 'clientSecret', env: 'SALLA_CLIENT_SECRET', label: 'Client secret', secret: true, hint: 'Salla Partners > your app > App keys' },
    { key: 'webhookSecret', env: 'SALLA_WEBHOOK_SECRET', label: 'Webhook secret', secret: true, hint: 'Salla Partners > your app > Webhooks, security strategy "Signature"' },
  ],
  whatsapp: [
    { key: 'phoneNumberId', env: 'WHATSAPP_PHONE_NUMBER_ID', label: 'Phone number ID', secret: false, hint: 'Meta app > WhatsApp > API Setup' },
    { key: 'businessAccountId', env: 'WHATSAPP_BUSINESS_ACCOUNT_ID', label: 'WhatsApp Business Account ID', secret: false, hint: 'Same page as the phone number ID. Needed for templates and to switch message delivery on' },
    { key: 'accessToken', env: 'WHATSAPP_ACCESS_TOKEN', label: 'System user access token', secret: true, hint: 'Permanent token with whatsapp_business_messaging and whatsapp_business_management' },
    { key: 'appSecret', env: 'WHATSAPP_APP_SECRET', label: 'App secret', secret: true, hint: 'Meta app > App settings > Basic. Used to verify webhook signatures' },
    { key: 'verifyToken', env: 'WHATSAPP_VERIFY_TOKEN', label: 'Webhook verify token', secret: true, hint: 'Any random text. Enter the same text in the Meta webhook form' },
  ],
  tiktok: [
    { key: 'clientKey', env: 'TIKTOK_CLIENT_KEY', label: 'Client key', secret: false, hint: 'TikTok for Developers > your app' },
    { key: 'clientSecret', env: 'TIKTOK_CLIENT_SECRET', label: 'Client secret', secret: true, hint: 'TikTok for Developers > your app' },
  ],
};

export async function getIntegration(ws: Workspace, p: Provider): Promise<IntegrationRow> {
  const r = await one<IntegrationRow>('select * from hq.integrations where workspace = $1 and provider = $2', [ws, p]);
  if (r) return r;
  await q('insert into hq.integrations (workspace, provider) values ($1,$2) on conflict do nothing', [ws, p]);
  return (await one<IntegrationRow>('select * from hq.integrations where workspace = $1 and provider = $2', [ws, p]))!;
}

/** Keys set on the server belong to whoever runs it, which is the first company. Every other company enters its own. */
export const fromServer = (row: Pick<IntegrationRow, 'workspace'>, env: string) => (companyOf(row.workspace) === FIRST ? process.env[env]?.trim() || undefined : undefined);
/** Where a platform delivers this company's events. */
export const hookPath = (ws: Workspace, p: 'salla' | 'whatsapp') => (companyOf(ws) === FIRST ? `/api/webhooks/${p}` : `/api/webhooks/company/${companyOf(ws)}/${p}`);

export function credentials(row: IntegrationRow): Record<string, string> {
  const saved = row.credentials_enc ? open<Record<string, string>>(row.credentials_enc) : {};
  const out: Record<string, string> = {};
  for (const f of CREDENTIAL_FIELDS[row.provider]) {
    const v = fromServer(row, f.env) || saved[f.key];
    if (v) out[f.key] = v;
  }
  if (row.provider === 'whatsapp' && saved.deliveryKey) out.deliveryKey = saved.deliveryKey;
  if (row.provider === 'whatsapp' && saved.off) out.off = saved.off;
  return out;
}
/** Through a partner, messages are signed with the partner's app secret, which we never get: the secret address takes its place. */
export const missingCredentials = (row: IntegrationRow) => {
  const c = credentials(row);
  return CREDENTIAL_FIELDS[row.provider].filter((f) => !c[f.key] && !(f.key === 'appSecret' && c.deliveryKey)).map((f) => f.label);
};

export async function saveCredentials(ws: Workspace, p: Provider, input: Record<string, string>) {
  const row = await getIntegration(ws, p);
  const saved = row.credentials_enc ? open<Record<string, string>>(row.credentials_enc) : {};
  for (const f of CREDENTIAL_FIELDS[p]) if (input[f.key]?.trim()) saved[f.key] = input[f.key].trim();
  await q(`update hq.integrations set credentials_enc = $3, status = case when status = 'not_configured' then 'configured' else status end where workspace = $1 and provider = $2`, [ws, p, seal(saved)]);
  await publish(ws, 'integrations');
}

/** Turns the partner connection on (with a new secret address each time) or off. The key is returned once and kept encrypted. */
export async function setDeliveryKey(ws: Workspace, on: boolean): Promise<string | null> {
  const row = await getIntegration(ws, 'whatsapp'), saved = row.credentials_enc ? open<Record<string, string>>(row.credentials_enc) : {};
  if (on) saved.deliveryKey = randomBytes(32).toString('base64url'); else delete saved.deliveryKey;
  await q(`update hq.integrations set credentials_enc = $2 where workspace = $1 and provider = 'whatsapp'`, [ws, seal(saved)]);
  await publish(ws, 'integrations');
  return saved.deliveryKey ?? null;
}
/** WhatsApp works with a token the owner typed in, not with a sign-in, so "disconnected" is remembered until the owner connects again. */
export async function setWhatsappOff(ws: Workspace, off: boolean, forgetToken = false) {
  const row = await getIntegration(ws, 'whatsapp'), saved = row.credentials_enc ? open<Record<string, string>>(row.credentials_enc) : {};
  if (off) saved.off = '1'; else delete saved.off;
  if (forgetToken) delete saved.accessToken;
  await q(`update hq.integrations set credentials_enc = $2 where workspace = $1 and provider = 'whatsapp'`, [ws, seal(saved)]);
}
export async function patchAccount(ws: Workspace, p: Provider, patch: Record<string, string>) {
  await q('update hq.integrations set account = account || $3::text::jsonb where workspace = $1 and provider = $2', [ws, p, JSON.stringify(patch)]);
  await publish(ws, 'integrations');
}

export const readTokens = (row: IntegrationRow): Tokens | null => (row.tokens_enc ? open<Tokens>(row.tokens_enc) : null);

/** `account` is given when the access comes from a new sign-in: what was known about the account before no longer holds. */
export async function saveTokens(ws: Workspace, p: Provider, t: Tokens, scopes?: string, account?: Record<string, string>) {
  await q(`update hq.integrations set tokens_enc = $3, token_expires_at = $4::timestamptz, scopes = coalesce($5, scopes), account = case when $6::text is null then account else $6::text::jsonb end where workspace = $1 and provider = $2`,
    [ws, p, seal(t), t.expiresAt ? new Date(t.expiresAt).toISOString() : null, scopes ?? null, account ? JSON.stringify(account) : null]);
}

export async function markConnected(ws: Workspace, p: Provider, account?: Record<string, string>) {
  await q(`update hq.integrations set status = 'connected', connected_at = coalesce(connected_at, now()), last_error = null,
           account = case when $3::text is null then account else $3::text::jsonb end where workspace = $1 and provider = $2`,
    [ws, p, account ? JSON.stringify(account) : null]);
  await publish(ws, 'integrations', 'employees');
}
export async function markSynced(ws: Workspace, p: Provider) {
  await q(`update hq.integrations set status = 'connected', last_sync_at = now(), last_error = null where workspace = $1 and provider = $2`, [ws, p]);
  await publish(ws, 'integrations', 'employees');
}
export async function markError(ws: Workspace, p: Provider, message: string) {
  await q(`update hq.integrations set status = 'error', last_error = $3, last_error_at = now() where workspace = $1 and provider = $2`, [ws, p, message.slice(0, 500)]);
  await publish(ws, 'integrations', 'employees');
}
export const markEvent = (ws: Workspace, p: Provider) => q('update hq.integrations set last_event_at = now() where workspace = $1 and provider = $2', [ws, p]);
export const saveCursor = (ws: Workspace, p: Provider, cursor: Record<string, unknown>) =>
  q('update hq.integrations set cursor = $3::text::jsonb where workspace = $1 and provider = $2', [ws, p, JSON.stringify(cursor)]);

/* ---------- whose records these are ---------- */
interface Account { id: string; name: string }
/** The account whose records are stored, and a different one that is connected but has to wait for the owner's decision. */
type Holder = Account & { waiting?: Account };
const holderKey = (p: Provider) => `holder:${p}`;
const NAMES: Record<Provider, string> = { salla: 'Salla store', whatsapp: 'WhatsApp number', tiktok: 'TikTok account' };
export const holder = async (ws: Workspace, p: Provider) => (await one<{ value: Holder }>('select value from hq.settings where workspace = $1 and key = $2', [ws, holderKey(p)]))?.value ?? null;
const conflict = (p: Provider, h: Holder) => new ApiError(NAMES[p], 409, `This is a different ${NAMES[p]}. The headquarters still holds the records of ${h.name || 'the previous one'}. Choose in Settings > Integrations whether to erase them or keep both together. Nothing is read or sent until then.`);

/** Called before anything of an account is stored. A test account's records must never end up in the figures of the real one. */
export async function claim(ws: Workspace, p: Provider, a: Account) {
  const h = await holder(ws, p);
  if (h && h.id !== a.id) {
    if (h.waiting?.id !== a.id) { await putSetting(ws, holderKey(p), { id: h.id, name: h.name, waiting: a });
      // Facts about the previous account (its ID, whether its chats were brought over) must not be taken for the new one.
      await q('update hq.integrations set account = $3::text::jsonb where workspace = $1 and provider = $2', [ws, p, JSON.stringify(p === 'tiktok' ? { openId: a.id } : {})]);
      await publish(ws, 'integrations');
    }
    throw conflict(p, h);
  }
  if (!h || h.waiting || (a.name && a.name !== h.name)) await putSetting(ws, holderKey(p), { id: a.id, name: a.name || h?.name || '' });
}
export async function assertClaimed(ws: Workspace, p: Provider) {
  const h = await holder(ws, p);
  if (h?.waiting) throw conflict(p, h);
}

const RECORDS: Record<Provider, string[]> = { salla: ['orders', 'products'], whatsapp: ['media', 'response_turns', 'messages', 'conversations', 'contacts'], tiktok: ['social_videos', 'social_snapshots'] };
/** The owner's decision about the previous account's records, valid only for the new account that was shown (`to`). Messages that arrived meanwhile are then processed. */
export async function settlePrevious(ws: Workspace, p: Provider, keep: boolean, to: string): Promise<{ from: string; to: string } | null> {
  const done = await tx(async (d) => {
    const [row] = await d.q<{ value: Holder }>('select value from hq.settings where workspace = $1 and key = $2 for update', [ws, holderKey(p)]), h = row?.value, next = h?.waiting;
    if (!next) return null;
    if (next.id !== to) throw new ApiError(NAMES[p], 409, `The connected ${NAMES[p]} has changed since this was shown. Look at the names again, then choose.`);
    if (!keep) {
      for (const t of RECORDS[p]) await d.q(`delete from hq.${t} where workspace = $1`, [ws]);
      await d.q('delete from hq.tasks where workspace = $1 and source = $2', [ws, p]);
    }
    await d.q(`update hq.integrations set cursor = '{}', last_error = null, last_error_at = null where workspace = $1 and provider = $2`, [ws, p]);
    await d.q(`update hq.settings set value = $3::text::jsonb, updated_at = now() where workspace = $1 and key = $2`, [ws, holderKey(p), JSON.stringify(next)]);
    await d.q(`update hq.webhook_events set status = 'failed', attempts = 0, next_attempt_at = now() where workspace = $1 and provider = $2 and status in ('failed','dead')`, [ws, p]);
    return { from: h.name, to: next.name };
  });
  if (done) await publish(ws, 'integrations', 'orders', 'products', 'whatsapp', 'social', 'employees');
  return done;
}

export async function disconnect(ws: Workspace, p: Provider) {
  if (p === 'whatsapp') await setWhatsappOff(ws, true, true);
  await q(`update hq.integrations set tokens_enc = null, token_expires_at = null, connected_at = null, scopes = '', account = '{}', cursor = '{}', last_error = null,
    status = case when credentials_enc is null then 'not_configured' else 'configured' end where workspace = $1 and provider = $2`, [ws, p]);
  await q(`update hq.settings set value = value - 'waiting' where workspace = $1 and key = $2`, [ws, holderKey(p)]);
  await publish(ws, 'integrations', 'employees');
}
