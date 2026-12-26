import { z } from 'zod';
import { assertAttempts, assertSameOrigin, attemptKeys, createOwner, endSession, errorResponse, login, noteAttempt, startSession } from '@/hq/core/auth';
import { audit } from '@/hq/core/events';
import { asCompany, one } from '@/hq/db/client';
import { FIRST, workspaceOf } from '@/hq/workspace';
import { clientKey } from '@/lib/security/rateLimit';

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
    const email = b.email.toLowerCase(), keys = attemptKeys(clientKey(req.headers), b.do === 'login' ? email : '');
    await assertAttempts(keys);
    const account = await one<{ company_id: string }>('select company_id from hq.users where email = $1', [email]), company = account?.company_id ?? FIRST;
    const note = (who: string, what: string) => asCompany(company, () => audit(workspaceOf(company, 'live'), who, what));
    let id: string;
    try { id = b.do === 'setup' ? await createOwner(b) : await login(b.email, b.password); }
    // Only addresses that have an account are written down: people sometimes type a password in the wrong field.
    catch (e) { await noteAttempt(keys); if (b.do === 'login') await note(account ? email : 'Unknown account', 'auth.failed'); throw e; }
    await note(email, b.do === 'setup' ? 'auth.owner_created' : 'auth.signed_in');
    await startSession(id);
    return Response.json({ ok: true });
  } catch (e) { return errorResponse(e); }
}
