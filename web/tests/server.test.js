import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, createRouter } from '../server.js';
import { AuthError } from '../auth.js';

const CSP = "default-src 'self'; img-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function staticDir() {
  const dir = mkdtempSync(join(tmpdir(), 'cma-static-'));
  mkdirSync(join(dir, 'assets'));
  mkdirSync(join(dir, 'icons'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>CMA Desk</title>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  writeFileSync(join(dir, 'assets', 'app.css'), 'body{}');
  writeFileSync(join(dir, 'icons', 'icon-192.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(dir, 'sw.js'), '// sw');
  writeFileSync(join(dir, 'manifest.webmanifest'), '{"name":"CMA Desk"}');
  writeFileSync(join(dir, '..', 'secret-outside.txt'), 'outside');
  return dir;
}

const fakeAuth = (overrides = {}) => ({
  userFromRequest: (req) => (String(req.headers.cookie ?? '').includes('cmad_session=ok') ? { sub: 'u1', username: 'demo' } : null),
  loginRedirect: () => ({ location: 'https://login.example/oauth2/authorize?x=1', setCookie: ['cmad_login=l; Max-Age=600; HttpOnly; Secure; SameSite=Lax; Path=/'] }),
  handleCallback: async (req) => {
    if (req.url.includes('bad')) throw new AuthError('state_mismatch', 'secret detail');
    return { user: { sub: 'u1', username: 'demo' }, setCookie: ['cmad_session=ok; Max-Age=43200; HttpOnly; Secure; SameSite=Lax; Path=/', 'cmad_login=; Max-Age=0; HttpOnly; Secure; SameSite=Lax; Path=/'] };
  },
  logout: () => ({ location: 'https://login.example/logout', setCookie: ['cmad_session=; Max-Age=0; HttpOnly; Secure; SameSite=Lax; Path=/'] }),
  clearLoginCookie: () => ['cmad_login=; Max-Age=0; HttpOnly; Secure; SameSite=Lax; Path=/'],
  ...overrides,
});

async function start(options = {}) {
  const logs = [];
  const log = { info: (event, fields) => logs.push(['info', event, fields]), warn: (event, fields) => logs.push(['warn', event, fields]), error: (event, fields) => logs.push(['error', event, fields]) };
  const server = createServer({
    config: { publicBaseUrl: 'https://app.example.com', authMode: 'cognito', ...options.config },
    auth: options.auth ?? fakeAuth(),
    store: null, cma: null, files: null, skills: null,
    log,
    staticDir: options.staticDir ?? staticDir(),
    routes: options.routes,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, logs, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

// A request whose path is sent as written (fetch would normalize dot segments).
function raw(base, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(base);
    const req = http.request({ host: url.hostname, port: url.port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const loggedIn = { cookie: 'cmad_session=ok' };
const api = { ...loggedIn, 'x-cma-desk': '1', 'content-type': 'application/json' };

test('GET /healthz answers 200 without login', async (t) => {
  const s = await start(); t.after(s.close);
  const res = await fetch(`${s.base}/healthz`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ok');
});

test('GET /api/me without a session answers 401 unauthorized', async (t) => {
  const s = await start(); t.after(s.close);
  const res = await fetch(`${s.base}/api/me`);
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'unauthorized' });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('GET /api/me with a session answers the user', async (t) => {
  const s = await start(); t.after(s.close);
  const res = await fetch(`${s.base}/api/me`, { headers: loggedIn });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { sub: 'u1', username: 'demo' });
});

test('POST under /api without X-CMA-Desk answers 403 forbidden', async (t) => {
  const s = await start(); t.after(s.close);
  for (const method of ['POST', 'DELETE']) {
    const res = await fetch(`${s.base}/api/anything`, { method, headers: loggedIn });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'forbidden' });
  }
});

test('POST under /api with a foreign Origin answers 403 forbidden', async (t) => {
  const s = await start(); t.after(s.close);
  const foreign = await fetch(`${s.base}/api/anything`, { method: 'POST', headers: { ...api, origin: 'https://evil.example' }, body: '{}' });
  assert.equal(foreign.status, 403);
  const own = await fetch(`${s.base}/api/anything`, { method: 'POST', headers: { ...api, origin: 'https://app.example.com' }, body: '{}' });
  assert.equal(own.status, 404);
  assert.deepEqual(await own.json(), { error: 'not_found' });
});

test('an unauthenticated POST under /api answers 401 before any other check', async (t) => {
  const s = await start(); t.after(s.close);
  const res = await fetch(`${s.base}/api/anything`, { method: 'POST', headers: { 'x-cma-desk': '1' }, body: '{}' });
  assert.equal(res.status, 401);
});

test('every response carries the CSP and nosniff headers', async (t) => {
  const s = await start(); t.after(s.close);
  for (const [path, init] of [['/healthz'], ['/api/me'], ['/'], ['/assets/app.js'], ['/nope'], ['/auth/login', { redirect: 'manual' }], ['/api/x', { method: 'POST' }]]) {
    const res = await fetch(`${s.base}${path}`, init);
    assert.equal(res.headers.get('content-security-policy'), CSP, path);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer', path);
  }
});

test('static shell, sw.js and manifest answer 200 without login and with no-cache', async (t) => {
  const s = await start(); t.after(s.close);
  const types = { '/': 'text/html; charset=utf-8', '/sw.js': 'text/javascript; charset=utf-8', '/manifest.webmanifest': 'application/manifest+json' };
  for (const [path, type] of Object.entries(types)) {
    const res = await fetch(`${s.base}${path}`);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cache-control'), 'no-cache', path);
    assert.equal(res.headers.get('content-type'), type, path);
  }
  assert.ok((await (await fetch(`${s.base}/`)).text()).includes('CMA Desk'));
});

test('the shell answers 304 when the ETag matches', async (t) => {
  const s = await start(); t.after(s.close);
  const first = await fetch(`${s.base}/`);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const second = await fetch(`${s.base}/`, { headers: { 'if-none-match': etag } });
  assert.equal(second.status, 304);
});

test('/assets/* answers with the immutable cache header', async (t) => {
  const s = await start(); t.after(s.close);
  const res = await fetch(`${s.base}/assets/app.js`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal((await fetch(`${s.base}/assets/app.css`)).headers.get('content-type'), 'text/css; charset=utf-8');
  const icon = await fetch(`${s.base}/icons/icon-192.png`);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  assert.equal(icon.headers.get('cache-control'), 'public, max-age=86400');
});

test('a path that escapes staticDir answers 404', async (t) => {
  const s = await start(); t.after(s.close);
  for (const path of ['/assets/..%2f..%2fpackage.json', '/assets/../../secret-outside.txt', '/assets/..%2fsecret-outside.txt', '/assets/%2e%2e/secret-outside.txt', '/assets/..\\secret-outside.txt', '/assets/a%00.js', '/assets/', '/assets', '/index.html/../../secret-outside.txt', '/assets/%zz']) {
    const res = await raw(s.base, path);
    assert.equal(res.status, 404, path);
    assert.equal(res.body.includes('outside'), false, path);
  }
});

test('an unhandled error answers 500 internal_error without the message', async (t) => {
  const s = await start({ auth: fakeAuth({ userFromRequest: () => { throw new Error('secret stack detail'); } }) }); t.after(s.close);
  const res = await fetch(`${s.base}/api/me`);
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { error: 'internal_error' });
  assert.equal(text.includes('secret'), false);
  assert.ok(s.logs.some(([level, event]) => level === 'error' && event === 'unhandled'));
});

test('a JSON body over 256 KiB answers 400 invalid_request', async (t) => {
  const s = await start({ routes: (router) => router.post('/api/echo', async (ctx) => ctx.json(200, ctx.body)) }); t.after(s.close);
  const big = await fetch(`${s.base}/api/echo`, { method: 'POST', headers: api, body: JSON.stringify({ text: 'x'.repeat(256 * 1024) }) });
  assert.equal(big.status, 400);
  assert.deepEqual(await big.json(), { error: 'invalid_request' });
  const ok = await fetch(`${s.base}/api/echo`, { method: 'POST', headers: api, body: JSON.stringify({ text: '안녕' }) });
  assert.deepEqual(await ok.json(), { text: '안녕' });
});

test('a body that is not a JSON object answers 400 invalid_request', async (t) => {
  const s = await start({ routes: (router) => router.post('/api/echo', async (ctx) => ctx.json(200, ctx.body)) }); t.after(s.close);
  for (const body of ['{not json', '[1,2]', '"text"', 'null']) {
    const res = await fetch(`${s.base}/api/echo`, { method: 'POST', headers: api, body });
    assert.equal(res.status, 400, body);
  }
  const empty = await fetch(`${s.base}/api/echo`, { method: 'POST', headers: api });
  assert.deepEqual(await empty.json(), {});
});

test('ctx.error answers the status of each code, and a thrown CmaError is mapped', async (t) => {
  const codes = { unauthorized: 401, forbidden: 403, not_found: 404, invalid_request: 400, session_running: 409, too_large: 413, daily_limit: 429, rate_limited: 429, upstream_error: 502, internal_error: 500 };
  const s = await start({ routes: (router) => {
    router.get('/api/fail/:code', async (ctx) => ctx.error(ctx.params.code));
    router.get('/api/throw/:code', async (ctx) => { throw Object.assign(new Error('arn detail'), { name: 'CmaError', code: ctx.params.code, status: 400 }); });
  } }); t.after(s.close);
  for (const [code, status] of Object.entries(codes)) {
    const res = await fetch(`${s.base}/api/fail/${code}`, { headers: loggedIn });
    assert.equal(res.status, status, code);
    assert.deepEqual(await res.json(), { error: code });
  }
  const mapped = { not_found: ['not_found', 404], rate_limited: ['rate_limited', 429], invalid: ['invalid_request', 400], forbidden: ['upstream_error', 502], upstream: ['upstream_error', 502] };
  for (const [code, [error, status]] of Object.entries(mapped)) {
    const res = await fetch(`${s.base}/api/throw/${code}`, { headers: loggedIn });
    assert.equal(res.status, status, code);
    assert.deepEqual(await res.json(), { error });
  }
});

test('login redirects to the login page, callback sets the session cookie and returns to /', async (t) => {
  const s = await start(); t.after(s.close);
  const login = await fetch(`${s.base}/auth/login`, { redirect: 'manual' });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), 'https://login.example/oauth2/authorize?x=1');
  assert.ok(login.headers.get('set-cookie').startsWith('cmad_login=l'));
  assert.equal(login.headers.get('cache-control'), 'no-store');

  const callback = await fetch(`${s.base}/auth/callback?code=c&state=s`, { redirect: 'manual' });
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/');
  assert.equal(callback.headers.getSetCookie().length, 2);

  const failed = await fetch(`${s.base}/auth/callback?bad=1`, { redirect: 'manual' });
  assert.equal(failed.status, 400);
  const text = await failed.text();
  assert.equal(text.includes('secret detail'), false);
  assert.ok(text.includes('/auth/login'));
  assert.ok(failed.headers.get('set-cookie').startsWith('cmad_login=;'));
  assert.ok(s.logs.some(([level, event, fields]) => level === 'warn' && event === 'login_failed' && fields.code === 'state_mismatch'));
});

test('logout answers the logout address and clears the cookie; a foreign Origin is refused', async (t) => {
  const s = await start(); t.after(s.close);
  const res = await fetch(`${s.base}/auth/logout`, { method: 'POST', headers: { 'x-cma-desk': '1' } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { location: 'https://login.example/logout' });
  assert.ok(res.headers.get('set-cookie').startsWith('cmad_session=;'));
  assert.equal((await fetch(`${s.base}/auth/logout`, { method: 'POST', headers: { 'x-cma-desk': '1', origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(`${s.base}/auth/logout`, { method: 'POST' })).status, 403);
  assert.equal((await fetch(`${s.base}/auth/logout`)).status, 404);
});

test('the request log has the path without the query string', async (t) => {
  const s = await start(); t.after(s.close);
  await fetch(`${s.base}/auth/callback?code=secret-code&state=s`, { redirect: 'manual' });
  await fetch(`${s.base}/healthz`);
  const requests = s.logs.filter(([, event]) => event === 'request');
  assert.equal(requests.length, 1);
  assert.equal(requests[0][2].path, '/auth/callback');
  assert.equal(JSON.stringify(s.logs).includes('secret-code'), false);
});

test('shutdown ends open event streams with an end event', async (t) => {
  const s = await start({ routes: (router) => router.get('/api/stream', async (ctx) => {
    ctx.res.writeHead(200, { 'content-type': 'text/event-stream' });
    ctx.res.write(': connected\n\n');
    ctx.streams.add(ctx.res);
    await new Promise((resolve) => ctx.res.on('close', resolve));
  }) });
  const res = await fetch(`${s.base}/api/stream`, { headers: loggedIn });
  const reader = res.body.getReader();
  await reader.read();
  const done = s.server.shutdown({ graceMs: 2000 });
  let text = '';
  for (;;) {
    const { value, done: finished } = await reader.read();
    if (finished) break;
    text += Buffer.from(value).toString();
  }
  assert.ok(text.includes('event: end'));
  await done;
  assert.equal(s.server.listening, false);
});

test('router matches named segments and a trailing wildcard', () => {
  const router = createRouter();
  const seen = [];
  router.get('/api/sessions/:id', async (ctx) => seen.push(['one', ctx.params]));
  router.get('/api/sessions/:id/files/*', async (ctx) => seen.push(['file', ctx.params]));
  router.delete('/api/sessions/:id', async (ctx) => seen.push(['delete', ctx.params]));
  assert.deepEqual(router.match('GET', '/api/sessions/sesn_1').params, { id: 'sesn_1' });
  assert.deepEqual(router.match('GET', '/api/sessions/sesn_1/files/a/b%20c.png').params, { id: 'sesn_1', '*': 'a/b%20c.png' });
  assert.deepEqual(router.match('GET', '/api/sessions/a%2Fb').params, { id: 'a/b' });
  assert.ok(router.match('DELETE', '/api/sessions/x'));
  assert.equal(router.match('POST', '/api/sessions/x'), null);
  assert.equal(router.match('GET', '/api/sessions'), null);
  assert.equal(router.match('GET', '/api/sessions/x/y'), null);
  assert.equal(router.match('GET', '/api/sessions/%zz'), null);
  assert.equal(router.match('GET', '/api/sessions/x/files/'), null);
});

test('a route may take a larger JSON body than the default', async (t) => {
  const s = await start({ routes: (router) => {
    router.post('/api/big', async (ctx) => ctx.json(200, { length: ctx.body.text.length }), { limit: 1024 * 1024 });
    router.post('/api/small', async (ctx) => ctx.json(200, {}));
  } }); t.after(s.close);
  const body = JSON.stringify({ text: 'x'.repeat(600_000) });
  const big = await fetch(`${s.base}/api/big`, { method: 'POST', headers: api, body });
  assert.deepEqual(await big.json(), { length: 600_000 });
  assert.equal((await fetch(`${s.base}/api/small`, { method: 'POST', headers: api, body })).status, 400);
  const over = await fetch(`${s.base}/api/big`, { method: 'POST', headers: api, body: JSON.stringify({ text: 'x'.repeat(1024 * 1024) }) });
  assert.equal(over.status, 400);
});

test('a PUT route with a raw body gets the bytes, needs the app header and answers 413 over its limit', async (t) => {
  const s = await start({ routes: (router) => {
    router.put('/api/blob/:name', async (ctx) => ctx.json(200, { name: ctx.params.name, size: ctx.body.length, first: ctx.body[0] ?? null }), { body: 'raw', limit: 16 });
  } }); t.after(s.close);
  const headers = { ...loggedIn, 'x-cma-desk': '1' };
  const ok = await fetch(`${s.base}/api/blob/a.bin`, { method: 'PUT', headers, body: Buffer.from([7, 8, 9]) });
  assert.deepEqual(await ok.json(), { name: 'a.bin', size: 3, first: 7 });
  const empty = await fetch(`${s.base}/api/blob/a.bin`, { method: 'PUT', headers });
  assert.deepEqual(await empty.json(), { name: 'a.bin', size: 0, first: null });
  assert.equal((await fetch(`${s.base}/api/blob/a.bin`, { method: 'PUT', headers: loggedIn, body: 'x' })).status, 403);
  assert.equal((await fetch(`${s.base}/api/blob/a.bin`, { method: 'PUT', headers: { 'x-cma-desk': '1' }, body: 'x' })).status, 401);
  const large = await fetch(`${s.base}/api/blob/a.bin`, { method: 'PUT', headers, body: Buffer.alloc(17) });
  assert.equal(large.status, 413);
  assert.deepEqual(await large.json(), { error: 'too_large' });
  // a body that does not say its length is cut off at the limit as well
  const chunks = async function* () { yield Buffer.alloc(10); yield Buffer.alloc(10); };
  const streamed = await fetch(`${s.base}/api/blob/a.bin`, { method: 'PUT', headers, body: chunks(), duplex: 'half' }).catch((error) => ({ status: error.cause?.code ?? 'failed' }));
  assert.equal(streamed.status, 413);
  assert.equal((await fetch(`${s.base}/api/blob/a.bin`, { method: 'POST', headers, body: 'x' })).status, 404);
});
