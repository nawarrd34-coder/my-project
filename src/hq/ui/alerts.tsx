'use client';
import { useEffect, useState } from 'react';
import type { Item, Kind, notificationsView } from '../core/notifications';
import { ago, deviceNotifyReady, NOTIFY_KEY, useHq, useLive } from './client';
import { Btn, Card, Empty, Field, Icon, Tabs, Tag, type IconName } from './kit';

type Data = Awaited<ReturnType<typeof notificationsView>>;
export const KIND_ICON: Record<Kind, IconName> = { approval: 'ok', new_order: 'salla', unanswered: 'whatsapp', late: 'clock', low_stock: 'alert', system: 'it', report: 'reports' };
const KIND: Record<Kind, [string, string]> = {
  approval: ['Waiting for your approval', 'Order changes, refunds, complaints and anything the team asks you to decide'], new_order: ['New orders', 'An order arrives from Salla'], unanswered: ['Unanswered customers', 'A WhatsApp customer waits longer than your reply target'],
  late: ['Late orders and tasks', 'An order or task passes its date, or a payment waits to be confirmed'], low_stock: ['Low stock', 'A product with a limited quantity is almost or fully sold out'], system: ['System problems', 'Salla, WhatsApp, TikTok or the website stops working'], report: ['Reports', 'A daily, weekly or monthly report is ready'],
};

export function NotificationRow({ n }: { n: Item }) {
  const { act, go } = useHq();
  return <button type="button" className={`hq-note ${n.read || n.done ? '' : 'new'} ${n.done ? 'done' : ''} ${n.urgent ? 'urgent' : ''}`} onClick={() => { if (!n.read) void act('notifications.read', { ids: n.ids }); go(n.to); }}>
    <Icon n={KIND_ICON[n.kind]} s={20} /><span><b dir="auto">{n.title}</b>{n.detail && <small dir="auto">{n.detail}</small>}</span><time>{n.done ? 'Settled' : ago(n.at)}</time></button>;
}
export function AlertsView() {
  const { act, go } = useHq(), { data, error } = useLive<Data>('notifications', ['notifications', 'tasks']), [show, setShow] = useState<'open' | 'all'>('open');
  if (!data) return error ? <Empty>{error}</Empty> : <div className="hq-skeleton"><i /><i /></div>;
  const list = data.items.filter((x) => show === 'all' || !x.done), off = data.kinds.filter((k) => data.prefs.kinds[k] === 'off');
  return <>
    <div className="hq-row between wrap"><Tabs label="Notifications" value={show} set={setShow} items={[{ id: 'open', label: 'Open', n: data.unread }, { id: 'all', label: 'Everything' }]} />
      <div className="hq-row"><Btn small disabled={!data.items.some((x) => !x.read)} run={() => act('notifications.read')}>Mark all read</Btn><Btn small kind="ghost" icon="settings" run={() => go('settings?tab=notify')}>Choose</Btn></div></div>
    {list.length ? <div className="hq-notes">{list.map((n) => <NotificationRow key={n.ids[0]} n={n} />)}</div> : <Card><Empty>{show === 'open' ? 'Nothing needs your attention. New orders, waiting customers and decisions appear here.' : 'Nothing was announced in the last two weeks.'}</Empty></Card>}
    {off.length > 0 && <p className="hq-copy dim">You turned off: {off.map((k) => KIND[k][0].toLowerCase()).join(', ')}.</p>}
  </>;
}

/** In settings: what reaches this person, how loudly, and when not. */
export function NotifySettings() {
  const { act, toast } = useHq(), { data, error } = useLive<Data>('notifications', ['notifications']);
  if (!data) return <Empty>{error ?? 'Loading…'}</Empty>;
  const { quiet } = data.prefs, save = (i: unknown) => act('notifications.prefs', i).then((r) => { if (r !== undefined) toast('ok', 'Saved.'); });
  return <>
    <Card title="What you are told about"><p className="hq-copy">These choices are yours alone, and only cover what your role can open.</p>
      <ul className="hq-prefs">{data.kinds.map((k) => <li key={k}><Icon n={KIND_ICON[k]} s={20} /><span><b>{KIND[k][0]}</b><small>{KIND[k][1]}</small></span>
        <select aria-label={KIND[k][0]} value={data.prefs.kinds[k]} onChange={(e) => void save({ kinds: { [k]: e.target.value } })}><option value="alert">Alert me</option><option value="list">Only in the list</option><option value="off">Off</option></select></li>)}</ul></Card>
    <Card title="Quiet hours" aside={<Tag tone={quiet.on ? 'ok' : ''}>{quiet.on ? 'On' : 'Off'}</Tag>}><p className="hq-copy">No alerts between these times, Riyadh time. Everything still waits in the list.</p>
      <div className="hq-grid"><Field label="From"><input type="time" defaultValue={quiet.from} onBlur={(e) => { if (e.target.value && e.target.value !== quiet.from) void save({ quiet: { from: e.target.value } }); }} /></Field><Field label="Until"><input type="time" defaultValue={quiet.to} onBlur={(e) => { if (e.target.value && e.target.value !== quiet.to) void save({ quiet: { to: e.target.value } }); }} /></Field></div>
      <div className="hq-row"><Btn kind={quiet.on ? 'soft' : 'main'} run={() => save({ quiet: { on: !quiet.on } })}>{quiet.on ? 'Turn quiet hours off' : 'Turn quiet hours on'}</Btn></div></Card>
    <Device />
  </>;
}
function Device() {
  const { toast } = useHq(), [on, setOn] = useState(false), [can, setCan] = useState(true);
  useEffect(() => { setCan('Notification' in window); setOn(localStorage.getItem(NOTIFY_KEY) === '1' && 'Notification' in window && Notification.permission === 'granted'); }, []);
  const flip = async () => {
    if (on) { localStorage.removeItem(NOTIFY_KEY); setOn(false); return; }
    if ((await Notification.requestPermission()) !== 'granted') return toast('error', 'The browser did not allow notifications.');
    await deviceNotifyReady(); localStorage.setItem(NOTIFY_KEY, '1'); setOn(true); toast('ok', 'Notifications are on for this device.');
  };
  return <Card title="This device"><p className="hq-copy">Alerts always appear inside the headquarters. This device can also show them while the headquarters is open in the background. When it is fully closed nothing is sent yet, so open it to see what is new.</p>
    {can ? <div className="hq-row"><Btn kind={on ? 'soft' : 'main'} run={flip}>{on ? 'Turn off on this device' : 'Turn on for this device'}</Btn></div> : <p className="hq-copy warn">This browser has no notifications. On an iPhone, add the headquarters to the home screen first and open it from there.</p>}</Card>;
}
