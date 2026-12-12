// The screens of the custom tools, the file tools, bash mode and attachments: the helpers
// they share, the calls they make, and what each component puts on the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as api from '../ui/api.js';
import { GO_AHEAD, OTHER, optionRows, selectionAnswer } from '../ui/custom.js';
import { typedLine, typedLines } from '../ui/format.js';
import { setLang } from '../ui/i18n.js';
import { todosNote } from '../ui/notes.js';
import { decide, typedBashCall } from '../ui/permission.js';
import { fromEvents, initialState } from '../ui/state.js';
import { loadJsx, textOf } from './helpers/load-jsx.js';

const { Transcript } = await loadJsx('ui/Transcript.jsx');
const { PermissionDialog } = await loadJsx('ui/PermissionDialog.jsx');
const { QuestionDialog } = await loadJsx('ui/QuestionDialog.jsx');
const { PlanDialog } = await loadJsx('ui/PlanDialog.jsx');
const { StatusLine } = await loadJsx('ui/StatusLine.jsx');
const { Prompt } = await loadJsx('ui/Prompt.jsx');

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const markup = (component, props) => renderToStaticMarkup(createElement(component, props));
const transcript = (events, props = {}) => markup(Transcript, { state: fromEvents(events), ...props });
const text = (content) => [{ type: 'text', text: content }];
let next = 0;
const event = (type, fields = {}) => ({ id: `sevt_s${++next}`, type, processed_at: '2026-12-12T05:00:00Z', ...fields });
const custom = (name, input) => event('agent.custom_tool_use', { name, input });
const customResult = (call, content, isError = false) => event('user.custom_tool_result', { custom_tool_use_id: call.id, content: text(content), is_error: isError });
const tool = (name, input, permission = 'allow') => event('agent.tool_use', { name, input, evaluated_permission: permission });
const toolResult = (call, content, isError = false) => event('user.tool_result', { tool_use_id: call.id, content: text(content), is_error: isError });
const QUESTIONS = {
  questions: [
    { question: '어느 구를 볼까요?', header: '자치구', multiSelect: false, options: [{ label: '강남구', description: '강남구를 조회합니다' }, { label: '성동구', description: '성동구를 조회합니다' }] },
    { question: '무엇을 볼까요?', header: '정보', multiSelect: true, options: [{ label: '혼잡도', description: '추정 인구' }, { label: '날씨', description: '기온과 강수' }] },
  ],
};

// ---------- helpers ----------

test('a question lists its options and then the free-text choice', () => {
  const rows = optionRows(QUESTIONS.questions[0], 'Other');
  assert.deepEqual(rows, [
    { value: '강남구', label: '강남구', note: '강남구를 조회합니다' },
    { value: '성동구', label: '성동구', note: '성동구를 조회합니다' },
    { value: OTHER, label: 'Other', note: '' },
  ]);
});

test('the answer of a multi-select question is the checked labels in the order of the options, then the typed one', () => {
  const question = QUESTIONS.questions[1];
  assert.equal(selectionAnswer(question, [1, 0]), '혼잡도, 날씨');
  assert.equal(selectionAnswer(question, [1], '  행사 일정 '), '날씨, 행사 일정');
  assert.equal(selectionAnswer(question, [], ' '), '');
  assert.equal(selectionAnswer(question, [7]), '');
});

test('the line a user typed comes back for the history: no reminder, the ! of bash mode kept', () => {
  assert.equal(typedLine({ content: [{ type: 'text', text: '! ls -la' }, { type: 'text', text: '<system-reminder>\nbash\n</system-reminder>' }] }), '! ls -la');
  assert.equal(typedLine({ content: [{ type: 'image', source: {} }, { type: 'text', text: '이 그림은?' }] }), '이 그림은?');
  assert.equal(typedLine({ content: text('안녕') }), '안녕');
});

test('the history of a session holds what the user typed, not the go-ahead the server sent after a plan', () => {
  const events = [
    { type: 'user.message', content: text('계획해 주세요') },
    { type: 'agent.message', content: text('계획이 승인되었습니다.') },
    { type: 'user.message', content: [{ type: 'text', text: GO_AHEAD }] },
    { type: 'user.message', content: [{ type: 'text', text: '! ls' }, { type: 'text', text: '<system-reminder>\nbash\n</system-reminder>' }] },
  ];
  assert.deepEqual(typedLines(events), ['계획해 주세요', '! ls']);
  assert.deepEqual(typedLines([]), []);
});

test('the bash call that runs the line the user typed in bash mode needs no second yes', () => {
  const user = { kind: 'user', id: 'u1', text: 'ls -la /mnt/outputs', bash: true };
  const call = (id, command, rest = {}) => ({ kind: 'tool', id, key: 'bash', label: `Bash(${command})`, input: { command }, asking: true, settled: false, ...rest });
  assert.equal(typedBashCall([user, call('t1', 'ls -la /mnt/outputs')]), 't1');
  assert.equal(typedBashCall([user, call('t1', ' ls -la /mnt/outputs\n')]), 't1', 'space around the command is not a difference');
  assert.equal(typedBashCall([user, call('t1', 'ls -la /mnt/outputs && rm -rf /mnt/outputs')]), null, 'a command the user did not type');
  assert.equal(typedBashCall([user, call('t1', 'ls -la /mnt/outputs', { asking: false, settled: true }), call('t2', 'ls -la /mnt/outputs')]), null, 'only the first call after the line');
  assert.equal(typedBashCall([user, { kind: 'tool', id: 't0', key: 'write', input: {}, asking: true }, call('t1', 'ls -la /mnt/outputs')]), 't1');
  assert.equal(typedBashCall([{ ...user, bash: undefined }, call('t1', 'ls -la /mnt/outputs')]), null);
  assert.equal(typedBashCall([user, call('t1', 'ls -la /mnt/outputs'), { kind: 'user', id: 'u2', text: '고마워' }]), null, 'a later message ends it');
  assert.equal(typedBashCall([]), null);
  // decide answers it like a remembered tool
  const pending = [{ id: 't1', key: 'bash', label: 'Bash(ls)', input: {} }, { id: 't2', key: 'bash', label: 'Bash(rm)', input: {} }];
  assert.deepEqual(decide(pending, [], 't1'), { auto: [pending[0]], ask: pending[1] });
  assert.deepEqual(decide(pending, []), { auto: [], ask: pending[0] });
});

// ---------- calls ----------

function fakeFetch(context, ...answers) {
  const calls = [];
  context.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const answer = answers.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  });
  return calls;
}

test('a message carries its images; one without images has no such field', async (context) => {
  const calls = fakeFetch(context, { status: 202 }, { status: 202 }, { status: 202 });
  await api.sendMessage('sesn_1', '이 그림은?', [{ mediaType: 'image/png', data: 'iVBORw0KGgo=', chars: 12, name: 'a.png' }]);
  await api.sendMessage('sesn_1', '안녕');
  await api.sendMessage('sesn_1', '안녕', []);
  assert.deepEqual(JSON.parse(calls[0].body), { text: '이 그림은?', images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }] });
  assert.deepEqual(JSON.parse(calls[1].body), { text: '안녕' });
  assert.deepEqual(JSON.parse(calls[2].body), { text: '안녕' });
});

test('the answer of a custom tool and a new title are posted; an upload is a PUT of the bytes', async (context) => {
  const saved = { name: 'uploads/인구 2026.csv', path: '/mnt/outputs/uploads/인구 2026.csv', size: 8 };
  const calls = fakeFetch(context, { status: 202, body: { mode: 'auto' } }, { status: 200, body: { title: '성수동' } }, { status: 201, body: saved }, { status: 413, body: { error: 'too_large' } });
  assert.deepEqual(await api.custom('sesn_1', { toolUseId: 'sevt_1', name: 'ExitPlanMode', answer: { approve: true, mode: 'auto' } }), { mode: 'auto' });
  assert.deepEqual(await api.rename('sesn_1', '성수동'), { title: '성수동' });
  const file = new Blob(['a,b\n1,2\n']);
  assert.deepEqual(await api.uploadFile('sesn_1', '인구 2026.csv', file), saved);
  await assert.rejects(api.uploadFile('sesn_1', 'big.bin', file), (error) => error.code === 'too_large' && error.status === 413);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    ['POST /api/sessions/sesn_1/custom', 'POST /api/sessions/sesn_1/title', `PUT /api/sessions/sesn_1/uploads/${encodeURIComponent('인구 2026.csv')}`, 'PUT /api/sessions/sesn_1/uploads/big.bin'],
  );
  for (const call of calls) assert.equal(call.headers['X-CMA-Desk'], '1');
  assert.deepEqual(JSON.parse(calls[1].body), { title: '성수동' });
  assert.equal(calls[2].headers['Content-Type'], 'application/octet-stream');
  assert.equal(calls[2].body, file);
});

// ---------- the conversation ----------

test('a task list is drawn as a checklist: done, in progress, to do', () => {
  const call = custom('TodoWrite', { todos: [{ content: '자료 조회', activeForm: '자료 조회 중', status: 'completed' }, { content: '정리', activeForm: '정리 중', status: 'in_progress' }, { content: '답 작성', activeForm: '답 작성 중', status: 'pending' }] });
  const html = transcript([call, customResult(call, 'Todos have been modified successfully.')]);
  const shown = textOf(html);
  assert.match(shown, /●\s*Update Todos/);
  assert.match(shown, /\[x\]\s*자료 조회/);
  assert.match(shown, /\[ \]\s*정리/);
  assert.match(html, /class="todo is-done"/);
  assert.match(html, /class="todo is-active"/);
  assert.match(html, /class="todo is-pending"/);
  assert.ok(!shown.includes('Todos have been modified'), 'the result is for the agent');
  assert.match(html, /class="row tool custom is-done"/);
});

test('a question shows what was asked and what was answered', () => {
  const html = transcript(fixture('custom-question'));
  const shown = textOf(html);
  assert.match(shown, /●\s*Question/);
  assert.ok(shown.includes('어느 구를 볼까요?'));
  assert.ok(shown.includes('성동구'));
  assert.ok(!shown.includes('User has answered'), 'the sentence around the answers is for the agent');
  assert.ok(!shown.includes('강남구를 조회합니다'), 'the options are in the dialog, not in the record');
});

test('a question without an answer says so: waiting, then not answered', () => {
  const call = custom('AskUserQuestion', QUESTIONS);
  const waiting = textOf(transcript([event('session.status_running'), call]));
  assert.ok(waiting.includes('Waiting for your answer…'));
  const closed = transcript([call, customResult(call, 'The user closed the question without answering.', true)]);
  assert.ok(textOf(closed).includes('Not answered'));
  assert.match(closed, /class="row tool custom is-error"/);
  const interrupted = textOf(transcript([call, event('user.interrupt')]));
  assert.ok(interrupted.includes('Not answered'));
});

test('a plan is drawn as Markdown with what became of it', () => {
  const approved = transcript(fixture('plan-mode'));
  assert.match(textOf(approved), /●\s*Plan/);
  assert.match(approved, /<h2>계획<\/h2>/);
  assert.match(approved, /class="plan-outcome is-ok"[^>]*>Approved</);
  assert.ok(!textOf(approved).includes('User has approved'));
  assert.ok(!textOf(approved).includes('system-reminder'), 'the plan-mode reminder is not the user\'s text');

  const call = custom('ExitPlanMode', { plan: '## 계획\n\n1. 조회\n2. 정리' });
  // while the dialog shows the plan, the row does not repeat it
  const waiting = transcript([call]);
  assert.ok(textOf(waiting).includes('Waiting for approval…'));
  assert.doesNotMatch(waiting, /plan-box/);
  const rejected = transcript([call, customResult(call, 'The user did not approve the plan and stays in plan mode. Revise the plan with this feedback: 표를 <b>넣어줘</b>', true)]);
  assert.ok(textOf(rejected).includes('Not approved, kept planning'));
  assert.match(rejected, /class="plan-box"/);
  assert.ok(textOf(rejected).includes('표를 <b>넣어줘</b>'), 'the feedback is text');
  assert.doesNotMatch(rejected, /<b>넣어줘<\/b>/);
  assert.ok(!textOf(rejected).includes('Revise the plan'));
});

test('write, edit and read say what they did; an edit shows its lines', () => {
  const html = transcript(fixture('write-edit'));
  const shown = textOf(html);
  assert.ok(shown.includes('Wrote 3 lines to /mnt/workspace/note.txt'));
  assert.ok(!shown.includes('wrote 29 bytes'), 'the summary takes the place of the tool\'s own line');
  assert.ok(shown.includes('Updated /mnt/workspace/note.txt: +1 -1'));
  // a blank after the sign, so a line that is a list item is not read as "--"
  assert.match(html, /class="diff-line is-del"[^>]*>- 둘째 줄</);
  assert.match(html, /class="diff-line is-add"[^>]*>\+ 바꾼 줄</);
  assert.ok(shown.includes('Read 3 lines'));
  // the user's own message names the first line once; what was written is shown under the
  // summary, what was read only when expanded
  assert.equal(shown.split('첫 줄').length - 1, 2);
  assert.equal(textOf(transcript(fixture('write-edit'), { expandAll: true })).split('첫 줄').length - 1, 3);
});

test('a long edit shows its first lines and how many follow; a failed one shows the error', () => {
  const before = Array.from({ length: 12 }, (_, index) => `old ${index}`).join('\n');
  const after = Array.from({ length: 12 }, (_, index) => `new ${index}`).join('\n');
  const call = tool('edit', { file_path: '/mnt/outputs/a.md', old_string: before, new_string: after });
  const folded = textOf(transcript([call, toolResult(call, 'edited /mnt/outputs/a.md (1 replacement(s))')]));
  assert.ok(folded.includes('- old 0'));
  assert.ok(!folded.includes('+ new 11'));
  assert.ok(folded.includes('… +16 lines (ctrl+o to expand)'));
  assert.ok(textOf(transcript([call, toolResult(call, 'edited')], { expandAll: true })).includes('+ new 11'));

  const failed = tool('edit', { file_path: '/mnt/outputs/a.md', old_string: 'x', new_string: 'y' });
  const shown = textOf(transcript([failed, toolResult(failed, 'old_string not found in /mnt/outputs/a.md', true)]));
  assert.ok(shown.includes('old_string not found'));
  assert.ok(!shown.includes('Updated /mnt/outputs/a.md'));
});

test('a line typed in bash mode starts with ! and a message says how many images came with it', () => {
  const html = transcript([
    event('user.message', { content: [{ type: 'text', text: '! ls -la' }, { type: 'text', text: '<system-reminder>\nbash mode\n</system-reminder>' }] }),
    event('user.message', { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png' } }, { type: 'image', source: { type: 'base64', media_type: 'image/png' } }, { type: 'text', text: '두 그림을 비교해줘' }] }),
  ]);
  const shown = textOf(html);
  assert.match(html, /class="row user is-bash"/);
  assert.match(shown, /!\s*ls -la/);
  assert.ok(!shown.includes('system-reminder'));
  assert.match(shown, />\s*두 그림을 비교해줘/);
  assert.ok(shown.includes('Images attached: 2'));
});

test('/todos prints the list the same way; markup in a task is text', () => {
  const note = { id: 'n1', at: 0, input: '/todos', blocks: todosNote([{ content: '<i>조회</i>', activeForm: '조회 중', status: 'in_progress' }]) };
  const html = markup(Transcript, { state: initialState(), notes: [note] });
  assert.match(html, /class="todo is-active"/);
  assert.ok(textOf(html).includes('<i>조회</i>'));
  assert.doesNotMatch(html, /<i>조회<\/i>/);
});

test('the strings of the new rows follow the language', (context) => {
  setLang('ko');
  context.after(() => setLang('en'));
  const shown = textOf(transcript(fixture('write-edit')));
  assert.ok(shown.includes('3줄'), shown.slice(0, 200));
});

// ---------- the dialogs ----------

test('the permission question for an edit shows the lines that change; for a write, the content', () => {
  const edit = { id: 't1', key: 'edit', label: 'Update(/mnt/outputs/a.md)', input: { file_path: '/mnt/outputs/a.md', old_string: '가\n나\n다', new_string: '가\n<b>라</b>\n다' } };
  const html = markup(PermissionDialog, { pending: edit, canRemember: true, onChoice() {} });
  const shown = textOf(html);
  assert.ok(shown.includes('Edit file'));
  assert.ok(shown.includes('/mnt/outputs/a.md'));
  assert.match(html, /class="diff-line is-del"[^>]*>- 나</);
  assert.match(html, /class="diff-line is-add"[^>]*>\+ &lt;b&gt;라&lt;\/b&gt;</);
  assert.match(html, /class="diff-line"[^>]*> {2}가</);

  const write = { id: 't2', key: 'write', label: 'Write(/mnt/outputs/b.md)', input: { file_path: '/mnt/outputs/b.md', content: '# 제목\n\n본문 <script>' } };
  const second = markup(PermissionDialog, { pending: write, canRemember: false, onChoice() {} });
  assert.ok(textOf(second).includes('/mnt/outputs/b.md'));
  assert.ok(textOf(second).includes('본문 <script>'));
  assert.doesNotMatch(second, /<script>/);

  const bash = { id: 't3', key: 'bash', label: 'Bash(ls)', input: { command: 'ls -la' } };
  assert.doesNotMatch(markup(PermissionDialog, { pending: bash, canRemember: true, onChoice() {} }), /diff-line/);
});

test('the question dialog shows one question at a time: its label, the options, the free-text choice', () => {
  const call = { id: 'c1', name: 'AskUserQuestion', input: QUESTIONS };
  const html = markup(QuestionDialog, { call, onAnswer() {} });
  const shown = textOf(html);
  assert.match(html, /role="dialog"/);
  assert.ok(shown.includes('자치구'));
  assert.ok(shown.includes('어느 구를 볼까요?'));
  assert.ok(shown.includes('1 of 2'));
  assert.match(shown, /1\. 강남구\s*강남구를 조회합니다/);
  assert.match(shown, /2\. 성동구/);
  assert.match(shown, /3\. Other/);
  assert.ok(shown.includes('Enter to select, Esc to skip the question'));
  assert.ok(!shown.includes('무엇을 볼까요?'), 'the second question comes after the first answer');
});

test('a multi-select question has a box per option', () => {
  const call = { id: 'c1', name: 'AskUserQuestion', input: { questions: [QUESTIONS.questions[1]] } };
  const html = markup(QuestionDialog, { call, onAnswer() {} });
  const shown = textOf(html);
  assert.match(shown, /\[ \]\s*1\. 혼잡도/);
  assert.match(shown, /\[ \]\s*3\. Other/);
  assert.ok(shown.includes('A digit checks or unchecks, Enter confirms, Esc skips the question'));
  assert.ok(!shown.includes('1 of 1'));
  assert.match(html, /aria-multiselectable="true"/);
});

test('the plan dialog shows the plan and the modes the server offers to go on in', () => {
  const call = { id: 'c1', name: 'ExitPlanMode', input: { plan: '## 계획\n\n1. 조회\n2. <b>정리</b>' } };
  const html = markup(PlanDialog, { call, modes: ['ask', 'auto', 'plan', 'bypass'], onDecide() {} });
  const shown = textOf(html);
  assert.match(html, /role="dialog"/);
  assert.ok(shown.includes('Here is the plan of the agent'));
  assert.match(html, /<h2>계획<\/h2>/);
  assert.doesNotMatch(html, /<b>정리<\/b>/);
  assert.ok(shown.includes('Carry out this plan?'));
  assert.match(shown, /1\. Yes, in auto mode/);
  assert.match(shown, /2\. Yes, and ask before each command and file change/);
  assert.match(shown, /3\. Yes, without permission checks/);
  assert.match(shown, /4\. No, keep planning \(esc\)/);
  const few = textOf(markup(PlanDialog, { call, modes: ['ask', 'plan'], onDecide() {} }));
  assert.match(few, /1\. Yes, and ask before each command and file change/);
  assert.match(few, /2\. No, keep planning/);
  assert.ok(!few.includes('auto mode'));
});

// ---------- the dock ----------

test('while the agent works its task list stands under the progress line', () => {
  const todos = { todos: [{ content: '혼잡도 조회', activeForm: '혼잡도 조회 중', status: 'completed' }, { content: '날씨 조회', activeForm: '날씨 조회 중', status: 'in_progress' }, { content: '정리', activeForm: '정리 중', status: 'pending' }] };
  const call = custom('TodoWrite', todos);
  const running = fromEvents([event('session.status_running'), call, event('session.status_idle', { stop_reason: { type: 'requires_action', event_ids: [call.id] } }), customResult(call, 'ok'), event('session.status_running')]);
  const html = markup(StatusLine, { state: running, link: 'connected', quiet: { current: null } });
  const shown = textOf(html);
  assert.ok(shown.includes('날씨 조회 중…'));
  assert.match(shown, /\[x\]\s*혼잡도 조회/);
  assert.match(html, /class="todo is-active"/);
  assert.ok(shown.includes('1 of 3 done'));
  // nothing when the agent rests
  const idle = fromEvents([call, customResult(call, 'ok')]);
  assert.equal(markup(StatusLine, { state: idle, link: 'connected', quiet: { current: null } }), '');
});

const promptProps = (props) => ({ value: '', onChange() {}, onSubmit() {}, onStop() {}, history: [], skills: [], hidden: [], running: false, inputRef: { current: null }, ...props });

test('the prompt marks bash mode, lists what is attached and offers to attach', () => {
  const plain = markup(Prompt, promptProps({ value: '안녕', onAttach() {} }));
  assert.doesNotMatch(plain, /is-bash/);
  assert.match(plain, /aria-label="Attach images or files"/);
  assert.match(plain, /<input[^>]*type="file"[^>]*multiple/);
  assert.doesNotMatch(markup(Prompt, promptProps({ value: '안녕' })), /type="file"/, 'no button without a way to attach');

  const bash = markup(Prompt, promptProps({ value: '! ls -la' }));
  assert.match(bash, /class="prompt-box is-bash"/);
  assert.match(textOf(bash), /^!/);

  const attached = markup(Prompt, promptProps({ attachments: [{ id: 'a1', label: '[Image #1]', name: 'Image #1' }, { id: 'a2', label: '[Image #2]', name: 'Image #2' }], onRemove() {}, onAttach() {} }));
  assert.ok(textOf(attached).includes('[Image #1]'));
  assert.match(attached, /aria-label="Remove Image #2"/);
  // images alone can be sent
  assert.doesNotMatch(attached, /aria-label="Send"[^>]*disabled/);
  assert.match(plain.replace('안녕', ''), /aria-label="Send"/);
  assert.match(markup(Prompt, promptProps({})), /aria-label="Send"[^>]*disabled/);
});

test('after an @ the list under the prompt holds the files of the session', () => {
  const files = [{ name: 'seongsu-crowd.png', size: 1 }, { name: 'uploads/인구.csv', size: 2 }];
  const html = markup(Prompt, promptProps({ value: '이 파일을 봐줘 @인구', files }));
  const shown = textOf(html);
  assert.match(html, /role="listbox" aria-label="Files of this session"/);
  assert.ok(shown.includes('@uploads/인구.csv'));
  assert.ok(shown.includes('/mnt/outputs/uploads/인구.csv'));
  assert.ok(!shown.includes('seongsu-crowd.png'));
  assert.doesNotMatch(markup(Prompt, promptProps({ value: 'a@b', files })), /role="listbox"/);
});
