// Shows alerts, also when the headquarters is closed, and opens the right place when one is tapped. It stores nothing and never touches the pages.
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data?.json() ?? {}; } catch { /* not ours */ }
  const tag = String(m.tag ?? 'hq');
  // Browsers take the permission away when a message shows nothing, so something is always shown.
  e.waitUntil(self.registration.showNotification(String(m.title ?? 'Headquarters'), { body: String(m.body ?? 'Open the headquarters to see what is new.'), icon: '/hq/icon-192.png', tag, renotify: true, data: { to: String(m.to ?? 'alerts') } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const to = String(e.notification.data?.to ?? '');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
    const w = all.find((c) => new URL(c.url).pathname.startsWith('/hq'));
    return w ? w.focus().then((c) => c.postMessage({ to })) : self.clients.openWindow(`/hq/${to}`);
  }));
});
