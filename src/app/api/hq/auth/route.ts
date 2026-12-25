import { z } from 'zod';
import { assertSameOrigin, createOwner, endSession, errorResponse, HttpError, login, startSession } from '@/hq/core/auth';
import { audit } from '@/hq/core/events';
import { one } from '@/hq/db/client';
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
    const limit = rateLimit(`hq-auth:${clientKey(req.headers)}`, 20, 10 * 60_000);
    if (!limit.allowed) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minutes.`);
    const email = b.email.toLowerCase(), known = () => one('select 1 from hq.users where email = $1', [email]);
    let id: string;
    try { id = b.do === 'setup' ? await createOwner(b) : await login(b.email, b.password); }
    // Only addresses that have an account are written down: people sometimes type a password in the wrong field.
    catch (e) { if (b.do === 'login') await audit('live', (await known()) ? email : 'Unknown account', 'auth.failed'); throw e; }
    await audit('live', email, b.do === 'setup' ? 'auth.owner_created' : 'auth.signed_in');
    await startSession(id);
    return Response.json({ ok: true });
  } catch (e) { return errorResponse(e); }
}
