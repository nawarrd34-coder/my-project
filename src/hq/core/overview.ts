import { DELAY_LABEL, delayedOrders, pendingPayments } from '../agents/rules';
import { one, q } from '../db/client';
import { backlog, metrics } from '../reports/metrics';
import type { ReportData } from '../reports/report';
import type { Provider, Task } from '../types';
import type { Session } from './auth';
import { can, visibleDepartments } from './permissions';
import { rosterById } from './roster';
import { getSettings } from './settings';
import { listTasks } from './tasks';
import { dayStart } from './time';
import { integrationRows, viewIntegration } from './views';

/** Whether a source can be spoken about at all. `stale` figures are shown with their age, never as current. */
export type SourceState = 'live' | 'stale' | 'disconnected' | 'restricted';
export interface Source { state: SourceState; asOf: string | null }
export async function sources(s: Session): Promise<(p: Provider) => Source> {
  const rows = (await integrationRows(s.workspace)).map((r) => viewIntegration(r, s.workspace)), perm = { salla: 'orders.read', whatsapp: 'whatsapp.read', tiktok: 'social.read' } as const;
  return (p) => {
    const r = rows.find((x) => x.provider === p), at = [r?.lastSync, r?.lastEvent].filter(Boolean).map((x) => new Date(x!).toISOString()).sort().pop() ?? null;
    return { asOf: at, state: !can(s.role, perm[p]) ? 'restricted' : !r || (r.status !== 'connected' && r.freshness === 'none') ? 'disconnected' : r.freshness === 'live' ? 'live' : 'stale' };
  };
}
const known = (x: Source) => x.state === 'live' || x.state === 'stale';

/* ---------- who did what ---------- */

export interface Person { name: string; completed: number; titles: string[]; decisions: number; replies: number; orders: number }
/** Work that carries someone's name since `from`. What the agents and Salla closed by themselves is counted apart. */
export async function teamWork(s: Session, from: Date): Promise<{ people: Person[]; automatic: number; phoneReplies: number }> {
  const ws = s.workspace, src = await sources(s), dep = visibleDepartments(s.role), at = from.toISOString();
  const [done, decided, replies, orders] = await Promise.all([
    can(s.role, 'tasks.read') ? q<{ actor: string; n: number; titles: string[] }>(
      `select e.actor, count(*)::int as n, (array_agg(t.title order by e.at desc))[1:5] as titles from hq.tasks t
         cross join lateral (select actor, at, from_status from hq.task_events where task_id = t.id and to_status = 'completed' order by at desc, id desc limit 1) e
       where t.workspace = $1 and t.status = 'completed' and t.completed_at >= $2::timestamptz and e.from_status <> 'needs_approval' and ($3::text is null or t.department = any(string_to_array($3, ','))) group by e.actor`, [ws, at, dep ? dep.join(',') : null]) : [],
    can(s.role, 'tasks.read') ? q<{ actor: string; n: number }>(
      `select e.actor, count(*)::int as n from hq.task_events e join hq.tasks t on t.id = e.task_id where t.workspace = $1 and e.at >= $2::timestamptz and e.from_status = 'needs_approval' and e.to_status <> 'needs_approval' and ($3::text is null or t.department = any(string_to_array($3, ','))) group by e.actor`, [ws, at, dep ? dep.join(',') : null]) : [],
    known(src('whatsapp')) ? q<{ who: string | null; n: number }>(`select sent_by as who, count(*)::int as n from hq.messages where workspace = $1 and direction = 'out' and at >= $2::timestamptz and coalesce(status,'') <> 'failed' and not historic group by 1`, [ws, at]) : [],
    known(src('salla')) ? q<{ who: string | null; n: number }>(`select u.name as who, count(*)::int as n from hq.orders o left join hq.order_work w on w.workspace = o.workspace and w.order_id = o.id left join hq.users u on u.id = w.assignee_user where o.workspace = $1 and o.stage = 'completed' and o.completed_at >= $2::timestamptz group by 1`, [ws, at]) : [],
  ]);
  const people = new Map<string, Person>(), get = (name: string) => people.get(name) ?? people.set(name, { name, completed: 0, titles: [], decisions: 0, replies: 0, orders: 0 }).get(name)!;
  const machine = (n: string | null) => !n || n in rosterById || n === 'system';
  for (const r of done) if (!machine(r.actor)) Object.assign(get(r.actor), { completed: r.n, titles: r.titles });
  for (const r of decided) if (!machine(r.actor)) get(r.actor).decisions = r.n;
  for (const r of replies) if (r.who) get(r.who).replies = r.n;
  for (const r of orders) if (r.who) get(r.who).orders = r.n;
  const sum = (p: Person) => p.completed + p.decisions + p.replies + p.orders;
  return { people: [...people.values()].filter(sum).sort((a, b) => sum(b) - sum(a)), automatic: done.filter((r) => machine(r.actor)).reduce((n, r) => n + r.n, 0), phoneReplies: replies.find((r) => !r.who)?.n ?? 0 };
}

/* ---------- orders, conversations and tasks that need someone ---------- */

export interface AttentionOrder { id: string; reference: string; why: string; responsible: string | null; urgent: boolean; total: number }
export async function ordersNeedingAttention(s: Session): Promise<AttentionOrder[]> {
  const ws = s.workspace, set = await getSettings(ws);
  const [late, unpaid, open] = await Promise.all([delayedOrders(ws, set), pendingPayments(ws, set), q<{ id: string; reference: string; stage: string; total: number; due_at: string | null; who: string | null }>(
    `select o.id, o.reference, o.stage, o.total::float8 as total, w.due_at, coalesce(u.name, w.assignee) as who from hq.orders o left join hq.order_work w on w.workspace = o.workspace and w.order_id = o.id left join hq.users u on u.id = w.assignee_user
     where o.workspace = $1 and o.stage in ('new','in_progress') order by o.status_since`, [ws])]);
  const lateIds = new Map(late.map((o) => [o.id, o])), span = (h: number) => (h < 1 ? 'less than an hour' : h < 48 ? `${Math.round(h)} ${Math.round(h) === 1 ? 'hour' : 'hours'}` : `${Math.round(h / 24)} days`);
  const out: AttentionOrder[] = [];
  for (const o of open) {
    const l = lateIds.get(o.id), soon = o.due_at && +new Date(o.due_at) - Date.now() < set.dueSoonHours * 3600_000;
    const why = l ? `Late by ${span(l.late)}, ${(DELAY_LABEL[o.stage as 'new'] ?? o.stage).toLowerCase()}` : soon ? 'Due soon' : o.stage === 'new' ? 'Waiting for review' : !o.who ? 'In progress without a responsible person' : null;
    if (why) out.push({ id: o.id, reference: o.reference, why, responsible: o.who, urgent: !!l, total: o.total });
  }
  for (const o of unpaid) if (o.slug === 'waiting_for_payment_confirmation') out.push({ id: o.id, reference: o.reference, why: `Payment to confirm for ${span(o.hours)}`, responsible: null, urgent: true, total: o.total });
  return out.sort((a, b) => +b.urgent - +a.urgent);
}
/** An open task with the name of whoever has it: the person it was given to, or the position that looks after it. */
export type OpenTask = Task & { responsible: string; overdue: boolean };
export async function openTasks(s: Session): Promise<OpenTask[]> {
  const ws = s.workspace, [list, users, emps] = await Promise.all([listTasks(ws, visibleDepartments(s.role)), q<{ id: string; name: string }>('select id, name from hq.users where company_id = $1', [s.companyId]), q<{ id: string; name: string }>('select id, name from hq.employees where workspace = $1', [ws])]);
  return list.filter((t) => t.status !== 'completed').map((t) => ({
    ...t, overdue: t.status !== 'needs_approval' && (t.rule === 'order-delay' || (!!t.due_at && new Date(t.due_at) < new Date())),
    responsible: t.status === 'needs_approval' ? 'the owner, to decide' : (t.for_user && users.find((u) => u.id === t.for_user)?.name) || emps.find((e) => e.id === t.assignee)?.name || 'nobody yet',
  }));
}

/* ---------- everything the owner opens the day with ---------- */

export async function overviewView(s: Session) {
  const ws = s.workspace, from = dayStart(new Date()), src = await sources(s), sl = src('salla'), wa = src('whatsapp'), pii = can(s.role, 'orders.customers');
  const [bl, today, tasks, team, counts, latest, attention, waiting, fresh, report] = await Promise.all([
    backlog(ws), metrics(ws, from, new Date()), can(s.role, 'tasks.read') ? openTasks(s) : [], teamWork(s, from),
    known(sl) ? one<{ review: number; progress: number; done: number }>(`select count(*) filter (where stage = 'new')::int as review, count(*) filter (where stage = 'in_progress')::int as progress, count(*) filter (where stage = 'completed' and completed_at >= $2::timestamptz)::int as done from hq.orders where workspace = $1`, [ws, from.toISOString()]) : null,
    known(sl) ? q<{ id: string; reference: string; stage: string; status_name: string; total: number; currency: string; customer_name: string | null; created_at: string }>(`select id, reference, stage, status_name, total::float8 as total, currency, customer_name, created_at from hq.orders where workspace = $1 and created_at >= $2::timestamptz order by created_at desc limit 5`, [ws, from.toISOString()]) : null,
    known(sl) ? ordersNeedingAttention(s) : null,
    known(wa) ? q<{ id: string; name: string | null; since: string; preview: string | null; escalated: boolean }>(`select id, customer_name as name, waiting_since as since, preview, escalated from hq.conversations where workspace = $1 and waiting_since is not null and status <> 'closed' order by waiting_since limit 5`, [ws]) : null,
    known(wa) ? one<{ n: number }>(`select count(*)::int as n from hq.conversations c where workspace = $1 and exists (select 1 from hq.messages m where m.workspace = c.workspace and m.conversation_id = c.id and m.at >= $2::timestamptz and m.direction = 'in') and not exists (select 1 from hq.messages m where m.workspace = c.workspace and m.conversation_id = c.id and m.at < $2::timestamptz)`, [ws, from.toISOString()]) : null,
    can(s.role, 'reports.read') ? one<{ id: string; period_start: string; data: ReportData; narrative: string | null; created_at: string }>(`select id, period_start, data, narrative, created_at from hq.reports where workspace = $1 and kind = 'daily' and data->>'partial' = 'false' order by period_start desc limit 1`, [ws]) : null,
  ]);
  const wait = can(s.role, 'approvals.decide') ? tasks.filter((t) => t.status === 'needs_approval') : [], late = tasks.filter((t) => t.overdue);
  return {
    from: from.toISOString(), approvals: { count: wait.length, items: wait.slice(0, 5) as Task[] }, late: { count: late.length, items: late.slice(0, 5).map(({ id, title, responsible, due_at, priority }) => ({ id, title, responsible, due_at, priority })) },
    orders: { ...sl, today: known(sl) ? today.orders.total : null, sales: known(sl) ? today.orders.sales : null, toReview: counts?.review ?? null, inProgress: counts?.progress ?? null, completedToday: counts?.done ?? null, late: known(sl) ? bl.delayed : null,
      latest: latest?.map((o) => ({ ...o, customer_name: pii ? o.customer_name : null })) ?? null, attention: attention?.slice(0, 5) ?? null, attentionCount: attention?.length ?? null },
    messages: { ...wa, today: known(wa) ? today.whatsapp.incoming : null, waiting: known(wa) ? bl.unanswered : null, longestWaitSeconds: known(wa) ? bl.longestWaitSeconds : null, newConversations: fresh?.n ?? null, items: waiting },
    team, report: report ? { id: report.id, day: report.period_start, narrative: report.narrative, written: report.created_at, lines: report.data.sections.flatMap((x) => x.lines.filter((l) => l.raw !== null).slice(0, 2).map((l) => ({ label: l.label, value: l.value, section: x.title }))).slice(0, 6), achievements: report.data.achievements.slice(0, 3), priorities: report.data.priorities.slice(0, 3) } : null,
  };
}
