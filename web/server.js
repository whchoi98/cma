// The HTTP server: security headers, login routes, the /api gate, static files, shutdown.
// Feature routes are registered on the router by the register*Routes functions.
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { AuthError } from './auth.js';
import { publicCode } from './cma.js';
import { createUserMemory, registerMemoryRoutes } from './memory.js';
import { registerSessionRoutes } from './sessions.js';

const CSP = "default-src 'self'; img-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export const ERROR_STATUS = Object.freeze({
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid_request: 400,
  session_running: 409,
  conflict: 409,
  too_large: 413,
  daily_limit: 429,
  rate_limited: 429,
  upstream_error: 502,
  internal_error: 500,
});


// A request body is kept up to the limit of its route (BODY_LIMIT unless the route names
// one) and read without being kept for BODY_DRAIN more bytes, so the client gets an answer
// instead of a reset connection. Past that the connection is closed.
const BODY_LIMIT = 256 * 1024;
const BODY_DRAIN = 8 * 1024 * 1024;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
};

class HttpError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// ---------------------------------------------------------------- router

function matchParts(parts, segments) {
  const params = {};
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part === '*' && i === parts.length - 1) {
      // the rest of the path, as sent: the handler decodes it once
      const rest = segments.slice(i).join('/');
      if (!rest) return null;
      params['*'] = rest;
      return params;
    }
    if (i >= segments.length) return null;
    if (part.startsWith(':')) {
      let value;
      try {
        value = decodeURIComponent(segments[i]);
      } catch {
        return null;
      }
      if (!value) return null;
      params[part.slice(1)] = value;
    } else if (part !== segments[i]) {
      return null;
    }
  }
  return segments.length === parts.length ? params : null;
}

// Patterns take `:name` segments and a trailing `*`. A handler is `(ctx) => Promise<void>`.
// Options of a POST or PUT route: `limit`, the largest body in bytes (BODY_LIMIT when
// absent), and `body: 'raw'` for a body handed over as a Buffer instead of parsed JSON.
export function createRouter() {
  const routes = [];
  const add = (method) => (pattern, handler, options = {}) => {
    routes.push({ method, parts: pattern.split('/').slice(1), handler, options });
  };
  function match(method, pathname) {
    const segments = pathname.split('/').slice(1);
    for (const route of routes) {
      if (route.method !== method) continue;
      const params = matchParts(route.parts, segments);
      if (params) return { handler: route.handler, params, options: route.options };
    }
    return null;
  }
  return {
    get: add('GET'),
    post: add('POST'),
    put: add('PUT'),
    delete: add('DELETE'),
    match,
  };
}

// ---------------------------------------------------------------- helpers

function sendJson(res, status, value) {
  if (res.headersSent) return;
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendError(res, code) {
  const known = Object.hasOwn(ERROR_STATUS, code) ? code : 'internal_error';
  sendJson(res, ERROR_STATUS[known], { error: known });
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

// The bytes of the request body. A body over `limit` rejects with `tooLarge`.
function readBody(req, res, limit, tooLarge) {
  return new Promise((resolvePromise, reject) => {
    const declared = Number(req.headers['content-length']);
    if (declared > limit) {
      // answered without reading the body; one far over the limit is not read at all
      if (declared > limit + BODY_DRAIN) res.setHeader('Connection', 'close');
      return reject(new HttpError(tooLarge));
    }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else if (size > limit + BODY_DRAIN) req.destroy();
    });
    req.on('error', reject);
    req.on('close', () => { if (!req.complete) reject(new HttpError('invalid_request')); });
    req.on('end', () => (size > limit ? reject(new HttpError(tooLarge)) : resolvePromise(Buffer.concat(chunks))));
    return undefined;
  });
}

// The parsed JSON object of the request body ({} when there is none).
async function readJson(req, res, limit) {
  const bytes = await readBody(req, res, limit, 'invalid_request');
  if (bytes.length === 0) return {};
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new HttpError('invalid_request');
  }
}

// What a handler finds in ctx.body: nothing for GET and DELETE, the parsed JSON object for
// POST and PUT, or the bytes when the route asks for them.
function requestBody(req, res, options) {
  if (req.method !== 'POST' && req.method !== 'PUT') return undefined;
  const limit = options.limit ?? BODY_LIMIT;
  return options.body === 'raw' ? readBody(req, res, limit, 'too_large') : readJson(req, res, limit);
}

const LOGIN_FAILED_PAGE = `<!doctype html>
<html lang="ko">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CMA Desk</title>
<p>로그인하지 못했습니다. 로그인 시도가 10분을 넘었거나 다른 창에서 시작한 시도일 수 있습니다.</p>
<p><a href="/auth/login">다시 로그인</a></p>
</html>
`;

// ---------------------------------------------------------------- server

export function createServer({ config, auth, store, cma, files, skills, log, staticDir, routes, now = Date.now }) {
  const root = resolve(staticDir);
  const router = createRouter();
  const streams = new Set();
  const streamRegistry = {
    add(res) {
      streams.add(res);
      res.on('close', () => streams.delete(res));
    },
  };

  router.get('/api/me', async (ctx) => ctx.json(200, { sub: ctx.user.sub, username: ctx.user.username }));
  if (store && cma) {
    // memory across sessions, where the CMA client has the calls for it
    const memory = typeof cma.createMemoryStore === 'function' ? createUserMemory({ store, cma, log }) : null;
    registerSessionRoutes(router, { config, store, cma, files, memory, now, log });
    if (memory) registerMemoryRoutes(router, { memory, cma });
  }
  if (skills) {
    router.get('/api/skills', async (ctx) => {
      let list;
      try {
        list = await skills.list();
      } catch (error) {
        log.warn('s3_error', { path: ctx.pathname, error });
        return ctx.error('upstream_error');
      }
      return ctx.json(200, { skills: list });
    });
  }
  // extra routes: tests
  if (routes) routes(router, { config, auth, store, cma, files, skills, log });

  // A state-changing request must carry the app's header (a cross-site form cannot set it)
  // and, when the browser sends Origin, come from the app's own origin.
  function sameSite(req) {
    if (req.headers['x-cma-desk'] !== '1') return false;
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    if (origin === config.publicBaseUrl) return true;
    if (config.authMode === 'dev') {
      try {
        return LOCAL_HOSTS.has(new URL(origin).hostname);
      } catch {
        return false;
      }
    }
    return false;
  }

  async function serveFile(req, res, relative, cacheControl) {
    const path = resolve(join(root, relative));
    if (path !== root && !path.startsWith(root + sep)) return sendText(res, 404, 'not found');
    let info;
    try {
      info = await stat(path);
    } catch {
      return sendText(res, 404, 'not found');
    }
    if (!info.isFile()) return sendText(res, 404, 'not found');
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': info.size });
    if (req.method === 'HEAD') return res.end();
    await new Promise((done, fail) => {
      const stream = createReadStream(path);
      stream.on('error', fail);
      stream.on('end', done);
      res.on('close', done);
      stream.pipe(res);
    });
    return undefined;
  }

  // Static paths are a fixed set. Names under /assets and /icons may hold letters, digits,
  // dot, dash and underscore only, so nothing encoded or relative reaches the file system.
  function staticTarget(pathname) {
    if (pathname === '/') return ['index.html', 'no-cache'];
    if (pathname === '/sw.js') return ['sw.js', 'no-cache'];
    if (pathname === '/manifest.webmanifest') return ['manifest.webmanifest', 'no-cache'];
    const match = /^\/(assets|icons)\/(.+)$/.exec(pathname);
    if (!match) return null;
    const segments = match[2].split('/');
    if (!segments.every((segment) => /^[A-Za-z0-9._-]+$/.test(segment) && segment !== '.' && segment !== '..')) return null;
    return [join(match[1], ...segments), match[1] === 'assets' ? 'public, max-age=31536000, immutable' : 'public, max-age=86400'];
  }

  async function handleAuth(req, res, pathname) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && pathname === '/auth/login') {
      if (config.authMode === 'dev') {
        res.writeHead(302, { Location: '/' });
        return res.end();
      }
      const { location, setCookie } = auth.loginRedirect();
      res.writeHead(302, { Location: location, 'Set-Cookie': setCookie });
      return res.end();
    }
    if (req.method === 'GET' && pathname === '/auth/callback') {
      try {
        const { setCookie } = await auth.handleCallback(req);
        res.writeHead(302, { Location: '/', 'Set-Cookie': setCookie });
        return res.end();
      } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        log.warn('login_failed', { code: error.code });
        res.setHeader('Set-Cookie', auth.clearLoginCookie());
        return sendText(res, 400, LOGIN_FAILED_PAGE, 'text/html; charset=utf-8');
      }
    }
    if (req.method === 'POST' && pathname === '/auth/logout') {
      if (!sameSite(req)) return sendError(res, 'forbidden');
      const { location, setCookie } = auth.logout();
      res.setHeader('Set-Cookie', setCookie);
      return sendJson(res, 200, { location });
    }
    return sendText(res, 404, 'not found');
  }

  async function handleApi(req, res, pathname, query, state) {
    res.setHeader('Cache-Control', 'no-store');
    const user = auth.userFromRequest(req);
    if (!user) return sendError(res, 'unauthorized');
    state.user = user;
    const changes = req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE';
    if (changes && !sameSite(req)) return sendError(res, 'forbidden');
    const found = router.match(req.method, pathname);
    if (!found) return sendError(res, 'not_found');
    const ctx = {
      req,
      res,
      pathname,
      query,
      params: found.params,
      user,
      body: await requestBody(req, res, found.options),
      streams: streamRegistry,
      json: (status, value) => sendJson(res, status, value),
      error: (code) => sendError(res, code),
      empty: (status = 204) => { res.writeHead(status); res.end(); },
    };
    await found.handler(ctx);
    return undefined;
  }

  async function onRequest(req, res) {
    const started = Date.now();
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    let pathname = '';
    const state = { user: null };
    try {
      const url = new URL(req.url, 'http://local');
      pathname = url.pathname;
      const logged = pathname.startsWith('/api/') || pathname.startsWith('/auth/');
      if (logged) {
        res.on('finish', () => log.info('request', { method: req.method, path: pathname, status: res.statusCode, ms: Date.now() - started, user: state.user?.sub }));
      }

      if (pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) return sendText(res, 200, 'ok');
      if (pathname.startsWith('/auth/')) return await handleAuth(req, res, pathname);
      if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname, url.searchParams, state);

      const target = req.method === 'GET' || req.method === 'HEAD' ? staticTarget(pathname) : null;
      if (target) return await serveFile(req, res, target[0], target[1]);
      return sendText(res, 404, 'not found');
    } catch (error) {
      if (error instanceof HttpError) return sendError(res, error.code);
      if (error?.name === 'CmaError') {
        log.warn('cma_error', { path: pathname, code: error.code, status: error.status, message: error.message });
        return sendError(res, publicCode(error));
      }
      log.error('unhandled', { path: pathname, error });
      if (res.headersSent) return res.destroy();
      return sendError(res, 'internal_error');
    }
  }

  const server = http.createServer((req, res) => { onRequest(req, res); });
  // longer than the ALB idle timeout (120 s), so the ALB never reuses a closed connection
  server.keepAliveTimeout = 125000;
  server.headersTimeout = 130000;

  // Stops taking connections, tells open event streams to end, and closes what is left
  // after graceMs.
  server.shutdown = ({ graceMs = 25000 } = {}) => new Promise((done) => {
    const sweep = setInterval(() => server.closeIdleConnections(), 100);
    const force = setTimeout(() => server.closeAllConnections(), graceMs);
    server.close(() => {
      clearInterval(sweep);
      clearTimeout(force);
      done();
    });
    for (const res of streams) {
      try {
        res.write('event: end\ndata: {}\n\n');
        res.end();
      } catch {
        // the client is already gone
      }
    }
  });

  return server;
}
