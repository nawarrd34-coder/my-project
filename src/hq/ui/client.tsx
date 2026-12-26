'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { stateView } from '../core/views';
import type { Permission, Role } from '../types';

/** What the server sends, after JSON: dates arrive as strings. */
export type HqState = Awaited<ReturnType<typeof stateView>>;
export interface Toast { id: number; kind: 'ok' | 'error' | 'info'; text: string; to?: string }

export interface Hq {
  state: HqState; live: boolean;
  /** Path below /hq, for example ['tasks', '<id>'], and its query. */
  path: string[]; query: URLSearchParams;
  go(to: string): void;
  act<T = unknown>(action: string, input?: unknown): Promise<T | undefined>;
  toast(kind: Toast['kind'], text: string, to?: string): void;
  on(fn: (topics: string[]) => void): () => void;
  can(p: Permission): boolean;
  refresh(): void;
}
/** The company's own logo, or the mark of the platform until it has one. */
export const markOf = (s: HqState) => s.company.logo ?? '/brand/youth-studio-mark.png';
export const HqContext = createContext<Hq | null>(null);
export const useHq = () => useContext(HqContext)!;

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, { signal, cache: 'no-store' });
  if (r.status === 401) { location.assign('/hq/login'); throw new Error('Signed out'); }
  const b = await r.json().catch(() => null);
  if (!r.ok) throw new Error(b?.error ?? `The server answered ${r.status}.`);
  return b as T;
}

/** Loads /api/hq/data/<path> and reloads it whenever one of the topics changes on the server. */
export function useLive<T>(path: string | null, topics: string[], first: T | null = null) {
  const { on } = useHq(), [data, setData] = useState<T | null>(first), [error, setError] = useState<string | null>(null), [at, setAt] = useState<number>(0);
  const key = topics.join(), base = path?.split('?')[0], last = useRef(base);
  const load = useCallback((signal?: AbortSignal) => {
    if (!path) return Promise.resolve();
    return getJson<T>(`/api/hq/data/${path}`, signal).then((d) => { setData(d); setError(null); setAt(Date.now()); }, (e) => { if (!signal?.aborted) setError(e.message); });
  }, [path]);
  useEffect(() => {
    if (last.current !== base) { setData(null); last.current = base; }
    const c = new AbortController(); let t: ReturnType<typeof setTimeout> | undefined;
    void load(c.signal);
    const off = on((changed) => { if (changed.includes('*') || changed.some((x) => key.split(',').includes(x))) { clearTimeout(t); t = setTimeout(() => load(c.signal), 200); } });
    const every = setInterval(() => load(c.signal), 60_000); // waiting times keep moving even when nothing changes
    return () => { c.abort(); off(); clearTimeout(t); clearInterval(every); };
  }, [load, key, base, on]);
  return { data, error, at, reload: () => load() };
}

/** A phone, held either way. hq.css has the same condition. */
export const PHONE = '(max-width: 759px), (max-height: 480px) and (pointer: coarse)';

export const NOTIFY_KEY = 'hq-notify';
/** Phones only show a notification through a service worker, so it is registered before the first one. */
export const deviceNotifyReady = async () => { if ('serviceWorker' in navigator) await navigator.serviceWorker.register('/hq/sw.js'); };
/** Shows a notification on this device, if its owner turned that on here. */
export async function deviceNotify(title: string, body: string, to: string) {
  if (!('Notification' in window) || Notification.permission !== 'granted' || localStorage.getItem(NOTIFY_KEY) !== '1') return;
  const o = { body, icon: '/hq/icon-192.png', tag: 'hq', data: { to } }, w = await navigator.serviceWorker?.getRegistration('/hq/').catch(() => undefined);
  if (w) return w.showNotification(title, o);
  const n = new Notification(title, o); n.onclick = () => { window.focus(); window.history.pushState(null, '', `/hq/${to}`); n.close(); };
}

const TZ = 'Asia/Riyadh';
export const num = (n: number | null | undefined, d = 0) => (n === null || n === undefined ? '–' : new Intl.NumberFormat('en', { maximumFractionDigits: d }).format(n));
export const compact = (n: number | null | undefined) => (n === null || n === undefined ? '–' : n < 10_000 ? num(n) : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n));
export const money = (n: number | null | undefined, c = 'SAR') => (n === null || n === undefined ? '–' : `${num(n)} ${c}`);
export const pct = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${Math.round(n * 100)}%`);
export const date = (d: string | Date, o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, ...o }).format(new Date(d));
export const time = (d: string | Date) => date(d, { hour: '2-digit', minute: '2-digit' });
export const stamp = (d: string | Date) => date(d, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function span(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined) return '–';
  const s = Math.max(0, seconds);
  return s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 172_800 ? `${(s / 3600).toFixed(s < 36_000 ? 1 : 0)}h` : `${Math.round(s / 86_400)}d`;
}
export const ago = (d: string | Date | null | undefined) => (d ? (Date.now() - new Date(d).getTime() < 45_000 ? 'just now' : `${span((Date.now() - new Date(d).getTime()) / 1000)} ago`) : 'never');
export const ROLES: { id: Role; label: string }[] = [['owner', 'Owner'], ['manager', 'Manager'], ['ecommerce', 'E-commerce'], ['support', 'Customer support'], ['social', 'Social media'], ['finance', 'Finance'], ['operations', 'Operations'], ['it', 'IT']].map(([id, label]) => ({ id: id as Role, label }));
