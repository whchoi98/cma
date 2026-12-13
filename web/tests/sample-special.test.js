import test from 'node:test';
import assert from 'node:assert/strict';
import { STREAM_READY } from '../cma.js';
import { createSampleCma, createSampleDependencies, loadSampleScript } from '../sample.js';
import { toolsForMode } from '../modes.js';
import { CUSTOM_TOOL_NAMES, customResult, messageContent, planGoAhead } from '../tools.js';

const script = loadSampleScript();
const tick = () => new Promise((resolve) => setImmediate(resolve));
const message = (text, rest = {}) => ({ type: 'user.message', content: messageContent({ text, ...rest }) });
const PNG = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };

// A sample CMA whose frames come as fast as the event loop turns, and one session on it.
async function session({ mode = 'ask' } = {}) {
  const cma = createSampleCma(script, { frameMs: 0, sleep: tick });
  const { id } = await cma.createSession({ model: 'global.anthropic.claude-sonnet-5-5', tools: toolsForMode(mode), title: 'New session' });
  const controller = new AbortController();
  const frames = cma.stream(id, { signal: controller.signal })[Symbol.asyncIterator]();
  assert.equal((await frames.next()).value, STREAM_READY);
  // events (no deltas) up to and including the next session.status_idle
  async function untilIdle() {
    const part = [];
    for (;;) {
      const { value, done } = await frames.next();
      if (done) break;
      if (value.type === 'event_start' || value.type === 'event_delta') continue;
      part.push(value);
      if (value.type === 'session.status_idle') break;
    }
    return part;
  }
  const say = async (text, rest) => {
    await cma.send(id, message(text, rest));
    return untilIdle();
  };
  const answer = async (call, body) => {
    await cma.send(id, { type: 'user.custom_tool_result', custom_tool_use_id: call.id, ...customResult(call.name, body) });
    return untilIdle();
  };
  const confirm = async (call, result, rest = {}) => {
    await cma.send(id, { type: 'user.tool_confirmation', tool_use_id: call.id, result, ...rest });
    return untilIdle();
  };
  return { cma, id, untilIdle, say, answer, confirm, close: () => controller.abort() };
}

const last = (frames) => frames.at(-1);
const of = (frames, type) => frames.filter((frame) => frame.type === type);
const texts = (frames) => of(frames, 'agent.message').map((frame) => frame.content[0].text).join('\n');
// the stretch stopped at this call, waiting for the user or the web app
function waitsOn(frames, call) {
  assert.deepEqual(last(frames).stop_reason, { type: 'requires_action', event_ids: [call.id] });
  assert.deepEqual(of(frames, 'session.thread_status_idle')[0].stop_reason, { type: 'requires_action', event_ids: [call.id] });
}
const ended = (frames) => assert.deepEqual(last(frames).stop_reason, { type: 'end_turn' });

test('the sample script holds a turn for each new feature, outside the four that take turns', () => {
  assert.deepEqual(script.turns.map((turn) => turn.name), ['text', 'seoul', 'web', 'chart']);
  assert.deepEqual(Object.keys(script.special), ['plan', 'image', 'bash', 'todos', 'question', 'edit', 'memory']);
  for (const [name, turn] of Object.entries(script.special)) assert.equal(turn.name, name);
  const all = JSON.stringify(script.special);
  assert.equal(all.includes('sent_by'), false);
  for (const url of all.match(/https?:\/\/[^\s"\\)]+/g) ?? []) assert.ok(url.startsWith('https://example.com/'), url);
  // every custom tool call names a tool of the agent and is followed by both branches
  const walk = (part) => {
    const custom = part.events.filter((event) => event.type === 'agent.custom_tool_use');
    assert.ok(custom.length <= 1);
    for (const call of custom) assert.ok(CUSTOM_TOOL_NAMES.includes(call.name), call.name);
    assert.equal(custom.length === 1, Boolean(part.after));
    assert.ok(part.usage);
    for (const next of [part.after?.ok, part.after?.error, part.confirm?.allow, part.confirm?.deny]) if (next) walk(next);
  };
  for (const turn of Object.values(script.special)) walk(turn);
});

test('the example prompts of the four turns choose no special turn', async (t) => {
  const s = await session();
  t.after(s.close);
  for (const turn of script.turns.slice(0, 3)) {
    const frames = await s.say(turn.prompt);
    assert.equal(of(frames, 'agent.custom_tool_use').length, 0, turn.prompt);
    ended(frames);
  }
});

test('a message about a todo list replays the todos turn: every TodoWrite call waits for its result', async (t) => {
  const s = await session();
  t.after(s.close);
  let frames = await s.say('할 일 목록을 만들어서 성수동 주말 계획을 정리해줘');
  const lists = [];
  for (let round = 0; round < 10; round += 1) {
    const [call] = of(frames, 'agent.custom_tool_use');
    if (!call) break;
    assert.equal(call.name, 'TodoWrite');
    waitsOn(frames, call);
    lists.push(call.input.todos.map((todo) => todo.status));
    frames = await s.answer(call, {});
    // the result is echoed with the id of the call, then the session runs again
    assert.deepEqual(frames.slice(0, 3).map((frame) => frame.type), ['user.custom_tool_result', 'session.status_running', 'session.thread_status_running']);
    assert.equal(frames[0].custom_tool_use_id, call.id);
    assert.equal(frames[0].is_error, false);
    assert.match(frames[0].content[0].text, /^Todos have been modified/);
  }
  ended(frames);
  assert.ok(lists.length >= 3);
  assert.deepEqual(lists[0].filter((status) => status === 'in_progress').length, 1);
  assert.ok(lists.at(-1).every((status) => status === 'completed'));
  assert.ok(texts(frames).length > 0);
  // the next plain message goes on with the four turns where they were
  assert.ok(texts(await s.say('무엇을 할 수 있어?')).startsWith('샘플 모드입니다'));
});

test('the question turn goes on with the answers, or without them when the question is closed', async (t) => {
  const s = await session();
  t.after(s.close);
  let frames = await s.say('먼저 질문을 하고 진행해줘');
  const [call] = of(frames, 'agent.custom_tool_use');
  assert.equal(call.name, 'AskUserQuestion');
  waitsOn(frames, call);
  assert.ok(call.input.questions.length >= 2);
  assert.ok(call.input.questions.some((question) => question.multiSelect));
  const answers = call.input.questions.map((question, index) => ({ question: question.question, answer: index === 0 ? '을지로 "골목"' : question.options[0].label }));
  frames = await s.answer(call, { answers });
  ended(frames);
  assert.ok(texts(frames).includes('을지로 "골목"'));
  assert.ok(texts(frames).includes(call.input.questions[1].options[0].label));
  assert.equal(texts(frames).includes('{answer}'), false);

  frames = await s.say('question again');
  const [second] = of(frames, 'agent.custom_tool_use');
  frames = await s.answer(second, { cancelled: true });
  assert.equal(frames[0].is_error, true);
  ended(frames);
  assert.notEqual(texts(frames), '');
  assert.equal(texts(frames).includes('{answer}'), false);
});

test('a session in plan mode replays the plan turn; an approved plan goes on to the work', async (t) => {
  const s = await session({ mode: 'plan' });
  t.after(s.close);
  let frames = await s.say('성수동 주말 나들이 보고서를 만들어줘', { plan: true });
  // the reminder the server added is echoed as the user's second block
  assert.equal(of(frames, 'user.message')[0].content.length, 2);
  assert.equal(of(frames, 'agent.tool_use').length, 0);
  const [call] = of(frames, 'agent.custom_tool_use');
  assert.equal(call.name, 'ExitPlanMode');
  assert.ok(call.input.plan.includes('\n'));
  waitsOn(frames, call);
  // the web app switches the tools while the call waits, then sends the approval
  await s.cma.updateTools(s.id, toolsForMode('auto'));
  frames = await s.answer(call, { approve: true });
  const [write] = of(frames, 'agent.tool_use');
  assert.equal(write.name, 'write');
  assert.equal(write.evaluated_permission, 'allow');
  ended(frames);
  // the go-ahead the web app sends after the result joins the history and starts no turn
  const before = (await s.cma.listEvents(s.id)).length;
  await s.cma.send(s.id, planGoAhead());
  const events = await s.cma.listEvents(s.id);
  assert.equal(events.length, before + 1);
  assert.deepEqual(events.at(-1).content, planGoAhead().content);
  assert.equal((await s.cma.getSession(s.id)).status, 'idle');
  // out of plan mode the same words are an ordinary message
  assert.equal(of(await s.say('성수동 주말 나들이 보고서를 만들어줘'), 'agent.custom_tool_use').length, 0);
});

test('a plan that is not approved ends the turn without any work; ask mode asks before the write', async (t) => {
  const s = await session({ mode: 'plan' });
  t.after(s.close);
  let frames = await s.say('보고서를 만들어줘', { plan: true });
  frames = await s.answer(of(frames, 'agent.custom_tool_use')[0], { approve: false, feedback: '표를 넣어줘' });
  assert.equal(frames[0].is_error, true);
  assert.equal(of(frames, 'agent.tool_use').length, 0);
  ended(frames);

  frames = await s.say('다시 계획해줘', { plan: true });
  const [call] = of(frames, 'agent.custom_tool_use');
  await s.cma.updateTools(s.id, toolsForMode('ask'));
  frames = await s.answer(call, { approve: true });
  const [write] = of(frames, 'agent.tool_use');
  assert.equal(write.evaluated_permission, 'ask');
  waitsOn(frames, write);
  ended(await s.confirm(write, 'allow'));
});

test('a message with an image replays the image turn and says how many it got', async (t) => {
  const s = await session();
  t.after(s.close);
  const frames = await s.say('이 그림을 설명해줘', { images: [PNG, PNG] });
  assert.equal(of(frames, 'user.message')[0].content.filter((block) => block.type === 'image').length, 2);
  ended(frames);
  assert.match(texts(frames), /이미지 2장/);
});

test('a line that starts with ! replays the bash turn with that command', async (t) => {
  const s = await session();
  t.after(s.close);
  let frames = await s.say('! ls -la /mnt/outputs');
  const [call] = of(frames, 'agent.tool_use');
  assert.equal(call.name, 'bash');
  assert.deepEqual(call.input, { command: 'ls -la /mnt/outputs' });
  waitsOn(frames, call);
  frames = await s.confirm(call, 'allow');
  ended(frames);
  assert.ok(of(frames, 'user.tool_result')[0].content[0].text.includes('ls -la /mnt/outputs'));

  frames = await s.say('!pwd');
  frames = await s.confirm(of(frames, 'agent.tool_use')[0], 'deny', { deny_message: '지금은 안 돼' });
  assert.match(of(frames, 'agent.tool_result')[0].content[0].text, /rejected\. Rejection message: 지금은 안 돼$/);
  ended(frames);
});

test('the edit turn asks for the write and for the edit in turn, and reads without asking', async (t) => {
  const s = await session();
  t.after(s.close);
  let frames = await s.say('메모 파일을 수정해줘');
  const [write] = of(frames, 'agent.tool_use');
  assert.equal(write.name, 'write');
  assert.equal(typeof write.input.content, 'string');
  waitsOn(frames, write);
  frames = await s.confirm(write, 'allow');
  const [edit] = of(frames, 'agent.tool_use');
  assert.equal(edit.name, 'edit');
  assert.ok(edit.input.old_string.includes('\n') && edit.input.new_string.includes('\n'));
  assert.ok(write.input.content.includes(edit.input.old_string));
  waitsOn(frames, edit);
  frames = await s.confirm(edit, 'allow');
  assert.deepEqual(of(frames, 'agent.tool_use').map((call) => [call.name, call.evaluated_permission]), [['read', 'allow']]);
  assert.equal(of(frames, 'user.tool_result').at(-1).content[0].text, write.input.content.replace(edit.input.old_string, edit.input.new_string));
  ended(frames);

  // denied at the edit: the turn ends there
  frames = await s.say('edit the note');
  frames = await s.confirm(of(frames, 'agent.tool_use')[0], 'allow');
  frames = await s.confirm(of(frames, 'agent.tool_use')[0], 'deny');
  assert.equal(of(frames, 'agent.tool_use').length, 0);
  ended(frames);
});

test('a mode that allows the tools runs the edit turn through without asking', async (t) => {
  const s = await session({ mode: 'bypass' });
  t.after(s.close);
  const frames = await s.say('파일 수정 예시를 보여줘');
  assert.deepEqual(of(frames, 'agent.tool_use').map((call) => call.name), ['write', 'edit', 'read']);
  ended(frames);
  // the usage of every part is in the total
  const usage = of(frames, 'session.usage')[0].usage;
  const parts = [script.special.edit, script.special.edit.confirm.allow, script.special.edit.confirm.allow.confirm.allow];
  assert.equal(usage.output_tokens, parts.reduce((sum, part) => sum + part.usage.output_tokens, 0));
});

test('a custom tool result is taken once; one for an unknown call is refused', async (t) => {
  const s = await session();
  t.after(s.close);
  const frames = await s.say('질문해줘');
  const [call] = of(frames, 'agent.custom_tool_use');
  const result = { type: 'user.custom_tool_result', custom_tool_use_id: call.id, ...customResult('AskUserQuestion', { cancelled: true }) };
  await assert.rejects(s.cma.send(s.id, { ...result, custom_tool_use_id: 'sevt_none' }), (error) => error.code === 'invalid');
  // a tool confirmation does not answer a custom tool call
  await assert.rejects(s.cma.send(s.id, { type: 'user.tool_confirmation', tool_use_id: call.id, result: 'allow' }), (error) => error.code === 'invalid');
  await s.cma.send(s.id, result);
  ended(await s.untilIdle());
  // like CMA, a second result for the same call is accepted and changes nothing
  const before = (await s.cma.listEvents(s.id)).length;
  await s.cma.send(s.id, result);
  await tick();
  assert.equal((await s.cma.listEvents(s.id)).length, before);
});

test('interrupt while a custom tool call waits ends the turn; the next message starts a new one', async (t) => {
  const s = await session();
  t.after(s.close);
  const frames = await s.say('todo list please');
  const [call] = of(frames, 'agent.custom_tool_use');
  await s.cma.send(s.id, { type: 'user.interrupt' });
  ended(await s.untilIdle());
  await assert.rejects(s.cma.send(s.id, { type: 'user.custom_tool_result', custom_tool_use_id: call.id, ...customResult('TodoWrite') }), (error) => error.code === 'invalid');
  assert.ok(texts(await s.say('무엇을 할 수 있어?')).startsWith('샘플 모드입니다'));
});

test('sample files keep what was uploaded, per session, in memory', async () => {
  const { files } = createSampleDependencies();
  assert.deepEqual(await files.list('sesn_a'), []);
  const saved = await files.put('sesn_a', '인구 2026.csv'.normalize('NFD'), Buffer.from('a,b\n1,2\n'));
  assert.deepEqual(saved, { name: 'uploads/인구 2026.csv', path: '/mnt/outputs/uploads/인구 2026.csv', size: 8 });
  assert.equal(await files.put('sesn_a', '../x', Buffer.from('x')), null);
  const list = await files.list('sesn_a');
  assert.deepEqual(list.map((file) => [file.name, file.size]), [['uploads/인구 2026.csv', 8]]);
  assert.ok(!Number.isNaN(Date.parse(list[0].modified)));
  assert.deepEqual(await files.list('sesn_b'), []);
  const opened = await files.open('sesn_a', encodeURIComponent('uploads/인구 2026.csv'));
  assert.equal(opened.size, 8);
  assert.equal(opened.contentType, 'text/csv; charset=utf-8');
  assert.match(opened.disposition, /^attachment; /);
  const chunks = [];
  for await (const chunk of opened.body) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), 'a,b\n1,2\n');
  assert.equal(await files.open('sesn_a', 'uploads/none.csv'), null);
  assert.equal(await files.open('sesn_b', encodeURIComponent('uploads/인구 2026.csv')), null);
});
