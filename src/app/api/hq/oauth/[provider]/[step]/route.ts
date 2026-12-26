import { cookies } from 'next/headers';
import { audit } from '@/hq/core/events';
import { HttpError, withSession } from '@/hq/core/auth';
import { safeEqual, token } from '@/hq/core/crypto';
import * as salla from '@/hq/integrations/salla';
import { credentials, getIntegration, markError } from '@/hq/integrations/store';
import * as tiktok from '@/hq/integrations/tiktok';
import { workspaceOf } from '@/hq/workspace';

const base = (req: Request) => process.env.HQ_PUBLIC_URL?.replace(/\/$/, '') || new URL(req.url).origin;

export async function GET(req: Request, ctx: { params: Promise<{ provider: string; step: string }> }) {
  const { provider, step } = await ctx.params, back = (m: string) => Response.redirect(`${base(req)}/hq/settings?${new URLSearchParams({ notice: m })}`, 302);
  return withSession('settings.manage', async (s) => {
    if (provider !== 'salla' && provider !== 'tiktok') throw new HttpError(404, 'Not found.');
    const ws = workspaceOf(s.companyId, 'live'), jar = await cookies(), name = `hq_oauth_${provider}`;
    const redirect = `${base(req)}/api/hq/oauth/${provider}/callback`, c = credentials(await getIntegration(ws, provider));
    if (step === 'start') {
      const id = provider === 'salla' ? c.clientId : c.clientKey;
      if (!id || !c.clientSecret) return back('Save the app credentials first.');
      const state = token(24);
      jar.set(name, state, { httpOnly: true, sameSite: 'lax', path: '/api/hq/oauth', maxAge: 600, secure: base(req).startsWith('https') });
      return Response.redirect((provider === 'salla' ? salla : tiktok).authorizeUrl(id, redirect, state), 302);
    }
    if (step !== 'callback') throw new HttpError(404, 'Not found.');
    const p = new URL(req.url).searchParams, want = jar.get(name)?.value;
    jar.delete({ name, path: '/api/hq/oauth' });
    if (!want || !safeEqual(p.get('state') ?? '', want)) return back('The sign-in link expired. Try again.');
    if (p.get('error') || !p.get('code')) return back(`Access was not granted: ${(p.get('error_description') ?? p.get('error') ?? 'no code returned').slice(0, 200)}`);
    try {
      await (provider === 'salla' ? salla : tiktok).exchangeCode(ws, p.get('code')!, redirect);
      await audit(ws, s.name, 'integration.connect', provider);
      return back(`${provider === 'salla' ? 'Salla' : 'TikTok'} is connected. The first synchronisation starts within a minute.`);
    } catch (e) { const m = e instanceof Error ? e.message : 'The connection failed.'; await markError(ws, provider, m); return back(m); }
  });
}
