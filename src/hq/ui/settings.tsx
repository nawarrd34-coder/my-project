'use client';
import { useEffect, useState } from 'react';
import { ROLE_PERMISSIONS } from '../core/permissions';
import { ROSTER } from '../core/roster';
import type { settingsView } from '../core/views';
import { ago, date, markOf, ROLES, useHq, useLive } from './client';
import { Btn, Card, Empty, Field, Form, Tabs, Tag } from './kit';
import { Audit } from './offices';

type Data = Awaited<ReturnType<typeof settingsView>>;
type Integ = Data['integrations'][number];
const TITLE = { salla: 'Salla', whatsapp: 'WhatsApp Business Platform', tiktok: 'TikTok' };

export function SettingsView() {
  const { can, query } = useHq(), { data, error } = useLive<Data>(can('settings.manage') ? 'settings' : null, ['integrations', 'settings', 'employees']);
  const [tab, setTab] = useState<'integrations' | 'rules' | 'team' | 'ai' | 'notify' | 'account' | 'log'>((query.get('tab') as 'team') ?? (can('settings.manage') ? 'integrations' : 'account'));
  const own = !can('settings.manage');
  if (!own && !data) return <Empty>{error ?? 'Loading…'}</Empty>;
  return (
    <>
      <Tabs label="Settings" value={tab} set={setTab} items={own ? [{ id: 'account', label: 'Account' }, { id: 'notify', label: 'Notifications' }] : [{ id: 'integrations', label: 'Integrations' }, { id: 'rules', label: 'Rules' }, { id: 'team', label: 'People and roles' }, { id: 'ai', label: 'Company and AI' }, { id: 'notify', label: 'Notifications' }, { id: 'account', label: 'Account' }, { id: 'log', label: 'Audit log' }]} />
      {tab === 'integrations' && data && <Integrations d={data} />}{tab === 'rules' && data && <Rules d={data} />}{tab === 'team' && data && <People d={data} />}{tab === 'ai' && data && <Ai d={data} />}{tab === 'notify' && <Notify />}{tab === 'account' && <Account />}{tab === 'log' && data && (data.audit.length ? <Audit rows={data.audit as never} /> : <Empty>Nothing is recorded yet.</Empty>)}
    </>
  );
}

const Copy = ({ label, value }: { label: string; value: string }) => { const { toast } = useHq(); return <div className="hq-copyline"><span>{label}</span><code>{value}</code><Btn small run={() => navigator.clipboard.writeText(value).then(() => toast('ok', 'Copied.'), () => toast('error', 'The browser blocked copying. Select the text instead.'))}>Copy</Btn></div>; };
function Integrations({ d }: { d: Data }) {
  const { state } = useHq();
  if (state.workspace === 'demo') return <Card title="This is the demo workspace"><p className="hq-copy">Its data is generated and no platform is connected to it. Switch to the live workspace from the account menu to connect Salla, WhatsApp and TikTok.</p></Card>;
  return <>{d.integrations.map((i) => <Integration key={i.provider} i={i} d={d} />)}</>;
}
function Integration({ i, d: { origin, addresses } }: { i: Integ; d: Data }) {
  const { act, toast } = useHq(), p = i.provider, on = i.status === 'connected' || i.status === 'error', oauth = p !== 'whatsapp', [ask, setAsk] = useState(false);
  return (
    <Card title={TITLE[p]} aside={<Tag tone={i.status === 'connected' ? 'ok' : i.status === 'error' ? 'bad' : 'warn'}>{i.status === 'connected' ? `Connected${i.account ? `: ${i.account}` : ''}` : i.status === 'error' ? 'Failing' : i.missing.length ? 'Needs details' : 'Ready to connect'}</Tag>}>
      {i.missing.length > 0 && <p className="hq-copy">Still missing: {i.missing.join(', ')}.</p>}{i.error && !i.previous && <p className="hq-copy bad">{i.error} ({ago(i.errorAt)})</p>}
      {i.previous && <Previous key={i.previous.id} i={i} id={i.previous.id} from={i.previous.from || 'the previous account'} to={i.previous.to || 'the new account'} />}
      {on && <p className="hq-copy dim">Last sync {ago(i.lastSync)}, last webhook {ago(i.lastEvent)}.{i.tokenExpires && ` Access renews by itself before ${date(i.tokenExpires)}.`}</p>}
      {i.missingScopes.length > 0 && <p className="hq-copy bad">Permissions not granted: {i.missingScopes.map((s) => `${s.scope} (${s.gives.toLowerCase()})`).join(', ')}.</p>}
      <Form label="Save details" kind="soft" onSave={async (v) => { const r = await act('integration.save', { provider: p, values: v }); if (r !== undefined) toast('ok', 'Saved, encrypted.'); return r; }}>
        <div className="hq-grid">{i.fields.map((f) => <Field key={f.key} label={f.label} hint={f.fromEnv ? `Set by ${f.env} on the server` : f.hint}><input name={f.key} type={f.secret ? 'password' : 'text'} autoComplete="off" disabled={f.fromEnv} placeholder={f.set ? (f.value ?? 'Saved. Type to replace') : 'Not set'} /></Field>)}</div></Form>
      {p === 'salla' && <><Copy label="Callback URL" value={`${origin}/api/hq/oauth/salla/callback`} /><Copy label="Webhook URL" value={addresses.salla} /><p className="hq-copy dim">In Salla Partners choose the scopes Orders (read and write), Products (read) and offline access, set the webhook security strategy to Signature, and subscribe to every event that begins with order. and every one that begins with product., plus app.store.authorize and app.uninstalled.</p>{on && !i.historyDone && <p className="hq-copy warn">Older orders are still loading. This takes several minutes for a busy store.</p>}</>}
      {p === 'whatsapp' && <WhatsappSetup i={i} on={on} url={addresses.whatsapp} />}
      {p === 'tiktok' && <><Copy label="Redirect URI" value={`${origin}/api/hq/oauth/tiktok/callback`} /><p className="hq-copy dim">The TikTok app needs Login Kit with user.info.basic, user.info.stats and video.list. For your own account, create a Sandbox in the TikTok developer portal and add the account as a target user: that works without a review. A production app is reviewed by TikTok first. TikTok gives no access to comment texts, messages, daily views or audience details.</p></>}
      <div className="hq-row wrap">
        {oauth && <a className={`hq-btn main ${i.missing.filter((m) => m !== 'Webhook secret').length ? 'off' : ''}`} aria-disabled={i.missing.filter((m) => m !== 'Webhook secret').length > 0} href={i.missing.filter((m) => m !== 'Webhook secret').length ? undefined : `/api/hq/oauth/${p}/start`}>{on ? 'Connect again' : `Connect ${TITLE[p]}`}</a>}
        {(on || p === 'whatsapp') && <Btn run={async () => { const r = await act<{ message: string }>('integration.test', { provider: p }); if (r) toast('ok', r.message); }} disabled={!!i.missing.filter((m) => !/secret|verify/i.test(m)).length}>{on ? 'Test connection' : 'Connect and test'}</Btn>}
        {on && (ask ? <><span className="hq-copy">Stop syncing and forget the access?{p === 'whatsapp' && ' Messages that arrive until you connect again stay on WhatsApp only and are not added here later.'}</span><Btn kind="danger" run={() => act('integration.disconnect', { provider: p }).then(() => setAsk(false))}>Disconnect</Btn><Btn kind="ghost" run={() => setAsk(false)}>Keep</Btn></> : <Btn kind="ghost" run={() => setAsk(true)}>Disconnect</Btn>)}
      </div>
    </Card>
  );
}

const HELD = { salla: 'orders, products and the tasks made from them', whatsapp: 'chats, files, contacts, response times and the tasks made from them', tiktok: 'videos, daily figures and the tasks made from them' };
/** A different account was connected, for example the real store after a test store. Nothing is read until the owner decides. */
function Previous({ i, id, from, to }: { i: Integ; id: string; from: string; to: string }) {
  const { act, toast } = useHq(), [sure, setSure] = useState(false);
  const decide = async (keep: boolean) => { const r = await act<{ message: string }>('integration.previous', { provider: i.provider, keep, to: id }); if (r) toast('ok', r.message); };
  return (
    <div className="hq-form">
      <p className="hq-copy warn">You connected <b dir="auto">{to}</b>, but the headquarters still holds the records of <b dir="auto">{from}</b>. Nothing is read or sent until you choose. If that was a test account, erase its records so they never count in your figures.</p>
      {sure ? <><p className="hq-copy bad">Everything read from <b dir="auto">{from}</b> is erased from the headquarters for good: {HELD[i.provider]}. Nothing changes in {TITLE[i.provider]} itself. Reports that were already written stay in the archive.</p>
        <div className="hq-row wrap"><Btn kind="danger" run={() => decide(false)}>Erase for good</Btn><Btn kind="ghost" run={() => setSure(false)}>Go back</Btn></div></>
        : <div className="hq-row wrap"><Btn run={() => setSure(true)}>Erase the old records</Btn><Btn kind="ghost" run={() => decide(true)}>Keep both together</Btn></div>}
    </div>
  );
}

/** Two ways in: our own Meta app (a number that lives only here), or a Meta partner (a number that stays in the phone app). */
function WhatsappSetup({ i, on, url }: { i: Integ; on: boolean; url: string }) {
  const { act, toast } = useHq(), [key, setKey] = useState<string | null>(null), n = Number(i.importProgress);
  const partner = async (v: boolean) => { const r = await act<{ key: string | null }>('whatsapp.partner', { on: v }); if (r) { setKey(r.key); toast('ok', v ? 'Copy the new address now. It is shown once.' : 'Only messages signed by your own Meta app are accepted now.'); } };
  return <>
    <Tabs label="How the number is used" value={i.partner ? 'partner' : 'own'} set={(v) => { if ((v === 'partner') !== i.partner) void partner(v === 'partner'); }} items={[{ id: 'own', label: 'Only in the headquarters' }, { id: 'partner', label: 'Also in the phone app' }]} />
    {i.partner ? <>
      <p className="hq-copy">The number stays in the WhatsApp Business phone app and is connected through a Meta partner. The partner needs the address below and your verify token, and sets them for this number only. The app secret can stay empty.</p>
      {key ? <Copy label="Secret address for the partner" value={`${url}/${key}`} /> : <div className="hq-row wrap"><span className="hq-copy dim">The secret address is saved and not shown again.</span><Btn small run={() => partner(true)}>Make a new address</Btn></div>}
      <p className="hq-copy dim">Ask the partner to subscribe to messages, smb_message_echoes, smb_app_state_sync and history.</p>
    </> : <><Copy label="Webhook URL" value={url} /><p className="hq-copy dim">In the Meta app open WhatsApp &gt; Configuration, enter this URL with your verify token, and subscribe to messages and account_update. A number that is already on WhatsApp would have to be deleted there first, so choose “Also in the phone app” to keep it.</p></>}
    {i.webhooks === 'missing' && <p className="hq-copy bad">Meta is not sending this account’s messages to the app. Check that the token has whatsapp_business_management, then connect again.</p>}
    {i.webhooks === 'elsewhere' && <p className="hq-copy bad">Meta delivers this number’s messages to another address, so they do not arrive here. {i.partner ? 'The partner has to set the secret address for this number.' : 'Enter the webhook URL above in the Meta app.'}</p>}
    {on && (!i.webhooks || i.webhooks === 'unknown') && <p className="hq-copy warn">Add the WhatsApp Business Account ID and press Test connection, so message delivery is switched on.</p>}
    {on && !i.lastEvent && <p className="hq-copy warn">No message has arrived yet. Send one to the number to prove delivery works.</p>}
    {on && i.phoneApp && <p className="hq-copy dim">{i.phoneApp === 'yes' ? 'This number also works in the WhatsApp Business phone app. Open the app there at least once a week: after about 14 days unopened, Meta ends the connection.' : 'This number is not used in the phone app.'}</p>}
    {on && i.phoneApp === 'yes' && (i.importAsked
      ? <p className="hq-copy">{i.importProgress === 'declined' ? 'Chat history was not shared from the phone app, so only new messages appear here.' : n >= 100 ? 'The chats of the last six months have arrived.' : `Chats are arriving from the phone app${n ? `: ${n}%` : ''}. Keep the app open on the phone.`}</p>
      : <div className="hq-row wrap"><span className="hq-copy">Bring over the phone app’s contacts and up to six months of chats. Meta allows this once, within 24 hours of connecting.</span><Btn small disabled={i.webhooks !== 'subscribed'} run={async () => { const r = await act<{ message: string }>('whatsapp.import', {}); if (r) toast('ok', r.message); }}>Bring over chats</Btn></div>)}
  </>;
}

const NUMS = [['delayPaymentHours', 'Payment not finished or confirmed after, hours'], ['delayNewHours', 'Under review longer than, hours'], ['delayInProgressHours', 'In progress longer than, hours, when no date is set'], ['dueSoonHours', 'Show as due soon before the expected date, hours'], ['replyMinutes', 'WhatsApp reply target, minutes'], ['lowStock', 'Limited products: almost sold out at or below'], ['historyDays', 'Read orders back this far, days']] as const;
const SLUGS = [['payment_pending', 'Awaiting payment', 'awaiting_payment'], ['waiting_for_payment_confirmation', 'Payment to confirm', 'awaiting_payment'], ['payment_failed', 'Payment failed', 'awaiting_payment'], ['under_review', 'Under review · مراجعة طلب', 'new'], ['in_progress', 'In progress · قيد التنفيذ', 'in_progress'], ['completed', 'Completed · تم التنفيذ', 'completed'], ['shipped', 'Shipped (not used for digital products)', 'completed'], ['delivering', 'Out for delivery (not used)', 'completed'], ['delivered', 'Delivered', 'completed'], ['canceled', 'Cancelled', 'cancelled'], ['restoring', 'Return in progress', 'refunded'], ['restored', 'Returned', 'refunded']];
const STAGES = [['awaiting_payment', 'Awaiting payment'], ['new', 'Under review'], ['in_progress', 'In progress'], ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['refunded', 'Refunded']];
function Rules({ d }: { d: Data }) {
  const { act, toast } = useHq(), s = d.settings, done = (r: unknown) => { if (r !== undefined) toast('ok', 'Saved. The agents checked everything again with the new rules.'); return undefined; };
  return <>
    <Card title="When the agents open a task"><Form label="Save rules" onSave={(v) => act('settings.save', { ...Object.fromEntries(NUMS.map(([k]) => [k, Number(v[k])])), websiteUrl: v.websiteUrl.trim() }).then(done)}>
      <div className="hq-grid">{NUMS.map(([k, l]) => <Field key={k} label={l}><input name={k} type="number" min={k === 'lowStock' ? 0 : k === 'historyDays' ? 30 : 1} max={k === 'historyDays' ? 1095 : undefined} defaultValue={s[k]} required /></Field>)}<Field label="Website to watch" hint="Checked about once a minute while the headquarters is open"><input name="websiteUrl" type="url" placeholder="https://" defaultValue={s.websiteUrl} /></Field></div></Form></Card>
    <Card title="How Salla statuses are read"><p className="hq-copy">If your store uses a status differently, change the stage it belongs to here.</p><Form label="Save mapping" onSave={(v) => act('settings.save', { stageOverrides: Object.fromEntries(SLUGS.filter(([k, , def]) => v[k] !== def).map(([k]) => [k, v[k]])) }).then(done)}><div className="hq-grid">{SLUGS.map(([k, l, def]) => <Field key={k} label={l}><select name={k} defaultValue={s.stageOverrides[k] ?? def}>{STAGES.map(([id, t]) => <option key={id} value={id}>{t}</option>)}</select></Field>)}</div></Form></Card>
  </>;
}

function People({ d }: { d: Data }) {
  const { act, toast, state } = useHq(), users = d.users as { id: string; email: string; name: string; role: string; active: boolean }[], emps = d.employees as { id: string; user_id: string | null }[];
  const [reset, setReset] = useState<string | null>(null), target = users.find((u) => u.id === reset);
  return <>
    <Card title="Accounts"><div className="hq-scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Access</th></tr></thead><tbody>{users.map((u) => { const me = u.email === state.user.email; return <tr key={u.id}><td dir="auto">{u.name}</td><td>{u.email}</td><td><select aria-label={`Role of ${u.name}`} value={u.role} disabled={me} onChange={(e) => act('user.update', { id: u.id, role: e.target.value }).then(() => state && toast('ok', 'Role changed.'))}>{ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select></td><td>{me ? 'You' : <span className="hq-row"><Btn small run={() => act('user.update', { id: u.id, active: !u.active })}>{u.active ? 'Turn off' : 'Turn on'}</Btn><Btn small kind="ghost" run={() => setReset(reset === u.id ? null : u.id)}>New password</Btn></span>}</td></tr>; })}</tbody></table></div>
      {target && <Form label={`Set password for ${target.name}`} kind="soft" className="row" onSave={async (v) => { const r = await act('user.password', { id: target.id, password: v.password }); if (r !== undefined) { toast('ok', 'Password changed. They were signed out everywhere.'); setReset(null); } return r; }}><Field label="New password" hint="At least 10 characters"><input name="password" type="password" minLength={10} required autoComplete="new-password" /></Field></Form>}</Card>
    <Card title="Add a person"><Form label="Create account" onSave={async (v) => { const r = await act('user.add', v); if (r !== undefined) toast('ok', 'Account created. Give them the password in person.'); return r; }}><div className="hq-grid"><Field label="Name"><input name="name" required maxLength={80} /></Field><Field label="Email"><input name="email" type="email" required autoComplete="off" /></Field><Field label="Role"><select name="role" defaultValue="support">{ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select></Field><Field label="First password" hint="At least 10 characters"><input name="password" type="password" minLength={10} required autoComplete="new-password" /></Field></div></Form></Card>
    <Card title="Who is who in the building"><p className="hq-copy">Link an account to a position and the character comes online when that person signs in.</p><div className="hq-grid">{ROSTER.filter((r) => r.kind === 'person').map((r) => <Field key={r.id} label={r.role}><select value={emps.find((e) => e.id === r.id)?.user_id ?? ''} onChange={(e) => act('employee.link', { id: r.id, userId: e.target.value || null })}><option value="">Nobody</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>)}</div></Card>
    <Card title="What each role can do"><div className="hq-scroll"><table><tbody>{ROLES.map((r) => <tr key={r.id}><th>{r.label}</th><td>{r.id === 'owner' ? 'Everything' : ROLE_PERMISSIONS[r.id].map((p) => PERM[p]).join(', ')}</td></tr>)}</tbody></table></div></Card>
  </>;
}
const PERM: Record<string, string> = { 'orders.read': 'see orders', 'orders.customers': 'see customer details', 'orders.write': 'request order changes', 'whatsapp.read': 'see conversations', 'whatsapp.reply': 'reply to customers', 'social.read': 'see TikTok results', 'finance.read': 'see finance', 'finance.write': 'record expenses', 'tasks.read': 'see tasks', 'tasks.write': 'work on tasks', 'approvals.decide': 'approve', 'reports.read': 'read reports', 'meetings.run': 'run meetings', 'it.read': 'see systems', 'audit.read': 'read the audit log', 'settings.manage': 'change settings' };

const ACCENT_NAMES = { violet: 'Violet', teal: 'Teal', amber: 'Amber', rose: 'Rose', blue: 'Blue' };
/** Name, look and description of this company. The description also tells the assistant and reply drafts what the company does. */
function Company({ d }: { d: Data }) {
  const { act, toast, state } = useHq(), c = d.company, done = (r: unknown, text: string) => { if (r !== undefined) toast('ok', text); };
  const upload = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 400_000) return toast('error', 'The logo is larger than 400 KB.');
    const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f); });
    done(await act('company.save', { logo: url.slice(url.indexOf(',') + 1) }), 'The new logo is in place.');
  };
  return (
    <Card title="Your company">
      <div className="hq-brandrow">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={markOf(state)} alt="" className="hq-brandmark" />
        <label className="hq-btn soft">Change logo<input type="file" accept="image/png,image/jpeg,image/webp" className="sr" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} /></label>
        {c.logo && <Btn kind="ghost" run={async () => done(await act('company.save', { logo: null }), 'Back to the standard logo.')}>Remove logo</Btn>}</div>
      <Form label="Save company" reset={false} onSave={async (v) => { const r = await act('company.save', v); done(r === undefined ? r : true, 'Saved.'); return r; }}>
        <div className="hq-grid"><Field label="Name"><input name="name" dir="auto" required maxLength={60} defaultValue={c.name} /></Field><Field label="Name in Arabic" hint="Used in Arabic reply drafts"><input name="nameAr" dir="auto" maxLength={60} defaultValue={c.nameAr ?? ''} /></Field>
          <Field label="Colour"><select name="accent" defaultValue={c.accent}>{Object.entries(ACCENT_NAMES).map(([id, l]) => <option key={id} value={id}>{l}</option>)}</select></Field></div>
        <Field label="What the company does" hint="The assistant and reply drafts read this. Leave out anything a customer should not hear."><textarea name="about" dir="auto" rows={3} maxLength={400} defaultValue={c.about} /></Field></Form>
    </Card>
  );
}
function Ai({ d }: { d: Data }) {
  const { act, toast } = useHq(), h = d.aiHealth;
  return <>
    <Company d={d} />
    <Card title="AI" aside={<Tag tone={!d.aiReady ? 'warn' : h && !h.ok ? 'bad' : 'ok'}>{!d.aiReady ? 'Off' : h && !h.ok ? 'Failing' : 'On'}</Tag>}><p className="hq-copy">{d.aiReady ? 'AI writes report summaries, reply drafts, task recommendations and answers in the meeting room.' : 'Set ANTHROPIC_API_KEY on the server to turn it on. Until then reports have no written summary, reply drafts use a template, and the assistant answers a fixed set of questions straight from the records.'}</p><ul className="hq-list"><li>It never sends a message, changes an order, or approves anything.</li><li>A customer’s stored phone number is never sent to it. Customer names and messages are sent only when someone asks for a reply draft, a recommendation, or who is waiting.</li><li>HQ_AI=off turns it off without removing the key.</li></ul>{d.aiReady && <>{h ? <p className={`hq-copy ${h.ok ? 'dim' : 'bad'}`}>{h.ok ? `Last answered ${ago(h.at)}.` : `Last call failed ${ago(h.at)}. ${h.error}`}</p> : <p className="hq-copy dim">It has not been used yet.</p>}<Btn run={async () => { const r = await act<{ message: string }>('ai.test'); if (r) toast('ok', r.message); }}>Test the connection</Btn></>}</Card>
  </>;
}
export const NOTIFY_KEY = 'hq-notify';
function Notify() {
  const { toast } = useHq(), [on, setOn] = useState(false);
  useEffect(() => setOn(localStorage.getItem(NOTIFY_KEY) === '1' && Notification?.permission === 'granted'), []);
  return <Card title="Notifications on this device"><p className="hq-copy">New approvals and urgent tasks always appear inside the headquarters. You can also get a system notification while this tab is open in the background.</p><Btn kind={on ? 'soft' : 'main'} run={async () => { if (on) { localStorage.removeItem(NOTIFY_KEY); setOn(false); return; } if (!('Notification' in window)) return toast('error', 'This browser has no notifications.'); if ((await Notification.requestPermission()) !== 'granted') return toast('error', 'The browser did not allow notifications.'); localStorage.setItem(NOTIFY_KEY, '1'); setOn(true); toast('ok', 'Notifications are on.'); }}>{on ? 'Turn off' : 'Turn on'}</Btn></Card>;
}
function Account() {
  const { state, act, toast } = useHq(), [ask, setAsk] = useState(false), to = state.workspace === 'demo' ? 'live' : 'demo';
  const sw = async () => { if ((await act('workspace.switch', { to })) !== undefined) location.assign('/hq'); };
  return <>
    <Card title={state.user.name}><p className="hq-copy">{state.user.email} · {ROLES.find((r) => r.id === state.user.role)?.label}</p>
      <Form label="Change password" kind="soft" onSave={async (v) => { if (v.next !== v.again) { toast('error', 'The two new passwords are not the same.'); return undefined; } const r = await act('account.password', { current: v.current, next: v.next }); if (r !== undefined) toast('ok', 'Password changed. Other devices were signed out.'); return r; }}><div className="hq-grid"><Field label="Current password"><input name="current" type="password" required autoComplete="current-password" /></Field><Field label="New password" hint="At least 10 characters"><input name="next" type="password" minLength={10} required autoComplete="new-password" /></Field><Field label="New password again"><input name="again" type="password" minLength={10} required autoComplete="new-password" /></Field></div></Form></Card>
    <Card title="Workspace"><p className="hq-copy">You are in the {state.workspace} workspace. {to === 'demo' ? 'The demo workspace holds generated data in the same offices, kept apart from the real company.' : 'The live workspace only shows data from your own connected accounts.'}</p>
      <div className="hq-row wrap"><Btn kind="main" run={sw}>Switch to {to}</Btn>{state.workspace === 'demo' && state.user.role === 'owner' && (ask ? <><Btn kind="danger" run={() => act('demo.reset', { seed: true }).then(() => setAsk(false))}>Replace all demo data</Btn><Btn kind="ghost" run={() => setAsk(false)}>Cancel</Btn></> : <Btn run={() => setAsk(true)}>Reset demo data</Btn>)}</div></Card>
  </>;
}
