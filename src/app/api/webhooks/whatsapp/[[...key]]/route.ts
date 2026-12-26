import { after } from 'next/server';
import { whatsapp, whatsappVerify } from '@/hq/integrations/deliveries';
import { FIRST } from '@/hq/workspace';

export const maxDuration = 60;

export const GET = (req: Request) => whatsappVerify(req, FIRST);
/** `/api/webhooks/whatsapp` for our own Meta app, `/api/webhooks/whatsapp/<secret>` for a number connected through a partner. */
export const POST = async (req: Request, ctx: { params: Promise<{ key?: string[] }> }) => whatsapp(req, FIRST, (await ctx.params).key?.join('/') ?? null, after);
