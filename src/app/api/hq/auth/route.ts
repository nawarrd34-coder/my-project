import { z } from 'zod';
import { assertSameOrigin, createOwner, endSession, errorResponse, HttpError, login, startSession } from '@/hq/core/auth';
import { clientKey, rateLimit } from '@/lib/security/rateLimit';

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('login'), email: z.string().email().max(200), password: z.string().min(1).max(200) }),
  z.object({ do: z.literal('setup'), name: z.string().trim().min(1).max(80), email: z.string().email().max(200), password: z.string().min(10, 'short').max(200), setupToken: z.string().max(300).optional() }),
  z.object({ do: z.literal('logout') }),
]);

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const b = Body.parse(await req.json());
    if (b.do === 'logout') { await endSession(); return Response.json({ ok: true }); }
    const limit = rateLimit(`hq-auth:${clientKey(req.headers)}`, 10, 10 * 60_000);
    if (!limit.allowed) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minutes.`);
    await startSession(b.do === 'setup' ? await createOwner(b) : await login(b.email, b.password));
    return Response.json({ ok: true });
  } catch (e) { return errorResponse(e); }
}
