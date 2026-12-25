import { mkdirSync } from 'node:fs';
import path from 'node:path';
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
  exec(sql: string): Promise<void>;
}

/** The driver connects unencrypted unless told otherwise, and providers such as Supabase don't say so in the address they show. */
export function encryption(url: string): { ssl?: 'require' } {
  if (/[?&]ssl(mode|rootcert)?=/.test(url)) return {};
  let host = '';
  try { host = new URL(url).hostname; } catch { return { ssl: 'require' }; } // several hosts in one address
  const local = host === '[::1]' || /^127\./.test(host) || (!host.startsWith('[') && !host.includes('.')); // this computer, or a name on a private container network
  return local ? {} : { ssl: 'require' };
}

async function openPostgres(url: string): Promise<Engine> {
  const { default: postgres } = await import('postgres');
  // prepare:false keeps Supabase's transaction pooler (port 6543) working.
  const sql = postgres(url, { ...encryption(url), prepare: false, max: 5, idle_timeout: 20, onnotice: () => {} });
  type Runner = Pick<typeof sql, 'unsafe'>;
  const wrap = (r: Runner): Db => ({
    q: async <T,>(text: string, params: unknown[] = []) => [...(await r.unsafe(text, params as never[]))] as T[],
    tx: () => Promise.reject(new Error('nested transactions are not supported')),
  });
  return {
    kind: 'postgres',
    q: wrap(sql).q,
    tx: async <T,>(fn: (db: Db) => Promise<T>) => (await sql.begin((t) => fn(wrap(t as unknown as Runner)))) as T,
    exec: async (text) => void (await sql.unsafe(text)),
  };
}

async function openEmbedded(dir: string | undefined): Promise<Engine> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) mkdirSync(dir, { recursive: true });
  const pg = await PGlite.create(dir);
  type Runner = Pick<typeof pg, 'query'>;
  const wrap = (r: Runner): Db => ({
    q: async <T,>(text: string, params: unknown[] = []) => (await r.query<T>(text, params)).rows,
    tx: () => Promise.reject(new Error('nested transactions are not supported')),
  });
  return {
    kind: 'embedded',
    q: wrap(pg).q,
    tx: async <T,>(fn: (db: Db) => Promise<T>) => (await pg.transaction((t) => fn(wrap(t as unknown as Runner)))) as T,
    exec: async (text) => void (await pg.exec(text)),
  };
}

async function migrate(db: Engine) {
  await db.exec('create schema if not exists hq; create table if not exists hq.migrations (id text primary key, at timestamptz not null default now());');
  for (const m of MIGRATIONS) {
    if ((await db.q('select 1 from hq.migrations where id = $1', [m.id])).length) continue;
    // The insert comes first: a second instance migrating at the same time waits on it, then fails cleanly.
    await db.exec(`begin; insert into hq.migrations (id) values ('${m.id}'); ${m.sql}; commit;`).catch(async (err) => {
      await db.exec('rollback').catch(() => {});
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
    throw err;
  });
  return store.__hqDb;
}

export async function q<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db()).q<T>(text, params);
}
export async function one<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T | null> {
  return (await q<T>(text, params))[0] ?? null;
}
export async function tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  return (await db()).tx(fn);
}

/** Takes a named lock for `seconds`; false when another instance holds it. */
export async function lease(name: string, seconds: number): Promise<boolean> {
  const rows = await q(
    `insert into hq.leases (name, until) values ($1, now() + make_interval(secs => $2::int))
     on conflict (name) do update set until = excluded.until where hq.leases.until < now() returning name`,
    [name, seconds],
  );
  return rows.length > 0;
}
export const release = (name: string) => q('delete from hq.leases where name = $1', [name]);
