import { errorResponse, HttpError, withSession } from '@/hq/core/auth';
import { modeOf } from '@/hq/workspace';
import { asCompany, one } from '@/hq/db/client';
import { ApiError } from '@/hq/integrations/http';
import { streamMedia } from '@/hq/integrations/whatsapp';

export const maxDuration = 60;

/** Only plain pictures, sound and film open in the page. Everything else a customer sends is a download, never a page on our domain. */
const INLINE = /^(image\/(jpeg|png|webp|gif)|audio\/[\w.+-]+|video\/(mp4|3gpp|webm))$/;
const CHUNK = 1024 * 1024;

/** A file from a WhatsApp conversation: `?id=<message id>`. */
export async function GET(req: Request) {
  return withSession('whatsapp.read', async (s) => {
    const id = new URL(req.url).searchParams.get('id') ?? '';
    const m = await one<{ media_id: string; mime: string | null; filename: string | null; state: string; size: number | null; error: string | null }>(
      'select media_id, mime, filename, state, size, error from hq.media where workspace = $1 and message_id = $2', [s.workspace, id]);
    if (!m) throw new HttpError(404, 'There is no such file.');
    if (m.state === 'expired') throw new HttpError(410, 'WhatsApp deleted this file before it could be saved.');
    const type = m.mime ?? 'application/octet-stream', inline = INLINE.test(type), name = m.filename ?? `whatsapp-file.${type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin'}`;
    const headers: Record<string, string> = {
      'content-type': inline ? type : 'application/octet-stream', 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, max-age=3600',
    };
    if (m.state !== 'saved') { // still on its way into the database, or too large to keep
      if (modeOf(s.workspace) === 'demo') throw new HttpError(404, 'Demo messages have no files.');
      const r = await streamMedia(s.workspace, m.media_id);
      if (!r.ok || !r.body) throw new HttpError(410, 'WhatsApp no longer has this file.');
      return new Response(r.body, { headers });
    }
    // Safari plays sound and film only from servers that answer ranges.
    const size = m.size!, range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
    let from = 0, to = size - 1;
    if (range && (range[1] || range[2])) { if (range[1]) { from = Number(range[1]); if (range[2]) to = Math.min(to, Number(range[2])); } else from = Math.max(0, size - Number(range[2])); }
    if (from > to) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    let at = from;
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        const n = Math.min(CHUNK, to - at + 1);
        const r = await asCompany(s.companyId, () => one<{ part: Uint8Array }>('select substring(bytes from $3::int for $4::int) as part from hq.media where workspace = $1 and message_id = $2', [s.workspace, id, at + 1, n]));
        if (!r) { c.error(new Error('gone')); return; }
        c.enqueue(new Uint8Array(r.part)); at += n;
        if (at > to) c.close();
      },
    });
    return new Response(body, { status: range ? 206 : 200, headers: { ...headers, 'accept-ranges': 'bytes', 'content-length': String(to - from + 1), ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) } });
  }, (e) => (e instanceof ApiError ? Response.json({ error: 'WhatsApp no longer gives access to this file.' }, { status: 410 }) : errorResponse(e)));
}
