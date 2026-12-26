import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { getSession } from '@/hq/core/auth';
import { asCompany } from '@/hq/db/client';
import { stateView } from '@/hq/core/views';
import { HqApp } from '@/hq/ui/HqApp';

export const dynamic = 'force-dynamic';

/** The whole app lives in this layout, so moving between offices never rebuilds the building. */
export default async function Layout({ children }: { children: React.ReactNode }) {
  const session = await getSession().catch(() => null);
  if (!session) redirect('/hq/login');
  const initial = JSON.parse(JSON.stringify(await asCompany(session.companyId, () => stateView(session))));
  return <Suspense><HqApp initial={initial} />{children}</Suspense>;
}
