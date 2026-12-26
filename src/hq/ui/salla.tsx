'use client';
import { useState } from 'react';
import type { DEPT_VIEWS, orderView } from '../core/views';
import type { OrderStage, PaymentState } from '../types';
import { ago, date, money, num, span, stamp, useHq, useLive } from './client';
import { BarChart, Btn, Card, Empty, Field, Form, Icon, NotConnected, rel, Source, Stat, Tabs, Tag } from './kit';
import { against, Coverage, isOff, Ranked, Search, useGrain, usePeriod, Wait } from './shared';

type SallaData = Awaited<ReturnType<(typeof DEPT_VIEWS)['salla']['get']>>;
type Order = SallaData['open'][number];
/** The three statuses our team works with, as Salla names them, and the ones that end an order early. */
export const STAGE: Record<OrderStage, { en: string; ar: string }> = {
  awaiting_payment: { en: 'Awaiting payment', ar: 'بانتظار الدفع' }, new: { en: 'Under review', ar: 'مراجعة طلب' }, in_progress: { en: 'In progress', ar: 'قيد التنفيذ' },
  completed: { en: 'Completed', ar: 'تم التنفيذ' }, cancelled: { en: 'Cancelled', ar: 'ملغي' }, refunded: { en: 'Refunded', ar: 'مسترجع' },
};
const FLOW = [['new', 'Waiting for our team to check it'], ['in_progress', 'The digital product is being made'], ['completed', 'Delivered to the customer']] as const;
const PAID: Record<PaymentState, [string, string]> = { paid: ['Paid', 'ok'], partly_paid: ['Partly paid', 'warn'], unpaid: ['Not paid', 'bad'], refunded: ['Refunded', 'bad'], partly_refunded: ['Partly refunded', 'warn'], unknown: ['Not stated by Salla', ''] };
const Payment = ({ o }: { o: Pick<Order, 'payment'> }) => <Tag tone={PAID[o.payment][1]}>{PAID[o.payment][0]}</Tag>;
const Status = ({ s }: { s: OrderStage }) => <Tag tone={`st-${s}`}>{STAGE[s].en} <bdi lang="ar">{STAGE[s].ar}</bdi></Tag>;
const goods = (o: Order) => (o.items.length ? o.items.map((i) => (i.quantity > 1 ? `${i.quantity} × ${i.name}` : i.name)).join(', ') : 'Product not stated by Salla');
const Due = ({ o }: { o: Order }) => (o.lateHours !== null ? <Tag tone="bad">{o.lateHours < 1 ? 'Late' : `Late by ${span(o.lateHours * 3600)}`}</Tag> : o.dueSoon ? <Tag tone="warn">Due {stamp(o.due_at!)}</Tag> : o.due_at && o.stage !== 'completed' ? <small>Due {stamp(o.due_at)}</small> : null);

export function SallaOffice() {
  const { state, path } = useHq(), [tab, setTab] = useState<'dashboard' | 'orders' | 'products' | 'team'>('dashboard'), [stage, setStage] = useState(''), [search, setSearch] = useState(''), off = isOff(state, 'salla');
  const { data, error } = useLive<SallaData>(off ? null : `dept/salla?${new URLSearchParams({ ...(stage && { stage }), ...(search && { q: search }) })}`, ['orders', 'products', 'integrations', 'settings', 'finance']);
  if (off) return <><Source p="salla" /><NotConnected p="salla" gives="Connect the store to see orders, sales and digital products." /></>;
  if (path[1]) return <OrderDetail key={path[1]} id={decodeURIComponent(path[1])} />;
  if (!data) return <><Source p="salla" /><Wait error={error} /></>;
  const pick = (s: string) => { setStage(s); setTab('orders'); };
  return (
    <>
      <div className="hq-bar"><Source p="salla" /><a className="hq-btn" href="https://s.salla.sa/" target="_blank" rel="noreferrer"><Icon n="open" s={16} />Open Salla</a></div>
      <Tabs label="Salla HQ" value={tab} set={setTab} items={[{ id: 'dashboard', label: 'Dashboard' }, { id: 'orders', label: 'Orders', n: data.delayed }, { id: 'products', label: 'Digital products' }, { id: 'team', label: 'Team' }]} />
      {tab === 'dashboard' && <Dashboard data={data} pick={pick} />}
      {tab === 'orders' && <Orders data={data} stage={stage} setStage={setStage} search={search} setSearch={setSearch} />}
      {tab === 'products' && <Products data={data} />}
      {tab === 'team' && <Team data={data} />}
    </>
  );
}

function Dashboard({ data, pick }: { data: SallaData; pick: (s: string) => void }) {
  const { go } = useHq(), per = usePeriod(), grain = useGrain(), { cur: now, prev: was } = data.compare[per.k], cur = now.orders!, prev = was.orders!, f = now.finance, rows = data.trend[grain.g], vs = against(per.vs, was, 'salla');
  const urgent = data.open.filter((o) => o.lateHours !== null || o.dueSoon || !o.assignee).sort((a, b) => (b.lateHours ?? -1) - (a.lateHours ?? -1) || Number(b.dueSoon) - Number(a.dueSoon)), total = Object.values(data.stages).reduce((a, b) => a + b, 0);
  return <>
    <Card title="Orders" aside={<span className="hq-copy dim">{num(total)} on record{data.since && ` since ${date(data.since, { day: 'numeric', month: 'short', year: 'numeric' })}`}</span>}>
      <div className="hq-flow">{FLOW.map(([s, what]) => <button type="button" key={s} className={`f-${s}`} onClick={() => pick(s)}><bdi lang="ar">{STAGE[s].ar}</bdi><b>{num(data.stages[s] ?? 0)}</b><span>{STAGE[s].en}</span><small>{what}</small></button>)}</div>
      <div className="hq-stats">
        <Stat label="New today" value={num(data.compare.daily.cur.orders!.total)} onClick={() => pick('')} />
        {(['awaiting_payment', 'cancelled', 'refunded'] as const).map((s) => <Stat key={s} label={STAGE[s].en} value={num(data.stages[s] ?? 0)} onClick={() => pick(s)} />)}
      </div>
      {data.payments.confirm + data.payments.unpaid > 0 && <button type="button" className="hq-link bad" onClick={() => go('tasks?rule=order-payment')}>{data.payments.confirm > 0 ? `Payments to confirm: ${num(data.payments.confirm)}` : `Orders not paid in time: ${num(data.payments.unpaid)}`}</button>}
    </Card>
    <Card title="Needs attention" aside={<span className="hq-row wrap">{data.delayed > 0 && <Tag tone="bad">{data.delayed} late</Tag>}{data.dueSoon > 0 && <Tag tone="warn">{data.dueSoon} due within {data.dueSoonHours}h</Tag>}{data.unassigned > 0 && <Tag>{data.unassigned} not assigned</Tag>}</span>}>
      {urgent.length ? <ul className="hq-cards">{urgent.slice(0, 6).map((o) => <OrderCard key={o.id} o={o} />)}</ul> : <Empty>No open order is late, due soon or without a responsible person.</Empty>}
      {urgent.length > 6 && <Btn small run={() => pick('')}>See all orders</Btn>}
    </Card>
    <Card title="Money" aside={per.tabs}>
      <div className="hq-stats">
        <Stat big label="Total sales" value={money(cur.sales)} delta={rel(cur.sales, prev.sales)} good="up" vs={vs} note="ordered, before refunds" />
        <Stat label="Collected payments" value={money(cur.collected)} delta={rel(cur.collected, prev.collected)} good="up" note={cur.unconfirmed ? `${num(cur.unconfirmed)} orders not stated by Salla` : 'paid, as Salla states'} />
        <Stat label="Refunds" value={money(cur.refunds)} delta={rel(cur.refunds, prev.refunds)} good="down" />
        <Stat label="Revenue" value={money(cur.revenue)} delta={rel(cur.revenue, prev.revenue)} good="up" note="sales minus refunds" />
        <Stat label="Average order" value={money(cur.average)} delta={rel(cur.average, prev.average)} good="up" />
        <Stat label="Orders received" value={num(cur.total)} delta={rel(cur.total, prev.total)} good="up" />
        {f && <><Stat label="Operating expenses" value={f.entries ? money(f.expenses) : 'None recorded'} onClick={() => go('finance')} /><Stat label="Estimated net profit" value={f.estimatedProfit === null ? 'Not available' : money(f.estimatedProfit)} tone={f.estimatedProfit !== null && f.estimatedProfit < 0 ? 'bad' : undefined} note={f.estimatedProfit === null ? 'record expenses in Finance' : 'revenue minus recorded expenses'} /></>}
      </div>
      <Coverage cur={now} prev={was} p="salla" />
      <p className="hq-copy dim">Sales leave out cancelled and unpaid orders. Collected payments include orders cancelled later. Refunds count in the period the order was placed. Sales are not profit.</p>
    </Card>
    <Card title="Trends" aside={grain.tabs}>
      <BarChart title={`Revenue per ${grain.name}`} format={money} data={rows.map((d) => ({ label: grain.label(d.key), value: d.revenue }))} />
      <BarChart title={`Orders per ${grain.name}`} height={84} data={rows.map((d) => ({ label: grain.label(d.key), value: d.orders }))} />
    </Card>
    <Card title="Sales by digital product, last 30 days"><Best data={data} /></Card>
  </>;
}
const Best = ({ data }: { data: SallaData }) => { const rows = data.byProduct.filter((p) => p.recent > 0).slice(0, 8), amounts = rows.every((p) => p.recentSales !== null); return rows.length ? <><Ranked rows={rows.map((p) => ({ name: p.name, v: amounts ? p.recentSales! : p.recent, text: p.recentSales === null ? `${num(p.recent)} sold` : money(p.recentSales), sub: p.recentSales === null ? 'Salla did not state the amount' : `${num(p.recent)} sold` }))} /><p className="hq-copy dim">Order lines of paid orders, before discounts on the whole order and partial refunds.</p></> : <Empty>No product was sold in the last 30 days.</Empty>; };

function OrderCard({ o }: { o: Order }) {
  const { go } = useHq();
  return <li><button type="button" className={`hq-order ${o.lateHours !== null ? 'late' : ''}`} onClick={() => go(`salla/${encodeURIComponent(o.id)}`)}>
    <span><b>{o.reference}</b><Due o={o} /></span><p dir="auto">{goods(o)}</p>
    <span><small dir="auto">{o.customer_name ?? 'Customer not shown'}</small><small>{money(o.total, o.currency)}</small></span>
    {o.stage === 'in_progress' && <i className="hq-meter" role="img" aria-label={`${o.progress}% done`}><i style={{ width: `${o.progress}%` }} /></i>}
    <span><small>{o.assignee ?? 'Not assigned'}</small>{o.stage === 'in_progress' ? <small>{o.progress}%</small> : o.stage === 'completed' ? <small>{o.completed_at ? stamp(o.completed_at) : 'Date not stated'}</small> : <Payment o={o} />}</span></button></li>;
}
function Orders({ data, stage, setStage, search, setSearch }: { data: SallaData; stage: string; setStage: (s: string) => void; search: string; setSearch: (s: string) => void }) {
  const { go } = useHq(), [board, setBoard] = useState(true), whole = board && !stage && !search;
  const column = (s: OrderStage) => (s === 'completed' ? data.orders.filter((o) => o.stage === s).sort((a, b) => (b.completed_at ?? b.status_since).localeCompare(a.completed_at ?? a.status_since)).slice(0, 12) : data.open.filter((o) => o.stage === s));
  return <Card title="Orders" aside={<Tabs label="Layout" value={whole ? 'board' : 'list'} set={(v) => { setBoard(v === 'board'); if (v === 'board') setStage(''); }} items={[{ id: 'board', label: 'Board' }, { id: 'list', label: 'List' }]} />}>
    <div className="hq-filters">
      <Search label="Search orders" hint={data.pii ? 'Order number, customer or employee' : 'Order number'} set={setSearch} />
      <select aria-label="Status" value={stage} onChange={(e) => setStage(e.target.value)}><option value="">All statuses</option>{Object.entries(STAGE).map(([k, v]) => <option key={k} value={k}>{v.en} · {v.ar}</option>)}</select>
    </div>
    {whole ? <div className="hq-kanban">{FLOW.map(([s]) => { const list = column(s), n = data.stages[s] ?? 0; return <section key={s} className={`f-${s}`}><h4><bdi lang="ar">{STAGE[s].ar}</bdi> {STAGE[s].en} <em>{num(n)}</em></h4>{list.length ? <ul className="hq-cards">{list.slice(0, 30).map((o) => <OrderCard key={o.id} o={o} />)}</ul> : <Empty>{s === 'completed' && n ? 'None among the newest orders.' : 'None'}</Empty>}{n > Math.min(30, list.length) && <button type="button" className="hq-link" onClick={() => setStage(s)}>See more</button>}</section>; })}</div>
      : <><div className="hq-scroll"><table className="hq-orders"><thead><tr><th>Order</th><th>Digital product</th><th>Customer</th><th>Amount</th><th>Status</th><th>Payment</th><th>Assigned to</th><th>Placed</th></tr></thead>
        <tbody>{data.orders.map((o) => <tr key={o.id}><td><button type="button" className="hq-link" onClick={() => go(`salla/${encodeURIComponent(o.id)}`)}>{o.reference}</button><Due o={o} /></td><td dir="auto" className="clip">{goods(o)}</td><td dir="auto">{data.pii ? o.customer_name ?? 'Unknown' : 'Hidden'}</td><td>{money(o.total, o.currency)}</td><td><Status s={o.stage} /></td><td><Payment o={o} />{o.paymentHours !== null && <small>{span(o.paymentHours * 3600)} late</small>}</td><td>{o.assignee ?? '–'}</td><td>{stamp(o.created_at)}</td></tr>)}</tbody></table></div>
        {!data.orders.length && <Empty>No order matches.</Empty>}{data.orders.length === 80 && <p className="hq-copy dim">Showing the newest 80. Search to find older ones.</p>}</>}
  </Card>;
}
function Products({ data }: { data: SallaData }) {
  return <>
    <Card title="Sales by digital product, last 30 days"><Best data={data} /></Card>
    <Card title="All digital products" aside={<span className="hq-copy dim">{num(data.products.length)} from Salla</span>}>
      <div className="hq-scroll"><table><thead><tr><th>Product</th><th>Price</th><th>Purchases</th><th>Sales</th><th>Last 30 days</th><th>Availability</th></tr></thead><tbody>{data.products.map((p) => <tr key={p.id}><td dir="auto">{p.url ? <a href={p.url} target="_blank" rel="noreferrer">{p.name}</a> : p.name}{p.sku && <small>{p.sku}</small>}</td><td>{p.price === null ? 'Not stated' : money(p.price, p.currency)}</td><td>{num(p.units)}<small>{num(p.orders)} orders</small></td><td>{p.sales === null ? 'Not stated' : money(p.sales)}</td><td>{num(p.recent)}</td>
        <td>{p.unlimited ? 'Always available' : p.quantity === null ? 'Not stated' : p.quantity <= 0 ? <Tag tone="bad">Sold out in Salla</Tag> : p.quantity <= data.lowStock ? <Tag tone="warn">{p.quantity} left to sell</Tag> : `${num(p.quantity)} left to sell`}</td></tr>)}</tbody></table></div>
      {!data.products.length && <Empty>No products have been synchronised yet.</Empty>}
    </Card>
  </>;
}
function Team({ data }: { data: SallaData }) {
  const { completed30: c } = data;
  return <>
    <Card title="Execution, last 30 days"><div className="hq-stats"><Stat label="Orders completed" value={num(c.count)} /><Stat label="Average execution time" value={span(c.averageSeconds)} note={c.known < c.count ? `known for ${num(c.known)} of them` : 'from In progress to Completed'} /><Stat label="Late now" value={num(data.delayed)} tone={data.delayed ? 'bad' : undefined} /><Stat label="Not assigned" value={num(data.unassigned)} tone={data.unassigned ? 'warn' : undefined} /></div></Card>
    <Card title="Who works on what">{data.team.length ? <div className="hq-scroll"><table><thead><tr><th>Employee</th><th>Open orders</th><th>In progress</th><th>Late</th><th>Completed, 30 days</th><th>Average time</th></tr></thead><tbody>{data.team.map((p) => <tr key={p.id}><td dir="auto">{p.name}</td><td>{num(p.open)}</td><td>{num(p.inProgress)}</td><td>{p.late ? <Tag tone="bad">{p.late}</Tag> : 0}</td><td>{num(p.completed30)}</td><td>{span(p.averageSeconds)}</td></tr>)}</tbody></table></div> : <Empty>No account may work on orders yet. The owner adds people in Settings.</Empty>}</Card>
  </>;
}

type Detail = NonNullable<Awaited<ReturnType<typeof orderView>>>;
/** Riyadh wall time, the way a date field wants it. */
const field = (iso: string | null) => (iso ? new Date(Date.parse(iso) + 10_800_000).toISOString().slice(0, 16) : '');
const REQUEST = [['under_review', 'Under review · مراجعة طلب'], ['in_progress', 'In progress · قيد التنفيذ'], ['completed', 'Completed · تم التنفيذ'], ['canceled', 'Cancelled · ملغي'], ['restoring', 'Return in progress · قيد الاسترجاع']];
function OrderDetail({ id }: { id: string }) {
  const { act, go, toast } = useHq(), { data, error, reload } = useLive<Detail>(`order/${encodeURIComponent(id)}`, ['orders', 'tasks']), [sure, setSure] = useState(false), [moving, setMoving] = useState<number | null>(null);
  const back = <button type="button" className="hq-link" onClick={() => go('salla')}><Icon n="back" s={16} /> All orders</button>;
  if (!data) return <>{back}<Wait error={error} /></>;
  const { order: o, canWrite, canApply } = data, open = o.stage === 'new' || o.stage === 'in_progress', step = o.stage === 'new' ? { slug: 'in_progress', label: 'Start work' } : o.stage === 'in_progress' ? { slug: 'completed', label: 'Mark as completed' } : null;
  const work = async (v: object, said: string) => { const r = await act('order.work', { orderId: id, ...v }); if (r !== undefined && said) toast('ok', said); void reload(); return r; };
  const move = async () => {
    const r = await act('order.requestStatus', { orderId: id, slug: step!.slug, reason: `${step!.label}, from the headquarters`, now: canApply }); setSure(false); void reload();
    if (r) toast('ok', canApply ? `Salla confirmed: ${step!.slug === 'completed' ? 'the order is completed' : 'the order is in progress'}.` : 'Sent for approval. Salla changes only after it is approved.');
  };
  return <>
    {back}
    <Card title={<>Order {o.reference}</>} aside={<Status s={o.stage} />}>
      <ol className="hq-steps">{FLOW.map(([s], i) => { const at = FLOW.findIndex(([x]) => x === o.stage); return <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}><bdi lang="ar">{STAGE[s].ar}</bdi><span>{STAGE[s].en}</span><small>{s === 'new' ? stamp(o.created_at) : s === 'in_progress' ? (o.started_at ? stamp(o.started_at) : i <= at ? 'Date not stated' : '') : o.stage === 'completed' ? (o.completed_at ? stamp(o.completed_at) : 'Date not stated') : ''}</small></li>; })}</ol>
      {o.lateHours !== null && <p className="hq-copy bad">{o.lateHours < 1 ? 'Late' : `Late by ${span(o.lateHours * 3600)}`}.</p>}
      {data.waiting.map((w) => <p key={w.id} className="hq-copy warn">Waiting for approval: {w.question} <button type="button" className="hq-link" onClick={() => go(`tasks/${w.id}`)}>Open #{w.number}</button></p>)}
      <div className="hq-row wrap">
        {canWrite && step && (sure ? <><span className="hq-copy">{step.slug === 'completed' ? 'Has the customer received the product? Salla will show the order as completed.' : 'Salla will show the order as in progress.'}</span><Btn kind="main" run={move}>{canApply ? `Yes, ${step.label.toLowerCase()}` : 'Ask for approval'}</Btn><Btn kind="ghost" run={() => setSure(false)}>Cancel</Btn></> : <Btn kind="main" icon="ok" run={() => setSure(true)}>{step.label}</Btn>)}
        {o.admin_url && <a className="hq-btn" href={o.admin_url} target="_blank" rel="noreferrer"><Icon n="open" s={16} />Open in Salla</a>}
      </div>
    </Card>
    <div className="hq-two even"><div>
      <Card title="Order"><dl className="hq-facts"><dt>Digital product</dt><dd>{o.items.length ? <ul>{o.items.map((i, k) => <li key={k} dir="auto">{i.quantity > 1 && `${i.quantity} × `}{i.name}{i.total !== null && <small dir="ltr"> {money(i.total, o.currency)}</small>}</li>)}</ul> : 'Not stated by Salla'}</dd>
        <dt>Order value</dt><dd><b>{money(o.total, o.currency)}</b></dd><dt>Payment</dt><dd><Payment o={o} />{o.payment_method && <small> {o.payment_method.replace(/_/g, ' ')}</small>}{o.paid !== null && <small> {money(o.paid, o.currency)} received</small>}{o.refunded > 0 && <small> {money(o.refunded, o.currency)} paid back</small>}</dd>
        <dt>Created</dt><dd>{stamp(o.created_at)}</dd><dt>Status in Salla</dt><dd><bdi>{o.status_name}</bdi>, since {stamp(o.status_since)}</dd></dl></Card>
      <Card title="Customer">{data.pii ? <dl className="hq-facts"><dt>Name</dt><dd dir="auto">{o.customer_name ?? 'Not stated'}</dd><dt>Phone</dt><dd>{o.customer_phone ? <a href={`tel:+${o.customer_phone}`}>+{o.customer_phone}</a> : 'Not stated'}</dd>{o.city && <><dt>City</dt><dd dir="auto">{o.city}</dd></>}<dt>Order notes</dt><dd dir="auto">{o.notes ?? 'None'}</dd></dl> : <Empty>Customer details are hidden for your role.</Empty>}</Card>
    </div><div>
      <Card title={o.stage === 'completed' ? 'Completion record' : 'Execution'}>
        <dl className="hq-facts"><dt>Assigned to</dt><dd>{canWrite && open ? <select aria-label="Assigned to" value={o.assignee_user ?? ''} onChange={(e) => work({ assignee: e.target.value || null }, e.target.value ? 'Assigned.' : 'Nobody is assigned now.')}><option value="">{o.assignee && !o.assignee_user ? o.assignee : 'Not assigned'}</option>{o.assignee_user && !data.people.some((p) => p.id === o.assignee_user) && <option value={o.assignee_user}>{o.assignee}</option>}{data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select> : o.assignee ?? 'Nobody was assigned'}</dd>
          {(o.started_at || o.stage !== 'new') && <><dt>Started</dt><dd>{o.started_at ? stamp(o.started_at) : 'Not stated by Salla'}</dd></>}
          {o.stage === 'completed' ? <><dt>Completed</dt><dd>{o.completed_at ? stamp(o.completed_at) : 'Not stated by Salla'}</dd><dt>Duration</dt><dd>{o.durationSeconds === null ? 'Not known' : span(o.durationSeconds)}</dd></> : open && <>
            <dt>Progress</dt><dd>{canWrite && o.stage === 'in_progress' ? <span className="hq-range"><input type="range" min={0} max={100} step={5} aria-label="Progress" value={moving ?? o.progress} onChange={(e) => setMoving(Number(e.target.value))} onPointerUp={() => { if (moving !== null && moving !== o.progress) void work({ progress: moving }, '').then(() => setMoving(null)); else setMoving(null); }} onKeyUp={(e) => { if (moving !== null && moving !== o.progress && /Arrow|Page|Home|End/.test(e.key)) void work({ progress: moving }, '').then(() => setMoving(null)); }} /><b>{moving ?? o.progress}%</b></span> : o.stage === 'new' ? 'Not started' : `${o.progress}%`}</dd>
            <dt>Expected</dt><dd>{o.due_at ? stamp(o.due_at) : 'No date set'} {o.dueSoon && <Tag tone="warn">Soon</Tag>}</dd></>}</dl>
        {canWrite && open && <Form label="Save date" kind="soft" reset={false} onSave={(v) => work({ dueAt: v.due ? new Date(`${v.due}:00+03:00`).toISOString() : null }, 'Saved.')}><Field label="Expected completion, Riyadh time"><input key={o.due_at} name="due" type="datetime-local" defaultValue={field(o.due_at)} /></Field></Form>}
      </Card>
      <Card title="Internal notes" aside={<span className="hq-copy dim">Only our team sees these</span>}>
        {data.notes.length ? <ul className="hq-log notes">{data.notes.map((n, i) => <li key={i}><time title={stamp(n.at)}>{ago(n.at)}</time><div><b>{n.author}</b><p dir="auto">{n.body}</p></div></li>)}</ul> : <Empty>{data.pii ? 'No notes yet.' : 'Notes are hidden for your role.'}</Empty>}
        {canWrite && <Form label="Add note" kind="soft" onSave={async (v) => { const r = await act('order.note', { orderId: id, note: v.note }); void reload(); return r; }}><Field label="New note"><textarea name="note" rows={2} required maxLength={2000} dir="auto" /></Field></Form>}
      </Card>
    </div></div>
    {canWrite && <details className="hq-card hq-more"><summary>Another status, cancellation or return</summary><p className="hq-copy dim">These always wait for an approval. Salla changes only after it.</p>
      <Form label="Ask for approval" kind="soft" className="row" onSave={async (v) => { const r = await act('order.requestStatus', { orderId: id, slug: v.slug, reason: v.reason }); if (r) toast('ok', 'Sent for approval.', 'tasks?view=waiting'); void reload(); return r; }}>
        <Field label="Change status to"><select name="slug">{REQUEST.filter(([s]) => s !== o.status_slug).map(([s, l]) => <option key={s} value={s}>{l}</option>)}</select></Field><Field label="Reason"><input name="reason" required maxLength={500} dir="auto" /></Field></Form></details>}
  </>;
}
