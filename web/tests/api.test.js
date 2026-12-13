import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../ui/api.js';

// Replaces fetch with a script of answers and records the requests.
function fakeFetch(context, ...answers) {
  const calls = [];
  context.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const answer = answers.shift() ?? { status: 200, body: {} };
    if (answer instanceof Error) throw answer;
    const body = answer.body === undefined ? null : JSON.stringify(answer.body);
    return new Response(answer.status === 204 ? null : body, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  });
  return calls;
}

test('reads are GET without the change header', async (context) => {
  const calls = fakeFetch(context, { status: 200, body: { sessions: [{ id: 'sesn_1' }] } }, { status: 200, body: { events: [] } }, { status: 200, body: { files: [] } });
  assert.deepEqual(await api.listSessions(), { sessions: [{ id: 'sesn_1' }] });
  await api.getEvents('sesn_1');
  await api.listFiles('sesn_1');
  assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), ['GET /api/sessions', 'GET /api/sessions/sesn_1/events', 'GET /api/sessions/sesn_1/files']);
  for (const call of calls) assert.equal(call.headers['X-CMA-Desk'], undefined);
});

test('every change carries X-CMA-Desk: 1 and a JSON body', async (context) => {
  const calls = fakeFetch(context, { status: 201, body: { id: 'sesn_2' } }, { status: 202, body: {} }, { status: 202, body: {} }, { status: 202, body: {} }, { status: 200, body: { mode: 'auto' } }, { status: 204 });
  assert.deepEqual(await api.createSession({ model: 'sonnet', mode: 'ask' }), { id: 'sesn_2' });
  await api.sendMessage('sesn_2', '안녕');
  await api.confirm('sesn_2', { toolUseId: 'sevt_1', result: 'allow' });
  await api.interrupt('sesn_2');
  await api.setMode('sesn_2', 'auto');
  assert.equal(await api.deleteSession('sesn_2'), null);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    ['POST /api/sessions', 'POST /api/sessions/sesn_2/messages', 'POST /api/sessions/sesn_2/confirm', 'POST /api/sessions/sesn_2/interrupt', 'POST /api/sessions/sesn_2/mode', 'DELETE /api/sessions/sesn_2'],
  );
  for (const call of calls) assert.equal(call.headers['X-CMA-Desk'], '1');
  assert.deepEqual(JSON.parse(calls[0].body), { model: 'sonnet', mode: 'ask' });
  assert.deepEqual(JSON.parse(calls[1].body), { text: '안녕' });
  assert.deepEqual(JSON.parse(calls[4].body), { mode: 'auto' });
});

test('memory calls: reads are GET, changes carry the header, an id is one path segment', async (context) => {
  const calls = fakeFetch(
    context,
    { status: 200, body: { memories: [] } },
    { status: 200, body: { id: 'mem_1', path: '/a.md', content: 'x', sha: 'f'.repeat(64) } },
    { status: 201, body: { id: 'mem_2' } },
    { status: 200, body: { id: 'mem_1' } },
    { status: 204 },
    { status: 204 },
  );
  assert.deepEqual(await api.listMemories(), { memories: [] });
  assert.equal((await api.getMemory('mem_1')).content, 'x');
  await api.createMemory({ path: '/user/notes.md', content: '표로 답한다\n' });
  await api.updateMemory('mem_1', { content: 'y', sha: 'f'.repeat(64) });
  assert.equal(await api.deleteMemory('a/b'), null);
  assert.equal(await api.clearMemory(), null);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    ['GET /api/memory', 'GET /api/memory/mem_1', 'POST /api/memory', 'POST /api/memory/mem_1', 'DELETE /api/memory/a%2Fb', 'DELETE /api/memory'],
  );
  assert.deepEqual(calls.map((call) => call.headers['X-CMA-Desk']), [undefined, undefined, '1', '1', '1', '1']);
  assert.deepEqual(JSON.parse(calls[2].body), { path: '/user/notes.md', content: '표로 답한다\n' });
  assert.deepEqual(JSON.parse(calls[3].body), { content: 'y', sha: 'f'.repeat(64) });
});

test('a memory that changed elsewhere rejects with conflict', async (context) => {
  fakeFetch(context, { status: 409, body: { error: 'conflict' } });
  await assert.rejects(api.updateMemory('mem_1', { content: 'y', sha: 'f'.repeat(64) }), (error) => error instanceof api.ApiError && error.status === 409 && error.code === 'conflict');
});

test('a session id is one path segment', async (context) => {
  const calls = fakeFetch(context);
  await api.getSession('a/b?c');
  assert.equal(calls[0].url, '/api/sessions/a%2Fb%3Fc');
});

test('401 tells the screen it is signed out and rejects', async (context) => {
  fakeFetch(context, { status: 401, body: { error: 'unauthorized' } });
  let told = 0;
  api.setUnauthorizedHandler(() => (told += 1));
  context.after(() => api.setUnauthorizedHandler(null));
  await assert.rejects(api.getMe(), (error) => error instanceof api.ApiError && error.status === 401 && error.code === 'unauthorized');
  assert.equal(told, 1);
});

test('a failed request rejects with the code of the body', async (context) => {
  fakeFetch(context, { status: 429, body: { error: 'daily_limit' } }, { status: 502, body: undefined }, new TypeError('fetch failed'));
  await assert.rejects(api.createSession({ model: 'sonnet', mode: 'ask' }), (error) => error.status === 429 && error.code === 'daily_limit');
  await assert.rejects(api.getConfig(), (error) => error.status === 502 && error.code === 'upstream_error');
  await assert.rejects(api.listSkills(), (error) => error.status === 0 && error.code === 'network');
});

test('logout posts with the change header and returns where to go', async (context) => {
  const calls = fakeFetch(context, { status: 200, body: { location: '/' } });
  assert.deepEqual(await api.logout(), { location: '/' });
  assert.equal(`${calls[0].method} ${calls[0].url}`, 'POST /auth/logout');
  assert.equal(calls[0].headers['X-CMA-Desk'], '1');
});

// An EventSource the test drives by hand.
function fakeEventSource(context) {
  const made = [];
  class FakeSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = {};
      this.onerror = null;
      made.push(this);
    }
    addEventListener(type, listener) {
      (this.listeners[type] ??= []).push(listener);
    }
    emit(type, data) {
      for (const listener of this.listeners[type] ?? []) listener({ data });
    }
    close() {
      this.closed = true;
    }
  }
  const before = globalThis.EventSource;
  globalThis.EventSource = FakeSource;
  context.after(() => {
    globalThis.EventSource = before;
  });
  return made;
}

test('openStream opens the stream of the session and hands on ready, the frames and the end', (context) => {
  const made = fakeEventSource(context);
  const seen = [];
  api.openStream('sesn_1', { onReady: () => seen.push('ready'), onFrame: (frame) => seen.push(frame), onEnd: (data) => seen.push(['end', data]), onError: () => seen.push('error') });
  const [source] = made;
  assert.equal(source.url, '/api/sessions/sesn_1/stream');
  source.emit('ready', '{}');
  source.emit('message', '{"id":"sevt_1","type":"session.status_running"}');
  source.emit('message', 'not json');
  source.emit('end', '{"reason":"error","code":"upstream_error"}');
  assert.deepEqual(seen, ['ready', { id: 'sevt_1', type: 'session.status_running' }, ['end', { reason: 'error', code: 'upstream_error' }]]);
  assert.equal(source.closed, true, 'the end closes the source, so the browser does not open it again by itself');
});

test('an error closes the stream at once and is told once', (context) => {
  const made = fakeEventSource(context);
  let errors = 0;
  api.openStream('sesn_1', { onFrame() {}, onError: () => (errors += 1) });
  made[0].onerror();
  made[0].onerror();
  assert.equal(made[0].closed, true);
  assert.equal(errors, 1);
});

test('nothing is handed on after close()', (context) => {
  const made = fakeEventSource(context);
  const seen = [];
  const stream = api.openStream('sesn_1', { onReady: () => seen.push('ready'), onFrame: (frame) => seen.push(frame), onEnd: () => seen.push('end'), onError: () => seen.push('error') });
  stream.close();
  made[0].emit('ready', '{}');
  made[0].emit('message', '{"id":"sevt_1","type":"x"}');
  made[0].emit('end', '{}');
  made[0].onerror();
  assert.equal(made[0].closed, true);
  assert.deepEqual(seen, []);
});
