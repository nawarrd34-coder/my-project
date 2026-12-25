import { cookies } from 'next/headers';
import { one, q, tx } from '../db/client';
import type { Permission, Role, Workspace } from '../types';
import { hashPassword, safeEqual, sha256, token, verifyPassword } from './crypto';
import { can } from './permissions';
import { ensureWorkspace } from './employees';

export const SESSION_COOKIE = 'hq_session';
const DAYS = 14;

export interface Session {
  userId: string; name: string; email: string; role: Role; workspace: Workspace; tokenHash: string;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function hasUsers() {
  return !!(await one('select 1 from hq.users limit 1'));
}
/** In production the first owner account needs HQ_SETUP_TOKEN, so a stranger can't claim a fresh deployment. */
export const setupTokenRequired = () => process.env.NODE_ENV === 'production' && process.env.HQ_EMBEDDED_DB !== '1';

export async function createOwner(input: { name: string; email: string; password: string; setupToken?: string }) {
  if (setupTokenRequired()) {
    const want = process.env.HQ_SETUP_TOKEN?.trim();
    if (!want) throw new HttpError(503, 'Set HQ_SETUP_TOKEN in the environment, then enter it here to create the owner account.');
    if (!input.setupToken || !safeEqual(input.setupToken, want)) throw new HttpError(403, 'The setup token is not correct.');
  }
  const hash = await hashPassword(input.password);
  const id = await tx(async (d) => {
    await d.q('lock table hq.users in exclusive mode');
    if ((await d.q('select 1 from hq.users limit 1')).length) throw new HttpError(409, 'An owner account already exists. Sign in instead.');
    const [u] = await d.q<{ id: string }>(`insert into hq.users (email, name, role, password_hash) values ($1,$2,'owner',$3) returning id`, [input.email.toLowerCase(), input.name, hash]);
    return u.id;
  });
  for (const ws of ['live', 'demo'] as const) {
    await ensureWorkspace(ws);
    await q(`update hq.employees set user_id = $2, name = $3 where workspace = $1 and id = 'ceo'`, [ws, id, input.name]);
  }
  return id;
}

const DUMMY = `${'00'.repeat(16)}:${'00'.repeat(64)}`;
export async function login(email: string, password: string): Promise<string> {
  const u = await one<{ id: string; password_hash: string; active: boolean }>('select id, password_hash, active from hq.users where email = $1', [email.toLowerCase()]);
  const ok = await verifyPassword(password, u?.password_hash ?? DUMMY); // same work whether or not the account exists
  if (!u || !ok || !u.active) throw new HttpError(401, 'Email or password is not correct.');
  return u.id;
}

export async function startSession(userId: string) {
  const t = token();
  await q('delete from hq.sessions where expires_at < now()');
  await q(`insert into hq.sessions (token_hash, user_id, expires_at) values ($1,$2, now() + interval '${DAYS} days')`, [sha256(t), userId]);
  (await cookies()).set(SESSION_COOKIE, t, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: DAYS * 86400,
    secure: process.env.NODE_ENV === 'production' && process.env.HQ_EMBEDDED_DB !== '1',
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
  if (!t) return null;
  const h = sha256(t);
  const s = await one<Session & { stale: boolean }>(
    `select u.id as "userId", u.name, u.email, u.role, s.workspace, s.token_hash as "tokenHash",
            s.last_seen_at < now() - interval '1 minute' as stale
     from hq.sessions s join hq.users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now() and u.active`, [h]);
  if (s?.stale) await q('update hq.sessions set last_seen_at = now() where token_hash = $1', [h]);
  return s;
}

export async function requireSession(perm?: Permission): Promise<Session> {
  const s = await getSession();
  if (!s) throw new HttpError(401, 'Sign in to continue.');
  if (perm && !can(s.role, perm)) throw new HttpError(403, 'Your role does not have access to this.');
  return s;
}

/** Cookies are SameSite=Lax; this also rejects cross-origin POSTs outright. */
export function assertSameOrigin(req: Request) {
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  if (origin && new URL(origin).host !== host) throw new HttpError(403, 'Cross-origin request refused.');
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
  const name = err instanceof Error ? err.name : 'Error';
  if (err instanceof Error && /DATABASE_URL|HQ_ENCRYPTION_KEY/.test(err.message)) return Response.json({ error: err.message }, { status: 503 });
  if (name === 'ZodError') return Response.json({ error: 'Some of the submitted values are not valid.' }, { status: 400 });
  console.error('[hq]', err instanceof Error ? `${name}: ${err.message}\n${err.stack}` : err);
  return Response.json({ error: 'Something went wrong on our side. It has been logged.' }, { status: 500 });
}
