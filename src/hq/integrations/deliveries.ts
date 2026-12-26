import { checkConversations, checkOrders } from '../agents/rules';
import { isActive } from '../core/company';
import { safeEqual } from '../core/crypto';
import { alertDevices } from '../core/push';
import { asCompany } from '../db/client';
import { workspaceOf } from '../workspace';
import { credentials, getIntegration } from './store';
import { processEvent, receive, verifySalla, verifyWhatsapp } from './webhooks';
import { saveMedia } from './whatsapp';

/** Runs after the answer is sent. */
type Defer = (work: () => Promise<void>) => void;
const MAX = 4_000_000;

/** The address names the company, and only that company's own secret can sign for it. */
async function deliver(name: string, req: Request, company: string, handle: (raw: string) => Promise<Response>): Promise<Response> {
  try {
    const raw = await req.text();
    if (raw.length > MAX) return new Response('Too large', { status: 413 });
    if (!(await isActive(company))) return new Response('Not found', { status: 404 });
    return await asCompany(company, () => handle(raw));
  } catch (e) {
    console.error(`[hq] ${name} webhook`, e instanceof Error ? e.message : e);
    return new Response('Try again', { status: 500 }); // not stored, so the sender must retry
  }
}
const parse = (raw: string): Record<string, unknown> | null => { try { const b: unknown = JSON.parse(raw); return b && typeof b === 'object' ? b as Record<string, unknown> : null; } catch { return null; } };

export const salla = (req: Request, company: string, defer: Defer) => deliver('salla', req, company, async (raw) => {
  const ws = workspaceOf(company, 'live'), v = verifySalla(raw, req.headers, credentials(await getIntegration(ws, 'salla')).webhookSecret);
  if (!v.ok) return new Response(v.reason, { status: v.status });
  const body = parse(raw);
  if (!body) return new Response('Bad JSON', { status: 400 });
  const id = await receive(ws, 'salla', raw, body);
  if (id) defer(() => asCompany(company, async () => { if (await processEvent(id)) { await checkOrders(ws); await alertDevices(ws); } }));
  return Response.json({ received: true, duplicate: !id });
});

/** Without a key for the company's own Meta app, with the secret key for a number connected through a partner. */
export const whatsapp = (req: Request, company: string, key: string | null, defer: Defer) => deliver('whatsapp', req, company, async (raw) => {
  const ws = workspaceOf(company, 'live'), v = verifyWhatsapp(raw, req.headers, credentials(await getIntegration(ws, 'whatsapp')), key);
  if (!v.ok) return new Response(v.reason, { status: v.status });
  const body = parse(raw);
  if (!body) return new Response('Bad JSON', { status: 400 });
  const id = await receive(ws, 'whatsapp', raw, body);
  if (id) defer(() => asCompany(company, async () => { if (await processEvent(id)) { await checkConversations(ws); await alertDevices(ws); await saveMedia(ws); } }));
  return Response.json({ received: true });
});

/** Meta calls this once when the webhook URL is saved. */
export async function whatsappVerify(req: Request, company: string): Promise<Response> {
  const p = new URL(req.url).searchParams;
  try {
    const want = await isActive(company) && await asCompany(company, async () => credentials(await getIntegration(workspaceOf(company, 'live'), 'whatsapp')).verifyToken);
    if (p.get('hub.mode') === 'subscribe' && want && safeEqual(p.get('hub.verify_token') ?? '', want)) return new Response(p.get('hub.challenge') ?? '', { headers: { 'content-type': 'text/plain' } });
  } catch { /* falls through */ }
  return new Response('Forbidden', { status: 403 });
}
