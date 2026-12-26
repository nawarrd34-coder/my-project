'use client';
import { useState } from 'react';
import type { ReportData } from '../reports/report';
import type { MeetingKind } from '../types';
import { ago, date, stamp, useHq, useLive } from './client';
import { BarChart, Btn, Card, Delta, Empty, Icon, Tabs, Tag } from './kit';
import { Assistant } from './assistant';

interface Report { id: string; kind: MeetingKind; period_start: string; period_end: string; data: ReportData; narrative: string | null; created_at: string }
const KIND: Record<MeetingKind, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };
const period = (r: Report) => { const end = new Date(+new Date(r.period_end) - 1000); return r.kind === 'daily' ? date(r.period_start, { weekday: 'long', day: 'numeric', month: 'long' }) : r.kind === 'monthly' ? date(r.period_start, { month: 'long', year: 'numeric' }) : `${date(r.period_start)} to ${date(end)}`; };

export function MeetingsView() {
  const { state, act, can } = useHq(), m = state.meeting, { data } = useLive<Report>(m?.report_id ? `report/${m.report_id}` : null, ['meetings']), seated = state.employees.filter((e) => e.state === 'in_meeting');
  if (!can('reports.read') && !can('meetings.run')) return <Empty>Your role does not include meetings.</Empty>;
  if (m) return (
    <>
      <Card title={`${KIND[m.kind as MeetingKind]} meeting is running`} aside={can('meetings.run') && <Btn small run={() => act('meeting.end')}>End meeting</Btn>}><p className="hq-copy">Started {ago(m.started_at)}{m.started_by && ` by ${m.started_by}`}. In the room: {seated.length ? seated.map((e) => e.name).join(', ') : 'nobody yet'}.</p></Card>
      {can('reports.read') ? data ? <ReportBody r={data} /> : <Card><p className="hq-copy">Preparing the report from the synchronised records…</p></Card> : null}
      <Assistant />
    </>
  );
  return (
    <>
      <Card title="Start a meeting"><p className="hq-copy">The team that is online gathers in the meeting room and a fresh report is written from the records.</p>
        <div className="hq-row wrap">{(['daily', 'weekly', 'monthly'] as const).map((k) => <Btn key={k} kind={k === 'daily' ? 'main' : 'soft'} disabled={!can('meetings.run')} run={() => act('meeting.start', { kind: k })}>{KIND[k]} meeting</Btn>)}</div></Card>
      <Assistant />
      {can('reports.read') && <Card title="Earlier reports"><ReportList limit={6} /></Card>}
    </>
  );
}
function ReportList({ kind, limit = 60 }: { kind?: MeetingKind; limit?: number }) {
  const { go } = useHq(), { data, error } = useLive<{ reports: Report[] }>('reports', ['meetings']);
  if (!data) return <Empty>{error ?? 'Loading…'}</Empty>;
  const list = data.reports.filter((r) => !kind || r.kind === kind).slice(0, limit);
  return list.length ? <ul className="hq-reports">{list.map((r) => <li key={r.id}><button type="button" onClick={() => go(`reports/${r.id}`)}><b>{period(r)}</b><Tag>{KIND[r.kind]}</Tag>{r.data.partial && <Tag tone="warn">So far</Tag>}<small>written {ago(r.created_at)}</small></button></li>)}</ul> : <Empty>No report yet. One is written after each day, week and month ends, or when you ask for it.</Empty>;
}
export function ReportsView() {
  const { path, act, go, can } = useHq(), [kind, setKind] = useState<MeetingKind>('daily');
  if (!can('reports.read')) return <Empty>Your role does not include company reports.</Empty>;
  if (path[1]) return <OneReport id={path[1]} />;
  return <>
    <div className="hq-row between wrap"><Tabs label="Report type" value={kind} set={setKind} items={(['daily', 'weekly', 'monthly'] as const).map((k) => ({ id: k, label: KIND[k] }))} />
      <div className="hq-row"><Btn run={async () => { const r = await act<{ id: string }>('report.generate', { kind, complete: true }); if (r) go(`reports/${r.id}`); }}>Last finished {{ daily: 'day', weekly: 'week', monthly: 'month' }[kind]}</Btn><Btn kind="main" run={async () => { const r = await act<{ id: string }>('report.generate', { kind }); if (r) go(`reports/${r.id}`); }}>{{ daily: 'Today', weekly: 'This week', monthly: 'This month' }[kind]} so far</Btn></div></div>
    <Card><ReportList kind={kind} /></Card>
  </>;
}
function OneReport({ id }: { id: string }) {
  const { go } = useHq(), { data, error } = useLive<Report>(`report/${id}`, ['meetings']);
  return <><div className="hq-row between no-print"><button type="button" className="hq-link" onClick={() => go('reports')}><Icon n="back" s={16} /> All reports</button><Btn small icon="print" run={() => window.print()}>Print or save as PDF</Btn></div>{data ? <ReportBody r={data} /> : <Empty>{error ?? 'Loading…'}</Empty>}</>;
}
function ReportBody({ r }: { r: Report }) {
  const { go, state } = useHq(), d = r.data;
  return (
    <article className="hq-report">
      <Card title={`${KIND[r.kind]} report: ${period(r)}`} aside={state.workspace === 'demo' && <Tag tone="warn">Demo data</Tag>}>
        <p className="hq-copy dim">{d.partial ? `Up to ${stamp(r.period_end)}, compared with the same part of the ${{ daily: 'day', weekly: 'week', monthly: 'month' }[r.kind]} before.` : 'Compared with the period before.'} {d.sources.map((s) => `${{ salla: 'Salla', whatsapp: 'WhatsApp', tiktok: 'TikTok' }[s.provider]}: ${s.lastSync ? `data from ${ago(s.lastSync)}` : 'not connected'}`).join('. ')}.</p>
        {d.notes?.map((n) => <p key={n} className="hq-copy warn">{n}</p>)}
        {r.narrative && <p className="hq-narrative" dir="auto">{r.narrative}<small>Written by AI from the numbers below</small></p>}
      </Card>
      <div className="hq-report-grid">{d.sections.map((s) => <Card key={s.id} title={s.title} aside={<button type="button" className="hq-link no-print" onClick={() => go(s.room)}>Open office</button>}><dl className="hq-lines">{s.lines.map((l) => <div key={l.label}><dt>{l.label}{l.missing && <small>{l.missing}</small>}</dt><dd className={l.raw === null ? 'dim' : ''}>{l.value}<Delta v={l.change} good={l.good} /></dd></div>)}</dl></Card>)}</div>
      {d.sections[0].lines[1]?.raw !== null && r.kind !== 'daily' && <Card><BarChart title="Sales" prevLabel="Period before" format={(n) => `${Math.round(n).toLocaleString('en')} SAR`} height={100} data={[{ label: KIND[r.kind], value: d.sections[0].lines[1].raw, prev: d.sections[0].lines[1].prev }]} /></Card>}
      <div className="hq-report-grid">
        <Card title="Achievements">{d.achievements.length ? <ul className="hq-list">{d.achievements.map((a) => <li key={a}>{a}</li>)}</ul> : <Empty>Nothing improved enough to stand out.</Empty>}</Card>
        <Card title="Next priorities">{d.priorities.length ? <ol className="hq-list">{d.priorities.map((a) => <li key={a}>{a}</li>)}</ol> : <Empty>Nothing urgent is open.</Empty>}</Card>
      </div>
      <Card title="Important issues">{d.issues.length ? <ul className="hq-list">{d.issues.map((i, k) => <li key={k} dir="auto">{i.taskId ? <button type="button" className="hq-link" onClick={() => go(`tasks/${i.taskId}`)}>{i.title}</button> : i.title}<small>{i.detail}</small></li>)}</ul> : <Empty>No high-priority issue was open.</Empty>}</Card>
    </article>
  );
}
