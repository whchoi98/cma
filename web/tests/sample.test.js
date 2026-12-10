import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { STREAM_READY } from '../cma.js';
import { createSampleCma, createSampleDependencies, loadSampleScript } from '../sample.js';
import { toolsForMode } from '../modes.js';
import { parseFrontMatter } from '../skills.js';

const script = loadSampleScript();
const only = (name) => ({ turns: script.turns.filter((turn) => turn.name === name) });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const message = (text) => ({ type: 'user.message', content: [{ type: 'text', text }] });

// A sample CMA whose frames come as fast as the event loop turns, and one session on it.
async function session({ turns = script, mode = 'ask', options = {} } = {}) {
  const cma = createSampleCma(turns, { frameMs: 0, sleep: tick, ...options });
  const { id } = await cma.createSession({ model: 'global.anthropic.claude-sonnet-5-5', tools: toolsForMode(mode), title: 'New session' });
  const controller = new AbortController();
  const frames = cma.stream(id, { signal: controller.signal })[Symbol.asyncIterator]();
  assert.equal((await frames.next()).value, STREAM_READY); // every stream starts with it
  const seen = [];
  // frames up to and including the next session.status_idle
  async function untilIdle() {
    const part = [];
    for (;;) {
      const { value, done } = await frames.next();
      if (done) break;
      part.push(value);
      seen.push(value);
      if (value.type === 'session.status_idle') break;
    }
    return part;
  }
  return { cma, id, untilIdle, seen, close: () => controller.abort() };
}

const types = (frames) => frames.map((frame) => frame.type);
const events = (frames) => frames.filter((frame) => frame.type !== 'event_start' && frame.type !== 'event_delta');
const find = (frames, type) => frames.find((frame) => frame.type === type);

test('the sample script holds the four turns of the design example', () => {
  assert.deepEqual(script.turns.map((turn) => turn.name), ['text', 'seoul', 'web', 'chart']);
  const all = JSON.stringify(script);
  assert.equal(all.includes('sent_by'), false);
  assert.ok(all.includes('성수'));
  for (const url of all.match(/https?:\/\/[^\s"\\)]+/g)) assert.ok(url.startsWith('https://example.com/'), url);
  assert.ok(script.turns[3].confirm.allow && script.turns[3].confirm.deny);
});

test('a message replays the next scripted turn through stream', async (t) => {
  const s = await session();
  t.after(s.close);
  await s.cma.send(s.id, message('무엇을 할 수 있어?'));
  const first = await s.untilIdle();
  assert.deepEqual(types(first).slice(0, 3), ['session.status_running', 'session.thread_status_running', 'user.message']);
  assert.deepEqual(types(first).slice(-3), ['session.thread_status_idle', 'session.usage', 'session.status_idle']);
  assert.deepEqual(find(first, 'user.message').content, [{ type: 'text', text: '무엇을 할 수 있어?' }]);
  assert.deepEqual(first.at(-1).stop_reason, { type: 'end_turn' });
  const answer = find(first, 'agent.message');
  assert.ok(answer.content[0].text.startsWith('샘플 모드입니다'));
  // the text streams as deltas before the whole event arrives
  const at = first.indexOf(answer);
  const begin = first.findIndex((frame) => frame.type === 'event_start');
  assert.deepEqual(first[begin], { type: 'event_start', event: { id: answer.id, type: 'agent.message' } });
  const deltas = first.slice(begin + 1, at);
  assert.ok(deltas.length > 3);
  for (const delta of deltas) {
    assert.equal(delta.type, 'event_delta');
    assert.equal(delta.event_id, answer.id);
    assert.equal(delta.delta.type, 'content_delta');
    assert.equal(delta.delta.index, 0);
  }
  assert.equal(deltas.map((delta) => delta.delta.content.text).join(''), answer.content[0].text);
  assert.equal((await s.cma.getSession(s.id)).status, 'idle');

  await s.cma.send(s.id, message('성수동 혼잡도'));
  const second = await s.untilIdle();
  const use = find(second, 'agent.mcp_tool_use');
  assert.equal(use.name, 'seoul___get_population');
  assert.equal(use.mcp_server_name, 'seoul');
  assert.equal(find(second, 'agent.mcp_tool_result').mcp_tool_use_id, use.id);

  await s.cma.send(s.id, message('팝업 행사'));
  const third = await s.untilIdle();
  const searchUse = find(third, 'agent.mcp_tool_use');
  assert.equal(searchUse.name, 'web___WebSearch');
  const result = JSON.parse(find(third, 'agent.mcp_tool_result').content[0].text);
  const cited = find(third, 'agent.message').content[0].text;
  assert.ok(cited.includes('**출처**'));
  for (const item of result.results) assert.ok(cited.includes(item.url), item.url);

  // every event of the session has its own id, and references point inside the session
  const ids = events(s.seen).map((event) => event.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const event of events(s.seen)) {
    assert.match(event.id, /^sevt_/);
    assert.ok(!Number.isNaN(Date.parse(event.processed_at)), event.type);
    if (event.model_request_start_id) assert.ok(ids.includes(event.model_request_start_id));
  }
});

test('the script starts over after its last turn, with new ids', async (t) => {
  const s = await session({ turns: only('text') });
  t.after(s.close);
  await s.cma.send(s.id, message('하나'));
  const first = await s.untilIdle();
  await s.cma.send(s.id, message('둘'));
  const second = await s.untilIdle();
  assert.deepEqual(types(events(second)), types(events(first)));
  assert.notEqual(find(second, 'agent.message').id, find(first, 'agent.message').id);
  assert.equal(find(second, 'user.message').content[0].text, '둘');
});

test('a permission turn waits for the confirmation, then continues', async (t) => {
  const s = await session({ turns: only('chart') });
  t.after(s.close);
  await s.cma.send(s.id, message('차트로 만들어줘'));
  const asked = await s.untilIdle();
  const use = find(asked, 'agent.tool_use');
  assert.equal(use.name, 'bash');
  assert.equal(use.evaluated_permission, 'ask');
  assert.deepEqual(asked.at(-1).stop_reason, { type: 'requires_action', event_ids: [use.id] });
  assert.deepEqual(find(asked, 'session.thread_status_idle').stop_reason, { type: 'requires_action', event_ids: [use.id] });
  assert.equal(find(asked, 'user.tool_result'), undefined);
  assert.equal((await s.cma.getSession(s.id)).status, 'idle');
  const before = (await s.cma.listEvents(s.id)).length;
  for (let i = 0; i < 20; i += 1) await tick();
  assert.equal((await s.cma.listEvents(s.id)).length, before, 'nothing happens until the confirmation');

  await s.cma.send(s.id, { type: 'user.tool_confirmation', tool_use_id: use.id, result: 'allow' });
  const rest = await s.untilIdle();
  assert.deepEqual(types(rest).slice(0, 4), ['user.tool_confirmation', 'session.status_running', 'session.thread_status_running', 'user.tool_result']);
  assert.equal(rest[0].tool_use_id, use.id);
  assert.equal(rest[0].result, 'allow');
  const result = find(rest, 'user.tool_result');
  assert.equal(result.tool_use_id, use.id);
  assert.equal(result.is_error, false);
  assert.ok(find(rest, 'agent.message').content[0].text.includes('/mnt/outputs'));
  assert.deepEqual(rest.at(-1).stop_reason, { type: 'end_turn' });
});

test('deny produces the denied tool result and ends the turn', async (t) => {
  const s = await session({ turns: only('chart') });
  t.after(s.close);
  await s.cma.send(s.id, message('차트'));
  const use = find(await s.untilIdle(), 'agent.tool_use');
  await s.cma.send(s.id, { type: 'user.tool_confirmation', tool_use_id: use.id, result: 'deny', deny_message: '차트는 필요 없습니다' });
  const rest = await s.untilIdle();
  assert.equal(rest[0].deny_message, '차트는 필요 없습니다');
  const result = find(rest, 'agent.tool_result');
  assert.equal(result.tool_use_id, use.id);
  assert.equal(result.is_error, true);
  assert.equal(result.content[0].text, 'Permission to use bash has been rejected. Rejection message: 차트는 필요 없습니다');
  assert.equal(find(rest, 'user.tool_result'), undefined);
  assert.ok(find(rest, 'agent.message'));
  assert.deepEqual(rest.at(-1).stop_reason, { type: 'end_turn' });

  await s.cma.send(s.id, message('다시'));
  const again = find(await s.untilIdle(), 'agent.tool_use');
  await s.cma.send(s.id, { type: 'user.tool_confirmation', tool_use_id: again.id, result: 'deny' });
  assert.equal(find(await s.untilIdle(), 'agent.tool_result').content[0].text, 'Permission to use bash has been rejected.');
});

test('a session whose mode allows bash runs the permission turn without asking', async (t) => {
  for (const mode of ['bypass', 'auto']) {
    const s = await session({ turns: only('chart'), mode });
    t.after(s.close);
    await s.cma.send(s.id, message('차트'));
    const turn = await s.untilIdle();
    const use = find(turn, 'agent.tool_use');
    assert.equal(use.evaluated_permission, 'allow', mode);
    assert.equal(find(turn, 'user.tool_result').tool_use_id, use.id);
    assert.equal(find(turn, 'user.tool_confirmation'), undefined);
    assert.deepEqual(turn.at(-1).stop_reason, { type: 'end_turn' });
    assert.equal(turn.filter((frame) => frame.type === 'session.status_idle').length, 1);
  }
});

test('a confirmation nobody waits for is refused', async (t) => {
  const s = await session({ turns: only('chart') });
  t.after(s.close);
  await assert.rejects(s.cma.send(s.id, { type: 'user.tool_confirmation', tool_use_id: 'sevt_x', result: 'allow' }), { name: 'CmaError', code: 'invalid' });
  await s.cma.send(s.id, message('차트'));
  await s.untilIdle();
  await assert.rejects(s.cma.send(s.id, { type: 'user.tool_confirmation', tool_use_id: 'sevt_other', result: 'allow' }), { name: 'CmaError', code: 'invalid' });
  await assert.rejects(s.cma.send(s.id, { type: 'user.unknown' }), { name: 'CmaError', code: 'invalid' });
});

test('interrupt ends the turn with status idle', async (t) => {
  // frames come one per release() call, so the turn can be stopped halfway
  let release;
  const gate = () => new Promise((resolve) => { release = resolve; });
  const s = await session({ turns: only('seoul'), options: { sleep: gate } });
  t.after(s.close);
  await s.cma.send(s.id, message('혼잡도'));
  for (let i = 0; i < 4; i += 1) { await tick(); release(); }
  await tick();
  assert.equal((await s.cma.getSession(s.id)).status, 'running');
  await s.cma.send(s.id, { type: 'user.interrupt' });
  const turn = await s.untilIdle();
  assert.deepEqual(types(turn).slice(-4), ['user.interrupt', 'session.thread_status_idle', 'session.usage', 'session.status_idle']);
  assert.deepEqual(turn.at(-1).stop_reason, { type: 'end_turn' });
  assert.equal(find(turn, 'agent.message'), undefined, 'the answer never came');
  assert.equal((await s.cma.getSession(s.id)).status, 'idle');
  const count = (await s.cma.listEvents(s.id)).length;
  release();
  for (let i = 0; i < 10; i += 1) await tick();
  assert.equal((await s.cma.listEvents(s.id)).length, count, 'the stopped turn emits nothing more');

  // a tool call that was waiting for its result is closed as interrupted
  const used = turn.find((frame) => frame.type === 'agent.mcp_tool_use');
  if (used) {
    const closed = turn.find((frame) => frame.type === 'agent.mcp_tool_result');
    assert.equal(closed.mcp_tool_use_id, used.id);
    assert.equal(closed.is_error, true);
    assert.equal(closed.content[0].text, 'Tool execution was interrupted before completion. Please retry.');
  }
});

test('interrupt while a tool call waits for confirmation ends the turn', async (t) => {
  const s = await session({ turns: only('chart') });
  t.after(s.close);
  await s.cma.send(s.id, message('차트'));
  const use = find(await s.untilIdle(), 'agent.tool_use');
  await s.cma.send(s.id, { type: 'user.interrupt' });
  const rest = await s.untilIdle();
  assert.equal(rest[0].type, 'agent.tool_result');
  assert.equal(rest[0].tool_use_id, use.id);
  assert.equal(types(rest).includes('user.interrupt'), true);
  assert.deepEqual(rest.at(-1).stop_reason, { type: 'end_turn' });
  await assert.rejects(s.cma.send(s.id, { type: 'user.tool_confirmation', tool_use_id: use.id, result: 'allow' }), { code: 'invalid' });
});

test('listEvents returns everything emitted so far, without delta frames', async (t) => {
  const s = await session();
  t.after(s.close);
  assert.deepEqual(await s.cma.listEvents(s.id), []);
  await s.cma.send(s.id, message('하나'));
  await s.untilIdle();
  await s.cma.send(s.id, message('둘'));
  await s.untilIdle();
  const listed = await s.cma.listEvents(s.id);
  assert.deepEqual(listed, events(s.seen));
  assert.ok(s.seen.length > listed.length, 'the stream carried delta frames');
  assert.equal(listed.some((event) => event.type === 'event_start' || event.type === 'event_delta'), false);
  listed[0].type = 'changed';
  assert.notEqual((await s.cma.listEvents(s.id))[0].type, 'changed', 'the list is a copy');
});

test('session.usage carries the running total of the session', async (t) => {
  const s = await session({ turns: { turns: [script.turns[0], script.turns[3]] } });
  t.after(s.close);
  await s.cma.send(s.id, message('하나'));
  const first = find(await s.untilIdle(), 'session.usage').usage;
  assert.equal(first.output_tokens, script.turns[0].usage.output_tokens);
  await s.cma.send(s.id, message('차트'));
  const asked = await s.untilIdle();
  const second = find(asked, 'session.usage').usage;
  assert.equal(second.output_tokens, first.output_tokens + script.turns[3].usage.output_tokens);
  assert.ok(second.active_seconds > first.active_seconds);
  await s.cma.send(s.id, { type: 'user.tool_confirmation', tool_use_id: find(asked, 'agent.tool_use').id, result: 'allow' });
  const third = find(await s.untilIdle(), 'session.usage').usage;
  assert.equal(third.output_tokens, second.output_tokens + script.turns[3].confirm.allow.usage.output_tokens);
  assert.equal(third.cache_read_input_tokens, second.cache_read_input_tokens + script.turns[3].confirm.allow.usage.cache_read_input_tokens);
  assert.equal(third.list_cost.currency, 'USD');
  assert.equal(third.list_cost.amount, String(Number(script.turns[0].usage.list_cost.amount) + Number(script.turns[3].usage.list_cost.amount) + Number(script.turns[3].confirm.allow.usage.list_cost.amount)));
  // an earlier event keeps the total it was sent with
  assert.equal((await s.cma.listEvents(s.id)).filter((event) => event.type === 'session.usage')[0].usage.output_tokens, first.output_tokens);
});

test('a stream says it is ready before its first frame', async (t) => {
  const s = await session({ turns: only('text') });
  t.after(s.close);
  const controller = new AbortController();
  const late = s.cma.stream(s.id, { signal: controller.signal })[Symbol.asyncIterator]();
  assert.deepEqual(await late.next(), { value: STREAM_READY, done: false });
  await s.cma.send(s.id, message('하나'));
  assert.equal((await late.next()).value.type, 'session.status_running');
  controller.abort();
});

test('a stream carries only what happens after it opens, and ends on abort', async (t) => {
  const s = await session({ turns: only('text') });
  t.after(s.close);
  await s.cma.send(s.id, message('하나'));
  await s.untilIdle();
  const controller = new AbortController();
  const late = s.cma.stream(s.id, { signal: controller.signal })[Symbol.asyncIterator]();
  await s.cma.send(s.id, message('둘'));
  assert.equal((await late.next()).value, STREAM_READY);
  const first = await late.next();
  assert.equal(first.value.type, 'session.status_running');
  await s.untilIdle();
  controller.abort();
  assert.equal((await late.next()).done, true, 'an aborted stream ends at once');
});

test('a message sent while a turn runs waits for the turn to end', async (t) => {
  const s = await session({ turns: { turns: [script.turns[0], script.turns[1]] } });
  t.after(s.close);
  await s.cma.send(s.id, message('하나'));
  await s.cma.send(s.id, message('둘'));
  const first = await s.untilIdle();
  assert.equal(find(first, 'user.message').content[0].text, '하나');
  assert.equal(first.filter((frame) => frame.type === 'user.message').length, 1);
  const second = await s.untilIdle();
  assert.equal(find(second, 'user.message').content[0].text, '둘');
  assert.ok(find(second, 'agent.mcp_tool_use'));
});

test('updateTools is refused while a turn runs and changes what the next turn asks', async (t) => {
  let release;
  const gate = () => new Promise((resolve) => { release = resolve; });
  const s = await session({ turns: only('chart'), options: { sleep: gate } });
  t.after(s.close);
  await s.cma.send(s.id, message('차트'));
  await tick();
  await assert.rejects(s.cma.updateTools(s.id, toolsForMode('bypass')), { name: 'CmaError', code: 'invalid', message: /session is running/ });
  await s.cma.send(s.id, { type: 'user.interrupt' });
  await s.untilIdle();
  release();
  await s.cma.updateTools(s.id, toolsForMode('ask', ['bash']));
  await s.cma.send(s.id, message('다시'));
  for (let i = 0; i < 200 && (await s.cma.getSession(s.id)).status === 'running'; i += 1) { await tick(); release(); }
  const turn = await s.untilIdle();
  assert.equal(find(turn, 'agent.tool_use').evaluated_permission, 'allow');
  assert.deepEqual(turn.at(-1).stop_reason, { type: 'end_turn' });
});

test('an unknown session answers not_found; delete is quiet and ends open streams', async () => {
  const cma = createSampleCma(script, { frameMs: 0, sleep: tick });
  await assert.rejects(cma.getSession('sesn_none'), { name: 'CmaError', code: 'not_found' });
  await assert.rejects(cma.send('sesn_none', message('x')), { code: 'not_found' });
  await assert.rejects(cma.listEvents('sesn_none'), { code: 'not_found' });
  await assert.rejects(cma.updateTools('sesn_none', []), { code: 'not_found' });
  await assert.rejects(cma.stream('sesn_none')[Symbol.asyncIterator]().next(), { code: 'not_found' });
  await cma.deleteSession('sesn_none');

  const { id } = await cma.createSession({ model: 'm', tools: toolsForMode('ask'), title: 't' });
  const other = await cma.createSession({ model: 'm', tools: toolsForMode('ask'), title: 't' });
  assert.notEqual(id, other.id);
  assert.match(id, /^sesn_/);
  const frames = cma.stream(id)[Symbol.asyncIterator]();
  assert.equal((await frames.next()).value, STREAM_READY);
  const next = frames.next();
  await cma.deleteSession(id);
  assert.equal((await next).done, true);
  await assert.rejects(cma.getSession(id), { code: 'not_found' });
});

test('sample skills are the skills of this repository', async () => {
  const root = new URL('../../skills/', import.meta.url);
  const expected = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'tests')
    .map((entry) => parseFrontMatter(readFileSync(new URL(`${entry.name}/SKILL.md`, root), 'utf8')))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const { skills, files, store, cma } = createSampleDependencies();
  assert.deepEqual(await skills.list(), expected);
  assert.deepEqual(await files.list('sesn_1'), []);
  assert.equal(await files.open('sesn_1', 'chart.png'), null);
  assert.equal(typeof store.takeDailySlot, 'function');
  assert.equal(typeof cma.stream, 'function');
});

// ---------------------------------------------------------------- the real entry point

const freePort = () => new Promise((resolve, reject) => {
  const probe = createNetServer();
  probe.on('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

test('sample server answers /api/config and /api/sessions without AWS', async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, ['index.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    // no AWS region, profile or credentials
    env: { PATH: process.env.PATH, HOME: '/nonexistent', DATA_MODE: 'sample', AUTH_MODE: 'dev', HOST: '127.0.0.1', PORT: String(port), AWS_EC2_METADATA_DISABLED: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  for (let i = 0; i < 100 && !output.includes('"listening"'); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(output.includes('"listening"'), output);
  assert.ok(output.includes('"dataMode":"sample"'));

  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'x-cma-desk': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const config = await call('GET', '/api/config');
  assert.equal(config.status, 200);
  assert.deepEqual(config.body.models.map((model) => model.key), ['opus', 'sonnet', 'haiku']);
  assert.deepEqual((await call('GET', '/api/sessions')).body, { sessions: [] });
  assert.equal((await call('GET', '/api/skills')).body.skills.length, 3);

  const created = await call('POST', '/api/sessions', { model: 'sonnet', mode: 'ask' });
  assert.equal(created.status, 201);
  const { id } = created.body;
  assert.deepEqual((await call('GET', '/api/sessions')).body.sessions.map((item) => item.id), [id]);
  assert.deepEqual((await call('GET', `/api/sessions/${id}/files`)).body, { files: [] });

  const stream = await fetch(`${base}/api/sessions/${id}/stream`);
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  const reader = stream.body.getReader();
  assert.equal((await call('POST', `/api/sessions/${id}/messages`, { text: '무엇을 할 수 있어?' })).status, 202);
  let text = '';
  const decoder = new TextDecoder();
  const deadline = Date.now() + 10000;
  while (!text.includes('"type":"session.status_idle"') && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  assert.ok(text.includes('"type":"event_delta"'));
  assert.ok(text.includes('"type":"session.status_idle"'));

  const history = await call('GET', `/api/sessions/${id}/events`);
  assert.ok(history.body.events.some((event) => event.type === 'agent.message'));
  assert.equal((await call('GET', `/api/sessions/${id}`)).body.status, 'idle');
  assert.equal((await call('GET', `/api/sessions/${id}`)).body.title, '무엇을 할 수 있어?');
  assert.equal(/"level":"error"/.test(output), false, output);
});
