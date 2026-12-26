import { after } from 'next/server';
import { ACTIONS, type ActionName } from '@/hq/core/actions';
import { assertSameOrigin, errorResponse, HttpError, withSession } from '@/hq/core/auth';
import { alertDevices } from '@/hq/core/push';
import { TaskError } from '@/hq/core/tasks';
import { asCompany } from '@/hq/db/client';
import { ApiError } from '@/hq/integrations/http';
import { rateLimit } from '@/lib/security/rateLimit';

export const maxDuration = 120;

const failed = (e: unknown) => (e instanceof TaskError ? Response.json({ error: e.message }, { status: 409 }) : e instanceof ApiError ? Response.json({ error: e.message }, { status: 502 }) : errorResponse(e));

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const body = (await req.json()) as { action?: string; input?: unknown };
    const a = Object.hasOwn(ACTIONS, body.action ?? '') ? ACTIONS[body.action as ActionName] : null;
    if (!a) throw new HttpError(404, 'Unknown action.');
    return await withSession(a.perm, async (s) => {
      if (!rateLimit(`hq-act:${s.userId}`, 120, 60_000).allowed) throw new HttpError(429, 'Too many actions at once. Wait a moment.');
      const result = (await a.run(s, a.schema.parse(body.input ?? {}))) ?? null;
      after(() => asCompany(s.companyId, () => alertDevices(s.workspace))); // someone may now be asked for a decision
      return Response.json({ ok: true, result });
    }, failed);
  } catch (e) { return failed(e); }
}
