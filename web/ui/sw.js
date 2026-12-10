// The service worker: listeners only; what they decide is in sw-logic.js. The build joins
// the two into one script and writes the version and the list of files in.
import { cleanCaches, precache, respond, shouldHandle, wantsSkip } from './sw-logic.js';

const VERSION = '%CMAD_VERSION%';
const PRECACHE = '%CMAD_PRECACHE%'.split(',');

self.addEventListener('install', (event) => {
  event.waitUntil(precache(caches, VERSION, PRECACHE));
});

// A first worker takes the open page at once. A later one waits until the page asks.
self.addEventListener('activate', (event) => {
  event.waitUntil(cleanCaches(caches, VERSION).then(() => self.clients.claim()));
});

self.addEventListener('message', (event) => {
  if (wantsSkip(event.data)) self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const kind = shouldHandle(event.request, self.location.origin);
  if (kind) event.respondWith(respond(kind, event.request, { caches, fetch: (request) => fetch(request), version: VERSION }));
});

// A notice brings the app to the front; it carries no link and nothing of a conversation.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => 'focus' in client);
      return open ? open.focus() : self.clients.openWindow('/');
    }),
  );
});
