import { z } from 'zod';
import { one, q } from '../db/client';
import type { Permission, Task, Workspace } from '../types';
import { companyOf, workspaceOf } from '../workspace';
import type { Session } from './auth';
import { publish } from './events';
import { can, visibleDepartments } from './permissions';

/**
 * What people are told about. A notification always points at a task or a report that exists, so it is announced once,
 * goes quiet when the work is done, and nobody is told about something their role can't open.
 */
export const KINDS = ['approval', 'new_order', 'unanswered', 'late', 'low_stock', 'system', 'report'] as const;
export type Kind = (typeof KINDS)[number];
const NEEDS: Record<Kind, Permission> = { approval: 'approvals.decide', new_order: 'orders.write', unanswered: 'whatsapp.read', late: 'tasks.read', low_stock: 'orders.write', system: 'it.read', report: 'reports.read' };
export const mayHear = (role: Session['role'], k: Kind) => can(role, NEEDS[k]);

/* ---------- raised by the same code that opens the work ---------- */

function kindOf(t: Task): Kind | null {
  if (t.status === 'needs_approval') return 'approval';
  if (t.rule === 'order-review') return 'new_order';
  if (t.rule === 'wa-unanswered') return 'unanswered';
  if (t.rule === 'order-delay' || (t.rule === 'order-payment' && t.priority === 'high')) return 'late';
  if (t.rule === 'low-stock') return 'low_stock';
  return t.department === 'it' && t.priority === 'urgent' ? 'system' : null;
}
/** Called when a task opens or starts to wait for a decision. */
export async function announce(ws: Workspace, t: Task) {
  const kind = kindOf(t);
  if (!kind) return;
  // An order from before the last day was found by a synchronisation. It is work, but it is not news.
  if (kind === 'new_order' && !(await one(`select 1 from hq.orders where workspace = $1 and id = $2 and created_at > now() - interval '1 day'`, [ws, t.entity_id]))) return;
  await put(ws, kind, t.id);
}
async function put(ws: Workspace, kind: Kind, taskId: string) {
  const n = await one<{ id: string }>(`insert into hq.notifications (workspace, kind, task_id) values ($1,$2,$3::uuid) on conflict (workspace, task_id, kind) do update set at = now(), pushed_at = null returning id`, [ws, kind, taskId]);
  await q('delete from hq.notification_reads where workspace = $1 and notification_id = $2::uuid', [ws, n!.id]); // asked again, so it is new again
}
/** Tasks whose date has passed. Orders and waiting customers have their own rules, which speak first. */
export async function checkOverdue(ws: Workspace) {
  const rows = await q<{ id: string }>(`select id from hq.tasks t where workspace = $1 and status not in ('completed','needs_approval') and due_at < now() and coalesce(rule,'') not in ('order-review','order-work')
    and not exists (select 1 from hq.notifications n where n.workspace = t.workspace and n.task_id = t.id) limit 200`, [ws]);
  for (const r of rows) await put(ws, 'late', r.id);
  if (rows.length) await publish(ws, 'notifications');
  return rows.length;
}
export async function reportReady(ws: Workspace, reportId: string, title: string) {
  await q(`insert into hq.notifications (workspace, kind, report_id, title) values ($1,'report',$2::uuid,$3) on conflict (workspace, report_id) do nothing`, [ws, reportId, title]);
  await publish(ws, 'notifications');
}
export const tidyNotifications = (ws: Workspace) => q(`delete from hq.notifications n where workspace = $1 and at < now() - interval '60 days' and not exists (select 1 from hq.tasks t where t.id = n.task_id and t.status <> 'completed')`, [ws]);

/* ---------- each person's own choices ---------- */

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const Level = z.enum(['off', 'list', 'alert']);
export const PrefsInput = z.object({ kinds: z.partialRecord(z.enum(KINDS), Level).optional(), quiet: z.object({ on: z.boolean(), from: clock, to: clock }).partial().optional() });
export interface Prefs { kinds: Record<Kind, z.infer<typeof Level>>; quiet: { on: boolean; from: string; to: string } }
const DEFAULTS: Prefs = { kinds: { approval: 'alert', new_order: 'alert', unanswered: 'alert', late: 'alert', low_stock: 'list', system: 'alert', report: 'list' }, quiet: { on: false, from: '22:00', to: '07:00' } };

const home = (s: Session) => workspaceOf(companyOf(s.workspace), 'live'); // one set of choices for both workspaces
export async function getPrefs(s: Session): Promise<Prefs> {
  const r = await one<{ prefs: unknown }>('select prefs from hq.notification_prefs where workspace = $1 and user_id = $2::uuid', [home(s), s.userId]), p = PrefsInput.safeParse(r?.prefs ?? {});
  return { kinds: { ...DEFAULTS.kinds, ...(p.data?.kinds ?? {}) }, quiet: { ...DEFAULTS.quiet, ...(p.data?.quiet ?? {}) } };
}
export async function savePrefs(s: Session, i: z.infer<typeof PrefsInput>) {
  const now = await getPrefs(s), next: Prefs = { kinds: { ...now.kinds, ...i.kinds }, quiet: { ...now.quiet, ...i.quiet } };
  await q(`insert into hq.notification_prefs (workspace, user_id, prefs) values ($1,$2::uuid,$3::text::jsonb) on conflict (workspace, user_id) do update set prefs = excluded.prefs`, [home(s), s.userId, JSON.stringify(next)]);
  await publish(s.workspace, 'notifications');
}
/** Riyadh time. From 22:00 to 07:00 crosses midnight. */
export function isQuiet(x: Prefs['quiet'], at = new Date()): boolean {
  if (!x.on) return false;
  const t = new Date(at.getTime() + 3 * 3600_000).toISOString().slice(11, 16);
  return x.from <= x.to ? t >= x.from && t < x.to : t >= x.from || t < x.to;
}

/* ---------- what one person sees ---------- */

export interface Item { ids: string[]; kind: Kind; title: string; detail: string; at: string; count: number; to: string; taskId: string | null; read: boolean; done: boolean; urgent: boolean }
interface Row { id: string; kind: Kind; at: string; title: string; detail: string | null; department: string | null; for_user: string | null; entity_type: string | null; entity_id: string | null; task_id: string | null; report_id: string | null; read: boolean; done: boolean; priority: string | null }

const single = (r: Row): Item => ({
  ids: [r.id], kind: r.kind, title: r.title, detail: r.detail ?? '', at: new Date(r.at).toISOString(), count: 1, taskId: r.task_id, read: r.read, done: r.done, urgent: r.priority === 'urgent',
  to: r.report_id ? `reports/${r.report_id}` : r.kind !== 'approval' && r.entity_type === 'order' ? `salla/${encodeURIComponent(r.entity_id!)}` : r.kind === 'unanswered' ? `whatsapp/${encodeURIComponent(r.entity_id!)}` : `tasks/${r.task_id}`,
});
const MANY: Record<Kind, [string, string]> = { approval: ['decisions are waiting for you', 'tasks?view=waiting'], new_order: ['new orders', 'salla'], unanswered: ['customers are waiting for a reply', 'whatsapp'], late: ['orders and tasks are late', 'tasks'], low_stock: ['products are almost or fully sold out', 'salla'], system: ['system problems', 'it'], report: ['reports are ready', 'reports'] };
const GAP = 10 * 60_000, FEW = 3;
/** A synchronisation can find many things at once. They are shown as one line that opens where they are handled. */
function group(rows: Row[]): Item[] {
  const runs: Row[][] = [], last = new Map<string, Row[]>();
  for (const r of rows) {
    const k = `${r.kind}:${r.done}:${r.read}`, run = last.get(k);
    if (run && +new Date(run[run.length - 1].at) - +new Date(r.at) <= GAP) run.push(r); else { const n = [r]; runs.push(n); last.set(k, n); }
  }
  return runs.flatMap((run) => {
    if (run.length <= FEW) return run.map(single);
    const { kind } = run[0], [text, to] = MANY[kind], orders = kind === 'late' && run.every((r) => r.entity_type === 'order');
    return [{ ...single(run[0]), ids: run.map((r) => r.id), count: run.length, title: `${run.length} ${orders ? 'orders are late' : text}`, detail: `${run.slice(0, 3).map((r) => r.title).join(', ')}…`, to: orders ? 'salla' : to, taskId: null, urgent: run.some((r) => r.priority === 'urgent') }];
  }).sort((a, b) => b.at.localeCompare(a.at));
}

export async function notificationsView(s: Session): Promise<{ items: Item[]; unread: number; prefs: Prefs; kinds: Kind[] }> {
  const prefs = await getPrefs(s), mine = KINDS.filter((k) => mayHear(s.role, k)), kinds = mine.filter((k) => prefs.kinds[k] !== 'off'), dep = visibleDepartments(s.role);
  const rows = await q<Row>(
    `select n.id, n.kind, n.at, n.task_id, n.report_id, coalesce(t.title, n.title) as title, case when n.kind = 'approval' then coalesce(t.approval->>'question', t.description) else t.description end as detail, t.department, t.for_user, t.entity_type, t.entity_id, t.priority,
       exists (select 1 from hq.notification_reads r where r.workspace = n.workspace and r.user_id = $2::uuid and r.notification_id = n.id) as read,
       case when n.kind = 'approval' then t.status <> 'needs_approval' else coalesce(t.status = 'completed', false) end as done
     from hq.notifications n left join hq.tasks t on t.workspace = n.workspace and t.id = n.task_id
     where n.workspace = $1 and n.kind = any(string_to_array($3, ',')) and (n.at > now() - interval '14 days' or (t.id is not null and t.status <> 'completed'))
       and (t.id is null or $4::text is null or t.department = any(string_to_array($4, ','))) and (t.for_user is null or t.for_user = $2::uuid or $5::boolean)
     order by n.at desc limit 500`, [s.workspace, s.userId, kinds.join(','), dep ? dep.join(',') : null, s.role === 'owner' || s.role === 'manager']);
  const items = group(rows);
  return { items: items.slice(0, 80), unread: items.filter((x) => !x.read && !x.done).length, prefs, kinds: mine };
}
const ONE: Record<Kind, string> = { approval: 'A decision is waiting for you', new_order: 'A new order came in', unanswered: 'A customer is waiting for a reply', late: 'An order or a task is late', low_stock: 'A product is almost or fully sold out', system: 'There is a system problem', report: 'A report is ready' };
/** For closed devices: one line for each kind that has something new, with how many are open altogether. No names, because a locked screen shows it. */
export async function alertsFor(s: Session, fresh: Set<string>): Promise<{ kind: Kind; body: string; to: string }[]> {
  const { items, prefs } = await notificationsView(s);
  if (isQuiet(prefs.quiet)) return [];
  const open = items.filter((x) => !x.read && !x.done && prefs.kinds[x.kind] === 'alert');
  return KINDS.flatMap((kind) => {
    const mine = open.filter((x) => x.kind === kind), n = mine.reduce((a, x) => a + x.count, 0);
    if (!mine.some((x) => x.ids.some((id) => fresh.has(id)))) return [];
    return [n === 1 ? { kind, body: ONE[kind], to: mine[0].to } : { kind, body: `${n} ${MANY[kind][0]}`, to: MANY[kind][1] }];
  });
}
/** The number on the bell, and what is new enough to interrupt someone for. */
export async function bell(s: Session) {
  const { items, unread, prefs } = await notificationsView(s), quiet = isQuiet(prefs.quiet);
  const fresh = quiet ? [] : items.filter((x) => !x.read && !x.done && prefs.kinds[x.kind] === 'alert' && Date.now() - Date.parse(x.at) < 15 * 60_000);
  return { unread, fresh: fresh.slice(0, 5).map(({ ids, kind, title, to, urgent, at }) => ({ id: ids[0], kind, title, to, urgent, at })) };
}
export async function markRead(s: Session, ids?: string[]) {
  const all = ids ?? (await notificationsView(s)).items.flatMap((x) => (x.read ? [] : x.ids));
  if (all.length) await q('insert into hq.notification_reads (workspace, user_id, notification_id) select $1, $2::uuid, id from hq.notifications where workspace = $1 and id::text = any(string_to_array($3, \',\')) on conflict do nothing', [s.workspace, s.userId, all.join(',')]);
  await publish(s.workspace, 'notifications');
}
