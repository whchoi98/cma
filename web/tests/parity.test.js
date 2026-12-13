// Screen logic of the newer features: file tool summaries and diffs, the task in the
// progress line, the file menu of the prompt, the new commands' notes, export and attachments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IMAGE_TYPES, TRIES, base64Chars, encodeImage, formatBytes, imageLabels, scaled, splitFiles, uploadName } from '../ui/attach.js';
import { COMMANDS, parseSlash } from '../ui/commands.js';
import { exportMarkdown, exportName, lastAnswer } from '../ui/export.js';
import { editDiff, fileSummary, formatToolLabel, lineCount } from '../ui/format.js';
import { STRINGS, setLang } from '../ui/i18n.js';
import { fileMenu, mentionPrefix, menuFor, promptKey } from '../ui/keys.js';
import { configNote, contextNote, helpNote, permissionsNote, todosNote } from '../ui/notes.js';
import { progressLine } from '../ui/progress.js';
import { shouldNotify } from '../ui/pwa.js';
import { fromEvents } from '../ui/state.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const textOf = (blocks) => blocks.flatMap((block) => (block.type === 'table' ? block.rows.flat() : block.type === 'todos' ? block.todos.map((todo) => todo.content) : [block.text])).join('\n');

// ---------------------------------------------------------------- file tools

test('an edit is printed as Update(path)', () => {
  assert.equal(formatToolLabel({ type: 'agent.tool_use', name: 'edit', input: { file_path: '/mnt/workspace/a.py', old_string: 'a', new_string: 'b' } }), 'Update(/mnt/workspace/a.py)');
});

test('editDiff shows the lines that changed with one line of context on each side', () => {
  assert.deepEqual(editDiff('첫 줄\n둘째 줄\n셋째 줄', '첫 줄\n바꾼 줄\n셋째 줄'), {
    lines: [{ sign: ' ', text: '첫 줄' }, { sign: '-', text: '둘째 줄' }, { sign: '+', text: '바꾼 줄' }, { sign: ' ', text: '셋째 줄' }],
    added: 1, removed: 1,
  });
  assert.deepEqual(editDiff('둘째 줄', '바꾼 줄'), { lines: [{ sign: '-', text: '둘째 줄' }, { sign: '+', text: '바꾼 줄' }], added: 1, removed: 1 });
  // lines added at the end, lines removed, and nothing where a string should be
  assert.deepEqual(editDiff('a\nb', 'a\nb\nc\nd'), { lines: [{ sign: ' ', text: 'b' }, { sign: '+', text: 'c' }, { sign: '+', text: 'd' }], added: 2, removed: 0 });
  assert.deepEqual(editDiff('a\nb\nc', 'a\nc'), { lines: [{ sign: ' ', text: 'a' }, { sign: '-', text: 'b' }, { sign: ' ', text: 'c' }], added: 0, removed: 1 });
  assert.deepEqual(editDiff(undefined, 'x'), { lines: [{ sign: '+', text: 'x' }], added: 1, removed: 0 });
  assert.deepEqual(editDiff('same', 'same'), { lines: [], added: 0, removed: 0 });
  // a very long line is cut
  assert.ok(editDiff('', 'x'.repeat(5000)).lines[0].text.length <= 501);
});

test('lineCount counts lines without a trailing line break', () => {
  assert.deepEqual(['', 'a', 'a\n', 'a\nb', 'a\nb\n', '\n'].map(lineCount), [0, 1, 1, 2, 2, 1]);
  assert.equal(lineCount(undefined), 0);
});

test('fileSummary says what a write, an edit and a read did', () => {
  const rows = fromEvents(fixture('write-edit')).rows.filter((row) => row.kind === 'tool');
  assert.deepEqual(rows.map(fileSummary), [
    { key: 'tool.wrote', vars: { n: 3, path: '/mnt/workspace/note.txt' } },
    { key: 'tool.updated', vars: { path: '/mnt/workspace/note.txt', added: 1, removed: 1 } },
    { key: 'tool.readLines', vars: { n: 3 } },
  ]);
  for (const key of ['tool.wrote', 'tool.updated', 'tool.readLines']) for (const lang of ['en', 'ko']) assert.ok(Object.hasOwn(STRINGS[lang], key), key);
  // no summary for another tool, a call without a result, or a failed one
  const bash = { kind: 'tool', key: 'bash', input: { command: 'ls' }, result: { text: 'x', isError: false } };
  assert.equal(fileSummary(bash), null);
  assert.equal(fileSummary({ ...rows[0], result: null }), null);
  assert.equal(fileSummary({ ...rows[0], result: { text: 'no such directory', isError: true } }), null);
});

// ---------------------------------------------------------------- progress line

test('the task in progress is what the progress line says the agent is doing', (context) => {
  context.after(() => setLang('en'));
  setLang('en');
  const events = fixture('custom-todo');
  // the turn runs again after the todo result
  const running = events.slice(0, events.findIndex((event) => event.type === 'agent.message'));
  const line = progressLine({ state: fromEvents(running), link: 'connected', now: Date.parse('2026-12-12T05:57:30Z'), lastFrameAt: null });
  assert.equal(line.text, '자료 조회 중…');
  assert.match(line.detail, /esc to interrupt$/);
  assert.equal(progressLine({ state: fromEvents(events), link: 'connected', now: 0, lastFrameAt: null }), null, 'nothing once the turn is over');
});

// ---------------------------------------------------------------- prompt

const FILES = [
  { name: 'report.md', size: 10 },
  { name: 'charts/seongsu.png', size: 20 },
  { name: 'uploads/인구 2026.csv', size: 30 },
];
const box = (over = {}) => ({ value: '', prefix: null, mention: null, menu: [], index: 0, at: -1, history: [], draft: '', before: '', after: '', ...over });

test('mentionPrefix is the word after an @ that starts the input or follows a space', () => {
  assert.equal(mentionPrefix('@'), '');
  assert.equal(mentionPrefix('@rep'), 'rep');
  assert.equal(mentionPrefix('이 파일 요약 @up'), 'up');
  assert.equal(mentionPrefix('줄\n@'), '');
  assert.equal(mentionPrefix('@a @'), '');
  for (const text of ['', 'mail@example.com', '@rep ', 'a@']) assert.equal(mentionPrefix(text), null, text);
  assert.equal(mentionPrefix(undefined), null);
});

test('the file menu lists the files of the session that match, by the path the agent reads', () => {
  assert.deepEqual(fileMenu('', FILES).map((item) => item.path), ['/mnt/outputs/report.md', '/mnt/outputs/charts/seongsu.png', '/mnt/outputs/uploads/인구 2026.csv']);
  assert.deepEqual(fileMenu('SEONG', FILES).map((item) => item.name), ['charts/seongsu.png']);
  assert.deepEqual(fileMenu('인구', FILES).map((item) => item.name), ['uploads/인구 2026.csv']);
  assert.deepEqual(fileMenu('zzz', FILES), []);
  assert.deepEqual(fileMenu('', null), []);
  assert.equal(fileMenu('', Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.txt` }))).length, 8);
});

test('menuFor offers files after @ and commands after /, never both', () => {
  assert.deepEqual(menuFor('요약 @rep', [], -1, [], FILES).map((item) => item.name), ['report.md']);
  assert.deepEqual(menuFor('/he', [], -1, [], FILES).map((item) => item.name), ['help']);
  assert.deepEqual(menuFor('요약 @rep', [], 0, [], FILES), [], 'no list over recalled input');
  assert.deepEqual(menuFor('요약 @rep', [], -1, []), [], 'no files known');
});

test('Enter and Tab put the path of the highlighted file in place of the @word', () => {
  const menu = fileMenu('rep', FILES);
  const open = box({ value: '요약 @rep', mention: 'rep', menu });
  const filled = { type: 'fill', text: '요약 /mnt/outputs/report.md ' };
  assert.deepEqual(promptKey({ key: 'Enter' }, open), filled);
  assert.deepEqual(promptKey({ key: 'Tab' }, open), filled);
  assert.deepEqual(promptKey({ key: 'ArrowDown' }, box({ value: '@', mention: '', menu: fileMenu('', FILES), index: 2 })), { type: 'menu', index: 0 });
  // Shift+Enter still breaks the line
  assert.equal(promptKey({ key: 'Enter', shiftKey: true }, open), null);
});

// ---------------------------------------------------------------- commands and notes

test('the command list has the ten new commands, each with a description in both languages', () => {
  assert.deepEqual(
    COMMANDS.map((command) => command.name),
    ['model', 'clear', 'resume', 'rename', 'plan', 'todos', 'permissions', 'memory', 'mcp', 'skills', 'usage', 'cost', 'context', 'status', 'config', 'theme', 'export', 'copy', 'help', 'notifications', 'install', 'logout'],
  );
  for (const command of COMMANDS) for (const lang of ['en', 'ko']) assert.ok(Object.hasOwn(STRINGS[lang], command.descriptionKey), command.descriptionKey);
  assert.deepEqual(parseSlash('/rename 성수동 주말 계획', []), { type: 'command', name: 'rename', args: '성수동 주말 계획' });
  assert.deepEqual(parseSlash('/theme dark', []), { type: 'command', name: 'theme', args: 'dark' });
});

test('/help names the new keys of the prompt', () => {
  const text = textOf(helpNote());
  for (const key of ['!', '@', 'Ctrl+V']) assert.ok(text.split('\n').includes(key), key);
});

test('/context shows the input of the last model request and where it came from', (context) => {
  context.after(() => setLang('en'));
  setLang('en');
  const note = contextNote({ input: 2, cacheRead: 8786, cacheWrite: 241, output: 8 });
  assert.deepEqual(note[0].rows, [
    ['Context of the last model request', '9,029 tokens'],
    ['Read from the cache', '8,786'],
    ['Written to the cache', '241'],
    ['Not cached', '2'],
    ['Output of that request', '8'],
  ]);
  assert.equal(note.length, 2, 'one line says what the number is');
  assert.deepEqual(contextNote(null).map((block) => block.type), ['text']);
});

test('/todos prints the task list, or says there is none', (context) => {
  context.after(() => setLang('en'));
  setLang('en');
  const todos = fromEvents(fixture('custom-todo')).todos;
  assert.deepEqual(todosNote(todos), [{ type: 'todos', todos }]);
  assert.equal(textOf(todosNote([])), 'No tasks yet');
});

test('/permissions shows the mode, the tools not asked about again and what each mode does', (context) => {
  context.after(() => setLang('en'));
  setLang('en');
  const text = textOf(permissionsNote({ mode: 'plan', allowTools: ['bash', 'mcp:web'], modes: ['ask', 'auto', 'plan', 'bypass'] }));
  assert.match(text, /Permission mode\nplan mode/);
  assert.match(text, /Not asked again in this session\nBash, Web search/);
  for (const mode of ['ask permissions', 'auto mode', 'plan mode', 'bypass permissions']) assert.ok(text.includes(mode), mode);
  assert.match(text, /plan mode\n.*no commands and no file changes/i);
  assert.match(textOf(permissionsNote({ mode: 'ask', allowTools: [], modes: ['ask'] })), /Not asked again in this session\n-/);
  for (const mode of ['ask', 'auto', 'plan', 'bypass']) for (const lang of ['en', 'ko']) assert.ok(Object.hasOwn(STRINGS[lang], `mode.about.${mode}`), mode);
});

test('/config shows the settings of this browser and what a message may carry', (context) => {
  context.after(() => setLang('en'));
  setLang('en');
  const text = textOf(configNote({ settings: { lang: 'ko', theme: 'dark', notifications: true }, attach: { images: 4, imageChars: 1_500_000, uploadBytes: 10 * 1024 * 1024 } }));
  assert.match(text, /Language\n한국어/);
  assert.match(text, /Theme\nDark/);
  assert.match(text, /Notifications\nOn/);
  assert.match(text, /Images per message\n4/);
  assert.match(text, /Largest upload\n10 MB/);
  assert.match(textOf(configNote({ settings: { lang: 'en', theme: 'system', notifications: false }, attach: { images: 4, imageChars: 1, uploadBytes: 0 } })), /Largest upload\nNot available/);
});

// ---------------------------------------------------------------- export and copy

test('the export is the conversation as Markdown', () => {
  const rows = [
    ...fromEvents(fixture('custom-todo')).rows,
    ...fromEvents(fixture('custom-question')).rows,
    ...fromEvents(fixture('plan-mode')).rows,
    ...fromEvents(fixture('write-edit')).rows,
    { kind: 'notice', id: 'n1', level: 'info', textKey: 'notice.interrupted' },
    { kind: 'user', id: 'u9', text: 'ls -la', bash: true, images: 2 },
  ];
  const text = exportMarkdown({ title: '성수동 주말 계획', model: 'Sonnet 5.5', exportedAt: '2026-12-12T06:00:00.000Z', rows });
  assert.ok(text.startsWith('# 성수동 주말 계획\n\n- Model: Sonnet 5.5\n- Exported: 2026-12-12T06:00:00.000Z\n'));
  assert.match(text, /\n## User\n\nTodoWrite 도구로/);
  assert.match(text, /\n## Agent\n\n등록했습니다\n/);
  assert.match(text, /\n### Todos\n\n- \[ \] 자료 조회 \(in progress\)\n- \[ \] 정리\n- \[ \] 답 작성\n/);
  assert.match(text, /\n### Question\n\n- 어느 구를 볼까요\? → 성동구\n/);
  assert.match(text, /\n### Plan \(approved\)\n\n## 계획\n/);
  assert.match(text, /\n### Tool: Bash\(echo plan-check\)\n\n```text\nplan-check\n```\n/);
  assert.match(text, /\n### Tool: Update\(\/mnt\/workspace\/note\.txt\)\n\n```diff\n-둘째 줄\n\+바꾼 줄\n```\n/);
  assert.match(text, /\n## User\n\n```bash\nls -la\n```\n\n\(2 images\)\n/);
  assert.doesNotMatch(text, /system-reminder/);
  assert.ok(text.endsWith('\n'));
  // a result with a code fence of its own cannot close the block around it
  const fenced = exportMarkdown({ title: 't', model: 'm', exportedAt: 'x', rows: [{ kind: 'tool', key: 'bash', label: 'Bash(cat a.md)', input: {}, result: { text: '```js\n1\n```', isError: false }, settled: true }] });
  assert.match(fenced, /\n````text\n```js\n1\n```\n````\n/);
});

test('exportName is a file name made of the title and the time', () => {
  assert.equal(exportName('성수동 주말 계획', new Date('2026-12-12T06:07:08Z')), 'cma-desk-성수동-주말-계획-20261212-0607.md');
  assert.equal(exportName('a/b\\c:d*e?"f<g>h|i\n j', new Date('2026-01-02T03:04:05Z')), 'cma-desk-a-b-c-d-e-f-g-h-i-j-20260102-0304.md');
  assert.equal(exportName('', new Date('2026-01-02T03:04:05Z')), 'cma-desk-session-20260102-0304.md');
  assert.ok(exportName('가'.repeat(200), new Date('2026-01-02T03:04:05Z')).length <= 80);
});

test('lastAnswer is the text of the last agent row', () => {
  assert.equal(lastAnswer(fromEvents(fixture('plan-mode')).rows), '실행 결과: `plan-check`');
  assert.equal(lastAnswer([{ kind: 'user', id: 'u', text: 'x' }, { kind: 'agent', id: 'a', text: '', streaming: true }]), null);
  assert.equal(lastAnswer([]), null);
});

// ---------------------------------------------------------------- attachments

test('files are split into images for the message and files to upload', () => {
  const file = (name, type) => ({ name, type, size: 1 });
  const { images, others } = splitFiles([file('a.png', 'image/png'), file('b.csv', 'text/csv'), file('c.webp', 'image/webp'), file('d.svg', 'image/svg+xml'), file('e.heic', 'image/heic')]);
  assert.deepEqual(images.map((item) => item.name), ['a.png', 'c.webp']);
  assert.deepEqual(others.map((item) => item.name), ['b.csv', 'd.svg', 'e.heic']);
  assert.deepEqual(IMAGE_TYPES, ['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  assert.deepEqual(splitFiles(null), { images: [], others: [] });
});

test('uploadName makes a name the server accepts', () => {
  assert.equal(uploadName('인구 2026.csv'.normalize('NFD')), '인구 2026.csv');
  assert.equal(uploadName('a/b\\c.csv'), 'a_b_c.csv');
  assert.equal(uploadName('..env'), 'env');
  assert.equal(uploadName(' .hidden \n'), 'hidden');
  assert.equal(uploadName(''), 'file');
  assert.equal(uploadName('...'), 'file');
  const long = uploadName(`${'가'.repeat(300)}.csv`);
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('.csv'));
});

test('sizes and labels', () => {
  assert.deepEqual([0, 900, 1024, 150_000, 10 * 1024 * 1024].map(formatBytes), ['0 B', '900 B', '1 KB', '146 KB', '10 MB']);
  assert.equal(formatBytes(1_500_000), '1.4 MB');
  assert.equal(imageLabels(0), '');
  assert.equal(imageLabels(2), '[Image #1] [Image #2]');
  assert.deepEqual([0, 1, 3, 4].map(base64Chars), [0, 4, 4, 8]);
  assert.deepEqual(scaled(4000, 2000, 1568), { width: 1568, height: 784 });
  assert.deepEqual(scaled(800, 600, 1568), { width: 800, height: 600 });
  assert.deepEqual(scaled(10000, 3, 512), { width: 512, height: 1 });
});

const blob = (size, type = 'image/jpeg') => ({ size, type, arrayBuffer: async () => new Uint8Array(size).fill(65).buffer });

test('a small image is sent as it is', async () => {
  const calls = [];
  const out = await encodeImage(blob(3000, 'image/png'), 100_000, { decode: async () => calls.push('decode'), render: async () => calls.push('render') });
  assert.deepEqual(calls, []);
  assert.equal(out.mediaType, 'image/png');
  assert.equal(out.chars, 4000);
  assert.equal(out.data.length, 4000);
  assert.equal(out.data.slice(0, 8), 'QUFBQUFB');
});

test('a large image is drawn smaller until it fits the room that is left', async () => {
  const rendered = [];
  const env = {
    decode: async () => ({ width: 4000, height: 3000 }),
    render: async (bitmap, width, height, quality) => {
      rendered.push([width, height, quality]);
      return blob(width * 100); // 156,800 bytes at the first size, 76,800 at the fourth
    },
  };
  const out = await encodeImage(blob(5_000_000, 'image/png'), 120_000, env);
  assert.deepEqual(rendered, [[1568, 1176, 0.85], [1280, 960, 0.8], [1024, 768, 0.75], [768, 576, 0.7]]);
  assert.equal(out.mediaType, 'image/jpeg');
  assert.equal(out.chars, base64Chars(76_800));
  assert.equal(TRIES.length, 5);
  await assert.rejects(encodeImage(blob(5_000_000, 'image/png'), 1000, env), /too_large/);
  await assert.rejects(encodeImage(blob(5_000_000, 'image/png'), 120_000, { ...env, decode: async () => { throw new Error('not an image'); } }), /unreadable/);
});

// ---------------------------------------------------------------- notices

test('a question or a plan is a notice that an answer is needed; a todo list is none', () => {
  const on = { hidden: true, enabled: true, permission: 'granted' };
  assert.equal(shouldNotify({ ...on, frame: { type: 'agent.custom_tool_use', name: 'AskUserQuestion' } }), 'input');
  assert.equal(shouldNotify({ ...on, frame: { type: 'agent.custom_tool_use', name: 'ExitPlanMode' } }), 'input');
  assert.equal(shouldNotify({ ...on, frame: { type: 'agent.custom_tool_use', name: 'TodoWrite' } }), null);
  assert.equal(shouldNotify({ ...on, hidden: false, frame: { type: 'agent.custom_tool_use', name: 'AskUserQuestion' } }), null);
  for (const lang of ['en', 'ko']) assert.ok(Object.hasOwn(STRINGS[lang], 'notify.input'));
});
