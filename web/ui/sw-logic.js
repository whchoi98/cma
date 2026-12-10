// What the service worker decides, as functions that can be tested without a browser. The
// worker keeps the frame of the app (page, script, stylesheet, fonts, icons) and nothing
// else: no API answer, no stream, nothing of a conversation.

const NEVER = ['/api/', '/auth/', '/healthz'];
const ASSETS = ['/assets/', '/icons/'];

// 'shell' for opening the app, 'asset' for a file of the frame, null for everything the
// worker leaves to the browser: the API with its event stream, the login, any request
// that is not a GET, another origin.
export function shouldHandle(request, origin) {
  if (request?.method !== 'GET') return null;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  if (origin && url.origin !== origin) return null;
  if (NEVER.some((prefix) => url.pathname.startsWith(prefix))) return null;
  if (request.mode === 'navigate') return 'shell';
  if (ASSETS.some((prefix) => url.pathname.startsWith(prefix))) return 'asset';
  return null;
}

export const cacheName = (version) => `cmad-${version}`;

// install: every file of the frame, or none (addAll fails as a whole).
export async function precache(caches, version, files) {
  const cache = await caches.open(cacheName(version));
  await cache.addAll(files);
}

// activate: the caches of other versions go.
export async function cleanCaches(caches, version) {
  const current = cacheName(version);
  const names = await caches.keys();
  await Promise.all(names.filter((name) => name !== current).map((name) => caches.delete(name)));
}

// The answer for a request shouldHandle took. An asset comes from the cache first (its name
// carries its content hash). The shell comes from the network, so a new version is seen at
// once; when the network fails or the server is down, the cached page of this version
// opens instead and shows that it is offline.
export async function respond(kind, request, { caches, fetch, version }) {
  const cache = await caches.open(cacheName(version));
  if (kind === 'asset') {
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  }
  let response;
  try {
    response = await fetch(request);
    if (response.status < 500) return response;
  } catch (error) {
    const shell = await cache.match('/');
    if (shell) return shell;
    throw error;
  }
  return (await cache.match('/')) ?? response;
}

// The page asks a waiting worker to take over with this message, and only with this one.
export const wantsSkip = (data) => data?.type === 'SKIP_WAITING';
