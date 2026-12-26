/* The local test version: one computer, a database in a folder, and possibly a private forwarded address in front of it. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

const env = process.env as Record<string, string | undefined>, KEYS = ['NODE_ENV', 'HQ_EMBEDDED_DB', 'HQ_SETUP_TOKEN', 'HQ_PUBLIC_URL'], was = Object.fromEntries(KEYS.map((k) => [k, env[k]]));
const set = (v: Record<string, string>) => { for (const k of KEYS) delete env[k]; Object.assign(env, v); };
afterEach(() => { for (const k of KEYS) if (was[k] === undefined) delete env[k]; else env[k] = was[k]; });
const auth = () => import('../src/hq/core/auth');
const post = (origin: string, headers: Record<string, string>) => new Request('http://localhost:3000/api/hq/auth', { method: 'POST', headers: { origin, ...headers } });

test('a form is accepted from the address the site is configured for, and from no other', async () => {
  const { assertSameOrigin } = await auth();
  const near = { host: 'localhost:3000', 'x-forwarded-host': 'localhost:3000' }; // what a port forwarder passes on
  set({ HQ_PUBLIC_URL: 'https://name-3000.app.github.dev' });
  assert.doesNotThrow(() => assertSameOrigin(post('https://name-3000.app.github.dev', near)));
  assert.throws(() => assertSameOrigin(post('https://evil.example', near)), /Cross-origin/); assert.throws(() => assertSameOrigin(post('https://other-3000.app.github.dev', near)), /Cross-origin/);
  assert.throws(() => assertSameOrigin(post('http://name-3000.app.github.dev', near)), /Cross-origin/, 'the same name without encryption is another place');
  set({}); assert.throws(() => assertSameOrigin(post('https://name-3000.app.github.dev', near)), /Cross-origin/);
});

test('the first owner needs a code when others can reach the server, and none on one computer alone', async () => {
  const { setupTokenRequired } = await auth();
  set({ NODE_ENV: 'production', HQ_EMBEDDED_DB: '1' }); assert.equal(setupTokenRequired(), false);
  set({ NODE_ENV: 'production', HQ_EMBEDDED_DB: '1', HQ_SETUP_TOKEN: 'abc' }); assert.equal(setupTokenRequired(), true);
  set({ NODE_ENV: 'production' }); assert.equal(setupTokenRequired(), true);
});

test('the sign-in cookie only travels encrypted wherever the address is encrypted', async () => {
  const { secureCookie } = await auth();
  set({ NODE_ENV: 'production' }); assert.equal(secureCookie(), true);
  set({ NODE_ENV: 'production', HQ_EMBEDDED_DB: '1' }); assert.equal(secureCookie(), false);
  set({ NODE_ENV: 'production', HQ_EMBEDDED_DB: '1', HQ_PUBLIC_URL: 'https://name-3000.app.github.dev' }); assert.equal(secureCookie(), true);
});

test('one folder is never opened by two servers at once', async () => {
  const { claimFolder } = await import('../src/hq/db/folder');
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'hq-')), 'hq'), lock = `${dir}.lock`;
  const release = claimFolder(dir); assert.equal(readFileSync(lock, 'utf8'), String(process.pid)); assert.doesNotThrow(() => claimFolder(dir), 'the same server may open it again'); release();
  writeFileSync(lock, String(process.ppid)); assert.throws(() => claimFolder(dir), /already open/);
  utimesSync(lock, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000)); assert.doesNotThrow(() => claimFolder(dir)(), 'left behind by a computer that was switched off');
  writeFileSync(lock, '999999999'); assert.doesNotThrow(() => claimFolder(dir)(), 'left behind by a server that has gone');
});

test('a website that points its own name at this computer can\'t post to the local version', async () => {
  const { assertSameOrigin } = await auth(), ask = (origin: string) => () => assertSameOrigin(post(origin, { host: new URL(origin).host, 'x-forwarded-host': new URL(origin).host }));
  for (const mode of [{ NODE_ENV: 'production', HQ_EMBEDDED_DB: '1' }, { NODE_ENV: 'development' }] as Record<string, string>[]) {
    set(mode); assert.throws(ask('http://evil.example:3000'), /Cross-origin/); assert.throws(ask('http://127.0.0.1.evil.example:3000'), /Cross-origin/);
    for (const o of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000', 'http://192.168.1.20:3000']) assert.doesNotThrow(ask(o), o);
  }
  set({ NODE_ENV: 'production' }); assert.doesNotThrow(ask('https://hq.example'), 'a hosted site has its own name');
});

test('phone mode is refused with a real database, because its connection is not encrypted', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['scripts/hq-local.mjs', '--phone', '--check'], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: 'postgresql://u:p@db.example/x' } });
  assert.equal(r.status, 1); assert.match(r.stderr, /DATABASE_URL/); assert.ok(!r.stderr.includes('u:p'));
  assert.equal(spawnSync(process.execPath, ['scripts/hq-local.mjs', '--check'], { env: { ...process.env, DATABASE_URL: 'postgresql://u:p@db.example/x' } }).status, 0);
});
