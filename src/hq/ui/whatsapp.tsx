'use client';
import { useEffect, useRef, useState } from 'react';
import type { DEPT_VIEWS } from '../core/views';
import type { Template } from '../integrations/whatsapp';
import { ago, date, money, num, pct, span, stamp, useHq, useLive } from './client';
import { BarChart, Btn, Card, Empty, Field, Icon, rel, Source, Stat, Tabs, Tag } from './kit';
import { against, Coverage, isOff, Search, useGrain, usePeriod, Wait } from './shared';

type WaData = Awaited<ReturnType<(typeof DEPT_VIEWS)['whatsapp']['get']>>;
type Conv = WaData['conversations'][number];
const who = (c: Pick<Conv, 'customer_name' | 'username' | 'customer_phone'>) => c.customer_name ?? (c.username ? `@${c.username}` : c.customer_phone ? `+${c.customer_phone}` : 'Unknown customer');
const FILTERS = [['all', 'All'], ['unread', 'Unread'], ['unanswered', 'Waiting for us'], ['waiting', 'Past target'], ['mine', 'Mine'], ['escalated', 'Escalated'], ['closed', 'Closed']] as const;
const lastAt = (c: Conv) => (c.last_out_at && c.last_out_at > (c.last_in_at ?? '') ? c.last_out_at : c.last_in_at);

/** The way into the existing account. WhatsApp itself asks for the sign-in; nothing is typed here. */
function OpenWhatsapp() {
  const [phone, setPhone] = useState(false);
  useEffect(() => setPhone(matchMedia('(pointer: coarse)').matches), []);
  return <div className="hq-openwa">
    <a className="hq-btn wa" href={phone ? 'whatsapp://app' : 'https://web.whatsapp.com/'} target={phone ? undefined : '_blank'} rel="noreferrer"><Icon n="whatsapp" s={20} />OPEN WHATSAPP</a>
    <small>{phone ? <>Opens the app on this device. <a href="https://web.whatsapp.com/" target="_blank" rel="noreferrer">WhatsApp Web</a></> : 'Opens WhatsApp Web with our existing account. You sign in there with your phone, never here.'}</small>
  </div>;
}
/** Before the connection: what it takes to keep the number, and that nothing has been touched. */
function Connect() {
  const { state, go, can } = useHq();
  return <>
    <Card title="The number is not connected to the headquarters yet">
      <p className="hq-copy">Conversations and statistics appear here once it is. Until then this office stays empty: no number is estimated. Your WhatsApp Business app works as always, and nothing about the number has been changed.</p>
      <h4>To keep the current number and the phone app (Coexistence)</h4>
      <ul className="hq-list">
        <li>The phone uses the WhatsApp Business app, version 2.24.17 or newer.</li>
        <li>The connection goes through a Meta partner. Its Meta window checks whether this exact number is accepted, before anything changes.</li>
        <li>You are an administrator of the business portfolio at Meta.</li>
        <li>The number is not connected to another WhatsApp service.</li>
        <li>Afterwards broadcast lists become read-only, linked devices sign out once, and group chats stay on the phone.</li>
      </ul>
      {can('settings.manage') ? <div className="hq-row wrap"><Btn kind="main" run={() => go('settings')}>Open integration settings</Btn></div> : <p className="hq-copy">Ask the owner to connect it.</p>}
      {state.workspace === 'live' && <p className="hq-copy dim">To see this office at work, switch to the demo workspace from the account menu.</p>}
    </Card>
  </>;
}

export function WhatsappOffice() {
  const { state, path, go, can } = useHq(), [tab, setTab] = useState<'dashboard' | 'inbox' | 'team'>(path[1] ? 'inbox' : 'dashboard'), [filter, setFilter] = useState<string>('all'), [search, setSearch] = useState(''), [limit, setLimit] = useState(60), off = isOff(state, 'whatsapp');
  const { data, error } = useLive<WaData>(off ? null : `dept/whatsapp?${new URLSearchParams({ filter, limit: String(limit), ...(search && { q: search }) })}`, ['whatsapp', 'integrations', 'settings']);
  const bar = <div className="hq-bar"><Source p="whatsapp" /><OpenWhatsapp /></div>;
  if (!can('whatsapp.read')) return <Wait error={error} />;
  if (off) return <>{bar}<Connect /></>;
  if (!data) return <>{bar}<Wait error={error} /></>;
  const at = path[1] ? 'inbox' : tab, show = (f: string) => { setFilter(f); setTab('inbox'); };
  return (
    <>
      {bar}
      <Tabs label="WhatsApp HQ" value={at} set={(t) => { setTab(t); if (path[1]) go('whatsapp'); }} items={[{ id: 'dashboard', label: 'Dashboard' }, { id: 'inbox', label: 'Inbox', n: data.now.unread }, { id: 'team', label: 'Team' }]} />
      {at === 'dashboard' && <Dashboard data={data} show={show} />}
      {at === 'inbox' && <div className={`hq-mail ${path[1] ? 'reading' : ''}`}>
        <Card className="list">
          <Search label="Search conversations" hint="Name, number or words in a message" set={setSearch} />
          <div className="hq-chips" role="group" aria-label="Filter">{FILTERS.map(([id, l]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{l}</button>)}</div>
          <ul className="hq-inbox">{data.conversations.map((c) => <li key={c.id}><button type="button" className={c.unread ? 'unread' : ''} aria-current={path[1] === encodeURIComponent(c.id) || path[1] === c.id || undefined} onClick={() => go(`whatsapp/${encodeURIComponent(c.id)}`)}>
            <b dir="auto">{who(c)}</b><time>{ago(lastAt(c))}</time><p dir="auto">{c.preview}</p>{c.unread > 0 && <em aria-label={`${c.unread} unread`}>{c.unread}</em>}
            <span>{c.waiting_since && <Tag tone={Date.now() - +new Date(c.waiting_since) > data.replyMinutes * 60_000 ? 'bad' : 'warn'}>Waiting {span((Date.now() - +new Date(c.waiting_since)) / 1000)}</Tag>}{c.escalated && <Tag tone="violet">Escalated</Tag>}{c.status === 'closed' && <Tag>Closed</Tag>}<small>{c.assigned_to ?? (c.status === 'closed' ? '' : 'Not assigned')}</small></span></button></li>)}</ul>
          {!data.conversations.length && <Empty>{search ? 'No conversation matches.' : 'No conversation is in this list.'}</Empty>}{data.more && <Btn run={() => setLimit(limit + 60)}>Show more</Btn>}
        </Card>
        {path[1] ? <Conversation key={path[1]} id={decodeURIComponent(path[1])} people={data.people} canReply={data.canReply} /> : <Card className="none"><Empty>Choose a conversation to read and answer it.</Empty></Card>}
      </div>}
      {at === 'team' && <Card title="Who handles what">{data.performance.length ? <div className="hq-scroll"><table><thead><tr><th>Name</th><th>Assigned now</th><th>Waiting now</th><th>Answered, 30 days</th><th>Average response</th><th>Last reply</th></tr></thead><tbody>{data.performance.map((p) => <tr key={p.name}><td dir="auto">{p.name}</td><td>{num(p.assigned)}</td><td>{p.waiting ? <Tag tone="warn">{p.waiting}</Tag> : 0}</td><td>{num(p.handled)}</td><td>{span(p.avg)}</td><td>{p.last_reply ? ago(p.last_reply) : '–'}</td></tr>)}</tbody></table></div> : <Empty>No replies have been recorded yet.</Empty>}<p className="hq-copy dim">Replies sent from here are counted per person. Replies from the phone app are counted together, because WhatsApp does not say who wrote them.</p></Card>}
    </>
  );
}

function Dashboard({ data, show }: { data: WaData; show: (f: string) => void }) {
  const per = usePeriod(), grain = useGrain(), n = data.now, { cur: a, prev: b } = data.compare[per.k], cur = a.whatsapp!, prev = b.whatsapp!, vs = against(per.vs, b, 'whatsapp'), today = data.compare.daily.cur.whatsapp!, rows = data.trend[grain.g];
  return <>
    <Card title="Right now" aside={n.first && <span className="hq-copy dim">On record since {date(n.first, { day: 'numeric', month: 'short', year: 'numeric' })}</span>}>
      <div className="hq-stats">
        <Stat big label="Waiting for our reply" value={num(n.unanswered)} tone={n.unanswered ? 'warn' : undefined} note={n.longest ? `longest ${span(n.longest)}, target ${data.replyMinutes}m` : 'nobody is waiting'} onClick={() => show('unanswered')} />
        <Stat label="Past the target" value={num(n.overdue)} tone={n.overdue ? 'bad' : undefined} onClick={() => show('waiting')} />
        <Stat label="Unread" value={num(n.unread)} onClick={() => show('unread')} />
        <Stat label="Answered" value={num(n.answered)} note="open, our reply is the last" />
        <Stat label="Escalated" value={num(n.escalated)} tone={n.escalated ? 'warn' : undefined} onClick={() => show('escalated')} />
        <Stat label="Not assigned" value={num(n.unassigned)} />
        <Stat label="All conversations" value={num(n.total)} onClick={() => show('all')} />
        <Stat label="Open" value={num(n.open)} />
        <Stat label="Closed" value={num(n.closed)} onClick={() => show('closed')} />
      </div>
    </Card>
    <Card title="Today"><div className="hq-stats"><Stat label="New conversations" value={num(n.new_today)} note="first message ever" /><Stat label="Messages received" value={num(today.incoming)} /><Stat label="Messages sent" value={num(today.outgoing)} /></div></Card>
    <Card title="Response" aside={per.tabs}>
      <div className="hq-stats">
        <Stat label="First response" value={span(cur.firstSeconds)} delta={rel(cur.firstSeconds, prev.firstSeconds)} good="down" vs={vs} /><Stat label="Average response" value={span(cur.avgSeconds)} delta={rel(cur.avgSeconds, prev.avgSeconds)} good="down" /><Stat label="Median response" value={span(cur.medianSeconds)} delta={rel(cur.medianSeconds, prev.medianSeconds)} good="down" />
        <Stat label="Response rate" value={pct(cur.rate)} delta={rel(cur.rate, prev.rate)} good="up" note={`${num(cur.answered)} of ${num(cur.turns)} answered`} /><Stat label="Customers who wrote" value={num(cur.conversations)} delta={rel(cur.conversations, prev.conversations)} good={null} /><Stat label="Received and sent" value={`${num(cur.incoming)} / ${num(cur.outgoing)}`} />
      </div>
      <Coverage cur={a} prev={b} p="whatsapp" />
      <p className="hq-copy dim">Response time runs from the first unanswered message to our reply. First response covers the start of a conversation, after 24 quiet hours.</p>
    </Card>
    <Card title="Activity" aside={grain.tabs}>
      <BarChart title={`Messages received per ${grain.name}`} data={rows.map((d) => ({ label: grain.label(d.key), value: d.incoming }))} />
      <BarChart title={`Messages sent per ${grain.name}`} height={84} data={rows.map((d) => ({ label: grain.label(d.key), value: d.outgoing }))} />
      <BarChart title={`New conversations per ${grain.name}`} height={84} data={rows.map((d) => ({ label: grain.label(d.key), value: d.started }))} />
    </Card>
  </>;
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
  const { data, error, reload } = useLive<{ conversation: Conv; customer: { name: string | null; phone: string | null; username: string | null; firstSeen: string | null; incoming: number; outgoing: number; orders: number | null; spent: number | null }; messages: Msg[]; more: boolean; orders: { id: string; reference: string; status_name: string; total: number; currency: string }[]; windowOpen: boolean }>(`conversation/${encodeURIComponent(id)}?limit=${limit}`, ['whatsapp']);
  const last = data?.messages[data.messages.length - 1]?.id ?? null;
  useEffect(() => { if (last && last !== end.current) { end.current = last; document.querySelector('.hq-thread')?.scrollTo({ top: 1e6 }); } }, [last]); // not when older messages are loaded above
  // Opening it is what makes it read, for the whole team. A tab in the background has not been read.
  useEffect(() => {
    if (!last) return;
    const read = () => { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', read); void act('whatsapp.read', { conversationId: id }); } };
    document.addEventListener('visibilitychange', read); read();
    return () => document.removeEventListener('visibilitychange', read);
  }, [id, last, act]);
  if (!data) return <Card><Wait error={error} /></Card>;
  const c = data.conversation, p = data.customer, set = (v: object) => act('whatsapp.update', { conversationId: id, ...v });
  return (
    <Card className="chat" title={<><button type="button" className="hq-back" onClick={() => go('whatsapp')} aria-label="Back to the inbox"><Icon n="back" /></button><span dir="auto">{who(c)}</span></>} aside={c.customer_phone && <a className="hq-btn small" href={`https://wa.me/${c.customer_phone}`} target="_blank" rel="noreferrer"><Icon n="whatsapp" s={15} />Open in WhatsApp</a>}>
      <dl className="hq-who"><div><dt>Number</dt><dd>{p.phone ? `+${p.phone}` : 'Hidden by WhatsApp'}</dd></div>{p.username && <div><dt>Username</dt><dd>@{p.username}</dd></div>}<div><dt>First message</dt><dd>{p.firstSeen ? date(p.firstSeen, { day: 'numeric', month: 'short', year: 'numeric' }) : '–'}</dd></div><div><dt>Received / sent</dt><dd>{num(p.incoming)} / {num(p.outgoing)}</dd></div>{p.orders !== null && <div><dt>Orders</dt><dd>{num(p.orders)}</dd></div>}{p.spent !== null && p.orders ? <div><dt>Spent</dt><dd>{money(p.spent)}</dd></div> : null}</dl>
      {data.orders.length > 0 && <p className="hq-copy hq-row wrap">Orders: {data.orders.slice(0, 3).map((o) => <button type="button" key={o.id} className="hq-link" onClick={() => go(`salla/${encodeURIComponent(o.id)}`)}>{o.reference} <bdi>{o.status_name}</bdi></button>)}</p>}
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

