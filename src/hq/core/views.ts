import { one, q } from '../db/client';
import { delayedOrders, delayLimit, median, pendingPayments, type VideoRow } from '../agents/rules';
import { missingScopes } from '../integrations/tiktok';
import { WINDOW_FROM, windowOpen } from '../integrations/whatsapp';
import { CREDENTIAL_FIELDS, credentials, missingCredentials, type IntegrationRow } from '../integrations/store';
import { aiReady, type AiHealth } from '../reports/ai';
import { backlog, baseline, metrics, type Metrics } from '../reports/metrics';
import { change } from '../reports/report';
import type { Provider, Task, Workspace } from '../types';
import type { Session } from './auth';
import { listEmployees } from './employees';
import { can, visibleDepartments } from './permissions';
import { getSettings } from './settings';
import { listTasks } from './tasks';
import { DAY, dayKey, dayStart, monthStart, periodFor } from './time';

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
    freshness: !latest ? 'none' : r.status === 'connected' && (ws === 'demo' || age <= STALE_MIN[r.provider]) ? 'live' : 'stale', error: r.last_error, errorAt: r.last_error_at,
  };
}
export const integrationRows = (ws: Workspace) => q<IntegrationRow>('select * from hq.integrations where workspace = $1 order by provider', [ws]);

export async function stateView(s: Session) {
  const ws = s.workspace, p = periodFor('daily', new Date());
  const [employees, rows, cur, prev, tasks, bl, meeting] = await Promise.all([
    listEmployees(ws), integrationRows(ws), metrics(ws, p.from, p.to), baseline(ws, p.prevFrom, p.prevTo),
    can(s.role, 'tasks.read') ? listTasks(ws, visibleDepartments(s.role), 60) : [], backlog(ws),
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
  const names = can(s.role, 'tasks.read') ? employees : employees.map((e) => ({ ...e, currentTask: null }));
  return {
    user: { name: s.name, email: s.email, role: s.role }, workspace: ws, now: new Date().toISOString(), aiReady: aiReady(), employees: names, integrations, meeting,
    stats: {
      orders: stat(can(s.role, 'orders.read'), 'salla', cur.orders.total, prev.orders.total),
      messages: stat(can(s.role, 'whatsapp.read'), 'whatsapp', cur.whatsapp.incoming, prev.whatsapp.incoming),
      views: stat(can(s.role, 'social.read'), 'tiktok', cur.tiktok.views, null),
      responseRate: stat(can(s.role, 'whatsapp.read'), 'whatsapp', cur.whatsapp.rate, prev.whatsapp.rate),
    },
    counts: { open: open.length, approvals: can(s.role, 'approvals.decide') ? bl.approvals : 0, unanswered: can(s.role, 'whatsapp.read') && has('whatsapp') ? bl.unanswered : null, delayed: can(s.role, 'orders.read') && has('salla') ? bl.delayed : null },
    pending: open.slice(0, 4).map((t) => ({ id: t.id, number: t.number, title: t.title, priority: t.priority, status: t.status, created_at: t.created_at, department: t.department })),
  };
}

const compare = async (ws: Workspace) => {
  const now = new Date();
  const out = {} as Record<'daily' | 'weekly' | 'monthly', { cur: Metrics; prev: Metrics }>;
  await Promise.all((['daily', 'weekly', 'monthly'] as const).map(async (k) => {
    const p = periodFor(k, now);
    const [cur, prev] = await Promise.all([metrics(ws, p.from, p.to), baseline(ws, p.prevFrom, p.prevTo)]);
    out[k] = { cur, prev };
  }));
  return out;
};
const daysBack = (n: number) => Array.from({ length: n }, (_, i) => dayKey(new Date(Date.now() - (n - 1 - i) * DAY)));
const local = (col: string) => `to_char((${col} + interval '3 hours') at time zone 'UTC', 'YYYY-MM-DD')`;

async function salla(s: Session, sp: URLSearchParams) {
  const ws = s.workspace, set = await getSettings(ws), pii = can(s.role, 'orders.customers');
  const stage = sp.get('stage'), search = sp.get('q')?.trim() || null, since = dayStart(new Date(Date.now() - 29 * DAY)).toISOString();
  const [cmp, stages, trend, top, low, orders, late, unpaid] = await Promise.all([
    compare(ws),
    q<{ stage: string; n: number }>('select stage, count(*)::int as n from hq.orders where workspace = $1 group by stage', [ws]),
    q<{ day: string; orders: number; sales: number }>(`select ${local('created_at')} as day, count(*)::int as orders, coalesce(sum(total) filter (where stage not in ('awaiting_payment','cancelled')),0)::float8 as sales from hq.orders where workspace = $1 and created_at >= $2::timestamptz group by 1`, [ws, since]),
    q(`select i->>'name' as name, sum((i->>'quantity')::float8)::int as units, count(distinct o.id)::int as orders, case when count(*) = count(i->>'total') then sum((i->>'total')::float8)::float8 end as sales from hq.orders o, jsonb_array_elements(o.items) i
       where o.workspace = $1 and o.created_at >= $2::timestamptz and o.stage not in ('awaiting_payment','cancelled') group by 1 order by units desc limit 8`, [ws, since]),
    q(`select id, name, sku, price::float8 as price, currency, quantity, unlimited, status, sold, url from hq.products where workspace = $1 order by unlimited, quantity nulls last limit 200`, [ws]),
    q<Record<string, unknown>>(`select id, reference, status_slug, status_name, stage, total::float8 as total, currency, customer_name, customer_phone, city, items, shipping_status, payment_method, refunded::float8 as refunded, created_at, status_since from hq.orders
       where workspace = $1 and ($2::text is null or stage = $2) and ($3::text is null or reference ilike '%'||$3||'%' or customer_name ilike '%'||$3||'%') order by created_at desc limit 80`, [ws, stage, pii ? search : search?.replace(/\D/g, '') || null]),
    delayedOrders(ws, set), pendingPayments(ws, set),
  ]);
  const payIds = new Map(unpaid.map((o) => [o.id, o.hours]));
  const lateIds = new Map(late.map((o) => [o.id, o.hours]));
  return {
    compare: cmp, stages: Object.fromEntries(stages.map((x) => [x.stage, x.n])), delayed: late.length, payments: { confirm: unpaid.filter((o) => o.slug === 'waiting_for_payment_confirmation').length, unpaid: unpaid.filter((o) => o.slug !== 'waiting_for_payment_confirmation').length }, delayLimits: delayLimit(set), lowStock: set.lowStock,
    trend: daysBack(30).map((d) => ({ day: d, orders: 0, sales: 0, ...trend.find((t) => t.day === d) })), top, products: low,
    orders: orders.map((o) => ({ ...o, ...(pii ? {} : { customer_name: null, customer_phone: null, city: null }), delayedHours: lateIds.get(o.id as string) ?? null, paymentHours: payIds.get(o.id as string) ?? null })), canRequest: can(s.role, 'orders.write'), pii,
  };
}

async function whatsapp(s: Session, sp: URLSearchParams) {
  const ws = s.workspace, set = await getSettings(ws), f = sp.get('filter') ?? 'all', search = sp.get('q')?.trim() || null, limit = Math.min(1000, Number(sp.get('limit')) || 60), since = dayStart(new Date(Date.now() - 13 * DAY)).toISOString();
  const where = { all: 'true', unanswered: `c.waiting_since is not null and c.status <> 'closed'`, waiting: `c.waiting_since < now() - make_interval(mins => $2::int) and c.status <> 'closed'`, in_progress: `c.status = 'in_progress' and c.waiting_since is null`, closed: `c.status = 'closed'`, escalated: `c.escalated and c.status <> 'closed'`, mine: `c.assigned_to = $5 and c.status <> 'closed'` }[f] ?? 'true';
  const [cmp, c, trend, perf, list] = await Promise.all([
    compare(ws),
    one<Record<string, number | null>>(`select count(*) filter (where status <> 'closed')::int as open, count(*) filter (where status = 'closed')::int as closed, count(*) filter (where status <> 'closed' and waiting_since is not null)::int as unanswered,
       count(*) filter (where status <> 'closed' and waiting_since < now() - make_interval(mins => $2::int))::int as overdue, count(*) filter (where escalated and status <> 'closed')::int as escalated,
       max(extract(epoch from now() - waiting_since)) filter (where status <> 'closed')::float8 as longest from hq.conversations where workspace = $1`, [ws, set.replyMinutes]),
    q<{ day: string; incoming: number; outgoing: number; conversations: number }>(`select ${local('at')} as day, count(*) filter (where direction='in')::int as incoming, count(*) filter (where direction='out')::int as outgoing, count(distinct conversation_id) filter (where direction='in')::int as conversations from hq.messages where workspace = $1 and at >= $2::timestamptz group by 1`, [ws, since]),
    q(`with t as (select answered_by, count(*)::int as handled, avg(extract(epoch from answered_at - started_at))::float8 as avg from hq.response_turns where workspace = $1 and answered_at is not null and answered_by <> 'closed' and started_at > now() - interval '30 days' group by 1),
        a as (select assigned_to, count(*)::int as assigned, count(*) filter (where waiting_since is not null)::int as waiting from hq.conversations where workspace = $1 and status <> 'closed' and assigned_to is not null group by 1)
       select coalesce(t.answered_by, a.assigned_to) as name, coalesce(t.handled,0) as handled, t.avg, coalesce(a.assigned,0) as assigned, coalesce(a.waiting,0) as waiting from t full join a on a.assigned_to = t.answered_by order by handled desc`, [ws]),
    q(`select c.id, c.customer_name, c.customer_phone, c.username, c.status, c.escalated, c.assigned_to, c.waiting_since, c.last_in_at, c.last_out_at, c.preview from hq.conversations c where c.workspace = $1 and $2::int is not null and $5::text is not null and ${where}
         and ($3::text is null or c.customer_name ilike '%'||$3||'%' or c.username ilike '%'||$3||'%' or c.customer_phone like '%'||nullif(regexp_replace($3, '\\D', '', 'g'), '')||'%' or exists (select 1 from hq.messages m where m.workspace = c.workspace and m.conversation_id = c.id and m.body ilike '%'||$3||'%'))
       order by c.waiting_since is null, c.waiting_since, greatest(c.last_in_at, c.last_out_at) desc limit $4::int`, [ws, set.replyMinutes, search, limit + 1, s.name]),
  ]);
  const people = await q<{ name: string }>(`select name from hq.users where active and role in ('owner','manager','support') order by name`);
  return { compare: cmp, now: c, trend: daysBack(14).map((d) => ({ day: d, incoming: 0, outgoing: 0, conversations: 0, ...trend.find((t) => t.day === d) })), performance: perf, conversations: list.slice(0, limit), more: list.length > limit, replyMinutes: set.replyMinutes, people: people.map((p) => p.name), canReply: can(s.role, 'whatsapp.reply') };
}

export async function conversationView(s: Session, id: string, limit = 100) {
  const [c, m, orders] = await Promise.all([
    one<Record<string, unknown>>(`select c.*, ${WINDOW_FROM} as window_from from hq.conversations c where c.workspace = $1 and c.id = $2`, [s.workspace, id]),
    q(`select x.id, x.direction, x.type, x.body, x.status, x.error, x.sent_by, x.at, x.historic, case when f.message_id is not null then json_build_object('mime', f.mime, 'filename', f.filename, 'voice', f.voice, 'state', f.state, 'size', f.size) end as media
       from (select * from hq.messages where workspace = $1 and conversation_id = $2 order by at desc, id limit $3::int) x left join hq.media f on f.workspace = x.workspace and f.message_id = x.id order by x.at, x.id`, [s.workspace, id, limit + 1]),
    can(s.role, 'orders.read') ? q(`select o.id, o.reference, o.status_name, o.total::float8 as total, o.currency, o.created_at from hq.orders o join hq.conversations c on c.workspace = o.workspace and c.id = $2 and c.customer_phone = o.customer_phone where o.workspace = $1 order by o.created_at desc limit 5`, [s.workspace, id]) : [],
  ]);
  return c ? { conversation: c, messages: m.slice(-limit), more: m.length > limit, orders, windowOpen: windowOpen(c.window_from as string | null) } : null;
}

async function social(s: Session) {
  const ws = s.workspace;
  const [cmp, videos, snaps, row] = await Promise.all([
    compare(ws),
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
    ideas: contentIdeas(ranked, mid), missingScopes: row?.connected_at && ws === 'live' ? missingScopes(row.scopes) : [],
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
    compare(ws), q(`select id, category, amount::float8 as amount, note, to_char(spent_on,'YYYY-MM-DD') as spent_on, created_by from hq.expenses where workspace = $1 order by spent_on desc, created_at desc limit 60`, [ws]),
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
  const [rows, set, users, emps, audit, ai] = await Promise.all([
    integrationRows(ws), getSettings(ws), q('select id, email, name, role, active, created_at from hq.users order by created_at'), q('select id, name, role, user_id from hq.employees where workspace = $1', [ws]),
    q('select actor, action, target, at from hq.audit_log where workspace = $1 order by at desc limit 60', [ws]),
    one<{ value: AiHealth }>(`select value from hq.settings where workspace = 'live' and key = 'ai'`),
  ]);
  const held = await q<{ key: string; value: { name: string; waiting?: { id: string; name: string } } }>(`select key, value from hq.settings where workspace = $1 and key like 'holder:%'`, [ws]);
  return {
    settings: set, users, employees: emps, audit, aiReady: aiReady(), aiHealth: ai?.value ?? null, origin,
    integrations: rows.map((r) => {
      const c = credentials(r), h = held.find((x) => x.key === `holder:${r.provider}`)?.value;
      return {
        previous: h?.waiting ? { from: h.name, to: h.waiting.name, id: h.waiting.id } : null,
        ...viewIntegration(r, ws), webhooks: r.account.webhooks ?? null, phoneApp: r.account.phoneApp ?? null, partner: !!c.deliveryKey, importAsked: r.account.importAsked ?? null, importProgress: r.account.importProgress ?? null, historyDone: r.provider === 'salla' ? (r.cursor as { backfillDone?: boolean }).backfillDone ?? false : null, missing: ws === 'live' ? missingCredentials(r) : [], scopes: r.scopes, missingScopes: r.provider === 'tiktok' && r.connected_at && ws === 'live' ? missingScopes(r.scopes) : [], tokenExpires: r.token_expires_at,
        // Secrets are write-only: the browser learns whether one is set, never its value.
        fields: CREDENTIAL_FIELDS[r.provider].map((f) => ({ key: f.key, label: f.label, hint: f.hint, secret: f.secret, set: !!c[f.key], fromEnv: !!process.env[f.env]?.trim(), env: f.env, value: f.secret ? null : c[f.key] ?? null })),
      };
    }),
  };
}

export const DEPT_VIEWS = {
  salla: { perm: 'orders.read', get: salla }, whatsapp: { perm: 'whatsapp.read', get: whatsapp }, social: { perm: 'social.read', get: social }, creative: { perm: 'tasks.read', get: async (s: Session) => ({ ...(can(s.role, 'social.read') ? await social(s) : { ideas: [], best: [] }), tasks: (await boardView(s)).tasks.filter((t) => t.department === 'creative') }) },
  finance: { perm: 'finance.read', get: finance }, central: { perm: 'reports.read', get: intelligence }, it: { perm: 'it.read', get: it }, operations: { perm: 'tasks.read', get: boardView },
} as const;
