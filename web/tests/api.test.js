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
