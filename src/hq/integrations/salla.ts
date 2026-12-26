import { lease, one, q, release } from '../db/client';
import { audit, publish } from '../core/events';
import { getSettings } from '../core/settings';
import { STAGES, type OrderStage, type Workspace } from '../types';
import { modeOf } from '../workspace';
import { ApiError, apiFetch } from './http';
import { assertClaimed, claim, credentials, disconnect, holder, getIntegration, markConnected, markError, markSynced, readTokens, saveCursor, saveTokens } from './store';

/*
 * Salla Merchant API. Docs: https://docs.salla.dev/421118m0 (authorization), /421119m0 (webhooks),
 * /5394146e0 (orders), /421125m0 (rate limits).
 * - access tokens last 14 days, refresh tokens one month, and a refresh token works ONCE: refreshing is serialised.
 */
const ACCOUNTS = () => process.env.SALLA_ACCOUNTS_BASE ?? 'https://accounts.salla.sa';
const API = () => process.env.SALLA_API_BASE ?? 'https://api.salla.dev/admin/v2';
export const SALLA_SCOPES = 'offline_access orders.read_write products.read';

/**
 * Salla's fixed statuses. In Salla's words `completed` is "successfully paid for and delivered to the customer", which is where a digital
 * order ends. The three shipping statuses come after it and should not occur here; if one does, the order is still finished.
 */
export const SALLA_STATUSES: Record<string, { stage: OrderStage; name: string }> = {
  payment_pending: { stage: 'awaiting_payment', name: 'Awaiting payment' },
  waiting_for_payment_confirmation: { stage: 'awaiting_payment', name: 'Payment to confirm' },
  payment_failed: { stage: 'awaiting_payment', name: 'Payment failed' },
  request_quote: { stage: 'awaiting_payment', name: 'Quote requested' },
  under_review: { stage: 'new', name: 'Under review' },
  in_progress: { stage: 'in_progress', name: 'In progress' },
  completed: { stage: 'completed', name: 'Completed' },
  shipped: { stage: 'completed', name: 'Shipped' },
  delivering: { stage: 'completed', name: 'Out for delivery' },
  delivered: { stage: 'completed', name: 'Delivered' },
  canceled: { stage: 'cancelled', name: 'Cancelled' },
  restoring: { stage: 'refunded', name: 'Refund in progress' },
  restored: { stage: 'refunded', name: 'Refunded' },
};
/** What a person may ask to change an order to. */
export const REQUESTABLE = ['under_review', 'in_progress', 'completed', 'canceled', 'restoring'] as const;
export function stageFor(slug: string, overrides: Record<string, string> = {}): OrderStage {
  const o = overrides[slug] as OrderStage | undefined;
  return o && STAGES.includes(o) ? o : SALLA_STATUSES[slug]?.stage ?? 'in_progress';
}

/* ---------- parsing (tolerant: list, detail and webhook payloads differ slightly) ---------- */
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
const money = (v: unknown): { amount: number; currency: string } => {
  const o = obj(v);
  const n = Number(typeof v === 'object' ? o.amount : v);
  return { amount: Number.isFinite(n) ? n : 0, currency: str(o.currency) ?? 'SAR' };
};
export function sallaDate(v: unknown): Date | null {
  const raw = str(obj(v).date ?? v);
  if (!raw) return null;
  // "2026-12-24 13:18:29.000000" with a separate timezone; Salla stores report Asia/Riyadh.
  const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(\.\d+)?$/.exec(raw);
  const tz = str(obj(v).timezone);
  const d = new Date(m ? `${m[1]}T${m[2]}${tz === 'UTC' ? 'Z' : '+03:00'}` : raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface OrderInput {
  id: string; reference: string; slug: string; statusName: string; total: number; currency: string; createdAt: Date;
  customerName: string | null; customerPhone: string | null; city: string | null;
  items: { id: string | null; name: string; quantity: number; total: number | null }[];
  paymentMethod: string | null; refunded?: number;
  /** Undefined: this answer does not carry it, which is not the same as empty. */
  notes?: string | null; paid?: number; adminUrl?: string | null;
}

export function parseOrder(raw: unknown): OrderInput | null {
  const o = obj(raw);
  const status = obj(o.status), amounts = obj(o.amounts), c = obj(o.customer);
  const id = str(o.id), created = sallaDate(o.date ?? o.created_at), slug = str(status.slug);
  if (!id || !created || !slug) return null;
  const total = money(o.total ?? amounts.total);
  const pay = obj(o.payment_actions), refund = obj(pay.refund_action), paid = obj(pay.remaining_action).paid_amount ?? refund.paid_amount;
  return {
    id, reference: str(o.reference_id) ?? id, slug, // A store can rename a status or add its own under it: show the name its team knows.
    statusName: str(obj(status.customized).name) ?? str(status.name) ?? SALLA_STATUSES[slug]?.name ?? slug,
    total: total.amount, currency: total.currency, createdAt: created,
    customerName: str([c.first_name, c.last_name].filter(Boolean).join(' ')) ?? str(c.full_name) ?? str(c.name),
    customerPhone: c.mobile ? `${str(c.mobile_code) ?? ''}${c.mobile}`.replace(/\D/g, '') : null,
    city: str(c.city),
    items: (Array.isArray(o.items) ? o.items : []).map((i) => {
      const x = obj(i), a = obj(x.amounts);
      return { id: str(x.product_id ?? obj(x.product).id), name: str(x.name) ?? 'Item', quantity: Number(x.quantity) || 1, total: a.total ? money(a.total).amount : null };
    }),
    paymentMethod: str(o.payment_method), refunded: money(refund.refund_amount).amount,
    notes: 'notes' in o ? str(o.notes) : undefined, paid: paid === undefined || paid === null ? undefined : money(paid).amount, adminUrl: safeUrl(obj(o.urls).admin),
  };
}

/** Shown as a link, so only a real web address is kept. */
const safeUrl = (v: unknown) => { const u = str(v); return u && /^https:\/\//.test(u) ? u : null; };

export interface ProductInput {
  id: string; name: string; sku: string | null; price: number; currency: string; quantity: number | null; unlimited: boolean;
  status: string | null; sold: number | null; image: string | null; url: string | null;
}
export function parseProduct(raw: unknown): ProductInput | null {
  const p = obj(raw), price = money(p.price);
  const id = str(p.id), name = str(p.name);
  if (!id || !name) return null;
  const qty = p.quantity === null || p.quantity === undefined ? null : Number(p.quantity);
  return {
    id, name, sku: str(p.sku), price: price.amount, currency: price.currency, quantity: Number.isFinite(qty as number) ? qty : null,
    unlimited: p.unlimited_quantity === true, status: str(p.status), sold: Number.isFinite(Number(p.sold_quantity ?? NaN)) ? Number(p.sold_quantity) : null,
    image: str(p.thumbnail) ?? str(obj(p.main_image).url ?? p.main_image), url: str(p.url) ?? str(obj(p.urls).customer),
  };
}

/* ---------- storage ---------- */
export async function upsertOrder(ws: Workspace, o: OrderInput, overrides?: Record<string, string>, statusAt?: Date, eventAt = new Date()) {
  const map = overrides ?? (await getSettings(ws)).stageOverrides;
  const since = statusAt ?? (o.slug === 'under_review' || SALLA_STATUSES[o.slug]?.stage === 'awaiting_payment' ? o.createdAt : new Date());
  await q(
    `insert into hq.orders as t (workspace, id, reference, status_slug, status_name, stage, total, currency, customer_name, customer_phone, city, items, payment_method, created_at, status_since, event_at, refunded, notes, paid, admin_url, started_at, completed_at)
     values ($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9,$10,$11,$12::text::jsonb,$13,$14::timestamptz,$15::timestamptz,$16::timestamptz,$17::numeric,$18,$20::numeric,$21,
       -- An order first seen in this status may have reached it long ago: only a dated event says when.
       case when $22::boolean and $6 = 'in_progress' then $15::timestamptz end, case when $22::boolean and $6 = 'completed' then $15::timestamptz end)
     on conflict (workspace, id) do update set status_slug = excluded.status_slug, status_name = excluded.status_name, stage = excluded.stage,
       total = excluded.total, currency = excluded.currency,
       customer_name = coalesce(excluded.customer_name, t.customer_name), customer_phone = coalesce(excluded.customer_phone, t.customer_phone), city = coalesce(excluded.city, t.city),
       -- The order list names the items but leaves out their product and price, so it never replaces a fuller copy.
       items = case when jsonb_array_length(excluded.items) = 0 or (excluded.items->0->>'id' is null and t.items->0->>'id' is not null) then t.items else excluded.items end,
       payment_method = coalesce(excluded.payment_method, t.payment_method), notes = case when $19::boolean then excluded.notes else t.notes end, paid = coalesce(excluded.paid, t.paid), admin_url = coalesce(excluded.admin_url, t.admin_url),
       money_changed_at = case when excluded.refunded > t.refunded or (excluded.stage in ('cancelled','refunded') and t.stage <> excluded.stage) then now() else t.money_changed_at end,
       started_at = case when excluded.stage = 'in_progress' and t.stage <> 'in_progress' then coalesce(t.started_at, excluded.status_since) else t.started_at end,
       completed_at = case when excluded.stage in ('awaiting_payment', 'new', 'in_progress') then null when excluded.stage = 'completed' and t.stage <> 'completed' then coalesce(t.completed_at, excluded.status_since) else t.completed_at end,
       status_since = case when t.status_slug <> excluded.status_slug then excluded.status_since else t.status_since end, event_at = excluded.event_at, refunded = greatest(excluded.refunded, t.refunded), synced_at = now()
     where t.event_at is null or excluded.event_at >= t.event_at`,
    [ws, o.id, o.reference, o.slug, o.statusName, stageFor(o.slug, map), o.total, o.currency, o.customerName, o.customerPhone, o.city, JSON.stringify(o.items),
      o.paymentMethod, o.createdAt.toISOString(), since.toISOString(), eventAt.toISOString(), o.refunded ?? 0, o.notes ?? null, o.notes !== undefined, o.paid ?? null, o.adminUrl ?? null, !!statusAt]);
}
export async function upsertProduct(ws: Workspace, p: ProductInput) {
  await q(
    `insert into hq.products as t (workspace, id, name, sku, price, currency, quantity, unlimited, status, sold, image, url)
     values ($1,$2,$3,$4,$5::numeric,$6,$7::int,$8::boolean,$9,$10::int,$11,$12)
     on conflict (workspace, id) do update set name = excluded.name, sku = excluded.sku, price = excluded.price, currency = excluded.currency, quantity = excluded.quantity,
       unlimited = excluded.unlimited, status = excluded.status, sold = coalesce(excluded.sold, t.sold), image = excluded.image, url = excluded.url, synced_at = now()`,
    [ws, p.id, p.name, p.sku, p.price, p.currency, p.quantity, p.unlimited, p.status, p.sold, p.image, p.url]);
}

/* ---------- OAuth ---------- */
export const authorizeUrl = (clientId: string, redirect: string, state: string) =>
  `${ACCOUNTS()}/oauth2/auth?${new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirect, scope: SALLA_SCOPES, state })}`;

interface TokenResponse { access_token: string; refresh_token?: string; expires_in?: number; expires?: number; scope?: string }
const tokenRequest = (body: Record<string, string>) =>
  apiFetch<TokenResponse>('Salla', `${ACCOUNTS()}/oauth2/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(body),
  }).then((r) => r.data);

/** Salla documents `expires`, in seconds from now for a token request and as a date for the app event. OAuth's own name is `expires_in`. */
export function expiry(v: unknown): number {
  const n = Number(v);
  return n > 1e9 ? n * 1000 : Date.now() + (n > 0 ? n : 14 * 86_400) * 1000;
}
const keep = (ws: Workspace, t: TokenResponse, account?: Record<string, string>) =>
  saveTokens(ws, 'salla', { access: t.access_token, refresh: t.refresh_token, expiresAt: expiry(t.expires_in ?? t.expires) }, t.scope, account);

export async function exchangeCode(ws: Workspace, code: string, redirect: string) {
  const c = credentials(await getIntegration(ws, 'salla'));
  await keep(ws, await tokenRequest({ grant_type: 'authorization_code', client_id: c.clientId, client_secret: c.clientSecret, code, redirect_uri: redirect, scope: SALLA_SCOPES }), {});
  await testSalla(ws);
}

async function accessToken(ws: Workspace, force = false): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const row = await getIntegration(ws, 'salla');
    const t = readTokens(row);
    if (!t) throw new ApiError('Salla', 401, 'The Salla store is not connected.');
    // Refresh three days early: the refresh token itself only lives a month.
    if (!force && (!t.expiresAt || t.expiresAt - Date.now() > 3 * 86_400_000)) return t.access;
    if (!t.refresh) { if (!force && (t.expiresAt ?? 0) > Date.now()) return t.access; throw new ApiError('Salla', 401, 'Salla access expired. Reconnect the store.'); }
    if (await lease('salla-refresh:' + ws, 30)) {
      try {
        const now = readTokens(await getIntegration(ws, 'salla'))!;
        if (now.access !== t.access) return now.access; // refreshed by another instance while we waited
        const c = credentials(row);
        const n = await tokenRequest({ grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: t.refresh });
        await keep(ws, { ...n, refresh_token: n.refresh_token ?? t.refresh });
        return n.access_token;
      } finally { await release('salla-refresh:' + ws); }
    }
    await new Promise((r) => setTimeout(r, 500));
    force = false;
  }
  throw new ApiError('Salla', 0, 'Timed out waiting for a Salla token refresh.');
}

async function call<T>(ws: Workspace, path: string, init: RequestInit = {}): Promise<T> {
  const run = async (tok: string) =>
    apiFetch<T>('Salla', path.startsWith('/') ? `${API()}${path}` : path, { ...init, headers: { authorization: `Bearer ${tok}`, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) } });
  let r;
  try { r = await run(await accessToken(ws)); }
  catch (e) { if (e instanceof ApiError && e.status === 401 && readTokens(await getIntegration(ws, 'salla'))?.refresh) r = await run(await accessToken(ws, true)); else throw e; }
  // Past the quota Salla allows one request a second: slow down before being told to.
  const left = r.headers.get('x-ratelimit-remaining');
  if (left !== null && Number(left) <= 1) await new Promise((x) => setTimeout(x, 1100));
  return r.data;
}

export async function testSalla(ws: Workspace) {
  let named = true;
  const r = await call<{ data?: Json }>(ws, '/store/info').catch(async (e) => {
    // Store details may not be covered by the granted scopes. The sign-in service names the store for every token.
    if (!(e instanceof ApiError && e.status === 403)) throw e;
    named = false;
    const u = await call<{ data?: Json }>(ws, `${ACCOUNTS()}/oauth2/user/info`);
    return { data: obj(obj(u.data).merchant) };
  });
  const d = obj(r.data);
  if (!d.id) throw new ApiError('Salla', 0, 'Salla did not say which store this is.');
  await claim(ws, 'salla', { id: String(d.id), name: str(d.name) ?? '' });
  if (!named) await call(ws, '/orders?page=1&per_page=1'); // that answer says nothing about what we may read
  const prev = (await getIntegration(ws, 'salla')).account;
  await markConnected(ws, 'salla', { ...prev, merchant: String(d.id), ...(d.name ? { name: String(d.name) } : {}), ...(d.domain ? { domain: String(d.domain) } : {}) });
}

/** The store our access belongs to. Throws while it is unknown, or while its records may not be stored yet. */
async function ready(ws: Workspace): Promise<string> {
  if (!(await getIntegration(ws, 'salla')).account.merchant) await testSalla(ws);
  await assertClaimed(ws, 'salla');
  return (await getIntegration(ws, 'salla')).account.merchant;
}
/** Checked after every answer and before using it: the owner may connect another store while a request is on its way. */
async function same(ws: Workspace, merchant: string) {
  if ((await getIntegration(ws, 'salla')).account.merchant !== merchant) throw new ApiError('Salla', 409, 'The connected Salla store was changed. Reading starts again with the new one.');
}

/* ---------- synchronisation ---------- */
interface Page { data?: unknown[]; pagination?: { currentPage?: number; totalPages?: number } }

interface Cursor { from?: string; upTo?: string; backfillDone?: boolean; days?: number; productsAt?: number }
const ymd = (t: number) => new Date(t + 3 * 3600_000).toISOString().slice(0, 10); // the store's own (Riyadh) calendar
const DAY = 86_400_000;

/**
 * Every run reads the last 3 days and re-checks older orders that are still open, which repairs anything a
 * missed webhook left behind. The first runs also walk back through the store's history, newest first.
 *
 * Salla's pages only work in order, from page 1, within 15 minutes: a later page asked for on its own comes back
 * empty. So history is read in date windows that are finished in one go, or started again.
 */
export async function syncSalla(ws: Workspace, budgetMs = 40_000): Promise<{ orders: number; products: number; complete: boolean }> {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  const set = await getSettings(ws);
  const orders = new Set<string>(); let products = 0, merchant = '';
  /** False when time ran out before the last page. */
  const window = async (from: string, to: string, finish: boolean) => {
    for (let page = 1; ; page++) {
      const asked = new Date(), r = await call<Page>(ws, `/orders?page=${page}&per_page=30&from_date=${from}&to_date=${to}`);
      await same(ws, merchant);
      for (const raw of r.data ?? []) { const o = parseOrder(raw); if (o) { await upsertOrder(ws, o, set.stageOverrides, undefined, asked); orders.add(o.id); } }
      if (!r.data?.length || page >= (r.pagination?.totalPages ?? page)) return true;
      if (!finish && left() < 8000) return false;
    }
  };
  try {
    merchant = await ready(ws);
    const cur = (await getIntegration(ws, 'salla')).cursor as Cursor;
    const tomorrow = ymd(Date.now() + DAY), recent = ymd(Date.now() - 3 * DAY), first = ymd(Date.now() - set.historyDays * DAY);
    await window(recent, tomorrow, true);
    if (!cur.from || cur.from > first) { cur.from = first; cur.upTo ??= recent; cur.backfillDone = false; } // first run, or more history was asked for
    while (!cur.backfillDone && left() > 8000) {
      const hi = Date.parse(cur.upTo!), lo = Math.max(hi - (cur.days ?? 7) * DAY, Date.parse(cur.from));
      const day = new Date(lo).toISOString().slice(0, 10);
      if (!(await window(day, cur.upTo!, (cur.days ?? 7) === 1))) { cur.days = Math.max(1, Math.floor((cur.days ?? 7) / 2)); await saveCursor(ws, 'salla', { ...cur }); break; }
      cur.upTo = day; cur.backfillDone = day <= cur.from; // the next window repeats this day, in case Salla leaves the last one out
      await saveCursor(ws, 'salla', { ...cur });
    }
    const open = await q<{ id: string }>(
      `select id from hq.orders where workspace = $1 and stage in ('awaiting_payment','new','in_progress') and created_at < now() - interval '3 days' and synced_at < now() - interval '30 minutes' order by synced_at limit 25`, [ws]);
    for (const { id } of open) { if (left() < 6000) break; await refreshOrder(ws, id); orders.add(id); }
    // Notes and dates are not in the list. They are read once for each order and status, newest first.
    const bare = await q<{ id: string }>(`select id from hq.orders where workspace = $1 and stage in ('new','in_progress','completed') and detail_slug is distinct from status_slug and created_at > now() - interval '60 days' order by stage = 'completed', created_at desc limit 25`, [ws]);
    for (const { id } of bare) { if (left() < 10_000) break; await refreshOrder(ws, id); await readHistory(ws, id); }
    if (Date.now() - (cur.productsAt ?? 0) > 30 * 60_000 && left() > 6000) {
      const seen: string[] = [];
      for (let p = 1; ; p++) {
        const r = await call<Page>(ws, `/products?page=${p}&per_page=50`);
        await same(ws, merchant);
        for (const raw of r.data ?? []) { const x = parseProduct(raw); if (x) { await upsertProduct(ws, x); seen.push(x.id); products++; } }
        if (!r.data?.length || p >= (r.pagination?.totalPages ?? p)) {
          // The whole list was read, so anything else was deleted in the store.
          await q(`delete from hq.products where workspace = $1 and synced_at < $3::timestamptz and not (id = any(string_to_array($2, ',')))`, [ws, seen.join(','), new Date(started).toISOString()]);
          cur.productsAt = Date.now(); await saveCursor(ws, 'salla', { ...cur }); break;
        }
        if (left() < -40_000) break; // a very large catalogue: keep what was read and start over next time
      }
    }
    await markSynced(ws, 'salla');
    await publish(ws, 'orders', 'products');
    return { orders: orders.size, products, complete: !!cur.backfillDone };
  } catch (e) {
    await markError(ws, 'salla', e instanceof Error ? e.message : 'Sync failed');
    throw e;
  }
}

export async function refreshOrder(ws: Workspace, id: string) {
  const merchant = await ready(ws), asked = new Date();
  try {
    const r = await call<{ data?: unknown }>(ws, `/orders/${encodeURIComponent(id)}`);
    await same(ws, merchant);
    const o = parseOrder(r.data);
    if (o) await upsertOrder(ws, o, undefined, undefined, asked);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    await same(ws, merchant);
    await q('delete from hq.orders where workspace = $1 and id = $2', [ws, id]); // deleted in the store
  }
}
const plain = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/\s+/g, ' ').trim().toLowerCase();
const NAMED: Record<string, string> = { 'قيد التنفيذ': 'in_progress', 'in progress': 'in_progress', 'تم التنفيذ': 'completed', 'completed': 'completed' };
/** When the work on an order began and ended, from the store's own history of it. That history names statuses in words, not by their fixed key. */
async function readHistory(ws: Workspace, id: string) {
  const o = await one<{ status_slug: string; stage: string }>('select status_slug, stage from hq.orders where workspace = $1 and id = $2', [ws, id]);
  if (!o) return;
  if (o.stage !== 'new') {
    const merchant = await ready(ws), rows: { status: string; at: number }[] = [];
    try {
      for (let page = 1; page <= 5; page++) {
        const r = await call<Page>(ws, `/orders/${encodeURIComponent(id)}/histories?page=${page}`);
        await same(ws, merchant);
        for (const raw of r.data ?? []) { const h = obj(raw), at = sallaDate(h.created_at), status = str(h.status); if (at && status) rows.push({ status: plain(status), at: at.getTime() }); }
        if (!r.data?.length || page >= (r.pagination?.totalPages ?? page)) break;
      }
    } catch (e) { if (!(e instanceof ApiError && [403, 404].includes(e.status))) throw e; } // the store does not let us read it: the dates stay as they are
    const seen = await q<{ slug: string; name: string }>('select distinct status_slug as slug, status_name as name from hq.orders where workspace = $1', [ws]);
    const names = new Map([...Object.entries(NAMED), ...seen.map((s) => [plain(s.name), s.slug] as const)].map(([n, s]) => [plain(n), s]));
    const steps = rows.sort((a, b) => a.at - b.at).map((r) => ({ stage: names.has(r.status) ? stageFor(names.get(r.status)!) : null, at: r.at })).filter((r) => r.stage);
    const begun = steps.find((s) => s.stage === 'in_progress')?.at, last = steps.findLastIndex((s) => s.stage !== o.stage), now = steps[last + 1]?.at; // the first entry of the status it is in now
    const iso = (t?: number) => (t ? new Date(t).toISOString() : null);
    await q(`update hq.orders set started_at = coalesce($3::timestamptz, started_at), completed_at = case when stage = 'completed' then coalesce($4::timestamptz, completed_at) end, status_since = coalesce($4::timestamptz, status_since)
      where workspace = $1 and id = $2 and status_slug = $5`, [ws, id, iso(begun), iso(now), o.status_slug]);
  }
  await q('update hq.orders set detail_slug = $3 where workspace = $1 and id = $2 and status_slug = $3', [ws, id, o.status_slug]);
}
async function refreshProduct(ws: Workspace, id: string) {
  const merchant = await ready(ws);
  try {
    const p = parseProduct((await call<{ data?: unknown }>(ws, `/products/${encodeURIComponent(id)}`)).data);
    await same(ws, merchant);
    if (p) await upsertProduct(ws, p);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    await same(ws, merchant);
    await q('delete from hq.products where workspace = $1 and id = $2', [ws, id]);
  }
}

/** The only write to the store. Reached exclusively through an approved task. */
export async function updateOrderStatus(ws: Workspace, id: string, slug: string): Promise<string> {
  if (modeOf(ws) === 'demo') {
    const s = SALLA_STATUSES[slug], stage = stageFor(slug);
    await q(`update hq.orders set status_slug = $3, status_name = $4, stage = $5, status_since = now(), started_at = case when $5 = 'in_progress' then coalesce(started_at, now()) else started_at end, completed_at = case when $5 = 'completed' then now() end where workspace = $1 and id = $2`, [ws, id, slug, s?.name ?? slug, stage]);
    await publish(ws, 'orders');
    return 'Demo order updated. Nothing was sent to Salla.';
  }
  await ready(ws);
  await call(ws, `/orders/${encodeURIComponent(id)}/status`, { method: 'POST', body: JSON.stringify({ slug }) });
  await refreshOrder(ws, id);
  await publish(ws, 'orders');
  // An accepted request is not yet a changed order: only what the store shows afterwards counts.
  const now = await one<{ status_slug: string; status_name: string }>('select status_slug, status_name from hq.orders where workspace = $1 and id = $2', [ws, id]);
  if (now?.status_slug !== slug) throw new ApiError('Salla', 409, `Salla took the request but still shows the order as "${now?.status_name ?? 'deleted'}". Look at it in Salla before trying again.`);
  return `Salla shows the order as "${now.status_name}".`;
}

/* ---------- webhooks ---------- */
export async function handleSallaEvent(ws: Workspace, p: Json): Promise<void> {
  const event = str(p.event) ?? '', data = obj(p.data), merchant = str(p.merchant);
  let row = await getIntegration(ws, 'salla');
  if (event === 'app.store.authorize' && row.tokens_enc && !row.account.merchant) {
    // We hold access but could not yet ask whose it is. Find out before anyone may replace it; if Salla does not answer, this event is tried again later.
    await testSalla(ws).catch((e) => { if (!(e instanceof ApiError && [400, 401, 409].includes(e.status))) throw e; }); // 400 and 401: that access is dead. 409: identified, and waiting for the owner.
    row = await getIntegration(ws, 'salla');
  }
  const known = row.account.merchant;
  const mine = known ?? (modeOf(ws) === 'live' ? (await holder(ws, 'salla'))?.waiting?.id : undefined);
  if (mine && merchant && mine !== merchant) { // another store that installed the same app
    if (event === 'app.store.authorize') await audit(ws, 'Salla', 'integration.other_store', merchant);
    return;
  }
  if (event === 'app.store.authorize') {
    // "Easy mode": Salla delivers the tokens here instead of through the browser redirect.
    const access = str(data.access_token);
    if (!access) throw new Error('app.store.authorize arrived without a token');
    await saveTokens(ws, 'salla', { access, refresh: str(data.refresh_token) ?? undefined, expiresAt: expiry(data.expires) }, str(data.scope) ?? undefined, {});
    // The access is saved and works once: an error here must not make this event run again later with outdated access.
    await testSalla(ws).catch((e) => markError(ws, 'salla', e instanceof Error ? e.message : 'The connection failed.'));
    return;
  }
  if (event === 'app.uninstalled') { if (mine) await disconnect(ws, 'salla'); return; }
  if (modeOf(ws) === 'live' && !(known && row.tokens_enc)) return; // not connected: the first synchronisation reads everything
  if (event.startsWith('order.')) {
    const nested = obj(data.order), id = str(nested.id) ?? str(data.id), at = sallaDate(p.created_at);
    if (event === 'order.deleted') { if (id) await q('delete from hq.orders where workspace = $1 and id = $2', [ws, id]); await publish(ws, 'orders'); return; }
    const full = parseOrder(Object.keys(nested).length ? nested : data);
    // A late or repeated delivery, or one with only part of the order: ask the store how the order is now.
    const stale = !at || Date.now() - at.getTime() > 2 * 60_000;
    if (modeOf(ws) === 'live' && id && (stale || !full?.items.length)) await refreshOrder(ws, id);
    else if (full) await upsertOrder(ws, full, undefined, event === 'order.created' ? full.createdAt : at ?? new Date(), new Date(Math.min(Date.now(), (at?.getTime() ?? Infinity) + 999))); // event times have no milliseconds, and are never later than now
    if (modeOf(ws) === 'live' && id && full && !stale) await refreshOrder(ws, id).catch(() => {}); // the event leaves out the payment and the notes; the next synchronisation asks again
    if (modeOf(ws) === 'live' && id) await readHistory(ws, id).catch(() => {});
    await publish(ws, 'orders');
  } else if (event.startsWith('product.')) {
    const id = str(data.id);
    if (event === 'product.deleted') await q('delete from hq.products where workspace = $1 and id = $2', [ws, id]);
    else if (modeOf(ws) === 'live' && id) await refreshProduct(ws, id); // most product events carry one changed field, not the product
    else { const x = parseProduct(data); if (x) await upsertProduct(ws, x); }
    await publish(ws, 'products');
  }
}
export const orderById = (ws: Workspace, id: string) => one('select * from hq.orders where workspace = $1 and id = $2', [ws, id]);
