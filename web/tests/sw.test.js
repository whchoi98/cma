import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, versionOf } from '../build-ui.mjs';
import { cacheName, cleanCaches, precache, respond, shouldHandle, wantsSkip } from '../ui/sw-logic.js';

const get = (path, mode = 'cors') => ({ method: 'GET', url: `https://x${path}`, mode });

// Cache Storage as far as the worker uses it. A cache maps a path to what was stored.
function fakeCaches(initial = {}) {
  const stores = new Map(Object.entries(initial).map(([name, entries]) => [name, new Map(Object.entries(entries))]));
  const pathOf = (request) => new URL(typeof request === 'string' ? request : request.url, 'https://x').pathname;
  return {
    stores,
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async addAll(paths) {
          for (const path of paths) store.set(path, new Response(`cached ${path}`));
        },
        match: async (request) => store.get(pathOf(request)),
        put: async (request, response) => void store.set(pathOf(request), response),
      };
    },
  };
}

test('never handles /api/, /auth/ or /healthz, including the SSE stream', () => {
  for (const u of ['/api/sessions', '/api/sessions/sesn_1/stream', '/api/sessions/sesn_1/files/chart.png', '/auth/callback?code=x', '/auth/login', '/healthz']) {
    assert.equal(shouldHandle({ method: 'GET', url: 'https://x' + u, mode: 'cors' }), null, u);
    assert.equal(shouldHandle({ method: 'GET', url: 'https://x' + u, mode: 'navigate' }), null, `${u} as a navigation`);
  }
});

test('never handles non-GET requests', () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
    assert.equal(shouldHandle({ method, url: 'https://x/', mode: 'navigate' }), null, method);
    assert.equal(shouldHandle({ method, url: 'https://x/assets/app-1.js', mode: 'cors' }), null, method);
  }
});

test('navigation is shell; /assets/ and /icons/ are asset', () => {
  assert.equal(shouldHandle(get('/', 'navigate')), 'shell');
  assert.equal(shouldHandle(get('/anything/else?x=1', 'navigate')), 'shell');
  assert.equal(shouldHandle(get('/assets/app-ABCD1234.js', 'cors')), 'asset');
  assert.equal(shouldHandle(get('/assets/CMADeskMono-Regular-ABCD1234.woff2', 'cors')), 'asset');
  assert.equal(shouldHandle(get('/icons/icon-192.png', 'no-cors')), 'asset');
});

test('other same-origin GETs are not handled', () => {
  for (const path of ['/manifest.webmanifest', '/sw.js', '/build.json', '/favicon.ico', '/', '/assetsx/a.js', '/api']) {
    assert.equal(shouldHandle(get(path, 'cors')), null, path);
  }
});

test('a request to another origin or with an unreadable address is not handled', () => {
  assert.equal(shouldHandle(get('/assets/app-1.js'), 'https://x'), 'asset');
  assert.equal(shouldHandle({ method: 'GET', url: 'https://elsewhere.example/assets/app-1.js', mode: 'cors' }, 'https://x'), null);
  assert.equal(shouldHandle({ method: 'GET', url: 'https://elsewhere.example/', mode: 'navigate' }, 'https://x'), null);
  assert.equal(shouldHandle({ method: 'GET', url: 'not an address', mode: 'cors' }), null);
  assert.equal(shouldHandle({}), null);
});

test('built sw.js carries the build version and the precache list', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'cmad-sw-'));
  try {
    const built = await build({ outDir });
    const worker = readFileSync(join(outDir, 'sw.js'), 'utf8');
    assert.ok(worker.includes(built.version), 'the version is written in');
    assert.doesNotMatch(worker, /%CMAD_[A-Z]+%/, 'no placeholder is left');
    assert.doesNotMatch(worker, /\bimport\b|\bexport\b/, 'one classic script');
    const assets = readdirSync(join(outDir, 'assets')).map((name) => `/assets/${name}`);
    const icons = readdirSync(join(outDir, 'icons')).map((name) => `/icons/${name}`);
    assert.deepEqual([...built.precache].sort(), ['/', ...assets, ...icons].sort());
    for (const path of built.precache) assert.ok(worker.includes(path), `${path} is in the list`);
    assert.ok(!built.precache.some((path) => /^\/(api|auth)\//.test(path)));
    assert.equal(JSON.parse(readFileSync(join(outDir, 'build.json'), 'utf8')).version, built.version);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('the version changes when an asset, the page, the worker, the manifest or an icon changes', () => {
  const parts = { assets: ['app-AAAA1111.js', 'app-BBBB2222.css'], html: '<html>', worker: 'worker', manifest: '{}', icons: [['icon-192.png', Buffer.from('one')]] };
  const base = versionOf(parts);
  assert.match(base, /^[0-9a-f]{12}$/);
  assert.equal(versionOf({ ...parts }), base, 'the same content gives the same version');
  const changes = [{ assets: ['app-CCCC3333.js', 'app-BBBB2222.css'] }, { html: '<html lang="en">' }, { worker: 'another worker' }, { manifest: '{"name":"x"}' }, { icons: [['icon-192.png', Buffer.from('two')]] }];
  for (const change of changes) assert.notEqual(versionOf({ ...parts, ...change }), base, Object.keys(change)[0]);
});

test('install puts every file of the list in the cache of this version', async () => {
  const caches = fakeCaches();
  await precache(caches, 'abc123', ['/', '/assets/app-1.js']);
  assert.equal(cacheName('abc123'), 'cmad-abc123');
  assert.deepEqual([...caches.stores.get('cmad-abc123').keys()], ['/', '/assets/app-1.js']);
});

test('activate deletes caches whose name is not the current version', async () => {
  const caches = fakeCaches({ 'cmad-old111': { '/': 'x' }, 'cmad-abc123': { '/': 'y' }, 'something-else': {} });
  await cleanCaches(caches, 'abc123');
  assert.deepEqual([...caches.stores.keys()], ['cmad-abc123']);
});

test('an asset comes from the cache and the network is not asked', async () => {
  const caches = fakeCaches({ 'cmad-v1': { '/assets/app-1.js': new Response('from cache') } });
  let asked = 0;
  const response = await respond('asset', new Request('https://x/assets/app-1.js'), { caches, version: 'v1', fetch: async () => ((asked += 1), new Response('from network')) });
  assert.equal(await response.text(), 'from cache');
  assert.equal(asked, 0);
});

test('an asset that is not cached is fetched and kept; a failed answer is not kept', async () => {
  const caches = fakeCaches();
  const fetched = await respond('asset', new Request('https://x/assets/app-2.js'), { caches, version: 'v1', fetch: async () => new Response('from network') });
  assert.equal(await fetched.text(), 'from network');
  assert.equal(await (await caches.stores.get('cmad-v1').get('/assets/app-2.js')).text(), 'from network', 'a copy is kept');
  const missing = await respond('asset', new Request('https://x/assets/gone.js'), { caches, version: 'v1', fetch: async () => new Response('no', { status: 404 }) });
  assert.equal(missing.status, 404);
  assert.equal(caches.stores.get('cmad-v1').has('/assets/gone.js'), false);
});

test('the shell comes from the network while it answers', async () => {
  const caches = fakeCaches({ 'cmad-v1': { '/': new Response('cached shell') } });
  const response = await respond('shell', new Request('https://x/'), { caches, version: 'v1', fetch: async () => new Response('fresh shell') });
  assert.equal(await response.text(), 'fresh shell');
  assert.equal(await caches.stores.get('cmad-v1').get('/').text(), 'cached shell', 'the cached shell stays the one of this version');
  const notFound = await respond('shell', new Request('https://x/nowhere'), { caches, version: 'v1', fetch: async () => new Response('no', { status: 404 }) });
  assert.equal(notFound.status, 404, 'an answer of the server is passed on');
});

test('the shell comes from the cache when the network fails or the server answers 5xx', async () => {
  const offline = async () => {
    throw new TypeError('Failed to fetch');
  };
  for (const fetch of [offline, async () => new Response('bad gateway', { status: 502 })]) {
    const caches = fakeCaches({ 'cmad-v1': { '/': new Response('cached shell') } });
    const response = await respond('shell', new Request('https://x/#/s/sesn_1'), { caches, version: 'v1', fetch });
    assert.equal(await response.text(), 'cached shell');
  }
});

test('without a cached shell the failure of the network is passed on', async () => {
  const caches = fakeCaches();
  const bad = await respond('shell', new Request('https://x/'), { caches, version: 'v1', fetch: async () => new Response('bad gateway', { status: 502 }) });
  assert.equal(bad.status, 502);
  await assert.rejects(
    respond('shell', new Request('https://x/'), {
      caches,
      version: 'v1',
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
    }),
    TypeError,
  );
});

test('only the SKIP_WAITING message asks to skip waiting', () => {
  assert.equal(wantsSkip({ type: 'SKIP_WAITING' }), true);
  for (const data of [undefined, null, 'SKIP_WAITING', {}, { type: 'skip_waiting' }, { type: 'OTHER' }]) assert.equal(wantsSkip(data), false);
});
