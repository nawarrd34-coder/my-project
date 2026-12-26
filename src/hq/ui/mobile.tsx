'use client';
import { useState } from 'react';
import type { notificationsView } from '../core/notifications';
import type { overviewView } from '../core/overview';
import type { Task } from '../types';
import { ago, date, money, num, span, useHq, useLive } from './client';
import { NotificationRow } from './alerts';
import { askNext, QUESTIONS } from './assistant';
import { Btn, Empty, Icon, Tag, type IconName } from './kit';
import { STATE } from './team';

export type Overview = Awaited<ReturnType<typeof overviewView>>;
const SOURCE = { restricted: 'Not part of your role', disconnected: 'Not connected' } as const;

/** Decide without leaving the home screen. A rejection needs a reason, as everywhere else. */
function Decide({ t }: { t: Task }) {
  const { act, go, toast, state } = useHq(), [no, setNo] = useState(false), [sure, setSure] = useState(false), [note, setNote] = useState('');
  const send = async (decision: 'approved' | 'rejected') => { const r = await act<Task>('approval.decide', { id: t.id, decision, note: note.trim() || undefined }); if (r) toast('ok', decision === 'rejected' ? 'Rejected.' : r.evidence && t.approval?.action ? r.evidence : 'Approved.'); };
  return (
    <li className="m-decide">
      <button type="button" className="what" onClick={() => go(`tasks/${t.id}`)}><b dir="auto">{t.approval?.question ?? t.title}</b><small><bdi>{t.title}</bdi> · {ago(t.updated_at)}</small></button>
      {t.approval?.action && <p className="hq-copy dim">{sure ? 'Are you sure? This changes' : 'Approving changes'} the order in {state.workspace === 'demo' ? 'the demo store' : 'your Salla store'} straight away.</p>}
      {t.approval?.outcome && <p className="hq-copy bad">Last attempt: {t.approval.outcome}</p>}
      {t.approval?.kind === 'complaint' ? <div className="hq-row"><Btn kind="main" run={() => go(`tasks/${t.id}`)}>Read it and decide</Btn></div> : no ? <form onSubmit={(e) => { e.preventDefault(); if (note.trim()) void send('rejected'); }}><input autoFocus dir="auto" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why not? The team sees this" aria-label="Reason" maxLength={1000} /><div className="hq-row"><Btn kind="danger" disabled={!note.trim()} run={() => send('rejected')}>Reject</Btn><Btn kind="ghost" run={() => setNo(false)}>Back</Btn></div></form>
        : sure ? <div className="hq-row"><Btn kind="main" icon="ok" run={() => send('approved').then(() => setSure(false))}>Yes, do it now</Btn><Btn kind="ghost" run={() => setSure(false)}>Back</Btn></div>
        : <div className="hq-row"><Btn kind="main" icon="ok" run={() => (t.approval?.action ? setSure(true) : send('approved'))}>Approve</Btn><Btn run={() => setNo(true)}>Reject</Btn></div>}
    </li>
  );
}
const Tile = ({ icon, label, value, note, tone, to }: { icon: IconName; label: string; value: string; note: string; tone?: string; to: string }) => { const { go } = useHq(); return <button type="button" className={`m-tile ${tone ?? ''}`} onClick={() => go(to)}><span><Icon n={icon} s={17} /> {label}</span><b className={/\d/.test(value) ? '' : 'off'}>{value}</b><small>{note}</small></button>; };
const Block = ({ title, more, to, children }: { title: string; more?: string; to?: string; children: React.ReactNode }) => { const { go } = useHq(); return <section className="m-block"><header><h2>{title}</h2>{to && <button type="button" className="hq-link" onClick={() => go(to)}>{more ?? 'See all'}</button>}</header>{children}</section>; };

const OFFICES = [['salla', 'Salla HQ', 'salla', 'orders.read'], ['whatsapp', 'WhatsApp HQ', 'whatsapp', 'whatsapp.read'], ['central', 'Central HQ', 'central', 'reports.read'], ['finance', 'Finance HQ', 'finance', 'finance.read'], ['social', 'Social Media HQ', 'social', 'social.read'], ['creative', 'Creative Studio', 'creative', 'social.read'], ['meetings', 'Meeting Room', 'meeting', 'reports.read'], ['operations', 'Operations', 'operations', 'tasks.read'], ['it', 'IT & Development', 'it', 'it.read']] as const;
const MORE: [string, string, IconName][] = [['reports', 'Reports', 'reports'], ['tasks', 'All tasks', 'tasks'], ['team', 'Team', 'team'], ['settings', 'Settings', 'settings']];

/** What an owner needs in the first seconds, in the order they need it. Everything else is one tap further. */
export function MobileHome({ first }: { first: Overview | null }) {
  const { state, go, can } = useHq(), { data, error } = useLive<Overview>('overview', ['orders', 'whatsapp', 'tasks', 'meetings', 'employees', 'integrations'], first), notes = useLive<Awaited<ReturnType<typeof notificationsView>>>('notifications', ['notifications', 'tasks']).data;
  if (!data) return error ? <Empty>{error}</Empty> : <div className="hq-skeleton"><i /><i /><i /></div>;
  // Decisions, new orders and the daily report have their own places on this screen.
  const { orders: o, messages: w, approvals: a, team } = data, stale = (x: { state: string; asOf: string | null }, t: string) => (x.state === 'stale' ? `Read ${ago(x.asOf)}` : t);
  const updates = (notes?.items ?? []).filter((n) => !n.done && !['approval', 'new_order', 'report'].includes(n.kind)).sort((a, b) => Number(b.urgent) - Number(a.urgent)).slice(0, 4), wire = (x: { state: string }) => (x.state === 'disconnected' && can('settings.manage') ? 'Tap to connect' : ''), out = (x: { state: string }) => SOURCE[x.state as keyof typeof SOURCE] ?? null;
  const shown = state.employees.filter((e) => e.kind === 'agent' || e.linkedUser), hi = new Date(Date.now() + 3 * 3600_000).getUTCHours();
  return (
    <>
      <header className="m-hello"><p>{date(state.now, { weekday: 'long', day: 'numeric', month: 'long' })}</p><h1 dir="auto">{hi < 12 ? 'Good morning' : hi < 18 ? 'Good afternoon' : 'Good evening'}, {state.user.name.split(' ')[0]}</h1></header>
      {can('approvals.decide') && <Block title={a.count ? `${a.count} ${a.count === 1 ? 'decision waits' : 'decisions wait'} for you` : 'Waiting for you'} to={a.count > 2 ? 'tasks?view=waiting' : undefined}>{a.count ? <ul className="m-list">{a.items.slice(0, 2).map((t) => <Decide key={t.id} t={t} />)}</ul> : <Empty>No decision is waiting.</Empty>}</Block>}
      <div className="m-tiles">
        <Tile icon="salla" label="Orders today" to="salla" value={out(o) ?? num(o.today)} note={out(o) ? wire(o) : stale(o, `${money(o.sales)} in sales`)} />
        <Tile icon="whatsapp" label="Customers waiting" to="whatsapp" value={out(w) ?? num(w.waiting)} tone={w.waiting ? 'warn' : ''} note={out(w) ? wire(w) : stale(w, w.waiting ? `Longest ${span(w.longestWaitSeconds)}` : `${num(w.today)} messages today`)} />
        <Tile icon="alert" label="Orders to handle" to="salla" value={out(o) ?? num((o.toReview ?? 0) + (o.inProgress ?? 0))} tone={o.late ? 'warn' : ''} note={out(o) ? wire(o) : o.late ? `${o.late} late` : `${num(o.completedToday)} completed today`} />
        <Tile icon="clock" label="Late work" to="tasks" value={can('tasks.read') ? num(data.late.count) : 'Not part of your role'} tone={data.late.count ? 'bad' : ''} note={can('tasks.read') ? `${num(state.counts.open)} open tasks` : ''} />
      </div>
      {can('reports.read') && <section className="m-ask"><form className="hq-ask" onSubmit={(e) => { e.preventDefault(); askNext(String(new FormData(e.currentTarget).get('q') ?? '')); go('assistant'); }}><input name="q" dir="auto" placeholder={`Ask about ${state.company.name}`} aria-label="Ask the assistant" maxLength={600} enterKeyHint="send" /><Btn kind="main" icon="send" aria-label="Ask" /></form>
        <div className="hq-chips">{QUESTIONS.slice(0, 3).map((q) => <button type="button" key={q} onClick={() => { askNext(q); go('assistant'); }}>{q}</button>)}</div></section>}
      <button type="button" className="m-enter" onClick={() => go('building')}><span><b>Enter the headquarters</b><small>Walk through the building and into every office</small></span><Icon n="open" s={22} /></button>
      <Block title="Important updates" to="alerts">{updates.length ? <div className="hq-notes">{updates.map((n) => <NotificationRow key={n.ids[0]} n={n} />)}</div> : <Empty>{notes ? 'Nothing else needs you right now.' : 'Loading…'}</Empty>}</Block>
      {!out(o) && <Block title="New orders today" to="salla" more="Salla HQ">{o.latest!.length ? <ul className="m-list">{o.latest!.map((x) => <li key={x.id}><button type="button" className="m-row" onClick={() => go(`salla/${encodeURIComponent(x.id)}`)}><span><b>Order {x.reference}</b><small>{x.customer_name && <><bdi>{x.customer_name}</bdi> · </>}{ago(x.created_at)}</small></span><span className="end"><b>{money(x.total, x.currency)}</b><Tag tone={`st-${x.stage}`}>{x.status_name}</Tag></span></button></li>)}</ul> : <Empty>No order has arrived today.</Empty>}</Block>}
      {!out(w) && <Block title="Customers waiting for a reply" to="whatsapp" more="WhatsApp HQ">{w.items!.length ? <ul className="m-list">{w.items!.map((x) => <li key={x.id}><button type="button" className="m-row" onClick={() => go(`whatsapp/${encodeURIComponent(x.id)}`)}><span><b dir="auto">{x.name ?? 'WhatsApp customer'}</b><small dir="auto">{x.preview ?? 'No text'}</small></span><span className="end"><b className="warn">{span((Date.now() - +new Date(x.since)) / 1000)}</b>{x.escalated && <Tag tone="bad">Complaint</Tag>}</span></button></li>)}</ul> : <Empty>Every customer has been answered.</Empty>}</Block>}
      <Block title="The team now" to="team">
        <div className="m-team">{shown.map((e) => <button type="button" key={e.id} onClick={() => go(`team/${e.id}`)}>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/hq/people/${e.id}.png`} alt="" className={e.state === 'offline' ? 'offline' : ''} loading="lazy" /><b dir="auto">{e.name}</b><Tag tone={`e-${e.state}`}>{STATE[e.state]}</Tag></button>)}</div>
        {team.people.length ? <ul className="hq-list">{team.people.slice(0, 5).map((p) => <li key={p.name}><b dir="auto">{p.name}</b> today: {[p.orders && `${p.orders} ${p.orders === 1 ? 'order' : 'orders'} completed`, p.completed && `${p.completed} ${p.completed === 1 ? 'task' : 'tasks'} completed`, p.decisions && `${p.decisions} ${p.decisions === 1 ? 'decision' : 'decisions'}`, p.replies && `${p.replies} ${p.replies === 1 ? 'reply' : 'replies'} to customers`].filter(Boolean).join(', ')}</li>)}</ul> : <Empty>Nothing is recorded under anyone’s name today yet.</Empty>}</Block>
      {can('reports.read') && <Block title="Daily summary" to={data.report ? `reports/${data.report.id}` : 'reports'} more={data.report ? 'Full report' : 'Reports'}>{data.report ? <div className="m-summary"><p className="hq-copy dim">{date(data.report.day, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        {data.report.narrative ? <p dir="auto">{data.report.narrative}</p> : <dl className="hq-lines">{data.report.lines.map((l) => <div key={l.section + l.label}><dt>{l.label}</dt><dd>{l.value}</dd></div>)}</dl>}{data.report.priorities.length > 0 && <><h3>Next</h3><ul className="hq-list">{data.report.priorities.map((x) => <li key={x}>{x}</li>)}</ul></>}</div> : <Empty>The first summary is written after a full day of records.</Empty>}</Block>}
      <Block title="Offices"><div className="m-rooms">{OFFICES.filter(([, , , p]) => can(p)).map(([to, label, room]) => <button type="button" key={to} onClick={() => go(to)} style={{ backgroundImage: `url(/hq/rooms/small/${room}.webp)` }}><span>{label}</span></button>)}</div>
        <div className="m-more">{MORE.map(([to, label, icon]) => <button type="button" key={to} onClick={() => go(to)}><Icon n={icon} s={20} />{label}</button>)}</div></Block>
    </>
  );
}
