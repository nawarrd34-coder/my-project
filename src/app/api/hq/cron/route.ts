import { tick } from '@/hq/agents/tick';
import { errorResponse, HttpError } from '@/hq/core/auth';
import { safeEqual } from '@/hq/core/crypto';

export const maxDuration = 120;

/** Scheduled reconciliation. Any scheduler can call it with `Authorization: Bearer <CRON_SECRET>`. */
export async function GET(req: Request) {
  try {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret || !safeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) throw new HttpError(401, 'Unauthorized');
    return Response.json({ did: await tick('live') });
  } catch (e) { return errorResponse(e); }
}
