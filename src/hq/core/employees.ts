import { q } from '../db/client';
import { workspaceOf } from '../workspace';
import { delayedOrders } from '../agents/rules';
import type { EmployeeState, Provider, Workspace } from '../types';
import { ROSTER, rosterById } from './roster';
import { getSettings } from './settings';

export async function ensureWorkspace(ws: Workspace) {
  for (const r of ROSTER) await q('insert into hq.employees (workspace, id, name, role) values ($1,$2,$3,$4) on conflict do nothing', [ws, r.id, r.name, r.role]);
  for (const p of ['salla', 'whatsapp', 'tiktok']) await q('insert into hq.integrations (workspace, provider) values ($1,$2) on conflict do nothing', [ws, p]);
}

/** Gives a company its two workspaces and puts the owner in the owner's chair. */
export async function furnish(company: string, ownerId: string, ownerName: string) {
  for (const mode of ['live', 'demo'] as const) {
    const ws = workspaceOf(company, mode);
    await ensureWorkspace(ws);
    await q(`update hq.employees set user_id = $2::uuid, name = $3 where workspace = $1 and id = 'ceo'`, [ws, ownerId, ownerName]);
  }
}

export interface StateFacts {
  kind: 'agent' | 'person';
  /** Person: seen in the last 5 minutes. Agent: its integration (if any) is connected. */
  present: boolean;
  integrationError: boolean;
  meetingRunning: boolean;
  running: boolean;
  inProgress: number;
  needsApproval: number;
  /** `live`: something happened on their platform in the last minutes. `open`: work is waiting there. */
  active?: 'live' | 'open' | null;
}

type InboxKind = 'replying' | 'incoming' | 'waiting' | 'unresolved' | 'answered';
type OrderKind = 'reviewing' | 'executing' | 'late' | 'completed';
/** `label` is short enough to stand above a character; `text` is the full sentence. */
export interface EmployeeActivity { from: 'whatsapp' | 'salla'; kind: InboxKind | OrderKind; label: string; text: string }
const JUST = 3 * 60_000, many = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** What is happening in an inbox, from stored messages only. */
export function inboxActivity(f: { lastIn: number | null; lastOut: number | null; unanswered: number; overdue: number; escalated: number; answered?: number; now: number }): EmployeeActivity | null {
  const is = (kind: InboxKind, label: string, text: string) => ({ from: 'whatsapp' as const, kind, label, text });
  if (f.lastOut && f.now - f.lastOut < JUST) return is('replying', 'Replying', `A customer was just answered${f.unanswered ? `; ${f.unanswered} more waiting` : ''}`);
  if (f.unanswered && f.lastIn && f.now - f.lastIn < JUST) return is('incoming', 'New message', `A message just arrived; ${many(f.unanswered, 'customer')} waiting`);
  if (f.overdue || f.escalated) return is('unresolved', `${Math.max(f.overdue, f.escalated)} unresolved`, [f.overdue && `${many(f.overdue, 'conversation')} past the reply target`, f.escalated && `${many(f.escalated, 'escalated case')} open`].filter(Boolean).join(', '));
  if (f.unanswered) return is('waiting', `${f.unanswered} to answer`, `${many(f.unanswered, 'customer')} waiting for a reply`);
  return f.answered ? is('answered', 'All answered', `Waiting to hear back from ${many(f.answered, 'customer')}`) : null;
}
/** What is happening with the orders, as Salla last reported them. */
export function orderActivity(f: { review: number; progress: number; late: number; completedAt: number | null; now: number }): EmployeeActivity | null {
  const is = (kind: OrderKind, label: string, text: string) => ({ from: 'salla' as const, kind, label, text });
  if (f.completedAt && f.now - f.completedAt < JUST) return is('completed', 'Completed', 'An order was just completed');
  const counts = [f.review && `${many(f.review, 'order')} to review`, f.progress && `${f.progress} in progress`].filter(Boolean).join(', ');
  if (f.late) return is('late', `${f.late} late`, `${many(f.late, 'late order')}. ${counts}`);
  return f.review ? is('reviewing', `${f.review} to review`, counts) : f.progress ? is('executing', `${f.progress} in progress`, `${many(f.progress, 'order')} in progress`) : null;
}

/** The only place an employee's state is decided. Animations read this and nothing else. */
export function deriveState(f: StateFacts): EmployeeState {
  if (f.kind === 'agent' && f.integrationError) return 'blocked';
  if (!f.present) return 'offline';
  if (f.meetingRunning) return 'in_meeting';
  if (f.running || f.inProgress > 0 || f.active === 'live') return 'working';
  if (f.needsApproval > 0) return 'needs_approval';
  if (f.active) return 'working';
  return 'available';
}

export interface EmployeeView {
  id: string; name: string; role: string; department: string; room: string; kind: 'agent' | 'person';
  state: EmployeeState; stateReason: string; activity: EmployeeActivity | null; linkedUser: string | null;
  currentTask: { id: string; number: number; title: string; started_at: string | null } | null;
  open: number; needsApproval: number; completed7d: number; lastRunAt: string | null;
}

export async function listEmployees(ws: Workspace): Promise<EmployeeView[]> {
  const set = await getSettings(ws);
  const [emps, integ, tasks, runs, meeting, inbox, sent, orders, late] = await Promise.all([
    q<{ id: string; name: string; role: string; user_id: string | null; user_name: string | null; present: boolean }>(
      `select e.id, e.name, e.role, e.user_id, u.name as user_name,
        exists (select 1 from hq.sessions s where s.user_id = e.user_id and s.workspace = e.workspace and s.last_seen_at > now() - interval '5 minutes') as present
       from hq.employees e left join hq.users u on u.id = e.user_id where e.workspace = $1`, [ws]),
    q<{ provider: Provider; status: string }>('select provider, status from hq.integrations where workspace = $1', [ws]),
    q<{ assignee: string; open: number; in_progress: number; needs: number; done: number; current: EmployeeView['currentTask'] }>(
      `select assignee, count(*) filter (where status <> 'completed')::int as open,
        -- A task given to someone with an account is that person's work, not the agent's.
        count(*) filter (where status = 'in_progress' and (for_user is null or exists (select 1 from hq.employees e where e.workspace = tasks.workspace and e.id = tasks.assignee and e.user_id = tasks.for_user)))::int as in_progress,
        count(*) filter (where status = 'needs_approval')::int as needs,
        count(*) filter (where status = 'completed' and completed_at > now() - interval '7 days')::int as done,
        (array_agg(json_build_object('id', id, 'number', number, 'title', title, 'started_at', started_at) order by started_at desc) filter (where status = 'in_progress'))[1] as current
       from hq.tasks where workspace = $1 and assignee is not null group by assignee`, [ws]),
    q<{ employee_id: string; running: boolean; at: string }>(
      `select distinct on (employee_id) employee_id, status = 'running' and started_at > now() - interval '5 minutes' as running, started_at as at
       from hq.agent_runs where workspace = $1 order by employee_id, started_at desc`, [ws]),
    q(`select 1 from hq.meetings where workspace = $1 and status = 'running' limit 1`, [ws]),
    q<{ who: string | null; answered: number; unanswered: number; overdue: number; escalated: number; last_in: string | null }>(`select assigned_to as who, count(*) filter (where waiting_since is null and last_out_at is not null)::int as answered, count(*) filter (where waiting_since is not null)::int as unanswered, count(*) filter (where waiting_since < now() - make_interval(mins => $2::int))::int as overdue, count(*) filter (where escalated)::int as escalated, max(last_in_at) filter (where waiting_since is not null) as last_in
       from hq.conversations where workspace = $1 and status <> 'closed' group by 1`, [ws, set.replyMinutes]),
    q<{ who: string | null; at: string }>(`select sent_by as who, max(at) as at from hq.messages where workspace = $1 and direction = 'out' and at > now() - interval '10 minutes' and status <> 'failed' group by 1`, [ws]),
    q<{ who: string | null; review: number; progress: number; completed_at: string | null }>(`select w.assignee_user as who, count(*) filter (where o.stage = 'new')::int as review, count(*) filter (where o.stage = 'in_progress')::int as progress, max(o.completed_at) filter (where o.stage = 'completed') as completed_at
       from hq.orders o left join hq.order_work w on w.workspace = o.workspace and w.order_id = o.id where o.workspace = $1 and (o.stage in ('new','in_progress') or o.completed_at > now() - interval '10 minutes') group by 1`, [ws]),
    delayedOrders(ws, set),
  ]);
  const statusOf = (p?: Provider) => integ.find((i) => i.provider === p)?.status;
  const time = (v: (string | null)[]) => { const t = v.filter(Boolean).map((x) => new Date(x!).getTime()); return t.length ? Math.max(...t) : null; }, total = (v: number[]) => v.reduce((a, b) => a + b, 0), now = Date.now();
  /** Without a person: the whole platform. With one: only what is assigned to, or was done by, them. */
  const inboxOf = (name?: string) => { const c = inbox.filter((x) => name === undefined || x.who === name), o = sent.filter((x) => name === undefined || x.who === name); return inboxActivity({ now, answered: total(c.map((x) => x.answered)), lastIn: time(c.map((x) => x.last_in)), lastOut: time(o.map((x) => x.at)), unanswered: total(c.map((x) => x.unanswered)), overdue: total(c.map((x) => x.overdue)), escalated: total(c.map((x) => x.escalated)) }); };
  const ordersOf = (user?: string) => { const o = orders.filter((x) => user === undefined || x.who === user); return orderActivity({ now, review: total(o.map((x) => x.review)), progress: total(o.map((x) => x.progress)), late: late.filter((x) => user === undefined || x.assignee_user === user).length, completedAt: time(o.map((x) => x.completed_at)) }); };
  /** Work that waits for the person comes before work that waits for a customer. */
  const personal = (a: EmployeeActivity | null, b: EmployeeActivity | null) => (a && (a.kind !== 'answered' || !b) ? a : b);
  return ROSTER.map((r) => {
    const e = emps.find((x) => x.id === r.id);
    const t = tasks.find((x) => x.assignee === r.id);
    const run = runs.find((x) => x.employee_id === r.id);
    const st = statusOf(r.integration);
    const present = r.kind === 'person' ? !!e?.present : !r.integration || st === 'connected';
    const activity = !present ? null : r.kind === 'person' ? personal(inboxOf(e!.user_name!), ordersOf(e!.user_id!)) : r.id === 'support' ? inboxOf() : r.id === 'salla' ? ordersOf() : null;
    const facts: StateFacts = {
      active: activity && (['replying', 'incoming', 'completed'].includes(activity.kind) ? 'live' : activity.kind === 'answered' ? null : 'open'),
      kind: r.kind,
      present,
      integrationError: !!r.integration && r.id !== 'finance' && st === 'error',
      meetingRunning: meeting.length > 0, running: !!run?.running, inProgress: t?.in_progress ?? 0, needsApproval: t?.needs ?? 0,
    };
    const state = deriveState(facts);
    const reason: Record<EmployeeState, string> = {
      blocked: `The ${r.integration ?? ''} connection is failing`,
      offline: r.kind === 'person' ? (e?.user_id ? 'Not signed in right now' : 'No account is linked to this position yet') : `${r.integration} is not connected`,
      in_meeting: 'A company meeting is running',
      working: activity?.text ?? (t?.current ? `Working on #${t.current.number}` : 'Running a check'),
      needs_approval: `${facts.needsApproval} ${facts.needsApproval === 1 ? 'item is' : 'items are'} waiting for the owner`,
      available: activity?.text ?? 'Nothing in progress',
    };
    return {
      id: r.id, name: e?.name ?? r.name, role: rosterById[r.id].role, department: r.department, room: r.room, kind: r.kind, state,
      stateReason: reason[state], activity, linkedUser: e?.user_name ?? null, currentTask: t?.current ?? null, open: t?.open ?? 0,
      needsApproval: t?.needs ?? 0, completed7d: t?.done ?? 0, lastRunAt: run?.at ?? null,
    };
  });
}
