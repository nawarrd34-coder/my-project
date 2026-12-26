import { lease, one, q } from '../db/client';
import { publish } from '../core/events';
import { ensureWorkspace } from '../core/employees';
import { putSetting } from '../core/settings';
import { syncSalla } from '../integrations/salla';
import { getIntegration, readTokens } from '../integrations/store';
import { syncTiktok } from '../integrations/tiktok';
import { retryDue } from '../integrations/webhooks';
import { saveMedia, testWhatsapp } from '../integrations/whatsapp';
import { correctReports, dueReports } from '../reports/report';
import type { Workspace } from '../types';
import { runAllRules } from './rules';

const ago = (t: string | null) => (t ? (Date.now() - new Date(t).getTime()) / 60_000 : Infinity);

/**
 * One pass of the background work. Safe to call as often as you like, from as many instances as you like:
 * leases decide whether anything is due. Called by the scheduler and by open headquarters screens.
 */
export async function tick(ws: Workspace, force = false): Promise<string[]> {
  const did: string[] = [];
  if (!force && !(await lease(`tick:${ws}`, 55))) return did;
  await ensureWorkspace(ws);
  if (ws === 'live') {
    const n = await retryDue();
    if (n) did.push(`retried ${n} webhooks`);
    const [salla, wa, tt] = await Promise.all([getIntegration(ws, 'salla'), getIntegration(ws, 'whatsapp'), getIntegration(ws, 'tiktok')]);
    const jobs: Promise<unknown>[] = [];
    const sync = (name: string, fn: () => Promise<unknown>) => jobs.push((async () => {
      if (!(await lease(`sync:${name}`, 120))) return;
      try { await fn(); did.push(`synced ${name}`); } catch (e) { did.push(`${name} failed: ${e instanceof Error ? e.message : 'error'}`); }
    })());
    const backfilling = readTokens(salla) && !(salla.cursor as { backfillDone?: boolean }).backfillDone;
    if (readTokens(salla) && (backfilling || ago(salla.last_sync_at) > 10) && ago(salla.last_error_at) > 3) sync('salla', () => syncSalla(ws));
    if (wa.connected_at && ago(wa.last_sync_at) > 30 && ago(wa.last_error_at) > 3) sync('whatsapp', () => testWhatsapp(ws));
    if (readTokens(tt) && ago(tt.last_sync_at) > 60 && ago(tt.last_error_at) > 10) sync('tiktok', () => syncTiktok(ws));
    if (wa.connected_at) jobs.push(saveMedia(ws).then((n) => { if (n) did.push(`saved ${n} files`); }));
    await Promise.all(jobs);
  }
  await runAllRules(ws);
  did.push('ran agent checks');
  if (await one(`select 1 from hq.integrations where workspace = $1 and (connected_at is not null or last_sync_at is not null) limit 1`, [ws])) { await dueReports(ws); await correctReports(ws); }
  const ended = await q(`update hq.meetings set status = 'done', ended_at = now() where workspace = $1 and status = 'running' and started_at < now() - interval '30 minutes' returning id`, [ws]);
  if (ended.length) await publish(ws, 'meetings', 'employees');
  await q(`delete from hq.realtime where at < now() - interval '1 hour'`);
  await q(`delete from hq.agent_runs where started_at < now() - interval '3 days'`);
  await q(`delete from hq.site_checks where at < now() - interval '30 days'`);
  await q(`delete from hq.login_attempts where at < now() - interval '1 day'`);
  await q(`delete from hq.sessions where expires_at < now()`);
  await q(`delete from hq.webhook_events where status = 'processed' and received_at < now() - interval '60 days'`);
  await putSetting(ws, 'heartbeat', { at: new Date().toISOString(), did });
  return did;
}
