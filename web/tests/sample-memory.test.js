// Sample mode's memory stores: the same calls and answers as createCma's (cma.js), and the
// scripted turn in which the sample agent saves what the user asks it to remember.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { STREAM_READY } from '../cma.js';
import { toolsForMode, MODES } from '../modes.js';
import { createSampleCma, createSampleMemory, loadSampleScript } from '../sample.js';

const script = loadSampleScript();
const tick = () => new Promise((resolve) => setImmediate(resolve));
const sha = (text) => createHash('sha256').update(text).digest('hex');
const coded = (code, status) => (error) => error?.name === 'CmaError' && error.code === code && error.status === status;
const T0 = Date.parse('2026-12-12T03:00:00Z');

test('a sample store lists its memories by path without their text and reads one with it', async () => {
  const memory = createSampleMemory({ now: () => T0 });
  const { id } = await memory.createMemoryStore();
  assert.match(id, /^memstore_sample/);
  assert.deepEqual(await memory.listMemories(id), []);
  const second = await memory.createMemory(id, { path: '/user/preferences.md', content: '표로 답한다\n' });
  const first = await memory.createMemory(id, { path: '/notes/a.md', content: '' });
  assert.deepEqual(second, { id: second.id, path: '/user/preferences.md', size: 17, sha: sha('표로 답한다\n'), updatedAt: '2026-12-12T03:00:00.000Z' });
  assert.match(second.id, /^mem_sample/);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(await memory.listMemories(id), [first, second]);
  assert.deepEqual(await memory.getMemory(id, second.id), { ...second, content: '표로 답한다\n' });
});

test('a sample store answers a path that exists and a stale hash with a conflict, and writes nothing', async () => {
  const memory = createSampleMemory();
  const { id } = await memory.createMemoryStore();
  const made = await memory.createMemory(id, { path: '/a.md', content: 'one' });
  await assert.rejects(() => memory.createMemory(id, { path: '/a.md', content: 'two' }), coded('conflict', 409));
  await assert.rejects(() => memory.updateMemory(id, made.id, { content: 'two', sha: sha('other') }), coded('conflict', 409));
  assert.equal((await memory.getMemory(id, made.id)).content, 'one');
  const updated = await memory.updateMemory(id, made.id, { content: 'two', sha: made.sha });
  assert.equal(updated.id, made.id);
  assert.equal(updated.sha, sha('two'));
  assert.equal((await memory.getMemory(id, made.id)).content, 'two');
});

test('a sample store does not answer for a memory of another store, a deleted memory or a deleted store', async () => {
  const memory = createSampleMemory();
  const mine = (await memory.createMemoryStore()).id;
  const other = (await memory.createMemoryStore()).id;
  assert.notEqual(mine, other);
  const made = await memory.createMemory(mine, { path: '/a.md', content: 'one' });
  const missing = coded('not_found', 404);
  await assert.rejects(() => memory.getMemory(other, made.id), missing);
  await assert.rejects(() => memory.updateMemory(other, made.id, { content: 'x', sha: made.sha }), missing);
  await assert.rejects(() => memory.deleteMemory(other, made.id), missing);
  await memory.deleteMemory(mine, made.id);
  await assert.rejects(() => memory.getMemory(mine, made.id), missing);
  await assert.rejects(() => memory.deleteMemory(mine, made.id), missing);
  assert.equal(await memory.memoryStoreExists(mine), true);
  await memory.deleteMemoryStore(mine);
  await memory.deleteMemoryStore(mine); // a store that is gone is fine
  assert.equal(await memory.memoryStoreExists(mine), false);
  await assert.rejects(() => memory.listMemories(mine), missing);
  await assert.rejects(() => memory.createMemory(mine, { path: '/b.md', content: '' }), missing);
  assert.deepEqual(await memory.listMemories(other), []);
});

// One session on a sample CMA whose frames come as fast as the event loop turns.
async function session({ mode = 'ask', store = true } = {}) {
  const cma = createSampleCma(script, { frameMs: 0, sleep: tick });
  const memoryStoreId = store ? (await cma.createMemoryStore()).id : undefined;
  const { id } = await cma.createSession({ model: 'global.anthropic.claude-sonnet-5-5', tools: toolsForMode(mode), title: 'New session', memoryStoreId });
  const controller = new AbortController();
  const frames = cma.stream(id, { signal: controller.signal })[Symbol.asyncIterator]();
  assert.equal((await frames.next()).value, STREAM_READY);
  async function say(text) {
    await cma.send(id, { type: 'user.message', content: [{ type: 'text', text }] });
    const part = [];
    for (;;) {
      const { value, done } = await frames.next();
      if (done) break;
      part.push(value);
      if (value.type === 'session.status_idle') break;
    }
    return part;
  }
  return { cma, id, memoryStoreId, say, close: () => controller.abort() };
}

test('the sample script has a memory turn: one memory_write call that needs no answer, its result and a reply', () => {
  const turn = script.special.memory;
  assert.equal(turn.name, 'memory');
  assert.ok(turn.match.includes('기억') && turn.match.includes('remember'));
  assert.equal(turn.confirm, undefined);
  assert.equal(turn.after, undefined);
  const [call] = turn.events.filter((event) => event.type === 'agent.tool_use');
  assert.equal(call.name, 'memory_write');
  assert.equal(call.evaluated_permission, 'allow');
  assert.deepEqual(Object.keys(call.input), ['store', 'path', 'content']);
  assert.equal(turn.events.find((event) => event.type === 'agent.tool_result').tool_use_id, call.id);
  assert.match(turn.events.findLast((event) => event.type === 'agent.message').content[0].text, /\/memory/);
});

// In plan mode the sample answers every message with its plan turn (sample.js).
test('a message that asks to remember something saves it in the store of the session, whatever the permission mode', async (t) => {
  for (const mode of MODES.filter((name) => name !== 'plan')) {
    const s = await session({ mode });
    t.after(s.close);
    const frames = await s.say('기억해 줘: 답은 표로 받고 싶어');
    const call = frames.find((frame) => frame.type === 'agent.tool_use');
    assert.equal(call.name, 'memory_write', mode);
    assert.equal(call.evaluated_permission, 'allow', mode);
    assert.equal(call.input.store, s.memoryStoreId);
    assert.match(call.input.content, /답은 표로 받고 싶어/);
    assert.equal(frames.find((frame) => frame.type === 'agent.tool_result').tool_use_id, call.id);
    assert.deepEqual(frames.at(-1).stop_reason, { type: 'end_turn' }, 'the turn does not wait for the user');
    const [saved] = await s.cma.listMemories(s.memoryStoreId);
    assert.equal(saved.path, call.input.path);
    assert.equal((await s.cma.getMemory(s.memoryStoreId, saved.id)).content, call.input.content);
  }
});

test('saving twice keeps one memory at the path, with the newer text', async (t) => {
  const s = await session();
  t.after(s.close);
  await s.say('기억해 줘: 첫 번째');
  await s.say('remember this: second');
  const list = await s.cma.listMemories(s.memoryStoreId);
  assert.equal(list.length, 1);
  assert.match((await s.cma.getMemory(s.memoryStoreId, list[0].id)).content, /second/);
});

test('a session without a store replays the memory turn and saves nothing', async (t) => {
  const s = await session({ store: false });
  t.after(s.close);
  const frames = await s.say('기억해 줘: 답은 표로');
  assert.equal(frames.find((frame) => frame.type === 'agent.tool_use').name, 'memory_write');
  assert.deepEqual(frames.at(-1).stop_reason, { type: 'end_turn' });
});

test('a memory saved in one session is there for the next session of the same store', async (t) => {
  const cma = createSampleCma(script, { frameMs: 0, sleep: tick });
  const { id: store } = await cma.createMemoryStore();
  const tools = toolsForMode('ask');
  const one = await cma.createSession({ model: 'm', tools, title: 'one', memoryStoreId: store });
  const made = await cma.createMemory(store, { path: '/user/preferences.md', content: '표로 답한다\n' });
  await cma.deleteSession(one.id);
  await cma.createSession({ model: 'm', tools, title: 'two', memoryStoreId: store });
  assert.deepEqual((await cma.listMemories(store)).map((entry) => entry.id), [made.id]);
  t.diagnostic('the store outlives the session that wrote it');
});
