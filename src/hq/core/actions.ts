import { z } from 'zod';
import { checkConversations, checkOrders, responsible, runAllRules } from '../agents/rules';
import { runAgentOnTask, suggestReply } from '../agents/suggest';
import { tick } from '../agents/tick';
import { ask } from '../agents/assistant';
import { one, q } from '../db/client';
import { modeOf, workspaceOf } from '../workspace';
import { REQUESTABLE, SALLA_STATUSES, stageFor, syncSalla, testSalla, updateOrderStatus } from '../integrations/salla';
import { disconnect, saveCredentials, setDeliveryKey, settlePrevious } from '../integrations/store';
import { syncTiktok } from '../integrations/tiktok';
import { retryEvent } from '../integrations/webhooks';
import { connectWhatsapp, importPhoneApp, listTemplates, sendReply, sendTemplate, testWhatsapp } from '../integrations/whatsapp';
import { testAi } from '../reports/ai';
import { saveReport } from '../reports/report';
import type { Permission, Role } from '../types';
import { assertAttempts, changePassword, HttpError, noteAttempt, setPassword, type Session } from './auth';
import { hashPassword, sha256 } from './crypto';
import { demoReady, resetDemo, seedDemo, simulate, SIMULATIONS } from './demo';
import { ACCENTS, saveCompany } from './company';
import { audit, publish } from './events';
import { markRead, PrefsInput, savePrefs } from './notifications';
import { addDevice, Device, DeviceAddress, pushKey, removeDevice, testDevice } from './push';
import { can, ROLE_PERMISSIONS, visibleDepartments } from './permissions';
import { rosterById } from './roster';
import { getSettings, OperationsSettings, putSetting } from './settings';
import { createTask, getTask, setStatus } from './tasks';

const id = z.string().min(1).max(200), uuid = z.string().uuid(), text = (n: number) => z.string().trim().min(1).max(n);
const provider = z.enum(['salla', 'whatsapp', 'tiktok']);
const roles = Object.keys(ROLE_PERMISSIONS) as [Role, ...Role[]];
const departments = z.enum(['ecommerce', 'support', 'social', 'creative', 'operations', 'finance', 'it', 'management']);

function action<S extends z.ZodType>(perm: Permission | null, schema: S, run: (s: Session, i: z.infer<S>) => Promise<unknown>) {
  return { perm, schema, run: run as (s: Session, i: unknown) => Promise<unknown> };
}
async function visibleTask(s: Session, taskId: string) {
  const t = await getTask(s.workspace, taskId), v = visibleDepartments(s.role);
  if (v && !v.includes(t.department)) throw new HttpError(403, 'Your role does not include this department.');
  return t;
}
/** Accounts, roles and company settings are the same in both workspaces. They are written down in the live one. */
const live = (s: Session) => workspaceOf(s.companyId, 'live');
const liveOnly = (s: Session) => { if (modeOf(s.workspace) !== 'live') throw new HttpError(400, 'Switch to the live workspace to change integrations.'); };

const Decision = z.object({ id: uuid, decision: z.enum(['approved', 'rejected', 'changes']), note: z.string().max(1000).optional(), assignee: id.optional() });
async function decide(s: Session, i: z.infer<typeof Decision>) {
  const t = await getTask(s.workspace, i.id);
  if (t.status !== 'needs_approval' || !t.approval) throw new HttpError(409, 'This item has already been decided.');
  if (i.decision !== 'approved' && !i.note?.trim()) throw new HttpError(400, 'Add a short reason so the team knows what to do.');
  if (i.assignee && !rosterById[i.assignee]) throw new HttpError(400, 'Unknown employee.');
  const a = { ...t.approval, decision: i.decision, decidedBy: s.name, decidedAt: new Date().toISOString(), note: i.note };
  // Claim the decision first, so two clicks can never run the action twice.
  await setStatus(s.workspace, i.id, 'in_progress', s.name, { from: 'needs_approval', approval: a, assignee: i.assignee, note: `${{ approved: 'Approved', rejected: 'Rejected', changes: 'Changes requested' }[i.decision]}${i.note ? `: ${i.note}` : ''}` });
  await audit(s.workspace, s.name, `approval.${i.decision}`, `#${t.number} ${t.title}`, { note: i.note });
  if (i.decision === 'approved' && a.action) {
    try {
      const outcome = await updateOrderStatus(s.workspace, a.action.orderId, a.action.slug);
      await audit(s.workspace, s.name, 'salla.order.status', a.action.orderId, { slug: a.action.slug });
      await checkOrders(s.workspace);
      return await setStatus(s.workspace, i.id, 'completed', 'salla', { approval: { ...a, outcome }, evidence: outcome });
    } catch (e) {
      const outcome = e instanceof Error ? e.message : 'The action failed.';
      await setStatus(s.workspace, i.id, 'needs_approval', 'salla', { approval: { ...t.approval, outcome }, note: `Approved, but it did not go through: ${outcome}` });
      throw new HttpError(502, `Approved, but it did not go through. ${outcome}`);
    }
  }
  if (i.decision === 'rejected') return setStatus(s.workspace, i.id, 'completed', s.name, { evidence: `Rejected: ${i.note}` });
  return setStatus(s.workspace, i.id, 'assigned', s.name, { note: i.decision === 'approved' ? 'Back to the team to carry out.' : 'Back to the team for changes.' });
}
/** The order as our team works on it. Salla is not told: it only learns about status changes, and those are approved. */
async function ourOrder(s: Session, orderId: string) {
  const o = await one<{ reference: string; status_name: string }>('select reference, status_name from hq.orders where workspace = $1 and id = $2', [s.workspace, orderId]);
  if (!o) throw new HttpError(404, 'This order is not in the synchronised records.');
  return o;
}

/** Every state change a person can make. Permission, input and audit are enforced in one place. */
export const ACTIONS = {
  'task.create': action('tasks.write', z.object({ title: text(160), description: z.string().max(2000).default(''), department: departments, assignee: id.nullable().optional(), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'), dueAt: z.string().datetime().nullable().optional() }), async (s, i) => {
    const v = visibleDepartments(s.role);
    if (v && !v.includes(i.department)) throw new HttpError(403, 'Your role can only create tasks for its own department.');
    if (i.assignee && !rosterById[i.assignee]) throw new HttpError(400, 'Unknown employee.');
    return createTask(s.workspace, { title: i.title, description: i.description, department: i.department, assignee: i.assignee ?? undefined, priority: i.priority, dueAt: i.dueAt ? new Date(i.dueAt) : null, source: 'manual', actor: s.name });
  }),
  'task.move': action('tasks.write', z.object({ id: uuid, to: z.enum(['assigned', 'in_progress', 'completed']), note: z.string().max(1000).optional() }), async (s, i) => {
    const t = await visibleTask(s, i.id);
    if (t.status === 'needs_approval') throw new HttpError(409, 'This task is waiting for a decision in Waiting for You.');
    if (i.to === 'completed' && !i.note?.trim()) throw new HttpError(400, 'Say briefly how it was completed.');
    return setStatus(s.workspace, i.id, i.to, s.name, { note: i.note, evidence: i.to === 'completed' ? i.note : undefined });
  }),
  'task.assign': action('tasks.write', z.object({ id: uuid, assignee: id }), async (s, i) => {
    const t = await visibleTask(s, i.id), e = rosterById[i.assignee];
    if (!e) throw new HttpError(400, 'Unknown employee.');
    if (t.status === 'completed') throw new HttpError(409, 'This task is already completed.');
    return setStatus(s.workspace, i.id, t.status === 'detected' ? 'assigned' : t.status, s.name, { assignee: i.assignee, note: `Assigned to ${e.name}` });
  }),
  'task.note': action('tasks.write', z.object({ id: uuid, note: text(1000) }), async (s, i) => { const t = await visibleTask(s, i.id); return setStatus(s.workspace, i.id, t.status, s.name, { note: i.note }); }),
  'task.requestApproval': action('tasks.write', z.object({ id: uuid, question: text(500) }), async (s, i) => { await visibleTask(s, i.id); return setStatus(s.workspace, i.id, 'needs_approval', s.name, { note: i.question, approval: { kind: 'decision', question: i.question, requestedBy: s.name } }); }),
  'task.prepare': action('tasks.write', z.object({ id: uuid }), async (s, i) => { await visibleTask(s, i.id); return { text: await runAgentOnTask(s.workspace, i.id, s.name) }; }),
  'approval.decide': action('approvals.decide', Decision, decide),
  'order.work': action('orders.write', z.object({ orderId: id, assignee: uuid.nullable().optional(), progress: z.number().int().min(0).max(100).optional(), dueAt: z.string().datetime().nullable().optional() }), async (s, i) => {
    const ws = s.workspace; await ourOrder(s, i.orderId);
    const who = i.assignee ? await one<{ name: string; role: Role; position: string | null }>('select u.name, u.role, e.id as position from hq.users u left join hq.employees e on e.user_id = u.id and e.workspace = $2 where u.id = $1::uuid and u.active and u.company_id = $3', [i.assignee, ws, s.companyId]) : null;
    if (i.assignee && !who) throw new HttpError(404, 'This person has no active account.');
    if (who && !can(who.role, 'orders.write')) throw new HttpError(400, `${who.name}'s role can't work on orders. Change the role in Settings, or choose someone else.`);
    await q(`insert into hq.order_work as w (workspace, order_id, assignee, assignee_user, progress, due_at, updated_by) values ($1,$2,$3,$4::uuid,coalesce($5::int,0),$6::timestamptz,$7)
       on conflict (workspace, order_id) do update set assignee = case when $8::boolean then excluded.assignee else w.assignee end, assignee_user = case when $8::boolean then excluded.assignee_user else w.assignee_user end,
         progress = coalesce($5::int, w.progress), due_at = case when $9::boolean then excluded.due_at else w.due_at end, updated_by = excluded.updated_by, updated_at = now()`,
      [ws, i.orderId, who?.name ?? null, i.assignee ?? null, i.progress ?? null, i.dueAt ?? null, s.name, i.assignee !== undefined, i.dueAt !== undefined]);
    // The open tasks about this order follow the person and the date.
    const tasks = await q<{ id: string; rule: string; status: string; description: string }>(`select id, rule, status, description from hq.tasks where workspace = $1 and entity_type = 'order' and entity_id = $2 and rule in ('order-review','order-work','order-delay') and status <> 'completed'`, [ws, i.orderId]);
    for (const t of tasks) {
      if (i.dueAt !== undefined && t.rule === 'order-work') await q('update hq.tasks set due_at = $2::timestamptz where id = $1::uuid', [t.id, i.dueAt]);
      if (i.assignee !== undefined) await q('update hq.tasks set for_user = $2::uuid, description = $3 where id = $1::uuid', [t.id, i.assignee, t.description.replace(/(Responsible: .*|Nobody is assigned to it yet)(?=\. Value:)/, () => responsible(who?.name))]);
      const begun = t.rule === 'order-work' && t.status === 'assigned' && (!!i.assignee || (i.progress ?? 0) > 0);
      if (i.assignee !== undefined || begun) await setStatus(ws, t.id, begun ? 'in_progress' : t.status as 'assigned', s.name, { ...(i.assignee !== undefined ? { assignee: who?.position ?? 'salla' } : {}), note: i.assignee === undefined ? `Progress ${i.progress}%` : who ? `Given to ${who.name}` : 'Nobody is assigned any more' });
    }
    await audit(ws, s.name, 'order.work', i.orderId, { assignee: who?.name ?? i.assignee, progress: i.progress, dueAt: i.dueAt });
    await publish(ws, 'orders', 'employees');
    await checkOrders(ws);
  }),
  'order.note': action('orders.write', z.object({ orderId: id, note: text(2000) }), async (s, i) => {
    await ourOrder(s, i.orderId);
    await q('insert into hq.order_notes (workspace, order_id, author, body) values ($1,$2,$3,$4)', [s.workspace, i.orderId, s.name, i.note]);
    await audit(s.workspace, s.name, 'order.note', i.orderId);
    await publish(s.workspace, 'orders');
  }),
  /** Asks for an approval. Someone who may approve can start or complete an order at once; the decision is recorded all the same. */
  'order.requestStatus': action('orders.write', z.object({ orderId: id, slug: z.enum(REQUESTABLE), reason: text(500), now: z.boolean().default(false) }), async (s, i) => {
    const o = await ourOrder(s, i.orderId), to = SALLA_STATUSES[i.slug].name;
    if (i.now && !can(s.role, 'approvals.decide')) throw new HttpError(403, 'This change needs an approval. Ask for it instead.');
    if (i.now && i.slug !== 'in_progress' && i.slug !== 'completed') throw new HttpError(400, 'Cancelling, refunding or reopening an order always goes through an approval.');
    const waiting = await one<{ id: string }>(`select id from hq.tasks where workspace = $1 and entity_type = 'order' and entity_id = $2 and status = 'needs_approval' and approval->'action'->>'slug' = $3`, [s.workspace, i.orderId, i.slug]);
    if (waiting && !i.now) throw new HttpError(409, 'This change is already waiting for an approval.');
    const t = waiting ?? await createTask(s.workspace, { title: `Change order ${o.reference} to ${to}`, description: `Now: ${o.status_name}. Reason: ${i.reason}`, department: 'ecommerce', priority: i.slug === 'canceled' ? 'high' : 'normal', source: 'manual', entity: { type: 'order', id: i.orderId }, actor: s.name, dueAt: new Date(Date.now() + 86_400_000),
      approval: { kind: 'order_action', requestedBy: s.name, question: `Change order ${o.reference} from ${o.status_name} to ${to} in Salla?`, action: { type: 'order.status', orderId: i.orderId, slug: i.slug } } });
    return i.now ? decide(s, { id: t!.id, decision: 'approved' }) : t;
  }),
  'whatsapp.send': action('whatsapp.reply', z.object({ conversationId: id, text: text(4000) }), async (s, i) => {
    await sendReply(s.workspace, i.conversationId, i.text, s.name);
    await q('update hq.conversations set assigned_to = coalesce(assigned_to, $3) where workspace = $1 and id = $2', [s.workspace, i.conversationId, s.name]);
    await audit(s.workspace, s.name, 'whatsapp.reply', i.conversationId);
    await checkConversations(s.workspace);
  }),
  /** Our own marker, shared by the team. The customer is not shown that the message was read. */
  'whatsapp.read': action('whatsapp.read', z.object({ conversationId: id }), async (s, i) => {
    if (!(await one('select 1 from hq.conversations where workspace = $1 and id = $2', [s.workspace, i.conversationId]))) throw new HttpError(404, 'This conversation no longer exists.');
    const r = await q('update hq.messages set unread = false where workspace = $1 and conversation_id = $2 and unread returning id', [s.workspace, i.conversationId]);
    if (r.length) await publish(s.workspace, 'whatsapp');
  }),
  'whatsapp.templates': action('whatsapp.reply', z.object({}), (s) => listTemplates(s.workspace)),
  'whatsapp.sendTemplate': action('whatsapp.reply', z.object({ conversationId: id, name: text(600), language: text(20), values: z.record(z.string(), z.string().max(1000)) }), async (s, i) => {
    await sendTemplate(s.workspace, i.conversationId, i.name, i.language, i.values, s.name);
    await q('update hq.conversations set assigned_to = coalesce(assigned_to, $3) where workspace = $1 and id = $2', [s.workspace, i.conversationId, s.name]);
    await audit(s.workspace, s.name, 'whatsapp.template', i.conversationId, { template: i.name });
    await checkConversations(s.workspace);
  }),
  'whatsapp.suggest': action('whatsapp.reply', z.object({ conversationId: id }), (s, i) => suggestReply(s.workspace, i.conversationId)),
  'whatsapp.update': action('whatsapp.reply', z.object({ conversationId: id, status: z.enum(['open', 'in_progress', 'closed']).optional(), assignee: z.string().max(120).nullable().optional(), escalated: z.boolean().optional() }), async (s, i) => {
    const r = await q(`update hq.conversations set status = coalesce($3, status), assigned_to = case when $4::boolean then $5 else assigned_to end, escalated = coalesce($6::boolean, escalated),
        closed_at = case when $3 = 'closed' then now() else closed_at end, waiting_since = case when $3 = 'closed' then null else waiting_since end where workspace = $1 and id = $2 returning id`,
      [s.workspace, i.conversationId, i.status ?? null, i.assignee !== undefined, i.assignee ?? null, i.escalated ?? null]);
    if (!r.length) throw new HttpError(404, 'This conversation no longer exists.');
    if (i.status === 'closed') await q(`update hq.response_turns set answered_at = now(), answered_by = 'closed' where workspace = $1 and conversation_id = $2 and answered_at is null`, [s.workspace, i.conversationId]);
    await audit(s.workspace, s.name, 'whatsapp.conversation', i.conversationId, { status: i.status, assignee: i.assignee, escalated: i.escalated });
    await publish(s.workspace, 'whatsapp');
    await checkConversations(s.workspace);
  }),
  'expense.add': action('finance.write', z.object({ category: z.enum(['cost_of_goods', 'marketing', 'payment_fees', 'salaries', 'rent', 'software', 'other']), amount: z.number().positive().max(1e9), note: z.string().max(300).default(''), spentOn: z.string().date() }), async (s, i) => {
    await q('insert into hq.expenses (workspace, category, amount, note, spent_on, created_by) values ($1,$2,$3::numeric,$4,$5::date,$6)', [s.workspace, i.category, i.amount, i.note, i.spentOn, s.name]);
    await audit(s.workspace, s.name, 'expense.add', i.category, { amount: i.amount });
    await publish(s.workspace, 'finance');
  }),
  'expense.remove': action('finance.write', z.object({ id: uuid }), async (s, i) => {
    const [e] = await q('delete from hq.expenses where workspace = $1 and id = $2::uuid returning category, amount::float8 as amount, note', [s.workspace, i.id]);
    if (e) await audit(s.workspace, s.name, 'expense.remove', i.id, e);
    await publish(s.workspace, 'finance');
  }),
  'meeting.start': action('meetings.run', z.object({ kind: z.enum(['daily', 'weekly', 'monthly']) }), async (s, i) => {
    const m = await one<{ id: string }>('insert into hq.meetings (workspace, kind, started_by) values ($1,$2,$3) on conflict do nothing returning id', [s.workspace, i.kind, s.name]);
    if (!m) throw new HttpError(409, 'A meeting is already running.');
    await publish(s.workspace, 'meetings', 'employees');
    try {
      const report = await saveReport(s.workspace, i.kind);
      await q('update hq.meetings set report_id = $2::uuid where id = $1::uuid', [m.id, report]);
      await publish(s.workspace, 'meetings');
      return { id: m.id, report };
    } catch (e) { await q(`update hq.meetings set status = 'done', ended_at = now() where id = $1::uuid`, [m.id]); await publish(s.workspace, 'meetings', 'employees'); throw e; }
  }),
  'meeting.end': action('meetings.run', z.object({}), async (s) => { await q(`update hq.meetings set status = 'done', ended_at = now() where workspace = $1 and status = 'running'`, [s.workspace]); await publish(s.workspace, 'meetings', 'employees'); }),
  'report.generate': action('reports.read', z.object({ kind: z.enum(['daily', 'weekly', 'monthly']), complete: z.boolean().default(false) }), async (s, i) => ({ id: await saveReport(s.workspace, i.kind, { complete: i.complete }) })),
  'assistant.ask': action('reports.read', z.object({ question: text(600), history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(4000) })).max(12).default([]) }), (s, i) => ask(s, i.question, i.history)),
  'sync.now': action('tasks.read', z.object({ provider: provider.optional() }), async (s, i) => {
    if (modeOf(s.workspace) === 'demo') { await tick(s.workspace, true); return { message: 'Demo checks ran. There is no real platform behind this workspace.' }; }
    if (i.provider === 'salla') { const r = await syncSalla(s.workspace); await runAllRules(s.workspace); return { message: `Read ${r.orders} orders and ${r.products} products.${r.complete ? '' : ' Older orders are still loading.'}` }; }
    if (i.provider === 'tiktok') { const r = await syncTiktok(s.workspace); await runAllRules(s.workspace); return { message: `Read ${r.videos} videos.` }; }
    if (i.provider === 'whatsapp') { await testWhatsapp(s.workspace); return { message: 'The number answers. Messages arrive by webhook.' }; }
    return { message: (await tick(s.workspace, true)).join(', ') };
  }),
  'integration.save': action('settings.manage', z.object({ provider, values: z.record(z.string(), z.string().max(4000)) }), async (s, i) => { liveOnly(s); await saveCredentials(s.workspace, i.provider, i.values); await audit(live(s), s.name, 'integration.credentials', i.provider, { fields: Object.keys(i.values).filter((k) => i.values[k]) }); }),
  'integration.test': action('settings.manage', z.object({ provider }), async (s, i) => {
    liveOnly(s);
    if (i.provider === 'salla') await testSalla(s.workspace); else if (i.provider === 'whatsapp') await connectWhatsapp(s.workspace); else await syncTiktok(s.workspace);
    await audit(live(s), s.name, 'integration.test', i.provider);
    return { message: 'The connection works.' };
  }),
  'whatsapp.partner': action('settings.manage', z.object({ on: z.boolean() }), async (s, i) => { liveOnly(s); const key = await setDeliveryKey(s.workspace, i.on); await audit(live(s), s.name, i.on ? 'whatsapp.partner.address' : 'whatsapp.partner.off', 'whatsapp'); return { key }; }),
  'whatsapp.import': action('settings.manage', z.object({}), async (s) => { liveOnly(s); await importPhoneApp(s.workspace); await audit(live(s), s.name, 'whatsapp.import', 'whatsapp'); return { message: 'Asked. Keep the WhatsApp Business app open on the phone while the chats arrive.' }; }),
  'integration.disconnect': action('settings.manage', z.object({ provider }), async (s, i) => { liveOnly(s); await disconnect(s.workspace, i.provider); await audit(live(s), s.name, 'integration.disconnect', i.provider); }),
  'integration.previous': action('settings.manage', z.object({ provider, keep: z.boolean(), to: id }), async (s, i) => {
    liveOnly(s);
    const r = await settlePrevious(s.workspace, i.provider, i.keep, i.to);
    if (!r) throw new HttpError(409, 'There is nothing to decide: only one account is connected.');
    await audit(live(s), s.name, i.keep ? 'integration.previous_kept' : 'integration.previous_erased', i.provider, r);
    // A failure is recorded and shown on the card; the decision itself is done.
    await (i.provider === 'salla' ? testSalla(s.workspace) : i.provider === 'whatsapp' ? testWhatsapp(s.workspace, true) : syncTiktok(s.workspace)).catch(() => {});
    return { message: i.keep ? 'Kept. Both accounts are now counted together.' : 'Erased. The new account is read within a few minutes.' };
  }),
  'settings.save': action('settings.manage', OperationsSettings.partial(), async (s, i) => {
    const next = OperationsSettings.parse({ ...(await getSettings(s.workspace)), ...i });
    await putSetting(s.workspace, 'operations', next);
    if (i.stageOverrides) for (const slug of Object.keys(SALLA_STATUSES)) await q('update hq.orders set stage = $3 where workspace = $1 and status_slug = $2', [s.workspace, slug, stageFor(slug, next.stageOverrides)]);
    await audit(s.workspace, s.name, 'settings.save', Object.keys(i).join(', '));
    await publish(s.workspace, 'settings', 'orders');
    await runAllRules(s.workspace);
  }),
  'user.add': action('settings.manage', z.object({ name: text(80), email: z.string().email().max(200), role: z.enum(roles), password: z.string().min(10).max(200) }), async (s, i) => {
    const r = await q('insert into hq.users (email, name, role, password_hash, company_id) values ($1,$2,$3,$4,$5) on conflict (email) do nothing returning id', [i.email.toLowerCase(), i.name, i.role, await hashPassword(i.password), s.companyId]);
    if (!r.length) throw new HttpError(409, 'Someone already uses this email.');
    await audit(live(s), s.name, 'user.add', i.email, { role: i.role });
    await publish(s.workspace, 'settings');
  }),
  'account.password': action(null, z.object({ current: z.string().min(1).max(200), next: z.string().min(10).max(200) }), async (s, i) => {
    const keys = [{ key: sha256(`password:${s.userId}`), max: 8 }];
    await assertAttempts(keys);
    try { await changePassword(s, i.current, i.next); } catch (e) { await noteAttempt(keys); throw e; }
    await audit(live(s), s.email, 'auth.password_changed');
  }),
  'user.password': action('settings.manage', z.object({ id: uuid, password: z.string().min(10).max(200) }), async (s, i) => {
    if (i.id === s.userId) throw new HttpError(400, 'Change your own password under Account.');
    const u = await one<{ email: string }>('select email from hq.users where id = $1::uuid and company_id = $2', [i.id, s.companyId]);
    if (!u) throw new HttpError(404, 'This account no longer exists.');
    await setPassword(i.id, i.password, null);
    await audit(live(s), s.name, 'user.password_reset', u.email);
    await publish(s.workspace, 'settings');
  }),
  'ai.test': action('settings.manage', z.object({}), async (s) => {
    const problem = await testAi();
    await publish(s.workspace, 'settings');
    if (problem) throw new HttpError(502, `Claude did not answer. ${problem}`);
    return { message: 'Claude answered. AI summaries and drafts are working.' };
  }),
  'webhook.retry': action('it.read', z.object({ id: uuid }), async (s, i) => {
    const ok = await retryEvent(s.workspace, i.id);
    await audit(s.workspace, s.name, 'webhook.retry', i.id);
    await publish(s.workspace, 'it');
    if (!ok) throw new HttpError(502, 'It failed again. The reason is shown in the list.');
    await runAllRules(s.workspace);
    return { message: 'Processed.' };
  }),
  'user.update': action('settings.manage', z.object({ id: uuid, role: z.enum(roles).optional(), active: z.boolean().optional() }), async (s, i) => {
    if (i.id === s.userId) throw new HttpError(400, 'You can\'t change your own access.');
    const r = await q('update hq.users set role = coalesce($2, role), active = coalesce($3::boolean, active) where id = $1::uuid and company_id = $4 returning id', [i.id, i.role ?? null, i.active ?? null, s.companyId]);
    if (!r.length) throw new HttpError(404, 'This account no longer exists.');
    if (i.active === false) await q('delete from hq.sessions where user_id = $1::uuid', [i.id]);
    await audit(live(s), s.name, 'user.update', i.id, { role: i.role, active: i.active });
    await publish(s.workspace, 'settings');
  }),
  'employee.link': action('settings.manage', z.object({ id, userId: uuid.nullable() }), async (s, i) => {
    if (rosterById[i.id]?.kind !== 'person') throw new HttpError(400, 'Agents can\'t be linked to an account.');
    const who = i.userId ? await one<{ name: string }>('select name from hq.users where id = $1::uuid and company_id = $2', [i.userId, s.companyId]) : null;
    if (i.userId && !who) throw new HttpError(404, 'This account no longer exists.');
    for (const mode of ['live', 'demo'] as const) await q('update hq.employees set user_id = $3::uuid, name = $4 where workspace = $1 and id = $2', [workspaceOf(s.companyId, mode), i.id, i.userId, who?.name ?? rosterById[i.id].name]);
    await audit(live(s), s.name, 'employee.link', i.id, { userId: i.userId });
    await publish(s.workspace, 'employees');
  }),
  'notifications.read': action(null, z.object({ ids: z.array(uuid).max(500).optional() }), (s, i) => markRead(s, i.ids)),
  'notifications.prefs': action(null, PrefsInput, (s, i) => savePrefs(s, i)),
  'push.key': action(null, z.object({}), (s) => pushKey(s)),
  'push.on': action(null, Device, (s, i) => addDevice(s, i)),
  'push.off': action(null, DeviceAddress, (s, i) => removeDevice(s, i.endpoint)),
  'push.test': action(null, DeviceAddress, (s, i) => testDevice(s, i.endpoint)),
  'company.save': action('settings.manage', z.object({ name: text(60).optional(), nameAr: z.string().trim().max(60).optional(), about: z.string().trim().max(400).optional(), accent: z.enum(ACCENTS).optional(), logo: z.string().max(600_000).nullable().optional() }), async (s, i) => {
    await saveCompany(s.companyId, i);
    await audit(live(s), s.name, 'company.save', Object.keys(i).join(', '));
    await publish(s.workspace, 'settings');
  }),
  'workspace.switch': action(null, z.object({ to: z.enum(['live', 'demo']) }), async (s, i) => {
    const to = workspaceOf(s.companyId, i.to);
    if (i.to === 'demo' && !(await demoReady(to))) await seedDemo(to);
    await q('update hq.sessions set workspace = $2 where token_hash = $1', [s.tokenHash, to]);
  }),
  'demo.reset': action('settings.manage', z.object({ seed: z.boolean().default(true) }), async (s, i) => { const ws = workspaceOf(s.companyId, 'demo'); if (i.seed) await seedDemo(ws); else await resetDemo(ws); }),
  'demo.simulate': action('tasks.write', z.object({ kind: z.enum(SIMULATIONS) }), async (s, i) => { if (modeOf(s.workspace) !== 'demo') throw new HttpError(400, 'Simulations only exist in the demo workspace.'); return { message: await simulate(s.workspace, i.kind) }; }),
} as const;
export type ActionName = keyof typeof ACTIONS;
