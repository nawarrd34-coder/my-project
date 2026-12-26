import { one, q } from '../db/client';
import { publish } from '../core/events';
import { getSettings, type OperationsSettings } from '../core/settings';
import { clearRule, createTask, setStatus } from '../core/tasks';
import { safeFetch } from '@/lib/security/safeFetch';
import type { OrderStage, Priority, Provider, Workspace } from '../types';
import { modeOf } from '../workspace';

/**
 * The agents' own work. Each function checks real rows, opens a task when a condition starts and closes it
 * when the condition ends. A run is recorded in agent_runs, which is what makes an agent show as working.
 */
async function run(ws: Workspace, employee: string, kind: string, fn: () => Promise<string>) {
  const r = await one<{ id: string }>('insert into hq.agent_runs (workspace, employee_id, kind) values ($1,$2,$3) returning id', [ws, employee, kind]);
  try {
    const summary = await fn();
    await q(`update hq.agent_runs set status = 'done', summary = $2, finished_at = now() where id = $1::uuid`, [r!.id, summary]);
  } catch (e) {
    await q(`update hq.agent_runs set status = 'failed', summary = $2, finished_at = now() where id = $1::uuid`, [r!.id, e instanceof Error ? e.message.slice(0, 300) : 'failed']);
    console.error('[hq] agent run failed', employee, kind, e instanceof Error ? e.message : e);
  }
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const hours = (h: number) => (h >= 48 ? plural(Math.floor(h / 24), 'day') : plural(Math.floor(h), 'hour'));
const connected = async (ws: Workspace, p: Provider) => (await one<{ status: string }>('select status from hq.integrations where workspace = $1 and provider = $2', [ws, p]))?.status === 'connected';

const STAGE_WORD: Record<OrderStage, string> = { awaiting_payment: 'awaiting payment', new: 'under review', in_progress: 'in progress', completed: 'completed', cancelled: 'cancelled', refunded: 'refunded' };
export const DELAY_LABEL: Partial<Record<OrderStage, string>> = { new: 'under review', in_progress: 'in progress' };
export const delayLimit = (s: OperationsSettings): Partial<Record<OrderStage, number>> => ({ new: s.delayNewHours, in_progress: s.delayInProgressHours });

export interface DelayedOrder { id: string; reference: string; stage: OrderStage; total: number; currency: string; hours: number }
export interface LateOrder extends DelayedOrder { due_at: string | null; late: number; assignee: string | null; assignee_user: string | null }
/** Late: past the completion date the team promised, or, without one, longer in a stage than the limit in the settings. */
export async function delayedOrders(ws: Workspace, s: OperationsSettings, at = new Date()): Promise<LateOrder[]> {
  return q<LateOrder>(
    `select * from (select o.id, o.reference, o.stage, o.total::float8 as total, o.currency, w.due_at, w.assignee, w.assignee_user, o.status_since,
        (extract(epoch from $4::timestamptz - o.status_since) / 3600)::float8 as hours,
        (extract(epoch from $4::timestamptz - case when o.stage = 'in_progress' then coalesce(w.due_at, o.status_since + make_interval(secs => $3::float8 * 3600)) else least(w.due_at, o.status_since + make_interval(secs => $2::float8 * 3600)) end) / 3600)::float8 as late
      from hq.orders o left join hq.order_work w on w.workspace = o.workspace and w.order_id = o.id where o.workspace = $1 and o.stage in ('new','in_progress')) x
     where late > 0 order by status_since`, [ws, s.delayNewHours, s.delayInProgressHours, at.toISOString()]);
}

/** Money that needs someone: a transfer the store must confirm, or a customer who started to pay and stopped (for a week, then it is an abandoned order). */
export async function pendingPayments(ws: Workspace, s: OperationsSettings): Promise<(DelayedOrder & { slug: string })[]> {
  return q(
    `select id, reference, stage, status_slug as slug, total::float8 as total, currency, (extract(epoch from now() - status_since) / 3600)::float8 as hours from hq.orders
     where workspace = $1 and stage = 'awaiting_payment' and status_since < now() - make_interval(hours => $2::int) and (status_slug = 'waiting_for_payment_confirmation' or created_at > now() - interval '7 days')
     order by status_slug = 'waiting_for_payment_confirmation' desc, status_since limit 200`, [ws, Math.ceil(s.delayPaymentHours)]);
}

/** The sentence in a late order's task that names its person. Kept in step when the order changes hands. */
export const responsible = (name: string | null | undefined) => (name ? `Responsible: ${name}` : 'Nobody is assigned to it yet');

export async function checkOrders(ws: Workspace) {
  if (!(await connected(ws, 'salla'))) return;
  await run(ws, 'salla', 'Order check', async () => {
    const s = await getSettings(ws), limit = delayLimit(s);
    const open = await q<{ id: string; reference: string; stage: OrderStage; total: number; currency: string; items: { name: string; quantity: number }[]; due_at: string | null; assignee: string | null; assignee_user: string | null; position: string | null }>(
      `select o.id, o.reference, o.stage, o.total::float8 as total, o.currency, o.items, w.due_at, w.assignee, w.assignee_user, e.id as position from hq.orders o left join hq.order_work w on w.workspace = o.workspace and w.order_id = o.id
         left join hq.employees e on e.workspace = o.workspace and e.user_id = w.assignee_user where o.workspace = $1 and o.stage in ('new','in_progress') order by o.created_at`, [ws]);
    let opened = 0;
    const what = (o: (typeof open)[number]) => o.items?.map((i) => `${i.name}${i.quantity > 1 ? ` × ${i.quantity}` : ''}`).join(', ') || 'Product not given';
    /** Why a task about an order is over, as the store shows it now. */
    const moved = async (id: string) => { const o = await one<{ stage: OrderStage; status_name: string }>('select stage, status_name from hq.orders where workspace = $1 and id = $2', [ws, id]); return !o ? 'The order no longer exists in Salla.' : `Salla shows the order as "${o.status_name}" (${STAGE_WORD[o.stage]}).`; };
    const key = (o: { id: string; stage: OrderStage }) => `${o.stage === 'new' ? 'order-review' : 'order-work'}:${o.id}`;
    for (const o of open.slice(0, 200)) {
      const about = `${what(o)}. Value: ${o.total.toFixed(2)} ${o.currency}.`;
      if (await createTask(ws, {
        ...(o.stage === 'new' ? { title: `Review order ${o.reference}`, description: `A new order is waiting for our team. ${about}`, rule: 'order-review', dueAt: new Date(Date.now() + s.delayNewHours * 3600_000) }
          : { title: `Carry out order ${o.reference}`, description: `Produce and deliver the digital product. ${about}`, rule: 'order-work', dueAt: o.due_at ? new Date(o.due_at) : null }),
        department: 'ecommerce', priority: 'normal', source: 'salla', dedupeKey: key(o), entity: { type: 'order', id: o.id }, actor: 'salla', assignee: o.position ?? undefined, forUser: o.assignee_user,
      })) opened++;
    }
    const keys = open.map(key);
    let closed = await clearRule(ws, 'order-review', keys, moved, 'salla') + await clearRule(ws, 'order-work', keys, moved, 'salla');

    const late = await delayedOrders(ws, s);
    for (const o of late.slice(0, 200)) {
      const over = o.hours / (limit[o.stage] ?? 1), promised = !!o.due_at && Date.parse(o.due_at) < Date.now();
      const priority: Priority = promised ? (o.late > 72 ? 'urgent' : 'high') : over > 3 ? 'urgent' : over > 1.75 ? 'high' : 'normal';
      const t = await createTask(ws, {
        title: `Follow up delayed order ${o.reference}`,
        description: `${promised ? `The expected completion date passed ${hours(o.late)} ago` : `The order has been ${DELAY_LABEL[o.stage]} for ${hours(o.hours)}. The limit for this stage is ${hours(limit[o.stage]!)}`}. ${responsible(o.assignee)}. Value: ${o.total.toFixed(2)} ${o.currency}.`,
        department: 'ecommerce', priority, source: 'salla', rule: 'order-delay', dedupeKey: `order-delay:${o.id}:${o.stage}`, entity: { type: 'order', id: o.id },
        dueAt: new Date(Date.now() + (priority === 'urgent' ? 4 : 24) * 3600_000), actor: 'salla', assignee: open.find((x) => x.id === o.id)?.position ?? undefined, forUser: o.assignee_user,
      });
      if (t) opened++;
    }
    closed += await clearRule(ws, 'order-delay', late.map((o) => `order-delay:${o.id}:${o.stage}`), async (id, k) => (open.some((o) => o.id === id && k.endsWith(`:${o.stage}`)) ? 'The order is no longer past its expected date.' : `The order moved to its next stage. ${await moved(id)}`), 'salla');
    const unpaid = await pendingPayments(ws, s), pay = (o: { id: string; slug: string }) => `order-payment:${o.id}:${o.slug}`;
    for (const o of unpaid) {
      const confirm = o.slug === 'waiting_for_payment_confirmation';
      if (await createTask(ws, {
        title: confirm ? `Confirm the payment of order ${o.reference}` : `Order ${o.reference} is still unpaid`,
        description: `${confirm ? 'The customer reports a payment that the store has not confirmed' : o.slug === 'payment_failed' ? 'The payment attempt failed' : 'The customer has not paid'}. ${hours(o.hours)} in this status. Value: ${o.total.toFixed(2)} ${o.currency}.`,
        department: 'ecommerce', priority: confirm ? 'high' : 'normal', source: 'salla', rule: 'order-payment', dedupeKey: pay(o), entity: { type: 'order', id: o.id }, dueAt: new Date(Date.now() + (confirm ? 4 : 24) * 3600_000), actor: 'salla',
      })) opened++;
    }
    const paid = await clearRule(ws, 'order-payment', unpaid.map(pay), 'The order is no longer waiting for a payment.', 'salla');
    const low = await q<{ id: string; name: string; quantity: number }>(
      `select id, name, quantity from hq.products where workspace = $1 and not unlimited and quantity is not null and quantity <= $2::int and coalesce(status,'sale') not in ('hidden','deleted') order by quantity limit 200`, [ws, s.lowStock]);
    const left = (p: { id: string; quantity: number }) => `low-stock:${p.id}:${p.quantity <= 0 ? 'out' : 'low'}`;
    for (const p of low) if (await createTask(ws, {
      title: p.quantity <= 0 ? `Sold out in Salla: ${p.name}` : `Review stock: ${p.name}`, description: `${plural(Math.max(0, p.quantity), 'copy').replace('copys', 'copies')} left to sell. This product has a limited quantity in Salla; the warning limit is ${s.lowStock}.`,
      department: 'ecommerce', priority: p.quantity <= 0 ? 'high' : 'normal', source: 'salla', rule: 'low-stock', dedupeKey: left(p), entity: { type: 'product', id: p.id }, dueAt: new Date(Date.now() + 48 * 3600_000), actor: 'salla',
    })) opened++;
    const restocked = await clearRule(ws, 'low-stock', low.map(left), 'Stock is above the limit again.', 'salla');
    return `${plural(open.filter((o) => o.stage === 'new').length, 'order')} to review, ${open.filter((o) => o.stage === 'in_progress').length} in progress, ${plural(late.length, 'delayed order')}, ${plural(unpaid.length, 'payment')} to follow up, ${plural(low.length, 'product')} nearly sold out. Opened ${opened}, closed ${closed + paid + restocked}.`;
  });
}

const COMPLAINT = /(شكوى|شكوي|أشتكي|اشتكي|سيئ|سيئة|زفت|نصب|احتيال|غش|مكسور|تالف|خربان|ما وصل|لم يصل|لم تصل|متأخر جدا|وزارة التجارة|complain|terrible|scam|fraud|broken|damaged|never arrived|not received|worst)/i;
const REFUND = /(استرجاع|استرداد|ارجاع|إرجاع|أرجع|ارجع المبلغ|رجعوا فلوسي|refund|money back|return my)/i;
export function classify(text: string): 'refund_request' | 'complaint' | null {
  return REFUND.test(text) ? 'refund_request' : COMPLAINT.test(text) ? 'complaint' : null;
}

export async function checkConversations(ws: Workspace) {
  if (!(await connected(ws, 'whatsapp'))) return;
  await run(ws, 'support', 'Inbox check', async () => {
    const s = await getSettings(ws);
    const waiting = await q<{ id: string; customer_name: string | null; waiting_since: string; minutes: number }>(
      `select id, customer_name, waiting_since, (extract(epoch from now() - waiting_since) / 60)::float8 as minutes from hq.conversations
       where workspace = $1 and status <> 'closed' and waiting_since < now() - make_interval(mins => $2::int) order by waiting_since limit 200`, [ws, s.replyMinutes]);
    const key = (c: { id: string; waiting_since: string }) => `wa-unanswered:${c.id}:${new Date(c.waiting_since).getTime()}`;
    let opened = 0;
    for (const c of waiting) {
      const priority: Priority = c.minutes > 24 * 60 ? 'urgent' : c.minutes > s.replyMinutes * 4 ? 'high' : 'normal';
      const wait = c.minutes < 60 ? plural(Math.floor(c.minutes), 'minute') : hours(c.minutes / 60);
      if (await createTask(ws, {
        title: `Reply to ${c.customer_name ?? 'a WhatsApp customer'}`, description: `Waiting ${wait} for an answer. The reply target is ${plural(s.replyMinutes, 'minute')}.`,
        department: 'support', priority, source: 'whatsapp', rule: 'wa-unanswered', dedupeKey: key(c), entity: { type: 'conversation', id: c.id }, dueAt: new Date(Date.now() + 3600_000), actor: 'support',
      })) opened++;
    }
    const closed = await clearRule(ws, 'wa-unanswered', waiting.map(key), 'The customer was answered.', 'support');

    // Complaints and refund requests, from messages that arrived since the last few checks.
    // One open case per customer and kind. A message written after that case was opened, and closed, starts a new one.
    const recent = await q<{ id: string; conversation_id: string; body: string; name: string | null; at: string }>(
      `select m.id, m.conversation_id, m.body, m.at, c.customer_name as name from hq.messages m join hq.conversations c on c.workspace = m.workspace and c.id = m.conversation_id
       where m.workspace = $1 and m.direction = 'in' and m.at > now() - interval '2 days' and c.status <> 'closed' and not m.historic order by m.at`, [ws]);
    for (const m of recent) {
      const kind = classify(m.body);
      if (!kind) continue;
      if (await one(`select 1 from hq.tasks where workspace = $1 and rule = 'wa-complaint' and entity_id = $2 and approval->>'kind' = $3 and (status <> 'completed' or created_at >= $4::timestamptz)`, [ws, m.conversation_id, kind, new Date(m.at).toISOString()])) continue;
      const t = await createTask(ws, {
        title: kind === 'refund_request' ? `Refund request from ${m.name ?? 'a customer'}` : `Complaint from ${m.name ?? 'a customer'}`,
        description: `The customer wrote: "${m.body.slice(0, 280)}"`, department: 'support', priority: 'high', source: 'whatsapp', rule: 'wa-complaint',
        dedupeKey: `wa-complaint:${m.id}`, entity: { type: 'conversation', id: m.conversation_id }, dueAt: new Date(Date.now() + 4 * 3600_000), actor: 'support',
        approval: { kind, requestedBy: 'support', question: kind === 'refund_request' ? 'Should we accept this refund request? The refund itself is made in Salla.' : 'How should we handle this complaint?' },
      });
      if (t) { opened++; await q('update hq.conversations set escalated = true where workspace = $1 and id = $2', [ws, m.conversation_id]); }
    }
    if (opened) await publish(ws, 'whatsapp');
    return `${plural(waiting.length, 'conversation')} past the reply target. Opened ${opened}, closed ${closed}.`;
  });
}

export interface VideoRow { id: string; title: string | null; url: string | null; cover: string | null; created_at: string; views: number; likes: number; comments: number; shares: number }
export const median = (v: number[]) => { if (!v.length) return 0; const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export async function checkContent(ws: Workspace) {
  if (!(await connected(ws, 'tiktok'))) return;
  await run(ws, 'social', 'Content check', async () => {
    const v = await q<VideoRow>(`select id, title, url, cover, created_at, views::float8 as views, likes::float8 as likes, comments::float8 as comments, shares::float8 as shares from hq.social_videos where workspace = $1 order by created_at desc limit 40`, [ws]);
    if (v.length < 5) return `${plural(v.length, 'video')} so far. At least 5 are needed to know what is normal for this account.`;
    const mid = median(v.map((x) => x.views));
    const hits = v.filter((x) => mid > 0 && x.views >= mid * 2.5 && Date.now() - new Date(x.created_at).getTime() < 30 * 86_400_000);
    let opened = 0;
    for (const x of hits) if (await createTask(ws, {
      title: `Build on a strong video: ${x.title?.slice(0, 60) || 'untitled'}`,
      description: `${Math.round(x.views).toLocaleString('en')} views, ${(x.views / mid).toFixed(1)} times this account's median (${Math.round(mid).toLocaleString('en')}). Plan a follow-up on the same idea while it is still being watched.`,
      department: 'creative', priority: 'normal', source: 'tiktok', rule: 'content-hit', dedupeKey: `content-hit:${x.id}`, entity: { type: 'video', id: x.id }, dueAt: new Date(Date.now() + 5 * 86_400_000), actor: 'social',
    })) opened++;
    return `${plural(v.length, 'recent video')} compared, ${hits.length} well above the median. Opened ${opened}.`;
  });
}

export async function checkSystems(ws: Workspace) {
  await run(ws, 'it', 'Systems check', async () => {
    const bad = await q<{ provider: Provider; last_error: string | null }>(`select provider, last_error from hq.integrations where workspace = $1 and status = 'error'`, [ws]);
    const names = { salla: 'Salla', whatsapp: 'WhatsApp', tiktok: 'TikTok' };
    let opened = 0;
    for (const b of bad) if (await createTask(ws, {
      title: `${names[b.provider]} connection is failing`, description: b.last_error ?? 'No details were given.', department: 'it', priority: 'urgent', source: 'system', rule: 'integration-down',
      dedupeKey: `integration-down:${b.provider}`, entity: { type: 'integration', id: b.provider }, dueAt: new Date(Date.now() + 2 * 3600_000), actor: 'it',
    })) opened++;
    let closed = await clearRule(ws, 'integration-down', bad.map((b) => `integration-down:${b.provider}`), 'The connection works again.', 'it');
    const { websiteUrl } = await getSettings(ws);
    let site = '';
    if (websiteUrl && modeOf(ws) === 'live') {
      const c = await checkSite(websiteUrl);
      await q('insert into hq.site_checks (workspace, url, ok, status, ms, error) values ($1,$2,$3::boolean,$4::int,$5::int,$6)', [ws, websiteUrl, c.ok, c.status, c.ms, c.error]);
      const last = await q<{ ok: boolean }>('select ok from hq.site_checks where workspace = $1 and url = $2 order by at desc limit 2', [ws, websiteUrl]);
      // Two failures in a row: one lost packet should not wake anyone.
      const down = last.length === 2 && last.every((x) => !x.ok);
      if (down && await createTask(ws, { title: 'The website is not reachable', description: `${websiteUrl}: ${c.error ?? `HTTP ${c.status}`}`, department: 'it', priority: 'urgent', source: 'system', rule: 'site-down', dedupeKey: 'site-down', entity: { type: 'site', id: websiteUrl }, dueAt: new Date(Date.now() + 3600_000), actor: 'it' })) opened++;
      if (c.ok) closed += await clearRule(ws, 'site-down', [], 'The website answers again.', 'it');
      site = c.ok ? ` Website answered in ${c.ms} ms.` : ' Website did not answer.';
      await publish(ws, 'it');
    }
    return `${plural(bad.length, 'failing connection')}. Opened ${opened}, closed ${closed}.${site}`;
  });
}
async function checkSite(url: string): Promise<{ ok: boolean; status: number | null; ms: number | null; error: string | null }> {
  try {
    const r = await safeFetch(url, { timeoutMs: 12_000, maxBytes: 50_000 });
    return { ok: r.status < 400, status: r.status, ms: Math.round(r.ttfbMs), error: null };
  } catch (e) { return { ok: false, status: null, ms: null, error: e instanceof Error ? e.message.slice(0, 200) : 'failed' }; }
}

export async function checkBoard(ws: Workspace) {
  await run(ws, 'operations', 'Board check', async () => {
    const late = await q<{ id: string; status: 'assigned' | 'in_progress' | 'detected' }>(
      `select id, status from hq.tasks where workspace = $1 and status in ('detected','assigned','in_progress') and due_at < now() and priority in ('low','normal') limit 100`, [ws]);
    for (const t of late) {
      await q(`update hq.tasks set priority = 'high' where id = $1::uuid`, [t.id]);
      await setStatus(ws, t.id, t.status, 'operations', { note: 'Past its due date. Priority raised to high.' });
    }
    return `${plural(late.length, 'overdue task')} raised to high priority.`;
  });
}

export async function runAllRules(ws: Workspace) {
  await checkOrders(ws); await checkConversations(ws); await checkContent(ws); await checkSystems(ws); await checkBoard(ws);
  await publish(ws, 'employees');
}
