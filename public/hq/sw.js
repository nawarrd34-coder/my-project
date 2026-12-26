// Only shows notifications the open page asks for, and opens the right place when one is tapped. It stores nothing.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const to = String(e.notification.data?.to ?? '');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
    const w = all.find((c) => new URL(c.url).pathname.startsWith('/hq'));
    return w ? w.focus().then((c) => c.postMessage({ to })) : self.clients.openWindow(`/hq/${to}`);
  }));
});
