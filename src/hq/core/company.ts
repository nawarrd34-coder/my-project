import { randomBytes } from 'node:crypto';
import { asSystem, one, q, tx } from '../db/client';
import { HttpError } from './auth';
import { hashPassword } from './crypto';
import { furnish } from './employees';

export const ACCENTS = ['violet', 'teal', 'amber', 'rose', 'blue'] as const;
export type Accent = (typeof ACCENTS)[number];
export interface Company { id: string; name: string; name_ar: string | null; about: string; accent: Accent; logo_at: string | null }

export const getCompany = async (id: string): Promise<Company> => {
  const c = await one<Company>('select id, name, name_ar, about, accent, logo_at from hq.companies where id = $1', [id]);
  if (!c) throw new HttpError(404, 'This company does not exist.');
  return c;
};
/** What every signed-in person sees of their company. Its id stays on the server. */
export const branding = (c: Company) => ({ name: c.name, accent: c.accent, logo: c.logo_at ? `/api/hq/logo?v=${new Date(c.logo_at).getTime()}` : null });

export const activeCompanies = () => asSystem(() => q<{ id: string }>('select id from hq.companies where active order by created_at, id')).then((r) => r.map((x) => x.id));
export const isActive = (id: string) => asSystem(() => one('select 1 from hq.companies where id = $1 and active', [id])).then(Boolean);

/** Only from the server console (npm run hq:company): there is no public sign-up. */
export async function createCompany(i: { name: string; ownerName: string; ownerEmail: string; password: string }): Promise<{ id: string; ownerId: string }> {
  const id = `c${randomBytes(9).toString('hex')}`, hash = await hashPassword(i.password), email = i.ownerEmail.toLowerCase();
  const ownerId = await asSystem(() => tx(async (d) => {
    await d.q('insert into hq.companies (id, name) values ($1,$2)', [id, i.name]);
    const [u] = await d.q<{ id: string }>(`insert into hq.users (company_id, email, name, role, password_hash) values ($1,$2,$3,'owner',$4) on conflict (email) do nothing returning id`, [id, email, i.ownerName, hash]);
    if (!u) throw new HttpError(409, 'Someone already uses this email.');
    return u.id;
  }));
  await furnish(id, ownerId, i.ownerName);
  return { id, ownerId };
}

const MAX_LOGO = 400_000;
/** Goes by the first bytes of the file, not by what it calls itself. Anything that can carry a script is refused. */
function picture(bytes: Buffer): string {
  if (bytes.length > MAX_LOGO) throw new HttpError(400, 'The logo is larger than 400 KB.');
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  throw new HttpError(400, 'The logo has to be a PNG, JPEG or WebP picture.');
}
export async function saveCompany(id: string, i: { name?: string; nameAr?: string; about?: string; accent?: Accent; logo?: string | null }) {
  const bytes = i.logo ? Buffer.from(i.logo, 'base64') : null, mime = bytes && picture(bytes);
  await q(`update hq.companies set name = coalesce($2, name), name_ar = case when $3::text is null then name_ar else nullif($3, '') end, about = coalesce($4, about), accent = coalesce($5, accent),
      logo = case when $6::boolean then $7::bytea else logo end, logo_mime = case when $6::boolean then $8 else logo_mime end, logo_at = case when $6::boolean then case when $8::text is null then null else now() end else logo_at end where id = $1`,
    [id, i.name ?? null, i.nameAr ?? null, i.about ?? null, i.accent ?? null, i.logo !== undefined, bytes, mime]);
}
export async function getLogo(id: string): Promise<{ mime: string; bytes: Uint8Array } | null> {
  const r = await one<{ logo: Uint8Array | null; logo_mime: string }>('select logo, logo_mime from hq.companies where id = $1', [id]);
  return r?.logo ? { mime: r.logo_mime, bytes: new Uint8Array(r.logo) } : null;
}
