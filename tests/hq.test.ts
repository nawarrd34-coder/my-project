/* Headquarters backend. Runs on in-memory PostgreSQL, or on a real server when HQ_TEST_DATABASE_URL is set (its hq schema is dropped first). */
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

process.env.HQ_ENCRYPTION_KEY = 'test-key-that-is-long-enough-to-be-accepted-0123';
process.env.HQ_TEST_DB = 'memory';
delete process.env.ANTHROPIC_API_KEY;
if (process.env.HQ_TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.HQ_TEST_DATABASE_URL; else delete process.env.DATABASE_URL;

/* ---- stand-ins for the three platforms, following their documented responses ---- */
const fake = {
  orders: new Map<string, Record<string, unknown>>(), salla: { access: 'a1', refresh: 'r1', n: 1, refreshes: 0, reuse: 0, limitOnce: false, writes: [] as { path: string; body: string }[] },
  sent: [] as Record<string, unknown>[], tiktokScopes: 'user.info.basic,video.list',
};
const body = async (r: IncomingMessage) => { let s = ''; for await (const c of r) s += c; return s; };
const server = createServer(async (req, res) => {
  const u = new URL(req.url!, 'http://x'), text = await body(req), auth = req.headers.authorization;
  const json = (status: number, b: unknown, h: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(b)); };
  if (u.pathname === '/oauth2/token') {
    const p = new URLSearchParams(text);
    if (p.get('grant_type') === 'refresh_token') {
      if (p.get('refresh_token') !== fake.salla.refresh) { fake.salla.reuse++; return json(400, { error: 'invalid_grant', error_description: 'refresh token already used' }); }
      fake.salla.refreshes++;
    }
    const n = ++fake.salla.n; fake.salla.access = `a${n}`; fake.salla.refresh = `r${n}`;
    return json(200, { access_token: fake.salla.access, refresh_token: fake.salla.refresh, expires_in: 1209600, scope: 'orders.read_write products.read offline_access' });
  }
  if (u.pathname.startsWith('/salla/')) {
    if (auth !== `Bearer ${fake.salla.access}`) return json(401, { error: { message: 'expired token' } });
    if (fake.salla.limitOnce) { fake.salla.limitOnce = false; return json(429, { error: { message: 'slow down' } }, { 'retry-after': '1' }); }
    const path = u.pathname.slice(6);
    if (path === '/store/info') return json(200, { data: { id: 777, name: 'Test store', domain: 'test.salla.sa' } });
    if (path === '/orders') {
      const all = [...fake.orders.values()], page = Number(u.searchParams.get('page')), per = Number(u.searchParams.get('per_page'));
      return json(200, { data: all.slice((page - 1) * per, page * per), pagination: { currentPage: page, totalPages: Math.ceil(all.length / per) } });
    }
    if (path === '/products') return json(200, { data: [{ id: 5, name: 'Cap', sku: 'C', price: { amount: 80, currency: 'SAR' }, quantity: 2, status: 'sale' }], pagination: { currentPage: 1, totalPages: 1 } });
    const st = /^\/orders\/(\d+)\/status$/.exec(path);
    if (st && req.method === 'POST') { fake.salla.writes.push({ path, body: text }); const o = fake.orders.get(st[1])!; o.status = { slug: JSON.parse(text).slug, name: JSON.parse(text).slug }; return json(201, { data: {} }); }
    const one = /^\/orders\/(\d+)$/.exec(path);
    if (one) return fake.orders.has(one[1]) ? json(200, { data: fake.orders.get(one[1]) }) : json(404, { error: { message: 'not found' } });
  }
  if (u.pathname.startsWith('/graph/')) {
    if (auth !== 'Bearer wa-token') return json(401, { error: { message: 'bad token' } });
    if (u.pathname.endsWith('/messages')) { fake.sent.push(JSON.parse(text)); return json(200, { messages: [{ id: `wamid.out${fake.sent.length}` }] }); }
    return json(200, { display_phone_number: '+966 50', verified_name: 'YouthStudio', quality_rating: 'GREEN' });
  }
  if (u.pathname === '/v2/oauth/token/') return json(200, { access_token: 'tt', refresh_token: 'ttr', expires_in: 86400, scope: fake.tiktokScopes });
  if (u.pathname === '/v2/user/info/') return json(200, { data: { user: { display_name: 'youth' } }, error: { code: 'ok' } });
  if (u.pathname === '/v2/video/list/') return json(200, { data: { videos: Array.from({ length: 8 }, (_, i) => ({ id: `v${i}`, title: `Video ${i}`, create_time: Math.floor(Date.now() / 1000) - i * 86400, view_count: i === 1 ? 9000 : 1000 + i, like_count: 50, comment_count: 5, share_count: 5 })), has_more: false }, error: { code: 'ok' } });
  json(404, { error: { message: `unexpected ${u.pathname}` } });
});

const ago = (h: number) => new Date(Date.now() - h * 3600_000);
const sallaTime = (d: Date) => ({ date: new Date(d.getTime() + 3 * 3600_000).toISOString().replace('T', ' ').replace('Z', '000'), timezone: 'Asia/Riyadh' });
const order = (id: number, slug: string, h: number, total = 100) => ({ id, reference_id: 1000 + id, date: sallaTime(ago(h)), status: { slug, name: slug }, amounts: { total: { amount: total, currency: 'SAR' } }, customer: { first_name: 'Test', last_name: String(id), mobile: 500000000 + id, mobile_code: '+966', city: 'Riyadh' }, items: [{ product_id: 5, name: 'Cap', quantity: 2, amounts: { total: { amount: total, currency: 'SAR' } } }], payment_method: 'mada' });

type M = typeof import('./hq.modules');
let m: M;
const owner = { userId: '00000000-0000-0000-0000-000000000001', name: 'Owner', email: 'o@example.com', role: 'owner' as const, workspace: 'live' as const, tokenHash: 'x' };
const act = async (name: string, input: unknown, s: object = owner) => {
  const a = m.actions.ACTIONS[name as keyof typeof m.actions.ACTIONS];
  return a.run(s as never, a.schema.parse(input)) as Promise<never>;
};

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, { SALLA_ACCOUNTS_BASE: base, SALLA_API_BASE: `${base}/salla`, WHATSAPP_GRAPH_BASE: `${base}/graph`, TIKTOK_API_BASE: base });
  if (process.env.DATABASE_URL) { const { default: pg } = await import('postgres'); const s = pg(process.env.DATABASE_URL, { onnotice: () => {} }); await s.unsafe('drop schema if exists hq cascade'); await s.end(); }
  m = await import('./hq.modules');
  await m.employees.ensureWorkspace('live');
  for (const [p, v] of Object.entries<Record<string, string>>({ salla: { clientId: 'c', clientSecret: 's', webhookSecret: 'hook' }, whatsapp: { phoneNumberId: '42', accessToken: 'wa-token', appSecret: 'meta', verifyToken: 'v' }, tiktok: { clientKey: 'k', clientSecret: 's' } }))
    await m.store.saveCredentials('live', p as 'salla', v);
});
after(async () => { server.close(); setTimeout(() => process.exit(), 200).unref(); });

test('secrets are encrypted at rest and never returned by settings', async () => {
  const [row] = await m.db.q<{ credentials_enc: string }>(`select credentials_enc from hq.integrations where provider = 'whatsapp' and workspace = 'live'`);
  assert.ok(!row.credentials_enc.includes('wa-token'));
  const view = JSON.stringify(await m.views.settingsView(owner, 'http://x'));
  for (const s of ['wa-token', 'meta"', 'hook"', 'credentials_enc', 'tokens_enc']) assert.ok(!view.includes(s), s);
  const sealed = m.crypto.seal({ a: 1 });
  assert.deepEqual(m.crypto.open(sealed), { a: 1 });
  assert.throws(() => m.crypto.open(sealed.slice(0, -4) + 'AAAA'));
});

test('passwords, owner account and sign-in', async () => {
  const id = await m.auth.createOwner({ name: 'Boss', email: 'Boss@Example.com', password: 'a-long-password' });
  assert.equal(await m.auth.login('boss@example.com', 'a-long-password'), id);
  await assert.rejects(m.auth.login('boss@example.com', 'wrong'), /not correct/);
  await assert.rejects(m.auth.login('nobody@example.com', 'wrong'), /not correct/);
  await assert.rejects(m.auth.createOwner({ name: 'X', email: 'x@example.com', password: 'a-long-password' }), /already exists/);
});

test('webhook signatures', () => {
  const raw = '{"event":"order.created"}', h = (o: Record<string, string>) => new Headers(o);
  assert.equal(m.webhooks.verifySalla(raw, h({ 'x-salla-signature': m.crypto.hmac256('hook', raw) }), 'hook').ok, true);
  assert.equal(m.webhooks.verifySalla(raw + ' ', h({ 'x-salla-signature': m.crypto.hmac256('hook', raw) }), 'hook').ok, false);
  assert.equal(m.webhooks.verifySalla(raw, h({}), 'hook').ok, false);
  assert.equal(m.webhooks.verifySalla(raw, h({ 'x-salla-security-strategy': 'Token', authorization: 'hook' }), 'hook').ok, true);
  assert.equal(m.webhooks.verifySalla(raw, h({ 'x-salla-signature': 'x' }), undefined).ok, false);
  assert.equal(m.webhooks.verifyMeta(raw, h({ 'x-hub-signature-256': `sha256=${m.crypto.hmac256('meta', raw)}` }), 'meta').ok, true);
  assert.equal(m.webhooks.verifyMeta(raw, h({ 'x-hub-signature-256': `sha256=${m.crypto.hmac256('other', raw)}` }), 'meta').ok, false);
});

test('Salla: connect, back-fill all pages, map statuses and dates', async () => {
  for (let i = 1; i <= 65; i++) fake.orders.set(String(i), order(i, i <= 3 ? 'under_review' : i <= 5 ? 'canceled' : 'delivered', i));
  await m.salla.exchangeCode('live', 'code', 'http://x/cb');
  fake.salla.limitOnce = true;
  const r = await m.salla.syncSalla('live');
  assert.deepEqual([r.orders, r.products, r.complete], [65, 1, true]);
  const [o] = await m.db.q<{ created_at: Date; stage: string; customer_phone: string; items: { quantity: number }[] }>(`select * from hq.orders where id = '1' and workspace = 'live'`);
  assert.ok(Math.abs(new Date(o.created_at).getTime() - ago(1).getTime()) < 5000, 'Riyadh time is converted to UTC');
  assert.deepEqual([o.stage, o.customer_phone, o.items[0].quantity], ['new', '966500000001', 2]);
  const i = await m.store.getIntegration('live', 'salla');
  assert.deepEqual([i.status, i.account.merchant], ['connected', '777']);
});

test('Salla: parallel calls refresh a single-use token once', async () => {
  const t = m.store.readTokens(await m.store.getIntegration('live', 'salla'))!;
  await m.store.saveTokens('live', 'salla', { ...t, expiresAt: Date.now() + 3600_000 });
  await Promise.all([1, 2, 3, 4].map((i) => m.salla.refreshOrder('live', String(i))));
  assert.deepEqual([fake.salla.refreshes, fake.salla.reuse], [1, 0]);
});

const deliver = async (p: 'salla' | 'whatsapp', b: Record<string, unknown>) => { const id = await m.webhooks.receive('live', p, JSON.stringify(b), b); return id ? m.webhooks.processEvent(id) : 'duplicate'; };

test('Salla webhook: applied once, foreign stores ignored, payload not kept', async () => {
  fake.orders.set('90', order(90, 'under_review', 0.1, 250));
  const ev = { event: 'order.created', merchant: 777, created_at: 'x', data: order(90, 'under_review', 0.1, 250) };
  assert.equal(await deliver('salla', ev), true);
  assert.equal(await deliver('salla', ev), 'duplicate');
  assert.equal((await m.db.q(`select 1 from hq.orders where id = '90'`)).length, 1);
  assert.deepEqual(await m.db.q(`select payload, status from hq.webhook_events where provider = 'salla'`), [{ payload: {}, status: 'processed' }]);
  await deliver('salla', { event: 'order.created', merchant: 1, data: order(91, 'under_review', 0.1) });
  assert.equal((await m.db.q(`select 1 from hq.orders where id = '91'`)).length, 0);
});

test('a failing event is retried later and gives up in the end', async () => {
  const b = { event: 'app.store.authorize', merchant: 777, data: {} };
  const id = (await m.webhooks.receive('live', 'salla', JSON.stringify(b), b))!;
  for (let i = 0; i < 7; i++) { await m.db.q(`update hq.webhook_events set next_attempt_at = now() - interval '1 second' where id = $1::uuid`, [id]); await m.webhooks.processEvent(id); }
  const [e] = await m.db.q<{ status: string; attempts: number }>('select status, attempts from hq.webhook_events where id = $1::uuid', [id]);
  assert.deepEqual([e.status, e.attempts], ['dead', 6]);
});

test('delayed order: one task, assigned to the agent, closed when the order moves', async () => {
  await m.db.q(`update hq.orders set status_since = now() - interval '30 hours' where id = '1'`);
  await m.rules.checkOrders('live'); await m.rules.checkOrders('live');
  const find = () => m.db.q<{ id: string; status: string; assignee: string; evidence: string }>(`select * from hq.tasks where rule = 'order-delay'`);
  const [t, ...rest] = await find();
  assert.deepEqual([rest.length, t.status, t.assignee], [0, 'assigned', 'salla']);
  assert.deepEqual((await m.tasks.taskEvents(t.id)).map((e) => (e as { to_status: string }).to_status), ['detected', 'assigned']);
  const stock = await m.db.q(`select title from hq.tasks where rule = 'low-stock'`);
  assert.deepEqual(stock, [{ title: 'Review stock: Cap' }]);
  await deliver('salla', { event: 'order.status.updated', merchant: 777, data: { order: { ...order(1, 'in_progress', 1), items: undefined } } });
  fake.orders.get('1')!.status = { slug: 'in_progress', name: 'in_progress' };
  await m.rules.checkOrders('live');
  const [done] = await find();
  assert.equal(done.status, 'completed'); assert.match(done.evidence, /next stage/);
});

test('an order change reaches Salla only after an approval, and once', async () => {
  const t = await act('order.requestStatus', { orderId: '2', slug: 'canceled', reason: 'Customer asked' }) as { id: string; status: string };
  assert.equal(t.status, 'needs_approval'); assert.equal(fake.salla.writes.length, 0);
  await assert.rejects(act('task.move', { id: t.id, to: 'completed', note: 'skip' }), /waiting for a decision/);
  const both = await Promise.allSettled([act('approval.decide', { id: t.id, decision: 'approved' }), act('approval.decide', { id: t.id, decision: 'approved' })]);
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
  assert.deepEqual(fake.salla.writes.map((w) => w.body), ['{"slug":"canceled"}']);
  const [o] = await m.db.q<{ stage: string }>(`select stage from hq.orders where id = '2'`);
  assert.equal(o.stage, 'cancelled');
  const no = await act('order.requestStatus', { orderId: '3', slug: 'canceled', reason: 'x' }) as { id: string };
  await assert.rejects(act('approval.decide', { id: no.id, decision: 'rejected' }), /reason/);
  await act('approval.decide', { id: no.id, decision: 'rejected', note: 'Keep it' });
  assert.equal(fake.salla.writes.length, 1);
});

const wa = (msgs: unknown[], extra: object = {}) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '42' }, contacts: [{ wa_id: '9665', profile: { name: 'Sara' } }], messages: msgs, ...extra } }] }] });
const msg = (id: string, h: number, text: string, type = 'text') => ({ id, from: '9665', timestamp: String(Math.floor(ago(h).getTime() / 1000)), type, [type]: { body: text } });
const conv = async () => (await m.db.q<{ waiting_since: Date | null; status: string; escalated: boolean }>(`select * from hq.conversations where id = '9665'`))[0];

test('WhatsApp: several messages are one unanswered conversation and one response time', async () => {
  await m.whatsapp.testWhatsapp('live');
  await deliver('whatsapp', wa([msg('b', 1.9, 'second')])); await deliver('whatsapp', wa([msg('a', 2, 'first')])); // out of order
  await deliver('whatsapp', wa([msg('c', 1.8, 'third'), msg('a', 2, 'first')]));
  assert.ok(Math.abs(new Date((await conv()).waiting_since!).getTime() - ago(2).getTime()) < 3000);
  const b = await m.metrics.backlog('live'); assert.equal(b.unanswered, 1);
  await deliver('whatsapp', wa([], { message_echoes: [{ id: 'e1', from: '42', to: '9665', timestamp: String(Math.floor(ago(1).getTime() / 1000)), type: 'text', text: { body: 'hi' } }] }));
  assert.equal((await conv()).waiting_since, null);
  const x = await m.metrics.metrics('live', ago(48), new Date());
  assert.deepEqual([x.whatsapp.incoming, x.whatsapp.turns, x.whatsapp.answered, Math.round(x.whatsapp.medianSeconds! / 60)], [3, 1, 1, 60]);
  await deliver('whatsapp', wa([msg('r', 0.5, '👍', 'reaction')]));
  assert.equal((await conv()).waiting_since, null, 'a reaction does not ask for an answer');
});

test('WhatsApp: overdue and refund messages raise tasks; replying needs a person and the 24h window', async () => {
  await deliver('whatsapp', wa([msg('d', 0.4, 'أبغى استرجاع المبلغ')]));
  await m.rules.checkConversations('live');
  const t = await m.db.q<{ rule: string; status: string }>(`select rule, status from hq.tasks where source = 'whatsapp' order by rule`);
  assert.deepEqual(t, [{ rule: 'wa-complaint', status: 'needs_approval' }, { rule: 'wa-unanswered', status: 'assigned' }]);
  assert.equal(fake.sent.length, 0);
  const s = await act('whatsapp.suggest', { conversationId: '9665' }) as { text: string };
  assert.match(s.text, /[\u0600-\u06ff]/); assert.equal(fake.sent.length, 0, 'a suggestion is not sent');
  await act('whatsapp.send', { conversationId: '9665', text: 'أهلاً' });
  assert.equal((fake.sent[0].text as { body: string }).body, 'أهلاً');
  assert.equal((await m.db.q<{ status: string }>(`select status from hq.tasks where rule = 'wa-unanswered'`))[0].status, 'completed');
  await deliver('whatsapp', wa([], { statuses: [{ id: 'wamid.out1', status: 'read' }] })); await deliver('whatsapp', wa([], { statuses: [{ id: 'wamid.out1', status: 'delivered' }] }));
  assert.equal((await m.db.q<{ status: string }>(`select status from hq.messages where id = 'wamid.out1'`))[0].status, 'read');
  await m.db.q(`update hq.conversations set last_in_at = now() - interval '25 hours' where id = '9665'`);
  await assert.rejects(act('whatsapp.send', { conversationId: '9665', text: 'late' }), /24 hours/);
  assert.equal(fake.sent.length, 1);
});

test('message classification in Arabic and English', () => {
  assert.equal(m.rules.classify('ابي استرداد فلوسي'), 'refund_request'); assert.equal(m.rules.classify('الطلب وصل مكسور'), 'complaint');
  assert.equal(m.rules.classify('this is broken'), 'complaint'); assert.equal(m.rules.classify('متى يوصل الطلب؟'), null);
});

test('TikTok: missing permission is reported, not filled in; a strong video becomes a creative task', async () => {
  await m.tiktok.exchangeCode('live', 'c', 'http://x'); await m.tiktok.syncTiktok('live');
  const v = await m.views.DEPT_VIEWS.social.get(owner) as { followers: unknown; missingScopes: { scope: string }[]; videos: unknown[] };
  assert.deepEqual([v.followers, v.missingScopes.map((s) => s.scope), v.videos.length], [null, ['user.info.stats'], 8]);
  await m.rules.checkContent('live');
  const t = await m.db.q(`select department, assignee, entity_id from hq.tasks where rule = 'content-hit'`);
  assert.deepEqual(t, [{ department: 'creative', assignee: 'creative', entity_id: 'v1' }]);
});

test('integration failure opens one incident and closes it on recovery', async () => {
  await m.store.markError('live', 'tiktok', 'TikTok answered 500');
  await m.rules.checkSystems('live'); await m.rules.checkSystems('live');
  assert.equal((await m.employees.listEmployees('live')).find((e) => e.id === 'social')!.state, 'blocked');
  await m.store.markSynced('live', 'tiktok'); await m.rules.checkSystems('live');
  const t = await m.db.q<{ status: string }>(`select status from hq.tasks where rule = 'integration-down'`);
  assert.deepEqual(t.map((x) => x.status), ['completed']);
});

test('report totals match the orders; profit needs cost data', async () => {
  const from = new Date(Date.now() - 100 * 3600_000), to = new Date();
  const [want] = await m.db.q<{ n: number; s: number }>(`select count(*)::int as n, sum(total)::float8 as s from hq.orders where stage not in ('cancelled','awaiting_payment')`);
  const a = await m.metrics.metrics('live', from, to);
  assert.deepEqual([a.orders.paid, a.orders.sales], [want.n, want.s]); assert.equal(a.finance.estimatedProfit, null);
  await act('expense.add', { category: 'marketing', amount: 100, spentOn: m.time.dayKey(to) });
  assert.equal((await m.metrics.metrics('live', from, to)).finance.estimatedProfit, null);
  await act('expense.add', { category: 'cost_of_goods', amount: 1000, spentOn: m.time.dayKey(to) });
  assert.equal((await m.metrics.metrics('live', from, to)).finance.estimatedProfit, want.s - a.orders.refunds - 1100);
});

test('periods: Riyadh days, Sunday weeks, comparable previous part', () => {
  const at = new Date('2026-12-24T22:30:00Z'); // Friday 01:30 in Riyadh
  assert.equal(m.time.dayStart(at).toISOString(), '2026-12-24T21:00:00.000Z');
  assert.equal(m.time.weekStart(at).toISOString(), '2026-12-19T21:00:00.000Z');
  const d = m.time.periodFor('daily', at); assert.equal(d.prevTo.toISOString(), '2026-12-23T22:30:00.000Z');
  const l = m.time.lastComplete('monthly', at); assert.deepEqual([l.from.toISOString(), l.to.toISOString()], ['2026-10-31T21:00:00.000Z', '2026-11-30T21:00:00.000Z']);
});

test('meetings write a report from records and move the team', async () => {
  const r = await act('meeting.start', { kind: 'weekly' }) as { report: string };
  const [rep] = await m.db.q<{ data: { sections: { id: string; lines: { label: string; raw: number }[] }[] }; narrative: null }>('select * from hq.reports where id = $1::uuid', [r.report]);
  assert.ok(rep.data.sections.find((s) => s.id === 'finance')); assert.equal(rep.narrative, null);
  assert.equal((await m.employees.listEmployees('live')).find((e) => e.id === 'salla')!.state, 'in_meeting');
  await assert.rejects(act('meeting.start', { kind: 'daily' }), /already running/);
  await act('meeting.end', {});
  assert.notEqual((await m.employees.listEmployees('live')).find((e) => e.id === 'salla')!.state, 'in_meeting');
});

test('roles only see their own offices, tasks and customer data', async () => {
  const as = (role: string) => ({ ...owner, role }) as never;
  const { can } = m.permissions;
  assert.equal(can('social', 'finance.read'), false); assert.equal(can('support', 'approvals.decide'), false); assert.equal(can('manager', 'settings.manage'), false);
  const it = await m.views.boardView(as('it')); assert.ok(it.tasks.every((t) => t.department === 'it'));
  const fin = await m.views.DEPT_VIEWS.salla.get(as('finance'), new URLSearchParams()) as { orders: { customer_phone: unknown; customer_name: unknown }[] };
  assert.ok(fin.orders.length && fin.orders.every((o) => o.customer_phone === null && o.customer_name === null));
  const st = await m.views.stateView(as('it')); assert.equal(st.stats.orders.state, 'restricted'); assert.equal(st.counts.unanswered, null);
  const t = (await m.views.boardView(owner)).tasks.find((x) => x.department === 'support')!;
  await assert.rejects(act('task.note', { id: t.id, note: 'x' }, as('it')), /department/);
});

test('assistant answers from records and admits what it does not know', async () => {
  const a = await m.assistant.ask(owner, 'كم محادثة واتساب بدون رد؟'); assert.equal(a.source, 'data'); assert.match(a.text, /0 conversations are waiting/);
  assert.match((await m.assistant.ask(owner, 'Why are orders delayed?')).text, /No order is past|not why/);
  assert.match((await m.assistant.ask({ ...owner, role: 'social' }, 'Which orders are delayed?')).text, /does not include/);
});

test('employee states come from facts, in a fixed order', () => {
  const f = { kind: 'agent' as const, present: true, integrationError: false, meetingRunning: false, running: false, inProgress: 0, needsApproval: 0 }, d = m.employees.deriveState;
  assert.deepEqual([d(f), d({ ...f, inProgress: 1 }), d({ ...f, needsApproval: 1 }), d({ ...f, integrationError: true, meetingRunning: true }), d({ ...f, meetingRunning: true }), d({ ...f, present: false })],
    ['available', 'working', 'needs_approval', 'blocked', 'in_meeting', 'offline']);
});

test('demo data stays in the demo workspace and simulations use the real pipeline', async () => {
  const live = async () => (await m.db.q<{ n: number }>(`select (select count(*) from hq.orders where workspace='live')::int + (select count(*) from hq.messages where workspace='live')::int + (select count(*) from hq.tasks where workspace='live')::int as n`))[0].n;
  const before = await live();
  await m.demo.seedDemo();
  const demo = { ...owner, workspace: 'demo' as const };
  const n = async () => (await m.db.q<{ n: number }>(`select count(*)::int as n from hq.orders where workspace='demo'`))[0].n, a = await n();
  assert.ok(a > 150);
  for (const kind of ['order', 'advance', 'message', 'outage', 'recover']) await act('demo.simulate', { kind }, demo);
  assert.equal(await n(), a + 1); assert.equal(await live(), before);
  await assert.rejects(act('demo.simulate', { kind: 'order' }), /demo workspace/);
  const writes = fake.salla.writes.length, [o] = await m.db.q<{ id: string }>(`select id from hq.orders where workspace='demo' and stage='new' limit 1`);
  const t = await act('order.requestStatus', { orderId: o.id, slug: 'canceled', reason: 'demo' }, demo) as { id: string };
  await act('approval.decide', { id: t.id, decision: 'approved' }, demo);
  assert.equal(fake.salla.writes.length, writes, 'a demo approval never calls Salla');
  for (const k of Object.keys(m.views.DEPT_VIEWS)) await m.views.DEPT_VIEWS[k as 'salla'].get(demo, new URLSearchParams());
  for (const filter of ['unanswered', 'waiting', 'in_progress', 'closed', 'escalated']) await m.views.DEPT_VIEWS.whatsapp.get(demo, new URLSearchParams({ filter }));
});

test('background tick runs once per window', async () => {
  assert.ok((await m.tick.tick('live')).includes('ran agent checks')); assert.deepEqual(await m.tick.tick('live'), []);
});

test('no comparison is made with a period our records do not cover', async () => {
  const { salla } = await m.metrics.coverage('live'); assert.ok(salla);
  const from = new Date(salla!.getTime() - 5 * 86_400_000), to = new Date(salla!.getTime() + 86_400_000);
  const b = await m.metrics.baseline('live', from, to);
  assert.equal(b.startsLate.salla, salla!.toISOString()); assert.equal(b.orders.sales, null); assert.equal(b.finance.estimatedProfit, null);
  const inside = await m.metrics.baseline('live', new Date(salla!.getTime() + 1), new Date());
  assert.equal(inside.startsLate.salla, null); assert.equal(typeof inside.orders.sales, 'number');
});

test('every employee has a place for every state, and walks along the halls', () => {
  const W = m.world, ids = Object.keys(W.DESK), states = ['working', 'available', 'needs_approval', 'blocked', 'in_meeting', 'offline'] as const;
  for (const id of ids) for (const a of states) {
    const p = W.spotFor(id, a, ids); assert.ok(p.x > 0 && p.x < W.WORLD.w && p.y > 0 && p.y < W.WORLD.h, `${id} ${a}`);
    for (const b of states) {
      const to = W.spotFor(id, b, ids), path = W.pathBetween(p, to); let at = { x: p.x, y: p.y };
      for (const n of path) { assert.ok(Math.abs(n.x - at.x) < 1 || Math.abs(n.y - at.y) < 1, `${id} ${a}>${b} walks diagonally`); at = n; }
      assert.ok(Math.abs(at.x - to.x) < 1 && Math.abs(at.y - to.y) < 1, `${id} ${a}>${b} arrives`);
    }
  }
  const seats = ids.map((id) => W.spotFor(id, 'in_meeting', ids)); assert.equal(new Set(seats.map((s) => `${s.x},${s.y}`)).size, ids.length, 'nobody shares a chair');
});
