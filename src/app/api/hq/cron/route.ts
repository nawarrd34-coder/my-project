import { tickAll } from '@/hq/agents/tick';
import { errorResponse, HttpError } from '@/hq/core/auth';
import { safeEqual } from '@/hq/core/crypto';

export const maxDuration = 120;

/** Scheduled reconciliation for every company. Any scheduler can call it with `Authorization: Bearer <CRON_SECRET>`. */
export async function GET(req: Request) {
  try {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret || !safeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) throw new HttpError(401, 'Unauthorized');
    return Response.json({ companies: await tickAll() });
  } catch (e) { return errorResponse(e); }
}
