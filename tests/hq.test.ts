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
  orders: new Map<string, Record<string, unknown>>(), salla: { access: 'a1', refresh: 'r1', n: 1, refreshes: 0, reuse: 0, limitOnce: false, store: { id: 777, name: 'Test store' }, storeInfo: true, writes: [] as { path: string; body: string }[] },
  histories: new Map<string, { status: string; at: Date }[]>(), stuck: false, // stuck: Salla accepts a status change and does not carry it out
  sent: [] as Record<string, unknown>[], tiktokScopes: 'user.info.basic,video.list', tiktokUser: 'youth', onOrders: null as null | (() => Promise<void>), next: '', windows: [] as string[],
  templates: [] as Record<string, unknown>[], subscribed: false, number: {} as Record<string, unknown>, synced: [] as string[], media: new Map<string, { bytes: Buffer; mime: string; size?: number }>(),
  claude: { mode: 'ok' as 'ok' | 'bad key' | 'refusal', asked: [] as { system: string; messages: { content: unknown }[]; model: string }[] },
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
  if (u.pathname === '/oauth2/user/info') return auth === `Bearer ${fake.salla.access}` ? json(200, { data: { id: 1, name: 'Owner', merchant: fake.salla.store } }) : json(401, {});
  if (u.pathname.startsWith('/salla/')) {
    if (auth !== `Bearer ${fake.salla.access}`) return json(401, { error: { message: 'expired token' } });
    if (fake.salla.limitOnce) { fake.salla.limitOnce = false; return json(429, { error: { message: 'slow down' } }, { 'retry-after': '1' }); }
    const path = u.pathname.slice(6);
    if (path === '/store/info') return fake.salla.storeInfo ? json(200, { data: { ...fake.salla.store, domain: 'test.salla.sa' } }) : json(403, { error: { message: 'scope' } });
    if (path === '/orders') {
      if (fake.onOrders) await fake.onOrders();
      // As documented: filtered by the day an order was placed, and a page is empty unless the pages before it were just read.
      const from = u.searchParams.get('from_date')!, to = u.searchParams.get('to_date')!, page = Number(u.searchParams.get('page')), per = Number(u.searchParams.get('per_page'));
      const all = [...fake.orders.values()].filter((o) => { const d = (o.date as { date: string }).date.slice(0, 10); return d >= from && d <= to; }), key = `${from} ${to}`;
      const pages = { currentPage: page, totalPages: Math.ceil(all.length / per) }, ok = page === 1 || fake.next === `${key} ${page}`;
      if (page === 1) fake.windows.push(key);
      fake.next = `${key} ${page + 1}`;
      return json(200, { data: ok ? all.slice((page - 1) * per, page * per) : [], pagination: pages });
    }
    if (path === '/products') return json(200, { data: [{ id: 5, name: 'Cap', sku: 'C', price: { amount: 80, currency: 'SAR' }, quantity: 2, status: 'sale' }], pagination: { currentPage: 1, totalPages: 1 } });
    const pr = /^\/products\/(\d+)$/.exec(path);
    if (pr) return pr[1] === '5' ? json(200, { data: { id: 5, name: 'Cap', sku: 'C', price: { amount: 95, currency: 'SAR' }, quantity: 40, status: 'sale' } }) : json(404, { error: { message: 'not found' } });
    const st = /^\/orders\/(\d+)\/status$/.exec(path);
    if (st && req.method === 'POST') { fake.salla.writes.push({ path, body: text }); const o = fake.orders.get(st[1])!; if (!fake.stuck) o.status = { slug: JSON.parse(text).slug, name: JSON.parse(text).slug }; return json(201, { data: {} }); }
    const hist = /^\/orders\/(\d+)\/histories$/.exec(path);
    if (hist) return json(200, { data: (fake.histories.get(hist[1]) ?? []).map((h, i) => ({ id: i, status: h.status, note: '', created_at: sallaTime(h.at) })), pagination: { currentPage: 1, totalPages: 1 } });
    const one = /^\/orders\/(\d+)$/.exec(path);
    if (one) return fake.orders.has(one[1]) ? json(200, { data: fake.orders.get(one[1]) }) : json(404, { error: { message: 'not found' } });
  }
  if (u.pathname.startsWith('/graph/')) {
    if (auth !== 'Bearer wa-token') return json(401, { error: { message: 'bad token' } });
    if (u.pathname.endsWith('/messages')) { fake.sent.push(JSON.parse(text)); return json(200, { messages: [{ id: `wamid.out${fake.sent.length}` }] }); }
    if (u.pathname.endsWith('/message_templates')) return json(200, { data: fake.templates });
    if (u.pathname.endsWith('/subscribed_apps')) { if (req.method === 'POST') { fake.subscribed = true; return json(200, { success: true }); } return json(200, { data: fake.subscribed ? [{ whatsapp_business_api_data: { id: '1' } }] : [] }); }
    if (u.pathname.endsWith('/smb_app_data')) { fake.synced.push(JSON.parse(text).sync_type); return json(200, { messaging_product: 'whatsapp', request_id: `req${fake.synced.length}` }); }
    const file = fake.media.get(u.pathname.split('/').pop()!);
    if (file && u.pathname.includes('/files/')) { res.writeHead(200, { 'content-type': file.mime }); return res.end(file.bytes); }
    if (file) return json(200, { url: `http://${req.headers.host}/graph/files/${u.pathname.split('/').pop()}`, mime_type: file.mime, file_size: file.size ?? file.bytes.length });
    if (/\/m\d+$/.test(u.pathname)) return json(400, { error: { message: 'Media not found', code: 100 } });
    return json(200, { display_phone_number: '+966 50', verified_name: 'YouthStudio', quality_rating: 'GREEN', ...fake.number });
  }
  if (u.pathname === '/v2/oauth/token/') return json(200, { access_token: 'tt', refresh_token: 'ttr', expires_in: 86400, scope: fake.tiktokScopes, open_id: fake.tiktokUser });
  if (u.pathname === '/v2/user/info/') return json(200, { data: { user: { open_id: fake.tiktokUser, display_name: fake.tiktokUser } }, error: { code: 'ok' } });
  if (u.pathname === '/v2/video/list/') return json(200, { data: { videos: Array.from({ length: 8 }, (_, i) => ({ id: `v${i}`, title: `Video ${i}`, create_time: Math.floor(Date.now() / 1000) - i * 86400, view_count: i === 1 ? 9000 : 1000 + i, like_count: 50, comment_count: 5, share_count: 5 })), has_more: false }, error: { code: 'ok' } });
  if (u.pathname === '/anthropic/v1/messages') {
    if (fake.claude.mode === 'bad key') return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    const q = JSON.parse(text); fake.claude.asked.push(q);
    const last = q.messages[q.messages.length - 1].content, reply = { id: 'msg_1', type: 'message', role: 'assistant', model: q.model, usage: { input_tokens: 1, output_tokens: 1 }, stop_sequence: null };
    if (fake.claude.mode === 'refusal') return json(200, { ...reply, content: [], stop_reason: 'refusal' });
    if (q.tools && !JSON.stringify(last).includes('tool_result')) return json(200, { ...reply, content: [{ type: 'tool_use', id: 'tu_1', name: 'get_delayed_orders', input: {} }], stop_reason: 'tool_use' });
    return json(200, { ...reply, content: [{ type: 'text', text: q.tools ? `Tool said ${JSON.stringify(last)}` : 'Written by the stand-in.' }], stop_reason: 'end_turn' });
  }
  json(404, { error: { message: `unexpected ${u.pathname}` } });
});

const ago = (h: number) => new Date(Date.now() - h * 3600_000);
const sallaTime = (d: Date) => ({ date: new Date(d.getTime() + 3 * 3600_000).toISOString().replace('T', ' ').replace('Z', '000'), timezone: 'Asia/Riyadh' });
const order = (id: number, slug: string, h: number, total = 100) => ({ id, reference_id: 1000 + id, date: sallaTime(ago(h)), status: { slug, name: slug }, amounts: { total: { amount: total, currency: 'SAR' } }, customer: { first_name: 'Test', last_name: String(id), mobile: 500000000 + id, mobile_code: '+966', city: 'Riyadh' }, items: [{ product_id: 5, name: 'Cap', quantity: 2, amounts: { total: { amount: total, currency: 'SAR' } } }], payment_method: 'mada' });

type M = typeof import('./hq.modules');
let m: M;
const owner = { userId: '00000000-0000-0000-0000-000000000001', name: 'Owner', email: 'o@example.com', role: 'owner' as const, companyId: 'first', company: 'YouthStudio', workspace: 'live' as const, tokenHash: 'x' };
const act = async (name: string, input: unknown, s: object = owner) => {
  const a = m.actions.ACTIONS[name as keyof typeof m.actions.ACTIONS];
  return a.run(s as never, a.schema.parse(input)) as Promise<never>;
};

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, { SALLA_ACCOUNTS_BASE: base, SALLA_API_BASE: `${base}/salla`, WHATSAPP_GRAPH_BASE: `${base}/graph`, TIKTOK_API_BASE: base, ANTHROPIC_BASE_URL: `${base}/anthropic` });
  if (process.env.DATABASE_URL) { const { default: pg } = await import('postgres'); const { encryption } = await import('../src/hq/db/client'); const s = pg(process.env.DATABASE_URL, { ...encryption(process.env.DATABASE_URL), prepare: false, onnotice: () => {} }); await s.unsafe('drop schema if exists hq cascade'); await s.end(); }
  m = await import('./hq.modules');
  await m.employees.ensureWorkspace('live');
  for (const [p, v] of Object.entries<Record<string, string>>({ salla: { clientId: 'c', clientSecret: 's', webhookSecret: 'hook' }, whatsapp: { phoneNumberId: '42', businessAccountId: '43', accessToken: 'wa-token', appSecret: 'meta', verifyToken: 'v' }, tiktok: { clientKey: 'k', clientSecret: 's' } }))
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

/** Moves what a customer wrote into the past (or back, with a negative number). */
const aged = (id: string, h: number) => m.db.q(`update hq.messages set at = at - make_interval(hours => $2::int) where conversation_id = $1 and direction = 'in'`, [id, h]);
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
  fake.orders.get('1')!.status = { slug: 'in_progress', name: 'in_progress' };
  await deliver('salla', { event: 'order.status.updated', merchant: 777, data: { order: { ...order(1, 'in_progress', 1), items: undefined } } });
  await m.rules.checkOrders('live');
  const [done] = await find();
  assert.equal(done.status, 'completed'); assert.match(done.evidence, /next stage/);
});

test('only one meeting can run', async () => {
  const start = () => m.db.q(`insert into hq.meetings (workspace, kind, started_by) values ('demo', 'daily', 'test')`);
  await start(); await assert.rejects(start(), /duplicate key/);
  await m.db.q(`delete from hq.meetings where workspace = 'demo'`);
  const both = await Promise.allSettled([act('meeting.start', { kind: 'daily' }), act('meeting.start', { kind: 'daily' })]);
  assert.deepEqual(both.map((r) => r.status === 'fulfilled' ? 'started' : r.reason.message).sort(), ['A meeting is already running.', 'started']);
  await act('meeting.end', {}); await m.db.q(`delete from hq.meetings`); await m.db.q(`delete from hq.reports`);
});

test('a decision is claimed only while it is still waiting', async () => {
  const t = await m.tasks.createTask('live', { title: 'Claim me', actor: 'test', source: 'manual', department: 'operations', approval: { kind: 'decision', question: 'Yes?', requestedBy: 'test' } });
  const claim = () => m.tasks.setStatus('live', t!.id, 'in_progress', 'Owner', { from: 'needs_approval' });
  await claim(); await assert.rejects(claim(), /Someone else/);
  await m.tasks.setStatus('live', t!.id, 'completed', 'test', { evidence: 'done' });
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
  await aged('9665', 25);
  await assert.rejects(act('whatsapp.send', { conversationId: '9665', text: 'late' }), /24 hours/); await aged('9665', -25);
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

test('report totals match the orders; profit needs recorded expenses', async () => {
  const from = new Date(Date.now() - 100 * 3600_000), to = new Date();
  const [want] = await m.db.q<{ n: number; s: number }>(`select count(*)::int as n, sum(total)::float8 as s from hq.orders where stage not in ('cancelled','awaiting_payment')`);
  const a = await m.metrics.metrics('live', from, to);
  assert.deepEqual([a.orders.paid, a.orders.sales], [want.n, want.s]); assert.equal(a.finance.estimatedProfit, null);
  await act('expense.add', { category: 'marketing', amount: 100, spentOn: m.time.dayKey(to) });
  assert.equal((await m.metrics.metrics('live', from, to)).finance.estimatedProfit, want.s - a.orders.refunds - 100);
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

const inbox = (value: object) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: '42', display_phone_number: '+966 50 111' }, ...value } }] }] });
const at = (h: number) => String(Math.floor(ago(h).getTime() / 1000));
const row = async <T>(sql: string, ...p: unknown[]) => (await m.db.q<T>(sql, p))[0];

test('Salla history: every day window is read from its first page, and a run that stops half way starts the window again', async () => {
  assert.ok(fake.windows.length > 20, 'recent days, then 180 days in weekly windows');
  const cur = (await m.store.getIntegration('live', 'salla')).cursor as { from: string; backfillDone: boolean };
  assert.equal(cur.backfillDone, true);
  fake.orders.set('300', order(300, 'delivered', 200 * 24));
  await m.salla.syncSalla('live');
  assert.equal(await row(`select 1 from hq.orders where id = '300'`), undefined, 'older than the chosen history');
  await act('settings.save', { historyDays: 210 });
  await m.salla.syncSalla('live');
  assert.ok(await row(`select 1 from hq.orders where id = '300'`), 'asking for more history loads it');
  await act('settings.save', { historyDays: 180 });
  await m.db.q(`delete from hq.orders where id = '300'`); fake.orders.delete('300');
});

test('Salla: every documented status has a stage, unpaid orders are not sales, and the store\'s own names are shown', async () => {
  for (const s of ['payment_pending', 'waiting_for_payment_confirmation', 'payment_failed', 'in_progress', 'under_review', 'completed', 'delivering', 'delivered', 'shipped', 'canceled', 'restored', 'restoring']) assert.ok(m.salla.SALLA_STATUSES[s], s);
  const sales = async () => (await m.metrics.metrics('live', ago(24), new Date())).orders;
  const a = await sales();
  await m.salla.upsertOrder('live', m.salla.parseOrder({ ...order(201, 'waiting_for_payment_confirmation', 20, 500), customer: { full_name: 'Sara A' } })!, undefined, ago(20));
  await m.salla.upsertOrder('live', m.salla.parseOrder(order(202, 'payment_failed', 20, 700))!, undefined, ago(20));
  const b = await sales();
  assert.deepEqual([b.total - a.total, b.sales - a.sales], [2, 0]);
  assert.equal((await row<{ customer_name: string }>(`select customer_name from hq.orders where id = '201'`)).customer_name, 'Sara A');
  assert.equal(m.salla.parseOrder({ ...order(1, 'in_progress', 1), status: { slug: 'in_progress', name: 'قيد التنفيذ', customized: { id: 9, name: 'قيد التغليف' } } })!.statusName, 'قيد التغليف');
  await m.rules.checkOrders('live');
  const t = await m.db.q<{ title: string; priority: string }>(`select title, priority from hq.tasks where rule = 'order-payment' order by title`);
  assert.deepEqual(t, [{ title: 'Confirm the payment of order 1201', priority: 'high' }, { title: 'Order 1202 is still unpaid', priority: 'normal' }]);
  const v = await m.views.DEPT_VIEWS.salla.get(owner, new URLSearchParams()) as { payments: object }; assert.deepEqual(v.payments, { confirm: 1, unpaid: 1 });
  await m.db.q(`delete from hq.orders where id in ('201','202')`); await m.rules.checkOrders('live');
  assert.equal((await m.db.q(`select 1 from hq.tasks where rule = 'order-payment' and status <> 'completed'`)).length, 0);
});

test('Salla webhooks: a late delivery cannot undo a newer change; partial refunds and token dates are read', async () => {
  const say = (d: Date) => d.toString();
  fake.orders.set('210', order(210, 'completed', 5));
  await deliver('salla', { event: 'order.updated', merchant: 777, created_at: say(new Date()), data: order(210, 'completed', 5) });
  await deliver('salla', { event: 'order.created', merchant: 777, created_at: say(ago(5)), data: order(210, 'under_review', 5) });
  assert.equal((await row<{ stage: string }>(`select stage from hq.orders where id = '210'`)).stage, 'completed');
  await m.salla.upsertOrder('live', m.salla.parseOrder(order(210, 'under_review', 5))!, undefined, undefined, ago(4));
  assert.equal((await row<{ stage: string }>(`select stage from hq.orders where id = '210'`)).stage, 'completed');
  const before = (await m.metrics.metrics('live', ago(24), new Date())).orders;
  fake.orders.set('210', { ...order(210, 'delivered', 5), payment_actions: { refund_action: { has_refund_amount: true, refund_amount: { amount: 30, currency: 'SAR' } } } });
  await deliver('salla', { event: 'order.refunded', merchant: 777, created_at: say(ago(1)), data: { id: 210 } });
  const after = (await m.metrics.metrics('live', ago(24), new Date())).orders;
  assert.deepEqual([after.sales - before.sales, after.refunds - before.refunds], [0, 30]);
  fake.orders.delete('210');
  await deliver('salla', { event: 'order.deleted', merchant: 777, created_at: say(new Date()), data: { id: 210 } });
  assert.equal(await row(`select 1 from hq.orders where id = '210'`), undefined);
  assert.ok(Math.abs(m.salla.expiry(1209600) - Date.now() - 14 * 86_400_000) < 2000); assert.equal(m.salla.expiry(1893456000), 1893456000_000);
});

test('Salla product events carry one field: the product is read again, and removed when it is gone', async () => {
  await deliver('salla', { event: 'product.price.updated', merchant: 777, created_at: new Date().toString(), data: { id: 5, sku: 'C', price: 95 } });
  assert.deepEqual(await row(`select name, price::float8 as price, quantity from hq.products where id = '5' and workspace = 'live'`), { name: 'Cap', price: 95, quantity: 40 });
  await m.db.q(`insert into hq.products (workspace, id, name) values ('live','6','Old')`);
  await deliver('salla', { event: 'product.status.updated', merchant: 777, created_at: new Date().toString(), data: { id: 6, status: 'hidden' } });
  assert.equal(await row(`select 1 from hq.products where id = '6' and workspace = 'live'`), undefined);
});

test('WhatsApp: a reply that was not delivered puts the customer back in the queue, with the reason', async () => {
  await m.db.q(`update hq.messages set at = at - interval '2 hours' where conversation_id = '9665'`); await m.db.q(`update hq.conversations set last_in_at = last_in_at - interval '2 hours', last_out_at = last_out_at - interval '2 hours' where id = '9665'`);
  await deliver('whatsapp', wa([msg('f1', 0.6, 'وين طلبي؟')]));
  await act('whatsapp.send', { conversationId: '9665', text: 'لحظة' });
  const out = `wamid.out${fake.sent.length}`; assert.equal((await conv()).waiting_since, null);
  await deliver('whatsapp', wa([], { statuses: [{ id: out, status: 'failed', recipient_id: '9665', errors: [{ code: 131026, title: 'Message undeliverable', error_data: { details: 'Message Undeliverable.' } }] }] }));
  const c = await conv(); assert.ok(Math.abs(+new Date(c.waiting_since!) - +ago(0.6)) < 3000); assert.equal(c.status, 'open');
  assert.deepEqual(await row('select status, error from hq.messages where id = $1', out), { status: 'failed', error: 'Message Undeliverable. (code 131026)' });
  assert.equal((await m.db.q(`select 1 from hq.response_turns where conversation_id = '9665' and answered_at is null`)).length, 1);
  await m.rules.checkConversations('live');
  assert.equal((await m.db.q(`select 1 from hq.tasks where rule = 'wa-unanswered' and status <> 'completed'`)).length, 1);
  await act('whatsapp.send', { conversationId: '9665', text: 'طلبك في الطريق' });
  assert.equal((await conv()).waiting_since, null);
  assert.equal((await m.db.q(`select 1 from hq.response_turns where conversation_id = '9665' and answered_at is null`)).length, 0);
});

test('WhatsApp: a second complaint opens a new case only after the first was closed', async () => {
  const cases = async () => (await m.db.q<{ status: string }>(`select status from hq.tasks where rule = 'wa-complaint' and approval->>'kind' = 'complaint' order by created_at`)).map((t) => t.status);
  await deliver('whatsapp', wa([msg('k1', 0.05, 'المنتج مكسور')])); await deliver('whatsapp', wa([msg('k2', 0.04, 'الطلب تالف')]));
  await m.rules.checkConversations('live'); await m.rules.checkConversations('live');
  assert.deepEqual(await cases(), ['needs_approval']);
  const t = await row<{ id: string }>(`select id from hq.tasks where rule = 'wa-complaint' and approval->>'kind' = 'complaint'`);
  await act('approval.decide', { id: t.id, decision: 'rejected', note: 'Solved by phone' });
  await m.rules.checkConversations('live'); assert.deepEqual(await cases(), ['completed'], 'the same messages do not come back');
  await deliver('whatsapp', wa([msg('k3', -0.001, 'وصل مكسور مرة ثانية')])); await m.rules.checkConversations('live');
  assert.deepEqual(await cases(), ['completed', 'needs_approval']);
});

test('WhatsApp: a customer known by phone, by user ID or by both is one conversation', async () => {
  const text = (id: string, h: number, extra: object) => ({ id, timestamp: at(h), type: 'text', text: { body: id }, ...extra });
  await deliver('whatsapp', inbox({ contacts: [{ user_id: 'SA.1', profile: { name: 'Huda', username: 'huda' } }], messages: [text('u1', 3, { from_user_id: 'SA.1' })] }));
  await deliver('whatsapp', inbox({ contacts: [{ wa_id: '96677' }], messages: [text('u2', 2.5, { from: '96677' })] }));
  assert.equal((await m.db.q(`select 1 from hq.conversations where id in ('SA.1','96677')`)).length, 2);
  await deliver('whatsapp', inbox({ contacts: [{ wa_id: '96677', user_id: 'SA.1' }], messages: [text('u3', 2, { from: '96677', from_user_id: 'SA.1' })] }));
  const all = await m.db.q<{ id: string; customer_phone: string; user_id: string; username: string; waiting_since: string }>(`select * from hq.conversations where user_id = 'SA.1' or customer_phone = '96677'`);
  assert.equal(all.length, 1); assert.deepEqual([all[0].customer_phone, all[0].username], ['96677', 'huda']); assert.ok(Math.abs(+new Date(all[0].waiting_since) - +ago(3)) < 3000);
  const n = async (id: string) => (await m.db.q('select 1 from hq.messages where conversation_id = $1', [id])).length; assert.equal(await n(all[0].id), 3);
  assert.equal((await m.db.q('select 1 from hq.response_turns where conversation_id = $1', [all[0].id])).length, 1);
  await deliver('whatsapp', inbox({ messages: [{ id: 'u4', from: '96677', from_user_id: 'SA.1', timestamp: at(1), type: 'system', system: { body: 'changed number', wa_id: '96688', user_id: 'SA.2', previous_user_id: 'SA.1', type: 'user_changed_number' } }] }));
  await deliver('whatsapp', inbox({ messages: [text('u5', 0.9, { from_user_id: 'SA.2' })] }));
  assert.equal(await n(all[0].id), 5);
  await act('whatsapp.send', { conversationId: all[0].id, text: 'hi' }); assert.equal(fake.sent[fake.sent.length - 1].to, '96688');
  await deliver('whatsapp', inbox({ contacts: [{ user_id: 'SA.9', profile: { username: 'noor' } }], messages: [text('u6', 0.5, { from_user_id: 'SA.9' })] }));
  await act('whatsapp.send', { conversationId: 'SA.9', text: 'hi' });
  const s = fake.sent[fake.sent.length - 1]; assert.deepEqual([s.recipient, s.to], ['SA.9', undefined]);
});

test('WhatsApp templates: only sendable ones are offered, values are required, and they reopen a closed window', async () => {
  const tpl = (name: string, o: object) => ({ name, language: 'ar', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'مرحباً {{1}}، طلبك {{2}}', example: { body_text: [['سارة', '10']] } }], ...o });
  fake.templates = [tpl('order', {}), tpl('draft', { status: 'PENDING' }), tpl('photo', { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'x' }] }), tpl('otp', { category: 'AUTHENTICATION' }),
    tpl('link', { components: [{ type: 'BODY', text: 'x' }, { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Open', url: 'https://x.co/{{1}}' }] }] }),
    tpl('named', { parameter_format: 'NAMED', components: [{ type: 'HEADER', format: 'TEXT', text: 'Order {{number}}' }, { type: 'BODY', text: 'Hi {{name}}' }] })];
  const l = await act('whatsapp.templates', {}) as { templates: { name: string; fields: { key: string; example: string | null }[] }[]; hidden: number };
  assert.deepEqual([l.templates.map((t) => t.name), l.hidden], [['order', 'named'], 3]); assert.deepEqual(l.templates[0].fields.map((f) => f.example), ['سارة', '10']);
  await aged('9665', 30);
  await assert.rejects(act('whatsapp.send', { conversationId: '9665', text: 'x' }), /24 hours/);
  await assert.rejects(act('whatsapp.sendTemplate', { conversationId: '9665', name: 'order', language: 'ar', values: { 'body.1': 'سارة' } }), /every field/);
  await act('whatsapp.sendTemplate', { conversationId: '9665', name: 'order', language: 'ar', values: { 'body.1': 'سارة', 'body.2': '1201' } });
  assert.deepEqual(fake.sent[fake.sent.length - 1], { messaging_product: 'whatsapp', recipient_type: 'individual', to: '9665', type: 'template', template: { name: 'order', language: { code: 'ar' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'سارة' }, { type: 'text', text: '1201' }] }] } });
  assert.equal((await row<{ body: string }>(`select body from hq.messages where conversation_id = '9665' and type = 'template'`)).body, 'مرحباً سارة، طلبك 1201');
  await act('whatsapp.sendTemplate', { conversationId: '9665', name: 'named', language: 'ar', values: { 'header.number': '7', 'body.name': 'Sara' } });
  assert.deepEqual((fake.sent[fake.sent.length - 1].template as { components: unknown }).components, [{ type: 'header', parameters: [{ type: 'text', parameter_name: 'number', text: '7' }] }, { type: 'body', parameters: [{ type: 'text', parameter_name: 'name', text: 'Sara' }] }]);
  await aged('9665', -30);
});

test('WhatsApp files are copied before Meta deletes them, within a size limit', async () => {
  const bytes = Buffer.from([0, 255, 1, 2, 3, 10, 13]);
  fake.media.set('m1', { bytes, mime: 'image/jpeg' }); fake.media.set('m2', { bytes, mime: 'video/mp4', size: 90e6 });
  const f = (id: string, type: string, x: object) => ({ id, from: '9665', timestamp: at(0.01), type, [type]: x });
  await deliver('whatsapp', wa([f('p1', 'image', { id: 'm1', mime_type: 'image/jpeg', caption: 'الصورة' }), f('p2', 'video', { id: 'm2', mime_type: 'video/mp4' }), f('p3', 'document', { id: 'm3', mime_type: 'application/pdf', filename: 'فاتورة.pdf' })]));
  assert.equal(await m.whatsapp.saveMedia('live'), 1);
  const saved = await row<{ bytes: Uint8Array; size: number }>(`select bytes, size from hq.media where message_id = 'p1'`); assert.deepEqual([Buffer.from(saved.bytes).equals(bytes), saved.size], [true, 7]);
  const v = (await m.views.conversationView(owner, '9665'))!.messages as { id: string; body: string; media: { state: string; filename: string } | null }[];
  assert.deepEqual(['p1', 'p2', 'p3'].map((id) => { const x = v.find((y) => y.id === id)!; return [x.body, x.media!.state]; }), [['الصورة', 'saved'], ['[video]', 'too_large'], ['فاتورة.pdf', 'pending']]);
  await m.db.q(`update hq.media set created_at = now() - interval '8 days', next_attempt_at = now() where message_id = 'p3'`); await m.whatsapp.saveMedia('live');
  assert.equal((await row<{ state: string }>(`select state from hq.media where message_id = 'p3'`)).state, 'expired');
});

test('WhatsApp history from a moved number fills the threads without waiting customers, tasks or response times', async () => {
  const turns = async () => (await m.db.q('select 1 from hq.response_turns')).length, before = await turns();
  await deliver('whatsapp', inbox({ history: [{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads: [{ id: '96699', context: { wa_id: '96699', user_id: 'SA.5' }, messages: [
    { id: 'h1', from: '96699', from_user_id: 'SA.5', timestamp: at(24 * 60), type: 'text', text: { body: 'شكوى قديمة' }, history_context: { status: 'READ' } },
    { id: 'h2', from: '96650111', timestamp: at(24 * 59), type: 'text', text: { body: 'تم الحل' }, history_context: { status: 'READ' } }] }] }] }));
  const c = await row<{ status: string; waiting_since: null; preview: string }>(`select status, waiting_since, preview from hq.conversations where id = '96699'`); assert.deepEqual(c, { status: 'closed', waiting_since: null, preview: 'تم الحل' });
  assert.deepEqual(await m.db.q(`select direction, historic from hq.messages where conversation_id = '96699' order by at`), [{ direction: 'in', historic: true }, { direction: 'out', historic: true }]);
  assert.equal(await turns(), before);
  assert.ok((await m.metrics.coverage('live')).whatsapp! > ago(24 * 10), 'timed records still begin at the connection');
  await deliver('whatsapp', inbox({ messages: [{ id: 'h3', from: '96699', timestamp: at(0.1), type: 'text', text: { body: 'مرحبا' } }] }));
  assert.equal((await row<{ status: string }>(`select status from hq.conversations where id = '96699'`)).status, 'open');
});

test('WhatsApp: connecting switches message delivery on; the inbox can be searched, filtered and paged', async () => {
  assert.equal(fake.subscribed, false); await act('integration.test', { provider: 'whatsapp' }); assert.equal(fake.subscribed, true);
  assert.equal((await m.store.getIntegration('live', 'whatsapp')).account.webhooks, 'subscribed');
  const list = async (p: Record<string, string>) => (await m.views.DEPT_VIEWS.whatsapp.get(owner, new URLSearchParams(p))) as unknown as { conversations: { id: string }[]; more: boolean };
  assert.deepEqual((await list({ q: 'قديمة' })).conversations.map((c) => c.id), ['96699']); assert.deepEqual((await list({ q: '96 699' })).conversations.map((c) => c.id), ['96699']); assert.deepEqual((await list({ q: 'NOOR' })).conversations.map((c) => c.id), ['SA.9']);
  assert.ok((await list({ filter: 'mine' })).conversations.some((c) => c.id === '9665')); assert.equal((await list({ filter: 'mine', q: 'قديمة' })).conversations.length, 0);
  const one = await list({ limit: '1' }); assert.deepEqual([one.conversations.length, one.more], [1, true]);
  const v = (await m.views.conversationView(owner, '9665', 3))!; assert.deepEqual([v.messages.length, v.more], [3, true]);
});

/* ---- keeping the number in the WhatsApp Business phone app (Meta calls this coexistence) ---- */
const wabaEvent = (field: string, value: object, id = '43') => ({ object: 'whatsapp_business_account', entry: [{ id, changes: [{ field, value }] }] });

test('WhatsApp through a partner: deliveries are accepted by the secret address, and by nothing weaker', async () => {
  const none = new Headers(), signed = (k: string) => new Headers({ 'x-hub-signature-256': `sha256=${m.crypto.hmac256(k, '{}')}` });
  assert.equal(m.webhooks.verifyWhatsapp('{}', signed('partner-app'), { appSecret: 'ours' }, null).ok, false, 'no secret address: only our own app signature counts');
  assert.equal(m.webhooks.verifyWhatsapp('{}', none, { appSecret: 'ours' }, '').ok, false);
  assert.equal(m.webhooks.verifyWhatsapp('{}', none, {}, '').ok, false, 'an empty key never matches a missing one');
  const { key } = await act('whatsapp.partner', { on: true }) as { key: string };
  assert.ok(key.length >= 40);
  const c = m.store.credentials(await m.store.getIntegration('live', 'whatsapp'));
  assert.equal(m.webhooks.verifyWhatsapp('{}', signed('partner-app'), c, key).ok, true);
  assert.equal(m.webhooks.verifyWhatsapp('{}', signed('partner-app'), c, key.slice(1)).ok, false);
  assert.ok(!JSON.stringify(await m.views.settingsView(owner, 'https://hq.example')).includes(key), 'the key is shown once and not again');
  assert.notEqual((await act('whatsapp.partner', { on: true }) as { key: string }).key, key, 'a new address replaces the old one');
});

test('WhatsApp through a partner: we never change where Meta delivers, and say so when it is not to us', async () => {
  process.env.HQ_PUBLIC_URL = 'https://hq.example';
  const state = async () => (await m.store.getIntegration('live', 'whatsapp')).account;
  fake.subscribed = false;
  fake.number = { is_on_biz_app: true, platform_type: 'CLOUD_API', webhook_configuration: { application: 'https://partner.example/hook' } };
  await act('integration.test', { provider: 'whatsapp' });
  assert.equal(fake.subscribed, false, 'the partner owns the subscription');
  assert.deepEqual([(await state()).webhooks, (await state()).phoneApp], ['elsewhere', 'yes']);
  fake.number.webhook_configuration = { application: 'https://partner.example/hook', whatsapp_business_account: 'https://hq.example/api/webhooks/whatsapp/an-old-key' };
  await act('integration.test', { provider: 'whatsapp' });
  assert.equal((await state()).webhooks, 'elsewhere', 'an address with an old key is refused here, so nothing arrives');
  const { key } = await act('whatsapp.partner', { on: true }) as { key: string };
  fake.number.webhook_configuration = { whatsapp_business_account: `https://hq.example/api/webhooks/whatsapp/${key}` };
  await act('integration.test', { provider: 'whatsapp' });
  assert.equal((await state()).webhooks, 'subscribed');
  assert.ok(!JSON.stringify(await state()).includes(key), 'the secret address is not copied into plain storage');
});

test('WhatsApp: when Meta disconnects the number an urgent task opens with the reason, and closes on reconnection', async () => {
  const task = () => row<{ status: string; description: string; priority: string }>(`select status, description, priority from hq.tasks where rule = 'integration-down' and entity_id = 'whatsapp' order by created_at desc limit 1`);
  await deliver('whatsapp', wabaEvent('account_update', { event: 'PARTNER_REMOVED', waba_info: { waba_id: 'someone-else' }, disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' } }, 'partner'));
  assert.equal((await m.store.getIntegration('live', 'whatsapp')).status, 'connected', 'another business of the same partner');
  await deliver('whatsapp', wabaEvent('account_update', { event: 'PARTNER_REMOVED', waba_info: { waba_id: '43' }, disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' } }, 'partner'));
  await m.rules.checkSystems('live');
  assert.match((await task()).description, /phone app was not opened/i); assert.equal((await task()).priority, 'urgent');
  await deliver('whatsapp', wabaEvent('account_update', { event: 'ACCOUNT_RECONNECTED' }));
  await m.rules.checkSystems('live');
  assert.equal((await task()).status, 'completed');
  fake.number.platform_type = 'NOT_APPLICABLE';
  await assert.rejects(m.whatsapp.testWhatsapp('live'), /not connected to the WhatsApp Cloud API/);
  assert.equal((await m.store.getIntegration('live', 'whatsapp')).status, 'error');
  fake.number.platform_type = 'CLOUD_API'; await m.whatsapp.testWhatsapp('live');
});

test('WhatsApp: contacts and chats of the phone app are asked for once, and names from it fill the threads', async () => {
  assert.deepEqual(fake.synced, []);
  await act('whatsapp.import', {});
  assert.deepEqual(fake.synced, ['smb_app_state_sync', 'history']);
  await assert.rejects(act('whatsapp.import', {}), /only once/);
  assert.equal(fake.synced.length, 2);
  const contact = (action: string, x: object) => inbox({ state_sync: [{ type: 'contact', action, contact: x, metadata: { timestamp: at(0) } }] });
  await deliver('whatsapp', contact('add', { full_name: 'Huda Salem', first_name: 'Huda', phone_number: '966777' }));
  assert.equal(await row(`select 1 from hq.conversations where id = '966777'`), undefined, 'a contact is not a conversation');
  const old = { id: 'phone-p1', from: '966777', timestamp: at(3), type: 'media_placeholder', history_context: { status: 'READ' } };
  await deliver('whatsapp', inbox({ history: [{ metadata: { phase: 0, chunk_order: 1, progress: 40 }, threads: [{ id: '966777', context: { wa_id: '966777' }, messages: [old, { id: 'phone-p2', from: '96650111', timestamp: at(2), type: 'media_placeholder', history_context: { status: 'READ' } }] }] }] }));
  assert.equal((await row<{ customer_name: string }>(`select customer_name from hq.conversations where id = '966777'`)).customer_name, 'Huda Salem');
  assert.equal((await m.store.getIntegration('live', 'whatsapp')).account.importProgress, '40');
  await deliver('whatsapp', inbox({ history: [{ errors: [{ code: 2593109, title: 'History sync is turned off by the business from the WhatsApp Business App' }] }] }));
  assert.equal((await m.store.getIntegration('live', 'whatsapp')).account.importProgress, 'declined');
});

test('WhatsApp: pictures from old chats complete the old messages and are not counted as new replies', async () => {
  const e = inbox({ message_echoes: [{ id: 'phone-p2', from: '96650111', to: '966777', timestamp: at(2), type: 'image', image: { id: 'phone-pic2', mime_type: 'image/jpeg', caption: 'المقاس' } }] });
  (e.entry[0].changes[0] as Record<string, unknown>).field = 'history';
  const turns = async () => (await m.db.q('select 1 from hq.response_turns where answered_at is not null')).length, before = await turns();
  await deliver('whatsapp', e);
  assert.deepEqual(await row(`select type, body, historic, sent_by from hq.messages where id = 'phone-p2'`), { type: 'image', body: 'المقاس', historic: true, sent_by: null });
  assert.ok(await row(`select 1 from hq.media where message_id = 'phone-p2'`)); assert.equal(await turns(), before);
});

test('WhatsApp: a chat from before the connection does not open the 24-hour reply window', async () => {
  assert.equal((await m.views.conversationView(owner, '966777', 10))!.windowOpen, false);
  await assert.rejects(m.whatsapp.sendReply('live', '966777', 'هلا', 'Owner'), /approved template/);
  await deliver('whatsapp', inbox({ messages: [{ id: 'phone-p3', from: '966777', timestamp: at(0.05), type: 'text', text: { body: 'متوفر؟' } }] }));
  assert.equal((await m.views.conversationView(owner, '966777', 10))!.windowOpen, true);
  await m.whatsapp.sendReply('live', '966777', 'نعم', 'Owner');
});

test('WhatsApp: first response time counts the start of a conversation, average response time counts every reply', async () => {
  const from = new Date(m.time.dayStart(ago(24 * 6)).getTime() + 9 * 3600_000), said = (id: string, t: Date) => ({ id, from: '966555', timestamp: String(Math.floor(t.getTime() / 1000)), type: 'text', text: { body: 'سؤال' } });
  const start = new Date(from.getTime() + 60_000), min = (n: number) => new Date(start.getTime() + n * 60_000), to = min(200);
  const reply = (id: string, t: Date) => m.whatsapp.recordOutbound('live', { id, to: { phone: '966555', userId: null }, type: 'text', body: 'رد', by: 'Owner', at: t } as never);
  const before = await m.metrics.metrics('live', from, to); assert.equal(before.whatsapp.firstSeconds, null);
  await deliver('whatsapp', inbox({ messages: [said('fr1', min(0))] })); await reply('fr2', min(10));
  await deliver('whatsapp', inbox({ messages: [said('fr3', min(60))] })); await reply('fr4', min(62));
  const x = (await m.metrics.metrics('live', from, to)).whatsapp;
  assert.deepEqual([x.firstSeconds, x.avgSeconds, x.turns], [600, 360, 2]);
  const v = await m.views.DEPT_VIEWS.whatsapp.get(owner, new URLSearchParams());
  const day = v.trend.daily.find((d) => d.key === m.time.dayKey(from))!; assert.deepEqual([day.incoming, day.conversations], [2, 1], 'two messages, one customer');
  await m.db.q(`delete from hq.messages where conversation_id = '966555'`); await m.db.q(`delete from hq.response_turns where conversation_id = '966555'`); await m.db.q(`delete from hq.conversations where id = '966555'`);
});

test('finished reports wait for the platforms, then say what is missing', async () => {
  const end = m.time.dayStart(new Date(Date.now() + 86_400_000)), n = async () => (await m.db.q(`select 1 from hq.reports where kind = 'daily' and period_end = $1::timestamptz and data->>'partial' = 'false'`, [end.toISOString()])).length;
  await m.report.dueReports('live', new Date(+end + 3600_000)); assert.equal(await n(), 0, 'nothing has been read since midnight');
  await m.report.dueReports('live', new Date(+end + 7 * 3600_000)); assert.equal(await n(), 1);
  const { data } = await row<{ data: { notes: string[] } }>(`select data from hq.reports where period_end = $1::timestamptz and data->>'partial' = 'false' and kind = 'daily'`, end.toISOString());
  assert.ok(data.notes.some((x) => /^Salla was last synchronised before/.test(x)));
  const old = await m.report.buildReport('live', 'monthly', m.time.lastComplete('monthly', new Date(Date.now() - 400 * 86_400_000)), false);
  assert.deepEqual(old.sections[0].lines.map((l) => l.value), Array(5).fill('No data')); assert.ok(old.notes!.some((x) => /not covered/.test(x)));
});

test('AI: written by Claude when it answers, plain records when it does not, and the reason is kept', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'; const health = async () => (await m.views.settingsView(owner, 'http://x')).aiHealth!;
  try {
    assert.match((await act('ai.test', {}) as { message: string }).message, /answered/);
    const id = await m.report.saveReport('live', 'daily'); assert.equal((await row<{ narrative: string }>('select narrative from hq.reports where id = $1::uuid', id)).narrative, 'Written by the stand-in.');
    assert.ok(!JSON.stringify(fake.claude.asked).includes('Sara'), 'customer names stay out of the report prompt');
    const a = await m.assistant.ask(owner, 'Which orders are late?'); assert.deepEqual([a.source, a.used], ['ai', ['get_delayed_orders']]); assert.match(a.text, /byStage/);
    assert.equal((await m.assistant.ask({ ...owner, role: 'social' }, 'Which orders are late?')).text.includes('not allowed for this role'), true);
    assert.deepEqual(await act('whatsapp.suggest', { conversationId: '9665' }), { text: 'Written by the stand-in.', source: 'ai' });
    fake.claude.mode = 'bad key';
    await assert.rejects(act('ai.test', {}), /401: invalid x-api-key/); assert.equal((await health()).ok, false);
    assert.equal((await m.assistant.ask(owner, 'Which orders are late?')).source, 'data');
    fake.claude.mode = 'refusal';
    assert.equal((await act('whatsapp.suggest', { conversationId: '9665' }) as { source: string }).source, 'template');
  } finally { delete process.env.ANTHROPIC_API_KEY; fake.claude.mode = 'ok'; }
});

test('passwords: changing one signs out other devices, and guessing is limited in the database', async () => {
  const u = await row<{ id: string }>(`select id from hq.users where email = 'boss@example.com'`), me = { ...owner, userId: u.id, email: 'boss@example.com', tokenHash: 'mine' };
  for (const t of ['mine', 'other']) await m.db.q(`insert into hq.sessions (workspace, token_hash, user_id, expires_at) values ('live', $1, $2::uuid, now() + interval '1 day')`, [t, u.id]);
  await assert.rejects(act('account.password', { current: 'wrong', next: 'another-long-one' }, me), /not correct/);
  await act('account.password', { current: 'a-long-password', next: 'another-long-one' }, me);
  assert.deepEqual(await m.db.q('select token_hash from hq.sessions where user_id = $1::uuid', [u.id]), [{ token_hash: 'mine' }]);
  await m.auth.login('boss@example.com', 'another-long-one'); await assert.rejects(m.auth.login('boss@example.com', 'a-long-password'), /not correct/);
  await act('user.add', { name: 'Noura', email: 'n@example.com', role: 'support', password: 'first-password' });
  const n = await row<{ id: string }>(`select id from hq.users where email = 'n@example.com'`);
  await act('user.password', { id: n.id, password: 'second-password' }); await m.auth.login('n@example.com', 'second-password');
  await assert.rejects(act('user.password', { id: u.id, password: 'second-password' }, me), /under Account/);
  const keys = m.auth.attemptKeys('1.2.3.4', 'boss@example.com');
  for (let i = 0; i < 8; i++) { await m.auth.assertAttempts(keys); await m.auth.noteAttempt(keys); }
  await assert.rejects(m.auth.assertAttempts(keys), /Too many attempts/); await m.auth.assertAttempts(m.auth.attemptKeys('5.6.7.8', 'boss@example.com'));
});

test('an event that was given up on can be tried again by hand', async () => {
  const e = await row<{ id: string }>(`select id from hq.webhook_events where status = 'dead' limit 1`);
  await assert.rejects(act('webhook.retry', { id: e.id }), /failed again/);
  await m.db.q('update hq.webhook_events set payload = $2::text::jsonb where id = $1::uuid', [e.id, JSON.stringify({ sealed: m.crypto.seal({ event: 'order.deleted', merchant: 777, data: { id: 1 } }) })]);
  await act('webhook.retry', { id: e.id }); assert.equal((await row<{ status: string }>('select status from hq.webhook_events where id = $1::uuid', e.id)).status, 'processed');
});

test('demo data stays in the demo workspace and simulations use the real pipeline', async () => {
  const live = async () => (await m.db.q<{ n: number }>(`select (select count(*) from hq.orders where workspace='live')::int + (select count(*) from hq.messages where workspace='live')::int + (select count(*) from hq.tasks where workspace='live')::int as n`))[0].n;
  const before = await live();
  await m.demo.seedDemo('demo');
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
  // People only chat with someone who is really free and standing next to them.
  const free = (...who: string[]) => new Map(who.map((id) => [id, W.spotFor(id, 'available', [])]));
  assert.deepEqual(W.chatsBetween(free('social')), []); assert.deepEqual(W.chatsBetween(free('social', 'ceo')), []);
  assert.deepEqual(W.chatsBetween(free('social', 'marketing')), [['social', 'marketing']]);
  for (const [a, b] of W.chatsBetween(free(...ids))) { const p = W.spotFor(a, 'available', []), n = W.spotFor(b, 'available', []); assert.ok(Math.hypot(p.x - n.x, p.y - n.y) < 130, `${a} and ${b} stand together`); }
  const seats = ids.map((id) => W.spotFor(id, 'in_meeting', ids)); assert.equal(new Set(seats.map((s) => `${s.x},${s.y}`)).size, ids.length, 'nobody shares a chair');
});

/* ---- digital orders: reviewed, carried out, completed. Nothing is packed or shipped. ---- */
type OrderRow = { stage: string; notes: string | null; paid: number | null; started_at: Date | null; completed_at: Date | null; status_since: Date };
const orderRow = (id: string) => row<OrderRow>(`select stage, notes, paid::float8 as paid, started_at, completed_at, status_since from hq.orders where workspace = 'live' and id = $1`, id);
const near = (a: Date | null, b: Date, why?: string) => assert.ok(a && Math.abs(new Date(a).getTime() - b.getTime()) < 5000, `${why ?? 'time'}: ${a && new Date(a).toISOString()} is not ${b.toISOString()}`);
const taskFor = (rule: string, id: string) => row<{ id: string; status: string; assignee: string; evidence: string | null; for_user: string | null; title: string; due_at: Date | null; priority: string }>(`select * from hq.tasks where workspace = 'live' and rule = $1 and entity_id = $2 order by created_at desc limit 1`, rule, id);
const moveTo = async (id: number, slug: string, created: number, more: object = {}) => {
  const o = { ...order(id, slug, created), ...more }; fake.orders.set(String(id), o);
  await deliver('salla', { event: 'order.status.updated', merchant: 777, created_at: new Date().toString(), data: { order: o } });
  await m.rules.checkOrders('live');
};
const paidBy = (amount: number) => ({ payment_actions: { refund_action: { paid_amount: { amount, currency: 'SAR' }, refund_amount: { amount: 0, currency: 'SAR' } }, remaining_action: { paid_amount: { amount, currency: 'SAR' } } } });
const person = async (name: string, role: string) => { await act('user.add', { name, email: `${name.toLowerCase()}@example.com`, role, password: 'a-long-password' }); return (await row<{ id: string }>('select id from hq.users where name = $1', name)).id; };

test('digital orders: "completed" is the end, and no stage is about shipping', () => {
  const stage = (s: string) => m.salla.stageFor(s);
  assert.deepEqual([stage('under_review'), stage('in_progress'), stage('completed')], ['new', 'in_progress', 'completed']);
  assert.deepEqual(m.types.STAGES, ['awaiting_payment', 'new', 'in_progress', 'completed', 'cancelled', 'refunded']);
  for (const s of ['shipped', 'delivering', 'delivered']) assert.equal(stage(s), 'completed', `${s} comes after completed in Salla`);
  assert.equal(m.salla.stageFor('completed', { completed: 'ready' }), 'completed', 'an old setting that names a removed stage is ignored');
});

test('Salla: customer notes and the money really paid are read, and unknown stays unknown', async () => {
  await m.salla.syncSalla('live');
  fake.orders.set('400', { ...order(400, 'under_review', 2, 300), ...paidBy(300), notes: 'Blue version please' });
  fake.orders.set('401', order(401, 'under_review', 2, 200));
  const at = [ago(3), new Date()] as const, before = (await m.metrics.metrics('live', ...at)).orders;
  await m.salla.syncSalla('live');
  assert.deepEqual([(await orderRow('400')).notes, (await orderRow('400')).paid, (await orderRow('401')).paid], ['Blue version please', 300, null]);
  const o = (await m.metrics.metrics('live', ...at)).orders;
  assert.deepEqual([o.sales - before.sales, o.collected - before.collected, o.unconfirmed - before.unconfirmed], [500, 300, 1]);
  const v = await m.views.orderView(owner, '400'); assert.equal(v!.order.payment, 'paid');
  assert.equal((await m.views.orderView(owner, '401'))!.order.payment, 'unknown');
});

test('Salla: start and completion dates of an order we first saw later come from its history, or stay empty', async () => {
  fake.orders.set('410', order(410, 'completed', 50)); fake.orders.set('411', order(411, 'completed', 50));
  fake.histories.set('410', [{ status: 'تم التنفيذ', at: ago(10) }, { status: 'قيد التنفيذ', at: ago(30) }, { status: 'بإنتظار المراجعة', at: ago(50) }]);
  await m.salla.syncSalla('live');
  const a = await orderRow('410'), b = await orderRow('411');
  near(a.started_at, ago(30), 'started'); near(a.completed_at, ago(10), 'completed'); near(a.status_since, ago(10), 'since');
  assert.deepEqual([b.started_at, b.completed_at], [null, null]);
  assert.equal(Math.round((await m.views.orderView(owner, '410'))!.order.durationSeconds! / 3600), 20);
  assert.equal((await m.views.orderView(owner, '411'))!.order.durationSeconds, null);
});

test('a new order opens a review task, starting it opens the work, completing it records and closes everything', async () => {
  await moveTo(420, 'under_review', 0.1);
  const review = await taskFor('order-review', '420');
  assert.deepEqual([review.status, review.title], ['assigned', 'Review order 1420']);
  await moveTo(420, 'in_progress', 0.1);
  assert.equal((await taskFor('order-review', '420')).status, 'completed');
  const work = await taskFor('order-work', '420'); assert.equal(work.status, 'assigned'); assert.match(work.title, /1420/);
  near((await orderRow('420')).started_at, new Date(), 'started');
  await moveTo(420, 'completed', 0.1);
  const done = await taskFor('order-work', '420'); assert.equal(done.status, 'completed'); assert.match(done.evidence!, /completed/i);
  near((await orderRow('420')).completed_at, new Date(), 'completed');
  await moveTo(420, 'in_progress', 0.1);
  assert.equal((await orderRow('420')).completed_at, null, 'reopened in Salla'); assert.notEqual((await taskFor('order-work', '420')).status, 'completed');
  await moveTo(420, 'canceled', 0.1);
  assert.match((await taskFor('order-work', '420')).evidence!, /cancel/i);
});

test('the team tracks an order: who, how far, until when, notes; Salla is not touched', async () => {
  const lama = await person('Lama', 'ecommerce'), writes = fake.salla.writes.length;
  await moveTo(430, 'in_progress', 1);
  const due = new Date(Date.now() + 10 * 3600_000);
  await act('order.work', { orderId: '430', assignee: lama, progress: 40, dueAt: due.toISOString() });
  await act('order.note', { orderId: '430', note: 'Waiting for the logo file' });
  const v = (await m.views.orderView(owner, '430'))!;
  assert.deepEqual([v.order.assignee, v.order.progress, v.notes.map((n) => [n.author, n.body])], ['Lama', 40, [['Owner', 'Waiting for the logo file']]]);
  const t = await taskFor('order-work', '430'); assert.deepEqual([t.status, t.for_user], ['in_progress', lama]); near(t.due_at, due);
  const s = await m.views.DEPT_VIEWS.salla.get(owner, new URLSearchParams());
  assert.ok(s.open.find((o) => o.id === '430')!.dueSoon); assert.deepEqual(s.team.find((p) => p.name === 'Lama')!.open, 1);
  await act('order.work', { orderId: '430', progress: 60 });
  assert.equal((await m.views.orderView(owner, '430'))!.order.assignee, 'Lama', 'what is not sent does not change');
  assert.equal(fake.salla.writes.length, writes);
  await assert.rejects(act('order.work', { orderId: 'nope', progress: 1 }), /not in the synchronised/);
  const support = await person('Reem', 'support'); await assert.rejects(act('order.work', { orderId: '430', assignee: support }), /can't work on orders/);
  assert.equal(m.permissions.can('support', 'orders.write'), false);
  assert.ok(await row(`select 1 from hq.audit_log where action = 'order.work' and target = '430'`));
});

test('internal notes and agent results stay with the roles that may see them', async () => {
  const as = (role: string) => ({ ...owner, role }) as never;
  for (const role of ['finance', 'operations']) { const v = (await m.views.orderView(as(role), '430'))!; assert.deepEqual(v.notes, [], role); assert.equal(v.pii, false); }
  for (const role of ['ecommerce', 'support']) assert.equal((await m.views.orderView(as(role), '430'))!.notes.length, 1, role);
  for (const role of ['owner', 'social', 'finance', 'it']) assert.ok((await m.views.stateView(as(role))).employees.every((e) => !('lastRunSummary' in e)), role);
});

test('an order past its expected date alerts the person responsible; moving the date withdraws the alert', async () => {
  const id = (await row<{ id: string }>(`select id from hq.users where name = 'Lama'`)).id;
  await act('order.work', { orderId: '430', dueAt: ago(3).toISOString() });
  const t = await taskFor('order-delay', '430'); assert.deepEqual([t.status, t.for_user], ['assigned', id]); assert.match(t.title, /1430/);
  const told = async (userId: string) => (await m.notifications.notificationsView({ ...owner, userId, role: 'ecommerce' })).items.some((x) => x.taskId === t.id && x.kind === 'late');
  assert.ok(await told(id)); assert.ok(!(await told('00000000-0000-4000-8000-000000000009')), 'not a colleague who is not responsible');
  const says = async () => (await row<{ description: string }>(`select description from hq.tasks where id = '${t.id}'`)).description;
  assert.match(await says(), /Responsible: Lama\. Value/);
  await act('order.work', { orderId: '430', assignee: null }); assert.match(await says(), /Nobody is assigned to it yet\. Value/);
  await act('order.work', { orderId: '430', assignee: id }); assert.match(await says(), /Responsible: Lama\. Value/, 'the task names the person of today');
  await act('order.work', { orderId: '430', dueAt: new Date(Date.now() + 48 * 3600_000).toISOString() });
  const after = await taskFor('order-delay', '430'); assert.equal(after.status, 'completed'); assert.match(after.evidence!, /no longer past/);
});

test('a status change counts only when Salla shows it', async () => {
  fake.stuck = true;
  const t = await act('order.requestStatus', { orderId: '430', slug: 'completed', reason: 'Delivered by email' }) as { id: string };
  await assert.rejects(act('approval.decide', { id: t.id, decision: 'approved' }), /still shows/);
  assert.equal((await orderRow('430')).stage, 'in_progress'); assert.equal((await m.tasks.getTask('live', t.id)).status, 'needs_approval');
  fake.stuck = false;
  await act('approval.decide', { id: t.id, decision: 'approved' });
  assert.equal((await orderRow('430')).stage, 'completed');
});

test('the owner can start or complete an order in one step; others ask; cancelling always asks', async () => {
  await moveTo(440, 'under_review', 1);
  await assert.rejects(act('order.requestStatus', { orderId: '440', slug: 'in_progress', reason: 'x', now: true }, { ...owner, role: 'manager' }), /approval/);
  await assert.rejects(act('order.requestStatus', { orderId: '440', slug: 'canceled', reason: 'x', now: true }), /approval/);
  assert.equal((await orderRow('440')).stage, 'new');
  const t = await act('order.requestStatus', { orderId: '440', slug: 'in_progress', reason: 'Reviewed', now: true }) as { status: string };
  assert.equal(t.status, 'completed'); assert.equal((await orderRow('440')).stage, 'in_progress');
  await assert.rejects(act('order.requestStatus', { orderId: '440', slug: 'shipped', reason: 'x' }), /./);
});

test('an office only receives the figures its role may see', async () => {
  const get = async (role: string, d: 'salla' | 'whatsapp') => (await m.views.DEPT_VIEWS[d].get({ ...owner, role } as never, new URLSearchParams())).compare.monthly.cur;
  const e = await get('ecommerce', 'salla'); assert.equal(typeof e.orders!.sales, 'number'); assert.deepEqual([e.finance, e.whatsapp], [null, null]);
  const w = await get('support', 'whatsapp'); assert.equal(typeof w.whatsapp!.incoming, 'number'); assert.equal(w.finance, null);
  assert.equal(typeof (await get('owner', 'salla')).finance!.expenses, 'number');
});

test('a refund after the month was reported corrects that report, and says so', async () => {
  const at = new Date(Date.now() - 40 * 86_400_000), p = m.time.periodFor('monthly', at), end = m.time.monthStart(at, 1);
  await m.salla.upsertOrder('live', m.salla.parseOrder({ ...order(450, 'completed', 40 * 24, 900), ...paidBy(900) })!, undefined, at, at);
  const id = await m.report.saveReport('live', 'monthly', { complete: true, at: new Date(end.getTime() + 1000) });
  const read = async () => (await row<{ data: { sections: { id: string; lines: { label: string; raw: number }[] }[]; notes: string[]; backlog: unknown } }>('select data from hq.reports where id = $1::uuid', id)).data;
  const refunds = (d: Awaited<ReturnType<typeof read>>) => d.sections.find((s) => s.id === 'finance')!.lines.find((l) => l.label === 'Refunds')!.raw;
  await m.report.correctReports('live'); // whatever the tests above refunded
  const before = await read(); assert.equal(await m.report.correctReports('live'), 0, 'nothing changed yet');
  assert.ok(new Date(p.from) < at);
  await m.salla.upsertOrder('live', m.salla.parseOrder(order(450, 'restored', 40 * 24, 900))!);
  assert.equal(await m.report.correctReports('live'), 1);
  const after = await read(); assert.equal(refunds(after) - refunds(before), 900); assert.deepEqual(after.backlog, before.backlog);
  assert.ok(after.notes.some((n) => /cancelled or refunded afterwards/.test(n))); assert.equal(await m.report.correctReports('live'), 0, 'once');
  await m.db.q(`delete from hq.orders where id = '450'`); await m.db.q('delete from hq.reports where id = $1::uuid', [id]);
});

/* ---- the WhatsApp office: every figure is counted from stored messages ---- */
const from2 = (id: string, h: number, who: string, text = 'hello') => ({ id, from: who, timestamp: at(h), type: 'text', text: { body: text } });
const wview = async (q: Record<string, string> = {}, s: object = owner) => m.views.DEPT_VIEWS.whatsapp.get(s as never, new URLSearchParams(q));

test('WhatsApp: unread counts what our team has not opened, and opening is not answering', async () => {
  const who = '966555000001', before = (await wview()).now;
  await deliver('whatsapp', inbox({ contacts: [{ wa_id: who, profile: { name: 'Unread' } }], messages: [from2('unread-1', 0.02, who), from2('unread-2', 0.01, who)] }));
  const mine = async () => (await wview({ q: 'Unread' })).conversations.find((c) => c.id === who)!;
  assert.equal((await mine()).unread, 2);
  const now = (await wview()).now; assert.deepEqual([now.total - before.total, now.unread - before.unread, now.unanswered - before.unanswered, now.new_today - before.new_today], [1, 1, 1, 1]);
  assert.ok((await wview({ filter: 'unread' })).conversations.some((c) => c.id === who));
  await act('whatsapp.read', { conversationId: who });
  assert.equal((await mine()).unread, 0); assert.ok((await mine()).waiting_since, 'the customer still waits');
  await deliver('whatsapp', inbox({ messages: [from2('unread-3', 0, who)] })); assert.equal((await mine()).unread, 1);
  await act('whatsapp.send', { conversationId: who, text: 'Hi' });
  assert.equal((await mine()).unread, 0, 'answering is reading'); assert.equal((await mine()).waiting_since, null);
  assert.equal((await wview()).now.answered - before.answered, 1);
  await assert.rejects(act('whatsapp.read', { conversationId: 'nope' }), /no longer exists/);
});

test('WhatsApp: a new conversation is a first contact, and activity is given by day, week and month', async () => {
  await m.db.q(`update hq.messages set at = now() - interval '1 second' where at > now() - interval '1 second'`); // a test above stamps one slightly ahead
  const v = await wview(), t = v.trend;
  assert.equal(t.daily.at(-1)!.started, v.now.new_today); assert.equal(t.daily.length, 14);
  const [n] = await m.db.q<{ i: number; o: number }>(`select count(*) filter (where direction = 'in')::int as i, count(*) filter (where direction = 'out')::int as o from hq.messages where workspace = 'live' and at >= $1::timestamptz`, [m.time.dayStart(new Date()).toISOString()]);
  assert.deepEqual([t.daily.at(-1)!.incoming, t.daily.at(-1)!.outgoing], [n.i, n.o]);
  for (const k of ['weekly', 'monthly'] as const) assert.ok(t[k].length >= 1 && t[k].at(-1)!.incoming >= n.i, k);
  assert.equal(v.compare.daily.cur.whatsapp!.incoming, n.i);
});

test('WhatsApp: the conversation shows who the customer is, from our own records', async () => {
  const c = await m.views.conversationView(owner, '9665'); assert.ok(c);
  assert.deepEqual(Object.keys(c!.customer).sort(), ['firstSeen', 'incoming', 'name', 'orders', 'outgoing', 'phone', 'spent', 'username']);
  assert.equal(c!.customer.name, 'Sara'); assert.ok(c!.customer.incoming > 0);
  assert.equal((await m.views.conversationView({ ...owner, role: 'social' } as never, '9665'))!.customer.spent, null, 'order figures need the right to see orders');
});

/* ---- characters: what they show is what the records say ---- */
test('the WhatsApp desk shows what is really happening in the inbox', () => {
  const a = m.employees.inboxActivity, now = Date.now(), base = { lastIn: null, lastOut: null, unanswered: 0, overdue: 0, escalated: 0, now }, ago = (min: number) => now - min * 60_000;
  assert.equal(a(base), null);
  const kind = (o: object) => a({ ...base, ...o })?.kind;
  assert.deepEqual([kind({ lastOut: ago(1), unanswered: 2 }), kind({ lastIn: ago(1), unanswered: 1 }), kind({ lastIn: ago(9), unanswered: 1 }), kind({ lastIn: ago(60), unanswered: 1, overdue: 1 }), kind({ escalated: 1 }), kind({ lastIn: ago(1) })],
    ['replying', 'incoming', 'waiting', 'unresolved', 'unresolved', undefined]);
  assert.match(a({ ...base, lastIn: ago(60), unanswered: 3, overdue: 1 })!.text, /1 .*past/);
  const idle = a({ ...base, answered: 2, lastOut: ago(30) })!; assert.equal(idle.kind, 'answered', 'every customer has our reply'); assert.match(idle.text, /2 customers/);
  assert.equal(a({ ...base, answered: 2, unanswered: 1, lastIn: ago(20) })!.kind, 'waiting', 'someone who waits for us comes first');
  for (const x of [idle, a({ ...base, unanswered: 3, lastIn: ago(20) })!]) assert.ok(x.label.length <= 16, 'short enough to stand above a character');
});

test('the Salla desk shows the orders that are really open', () => {
  const a = m.employees.orderActivity, z = { review: 0, progress: 0, late: 0, completedAt: null as number | null, now: Date.now() };
  assert.equal(a(z), null);
  assert.deepEqual([a({ ...z, review: 2 })!.kind, a({ ...z, review: 2, progress: 1 })!.kind, a({ ...z, progress: 1 })!.kind, a({ ...z, late: 1, progress: 1 })!.kind, a({ ...z, completedAt: Date.now() - 60_000 })!.kind], ['reviewing', 'reviewing', 'executing', 'late', 'completed']);
});

test('employees carry their real activity, and nothing when the platform is not connected', async () => {
  const find = async (id: string) => (await m.employees.listEmployees('live')).find((e) => e.id === id)!;
  assert.equal((await find('support')).activity!.kind, 'replying', 'an answer was just sent');
  assert.equal((await find('support')).state, 'working');
  assert.ok((await find('salla')).activity);
  const seen = await m.views.stateView({ ...owner, role: 'social' }), all = await m.views.stateView(owner), at = (v: typeof seen, id: string) => v.employees.find((e) => e.id === id)!;
  assert.ok(at(all, 'support').activity); assert.equal(at(seen, 'support').activity, null, 'a role without WhatsApp does not learn its numbers');
  assert.doesNotMatch(at(seen, 'support').stateReason, /customer|\d/);
  await m.db.q(`update hq.integrations set status = 'configured' where workspace = 'live' and provider = 'whatsapp'`);
  assert.equal((await find('support')).activity, null);
  await m.db.q(`update hq.integrations set status = 'connected' where workspace = 'live' and provider = 'whatsapp'`);
});

test('a person linked to a desk works there on the orders they were given', async () => {
  const id = (await row<{ id: string }>(`select id from hq.users where name = 'Lama'`)).id;
  await act('employee.link', { id: 'orders', userId: id });
  await moveTo(460, 'in_progress', 1); await act('order.work', { orderId: '460', assignee: id });
  assert.equal((await taskFor('order-work', '460')).assignee, 'orders');
  const lama = (await m.employees.listEmployees('live')).find((e) => e.id === 'orders')!;
  assert.deepEqual([lama.name, lama.state, lama.room], ['Lama', 'offline', 'salla'], 'not signed in: the desk is empty, whatever was assigned');
  await m.db.q(`insert into hq.sessions (token_hash, user_id, workspace, expires_at, last_seen_at) values ('lama', $1::uuid, 'live', now() + interval '1 hour', now())`, [id]);
  assert.equal((await m.employees.listEmployees('live')).find((e) => e.id === 'orders')!.state, 'working');
});

/* ---- moving from a test account to the real one. These erase what the tests above collected, so they come last. ---- */
const count = async (t: string, where = 'true') => (await m.db.q<{ n: number }>(`select count(*)::int as n from hq.${t} where workspace = 'live' and ${where}`))[0].n;
const integ = (p: 'salla' | 'whatsapp' | 'tiktok') => m.store.getIntegration('live', p);
const previous = async (p: string) => (await m.views.settingsView(owner, 'http://x')).integrations.find((i) => i.provider === p)!.previous;
const asked = async (p: string) => { const v = await previous(p); return v && { from: v.from, to: v.to }; };
const settle = async (p: string, keep: boolean) => act('integration.previous', { provider: p, keep, to: (await previous(p))?.id ?? 'none' });

test('Salla: another store that installs the same app cannot replace the connected one', async () => {
  const before = (await integ('salla')).tokens_enc;
  await deliver('salla', { event: 'app.store.authorize', merchant: 31337, data: { access_token: 'theirs', refresh_token: 'theirs', expires: 1 } });
  const now = await integ('salla');
  assert.equal(now.tokens_enc, before); assert.equal(now.account.merchant, '777');
});

test('Salla: after disconnecting, events no longer change the records', async () => {
  await act('integration.disconnect', { provider: 'salla' });
  const n = await count('orders');
  await deliver('salla', { event: 'order.created', merchant: 777, created_at: sallaTime(new Date()).date, data: order(9001, 'under_review', 0.1) });
  assert.equal(await count('orders'), n);
});

test('Salla: orders of a test store are never mixed with the real store; the owner decides what happens to them', async () => {
  const old = await count('orders'), reads = fake.windows.length; assert.ok(old > 50);
  fake.salla.store = { id: 888, name: 'Real store' }; fake.salla.storeInfo = false; // the scope for store details was not granted
  await assert.rejects(m.salla.exchangeCode('live', 'code', 'http://x/cb'), /Test store/);
  await assert.rejects(m.salla.syncSalla('live'), /Test store/);
  await deliver('salla', { event: 'order.created', merchant: 888, data: order(9002, 'under_review', 0.1) });
  assert.equal(await count('orders'), old); assert.equal(fake.windows.length, reads, 'nothing was read');
  assert.deepEqual(await asked('salla'), { from: 'Test store', to: 'Real store' });

  await assert.rejects(settle('whatsapp', false), /nothing to decide/i);
  // While the choice is open: no change reaches the new store, a third store cannot step in, and the answer counts only for the store that was shown.
  const writes = fake.salla.writes.length, tokens = (await integ('salla')).tokens_enc;
  await assert.rejects(m.salla.updateOrderStatus('live', '7', 'canceled'), /Test store/);
  await deliver('salla', { event: 'order.updated', merchant: 777, created_at: 'x', data: { id: 7 } });
  await deliver('salla', { event: 'app.store.authorize', merchant: 31337, data: { access_token: 'theirs', refresh_token: 'theirs', expires: 1 } });
  await deliver('salla', { event: 'app.uninstalled', merchant: 777, data: {} });
  assert.deepEqual([fake.salla.writes.length, (await integ('salla')).tokens_enc === tokens, await count('orders')], [writes, true, old]);
  await assert.rejects(act('integration.previous', { provider: 'salla', keep: false, to: '31337' }), /changed/);
  assert.equal(await count('orders'), old);
  // The store cannot be reached right after the choice: it is identified again before anything is read.
  await settle('salla', false);
  assert.equal((await integ('salla')).status, 'connected', 'checked straight away');
  assert.deepEqual([await count('orders'), await count('products'), await count('tasks', `source = 'salla'`), await asked('salla')], [0, 0, 0, null]);
  assert.ok(await count('conversations') > 0, 'only this platform is erased');
  fake.orders.clear(); fake.orders.set('5000', order(5000, 'under_review', 1));
  assert.equal((await m.salla.syncSalla('live')).orders, 1);
  assert.deepEqual([(await integ('salla')).status, (await integ('salla')).account.merchant], ['connected', '888']);
});

test('Salla: going back to the same store asks nothing', async () => {
  await act('integration.disconnect', { provider: 'salla' });
  await m.salla.exchangeCode('live', 'code', 'http://x/cb');
  assert.equal(await asked('salla'), null); assert.equal(await count('orders'), 1);
});

test('WhatsApp: chats of a test number are kept apart from a new number, and its first messages are not lost', async () => {
  await m.whatsapp.testWhatsapp('live');
  const old = await count('conversations'), sent = fake.sent.length, [any] = await m.db.q<{ id: string }>(`select id from hq.conversations where workspace = 'live' limit 1`);
  await m.store.saveCredentials('live', 'whatsapp', { phoneNumberId: '99' });
  const hi = { object: 'whatsapp_business_account', entry: [{ id: '43', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '99', display_phone_number: '+966 55' }, contacts: [{ wa_id: '966511', profile: { name: 'Real' } }], messages: [{ id: 'wamid.real', from: '966511', type: 'text', timestamp: String(Math.floor(Date.now() / 1000)), text: { body: 'hello' } }] } }] }] };
  assert.equal(await deliver('whatsapp', hi), false, 'waits, stored');
  await assert.rejects(m.whatsapp.testWhatsapp('live'), /still holds/);
  await assert.rejects(m.whatsapp.sendReply('live', any.id, 'x', 'Owner'), /still holds|24 hours/);
  assert.deepEqual([await count('conversations'), fake.sent.length], [old, sent]);
  assert.ok(await asked('whatsapp'));

  await settle('whatsapp', false);
  assert.equal((await integ('whatsapp')).status, 'connected', 'checked straight away');
  await m.db.q(`update hq.webhook_events set received_at = now() - interval '1 minute' where status = 'failed'`);
  await m.db.q('delete from hq.leases'); await m.tick.tick('live');
  assert.deepEqual((await m.db.q(`select id from hq.conversations where workspace = 'live'`)), [{ id: '966511' }]);
  assert.deepEqual([await count('messages'), await count('response_turns'), await count('media'), await count('contacts')], [1, 1, 0, 0]);
});

test('TikTok: videos of another account are kept apart, and can be kept together on purpose', async () => {
  const old = await count('social_videos'); assert.ok(old > 0);
  fake.tiktokUser = 'real';
  await assert.rejects(m.tiktok.syncTiktok('live'), /youth/);
  assert.deepEqual(await asked('tiktok'), { from: 'youth', to: 'real' });
  await settle('tiktok', true);
  await m.tiktok.syncTiktok('live');
  assert.equal(await count('social_videos'), old); assert.equal(await asked('tiktok'), null);
});

test('Salla: connecting another store over a connected one never touches the old records with the new access', async () => {
  const [a] = await m.db.q<{ id: string }>(`select id from hq.orders where workspace = 'live'`);
  fake.salla.store = { id: 999, name: 'Third store' }; fake.orders.clear(); // the new store does not know the old order
  await assert.rejects(m.salla.exchangeCode('live', 'code', 'http://x/cb'), /Real store/);
  await deliver('salla', { event: 'order.updated', merchant: 888, created_at: 'y', data: { id: Number(a.id) } });
  await assert.rejects(m.salla.refreshOrder('live', a.id), /Real store/);
  assert.equal(await count('orders'), 1);
  // Decided, but the check that follows fails: the next run must still find out which store this is.
  const access = fake.salla.access; fake.salla.access = 'down'; fake.salla.refresh = 'down';
  await settle('salla', true); assert.equal((await integ('salla')).account.merchant, undefined);
  fake.salla.access = access;
  await m.salla.syncSalla('live'); assert.equal((await integ('salla')).account.merchant, '999');
});

test('Salla: a synchronisation that is running when the store changes stores nothing of the new one', async () => {
  fake.orders.clear(); for (let i = 7000; i < 7040; i++) fake.orders.set(String(i), order(i, 'under_review', 1));
  const n = await count('orders'); fake.onOrders = async () => { fake.onOrders = null; await m.store.saveTokens('live', 'salla', { access: fake.salla.access }, undefined, {}); };
  await assert.rejects(m.salla.syncSalla('live'), /changed/);
  assert.equal(await count('orders'), n);
});

test('WhatsApp: what was noted about the previous number does not carry over', async () => {
  await m.store.patchAccount('live', 'whatsapp', { importAsked: 'yes' });
  await m.store.saveCredentials('live', 'whatsapp', { phoneNumberId: '100' });
  await assert.rejects(m.whatsapp.testWhatsapp('live'), /still holds/);
  await settle('whatsapp', true);
  assert.equal((await integ('whatsapp')).account.importAsked, undefined);
});

test('TikTok: the account is known even when the profile permission was not granted', async () => {
  fake.tiktokScopes = 'video.list'; fake.tiktokUser = 'other';
  const old = await count('social_videos'); await m.db.q(`update hq.social_videos set synced_at = '2020-01-01'`);
  await m.tiktok.exchangeCode('live', 'c', 'http://x');
  await assert.rejects(m.tiktok.syncTiktok('live'), /real/);
  assert.equal(await count('social_videos', `synced_at < '2021-01-01'`), old, 'nothing was read');
  await settle('tiktok', false); assert.equal(await count('social_videos', `synced_at < '2021-01-01'`), 0);
  assert.equal((await integ('tiktok')).status, 'connected');
});

test('Salla: access that is not identified yet cannot be replaced by another store', async () => {
  const theirs = (merchant: number) => ({ event: 'app.store.authorize', merchant, data: { access_token: 'theirs', refresh_token: 'theirs', expires: 1209600 } });
  await act('integration.disconnect', { provider: 'salla' }); await m.db.q(`delete from hq.settings where key = 'holder:salla'`); // a first connection
  const good = { access: 'mine', refresh: 'mine', expiresAt: Date.now() + 10 * 86_400_000 };
  await m.store.saveTokens('live', 'salla', good, undefined, {});
  // Salla does not answer: who we are connected to is unknown, so the event waits instead of winning.
  const base = process.env.SALLA_API_BASE; process.env.SALLA_API_BASE = 'http://127.0.0.1:1';
  assert.equal(await deliver('salla', theirs(41337)), false);
  assert.equal(m.store.readTokens(await integ('salla'))!.access, 'mine');
  // It answers again: our store is identified, and the other one is refused.
  process.env.SALLA_API_BASE = base; fake.salla.access = 'mine'; fake.salla.refresh = 'mine'; fake.salla.store = { id: 999, name: 'Third store' };
  await deliver('salla', theirs(41338));
  assert.deepEqual([m.store.readTokens(await integ('salla'))!.access, (await integ('salla')).account.merchant], ['mine', '999']);
  // Access that Salla itself no longer accepts does not lock the owner out of connecting again.
  await m.store.saveTokens('live', 'salla', { access: 'revoked', refresh: 'used up', expiresAt: good.expiresAt }, undefined, {}); fake.salla.access = 'theirs';
  await deliver('salla', { ...theirs(999), again: true });
  assert.deepEqual([m.store.readTokens(await integ('salla'))!.access, (await integ('salla')).account.merchant], ['theirs', '999']);
});

test('Database: a server on the internet is always reached encrypted, and has to prove who it is', async () => {
  const { encryption } = await import('../src/hq/db/client');
  const far = 'postgresql://postgres.ref:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres', pem = '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----';
  for (const url of [far, 'postgres://u:p@203.0.113.7/db', 'postgres://u:p@[2001:db8::1]:5432/db', 'postgres://u:p@a.example.com,b.example.com/db', 'postgres://u:p@db.example.com/db?application_name=hq'])
    assert.deepEqual(encryption(url, {}), { ssl: 'verify-full' }, url);
  // A provider with its own certificate authority. Some forms keep line breaks as \n.
  for (const v of [pem, pem.replaceAll('\n', '\\n')]) assert.deepEqual(encryption(far, { DATABASE_CA_CERT: v }), { ssl: { ca: pem, rejectUnauthorized: true } });
  assert.throws(() => encryption(far, { DATABASE_CA_CERT: '/path/to/file.crt' }), /DATABASE_CA_CERT/);
  const { errorResponse } = await import('../src/hq/core/auth'), { explainConnection } = await import('../src/hq/db/client');
  const said = async (e: unknown) => { const r = errorResponse(explainConnection(e)); return [r.status, ((await r.json()) as { error: string }).error] as const; };
  for (const code of ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'ERR_TLS_CERT_ALTNAME_INVALID']) { const [s, m2] = await said(Object.assign(new Error('x'), { code })); assert.equal(s, 503); assert.match(m2, /DATABASE_CA_CERT/); }
  const other = new Error('connection refused'); assert.equal(explainConnection(other), other);
  // The address or the server's own settings say what they want.
  for (const url of [`${far}?sslmode=require`, 'postgres://u:p@10.0.0.5/db?sslmode=disable']) assert.deepEqual(encryption(url, {}), {}, url);
  assert.deepEqual(encryption(far, { PGSSLMODE: 'require' }), {}); assert.deepEqual(encryption(far, { PGSSL: 'require' }), {});
  // This computer or a private container network.
  for (const url of ['postgres://postgres@127.0.0.1:5544/hq', 'postgres://postgres@localhost/hq', 'postgres://postgres@[::1]/hq', 'postgres://postgres@db:5432/hq']) assert.deepEqual(encryption(url, {}), {}, url);
});

test('WhatsApp: disconnecting forgets the token, and nothing is received, sent or asked until the owner connects again', async () => {
  const values = { phoneNumberId: '42', businessAccountId: '43', accessToken: 'wa-token', appSecret: 'app-secret', verifyToken: 'v' };
  await m.store.setDeliveryKey('live', false); await m.db.q(`delete from hq.settings where key = 'holder:whatsapp'`); fake.number = {};
  await act('integration.save', { provider: 'whatsapp', values }); await act('integration.test', { provider: 'whatsapp' });
  const text = (id: string) => wa([{ id, from: '9665', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'hello' } }]);
  await deliver('whatsapp', text('off-1')); assert.equal(await count('messages', `id = 'off-1'`), 1);
  const c = (await m.db.one<{ conversation_id: string }>(`select conversation_id from hq.messages where id = 'off-1'`))!.conversation_id;

  await act('integration.disconnect', { provider: 'whatsapp' });
  assert.equal(m.store.credentials(await integ('whatsapp')).accessToken, undefined, 'the token is gone');
  const sent = fake.sent.length;
  await deliver('whatsapp', text('off-2')); assert.equal(await count('messages', `id = 'off-2'`), 0, 'nothing is received');
  await assert.rejects(m.whatsapp.sendReply('live', c, 'hi', 'Owner'), /disconnected/); assert.equal(fake.sent.length, sent);

  // A token set on the server can't be deleted from here, so it is not used either.
  process.env.WHATSAPP_ACCESS_TOKEN = 'wa-token';
  await assert.rejects(m.whatsapp.sendReply('live', c, 'hi', 'Owner'), /disconnected/); await deliver('whatsapp', text('off-3')); assert.equal(await count('messages', `id = 'off-3'`), 0);
  delete process.env.WHATSAPP_ACCESS_TOKEN;

  // A new token alone changes nothing, and neither does an attempt to connect that fails.
  await act('integration.save', { provider: 'whatsapp', values });
  await deliver('whatsapp', text('off-4')); assert.equal(await count('messages', `id = 'off-4'`), 0);
  fake.number = { platform_type: 'ON_PREMISE' }; await assert.rejects(act('integration.test', { provider: 'whatsapp' }));
  await deliver('whatsapp', text('off-5')); assert.equal(await count('messages', `id = 'off-5'`), 0);
  fake.number = {}; await act('integration.test', { provider: 'whatsapp' });
  await deliver('whatsapp', text('off-6')); assert.equal(await count('messages', `id = 'off-6'`), 1);
  await m.whatsapp.sendReply('live', c, 'hi', 'Owner'); assert.equal(fake.sent.length, sent + 1);
});
