import { HttpError, withSession } from '@/hq/core/auth';
import { getLogo } from '@/hq/core/company';

/** The company's own logo. Only its people can load it, and it can only ever be a picture. */
export const GET = () => withSession(null, async (s) => {
  const l = await getLogo(s.companyId);
  if (!l) throw new HttpError(404, 'No logo is set.');
  return new Response(l.bytes as BodyInit, { headers: { 'content-type': l.mime, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, max-age=86400' } });
});
