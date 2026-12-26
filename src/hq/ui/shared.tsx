'use client';
import { useRef, useState } from 'react';
import type { Metrics } from '../reports/metrics';
import { date, useHq } from './client';
import { Empty, Icon, Tabs } from './kit';

export type Kind = 'daily' | 'weekly' | 'monthly';
export type Compare = Record<Kind, { cur: Metrics; prev: Metrics }>;
type Covered = Pick<Metrics, 'startsLate'>;
export const PERIODS: { id: Kind; label: string; vs: string }[] = [{ id: 'daily', label: 'Today', vs: 'vs yesterday, same time' }, { id: 'weekly', label: 'This week', vs: 'vs last week, same days' }, { id: 'monthly', label: 'This month', vs: 'vs last month, same days' }];
/** Says so when the period before is only partly on record, instead of showing a change that means nothing. */
export const against = (vs: string, prev: Covered, p: 'salla' | 'whatsapp') => (prev.startsLate[p] ? undefined : vs);
export const Coverage = ({ cur, prev, p }: { cur: Covered; prev: Covered; p: 'salla' | 'whatsapp' }) => (cur.startsLate[p] ? <p className="hq-copy warn">Records start on {date(cur.startsLate[p]!)}, so this period is not complete.</p> : prev.startsLate[p] ? <p className="hq-copy dim">Records start on {date(prev.startsLate[p]!)}, so there is no full earlier period to compare with yet.</p> : null);
export const usePeriod = () => { const [k, set] = useState<Kind>('daily'); return { k, vs: PERIODS.find((p) => p.id === k)!.vs, tabs: <Tabs label="Period" value={k} set={set} items={PERIODS} /> }; };
/** The same chart by day, week or month. */
export const useGrain = () => { const [g, set] = useState<Kind>('daily'); return { g, name: { daily: 'day', weekly: 'week', monthly: 'month' }[g], label: (key: string) => (g === 'monthly' ? date(`${key}-15`, { month: 'short', year: '2-digit' }) : g === 'weekly' ? `Week of ${date(key)}` : date(key)), tabs: <Tabs label="Show by" value={g} set={set} items={[{ id: 'daily', label: 'Daily' }, { id: 'weekly', label: 'Weekly' }, { id: 'monthly', label: 'Monthly' }]} /> }; };
export const Wait = ({ error }: { error: string | null }) => (error ? <Empty>{error}</Empty> : <div className="hq-skeleton" aria-label="Loading"><i /><i /><i /></div>);
export const isOff = (s: ReturnType<typeof useHq>['state'], p: string) => { const i = s.integrations.find((x) => x.provider === p); return !i || ((i.status === 'not_configured' || i.status === 'configured') && i.freshness === 'none'); };

export function Search({ label, hint, set }: { label: string; hint: string; set: (v: string) => void }) {
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  return <label className="hq-search"><Icon n="search" s={16} /><input type="search" placeholder={hint} aria-label={label} onChange={(e) => { const v = e.target.value; clearTimeout(t.current); t.current = setTimeout(() => set(v), 300); }} /></label>;
}
export const Ranked = ({ rows }: { rows: { name: string; v: number; text: string; sub?: string; url?: string | null }[] }) => { const max = Math.max(1, ...rows.map((r) => r.v)); return <ol className="hq-ranked">{rows.map((r, i) => <li key={i}><div><b dir="auto">{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a> : r.name}</b><span>{r.text}</span></div><i style={{ width: `${(r.v / max) * 100}%` }} />{r.sub && <small>{r.sub}</small>}</li>)}</ol>; };
