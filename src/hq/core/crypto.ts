import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

let cached: Buffer | null = null;
/** 32-byte key for tokens at rest. Required in production; generated once under .data/ in development. */
function key(): Buffer {
  if (cached) return cached;
  const env = process.env.HQ_ENCRYPTION_KEY?.trim();
  if (env) {
    if (env.length < 32) throw new Error('HQ_ENCRYPTION_KEY must be at least 32 characters.');
    return (cached = createHash('sha256').update(env).digest());
  }
  if (process.env.HQ_TEST_DB === 'memory') return (cached = randomBytes(32));
  if (process.env.NODE_ENV === 'production' && process.env.HQ_EMBEDDED_DB !== '1') throw new Error('HQ_ENCRYPTION_KEY is not set.');
  const file = path.join(process.cwd(), '.data', 'dev.key');
  try {
    cached = Buffer.from(readFileSync(file, 'utf8'), 'hex');
  } catch {
    mkdirSync(path.dirname(file), { recursive: true });
    cached = randomBytes(32);
    writeFileSync(file, cached.toString('hex'), { mode: 0o600 });
  }
  return cached;
}
export function encryptionReady(): boolean {
  try { key(); return true; } catch { return false; }
}

export function seal(value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')}`;
}
export function open<T>(sealed: string): T {
  const raw = Buffer.from(sealed.slice(3), 'base64url');
  const d = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8')) as T;
}

export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export const hmac256 = (secret: string, body: string | Buffer) => createHmac('sha256', secret).update(body).digest('hex');
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function safeEqual(a: string, b: string): boolean {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt, 64)).toString('hex')}`;
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  const got = await scrypt(pw, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(got, Buffer.from(hash, 'hex'));
}
