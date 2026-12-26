'use client';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon, AiMagicIcon, Alert02Icon, ArrowLeft01Icon, ArrowUpRight01Icon, Building03Icon, Cancel01Icon, ChartHistogramIcon, CheckListIcon, CheckmarkCircle02Icon, Clock01Icon, Coins01Icon,
  AiChat02Icon, Delete02Icon, Home01Icon, Lamp02Icon, Loading03Icon, Logout01Icon, Notification01Icon, PaintBoardIcon, Presentation01Icon, PrinterIcon, Refresh01Icon, Search01Icon, SentIcon, Settings01Icon, ShoppingBag01Icon,
  SofaIcon, SourceCodeIcon, TaskDone01Icon, TiktokIcon, UserGroupIcon, WhatsappIcon,
} from '@hugeicons/core-free-icons';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { ago, compact, num, useHq } from './client';

const ICONS = {
  home: Home01Icon, light: Lamp02Icon, reports: ChartHistogramIcon, tasks: CheckListIcon, meetings: Presentation01Icon, team: UserGroupIcon, settings: Settings01Icon, back: ArrowLeft01Icon, close: Cancel01Icon, refresh: Refresh01Icon,
  alert: Alert02Icon, bell: Notification01Icon, salla: ShoppingBag01Icon, whatsapp: WhatsappIcon, social: TiktokIcon, ok: CheckmarkCircle02Icon, done: TaskDone01Icon, logout: Logout01Icon, clock: Clock01Icon, creative: PaintBoardIcon,
  it: SourceCodeIcon, finance: Coins01Icon, central: Building03Icon, lobby: SofaIcon, loading: Loading03Icon, send: SentIcon, ai: AiMagicIcon, chat: AiChat02Icon, search: Search01Icon, add: Add01Icon, trash: Delete02Icon, open: ArrowUpRight01Icon, print: PrinterIcon,
  operations: CheckmarkCircle02Icon, meeting: Presentation01Icon,
};
export type IconName = keyof typeof ICONS;
export const Icon = ({ n, s = 18, className }: { n: IconName; s?: number; className?: string }) => <HugeiconsIcon icon={ICONS[n] as never} size={s} strokeWidth={2} className={className} aria-hidden />;

export function Btn({ run, kind = 'soft', icon, children, small, ...p }: { run?: () => unknown; kind?: 'soft' | 'main' | 'ghost' | 'danger'; icon?: IconName; small?: boolean } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'>) {
  const [busy, setBusy] = useState(false);
  return (
    <button type={run ? 'button' : 'submit'} {...p} className={`hq-btn ${kind} ${small ? 'small' : ''} ${p.className ?? ''}`} disabled={p.disabled || busy} aria-busy={busy}
      onClick={run && (async () => { setBusy(true); try { await run(); } finally { setBusy(false); } })}>
      {busy ? <Icon n="loading" s={16} className="spin" /> : icon && <Icon n={icon} s={small ? 15 : 17} />}{children}
    </button>
  );
}
/** A form that reads its fields by name and shows progress on its submit button. */
export function Form({ onSave, children, label, kind = 'main', className, reset = true }: { onSave: (v: Record<string, string>) => Promise<unknown>; children: ReactNode; label: string; kind?: 'main' | 'soft'; className?: string; reset?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <form className={`hq-form ${className ?? ''}`} onSubmit={async (e) => {
      e.preventDefault(); const f = e.currentTarget; setBusy(true);
      try { if ((await onSave(Object.fromEntries(new FormData(f)) as Record<string, string>)) !== undefined && reset) f.reset(); } finally { setBusy(false); }
    }}>{children}<Btn kind={kind} disabled={busy}>{busy ? 'Saving…' : label}</Btn></form>
  );
}
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="hq-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export const Card = ({ title, aside, children, className }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`hq-card ${className ?? ''}`}>{(title || aside) && <header><h3>{title}</h3>{aside}</header>}{children}</section>
);
export const Empty = ({ children }: { children: ReactNode }) => <p className="hq-empty">{children}</p>;

export function Delta({ v, good = 'up', vs }: { v: number | null | undefined; good?: 'up' | 'down' | null; vs?: string }) {
  if (v === null || v === undefined) return null;
  const flat = Math.abs(v) < 0.005, tone = flat || !good ? '' : v > 0 === (good === 'up') ? 'good' : 'bad';
  return <span className={`hq-delta ${tone}`}>{flat ? 'No change' : `${v > 0 ? '↑' : '↓'} ${Math.abs(v) > 9.99 ? '>999' : Math.round(Math.abs(v) * 100)}%`}{vs && <i> {vs}</i>}</span>;
}
export const rel = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || !b ? null : (a - b) / Math.abs(b));
export const Stat = ({ label, value, delta, good, vs, note, big, tone, onClick }: { label: string; value: ReactNode; delta?: number | null; good?: 'up' | 'down' | null; vs?: string; note?: ReactNode; big?: boolean; tone?: 'warn' | 'bad'; onClick?: () => void }) => {
  const inner = <><span>{label}</span><b className={tone}>{value}</b><Delta v={delta} good={good} vs={vs} />{note && <small>{note}</small>}</>;
  return onClick ? <button type="button" className={`hq-stat ${big ? 'big' : ''}`} onClick={onClick}>{inner}</button> : <div className={`hq-stat ${big ? 'big' : ''}`}>{inner}</div>;
};
export const Tag = ({ tone, children }: { tone?: string; children: ReactNode }) => <span className={`hq-tag ${tone ?? ''}`}>{children}</span>;

export function Tabs<T extends string>({ value, set, items, label }: { value: T; set: (v: T) => void; items: { id: T; label: string; n?: number | null }[]; label: string }) {
  // Where the tabs scroll sideways, the open one is brought into view.
  const row = useRef<HTMLDivElement>(null); useEffect(() => { const r = row.current, on = r?.querySelector<HTMLElement>('[aria-selected=true]'); if (r && on) r.scrollLeft = on.offsetLeft - (r.clientWidth - on.offsetWidth) / 2; }, [value]);
  return <div className="hq-tabs" role="tablist" aria-label={label} ref={row}>{items.map((i) => <button key={i.id} type="button" role="tab" aria-selected={value === i.id} onClick={() => set(i.id)}>{i.label}{i.n ? <em>{i.n}</em> : null}</button>)}</div>;
}

const NAMES = { salla: 'Salla', whatsapp: 'WhatsApp', tiktok: 'TikTok' };
/** Connection state, last sync, freshness and errors, at the top of every office that depends on a platform. */
export function Source({ p }: { p: 'salla' | 'whatsapp' | 'tiktok' }) {
  const { state, act, toast, go, can } = useHq(), i = state.integrations.find((x) => x.provider === p);
  if (!i) return null;
  const demo = state.workspace === 'demo', off = i.status === 'not_configured' || i.status === 'configured';
  const text = i.status === 'error' ? 'Connection failing' : off ? 'Not connected' : i.freshness === 'live' ? (demo ? 'Demo data' : 'Live') : i.freshness === 'stale' ? 'Out of date' : 'Waiting for first data';
  return (
    <div className={`hq-source ${i.status === 'error' ? 'bad' : off || i.freshness !== 'live' ? 'warn' : 'ok'}`}>
      <i aria-hidden /><b>{NAMES[p]}: {text}</b>
      <span>{i.lastSync ? `Checked ${ago(i.lastSync)}` : 'Never synchronised'}{i.lastEvent ? ` · last event ${ago(i.lastEvent)}` : ''}</span>
      {off ? can('settings.manage') && <Btn small run={() => go('settings')}>Connect</Btn>
        : <Btn small kind="ghost" icon="refresh" run={async () => { const r = await act<{ message: string }>('sync.now', { provider: p }); if (r) toast('ok', r.message); }}>Sync now</Btn>}
      {i.error && i.status === 'error' && <p>{i.error} {i.lastSync && 'The numbers below are from the last successful sync.'}</p>}
    </div>
  );
}
export function NotConnected({ p, gives }: { p: 'salla' | 'whatsapp' | 'tiktok'; gives: string }) {
  const { go, can, state } = useHq();
  return (
    <Card title={`${NAMES[p]} is not connected yet`}>
      <p className="hq-copy">{gives} There is nothing to show until then: no numbers are estimated or filled in.</p>
      {can('settings.manage') ? <Btn kind="main" run={() => go('settings')}>Open integration settings</Btn> : <p className="hq-copy">Ask the owner to connect it.</p>}
      {state.workspace === 'live' && <p className="hq-copy dim">To see how this office works, switch to the demo workspace from the account menu.</p>}
    </Card>
  );
}

/* ---------- charts: one series, one axis, hover values, and a table for everyone else ---------- */
export interface Bar { label: string; value: number | null; prev?: number | null }
export function BarChart({ data, format = num, title, prevLabel, height = 132 }: { data: Bar[]; format?: (n: number) => string; title: string; prevLabel?: string; height?: number }) {
  const [at, setAt] = useState<number | null>(null), [table, setTable] = useState(false), box = useRef<SVGSVGElement>(null), id = useId();
  const max = Math.max(1, ...data.flatMap((d) => [d.value ?? 0, d.prev ?? 0])), step = nice(max), top = Math.ceil(max / step) * step, W = 600, H = height, slot = W / data.length;
  const y = (v: number) => H - (v / top) * (H - 8), cur = at === null ? null : data[at];
  const bw = Math.min(26, slot * (prevLabel ? 0.38 : 0.66));
  const bar = (x: number, v: number) => { const h = Math.max(v > 0 ? 2 : 0, H - y(v)), r = Math.min(4, h, bw / 2), t = H - h; return `M${x} ${H}V${t + r}Q${x} ${t} ${x + r} ${t}H${x + bw - r}Q${x + bw} ${t} ${x + bw} ${t + r}V${H}Z`; };
  return (
    <figure className="hq-chart" aria-labelledby={id}>
      <figcaption id={id}><span>{title}</span><button type="button" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button></figcaption>
      {table ? <div className="hq-scroll"><table><thead><tr><th>Period</th><th>{title}</th>{prevLabel && <th>{prevLabel}</th>}</tr></thead><tbody>{data.map((d) => <tr key={d.label}><td>{d.label}</td><td>{d.value === null ? 'No data' : format(d.value)}</td>{prevLabel && <td>{d.prev === null || d.prev === undefined ? 'No data' : format(d.prev)}</td>}</tr>)}</tbody></table></div> : (
        !data.some((d) => d.value || d.prev) ? <p className="hq-empty">Nothing recorded in these periods.</p> : <div className="plot">
          <div className="ticks" aria-hidden><span>{compact(top)}</span><span>{compact(top / 2)}</span><span>0</span></div>
          <svg ref={box} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" height={H} role="img" aria-label={`${title}. ${data.length} values, highest ${format(max)}.`}
            onPointerMove={(e) => { const b = box.current!.getBoundingClientRect(); setAt(Math.min(data.length - 1, Math.max(0, Math.floor(((e.clientX - b.left) / b.width) * data.length)))); }} onPointerLeave={() => setAt(null)}>
            {[0, 0.5, 1].map((g) => <line key={g} x1="0" x2={W} y1={y(top * g)} y2={y(top * g)} className="grid" />)}
            {at !== null && <rect x={at * slot} width={slot} y="0" height={H} className="band" />}
            {data.map((d, i) => { const c = i * slot + slot / 2; return <g key={d.label}>{prevLabel && d.prev ? <path d={bar(c - bw - 1, d.prev)} className="prev" /> : null}{d.value ? <path d={bar(prevLabel ? c + 1 : c - bw / 2, d.value)} className="now" /> : null}</g>; })}
          </svg>
          {cur && <div className="tip" style={{ left: `${((at! + 0.5) / data.length) * 100}%` }}><b>{cur.value === null ? 'No data' : format(cur.value)}</b><span>{cur.label}</span>{prevLabel && cur.prev !== undefined && <span>{prevLabel}: {cur.prev === null ? 'no data' : format(cur.prev)}</span>}</div>}
          <div className="xs" aria-hidden><span>{data[0]?.label}</span><span>{data[Math.floor(data.length / 2)]?.label}</span><span>{data[data.length - 1]?.label}</span></div>
        </div>)}
      {prevLabel && !table && <div className="legend"><span><i className="now" />{title}</span><span><i className="prev" />{prevLabel}</span></div>}
    </figure>
  );
}
function nice(max: number) { const p = 10 ** Math.floor(Math.log10(max / 2 || 1)), k = max / 2 / p; return Math.max(1, (k <= 1 ? 1 : k <= 2 ? 2 : k <= 5 ? 5 : 10) * p); }
