// A server with the session routes, a fake CMA client and the memory store, for route tests.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSampleMemory } from '../../sample.js';
import { createServer } from '../../server.js';
import { createMemoryStore } from '../../store.js';

export const T0 = Date.parse('2026-12-10T01:00:00Z');
export const baseConfig = {
  publicBaseUrl: 'https://app.example.com', authMode: 'cognito', region: 'ap-northeast-2', webSearchRegion: 'ap-northeast-1',
  allowedModels: ['opus', 'sonnet', 'haiku'], allowedModes: ['ask', 'auto', 'bypass'], dailySessionLimit: 30,
};

// The memory calls answer like CMA does, from stores kept in this process (sample.js).
export function fakeCma(script = {}) {
  const calls = [];
  let count = 0;
  const { write: _write, ...memory } = createSampleMemory({ now: () => T0 });
  const run = (name, fallback) => async (...args) => {
    calls.push([name, ...args]);
    if (script[name]) return script[name](...args);
    return typeof fallback === 'function' ? fallback(...args) : fallback;
  };
  return {
    calls,
    createSession: run('createSession', () => ({ id: `sesn_${(count += 1)}`, status: 'idle' })),
    getSession: run('getSession', { status: 'idle' }),
    updateTools: run('updateTools'),
    deleteSession: run('deleteSession'),
    send: run('send'),
    listEvents: run('listEvents', []),
    ...Object.fromEntries(Object.entries(memory).map(([name, method]) => [name, run(name, method)])),
    stream(...args) {
      calls.push(['stream', ...args]);
      return script.stream ? script.stream(...args) : (async function* () {})();
    },
  };
}

export async function start(t, { config = {}, stream, cma = fakeCma(stream ? { stream } : {}), store = createMemoryStore(), files = null, skills = null } = {}) {
  const logs = [];
  const server = createServer({
    config: { ...baseConfig, ...config },
    auth: { userFromRequest: (req) => { const m = /u=(\w+)/.exec(req.headers.cookie ?? ''); return m ? { sub: m[1], username: m[1] } : null; } },
    store, cma, files, skills,
    log: { info: () => {}, warn: (...a) => logs.push(a), error: (...a) => logs.push(a) },
    staticDir: mkdtempSync(join(tmpdir(), 'cma-s-')),
    now: () => T0,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (user, method, path, body) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { cookie: `u=${user}`, 'x-cma-desk': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { server, cma, store, logs, call, base };
}

export async function withSession(t, options) {
  const s = await start(t, options);
  const created = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(created.status, 201);
  s.id = created.body.id;
  s.cma.calls.length = 0;
  return s;
}
