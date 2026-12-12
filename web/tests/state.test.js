import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fromEvents, initialState, reduce, reduceAll } from '../ui/state.js';
import { createSampleCma, loadSampleScript } from '../sample.js';
import { toolsForMode } from '../modes.js';

const dir = new URL('./fixtures/', import.meta.url);
const fixture = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
const names = readdirSync(dir).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5));
const run = (frames, state = initialState()) => frames.reduce(reduce, state);
const isDelta = (frame) => frame.type === 'event_start' || frame.type === 'event_delta';
const kinds = (state) => state.rows.map((row) => row.kind);
// what the screen shows, without the bookkeeping
const view = (state) => ({ rows: state.rows, status: state.status, pending: state.pending, usage: state.usage, banner: state.banner, seen: [...state.seen].sort() });
const at = (seconds) => new Date(Date.UTC(2026, 11, 10, 9, 0, seconds)).toISOString();

test('the initial state is empty and idle', () => {
  const state = initialState();
  assert.deepEqual(state.rows, []);
  assert.equal(state.seen.size, 0);
  assert.equal(state.status, 'idle');
  assert.deepEqual(state.pending, []);
  assert.deepEqual(state.usage, { input: 0, output: 0, costCents: null, activeSeconds: null });
  assert.equal(state.turnStartedAt, null);
  assert.equal(state.banner, null);
});

test('text turn fixture yields one user row and one agent row', () => {
  const events = fixture('text-turn');
  const state = run(events);
  assert.deepEqual(kinds(state), ['user', 'agent']);
  const sent = events.find((event) => event.type === 'user.message');
  const answer = events.find((event) => event.type === 'agent.message');
  assert.deepEqual(state.rows[0], { kind: 'user', id: sent.id, text: sent.content[0].text });
  assert.deepEqual(state.rows[1], { kind: 'agent', id: answer.id, text: answer.content[0].text, streaming: false });
  assert.equal(state.status, 'idle');
  assert.deepEqual(state.pending, []);
  assert.equal(state.turnStartedAt, null);
  assert.equal(state.seen.size, events.length);
});

test('applying the same event twice changes nothing', () => {
  for (const name of names) {
    const frames = fixture(name);
    const state = run(frames);
    for (const frame of frames.filter((item) => item.id)) {
      assert.equal(reduce(state, frame), state, `${name} ${frame.type}`);
    }
    // the whole list again, as after a reconnect
    assert.equal(run(frames.filter((item) => item.id), state), state, name);
  }
});

test('reduce never changes the state it was given', () => {
  for (const name of ['deltas', 'permission-allow', 'skills-outputs']) {
    let state = initialState();
    for (const frame of fixture(name)) {
      const before = JSON.stringify(view(state));
      const next = reduce(state, frame);
      assert.equal(JSON.stringify(view(state)), before, `${name} ${frame.type}`);
      state = next;
    }
  }
});

test('fromEvents(list) equals reducing the same events from the stream', () => {
  for (const name of names) {
    const frames = fixture(name);
    const list = frames.filter((frame) => !isDelta(frame));
    assert.deepEqual(view(run(frames)), view(fromEvents(list)), name);
  }
  // a stream that dropped halfway, then the whole list
  const frames = fixture('deltas');
  const list = frames.filter((frame) => !isDelta(frame));
  for (const cut of [1, 5, 20, frames.length - 3]) {
    assert.deepEqual(view(run(list, run(frames.slice(0, cut)))), view(fromEvents(list)), `cut at ${cut}`);
  }
});

test('delta frames build a streaming row that the final event replaces', () => {
  const frames = fixture('deltas');
  const begin = frames.findIndex((frame) => frame.type === 'event_start');
  const final = frames.findIndex((frame) => frame.type === 'agent.message');
  const id = frames[begin].event.id;

  let state = run(frames.slice(0, begin + 1));
  assert.deepEqual(state.rows.at(-1), { kind: 'agent', id, text: '', streaming: true });

  state = run(frames.slice(begin + 1, begin + 4), state);
  const firstThree = frames.slice(begin + 1, begin + 4).map((frame) => frame.delta.content.text).join('');
  assert.deepEqual(state.rows.at(-1), { kind: 'agent', id, text: firstThree, streaming: true });

  state = run(frames.slice(begin + 4, final), state);
  const whole = frames.slice(begin + 1, final).map((frame) => frame.delta.content.text).join('');
  assert.equal(state.rows.at(-1).text, whole);
  assert.equal(state.rows.at(-1).streaming, true);

  state = reduce(state, frames[final]);
  assert.deepEqual(state.rows.at(-1), { kind: 'agent', id, text: frames[final].content[0].text, streaming: false });
  assert.equal(state.rows.filter((row) => row.kind === 'agent').length, 1);

  // a delta that comes after the whole event (a late frame) does not reopen the row
  const late = reduce(state, frames[begin + 1]);
  assert.equal(late, state);
  assert.equal(reduce(state, frames[begin]), state);
});

test('a delta for an event that never started still builds its row', () => {
  const delta = (text) => ({ type: 'event_delta', event_id: 'sevt_9', delta: { type: 'content_delta', index: 0, content: { type: 'text', text } } });
  const state = run([delta('가'), delta('나')]);
  assert.deepEqual(state.rows, [{ kind: 'agent', id: 'sevt_9', text: '가나', streaming: true }]);
  // deltas of other event types (thinking) make no row
  assert.deepEqual(run([{ type: 'event_start', event: { id: 'sevt_t', type: 'agent.thinking' } }]).rows, []);
});

test('a final event without earlier deltas still renders', () => {
  const state = run([{ id: 'sevt_1', type: 'agent.message', content: [{ type: 'text', text: '안녕하세요' }, { type: 'text', text: '둘째 블록' }], processed_at: at(1) }]);
  assert.deepEqual(state.rows, [{ kind: 'agent', id: 'sevt_1', text: '안녕하세요\n둘째 블록', streaming: false }]);
});

test('tool result attaches to its tool row by tool_use_id', () => {
  // built-in tool, result as user.tool_result
  const outputs = fixture('skills-outputs');
  let state = run(outputs);
  for (const use of outputs.filter((event) => event.type === 'agent.tool_use')) {
    const result = outputs.find((event) => event.tool_use_id === use.id && event.type.endsWith('tool_result'));
    const row = state.rows.find((item) => item.id === use.id);
    assert.equal(row.kind, 'tool');
    assert.equal(row.key, use.name);
    assert.deepEqual(row.result, { text: result.content[0].text, isError: result.is_error });
    assert.equal(row.denied, false);
  }
  assert.equal(state.rows.some((row) => row.kind !== 'tool' && outputs.some((event) => event.type.endsWith('tool_result') && event.id === row.id)), false, 'a result is not a row of its own');

  // MCP tool, result by mcp_tool_use_id
  const mcp = fixture('seoul-mcp');
  state = run(mcp);
  const use = mcp.find((event) => event.type === 'agent.mcp_tool_use');
  const row = state.rows.find((item) => item.id === use.id);
  assert.equal(row.key, 'mcp:seoul');
  assert.equal(row.label, 'seoul - get_population (MCP)(place: "강남역")');
  assert.ok(row.result.text.includes('congestionLevel'));
  assert.equal(row.result.isError, false);
  assert.deepEqual(kinds(state), ['user', 'tool', 'agent']);

  // a call without a result yet
  const cut = run(mcp.slice(0, mcp.indexOf(use) + 1));
  assert.equal(cut.rows.at(-1).result, null);

  // a result whose call was never seen changes no row
  const orphan = run([{ id: 'sevt_r', type: 'user.tool_result', tool_use_id: 'sevt_none', content: [{ type: 'text', text: 'x' }], is_error: false }]);
  assert.deepEqual(orphan.rows, []);
});

test('permission fixture cut at requires_action yields one pending confirmation', () => {
  const events = fixture('permission-allow');
  const use = events.find((event) => event.type === 'agent.tool_use');
  const idle = events.findIndex((event) => event.type === 'session.status_idle' && event.stop_reason.type === 'requires_action');
  const state = fromEvents(events.slice(0, idle + 1));
  assert.deepEqual(state.pending, [{ id: use.id, key: 'bash', label: 'Bash(echo hello-cma)', input: { command: 'echo hello-cma' } }]);
  assert.equal(state.status, 'idle');
  assert.equal(state.rows.find((row) => row.id === use.id).result, null);

  // the dialog opens on the tool call itself: the waiting event may come late or never
  const early = fromEvents(events.slice(0, events.indexOf(use) + 1));
  assert.deepEqual(early.pending.map((item) => item.id), [use.id]);
  assert.equal(early.status, 'running');

  // the auto policy can also end in a question
  const auto = fixture('auto-mode');
  const asked = auto.find((event) => event.type === 'agent.tool_use' && event.evaluated_permission === 'ask');
  assert.deepEqual(fromEvents(auto.slice(0, auto.indexOf(asked) + 1)).pending.map((item) => item.id), [asked.id]);
  assert.deepEqual(fromEvents(auto).pending, []);
});

test('requires_action names a call that was not marked ask, once', () => {
  const events = [
    { id: 'sevt_1', type: 'session.status_running', processed_at: at(0) },
    { id: 'sevt_2', type: 'agent.tool_use', name: 'bash', input: { command: 'ls' }, evaluated_permission: 'allow', processed_at: at(1) },
    { id: 'sevt_3', type: 'agent.mcp_tool_use', name: 'web___WebSearch', mcp_server_name: 'web', input: { query: 'q' }, evaluated_permission: 'ask', processed_at: at(2) },
    { id: 'sevt_4', type: 'session.thread_status_idle', stop_reason: { type: 'requires_action', event_ids: ['sevt_2', 'sevt_3'] }, processed_at: at(3) },
    { id: 'sevt_5', type: 'session.status_idle', stop_reason: { type: 'requires_action', event_ids: ['sevt_2', 'sevt_3', 'sevt_unknown'] }, processed_at: at(3) },
  ];
  const state = fromEvents(events);
  // in the order the calls were made
  assert.deepEqual(state.pending.map((item) => [item.id, item.key]), [['sevt_3', 'mcp:web'], ['sevt_2', 'bash']].sort());
  assert.equal(state.pending.length, 2);
});

test('pending is empty once the confirmation or result is present', () => {
  const events = fixture('permission-allow');
  const confirmation = events.findIndex((event) => event.type === 'user.tool_confirmation');
  assert.deepEqual(fromEvents(events.slice(0, confirmation + 1)).pending, []);
  assert.deepEqual(fromEvents(events).pending, []);

  // a result alone (the confirmation was sent by another window and is not in view)
  const result = events.find((event) => event.type === 'user.tool_result');
  const idle = events.findIndex((event) => event.type === 'session.status_idle');
  assert.deepEqual(reduce(fromEvents(events.slice(0, idle + 1)), result).pending, []);

  // the waiting event arriving after the answer does not bring the question back
  const use = events.find((event) => event.type === 'agent.tool_use');
  const waiting = events[idle];
  const outOfOrder = fromEvents([use, events[confirmation], waiting]);
  assert.deepEqual(outOfOrder.pending, []);
});

test('a denied call is marked denied and carries the deny result', () => {
  const events = fixture('permission-deny');
  const state = fromEvents(events);
  const use = events.find((event) => event.type === 'agent.tool_use');
  const row = state.rows.find((item) => item.id === use.id);
  assert.equal(row.denied, true);
  assert.equal(row.result.isError, true);
  assert.ok(row.result.text.startsWith('Permission to use bash has been rejected.'));
  assert.deepEqual(state.pending, []);

  // refused by the policy, without a question
  const refused = fromEvents([{ id: 'sevt_1', type: 'agent.tool_use', name: 'bash', input: { command: 'rm -rf /' }, evaluated_permission: 'deny', processed_at: at(0) }]);
  assert.equal(refused.rows[0].denied, true);
  assert.deepEqual(refused.pending, []);

  // an allowed call is not
  assert.equal(fromEvents(fixture('permission-allow')).rows.find((item) => item.kind === 'tool').denied, false);
});

test('interrupt fixture ends with status idle and no pending', () => {
  const events = fixture('interrupt');
  const state = fromEvents(events);
  assert.equal(state.status, 'idle');
  assert.deepEqual(state.pending, []);
  assert.equal(state.turnStartedAt, null);
  const tool = state.rows.find((row) => row.kind === 'tool');
  assert.equal(tool.result.isError, true);
  assert.equal(tool.result.text, 'Tool execution was interrupted before completion. Please retry.');
  const stop = events.find((event) => event.type === 'user.interrupt');
  assert.deepEqual(state.rows.at(-1), { kind: 'notice', id: stop.id, level: 'info', textKey: 'notice.interrupted' });

  // an interrupt while a question is open closes it
  const asked = fixture('permission-allow');
  const idle = asked.findIndex((event) => event.type === 'session.status_idle');
  const stopped = reduce(fromEvents(asked.slice(0, idle + 1)), { id: 'sevt_x', type: 'user.interrupt', processed_at: at(9) });
  assert.deepEqual(stopped.pending, []);
});

test('refusal in stop_details adds a notice row', () => {
  const events = [
    { id: 'sevt_1', type: 'session.status_running', processed_at: at(0) },
    { id: 'sevt_2', type: 'session.thread_status_idle', stop_reason: { type: 'end_turn' }, stop_details: { type: 'refusal', category: 'cyber', explanation: 'The request was declined.' }, processed_at: at(1) },
    { id: 'sevt_3', type: 'session.status_idle', stop_reason: { type: 'end_turn' }, stop_details: { type: 'refusal', category: 'cyber', explanation: 'The request was declined.' }, processed_at: at(1) },
  ];
  const state = fromEvents(events);
  assert.deepEqual(state.rows, [{ kind: 'notice', id: 'sevt_3', level: 'error', textKey: 'notice.refusal', detail: 'The request was declined.' }]);
  const bare = fromEvents([{ id: 'sevt_3', type: 'session.status_idle', stop_reason: { type: 'end_turn' }, stop_details: { type: 'refusal' }, processed_at: at(1) }]);
  assert.deepEqual(bare.rows, [{ kind: 'notice', id: 'sevt_3', level: 'error', textKey: 'notice.refusal', detail: 'refusal' }]);
  // null stop_details, as in every recorded turn, adds nothing
  assert.equal(fromEvents(fixture('text-turn')).rows.some((row) => row.kind === 'notice'), false);
});

test('session.error maps retry_status to three notice kinds', () => {
  const error = (id, retry, message = 'boom') => ({ id, type: 'session.error', error: { type: 'unknown_error', message, retry_status: retry ? { type: retry } : undefined }, processed_at: at(1) });
  const state = fromEvents([error('sevt_1', 'retrying'), error('sevt_2', 'exhausted'), error('sevt_3', 'terminal'), error('sevt_4', undefined), error('sevt_5', 'something_new')]);
  assert.deepEqual(state.rows, [
    { kind: 'notice', id: 'sevt_1', level: 'info', textKey: 'error.retrying', detail: 'boom' },
    { kind: 'notice', id: 'sevt_2', level: 'error', textKey: 'error.exhausted', detail: 'boom' },
    { kind: 'notice', id: 'sevt_3', level: 'error', textKey: 'error.terminal', detail: 'boom' },
    { kind: 'notice', id: 'sevt_4', level: 'error', textKey: 'error.exhausted', detail: 'boom' },
    { kind: 'notice', id: 'sevt_5', level: 'error', textKey: 'error.exhausted', detail: 'boom' },
  ]);
  assert.deepEqual(state.banner, { level: 'error', textKey: 'error.terminal', detail: 'boom' });

  const recorded = fromEvents(fixture('session-error'));
  const notice = recorded.rows.find((row) => row.kind === 'notice');
  assert.equal(notice.textKey, 'error.exhausted');
  assert.ok(notice.detail.startsWith('The sandbox could not be started'));
  assert.equal(recorded.status, 'idle');
  assert.equal(recorded.banner, null);
});

test('a terminated session shows a banner until nothing else', () => {
  const state = fromEvents([{ id: 'sevt_1', type: 'session.status_terminated', processed_at: at(1) }]);
  assert.equal(state.status, 'terminated');
  assert.deepEqual(state.banner, { level: 'error', textKey: 'session.terminated' });
  assert.equal(state.turnStartedAt, null);
});

test('span.model_request_end adds to usage', () => {
  const events = fixture('permission-allow');
  const ends = events.filter((event) => event.type === 'span.model_request_end');
  assert.equal(ends.length, 2);
  const input = ends.reduce((sum, event) => sum + event.model_usage.input_tokens + event.model_usage.cache_read_input_tokens + event.model_usage.cache_creation_input_tokens, 0);
  const output = ends.reduce((sum, event) => sum + event.model_usage.output_tokens, 0);
  const state = fromEvents(events);
  assert.equal(state.usage.input, input);
  assert.equal(state.usage.output, output);
  // after the first request only
  const first = fromEvents(events.slice(0, events.indexOf(ends[0]) + 1));
  assert.equal(first.usage.output, ends[0].model_usage.output_tokens);
  // the session's running total of cost and seconds comes from the last session.usage
  const totals = events.filter((event) => event.type === 'session.usage').at(-1).usage;
  assert.equal(state.usage.costCents, Number(totals.list_cost.amount));
  assert.equal(state.usage.activeSeconds, totals.active_seconds);
  // a span without numbers adds nothing
  assert.deepEqual(fromEvents([{ id: 'sevt_1', type: 'span.model_request_end', is_error: true, processed_at: at(1) }]).usage, initialState().usage);
});

test('status and turnStartedAt follow the status events', () => {
  const events = fixture('permission-allow');
  const starts = events.filter((event) => event.type === 'session.status_running');
  let state = reduce(initialState(), starts[0]);
  assert.equal(state.status, 'running');
  assert.equal(state.turnStartedAt, Date.parse(starts[0].processed_at));
  const idle = events.findIndex((event) => event.type === 'session.status_idle');
  state = fromEvents(events.slice(0, idle + 1));
  assert.equal(state.status, 'idle');
  assert.equal(state.turnStartedAt, null);
  state = fromEvents(events.slice(0, events.indexOf(starts[1]) + 1));
  assert.equal(state.status, 'running');
  assert.equal(state.turnStartedAt, Date.parse(starts[1].processed_at));
  // the type of the last event, for the progress line
  assert.equal(state.lastType, 'session.status_running');
  assert.equal(fromEvents(fixture('auto-mode').slice(0, fixture('auto-mode').findIndex((event) => event.type === 'agent.thinking') + 1)).lastType, 'agent.thinking');
});

test('unknown event types are ignored', () => {
  const base = fromEvents(fixture('text-turn'));
  for (const frame of [{ id: 'sevt_new', type: 'future.event', data: 1 }, { type: 'future.frame' }, { id: 'sevt_x' }, {}, null, undefined, 'text', 5, []]) {
    assert.equal(reduce(base, frame), base, JSON.stringify(frame));
  }
  // events the screen has no row for are seen, and change nothing visible
  const thinking = reduce(base, { id: 'sevt_t', type: 'agent.thinking', processed_at: at(5) });
  assert.deepEqual(thinking.rows, base.rows);
  assert.equal(thinking.seen.has('sevt_t'), true);
});

test('a user message with several blocks and a tool confirmation make the right rows', () => {
  const state = fromEvents([
    { id: 'sevt_1', type: 'user.message', content: [{ type: 'text', text: '첫 줄' }, { type: 'image', source: {} }, { type: 'text', text: '둘째 줄' }], processed_at: at(0) },
    { id: 'sevt_2', type: 'user.tool_confirmation', tool_use_id: 'sevt_none', result: 'allow', processed_at: at(1) },
  ]);
  // an image is counted, not named in the text
  assert.deepEqual(state.rows, [{ kind: 'user', id: 'sevt_1', text: '첫 줄\n둘째 줄', images: 1 }]);
});

test('every frame of the sample script reduces to rows', async () => {
  const cma = createSampleCma(loadSampleScript(), { frameMs: 0, sleep: () => new Promise((resolve) => setImmediate(resolve)) });
  const { id } = await cma.createSession({ model: 'm', tools: toolsForMode('ask'), title: 't' });
  const frames = cma.stream(id)[Symbol.asyncIterator]();
  let state = initialState();
  const untilIdle = async () => {
    for (;;) {
      const { value } = await frames.next();
      state = reduce(state, value);
      if (value.type === 'session.status_idle') return;
    }
  };
  for (const text of ['하나', '둘', '셋', '넷']) {
    await cma.send(id, { type: 'user.message', content: [{ type: 'text', text }] });
    await untilIdle();
  }
  assert.deepEqual(kinds(state), ['user', 'agent', 'user', 'tool', 'agent', 'user', 'tool', 'agent', 'user', 'agent', 'tool']);
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].key, 'bash');
  assert.equal(state.rows.every((row) => row.kind !== 'agent' || row.streaming === false), true);
  await cma.send(id, { type: 'user.tool_confirmation', tool_use_id: state.pending[0].id, result: 'allow' });
  await untilIdle();
  assert.deepEqual(state.pending, []);
  assert.deepEqual(view(state), view(fromEvents(await cma.listEvents(id))));
});

test('reduceAll applies a list in one step and equals reducing frame by frame', () => {
  const events = fixture('permission-allow');
  const half = Math.floor(events.length / 2);
  const before = fromEvents(events.slice(0, half));
  const frozen = structuredClone(view(before));
  const after = reduceAll(before, events); // the first half again, then the rest
  assert.deepEqual(view(after), view(run(events)));
  assert.deepEqual(view(before), frozen, 'the state it was given is unchanged');
  assert.equal(reduceAll(after, events), after, 'a list with nothing new returns the same state');
  assert.equal(reduceAll(after, []), after);
});

const running = (n) => ({ id: `sevt_r${n}`, type: 'session.status_running', processed_at: at(n) });
const idle = (n) => ({ id: `sevt_i${n}`, type: 'session.status_idle', stop_reason: { type: 'end_turn' }, processed_at: at(n) });
const request = (n, output) => ({ id: `sevt_m${n}`, type: 'span.model_request_end', model_usage: { input_tokens: 100, output_tokens: output }, processed_at: at(n) });

test('turnTokens counts the output tokens of the turn that runs, from zero each turn', () => {
  assert.equal(initialState().turnTokens, 0);
  let state = fromEvents([running(1), request(2, 40), request(3, 60)]);
  assert.equal(state.turnTokens, 100);
  state = reduce(state, idle(4));
  assert.equal(state.turnTokens, 100, 'kept until the next turn starts');
  state = reduce(state, running(5));
  assert.equal(state.turnTokens, 0);
  state = reduce(state, request(6, 7));
  assert.equal(state.turnTokens, 7);
  assert.equal(state.usage.output, 107, 'the total of the session keeps counting');
});

test('lastToolAt is the time of the last built-in tool that ran; MCP calls and refused calls do not count', () => {
  assert.equal(initialState().lastToolAt, null);
  const use = (n, extra = {}) => ({ id: `sevt_u${n}`, type: 'agent.tool_use', name: 'bash', input: { command: 'ls' }, evaluated_permission: 'allow', processed_at: at(n), ...extra });
  let state = fromEvents([running(1), use(2), { id: 'sevt_t3', type: 'agent.tool_result', tool_use_id: 'sevt_u2', content: [], processed_at: at(3) }]);
  assert.equal(state.lastToolAt, Date.parse(at(3)));
  state = [
    { id: 'sevt_u4', type: 'agent.mcp_tool_use', mcp_server_name: 'seoul', name: 'seoul___get_weather', input: {}, evaluated_permission: 'allow', processed_at: at(4) },
    { id: 'sevt_t5', type: 'agent.mcp_tool_result', mcp_tool_use_id: 'sevt_u4', content: [], processed_at: at(5) },
  ].reduce(reduce, state);
  assert.equal(state.lastToolAt, Date.parse(at(3)), 'an MCP tool runs outside the tool container');
  state = [
    use(6, { evaluated_permission: 'ask' }),
    { id: 'sevt_c7', type: 'user.tool_confirmation', tool_use_id: 'sevt_u6', result: 'deny', processed_at: at(7) },
    { id: 'sevt_t8', type: 'agent.tool_result', tool_use_id: 'sevt_u6', is_error: true, content: [], processed_at: at(8) },
  ].reduce(reduce, state);
  assert.equal(state.lastToolAt, Date.parse(at(3)), 'a refused call never ran');
  state = [use(9), { id: 'sevt_t10', type: 'user.tool_result', tool_use_id: 'sevt_u9', content: [], processed_at: at(10) }].reduce(reduce, state);
  assert.equal(state.lastToolAt, Date.parse(at(10)));
});
