import { q } from '../db/client';
import type { EmployeeState, Provider, Workspace } from '../types';
import { ROSTER, rosterById } from './roster';

export async function ensureWorkspace(ws: Workspace) {
  for (const r of ROSTER) await q('insert into hq.employees (workspace, id, name, role) values ($1,$2,$3,$4) on conflict do nothing', [ws, r.id, r.name, r.role]);
  for (const p of ['salla', 'whatsapp', 'tiktok']) await q('insert into hq.integrations (workspace, provider) values ($1,$2) on conflict do nothing', [ws, p]);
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
}

/** The only place an employee's state is decided. Animations read this and nothing else. */
export function deriveState(f: StateFacts): EmployeeState {
  if (f.kind === 'agent' && f.integrationError) return 'blocked';
  if (!f.present) return 'offline';
  if (f.meetingRunning) return 'in_meeting';
  if (f.running || f.inProgress > 0) return 'working';
  if (f.needsApproval > 0) return 'needs_approval';
  return 'available';
}

export interface EmployeeView {
  id: string; name: string; role: string; department: string; room: string; kind: 'agent' | 'person';
  state: EmployeeState; stateReason: string; linkedUser: string | null;
  currentTask: { id: string; number: number; title: string; started_at: string | null } | null;
  open: number; needsApproval: number; completed7d: number; lastRunAt: string | null; lastRunSummary: string | null;
}

export async function listEmployees(ws: Workspace): Promise<EmployeeView[]> {
  const [emps, integ, tasks, runs, meeting] = await Promise.all([
    q<{ id: string; name: string; role: string; user_id: string | null; user_name: string | null; present: boolean }>(
      `select e.id, e.name, e.role, e.user_id, u.name as user_name,
        exists (select 1 from hq.sessions s where s.user_id = e.user_id and s.workspace = e.workspace and s.last_seen_at > now() - interval '5 minutes') as present
       from hq.employees e left join hq.users u on u.id = e.user_id where e.workspace = $1`, [ws]),
    q<{ provider: Provider; status: string }>('select provider, status from hq.integrations where workspace = $1', [ws]),
    q<{ assignee: string; open: number; in_progress: number; needs: number; done: number; current: EmployeeView['currentTask'] }>(
      `select assignee, count(*) filter (where status <> 'completed')::int as open,
        count(*) filter (where status = 'in_progress')::int as in_progress,
        count(*) filter (where status = 'needs_approval')::int as needs,
        count(*) filter (where status = 'completed' and completed_at > now() - interval '7 days')::int as done,
        (array_agg(json_build_object('id', id, 'number', number, 'title', title, 'started_at', started_at) order by started_at desc) filter (where status = 'in_progress'))[1] as current
       from hq.tasks where workspace = $1 and assignee is not null group by assignee`, [ws]),
    q<{ employee_id: string; running: boolean; at: string; summary: string | null }>(
      `select distinct on (employee_id) employee_id, status = 'running' and started_at > now() - interval '5 minutes' as running, started_at as at, summary
       from hq.agent_runs where workspace = $1 order by employee_id, started_at desc`, [ws]),
    q(`select 1 from hq.meetings where workspace = $1 and status = 'running' limit 1`, [ws]),
  ]);
  const statusOf = (p?: Provider) => integ.find((i) => i.provider === p)?.status;
  return ROSTER.map((r) => {
    const e = emps.find((x) => x.id === r.id);
    const t = tasks.find((x) => x.assignee === r.id);
    const run = runs.find((x) => x.employee_id === r.id);
    const st = statusOf(r.integration);
    const facts: StateFacts = {
      kind: r.kind,
      present: r.kind === 'person' ? !!e?.present : !r.integration || st === 'connected',
      integrationError: !!r.integration && r.id !== 'finance' && st === 'error',
      meetingRunning: meeting.length > 0, running: !!run?.running, inProgress: t?.in_progress ?? 0, needsApproval: t?.needs ?? 0,
    };
    const state = deriveState(facts);
    const reason: Record<EmployeeState, string> = {
      blocked: `The ${r.integration ?? ''} connection is failing`,
      offline: r.kind === 'person' ? (e?.user_id ? 'Not signed in right now' : 'No account is linked to this position yet') : `${r.integration} is not connected`,
      in_meeting: 'A company meeting is running',
      working: t?.current ? `Working on #${t.current.number}` : 'Running a check',
      needs_approval: `${facts.needsApproval} ${facts.needsApproval === 1 ? 'item is' : 'items are'} waiting for the owner`,
      available: 'Nothing in progress',
    };
    return {
      id: r.id, name: e?.name ?? r.name, role: rosterById[r.id].role, department: r.department, room: r.room, kind: r.kind, state,
      stateReason: reason[state], linkedUser: e?.user_name ?? null, currentTask: t?.current ?? null, open: t?.open ?? 0,
      needsApproval: t?.needs ?? 0, completed7d: t?.done ?? 0, lastRunAt: run?.at ?? null, lastRunSummary: run?.summary ?? null,
    };
  });
}
