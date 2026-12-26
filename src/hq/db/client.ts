import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { workspaceOf } from '../workspace';
import { claimFolder } from './folder';
import { MIGRATIONS } from './migrations';

/**
 * One tiny interface over two engines:
 *  - DATABASE_URL set   -> any PostgreSQL (Supabase, Neon, RDS...) through postgres.js
 *  - DATABASE_URL empty -> embedded PostgreSQL (PGlite) under .data/, for local development only
 *
 * JSON parameters must be written as `$n::text::jsonb` and passed with JSON.stringify, which both
 * engines treat the same way.
 */
export interface Db {
  q<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

interface Engine extends Db {
  kind: 'postgres' | 'embedded';
  /** One statement inside a company's boundary. */
  within<T = Record<string, unknown>>(company: string, text: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  /** Several statements in one transaction: all of them, or none. */
  migrate(sql: string): Promise<void>;
}

/**
 * The driver connects unencrypted unless told otherwise. A server on the internet must be encrypted and prove who it is, by a public
 * certificate or by DATABASE_CA_CERT (Supabase has its own authority). Anything weaker has to be asked for with sslmode or PGSSLMODE.
 */
export function encryption(url: string, env: Record<string, string | undefined> = process.env): { ssl?: 'verify-full' | { ca: string; rejectUnauthorized: true } } {
  let host = '.'; // several hosts in one address can't be parsed, and are not this computer
  try { host = new URL(url).hostname; } catch { /* keep */ }
  if (host === '[::1]' || /^127\./.test(host) || (!host.startsWith('[') && !host.includes('.'))) return {}; // this computer, or a name on a private container network
  const ca = env.DATABASE_CA_CERT?.replaceAll('\\n', '\n').trim();
  if (ca) {
    if (!ca.startsWith('-----BEGIN CERTIFICATE-----')) throw new Error('DATABASE_CA_CERT must hold the text of the certificate, beginning with -----BEGIN CERTIFICATE-----.');
    return { ssl: { ca, rejectUnauthorized: true } };
  }
  return /[?&]ssl(mode|rootcert)?=/.test(url) || env.PGSSLMODE || env.PGSSL ? {} : { ssl: 'verify-full' };
}

/** Says what to do when the server could not prove who it is. */
export function explainConnection(err: unknown): unknown {
  const code = String((err as { code?: unknown } | null)?.code ?? '');
  return /CERT|VERIFY|SELF_SIGNED/.test(code) ? new Error("The database could not prove its identity, so nothing was sent to it. Save your provider's CA certificate as DATABASE_CA_CERT and check the address in DATABASE_URL.", { cause: err }) : err;
}

/**
 * The database's own boundary between companies. For the length of one transaction the connection becomes `hq_company`, a role that
 * is held to row level security, and names the company it works for. A query that forgets its `where workspace = $1` finds nothing of others.
 */
const ENTER = `select set_config('hq.company', $1, true), set_config('hq.live', $2, true), set_config('hq.demo', $3, true), set_config('role', 'hq_company', true)`;
const entry = (company: string) => [company, workspaceOf(company, 'live'), workspaceOf(company, 'demo')];

async function openPostgres(url: string): Promise<Engine> {
  const { default: postgres } = await import('postgres');
  // Supabase's transaction pooler (port 6543) has no prepared statements. It also gives a connection to somebody else as soon as it has seen
  // one answer, so a query sent early can hang or come back with other people's rows: one query at a time on each connection.
  const sql = postgres(url, { ...encryption(url), prepare: false, max_pipeline: 1, max: 5, idle_timeout: 20, onnotice: () => {} });
  type Runner = Pick<typeof sql, 'unsafe'>;
  const wrap = (r: Runner): Db => ({
    q: async <T,>(text: string, params: unknown[] = []) => [...(await r.unsafe(text, params as never[]))] as T[],
    tx: () => Promise.reject(new Error('nested transactions are not supported')),
  });
  /** Inside a transaction the driver does not hold queries back by itself, so each one waits here for the one before it. */
  const inOrder = (t: Runner): Db => {
    const db = wrap(t);
    let last: Promise<unknown> = Promise.resolve();
    return { ...db, q: <T,>(text: string, params?: unknown[]) => { const mine = last.then(() => db.q<T>(text, params)); last = mine.catch(() => {}); return mine; } };
  };
  const tx = async <T,>(fn: (db: Db) => Promise<T>) => (await sql.begin((t) => fn(inOrder(t as unknown as Runner)))) as T;
  return {
    kind: 'postgres',
    q: wrap(sql).q,
    within: <T,>(company: string, text: string, params: unknown[] = []) => tx(async (d) => { await d.q(ENTER, entry(company)); return d.q<T>(text, params); }),
    tx,
    exec: async (text) => void (await sql.unsafe(text)),
    migrate: async (text) => void (await sql.begin((t) => t.unsafe(text))),
  };
}

async function openEmbedded(dir: string | undefined): Promise<Engine> {
  const { PGlite } = await import('@electric-sql/pglite');
  const release = dir ? claimFolder(dir) : null;
  if (dir) mkdirSync(dir, { recursive: true });
  const pg = await PGlite.create(dir).catch((e) => { release?.(); throw e; });
  // Closing the local version: an open browser tab keeps its live connection, and the server would wait for it for ever.
  if (dir) for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void pg.close().catch(() => {}).finally(() => process.exit(0)));
  type Runner = Pick<typeof pg, 'query'>;
  const wrap = (r: Runner): Db => ({
    q: async <T,>(text: string, params: unknown[] = []) => (await r.query<T>(text, params)).rows,
    tx: () => Promise.reject(new Error('nested transactions are not supported')),
  });
  return {
    kind: 'embedded',
    q: wrap(pg).q,
    within: async <T,>(company: string, text: string, params: unknown[] = []) => (await pg.transaction(async (t) => { await t.query(ENTER, entry(company)); return (await t.query<T>(text, params)).rows; })) as T[],
    tx: async <T,>(fn: (db: Db) => Promise<T>) => (await pg.transaction((t) => fn(wrap(t as unknown as Runner)))) as T,
    exec: async (text) => void (await pg.exec(text)),
    migrate: async (text) => void (await pg.transaction((t) => t.exec(text))),
  };
}

async function migrate(db: Engine) {
  await db.exec('create schema if not exists hq; create table if not exists hq.migrations (id text primary key, at timestamptz not null default now());');
  for (const m of MIGRATIONS) {
    if ((await db.q('select 1 from hq.migrations where id = $1', [m.id])).length) continue;
    // The insert comes first: a second instance migrating at the same time waits on it, then fails cleanly.
    await db.migrate(`insert into hq.migrations (id) values ('${m.id}'); ${m.sql}`).catch(async (err) => {
      if (!(await db.q('select 1 from hq.migrations where id = $1', [m.id])).length) throw err;
    });
  }
}

export class DatabaseNotConfigured extends Error {
  constructor() {
    super('DATABASE_URL is not set. The headquarters needs a PostgreSQL database in production.');
  }
}

const store = globalThis as unknown as { __hqDb?: Promise<Engine> };

export function db(): Promise<Engine> {
  store.__hqDb ??= (async () => {
    const url = process.env.DATABASE_URL?.trim();
    let engine: Engine;
    if (url) engine = await openPostgres(url);
    else if (process.env.HQ_TEST_DB === 'memory') engine = await openEmbedded(undefined);
    else if (process.env.NODE_ENV === 'production' && process.env.HQ_EMBEDDED_DB !== '1') throw new DatabaseNotConfigured();
    else engine = await openEmbedded(path.join(process.cwd(), '.data', 'hq'));
    await migrate(engine);
    return engine;
  })().catch((err) => {
    store.__hqDb = undefined;
    throw explainConnection(err);
  });
  return store.__hqDb;
}

const scopes = globalThis as unknown as { __hqScope?: AsyncLocalStorage<string | null> };
const scope = (scopes.__hqScope ??= new AsyncLocalStorage<string | null>());
/** The company the running code works for, or null for the server's own work: signing in, migrations, listing companies. */
export const currentCompany = () => scope.getStore() ?? null;
/** Everything `fn` reads or writes, however deep, stays inside one company. A company's work can never open another's. */
export function asCompany<T>(company: string, fn: () => Promise<T>): Promise<T> {
  const now = currentCompany();
  if (now && now !== company) return Promise.reject(new Error('Work for one company can not open the records of another.'));
  return scope.run(company, fn);
}
/** For the few tables that belong to the server and hold no business data: locks and sign-in counters. */
export const asSystem = <T>(fn: () => Promise<T>): Promise<T> => scope.run(null, fn);

export async function q<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const e = await db(), company = currentCompany();
  return company ? e.within<T>(company, text, params) : e.q<T>(text, params);
}
export async function one<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T | null> {
  return (await q<T>(text, params))[0] ?? null;
}
export async function tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const e = await db(), company = currentCompany();
  return e.tx(async (d) => { if (company) await d.q(ENTER, entry(company)); return fn(d); });
}

/** Takes a named lock for `seconds`; false when another instance holds it. */
export async function lease(name: string, seconds: number): Promise<boolean> {
  const rows = await asSystem(() => q(
    `insert into hq.leases (name, until) values ($1, now() + make_interval(secs => $2::int))
     on conflict (name) do update set until = excluded.until where hq.leases.until < now() returning name`,
    [name, seconds],
  ));
  return rows.length > 0;
}
export const release = (name: string) => asSystem(() => q('delete from hq.leases where name = $1', [name]));
