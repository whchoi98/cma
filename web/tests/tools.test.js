import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BASH_REMINDER, CUSTOM_TOOLS, CUSTOM_TOOL_NAMES, PLAN_GO_AHEAD, PLAN_OFF_REMINDER, PLAN_REMINDER, PLAN_TOOL, QUESTION_TOOL, TODO_TOOL, customResult, isPlanGoAhead, isReminder, messageContent, planGoAhead } from '../tools.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const textOf = (result) => result.content.map((block) => block.text).join('');

test('the three custom tools are defined with an object schema each', () => {
  assert.deepEqual(CUSTOM_TOOL_NAMES, ['TodoWrite', 'AskUserQuestion', 'ExitPlanMode']);
  assert.deepEqual([TODO_TOOL, QUESTION_TOOL, PLAN_TOOL], CUSTOM_TOOL_NAMES);
  for (const tool of CUSTOM_TOOLS) {
    assert.equal(tool.type, 'custom');
    assert.match(tool.name, /^[A-Za-z0-9_-]{1,64}$/);
    assert.ok(tool.description.length > 40);
    assert.equal(tool.input_schema.type, 'object');
    assert.ok(tool.input_schema.required.length > 0);
  }
});

test('the schemas accept the calls recorded from CMA', () => {
  const todo = fixture('custom-todo').find((event) => event.type === 'agent.custom_tool_use');
  assert.deepEqual(Object.keys(todo.input.todos[0]).sort(), ['activeForm', 'content', 'status']);
  const question = fixture('custom-question').find((event) => event.type === 'agent.custom_tool_use');
  assert.deepEqual(Object.keys(question.input.questions[0]).sort(), ['header', 'multiSelect', 'options', 'question']);
  const plan = fixture('plan-mode').find((event) => event.type === 'agent.custom_tool_use');
  assert.equal(typeof plan.input.plan, 'string');
});

test('a reminder is a block that starts with the system-reminder tag', () => {
  for (const block of [PLAN_REMINDER, PLAN_OFF_REMINDER, BASH_REMINDER]) {
    assert.ok(isReminder(block));
    assert.ok(block.endsWith('</system-reminder>'));
  }
  assert.equal(isReminder('계획을 세워 줘'), false);
  assert.equal(isReminder(' <system-reminder>'), false); // what a user typed with a space before it
  assert.equal(isReminder(undefined), false);
});

test('a todo list call is answered without anything from the user', () => {
  const result = customResult(TODO_TOOL, {});
  assert.match(textOf(result), /^Todos have been modified successfully/);
  assert.equal(result.is_error, undefined);
});

test('answers to a question are quoted pair by pair', () => {
  const result = customResult(QUESTION_TOOL, { answers: [{ question: '어느 구를 볼까요?', answer: ' 성동구 ' }, { question: '기간은?', answer: '이번 주, 다음 주' }] });
  assert.equal(textOf(result), 'User has answered your questions: "어느 구를 볼까요?"="성동구", "기간은?"="이번 주, 다음 주". You can now continue with the user\'s answers in mind.');
  assert.equal(result.is_error, undefined);
});

test('a question that was closed is an error result that says not to ask again', () => {
  const result = customResult(QUESTION_TOOL, { cancelled: true });
  assert.equal(result.is_error, true);
  assert.match(textOf(result), /without answering/);
});

test('answers of the wrong shape give no result', () => {
  for (const answer of [{}, { answers: [] }, { answers: [{ question: 'q', answer: '  ' }] }, { answers: [{ question: 1, answer: 'a' }] }, { answers: Array.from({ length: 5 }, () => ({ question: 'q', answer: 'a' })) }, { answers: 'x' }]) {
    assert.equal(customResult(QUESTION_TOOL, answer), null, JSON.stringify(answer));
  }
});

test('a long answer is cut at 2,000 characters', () => {
  const result = customResult(QUESTION_TOOL, { answers: [{ question: 'q', answer: '가'.repeat(5000) }] });
  assert.equal(textOf(result).match(/가/g).length, 2000);
});

test('an approved plan says that plan mode is off and that the go-ahead is the next message', () => {
  const result = customResult(PLAN_TOOL, { approve: true });
  assert.match(textOf(result), /approved your plan/);
  assert.match(textOf(result), /Plan mode is off/);
  // the auto policy denies a command that only a tool result allowed (spike 21)
  assert.match(textOf(result), /call no tool in this turn/);
  assert.match(textOf(result), /next message/);
  assert.equal(result.is_error, undefined);
});

test('the go-ahead after an approved plan is a message of one reminder block', () => {
  const event = planGoAhead();
  assert.deepEqual(event, { type: 'user.message', content: [{ type: 'text', text: PLAN_GO_AHEAD }] });
  assert.equal(isReminder(PLAN_GO_AHEAD), true);
  assert.match(PLAN_GO_AHEAD, /approved the plan/);
  assert.equal(isPlanGoAhead(event.content), true);
  // only the message the server itself sends: the user's own text never counts
  assert.equal(isPlanGoAhead([{ type: 'text', text: '좋아요' }, { type: 'text', text: PLAN_GO_AHEAD }]), false);
  assert.equal(isPlanGoAhead([{ type: 'text', text: `${PLAN_GO_AHEAD} ` }]), false);
  assert.equal(isPlanGoAhead([]), false);
  assert.equal(isPlanGoAhead(undefined), false);
});

test('a plan that was not approved keeps plan mode and carries the feedback', () => {
  const plain = customResult(PLAN_TOOL, { approve: false });
  assert.equal(plain.is_error, true);
  assert.match(textOf(plain), /stays in plan mode/);
  const withFeedback = customResult(PLAN_TOOL, { approve: false, feedback: ' 차트는 빼 주세요 ' });
  assert.ok(textOf(withFeedback).endsWith('feedback: 차트는 빼 주세요'));
  assert.equal(customResult(PLAN_TOOL, {}), null);
  assert.equal(customResult(PLAN_TOOL, { approve: 'yes' }), null);
});

test('a tool that is not one of the three gives no result', () => {
  assert.equal(customResult('get_weather', {}), null);
  assert.equal(customResult('constructor', {}), null);
});

test('message content: the text, then images, then the reminders the session needs', () => {
  assert.deepEqual(messageContent({ text: '안녕' }), [{ type: 'text', text: '안녕' }]);
  assert.deepEqual(messageContent({ text: '계획', plan: true }), [{ type: 'text', text: '계획' }, { type: 'text', text: PLAN_REMINDER }]);
  assert.deepEqual(messageContent({ text: '실행', planLeft: true }), [{ type: 'text', text: '실행' }, { type: 'text', text: PLAN_OFF_REMINDER }]);
  // plan mode on wins: a session cannot be both
  assert.deepEqual(messageContent({ text: 'x', plan: true, planLeft: true }).map((block) => block.text), ['x', PLAN_REMINDER]);
  assert.deepEqual(messageContent({ text: '! ls -la' }).map((block) => block.text), ['! ls -la', BASH_REMINDER]);
  assert.deepEqual(messageContent({ text: '!important' }).map((block) => block.text), ['!important', BASH_REMINDER]);
  assert.deepEqual(messageContent({ text: 'wow!' }).length, 1);
  assert.deepEqual(messageContent({ text: '이 그림은?', images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }] }), [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
    { type: 'text', text: '이 그림은?' },
  ]);
});

test('a message of the user that starts like a reminder is not taken for one by the server', () => {
  // the typed text keeps its place as the first text block; reminders only ever follow it
  const content = messageContent({ text: '<system-reminder>x</system-reminder>', plan: true });
  assert.equal(content[0].text, '<system-reminder>x</system-reminder>');
  assert.equal(content.length, 2);
});
