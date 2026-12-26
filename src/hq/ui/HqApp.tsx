'use client';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { can as roleCan } from '../core/permissions';
import type { HqScene } from '../scene/HqScene';
import { ROOMS, type Region } from '../scene/world';
import type { RoomId } from '../types';
import { ago, compact, connectDevice, date, deviceAlerts, deviceNotify, disconnectDevice, getJson, PHONE, HqContext, markOf, num, pct, time, useHq as useCtx, type Hq, type HqState, type Toast } from './client';
import { Btn, Delta, Icon, Tag, type IconName } from './kit';
import { AlertsView } from './alerts';
import { AssistantView } from './assistant';
import { MobileHome, type Overview } from './mobile';
import { MeetingsView, ReportsView } from './meetings';
import { CentralOffice, CreativeOffice, FinanceOffice, ItOffice, SocialOffice } from './offices';
import { SallaOffice } from './salla';
import { WhatsappOffice } from './whatsapp';
import { SettingsView } from './settings';
import { TasksView } from './tasks';
import { STATE, TeamView } from './team';

/** Every address below /hq: which room the camera goes to, and what opens beside it. */
const VIEWS: Record<string, { title: string; room: RoomId; wide?: boolean; office?: boolean; icon: IconName; Body: () => React.ReactNode }> = {
  creative: { title: 'Creative Studio', room: 'creative', icon: 'creative', Body: CreativeOffice }, social: { title: 'Social Media HQ', room: 'social', icon: 'social', Body: SocialOffice }, salla: { title: 'Salla HQ', room: 'salla', office: true, icon: 'salla', Body: SallaOffice },
  it: { title: 'IT & Development', room: 'it', icon: 'it', Body: ItOffice }, central: { title: 'Central HQ', room: 'central', icon: 'central', Body: CentralOffice }, whatsapp: { title: 'WhatsApp HQ', room: 'whatsapp', office: true, icon: 'whatsapp', Body: WhatsappOffice },
  finance: { title: 'Finance HQ', room: 'finance', icon: 'finance', Body: FinanceOffice }, operations: { title: 'Operations', room: 'operations', icon: 'operations', wide: true, Body: TasksView }, tasks: { title: 'Tasks', room: 'operations', wide: true, icon: 'tasks', Body: TasksView },
  meetings: { title: 'Meeting Room', room: 'meeting', icon: 'meeting', Body: MeetingsView }, team: { title: 'Team', room: 'lobby', icon: 'team', Body: TeamView }, reports: { title: 'Reports', room: 'central', wide: true, icon: 'reports', Body: ReportsView }, settings: { title: 'Settings', room: 'it', wide: true, icon: 'settings', Body: SettingsView },
  assistant: { title: 'Ask the company', room: 'central', icon: 'chat', Body: AssistantView }, alerts: { title: 'Notifications', room: 'central', icon: 'bell', Body: AlertsView },
};
const NAV: [string, string, IconName][] = [['', 'Home', 'home'], ['assistant', 'Ask', 'chat'], ['reports', 'Reports', 'reports'], ['tasks', 'Tasks', 'tasks'], ['meetings', 'Meetings', 'meetings'], ['team', 'Team', 'team'], ['settings', 'Settings', 'settings']];
const ROOM_ICON: Record<RoomId, IconName> = { creative: 'creative', social: 'social', salla: 'salla', meeting: 'meeting', it: 'it', central: 'central', whatsapp: 'whatsapp', finance: 'finance', lobby: 'lobby', operations: 'operations' };

const isOffice = (id?: string) => ROOMS.some((r) => r.view === id);
const LIGHTS_KEY = 'hq-lights';

export function HqApp({ initial, overview, onPhone }: { initial: HqState; overview: Overview | null; onPhone: boolean }) {
  const [phone, setPhone] = useState(onPhone);
  useLayoutEffect(() => { const m = matchMedia(PHONE), f = () => setPhone(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  const [state, setState] = useState(initial), [live, setLive] = useState(false), [toasts, setToasts] = useState<Toast[]>([]), [lost, setLost] = useState<string | null>(null);
  const pathname = usePathname(), search = useSearchParams(), listeners = useRef(new Set<(t: string[]) => void>()), ids = useRef(0);
  const path = useMemo(() => pathname.replace(/^\/hq\/?/, '').split('/').filter(Boolean), [pathname]), view = path[0] ? VIEWS[path[0]] : undefined;
  const go = useCallback((to: string) => { window.history.pushState(null, '', `/hq${to ? `/${to}` : ''}`); }, []);
  const toast = useCallback((kind: Toast['kind'], text: string, to?: string) => { const id = ++ids.current; setToasts((t) => [...t.slice(-3), { id, kind, text, to }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 9000 : 5500); }, []);
  const refresh = useCallback(() => { void getJson<HqState>('/api/hq/state').then((s) => { setState(s); setLost(null); }, (e) => setLost(e.message)); }, []);
  const on = useCallback((fn: (t: string[]) => void) => { listeners.current.add(fn); return () => { listeners.current.delete(fn); }; }, []);
  const act = useCallback(async <T,>(action: string, input: unknown = {}): Promise<T | undefined> => {
    try {
      const r = await fetch('/api/hq/actions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) }), b = await r.json().catch(() => null);
      if (r.status === 401) { location.assign('/hq/login'); return undefined; }
      if (!r.ok) { toast('error', b?.error ?? `The server answered ${r.status}.`); return undefined; }
      return b.result as T;
    } catch { toast('error', 'The server could not be reached. Nothing was changed.'); return undefined; }
  }, [toast]);

  // The server says which topics changed; each panel re-reads what it shows.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>; const es = new EventSource('/api/hq/stream');
    let met = false;
    // Whatever happened while the line was down, or the phone was in a pocket, was not announced: read everything on screen again.
    const again = () => { refresh(); listeners.current.forEach((f) => f(['*'])); };
    es.addEventListener('hello', () => { setLive(true); if (met) again(); else refresh(); met = true; });
    const seen = () => { if (!document.hidden) again(); }; document.addEventListener('visibilitychange', seen);
    es.addEventListener('change', (e) => { const { topics } = JSON.parse((e as MessageEvent).data) as { topics: string[] }; listeners.current.forEach((f) => f(topics)); clearTimeout(t); t = setTimeout(refresh, 250); });
    es.onerror = () => setLive(false);
    const every = setInterval(refresh, 60_000);
    return () => { es.close(); document.removeEventListener('visibilitychange', seen); clearTimeout(t); clearInterval(every); };
  }, [refresh]);

  // What is new enough to interrupt someone, once per device. The server applies role, choices and quiet hours.
  const fresh = state.notifications.fresh, opening = useRef(true);
  useEffect(() => {
    const key = 'hq-told', told = new Set<string>(JSON.parse(localStorage.getItem(key) ?? '[]')), news = fresh.filter((n) => !told.has(n.id + n.at));
    if (!news.length) return;
    localStorage.setItem(key, JSON.stringify([...told, ...news.map((n) => n.id + n.at)].slice(-300)));
    // On opening, one line says how much is new. A phone opens on the list itself and needs none.
    if (opening.current) { if (!matchMedia(PHONE).matches) toast('info', news.length === 1 ? news[0].title : `${news.length} new notifications`, news.length === 1 ? news[0].to : 'alerts'); }
    else for (const n of news.slice(0, 3)) toast('info', n.title, n.to);
    if (document.hidden) void deviceNotify(state.company.name, news.length === 1 ? news[0].title : `${news.length} new notifications`, news.length === 1 ? news[0].to : 'alerts');
  }, [fresh, toast, state.company.name]);

  useEffect(() => { opening.current = false; }, []);
  // A device's alerts belong to a sign-in, and browsers change its address now and then: tell the server again each time the headquarters opens.
  useEffect(() => { if (deviceAlerts()) void connectDevice().catch(() => {}); }, []);
  useEffect(() => { const s = navigator.serviceWorker; if (!s) return; const f = (e: MessageEvent) => { if (typeof e.data?.to === 'string') go(e.data.to); }; s.addEventListener('message', f); return () => s.removeEventListener('message', f); }, [go]);
  useEffect(() => { const n = search.get('notice'); if (n) { toast('info', n); window.history.replaceState(null, '', '/hq/settings'); } }, [search, toast]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName) && path.length) go(path.length > 1 ? path[0] : outside.current); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [path, go]);
  useEffect(() => { document.title = `${view?.title ?? 'Headquarters'} | ${state.company.name}`; }, [view, state.company.name]);

  // On a phone the building and the overview are two places. Leaving an office goes back to the one it was entered from.
  const building = path[0] === 'building', home = !view && !(phone && building), outside = useRef(''), strip = phone && isOffice(path[0]);
  useEffect(() => { if (!view) outside.current = building ? 'building' : ''; }, [view, building]);
  const leave = () => go(phone ? outside.current : '');
  const drawn = !phone || building || strip, [opened, setOpened] = useState(false); useEffect(() => { if (drawn) setOpened(true); }, [drawn]);
  const hq: Hq = { state, live, path, query: search as never as URLSearchParams, go, act, toast, on, refresh, can: (p) => roleCan(state.user.role, p) };
  // Panels show times relative to now, which the server cannot know for this moment.
  const [mounted, setMounted] = useState(false); useEffect(() => setMounted(true), []);
  // Walking in: from the building the camera first goes into the room, then its workspace opens beside it.
  const [entering, setEntering] = useState(false), before = useRef(view), wasHome = useRef(home);
  useLayoutEffect(() => {
    const from = before.current, seen = !(phone && wasHome.current); before.current = view; wasHome.current = home;
    if (from || !view || !seen || !isOffice(path[0]) || matchMedia('(prefers-reduced-motion: reduce)').matches) { setEntering(false); return; }
    setEntering(true); const t = setTimeout(() => setEntering(false), 1050);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, home]);
  const Body = view?.Body, panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); panel.current?.querySelector('.hq-body')?.scrollTo(0, 0); }, [pathname, entering]);
  const scroller = useRef<HTMLElement>(null), left = useRef(0);
  useLayoutEffect(() => { if (home && scroller.current) scroller.current.scrollTop = left.current; }, [home, phone]);
  const tabs: [string, string, IconName, number][] = [['', 'Home', 'home', 0], ...(roleCan(state.user.role, 'approvals.decide') ? [['tasks?view=waiting', 'Approvals', 'ok', state.counts.approvals]] : roleCan(state.user.role, 'tasks.read') ? [['tasks', 'Tasks', 'tasks', 0]] : []) as [string, string, IconName, number][], ...(roleCan(state.user.role, 'reports.read') ? [['assistant', 'Ask', 'chat', 0]] : []) as [string, string, IconName, number][], ['alerts', 'Alerts', 'bell', state.notifications.unread], ['building', 'Building', 'central', 0]];
  const here = view ? isOffice(path[0]) ? 'building' : path[0] : building ? 'building' : '';
  return (
    <HqContext.Provider value={hq}>
      <div className={`hq ${view ? entering ? 'is-entering' : view.wide ? 'has-wide' : `has-side ${view.office ? 'has-office' : ''}` : phone && home ? 'is-today' : 'is-home'} ${strip ? 'has-strip' : ''}`} dir="ltr" lang="en" data-accent={state.company.accent}>
        {(drawn || opened) && <Office view={view?.room ?? null} wide={!!view?.wide} office={!!view?.office} entering={entering} shown={drawn} />}
        {phone && <main className="m-home" hidden={!home} ref={scroller} onScroll={(e) => { if (home) left.current = e.currentTarget.scrollTop; }}><div>{state.workspace === 'demo' && <DemoBar />}{mounted && <MobileHome first={overview} />}</div></main>}
        {phone && building && !view && <Doors />}
        {entering && view && <Sign view={view} />}
        <nav className="hq-nav" aria-label="Headquarters">
          {phone ? tabs.map(([to, label, icon, n]) => <button key={to} type="button" aria-current={here === to.split('?')[0] ? 'page' : undefined} onClick={() => go(to)}><Icon n={icon} s={24} /><span>{label}</span>{n > 0 && <em>{n > 99 ? '99+' : n}</em>}</button>) : NAV.filter(([id]) => id !== 'assistant' || roleCan(state.user.role, 'reports.read')).map(([id, label, icon]) => { const n = id === 'tasks' ? state.counts.approvals || state.counts.open : 0; return <button key={id} type="button" aria-current={(path[0] ?? '') === id ? 'page' : undefined} onClick={() => go(id)}><Icon n={icon} s={25} /><span>{label}</span>{n > 0 && <em aria-label={state.counts.approvals ? `${n} waiting for approval` : `${n} open`} className={state.counts.approvals ? '' : 'calm'}>{n > 99 ? '99+' : n}</em>}</button>; })}
        </nav>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <button type="button" className="hq-logo" onClick={() => go('')} aria-label={`${state.company.name}, home`}><img src={markOf(state)} alt="" /></button>
        <Top lost={lost} />
        {phone && (!live || lost) && <p className="m-offline" role="status">Reconnecting. What you see may be out of date.</p>}
        {state.workspace === 'demo' && !(phone && !building) && <DemoBar key={pathname} />}
        {!view && !phone && <><QuickStats />{mounted && <Pending />}</>}
        {view && Body && !entering && <aside className={`hq-panel ${view.wide ? 'wide' : ''} ${view.office ? 'office' : ''}`} aria-label={view.title} tabIndex={-1} ref={panel}>
          <header><button type="button" className="hq-back out" aria-label="Back" onClick={leave}><Icon n="back" /><span>Headquarters</span></button><Icon n={view.icon} s={22} /><h2>{view.title}</h2>{state.workspace === 'demo' && <span className="hq-tag warn hq-demo-tag">Demo data</span>}<button type="button" className="hq-back close" onClick={leave} aria-label="Close"><Icon n="close" /></button></header>
          <div className="hq-body">{mounted && <Body key={path[0]} />}</div>
        </aside>}
        <div className="hq-toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} className={t.kind}><Icon n={t.kind === 'ok' ? 'ok' : t.kind === 'error' ? 'alert' : 'bell'} /><span dir="auto">{t.text}</span>{t.to && <button type="button" className="hq-link" onClick={() => go(t.to!)}>Open</button>}<button type="button" aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}><Icon n="close" s={15} /></button></div>)}</div>
      </div>
    </HqContext.Provider>
  );
}

/** The name on the door, with what is waiting inside. */
function Sign({ view }: { view: { title: string; room: RoomId; icon: IconName } }) {
  const { state: { counts: c } } = useCtx(), n = view.room === 'whatsapp' ? c.unanswered : view.room === 'salla' ? c.delayed : null;
  return <div className="hq-sign" role="status"><Icon n={view.icon} s={30} className={`c-${view.room}`} /><b>{view.title}</b>{n ? <span>{view.room === 'whatsapp' ? `${n} ${n === 1 ? 'customer is' : 'customers are'} waiting` : `${n} ${n === 1 ? 'order is' : 'orders are'} late`}</span> : null}</div>;
}
/** The live building, with real buttons laid over the canvas for rooms and people. */
function Office({ view, wide, office, entering, shown }: { view: RoomId | null; wide: boolean; office: boolean; entering: boolean; shown: boolean }) {
  const { state, go, path, can } = useCtx(), host = useRef<HTMLDivElement>(null), scene = useRef<HqScene | null>(null), [failed, setFailed] = useState(false), [loading, setLoading] = useState(true);
  const labels = useRef(new Map<string, HTMLElement>()), [hover, setHover] = useState<RoomId | null>(null), [said, setSaid] = useState<Record<string, string>>({}), [dark, setDark] = useState(false), goRef = useRef(go); goRef.current = go;
  const open = useCallback((id: RoomId) => goRef.current(ROOMS.find((r) => r.id === id)!.view), []);
  const region = useCallback((): Region => {
    const w = host.current!.clientWidth, h = host.current!.clientHeight, phone = matchMedia(PHONE).matches, flat = w > h, side = phone ? (flat ? 64 : 0) : 92;
    if (entering) return { left: side, top: 0, width: w - side, height: h };
    if (phone && flat) return { left: side, top: 0, width: (w - side) * (view ? 0.42 : 1), height: view ? h : h - 54, least: 0.5 };
    if (phone) return view ? { left: 0, top: 0, width: w, height: h * 0.3 } : { left: 0, top: 54, width: w, height: h - 54 - 122 };
    // A tablet held upright: the room above, its workspace below.
    if (view && !wide && w < 1024 && h > w) return { left: side, top: 0, width: w - side, height: h * 0.3 };
    const panel = view ? (wide ? Math.min(1080, w - side - 40) : office ? Math.min(900, w * 0.6) : Math.min(640, w * 0.5)) : 0;
    if (wide && view) return { left: side, top: 0, width: Math.max(150, w - side - panel - 14), height: h, fill: true };
    return { left: side, top: view ? 70 : 0, width: Math.max(260, w - side - panel - (view ? 16 : 0)), height: h - (view ? 90 : 0) };
  }, [view, wide, office, entering]);
  const regionRef = useRef(region), viewRef = useRef(view); regionRef.current = region; viewRef.current = view;

  useEffect(() => {
    let dead = false, ro: ResizeObserver | undefined;
    void import('../scene/HqScene').then(async ({ HqScene }) => {
      if (dead || !host.current) return;
      const s = new HqScene(host.current, {
        onRoom: open, onHover: setHover, onSay: (id, text) => setSaid((s) => { const n = { ...s }; if (text) n[id] = text; else delete n[id]; return n; }),
        onFrame: (project, scale, people) => {
          for (const r of ROOMS) { const el = labels.current.get(r.id); if (el) { const p = project({ x: r.x + r.w / 2, y: r.y + 4 }); el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -62%)`; } }
          for (const [id, a] of people) { const el = labels.current.get(`p-${id}`); if (el) { const p = project({ x: a.x, y: a.y }); el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -100%)`; el.style.width = `${Math.max(24, 34 * scale)}px`; el.style.height = `${Math.max(30, a.h * scale)}px`; } }
        },
      });
      scene.current = s;
      s.setRegion(regionRef.current()); s.focus(viewRef.current); // so the first picture is already the right one
      try { await s.start(); } catch (e) { console.error(e); if (!dead) { setFailed(true); setLoading(false); } return; }
      if (dead) return s.destroy();
      setLoading(false);
      ro = new ResizeObserver(() => s.setRegion(regionRef.current())); ro.observe(host.current);
      s.setRegion(regionRef.current());
    });
    return () => { dead = true; ro?.disconnect(); scene.current?.destroy(); scene.current = null; };
  }, [open]);
  useEffect(() => { scene.current?.setRegion(region()); if (shown) scene.current?.focus(view); }, [view, region, loading, shown]);
  useEffect(() => { scene.current?.setPaused(!shown); }, [shown, loading]);
  useEffect(() => {
    scene.current?.setData({ employees: state.employees, meeting: !!state.meeting, providers: Object.fromEntries(state.integrations.map((i) => [i.provider, i.status === 'error' ? 'error' : i.freshness === 'none' && i.status !== 'connected' ? 'none' : i.freshness === 'stale' ? 'stale' : 'live'])) });
  }, [state, loading]);
  useEffect(() => { setDark(localStorage.getItem(LIGHTS_KEY) === 'off'); }, []);
  useEffect(() => { scene.current?.setDark(dark); }, [dark, loading]);
  const done = useRef<Record<string, number>>({});
  useEffect(() => { for (const e of state.employees) { if (done.current[e.id] !== undefined && e.completed7d > done.current[e.id]) scene.current?.celebrate(e.id); done.current[e.id] = e.completed7d; } }, [state.employees]);
  useEffect(() => { scene.current?.highlight(hover); }, [hover, view]);
  const keep = (id: string) => (el: HTMLElement | null) => { if (el) labels.current.set(id, el); else labels.current.delete(id); };
  const hint = (id: RoomId): { n: number; tone: string; means: string } | null => { const c = state.counts; return id === 'salla' && c.delayed ? { n: c.delayed, tone: 'warn', means: 'delayed' } : id === 'whatsapp' && c.unanswered ? { n: c.unanswered, tone: 'warn', means: 'unanswered' } : id === 'operations' && c.approvals ? { n: c.approvals, tone: '', means: 'waiting for approval' } : null; };
  return (
    <div className={`hq-office ${shown ? '' : 'off'}`}>
      <div ref={host} className="hq-canvas" />
      <div className={`hq-labels ${loading || failed ? 'flat' : ''}`}>
        {ROOMS.map((r) => { const h = hint(r.id); return <button key={r.id} type="button" aria-label={h ? `${r.label}, ${h.n} ${h.means}` : undefined} ref={keep(r.id)} className={`hq-room ${hover === r.id ? 'over' : ''} ${view === r.id ? 'on' : ''}`} onClick={() => open(r.id)} onPointerEnter={() => setHover(r.id)} onPointerLeave={() => setHover(null)} tabIndex={view ? -1 : 0}><Icon n={ROOM_ICON[r.id]} s={17} className={`c-${r.id}`} />{r.label}{h && <em className={h.tone}>{h.n}</em>}</button>; })}
        {!loading && !failed && state.employees.map((e) => <button key={e.id} type="button" ref={keep(`p-${e.id}`)} className={`hq-person ${path[0] === 'team' && path[1] === e.id ? 'on' : ''}`} onClick={() => { scene.current?.greet(e.id); go(`team/${e.id}`); }} aria-label={`${e.name}, ${STATE[e.state]}${e.activity ? `. ${e.activity.text}` : ''}`} tabIndex={view ? -1 : 0}>{said[e.id] ? <i className="hq-say" aria-hidden>{said[e.id]}</i> : e.state === 'needs_approval' && can('approvals.decide') && view !== e.room ? <i className="hq-say ask" aria-hidden><b>{e.name}</b> needs you</i> : e.activity && view === e.room && <i className={`hq-say act a-${e.activity.kind}`} aria-hidden>{e.activity.label}</i>}<span><b>{e.name}</b>{STATE[e.state]}{e.activity && <small>{e.activity.text}</small>}</span></button>)}
      </div>
      {loading && <p className="hq-loading">Opening the building…</p>}
      {failed && <p className="hq-loading">The building could not be drawn in this browser. Every office still opens from the list.</p>}
      {!loading && !failed && !view && <div className="hq-zoom"><button type="button" aria-label="Zoom in" onClick={() => scene.current?.zoomBy(1.35)}>+</button><button type="button" aria-label="Zoom out" onClick={() => scene.current?.zoomBy(1 / 1.35)}>−</button><button type="button" aria-label="Building lights" aria-pressed={!dark} title={dark ? 'Turn the lights on' : 'Turn the lights off'} onClick={() => { localStorage.setItem(LIGHTS_KEY, dark ? 'on' : 'off'); setDark(!dark); }}><Icon n="light" s={18} /></button></div>}
    </div>
  );
}

/** Every office by name, under the building on a phone. */
function Doors() {
  const { go, state: { counts: c } } = useCtx(), n: Partial<Record<RoomId, number | null>> = { salla: c.delayed, whatsapp: c.unanswered, operations: c.approvals };
  return <nav className="m-doors" aria-label="Offices">{ROOMS.map((r) => <button type="button" key={r.id} onClick={() => go(r.view)}><Icon n={ROOM_ICON[r.id]} s={18} className={`c-${r.id}`} />{r.label}{!!n[r.id] && <em>{n[r.id]}</em>}</button>)}</nav>;
}
function Top({ lost }: { lost: string | null }) {
  const { state, live, go, act } = useCtx(), [now, setNow] = useState<Date | null>(null), [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => { setNow(new Date()); const t = setInterval(() => setNow(new Date()), 15_000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!open) return; const f = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }; addEventListener('pointerdown', f); return () => removeEventListener('pointerdown', f); }, [open]);
  const to = state.workspace === 'demo' ? 'live' : 'demo';
  return (
    <div className="hq-top" ref={box}>
      <span className={`hq-pill ${live && !lost ? '' : 'warn'}`} title={lost ?? undefined}><i className={live && !lost ? 'ok' : ''} aria-hidden />{live && !lost ? 'Updating live' : 'Reconnecting'}</span>
      <span className="hq-pill clock" suppressHydrationWarning>{now ? <>{date(now, { weekday: 'short', day: 'numeric', month: 'short' })}<b>{time(now)}</b></> : ' '}</span>
      <button type="button" className="hq-bell" onClick={() => go('alerts')} aria-label={state.notifications.unread ? `Notifications, ${state.notifications.unread} unread` : 'Notifications'}><Icon n="bell" s={20} />{state.notifications.unread > 0 && <em>{state.notifications.unread > 99 ? '99+' : state.notifications.unread}</em>}</button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <button type="button" className="hq-avatar" aria-expanded={open} aria-label="Account menu" onClick={() => setOpen(!open)}><img src="/hq/people/ceo.png" alt="" /></button>
      {open && <div className="hq-menu"><p><b dir="auto">{state.user.name}</b><small>{state.user.email}</small><small>{state.user.role} · {state.workspace} workspace</small></p>
        <Btn kind="ghost" icon="refresh" run={async () => { if ((await act('workspace.switch', { to })) !== undefined) location.assign('/hq'); }}>Switch to {to} workspace</Btn>
        <Btn kind="ghost" icon="settings" run={() => { setOpen(false); go('settings?tab=account'); }}>Account</Btn>
        <Btn kind="ghost" icon="logout" run={async () => { await disconnectDevice(); await fetch('/api/hq/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"do":"logout"}' }); location.assign('/hq/login'); }}>Sign out</Btn></div>}
    </div>
  );
}
const SIMS = [['order', 'New order'], ['advance', 'Move an order'], ['message', 'Customer message'], ['outage', 'Break Salla'], ['recover', 'Repair']] as const;
function DemoBar() {
  const { act, toast, can } = useCtx(), [open, setOpen] = useState(false);
  return <div className="hq-demo"><b>Demo workspace</b><span>All numbers and people here are generated.</span>{can('tasks.write') && <><button type="button" className="hq-link" aria-expanded={open} onClick={() => setOpen(!open)}>Simulate an event</button>{open && <div>{SIMS.map(([k, l]) => <Btn key={k} small run={async () => { const r = await act<{ message: string }>('demo.simulate', { kind: k }); if (r) toast('ok', r.message); }}>{l}</Btn>)}</div>}</>}</div>;
}
function QuickStats() {
  const { state, go } = useCtx(), s = state.stats;
  const items: [string, IconName, (typeof s)['orders'], (n: number | null | undefined) => string, string][] = [['Orders', 'salla', s.orders, num, 'salla'], ['Messages', 'whatsapp', s.messages, num, 'whatsapp'], ['Views', 'social', s.views, compact, 'social'], ['Response rate', 'ok', s.responseRate, pct, 'whatsapp']];
  return <section className="hq-quick" aria-label="Quick stats"><h2><Icon n="reports" /> Today</h2><div>{items.map(([l, i, v, f, to]) => <button type="button" key={l} onClick={() => go(to)}><Icon n={i} s={24} className="mint" />{'value' in v ? <b>{v.value === null ? 'None yet' : f(v.value)}</b> : <b className="off">{v.state === 'restricted' ? 'Hidden' : 'Not connected'}</b>}<span>{l}</span>{'value' in v ? v.state === 'stale' ? <small className="warn">Out of date</small> : <Delta v={v.change} /> : null}</button>)}</div></section>;
}
function Pending() {
  const { state, go, can } = useCtx();
  if (!can('tasks.read')) return null;
  return <section className="hq-pending" aria-label="Pending tasks"><h2><Icon n="bell" /> Pending tasks{state.counts.approvals > 0 && <Tag tone="violet">{state.counts.approvals} for you</Tag>}<button type="button" className="hq-link" onClick={() => go(state.counts.approvals ? 'tasks?view=waiting' : 'tasks')}>View all {state.counts.open || ''}</button></h2>{state.pending.length ? <ul>{state.pending.slice(0, 3).map((t) => <li key={t.id}><button type="button" onClick={() => go(`tasks/${t.id}`)}><i className={`p-${t.priority}`} aria-label={t.priority} /><span dir="auto">{t.title}</span><time>{ago(t.created_at)}</time></button></li>)}</ul> : <p className="hq-empty">Nothing is open right now.</p>}</section>;
}
