// Service worker d'IA Master : reçoit les notifications push et ouvre la bonne page au clic.
// Il ne met rien en cache et ne change pas le fonctionnement hors ligne de l'app : il ne sert qu'aux notifications.
// Servi à la racine du site (/sw.js) pour couvrir toutes les pages.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** Chemin de l'app à ouvrir : toujours une page de ce site, jamais une adresse extérieure. */
function targetUrl(path) {
  const safe = typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : '/';
  return new URL(safe, self.location.origin).href;
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon: '/icons/ia-master-m-192.png',
    data: { url: targetUrl(data.url) },
  };
  // Même étiquette = la notification précédente est remplacée (et on prévient de nouveau).
  if (typeof data.tag === 'string' && data.tag) {
    options.tag = data.tag;
    options.renotify = true;
  }
  // Antoine est attendu : la notification reste jusqu'à ce qu'il la touche, vibre, et l'icône de l'app est marquée.
  const urgent = data.urgent === true;
  if (urgent) {
    options.requireInteraction = true;
    options.vibrate = [200, 100, 200];
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'IA Master';
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      // Pastille sur l'icône de l'app installée, quand le navigateur sait le faire (l'app y met le nombre à l'ouverture).
      urgent && self.navigator.setAppBadge ? self.navigator.setAppBadge().catch(() => {}) : null,
    ]),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = targetUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Un onglet ou une fenêtre de l'app est déjà ouvert : on le met au premier plan, sur la bonne page.
      const open = windows.find((w) => w.focused) || windows.find((w) => w.visibilityState === 'visible') || windows[0];
      if (open) {
        await open.focus().catch(() => {});
        if (open.url === url) return;
        // navigate() ne marche que sur une page contrôlée par ce service worker : sinon, on ouvre une nouvelle fenêtre.
        const moved = 'navigate' in open ? await open.navigate(url).catch(() => null) : null;
        if (!moved) await self.clients.openWindow(url);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
