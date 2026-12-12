import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCma, CmaError, mapError, publicEvent, STREAM_READY } from '../cma.js';
import { toolsForMode } from '../modes.js';

const httpError = (status, message = `status ${status}`) => Object.assign(new Error(message), { status });

// A client that records every call. `script` overrides single methods.
function fakeClient(script = {}) {
  const calls = [];
  const record = (name, fallback) => async (...args) => {
    calls.push([name, ...args]);
    return script[name] ? script[name](...args) : fallback;
  };
  const client = {
    beta: {
      sessions: {
        create: record('create', { id: 'sesn_1', status: 'idle' }),
        retrieve: record('retrieve', { id: 'sesn_1', status: 'idle' }),
        update: record('update', { id: 'sesn_1', status: 'idle' }),
        delete: record('delete', {}),
        events: {
          send: record('send', {}),
          list: record('list', { data: [], next_page: null }),
          stream: record('stream', (async function* () {})()),
        },
      },
    },
  };
  return { client, calls };
}

const make = (script, extra = {}) => {
  const f = fakeClient(script);
  const cma = createCma({ client: f.client, agentId: 'agent_x', runtimeArn: 'arn:runtime', bucket: 'b', region: 'ap-northeast-2', ...extra });
  return { ...f, cma };
};

test('createSession sends overrides, runtime ARN and the outputs mount', async () => {
  const { cma, calls } = make();
  const tools = toolsForMode('ask');
  const result = await cma.createSession({ model: 'global.anthropic.claude-haiku-5-5', tools, title: '강남역' });
  assert.deepEqual(result, { id: 'sesn_1', status: 'idle' });
  const [, body] = calls[0];
  assert.deepEqual(body.agent, { type: 'agent_with_overrides', id: 'agent_x', model: 'global.anthropic.claude-haiku-5-5', tools });
  assert.equal(body.environment_id, 'arn:runtime');
  assert.equal(body.title, '강남역');
  assert.deepEqual(body.resources, [{ type: 's3_mount', s3_uri: 's3://b/outputs/{session_id}/', region: 'ap-northeast-2', mount_path: '/mnt/outputs', mount_as: 'read_write', is_output: true }]);
  assert.equal('execution_identity' in body, false);
});

test('createSession and send pass maxRetries 0', async () => {
  const { cma, calls } = make();
  await cma.createSession({ model: 'm', tools: [], title: 't' });
  await cma.send('sesn_1', { type: 'user.interrupt' });
  assert.deepEqual(calls[0][2], { maxRetries: 0 });
  assert.deepEqual(calls[1], ['send', 'sesn_1', { events: [{ type: 'user.interrupt' }] }, { maxRetries: 0 }]);
});

test('updateTools replaces the tools of the session agent', async () => {
  const { cma, calls } = make();
  const tools = toolsForMode('bypass');
  assert.equal(await cma.updateTools('sesn_1', tools), undefined);
  assert.deepEqual(calls[0], ['update', 'sesn_1', { agent: { tools } }]);
});

test('listEvents follows next_page until it is absent', async () => {
  const pages = { undefined: { data: [{ id: 'a' }, { id: 'b' }], next_page: 'p2' }, p2: { data: [{ id: 'c' }], next_page: null } };
  const { cma, calls } = make({ list: (_id, params) => pages[params.page] });
  assert.deepEqual(await cma.listEvents('sesn_1'), [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  assert.deepEqual(calls.map((c) => c[2]), [{ limit: 100, order: 'asc' }, { limit: 100, order: 'asc', page: 'p2' }]);
});

test('listEvents stops at the page limit instead of looping forever', async () => {
  const { cma, calls } = make({ list: () => ({ data: [{ id: 'x' }], next_page: 'again' }) });
  await assert.rejects(() => cma.listEvents('sesn_1'), (error) => error instanceof CmaError && error.code === 'upstream');
  assert.equal(calls.length, 200);
});

test('deleteSession interrupts a running session first', async () => {
  const states = ['running', 'running', 'idle'];
  const { cma, calls } = make({ retrieve: () => ({ id: 'sesn_1', status: states.shift() }) }, { sleep: async () => {} });
  await cma.deleteSession('sesn_1');
  assert.deepEqual(calls.map((c) => c[0]), ['retrieve', 'send', 'retrieve', 'retrieve', 'delete']);
  assert.deepEqual(calls[1][2], { events: [{ type: 'user.interrupt' }] });
});

test('deleteSession of an idle session deletes without an interrupt', async () => {
  const { cma, calls } = make();
  await cma.deleteSession('sesn_1');
  assert.deepEqual(calls.map((c) => c[0]), ['retrieve', 'delete']);
});

test('deleteSession stops waiting after 10 seconds and deletes anyway', async () => {
  let clock = 0;
  const { cma, calls } = make({ retrieve: () => ({ id: 'sesn_1', status: 'running' }) }, { sleep: async (ms) => { clock += ms; }, now: () => clock });
  await cma.deleteSession('sesn_1');
  assert.equal(calls.at(-1)[0], 'delete');
  assert.ok(clock >= 10000 && clock < 11000, `waited ${clock} ms`);
});

test('deleteSession of a session that is already gone resolves', async () => {
  const { cma, calls } = make({ retrieve: () => { throw httpError(404); } });
  await cma.deleteSession('sesn_1');
  assert.deepEqual(calls.map((c) => c[0]), ['retrieve']);
});

test('stream asks for agent.message deltas, passes the signal and yields frames', async () => {
  const frames = [{ type: 'session.status_running' }, { type: 'event_delta' }];
  const { cma, calls } = make({ stream: () => (async function* () { yield* frames; })() });
  const controller = new AbortController();
  const seen = [];
  for await (const frame of cma.stream('sesn_1', { signal: controller.signal })) seen.push(frame);
  assert.deepEqual(seen, [STREAM_READY, ...frames]);
  assert.deepEqual(calls[0].slice(0, 3), ['stream', 'sesn_1', { event_deltas: ['agent.message'] }]);
  assert.equal(calls[0][3].signal, controller.signal);
});

test('stream ends without an error when the caller aborts', async () => {
  const controller = new AbortController();
  const { cma } = make({ stream: () => (async function* () { yield { type: 'a' }; controller.abort(); throw Object.assign(new Error('aborted'), { name: 'AbortError' }); })() });
  const seen = [];
  for await (const frame of cma.stream('sesn_1', { signal: controller.signal })) seen.push(frame);
  assert.deepEqual(seen, [STREAM_READY, { type: 'a' }]);
});

test('stream says it is ready only once the upstream stream is open', async () => {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const { cma } = make({ stream: () => opened.then(() => (async function* () { yield { type: 'a' }; })()) });
  const frames = cma.stream('sesn_1', {})[Symbol.asyncIterator]();
  let first = null;
  const pending = frames.next().then((result) => { first = result; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(first, null, 'nothing is yielded while the upstream is still opening');
  open();
  await pending;
  assert.deepEqual(first, { value: STREAM_READY, done: false });
  assert.deepEqual((await frames.next()).value, { type: 'a' });
});

test('stream turns an upstream failure into a CmaError', async () => {
  const { cma } = make({ stream: () => { throw httpError(529); } });
  await assert.rejects(async () => { for await (const _ of cma.stream('sesn_1', {})) { /* none */ } }, (error) => error instanceof CmaError && error.code === 'rate_limited');
});

test('a failed call is thrown as a CmaError', async () => {
  // assembled at run time so this file holds no account-shaped number
  const account = ['9876', '5432', '1098'].join('');
  const { cma } = make({ create: () => { throw httpError(403, `not authorized for arn:aws:iam::${account}:role/x`); } });
  await assert.rejects(() => cma.createSession({ model: 'm', tools: [], title: 't' }), (error) => {
    assert.ok(error instanceof CmaError);
    assert.equal(error.code, 'forbidden');
    assert.equal(error.status, 403);
    assert.equal(/[0-9]{12}/.test(error.message), false, 'account id is masked');
    return true;
  });
});

test('mapError maps 404, 429, 529, 400, 403 and 500', () => {
  const code = (status) => mapError(httpError(status)).code;
  assert.deepEqual([404, 429, 529, 400, 413, 401, 403, 500, 502].map(code), ['not_found', 'rate_limited', 'rate_limited', 'invalid', 'invalid', 'forbidden', 'forbidden', 'upstream', 'upstream']);
  assert.equal(mapError(new Error('socket hang up')).code, 'upstream');
  assert.equal(mapError(new Error('socket hang up')).status, 502);
  const already = new CmaError('invalid', 400, 'x');
  assert.equal(mapError(already), already);
});

test('publicEvent leaves out sent_by and keeps every other field', () => {
  const events = JSON.parse(readFileSync(new URL('./fixtures/text-turn.json', import.meta.url), 'utf8'));
  const sent = events.find((event) => event.type === 'user.message');
  assert.ok(sent.sent_by, 'the fixture carries sent_by');
  const { sent_by: _sender, ...rest } = sent;
  assert.deepEqual(publicEvent(sent), rest);
  assert.ok(sent.sent_by, 'the input is not changed');
  for (const event of events) assert.equal(JSON.stringify(publicEvent(event)).includes('sent_by'), false);
  const plain = { id: 'e1', type: 'agent.message' };
  assert.equal(publicEvent(plain), plain);
  assert.equal(publicEvent(null), null);
});

test('publicEvent leaves the bytes of an image out and keeps its type', () => {
  const events = JSON.parse(readFileSync(new URL('./fixtures/image-input.json', import.meta.url), 'utf8'));
  const sent = events.find((event) => event.type === 'user.message');
  assert.equal(sent.content[0].source.data, 'iVBORw0KGgo=', 'the fixture carries image data');
  const shown = publicEvent(sent);
  assert.deepEqual(shown.content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/png' } },
    { type: 'text', text: '이 이미지의 색을 한 단어로 답하세요.' },
  ]);
  assert.equal('sent_by' in shown, false);
  assert.equal(sent.content[0].source.data, 'iVBORw0KGgo=', 'the input is not changed');
  // an event with no image keeps its content array as it is
  const text = { id: 'e2', type: 'user.message', content: [{ type: 'text', text: 'hi' }] };
  assert.equal(publicEvent(text), text);
  // content that is not a list is left alone
  const odd = { id: 'e3', type: 'user.message', content: 'x', sent_by: {} };
  assert.deepEqual(publicEvent(odd), { id: 'e3', type: 'user.message', content: 'x' });
});
