// The memory routes: every user has one CMA memory store, made on first use, and reaches no
// other; and the store goes with every session the user starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CmaError } from '../cma.js';
import { MEMORY_TOOLSET } from '../modes.js';
import { createMemoryStore } from '../store.js';
import { fakeCma, start } from './helpers/session-server.js';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const named = (cma, name) => cma.calls.filter((call) => call[0] === name);
const memoryCalls = (cma) => cma.calls.filter((call) => /[Mm]emor/.test(call[0]));
const add = (s, user, path, content = 'text\n') => s.call(user, 'POST', '/api/memory', { path, content });

// ---------------------------------------------------------------- reading and writing

test('a user who saved nothing has an empty list, and reading makes no store', async (t) => {
  const s = await start(t);
  assert.deepEqual(await s.call('alice', 'GET', '/api/memory'), { status: 200, body: { memories: [] } });
  assert.deepEqual(memoryCalls(s.cma), []);
  assert.equal(await s.store.getMemoryStore('alice'), null);
});

test('the first memory of a user makes the store of that user, and later ones use it', async (t) => {
  const s = await start(t);
  const first = await add(s, 'alice', '/user/preferences.md', '표로 답한다\n');
  assert.equal(first.status, 201);
  assert.deepEqual(first.body, { id: first.body.id, path: '/user/preferences.md', size: 17, sha: sha('표로 답한다\n'), updatedAt: '2026-12-10T01:00:00.000Z' });
  assert.equal((await add(s, 'alice', '/notes/a.md')).status, 201);
  assert.equal(named(s.cma, 'createMemoryStore').length, 1);
  const store = await s.store.getMemoryStore('alice');
  assert.match(store, /^memstore_/);
  assert.deepEqual(named(s.cma, 'createMemory').map((call) => call[1]), [store, store]);

  const list = await s.call('alice', 'GET', '/api/memory');
  assert.deepEqual(list.body.memories.map((memory) => memory.path), ['/notes/a.md', '/user/preferences.md']);
  assert.equal(list.body.memories.some((memory) => 'content' in memory), false);
  assert.equal(JSON.stringify(list.body).includes(store), false, 'the id of the store stays on the server');

  const read = await s.call('alice', 'GET', `/api/memory/${first.body.id}`);
  assert.deepEqual(read, { status: 200, body: { ...first.body, content: '표로 답한다\n' } });
});

test('a memory is changed with the hash it was read with, and deleted', async (t) => {
  const s = await start(t);
  const made = (await add(s, 'alice', '/a.md', 'one')).body;
  const updated = await s.call('alice', 'POST', `/api/memory/${made.id}`, { content: 'two', sha: made.sha });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.sha, sha('two'));
  assert.equal(updated.body.id, made.id);
  assert.equal((await s.call('alice', 'GET', `/api/memory/${made.id}`)).body.content, 'two');
  assert.deepEqual(await s.call('alice', 'DELETE', `/api/memory/${made.id}`), { status: 204, body: null });
  assert.equal((await s.call('alice', 'GET', `/api/memory/${made.id}`)).status, 404);
  assert.deepEqual((await s.call('alice', 'GET', '/api/memory')).body, { memories: [] });
});

test('a path that holds a memory and a hash that is out of date answer 409 and write nothing', async (t) => {
  const s = await start(t);
  const made = (await add(s, 'alice', '/a.md', 'one')).body;
  assert.deepEqual(await add(s, 'alice', '/a.md', 'again'), { status: 409, body: { error: 'conflict' } });
  assert.deepEqual(await s.call('alice', 'POST', `/api/memory/${made.id}`, { content: 'two', sha: sha('someone else wrote this') }), { status: 409, body: { error: 'conflict' } });
  assert.equal((await s.call('alice', 'GET', `/api/memory/${made.id}`)).body.content, 'one');
});

// ---------------------------------------------------------------- what is refused

test('a path is checked before CMA is called', async (t) => {
  const s = await start(t);
  const bad = [
    undefined, 7, '', 'user/a.md', '/', '//a.md', '/a//b.md', '/a/', '/a/./b.md', '/a/../b.md', '/..',
    `/${Array.from({ length: 21 }, () => 'a').join('/')}`,
    `/${'가'.repeat(342)}`, // 1,026 bytes with the slash
    '/a\nb.md', '/a\u0000.md', '/a\u200b.md', '/a\u2028.md',
  ];
  for (const path of bad) {
    assert.deepEqual(await s.call('alice', 'POST', '/api/memory', { path, content: 'x' }), { status: 400, body: { error: 'invalid_request' } }, JSON.stringify(path));
  }
  assert.deepEqual(memoryCalls(s.cma), [], 'no store is made for a request that is refused');
  // the longest path and the deepest path the service takes
  assert.equal((await add(s, 'alice', `/${Array.from({ length: 20 }, () => 'a').join('/')}`)).status, 201);
  assert.equal((await add(s, 'alice', `/${'가'.repeat(341)}`)).status, 201);
});

test('a path typed in decomposed Hangul is stored in composed form', async (t) => {
  const s = await start(t);
  const made = await add(s, 'alice', '/\u1112\u1161\u11ab.md'); // 한 as three jamo
  assert.equal(made.status, 201);
  assert.equal(made.body.path, '/한.md');
});

test('the text of a memory is a string of at most 102,400 bytes', async (t) => {
  const s = await start(t);
  for (const content of [undefined, null, 7, ['a'], '가'.repeat(34_134)]) {
    assert.equal((await s.call('alice', 'POST', '/api/memory', { path: '/a.md', content })).status, 400, typeof content);
  }
  assert.deepEqual(memoryCalls(s.cma), []);
  const made = await add(s, 'alice', '/a.md', '가'.repeat(34_133)); // 102,399 bytes
  assert.equal(made.status, 201);
  assert.equal((await s.call('alice', 'POST', `/api/memory/${made.body.id}`, { content: 'x'.repeat(102_401), sha: made.body.sha })).status, 400);
  assert.equal((await add(s, 'alice', '/empty.md', '')).status, 201, 'an empty memory is allowed');
});

test('a change needs the hash of the text it replaces', async (t) => {
  const s = await start(t);
  const made = (await add(s, 'alice', '/a.md', 'one')).body;
  for (const hash of [undefined, '', 'abc', made.sha.toUpperCase(), `${made.sha}0`, 7]) {
    assert.equal((await s.call('alice', 'POST', `/api/memory/${made.id}`, { content: 'two', sha: hash })).status, 400, String(hash));
  }
  assert.equal(named(s.cma, 'updateMemory').length, 0);
});

test('an id that is not shaped like an id is refused before CMA is called', async (t) => {
  const s = await start(t);
  await add(s, 'alice', '/a.md');
  s.cma.calls.length = 0;
  for (const id of ['a.b', 'a%20b', 'a%2Fb', 'x'.repeat(201)]) {
    assert.equal((await s.call('alice', 'GET', `/api/memory/${id}`)).status, 400, id);
    assert.equal((await s.call('alice', 'POST', `/api/memory/${id}`, { content: 'x', sha: sha('x') })).status, 400, id);
    assert.equal((await s.call('alice', 'DELETE', `/api/memory/${id}`)).status, 400, id);
  }
  assert.deepEqual(s.cma.calls, []);
});

test('the memory routes need a login, and a change needs the header of the app', async (t) => {
  const s = await start(t);
  assert.equal((await fetch(`${s.base}/api/memory`)).status, 401);
  const plain = await fetch(`${s.base}/api/memory`, { method: 'POST', headers: { cookie: 'u=alice', 'content-type': 'application/json' }, body: JSON.stringify({ path: '/a.md', content: 'x' }) });
  assert.equal(plain.status, 403);
  assert.equal((await fetch(`${s.base}/api/memory`, { method: 'DELETE', headers: { cookie: 'u=alice' } })).status, 403);
  assert.deepEqual(memoryCalls(s.cma), []);
});

// ---------------------------------------------------------------- one user, one store

test('a user never reads, changes or deletes a memory of another user', async (t) => {
  const s = await start(t);
  const hers = (await add(s, 'alice', '/user/preferences.md', '앨리스의 선호\n')).body;
  await add(s, 'bob', '/b.md');
  assert.notEqual(await s.store.getMemoryStore('alice'), await s.store.getMemoryStore('bob'));
  assert.deepEqual((await s.call('bob', 'GET', '/api/memory')).body.memories.map((memory) => memory.path), ['/b.md']);
  assert.equal((await s.call('bob', 'GET', `/api/memory/${hers.id}`)).status, 404);
  assert.equal((await s.call('bob', 'POST', `/api/memory/${hers.id}`, { content: 'bob was here', sha: hers.sha })).status, 404);
  assert.equal((await s.call('bob', 'DELETE', `/api/memory/${hers.id}`)).status, 404);
  assert.equal((await s.call('alice', 'GET', `/api/memory/${hers.id}`)).body.content, '앨리스의 선호\n');
  // a user without a store reaches nothing either, and no store is made by trying
  assert.equal((await s.call('carol', 'GET', `/api/memory/${hers.id}`)).status, 404);
  assert.equal((await s.call('carol', 'DELETE', `/api/memory/${hers.id}`)).status, 404);
  assert.equal(await s.store.getMemoryStore('carol'), null);
  // every call to CMA named the store of the caller
  const stores = { alice: await s.store.getMemoryStore('alice'), bob: await s.store.getMemoryStore('bob') };
  for (const call of memoryCalls(s.cma).filter((entry) => !/Store/.test(entry[0]))) assert.ok(Object.values(stores).includes(call[1]), call[0]);
});

test('the id of a store never comes from the request', async (t) => {
  const s = await start(t);
  const hers = (await add(s, 'alice', '/a.md')).body;
  const store = await s.store.getMemoryStore('alice');
  const tried = await s.call('bob', 'POST', '/api/memory', { path: '/b.md', content: 'x', store, memory_store_id: store, memoryStoreId: store });
  assert.equal(tried.status, 201);
  assert.notEqual(await s.store.getMemoryStore('bob'), store);
  assert.deepEqual((await s.call('alice', 'GET', '/api/memory')).body.memories.map((memory) => memory.id), [hers.id]);
  assert.equal((await s.call('bob', 'GET', `/api/memory/${hers.id}?store=${store}`)).status, 404);
});

test('deleting all memory deletes the store of the user and forgets it; the next memory starts a new one', async (t) => {
  const s = await start(t);
  await add(s, 'alice', '/a.md');
  await add(s, 'bob', '/b.md');
  const old = await s.store.getMemoryStore('alice');
  assert.deepEqual(await s.call('alice', 'DELETE', '/api/memory'), { status: 204, body: null });
  assert.deepEqual(named(s.cma, 'deleteMemoryStore').map((call) => call[1]), [old]);
  assert.equal(await s.store.getMemoryStore('alice'), null);
  assert.deepEqual((await s.call('alice', 'GET', '/api/memory')).body, { memories: [] });
  assert.equal((await s.call('bob', 'GET', '/api/memory')).body.memories.length, 1, 'the store of another user is untouched');
  assert.deepEqual(await s.call('alice', 'DELETE', '/api/memory'), { status: 204, body: null }, 'nothing to delete is fine');
  assert.equal((await add(s, 'alice', '/a.md')).status, 201);
  assert.notEqual(await s.store.getMemoryStore('alice'), old);
});

test('two first memories at the same moment end in one store, and the store that lost is deleted', async (t) => {
  // both requests read "no store yet" before either has made one
  const table = createMemoryStore();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let readers = 0;
  const store = { ...table, getMemoryStore: async (user) => { readers += 1; if (readers === 2) release(); await gate; return table.getMemoryStore(user); } };
  const s = await start(t, { store });
  const [one, two] = await Promise.all([add(s, 'alice', '/one.md'), add(s, 'alice', '/two.md')]);
  assert.deepEqual([one.status, two.status], [201, 201]);
  const made = named(s.cma, 'createMemoryStore');
  assert.equal(made.length, 2);
  const kept = await table.getMemoryStore('alice');
  const deleted = named(s.cma, 'deleteMemoryStore').map((call) => call[1]);
  assert.equal(deleted.length, 1);
  assert.notEqual(deleted[0], kept);
  assert.deepEqual((await s.call('alice', 'GET', '/api/memory')).body.memories.map((memory) => memory.path), ['/one.md', '/two.md']);
});

test('a store that could not be recorded is deleted again', async (t) => {
  const table = createMemoryStore();
  const store = { ...table, claimMemoryStore: async () => { throw new Error('table is down'); } };
  const s = await start(t, { store });
  assert.equal((await add(s, 'alice', '/a.md')).status, 500);
  assert.equal(named(s.cma, 'createMemoryStore').length, 1);
  assert.equal(named(s.cma, 'deleteMemoryStore').length, 1);
  assert.equal(named(s.cma, 'createMemory').length, 0);
});

// ---------------------------------------------------------------- a store that is gone

test('a store deleted outside the app reads as empty and is forgotten; the next memory makes a new one', async (t) => {
  const s = await start(t);
  await add(s, 'alice', '/a.md');
  const old = await s.store.getMemoryStore('alice');
  await s.cma.deleteMemoryStore(old);
  assert.deepEqual(await s.call('alice', 'GET', '/api/memory'), { status: 200, body: { memories: [] } });
  assert.equal(await s.store.getMemoryStore('alice'), null);
  assert.equal((await add(s, 'alice', '/b.md')).status, 201);
  assert.notEqual(await s.store.getMemoryStore('alice'), old);
});

test('a new memory for a store that is gone goes into a new store, once', async (t) => {
  const s = await start(t);
  await add(s, 'alice', '/a.md');
  const old = await s.store.getMemoryStore('alice');
  await s.cma.deleteMemoryStore(old);
  s.cma.calls.length = 0;
  assert.equal((await add(s, 'alice', '/b.md')).status, 201);
  const fresh = await s.store.getMemoryStore('alice');
  assert.notEqual(fresh, old);
  assert.deepEqual(named(s.cma, 'createMemory').map((call) => call[1]), [old, fresh]);
  assert.deepEqual((await s.call('alice', 'GET', '/api/memory')).body.memories.map((memory) => memory.path), ['/b.md']);
});

test('a failure of CMA is answered as one and logged, with nothing forgotten', async (t) => {
  const cma = fakeCma({ listMemories: () => { throw new CmaError('upstream', 500, 'boom'); } });
  const s = await start(t, { cma });
  await add(s, 'alice', '/a.md');
  const store = await s.store.getMemoryStore('alice');
  assert.deepEqual(await s.call('alice', 'GET', '/api/memory'), { status: 502, body: { error: 'upstream_error' } });
  assert.equal(await s.store.getMemoryStore('alice'), store);
  assert.ok(s.logs.some(([name]) => name === 'cma_error'));
});

// ---------------------------------------------------------------- sessions

test('a new session is given the store of its user, made if the user had none', async (t) => {
  const s = await start(t);
  const created = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(created.status, 201);
  assert.equal(created.body.memory, true);
  const store = await s.store.getMemoryStore('alice');
  assert.match(store, /^memstore_/);
  const [call] = named(s.cma, 'createSession');
  assert.equal(call[1].memoryStoreId, store);
  assert.ok(call[1].tools.some((tool) => tool.type === MEMORY_TOOLSET), 'a store needs the memory tools');
  assert.equal(JSON.stringify(created.body).includes(store), false);

  // the next session of the user gets the same store, and another user another one
  await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'bypass' });
  await s.call('bob', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  const given = named(s.cma, 'createSession').map((entry) => entry[1].memoryStoreId);
  assert.deepEqual(given.slice(0, 2), [store, store]);
  assert.equal(given[2], await s.store.getMemoryStore('bob'));
  assert.notEqual(given[2], store);
  assert.equal(named(s.cma, 'createMemoryStore').length, 2);
});

test('what the user saved before is in the store the session gets', async (t) => {
  const s = await start(t);
  await add(s, 'alice', '/user/preferences.md');
  const store = await s.store.getMemoryStore('alice');
  await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(named(s.cma, 'createSession')[0][1].memoryStoreId, store);
  assert.equal(named(s.cma, 'createMemoryStore').length, 1);
});

test('a session still starts when its memory store cannot be made, and says that it has none', async (t) => {
  const cma = fakeCma({ createMemoryStore: () => { throw new CmaError('forbidden', 403, 'not authorized'); } });
  const s = await start(t, { cma });
  const created = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(created.status, 201);
  assert.equal(created.body.memory, false);
  assert.equal(named(s.cma, 'createSession')[0][1].memoryStoreId, null);
  assert.ok(s.logs.some(([name]) => name === 'memory_unavailable'));
});

test('a session whose store is gone gets a new store, and the session is made once more', async (t) => {
  const s = await start(t);
  await add(s, 'alice', '/a.md');
  const old = await s.store.getMemoryStore('alice');
  await s.cma.deleteMemoryStore(old);
  s.cma.calls.length = 0;
  // like CMA, the session is refused while it names a store that does not exist
  let tries = 0;
  const refuse = fakeCma({ createSession: ({ memoryStoreId }) => { tries += 1; if (memoryStoreId === old) throw new CmaError('not_found', 404, 'no such memory store'); return { id: 'sesn_9', status: 'idle' }; } });
  Object.assign(s.cma, { createSession: refuse.createSession });
  const created = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(created.status, 201);
  assert.equal(created.body.memory, true);
  assert.equal(tries, 2);
  const fresh = await s.store.getMemoryStore('alice');
  assert.notEqual(fresh, old);
  assert.deepEqual(refuse.calls.map((call) => call[1].memoryStoreId), [old, fresh]);
});

test('a session that is refused for another reason is not made twice, and the store stays on record', async (t) => {
  const cma = fakeCma({ createSession: () => { throw new CmaError('not_found', 404, 'no such agent'); } });
  const s = await start(t, { cma });
  await add(s, 'alice', '/a.md');
  const store = await s.store.getMemoryStore('alice');
  assert.equal((await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' })).status, 404);
  assert.equal(named(s.cma, 'createSession').length, 1);
  assert.equal(await s.store.getMemoryStore('alice'), store);
});

test('the server says that it keeps memory', async (t) => {
  const s = await start(t);
  assert.equal((await s.call('alice', 'GET', '/api/config')).body.memory, true);
});

test('a CMA without the memory calls has no memory routes and makes sessions as before', async (t) => {
  const { createMemoryStore: _a, deleteMemoryStore: _b, memoryStoreExists: _c, listMemories: _d, getMemory: _e, createMemory: _f, updateMemory: _g, deleteMemory: _h, ...plain } = fakeCma();
  const s = await start(t, { cma: plain });
  assert.equal((await s.call('alice', 'GET', '/api/config')).body.memory, false);
  assert.equal((await s.call('alice', 'GET', '/api/memory')).status, 404);
  const created = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(created.status, 201);
  assert.equal(created.body.memory, false);
});
