import { withSession } from '@/hq/core/auth';
import { stateView } from '@/hq/core/views';

export const GET = () => withSession(null, async (s) => Response.json(await stateView(s)));
