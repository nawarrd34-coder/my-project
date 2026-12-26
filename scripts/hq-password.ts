/**
 * Sets a new password for one account, for an owner who is locked out. Run it where DATABASE_URL points at the
 * headquarters database:  npm run hq:password -- someone@example.com
 * It asks for the password, so it never ends up in the shell history.
 */
import { createInterface } from 'node:readline/promises';
import { setPassword } from '../src/hq/core/auth';
import { audit } from '../src/hq/core/events';
import { one } from '../src/hq/db/client';
import { workspaceOf } from '../src/hq/workspace';

async function main() {
  const email = process.argv[2]?.toLowerCase();
  if (!email || !process.env.DATABASE_URL) throw new Error('Usage: DATABASE_URL=... npm run hq:password -- someone@example.com');
  const u = await one<{ id: string; company_id: string }>('select id, company_id from hq.users where email = $1', [email]);
  if (!u) throw new Error('No account uses this email.');
  const rl = createInterface({ input: process.stdin, output: process.stdout }), pw = (await rl.question('New password (at least 10 characters): ')).trim();
  rl.close();
  if (pw.length < 10) throw new Error('The password is too short. Nothing was changed.');
  await setPassword(u.id, pw, null);
  await audit(workspaceOf(u.company_id, 'live'), 'Server console', 'auth.password_reset', email);
  console.log('Done. Every open session of this account was signed out.');
}
main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
