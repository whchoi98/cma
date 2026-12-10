import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../server.js';
import { createMemoryStore } from '../store.js';
import { CmaError } from '../cma.js';
import { toolsForMode } from '../modes.js';

const T0 = Date.parse('2026-12-10T01:00:00Z');
const baseConfig = {
  publicBaseUrl: 'https://app.example.com', authMode: 'cognito', region: 'ap-northeast-2', webSearchRegion: 'ap-northeast-1',
  allowedModels: ['opus', 'sonnet', 'haiku'], allowedModes: ['ask', 'auto', 'bypass'], dailySessionLimit: 30,
};

function fakeCma(script = {}) {
  const calls = [];
  let count = 0;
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
  };
}

async function start(t, { config = {}, cma = fakeCma(), store = createMemoryStore() } = {}) {
  const logs = [];
  const server = createServer({
    config: { ...baseConfig, ...config },
    auth: { userFromRequest: (req) => { const m = /u=(\w+)/.exec(req.headers.cookie ?? ''); return m ? { sub: m[1], username: m[1] } : null; } },
    store, cma, files: null, skills: null,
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
  return { server, cma, store, logs, call };
}

async function withSession(t, options) {
  const s = await start(t, options);
  const created = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(created.status, 201);
  s.id = created.body.id;
  s.cma.calls.length = 0;
  return s;
}

test('config lists the allowed models and modes', async (t) => {
  const s = await start(t, { config: { allowedModels: ['haiku', 'opus'], allowedModes: ['ask', 'auto'] } });
  const res = await s.call('alice', 'GET', '/api/config');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.models, [{ key: 'opus', label: 'Opus 5.5', default: true }, { key: 'haiku', label: 'Haiku 5.5', default: false }]);
  assert.deepEqual(res.body.modes, ['ask', 'auto']);
  assert.deepEqual(res.body.askable, ['bash', 'write', 'edit', 'mcp:web']);
  assert.deepEqual(res.body.mcp, [{ name: 'seoul' }, { name: 'web' }]);
  assert.deepEqual(res.body.regions, { app: 'ap-northeast-2', webSearch: 'ap-northeast-1' });
  const all = await start(t);
  assert.deepEqual((await all.call('alice', 'GET', '/api/config')).body.models.filter((m) => m.default).map((m) => m.key), ['sonnet']);
});

test('a session of another user answers 404 and never calls cma', async (t) => {
  const s = await withSession(t);
  const routes = [
    ['GET', `/api/sessions/${s.id}`],
    ['GET', `/api/sessions/${s.id}/events`],
    ['POST', `/api/sessions/${s.id}/messages`, { text: 'hi' }],
    ['POST', `/api/sessions/${s.id}/confirm`, { toolUseId: 'sevt_1', result: 'allow' }],
    ['POST', `/api/sessions/${s.id}/interrupt`],
    ['POST', `/api/sessions/${s.id}/mode`, { mode: 'auto' }],
    ['DELETE', `/api/sessions/${s.id}`],
    ['GET', '/api/sessions/sesn_unknown'],
    ['GET', '/api/sessions/bad%20id'],
  ];
  for (const [method, path, body] of routes) {
    const res = await s.call('bob', method, path, body);
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.deepEqual(res.body, { error: 'not_found' });
  }
  assert.deepEqual(s.cma.calls, []);
  assert.deepEqual((await s.call('bob', 'GET', '/api/sessions')).body, { sessions: [] });
  assert.notEqual(await s.store.getSession('alice', s.id), null);
});

test('create rejects a model or mode outside the allowed lists with 400', async (t) => {
  const s = await start(t, { config: { allowedModels: ['sonnet'], allowedModes: ['ask'] } });
  for (const body of [{ model: 'opus', mode: 'ask' }, { model: 'sonnet', mode: 'bypass' }, { model: 'global.anthropic.claude-sonnet-5-5', mode: 'ask' }, { mode: 'ask' }, { model: 'sonnet' }, { model: 'sonnet', mode: 'ask', title: 5 }, {}]) {
    const res = await s.call('alice', 'POST', '/api/sessions', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(res.body, { error: 'invalid_request' });
  }
  assert.deepEqual(s.cma.calls, []);
});

test('create answers 429 daily_limit when the slot is refused, without calling cma', async (t) => {
  const s = await start(t, { config: { dailySessionLimit: 1 } });
  assert.equal((await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' })).status, 201);
  const res = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(res.status, 429);
  assert.deepEqual(res.body, { error: 'daily_limit' });
  assert.equal(s.cma.calls.filter((c) => c[0] === 'createSession').length, 1);
  assert.equal((await s.call('bob', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' })).status, 201);
});

test('create stores the owner record with model, mode and title', async (t) => {
  const s = await start(t);
  const res = await s.call('alice', 'POST', '/api/sessions', { model: 'haiku', mode: 'auto', title: `  ${'가'.repeat(250)}  ` });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { id: 'sesn_1', model: 'haiku', mode: 'auto', title: '가'.repeat(200) });
  assert.deepEqual(s.cma.calls[0], ['createSession', { model: 'global.anthropic.claude-haiku-5-5', tools: toolsForMode('auto'), title: '가'.repeat(200) }]);
  assert.deepEqual(await s.store.getSession('alice', 'sesn_1'), { id: 'sesn_1', title: '가'.repeat(200), model: 'haiku', mode: 'auto', allowTools: [], toolsDirty: false, createdAt: '2026-12-10T01:00:00.000Z' });
  const untitled = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(untitled.body.title, 'New session');
  assert.deepEqual((await s.call('alice', 'GET', '/api/sessions')).body.sessions.map((x) => [x.id, x.model, x.mode]).sort(), [['sesn_1', 'haiku', 'auto'], ['sesn_2', 'sonnet', 'ask']]);
});

test('create removes the cma session again when the owner record cannot be written', async (t) => {
  const store = createMemoryStore();
  store.putSession = async () => { throw new Error('ddb down'); };
  const s = await start(t, { store });
  const res = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(res.status, 500);
  assert.deepEqual(s.cma.calls.map((c) => c[0]), ['createSession', 'deleteSession']);
});

test('get answers the record with the status of the cma session', async (t) => {
  const s = await withSession(t, { cma: fakeCma({ getSession: () => ({ status: 'running', agent: { secret: 1 } }) }) });
  const res = await s.call('alice', 'GET', `/api/sessions/${s.id}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { id: s.id, title: 'New session', model: 'sonnet', mode: 'ask', allowTools: [], status: 'running' });
});

test('events answers every event without sent_by', async (t) => {
  const s = await withSession(t, { cma: fakeCma({ listEvents: () => [{ id: 'e1', type: 'user.message', sent_by: { arn: 'arn:x' }, content: [] }, { id: 'e2', type: 'agent.message' }] }) });
  const res = await s.call('alice', 'GET', `/api/sessions/${s.id}/events`);
  assert.deepEqual(res.body, { events: [{ id: 'e1', type: 'user.message', content: [] }, { id: 'e2', type: 'agent.message' }] });
});

test('message rejects empty text and text over 100000 characters', async (t) => {
  const s = await withSession(t);
  for (const body of [{}, { text: '' }, { text: '   \n' }, { text: 5 }, { text: 'x'.repeat(100001) }]) {
    assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, body)).status, 400);
  }
  assert.deepEqual(s.cma.calls, []);
  assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: 'x'.repeat(100000) })).status, 202);
});

test('message applies tools first when toolsDirty is set, then clears it', async (t) => {
  const s = await withSession(t);
  await s.store.updateSession('alice', s.id, { allowTools: ['bash'], toolsDirty: true });
  const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: '안녕하세요' });
  assert.equal(res.status, 202);
  assert.deepEqual(res.body, {});
  assert.deepEqual(s.cma.calls, [
    ['updateTools', s.id, toolsForMode('ask', ['bash'])],
    ['send', s.id, { type: 'user.message', content: [{ type: 'text', text: '안녕하세요' }] }],
  ]);
  assert.equal((await s.store.getSession('alice', s.id)).toolsDirty, false);
});

test('message still goes out when the tools cannot be updated because the session runs', async (t) => {
  const s = await withSession(t, { cma: fakeCma({ updateTools: () => { throw new CmaError('invalid', 400, 'Cannot update agent while session is running'); } }) });
  await s.store.updateSession('alice', s.id, { allowTools: ['bash'], toolsDirty: true });
  assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: 'hi' })).status, 202);
  assert.deepEqual(s.cma.calls.map((c) => c[0]), ['updateTools', 'send']);
  assert.equal((await s.store.getSession('alice', s.id)).toolsDirty, true);
});

test('message does not call updateTools when toolsDirty is false', async (t) => {
  const s = await withSession(t);
  await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: 'hi' });
  assert.deepEqual(s.cma.calls.map((c) => c[0]), ['send']);
});

test('first message sets the title to its first 60 characters', async (t) => {
  const s = await withSession(t);
  await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: `강남역  지금\n혼잡도를 알려 주세요 ${'가'.repeat(80)}` });
  const title = (await s.store.getSession('alice', s.id)).title;
  assert.equal(title, `강남역 지금 혼잡도를 알려 주세요 ${'가'.repeat(80)}`.slice(0, 60));
  await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: '두 번째 메시지' });
  assert.equal((await s.store.getSession('alice', s.id)).title, title);
});

test('a failed send leaves the title as it was', async (t) => {
  const s = await withSession(t, { cma: fakeCma({ send: () => { throw new CmaError('upstream', 500, 'boom'); } }) });
  assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: 'hi' })).status, 502);
  assert.equal((await s.store.getSession('alice', s.id)).title, 'New session');
});

test('confirm with remember stores the tool key and sends allow', async (t) => {
  const s = await withSession(t);
  const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/confirm`, { toolUseId: 'sevt_1', result: 'allow', remember: 'bash' });
  assert.equal(res.status, 202);
  assert.deepEqual(s.cma.calls, [['send', s.id, { type: 'user.tool_confirmation', tool_use_id: 'sevt_1', result: 'allow' }]]);
  const record = await s.store.getSession('alice', s.id);
  assert.deepEqual(record.allowTools, ['bash']);
  assert.equal(record.toolsDirty, true);
  await s.call('alice', 'POST', `/api/sessions/${s.id}/confirm`, { toolUseId: 'sevt_2', result: 'allow', remember: 'bash' });
  await s.call('alice', 'POST', `/api/sessions/${s.id}/confirm`, { toolUseId: 'sevt_3', result: 'allow', remember: 'mcp:web' });
  assert.deepEqual((await s.store.getSession('alice', s.id)).allowTools, ['bash', 'mcp:web']);
});

test('confirm rejects a remember value outside ASKABLE', async (t) => {
  const s = await withSession(t);
  for (const body of [
    { toolUseId: 'sevt_1', result: 'allow', remember: 'read' },
    { toolUseId: 'sevt_1', result: 'allow', remember: ['bash'] },
    { toolUseId: 'sevt_1', result: 'deny', remember: 'bash' },
    { toolUseId: 'sevt_1', result: 'maybe' },
    { toolUseId: '', result: 'allow' },
    { result: 'allow' },
    { toolUseId: 'sevt_1', result: 'deny', denyMessage: 'x'.repeat(2001) },
    { toolUseId: 'sevt_1', result: 'deny', denyMessage: 5 },
  ]) {
    assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/confirm`, body)).status, 400, JSON.stringify(body).slice(0, 80));
  }
  assert.deepEqual(s.cma.calls, []);
  assert.deepEqual((await s.store.getSession('alice', s.id)).allowTools, []);
});

test('deny forwards deny_message; allow never does', async (t) => {
  const s = await withSession(t);
  await s.call('alice', 'POST', `/api/sessions/${s.id}/confirm`, { toolUseId: 'sevt_1', result: 'deny', denyMessage: '다른 방법으로 해 주세요' });
  await s.call('alice', 'POST', `/api/sessions/${s.id}/confirm`, { toolUseId: 'sevt_2', result: 'deny' });
  await s.call('alice', 'POST', `/api/sessions/${s.id}/confirm`, { toolUseId: 'sevt_3', result: 'allow', denyMessage: 'ignored' });
  assert.deepEqual(s.cma.calls.map((c) => c[2]), [
    { type: 'user.tool_confirmation', tool_use_id: 'sevt_1', result: 'deny', deny_message: '다른 방법으로 해 주세요' },
    { type: 'user.tool_confirmation', tool_use_id: 'sevt_2', result: 'deny' },
    { type: 'user.tool_confirmation', tool_use_id: 'sevt_3', result: 'allow' },
  ]);
});

test('interrupt sends user.interrupt', async (t) => {
  const s = await withSession(t);
  assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/interrupt`)).status, 202);
  assert.deepEqual(s.cma.calls, [['send', s.id, { type: 'user.interrupt' }]]);
});

test('mode change updates the tools and stores the mode', async (t) => {
  const s = await withSession(t);
  await s.store.updateSession('alice', s.id, { allowTools: ['mcp:web'], toolsDirty: true });
  const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/mode`, { mode: 'auto' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { mode: 'auto' });
  assert.deepEqual(s.cma.calls, [['getSession', s.id], ['updateTools', s.id, toolsForMode('auto', ['mcp:web'])]]);
  const record = await s.store.getSession('alice', s.id);
  assert.equal(record.mode, 'auto');
  assert.equal(record.toolsDirty, false);
});

test('mode change on a running session answers 409 session_running', async (t) => {
  const s = await withSession(t, { cma: fakeCma({ getSession: () => ({ status: 'running' }) }) });
  const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/mode`, { mode: 'bypass' });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, { error: 'session_running' });
  assert.equal(s.cma.calls.some((c) => c[0] === 'updateTools'), false);
  assert.equal((await s.store.getSession('alice', s.id)).mode, 'ask');
});

test('mode change answers 409 when cma refuses the update because the session runs', async (t) => {
  const s = await withSession(t, { cma: fakeCma({ updateTools: () => { throw new CmaError('invalid', 400, 'Cannot update agent while session is running. Send a user.interrupt event first.'); } }) });
  const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/mode`, { mode: 'auto' });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, { error: 'session_running' });
  assert.equal((await s.store.getSession('alice', s.id)).mode, 'ask');
});

test('mode change rejects a mode that is not allowed', async (t) => {
  const s = await withSession(t, { config: { allowedModes: ['ask', 'auto'] } });
  for (const body of [{ mode: 'bypass' }, { mode: 'plan' }, {}]) assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/mode`, body)).status, 400);
  assert.deepEqual(s.cma.calls, []);
});

test('cma rate limit maps to 429 rate_limited; other upstream errors to 502', async (t) => {
  const errors = { rate_limited: [529, 429, 'rate_limited'], upstream: [500, 502, 'upstream_error'], forbidden: [403, 502, 'upstream_error'], not_found: [404, 404, 'not_found'], invalid: [400, 400, 'invalid_request'] };
  for (const [code, [upstream, status, error]] of Object.entries(errors)) {
    const s = await withSession(t, { cma: fakeCma({ send: () => { throw new CmaError(code, upstream, 'detail with arn'); } }) });
    const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/interrupt`);
    assert.equal(res.status, status, code);
    assert.deepEqual(res.body, { error });
  }
});

test('delete removes the cma session and the owner record', async (t) => {
  const s = await withSession(t);
  const res = await s.call('alice', 'DELETE', `/api/sessions/${s.id}`);
  assert.equal(res.status, 204);
  assert.deepEqual(s.cma.calls, [['deleteSession', s.id]]);
  assert.equal(await s.store.getSession('alice', s.id), null);
});

test('delete keeps the owner record when cma refuses', async (t) => {
  const s = await withSession(t, { cma: fakeCma({ deleteSession: () => { throw new CmaError('upstream', 500, 'boom'); } }) });
  assert.equal((await s.call('alice', 'DELETE', `/api/sessions/${s.id}`)).status, 502);
  assert.notEqual(await s.store.getSession('alice', s.id), null);
});
