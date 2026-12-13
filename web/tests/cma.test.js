import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCma, CmaError, mapError, publicCode, publicEvent, STREAM_READY } from '../cma.js';
import { toolsForMode } from '../modes.js';

const httpError = (status, message = `status ${status}`) => Object.assign(new Error(message), { status });

// A memory as CMA returns it (docs/verification/memory-store.md).
const MEMORY = {
  id: 'mem_1', type: 'memory', path: '/user/preferences.md', content: '표로 답한다\n', content_sha256: 'a'.repeat(64), content_size_bytes: 17,
  created_at: '2026-12-12T15:31:37Z', updated_at: '2026-12-12T15:31:40Z', memory_store_id: 'memstore_1', memory_version_id: 'memver_1',
};
const ENTRY = { id: 'mem_1', path: '/user/preferences.md', size: 17, sha: 'a'.repeat(64), updatedAt: '2026-12-12T15:31:40Z' };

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
      memoryStores: {
        create: record('store.create', { id: 'memstore_1', name: 'x', created_by: { type: 'role_actor', arn: 'arn:role' }, resource_arn: 'arn:store' }),
        retrieve: record('store.retrieve', { id: 'memstore_1', name: 'x' }),
        delete: record('store.delete', { id: 'memstore_1', type: 'memory_store_deleted' }),
        memories: {
          list: record('memory.list', { data: [], next_page: null }),
          retrieve: record('memory.retrieve', MEMORY),
          create: record('memory.create', { ...MEMORY, content: null }),
          update: record('memory.update', { ...MEMORY, content: null }),
          delete: record('memory.delete', { id: 'mem_1', type: 'memory_deleted' }),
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

test('createSession attaches the memory store it is given, after the outputs mount', async () => {
  const { cma, calls } = make();
  await cma.createSession({ model: 'm', tools: toolsForMode('ask'), title: 't', memoryStoreId: 'memstore_1' });
  const [, body] = calls[0];
  assert.equal(body.resources.length, 2);
  assert.equal(body.resources[0].type, 's3_mount');
  const { instructions, ...resource } = body.resources[1];
  assert.deepEqual(resource, { type: 'memory_store', memory_store_id: 'memstore_1', access: 'read_write' });
  assert.match(instructions, /this user/);
  // a session without a store has only the mount
  await cma.createSession({ model: 'm', tools: [], title: 't', memoryStoreId: null });
  assert.equal(calls[1][1].resources.length, 1);
});

test('createMemoryStore names the app and no user, is not retried and returns only the id', async () => {
  const { cma, calls } = make();
  assert.deepEqual(await cma.createMemoryStore(), { id: 'memstore_1' });
  const [name, body, options] = calls[0];
  assert.equal(name, 'store.create');
  assert.equal(body.name, 'cma-desk-memory');
  assert.deepEqual(body.metadata, { app: 'cma-desk' });
  assert.ok(body.description.length > 0 && body.description.length <= 1024);
  assert.deepEqual(Object.keys(body).sort(), ['description', 'metadata', 'name']);
  assert.deepEqual(options, { maxRetries: 0 });
});

test('deleteMemoryStore of a store that is already gone resolves; another failure is thrown', async () => {
  const gone = make({ 'store.delete': () => { throw httpError(404, 'no such memory store'); } });
  assert.equal(await gone.cma.deleteMemoryStore('memstore_1'), undefined);
  assert.deepEqual(gone.calls[0].slice(0, 2), ['store.delete', 'memstore_1']);
  const broken = make({ 'store.delete': () => { throw httpError(500); } });
  await assert.rejects(() => broken.cma.deleteMemoryStore('memstore_1'), (error) => error instanceof CmaError && error.code === 'upstream');
});

test('memoryStoreExists says whether CMA still has the store; another failure is thrown', async () => {
  const there = make();
  assert.equal(await there.cma.memoryStoreExists('memstore_1'), true);
  assert.deepEqual(there.calls[0].slice(0, 2), ['store.retrieve', 'memstore_1']);
  const gone = make({ 'store.retrieve': () => { throw httpError(404, 'no such memory store'); } });
  assert.equal(await gone.cma.memoryStoreExists('memstore_1'), false);
  const broken = make({ 'store.retrieve': () => { throw httpError(429); } });
  await assert.rejects(() => broken.cma.memoryStoreExists('memstore_1'), (error) => error instanceof CmaError && error.code === 'rate_limited');
});

test('listMemories follows next_page, keeps only memories and leaves the store id and the text out', async () => {
  const prefix = { type: 'memory_prefix', path: '/user/' };
  const second = { ...MEMORY, id: 'mem_2', path: '/notes/a.md', content: null };
  const pages = { undefined: { data: [prefix, { ...MEMORY, content: null }], next_page: 'p2' }, p2: { data: [second], next_page: null } };
  const { cma, calls } = make({ 'memory.list': (_id, params) => pages[params.page] });
  assert.deepEqual(await cma.listMemories('memstore_1'), [ENTRY, { ...ENTRY, id: 'mem_2', path: '/notes/a.md' }]);
  assert.deepEqual(calls.map((call) => call.slice(0, 3)), [['memory.list', 'memstore_1', { limit: 100 }], ['memory.list', 'memstore_1', { limit: 100, page: 'p2' }]]);
});

test('listMemories stops at the page limit instead of looping forever', async () => {
  const { cma, calls } = make({ 'memory.list': () => ({ data: [], next_page: 'again' }) });
  await assert.rejects(() => cma.listMemories('memstore_1'), (error) => error instanceof CmaError && error.code === 'upstream');
  assert.equal(calls.length, 40);
});

test('getMemory reads one memory of the given store, with its text', async () => {
  const { cma, calls } = make();
  assert.deepEqual(await cma.getMemory('memstore_1', 'mem_1'), { ...ENTRY, content: '표로 답한다\n' });
  assert.deepEqual(calls[0], ['memory.retrieve', 'mem_1', { memory_store_id: 'memstore_1' }]);
});

test('createMemory writes a new path and is not retried', async () => {
  const { cma, calls } = make();
  assert.deepEqual(await cma.createMemory('memstore_1', { path: '/user/preferences.md', content: '표로 답한다\n' }), ENTRY);
  assert.deepEqual(calls[0], ['memory.create', 'memstore_1', { path: '/user/preferences.md', content: '표로 답한다\n' }, { maxRetries: 0 }]);
});

test('updateMemory replaces the text only if the memory still has the hash the editor read', async () => {
  const { cma, calls } = make();
  assert.deepEqual(await cma.updateMemory('memstore_1', 'mem_1', { content: 'new', sha: 'b'.repeat(64) }), ENTRY);
  assert.deepEqual(calls[0], ['memory.update', 'mem_1', { memory_store_id: 'memstore_1', content: 'new', precondition: { type: 'content_sha256', content_sha256: 'b'.repeat(64) } }, { maxRetries: 0 }]);
});

test('deleteMemory deletes one memory of the given store', async () => {
  const { cma, calls } = make();
  assert.equal(await cma.deleteMemory('memstore_1', 'mem_1'), undefined);
  assert.deepEqual(calls[0], ['memory.delete', 'mem_1', { memory_store_id: 'memstore_1' }]);
});

test('a path that exists and a stale hash are a conflict; the browser sees that code', async () => {
  const { cma } = make({ 'memory.create': () => { throw httpError(409, 'memory_path_conflict_error'); }, 'memory.update': () => { throw httpError(409, 'memory_precondition_failed_error'); } });
  const conflict = (error) => error instanceof CmaError && error.code === 'conflict' && error.status === 409 && publicCode(error) === 'conflict';
  await assert.rejects(() => cma.createMemory('memstore_1', { path: '/a.md', content: '' }), conflict);
  await assert.rejects(() => cma.updateMemory('memstore_1', 'mem_1', { content: '', sha: 'c'.repeat(64) }), conflict);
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

test('the path of a memory that the service names in a refusal is not in the message that is logged', () => {
  // the message of a taken path, as the service words it (scripts/spike/22-memory-store.mjs)
  const upstream = '409 path `/user/건강 기록.md` is already used by `mem_1`; use update to modify it (request_id: req_1, path: /anthropic/v1/memory_stores/memstore_1/memories, type: memory_path_conflict_error)';
  const { message, code } = mapError(httpError(409, upstream));
  assert.equal(code, 'conflict');
  assert.ok(!message.includes('건강 기록'), message);
  // what an operator looks for is still there
  assert.ok(message.includes('is already used by `mem_1`') && message.includes('request_id: req_1') && message.includes('type: memory_path_conflict_error'), message);
});

test('mapError maps 404, 429, 529, 400, 403 and 500', () => {
  const code = (status) => mapError(httpError(status)).code;
  assert.deepEqual([404, 429, 529, 400, 413, 401, 403, 409, 500, 502].map(code), ['not_found', 'rate_limited', 'rate_limited', 'invalid', 'invalid', 'forbidden', 'forbidden', 'conflict', 'upstream', 'upstream']);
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
