/* Alerts on a phone while the headquarters is closed. The stand-in push service opens each message with the phone's own key, as a real phone does. */
import assert from 'node:assert/strict';
import { createECDH, randomBytes, verify, createPublicKey } from 'node:crypto';
import { createRequire } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';

process.env.HQ_ENCRYPTION_KEY = 'test-key-that-is-long-enough-to-be-accepted-0123';
process.env.HQ_TEST_DB = 'memory';
delete process.env.ANTHROPIC_API_KEY;
if (process.env.HQ_TEST_DATABASE_URL_5) process.env.DATABASE_URL = process.env.HQ_TEST_DATABASE_URL_5; else delete process.env.DATABASE_URL;
const ece = createRequire(createRequire(import.meta.url).resolve('web-push'))('http_ece') as { decrypt(b: Buffer, o: object): Buffer };

type M = typeof import('./hq.modules');
type S = import('../src/hq/core/auth').Session;
let m: M, owner: S, lama: S, finance: S;
const inside = <T,>(s: S, fn: () => Promise<T>) => m.db.asCompany(s.companyId, fn);
const act = (s: S, name: string, input: unknown = {}) => inside(s, async () => { const x = m.actions.ACTIONS[name as keyof typeof m.actions.ACTIONS]; assert.ok(x, `no action ${name}`); return x.run(s as never, x.schema.parse(input)) as Promise<never>; });

/* ---------- phones and their push service ---------- */
interface Phone { endpoint: string; keys: { p256dh: string; auth: string }; got: { title: string; body: string; to: string; tag: string }[]; ecdh: ReturnType<typeof createECDH>; secret: Buffer }
const phones = new Map<string, Phone>(), answers = new Map<string, number[]>(), headers: Headers[] = [];
let calls = 0;
const phone = (name: string, host = 'fcm.googleapis.com'): Phone => {
  const ecdh = createECDH('prime256v1'), secret = randomBytes(16); ecdh.generateKeys();
  const p = { endpoint: `https://${host}/fcm/send/${name}`, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: secret.toString('base64url') }, got: [], ecdh, secret };
  phones.set(p.endpoint, p); return p;
};
const real = globalThis.fetch;
globalThis.fetch = (async (url: string, init: RequestInit) => {
  calls++; const p = phones.get(String(url)); assert.ok(p, `unexpected request to ${url}`);
  const status = answers.get(p.endpoint)?.shift() ?? 201; headers.push(new Headers(init.headers)); assert.equal(init.redirect, 'error', 'a push service never sends us elsewhere');
  if (status === 201) p.got.push(JSON.parse(ece.decrypt(Buffer.from(init.body as Uint8Array), { version: 'aes128gcm', privateKey: p.ecdh, authSecret: p.secret.toString('base64url') }).toString()));
  return new Response(null, { status });
}) as typeof fetch;

const signIn = async (s: S) => { const tokenHash = randomBytes(8).toString('hex'); await m.db.q(`insert into hq.sessions (token_hash, user_id, workspace, expires_at) values ($1,$2::uuid,'live', now() + interval '1 day')`, [tokenHash, s.userId]); return { ...s, tokenHash }; };
const on = (s: S, p: Phone) => act(s, 'push.on', { endpoint: p.endpoint, keys: p.keys });
const order = (id: string) => m.db.q(`insert into hq.orders (workspace, id, reference, status_slug, status_name, stage, total, customer_name, created_at, status_since) values ('live',$1,$2,'new','new','new',100,'Noura', now(), now())`, [id, `R${id}`]);
const customer = (id: string) => m.db.q(`insert into hq.conversations (workspace, id, customer_name, last_in_at, waiting_since) values ('live',$1,'Noura', now(), now() - interval '2 hours')`, [id]);
const work = () => inside(owner, async () => { await m.rules.checkOrders('live'); await m.rules.checkConversations('live'); });
const send = () => inside(owner, () => m.push.sendAlerts('live'));

before(async () => {
  if (process.env.DATABASE_URL) { const { default: pg } = await import('postgres'); const s = pg(process.env.DATABASE_URL, { prepare: false, onnotice: () => {} }); await s.unsafe('drop schema if exists hq cascade'); await s.end(); }
  m = await import('./hq.modules');
  const id = await m.auth.createOwner({ name: 'Amal', email: 'amal@first.example', password: 'a-long-password' });
  owner = { userId: id, name: 'Amal', email: 'amal@first.example', role: 'owner', companyId: 'first', company: 'YouthStudio', workspace: 'live', tokenHash: 'x' };
  const add = async (name: string, role: S['role']): Promise<S> => { await act(owner, 'user.add', { name, email: `${name}@first.example`, role, password: 'long-enough-1' }); const [u] = await m.db.q<{ id: string }>('select id from hq.users where name = $1', [name]); return { ...owner, userId: u.id, name, role }; };
  lama = await add('Lama', 'support'); finance = await add('Fahad', 'finance');
  await m.db.q(`update hq.integrations set status = 'connected', connected_at = now(), last_sync_at = now() where workspace = 'live'`);
});
beforeEach(async () => { for (const t of ['sessions', 'tasks', 'notifications', 'orders', 'conversations', 'notification_prefs']) await m.db.q(`delete from hq.${t}`); phones.clear(); answers.clear(); headers.length = 0; calls = 0; });
after(() => { globalThis.fetch = real; setTimeout(() => process.exit(), 200).unref(); });

test('a new order reaches the closed phone once, encrypted, without the customer\'s name', async () => {
  const s = await signIn(owner), p = phone('a'); await on(s, p); await order('1'); await work(); await send(); await send();
  assert.equal(p.got.length, 1); const [n] = p.got;
  assert.deepEqual([n.title, n.to], ['YouthStudio', 'salla/1']); assert.match(n.body, /new order/i); assert.ok(!JSON.stringify(n).includes('Noura'), 'a locked screen can be read by anyone');
});

test('the push service can check who sent it, with this company\'s own key', async () => {
  const s = await signIn(owner), p = phone('a'); await on(s, p); await order('1'); await work(); await send();
  const { key } = await act(s, 'push.key') as { key: string }, [, jwt, k] = /^vapid t=([^,]+), ?k=(.+)$/.exec(headers[0].get('authorization')!)!; assert.equal(k, key);
  const [h, b, sig] = jwt.split('.'), raw = Buffer.from(key, 'base64url'), pub = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(`${h}.${b}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString()); assert.equal(claims.aud, 'https://fcm.googleapis.com'); assert.ok(!JSON.stringify(claims).includes('amal@'), 'nobody\'s address is given away');
  assert.equal((await act(s, 'push.key') as { key: string }).key, key, 'the key stays the same');
  const [row] = await m.db.q<{ value: unknown }>(`select value from hq.settings where key = 'push'`); assert.ok(!/privateKey/.test(JSON.stringify(row.value)), 'and is stored encrypted');
});

test('each person hears only what their role may see', async () => {
  const [a, b, c] = [phone('o'), phone('l'), phone('f')]; await on(await signIn(owner), a); await on(await signIn(lama), b); await on(await signIn(finance), c);
  await order('1'); await customer('c1'); await work(); await send();
  assert.deepEqual(a.got.map((x) => x.to).sort(), ['salla/1', 'whatsapp/c1']); assert.deepEqual(b.got.map((x) => x.to), ['whatsapp/c1']); assert.equal(c.got.length, 0);
});

test('choices and quiet hours hold on a closed phone too', async () => {
  const s = await signIn(owner), p = phone('a'); await on(s, p);
  await act(s, 'notifications.prefs', { kinds: { new_order: 'list' } }); await order('1'); await work(); await send(); assert.equal(p.got.length, 0);
  await act(s, 'notifications.prefs', { kinds: { new_order: 'alert' }, quiet: { on: true, from: '00:00', to: '23:59' } }); await order('2'); await work(); await send(); assert.equal(p.got.length, 0);
});

test('several of one kind are one alert, which opens the place where they are handled', async () => {
  const s = await signIn(owner), p = phone('a'); await on(s, p); for (const i of ['1', '2', '3', '4', '5']) await order(i); await work(); await send();
  assert.equal(p.got.length, 1); assert.match(p.got[0].body, /^5 new orders/); assert.equal(p.got[0].to, 'salla');
  await order('6'); await work(); await send(); assert.match(p.got[1].body, /^6 new orders/); assert.equal(p.got[1].tag, p.got[0].tag, 'and replaces the first one on the screen');
});

test('signing out, an ended account and turning it off all stop the alerts', async () => {
  const s = await signIn(owner), t = await signIn(lama), p = phone('a'), r = phone('b'), x = phone('c'); await on(s, p); await on(t, r); await on(s, x);
  await m.db.q('delete from hq.sessions where token_hash = $1', [t.tokenHash]); await act(s, 'push.off', { endpoint: x.endpoint });
  await customer('c1'); await work(); await send(); assert.equal(p.got.length, 1); assert.equal(r.got.length + x.got.length, 0);
  const u = await signIn(lama); await on(u, r); await m.db.q('update hq.users set active = false where id = $1::uuid', [lama.userId]); await customer('c2'); await work(); await send(); assert.equal(r.got.length, 0);
  await m.db.q('update hq.users set active = true where id = $1::uuid', [lama.userId]);
  await m.db.q(`update hq.sessions set expires_at = now() - interval '1 minute'`); await customer('c3'); await work(); await send(); assert.equal(p.got.length, 2, 'an expired session hears nothing more');
});

test('a phone that is gone is forgotten, and a passing fault is tried again', async () => {
  const s = await signIn(owner), p = phone('a'), r = phone('b'); await on(s, p); await on(s, r); answers.set(p.endpoint, [410]); answers.set(r.endpoint, [503]);
  await order('1'); await work(); await send(); assert.equal(r.got.length, 1); assert.equal((await m.db.q('select 1 from hq.push_devices')).length, 1);
  answers.set(r.endpoint, Array(40).fill(503)); for (let i = 2; i < 13; i++) { await order(String(i)); await work(); await send(); } assert.equal((await m.db.q('select 1 from hq.push_devices')).length, 0, 'ten failures in a row');
});

test('only the real push services are ever contacted', async () => {
  const s = await signIn(owner), keys = phone('a').keys;
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/latest', 'https://localhost/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 'https://notpush.apple.com/x'])
    await assert.rejects(act(s, 'push.on', { endpoint, keys }), Error, endpoint);
  for (const h of ['web.push.apple.com', 'updates.push.services.mozilla.com', 'wns2-am3p.notify.windows.com']) await on(s, phone('z', h));
  assert.equal(calls, 0);
});

test('the same phone is kept once, belongs to whoever signed in last, and its address is stored encrypted', async () => {
  const s = await signIn(owner), t = await signIn(lama), p = phone('a'); await on(s, p); await on(s, p); await on(t, p);
  const rows = await m.db.q<Record<string, unknown>>('select * from hq.push_devices'); assert.equal(rows.length, 1); assert.ok(!JSON.stringify(rows).includes(p.endpoint));
  await order('1'); await customer('c1'); await work(); await send(); assert.deepEqual(p.got.map((x) => x.to), ['whatsapp/c1']);
});

test('a test alert goes to the phone that asked, and to no other', async () => {
  const s = await signIn(owner), t = await signIn(owner), p = phone('a'), r = phone('b'); await on(s, p); await on(t, r);
  await act(s, 'push.test', { endpoint: p.endpoint }); assert.equal(p.got.length, 1); assert.match(p.got[0].body, /test/i); assert.equal(r.got.length, 0);
  answers.set(p.endpoint, [410]); await assert.rejects(act(s, 'push.test', { endpoint: p.endpoint }), /again/, 'a failure is said, not hidden'); await assert.rejects(act(s, 'push.test', { endpoint: r.endpoint }));
});

test('the background work sends them, and the demo workspace never does', async () => {
  const s = await signIn(owner), p = phone('a'); await on(s, p); await order('1'); await m.tick.tick('live', true); assert.equal(p.got.length, 1);
  await m.tick.tick('demo', true); assert.equal(p.got.length, 1);
});
