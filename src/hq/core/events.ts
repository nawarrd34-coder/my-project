import { q } from '../db/client';
import type { Workspace } from '../types';

export type Topic = 'orders' | 'products' | 'whatsapp' | 'social' | 'tasks' | 'integrations' | 'employees' | 'meetings' | 'finance' | 'it' | 'settings' | 'notifications';

/** Outbox row read by /api/hq/stream. Works through any connection pooler, unlike LISTEN/NOTIFY. */
export const publish = (ws: Workspace, ...topics: Topic[]) =>
  Promise.all(topics.map((t) => q('insert into hq.realtime (workspace, topic) values ($1,$2)', [ws, t])));

export const audit = (ws: Workspace, actor: string, action: string, target?: string | null, detail: Record<string, unknown> = {}) =>
  q('insert into hq.audit_log (workspace, actor, action, target, detail) values ($1,$2,$3,$4,$5::text::jsonb)', [ws, actor, action, target ?? null, JSON.stringify(detail)]);
