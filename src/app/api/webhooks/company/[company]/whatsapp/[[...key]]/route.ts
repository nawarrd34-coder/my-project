import { after } from 'next/server';
import { whatsapp, whatsappVerify } from '@/hq/integrations/deliveries';

export const maxDuration = 60;
type Ctx = { params: Promise<{ company: string; key?: string[] }> };

export const GET = async (req: Request, ctx: Ctx) => whatsappVerify(req, (await ctx.params).company);
export const POST = async (req: Request, ctx: Ctx) => { const p = await ctx.params; return whatsapp(req, p.company, p.key?.join('/') ?? null, after); };
