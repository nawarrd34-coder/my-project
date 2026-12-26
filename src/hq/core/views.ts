import { one, q } from '../db/client';
import { delayedOrders, delayLimit, median, pendingPayments, type VideoRow } from '../agents/rules';
import { missingScopes } from '../integrations/tiktok';
import { WINDOW_FROM, windowOpen } from '../integrations/whatsapp';
import { CREDENTIAL_FIELDS, credentials, fromServer, hookPath, missingCredentials, type IntegrationRow } from '../integrations/store';
import { aiReady, type AiHealth } from '../reports/ai';
import { backlog, baseline, coverage, metrics, type Metrics } from '../reports/metrics';
import { change } from '../reports/report';
import type { OrderStage, PaymentState, Provider, Role, Task, Workspace } from '../types';
import { modeOf, workspaceOf } from '../workspace';
import type { Session } from './auth';
import { branding, getCompany } from './company';
import { listEmployees } from './employees';
import { can, ROLE_PERMISSIONS, visibleDepartments } from './permissions';
import { getSettings } from './settings';
import { listTasks } from './tasks';
import { DAY, dayKey, dayStart, monthStart, periodFor, weekStart } from './time';

const STALE_MIN: Record<Provider, number> = { salla: 20, whatsapp: 45, tiktok: 90 };

export interface IntegrationView {
  provider: Provider; status: IntegrationRow['status']; account: string | null; lastSync: string | null; lastEvent: string | null;
  freshness: 'live' | 'stale' | 'none'; error: string | null; errorAt: string | null;
}
export function viewIntegration(r: IntegrationRow, ws: Workspace): IntegrationView {
  const latest = [r.last_sync_at, r.last_event_at].filter(Boolean).map((x) => new Date(x!).getTime()).sort((a, b) => b - a)[0];
  const age = latest ? (Date.now() - latest) / 60_000 : Infinity;
  return {
    provider: r.provider, status: r.status, account: r.account.name || r.account.phone || r.account.merchant || null, lastSync: r.last_sync_at, lastEvent: r.last_event_at,
    freshness: !latest ? 'none' : r.status === 'connected' && (modeOf(ws) === 'demo' || age <= STALE_MIN[r.provider]) ? 'live' : 'stale', error: r.last_error, errorAt: r.last_error_at,
  };
}
export const integrationRows = (ws: Workspace) => q<IntegrationRow>('select * from hq.integrations where workspace = $1 order by provider', [ws]);

export async function stateView(s: Session) {
  const ws = s.workspace, p = periodFor('daily', new Date());
  const [employees, rows, cur, prev, tasks, bl, company, meeting] = await Promise.all([
    listEmployees(ws), integrationRows(ws), metrics(ws, p.from, p.to), baseline(ws, p.prevFrom, p.prevTo),
    can(s.role, 'tasks.read') ? listTasks(ws, visibleDepartments(s.role), 60) : [], backlog(ws), getCompany(s.companyId),
    one<{ id: string; kind: string; report_id: string | null; started_at: string; started_by: string | null }>(`select id, kind, report_id, started_at, started_by from hq.meetings where workspace = $1 and status = 'running' order by started_at desc limit 1`, [ws]),
  ]);
  const integrations = rows.map((r) => viewIntegration(r, ws));
  const has = (x: Provider) => { const i = integrations.find((r) => r.provider === x); return !!i && (i.status === 'connected' || i.freshness !== 'none'); };
  const stat = (allowed: boolean, provider: Provider, value: number | null, before: number | null) => {
    const i = integrations.find((r) => r.provider === provider);
    return !allowed ? { state: 'restricted' as const } : !has(provider) ? { state: 'disconnected' as const } : { state: i!.freshness === 'live' ? 'live' as const : 'stale' as const, value, change: change(value, before) };
  };
  const open = (tasks as Task[]).filter((t) => t.status !== 'completed');
  // A role only sees the names of tasks it may open.
  const names = employees.map((e) => {
    const hidden = e.activity && !can(s.role, e.activity.from === 'salla' ? 'orders.read' : 'whatsapp.read');
    return { ...e, ...(can(s.role, 'tasks.read') ? {} : { currentTask: null }), ...(hidden ? { activity: null, stateReason: e.stateReason === e.activity!.text ? 'At work' : e.stateReason } : {}) };
  });
  return {
    user: { name: s.name, email: s.email, role: s.role }, company: branding(company), workspace: modeOf(ws), now: new Date().toISOString(), aiReady: aiReady(), employees: names, integrations, meeting,
    stats: {
      orders: stat(can(s.role, 'orders.read'), 'salla', cur.orders.total, prev.orders.total),
      messages: stat(can(s.role, 'whatsapp.read'), 'whatsapp', cur.whatsapp.incoming, prev.whatsapp.incoming),
      views: stat(can(s.role, 'social.read'), 'tiktok', cur.tiktok.views, null),
      responseRate: stat(can(s.role, 'whatsapp.read'), 'whatsapp', cur.whatsapp.rate, prev.whatsapp.rate),
    },
    counts: { open: open.length, approvals: can(s.role, 'approvals.decide') ? bl.approvals : 0, unanswered: can(s.role, 'whatsapp.read') && has('whatsapp') ? bl.unanswered : null, delayed: can(s.role, 'orders.read') && has('salla') ? bl.delayed : null },
    // Late orders this person has to act on: their own, and those nobody has taken yet.
    alerts: open.filter((t) => t.rule === 'order-delay' && (t.for_user === s.userId || (!t.for_user && can(s.role, 'orders.write')))).slice(0, 20).map((t) => ({ id: t.id, number: t.number, title: t.title, detail: t.description, priority: t.priority, mine: t.for_user === s.userId })),
    pending: open.slice(0, 4).map((t) => ({ id: t.id, number: t.number, title: t.title, priority: t.priority, status: t.status, created_at: t.created_at, department: t.department })),
  };
}

/** What a role may see of a period. The rest never leaves the server. */
type Figures = Pick<Metrics, 'startsLate' | 'tasks'> & { [K in 'orders' | 'whatsapp' | 'tiktok' | 'finance']: Metrics[K] | null };
const visible = (s: Session, m: Metrics): Figures => ({ startsLate: m.startsLate, tasks: m.tasks, orders: can(s.role, 'orders.read') ? m.orders : null, whatsapp: can(s.role, 'whatsapp.read') ? m.whatsapp : null, tiktok: can(s.role, 'social.read') ? m.tiktok : null, finance: can(s.role, 'finance.read') ? m.finance : null });
const compare = async (s: Session) => {
  const now = new Date(), ws = s.workspace;
  const out = {} as Record<'daily' | 'weekly' | 'monthly', { cur: Figures; prev: Figures }>;
  await Promise.all((['daily', 'weekly', 'monthly'] as const).map(async (k) => {
    const p = periodFor(k, now);
    const [cur, prev] = await Promise.all([metrics(ws, p.from, p.to), baseline(ws, p.prevFrom, p.prevTo)]);
    out[k] = { cur: visible(s, cur), prev: visible(s, prev) };
  }));
  return out;
};
const daysBack = (n: number) => Array.from({ length: n }, (_, i) => dayKey(new Date(Date.now() - (n - 1 - i) * DAY)));
const local = (col: string) => `to_char((${col} + interval '3 hours') at time zone 'UTC', 'YYYY-MM-DD')`;

const ORDER_COLS = `o.id, o.reference, o.status_slug, o.status_name, o.stage, o.total::float8 as total, o.currency, o.customer_name, o.customer_phone, o.city, o.items, o.payment_method, o.refunded::float8 as refunded, o.paid::float8 as paid, o.notes, o.admin_url,
  o.created_at, o.status_since, o.started_at, o.completed_at, w.assignee, w.assignee_user, coalesce(w.progress, 0) as progress, w.due_at`;
const ORDER_FROM = 'hq.orders o left join hq.order_work w on w.workspace = o.workspace and w.order_id = o.id';
interface OrderRow {
  id: string; reference: string; status_slug: string; status_name: string; stage: OrderStage; total: number; currency: string; customer_name: string | null; customer_phone: string | null; city: string | null;
  items: { id: string | null; name: string; quantity: number; total: number | null }[]; payment_method: string | null; refunded: number; paid: number | null; notes: string | null; admin_url: string | null;
  created_at: string; status_since: string; started_at: string | null; completed_at: string | null; assignee: string | null; assignee_user: string | null; progress: number; due_at: string | null;
}
export function paymentOf(o: Pick<OrderRow, 'stage' | 'paid' | 'total' | 'refunded'>): PaymentState {
  if (o.stage === 'refunded' || (o.refunded > 0 && o.refunded >= o.total)) return 'refunded';
  if (o.refunded > 0) return 'partly_refunded';
  if (o.paid === null) return o.stage === 'awaiting_payment' ? 'unpaid' : 'unknown';
  return o.paid >= o.total - 0.01 ? 'paid' : o.paid > 0 ? 'partly_paid' : 'unpaid';
}
const orderOut = (o: OrderRow, pii: boolean, late: Map<string, number>, soon: number) => ({
  ...o, ...(pii ? {} : { customer_name: null, customer_phone: null, city: null, notes: null }), payment: paymentOf(o), lateHours: late.get(o.id) ?? null,
  dueSoon: !!o.due_at && (o.stage === 'new' || o.stage === 'in_progress') && !late.has(o.id) && Date.parse(o.due_at) - Date.now() < soon * 3600_000,
  durationSeconds: o.stage === 'completed' && o.started_at && o.completed_at ? Math.max(0, (Date.parse(o.completed_at) - Date.parse(o.started_at)) / 1000) : null,
});
const iso = (o: OrderRow): OrderRow => ({ ...o, ...Object.fromEntries((['created_at', 'status_since', 'started_at', 'completed_at', 'due_at'] as const).map((k) => [k, o[k] && new Date(o[k]!).toISOString()])) });
const orderPeople = (company: string) => q<{ id: string; name: string; role: Role }>(`select id, name, role from hq.users where company_id = $2 and active and role = any(string_to_array($1, ',')) order by name`, [(Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) => can(r, 'orders.write')).join(','), company]);

export async function orderView(s: Session, id: string) {
  const ws = s.workspace, set = await getSettings(ws), pii = can(s.role, 'orders.customers');
  const o = await one<OrderRow>(`select ${ORDER_COLS} from ${ORDER_FROM} where o.workspace = $1 and o.id = $2`, [ws, id]);
  if (!o) return null;
  const [notes, late, people, waiting] = await Promise.all([
    q<{ author: string; body: string; at: string }>('select author, body, at from hq.order_notes where workspace = $1 and order_id = $2 order by at, id', [ws, id]), delayedOrders(ws, set), orderPeople(s.companyId),
    q<{ id: string; number: number; question: string }>(`select id, number, approval->>'question' as question from hq.tasks where workspace = $1 and entity_type = 'order' and entity_id = $2 and status = 'needs_approval' order by created_at`, [ws, id]),
  ]);
  const write = can(s.role, 'orders.write');
  return { order: orderOut(iso(o), pii, new Map(late.map((x) => [x.id, x.late])), set.dueSoonHours), notes: pii ? notes : [], people: write ? people : [], waiting, canWrite: write, canApply: write && can(s.role, 'approvals.decide'), pii };
}

async function salla(s: Session, sp: URLSearchParams) {
  const ws = s.workspace, set = await getSettings(ws), pii = can(s.role, 'orders.customers'), now = new Date();
  const stage = sp.get('stage'), search = sp.get('q')?.trim() || null, since = dayStart(new Date(Date.now() - 29 * DAY)).toISOString(), first = monthStart(now, -5);
  const [cmp, stages, days, sold, products, orders, open, late, unpaid, people, done, cover] = await Promise.all([
    compare(s),
    q<{ stage: string; n: number }>('select stage, count(*)::int as n from hq.orders where workspace = $1 group by stage', [ws]),
    q<{ day: string; orders: number; sales: number; revenue: number }>(`select day, count(*)::int as orders, coalesce(sum(total) filter (where stage not in ('awaiting_payment','cancelled')),0)::float8 as sales,
        coalesce(sum(case when stage in ('awaiting_payment','cancelled','refunded') then 0 else total - least(refunded, total) end),0)::float8 as revenue from (select *, ${local('created_at')} as day from hq.orders where workspace = $1 and created_at >= $2::timestamptz) x group by day`, [ws, first.toISOString()]),
    // Sales of one product: the lines that name it. Salla's list sometimes leaves the line totals out; then no amount is given.
    q<{ id: string | null; name: string; units: number; orders: number; sales: number | null; recent: number; recent_sales: number | null }>(`select i->>'id' as id, i->>'name' as name, sum((i->>'quantity')::float8)::int as units, count(distinct o.id)::int as orders, case when count(*) = count(i->>'total') then sum((i->>'total')::float8)::float8 end as sales,
        coalesce(sum((i->>'quantity')::float8) filter (where o.created_at >= $2::timestamptz),0)::int as recent, case when count(*) filter (where o.created_at >= $2::timestamptz) = count(i->>'total') filter (where o.created_at >= $2::timestamptz) then coalesce(sum((i->>'total')::float8) filter (where o.created_at >= $2::timestamptz),0)::float8 end as recent_sales
       from hq.orders o, jsonb_array_elements(o.items) i where o.workspace = $1 and o.stage not in ('awaiting_payment','cancelled','refunded') group by 1, 2`, [ws, since]),
    q<{ id: string; name: string; price: number | null; currency: string; quantity: number | null; unlimited: boolean; status: string | null; url: string | null; image: string | null; sku: string | null }>(`select id, name, sku, price::float8 as price, currency, quantity, unlimited, status, url, image from hq.products where workspace = $1 order by name limit 300`, [ws]),
    q<OrderRow>(`select ${ORDER_COLS} from ${ORDER_FROM} where o.workspace = $1 and ($2::text is null or o.stage = $2) and ($3::text is null or o.reference ilike '%'||$3||'%' or o.customer_name ilike '%'||$3||'%' or w.assignee ilike '%'||$3||'%') order by o.created_at desc limit 80`, [ws, stage, pii ? search : search?.replace(/\D/g, '') || null]),
    q<OrderRow>(`select ${ORDER_COLS} from ${ORDER_FROM} where o.workspace = $1 and o.stage in ('new','in_progress') order by w.due_at nulls last, o.status_since limit 300`, [ws]),
    delayedOrders(ws, set), pendingPayments(ws, set), orderPeople(s.companyId),
    q<{ assignee_user: string | null; n: number; seconds: number | null }>(`select w.assignee_user, count(*)::int as n, avg(extract(epoch from o.completed_at - o.started_at))::float8 as seconds from ${ORDER_FROM} where o.workspace = $1 and o.stage = 'completed' and o.completed_at > now() - interval '30 days' group by 1`, [ws]),
    coverage(ws),
  ]);
  const lateBy = new Map(late.map((o) => [o.id, o.late])), out = (o: OrderRow) => orderOut(iso(o), pii, lateBy, set.dueSoonHours), working = open.map(out);
  // Only periods our records cover from their first day are drawn.
  const from = cover.salla ?? now, sum = (start: Date, end: Date) => days.filter((d) => { const t = new Date(`${d.day}T00:00:00+03:00`); return t >= start && t < end; }).reduce((a, d) => ({ orders: a.orders + d.orders, sales: a.sales + d.sales, revenue: a.revenue + d.revenue }), { orders: 0, sales: 0, revenue: 0 });
  const weeks = Array.from({ length: 12 }, (_, i) => new Date(weekStart(now).getTime() - (11 - i) * 7 * DAY)), months = Array.from({ length: 6 }, (_, i) => monthStart(now, i - 5));
  const byProduct = [...sold.reduce((m, x) => { const p = products.find((y) => y.id === x.id) ?? products.find((y) => y.name === x.name), k = p?.id ?? x.name, a = m.get(k), add = (u: number | null, v: number | null) => (u === null || v === null ? null : u + v);
    m.set(k, a ? { ...a, units: a.units + x.units, orders: a.orders + x.orders, sales: add(a.sales, x.sales), recent: a.recent + x.recent, recentSales: add(a.recentSales, x.recent_sales) } : { id: p?.id ?? null, name: p?.name ?? x.name, units: x.units, orders: x.orders, sales: x.sales, recent: x.recent, recentSales: x.recent_sales }); return m; }, new Map<string, { id: string | null; name: string; units: number; orders: number; sales: number | null; recent: number; recentSales: number | null }>()).values()];
  const finished = done.reduce((a, d) => ({ n: a.n + d.n, t: a.t + (d.seconds ?? 0) * d.n, known: a.known + (d.seconds === null ? 0 : d.n) }), { n: 0, t: 0, known: 0 });
  return {
    compare: cmp, stages: Object.fromEntries(stages.map((x) => [x.stage, x.n])) as Partial<Record<OrderStage, number>>, delayed: late.length, dueSoon: working.filter((o) => o.dueSoon).length, unassigned: working.filter((o) => !o.assignee).length,
    payments: { confirm: unpaid.filter((o) => o.slug === 'waiting_for_payment_confirmation').length, unpaid: unpaid.filter((o) => o.slug !== 'waiting_for_payment_confirmation').length }, delayLimits: delayLimit(set), dueSoonHours: set.dueSoonHours, lowStock: set.lowStock, since: cover.salla?.toISOString() ?? null,
    trend: {
      daily: daysBack(30).map((d) => ({ key: d, orders: 0, sales: 0, revenue: 0, ...days.find((t) => t.day === d) })),
      weekly: weeks.filter((w) => w >= from).map((w) => ({ key: dayKey(w), ...sum(w, new Date(w.getTime() + 7 * DAY)) })), monthly: months.filter((m) => m >= from).map((m) => ({ key: dayKey(m).slice(0, 7), ...sum(m, monthStart(m, 1)) })),
    },
    byProduct: byProduct.sort((a, b) => (b.recentSales ?? 0) - (a.recentSales ?? 0) || b.recent - a.recent), products: products.map((p) => { const x = byProduct.find((y) => y.id === p.id); return { ...p, units: x?.units ?? 0, orders: x?.orders ?? 0, sales: x ? x.sales : 0, recent: x?.recent ?? 0 }; }).sort((a, b) => b.units - a.units),
    open: working, orders: orders.map((o) => ({ ...out(o), paymentHours: unpaid.find((u) => u.id === o.id)?.hours ?? null })),
    completed30: { count: finished.n, averageSeconds: finished.known ? finished.t / finished.known : null, known: finished.known },
    team: people.map((p) => { const mine = working.filter((o) => o.assignee_user === p.id), d = done.find((x) => x.assignee_user === p.id); return { id: p.id, name: p.name, open: mine.length, inProgress: mine.filter((o) => o.stage === 'in_progress').length, late: mine.filter((o) => o.lateHours !== null).length, completed30: d?.n ?? 0, averageSeconds: d?.seconds ?? null }; }),
    canRequest: can(s.role, 'orders.write'), pii,
  };
}

/** The customer wrote first: the conversation begins with a message to us. */
const FIRST_CONTACT = `exists (select 1 from hq.messages m where m.workspace = c.workspace and m.conversation_id = c.id and m.direction = 'in' and m.at <= c.created_at)`;
interface Activity { key: string; incoming: number; outgoing: number; conversations: number; started: number }
/** Messages, active customers and first contacts per Riyadh day, week (from Sunday) or month. */
async function activity(ws: Workspace, grain: 'day' | 'week' | 'month', from: Date): Promise<Activity[]> {
  const at = (col: string) => { const l = `((${col} + interval '3 hours') at time zone 'UTC')`; return grain === 'week' ? `to_char(date_trunc('week', ${l} + interval '1 day') - interval '1 day', 'YYYY-MM-DD')` : `to_char(${l}, '${grain === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM'}')`; };
  const [m, c] = await Promise.all([
    q<Activity>(`select ${at('at')} as key, count(*) filter (where direction='in')::int as incoming, count(*) filter (where direction='out')::int as outgoing, count(distinct conversation_id) filter (where direction='in')::int as conversations, 0 as started from hq.messages where workspace = $1 and at >= $2::timestamptz group by 1`, [ws, from.toISOString()]),
    q<{ key: string; started: number }>(`select ${at('created_at')} as key, count(*)::int as started from hq.conversations c where workspace = $1 and created_at >= $2::timestamptz and ${FIRST_CONTACT} group by 1`, [ws, from.toISOString()]),
  ]);
  return m.map((x) => ({ ...x, started: c.find((y) => y.key === x.key)?.started ?? 0 }));
}

async function whatsapp(s: Session, sp: URLSearchParams) {
  const ws = s.workspace, set = await getSettings(ws), f = sp.get('filter') ?? 'all', search = sp.get('q')?.trim() || null, limit = Math.min(1000, Number(sp.get('limit')) || 60), now = new Date(), today = dayStart(now);
  const where = { all: 'true', unread: 'exists (select 1 from hq.messages m where m.workspace = c.workspace and m.conversation_id = c.id and m.unread)', unanswered: `c.waiting_since is not null and c.status <> 'closed'`, waiting: `c.waiting_since < now() - make_interval(mins => $2::int) and c.status <> 'closed'`, in_progress: `c.status = 'in_progress' and c.waiting_since is null`, closed: `c.status = 'closed'`, escalated: `c.escalated and c.status <> 'closed'`, mine: `c.assigned_to = $5 and c.status <> 'closed'` }[f] ?? 'true';
  const [cmp, c, daily, weekly, monthly, perf, list] = await Promise.all([
    compare(s),
    one<Record<'total' | 'open' | 'closed' | 'unanswered' | 'answered' | 'overdue' | 'escalated' | 'new_today' | 'unread' | 'unassigned', number> & { longest: number | null; first: string | null }>(`select count(*)::int as total, count(*) filter (where status <> 'closed' and waiting_since is null and last_out_at is not null)::int as answered, count(*) filter (where status <> 'closed' and assigned_to is null)::int as unassigned,
       count(*) filter (where created_at >= $3::timestamptz and ${FIRST_CONTACT})::int as new_today, count(*) filter (where exists (select 1 from hq.messages m where m.workspace = c.workspace and m.conversation_id = c.id and m.unread))::int as unread, least(min(created_at), (select min(at) from hq.messages where workspace = $1)) as first,
       count(*) filter (where status <> 'closed')::int as open, count(*) filter (where status = 'closed')::int as closed, count(*) filter (where status <> 'closed' and waiting_since is not null)::int as unanswered,
       count(*) filter (where status <> 'closed' and waiting_since < now() - make_interval(mins => $2::int))::int as overdue, count(*) filter (where escalated and status <> 'closed')::int as escalated,
       max(extract(epoch from now() - waiting_since)) filter (where status <> 'closed')::float8 as longest from hq.conversations c where workspace = $1`, [ws, set.replyMinutes, today.toISOString()]),
    activity(ws, 'day', new Date(today.getTime() - 13 * DAY)), activity(ws, 'week', new Date(weekStart(now).getTime() - 11 * 7 * DAY)), activity(ws, 'month', monthStart(now, -5)),
    q<{ name: string; handled: number; avg: number | null; assigned: number; waiting: number; last_reply: string | null }>(`with t as (select answered_by, count(*)::int as handled, avg(extract(epoch from answered_at - started_at))::float8 as avg from hq.response_turns where workspace = $1 and answered_at is not null and answered_by <> 'closed' and started_at > now() - interval '30 days' group by 1),
        a as (select assigned_to, count(*)::int as assigned, count(*) filter (where waiting_since is not null)::int as waiting from hq.conversations where workspace = $1 and status <> 'closed' and assigned_to is not null group by 1)
       select coalesce(t.answered_by, a.assigned_to) as name, coalesce(t.handled,0) as handled, t.avg, coalesce(a.assigned,0) as assigned, coalesce(a.waiting,0) as waiting, (select max(at) from hq.messages m where m.workspace = $1 and m.direction = 'out' and m.sent_by = coalesce(t.answered_by, a.assigned_to)) as last_reply from t full join a on a.assigned_to = t.answered_by order by handled desc`, [ws]),
    q<{ id: string; customer_name: string | null; customer_phone: string | null; username: string | null; status: string; escalated: boolean; assigned_to: string | null; waiting_since: string | null; last_in_at: string | null; last_out_at: string | null; preview: string | null; created_at: string; unread: number }>(`select c.id, c.customer_name, c.customer_phone, c.username, c.status, c.escalated, c.assigned_to, c.waiting_since, c.last_in_at, c.last_out_at, c.preview, c.created_at,
         (select count(*) from hq.messages m where m.workspace = c.workspace and m.conversation_id = c.id and m.unread)::int as unread from hq.conversations c where c.workspace = $1 and $2::int is not null and $5::text is not null and ${where}
         and ($3::text is null or c.customer_name ilike '%'||$3||'%' or c.username ilike '%'||$3||'%' or c.customer_phone like '%'||nullif(regexp_replace($3, '\\D', '', 'g'), '')||'%' or exists (select 1 from hq.messages m where m.workspace = c.workspace and m.conversation_id = c.id and m.body ilike '%'||$3||'%'))
       order by c.waiting_since is null, c.waiting_since, greatest(c.last_in_at, c.last_out_at) desc limit $4::int`, [ws, set.replyMinutes, search, limit + 1, s.name]),
  ]);
  const people = await q<{ name: string }>(`select name from hq.users where company_id = $1 and active and role in ('owner','manager','support') order by name`, [s.companyId]);
  // Weeks and months before the first message we hold are left out: nothing is known about them.
  const first = c!.first ? new Date(c!.first) : now, fill = (rows: Activity[], keys: string[]) => keys.map((key) => rows.find((x) => x.key === key) ?? { key, incoming: 0, outgoing: 0, conversations: 0, started: 0 });
  const trend = {
    daily: fill(daily, daysBack(14)),
    weekly: fill(weekly, Array.from({ length: 12 }, (_, i) => new Date(weekStart(now).getTime() - (11 - i) * 7 * DAY)).filter((w) => w.getTime() + 7 * DAY > first.getTime()).map(dayKey)),
    monthly: fill(monthly, Array.from({ length: 6 }, (_, i) => i - 5).filter((n) => monthStart(now, n + 1) > first).map((n) => dayKey(monthStart(now, n)).slice(0, 7))),
  };
  return { compare: cmp, now: c!, trend, performance: perf, conversations: list.slice(0, limit), more: list.length > limit, replyMinutes: set.replyMinutes, people: people.map((p) => p.name), canReply: can(s.role, 'whatsapp.reply') };
}

export async function conversationView(s: Session, id: string, limit = 100) {
  const [c, m, orders, sums] = await Promise.all([
    one<Record<string, unknown>>(`select c.*, ${WINDOW_FROM} as window_from from hq.conversations c where c.workspace = $1 and c.id = $2`, [s.workspace, id]),
    q(`select x.id, x.direction, x.type, x.body, x.status, x.error, x.sent_by, x.at, x.historic, case when f.message_id is not null then json_build_object('mime', f.mime, 'filename', f.filename, 'voice', f.voice, 'state', f.state, 'size', f.size) end as media
       from (select * from hq.messages where workspace = $1 and conversation_id = $2 order by at desc, id limit $3::int) x left join hq.media f on f.workspace = x.workspace and f.message_id = x.id order by x.at, x.id`, [s.workspace, id, limit + 1]),
    can(s.role, 'orders.read') ? q(`select o.id, o.reference, o.status_name, o.total::float8 as total, o.currency, o.created_at from hq.orders o join hq.conversations c on c.workspace = o.workspace and c.id = $2 and c.customer_phone = o.customer_phone where o.workspace = $1 order by o.created_at desc limit 5`, [s.workspace, id]) : [],
    one<{ incoming: number; outgoing: number; first: string | null; orders: number; spent: number }>(`select (select count(*) from hq.messages m where m.workspace = $1 and m.conversation_id = $2 and m.direction = 'in')::int as incoming, (select count(*) from hq.messages m where m.workspace = $1 and m.conversation_id = $2 and m.direction = 'out')::int as outgoing,
       (select min(at) from hq.messages m where m.workspace = $1 and m.conversation_id = $2) as first, count(o.id)::int as orders, coalesce(sum(o.total - least(o.refunded, o.total)) filter (where o.stage not in ('awaiting_payment','cancelled','refunded')),0)::float8 as spent
       from hq.conversations c left join hq.orders o on o.workspace = c.workspace and o.customer_phone = c.customer_phone where c.workspace = $1 and c.id = $2`, [s.workspace, id]),
  ]);
  const see = can(s.role, 'orders.read'), customer = c && { name: c.customer_name as string | null, phone: c.customer_phone as string | null, username: c.username as string | null, firstSeen: sums!.first, incoming: sums!.incoming, outgoing: sums!.outgoing, orders: see ? sums!.orders : null, spent: see ? sums!.spent : null };
  return c && customer ? { conversation: c, customer, messages: m.slice(-limit), more: m.length > limit, orders, windowOpen: windowOpen(c.window_from as string | null) } : null;
}

async function social(s: Session) {
  const ws = s.workspace;
  const [cmp, videos, snaps, row] = await Promise.all([
    compare(s),
    q<VideoRow>(`select id, title, url, cover, created_at, views::float8 as views, likes::float8 as likes, comments::float8 as comments, shares::float8 as shares from hq.social_videos where workspace = $1 order by created_at desc limit 60`, [ws]),
    q<{ day: string; followers: number | null; views: number | null; likes: number | null }>(`select to_char(day,'YYYY-MM-DD') as day, followers::float8 as followers, views::float8 as views, likes::float8 as likes from hq.social_snapshots where workspace = $1 order by day desc limit 31`, [ws]),
    one<IntegrationRow>(`select * from hq.integrations where workspace = $1 and provider = 'tiktok'`, [ws]),
  ]);
  const snap = [...snaps].reverse();
  const mid = median(videos.map((v) => v.views));
  const eng = (v: VideoRow) => (v.views ? (v.likes + v.comments + v.shares) / v.views : null);
  const ranked = videos.map((v) => ({ ...v, engagement: eng(v), vsMedian: mid ? v.views / mid : null }));
  const totals = videos.reduce((a, v) => ({ views: a.views + v.views, likes: a.likes + v.likes, comments: a.comments + v.comments, shares: a.shares + v.shares }), { views: 0, likes: 0, comments: 0, shares: 0 });
  return {
    compare: cmp, videos: ranked, best: [...ranked].sort((a, b) => b.views - a.views).slice(0, 5), worst: videos.length >= 10 ? [...ranked].filter((v) => Date.now() - new Date(v.created_at).getTime() > 3 * DAY).sort((a, b) => a.views - b.views).slice(0, 5) : [],
    totals, engagement: totals.views ? (totals.likes + totals.comments + totals.shares) / totals.views : null, median: mid,
    followers: snap[snap.length - 1]?.followers ?? null, trend: snap.slice(1).map((d, i) => ({ day: d.day, views: d.views !== null && snap[i].views !== null ? Math.max(0, d.views - snap[i].views!) : null, followers: d.followers })),
    ideas: contentIdeas(ranked, mid), missingScopes: row?.connected_at && modeOf(ws) === 'live' ? missingScopes(row.scopes) : [],
  };
}
/** Observations over the account's own videos. Each one states the numbers it rests on. */
function contentIdeas(v: (VideoRow & { engagement: number | null })[], mid: number): { title: string; why: string }[] {
  if (v.length < 8) return [];
  const out: { title: string; why: string }[] = [];
  const top = [...v].sort((a, b) => b.views - a.views)[0];
  if (top.views > mid * 1.5) out.push({ title: `Make a follow-up to "${(top.title ?? 'your top video').slice(0, 70)}"`, why: `It has ${Math.round(top.views).toLocaleString('en')} views against a median of ${Math.round(mid).toLocaleString('en')}.` });
  const talk = [...v].sort((a, b) => (b.views ? b.comments / b.views : 0) - (a.views ? a.comments / a.views : 0))[0];
  if (talk && talk.id !== top.id && talk.comments > 5) out.push({ title: `Answer the comments on "${(talk.title ?? 'untitled').slice(0, 70)}" in a video`, why: `It gets the most comments per view: ${talk.comments.toLocaleString('en')} on ${Math.round(talk.views).toLocaleString('en')} views.` });
  const by = new Map<number, number[]>();
  for (const x of v) { const d = new Date(new Date(x.created_at).getTime() + 3 * 3600_000).getUTCDay(); by.set(d, [...(by.get(d) ?? []), x.views]); }
  const days = [...by].filter(([, a]) => a.length >= 3).map(([d, a]) => ({ d, m: median(a), n: a.length })).sort((a, b) => b.m - a.m);
  if (days.length > 1 && days[0].m > mid * 1.2) out.push({ title: `Publish more on ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][days[0].d]}s`, why: `${days[0].n} videos from that day have a median of ${Math.round(days[0].m).toLocaleString('en')} views. A small sample, so treat it as a test.` });
  return out;
}

async function finance(s: Session) {
  const ws = s.workspace, now = new Date();
  const months = Array.from({ length: 6 }, (_, i) => monthStart(now, i - 5));
  const [cmp, expenses, series] = await Promise.all([
    compare(s), q(`select id, category, amount::float8 as amount, note, to_char(spent_on,'YYYY-MM-DD') as spent_on, created_by from hq.expenses where workspace = $1 order by spent_on desc, created_at desc limit 60`, [ws]),
    Promise.all(months.map(async (m, i) => { const x = await metrics(ws, m, months[i + 1] ?? now), part = !!x.startsLate.salla; return { month: dayKey(m).slice(0, 7), revenue: part && !x.orders.total ? null : x.orders.revenue, partial: part, expenses: x.finance.expenses, profit: x.finance.estimatedProfit }; })),
  ]);
  const byCat = await q(`select category, sum(amount)::float8 as amount from hq.expenses where workspace = $1 and spent_on >= $2::date group by 1 order by 2 desc`, [ws, dayKey(monthStart(now))]);
  return { compare: cmp, expenses, series, byCategory: byCat, canWrite: can(s.role, 'finance.write') };
}

export async function boardView(s: Session) {
  const tasks = await listTasks(s.workspace, visibleDepartments(s.role));
  const open = tasks.filter((t) => t.status !== 'completed');
  return {
    tasks, canDecide: can(s.role, 'approvals.decide'), canWrite: can(s.role, 'tasks.write'),
    counts: { total: tasks.length, open: open.length, in_progress: open.filter((t) => t.status === 'in_progress').length, completed: tasks.length - open.length, overdue: open.filter((t) => t.due_at && new Date(t.due_at) < new Date()).length,
      high: open.filter((t) => t.priority === 'high' || t.priority === 'urgent').length, approvals: open.filter((t) => t.status === 'needs_approval').length },
  };
}

async function intelligence(s: Session) {
  const ws = s.workspace, now = Date.now();
  const [a, b, bl, rows, issues] = await Promise.all([
    metrics(ws, new Date(now - 7 * DAY), new Date(now)), baseline(ws, new Date(now - 14 * DAY), new Date(now - 7 * DAY)), backlog(ws), integrationRows(ws),
    q<{ rule: string | null; department: string; n: number; overdue: number }>(`select rule, department, count(*)::int as n, count(*) filter (where due_at < now())::int as overdue from hq.tasks where workspace = $1 and status <> 'completed' group by 1,2 order by n desc limit 5`, [ws]),
  ]);
  const best = await one<{ title: string | null; views: number; url: string | null }>(`select title, views::float8 as views, url from hq.social_videos where workspace = $1 and created_at > now() - interval '30 days' order by likes + comments + shares desc limit 1`, [ws]);
  return { week: a, before: b, backlog: bl, problems: issues, best, integrations: rows.map((r) => viewIntegration(r, ws)) };
}

async function it(s: Session) {
  const ws = s.workspace, set = await getSettings(ws);
  const [rows, hooks, failing, checks, runs, audit, beat] = await Promise.all([
    integrationRows(ws),
    q(`select provider, count(*)::int as total, count(*) filter (where status = 'processed')::int as processed, count(*) filter (where status in ('failed','dead'))::int as failed, max(received_at) as last from hq.webhook_events where workspace = $1 and received_at > now() - interval '7 days' group by provider`, [ws]),
    q(`select id, provider, type, status, attempts, error, received_at from hq.webhook_events where workspace = $1 and status in ('failed','dead') order by received_at desc limit 20`, [ws]),
    q(`select url, ok, status, ms, error, at from hq.site_checks where workspace = $1 and url = $2 order by at desc limit 60`, [ws, set.websiteUrl]),
    q(`select employee_id, kind, status, summary, started_at, finished_at from hq.agent_runs where workspace = $1 order by started_at desc limit 25`, [ws]),
    can(s.role, 'audit.read') ? q('select actor, action, target, at from hq.audit_log where workspace = $1 order by at desc limit 40', [ws]) : [],
    one<{ at: string | null }>(`select value->>'at' as at from hq.settings where workspace = $1 and key = 'heartbeat'`, [ws]),
  ]);
  return { heartbeat: beat?.at ?? null, integrations: rows.map((r) => viewIntegration(r, ws)), hooks, failing, checks, websiteUrl: set.websiteUrl, runs, audit };
}

export async function settingsView(s: Session, origin: string) {
  const ws = s.workspace;
  const [rows, set, users, emps, audit, ai, company] = await Promise.all([
    integrationRows(ws), getSettings(ws), q('select id, email, name, role, active, created_at from hq.users where company_id = $1 order by created_at', [s.companyId]), q('select id, name, role, user_id from hq.employees where workspace = $1', [ws]),
    q('select actor, action, target, at from hq.audit_log where workspace = $1 order by at desc limit 60', [ws]),
    one<{ value: AiHealth }>(`select value from hq.settings where workspace = $1 and key = 'ai'`, [workspaceOf(s.companyId, 'live')]), getCompany(s.companyId),
  ]);
  const held = await q<{ key: string; value: { name: string; waiting?: { id: string; name: string } } }>(`select key, value from hq.settings where workspace = $1 and key like 'holder:%'`, [ws]);
  return {
    settings: set, users, employees: emps, audit, aiReady: aiReady(), aiHealth: ai?.value ?? null, origin, company: { ...branding(company), nameAr: company.name_ar, about: company.about },
    addresses: { salla: origin + hookPath(ws, 'salla'), whatsapp: origin + hookPath(ws, 'whatsapp') },
    integrations: rows.map((r) => {
      const c = credentials(r), h = held.find((x) => x.key === `holder:${r.provider}`)?.value;
      return {
        previous: h?.waiting ? { from: h.name, to: h.waiting.name, id: h.waiting.id } : null,
        ...viewIntegration(r, ws), webhooks: r.account.webhooks ?? null, phoneApp: r.account.phoneApp ?? null, partner: !!c.deliveryKey, importAsked: r.account.importAsked ?? null, importProgress: r.account.importProgress ?? null, historyDone: r.provider === 'salla' ? (r.cursor as { backfillDone?: boolean }).backfillDone ?? false : null, missing: modeOf(ws) === 'live' ? missingCredentials(r) : [], scopes: r.scopes, missingScopes: r.provider === 'tiktok' && r.connected_at && modeOf(ws) === 'live' ? missingScopes(r.scopes) : [], tokenExpires: r.token_expires_at,
        // Secrets are write-only: the browser learns whether one is set, never its value.
        fields: CREDENTIAL_FIELDS[r.provider].map((f) => ({ key: f.key, label: f.label, hint: f.hint, secret: f.secret, set: !!c[f.key], fromEnv: !!fromServer(r, f.env), env: f.env, value: f.secret ? null : c[f.key] ?? null })),
      };
    }),
  };
}

export const DEPT_VIEWS = {
  salla: { perm: 'orders.read', get: salla }, whatsapp: { perm: 'whatsapp.read', get: whatsapp }, social: { perm: 'social.read', get: social }, creative: { perm: 'tasks.read', get: async (s: Session) => ({ ...(can(s.role, 'social.read') ? await social(s) : { ideas: [], best: [] }), tasks: (await boardView(s)).tasks.filter((t) => t.department === 'creative') }) },
  finance: { perm: 'finance.read', get: finance }, central: { perm: 'reports.read', get: intelligence }, it: { perm: 'it.read', get: it }, operations: { perm: 'tasks.read', get: boardView },
} as const;
