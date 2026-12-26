import { one, q } from '../db/client';
import { runAllRules } from '../agents/rules';
import { sallaDate, upsertOrder, upsertProduct, SALLA_STATUSES } from '../integrations/salla';
import { upsertSnapshot, upsertVideo } from '../integrations/tiktok';
import { processEvent, receive } from '../integrations/webhooks';
import { recordInbound, recordOutbound } from '../integrations/whatsapp';
import { dueReports } from '../reports/report';
import { ensureWorkspace } from './employees';
import { publish } from './events';
import { DAY, dayKey } from './time';
import { modeOf, type Workspace } from '../workspace';

/** Sample records for a company's demo workspace only. They go through the same storage code as real ones. */
function demoOnly(ws: Workspace) { if (modeOf(ws) !== 'demo') throw new Error('Sample records only belong in a demo workspace.'); }
const PRODUCTS = ['Logo design', 'Instagram template pack', 'Store banner set', 'Brand guidelines', 'Product page copy', 'Motion logo', 'CV design', 'Presentation template', 'Story highlight covers', 'Video subtitles', 'Business profile design', 'Social media calendar'];
const NAMES = ['سارة', 'محمد', 'نورة', 'عبدالله', 'ريم', 'فهد', 'لمى', 'خالد', 'Huda', 'Yousef', 'العنود', 'تركي', 'Dana', 'سلطان'];
const ASK = ['السلام عليكم، متى يكون التصميم جاهز؟', 'هل القالب يفتح على كانفا؟', 'كم مدة تنفيذ الشعار؟', 'Hi, can I get the logo as SVG too?', 'أبغى أغير الألوان لو سمحت', 'هل في خصم لو طلبت أكثر من تصميم؟', 'Can I pay with Apple Pay?', 'وصلني الملف بس ما يفتح عندي'];
const REPLY = ['أهلاً فيك، طلبك قيد التنفيذ ويوصلك على الإيميل خلال يومين', 'نعم، يفتح على كانفا وفوتوشوب', 'التنفيذ من يومين إلى أربعة أيام عمل', 'Yes, we will add it to your files', 'تم، أبشر'];
const VIDEOS = ['Five logos in one night', 'How the safety pin became our logo', 'Studio tour, night edition', 'A brand from sketch to screen', 'Riyadh in purple', 'Answering your comments', 'What 199 SAR gets you', 'Behind the design', 'Three ways to use one template', 'Friday critique'];

function prng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
async function pool<T>(items: T[], fn: (t: T, i: number) => Promise<unknown>, size = 5) {
  let i = 0; await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) { const n = i++; await fn(items[n], n); } }));
}

export async function resetDemo(ws: Workspace) {
  demoOnly(ws);
  for (const t of ['orders', 'products', 'conversations', 'messages', 'response_turns', 'social_videos', 'social_snapshots', 'expenses', 'tasks', 'agent_runs', 'reports', 'meetings', 'webhook_events', 'site_checks', 'settings', 'integrations'])
    await q(`delete from hq.${t} where workspace = $1`, [ws]);
}
export const demoReady = async (ws: Workspace) => !!(await one('select 1 from hq.orders where workspace = $1 limit 1', [ws]));

export async function seedDemo(ws: Workspace) {
  await resetDemo(ws);
  await ensureWorkspace(ws);
  const r = prng(20261225), pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)], now = Date.now();
  await pool(PRODUCTS, (name, i) => upsertProduct(ws, { id: `demo-p${i}`, name, sku: `YS-${100 + i}`, price: 39 + ((i * 47) % 260), currency: 'SAR', quantity: i === 9 ? 3 : null, unlimited: i !== 9, status: 'sale', sold: 20 + i * 13, image: null, url: null }));
  const orders = [] as Parameters<typeof upsertOrder>[1][]; const since: Date[] = [];
  let ref = 48210;
  for (let d = 45; d >= 0; d--) {
    const n = 4 + Math.floor(r() * 5 + (45 - d) / 14);
    for (let k = 0; k < n; k++) {
      const at = now - d * DAY - r() * DAY * 0.9; if (at > now) continue;
      const age = (now - at) / DAY, x = r();
      const slug = x < 0.05 ? 'canceled' : x < 0.09 ? 'restored' : age > 4 ? 'completed' : age > 1.4 ? pick(['completed', 'completed', 'completed', 'in_progress']) : pick(['under_review', 'under_review', 'in_progress', 'in_progress', 'completed', 'payment_pending']);
      const items = Array.from({ length: 1 + Math.floor(r() * 2.4) }, () => { const p = Math.floor(r() ** 1.6 * PRODUCTS.length), quantity = 1 + Math.floor(r() * 1.6); return { id: `demo-p${p}`, name: PRODUCTS[p], quantity, total: quantity * (39 + ((p * 47) % 260)) }; });
      const c = Math.floor(r() * 40);
      orders.push({ id: `demo-o${ref}`, reference: String(ref++), slug, statusName: SALLA_STATUSES[slug].name, total: items.reduce((a, i) => a + i.total, 0), currency: 'SAR', createdAt: new Date(at), customerName: NAMES[c % NAMES.length], customerPhone: `9665000000${String(c).padStart(2, '0')}`, city: pick(['Riyadh', 'Jeddah', 'Dammam', 'Abha', 'Madinah']), items, paymentMethod: pick(['mada', 'apple_pay', 'tabby', 'credit_card']), paid: slug === 'payment_pending' ? 0 : items.reduce((a, i) => a + i.total, 0), notes: r() < 0.25 ? pick(['أبغى الألوان هادية', 'Please keep it minimal', 'الشعار باللغتين لو سمحتوا']) : null });
      since.push(new Date(at + Math.min(0.5, age * 0.6) * DAY * r()));
    }
  }
  await pool(orders, (o, i) => upsertOrder(ws, o, {}, since[i]));
  await q(`update hq.orders set started_at = created_at + (completed_at - created_at) * 0.3 where workspace = $1 and stage = 'completed'`, [ws]);
  const work = orders.filter((o) => ['in_progress', 'completed'].includes(o.slug));
  await pool(work, (o, i) => q(`insert into hq.order_work (workspace, order_id, assignee, progress, due_at, updated_by) values ($1,$2,$3,$4::int,$5::timestamptz,'Demo')`, [ws, o.id, ['Noura (demo)', 'Fahad (demo)', 'Reem (demo)'][i % 3], o.slug === 'completed' ? 100 : 20 + (i % 4) * 20, o.slug === 'completed' ? null : new Date(now + (i % 5 - 1) * 14 * 3600_000).toISOString()]));
  await pool(Array.from({ length: 40 }, (_, i) => i), async (c) => {
    const rr = prng(900 + c), id = `9665000000${String(c).padStart(2, '0')}`; let n = 0;
    for (let turn = 1 + Math.floor(rr() * 4); turn > 0; turn--) {
      const last = turn === 1, t0 = last && c < 9 ? now - [6, 22, 48, 95, 190, 420, 1500, 11, 34][c] * 60_000 : last && c < 34 ? now - (0.4 + (c - 9) * 1.5 + rr()) * 3_600_000 : now - (turn * 5 + rr() * 5) * DAY * (c % 3 === 0 ? 0.35 : 1);
      const body = last && c === 3 ? 'عندي شكوى، الملف وصل خربان وأبغى حل' : last && c === 5 ? 'أبغى استرجاع المبلغ لو سمحتوا' : ASK[Math.floor(rr() * ASK.length)];
      await recordInbound(ws, { id: `demo-m${c}-${n++}`, from: { phone: id, name: NAMES[c % NAMES.length] }, type: 'text', body, at: new Date(t0) });
      if (rr() < 0.3) await recordInbound(ws, { id: `demo-m${c}-${n++}`, from: { phone: id, name: NAMES[c % NAMES.length] }, type: 'text', body: '؟', at: new Date(t0 + 60_000) });
      if (!(last && c < 9)) await recordOutbound(ws, { id: `demo-m${c}-${n++}`, to: { phone: id }, type: 'text', body: REPLY[Math.floor(rr() * REPLY.length)], at: new Date(t0 + (2 + rr() ** 3 * (last ? 20 : 160)) * 60_000), by: ['Noura (demo)', 'Fahad (demo)'][c % 2] });
    }
    if (c > 18) await q(`update hq.conversations set status = 'closed', closed_at = now() where workspace = $1 and id = $2`, [ws, id]);
    await q(`update hq.conversations set assigned_to = $3 where workspace = $1 and id = $2`, [ws, id, ['Noura (demo)', 'Fahad (demo)'][c % 2]]);
  });
  let total = 0;
  for (let i = 0; i < 24; i++) {
    const views = i === 2 ? 96400 : Math.round(3500 + r() ** 2 * 26000), likes = Math.round(views * (0.05 + r() * 0.07)); total += views;
    await upsertVideo(ws, { id: `demo-v${i}`, title: VIDEOS[i % VIDEOS.length], url: null, cover: null, createdAt: new Date(now - (i * 2.6 + 0.4) * DAY), views, likes, comments: Math.round(likes * 0.06), shares: Math.round(likes * 0.09) });
  }
  let v = total, f = 18420;
  for (let d = 0; d <= 45; d++) { await upsertSnapshot(ws, dayKey(new Date(now - d * DAY)), { followers: f, likes: null, videos: 24, views: v }); v -= Math.round(2200 + r() * 5200); f -= Math.round(18 + r() * 60); }
  for (const [category, amount, day] of [['salaries', 14800, 2], ['marketing', 3900, 4], ['payment_fees', 1100, 6], ['software', 640, 9], ['salaries', 14800, 33], ['marketing', 5200, 36], ['payment_fees', 1300, 38]] as const)
    await q(`insert into hq.expenses (workspace, category, amount, note, spent_on, created_by) values ($1,$2,$3::numeric,'Demo entry',$4::date,'Demo')`, [ws, category, amount, dayKey(new Date(now - day * DAY))]);
  for (const [p, name] of [['salla', 'Demo store'], ['whatsapp', 'Demo number'], ['tiktok', '@demo']])
    await q(`update hq.integrations set status = 'connected', connected_at = now(), last_sync_at = now(), last_event_at = now(), scopes = 'user.info.basic,user.info.stats,video.list', account = $3::text::jsonb where workspace = $1 and provider = $2`, [ws, p, JSON.stringify({ name })]);
  await runAllRules(ws);
  await dueReports(ws);
  await publish(ws, 'orders', 'products', 'whatsapp', 'social', 'tasks', 'integrations', 'employees', 'meetings', 'finance');
}

export const SIMULATIONS = ['order', 'advance', 'message', 'outage', 'recover'] as const;
/** Pushes a sample event through the real webhook pipeline (store, process, publish, agent checks). */
export async function simulate(ws: Workspace, kind: (typeof SIMULATIONS)[number]): Promise<string> {
  demoOnly(ws);
  const n = Date.now(), fmt = (d: Date) => ({ date: new Date(d.getTime() + 3 * 3600_000).toISOString().replace('T', ' ').replace('Z', '000'), timezone: 'Asia/Riyadh' });
  const push = async (p: 'salla' | 'whatsapp', body: Record<string, unknown>) => { const id = await receive(ws, p, JSON.stringify(body), body); if (id) await processEvent(id); };
  let msg = '';
  if (kind === 'order') {
    const i = n % PRODUCTS.length, date = fmt(new Date());
    if (!sallaDate(date)) throw new Error('bad demo date');
    await push('salla', { event: 'order.created', merchant: 0, created_at: String(n), data: { id: `demo-o${n}`, reference_id: String(60000 + (n % 40000)), date, status: { name: 'Under review', slug: 'under_review' }, amounts: { total: { amount: 214, currency: 'SAR' } }, customer: { first_name: NAMES[n % NAMES.length], mobile: 500000001, mobile_code: '+966', city: 'Riyadh' }, items: [{ product_id: `demo-p${i}`, name: PRODUCTS[i], quantity: 1, amounts: { total: { amount: 189, currency: 'SAR' } } }], payment_method: 'mada' } });
    msg = 'A demo order arrived through the Salla webhook handler.';
  } else if (kind === 'advance') {
    const o = await one<{ id: string; reference: string; total: number; created_at: string; stage: string }>(`select id, reference, total::float8 as total, created_at, stage from hq.orders where workspace = $1 and stage in ('new','in_progress') order by status_since limit 1`, [ws]);
    if (!o) return 'No open demo order is left to move.';
    const slug = o.stage === 'new' ? 'in_progress' : 'completed';
    await push('salla', { event: 'order.status.updated', merchant: 0, created_at: String(n), data: { order: { id: o.id, reference_id: o.reference, date: fmt(new Date(o.created_at)), status: { slug, name: SALLA_STATUSES[slug].name }, total: { amount: o.total, currency: 'SAR' } } } });
    msg = `Demo order ${o.reference} moved to ${SALLA_STATUSES[slug].name}.`;
  } else if (kind === 'message') {
    const c = n % 40, from = `9665000000${String(c).padStart(2, '0')}`;
    await push('whatsapp', { object: 'whatsapp_business_account', entry: [{ id: 'demo', changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'demo' }, contacts: [{ wa_id: from, profile: { name: NAMES[c % NAMES.length] } }], messages: [{ id: `demo-in-${n}`, from, timestamp: String(Math.floor(n / 1000)), type: 'text', text: { body: ASK[n % ASK.length] } }] } }] }] });
    msg = 'A demo customer message arrived through the WhatsApp webhook handler.';
  } else {
    await q(kind === 'outage' ? `update hq.integrations set status = 'error', last_error = 'Demo outage: Salla answered 503.', last_error_at = now() where workspace = $1 and provider = 'salla'` : `update hq.integrations set status = 'connected', last_error = null, last_sync_at = now() where workspace = $1`, [ws]);
    await publish(ws, 'integrations', 'employees');
    msg = kind === 'outage' ? 'The demo Salla connection is now failing.' : 'The demo connections work again.';
  }
  await runAllRules(ws);
  return msg;
}
