import { redirect } from 'next/navigation';
import { getSession, hasUsers, setupTokenRequired } from '@/hq/core/auth';
import { encryptionReady } from '@/hq/core/crypto';
import { DatabaseNotConfigured } from '@/hq/db/client';
import { Login } from '@/hq/ui/Login';

export const dynamic = 'force-dynamic';

export default async function Page() {
  let setup = false, signedIn = false, problem: string | null = encryptionReady() ? null : 'HQ_ENCRYPTION_KEY is not set on the server. See docs/hq/SETUP.md.';
  if (!problem) try { signedIn = !!(await getSession()); setup = !(await hasUsers()); } catch (e) {
    console.error('[hq] login page', e instanceof Error ? e.message : e);
    problem = e instanceof DatabaseNotConfigured ? `${e.message} See docs/hq/SETUP.md.` : 'The database could not be reached. The server log has the details.';
  }
  if (signedIn) redirect('/hq');
  return <Login setup={setup} needsToken={setupTokenRequired()} problem={problem} />;
}
