'use client';
import { useState } from 'react';
import type { Metrics } from '../reports/metrics';
import type { Task } from '../types';
import { ago, compact, date, money, num, pct, span, stamp, time, useHq, useLive } from './client';
import { BarChart, Btn, Card, Empty, Field, Form, Icon, NotConnected, rel, Source, Stat, Tabs, Tag } from './kit';
import { against, Coverage, isOff, PERIODS, Ranked, usePeriod, Wait, type Compare, type Kind } from './shared';
import { TaskRow } from './tasks';

/* ================= TikTok ================= */
interface Video { id: string; title: string | null; url: string | null; created_at: string; views: number; likes: number; comments: number; shares: number; engagement: number | null; vsMedian: number | null }
interface SocialData { compare: Compare; videos: Video[]; best: Video[]; worst: Video[]; totals: { views: number; likes: number; comments: number; shares: number }; engagement: number | null; median: number; followers: number | null; trend: { day: string; views: number | null; followers: number | null }[]; ideas: { title: string; why: string }[]; missingScopes: { scope: string; gives: string }[] }
const vids = (v: Video[]) => v.map((x) => ({ name: x.title ?? 'Untitled', v: x.views, text: `${compact(x.views)} views`, sub: `${date(x.created_at)} · ${pct(x.engagement)} engagement · ${compact(x.likes)} likes`, url: x.url }));

export function SocialOffice() {
  const { state, act, toast, can } = useHq(), per = usePeriod(), off = isOff(state, 'tiktok'), { data, error } = useLive<SocialData>(off ? null : 'dept/social', ['social', 'integrations']);
  if (off) return <><Source p="tiktok" /><NotConnected p="tiktok" gives="Connect the TikTok account to see followers, views and how each video performs." /></>;
  if (!data) return <><Source p="tiktok" /><Wait error={error} /></>;
  const cur = data.compare[per.k].cur.tiktok, prev = data.compare[per.k].prev.tiktok;
  return (
    <>
      <Source p="tiktok" />
      {data.missingScopes.length > 0 && <Card title="Some permissions were not granted"><ul className="hq-list">{data.missingScopes.map((s) => <li key={s.scope}><b>{s.scope}</b>: {s.gives}</li>)}</ul><p className="hq-copy">These numbers stay empty until the permission is approved for the TikTok app and the account is connected again.</p></Card>}
      <Card title="Growth" aside={per.tabs}><div className="hq-stats">
        <Stat big label="Views gained" value={cur.views === null ? 'Not yet' : num(cur.views)} delta={rel(cur.views, prev.views)} good="up" vs={per.vs} note={cur.views === null ? 'needs two daily snapshots' : undefined} /><Stat label="Followers" value={num(data.followers)} note={cur.followerGain === null ? undefined : `${cur.followerGain >= 0 ? '+' : ''}${num(cur.followerGain)} in this period`} /><Stat label="Videos published" value={num(cur.published)} delta={rel(cur.published, prev.published)} good="up" /><Stat label="Engagement" value={pct(data.engagement)} note="recent videos" /></div></Card>
      <Card title="Latest videos together"><div className="hq-stats"><Stat label="Views" value={compact(data.totals.views)} /><Stat label="Likes" value={compact(data.totals.likes)} /><Stat label="Comments" value={compact(data.totals.comments)} /><Stat label="Shares" value={compact(data.totals.shares)} /></div></Card>
      {data.trend.length > 1 && <Card><BarChart title="Views gained per day" data={data.trend.map((d) => ({ label: date(d.day), value: d.views }))} /></Card>}
      <Card title="Most viewed">{data.best.length ? <Ranked rows={vids(data.best)} /> : <Empty>No videos were returned by TikTok.</Empty>}</Card>
      {data.worst.length > 0 && <Card title="Least viewed" aside={<span className="hq-copy dim">Older than 3 days</span>}><Ranked rows={vids(data.worst)} /></Card>}
      <Card title="Content opportunities">{data.ideas.length ? <ul className="hq-ideas">{data.ideas.map((i) => <li key={i.title}><b dir="auto">{i.title}</b><p>{i.why}</p>{can('tasks.write') && <Btn small icon="add" run={async () => { if (await act('task.create', { title: i.title.slice(0, 160), description: i.why, department: 'creative' })) toast('ok', 'Added to the creative team’s tasks.'); }}>Create task</Btn>}</li>)}</ul> : <Empty>At least 8 videos are needed before suggestions mean anything.</Empty>}</Card>
    </>
  );
}

/* ================= Finance ================= */
const CATS: Record<string, string> = { salaries: 'Salaries and freelancers', software: 'Software and licences', marketing: 'Marketing', payment_fees: 'Payment and store fees', cost_of_goods: 'Direct cost of products', rent: 'Rent', other: 'Other' };
interface FinData { compare: Compare; expenses: { id: string; category: string; amount: number; note: string; spent_on: string; created_by: string }[]; series: { month: string; revenue: number | null; partial: boolean; expenses: number; profit: number | null }[]; byCategory: { category: string; amount: number }[]; canWrite: boolean }
export function FinanceOffice() {
  const { act, state } = useHq(), [k, setK] = useState<Kind>('monthly'), { data, error } = useLive<FinData>('dept/finance', ['finance', 'orders', 'integrations']), off = isOff(state, 'salla');
  if (!data) return <Wait error={error} />;
  const { cur, prev } = data.compare[k], vs = PERIODS.find((p) => p.id === k)!.vs, f = cur.finance;
  return (
    <>
      <Source p="salla" />
      <Card title="Money" aside={<Tabs label="Period" value={k} set={setK} items={PERIODS} />}>
        <dl className="hq-ledger">
          {([['Total sales', off ? null : cur.orders.sales, prev.orders.sales, 'Orders placed, without cancelled and unpaid ones', 'up'], ['Collected payments', off ? null : cur.orders.collected, prev.orders.collected, cur.orders.unconfirmed ? `What customers paid, as Salla states. ${num(cur.orders.unconfirmed)} orders are not stated` : 'What customers paid, as Salla states, also for orders cancelled later', 'up'], ['Refunds', off ? null : -cur.orders.refunds, -prev.orders.refunds, 'Refunded orders, and parts paid back', null], ['Revenue', off ? null : cur.orders.revenue, prev.orders.revenue, 'Total sales minus refunds', 'up'], ['Operating expenses', f.entries ? -f.expenses : null, prev.finance.entries ? -prev.finance.expenses : null, f.entries ? `${f.entries} recorded entries, ${money(f.marketing)} of it marketing` : 'Nothing recorded for this period', null]] as const).map(([l, v, p, note, good]) => <div key={l} className={l === 'Revenue' ? 'sum' : ''}><dt>{l}<small>{note}</small></dt><dd>{v === null ? 'No data' : money(v)}{v !== null && good && <small>{(() => { const r = rel(v, p); return r === null ? '' : `${r >= 0 ? '+' : ''}${Math.round(r * 100)}% ${vs}`; })()}</small>}</dd></div>)}
          <Coverage cur={cur} prev={prev} p="salla" />
          <div className="sum"><dt>Estimated net profit<small>{f.estimatedProfit === null ? 'Needs complete sales records and at least one recorded expense for this period.' : 'Revenue minus recorded expenses. Expenses nobody recorded are missing from it, so it is an estimate, not accounting.'}</small></dt><dd>{f.estimatedProfit === null || off ? 'Not available' : money(f.estimatedProfit)}</dd></div>
        </dl>
      </Card>
      <Card>{data.series.some((s) => s.partial && s.revenue !== null) && <p className="hq-copy dim">Months without a bar are before the synchronised records. The first bar covers only part of its month.</p>}<BarChart title="Revenue by month" format={money} data={data.series.map((s) => ({ label: date(`${s.month}-15`, { month: 'short', year: '2-digit' }), value: s.revenue }))} /><BarChart title="Expenses by month" height={90} format={money} data={data.series.map((s) => ({ label: date(`${s.month}-15`, { month: 'short', year: '2-digit' }), value: s.expenses }))} /></Card>
      {data.byCategory.length > 0 && <Card title="This month's expenses"><Ranked rows={data.byCategory.map((c) => ({ name: CATS[c.category] ?? c.category, v: c.amount, text: money(c.amount) }))} /></Card>}
      <Card title="Expenses">
        {data.canWrite && <Form label="Add expense" kind="soft" className="row" onSave={(v) => act('expense.add', { category: v.category, amount: Number(v.amount), note: v.note, spentOn: v.spentOn }).then((r) => r === undefined ? undefined : 1)}>
          <Field label="Category"><select name="category">{Object.entries(CATS).map(([c, l]) => <option key={c} value={c}>{l}</option>)}</select></Field><Field label="Amount, SAR"><input name="amount" type="number" min="0.01" step="0.01" required /></Field><Field label="Date"><input name="spentOn" type="date" required defaultValue={new Date(Date.now() + 10_800_000).toISOString().slice(0, 10)} /></Field><Field label="Note"><input name="note" maxLength={300} /></Field></Form>}
        {data.expenses.length ? <div className="hq-scroll"><table><thead><tr><th>Date</th><th>Category</th><th>Amount</th><th>Note</th><th>Added by</th><th /></tr></thead><tbody>{data.expenses.map((e) => <tr key={e.id}><td>{date(e.spent_on)}</td><td>{CATS[e.category] ?? e.category}</td><td>{money(e.amount)}</td><td dir="auto">{e.note}</td><td>{e.created_by}</td><td>{data.canWrite && <Btn small kind="ghost" icon="trash" aria-label={`Remove ${CATS[e.category] ?? e.category} ${e.amount}`} run={() => act('expense.remove', { id: e.id })} />}</td></tr>)}</tbody></table></div> : <Empty>No expenses are recorded. Salla does not provide them, so they are entered here.</Empty>}
      </Card>
    </>
  );
}

/* ================= Central, IT, Creative ================= */
interface Intel { week: Metrics; before: Metrics; backlog: { delayed: number; unanswered: number; overdue: number; approvals: number; longestWaitSeconds: number | null; open: number }; problems: { rule: string | null; department: string; n: number; overdue: number }[]; best: { title: string | null; views: number; url: string | null } | null }
const RULES: Record<string, string> = { 'order-review': 'New orders to review', 'order-work': 'Digital orders to complete', 'order-delay': 'Late orders', 'order-payment': 'Payments to confirm', 'low-stock': 'Products almost or fully sold out', 'wa-unanswered': 'WhatsApp customers past the reply target', 'wa-complaint': 'Complaints and refund requests', 'content-hit': 'Strong videos without a follow-up', 'integration-down': 'Failing connections', 'site-down': 'Website not reachable' };
export function CentralOffice() {
  const { state, go } = useHq(), { data, error } = useLive<Intel>('dept/central', ['orders', 'whatsapp', 'social', 'tasks', 'integrations', 'finance']);
  if (!data) return <Wait error={error} />;
  const w = data.week, b = data.before, vs = 'vs the 7 days before', miss = <span className="dim">Not connected</span>;
  return (
    <>
      <Card title="Company, last 7 days"><div className="hq-stats">
        <Stat big label="Revenue" value={isOff(state, 'salla') ? miss : money(w.orders.revenue)} delta={isOff(state, 'salla') ? null : rel(w.orders.revenue, b.orders.revenue)} good="up" vs={vs} note="Salla" /><Stat label="Orders" value={isOff(state, 'salla') ? miss : num(w.orders.total)} delta={rel(w.orders.total, b.orders.total)} good="up" note="Salla" />
        <Stat label="Response rate" value={isOff(state, 'whatsapp') ? miss : pct(w.whatsapp.rate)} delta={rel(w.whatsapp.rate, b.whatsapp.rate)} good="up" note="WhatsApp" /><Stat label="Views gained" value={isOff(state, 'tiktok') ? miss : num(w.tiktok.views)} delta={rel(w.tiktok.views, b.tiktok.views)} good="up" note="TikTok" /><Stat label="Tasks completed" value={num(w.tasks.completed)} delta={rel(w.tasks.completed, b.tasks.completed)} good="up" note="Task board" /></div></Card>
      <Card title="Biggest open problems">{data.problems.length ? <ul className="hq-problems">{data.problems.map((p) => <li key={`${p.rule}${p.department}`}><button type="button" onClick={() => go(p.rule ? `tasks?rule=${p.rule}` : `tasks?dept=${p.department}`)}><b>{p.n}</b><span>{p.rule ? RULES[p.rule] ?? p.rule : `Other ${p.department} tasks`}</span>{p.overdue > 0 && <Tag tone="bad">{p.overdue} overdue</Tag>}</button></li>)}</ul> : <Empty>Nothing is open right now.</Empty>}</Card>
      <Card title="Best content in 30 days, by engagement">{data.best ? <p className="hq-copy" dir="auto"><b>{data.best.url ? <a href={data.best.url} target="_blank" rel="noreferrer">{data.best.title ?? 'Untitled'}</a> : data.best.title ?? 'Untitled'}</b> with {num(data.best.views)} views. Source: TikTok.</p> : <Empty>No TikTok video from the last 30 days is synchronised.</Empty>}</Card>
      <Assistant />
    </>
  );
}
export function Assistant() {
  const { act, state, can } = useHq(), [log, setLog] = useState<{ role: 'user' | 'assistant'; text: string; source?: string }[]>([]), [q, setQ] = useState(''), [busy, setBusy] = useState(false);
  if (!can('reports.read')) return null;
  const ask = async (question: string) => { if (!question.trim() || busy) return; setBusy(true); setQ(''); const history = log.map(({ role, text }) => ({ role, text })); setLog([...log, { role: 'user', text: question }]); const r = await act<{ text: string; source: string }>('assistant.ask', { question, history }); if (r) setLog((l) => [...l, { role: 'assistant', text: r.text, source: r.source }]); setBusy(false); };
  return (
    <Card title="Ask about the company" aside={!state.aiReady && <span className="hq-copy dim">Direct answers only, no AI key</span>}>
      {log.length > 0 && <div className="hq-thread chat" aria-live="polite">{log.map((m, i) => <div key={i} className={m.role === 'user' ? 'out' : 'in'}><p dir="auto">{m.text}</p>{m.source && <small>{m.source === 'ai' ? 'Written by AI from company records' : 'Read directly from company records'}</small>}</div>)}{busy && <div className="in"><p>Looking it up…</p></div>}</div>}
      {!log.length && <div className="hq-chips">{['What happened today?', 'Why are orders delayed?', 'How many WhatsApp conversations are unanswered?', 'What needs approval?', 'What should be the priority tomorrow?', 'وش أهم أولويات بكرة؟'].map((s) => <button type="button" key={s} onClick={() => ask(s)}>{s}</button>)}</div>}
      <form className="hq-ask" onSubmit={(e) => { e.preventDefault(); void ask(q); }}><input dir="auto" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask in English or Arabic" aria-label="Question" maxLength={600} /><Btn kind="main" icon="send" disabled={busy || !q.trim()} aria-label="Ask" /></form>
    </Card>
  );
}

interface ItData { heartbeat: string | null; integrations: { provider: string; status: string; lastSync: string | null; lastEvent: string | null; error: string | null; freshness: string }[]; hooks: { provider: string; total: number; processed: number; failed: number; last: string }[]; failing: { id: string; provider: string; type: string; status: string; attempts: number; error: string; received_at: string }[]; checks: { ok: boolean; status: number | null; ms: number | null; error: string | null; at: string }[]; websiteUrl: string; runs: { employee_id: string; kind: string; status: string; summary: string | null; started_at: string }[]; audit: { actor: string; action: string; target: string | null; at: string }[] }
export function ItOffice() {
  const { state, act, toast } = useHq(), { data, error, reload } = useLive<ItData>('dept/it', ['it', 'integrations', 'employees', 'tasks']);
  if (!data) return <Wait error={error} />;
  const c = data.checks[0], okRate = data.checks.length ? data.checks.filter((x) => x.ok).length / data.checks.length : null, name = (id: string) => state.employees.find((e) => e.id === id)?.name ?? id;
  return (
    <>
      <Card title="Background checks" aside={data.heartbeat && Date.now() - +new Date(data.heartbeat) < 45 * 60_000 ? <Tag tone="ok">Running</Tag> : <Tag tone="bad">Stopped</Tag>}><p className="hq-copy">Last run {ago(data.heartbeat)}. They read the platforms again, open and close tasks, and write reports. They run every 15 minutes, and about once a minute while this page is open.</p></Card>
      <Card title="Connections"><div className="hq-scroll"><table><thead><tr><th>Platform</th><th>State</th><th>Last sync</th><th>Webhooks, 7 days</th></tr></thead><tbody>{data.integrations.map((i) => { const h = data.hooks.find((x) => x.provider === i.provider); return <tr key={i.provider}><td>{{ salla: 'Salla', whatsapp: 'WhatsApp', tiktok: 'TikTok' }[i.provider]}</td><td><Tag tone={i.status === 'error' ? 'bad' : i.status === 'connected' ? 'ok' : ''}>{i.status.replace('_', ' ')}</Tag>{i.error && i.status === 'error' && <small>{i.error}</small>}</td><td>{ago(i.lastSync)}</td><td>{h ? `${num(h.processed)} of ${num(h.total)} processed${h.failed ? `, ${h.failed} failed` : ''}` : 'None received'}</td></tr>; })}</tbody></table></div></Card>
      <Card title="Website">{!data.websiteUrl ? <Empty>No website address is set. The owner can add one in Settings.</Empty> : !c ? <Empty>{state.workspace === 'demo' ? 'The website is only checked in the live workspace.' : 'The first check has not run yet.'}</Empty> : <div className="hq-stats"><Stat label={data.websiteUrl.replace(/^https?:\/\//, '')} value={c.ok ? 'Reachable' : 'Down'} tone={c.ok ? undefined : 'bad'} note={`checked ${ago(c.at)}`} /><Stat label="Response" value={c.ms === null ? '–' : `${num(c.ms)} ms`} /><Stat label="Successful checks" value={pct(okRate)} note={`last ${data.checks.length}`} /></div>}</Card>
      {data.failing.length > 0 && <Card title="Failed webhooks"><ul className="hq-list">{data.failing.map((f) => <li key={f.id}><b>{f.provider}</b> {f.type}: {f.error} <small>{f.status === 'dead' ? `Gave up after ${f.attempts} attempts` : `Attempt ${f.attempts}, will retry`} · {ago(f.received_at)}</small> <Btn small run={async () => { const r = await act<{ message: string }>('webhook.retry', { id: f.id }); if (r) toast('ok', r.message); void reload(); }}>Try again</Btn></li>)}</ul></Card>}
      <Card title="What the agents did">{data.runs.length ? <ul className="hq-log">{data.runs.map((r, i) => <li key={i}><time>{time(r.started_at)}</time><div><b>{name(r.employee_id)}</b>: {r.kind}{r.status === 'failed' && <Tag tone="bad">Failed</Tag>}<p>{r.summary ?? 'Running'}</p></div></li>)}</ul> : <Empty>No check has run yet.</Empty>}</Card>
      {data.audit.length > 0 && <Audit rows={data.audit} />}
    </>
  );
}
export const Audit = ({ rows }: { rows: ItData['audit'] }) => <Card title="Audit log"><ul className="hq-log">{rows.map((a, i) => <li key={i}><time>{stamp(a.at)}</time><div><b>{a.actor}</b> {a.action}<p dir="auto">{a.target}</p></div></li>)}</ul></Card>;

export function CreativeOffice() {
  const { act, toast, can } = useHq(), { data, error } = useLive<{ ideas: SocialData['ideas']; best: Video[]; tasks: Task[] }>('dept/creative', ['tasks', 'social']);
  if (!data) return <Wait error={error} />;
  const open = data.tasks.filter((t) => t.status !== 'completed');
  return (
    <>
      <Card title="Creative tasks" aside={<Tag>{open.length} open</Tag>}>{open.length ? <ul className="hq-tasks">{open.map((t) => <TaskRow key={t.id} t={t} />)}</ul> : <Empty>No creative task is open. The social team adds one when a video clearly beats the account's usual range.</Empty>}
        {can('tasks.write') && <Form label="Add task" kind="soft" className="row" onSave={async (v) => { const r = await act('task.create', { title: v.title, department: 'creative' }); if (r) toast('ok', 'Task added.'); return r; }}><Field label="New task"><input name="title" required maxLength={160} /></Field></Form>}</Card>
      <Card title="What is working">{data.best.length ? <Ranked rows={vids(data.best)} /> : <Empty>Video results appear here once TikTok is connected and your role includes them.</Empty>}</Card>
      {data.ideas.length > 0 && <Card title="Ideas from the numbers"><ul className="hq-ideas">{data.ideas.map((i) => <li key={i.title}><b dir="auto">{i.title}</b><p>{i.why}</p></li>)}</ul></Card>}
    </>
  );
}
