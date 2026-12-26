import { isIP } from 'node:net';
import { cookies } from 'next/headers';
import { asCompany, asSystem, one, q, tx } from '../db/client';
import { companyOf, FIRST, workspaceOf } from '../workspace';
import type { Permission, Role, Workspace } from '../types';
import { hashPassword, safeEqual, sha256, token, verifyPassword } from './crypto';
import { can } from './permissions';
import { furnish } from './employees';

export const SESSION_COOKIE = 'hq_session';
const DAYS = 14;

export interface Session {
  userId: string; name: string; email: string; role: Role;
  /** The company this person belongs to. It never comes from the browser. */
  companyId: string; company: string; workspace: Workspace; tokenHash: string;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function hasUsers() {
  return !!(await one('select 1 from hq.users where company_id = $1 limit 1', [FIRST]));
}
/** HQ_EMBEDDED_DB marks the local test version (scripts/hq-local.mjs), which listens on this computer only unless asked otherwise. */
const local = () => process.env.HQ_EMBEDDED_DB === '1';
/** In production the first owner account needs HQ_SETUP_TOKEN, so a stranger can't claim a fresh deployment. */
export const setupTokenRequired = () => process.env.NODE_ENV === 'production' && (!local() || !!process.env.HQ_SETUP_TOKEN?.trim());
/** Unencrypted only for the local version on http://localhost, where a Secure cookie would never come back. */
export const secureCookie = () => process.env.NODE_ENV === 'production' && (!local() || !!process.env.HQ_PUBLIC_URL?.startsWith('https://'));

export async function createOwner(input: { name: string; email: string; password: string; setupToken?: string }) {
  if (setupTokenRequired()) {
    const want = process.env.HQ_SETUP_TOKEN?.trim();
    if (!want) throw new HttpError(503, 'Set HQ_SETUP_TOKEN in the environment, then enter it here to create the owner account.');
    if (!input.setupToken || !safeEqual(input.setupToken, want)) throw new HttpError(403, 'The setup token is not correct.');
  }
  const hash = await hashPassword(input.password);
  const id = await tx(async (d) => {
    await d.q('lock table hq.users in exclusive mode');
    if ((await d.q('select 1 from hq.users where company_id = $1 limit 1', [FIRST])).length) throw new HttpError(409, 'An owner account already exists. Sign in instead.');
    const [u] = await d.q<{ id: string }>(`insert into hq.users (email, name, role, password_hash, company_id) values ($1,$2,'owner',$3,$4) returning id`, [input.email.toLowerCase(), input.name, hash, FIRST]);
    return u.id;
  });
  await furnish(FIRST, id, input.name);
  return id;
}

/* Sign-in attempts are counted in the database, so the limit holds however many servers are running. */
const WINDOW = 15;
export const attemptKeys = (ip: string, email = '') => [{ key: sha256(`ip:${ip}`), max: 40 }, ...(email ? [{ key: sha256(`who:${ip}:${email}`), max: 8 }, { key: sha256(`email:${email}`), max: 60 }] : [])];
export async function assertAttempts(keys: { key: string; max: number }[]) {
  for (const k of keys) {
    const r = await asSystem(() => one<{ n: number }>(`select count(*)::int as n from hq.login_attempts where key = $1 and at > now() - make_interval(mins => $2::int)`, [k.key, WINDOW]));
    if (r!.n >= k.max) throw new HttpError(429, `Too many attempts. Try again in ${WINDOW} minutes.`);
  }
}
export const noteAttempt = (keys: { key: string }[]) => asSystem(() => Promise.all(keys.map((k) => q('insert into hq.login_attempts (key) values ($1)', [k.key]))));

/** Changing a password signs that person out everywhere else. */
export async function setPassword(userId: string, password: string, keepSession: string | null) {
  await q('update hq.users set password_hash = $2 where id = $1::uuid', [userId, await hashPassword(password)]);
  await q('delete from hq.sessions where user_id = $1::uuid and token_hash is distinct from $2', [userId, keepSession]);
}
export async function changePassword(s: Session, current: string, next: string) {
  const u = await one<{ password_hash: string }>('select password_hash from hq.users where id = $1::uuid', [s.userId]);
  if (!u || !(await verifyPassword(current, u.password_hash))) throw new HttpError(403, 'Your current password is not correct.');
  await setPassword(s.userId, next, s.tokenHash);
}

const DUMMY = `${'00'.repeat(16)}:${'00'.repeat(64)}`;
export async function login(email: string, password: string): Promise<string> {
  const u = await one<{ id: string; password_hash: string; active: boolean }>('select u.id, u.password_hash, u.active and c.active as active from hq.users u join hq.companies c on c.id = u.company_id where u.email = $1', [email.toLowerCase()]);
  const ok = await verifyPassword(password, u?.password_hash ?? DUMMY); // same work whether or not the account exists
  if (!u || !ok || !u.active) throw new HttpError(401, 'Email or password is not correct.');
  return u.id;
}

export async function startSession(userId: string) {
  const t = token();
  await q('delete from hq.sessions where expires_at < now()');
  const u = await one<{ company_id: string }>('select company_id from hq.users where id = $1::uuid', [userId]);
  await q(`insert into hq.sessions (token_hash, user_id, workspace, expires_at) values ($1,$2,$3, now() + interval '${DAYS} days')`, [sha256(t), userId, workspaceOf(u!.company_id, 'live')]);
  (await cookies()).set(SESSION_COOKIE, t, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: DAYS * 86400,
    secure: secureCookie(),
  });
}
export async function endSession() {
  const jar = await cookies();
  const t = jar.get(SESSION_COOKIE)?.value;
  if (t) await q('delete from hq.sessions where token_hash = $1', [sha256(t)]);
  jar.delete(SESSION_COOKIE);
}

export async function getSession(): Promise<Session | null> {
  const t = (await cookies()).get(SESSION_COOKIE)?.value;
  return t ? sessionFor(sha256(t)) : null;
}
export async function sessionFor(h: string): Promise<Session | null> {
  const s = await one<Session & { stale: boolean }>(
    `select u.id as "userId", u.name, u.email, u.role, u.company_id as "companyId", c.name as company, s.workspace, s.token_hash as "tokenHash",
            s.last_seen_at < now() - interval '1 minute' as stale
     from hq.sessions s join hq.users u on u.id = s.user_id join hq.companies c on c.id = u.company_id
     where s.token_hash = $1 and s.expires_at > now() and u.active and c.active`, [h]);
  if (s && companyOf(s.workspace) !== s.companyId) return null; // never happens; if it did, it would open someone else's records
  if (s?.stale) await q('update hq.sessions set last_seen_at = now() where token_hash = $1', [h]);
  return s;
}

export async function requireSession(perm?: Permission): Promise<Session> {
  const s = await getSession();
  if (!s) throw new HttpError(401, 'Sign in to continue.');
  if (perm && !can(s.role, perm)) throw new HttpError(403, 'Your role does not have access to this.');
  return s;
}

/**
 * The way every signed-in request runs: who it is, whether the role allows it, and then everything inside that person's company.
 * Routes don't read the session themselves, so none can forget the boundary (tests/companies.test.ts checks that).
 */
export async function withSession(perm: Permission | null, fn: (s: Session) => Promise<Response>, onError: (e: unknown) => Response = errorResponse): Promise<Response> {
  try {
    const s = await requireSession(perm ?? undefined);
    return await asCompany(s.companyId, () => fn(s));
  } catch (e) { return onError(e); }
}

/** Cookies are SameSite=Lax; this also rejects cross-origin POSTs outright. The site's own address counts even when a proxy hides it from us. */
export function assertSameOrigin(req: Request) {
  const origin = req.headers.get('origin');
  if (!origin || origin === home()) return;
  const o = new URL(origin);
  // A website can point its own name at this computer, and would then pass as the same place. It can't do that with localhost or a bare address.
  if ((local() || process.env.NODE_ENV !== 'production') && o.hostname !== 'localhost' && !isIP(o.hostname.replace(/^\[|\]$/g, ''))) throw new HttpError(403, 'Cross-origin request refused.');
  if (o.host !== (req.headers.get('x-forwarded-host') ?? req.headers.get('host'))) throw new HttpError(403, 'Cross-origin request refused.');
}
const home = () => { try { return new URL(process.env.HQ_PUBLIC_URL!.trim()).origin; } catch { return null; } };

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
  const name = err instanceof Error ? err.name : 'Error';
  if (err instanceof Error && /DATABASE_(URL|CA_CERT)|HQ_ENCRYPTION_KEY/.test(err.message)) return Response.json({ error: err.message }, { status: 503 });
  if (name === 'ZodError') return Response.json({ error: 'Some of the submitted values are not valid.' }, { status: 400 });
  console.error('[hq]', err instanceof Error ? `${name}: ${err.message}\n${err.stack}` : err);
  return Response.json({ error: 'Something went wrong on our side. It has been logged.' }, { status: 500 });
}
