import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { getSession } from '@/hq/core/auth';
import { asCompany } from '@/hq/db/client';
import { overviewView } from '@/hq/core/overview';
import { stateView } from '@/hq/core/views';
import { HqApp } from '@/hq/ui/HqApp';

export const dynamic = 'force-dynamic';

/** The whole app lives in this layout, so moving between offices never rebuilds the building. */
export default async function Layout({ children }: { children: React.ReactNode }) {
  const session = await getSession().catch(() => null);
  if (!session) redirect('/hq/login');
  // A phone opens on the overview, so it comes with the page instead of after it. The browser corrects a wrong guess.
  const phone = /iPhone|Android.*Mobile/.test((await headers()).get('user-agent') ?? '');
  const initial = JSON.parse(JSON.stringify(await asCompany(session.companyId, async () => ({ state: await stateView(session), overview: phone ? await overviewView(session) : null }))));
  return <Suspense><HqApp initial={initial.state} overview={initial.overview} onPhone={phone} />{children}</Suspense>;
}
