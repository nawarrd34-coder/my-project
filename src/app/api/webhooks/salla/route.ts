import { after } from 'next/server';
import { checkOrders } from '@/hq/agents/rules';
import { processEvent, receive, verifySalla } from '@/hq/integrations/webhooks';
import { credentials, getIntegration } from '@/hq/integrations/store';

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const raw = await req.text();
    if (raw.length > 4_000_000) return new Response('Too large', { status: 413 });
    const v = verifySalla(raw, req.headers, credentials(await getIntegration('live', 'salla')).webhookSecret);
    if (!v.ok) return new Response(v.reason, { status: v.status });
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { return new Response('Bad JSON', { status: 400 }); }
    const id = await receive('live', 'salla', raw, body);
    if (id) after(async () => { if (await processEvent(id)) await checkOrders('live'); });
    return Response.json({ received: true, duplicate: !id });
  } catch (e) {
    console.error('[hq] salla webhook', e instanceof Error ? e.message : e);
    return new Response('Try again', { status: 500 }); // not stored, so the sender must retry
  }
}
