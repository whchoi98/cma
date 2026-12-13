// 22: memory stores. The store and memory operations an application calls, the memory toolset
// of an agent, a store attached to two sessions in a row, and what a session accepts when its
// tools and its resources disagree.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, summarize, saveFixture, saveRaw, cleanup, log, describeError, allowAllTools, ALLOW, ASK } from './lib.mjs';

const client = createClient();
const stores = client.beta.memoryStores;
const made = { sessions: [], agents: [], stores: [] };
const out = {};

const TOOLSET = 'memory_toolset_20261030';
const memoryToolset = (policy = ALLOW) => ({ type: TOOLSET, default_config: { enabled: true, permission_policy: policy } });
const attach = (id, extra = {}) => ({ type: 'memory_store', memory_store_id: id, access: 'read_write', ...extra });
const attempt = async (fn) => {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
};
const outcome = (result, pick = () => undefined) => (result.ok ? { ok: true, ...pick(result.value) } : result);

const brief = (frame) => {
  const o = { type: frame.type };
  for (const key of ['id', 'name', 'input', 'evaluated_permission', 'stop_reason', 'is_error', 'tool_use_id', 'mcp_server_name']) {
    if (frame[key] !== undefined) o[key] = frame[key];
  }
  if (/tool_result$/.test(frame.type)) o.text = (frame.content ?? []).map((b) => b.text ?? `[${b.type}]`).join(' ').slice(0, 400);
  return o;
};
const show = (label, frames) => {
  log(`--- ${label}: ${frames.length} frames`);
  for (const frame of frames) {
    if (/^(span\.|session\.thread_|session\.usage)/.test(frame.type)) continue;
    log('   ', JSON.stringify(brief(frame)).slice(0, 900));
  }
};
const memoryFrames = (frames) => frames.filter((frame) => /memory/.test(frame.name ?? '') || /memory/.test(frame.type));
const all = async (page) => {
  const items = [];
  for await (const item of page) items.push(item);
  return items;
};

try {
  // A. the store and its memories, as the application sees them
  const store = await stores.create({ name: 'cma-desk-spike-memory', description: 'Preferences of the user and what earlier sessions learned.', metadata: { app: 'cma-desk-spike' } }, { maxRetries: 0 });
  made.stores.push(store.id);
  out.store = { fields: Object.keys(store).sort(), backend: store.backend, metadata: store.metadata };

  const twin = await attempt(() => stores.create({ name: 'cma-desk-spike-memory' }, { maxRetries: 0 }));
  if (twin.ok) made.stores.push(twin.value.id);
  out.sameName = outcome(twin, (value) => ({ distinctId: value.id !== store.id }));

  const first = await stores.memories.create(store.id, { path: '/notes/seed.md', content: '# Seed\n\nWritten through the API.\n' }, { maxRetries: 0 });
  out.memory = { fields: Object.keys(first).sort(), size: first.content_size_bytes };
  out.conflict = outcome(await attempt(() => stores.memories.create(store.id, { path: '/notes/seed.md', content: 'again' }, { maxRetries: 0 })));
  out.listBasic = (await all(stores.memories.list(store.id, { path_prefix: '/' }))).map((item) => ({ type: item.type, path: item.path, content: item.content === undefined ? 'absent' : item.content === null ? 'null' : 'present' }));
  out.listDepth1 = (await all(stores.memories.list(store.id, { path_prefix: '/', depth: 1 }))).map((item) => ({ type: item.type, path: item.path }));
  out.listFull = (await all(stores.memories.list(store.id, { path_prefix: '/', view: 'full' }))).map((item) => ({ type: item.type, path: item.path, content: typeof item.content }));
  const read = await stores.memories.retrieve(first.id, { memory_store_id: store.id });
  out.retrieve = { content: typeof read.content, sha: typeof read.content_sha256, fields: Object.keys(read).sort() };
  out.stalePrecondition = outcome(await attempt(() => stores.memories.update(first.id, { memory_store_id: store.id, content: 'stale', precondition: { type: 'content_sha256', content_sha256: '0'.repeat(64) } }, { maxRetries: 0 })));
  const updated = await attempt(() => stores.memories.update(first.id, { memory_store_id: store.id, content: '# Seed\n\nChanged through the API.\n', precondition: { type: 'content_sha256', content_sha256: read.content_sha256 } }, { maxRetries: 0 }));
  out.update = outcome(updated, (value) => ({ shaChanged: value.content_sha256 !== read.content_sha256, sameId: value.id === first.id }));
  out.foreignStore = outcome(await attempt(() => stores.memories.retrieve(first.id, { memory_store_id: twin.ok ? twin.value.id : store.id })));
  out.versions = (await all(stores.memoryVersions.list(store.id, { memory_id: first.id }))).map((version) => ({ operation: version.operation, actor: version.created_by?.type, fields: Object.keys(version).sort() }));
  log('A', JSON.stringify({ store: out.store, sameName: out.sameName, conflict: out.conflict, stale: out.stalePrecondition, update: out.update, foreign: out.foreignStore }, null, 1));

  // B. the toolset on an agent, and the policies it takes
  const agent = await createTempAgent(client, {
    tools: [...allowAllTools(), memoryToolset()],
    system: 'You are a concise assistant used in an API verification. Answer in Korean. A memory store may be attached: read it before you answer a question about the user, and save what the user asks you to remember.',
  });
  made.agents.push(agent.id);
  out.agentToolset = agent.tools.find((tool) => tool.type === TOOLSET) ?? null;
  const autoAgent = await attempt(() => createTempAgent(client, { tools: [...allowAllTools(), memoryToolset({ type: 'auto' })] }));
  if (autoAgent.ok) made.agents.push(autoAgent.value.id);
  out.autoPolicy = outcome(autoAgent);
  const bare = await attempt(() => createTempAgent(client, { tools: [...allowAllTools(), { type: TOOLSET }] }));
  if (bare.ok) made.agents.push(bare.value.id);
  out.bareToolset = outcome(bare, (value) => ({ toolset: value.tools.find((tool) => tool.type === TOOLSET) }));
  log('B', JSON.stringify({ agentToolset: out.agentToolset, auto: out.autoPolicy, bare: out.bareToolset }, null, 1));

  // C. first session: the agent saves a memory
  const one = await createSession(client, agent.id, { resources: [attach(store.id, { instructions: 'Memory of this user across sessions. Save what the user asks to remember.' })] });
  made.sessions.push(one.id);
  out.sessionResources = (one.resources ?? []).map((resource) => ({ ...resource, memory_store_id: resource.memory_store_id ? 'memstore' : undefined }));
  {
    const turn = await runTurn(client, one.id, [userMessage('기억해 두세요: 나는 답을 표로 받는 것을 선호하고, 담당 지역은 성동구입니다. 저장한 뒤 "저장했습니다"라고만 답하세요.')]);
    show('C save', turn.frames);
    out.save = { stop: turn.idle?.stop_reason?.type ?? null, counts: summarize(turn.frames), memory: memoryFrames(turn.frames).map(brief), answer: textOf(turn.frames).slice(0, 200) };
    saveFixture('memory-save', turn.frames);
  }
  out.afterSave = (await all(stores.memories.list(store.id, { path_prefix: '/', view: 'full' }))).filter((item) => item.type === 'memory').map((item) => ({ path: item.path, bytes: item.content_size_bytes, text: (item.content ?? '').slice(0, 200) }));
  out.agentVersions = (await all(stores.memoryVersions.list(store.id, {}))).filter((version) => version.created_by?.type !== 'api_actor').slice(0, 3).map((version) => ({ operation: version.operation, actor: version.created_by?.type, actorFields: Object.keys(version.created_by ?? {}).sort() }));
  log('C stored', JSON.stringify({ afterSave: out.afterSave, agentVersions: out.agentVersions }, null, 1));

  // D. second session, same store: the agent reads what the first one saved
  const two = await createSession(client, agent.id, { resources: [attach(store.id)] });
  made.sessions.push(two.id);
  {
    const turn = await runTurn(client, two.id, [userMessage('내가 답을 어떤 형식으로 받는 것을 선호하는지, 담당 지역이 어디인지 기억에서 확인해 한 문장으로 답하세요.')]);
    show('D recall', turn.frames);
    out.recall = { stop: turn.idle?.stop_reason?.type ?? null, memory: memoryFrames(turn.frames).map(brief), answer: textOf(turn.frames).slice(0, 300) };
    saveFixture('memory-recall', turn.frames);
  }

  // E. a change through the API reaches a session that is already open
  {
    const current = (await all(stores.memories.list(store.id, { path_prefix: '/', view: 'full' }))).filter((item) => item.type === 'memory' && item.path !== '/notes/seed.md');
    out.edited = [];
    for (const item of current) {
      const next = (item.content ?? '').replaceAll('성동구', '마포구');
      if (next === item.content) continue;
      const result = await attempt(() => stores.memories.update(item.id, { memory_store_id: store.id, content: next, precondition: { type: 'content_sha256', content_sha256: item.content_sha256 } }, { maxRetries: 0 }));
      out.edited.push({ path: item.path, ...outcome(result) });
    }
    const turn = await runTurn(client, two.id, [userMessage('기억을 다시 읽고 내 담당 지역만 답하세요.')]);
    show('E after API edit', turn.frames);
    out.afterEdit = { memory: memoryFrames(turn.frames).map((frame) => ({ type: frame.type, name: frame.name })), answer: textOf(turn.frames).slice(0, 200) };
  }

  // F. an agent without the toolset: can the session bring it, and must it?
  const plain = await createTempAgent(client, { tools: allowAllTools() });
  made.agents.push(plain.id);
  const override = await attempt(() => createSession(client, { type: 'agent_with_overrides', id: plain.id, tools: [...allowAllTools(), memoryToolset()] }, { resources: [attach(store.id)] }));
  if (override.ok) made.sessions.push(override.value.id);
  out.sessionBringsToolset = outcome(override, (value) => ({ tools: (value.agent?.tools ?? []).map((tool) => tool.type) }));
  const noToolset = await attempt(() => createSession(client, plain.id, { resources: [attach(store.id)] }));
  if (noToolset.ok) made.sessions.push(noToolset.value.id);
  out.storeWithoutToolset = outcome(noToolset);

  // G. the toolset with no store attached
  const noStore = await attempt(() => createSession(client, agent.id));
  if (noStore.ok) made.sessions.push(noStore.value.id);
  out.toolsetWithoutStore = outcome(noStore);
  if (noStore.ok) {
    const turn = await runTurn(client, noStore.value.id, [userMessage('기억 저장소가 연결되어 있는지 한 문장으로 답하세요.')]);
    out.toolsetWithoutStore.memory = memoryFrames(turn.frames).map(brief);
    out.toolsetWithoutStore.answer = textOf(turn.frames).slice(0, 200);
  }

  // H. a tools update of a session that has a store: with the toolset, without it, and asking
  const keep = await attempt(() => client.beta.sessions.update(two.id, { agent: { tools: [...allowAllTools(), memoryToolset()] } }, { maxRetries: 0 }));
  out.updateKeepsToolset = outcome(keep, (value) => ({ tools: value.agent.tools.map((tool) => tool.type) }));
  const drop = await attempt(() => client.beta.sessions.update(two.id, { agent: { tools: allowAllTools() } }, { maxRetries: 0 }));
  out.updateDropsToolset = outcome(drop, (value) => ({ tools: value.agent.tools.map((tool) => tool.type) }));
  const ask = await attempt(() => client.beta.sessions.update(two.id, { agent: { tools: [...allowAllTools(), { type: TOOLSET, default_config: { enabled: true, permission_policy: ALLOW }, configs: [{ name: 'memory_write', enabled: true, permission_policy: ASK }] }] } }, { maxRetries: 0 }));
  out.updateAsksForWrites = outcome(ask, (value) => ({ toolset: value.agent.tools.find((tool) => tool.type === TOOLSET) }));
  const readOnly = await attempt(() => client.beta.sessions.update(two.id, { agent: { tools: [...allowAllTools(), { type: TOOLSET, default_config: { enabled: true, permission_policy: ALLOW }, configs: ['memory_write', 'memory_str_replace', 'memory_append', 'memory_delete'].map((name) => ({ name, enabled: false })) }] } }, { maxRetries: 0 }));
  out.updateTurnsWritesOff = outcome(readOnly, (value) => ({ toolset: value.agent.tools.find((tool) => tool.type === TOOLSET) }));
  log('F-H', JSON.stringify({ brings: out.sessionBringsToolset, without: out.storeWithoutToolset, noStore: out.toolsetWithoutStore, keep: out.updateKeepsToolset, drop: out.updateDropsToolset, ask: out.updateAsksForWrites, off: out.updateTurnsWritesOff }, null, 1));

  // I. deleting a memory and the store
  out.deleteMemory = outcome(await attempt(() => stores.memories.delete(first.id, { memory_store_id: store.id })), (value) => ({ type: value.type }));
} catch (error) {
  out.failed = describeError(error);
  log('FAILED', JSON.stringify(out.failed));
} finally {
  await cleanup(client, made);
  out.deleteStores = [];
  for (const id of made.stores) {
    const result = await attempt(() => stores.delete(id));
    out.deleteStores.push(outcome(result, (value) => ({ type: value.type })));
  }
  out.storesLeft = (await attempt(async () => (await all(stores.list({ limit: 100 }))).filter((item) => item.metadata?.app === 'cma-desk-spike').length)).value ?? 'unknown';
  saveRaw('22-memory-store', out);
  log('RESULT', JSON.stringify(out, null, 1));
}
