import { z } from 'zod';
import { q } from '../db/client';
import type { Workspace } from '../types';

export const OperationsSettings = z.object({
  delayNewHours: z.number().min(1).max(720).default(24),
  delayInProgressHours: z.number().min(1).max(720).default(48),
  delayReadyHours: z.number().min(1).max(720).default(24),
  delayShippedHours: z.number().min(1).max(2160).default(168),
  /** Orders whose payment the customer or the store still has to complete. */
  delayPaymentHours: z.number().min(1).max(720).default(12),
  /** How far back the first synchronisation reads. */
  historyDays: z.number().int().min(30).max(1095).default(180),
  lowStock: z.number().int().min(0).max(10000).default(5),
  replyMinutes: z.number().int().min(1).max(1440).default(15),
  /** Salla status slug -> HQ stage overrides, for stores that use the default statuses differently. */
  stageOverrides: z.record(z.string(), z.string()).default({}),
  websiteUrl: z.string().max(300).default(''),
});
export type OperationsSettings = z.infer<typeof OperationsSettings>;

export async function getSettings(ws: Workspace): Promise<OperationsSettings> {
  const rows = await q<{ value: unknown }>(`select value from hq.settings where workspace = $1 and key = 'operations'`, [ws]);
  const parsed = OperationsSettings.safeParse(rows[0]?.value ?? {});
  return parsed.success ? parsed.data : OperationsSettings.parse({});
}
export const putSetting = (ws: Workspace, key: string, value: unknown) =>
  q(`insert into hq.settings (workspace, key, value) values ($1,$2,$3::text::jsonb)
     on conflict (workspace, key) do update set value = excluded.value, updated_at = now()`, [ws, key, JSON.stringify(value)]);
