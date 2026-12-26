import { one, q } from '../db/client';
import type { Workspace } from '../types';

/**
 * Every number the headquarters shows for a period comes from here, so an office, a report and the assistant
 * can never disagree.
 *
 *  orders          created in the period
 *  sales           total of those orders, excluding unpaid and cancelled ones
 *  refunds         of the period's orders: the whole total when returned or being returned, otherwise the part paid back
 *  revenue         sales minus refunds
 *  collected       what customers have paid on the period's orders, as Salla states it. Orders it says nothing about are counted apart
 *  net profit      revenue minus every expense recorded for the period. An estimate: it knows only the expenses someone wrote down
 *  response time   length of customer turns that started in the period and were answered
 *  response rate   answered turns / all turns that started in the period
 */
export interface Metrics {
  /** When our records start, if that is after the start of this period: the totals then miss part of it. */
  startsLate: { salla: string | null; whatsapp: string | null };
  orders: { total: number; sales: number; refunds: number; revenue: number; average: number | null; paid: number; cancelled: number; refunded: number; collected: number; unconfirmed: number };
  whatsapp: { incoming: number; outgoing: number; conversations: number; turns: number; answered: number; rate: number | null; avgSeconds: number | null; medianSeconds: number | null; firstSeconds: number | null };
  tiktok: { views: number | null; followers: number | null; followerGain: number | null; published: number; viewsFrom: string | null };
  tasks: { created: number; completed: number };
  finance: { expenses: number; marketing: number; costOfGoods: number; entries: number; estimatedProfit: number | null };
}

/** Salla is read back a limited number of days and WhatsApp has no history before it was connected. */
export async function coverage(ws: Workspace): Promise<{ salla: Date | null; whatsapp: Date | null }> {
  const r = await one<{ from: string | null; first: string | null; msg: string | null }>(
    // History is read newest first, so until it is finished our records start where it has got to.
    `select case when (cursor->>'backfillDone')::boolean then cursor->>'from' else cursor->>'upTo' end as from,
      (select min(created_at) from hq.orders where workspace = $1) as first,
      least((select min(at) from hq.messages where workspace = $1 and not historic), (select connected_at from hq.integrations where workspace = $1 and provider = 'whatsapp')) as msg
     from hq.integrations where workspace = $1 and provider = 'salla'`, [ws]);
  return { salla: r?.from ? new Date(`${r.from}T00:00:00+03:00`) : r?.first ? new Date(r.first) : null, whatsapp: r?.msg ? new Date(r.msg) : null };
}

/** A period to compare with. Whatever our records only cover in part is left empty, so no change is computed from it. */
export async function baseline(ws: Workspace, from: Date, to: Date): Promise<Metrics> {
  const m = await metrics(ws, from, to), empty = <T extends object>(o: T) => Object.fromEntries(Object.keys(o).map((k) => [k, null])) as unknown as T;
  return {
    ...m, orders: m.startsLate.salla ? empty(m.orders) : m.orders, whatsapp: m.startsLate.whatsapp ? empty(m.whatsapp) : m.whatsapp,
    finance: { ...m.finance, estimatedProfit: m.startsLate.salla ? null : m.finance.estimatedProfit },
  };
}

export async function metrics(ws: Workspace, from: Date, to: Date): Promise<Metrics> {
  const p = [ws, from.toISOString(), to.toISOString()];
  const [cover, o, m, t, soc, vids, tk, ex] = await Promise.all([
    coverage(ws),
    one<Record<string, number>>(
      `select count(*)::int as total,
        count(*) filter (where stage not in ('awaiting_payment','cancelled'))::int as paid,
        coalesce(sum(total) filter (where stage not in ('awaiting_payment','cancelled')),0)::float8 as sales,
        coalesce(sum(case when stage = 'refunded' then total when stage not in ('awaiting_payment','cancelled') then least(refunded, total) else 0 end),0)::float8 as refunds,
        coalesce(sum(paid),0)::float8 as collected, count(*) filter (where paid is null and stage not in ('awaiting_payment','cancelled'))::int as unconfirmed,
        count(*) filter (where stage = 'cancelled')::int as cancelled, count(*) filter (where stage = 'refunded')::int as refunded
       from hq.orders where workspace = $1 and created_at >= $2::timestamptz and created_at < $3::timestamptz`, p),
    one<Record<string, number>>(
      `select count(*) filter (where direction = 'in')::int as incoming, count(*) filter (where direction = 'out')::int as outgoing,
        count(distinct conversation_id) filter (where direction = 'in')::int as conversations
       from hq.messages where workspace = $1 and at >= $2::timestamptz and at < $3::timestamptz`, p),
    one<Record<string, number | null>>(
      `select count(*)::int as turns, count(answered_at)::int as answered, avg(extract(epoch from answered_at - started_at))::float8 as avg,
        (percentile_cont(0.5) within group (order by extract(epoch from answered_at - started_at)))::float8 as median,
        -- The first answer of a conversation: nobody had written anything in the 24 hours before the customer did.
        avg(extract(epoch from answered_at - started_at)) filter (where not exists (select 1 from hq.messages x where x.workspace = response_turns.workspace and x.conversation_id = response_turns.conversation_id and x.at < started_at and x.at > started_at - interval '24 hours'))::float8 as first
       from hq.response_turns where workspace = $1 and started_at >= $2::timestamptz and started_at < $3::timestamptz and coalesce(answered_by,'') <> 'closed'`, p),
    // Views and followers are running totals: a period is the difference between two daily snapshots.
    q<{ day: string; views: number | null; followers: number | null }>(
      `select to_char(day,'YYYY-MM-DD') as day, views::float8 as views, followers::float8 as followers from hq.social_snapshots
       where workspace = $1 and day >= (($2::timestamptz + interval '3 hours') at time zone 'UTC')::date - 1 and day <= (($3::timestamptz - interval '1 second' + interval '3 hours') at time zone 'UTC')::date order by day`, p),
    one<{ n: number }>(`select count(*)::int as n from hq.social_videos where workspace = $1 and created_at >= $2::timestamptz and created_at < $3::timestamptz`, p),
    one<Record<string, number>>(
      `select count(*) filter (where created_at >= $2::timestamptz and created_at < $3::timestamptz)::int as created,
        count(*) filter (where completed_at >= $2::timestamptz and completed_at < $3::timestamptz)::int as completed from hq.tasks where workspace = $1`, p),
    one<Record<string, number>>(
      `select count(*)::int as entries, coalesce(sum(amount),0)::float8 as all, coalesce(sum(amount) filter (where category = 'marketing'),0)::float8 as marketing,
        coalesce(sum(amount) filter (where category = 'cost_of_goods'),0)::float8 as cogs
       from hq.expenses where workspace = $1 and spent_on >= (($2::timestamptz + interval '3 hours') at time zone 'UTC')::date and spent_on < (($3::timestamptz + interval '3 hours' + interval '23 hours 59 minutes') at time zone 'UTC')::date`, p),
  ]);
  const a = soc[0], z = soc[soc.length - 1];
  const diff = (k: 'views' | 'followers') => (soc.length > 1 && a[k] !== null && z[k] !== null ? Math.max(k === 'views' ? 0 : -Infinity, z[k]! - a[k]!) : null);
  const revenue = o!.sales - o!.refunds;
  const late = (d: Date | null) => (d && d > from ? d.toISOString() : null);
  return {
    startsLate: { salla: late(cover.salla), whatsapp: late(cover.whatsapp) },
    orders: { total: o!.total, paid: o!.paid, sales: o!.sales, refunds: o!.refunds, revenue, average: o!.paid ? o!.sales / o!.paid : null, cancelled: o!.cancelled, refunded: o!.refunded, collected: o!.collected, unconfirmed: o!.unconfirmed },
    whatsapp: { incoming: m!.incoming, outgoing: m!.outgoing, conversations: m!.conversations, turns: t!.turns!, answered: t!.answered!, rate: t!.turns ? t!.answered! / t!.turns : null, avgSeconds: t!.avg, medianSeconds: t!.median, firstSeconds: t!.first },
    tiktok: { views: diff('views'), followers: z?.followers ?? null, followerGain: diff('followers'), published: vids!.n, viewsFrom: a?.day ?? null },
    tasks: { created: tk!.created, completed: tk!.completed },
    // Sales alone are not profit. Without a single recorded expense, or without orders, there is no honest number to show.
    finance: { expenses: ex!.all, marketing: ex!.marketing, costOfGoods: ex!.cogs, entries: ex!.entries, estimatedProfit: ex!.entries > 0 && cover.salla ? revenue - ex!.all : null },
  };
}

export interface Backlog { delayed: number; unanswered: number; overdue: number; approvals: number; longestWaitSeconds: number | null; open: number }
export async function backlog(ws: Workspace): Promise<Backlog> {
  const [t, c] = await Promise.all([
    one<Record<string, number>>(
      `select count(*) filter (where rule = 'order-delay')::int as delayed, count(*) filter (where due_at < now())::int as overdue,
        count(*) filter (where status = 'needs_approval')::int as approvals, count(*)::int as open from hq.tasks where workspace = $1 and status <> 'completed'`, [ws]),
    one<{ unanswered: number; longest: number | null }>(
      `select count(*)::int as unanswered, max(extract(epoch from now() - waiting_since))::float8 as longest from hq.conversations where workspace = $1 and waiting_since is not null and status <> 'closed'`, [ws]),
  ]);
  return { delayed: t!.delayed, overdue: t!.overdue, approvals: t!.approvals, open: t!.open, unanswered: c!.unanswered, longestWaitSeconds: c!.longest };
}
