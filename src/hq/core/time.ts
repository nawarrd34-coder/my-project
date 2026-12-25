import type { MeetingKind } from '../types';

/** Riyadh has no daylight saving: a fixed +3h offset is exact. */
export const RIYADH = 3 * 3600_000;
export const DAY = 86_400_000;

export const dayStart = (d: Date) => new Date(Math.floor((d.getTime() + RIYADH) / DAY) * DAY - RIYADH);
/** The Saudi business week starts on Sunday. */
export function weekStart(d: Date) {
  const s = dayStart(d);
  return new Date(s.getTime() - new Date(s.getTime() + RIYADH).getUTCDay() * DAY);
}
export function monthStart(d: Date, shift = 0) {
  const l = new Date(d.getTime() + RIYADH);
  return new Date(Date.UTC(l.getUTCFullYear(), l.getUTCMonth() + shift, 1) - RIYADH);
}
export const dayKey = (d: Date) => new Date(d.getTime() + RIYADH).toISOString().slice(0, 10);

export interface Period { from: Date; to: Date; prevFrom: Date; prevTo: Date }

/** Period that contains `at`, up to `at`, compared with the same elapsed part of the one before. */
export function periodFor(kind: MeetingKind, at: Date): Period {
  const from = kind === 'daily' ? dayStart(at) : kind === 'weekly' ? weekStart(at) : monthStart(at);
  const prevFrom = kind === 'daily' ? new Date(from.getTime() - DAY) : kind === 'weekly' ? new Date(from.getTime() - 7 * DAY) : monthStart(at, -1);
  const elapsed = at.getTime() - from.getTime();
  return { from, to: at, prevFrom, prevTo: new Date(Math.min(prevFrom.getTime() + elapsed, from.getTime())) };
}
/** The last fully finished day, week or month before `at`. */
export function lastComplete(kind: MeetingKind, at: Date): Period {
  const cur = periodFor(kind, at).from;
  const end = new Date(cur.getTime() - 1);
  const p = periodFor(kind, end);
  return { from: p.from, to: cur, prevFrom: p.prevFrom, prevTo: p.from };
}
