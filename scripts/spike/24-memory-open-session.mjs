// 24: what spikes 22 and 23 left open about deleting. Whether a store can be deleted while a
// session that has it attached is open, what the memory tools of that session answer
// afterwards, and whether the earlier versions of a deleted memory stay in the store.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, saveFixture, saveRaw, cleanup, log, describeError, allowAllTools, ALLOW } from './lib.mjs';

const client = createClient();
const stores = client.beta.memoryStores;
const made = { sessions: [], agents: [], stores: [] };
const out = {};

const TOOLSET = 'memory_toolset_20261030';
const attach = (id) => ({ type: 'memory_store', memory_store_id: id, access: 'read_write' });
const attempt = async (fn) => {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
};
const outcome = (result, pick = () => undefined) => (result.ok ? { ok: true, ...pick(result.value) } : result);
const all = async (page) => {
  const items = [];
  for await (const item of page) items.push(item);
  return items;
};
// A tool call without the store ID, and the start of a result.
const brief = (frame) => {
  if (frame.type === 'agent.tool_use') return { name: frame.name, input: Object.fromEntries(Object.entries(frame.input ?? {}).map(([key, value]) => [key, key === 'store' ? 'memstore' : typeof value === 'string' ? value.slice(0, 80) : value])), permission: frame.evaluated_permission };
  return { result: (frame.content ?? []).map((block) => block.text ?? `[${block.type}]`).join(' ').replace(/memstore_[A-Za-z0-9]+/g, 'memstore').slice(0, 1500), is_error: frame.is_error };
};
const memoryCalls = (frames) => frames.filter((frame) => (frame.type === 'agent.tool_use' && /^memory_/.test(frame.name ?? '')) || frame.type === 'agent.tool_result').map(brief);

try {
  const store = await stores.create({ name: 'cma-desk-spike-memory', description: 'Preferences of the user and what earlier sessions learned.', metadata: { app: 'cma-desk-spike' } }, { maxRetries: 0 });
  made.stores.push(store.id);

  // A. the versions of a memory that was deleted
  const note = await stores.memories.create(store.id, { path: '/notes/gone.md', content: 'first text\n' }, { maxRetries: 0 });
  await stores.memories.update(note.id, { memory_store_id: store.id, content: 'second text\n' }, { maxRetries: 0 });
  await stores.memories.delete(note.id, { memory_store_id: store.id });
  const versions = await attempt(() => all(stores.memoryVersions.list(store.id, { memory_id: note.id })));
  out.versionsOfDeleted = outcome(versions, (value) => ({ versions: value.map((version) => ({ operation: version.operation, hasContent: typeof version.content === 'string' ? 'in the list' : version.content === null ? 'null' : 'absent', redacted: version.redacted_at != null })) }));
  // one by one: the list gives no text in its basic view
  out.retrieveVersions = [];
  for (const version of versions.ok ? versions.value : []) {
    out.retrieveVersions.push(outcome(await attempt(() => stores.memoryVersions.retrieve(version.id, { memory_store_id: store.id })), (value) => ({ operation: value.operation, text: typeof value.content === 'string' ? value.content : value.content === null ? 'null' : 'absent' })));
  }
  out.retrieveDeleted = outcome(await attempt(() => stores.memories.retrieve(note.id, { memory_store_id: store.id })));
  log('A', JSON.stringify({ versionsOfDeleted: out.versionsOfDeleted, retrieveVersions: out.retrieveVersions, retrieveDeleted: out.retrieveDeleted }, null, 1));

  // B. a store deleted under an open session
  const agent = await createTempAgent(client, {
    tools: [...allowAllTools(), { type: TOOLSET, default_config: { enabled: true, permission_policy: ALLOW } }],
    system: 'You are a concise assistant used in an API verification. Answer in Korean. Do exactly the memory operation the user asks for, with one tool call, and then say in one line what the tool answered.',
  });
  made.agents.push(agent.id);
  const session = await createSession(client, agent.id, { resources: [attach(store.id)] });
  made.sessions.push(session.id);
  const before = await runTurn(client, session.id, [userMessage('memory_write로 /user/preferences.md에 "담당 지역: 성동구" 한 줄을 저장하세요.')]);
  out.before = { calls: memoryCalls(before.frames), stop: before.idle?.stop_reason?.type ?? null };

  out.deleteWhileOpen = outcome(await attempt(() => stores.delete(store.id)), (value) => ({ type: value.type }));
  if (out.deleteWhileOpen.ok) made.stores.length = 0;
  log('B', JSON.stringify({ before: out.before, deleteWhileOpen: out.deleteWhileOpen }, null, 1));

  const after = await runTurn(client, session.id, [userMessage('memory_write로 /user/preferences.md에 "담당 지역: 마포구" 한 줄을 저장하세요.')]);
  out.after = { calls: memoryCalls(after.frames), answer: textOf(after.frames).slice(0, 300), stop: after.idle?.stop_reason?.type ?? null, errors: after.frames.filter((frame) => frame.type === 'session.error').map((frame) => frame.error?.type ?? 'error') };
  const list = await runTurn(client, session.id, [userMessage('memory_list로 목록을 보세요.')]);
  out.afterList = { calls: memoryCalls(list.frames), answer: textOf(list.frames).slice(0, 300), stop: list.idle?.stop_reason?.type ?? null };
  saveFixture('memory-gone', [...after.frames, ...list.frames]);
  log('B', JSON.stringify({ after: out.after, afterList: out.afterList }, null, 1));
} catch (error) {
  out.failed = describeError(error);
  log('FAILED', JSON.stringify(out.failed));
} finally {
  await cleanup(client, made);
  for (const id of made.stores) await attempt(() => stores.delete(id));
  out.storesLeft = (await attempt(async () => (await all(stores.list({ limit: 100 }))).filter((item) => item.metadata?.app === 'cma-desk-spike').length)).value ?? 'unknown';
  saveRaw('24-memory-open-session', out);
  log('RESULT', JSON.stringify(out, null, 1));
}
