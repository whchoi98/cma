// Sample mode: an in-memory stand-in for CMA that replays scripted turns, so the screen can
// be shown and tested without AWS. It has the methods of createCma (cma.js).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CmaError, STREAM_READY } from './cma.js';
import { openedFile, uploadKey } from './files.js';
import { createMemoryStore } from './store.js';
import { isPlanGoAhead } from './tools.js';

const AGENT = 'cma-desk';
const THREAD = 'sthr_sample';
const INTERRUPTED = 'Tool execution was interrupted before completion. Please retry.';
const ID_KEYS = ['model_request_start_id', 'tool_use_id', 'mcp_tool_use_id'];
const DELTA_CHARS = 12;
const NO_STORE = 'memstore_none'; // what a tool call names in a session without a memory store
const isDelta = (frame) => frame.type === 'event_start' || frame.type === 'event_delta';
const isToolUse = (event) => event.type === 'agent.tool_use' || event.type === 'agent.mcp_tool_use';
const textBlock = (text) => [{ type: 'text', text }];

export const loadSampleScript = () => JSON.parse(readFileSync(new URL('./sample-events.json', import.meta.url), 'utf8'));

// Memory stores kept in this process, with the calls and the answers of createCma's
// (cma.js): a path that exists and a stale hash are a conflict, and a store or a memory
// that is not there is not found. `write` is what the sample agent's memory_write does.
export function createSampleMemory({ now = Date.now } = {}) {
  const stores = new Map(); // store id -> Map(memory id -> { id, path, content, updatedAt })
  let made = 0;
  const nextId = (prefix) => `${prefix}_sample${String((made += 1)).padStart(4, '0')}`;
  const gone = (what) => new CmaError('not_found', 404, `no such ${what}`);
  const hash = (text) => createHash('sha256').update(text).digest('hex');
  const entry = ({ id, path, content, updatedAt }) => ({ id, path, size: Buffer.byteLength(content), sha: hash(content), updatedAt });
  const stamp = () => new Date(now()).toISOString();
  function storeOf(id) {
    const store = stores.get(id);
    if (!store) throw gone('memory store');
    return store;
  }
  function memoryOf(storeId, memoryId) {
    const memory = storeOf(storeId).get(memoryId);
    if (!memory) throw gone('memory');
    return memory;
  }
  const atPath = (store, path) => [...store.values()].find((memory) => memory.path === path);
  function add(store, path, content) {
    const memory = { id: nextId('mem'), path, content, updatedAt: stamp() };
    store.set(memory.id, memory);
    return memory;
  }

  return {
    async createMemoryStore() {
      const id = nextId('memstore');
      stores.set(id, new Map());
      return { id };
    },
    async memoryStoreExists(id) {
      return stores.has(id);
    },
    async deleteMemoryStore(id) {
      stores.delete(id);
    },
    async listMemories(storeId) {
      return [...storeOf(storeId).values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(entry);
    },
    async getMemory(storeId, memoryId) {
      const memory = memoryOf(storeId, memoryId);
      return { ...entry(memory), content: memory.content };
    },
    async createMemory(storeId, { path, content }) {
      const store = storeOf(storeId);
      if (atPath(store, path)) throw new CmaError('conflict', 409, 'a memory already exists at this path');
      return entry(add(store, path, content));
    },
    async updateMemory(storeId, memoryId, { content, sha }) {
      const memory = memoryOf(storeId, memoryId);
      if (hash(memory.content) !== sha) throw new CmaError('conflict', 409, 'the memory changed since it was read');
      Object.assign(memory, { content, updatedAt: stamp() });
      return entry(memory);
    },
    async deleteMemory(storeId, memoryId) {
      memoryOf(storeId, memoryId);
      stores.get(storeId).delete(memoryId);
    },
    // Creates the memory at `path` or replaces its text. Nothing happens without the store.
    write(storeId, path, content) {
      const store = stores.get(storeId);
      if (!store) return;
      const memory = atPath(store, path);
      if (memory) Object.assign(memory, { content, updatedAt: stamp() });
      else add(store, path, content);
    },
  };
}

// The permission policy the session's tools give one tool call.
function policyOf(tools, event) {
  if (event.type === 'agent.tool_use') {
    const set = tools.find((tool) => tool.type === 'agent_toolset_20260401');
    const named = set?.configs?.find((config) => config.name === event.name);
    return (named ?? set?.default_config)?.permission_policy?.type ?? 'always_allow';
  }
  const set = tools.find((tool) => tool.type === 'mcp_toolset' && tool.mcp_server_name === event.mcp_server_name);
  return set?.default_config?.permission_policy?.type ?? 'always_allow';
}

// Plan mode turns the writing tools off (modes.js).
const planMode = (tools) => tools.find((tool) => tool.type === 'agent_toolset_20260401')?.configs?.some((config) => config.name === 'bash' && config.enabled === false) === true;

// `{name}` in a string of the script, for the names in `vars`; other braces stay.
function fill(value, vars) {
  if (typeof value === 'string') return value.replace(/\{([a-z]+)\}/g, (whole, name) => (Object.hasOwn(vars, name) ? vars[name] : whole));
  if (Array.isArray(value)) return value.map((item) => fill(item, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, vars)]));
  return value;
}

// The answers in the result of an AskUserQuestion call (tools.js writes them as "question"="answer"
// pairs), as a Markdown list.
function answerList(text) {
  const lines = [];
  for (const [, question, answer] of String(text).matchAll(/("(?:[^"\\]|\\.)*")=("(?:[^"\\]|\\.)*")/g)) {
    try {
      lines.push(`- **${JSON.parse(question)}** ${JSON.parse(answer)}`);
    } catch {
      // not a pair this file can read
    }
  }
  return lines.join('\n');
}

// `session.usage` carries the running total of the session, not the cost of one turn.
const noUsage = () => ({
  active_seconds: 0,
  cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
  cache_read_input_tokens: 0,
  input_tokens: 0,
  list_cost: { amount: '0', currency: 'USD' },
  output_tokens: 0,
  server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
});

function addUsage(total, part) {
  if (!part) return;
  total.active_seconds = Math.round((total.active_seconds + part.active_seconds) * 1000) / 1000;
  total.input_tokens += part.input_tokens;
  total.output_tokens += part.output_tokens;
  total.cache_read_input_tokens += part.cache_read_input_tokens;
  total.cache_creation.ephemeral_5m_input_tokens += part.cache_creation.ephemeral_5m_input_tokens;
  total.list_cost.amount = String(Number(total.list_cost.amount) + Number(part.list_cost.amount));
}

// script: { turns: [part], special?: { plan, image, bash, <name>: part with `match` } }, where a
// part is { events, usage, confirm?: { allow: part, deny: part }, after?: { ok: part, error: part } }.
// Each user message replays the next turn (the list starts over after the last one), one
// frame every frameMs. A part with `confirm` ends in a tool call and stops there until the
// confirmation comes, unless the session's tools allow that tool. A part with `after` ends
// in a custom tool call, which always waits for its result.
// A special turn takes no place in that order: `plan` answers every message of a session in
// plan mode, `image` a message with an image, `bash` a line that starts with "!", and one
// with `match` a message that holds one of those words. In a turn with `match`, `{text}` is
// the message and `{store}` the memory store of the session; a memory_write call of the
// script writes into that store, so /memory shows what the sample agent saved.
export function createSampleCma(script, { frameMs = 40, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now } = {}) {
  if (!Array.isArray(script?.turns) || script.turns.length === 0) throw new Error('the sample script has no turns');
  const sessions = new Map();
  const { write: writeMemory, ...memory } = createSampleMemory({ now });
  let created = 0;

  const notFound = (id) => new CmaError('not_found', 404, `session ${id} does not exist`);
  const invalid = (message) => new CmaError('invalid', 400, message);
  function get(id) {
    const session = sessions.get(id);
    if (!session) throw notFound(id);
    return session;
  }

  const nextId = (session) => `sevt_s${String((session.counter += 1)).padStart(5, '0')}`;

  // Hands a frame to the open streams; an event (not a delta) also joins the history. The
  // session's status follows the status events, so a reader of the stream never sees it late.
  function emit(session, frame) {
    let out = frame;
    if (!isDelta(frame)) {
      out = { ...frame, processed_at: new Date(now()).toISOString() };
      session.events.push(out);
      if (isToolUse(out)) session.open.set(out.id, out.type);
      if (out.type === 'agent.tool_use' && out.name === 'memory_write' && session.memoryStoreId) writeMemory(session.memoryStoreId, out.input.path, out.input.content);
      if (out.type.endsWith('tool_result')) session.open.delete(out.tool_use_id ?? out.mcp_tool_use_id);
      if (out.type === 'session.status_running') session.status = 'running';
      if (out.type === 'session.status_idle') session.status = 'idle';
    }
    for (const subscriber of session.subscribers) subscriber.push(out);
  }

  // The script's events as frames of this session: new ids, references kept, the tool call's
  // permission as the session's tools decide it, and the text of a message as deltas first.
  function build(session, ids, events, vars = {}) {
    const frames = [];
    for (const source of events) {
      const event = structuredClone(source);
      ids.set(source.id, nextId(session));
      event.id = ids.get(source.id);
      for (const key of ID_KEYS) {
        if (event[key] === undefined) continue;
        if (!ids.has(event[key])) throw new Error(`the sample script refers to an unknown event: ${event[key]}`);
        event[key] = ids.get(event[key]);
      }
      if (isToolUse(event) && event.evaluated_permission === 'ask') {
        const policy = policyOf(session.tools, event);
        if (policy !== 'always_ask') {
          event.evaluated_permission = 'allow';
          event.evaluation = policy === 'auto' ? { type: 'auto', evaluated_permission: { type: 'allow', reason_code: 'sample' } } : { type: 'always_allow' };
        }
      }
      if (event.content) event.content = fill(event.content, { rejection: '', ...vars });
      if (event.input) event.input = fill(event.input, vars);
      if (event.type === 'agent.message') {
        frames.push({ type: 'event_start', event: { id: event.id, type: event.type } });
        const chars = Array.from(event.content[0].text);
        for (let i = 0; i < chars.length; i += DELTA_CHARS) {
          const text = chars.slice(i, i + DELTA_CHARS).join('');
          frames.push({ type: 'event_delta', event_id: event.id, delta: { type: 'content_delta', index: 0, content: { type: 'text', text } } });
        }
      }
      frames.push(event);
    }
    return frames;
  }

  const running = (session) => [
    { id: nextId(session), type: 'session.status_running' },
    { id: nextId(session), type: 'session.thread_status_running', agent_name: AGENT, session_thread_id: THREAD },
  ];

  // The three events that close a stretch of work. `usages` are added to the running total.
  function ending(session, usages, stopReason) {
    for (const usage of usages) addUsage(session.usage, usage);
    return [
      { id: nextId(session), type: 'session.thread_status_idle', agent_name: AGENT, stop_reason: stopReason, session_thread_id: THREAD, stop_details: null },
      { id: nextId(session), type: 'session.usage', usage: structuredClone(session.usage) },
      { id: nextId(session), type: 'session.status_idle', stop_reason: stopReason, stop_details: null },
    ];
  }

  // Emits the frames one every frameMs, the first at once. An interrupt stops it.
  async function play(session, frames) {
    const run = { stopped: false };
    session.run = run;
    session.status = 'running';
    for (let i = 0; i < frames.length; i += 1) {
      if (i > 0) await sleep(frameMs);
      if (run.stopped) return;
      emit(session, frames[i]);
    }
    session.run = null;
    // a message that came during the turn starts the next one
    if (!session.pending && session.queue.length > 0) startTurn(session, session.queue.shift());
  }

  // The turn a message replays, and the values its `{name}` marks stand for.
  function chooseTurn(session, content) {
    const special = script.special ?? {};
    const text = content.find((block) => block.type === 'text')?.text ?? '';
    const images = content.filter((block) => block.type === 'image').length;
    if (special.plan && planMode(session.tools)) return { turn: special.plan, vars: {} };
    if (special.image && images > 0) return { turn: special.image, vars: { images: String(images) } };
    if (special.bash && text.startsWith('!')) return { turn: special.bash, vars: { command: text.slice(1).trim() } };
    const lower = text.toLowerCase();
    const matched = Object.values(special).find((turn) => turn.match?.some((word) => lower.includes(word)));
    if (matched) return { turn: matched, vars: { text: text.trim(), store: session.memoryStoreId ?? NO_STORE } };
    const turn = script.turns[session.turn % script.turns.length];
    session.turn += 1;
    return { turn, vars: {} };
  }

  // Plays `head`, then the part and every part after it that needs nobody: it stops at a
  // tool call the user is asked about and at a custom tool call.
  function playPart(session, first, ids, vars, head) {
    const frames = [...head];
    const usages = [];
    let stop = { type: 'end_turn' };
    for (let part = first; part; ) {
      const built = build(session, ids, part.events, vars);
      frames.push(...built);
      usages.push(part.usage);
      const asked = part.confirm && built.find((frame) => frame.evaluated_permission === 'ask');
      const custom = part.after && built.find((frame) => frame.type === 'agent.custom_tool_use');
      const waiting = asked || custom;
      if (waiting) {
        session.pending = { kind: asked ? 'confirm' : 'custom', part, ids, vars, toolUseId: waiting.id };
        stop = { type: 'requires_action', event_ids: [waiting.id] };
        break;
      }
      part = part.confirm?.allow;
    }
    frames.push(...ending(session, usages, stop));
    play(session, frames);
  }

  function startTurn(session, content) {
    const { turn, vars } = chooseTurn(session, content);
    playPart(session, turn, new Map(), vars, [...running(session), { id: nextId(session), type: 'user.message', content }]);
  }

  function confirm(session, event) {
    const { pending } = session;
    const known = event.result === 'allow' || event.result === 'deny';
    if (pending?.kind !== 'confirm' || session.status !== 'idle' || event.tool_use_id !== pending.toolUseId || !known) throw invalid('no tool call is waiting for this confirmation');
    session.pending = null;
    const echo = { id: nextId(session), type: 'user.tool_confirmation', tool_use_id: event.tool_use_id, result: event.result };
    if (event.result === 'deny' && event.deny_message) echo.deny_message = event.deny_message;
    const rejection = echo.deny_message ? ` Rejection message: ${echo.deny_message}` : '';
    playPart(session, pending.part.confirm[event.result], pending.ids, { ...pending.vars, rejection }, [echo, ...running(session)]);
  }

  // The result of the custom tool call the turn waits on. Like CMA, a second result for a
  // call that has one is taken without an error and changes nothing.
  function customResult(session, event) {
    const { pending } = session;
    const id = event.custom_tool_use_id;
    if (session.answered.has(id)) return;
    if (pending?.kind !== 'custom' || session.status !== 'idle' || id !== pending.toolUseId) throw invalid('no custom tool call is waiting for this result');
    session.pending = null;
    session.answered.add(id);
    const content = typeof event.content === 'string' ? textBlock(event.content) : structuredClone(event.content ?? []);
    const isError = event.is_error === true;
    const echo = { id: nextId(session), type: 'user.custom_tool_result', content, is_error: isError, custom_tool_use_id: id };
    const answer = answerList(content.map((block) => block.text ?? '').join('\n'));
    playPart(session, pending.part.after[isError ? 'error' : 'ok'], pending.ids, { ...pending.vars, answer }, [echo, ...running(session)]);
  }

  // Stops the turn at once: tool calls without a result are closed as interrupted.
  function interrupt(session) {
    if (session.run) session.run.stopped = true;
    session.run = null;
    session.pending = null;
    session.queue.length = 0;
    const frames = [];
    for (const [id, type] of session.open) {
      const link = type === 'agent.mcp_tool_use' ? { type: 'agent.mcp_tool_result', mcp_tool_use_id: id } : { type: 'agent.tool_result', tool_use_id: id };
      frames.push({ id: nextId(session), type: link.type, content: textBlock(INTERRUPTED), is_error: true, ...link });
    }
    frames.push({ id: nextId(session), type: 'user.interrupt' }, ...ending(session, [], { type: 'end_turn' }));
    for (const frame of frames) emit(session, frame);
  }

  return {
    ...memory,

    async createSession({ model, tools, title, memoryStoreId = null }) {
      created += 1;
      const id = `sesn_sample${String(created).padStart(4, '0')}${Math.floor(now()).toString(36)}`;
      sessions.set(id, { id, model, title, tools, memoryStoreId, status: 'idle', events: [], subscribers: new Set(), open: new Map(), usage: noUsage(), queue: [], turn: 0, counter: 0, run: null, pending: null, answered: new Set() });
      return { id, status: 'idle' };
    },

    async getSession(id) {
      const session = get(id);
      return { id, status: session.status, title: session.title };
    },

    async updateTools(id, tools) {
      const session = get(id);
      if (session.status === 'running') throw invalid('Cannot update agent while session is running. Send a user.interrupt event first.');
      session.tools = tools;
    },

    async deleteSession(id) {
      const session = sessions.get(id);
      if (!session) return;
      if (session.run) session.run.stopped = true;
      sessions.delete(id);
      for (const subscriber of session.subscribers) subscriber.end();
    },

    async send(id, event) {
      const session = get(id);
      if (event?.type === 'user.message') {
        // the go-ahead after an approved plan: the script already goes on to the work after
        // the result, so the message joins the history and starts no turn
        if (isPlanGoAhead(event.content)) emit(session, { id: nextId(session), type: 'user.message', content: structuredClone(event.content) });
        // like CMA, a message during a turn waits for the turn to end
        else if (session.status === 'running' || session.pending) session.queue.push(event.content);
        else startTurn(session, event.content);
      } else if (event?.type === 'user.tool_confirmation') {
        confirm(session, event);
      } else if (event?.type === 'user.custom_tool_result') {
        customResult(session, event);
      } else if (event?.type === 'user.interrupt') {
        interrupt(session);
      } else {
        throw invalid(`unsupported event type: ${event?.type}`);
      }
    },

    async listEvents(id) {
      return structuredClone(get(id).events);
    },

    // STREAM_READY, then frames from now on; the reader is registered at once, before the
    // first read.
    stream(id, { signal } = {}) {
      const session = sessions.get(id);
      const queue = [];
      let wake = null;
      let ended = false;
      const subscriber = {
        push(frame) {
          queue.push(frame);
          wake?.();
        },
        end() {
          ended = true;
          wake?.();
        },
      };
      session?.subscribers.add(subscriber);
      signal?.addEventListener('abort', subscriber.end, { once: true });
      if (signal?.aborted) ended = true;
      return (async function* frames() {
        try {
          if (!session) throw notFound(id);
          yield STREAM_READY;
          for (;;) {
            if (ended) return;
            if (queue.length > 0) {
              yield queue.shift();
            } else {
              await new Promise((resolve) => { wake = resolve; });
              wake = null;
            }
          }
        } finally {
          session?.subscribers.delete(subscriber);
          signal?.removeEventListener('abort', subscriber.end);
        }
      })();
    },
  };
}

// The skills of this repository's skills/ folder, as the screen lists them.
const SAMPLE_SKILLS = [
  { name: 'seoul-briefing', description: '사용자가 서울의 한 지역이나 역의 지금 상황을 물을 때 날씨, 대기질, 혼잡도, 지하철 도착 정보를 조회해 짧은 브리핑을 쓴다.' },
  { name: 'seoul-chart', description: '사용자가 숫자를 차트나 그래프로 보고 싶어 할 때 조회한 표를 CSV로 저장하고 Python으로 집계해 PNG 차트를 만들어 /mnt/outputs에 저장한다.' },
  { name: 'seoul-report', description: '사용자가 보고서나 파일로 정리해 달라고 할 때 서울 데이터 조회 결과와 웹 검색 결과를 정해진 구성의 Markdown, HTML 보고서로 만들어 /mnt/outputs에 저장한다.' },
];

// Uploaded files, kept in memory by the key they would have in S3. Nothing else is listed:
// the sample agent writes no files.
function createSampleFiles({ now = Date.now } = {}) {
  const saved = new Map();
  const prefixOf = (sessionId) => `outputs/${sessionId}/`;
  return {
    async list(sessionId) {
      const prefix = prefixOf(sessionId);
      return [...saved].filter(([key]) => key.startsWith(prefix)).map(([key, file]) => ({ name: key.slice(prefix.length), size: file.bytes.length, modified: file.modified }));
    },
    async open(sessionId, relPath) {
      let path;
      try {
        path = decodeURIComponent(relPath);
      } catch {
        return null;
      }
      const file = saved.get(`${prefixOf(sessionId)}${path}`);
      return file ? openedFile(path.slice(path.lastIndexOf('/') + 1), [file.bytes], file.bytes.length) : null;
    },
    async put(sessionId, name, bytes) {
      const key = uploadKey(sessionId, name);
      if (!key) return null;
      saved.set(key, { bytes: Buffer.from(bytes), modified: new Date(now()).toISOString() });
      const path = key.slice(prefixOf(sessionId).length);
      return { name: path, path: `/mnt/outputs/${path}`, size: bytes.length };
    },
  };
}

// What index.js gives the server when DATA_MODE=sample: nothing here calls AWS.
export function createSampleDependencies(options) {
  return {
    cma: createSampleCma(loadSampleScript(), options),
    store: createMemoryStore(),
    files: createSampleFiles(options),
    skills: { list: async () => SAMPLE_SKILLS.map((skill) => ({ ...skill })) },
  };
}
