/* Two companies in one installation: nothing of one may ever be readable, changeable or countable by the other. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

process.env.HQ_ENCRYPTION_KEY = 'test-key-that-is-long-enough-to-be-accepted-0123';
process.env.HQ_TEST_DB = 'memory';
delete process.env.ANTHROPIC_API_KEY;
if (process.env.HQ_TEST_DATABASE_URL_2) process.env.DATABASE_URL = process.env.HQ_TEST_DATABASE_URL_2; else delete process.env.DATABASE_URL;

type M = typeof import('./hq.modules');
type S = import('../src/hq/core/auth').Session;
let m: M, a: S, b: S;
const act = (s: S, name: string, input: unknown = {}) => m.db.asCompany(s.companyId, async () => {
  const x = m.actions.ACTIONS[name as keyof typeof m.actions.ACTIONS];
  return x.run(s as never, x.schema.parse(input)) as Promise<never>;
});
const inside = <T,>(s: S, fn: () => Promise<T>) => m.db.asCompany(s.companyId, fn);
const order = async (ws: string, id: string, name: string) => {
  await m.db.q(`insert into hq.orders (workspace, id, reference, status_slug, status_name, stage, total, customer_name, customer_phone, created_at, status_since) values ($1,$2,$3,'under_review','Under review','new',100,$4,'966500000001', now(), now())`, [ws, id, `R${id}`, name]);
};

before(async () => {
  if (process.env.DATABASE_URL) { const { default: pg } = await import('postgres'); const s = pg(process.env.DATABASE_URL, { prepare: false, onnotice: () => {} }); await s.unsafe('drop schema if exists hq cascade'); await s.end(); }
  m = await import('./hq.modules');
  const ownerA = await m.auth.createOwner({ name: 'Amal', email: 'amal@first.example', password: 'a-long-password' });
  const made = await m.company.createCompany({ name: 'Second Company', ownerName: 'Badr', ownerEmail: 'badr@second.example', password: 'another-long-password' });
  const session = (userId: string, name: string, email: string, companyId: string, company: string): S => ({ userId, name, email, role: 'owner', companyId, company, workspace: m.workspace.workspaceOf(companyId, 'live'), tokenHash: `t-${name}` });
  a = session(ownerA, 'Amal', 'amal@first.example', m.workspace.FIRST, 'YouthStudio'); b = session(made.ownerId, 'Badr', 'badr@second.example', made.id, 'Second Company');
  for (const s of [a, b]) {
    await m.db.q(`update hq.integrations set status = 'connected', connected_at = now(), last_sync_at = now() where workspace = $1`, [s.workspace]);
    await order(s.workspace, '1', `Customer of ${s.name}`);
    await m.db.q(`insert into hq.conversations (workspace, id, customer_name, customer_phone, last_in_at, waiting_since) values ($1,'c1',$2,'966500000001', now(), now() - interval '2 hours')`, [s.workspace, `Chat of ${s.name}`]);
    await m.db.q(`insert into hq.messages (workspace, id, conversation_id, direction, body, at) values ($1,'m1','c1','in',$2, now() - interval '2 hours')`, [s.workspace, `Secret of ${s.name}`]);
    await m.db.q(`insert into hq.expenses (workspace, category, amount, note, spent_on) values ($1,'other',10,$2,current_date)`, [s.workspace, `Cost of ${s.name}`]);
  }
});
after(() => { setTimeout(() => process.exit(), 200).unref(); });

test('workspace ids name their company, and the first company keeps the ids it already has', () => {
  const w = m.workspace;
  assert.equal(w.workspaceOf(w.FIRST, 'live'), 'live'); assert.equal(w.workspaceOf(w.FIRST, 'demo'), 'demo');
  assert.equal(a.workspace, 'live'); assert.notEqual(b.workspace, 'live');
  assert.equal(w.companyOf(b.workspace), b.companyId); assert.equal(w.companyOf('demo'), w.FIRST);
  assert.equal(w.modeOf(b.workspace), 'live'); assert.equal(w.modeOf(w.workspaceOf(b.companyId, 'demo')), 'demo');
});

test('the database itself refuses the other company\'s rows, even to a query that forgets to ask for one company', async () => {
  const tables = (await m.db.q<{ t: string }>(`select c.table_name as t from information_schema.columns c where table_schema = 'hq' and column_name = 'workspace'`)).map((x) => x.t);
  assert.ok(tables.length > 15);
  for (const t of tables) {
    const seen = await inside(a, () => m.db.q<{ workspace: import('../src/hq/types').Workspace }>(`select distinct workspace from hq.${t}`));
    for (const r of seen) assert.equal(m.workspace.companyOf(r.workspace), a.companyId, t);
  }
  assert.deepEqual((await inside(b, () => m.db.q<{ customer_name: string }>('select customer_name from hq.orders'))).map((x) => x.customer_name), ['Customer of Badr']);
  assert.equal((await inside(b, () => m.db.q(`update hq.orders set total = 0 where workspace = 'live' returning id`))).length, 0);
  assert.equal((await inside(b, () => m.db.q(`delete from hq.messages where workspace = 'live' returning id`))).length, 0);
  await assert.rejects(inside(b, () => m.db.q(`insert into hq.expenses (workspace, category, amount, spent_on) values ('live','other',5,current_date)`)), /row-level security|policy/);
  await assert.rejects(inside(b, () => m.db.tx((d) => d.q(`insert into hq.expenses (workspace, category, amount, spent_on) values ('live','other',5,current_date)`))), /row-level security|policy/);
  // People, sessions, companies and the history of tasks have no workspace of their own, or are shared tables.
  assert.deepEqual((await inside(b, () => m.db.q<{ email: string }>('select email from hq.users'))).map((x) => x.email), ['badr@second.example']);
  assert.deepEqual((await inside(b, () => m.db.q<{ name: string }>('select name from hq.companies'))).map((x) => x.name), ['Second Company']);
  await assert.rejects(inside(b, () => m.db.q(`insert into hq.companies (id, name) values ('x','X')`)), /permission|policy/);
  await assert.rejects(inside(b, () => m.db.q('select * from hq.migrations')), /permission/);
});

test('every table is locked, and has a rule that says whose rows are whose', async () => {
  const open = await m.db.q<{ t: string }>(`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'hq' and c.relkind = 'r' and c.relname <> 'migrations' and (not c.relrowsecurity or not exists (select 1 from pg_policy p where p.polrelid = c.oid))`);
  assert.deepEqual(open.map((x) => x.t), []);
});

test('two queries at the same time never see each other\'s company', async () => {
  const names = await Promise.all(Array.from({ length: 30 }, (_, i) => inside(i % 2 ? a : b, async () => { const [x] = await m.db.q<{ n: string }>('select string_agg(customer_name, \',\') as n from hq.orders'); return [i % 2, x.n]; })));
  for (const [first, n] of names) assert.equal(n, first ? 'Customer of Amal' : 'Customer of Badr');
});

test('offices, the state, tasks and settings of one company hold nothing of the other', async () => {
  for (const [me, other] of [[a, 'Badr'], [b, 'Amal']] as const) {
    await inside(me, () => m.rules.runAllRules(me.workspace));
    const all: unknown[] = [await inside(me, () => m.views.stateView(me)), await inside(me, () => m.views.settingsView(me, 'http://x')), await inside(me, () => m.views.orderView(me, '1')), await inside(me, () => m.views.conversationView(me, 'c1'))];
    for (const k of Object.keys(m.views.DEPT_VIEWS)) all.push(await inside(me, () => m.views.DEPT_VIEWS[k as 'salla'].get(me, new URLSearchParams())));
    const text = JSON.stringify(all);
    assert.ok(text.includes(me.name)); assert.ok(!text.includes(other), `${me.name} can read something of ${other}`);
  }
});

test('the state names the company, and calls the workspace live or demo whatever its id is', async () => {
  const s = await inside(b, () => m.views.stateView(b));
  assert.equal(s.workspace, 'live'); assert.equal(s.company.name, 'Second Company');
  assert.ok(!JSON.stringify(s).includes(b.companyId), 'internal ids stay on the server');
});

test('an owner cannot change, sign out, promote or give work to people of another company', async () => {
  const before = await m.db.one<{ role: string; active: boolean; password_hash: string }>('select role, active, password_hash from hq.users where id = $1::uuid', [a.userId]);
  await act(b, 'user.update', { id: a.userId, role: 'it', active: false }).catch(() => {});
  await assert.rejects(act(b, 'user.password', { id: a.userId, password: 'taken-over-123' }), /no longer exists/);
  await assert.rejects(act(b, 'order.work', { orderId: '1', assignee: a.userId }), /no active account/);
  await act(b, 'employee.link', { id: 'pm', userId: a.userId }).catch(() => {});
  assert.deepEqual(await m.db.one('select role, active, password_hash from hq.users where id = $1::uuid', [a.userId]), before);
  assert.equal((await m.db.q('select 1 from hq.employees where user_id = $1::uuid and workspace <> all($2::text[])', [a.userId, ['live', 'demo']])).length, 0);
  // Without the database lock the answer is the same: each statement names its company as well.
  const x = m.actions.ACTIONS['user.password'];
  await assert.rejects(Promise.resolve(x.run(b as never, { id: a.userId, password: 'taken-over-123' })), /no longer exists/);
});

test('people added by an owner belong to that owner\'s company', async () => {
  await act(b, 'user.add', { name: 'Basma', email: 'basma@second.example', role: 'support', password: 'a-long-password' });
  assert.equal((await m.db.one<{ company_id: string }>(`select company_id from hq.users where email = 'basma@second.example'`))!.company_id, b.companyId);
  const settings = await inside(a, () => m.views.settingsView(a, 'http://x'));
  assert.deepEqual((settings.users as { name: string }[]).map((u) => u.name), ['Amal']);
});

test('signing in opens the person\'s own company, and a session can never be moved to another', async () => {
  const hash = 'b'.repeat(64);
  await m.db.q(`insert into hq.sessions (token_hash, user_id, workspace, expires_at) values ($1,$2::uuid,$3, now() + interval '1 day')`, [hash, b.userId, b.workspace]);
  assert.equal((await m.auth.sessionFor(hash))!.companyId, b.companyId);
  await m.db.q(`update hq.sessions set workspace = 'live' where token_hash = $1`, [hash]);
  assert.equal(await m.auth.sessionFor(hash), null, 'a session that points at another company is worth nothing');
});

test('each company has its own credentials, and server-wide keys only serve the first', async () => {
  await act(b, 'integration.save', { provider: 'salla', values: { clientId: 'b-id', clientSecret: 'b-secret', webhookSecret: 'b-hook' } });
  const read = async (s: S) => m.store.credentials(await m.store.getIntegration(s.workspace, 'salla'));
  assert.equal((await read(b)).clientId, 'b-id'); assert.equal((await read(a)).clientId, undefined);
  process.env.SALLA_CLIENT_ID = 'server-id';
  try { assert.equal((await read(a)).clientId, 'server-id'); assert.equal((await read(b)).clientId, 'b-id'); } finally { delete process.env.SALLA_CLIENT_ID; }
  process.env.WHATSAPP_ACCESS_TOKEN = 'server-token';
  try { assert.equal(m.store.credentials(await m.store.getIntegration(b.workspace, 'whatsapp')).accessToken, undefined); } finally { delete process.env.WHATSAPP_ACCESS_TOKEN; }
  const view = await inside(b, () => m.views.settingsView(b, 'https://hq.example'));
  assert.ok(view.addresses.salla.endsWith(`/api/webhooks/company/${b.companyId}/salla`)); assert.ok(view.addresses.whatsapp.endsWith(`/api/webhooks/company/${b.companyId}/whatsapp`));
  assert.equal((await inside(a, () => m.views.settingsView(a, 'https://hq.example'))).addresses.salla, 'https://hq.example/api/webhooks/salla');
});

test('a delivery reaches only the company it is addressed to, and is signed with that company\'s secret', async () => {
  const raw = JSON.stringify({ event: 'order.updated', merchant: 9, data: { id: 77 } }), sign = (k: string) => new Request('http://x', { method: 'POST', body: raw, headers: { 'x-salla-signature': m.crypto.hmac256(k, raw) } });
  const later: (() => Promise<void>)[] = [], defer = (f: () => Promise<void>) => { later.push(f); };
  assert.equal((await m.deliveries.salla(sign('b-hook'), m.workspace.FIRST, defer)).status, 503, 'the first company has no secret saved here');
  assert.equal((await m.deliveries.salla(sign('wrong'), b.companyId, defer)).status, 401);
  assert.equal((await m.deliveries.salla(sign('b-hook'), 'no-such-company', defer)).status, 404);
  assert.equal((await m.deliveries.salla(sign('b-hook'), b.companyId, defer)).status, 200);
  assert.deepEqual((await m.db.q<{ workspace: string }>(`select workspace from hq.webhook_events`)).map((x) => x.workspace), [b.workspace]);
  assert.equal(later.length, 1);
});

test('the background work runs for every company, each inside its own boundary', async () => {
  await m.db.q('delete from hq.leases');
  const did = await m.tick.tickAll();
  assert.deepEqual(did.map((x) => x.company).sort(), [m.workspace.FIRST, b.companyId].sort());
  for (const s of [a, b]) assert.ok(await m.db.one(`select 1 from hq.settings where workspace = $1 and key = 'heartbeat'`, [s.workspace]));
});

test('one company\'s demo never touches the other\'s', async () => {
  const demo = m.workspace.workspaceOf(b.companyId, 'demo'), n = async (ws: string) => (await m.db.one<{ n: number }>('select count(*)::int as n from hq.orders where workspace = $1', [ws]))!.n;
  await inside(b, () => m.demo.seedDemo(demo));
  assert.ok((await n(demo)) > 150); assert.equal(await n('demo'), 0); assert.equal(await n('live'), 1); assert.equal(await n(b.workspace), 1);
  assert.ok((await act({ ...b, workspace: demo }, 'demo.simulate', { kind: 'order' }) as { message: string }).message);
  assert.equal(await n('demo'), 0);
});

test('the assistant works with the records and the name of one company only', async () => {
  for (const [me, other] of [[a, b], [b, a]]) {
    const r = await inside(me, () => m.assistant.ask(me, 'How many WhatsApp conversations are unanswered?'));
    assert.match(r.text, /^1 conversation/); assert.ok(!r.text.includes(other.name));
    const prompt = await inside(me, () => m.assistant.instructions(me));
    assert.ok(prompt.includes(me.company)); assert.ok(!prompt.includes(other.company));
  }
});

test('branding: name, accent and a real picture only', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await act(b, 'company.save', { name: 'Second & Co', about: 'It repairs bicycles.', accent: 'teal', logo: png.toString('base64') });
  const s = await inside(b, () => m.views.stateView({ ...b, company: 'Second & Co' }));
  assert.equal(s.company.name, 'Second & Co'); assert.equal(s.company.accent, 'teal'); assert.match(s.company.logo!, /^\/api\/hq\/logo\?v=/);
  assert.deepEqual(await inside(b, () => m.company.getLogo(b.companyId)), { mime: 'image/png', bytes: new Uint8Array(png) });
  await assert.rejects(act(b, 'company.save', { logo: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>').toString('base64') }), /PNG, JPEG or WebP/);
  assert.equal((await inside(a, () => m.views.stateView(a))).company.name, 'YouthStudio');
  assert.ok((await inside(b, () => m.assistant.instructions(b))).includes('It repairs bicycles.'));
});

test('no route reads a session or records outside a company\'s boundary, and no server code asks for "live" by name', () => {
  const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f}`);
  for (const f of files('src/app/api/hq')) {
    const t = readFileSync(f, 'utf8');
    assert.ok(!/\brequireSession\(/.test(t), `${f} has to use withSession`);
    if (/\bq\(|\bone[(<]|ACTIONS|View\(/.test(t)) assert.ok(/withSession|cron|health|auth\/route/.test(t + f), f);
  }
  for (const f of [...files('src/hq'), ...files('src/app/api')].filter((x) => !/\/ui\/|migrations|workspace\.ts|health/.test(x)))
    assert.ok(!/\b(ws|workspace) ?[=!]==? ?'(live|demo)'|workspace ?= ?'(live|demo)'/.test(readFileSync(f, 'utf8')), `${f} compares a workspace by name; use modeOf()`);
});
