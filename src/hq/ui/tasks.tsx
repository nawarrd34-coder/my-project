'use client';
import { useEffect, useState } from 'react';
import { ROSTER, rosterById } from '../core/roster';
import type { Priority, Task, TaskStatus } from '../types';
import { ago, stamp, useHq, useLive } from './client';
import { Btn, Card, Empty, Field, Form, Icon, Stat, Tabs, Tag } from './kit';

export const STATUS: Record<TaskStatus, string> = { detected: 'Detected', assigned: 'Assigned', in_progress: 'In progress', needs_approval: 'Needs approval', completed: 'Completed' };
const DEPTS: Record<string, string> = { ecommerce: 'Salla HQ', support: 'WhatsApp HQ', social: 'Social Media', creative: 'Creative Studio', operations: 'Operations', finance: 'Finance', it: 'IT', management: 'Management' };
export const PRIORITY: Record<Priority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };
const late = (t: Task) => t.status !== 'completed' && !!t.due_at && new Date(t.due_at) < new Date();
interface BoardData { tasks: Task[]; canDecide: boolean; canWrite: boolean; counts: Record<'total' | 'open' | 'in_progress' | 'completed' | 'overdue' | 'high' | 'approvals', number> }

export function TaskRow({ t }: { t: Task }) {
  const { go, state } = useHq(), who = state.employees.find((e) => e.id === t.assignee)?.name;
  return <li><button type="button" className={`hq-task p-${t.priority}`} onClick={() => go(`tasks/${t.id}`)}><i aria-hidden /><span><b dir="auto">{t.title}</b><small>#{t.number} · {PRIORITY[t.priority]} · {who ?? 'Not assigned'} · {late(t) ? <em>overdue</em> : ago(t.created_at)}</small></span><Tag tone={`s-${t.status}`}>{STATUS[t.status]}</Tag></button></li>;
}

export function TasksView() {
  const { query, path, go, state, act, toast } = useHq(), { data, error } = useLive<BoardData>('tasks', ['tasks']);
  const [view, setView] = useState<'waiting' | 'board' | 'done'>(query.get('view') === 'waiting' ? 'waiting' : 'board'), [adding, setAdding] = useState(false);
  const asked = query.get('view'); useEffect(() => { if (asked === 'waiting') setView('waiting'); }, [asked]);
  const rule = query.get('rule'), dept = query.get('dept') ?? '', who = query.get('who') ?? '';
  if (path[1]) return <TaskDetail id={path[1]} />;
  if (!data) return error ? <Empty>{error}</Empty> : <div className="hq-skeleton"><i /><i /><i /></div>;
  const shown = data.tasks.filter((t) => (!rule || t.rule === rule) && (!dept || t.department === dept) && (!who || t.assignee === who)), wait = data.tasks.filter((t) => t.status === 'needs_approval');
  const filter = (k: string, v: string) => { const p = new URLSearchParams(query); if (v) p.set(k, v); else p.delete(k); go(`tasks?${p}`); };
  return (
    <>
      <div className="hq-stats six">
        <Stat label="Open" value={data.counts.open} /><Stat label="In progress" value={data.counts.in_progress} /><Stat label="Waiting for approval" value={data.counts.approvals} tone={data.counts.approvals ? 'warn' : undefined} /><Stat label="High priority" value={data.counts.high} /><Stat label="Overdue" value={data.counts.overdue} tone={data.counts.overdue ? 'bad' : undefined} /><Stat label="Completed, 30 days" value={data.counts.completed} /></div>
      <div className="hq-row between wrap">
        <Tabs label="Tasks" value={view} set={setView} items={[{ id: 'board', label: 'Board' }, { id: 'waiting', label: 'Waiting for You', n: wait.length }, { id: 'done', label: 'Completed' }]} />
        <div className="hq-filters">
          <select aria-label="Department" value={dept} onChange={(e) => filter('dept', e.target.value)}><option value="">All departments</option>{Object.entries(DEPTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select aria-label="Employee" value={who} onChange={(e) => filter('who', e.target.value)}><option value="">Everyone</option>{state.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
          {rule && <button type="button" className="hq-link" onClick={() => filter('rule', '')}>Clear filter</button>}
          {data.canWrite && <Btn icon="add" run={() => setAdding(!adding)}>New task</Btn>}
        </div>
      </div>
      {adding && <Card title="New task"><Form label="Create task" onSave={async (v) => { const r = await act('task.create', { title: v.title, description: v.description, department: v.department, assignee: v.assignee || undefined, priority: v.priority, dueAt: v.due ? new Date(`${v.due}T23:59:00+03:00`).toISOString() : null }); if (r) { toast('ok', 'Task created.'); setAdding(false); } return r; }}>
        <Field label="Title"><input name="title" required maxLength={160} dir="auto" autoFocus /></Field><Field label="Details"><textarea name="description" rows={2} maxLength={2000} dir="auto" /></Field>
        <div className="hq-grid"><Field label="Department"><select name="department">{Object.entries(DEPTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field><Field label="Assign to"><select name="assignee"><option value="">Department lead</option>{ROSTER.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field><Field label="Priority"><select name="priority" defaultValue="normal">{Object.entries(PRIORITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field><Field label="Due"><input type="date" name="due" /></Field></div></Form></Card>}
      {view === 'waiting' && (wait.length ? <div className="hq-waiting">{wait.map((t) => <Decision key={t.id} t={t} can={data.canDecide} />)}</div> : <Card><Empty>Nothing is waiting for a decision.</Empty></Card>)}
      {view === 'board' && <div className="hq-board">{(['detected', 'assigned', 'in_progress', 'needs_approval'] as TaskStatus[]).map((s) => { const l = shown.filter((t) => t.status === s); return <section key={s}><h3>{STATUS[s]} <em>{l.length}</em></h3><ul className="hq-tasks">{l.map((t) => <TaskRow key={t.id} t={t} />)}</ul>{!l.length && <Empty>None</Empty>}</section>; })}</div>}
      {view === 'done' && <Card><ul className="hq-tasks">{shown.filter((t) => t.status === 'completed').map((t) => <TaskRow key={t.id} t={t} />)}</ul>{!shown.some((t) => t.status === 'completed') && <Empty>Nothing was completed in the last 30 days.</Empty>}</Card>}
    </>
  );
}

/** One item of "Waiting for You": approve, reject, ask for changes, or hand it to someone else. */
export function Decision({ t, can, inDetail }: { t: Task; can: boolean; inDetail?: boolean }) {
  const { act, go, toast, state } = useHq(), [note, setNote] = useState(''), [to, setTo] = useState('');
  const decide = async (decision: string) => { const r = await act<Task>('approval.decide', { id: t.id, decision, note: note || undefined, assignee: to || undefined }); if (r) toast('ok', { approved: r.evidence && t.approval?.action ? r.evidence : 'Approved.', rejected: 'Rejected.', changes: 'Sent back for changes.' }[decision]!); };
  return (
    <Card title={<span dir="auto">{t.approval?.question ?? t.title}</span>} aside={<Tag tone={`p-${t.priority}`}>{PRIORITY[t.priority]}</Tag>} className="hq-decision">
      {!inDetail && <><p className="hq-copy" dir="auto">{t.title}. {t.description}</p><p className="hq-copy dim">Asked by {rosterById[t.approval?.requestedBy ?? '']?.name ?? t.approval?.requestedBy} {ago(t.updated_at)}. <button type="button" className="hq-link" onClick={() => go(`tasks/${t.id}`)}>See task #{t.number}</button></p></>}
      {t.approval?.action && <p className="hq-copy">Approving this changes the order in {state.workspace === 'demo' ? 'the demo store' : 'your Salla store'} straight away.</p>}
      {t.approval?.outcome && <p className="hq-copy bad">Last attempt: {t.approval.outcome}</p>}
      {can ? <>
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (needed to reject or ask for changes)" aria-label="Note" dir="auto" maxLength={1000} />
        <div className="hq-row wrap"><Btn kind="main" icon="ok" run={() => decide('approved')}>Approve</Btn><Btn disabled={!note.trim()} run={() => decide('changes')}>Request changes</Btn><Btn kind="danger" disabled={!note.trim()} run={() => decide('rejected')}>Reject</Btn>
          <select aria-label="Hand over to" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Keep the same person</option>{state.employees.filter((e) => e.id !== t.assignee).map((e) => <option key={e.id} value={e.id}>Hand to {e.name}</option>)}</select></div>
      </> : <p className="hq-copy dim">Only the owner can decide this.</p>}
    </Card>
  );
}

const SOURCES: Record<string, string> = { salla: 'Salla', whatsapp: 'WhatsApp', tiktok: 'TikTok', system: 'Systems check', manual: 'Added by a person' };
function TaskDetail({ id }: { id: string }) {
  const { act, go, state, toast } = useHq(), { data, error } = useLive<{ task: Task; events: { actor: string; action: string; to_status: string; note: string | null; at: string }[]; canDecide: boolean; canWrite: boolean }>(`task/${id}`, ['tasks']), [note, setNote] = useState('');
  if (!data) return error ? <Empty>{error}</Empty> : <div className="hq-skeleton"><i /><i /></div>;
  const t = data.task, name = (a: string) => state.employees.find((e) => e.id === a)?.name ?? a, who = t.assignee ? rosterById[t.assignee] : null, open = t.status !== 'completed', agent = who?.kind === 'agent';
  const link = t.entity_type === 'conversation' ? ['whatsapp/' + encodeURIComponent(t.entity_id!), 'Open the conversation'] : t.entity_type === 'order' || t.entity_type === 'product' ? ['salla', 'Open Salla HQ'] : t.entity_type === 'video' ? ['social', 'Open Social Media HQ'] : t.entity_type === 'integration' || t.entity_type === 'site' ? ['it', 'Open IT'] : null;
  const move = (to: string) => act('task.move', { id, to, note: note || undefined }).then((r) => { if (r) setNote(''); });
  return (
    <div className="hq-detail">
      <button type="button" className="hq-link" onClick={() => go('tasks')}><Icon n="back" s={16} /> All tasks</button>
      <div className="hq-two">
        <div>
          <Card title={<span dir="auto">{t.title}</span>} aside={<Tag tone={`s-${t.status}`}>{STATUS[t.status]}</Tag>}>
            <p className="hq-copy" dir="auto">{t.description || 'No details were added.'}</p>{link && <Btn small icon="open" run={() => go(link[0])}>{link[1]}</Btn>}
            {t.evidence && <p className="hq-evidence"><Icon n="ok" s={17} /> <span dir="auto">{t.evidence}</span></p>}
          </Card>
          {t.status === 'needs_approval' && <Decision t={t} can={data.canDecide} inDetail />}
          {open && data.canWrite && <Card title="Work on it">
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note, or how it was completed" aria-label="Note" dir="auto" maxLength={1000} />
            <div className="hq-row wrap">
              {t.status !== 'needs_approval' && <>{t.status !== 'in_progress' && <Btn run={() => move('in_progress')}>Start</Btn>}<Btn kind="main" disabled={!note.trim()} run={() => move('completed')}>Complete</Btn><Btn disabled={!note.trim()} run={() => act('task.requestApproval', { id, question: note }).then((r) => { if (r) setNote(''); })}>Ask the owner</Btn></>}
              <Btn kind="ghost" disabled={!note.trim()} run={() => act('task.note', { id, note }).then((r) => { if (r) setNote(''); })}>Add note</Btn>
            </div>
            {agent && <div className="hq-agent"><p className="hq-copy">{who!.name} can read the records behind this task and write a recommendation. It changes nothing outside this page.</p><Btn icon="ai" run={async () => { if (await act('task.prepare', { id })) toast('ok', 'The recommendation is in the history.'); }}>Ask for a recommendation</Btn></div>}
          </Card>}
        </div>
        <div>
          <Card title="Details"><dl className="hq-facts"><dt>Number</dt><dd>#{t.number}</dd><dt>Department</dt><dd>{DEPTS[t.department]}</dd><dt>Assigned to</dt><dd>{open && data.canWrite ? <select aria-label="Assigned to" value={t.assignee ?? ''} onChange={(e) => act('task.assign', { id, assignee: e.target.value })}>{!t.assignee && <option value="">Not assigned</option>}{state.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select> : name(t.assignee ?? '–')}</dd><dt>Priority</dt><dd>{PRIORITY[t.priority]}</dd><dt>Source</dt><dd>{SOURCES[t.source] ?? t.source}</dd><dt>Created</dt><dd>{stamp(t.created_at)}</dd><dt>Due</dt><dd className={late(t) ? 'bad' : ''}>{t.due_at ? stamp(t.due_at) : 'No date'}</dd><dt>Approval</dt><dd>{t.approval ? t.approval.decision ? `${{ approved: 'Approved', rejected: 'Rejected', changes: 'Changes requested' }[t.approval.decision]} by ${t.approval.decidedBy}` : 'Waiting' : 'Not needed'}</dd></dl></Card>
          <Card title="History"><ol className="hq-log">{data.events.map((e, i) => <li key={i}><time>{stamp(e.at)}</time><div><b>{name(e.actor)}</b> {e.action === 'detected' && t.source === 'manual' ? 'created' : e.action.replace('_', ' ')}{e.note && <p dir="auto">{e.note}</p>}</div></li>)}</ol></Card>
        </div>
      </div>
    </div>
  );
}
