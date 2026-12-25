import { after } from 'next/server';
import { tick } from '@/hq/agents/tick';
import { errorResponse, getSession, requireSession } from '@/hq/core/auth';
import { q } from '@/hq/db/client';

export const maxDuration = 300;

/**
 * Server-sent events: `change` carries the topics that changed since the last message, never the data itself,
 * so every client re-reads through the permission-checked endpoints. The browser reconnects on its own when
 * the platform ends the request. An open screen also keeps the background work ticking.
 */
export async function GET(req: Request) {
  try {
    const s = await requireSession(), ws = s.workspace;
    const [{ id }] = await q<{ id: string }>('select coalesce(max(id),0)::text as id from hq.realtime');
    let last = id, open = true;
    req.signal.addEventListener('abort', () => { open = false; });
    const started = Date.now(), enc = new TextEncoder();
    let finish = () => {};
    const finished = new Promise<void>((r) => { finish = r; });
    after(() => finished);
    const stream = new ReadableStream({
      async start(c) {
        const send = (event: string, data: unknown) => c.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        try {
          send('hello', { workspace: ws });
          for (let i = 0; open && Date.now() - started < 280_000; i++) {
            const rows = await q<{ id: string; topic: string }>('select id::text as id, topic from hq.realtime where workspace = $1 and id > $2::bigint order by id', [ws, last]);
            if (rows.length) { last = rows[rows.length - 1].id; send('change', { topics: [...new Set(rows.map((r) => r.topic))] }); }
            if (i % 10 === 0) {
              const now = await getSession(); // signed out, deactivated or moved to the other workspace: stop
              if (!now || now.workspace !== ws) break;
              send('beat', { at: Date.now() });
              void tick(ws).catch((e) => console.error('[hq] tick', e instanceof Error ? e.message : e));
            }
            await new Promise((r) => setTimeout(r, 1500));
          }
        } catch (e) { if (open) console.error('[hq] stream', e instanceof Error ? e.message : e); }
        finally { finish(); try { c.close(); } catch { /* the client already left */ } }
      },
      cancel() { open = false; },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' } });
  } catch (e) { return errorResponse(e); }
}
