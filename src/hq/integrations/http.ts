export class ApiError extends Error {
  constructor(public provider: string, public status: number, message: string) { super(message); }
  get auth() { return this.status === 401 || this.status === 403; }
}
export interface ApiResult<T> { data: T; headers: Headers }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** JSON request with bounded retries: 429 waits for Retry-After, 5xx and network failures back off. Writes are never retried blindly. */
export async function apiFetch<T>(provider: string, url: string, init: RequestInit & { retryWrites?: boolean } = {}, attempts = 3): Promise<ApiResult<T>> {
  const safe = !init.method || init.method === 'GET' || init.retryWrites;
  for (let i = 1; ; i++) {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000), cache: 'no-store' });
    } catch (err) {
      if (safe && i < attempts) { await sleep(500 * 2 ** i); continue; }
      throw new ApiError(provider, 0, `${provider} could not be reached (${err instanceof Error ? err.name : 'network error'}).`);
    }
    if (res.status === 429 && i < attempts) {
      const wait = Number(res.headers.get('retry-after'));
      await sleep(Math.min(Number.isFinite(wait) && wait > 0 ? wait * 1000 : 1000 * 2 ** i, 15_000));
      continue;
    }
    if (res.status >= 500 && safe && i < attempts) { await sleep(500 * 2 ** i); continue; }
    const text = await res.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) throw new ApiError(provider, res.status, `${provider} answered ${res.status}: ${describe(body)}`);
    return { data: body as T, headers: res.headers };
  }
}

/** Only the provider's own message fields: never echoes request data back into logs. */
function describe(body: unknown): string {
  const b = body as { error?: { message?: string; code?: unknown } | string; error_description?: string; message?: string } | null;
  const m = b?.error_description ?? (typeof b?.error === 'string' ? b.error : b?.error?.message ?? b?.error?.code) ?? b?.message;
  return m ? String(m).slice(0, 200) : 'no details given';
}
