import { one, q } from '../db/client';
import type { Approval, Department, Priority, Task, TaskStatus, Workspace } from '../types';
import { publish } from './events';
import { announce } from './notifications';
import { DEPARTMENT_LEAD, rosterById } from './roster';

const COLS = `id, number, title, description, department, assignee, priority, status, source, rule, entity_type, entity_id, approval,
  for_user, due_at, evidence, created_at, updated_at, started_at, completed_at`;

const log = (taskId: string, actor: string, action: string, from: string | null, to: string | null, note?: string | null) =>
  q('insert into hq.task_events (task_id, actor, action, from_status, to_status, note) values ($1,$2,$3,$4,$5,$6)', [taskId, actor, action, from, to, note ?? null]);

export interface NewTask {
  title: string; description?: string; department: Department; assignee?: string | null; priority?: Priority;
  source: string; rule?: string; dedupeKey?: string; entity?: { type: string; id: string };
  approval?: Approval; dueAt?: Date | null; actor: string; forUser?: string | null;
}

/** Records detection, then assigns. Returns null when the same condition already has a task. */
export async function createTask(ws: Workspace, t: NewTask): Promise<Task | null> {
  const row = await one<Task>(
    `insert into hq.tasks (workspace, title, description, department, priority, source, rule, dedupe_key, entity_type, entity_id, approval, due_at, created_by, for_user)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text::jsonb,$12::timestamptz,$13,$14::uuid) on conflict (workspace, dedupe_key) do nothing returning ${COLS}`,
    [ws, t.title, t.description ?? '', t.department, t.priority ?? 'normal', t.source, t.rule ?? null, t.dedupeKey ?? null,
      t.entity?.type ?? null, t.entity?.id ?? null, t.approval ? JSON.stringify(t.approval) : null, t.dueAt?.toISOString() ?? null, t.actor, t.forUser ?? null]);
  if (!row) return null;
  await log(row.id, t.actor, 'detected', null, 'detected', t.description);
  const assignee = t.assignee === undefined ? DEPARTMENT_LEAD[t.department] : t.assignee;
  let out: Task = row;
  if (assignee) out = await setStatus(ws, row.id, 'assigned', 'operations', { assignee, note: `Assigned to ${rosterById[assignee]?.name ?? assignee}` });
  if (t.approval) out = await setStatus(ws, row.id, 'needs_approval', t.actor, { note: t.approval.question });
  else await announce(ws, out);
  await publish(ws, 'tasks', 'employees');
  return out;
}

const NEXT: Record<TaskStatus, TaskStatus[]> = {
  detected: ['assigned', 'in_progress', 'needs_approval', 'completed'],
  assigned: ['in_progress', 'needs_approval', 'completed'],
  in_progress: ['assigned', 'needs_approval', 'completed'],
  needs_approval: ['assigned', 'in_progress', 'completed'],
  completed: ['assigned'],
};
export const canMove = (from: TaskStatus, to: TaskStatus) => NEXT[from].includes(to);

export class TaskError extends Error {}

export async function getTask(ws: Workspace, id: string): Promise<Task> {
  const t = await one<Task>(`select ${COLS} from hq.tasks where workspace = $1 and id = $2::uuid`, [ws, id]);
  if (!t) throw new TaskError('This task no longer exists.');
  return t;
}

export async function setStatus(
  ws: Workspace, id: string, to: TaskStatus, actor: string,
  o: { note?: string; assignee?: string; evidence?: string; approval?: Approval | null; releaseKey?: boolean; from?: TaskStatus } = {},
): Promise<Task> {
  const cur = await getTask(ws, id);
  // `from` claims a step: of two people doing it at the same moment, only one gets it.
  if (o.from && cur.status !== o.from) throw new TaskError('Someone else just changed this task. Reload and try again.');
  if (cur.status !== to && !canMove(cur.status, to)) throw new TaskError(`A task can't go from ${cur.status} to ${to}.`);
  const row = await one<Task>(
    `update hq.tasks set status = $3, assignee = coalesce($4, assignee), evidence = coalesce($5, evidence),
       approval = case when $6::boolean then $7::text::jsonb else approval end,
       started_at = case when $3 = 'in_progress' and started_at is null then now() else started_at end,
       completed_at = case when $3 = 'completed' then now() else null end,
       dedupe_key = case when $8::boolean then null else dedupe_key end, updated_at = now()
     where workspace = $1 and id = $2::uuid and status = $9 returning ${COLS}`,
    [ws, id, to, o.assignee ?? null, o.evidence ?? null, o.approval !== undefined, o.approval ? JSON.stringify(o.approval) : null, !!o.releaseKey, cur.status]);
  if (!row) throw new TaskError('Someone else just changed this task. Reload and try again.');
  await log(id, actor, o.assignee && o.assignee !== cur.assignee ? 'assigned' : to === cur.status ? 'note' : to, cur.status, to, o.note ?? o.evidence);
  if (to === 'needs_approval' && cur.status !== to) await announce(ws, row);
  await publish(ws, 'tasks', 'employees');
  return row;
}

/** Closes tasks whose triggering condition is gone, and lets the same condition raise a new one later. */
export async function clearRule(ws: Workspace, rule: string, stillActive: string[], evidence: string | ((entityId: string, key: string) => Promise<string>), actor: string): Promise<number> {
  const rows = await q<{ id: string; status: TaskStatus; dedupe_key: string; entity_id: string }>(
    `select id, status, dedupe_key, entity_id from hq.tasks where workspace = $1 and rule = $2 and dedupe_key is not null`, [ws, rule]);
  const keep = new Set(stillActive);
  let n = 0;
  for (const r of rows) {
    if (keep.has(r.dedupe_key)) continue;
    if (r.status === 'completed') await q('update hq.tasks set dedupe_key = null where id = $1::uuid', [r.id]);
    else { await setStatus(ws, r.id, 'completed', actor, { evidence: typeof evidence === 'string' ? evidence : await evidence(r.entity_id, r.dedupe_key), releaseKey: true }); n++; }
  }
  return n;
}

export const taskEvents = (id: string) =>
  q('select actor, action, from_status, to_status, note, at from hq.task_events where task_id = $1::uuid order by at, id', [id]);

export async function listTasks(ws: Workspace, departments: string[] | null, limit = 300): Promise<Task[]> {
  return q<Task>(
    `select ${COLS} from hq.tasks where workspace = $1 and ($2::text is null or department = any(string_to_array($2, ',')))
     and (status <> 'completed' or completed_at > now() - interval '30 days')
     order by status = 'completed', case priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, created_at desc limit $3::int`,
    [ws, departments ? departments.join(',') : null, limit]);
}
