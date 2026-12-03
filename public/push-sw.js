/*
 * Push handlers, imported into the Workbox service worker (vite.config.js
 * workbox.importScripts). Study reminders, SPEC §12.1.
 */

// iOS revokes the subscription of an app that receives a push and shows nothing,
// so a notification is always shown, with fallback text if the payload is unreadable.
self.addEventListener('push', (event) => {
  let data;
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Hashi', {
      body: data.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      // One reminder in the notification centre. Without renotify Chromium replaces
      // a reminder still listed there silently, with no banner (Windows).
      tag: 'study-reminder',
      renotify: true,
      data: { url: new URL(data.url || '/', self.registration.scope).href },
    }),
  );
});

// A click focuses the open app, or opens it at the link
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || self.registration.scope;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((c) => c.url.startsWith(self.registration.scope));
      if (open) await open.focus();
      else await self.clients.openWindow(url);
    })(),
  );
});
