// The conversation as the screen shows it, built from CMA events. `reduce` is a pure
// function, so the stream, the event list after a reconnect and a reload all end in the
// same state: an event already seen changes nothing.
import { TODO, todosOf } from './custom.js';
import { formatToolLabel, resultText, toolKey, userParts } from './format.js';

export function initialState() {
  return {
    rows: [], // user, agent, tool, custom and notice rows in the order of the conversation
    seen: new Set(), // ids of the events applied
    status: 'idle', // idle | running | terminated
    pending: [], // permission questions without an answer: [{ id, key, label, input }]
    custom: [], // calls of the custom tools without a result: [{ id, name, input }]
    todos: [], // the task list as the agent last wrote it: [{ content, activeForm, status }]
    context: null, // tokens of the last model request: { input, cacheRead, cacheWrite, output }
    usage: { input: 0, output: 0, costCents: null, activeSeconds: null },
    turnStartedAt: null, // when the session last started running (ms), null while idle
    turnTokens: 0, // output tokens of the turn that runs, or of the last one
    lastToolAt: null, // when a tool last ran in the tool container (ms)
    banner: null, // { level, textKey, detail? } for a condition that stays
    lastType: null, // type of the last event, for the progress line
  };
}

const lastIndex = (rows, id) => rows.findLastIndex((row) => row.id === id);
const timeOf = (event) => {
  const time = Date.parse(event.processed_at);
  return Number.isNaN(time) ? null : time;
};

// Replaces one row with a changed copy; the state given to reduce keeps its own rows.
function patch(draft, index, changes) {
  draft.rows[index] = { ...draft.rows[index], ...changes };
}

const refreshPending = (draft) => {
  draft.pending = draft.rows.filter((row) => row.kind === 'tool' && row.asking).map(({ id, key, label, input }) => ({ id, key, label, input }));
  draft.custom = draft.rows.filter((row) => row.kind === 'custom' && !row.settled).map(({ id, name, input }) => ({ id, name, input }));
};

// A call that waits for the user's answer, unless the answer or the result is already here.
function ask(draft, id) {
  const index = lastIndex(draft.rows, id);
  if (index < 0) return;
  const row = draft.rows[index];
  if (row.kind !== 'tool' || row.settled || row.asking) return;
  patch(draft, index, { asking: true });
}

function settle(draft, id, changes = {}) {
  const index = lastIndex(draft.rows, id);
  if (index < 0 || draft.rows[index].kind !== 'tool') return;
  patch(draft, index, { ...changes, asking: false, settled: true });
}

const notice = (id, level, textKey, detail) => (detail === undefined ? { kind: 'notice', id, level, textKey } : { kind: 'notice', id, level, textKey, detail });

const ERROR_NOTICES = { retrying: ['info', 'error.retrying'], exhausted: ['error', 'error.exhausted'], terminal: ['error', 'error.terminal'] };

// One handler per event type the screen knows. Each changes the draft.
const HANDLERS = {
  'session.status_running'(draft, event) {
    draft.status = 'running';
    draft.turnStartedAt = timeOf(event);
    draft.turnTokens = 0;
  },
  'session.status_idle'(draft, event) {
    draft.status = 'idle';
    draft.turnStartedAt = null;
    for (const id of event.stop_reason?.type === 'requires_action' ? event.stop_reason.event_ids ?? [] : []) ask(draft, id);
    if (event.stop_details) draft.rows.push(notice(event.id, 'error', 'notice.refusal', event.stop_details.explanation ?? event.stop_details.type));
  },
  'session.status_terminated'(draft) {
    draft.status = 'terminated';
    draft.turnStartedAt = null;
    draft.banner = { level: 'error', textKey: 'session.terminated' };
  },
  'session.thread_status_running'() {},
  'session.thread_status_idle'(draft, event) {
    for (const id of event.stop_reason?.type === 'requires_action' ? event.stop_reason.event_ids ?? [] : []) ask(draft, id);
  },
  'session.usage'(draft, event) {
    const cost = Number(event.usage?.list_cost?.amount);
    draft.usage = {
      ...draft.usage,
      costCents: Number.isFinite(cost) ? cost : draft.usage.costCents,
      activeSeconds: typeof event.usage?.active_seconds === 'number' ? event.usage.active_seconds : draft.usage.activeSeconds,
    };
  },
  'session.error'(draft, event) {
    const [level, textKey] = ERROR_NOTICES[event.error?.retry_status?.type] ?? ERROR_NOTICES.exhausted;
    const detail = event.error?.message;
    draft.rows.push(notice(event.id, level, textKey, detail));
    if (textKey === 'error.terminal') draft.banner = detail === undefined ? { level, textKey } : { level, textKey, detail };
  },
  'span.model_request_start'() {},
  'span.model_request_end'(draft, event) {
    const used = event.model_usage;
    if (!used) return;
    const count = (value) => (typeof value === 'number' ? value : 0);
    draft.usage = {
      ...draft.usage,
      input: draft.usage.input + count(used.input_tokens) + count(used.cache_read_input_tokens) + count(used.cache_creation_input_tokens),
      output: draft.usage.output + count(used.output_tokens),
    };
    draft.turnTokens += count(used.output_tokens);
    // each request carries the whole conversation: the last one is the size of the context
    draft.context = { input: count(used.input_tokens), cacheRead: count(used.cache_read_input_tokens), cacheWrite: count(used.cache_creation_input_tokens), output: count(used.output_tokens) };
  },
  'user.message'(draft, event) {
    const { text, images, bash, hidden } = userParts(event);
    if (hidden) return;
    const row = { kind: 'user', id: event.id, text };
    if (images > 0) row.images = images;
    if (bash) row.bash = true;
    draft.rows.push(row);
  },
  'user.interrupt'(draft, event) {
    draft.rows.forEach((row, index) => {
      if (row.kind === 'tool' && row.asking) patch(draft, index, { asking: false, settled: true });
      if (row.kind === 'custom' && !row.settled) patch(draft, index, { settled: true });
    });
    draft.rows.push(notice(event.id, 'info', 'notice.interrupted'));
  },
  'user.tool_confirmation'(draft, event) {
    settle(draft, event.tool_use_id, event.result === 'deny' ? { denied: true } : {});
  },
  'user.tool_result': toolResult,
  'agent.tool_result': toolResult,
  'agent.mcp_tool_result': toolResult,
  'agent.message'(draft, event) {
    const row = { kind: 'agent', id: event.id, text: resultText(event), streaming: false };
    const index = lastIndex(draft.rows, event.id);
    if (index < 0) draft.rows.push(row);
    else draft.rows[index] = row; // the whole text replaces what the deltas built
  },
  'agent.thinking'() {},
  'agent.tool_use': toolUse,
  'agent.mcp_tool_use': toolUse,
  // A call of a custom tool (custom.js): the web app answers it, not the tool runner.
  'agent.custom_tool_use'(draft, event) {
    const input = event.input && typeof event.input === 'object' ? event.input : {};
    draft.rows.push({ kind: 'custom', id: event.id, name: String(event.name ?? ''), input, result: null, settled: false });
    if (event.name === TODO) draft.todos = todosOf(input);
  },
  'user.custom_tool_result'(draft, event) {
    const index = lastIndex(draft.rows, event.custom_tool_use_id);
    if (index < 0 || draft.rows[index].kind !== 'custom') return;
    patch(draft, index, { result: { text: resultText(event), isError: event.is_error === true }, settled: true });
  },
};

function toolUse(draft, event) {
  draft.rows.push({
    kind: 'tool',
    id: event.id,
    key: toolKey(event),
    label: formatToolLabel(event),
    result: null,
    denied: event.evaluated_permission === 'deny',
    input: event.input ?? {},
    asking: event.evaluated_permission === 'ask', // the dialog opens here: the waiting event may come late or never
    settled: false,
  });
}

// Built-in results carry tool_use_id (user.tool_result, agent.tool_result), MCP results
// carry mcp_tool_use_id.
function toolResult(draft, event) {
  const row = draft.rows[lastIndex(draft.rows, event.tool_use_id)];
  // a built-in tool that was not refused ran in the tool container
  if (row?.kind === 'tool' && !row.denied) draft.lastToolAt = timeOf(event) ?? draft.lastToolAt;
  settle(draft, event.tool_use_id ?? event.mcp_tool_use_id, { result: { text: resultText(event), isError: event.is_error === true } });
}

// Text that streams in before its event: event_start opens an agent row and each
// event_delta adds to it. Frames of an event already applied are late and change nothing.
function applyDelta(draft, frame) {
  const id = frame.type === 'event_start' ? frame.event?.id : frame.event_id;
  if (typeof id !== 'string' || draft.seen.has(id)) return false;
  const index = lastIndex(draft.rows, id);
  if (frame.type === 'event_start') {
    if (frame.event.type !== 'agent.message' || index >= 0) return false;
    draft.rows.push({ kind: 'agent', id, text: '', streaming: true });
    return true;
  }
  const text = frame.delta?.content?.text;
  if (typeof text !== 'string') return false;
  if (index < 0) draft.rows.push({ kind: 'agent', id, text, streaming: true });
  else patch(draft, index, { text: draft.rows[index].text + text });
  return true;
}

// Applies one frame to a draft the caller owns. False when the frame changes nothing.
function apply(draft, frame) {
  if (!frame || typeof frame !== 'object') return false;
  if (frame.type === 'event_start' || frame.type === 'event_delta') return applyDelta(draft, frame);
  if (typeof frame.id !== 'string' || !Object.hasOwn(HANDLERS, frame.type) || draft.seen.has(frame.id)) return false;
  draft.seen.add(frame.id);
  draft.lastType = frame.type;
  HANDLERS[frame.type](draft, frame);
  refreshPending(draft);
  return true;
}

const draftOf = (state) => ({ ...state, rows: state.rows.slice(), seen: new Set(state.seen) });

// The state after one frame of the stream or one event of the list. Returns the state it
// was given when the frame changes nothing (an event seen before, an unknown type).
export function reduce(state, frame) {
  const draft = draftOf(state);
  return apply(draft, frame) ? draft : state;
}

// The state after a list of frames, in one step: one copy however long the list is.
export function reduceAll(state, frames) {
  const draft = draftOf(state);
  let changed = false;
  for (const frame of frames) changed = apply(draft, frame) || changed;
  return changed ? draft : state;
}

// The state of a whole event list, oldest first.
export function fromEvents(events) {
  const draft = initialState();
  for (const event of events) apply(draft, event);
  return draft;
}
