/* The owner's day: the overview and the assistant's direct answers have to agree with the records, and say so when there are none. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

process.env.HQ_ENCRYPTION_KEY = 'test-key-that-is-long-enough-to-be-accepted-0123';
process.env.HQ_TEST_DB = 'memory';
delete process.env.ANTHROPIC_API_KEY;
if (process.env.HQ_TEST_DATABASE_URL_4) process.env.DATABASE_URL = process.env.HQ_TEST_DATABASE_URL_4; else delete process.env.DATABASE_URL;

type M = typeof import('./hq.modules');
type S = import('../src/hq/core/auth').Session;
let m: M, owner: S, sara: string;
const inside = <T,>(fn: () => Promise<T>) => m.db.asCompany('first', fn);
const act = (s: S, name: string, input: unknown = {}) => inside(async () => { const x = m.actions.ACTIONS[name as keyof typeof m.actions.ACTIONS]; return x.run(s as never, x.schema.parse(input)) as Promise<never>; });
const overview = (s = owner) => inside(() => m.overview.overviewView(s));
const ask = async (q: string, s = owner) => (await inside(() => m.assistant.direct(s, q))).text;
const order = (id: string, stage: string, hours: number, done = false) => m.db.q(`insert into hq.orders (workspace, id, reference, status_slug, status_name, stage, total, customer_name, created_at, status_since, completed_at) values ('live',$1,$2,$3,$3,$3,100,'Noura', now() - make_interval(hours => $4::int), now() - make_interval(hours => $4::int), case when $5::boolean then now() end)`, [id, `R${id}`, stage, hours, done]);

before(async () => {
  if (process.env.DATABASE_URL) { const { default: pg } = await import('postgres'); const s = pg(process.env.DATABASE_URL, { prepare: false, onnotice: () => {} }); await s.unsafe('drop schema if exists hq cascade'); await s.end(); }
  m = await import('./hq.modules');
  const id = await m.auth.createOwner({ name: 'Amal', email: 'amal@first.example', password: 'a-long-password' });
  owner = { userId: id, name: 'Amal', email: 'amal@first.example', role: 'owner', companyId: 'first', company: 'YouthStudio', workspace: 'live', tokenHash: 'x' };
  await act(owner, 'user.add', { name: 'Sara', email: 'sara@first.example', role: 'ecommerce', password: 'long-enough-1' }); sara = (await m.db.q<{ id: string }>(`select id from hq.users where name = 'Sara'`))[0].id;
});
after(() => { setTimeout(() => process.exit(), 200).unref(); });

test('with nothing connected the overview says so and shows no figures', async () => {
  const v = await overview();
  assert.equal(v.orders.state, 'disconnected'); assert.equal(v.messages.state, 'disconnected'); assert.deepEqual([v.approvals.count, v.late.count, v.report], [0, 0, null]); assert.deepEqual(v.team.people, []);
  assert.match(await ask('How many customer conversations are waiting?'), /not connected/); assert.match(await ask('What orders need attention?'), /not connected/);
  assert.match(await ask('What did the team accomplish today?'), /[Nn]othing .*recorded/); assert.match(await ask('What is new in the business?'), /Salla is not connected/);
});

test('the overview counts what is in the records', async () => {
  await m.db.q(`update hq.integrations set status = 'connected', connected_at = now(), last_sync_at = now() where workspace = 'live' and provider in ('salla','whatsapp')`);
  await order('1', 'new', 0); await order('2', 'new', 100); await order('3', 'in_progress', 25); await order('4', 'completed', 30, true);
  await m.db.q(`insert into hq.order_work (workspace, order_id, assignee, assignee_user) values ('live','2','Sara',$1::uuid), ('live','4','Sara',$1::uuid)`, [sara]);
  await m.db.q(`insert into hq.conversations (workspace, id, customer_name, last_in_at, waiting_since) values ('live','c1','Huda', now(), now() - interval '3 hours'), ('live','c2','Reem', now(), null)`);
  await m.db.q(`insert into hq.messages (workspace, id, conversation_id, direction, body, at, sent_by, status) values ('live','m1','c1','in','Hi', now(), null, null), ('live','m2','c2','out','Hello', now(), 'Sara', 'sent'), ('live','m3','c2','out','Bye', now(), 'Sara', 'failed'), ('live','m4','c2','out','Old', now() - interval '3 days', 'Sara', 'sent')`);
  await inside(async () => { await m.rules.runAllRules('live'); });
  const v = await overview();
  assert.deepEqual([v.orders.toReview, v.orders.inProgress, v.orders.completedToday, v.orders.late], [2, 1, 1, 1]);
  assert.equal(v.orders.latest![0].reference, 'R1'); assert.ok(!v.orders.latest!.some((o) => o.reference === 'R2'), 'four days old is not new');
  const r2 = v.orders.attention!.find((o) => o.reference === 'R2')!; assert.match(r2.why, /[Ll]ate/); assert.equal(r2.responsible, 'Sara');
  assert.equal(v.messages.waiting, 1); assert.equal(v.messages.items![0].name, 'Huda');
  const s = v.team.people.find((p) => p.name === 'Sara')!; assert.deepEqual([s.replies, s.orders], [1, 1], 'failed and older messages do not count');
});

test('approvals and finished work show who and what', async () => {
  const t = await inside(() => m.tasks.createTask('live', { title: 'Refund for Huda', department: 'support', source: 'whatsapp', actor: 'support', approval: { kind: 'refund_request', requestedBy: 'support', question: 'Accept it?' } }));
  assert.equal((await overview()).approvals.items[0].approval!.question, 'Accept it?'); assert.match(await ask('What requires my approval?'), /Accept it\?/); assert.match(await ask('وش يحتاج موافقتي؟'), /Accept it\?/);
  const w = await act(owner, 'task.create', { title: 'Write captions', department: 'social' }) as { id: string };
  await act(owner, 'task.move', { id: w.id, to: 'completed', note: 'Done' }); await act(owner, 'approval.decide', { id: t!.id, decision: 'approved' });
  const v = await overview(), me = v.team.people.find((p) => p.name === 'Amal')!;
  assert.deepEqual([me.completed, me.decisions], [1, 1]); assert.deepEqual(me.titles, ['Write captions']); assert.equal(v.approvals.count, 0);
  const text = await ask('What did the team accomplish today?'); assert.match(text, /Sara: 1 order completed, 1 reply/); assert.match(text, /Amal: 1 task completed \(Write captions\), 1 decision/); assert.match(await ask('وش أنجز الفريق اليوم؟'), /Sara: 1 order/);
});

test('delayed work, orders that need attention, and who is responsible', async () => {
  await act(owner, 'task.create', { title: 'Fix the banner', department: 'creative', dueAt: new Date(Date.now() - 3600_000).toISOString() });
  const late = await ask('Which tasks are delayed?'); assert.match(late, /Fix the banner/); assert.match(late, /R2/); assert.match(await ask('وش المهام المتأخرة؟'), /Fix the banner/);
  const at = await ask('What orders need attention?'); assert.match(at, /R2.*late.*Sara/i); assert.match(at, /R1.*nobody/i);
  const who = await ask('Which employee is responsible for each task?'); assert.match(who, /Fix the banner/); assert.match(who, /Sara/); assert.match(await ask('مين مسؤول عن كل مهمة؟'), /Sara/);
  assert.match(await ask('How many customer conversations are waiting?'), /1 conversation is waiting/);
  assert.match(await ask('What is new in the business?'), /1 new order/);
});

test('a role only gets its own part', async () => {
  const care = { ...owner, role: 'social' as const, userId: sara, name: 'Lama' }, v = await overview(care);
  assert.equal(v.orders.state, 'restricted'); assert.equal(v.messages.state, 'restricted'); assert.equal(v.orders.latest, null); assert.equal(v.messages.items, null); assert.deepEqual([v.approvals.count, v.report], [0, null]);
  assert.ok(!JSON.stringify(v).match(/Huda|R2|Noura/)); assert.match(await ask('What orders need attention?', care), /does not include/); assert.ok(!(await ask('Which employee is responsible for each task?', care)).includes('R2'));
});

test('stale figures are called stale', async () => {
  await m.db.q(`update hq.integrations set last_sync_at = now() - interval '2 days', last_event_at = null where workspace = 'live' and provider = 'salla'`);
  assert.equal((await overview()).orders.state, 'stale'); assert.match(await ask('What orders need attention?'), /last read .* ago/);
});
