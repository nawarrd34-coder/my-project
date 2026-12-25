'use client';
import type { RosterEntry } from '../core/roster';
import type { EmployeeState, Task } from '../types';
import { ago, span, stamp, useHq, useLive } from './client';
import { Btn, Card, Empty, Icon, Stat, Tag } from './kit';
import { STATUS } from './tasks';

export const STATE: Record<EmployeeState, string> = { working: 'Working', available: 'Available', needs_approval: 'Needs approval', blocked: 'Blocked', in_meeting: 'In meeting', offline: 'Offline' };

export function TeamView() {
  const { state, path, go } = useHq();
  if (path[1]) return <Profile id={path[1]} />;
  return <ul className="hq-team">{state.employees.map((e) => <li key={e.id}><button type="button" onClick={() => go(`team/${e.id}`)}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={`/hq/people/${e.id}.png`} alt="" className={e.state} /><b>{e.name}</b><span>{e.role}</span><Tag tone={`e-${e.state}`}>{STATE[e.state]}</Tag><small>{e.currentTask?.title ?? e.stateReason}</small></button></li>)}</ul>;
}
function Profile({ id }: { id: string }) {
  const { state, go, can } = useHq(), e = state.employees.find((x) => x.id === id);
  const { data, error } = useLive<{ profile: RosterEntry; tasks: Pick<Task, 'id' | 'number' | 'title' | 'status' | 'priority' | 'completed_at'>[]; runs: { kind: string; status: string; summary: string | null; started_at: string }[]; visible: boolean }>(`employee/${id}`, ['tasks', 'employees']);
  if (!e || !data) return <Empty>{error ?? 'Loading…'}</Empty>;
  const open = data.tasks.filter((t) => t.status !== 'completed'), done = data.tasks.filter((t) => t.status === 'completed'), finished7 = e.completed7d, total = finished7 + e.open;
  const row = (t: (typeof open)[number]) => <li key={t.id}><button type="button" className={`hq-task p-${t.priority}`} onClick={() => go(`tasks/${t.id}`)}><i aria-hidden /><span><b dir="auto">{t.title}</b><small>#{t.number}{t.completed_at && ` · ${ago(t.completed_at)}`}</small></span><Tag tone={`s-${t.status}`}>{STATUS[t.status]}</Tag></button></li>;
  return (
    <>
      <button type="button" className="hq-link" onClick={() => go('team')}><Icon n="back" s={16} /> Everyone</button>
      <section className="hq-profile">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/hq/people/${id}.png`} alt={`${e.name}, pixel portrait`} className={e.state} />
        <div><h2>{e.name}</h2><p>{e.role}{data.profile.kind === 'agent' ? '' : e.linkedUser ? ` · ${e.linkedUser}` : ''}</p><Tag tone={`e-${e.state}`}>{STATE[e.state]}</Tag><p className="hq-copy">{e.stateReason}</p>
          <div className="hq-row wrap"><Btn small run={() => go(e.room === 'central' ? 'central' : e.room === 'lobby' ? 'team' : e.room)}>Go to their office</Btn>{can('settings.manage') && data.profile.kind === 'person' && !e.linkedUser && <Btn small run={() => go('settings?tab=team')}>Link an account</Btn>}</div></div>
      </section>
      {data.visible ? <>
        <Card title="Current task">{e.currentTask ? <><p className="hq-copy" dir="auto"><button type="button" className="hq-link" onClick={() => go(`tasks/${e.currentTask!.id}`)}>#{e.currentTask.number} {e.currentTask.title}</button></p>{e.currentTask.started_at && <p className="hq-copy dim">Started {ago(e.currentTask.started_at)}</p>}</> : <Empty>Nothing in progress.</Empty>}</Card>
        <div className="hq-stats"><Stat label="Open tasks" value={e.open} /><Stat label="Waiting for approval" value={e.needsApproval} /><Stat label="Completed, 7 days" value={finished7} note={total ? `${Math.round((finished7 / total) * 100)}% of this week's load` : undefined} /></div>
        <Card title="Pending tasks">{open.length ? <ul className="hq-tasks">{open.slice(0, 12).map(row)}</ul> : <Empty>No open task.</Empty>}</Card>
        <Card title="Recently completed">{done.length ? <ul className="hq-tasks">{done.slice(0, 8).map(row)}</ul> : <Empty>Nothing yet.</Empty>}</Card>
        {data.profile.kind === 'agent' && <Card title="Recent checks">{data.runs.length ? <ul className="hq-log">{data.runs.map((r, i) => <li key={i}><time>{span((Date.now() - +new Date(r.started_at)) / 1000)} ago</time><div>{r.kind}{r.status === 'failed' && <Tag tone="bad">Failed</Tag>}<p>{r.summary}</p></div></li>)}</ul> : <Empty>No check has run. This agent starts once its platform is connected.</Empty>}</Card>}
      </> : <Card><Empty>Your role does not include this department&apos;s work.</Empty></Card>}
      <Card title="Responsibilities"><ul className="hq-list">{data.profile.responsibilities.map((r) => <li key={r}>{r}</li>)}</ul>
        {data.profile.kind === 'agent' && <div className="hq-two tight"><div><h4>Can do alone</h4><ul className="hq-list">{data.profile.tools.map((r) => <li key={r}>{r}</li>)}</ul></div><div><h4>Always needs a person</h4><ul className="hq-list">{data.profile.needsApprovalFor.map((r) => <li key={r}>{r}</li>)}</ul></div></div>}</Card>
      {e.lastRunAt && <p className="hq-copy dim">Last check {stamp(e.lastRunAt)}</p>}
    </>
  );
}
