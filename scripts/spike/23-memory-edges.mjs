// 23: what spike 22 left open. The input and the result of the five memory tools it did not
// see called (list, search, append, str_replace, delete), and what a deleted store answers:
// to a new session, to the memory calls and to a second delete.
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
// A tool call without the store ID and without the text it wrote, and the start of a result.
const brief = (frame) => {
  if (frame.type === 'agent.tool_use') return { name: frame.name, input: Object.fromEntries(Object.entries(frame.input ?? {}).map(([key, value]) => [key, key === 'store' ? 'memstore' : typeof value === 'string' ? value.slice(0, 80) : value])), permission: frame.evaluated_permission };
  return { result: (frame.content ?? []).map((block) => block.text ?? `[${block.type}]`).join(' ').replace(/memstore_[A-Za-z0-9]+/g, 'memstore').slice(0, 500), is_error: frame.is_error };
};

try {
  const store = await stores.create({ name: 'cma-desk-spike-memory', description: 'Preferences of the user and what earlier sessions learned.', metadata: { app: 'cma-desk-spike' } }, { maxRetries: 0 });
  made.stores.push(store.id);
  await stores.memories.create(store.id, { path: '/user/preferences.md', content: '사용자 선호: 답변은 표 형식, 담당 지역은 성동구\n- 응답 형식: 표\n- 담당 지역: 성동구\n' }, { maxRetries: 0 });
  await stores.memories.create(store.id, { path: '/notes/old.md', content: '지난 주 메모: 지워도 되는 내용\n' }, { maxRetries: 0 });
  out.listNoPrefix = (await all(stores.memories.list(store.id, {}))).map((item) => ({ type: item.type, path: item.path, fields: Object.keys(item).sort() }));

  // A. the other five tools, called by the agent in one turn
  const agent = await createTempAgent(client, {
    tools: [...allowAllTools(), { type: TOOLSET, default_config: { enabled: true, permission_policy: ALLOW } }],
    system: 'You are a concise assistant used in an API verification. Answer in Korean. Do exactly the memory operations the user lists, one tool call each, in the order given.',
  });
  made.agents.push(agent.id);
  const session = await createSession(client, agent.id, { resources: [attach(store.id)] });
  made.sessions.push(session.id);
  const turn = await runTurn(client, session.id, [userMessage([
    '기억 저장소에서 다음을 순서대로 한 번씩 하세요.',
    '1. memory_list로 전체 목록을 봅니다.',
    '2. memory_search로 "성동구"를 찾습니다.',
    '3. memory_append로 /user/preferences.md 끝에 "- 선호 언어: 한국어" 한 줄을 더합니다.',
    '4. memory_str_replace로 /user/preferences.md의 "성동구"를 모두 "마포구"로 바꿉니다.',
    '5. memory_delete로 /notes/old.md를 지웁니다.',
    '끝나면 "끝"이라고만 답하세요.',
  ].join('\n'))]);
  const calls = turn.frames.filter((frame) => (frame.type === 'agent.tool_use' && /^memory_/.test(frame.name ?? '')) || frame.type === 'agent.tool_result');
  out.tools = calls.map(brief);
  out.answer = textOf(turn.frames).slice(0, 200);
  out.stop = turn.idle?.stop_reason?.type ?? null;
  saveFixture('memory-tools', turn.frames);
  for (const item of out.tools) log('A', JSON.stringify(item));
  out.afterTools = (await all(stores.memories.list(store.id, { view: 'full' }))).filter((item) => item.type === 'memory').map((item) => ({ path: item.path, text: (item.content ?? '').slice(0, 200) }));

  // B. a store that is gone
  await client.beta.sessions.delete(session.id);
  made.sessions.length = 0;
  out.deleteStore = outcome(await attempt(() => stores.delete(store.id)), (value) => ({ type: value.type }));
  made.stores.length = 0;
  out.deleteAgain = outcome(await attempt(() => stores.delete(store.id)));
  out.retrieveGone = outcome(await attempt(() => stores.retrieve(store.id)));
  out.listGone = outcome(await attempt(() => all(stores.memories.list(store.id, {}))), (value) => ({ items: value.length }));
  out.createInGone = outcome(await attempt(() => stores.memories.create(store.id, { path: '/a.md', content: 'a' }, { maxRetries: 0 })));
  const orphan = await attempt(() => createSession(client, agent.id, { resources: [attach(store.id)] }));
  if (orphan.ok) made.sessions.push(orphan.value.id);
  out.sessionWithGoneStore = outcome(orphan);
  log('B', JSON.stringify({ deleteStore: out.deleteStore, deleteAgain: out.deleteAgain, retrieveGone: out.retrieveGone, listGone: out.listGone, createInGone: out.createInGone, session: out.sessionWithGoneStore }, null, 1));
} catch (error) {
  out.failed = describeError(error);
  log('FAILED', JSON.stringify(out.failed));
} finally {
  await cleanup(client, made);
  for (const id of made.stores) await attempt(() => stores.delete(id));
  out.storesLeft = (await attempt(async () => (await all(stores.list({ limit: 100 }))).filter((item) => item.metadata?.app === 'cma-desk-spike').length)).value ?? 'unknown';
  saveRaw('23-memory-edges', out);
  log('RESULT', JSON.stringify(out, null, 1));
}
