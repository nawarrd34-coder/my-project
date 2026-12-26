import { encryptionReady, safeEqual } from '@/hq/core/crypto';
import { one, q } from '@/hq/db/client';
import { aiReady } from '@/hq/reports/ai';

/**
 * For an uptime monitor: 200 while the database answers and the background work keeps running, 503 otherwise.
 * With `Authorization: Bearer <CRON_SECRET>` it also says what is configured. It never returns a value or a secret.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim(), full = !!secret && safeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`);
  let db = false, beat: string | null = null, extra = {};
  try {
    const h = await one<{ at: string | null }>(`select min(value->>'at') as at from hq.settings where key = 'heartbeat' and (workspace = 'live' or workspace in (select id || ':live' from hq.companies where active))`);
    db = true; beat = h?.at ?? null;
    if (full) extra = {
      migrations: (await q<{ id: string }>('select id from hq.migrations order by id')).map((m) => m.id),
      integrations: await q(`select provider, status, last_sync_at, last_event_at from hq.integrations where workspace = 'live' order by provider`),
      companies: (await one<{ n: number }>('select count(*)::int as n from hq.companies where active'))!.n,
      webhooksWaiting: (await one<{ n: number }>(`select count(*)::int as n from hq.webhook_events where status in ('received','failed','processing')`))!.n,
      webhooksGivenUp: (await one<{ n: number }>(`select count(*)::int as n from hq.webhook_events where status = 'dead'`))!.n,
      configured: { encryptionKey: encryptionReady(), publicUrl: !!process.env.HQ_PUBLIC_URL, ai: aiReady() },
    };
  } catch (e) { console.error('[hq] health', e instanceof Error ? e.message : e); }
  // The scheduler runs every 15 minutes, and may start up to 15 minutes late.
  const background = !!beat && Date.now() - new Date(beat).getTime() < 45 * 60_000, ok = db && background;
  return Response.json({ ok, database: db, background, lastBackgroundRun: beat, ...extra }, { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}
