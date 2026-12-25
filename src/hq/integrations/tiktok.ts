import { lease, q, release } from '../db/client';
import { publish } from '../core/events';
import { dayKey } from '../core/time';
import type { Workspace } from '../types';
import { ApiError, apiFetch } from './http';
import { claim, credentials, getIntegration, markConnected, markError, markSynced, readTokens, saveTokens } from './store';

/* TikTok Login Kit + Display API v2. Access tokens last 24h, refresh tokens 365 days and may rotate. */
const API = () => process.env.TIKTOK_API_BASE ?? 'https://open.tiktokapis.com';
const AUTH = () => process.env.TIKTOK_AUTH_BASE ?? 'https://www.tiktok.com';

export const TIKTOK_SCOPES: { scope: string; gives: string }[] = [
  { scope: 'user.info.basic', gives: 'Account name and picture' },
  { scope: 'user.info.stats', gives: 'Followers, total likes and video count' },
  { scope: 'video.list', gives: 'Views, likes, comments and shares per public video' },
];
export const missingScopes = (granted: string) => TIKTOK_SCOPES.filter((s) => !granted.split(/[ ,]+/).includes(s.scope));

export const authorizeUrl = (clientKey: string, redirect: string, state: string) =>
  `${AUTH()}/v2/auth/authorize/?${new URLSearchParams({ client_key: clientKey, response_type: 'code', scope: TIKTOK_SCOPES.map((s) => s.scope).join(','), redirect_uri: redirect, state })}`;

interface TokenResponse { open_id?: string; access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }
async function tokenRequest(ws: Workspace, body: Record<string, string>, fresh = false) {
  const c = credentials(await getIntegration(ws, 'tiktok'));
  const { data } = await apiFetch<TokenResponse>('TikTok', `${API()}/v2/oauth/token/`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_key: c.clientKey, client_secret: c.clientSecret, ...body }),
  });
  if (!data.access_token) throw new ApiError('TikTok', 401, `TikTok refused the sign-in: ${data.error_description ?? data.error ?? 'no details given'}`);
  await saveTokens(ws, 'tiktok', { access: data.access_token, refresh: data.refresh_token ?? body.refresh_token, expiresAt: Date.now() + (data.expires_in ?? 86400) * 1000 }, data.scope, fresh ? (data.open_id ? { openId: data.open_id } : {}) : undefined);
  return data.access_token;
}
export async function exchangeCode(ws: Workspace, code: string, redirect: string) {
  await tokenRequest(ws, { grant_type: 'authorization_code', code, redirect_uri: redirect }, true);
  await markConnected(ws, 'tiktok');
}

async function accessToken(ws: Workspace): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const t = readTokens(await getIntegration(ws, 'tiktok'));
    if (!t) throw new ApiError('TikTok', 401, 'The TikTok account is not connected.');
    if ((t.expiresAt ?? 0) - Date.now() > 20 * 60_000) return t.access;
    if (!t.refresh) throw new ApiError('TikTok', 401, 'TikTok access expired. Reconnect the account.');
    if (await lease('tiktok-refresh:' + ws, 30)) {
      try { return await tokenRequest(ws, { grant_type: 'refresh_token', refresh_token: t.refresh }); } finally { await release('tiktok-refresh:' + ws); }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new ApiError('TikTok', 0, 'Timed out waiting for a TikTok token refresh.');
}

interface Envelope<T> { data?: T; error?: { code?: string; message?: string } }
async function call<T>(ws: Workspace, path: string, init: RequestInit = {}): Promise<T> {
  const { data } = await apiFetch<Envelope<T>>('TikTok', `${API()}${path}`, {
    ...init, retryWrites: true, // video/list is a POST but only reads
    headers: { authorization: `Bearer ${await accessToken(ws)}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
  if (data.error?.code && data.error.code !== 'ok') throw new ApiError('TikTok', 400, `TikTok: ${data.error.message || data.error.code}`);
  return data.data as T;
}

export interface VideoInput { id: string; title: string | null; url: string | null; cover: string | null; createdAt: Date; views: number; likes: number; comments: number; shares: number }
export const upsertVideo = (ws: Workspace, v: VideoInput) => q(
  `insert into hq.social_videos (workspace, id, title, url, cover, created_at, views, likes, comments, shares) values ($1,$2,$3,$4,$5,$6::timestamptz,$7::bigint,$8::bigint,$9::bigint,$10::bigint)
   on conflict (workspace, id) do update set title = excluded.title, url = excluded.url, cover = excluded.cover, views = excluded.views, likes = excluded.likes, comments = excluded.comments, shares = excluded.shares, synced_at = now()`,
  [ws, v.id, v.title, v.url, v.cover, v.createdAt.toISOString(), v.views, v.likes, v.comments, v.shares]);
export const upsertSnapshot = (ws: Workspace, day: string, s: { followers: number | null; likes: number | null; videos: number | null; views: number | null }) => q(
  `insert into hq.social_snapshots as s (workspace, day, followers, likes, videos, views) values ($1,$2::date,$3::bigint,$4::bigint,$5::int,$6::bigint)
   on conflict (workspace, day) do update set followers = coalesce(excluded.followers, s.followers), likes = coalesce(excluded.likes, s.likes), videos = coalesce(excluded.videos, s.videos), views = coalesce(excluded.views, s.views)`,
  [ws, day, s.followers, s.likes, s.videos, s.views]);

export async function syncTiktok(ws: Workspace): Promise<{ videos: number }> {
  try {
    const row = await getIntegration(ws, 'tiktok');
    const has = (s: string) => row.scopes.split(/[ ,]+/).includes(s);
    /** Whose access this is. TikTok says so at every sign-in; without it nothing is read, because it could be anyone's. */
    let openId = row.account.openId;
    const same = async () => { if ((await getIntegration(ws, 'tiktok')).account.openId !== openId) throw new ApiError('TikTok', 409, 'The connected TikTok account was changed. Reading starts again with the new one.'); };
    let followers: number | null = null, likes: number | null = null, count: number | null = null, views: number | null = null, n = 0;
    if (has('user.info.basic') || has('user.info.stats')) {
      const fields = [...(has('user.info.basic') ? ['open_id', 'display_name', 'avatar_url'] : []), ...(has('user.info.stats') ? ['follower_count', 'likes_count', 'video_count'] : [])];
      const { user } = await call<{ user: Record<string, unknown> }>(ws, `/v2/user/info/?fields=${fields.join(',')}`);
      if (openId) await same();
      if (user.open_id) openId = String(user.open_id);
      if (openId) await claim(ws, 'tiktok', { id: openId, name: String(user.display_name ?? '') });
      if (has('user.info.stats')) { followers = Number(user.follower_count); likes = Number(user.likes_count); count = Number(user.video_count); }
      if (openId) await markConnected(ws, 'tiktok', { openId, name: String(user.display_name ?? '') });
    }
    if (!openId) throw new ApiError('TikTok', 401, 'TikTok did not say which account this is. Connect the account again.');
    await claim(ws, 'tiktok', { id: openId, name: '' });
    if (has('video.list')) {
      let cursor: number | undefined, more = true; views = 0;
      for (let p = 0; p < 15 && more; p++) {
        const r = await call<{ videos?: Record<string, unknown>[]; cursor?: number; has_more?: boolean }>(ws,
          '/v2/video/list/?fields=id,title,video_description,cover_image_url,share_url,create_time,view_count,like_count,comment_count,share_count',
          { method: 'POST', body: JSON.stringify({ max_count: 20, ...(cursor ? { cursor } : {}) }) });
        await same();
        for (const v of r.videos ?? []) {
          const x = { id: String(v.id), title: String(v.title || v.video_description || '') || null, url: v.share_url ? String(v.share_url) : null, cover: v.cover_image_url ? String(v.cover_image_url) : null,
            createdAt: new Date(Number(v.create_time) * 1000), views: Number(v.view_count) || 0, likes: Number(v.like_count) || 0, comments: Number(v.comment_count) || 0, shares: Number(v.share_count) || 0 };
          await upsertVideo(ws, x); views += x.views; n++;
        }
        cursor = r.cursor; more = !!r.has_more;
      }
    }
    await upsertSnapshot(ws, dayKey(new Date()), { followers, likes, videos: count, views });
    await markSynced(ws, 'tiktok');
    await publish(ws, 'social');
    return { videos: n };
  } catch (e) { await markError(ws, 'tiktok', e instanceof Error ? e.message : 'Sync failed'); throw e; }
}
