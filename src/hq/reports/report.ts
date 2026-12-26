import { one, q } from '../db/client';
import { audit, publish } from '../core/events';
import { lastComplete, periodFor, type Period } from '../core/time';
import type { MeetingKind, Provider, Workspace } from '../types';
import { reportReady } from '../core/notifications';
import { modeOf } from '../workspace';
import { narrate } from './ai';
import { backlog, baseline, metrics, type Backlog, type Metrics } from './metrics';

export interface Line { label: string; value: string; raw: number | null; prev: number | null; change: number | null; good: 'up' | 'down' | null; source: string; missing?: string }
export interface ReportData {
  kind: MeetingKind; from: string; to: string; prevFrom: string; prevTo: string; partial: boolean;
  sections: { id: string; title: string; room: string; lines: Line[] }[];
  backlog: Backlog;
  issues: { title: string; detail: string; taskId?: string; priority: string }[];
  achievements: string[];
  priorities: string[];
  /** What is missing from the numbers, in words. Older reports don't have it. */
  notes?: string[];
  sources: { provider: Provider; status: string; lastSync: string | null }[];
}

const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
export const sar = (n: number) => `${nf.format(n)} SAR`;
export const duration = (s: number | null) => (s === null ? 'No data' : s < 90 ? `${Math.round(s)} sec` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} days`);
export const change = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : (a - b) / Math.abs(b));

const NAME: Record<Provider, string> = { salla: 'Salla', whatsapp: 'WhatsApp', tiktok: 'TikTok' };
interface Source { provider: Provider; status: string; last_sync_at: string | null; last_event_at: string | null; cursor?: { backfillDone?: boolean } }
/** A connected platform that has not been read since `to`. WhatsApp delivers by itself, so it is never behind. */
const behind = (i: Source, to: Date) => i.provider !== 'whatsapp' && (i.status === 'connected' || i.status === 'error') && !!i.last_sync_at && new Date(i.last_sync_at) < to;

export async function buildReport(ws: Workspace, kind: MeetingKind, p: Period, partial: boolean): Promise<ReportData> {
  const [cur, prev, bl, integ, issues, wins] = await Promise.all([
    metrics(ws, p.from, p.to), baseline(ws, p.prevFrom, p.prevTo), backlog(ws),
    q<Source>('select provider, status, last_sync_at, last_event_at from hq.integrations where workspace = $1 order by provider', [ws]),
    q<{ id: string; title: string; description: string; priority: string }>(
      `select id, title, description, priority from hq.tasks where workspace = $1 and status <> 'completed' and (priority in ('urgent','high') or status = 'needs_approval' or due_at < now())
       order by case priority when 'urgent' then 0 when 'high' then 1 else 2 end, due_at nulls last limit 8`, [ws]),
    q<{ department: string; n: number }>(`select department, count(*)::int as n from hq.tasks where workspace = $1 and completed_at >= $2::timestamptz and completed_at < $3::timestamptz group by department order by n desc`, [ws, p.from.toISOString(), p.to.toISOString()]),
  ]);
  const on = (x: Provider) => { const i = integ.find((r) => r.provider === x); return !!i && (i.status === 'connected' || !!i.last_sync_at || !!i.last_event_at); };
  const line = (label: string, get: (m: Metrics) => number | null, fmt: (n: number) => string, good: Line['good'], source: string, need?: Provider, missing?: string): Line => {
    if (need && !on(need)) return { label, value: 'Not connected', raw: null, prev: null, change: null, good, source, missing: `Connect ${source} to see this.` };
    const since = need === 'salla' || need === 'whatsapp' ? cur.startsLate[need] : null;
    if (since && new Date(since) >= p.to) return { label, value: 'No data', raw: null, prev: null, change: null, good, source, missing: `Before our ${source} records begin.` };
    const raw = get(cur), before = get(prev);
    return { label, value: raw === null ? 'No data' : fmt(raw), raw, prev: before, change: change(raw, before), good, source, ...(raw === null && missing ? { missing } : {}) };
  };
  const n = (v: number) => nf.format(v), pct = (v: number) => `${Math.round(v * 100)}%`;
  const sections: ReportData['sections'] = [
    { id: 'orders', title: 'Orders and sales', room: 'salla', lines: [
      line('Orders', (m) => m.orders.total, n, 'up', 'Salla', 'salla'), line('Total sales', (m) => m.orders.sales, sar, 'up', 'Salla', 'salla'),
      line('Average order', (m) => m.orders.average, sar, 'up', 'Salla', 'salla'), line('Cancelled', (m) => m.orders.cancelled, n, 'down', 'Salla', 'salla'), line('Refunded', (m) => m.orders.refunded, n, 'down', 'Salla', 'salla')] },
    { id: 'support', title: 'Customer service', room: 'whatsapp', lines: [
      line('Messages received', (m) => m.whatsapp.incoming, n, null, 'WhatsApp', 'whatsapp'), line('Conversations', (m) => m.whatsapp.conversations, n, null, 'WhatsApp', 'whatsapp'),
      line('Response rate', (m) => m.whatsapp.rate, pct, 'up', 'WhatsApp', 'whatsapp'), line('First response time', (m) => m.whatsapp.firstSeconds, (v) => duration(v), 'down', 'WhatsApp', 'whatsapp'), line('Median response time', (m) => m.whatsapp.medianSeconds, (v) => duration(v), 'down', 'WhatsApp', 'whatsapp')] },
    { id: 'content', title: 'Content', room: 'social', lines: [
      line('Video views gained', (m) => m.tiktok.views, n, 'up', 'TikTok', 'tiktok', 'Views gained need two daily snapshots.'), line('Followers gained', (m) => m.tiktok.followerGain, n, 'up', 'TikTok', 'tiktok', 'Growth needs two daily snapshots.'),
      line('Videos published', (m) => m.tiktok.published, n, 'up', 'TikTok', 'tiktok')] },
    { id: 'operations', title: 'Operations', room: 'operations', lines: [
      line('Tasks completed', (m) => m.tasks.completed, n, 'up', 'Task board'), line('Tasks created', (m) => m.tasks.created, n, null, 'Task board')] },
  ];
  if (kind !== 'daily') sections.push({ id: 'finance', title: 'Finance', room: 'finance', lines: [
    line('Total sales', (m) => m.orders.sales, sar, 'up', 'Salla', 'salla'), line('Collected payments', (m) => m.orders.collected, sar, 'up', 'Salla', 'salla'),
    line('Refunds', (m) => m.orders.refunds, sar, 'down', 'Salla', 'salla'), line('Revenue after refunds', (m) => m.orders.revenue, sar, 'up', 'Salla', 'salla'),
    line('Recorded expenses', (m) => (m.finance.entries ? m.finance.expenses : null), sar, 'down', 'Finance ledger', undefined, 'No expenses were recorded for this period.'),
    line('Estimated net profit', (m) => m.finance.estimatedProfit, sar, 'up', 'Salla + finance ledger', 'salla', 'Needs the expenses of this period.')] });

  const priorities: string[] = [];
  if (bl.approvals) priorities.push(`Decide ${bl.approvals} ${bl.approvals === 1 ? 'item' : 'items'} in Waiting for You.`);
  if (bl.unanswered) priorities.push(`Answer ${bl.unanswered} waiting WhatsApp ${bl.unanswered === 1 ? 'conversation' : 'conversations'}; the longest has waited ${duration(bl.longestWaitSeconds)}.`);
  if (bl.delayed) priorities.push(`Move ${bl.delayed} delayed ${bl.delayed === 1 ? 'order' : 'orders'} forward.`);
  if (bl.overdue) priorities.push(`Clear ${bl.overdue} overdue ${bl.overdue === 1 ? 'task' : 'tasks'}.`);
  for (const i of integ) if (i.status === 'error') priorities.unshift(`Restore the ${NAME[i.provider]} connection. Its numbers are out of date until then.`);
  const day = (d: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(d));
  const notes = (['salla', 'whatsapp'] as const).flatMap((x) => { const d = cur.startsLate[x]; return on(x) && d ? [`${NAME[x]} records begin on ${day(d)}, so this period is ${new Date(d) >= p.to ? 'not covered' : 'only partly covered'}.`] : []; });
  if (on('salla') && cur.orders.unconfirmed) notes.push(`Salla has not yet said how much was paid on ${cur.orders.unconfirmed} ${cur.orders.unconfirmed === 1 ? 'order' : 'orders'}, so collected payments may be higher.`);
  if (!partial) for (const i of integ) if (behind(i, p.to)) notes.push(`${NAME[i.provider]} was last synchronised before this period ended (${i.last_sync_at ? day(i.last_sync_at) : 'never'}), so later activity is missing.`);
  const achievements = [
    ...sections.flatMap((s) => s.lines.filter((l) => l.change !== null && l.good && (l.good === 'up' ? l.change! >= 0.1 : l.change! <= -0.1) && (l.raw ?? 0) + (l.prev ?? 0) >= 5).map((l) => `${l.label} ${l.change! > 0 ? 'rose' : 'fell'} ${Math.abs(Math.round(l.change! * 100))}% to ${l.value}.`)),
    ...wins.slice(0, 2).map((w) => `${w.department === 'it' ? 'IT' : w.department[0].toUpperCase() + w.department.slice(1)} completed ${w.n} ${w.n === 1 ? 'task' : 'tasks'}.`),
  ].slice(0, 5);
  return {
    kind, partial, from: p.from.toISOString(), to: p.to.toISOString(), prevFrom: p.prevFrom.toISOString(), prevTo: p.prevTo.toISOString(), sections, backlog: bl,
    issues: issues.map((i) => ({ title: i.title, detail: i.description, taskId: i.id, priority: i.priority })), achievements, priorities, notes,
    sources: integ.map((i) => ({ provider: i.provider, status: i.status, lastSync: i.provider === 'whatsapp' ? i.last_event_at ?? i.last_sync_at : i.last_sync_at })),
  };
}

export async function saveReport(ws: Workspace, kind: MeetingKind, o: { complete?: boolean; at?: Date; ai?: boolean } = {}): Promise<string> {
  const at = o.at ?? new Date();
  const p = o.complete ? lastComplete(kind, at) : periodFor(kind, at);
  const data = await buildReport(ws, kind, p, !o.complete);
  const text = o.ai === false ? null : await narrate(data);
  const r = await one<{ id: string }>(
    `insert into hq.reports (workspace, kind, period_start, period_end, data, narrative, narrative_source) values ($1,$2,$3::timestamptz,$4::timestamptz,$5::text::jsonb,$6,$7)
     on conflict (workspace, kind, period_start) do update set period_end = excluded.period_end, data = excluded.data, narrative = excluded.narrative, narrative_source = excluded.narrative_source, created_at = now() returning id`,
    [ws, kind, p.from.toISOString(), p.to.toISOString(), JSON.stringify(data), text, text ? 'ai' : null]);
  await publish(ws, 'meetings');
  return r!.id;
}

/** A refund or cancellation changes the figures of the period in which the order was placed. Reports already written for it get the new figures; what they say about the open work of that day stays. */
export async function correctReports(ws: Workspace) {
  const old = await q<{ id: string; kind: MeetingKind; period_end: string; data: ReportData }>(
    `select id, kind, period_end, data from hq.reports r where workspace = $1 and data->>'partial' = 'false' and exists (select 1 from hq.orders o where o.workspace = r.workspace and o.created_at >= r.period_start and o.created_at < r.period_end and o.money_changed_at > r.created_at)
     order by period_start desc limit 6`, [ws]);
  for (const r of old) {
    const now = await buildReport(ws, r.kind, lastComplete(r.kind, new Date(new Date(r.period_end).getTime() + 1000)), false);
    const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
    const data: ReportData = { ...r.data, sections: now.sections, achievements: now.achievements, notes: [...(now.notes ?? []), `Corrected on ${day}: an order of this period was cancelled or refunded afterwards.`] };
    const text = await narrate(data);
    await q('update hq.reports set data = $2::text::jsonb, narrative = $3, narrative_source = $4, created_at = now() where id = $1::uuid', [r.id, JSON.stringify(data), text, text ? 'ai' : null]);
    await audit(ws, 'operations', 'report.corrected', r.kind);
  }
  if (old.length) await publish(ws, 'meetings');
  return old.length;
}

const readyTitle = (k: MeetingKind, from: Date) => { const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', ...o }).format(from); return k === 'daily' ? `Daily summary of ${f({ weekday: 'long', day: 'numeric', month: 'long' })}` : k === 'weekly' ? `Report of the week from ${f({ day: 'numeric', month: 'long' })}` : `Report of ${f({ month: 'long', year: 'numeric' })}`; };
const PATIENCE = 6 * 3600_000;
/**
 * Writes yesterday's, last week's and last month's reports once each has ended and every connected platform has
 * been read since. If one stays unreachable the report is written after six hours and says what is missing.
 */
export async function dueReports(ws: Workspace, at = new Date()) {
  const sources = await q<Source>('select provider, status, last_sync_at, last_event_at, cursor from hq.integrations where workspace = $1', [ws]);
  const loading = sources.some((i) => i.provider === 'salla' && i.status === 'connected' && modeOf(ws) === 'live' && !i.cursor?.backfillDone);
  for (const kind of ['daily', 'weekly', 'monthly'] as const) {
    const p = lastComplete(kind, at);
    if (at.getTime() - p.to.getTime() < PATIENCE && (loading || sources.some((i) => behind(i, p.to)))) continue;
    if (loading && !(await one(`select 1 from hq.reports where workspace = $1 limit 1`, [ws]))) continue; // first day: wait for the history
    const have = await one(`select 1 from hq.reports where workspace = $1 and kind = $2 and period_start = $3::timestamptz and (data->>'partial') = 'false'`, [ws, kind, p.from.toISOString()]);
    if (!have) { const id = await saveReport(ws, kind, { complete: true, at }); await reportReady(ws, id, readyTitle(kind, p.from)); await audit(ws, 'operations', 'report.generated', kind); }
  }
}
