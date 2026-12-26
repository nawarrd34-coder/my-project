/**
 * Adds one more company with its owner. Run it where DATABASE_URL points at the headquarters database:
 *   npm run hq:company -- "Company name" owner@example.com "Owner name"
 * It asks for the first password, so it never ends up in the shell history. There is no public sign-up.
 */
import { createInterface } from 'node:readline/promises';
import { createCompany } from '../src/hq/core/company';
import { audit } from '../src/hq/core/events';
import { workspaceOf } from '../src/hq/workspace';

async function main() {
  const [name, email, owner] = process.argv.slice(2).map((x) => x.trim());
  if (!name || !owner || !/^\S+@\S+\.\S+$/.test(email ?? '') || !process.env.DATABASE_URL) throw new Error('Usage: DATABASE_URL=... npm run hq:company -- "Company name" owner@example.com "Owner name"');
  const rl = createInterface({ input: process.stdin, output: process.stdout }), pw = (await rl.question(`First password for ${owner} (at least 10 characters): `)).trim();
  rl.close();
  if (pw.length < 10) throw new Error('The password is too short. Nothing was created.');
  const { id } = await createCompany({ name, ownerName: owner, ownerEmail: email, password: pw });
  await audit(workspaceOf(id, 'live'), 'Server console', 'company.created', name);
  console.log(`Done. ${name} has its own headquarters. ${owner} signs in at /hq/login with ${email}.`);
}
main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
