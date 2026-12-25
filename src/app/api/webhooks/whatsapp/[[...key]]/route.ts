import { after } from 'next/server';
import { checkConversations } from '@/hq/agents/rules';
import { safeEqual } from '@/hq/core/crypto';
import { credentials, getIntegration } from '@/hq/integrations/store';
import { processEvent, receive, verifyWhatsapp } from '@/hq/integrations/webhooks';
import { saveMedia } from '@/hq/integrations/whatsapp';

export const maxDuration = 60;

/** Meta calls this once when the webhook URL is saved. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  try {
    const want = credentials(await getIntegration('live', 'whatsapp')).verifyToken;
    if (p.get('hub.mode') === 'subscribe' && want && safeEqual(p.get('hub.verify_token') ?? '', want)) return new Response(p.get('hub.challenge') ?? '', { headers: { 'content-type': 'text/plain' } });
  } catch { /* falls through */ }
  return new Response('Forbidden', { status: 403 });
}

/** `/api/webhooks/whatsapp` for our own Meta app, `/api/webhooks/whatsapp/<secret>` for a number connected through a partner. */
export async function POST(req: Request, ctx: { params: Promise<{ key?: string[] }> }) {
  try {
    const raw = await req.text();
    if (raw.length > 4_000_000) return new Response('Too large', { status: 413 });
    const v = verifyWhatsapp(raw, req.headers, credentials(await getIntegration('live', 'whatsapp')), (await ctx.params).key?.join('/') ?? null);
    if (!v.ok) return new Response(v.reason, { status: v.status });
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { return new Response('Bad JSON', { status: 400 }); }
    const id = await receive('live', 'whatsapp', raw, body);
    if (id) after(async () => { if (await processEvent(id)) { await checkConversations('live'); await saveMedia('live'); } });
    return Response.json({ received: true });
  } catch (e) {
    console.error('[hq] whatsapp webhook', e instanceof Error ? e.message : e);
    return new Response('Try again', { status: 500 });
  }
}
