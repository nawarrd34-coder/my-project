'use client';
import { useEffect, useRef, useState } from 'react';
import type { Template } from '../integrations/whatsapp';
import type { Metrics } from '../reports/metrics';
import type { OrderStage, Task } from '../types';
import { ago, compact, date, money, num, pct, span, stamp, time, useHq, useLive } from './client';
import { BarChart, Btn, Card, Empty, Field, Form, Icon, NotConnected, rel, Source, Stat, Tabs, Tag } from './kit';
import { TaskRow } from './tasks';

type Compare = Record<'daily' | 'weekly' | 'monthly', { cur: Metrics; prev: Metrics }>;
type Kind = keyof Compare;
const PERIODS: { id: Kind; label: string; vs: string }[] = [{ id: 'daily', label: 'Today', vs: 'vs yesterday, same time' }, { id: 'weekly', label: 'This week', vs: 'vs last week, same days' }, { id: 'monthly', label: 'This month', vs: 'vs last month, same days' }];
/** Says so when the period before is only partly on record, instead of showing a change that means nothing. */
const against = (vs: string, prev: Metrics, p: 'salla' | 'whatsapp') => (prev.startsLate[p] ? undefined : vs);
const Coverage = ({ cur, prev, p }: { cur: Metrics; prev: Metrics; p: 'salla' | 'whatsapp' }) => (cur.startsLate[p] ? <p className="hq-copy warn">Records start on {date(cur.startsLate[p]!)}, so this period is not complete.</p> : prev.startsLate[p] ? <p className="hq-copy dim">Records start on {date(prev.startsLate[p]!)}, so there is no full earlier period to compare with yet.</p> : null);
const usePeriod = () => { const [k, set] = useState<Kind>('daily'); return { k, vs: PERIODS.find((p) => p.id === k)!.vs, tabs: <Tabs label="Period" value={k} set={set} items={PERIODS} /> }; };
const Wait = ({ error }: { error: string | null }) => (error ? <Empty>{error}</Empty> : <div className="hq-skeleton" aria-label="Loading"><i /><i /><i /></div>);
const isOff = (s: ReturnType<typeof useHq>['state'], p: string) => { const i = s.integrations.find((x) => x.provider === p); return !i || ((i.status === 'not_configured' || i.status === 'configured') && i.freshness === 'none'); };

function Search({ label, hint, set }: { label: string; hint: string; set: (v: string) => void }) {
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  return <label className="hq-search"><Icon n="search" s={16} /><input type="search" placeholder={hint} aria-label={label} onChange={(e) => { const v = e.target.value; clearTimeout(t.current); t.current = setTimeout(() => set(v), 300); }} /></label>;
}

/* ================= Salla ================= */
interface SallaData {
  compare: Compare; stages: Partial<Record<OrderStage, number>>; delayed: number; payments: { confirm: number; unpaid: number }; lowStock: number; trend: { day: string; orders: number; sales: number }[]; top: { name: string; units: number; orders: number; sales: number | null }[];
  products: { id: string; name: string; sku: string | null; price: number; currency: string; quantity: number | null; unlimited: boolean; sold: number | null; url: string | null }[];
  orders: Order[]; canRequest: boolean; pii: boolean;
}
interface Order { id: string; reference: string; status_slug: string; status_name: string; stage: OrderStage; total: number; currency: string; customer_name: string | null; customer_phone: string | null; city: string | null; items: { name: string; quantity: number }[]; shipping_status: string | null; payment_method: string | null; created_at: string; status_since: string; refunded: number; delayedHours: number | null; paymentHours: number | null }
const STAGE: Record<OrderStage, string> = { awaiting_payment: 'Awaiting payment', new: 'Awaiting processing', in_progress: 'In progress', ready: 'Ready', shipped: 'Shipped', completed: 'Completed', cancelled: 'Cancelled', refunded: 'Returned or refunded' };
const NEXT_STEP: Record<OrderStage, string> = { awaiting_payment: 'Wait for payment', new: 'Review and start', in_progress: 'Prepare and pack', ready: 'Hand to carrier', shipped: 'Track delivery', completed: 'None', cancelled: 'None', refunded: 'None' };

export function SallaOffice() {
  const { state, go } = useHq(), [tab, setTab] = useState<'overview' | 'orders' | 'products'>('overview'), [stage, setStage] = useState(''), [search, setSearch] = useState(''), [open, setOpen] = useState<string | null>(null), per = usePeriod();
  const off = isOff(state, 'salla');
  const { data, error } = useLive<SallaData>(off ? null : `dept/salla?${new URLSearchParams({ ...(stage && { stage }), ...(search && { q: search }) })}`, ['orders', 'products', 'integrations', 'settings']);
  if (off) return <><Source p="salla" /><NotConnected p="salla" gives="Connect the store to see orders, sales, products and stock." /></>;
  if (!data) return <><Source p="salla" /><Wait error={error} /></>;
  const c = data.compare, cur = c[per.k].cur.orders, prev = c[per.k].prev.orders, pick = (s: string) => { setStage(s); setTab('orders'); };
  const low = data.products.filter((p) => !p.unlimited && p.quantity !== null && p.quantity <= data.lowStock);
  return (
    <>
      <Source p="salla" />
      <Tabs label="Salla HQ" value={tab} set={setTab} items={[{ id: 'overview', label: 'Overview' }, { id: 'orders', label: 'Orders' }, { id: 'products', label: 'Products', n: low.length }]} />
      {tab === 'overview' && <>
        <Card title="Orders by stage" aside={<span className="hq-row">{data.payments.confirm + data.payments.unpaid > 0 && <button type="button" className="hq-link bad" onClick={() => go('tasks?rule=order-payment')}>{data.payments.confirm ? `${data.payments.confirm} payments to confirm` : `${data.payments.unpaid} unpaid`}</button>}{data.delayed ? <button type="button" className="hq-link bad" onClick={() => go('tasks?rule=order-delay')}>{data.delayed} delayed</button> : <Tag tone="ok">None delayed</Tag>}</span>}>
          <div className="hq-stages">
            <button type="button" onClick={() => pick('')}><b>{num(c.daily.cur.orders.total)}</b><span>New today</span></button>
            {(['awaiting_payment', 'new', 'in_progress', 'ready', 'shipped', 'completed', 'cancelled', 'refunded'] as OrderStage[]).map((s) => <button type="button" key={s} onClick={() => pick(s)}><b>{num(data.stages[s] ?? 0)}</b><span>{STAGE[s]}</span></button>)}
          </div>
        </Card>
        <Card title="Sales" aside={per.tabs}>
          <div className="hq-stats">
            <Stat big label="Sales" value={money(cur.sales)} delta={rel(cur.sales, prev.sales)} good="up" vs={against(per.vs, c[per.k].prev, 'salla')} />
            <Stat label="Orders received" value={num(cur.total)} delta={rel(cur.total, prev.total)} good="up" />
            <Stat label="Average order" value={money(cur.average)} delta={rel(cur.average, prev.average)} good="up" />
            <Stat label="Net after returns" value={money(cur.revenue)} delta={rel(cur.revenue, prev.revenue)} good="up" />
          </div>
          <Coverage cur={c[per.k].cur} prev={c[per.k].prev} p="salla" />
          <p className="hq-copy dim">Sales leave out cancelled and unpaid orders. Returns and refunds are counted in the period the order was placed.</p>
        </Card>
        <Card><BarChart title="Daily sales, last 30 days" format={money} data={data.trend.map((d) => ({ label: date(d.day), value: d.sales }))} /><BarChart title="Daily orders, last 30 days" height={90} data={data.trend.map((d) => ({ label: date(d.day), value: d.orders }))} /></Card>
        <Card title="Best sellers, last 30 days">{data.top.length ? <Ranked rows={data.top.map((t) => ({ name: t.name, v: t.units, text: `${num(t.units)} sold`, sub: `${num(t.orders)} orders${t.sales === null ? '' : ` · ${money(t.sales)}`}` }))} /> : <Empty>No products were sold in the last 30 days.</Empty>}</Card>
      </>}
      {tab === 'orders' && <Card title="Orders">
        <div className="hq-filters">
          <Search label="Search orders" hint={data.pii ? 'Order number or customer' : 'Order number'} set={setSearch} />
          <select aria-label="Stage" value={stage} onChange={(e) => setStage(e.target.value)}><option value="">All stages</option>{Object.entries(STAGE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </div>
        <div className="hq-scroll"><table className="hq-orders"><thead><tr><th>Order</th><th>Customer</th><th>Value</th><th>Status</th><th>Pending action</th><th>Placed</th><th>Shipping</th></tr></thead>
          <tbody>{data.orders.map((o) => <OrderRow key={o.id} o={o} pii={data.pii} can={data.canRequest} open={open === o.id} toggle={() => setOpen(open === o.id ? null : o.id)} />)}</tbody></table></div>
        {!data.orders.length && <Empty>No order matches.</Empty>}{data.orders.length === 80 && <p className="hq-copy dim">Showing the newest 80. Search to find older ones.</p>}
      </Card>}
      {tab === 'products' && <Card title={low.length ? `${low.length} products need attention` : 'Stock'} aside={<span className="hq-copy dim">Limit: {data.lowStock} units</span>}>
        <div className="hq-scroll"><table><thead><tr><th>Product</th><th>Price</th><th>In stock</th><th>Sold in total</th></tr></thead><tbody>{data.products.map((p) => <tr key={p.id}><td dir="auto">{p.url ? <a href={p.url} target="_blank" rel="noreferrer">{p.name}</a> : p.name}{p.sku && <small>{p.sku}</small>}</td><td>{money(p.price, p.currency)}</td>
          <td>{p.unlimited ? 'Unlimited' : p.quantity === null ? 'Unknown' : p.quantity <= 0 ? <Tag tone="bad">Out of stock</Tag> : p.quantity <= data.lowStock ? <Tag tone="warn">{p.quantity} left</Tag> : num(p.quantity)}</td><td>{num(p.sold)}</td></tr>)}</tbody></table></div>
        {!data.products.length && <Empty>No products have been synchronised yet.</Empty>}
      </Card>}
    </>
  );
}
const SLUGS = [['under_review', 'Under review'], ['in_progress', 'In progress'], ['completed', 'Processed'], ['shipped', 'Shipped'], ['delivered', 'Delivered'], ['canceled', 'Cancelled'], ['restoring', 'Return in progress']];
function OrderRow({ o, pii, can, open, toggle }: { o: Order; pii: boolean; can: boolean; open: boolean; toggle: () => void }) {
  const { act, toast } = useHq();
  return <>
    <tr className={open ? 'on' : ''}><td><button type="button" className="hq-link" aria-expanded={open} onClick={toggle}>{o.reference}</button></td><td dir="auto">{pii ? o.customer_name ?? 'Unknown' : 'Hidden for your role'}</td><td>{money(o.total, o.currency)}</td><td><Tag tone={`st-${o.stage}`}>{o.status_name}</Tag></td>
      <td>{o.delayedHours ? <Tag tone="bad">Delayed {span(o.delayedHours * 3600)}</Tag> : o.status_slug === 'waiting_for_payment_confirmation' ? <Tag tone="bad">Confirm payment</Tag> : o.paymentHours ? <Tag tone="warn">Unpaid {span(o.paymentHours * 3600)}</Tag> : NEXT_STEP[o.stage]}</td><td>{stamp(o.created_at)}</td><td>{o.shipping_status ?? '–'}</td></tr>
    {open && <tr className="detail"><td colSpan={7}>
      <ul>{o.items.map((i, k) => <li key={k} dir="auto">{i.quantity} × {i.name}</li>)}{!o.items.length && <li>Items were not included by Salla.</li>}</ul>
      <p className="hq-copy">In this status since {stamp(o.status_since)}. {o.payment_method && `Payment method: ${o.payment_method.replace(/_/g, ' ')}. `}{o.refunded > 0 && `Refunded: ${money(o.refunded, o.currency)}. `}{pii && o.customer_phone && <>Phone: <a href={`tel:+${o.customer_phone}`}>+{o.customer_phone}</a>. </>}{pii && o.city}</p>
      {can && <Form label="Ask for approval" kind="soft" className="row" onSave={async (v) => { const r = await act('order.requestStatus', { orderId: o.id, slug: v.slug, reason: v.reason }); if (r) toast('ok', 'Sent to Waiting for You. Salla changes only after it is approved.', 'tasks?view=waiting'); return r; }}>
        <Field label="Change status to"><select name="slug" defaultValue="in_progress">{SLUGS.filter(([s]) => s !== o.status_slug).map(([s, l]) => <option key={s} value={s}>{l}</option>)}</select></Field>
        <Field label="Reason"><input name="reason" required maxLength={500} /></Field></Form>}
    </td></tr>}
  </>;
}
const Ranked = ({ rows }: { rows: { name: string; v: number; text: string; sub?: string; url?: string | null }[] }) => { const max = Math.max(1, ...rows.map((r) => r.v)); return <ol className="hq-ranked">{rows.map((r, i) => <li key={i}><div><b dir="auto">{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a> : r.name}</b><span>{r.text}</span></div><i style={{ width: `${(r.v / max) * 100}%` }} />{r.sub && <small>{r.sub}</small>}</li>)}</ol>; };

/* ================= WhatsApp ================= */
interface Conv { id: string; customer_name: string | null; customer_phone: string | null; username: string | null; status: 'open' | 'in_progress' | 'closed'; escalated: boolean; assigned_to: string | null; waiting_since: string | null; last_in_at: string; last_out_at: string | null; preview: string }
interface WaData { compare: Compare; now: Record<'open' | 'closed' | 'unanswered' | 'overdue' | 'escalated', number> & { longest: number | null }; trend: { day: string; incoming: number; outgoing: number; conversations: number }[]; performance: { name: string; handled: number; avg: number | null; assigned: number; waiting: number }[]; conversations: Conv[]; more: boolean; replyMinutes: number; people: string[]; canReply: boolean }
const who = (c: Conv) => c.customer_name ?? (c.username ? `@${c.username}` : c.customer_phone ? `+${c.customer_phone}` : 'Unknown customer');
const FILTERS = [['all', 'All'], ['mine', 'Mine'], ['unanswered', 'Unanswered'], ['waiting', 'Waiting'], ['in_progress', 'In progress'], ['closed', 'Closed'], ['escalated', 'Needs escalation']] as const;

export function WhatsappOffice() {
  const { state, path, go } = useHq(), [tab, setTab] = useState<'inbox' | 'numbers' | 'people'>('inbox'), [filter, setFilter] = useState<string>('all'), [search, setSearch] = useState(''), [limit, setLimit] = useState(60), per = usePeriod(), off = isOff(state, 'whatsapp');
  const { data, error } = useLive<WaData>(off ? null : `dept/whatsapp?${new URLSearchParams({ filter, limit: String(limit), ...(search && { q: search }) })}`, ['whatsapp', 'integrations', 'settings']);
  if (off) return <><Source p="whatsapp" /><NotConnected p="whatsapp" gives="Connect the WhatsApp Business Platform number to receive messages here. The inbox starts from that moment, because Meta does not hand over earlier chats of a number connected this way." /></>;
  if (!data) return <><Source p="whatsapp" /><Wait error={error} /></>;
  if (path[1]) return <Conversation id={decodeURIComponent(path[1])} people={data.people} canReply={data.canReply} />;
  const n = data.now, cur = data.compare[per.k].cur.whatsapp, prev = data.compare[per.k].prev.whatsapp;
  return (
    <>
      <Source p="whatsapp" />
      <div className="hq-stats four">
        <Stat label="Unanswered" value={num(n.unanswered)} tone={n.unanswered ? 'warn' : undefined} note="customers waiting now" onClick={() => { setTab('inbox'); setFilter('unanswered'); }} />
        <Stat label="Longest wait" value={span(n.longest)} note={`target ${data.replyMinutes}m`} tone={(n.longest ?? 0) > data.replyMinutes * 60 ? 'bad' : undefined} />
        <Stat label="Overdue" value={num(n.overdue)} tone={n.overdue ? 'bad' : undefined} note="past the target" onClick={() => { setTab('inbox'); setFilter('waiting'); }} />
        <Stat label="Escalated" value={num(n.escalated)} tone={n.escalated ? 'warn' : undefined} note="need a decision" onClick={() => { setTab('inbox'); setFilter('escalated'); }} />
      </div>
      <Tabs label="WhatsApp Support" value={tab} set={setTab} items={[{ id: 'inbox', label: 'Inbox' }, { id: 'numbers', label: 'Statistics' }, { id: 'people', label: 'Team performance' }]} />
      {tab === 'inbox' && <Card>
        <div className="hq-filters"><Search label="Search conversations" hint="Name, number or words in a message" set={setSearch} /></div>
        <div className="hq-chips" role="group" aria-label="Filter">{FILTERS.map(([id, l]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{l}</button>)}</div>
        <ul className="hq-inbox">{data.conversations.map((c) => <li key={c.id}><button type="button" onClick={() => go(`whatsapp/${encodeURIComponent(c.id)}`)}>
          <b dir="auto">{who(c)}</b><time>{ago(c.last_out_at && c.last_out_at > c.last_in_at ? c.last_out_at : c.last_in_at)}</time><p dir="auto">{c.preview}</p>
          <span>{c.waiting_since && <Tag tone={Date.now() - +new Date(c.waiting_since) > data.replyMinutes * 60_000 ? 'bad' : 'warn'}>Waiting {span((Date.now() - +new Date(c.waiting_since)) / 1000)}</Tag>}{c.escalated && <Tag tone="violet">Escalated</Tag>}{c.status === 'closed' && <Tag>Closed</Tag>}{c.assigned_to && <small>{c.assigned_to}</small>}</span></button></li>)}</ul>
        {!data.conversations.length && <Empty>{search ? 'No conversation matches.' : 'No conversation is in this list.'}</Empty>}{data.more && <Btn run={() => setLimit(limit + 60)}>Show more</Btn>}
      </Card>}
      {tab === 'numbers' && <>
        <Card title="Messages and responses" aside={per.tabs}><div className="hq-stats">
          <Stat label="Messages received" value={num(cur.incoming)} delta={rel(cur.incoming, prev.incoming)} good={null} vs={against(per.vs, data.compare[per.k].prev, 'whatsapp')} /><Stat label="Messages sent" value={num(cur.outgoing)} delta={rel(cur.outgoing, prev.outgoing)} good={null} /><Stat label="Customers who wrote" value={num(cur.conversations)} delta={rel(cur.conversations, prev.conversations)} good={null} />
          <Stat label="Response rate" value={pct(cur.rate)} delta={rel(cur.rate, prev.rate)} good="up" note={`${num(cur.answered)} of ${num(cur.turns)} answered`} /><Stat label="First response" value={span(cur.firstSeconds)} delta={rel(cur.firstSeconds, prev.firstSeconds)} good="down" /><Stat label="Median response" value={span(cur.medianSeconds)} delta={rel(cur.medianSeconds, prev.medianSeconds)} good="down" /><Stat label="Average response" value={span(cur.avgSeconds)} delta={rel(cur.avgSeconds, prev.avgSeconds)} good="down" />
          <Stat label="Active conversations" value={num(n.open)} /><Stat label="Closed conversations" value={num(n.closed)} /></div>
          <Coverage cur={data.compare[per.k].cur} prev={data.compare[per.k].prev} p="whatsapp" />
          <p className="hq-copy dim">Several messages in a row without an answer count as one unanswered conversation. Response time runs from the first of them to the reply. First response covers only the start of a conversation, after 24 quiet hours.</p></Card>
        <Card><BarChart title="Messages received per day" data={data.trend.map((d) => ({ label: date(d.day), value: d.incoming }))} /><BarChart title="Customers who wrote per day" height={90} data={data.trend.map((d) => ({ label: date(d.day), value: d.conversations }))} /></Card>
      </>}
      {tab === 'people' && <Card title="Last 30 days">{data.performance.length ? <div className="hq-scroll"><table><thead><tr><th>Name</th><th>Replies handled</th><th>Average response</th><th>Assigned now</th><th>Waiting now</th></tr></thead><tbody>{data.performance.map((p) => <tr key={p.name}><td>{p.name}</td><td>{num(p.handled)}</td><td>{span(p.avg)}</td><td>{num(p.assigned)}</td><td>{num(p.waiting)}</td></tr>)}</tbody></table></div> : <Empty>No replies have been recorded yet. Replies sent from this inbox are counted per person; replies from the phone app are counted together.</Empty>}</Card>}
    </>
  );
}
interface Msg { id: string; direction: 'in' | 'out'; type: string; body: string; status: string; error: string | null; sent_by: string | null; at: string; historic: boolean; media: { mime: string | null; filename: string | null; voice: boolean; state: 'pending' | 'saved' | 'too_large' | 'expired'; size: number | null } | null }
function MediaView({ m }: { m: Msg }) {
  const { state } = useHq(), f = m.media!, src = `/api/hq/media?id=${encodeURIComponent(m.id)}`, kind = f.mime?.split('/')[0];
  if (state.workspace === 'demo') return null;
  if (f.state === 'expired') return <p className="hq-file off">File no longer available: WhatsApp deleted it before it could be saved.</p>;
  // eslint-disable-next-line @next/next/no-img-element
  if (kind === 'image') return <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={m.type === 'sticker' ? 'Sticker' : 'Picture from the conversation'} loading="lazy" /></a>;
  if (kind === 'audio') return <audio controls preload="none" src={src} aria-label={f.voice ? 'Voice note' : 'Audio'} />;
  if (kind === 'video') return <video controls preload="metadata" src={src} aria-label="Video" />;
  return <a className="hq-file" href={src} download={f.filename ?? undefined}><Icon n="open" s={15} /><span dir="auto">{f.filename ?? 'File'}</span>{f.size ? <small>{f.size > 1e6 ? `${num(f.size / 1e6, 1)} MB` : `${num(Math.ceil(f.size / 1000))} KB`}</small> : null}</a>;
}
const placeholder = (m: Msg) => !!m.media && (m.body === `[${m.type}]` || m.body === m.media.filename);

function Conversation({ id, people, canReply }: { id: string; people: string[]; canReply: boolean }) {
  const { act, go, toast } = useHq(), [text, setText] = useState(''), [draft, setDraft] = useState<string | null>(null), [limit, setLimit] = useState(100), [tpl, setTpl] = useState(false), end = useRef<string | null>(null);
  const { data, error, reload } = useLive<{ conversation: Conv; messages: Msg[]; more: boolean; orders: { id: string; reference: string; status_name: string; total: number; currency: string }[]; windowOpen: boolean }>(`conversation/${encodeURIComponent(id)}?limit=${limit}`, ['whatsapp']);
  const last = data?.messages[data.messages.length - 1]?.id ?? null;
  useEffect(() => { if (last && last !== end.current) { end.current = last; document.querySelector('.hq-thread')?.scrollTo({ top: 1e6 }); } }, [last]); // not when older messages are loaded above
  if (!data) return <Wait error={error} />;
  const c = data.conversation, set = (v: object) => act('whatsapp.update', { conversationId: id, ...v });
  return (
    <Card title={<><button type="button" className="hq-back" onClick={() => go('whatsapp')} aria-label="Back to the inbox"><Icon n="back" /></button><span dir="auto">{who(c)}</span></>} aside={<span className="hq-copy dim">{c.customer_phone ? `+${c.customer_phone}` : c.username ? `@${c.username}` : 'Number hidden by WhatsApp'}</span>}>
      {data.orders.length > 0 && <p className="hq-copy">Orders from this number: {data.orders.map((o) => `${o.reference} (${o.status_name})`).join(', ')}</p>}
      <div className="hq-thread" tabIndex={0} aria-label="Messages">
        {data.more && <Btn small kind="ghost" run={() => setLimit(limit + 200)}>Show earlier messages</Btn>}
        {data.messages.map((m) => <div key={m.id} className={`${m.direction} ${m.status === 'failed' ? 'failed' : ''}`}>{m.media && <MediaView m={m} />}{!placeholder(m) && <p dir="auto">{m.body}</p>}
          <small>{m.sent_by && `${m.sent_by} · `}{stamp(m.at)}{m.direction === 'out' && ` · ${m.status === 'failed' ? 'not delivered' : m.status}`}{m.historic && ' · from before the connection'}</small>{m.status === 'failed' && <small className="bad">{m.error ?? 'WhatsApp gave no reason.'}</small>}</div>)}</div>
      {canReply && <>
        {data.windowOpen && !tpl ? <div className="hq-reply">
          <textarea dir="auto" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a reply" aria-label="Reply" maxLength={4000} />
          {draft && text === draft && <p className="hq-copy dim">This is a suggested draft. Read it before sending.</p>}
          <div className="hq-row"><Btn icon="ai" run={async () => { const r = await act<{ text: string; source: string }>('whatsapp.suggest', { conversationId: id }); if (r) { setText(r.text); setDraft(r.text); } }}>Suggest a reply</Btn><Btn kind="ghost" run={() => setTpl(true)}>Use a template</Btn><Btn kind="main" icon="send" disabled={!text.trim()} run={async () => { if ((await act('whatsapp.send', { conversationId: id, text })) !== undefined) { setText(''); setDraft(null); toast('ok', 'Sent.'); void reload(); } }}>Send</Btn></div>
        </div> : <>
          {!data.windowOpen && <p className="hq-copy">The customer last wrote more than 24 hours ago, so WhatsApp only allows an approved template. When they answer, you can write freely again.</p>}
          <Templates id={id} done={() => { setTpl(false); void reload(); }} cancel={data.windowOpen ? () => setTpl(false) : undefined} /></>}
        <div className="hq-row wrap">
          <select aria-label="Assigned to" value={c.assigned_to ?? ''} onChange={(e) => set({ assignee: e.target.value || null })}><option value="">Not assigned</option>{[...new Set([...people, ...(c.assigned_to ? [c.assigned_to] : [])])].map((p) => <option key={p}>{p}</option>)}</select>
          <Btn small run={() => set({ escalated: !c.escalated })}>{c.escalated ? 'Remove escalation' : 'Escalate'}</Btn>
          <Btn small run={() => set({ status: c.status === 'closed' ? 'open' : 'closed' })}>{c.status === 'closed' ? 'Reopen' : 'Close conversation'}</Btn>
        </div></>}
    </Card>
  );
}
function Templates({ id, done, cancel }: { id: string; done: () => void; cancel?: () => void }) {
  const { act, toast } = useHq(), [list, setList] = useState<{ templates: Template[]; hidden: number } | null>(null), [failed, setFailed] = useState(false), [at, setAt] = useState(0), [v, setV] = useState<Record<string, string>>({});
  const load = () => { setFailed(false); return act<{ templates: Template[]; hidden: number }>('whatsapp.templates').then((r) => (r ? setList(r) : setFailed(true))); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, []);
  if (failed) return <div className="hq-row"><p className="hq-copy bad">The templates could not be loaded.</p><Btn small run={load}>Try again</Btn>{cancel && <Btn small kind="ghost" run={cancel}>Cancel</Btn>}</div>;
  if (!list) return <p className="hq-copy dim">Loading templates…</p>;
  const t = list.templates[at];
  if (!t) return <p className="hq-copy">No approved template can be sent from here yet. Create one in WhatsApp Manager; Meta reviews it first.{cancel && <> <button type="button" className="hq-link" onClick={cancel}>Back</button></>}</p>;
  const show = (p: string, s: string) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, n) => v[`${p}.${n}`]?.trim() || `{{${n}}}`);
  return (
    <div className="hq-reply">
      <Field label="Template"><select value={at} onChange={(e) => { setAt(Number(e.target.value)); setV({}); }}>{list.templates.map((x, i) => <option key={`${x.name}${x.language}`} value={i}>{x.name.replace(/_/g, ' ')} ({x.language}, {x.category})</option>)}</select></Field>
      {t.fields.length > 0 && <div className="hq-grid">{t.fields.map((f) => <Field key={`${t.name}${f.key}`} label={/^\d+$/.test(f.name) ? `${f.part === 'header' ? 'Heading' : 'Field'} ${f.name}` : f.name.replace(/_/g, ' ')} hint={f.example ? <span dir="auto">For example {f.example}</span> : undefined}><input dir="auto" value={v[f.key] ?? ''} maxLength={1000} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} /></Field>)}</div>}
      <div className="hq-preview" aria-label="Preview">{t.header && <b dir="auto">{show('header', t.header)}</b>}<p dir="auto">{show('body', t.body)}</p>{t.footer && <small dir="auto">{t.footer}</small>}{t.buttons.length > 0 && <small>Buttons: {t.buttons.join(', ')}</small>}</div>
      <p className="hq-copy dim">Meta may charge for a template message.{list.hidden > 0 && ` ${list.hidden} approved ${list.hidden === 1 ? 'template needs' : 'templates need'} a picture, a code or a changing link and can only be sent from WhatsApp Manager.`}</p>
      <div className="hq-row"><Btn kind="main" icon="send" disabled={t.fields.some((f) => !v[f.key]?.trim())} run={async () => { if ((await act('whatsapp.sendTemplate', { conversationId: id, name: t.name, language: t.language, values: v })) !== undefined) { toast('ok', 'Template sent.'); done(); } }}>Send template</Btn>{cancel && <Btn kind="ghost" run={cancel}>Cancel</Btn>}</div>
    </div>
  );
}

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
const CATS: Record<string, string> = { cost_of_goods: 'Cost of goods', marketing: 'Marketing', shipping: 'Shipping', salaries: 'Salaries', rent: 'Rent', software: 'Software', other: 'Other' };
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
          {([['Sales', off ? null : cur.orders.sales, prev.orders.sales, 'Orders placed, without cancelled and unpaid ones', 'up'], ['Refunds', off ? null : -cur.orders.refunds, -prev.orders.refunds, 'Returned orders, and parts paid back', null], ['Net revenue', off ? null : cur.orders.revenue, prev.orders.revenue, 'Sales minus refunds', 'up'], ['Expenses', f.entries ? -f.expenses : null, prev.finance.entries ? -prev.finance.expenses : null, f.entries ? `${f.entries} recorded entries, ${money(f.marketing)} of it marketing` : 'Nothing recorded for this period', null]] as const).map(([l, v, p, note, good]) => <div key={l} className={l === 'Net revenue' ? 'sum' : ''}><dt>{l}<small>{note}</small></dt><dd>{v === null ? 'No data' : money(v)}{v !== null && good && <small>{(() => { const r = rel(v, p); return r === null ? '' : `${r >= 0 ? '+' : ''}${Math.round(r * 100)}% ${vs}`; })()}</small>}</dd></div>)}
          <Coverage cur={cur} prev={prev} p="salla" />
          <div className="sum"><dt>Estimated net profit<small>{f.estimatedProfit === null ? 'Needs the cost of goods for this period. Record it below.' : 'Net revenue minus recorded expenses. An estimate, not accounting.'}</small></dt><dd>{f.estimatedProfit === null || off ? 'Not available' : money(f.estimatedProfit)}</dd></div>
        </dl>
      </Card>
      <Card>{data.series.some((s) => s.partial && s.revenue !== null) && <p className="hq-copy dim">Months without a bar are before the synchronised records. The first bar covers only part of its month.</p>}<BarChart title="Net revenue by month" format={money} data={data.series.map((s) => ({ label: date(`${s.month}-15`, { month: 'short', year: '2-digit' }), value: s.revenue }))} /><BarChart title="Expenses by month" height={90} format={money} data={data.series.map((s) => ({ label: date(`${s.month}-15`, { month: 'short', year: '2-digit' }), value: s.expenses }))} /></Card>
      {data.byCategory.length > 0 && <Card title="This month's expenses"><Ranked rows={data.byCategory.map((c) => ({ name: CATS[c.category] ?? c.category, v: c.amount, text: money(c.amount) }))} /></Card>}
      <Card title="Expenses">
        {data.canWrite && <Form label="Add expense" kind="soft" className="row" onSave={(v) => act('expense.add', { category: v.category, amount: Number(v.amount), note: v.note, spentOn: v.spentOn }).then((r) => r === undefined ? undefined : 1)}>
          <Field label="Category"><select name="category">{Object.entries(CATS).map(([c, l]) => <option key={c} value={c}>{l}</option>)}</select></Field><Field label="Amount, SAR"><input name="amount" type="number" min="0.01" step="0.01" required /></Field><Field label="Date"><input name="spentOn" type="date" required defaultValue={new Date(Date.now() + 10_800_000).toISOString().slice(0, 10)} /></Field><Field label="Note"><input name="note" maxLength={300} /></Field></Form>}
        {data.expenses.length ? <div className="hq-scroll"><table><thead><tr><th>Date</th><th>Category</th><th>Amount</th><th>Note</th><th>Added by</th><th /></tr></thead><tbody>{data.expenses.map((e) => <tr key={e.id}><td>{date(e.spent_on)}</td><td>{CATS[e.category]}</td><td>{money(e.amount)}</td><td dir="auto">{e.note}</td><td>{e.created_by}</td><td>{data.canWrite && <Btn small kind="ghost" icon="trash" aria-label={`Remove ${CATS[e.category]} ${e.amount}`} run={() => act('expense.remove', { id: e.id })} />}</td></tr>)}</tbody></table></div> : <Empty>No expenses are recorded. Salla does not provide them, so they are entered here.</Empty>}
      </Card>
    </>
  );
}

/* ================= Central, IT, Creative ================= */
interface Intel { week: Metrics; before: Metrics; backlog: { delayed: number; unanswered: number; overdue: number; approvals: number; longestWaitSeconds: number | null; open: number }; problems: { rule: string | null; department: string; n: number; overdue: number }[]; best: { title: string | null; views: number; url: string | null } | null }
const RULES: Record<string, string> = { 'order-delay': 'Orders past their stage limit', 'low-stock': 'Products low or out of stock', 'wa-unanswered': 'WhatsApp customers past the reply target', 'wa-complaint': 'Complaints and refund requests', 'content-hit': 'Strong videos without a follow-up', 'integration-down': 'Failing connections', 'site-down': 'Website not reachable' };
export function CentralOffice() {
  const { state, go } = useHq(), { data, error } = useLive<Intel>('dept/central', ['orders', 'whatsapp', 'social', 'tasks', 'integrations', 'finance']);
  if (!data) return <Wait error={error} />;
  const w = data.week, b = data.before, vs = 'vs the 7 days before', miss = <span className="dim">Not connected</span>;
  return (
    <>
      <Card title="Company, last 7 days"><div className="hq-stats">
        <Stat big label="Net revenue" value={isOff(state, 'salla') ? miss : money(w.orders.revenue)} delta={isOff(state, 'salla') ? null : rel(w.orders.revenue, b.orders.revenue)} good="up" vs={vs} note="Salla" /><Stat label="Orders" value={isOff(state, 'salla') ? miss : num(w.orders.total)} delta={rel(w.orders.total, b.orders.total)} good="up" note="Salla" />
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
