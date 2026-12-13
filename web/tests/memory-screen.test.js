// What the memory feature puts on the page: the rows of the memory tools in the
// conversation and the /memory dialog in each of its states.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLang } from '../ui/i18n.js';
import { initialMemory, reduceMemory } from '../ui/memory.js';
import { fromEvents } from '../ui/state.js';
import { loadJsx, textOf } from './helpers/load-jsx.js';

const { Transcript } = await loadJsx('ui/Transcript.jsx');
const { MemoryPanel } = await loadJsx('ui/MemoryDialog.jsx');

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const transcript = (events, props = {}) => renderToStaticMarkup(createElement(Transcript, { state: fromEvents(events), ...props }));
const panel = (state) => renderToStaticMarkup(createElement(MemoryPanel, { state, on: {} }));
const run = (...actions) => actions.reduce(reduceMemory, initialMemory);
const MEMORIES = [
  { id: 'mem_1', path: '/notes/old.md', size: 43, sha: 'a'.repeat(64), updatedAt: '2026-12-12T15:37:28Z' },
  { id: 'mem_2', path: '/user/preferences.md', size: 115, sha: 'b'.repeat(64), updatedAt: '2026-12-12T15:40:00Z' },
];
const OPENED = { ...MEMORIES[1], content: '사용자 선호: 답변은 표 형식\n- 담당 지역: 성동구\n' };

// ---------- the conversation ----------

test('a memory the agent saved is a Memory row with the text that was saved', () => {
  setLang('en');
  const html = transcript(fixture('memory-save'));
  const text = textOf(html);
  assert.ok(html.includes('<b>Memory</b>(write /user/preferences.md)'));
  assert.ok(text.includes('Saved 3 lines to memory /user/preferences.md'));
  assert.ok(text.includes('사용자 선호: 답변은 표 형식, 담당 지역은 성동구'));
  // what the service wrote for the model is not on the page
  assert.ok(!text.includes('Listed as:'));
  assert.doesNotMatch(text, /memstore_|memory-text-/);
});

test('a memory call after the store was deleted is shown as a failure, and no store id reaches the page', () => {
  setLang('en');
  // the agent of the check was told to repeat what the tool said, so its own text names the
  // store; the rows of the tools are what the page makes
  const html = transcript(fixture('memory-gone').filter((event) => event.type !== 'agent.message'), { expandAll: true });
  const text = textOf(html);
  assert.ok(text.includes('Memory(write /user/preferences.md)'));
  assert.ok(text.includes('The memory store has been deleted. Nothing was read or written'));
  assert.ok(text.includes('Memory(list)'));
  assert.ok(text.includes('- the store (read_write)'));
  assert.doesNotMatch(text, /memstore_|memory-text-/);
});

test('a memory the agent read is folded to a line count until it is expanded', () => {
  setLang('en');
  const folded = textOf(transcript(fixture('memory-recall')));
  assert.ok(folded.includes('Memory(read /user/preferences.md)'));
  assert.ok(folded.includes('Read 3 lines'));
  assert.ok(!folded.includes('응답 형식'));
  const open = textOf(transcript(fixture('memory-recall'), { expandAll: true }));
  assert.ok(open.includes('- 응답 형식: 표(table)로 받는 것을 선호'));
  assert.doesNotMatch(open, /memstore_|memory-text-|It is stored text/);
});

test('the other memory tools: a list, a search, an append, an update as a diff, a delete, and a failure in the colour of an error', () => {
  setLang('en');
  const html = transcript(fixture('memory-tools'), { expandAll: true });
  const text = textOf(html);
  for (const label of ['Memory(list)', 'Memory(search "성동구")', 'Memory(append /user/preferences.md)', 'Memory(update /user/preferences.md)', 'Memory(delete /notes/old.md)', 'Memory(read /notes/old.md)']) {
    assert.ok(text.includes(label), label);
  }
  assert.ok(text.includes('Memories: 2'));
  assert.ok(text.includes('- 43 bytes, changed 2026-12-12T15:37:28Z: /notes/old.md'));
  assert.ok(text.includes('Memories that match: 1'));
  assert.ok(text.includes('Added 1 lines to memory /user/preferences.md'));
  assert.ok(text.includes('Updated memory /user/preferences.md: +1 -1'));
  assert.ok(text.includes('- 담당 지역은 성동구') && text.includes('+ 담당 지역은 마포구'));
  assert.ok(text.includes('Deleted memory /notes/old.md'));
  // the two refused calls: the replace whose text was there twice, the delete before a read
  assert.equal(html.split('row tool is-error').length - 1, 2);
  assert.ok(text.includes('Nothing was written. Read the memory with memory_read, then call again.'));
  assert.doesNotMatch(text, /memstore_|memory-text-/);
});

test('the rows are in the language of the screen', (context) => {
  context.after(() => setLang('en'));
  setLang('ko');
  const text = textOf(transcript(fixture('memory-save')));
  assert.ok(text.includes('memory /user/preferences.md에 3줄을 저장했습니다'));
});

// ---------- the dialog ----------

test('the dialog lists the memories by path, then add, delete all and close', () => {
  setLang('en');
  const html = panel(run({ type: 'listed', memories: MEMORIES }));
  const text = textOf(html);
  assert.match(html, /^<div class="ask memory" role="dialog" aria-label="Memory">/);
  assert.ok(text.includes('Never save passwords, API keys or tokens here.'));
  assert.ok(text.includes('1. /notes/old.md 43 B, 2026-12-1'));
  assert.ok(text.includes('2. /user/preferences.md 115 B, '));
  assert.ok(text.includes('3. Add a memory'));
  assert.ok(text.includes('4. Delete all'));
  assert.ok(text.includes('5. Close'));
  assert.ok(text.includes('Enter to open, Esc to close'));
  assert.ok(!html.includes('style='), 'no inline style: the page forbids them');
  assert.doesNotMatch(html, /memstore_/);
});

test('before the list is read the dialog says so; an empty store says how to fill it; a failed read says why', () => {
  setLang('en');
  const loading = textOf(panel(initialMemory));
  assert.ok(loading.includes('Reading…'));
  assert.ok(loading.includes('1. Close') && !loading.includes('Add a memory'), 'nothing is started before the list is known');
  const empty = textOf(panel(run({ type: 'listed', memories: [] })));
  assert.ok(empty.includes('Nothing is saved yet.'));
  assert.ok(!empty.includes('Delete all'));
  assert.ok(!empty.includes('Reading…'));
  const failed = panel(run({ type: 'list-failed', code: 'rate_limited' }));
  assert.ok(failed.includes('role="alert"'));
  assert.ok(textOf(failed).includes('Too many requests.'));
  assert.ok(!textOf(failed).includes('Reading…'));
  // a memory can be added without the list; the failure is the list's, and its editor does not repeat it
  const adding = panel(run({ type: 'list-failed', code: 'rate_limited' }, { type: 'new' }));
  assert.ok(adding.includes('<div class="ask-title">Add a memory</div>'));
  assert.ok(!adding.includes('role="alert"'));
});

test('an open memory is its path, its text in a text area, and save, delete and back', () => {
  setLang('en');
  const html = panel(run({ type: 'listed', memories: MEMORIES }, { type: 'opened', memory: OPENED }));
  const text = textOf(html);
  assert.ok(html.includes('<div class="ask-title">/user/preferences.md</div>'));
  assert.match(html, /<textarea[^>]*aria-label="Text of the memory"[^>]*>사용자 선호: 답변은 표 형식\n- 담당 지역: 성동구\n<\/textarea>/);
  assert.ok(text.includes('115 B, changed 2026-12-1'));
  assert.ok(text.includes('66 of 102,400 bytes'));
  for (const label of ['Save', 'Delete', 'Back to the list']) assert.ok(html.includes(`>${label}</button>`), label);
  assert.ok(!html.includes('Read again'));
  assert.ok(text.includes('Ctrl+Enter to save, Esc to go back without saving'));
  assert.ok(!html.includes('type="text"'), 'the path of a saved memory is not edited');
});

test('a new memory asks for a path and has nothing to delete', () => {
  setLang('en');
  const html = panel(run({ type: 'listed', memories: [] }, { type: 'new' }, { type: 'typed', field: 'path', value: '/user/notes.md' }));
  assert.ok(html.includes('<div class="ask-title">Add a memory</div>'));
  assert.match(html, /<input[^>]*type="text"[^>]*value="\/user\/notes\.md"/);
  assert.ok(html.includes('>Save</button>'));
  assert.ok(!html.includes('>Delete</button>'));
  assert.ok(textOf(html).includes('The first line is what the agent sees of this memory in its list.'));
});

test('what went wrong with a save is said in the editor; a change made elsewhere offers to read again', () => {
  setLang('en');
  const editing = run({ type: 'listed', memories: MEMORIES }, { type: 'opened', memory: OPENED }, { type: 'working' });
  const conflict = panel(reduceMemory(editing, { type: 'failed', code: 'conflict' }));
  assert.ok(conflict.includes('role="alert"'));
  assert.ok(textOf(conflict).includes('This memory changed after it was opened.'));
  assert.ok(conflict.includes('>Read again</button>'));
  // typing does not make the memory current: the way on stays on the screen
  const retyped = panel(run({ type: 'listed', memories: MEMORIES }, { type: 'opened', memory: OPENED }, { type: 'working' }, { type: 'failed', code: 'conflict' }, { type: 'typed', field: 'text', value: '고친 글\n' }));
  assert.ok(retyped.includes('>Read again</button>') && textOf(retyped).includes('This memory changed after it was opened.'));
  const refused = panel(reduceMemory(run({ type: 'listed', memories: [] }, { type: 'new' }), { type: 'refused', problem: 'memory.path.slash' }));
  assert.ok(textOf(refused).includes('The path starts with /'));
  assert.ok(!refused.includes('Read again'));
  // while a request runs the buttons that send one are marked as off; they keep the focus
  assert.match(panel(editing), /<button type="button" class="text-button" aria-disabled="true">Save<\/button>/);
  assert.ok(!panel(editing).includes('disabled=""'));
  assert.ok(textOf(panel(editing)).includes('Working…'));
});

test('a delete and a delete of everything are asked about, with Cancel first', () => {
  setLang('en');
  const one = textOf(panel(run({ type: 'listed', memories: MEMORIES }, { type: 'opened', memory: OPENED }, { type: 'ask', what: 'delete' })));
  assert.ok(one.includes('Delete /user/preferences.md? The agent will no longer read it.'));
  assert.ok(one.includes('1. Cancel') && one.includes('2. Delete'));
  assert.ok(!one.includes('Back to the list'), 'the question stands in place of the buttons');
  const all = textOf(panel(run({ type: 'listed', memories: MEMORIES }, { type: 'ask', what: 'clear' })));
  assert.ok(all.includes('Delete every memory? This cannot be undone, and sessions that are open can no longer use memory.'));
  assert.ok(all.includes('1. Cancel') && all.includes('2. Delete all'));
  assert.ok(!all.includes('Add a memory'));
});

test('after a change the list says what was done', (context) => {
  context.after(() => setLang('en'));
  setLang('ko');
  const html = panel(run({ type: 'listed', memories: [MEMORIES[0]], notice: { key: 'memory.saved', vars: { path: '/user/notes.md' } } }));
  assert.ok(html.includes('role="status"'));
  assert.ok(textOf(html).includes('/user/notes.md을(를) 저장했습니다'));
  assert.ok(textOf(html).includes('2. 새 memory 추가'));
});
