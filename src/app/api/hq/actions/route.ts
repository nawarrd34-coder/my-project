import { ACTIONS, type ActionName } from '@/hq/core/actions';
import { assertSameOrigin, errorResponse, HttpError, requireSession } from '@/hq/core/auth';
import { TaskError } from '@/hq/core/tasks';
import { ApiError } from '@/hq/integrations/http';
import { rateLimit } from '@/lib/security/rateLimit';

export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const body = (await req.json()) as { action?: string; input?: unknown };
    const a = Object.hasOwn(ACTIONS, body.action ?? '') ? ACTIONS[body.action as ActionName] : null;
    if (!a) throw new HttpError(404, 'Unknown action.');
    const s = await requireSession(a.perm ?? undefined);
    if (!rateLimit(`hq-act:${s.userId}`, 120, 60_000).allowed) throw new HttpError(429, 'Too many actions at once. Wait a moment.');
    return Response.json({ ok: true, result: (await a.run(s, a.schema.parse(body.input ?? {}))) ?? null });
  } catch (e) {
    if (e instanceof TaskError) return Response.json({ error: e.message }, { status: 409 });
    if (e instanceof ApiError) return Response.json({ error: e.message }, { status: 502 });
    return errorResponse(e);
  }
}
