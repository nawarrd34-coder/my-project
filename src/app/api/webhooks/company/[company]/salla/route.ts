import { after } from 'next/server';
import { salla } from '@/hq/integrations/deliveries';

export const maxDuration = 60;

export const POST = async (req: Request, ctx: { params: Promise<{ company: string }> }) => salla(req, (await ctx.params).company, after);
