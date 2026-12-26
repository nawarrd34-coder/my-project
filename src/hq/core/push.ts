import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { z } from 'zod';
import { one, q } from '../db/client';
import type { Role, Workspace } from '../types';
import { companyOf, modeOf, workspaceOf } from '../workspace';
import { HttpError, type Session } from './auth';
import { open, seal, sha256 } from './crypto';
import { alertsFor } from './notifications';

/**
 * Alerts on a device whose headquarters is closed, through the push service of its browser. The message is encrypted for that one device,
 * and says what kind of thing happened without names, because a locked screen can be read by anyone. A device belongs to a sign-in:
 * when that ends, so do its alerts.
 */

// The address comes from the browser, so it is only accepted when it belongs to a browser maker's push service.
const SERVICES = [/^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const isService = (v: string) => { try { const u = new URL(v); return u.protocol === 'https:' && !u.port && !u.username && !u.password && SERVICES.some((s) => s.test(u.hostname)); } catch { return false; } };
const Endpoint = z.string().max(1000).refine(isService, 'This browser uses a push service the headquarters does not know.');
const bytes = (n: number) => z.string().max(200).refine((v) => /^[\w-]+=*$/.test(v) && Buffer.from(v, 'base64url').length === n, 'This is not a valid device key.');
export const Device = z.object({ endpoint: Endpoint, keys: z.object({ p256dh: bytes(65), auth: bytes(16) }) });
export const DeviceAddress = z.object({ endpoint: Endpoint });
type Device = z.infer<typeof Device>;
interface Row { endpoint_hash: string; subscription_enc: string }

const home = (ws: Workspace) => workspaceOf(companyOf(ws), 'live');
const MAX_DEVICES = 10, GIVE_UP = 10;

/** Each company signs with its own key, made once. */
async function keys(ws: Workspace): Promise<{ publicKey: string; privateKey: string }> {
  const read = () => one<{ value: { sealed: string } }>(`select value from hq.settings where workspace = $1 and key = 'push'`, [home(ws)]);
  let r = await read();
  if (!r) {
    await q(`insert into hq.settings (workspace, key, value) values ($1,'push',$2::text::jsonb) on conflict (workspace, key) do nothing`, [home(ws), JSON.stringify({ sealed: seal(generateVAPIDKeys()) })]);
    r = await read(); // someone else may have been first
  }
  return open(r!.value.sealed);
}
export const pushKey = async (s: Session) => ({ key: (await keys(s.workspace)).publicKey });

export async function addDevice(s: Session, d: Device) {
  await q(`insert into hq.push_devices (workspace, endpoint_hash, session_hash, user_id, subscription_enc) values ($1,$2,$3,$4::uuid,$5)
    on conflict (workspace, endpoint_hash) do update set session_hash = excluded.session_hash, user_id = excluded.user_id, subscription_enc = excluded.subscription_enc, failures = 0`, [home(s.workspace), sha256(d.endpoint), s.tokenHash, s.userId, seal(d)]);
  await q(`delete from hq.push_devices where workspace = $1 and user_id = $2::uuid and endpoint_hash not in (select endpoint_hash from hq.push_devices where workspace = $1 and user_id = $2::uuid order by added_at desc limit ${MAX_DEVICES})`, [home(s.workspace), s.userId]);
}
export const removeDevice = (s: Session, endpoint: string) => q('delete from hq.push_devices where workspace = $1 and endpoint_hash = $2 and user_id = $3::uuid', [home(s.workspace), sha256(endpoint), s.userId]);

interface Message { title: string; body: string; to: string; tag: string }
/** What a push service needs to reach whoever runs this server. The site's address when it has one, never a person's. */
const subject = () => { const u = process.env.HQ_PUBLIC_URL?.trim(); return u?.startsWith('https://') ? new URL(u).origin : 'mailto:headquarters@example.com'; };

async function deliver(ws: Workspace, r: Row, m: Message): Promise<boolean> {
  const d = open<Device>(r.subscription_enc), vapid = await keys(ws);
  let status = 0;
  for (let i = 0; i < 2 && (status === 0 || status >= 500 || status === 429); i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 300));
    try {
      const x = generateRequestDetails(d, JSON.stringify(m), { vapidDetails: { subject: subject(), ...vapid }, TTL: 4 * 3600, urgency: 'high', contentEncoding: 'aes128gcm' });
      const res = await fetch(x.endpoint, { method: 'POST', headers: Object.fromEntries(Object.entries(x.headers).filter(([k]) => k !== 'Content-Length').map(([k, v]) => [k, String(v)])), body: new Uint8Array(x.body), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
      status = res.status; await res.body?.cancel();
    } catch { status = 0; }
  }
  const at = [home(ws), r.endpoint_hash];
  if (status >= 200 && status < 300) { await q('update hq.push_devices set failures = 0, last_ok_at = now() where workspace = $1 and endpoint_hash = $2', at); return true; }
  if (status === 404 || status === 410) await q('delete from hq.push_devices where workspace = $1 and endpoint_hash = $2', at); // the browser gave this address up
  else {
    console.error('[hq] push service answered', status || 'nothing');
    await q('update hq.push_devices set failures = failures + 1 where workspace = $1 and endpoint_hash = $2', at);
    await q(`delete from hq.push_devices where workspace = $1 and endpoint_hash = $2 and failures >= ${GIVE_UP}`, at);
  }
  return false;
}

/** Tells closed devices what is new since the last time. Claiming comes first, so two servers never tell the same thing twice. */
export async function sendAlerts(ws: Workspace): Promise<number> {
  if (modeOf(ws) !== 'live') return 0;
  const fresh = new Set((await q<{ id: string }>(`update hq.notifications set pushed_at = now() where workspace = $1 and pushed_at is null and at > now() - interval '15 minutes' returning id`, [ws])).map((x) => x.id));
  if (!fresh.size) return 0;
  const rows = await q<Row & { user_id: string; name: string; email: string; role: Role; company: string }>(
    `select d.endpoint_hash, d.subscription_enc, u.id as user_id, u.name, u.email, u.role, c.name as company
     from hq.push_devices d join hq.sessions s on s.token_hash = d.session_hash join hq.users u on u.id = d.user_id join hq.companies c on c.id = u.company_id
     where d.workspace = $1 and s.expires_at > now() and u.active and c.active`, [home(ws)]);
  let sent = 0;
  for (const id of new Set(rows.map((r) => r.user_id))) {
    const mine = rows.filter((r) => r.user_id === id), u = mine[0];
    const news = await alertsFor({ userId: id, name: u.name, email: u.email, role: u.role, companyId: companyOf(ws), company: u.company, workspace: ws, tokenHash: '' }, fresh);
    await Promise.all(mine.map(async (r) => { for (const n of news) if (await deliver(ws, r, { title: u.company, body: n.body, to: n.to, tag: `hq-${n.kind}` })) sent++; else break; }));
  }
  return sent;
}
/** For the places that finish after an answer was given: a push service that fails must not fail them. */
export const alertDevices = (ws: Workspace) => sendAlerts(ws).catch((e) => console.error('[hq] alerts', e instanceof Error ? e.message : e));

export async function testDevice(s: Session, endpoint: string) {
  const r = await one<Row>('select endpoint_hash, subscription_enc from hq.push_devices where workspace = $1 and endpoint_hash = $2 and session_hash = $3', [home(s.workspace), sha256(endpoint), s.tokenHash]);
  if (!r) throw new HttpError(409, 'This device is not registered. Turn alerts on again.');
  if (!(await deliver(s.workspace, r, { title: s.company, body: 'This is a test alert. This device is ready.', to: 'alerts', tag: 'hq-test' }))) throw new HttpError(502, 'The push service did not accept the test. Turn alerts off and on again.');
}
