import { errorResponse, requireSession } from '@/hq/core/auth';
import { stateView } from '@/hq/core/views';

export async function GET() {
  try { return Response.json(await stateView(await requireSession())); } catch (e) { return errorResponse(e); }
}
