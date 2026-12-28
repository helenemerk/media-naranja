/* version 13 */
/* Shows the notifications of Media Naranja. It does nothing else. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch { /* empty message */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Media Naranja 🍊', { body: d.body || 'Something new is waiting for you.', tag: d.tag || 'ours', renotify: true, icon: 'icon-192.png' }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(a => a.length ? a[0].focus() : self.clients.openWindow('./')));
});
