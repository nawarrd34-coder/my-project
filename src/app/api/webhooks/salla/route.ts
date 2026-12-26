import { after } from 'next/server';
import { salla } from '@/hq/integrations/deliveries';
import { FIRST } from '@/hq/workspace';

export const maxDuration = 60;

export const POST = (req: Request) => salla(req, FIRST, after);
