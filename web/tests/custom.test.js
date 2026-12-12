// The screen's side of the custom tools: what a call asks, what an answer says, and how
// the reducer keeps both.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CUSTOM_TOOL_NAMES, PLAN_GO_AHEAD, PLAN_REMINDER, customResult, planGoAhead } from '../tools.js';
import { GO_AHEAD, PLAN, QUESTION, TODO, activeTodo, answerBody, autoAnswers, needsUser, parseAnswers, planBody, planChoices, planOutcome, questionsOf, todoCounts, todosOf, waitsForUser } from '../ui/custom.js';
import { fromEvents, initialState, reduce } from '../ui/state.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const upTo = (events, type) => events.slice(0, events.findIndex((event) => event.type === type) + 1);

test('the screen knows the custom tools by the names the server gives them', () => {
  assert.deepEqual([TODO, QUESTION, PLAN], CUSTOM_TOOL_NAMES);
});

test('the go-ahead the server sends after an approved plan is not a row of the user', () => {
  assert.equal(GO_AHEAD, PLAN_GO_AHEAD);
  assert.deepEqual(reduce(initialState(), { id: 'u1', ...planGoAhead() }).rows, []);
  // the same words after the user's own text are the user's message
  const typed = reduce(initialState(), { id: 'u2', type: 'user.message', content: [{ type: 'text', text: '진행' }, { type: 'text', text: PLAN_GO_AHEAD }] }).rows;
  assert.deepEqual(typed, [{ kind: 'user', id: 'u2', text: '진행' }]);
});

test('todosOf keeps well-formed tasks and repairs the rest', () => {
  assert.deepEqual(todosOf({ todos: [
    { content: '자료 조회', activeForm: '자료 조회 중', status: 'in_progress' },
    { content: '정리', status: 'done' },
    { content: '', activeForm: 'x', status: 'pending' },
    'text',
    null,
    { content: '답 작성', activeForm: 5, status: 'completed' },
  ] }), [
    { content: '자료 조회', activeForm: '자료 조회 중', status: 'in_progress' },
    { content: '정리', activeForm: '정리', status: 'pending' },
    { content: '답 작성', activeForm: '답 작성', status: 'completed' },
  ]);
  for (const input of [undefined, null, {}, { todos: 'x' }, { todos: {} }]) assert.deepEqual(todosOf(input), []);
  assert.equal(todosOf({ todos: Array.from({ length: 80 }, (_, i) => ({ content: `t${i}`, activeForm: 'a', status: 'pending' })) }).length, 50);
});

test('activeTodo is the first task in progress, todoCounts the done and the total', () => {
  const todos = todosOf(fixture('custom-todo').find((event) => event.type === 'agent.custom_tool_use').input);
  assert.equal(activeTodo(todos).activeForm, '자료 조회 중');
  assert.deepEqual(todoCounts(todos), { done: 0, total: 3 });
  assert.equal(activeTodo([{ content: 'a', activeForm: 'a', status: 'completed' }]), null);
  assert.deepEqual(todoCounts([]), { done: 0, total: 0 });
});

test('questionsOf keeps up to four questions of two to four options', () => {
  const input = fixture('custom-question').find((event) => event.type === 'agent.custom_tool_use').input;
  assert.deepEqual(questionsOf(input), [{
    question: '어느 구를 볼까요?', header: '자치구', multiSelect: false,
    options: [{ label: '강남구', description: '강남구를 조회합니다' }, { label: '성동구', description: '성동구를 조회합니다' }],
  }]);
  const option = (label) => ({ label, description: '' });
  const many = { questions: Array.from({ length: 6 }, (_, i) => ({ question: `q${i}?`, header: 'h', options: ['a', 'b', 'c', 'd', 'e'].map(option), multiSelect: true })) };
  assert.equal(questionsOf(many).length, 4);
  assert.deepEqual(questionsOf(many)[0].options.map((item) => item.label), ['a', 'b', 'c', 'd']);
  // a question without text or without an option to pick is left out; a bare string is an option
  assert.deepEqual(questionsOf({ questions: [{ question: '', options: [option('a')] }, { question: 'q?', options: [] }, { question: 'ok?', options: ['예', { label: 5 }, { label: '아니요' }] }] }), [
    { question: 'ok?', header: '', multiSelect: false, options: [{ label: '예', description: '' }, { label: '아니요', description: '' }] },
  ]);
  for (const bad of [undefined, null, {}, { questions: 'x' }]) assert.deepEqual(questionsOf(bad), []);
});

test('an answer body is what the server turns into the result, and parseAnswers reads it back', () => {
  // the question without options is never shown, so the answers pair with the other two
  const options = ['예', '아니요'];
  const call = { id: 'sevt_5', name: QUESTION, input: { questions: [{ question: '어느 구를 볼까요?', options }, { question: '선택지 없는 질문' }, { question: '기간은 "이번 주"인가요?', options }] } };
  const body = answerBody(call, ['성동구', '아니요, "다음 주"=12월 3주']);
  assert.deepEqual(body, { toolUseId: 'sevt_5', name: QUESTION, answer: { answers: [{ question: '어느 구를 볼까요?', answer: '성동구' }, { question: '기간은 "이번 주"인가요?', answer: '아니요, "다음 주"=12월 3주' }] } });
  const result = customResult(QUESTION, body.answer);
  assert.deepEqual(parseAnswers(result.content[0].text), body.answer.answers);
  assert.deepEqual(answerBody(call, null), { toolUseId: 'sevt_5', name: QUESTION, answer: { cancelled: true } });
  // the text of the recorded event reads back as well; other text gives nothing
  const recorded = fixture('custom-question').find((event) => event.type === 'user.custom_tool_result');
  assert.deepEqual(parseAnswers(recorded.content[0].text), [{ question: '어느 구를 볼까요?', answer: '성동구' }]);
  assert.deepEqual(parseAnswers('Todos have been modified successfully.'), []);
  assert.deepEqual(parseAnswers(undefined), []);
});

test('a plan answer names the mode to go on in, or carries the feedback', () => {
  const call = { id: 'sevt_6', name: PLAN, input: { plan: '# 계획' } };
  assert.deepEqual(planBody(call, { mode: 'auto' }), { toolUseId: 'sevt_6', name: PLAN, answer: { approve: true, mode: 'auto' } });
  assert.deepEqual(planBody(call, { feedback: '  차트는 빼 주세요 ' }), { toolUseId: 'sevt_6', name: PLAN, answer: { approve: false, feedback: '차트는 빼 주세요' } });
  assert.deepEqual(planBody(call, {}), { toolUseId: 'sevt_6', name: PLAN, answer: { approve: false } });
  // the modes a plan can be approved into: never plan mode itself, auto first
  assert.deepEqual(planChoices(['ask', 'auto', 'plan', 'bypass']), ['auto', 'ask', 'bypass']);
  assert.deepEqual(planChoices(['ask', 'plan']), ['ask']);
  assert.deepEqual(planChoices(['plan']), []);
});

test('planOutcome reads the approval and the feedback from the result', () => {
  const text = (result) => ({ text: result.content[0].text, isError: result.is_error === true });
  assert.deepEqual(planOutcome(text(customResult(PLAN, { approve: true }))), { approved: true, feedback: '' });
  assert.deepEqual(planOutcome(text(customResult(PLAN, { approve: false, feedback: '차트는 빼 주세요: 표만' }))), { approved: false, feedback: '차트는 빼 주세요: 표만' });
  assert.deepEqual(planOutcome(text(customResult(PLAN, { approve: false }))), { approved: false, feedback: '' });
  assert.equal(planOutcome(null), null);
});

test('only a question and a plan wait for the user; a todo list is answered by the screen', () => {
  const custom = [{ id: 'a', name: TODO }, { id: 'b', name: QUESTION }, { id: 'c', name: PLAN }, { id: 'd', name: TODO }];
  assert.deepEqual(custom.map(needsUser), [false, true, true, false]);
  assert.deepEqual(autoAnswers(custom, ['d']).map((call) => call.id), ['a']);
  assert.deepEqual(waitsForUser(custom, ['b']).map((call) => call.id), ['c']);
});

// ---------------------------------------------------------------- reducer

test('a todo call is a row, the list of the session and a call that waits for its result', () => {
  const events = fixture('custom-todo');
  const waiting = fromEvents(upTo(events, 'session.status_idle'));
  const call = events.find((event) => event.type === 'agent.custom_tool_use');
  assert.deepEqual(waiting.rows.at(-1), { kind: 'custom', id: call.id, name: TODO, input: call.input, result: null, settled: false });
  assert.deepEqual(waiting.custom, [{ id: call.id, name: TODO, input: call.input }]);
  assert.equal(waiting.todos.length, 3);
  assert.equal(waiting.todos[0].status, 'in_progress');
  assert.deepEqual(waiting.pending, [], 'a custom call is not a permission question');
  assert.equal(waiting.status, 'idle');

  const done = fromEvents(events);
  assert.deepEqual(done.custom, []);
  const row = done.rows.find((item) => item.kind === 'custom');
  assert.equal(row.settled, true);
  assert.deepEqual(row.result, { text: 'Todos have been modified successfully.', isError: false });
  assert.equal(done.todos.length, 3, 'the list stays after the turn');
  assert.deepEqual(done.rows.map((item) => item.kind), ['user', 'custom', 'agent']);
});

test('a later todo call replaces the list', () => {
  const first = { id: 'e1', type: 'agent.custom_tool_use', name: TODO, input: { todos: [{ content: 'a', activeForm: 'a 중', status: 'in_progress' }] } };
  const second = { id: 'e2', type: 'agent.custom_tool_use', name: TODO, input: { todos: [{ content: 'a', activeForm: 'a 중', status: 'completed' }, { content: 'b', activeForm: 'b 중', status: 'in_progress' }] } };
  const state = [first, second].reduce(reduce, initialState());
  assert.deepEqual(state.todos.map((todo) => todo.status), ['completed', 'in_progress']);
  // a question does not touch the list
  const asked = reduce(state, { id: 'e3', type: 'agent.custom_tool_use', name: QUESTION, input: { questions: [] } });
  assert.equal(asked.todos, state.todos);
});

test('a question waits until its result, which may be an error', () => {
  const events = fixture('custom-question');
  const waiting = fromEvents(upTo(events, 'session.status_idle'));
  assert.deepEqual(waiting.custom.map((call) => call.name), [QUESTION]);
  const done = fromEvents(events);
  assert.deepEqual(done.custom, []);
  const closed = reduce(waiting, { id: 'x1', type: 'user.custom_tool_result', custom_tool_use_id: waiting.custom[0].id, content: [{ type: 'text', text: 'closed' }], is_error: true });
  assert.deepEqual(closed.rows.find((row) => row.kind === 'custom').result, { text: 'closed', isError: true });
  assert.deepEqual(closed.custom, []);
});

test('an interrupt closes the calls that wait', () => {
  const waiting = fromEvents(upTo(fixture('custom-question'), 'session.status_idle'));
  const stopped = reduce(waiting, { id: 'x2', type: 'user.interrupt' });
  assert.deepEqual(stopped.custom, []);
  assert.equal(stopped.rows.find((row) => row.kind === 'custom').settled, true);
});

test('the plan turn: the plan, its approval and the command that follows', () => {
  const events = fixture('plan-mode');
  const state = fromEvents(events);
  assert.deepEqual(state.rows.map((row) => row.kind), ['user', 'custom', 'tool', 'agent']);
  // the reminder the server added is not part of what the user typed
  assert.equal(state.rows[0].text, 'bash로 `echo plan-check`를 실행해 주세요.');
  const plan = state.rows[1];
  assert.equal(plan.name, PLAN);
  assert.match(plan.input.plan, /^## 계획/);
  assert.equal(planOutcome(plan.result).approved, true);
});

test('a user row shows what was typed: no reminder, the number of images, bash mode', () => {
  const typed = (content) => reduce(initialState(), { id: 'u1', type: 'user.message', content }).rows[0];
  assert.deepEqual(typed([{ type: 'text', text: '안녕' }, { type: 'text', text: PLAN_REMINDER }]), { kind: 'user', id: 'u1', text: '안녕' });
  assert.deepEqual(typed([{ type: 'image', source: { type: 'base64', media_type: 'image/png' } }, { type: 'image', source: {} }, { type: 'text', text: '이 그림은?' }]), { kind: 'user', id: 'u1', text: '이 그림은?', images: 2 });
  assert.deepEqual(typed([{ type: 'text', text: '! ls -la' }, { type: 'text', text: '<system-reminder>\nbash\n</system-reminder>' }]), { kind: 'user', id: 'u1', text: 'ls -la', bash: true });
  // a first block that looks like a reminder is the user's own text and stays
  assert.equal(typed([{ type: 'text', text: '<system-reminder>이게 뭔가요</system-reminder>' }]).text, '<system-reminder>이게 뭔가요</system-reminder>');
  const image = fixture('image-input');
  assert.deepEqual(fromEvents(image).rows[0], { kind: 'user', id: image.find((event) => event.type === 'user.message').id, text: '이 이미지의 색을 한 단어로 답하세요.', images: 1 });
});

test('the size of the context is the input of the last model request', () => {
  const state = fromEvents(fixture('custom-todo'));
  // the last request of the fixture: 2 new, 8786 read from the cache, 241 written to it
  assert.deepEqual(state.context, { input: 2, cacheRead: 8786, cacheWrite: 241, output: 8 });
  assert.equal(initialState().context, null);
});
