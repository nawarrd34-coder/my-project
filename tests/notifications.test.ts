/* What people are told about: made from the same tasks the agents open, once each, only to those who may see them. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

process.env.HQ_ENCRYPTION_KEY = 'test-key-that-is-long-enough-to-be-accepted-0123';
process.env.HQ_TEST_DB = 'memory';
delete process.env.ANTHROPIC_API_KEY;
if (process.env.HQ_TEST_DATABASE_URL_3) process.env.DATABASE_URL = process.env.HQ_TEST_DATABASE_URL_3; else delete process.env.DATABASE_URL;

type M = typeof import('./hq.modules');
type S = import('../src/hq/core/auth').Session;
let m: M, owner: S, sara: S, lama: S, finance: S;
const inside = <T,>(s: S, fn: () => Promise<T>) => m.db.asCompany(s.companyId, fn);
const act = (s: S, name: string, input: unknown = {}) => inside(s, async () => { const x = m.actions.ACTIONS[name as keyof typeof m.actions.ACTIONS]; return x.run(s as never, x.schema.parse(input)) as Promise<never>; });
const view = (s: S) => inside(s, () => m.notifications.notificationsView(s));
const kinds = async (s: S) => (await view(s)).items.filter((x) => !x.done).map((x) => x.kind).sort();
const wipe = () => m.db.q('delete from hq.tasks').then(() => m.db.q('delete from hq.notifications')).then(() => m.db.q('delete from hq.orders')).then(() => m.db.q('delete from hq.products'));
const order = (id: string, o: { hours?: number; stage?: string } = {}) => m.db.q(`insert into hq.orders (workspace, id, reference, status_slug, status_name, stage, total, customer_name, created_at, status_since) values ('live',$1,$2,$3,$3,$3,100,'Noura', now() - make_interval(hours => $4::int), now() - make_interval(hours => $4::int))`, [id, `R${id}`, o.stage ?? 'new', o.hours ?? 0]);

before(async () => {
  if (process.env.DATABASE_URL) { const { default: pg } = await import('postgres'); const s = pg(process.env.DATABASE_URL, { prepare: false, onnotice: () => {} }); await s.unsafe('drop schema if exists hq cascade'); await s.end(); }
  m = await import('./hq.modules');
  const id = await m.auth.createOwner({ name: 'Amal', email: 'amal@first.example', password: 'a-long-password' });
  owner = { userId: id, name: 'Amal', email: 'amal@first.example', role: 'owner', companyId: 'first', company: 'YouthStudio', workspace: 'live', tokenHash: 'x' };
  const add = async (name: string, role: S['role']): Promise<S> => { await act(owner, 'user.add', { name, email: `${name}@first.example`, role, password: 'long-enough-1' }); const [u] = await m.db.q<{ id: string }>('select id from hq.users where name = $1', [name]); return { ...owner, userId: u.id, name, email: `${name}@first.example`, role }; };
  sara = await add('Sara', 'ecommerce'); lama = await add('Lama', 'support'); finance = await add('Fahad', 'finance');
  await m.db.q(`update hq.integrations set status = 'connected', connected_at = now(), last_sync_at = now() where workspace = 'live'`);
});
after(() => { setTimeout(() => process.exit(), 200).unref(); });

test('a new order is announced once, to the people who handle orders', async () => {
  await order('1'); await inside(owner, () => m.rules.checkOrders('live')); await inside(owner, () => m.rules.checkOrders('live'));
  const [n] = (await view(owner)).items; assert.equal((await view(owner)).items.length, 1);
  assert.deepEqual([n.kind, n.read, n.done, n.to], ['new_order', false, false, 'salla/1']); assert.match(n.title, /R1/);
  assert.deepEqual(await kinds(sara), ['new_order']); assert.deepEqual(await kinds(finance), []);
});

test('old orders found by the first synchronisation are not announced as new', async () => {
  await wipe(); await order('2', { hours: 20 * 24, stage: 'in_progress' }); await order('3', { hours: 30 });
  await inside(owner, () => m.rules.checkOrders('live'));
  assert.ok(!(await kinds(owner)).includes('new_order')); assert.ok((await kinds(owner)).includes('late'));
});

test('many of the same kind at once become one line, which opens the place where they are handled', async () => {
  await wipe(); for (let i = 10; i < 22; i++) await order(String(i), { hours: 400 });
  await inside(owner, () => m.rules.checkOrders('live'));
  const v = await view(owner), late = v.items.filter((x) => x.kind === 'late');
  assert.equal(late.length, 1); assert.equal(late[0].count, 12); assert.equal(late[0].ids.length, 12); assert.equal(late[0].to, 'salla'); assert.match(late[0].title, /^12 /); assert.equal(v.unread, 1);
});

test('a customer who waits past the target, and sold-out products', async () => {
  await wipe();
  await m.db.q(`insert into hq.conversations (workspace, id, customer_name, last_in_at, waiting_since) values ('live','c1','Noura', now(), now() - interval '2 hours')`);
  await m.db.q(`insert into hq.products (workspace, id, name, quantity, unlimited, status) values ('live','p1','Course',0,false,'sale')`);
  await inside(owner, async () => { await m.rules.checkConversations('live'); await m.rules.checkOrders('live'); });
  assert.deepEqual(await kinds(owner), ['low_stock', 'unanswered']); assert.deepEqual(await kinds(lama), ['unanswered'], 'support does not manage products');
  assert.equal((await view(lama)).items[0].to, 'whatsapp/c1');
  await m.db.q(`update hq.conversations set waiting_since = null where id = 'c1'`); await inside(owner, () => m.rules.checkConversations('live'));
  assert.deepEqual(await kinds(owner), ['low_stock'], 'answered, so it no longer asks for attention');
});

test('what waits for the owner reaches only those who may decide, and is settled by the decision', async () => {
  await wipe();
  const t = await inside(owner, () => m.tasks.createTask('live', { title: 'Refund request from Noura', department: 'support', source: 'whatsapp', actor: 'support', approval: { kind: 'refund_request', requestedBy: 'support', question: 'Accept it?' } }));
  assert.deepEqual(await kinds(owner), ['approval']); assert.deepEqual(await kinds(lama), []);
  assert.equal((await view(owner)).items[0].detail, 'Accept it?');
  await act(owner, 'approval.decide', { id: t!.id, decision: 'approved' }); assert.deepEqual(await kinds(owner), []); assert.equal((await view(owner)).unread, 0);
});

test('a task past its date is announced once; a task for one person reaches that person and the owner', async () => {
  await wipe();
  await inside(owner, () => m.tasks.createTask('live', { title: 'Write captions', department: 'ecommerce', source: 'manual', actor: 'Amal', dueAt: new Date(Date.now() - 60_000), forUser: sara.userId }));
  await inside(owner, () => m.notifications.checkOverdue('live')); await inside(owner, () => m.notifications.checkOverdue('live'));
  assert.deepEqual(await kinds(sara), ['late']); assert.equal((await view(owner)).items.length, 1);
  assert.deepEqual(await kinds({ ...sara, userId: lama.userId, name: 'Other' }), [], 'not the colleague of the same role');
});

test('connection trouble goes to the owner and IT, a finished report to those who read reports', async () => {
  await wipe(); await m.db.q(`update hq.integrations set status = 'error', last_error = 'Token refused' where workspace = 'live' and provider = 'salla'`);
  await inside(owner, () => m.rules.checkSystems('live')); assert.deepEqual(await kinds(owner), ['system']); assert.deepEqual(await kinds(sara), []);
  const id = await inside(owner, () => m.report.saveReport('live', 'daily', { complete: true, ai: false }));
  await inside(owner, () => m.notifications.reportReady('live', id, 'Daily summary of Friday'));
  assert.deepEqual(await kinds(owner), ['report', 'system']); assert.deepEqual(await kinds(lama), []);
  assert.equal((await view(owner)).items.find((x) => x.kind === 'report')!.to, `reports/${id}`);
  await m.db.q(`update hq.integrations set status = 'connected', last_error = null where workspace = 'live' and provider = 'salla'`);
});

test('reading is per person', async () => {
  const before = await view(owner); assert.equal(before.unread, 2);
  await act(owner, 'notifications.read', { ids: before.items[0].ids }); assert.equal((await view(owner)).unread, 1);
  await act(owner, 'notifications.read'); assert.equal((await view(owner)).unread, 0);
  assert.equal((await view({ ...owner, userId: finance.userId, role: 'manager' })).unread, 2, 'someone else still has it unread');
});

test('preferences: a kind can be silenced or only listed, for one person', async () => {
  await wipe(); await order('50'); await inside(owner, () => m.rules.checkOrders('live'));
  const pop = async (s: S) => (await inside(s, () => m.views.stateView(s))).notifications;
  assert.equal((await pop(owner)).fresh.length, 1); assert.equal((await pop(owner)).unread, 1);
  await act(owner, 'notifications.prefs', { kinds: { new_order: 'list' } }); assert.equal((await pop(owner)).fresh.length, 0); assert.equal((await pop(owner)).unread, 1);
  await act(owner, 'notifications.prefs', { kinds: { new_order: 'off' } }); assert.deepEqual(await pop(owner), { unread: 0, fresh: [] });
  assert.equal((await pop(sara)).unread, 1); assert.equal((await view(owner)).prefs.kinds.approval, 'alert', 'the other choices stay');
  await act(owner, 'notifications.prefs', { kinds: { new_order: 'alert' } });
  assert.throws(() => m.actions.ACTIONS['notifications.prefs'].schema.parse({ kinds: { new_order: 'loud' } }));
});

test('quiet hours hold alerts back but never the list; they may cross midnight', async () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 26, h - 3)); // Riyadh is three hours ahead
  const q = { on: true, from: '22:00', to: '07:00' };
  assert.deepEqual([21, 22, 25, 30, 31].map((h) => m.notifications.isQuiet(q, at(h))), [false, true, true, true, false]);
  assert.equal(m.notifications.isQuiet({ ...q, on: false }, at(23)), false); assert.equal(m.notifications.isQuiet({ on: true, from: '09:00', to: '12:00' }, at(10)), true);
  await act(owner, 'notifications.prefs', { quiet: { on: true, from: '00:00', to: '23:59' } });
  const n = (await inside(owner, () => m.views.stateView(owner))).notifications; assert.deepEqual([n.unread, n.fresh.length], [1, 0]);
  await act(owner, 'notifications.prefs', { quiet: { on: false } });
});

test('another company sees none of it, and demo keeps its own list with the same preferences', async () => {
  const made = await m.company.createCompany({ name: 'Second', ownerName: 'Badr', ownerEmail: 'badr@second.example', password: 'another-long-password' });
  const badr: S = { ...owner, userId: made.ownerId, companyId: made.id, workspace: m.workspace.workspaceOf(made.id, 'live') };
  assert.deepEqual((await view(badr)).items, []);
  await inside(badr, async () => assert.deepEqual(await m.db.q('select * from hq.notifications'), []));
  await act(owner, 'notifications.prefs', { kinds: { report: 'off' } });
  const demo = await view({ ...owner, workspace: 'demo' }); assert.deepEqual(demo.items, []); assert.equal(demo.prefs.kinds.report, 'off');
});
