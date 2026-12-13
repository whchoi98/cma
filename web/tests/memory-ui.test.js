// The /memory screen: its checks, the list it offers, and how its state moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS } from '../ui/i18n.js';
import { ADD, CLEAR, CLOSE, MAX_BYTES, byteLength, contentProblem, initialMemory, memoryMissing, memoryOptions, pathProblem, reduceMemory, stamp } from '../ui/memory.js';

const MEMORIES = [
  { id: 'mem_1', path: '/notes/old.md', size: 43, sha: 'a'.repeat(64), updatedAt: '2026-12-12T15:37:28Z' },
  { id: 'mem_2', path: '/user/preferences.md', size: 2048, sha: 'b'.repeat(64), updatedAt: '2026-12-12T15:40:00Z' },
];
const run = (...actions) => actions.reduce(reduceMemory, initialMemory);
const hasString = (key) => ['en', 'ko'].every((lang) => Object.hasOwn(STRINGS[lang], key));

test('a path is checked the way the server checks it', () => {
  for (const path of ['/a.md', '/user/preferences.md', '/사용자/선호.md', `/${Array.from({ length: 20 }, () => 'a').join('/')}`]) assert.equal(pathProblem(path), null, path);
  assert.equal(pathProblem(''), 'memory.path.slash');
  assert.equal(pathProblem('user/a.md'), 'memory.path.slash');
  assert.equal(pathProblem(undefined), 'memory.path.slash');
  for (const path of ['/', '/a//b', '/a/', '/./a', '/a/..']) assert.equal(pathProblem(path), 'memory.path.segment', path);
  assert.equal(pathProblem(`/${Array.from({ length: 21 }, () => 'a').join('/')}`), 'memory.path.long');
  assert.equal(pathProblem(`/${'가'.repeat(342)}`), 'memory.path.long', '1,027 bytes');
  assert.equal(pathProblem(`/${'가'.repeat(341)}`), null, '1,024 bytes');
  for (const path of ['/a\tb', '/a\nb', '/a\u200bb', '/a\u2028b']) assert.equal(pathProblem(path), 'memory.path.chars', JSON.stringify(path));
  for (const key of ['memory.path.slash', 'memory.path.segment', 'memory.path.long', 'memory.path.chars']) assert.ok(hasString(key), key);
});

test('a memory holds at most 102,400 bytes, counted as UTF-8', () => {
  assert.equal(MAX_BYTES, 102400);
  assert.equal(byteLength('표로 답한다\n'), 17);
  assert.equal(byteLength(undefined), 0);
  assert.equal(contentProblem('가'.repeat(34133)), null, '102,399 bytes');
  assert.equal(contentProblem(`${'가'.repeat(34133)}ab`), 'memory.tooLarge', '102,401 bytes');
  assert.ok(hasString('memory.tooLarge'));
});

test('the list offers each memory with its size and time, then what else can be done', () => {
  const label = (key) => `<${key}>`;
  const of = (memories) => memoryOptions({ ...initialMemory, memories }, label);
  const rows = of(MEMORIES);
  assert.deepEqual(rows.map((row) => row.value), ['mem_1', 'mem_2', ADD, CLEAR, CLOSE]);
  assert.deepEqual(rows.map((row) => row.label), ['/notes/old.md', '/user/preferences.md', '<memory.add>', '<memory.clear>', '<memory.close>']);
  assert.match(rows[0].note, /^43 B, 2026-12-1[23] \d\d:\d\d$/);
  assert.match(rows[1].note, /^2 KB, /);
  // nothing to delete in an empty store
  assert.deepEqual(of([]).map((row) => row.value), [ADD, CLOSE]);
  // until the first read has answered there is only the way out; a read that failed is an
  // answer, and a memory can be added without the list
  assert.deepEqual(memoryOptions(initialMemory, label).map((row) => row.value), [CLOSE]);
  assert.deepEqual(memoryOptions({ ...initialMemory, failed: 'error.network' }, label).map((row) => row.value), [ADD, CLOSE]);
  // an id can never be one of the actions
  for (const value of [ADD, CLEAR, CLOSE]) assert.doesNotMatch(value, /^[A-Za-z0-9_-]+$/);
  for (const key of ['memory.add', 'memory.clear', 'memory.close']) assert.ok(hasString(key), key);
});

test('stamp is the local day and minute of a time, and nothing for what is not a time', () => {
  assert.match(stamp('2026-12-12T15:37:28Z'), /^2026-12-1[23] \d\d:\d\d$/);
  assert.equal(stamp('soon'), '');
  assert.equal(stamp(undefined), '');
});

test('the dialog starts on the list and waits for it', () => {
  assert.deepEqual(initialMemory, { view: 'list', memories: null, failed: null, item: null, path: '', text: '', busy: false, problem: null, confirm: null, notice: null });
  const listed = run({ type: 'listed', memories: MEMORIES });
  assert.deepEqual(listed.memories, MEMORIES);
  const failed = run({ type: 'list-failed', code: 'rate_limited' });
  assert.equal(failed.failed, 'error.rate_limited');
  assert.equal(failed.memories, null);
  assert.equal(run({ type: 'list-failed', code: 'who_knows' }).failed, 'error.upstream_error');
});

test('opening a memory puts its text in the editor', () => {
  const opening = run({ type: 'listed', memories: MEMORIES }, { type: 'working' });
  assert.equal(opening.busy, true);
  const memory = { ...MEMORIES[0], content: '지난 주 메모\n' };
  const opened = reduceMemory(opening, { type: 'opened', memory });
  assert.deepEqual(
    { view: opened.view, item: opened.item, path: opened.path, text: opened.text, busy: opened.busy },
    { view: 'edit', item: memory, path: '/notes/old.md', text: '지난 주 메모\n', busy: false },
  );
  const typed = reduceMemory({ ...opened, problem: 'memory.tooLarge' }, { type: 'typed', field: 'text', value: '고친 메모\n' });
  assert.equal(typed.text, '고친 메모\n');
  assert.equal(typed.problem, null, 'typing clears what was wrong');
  assert.equal(typed.item.content, '지난 주 메모\n', 'what was loaded stays as loaded');
  // a memory without text (the list view of the service) opens empty
  assert.equal(reduceMemory(opening, { type: 'opened', memory: MEMORIES[0] }).text, '');
});

test('a new memory starts with an empty path and text', () => {
  const state = run({ type: 'listed', memories: MEMORIES }, { type: 'new' });
  assert.deepEqual({ view: state.view, item: state.item, path: state.path, text: state.text }, { view: 'edit', item: null, path: '', text: '' });
  assert.equal(reduceMemory(state, { type: 'typed', field: 'path', value: '/user/notes.md' }).path, '/user/notes.md');
  assert.equal(reduceMemory(state, { type: 'typed', field: 'busy', value: true }).busy, false, 'only the path and the text are typed');
});

test('nothing is started before the list was read or while a request runs', () => {
  // the first read is still out: its answer puts the dialog on the list, so it must find it there
  assert.equal(reduceMemory(initialMemory, { type: 'new' }), initialMemory);
  assert.equal(reduceMemory(initialMemory, { type: 'ask', what: 'clear' }), initialMemory);
  assert.equal(run({ type: 'list-failed', code: 'network' }, { type: 'new' }).view, 'edit');
  // a memory is being read: one that is added now would be replaced by the one that was asked for
  const reading = run({ type: 'listed', memories: MEMORIES }, { type: 'working' });
  assert.equal(reduceMemory(reading, { type: 'new' }), reading);
  assert.equal(reduceMemory(reading, { type: 'ask', what: 'clear' }), reading);
  // a check of the screen itself does not end a request that runs
  assert.equal(reduceMemory(reading, { type: 'refused', problem: 'memory.tooLarge' }).busy, true);
});

test('a memory read again is shown only while its editor is still open', () => {
  const mine = run(
    { type: 'listed', memories: MEMORIES },
    { type: 'opened', memory: { ...MEMORIES[0], content: 'x' } },
    { type: 'typed', field: 'text', value: 'mine' },
    { type: 'working' },
  );
  const fresh = { ...MEMORIES[0], sha: 'c'.repeat(64), content: 'theirs\n' };
  const again = reduceMemory(mine, { type: 'reloaded', memory: fresh });
  assert.deepEqual(
    { view: again.view, item: again.item, text: again.text, busy: again.busy, problem: again.problem },
    { view: 'edit', item: fresh, text: 'theirs\n', busy: false, problem: null },
  );
  // the user went back to the list meanwhile: the answer does not open the editor again
  const left = reduceMemory(reduceMemory(mine, { type: 'back' }), { type: 'reloaded', memory: fresh });
  assert.deepEqual({ view: left.view, item: left.item, text: left.text, busy: left.busy }, { view: 'list', item: null, text: '', busy: false });
});

test('a change made elsewhere stays on the screen while the user types; a memory that is gone comes with the list as it is now', () => {
  const editing = run({ type: 'listed', memories: MEMORIES }, { type: 'opened', memory: { ...MEMORIES[0], content: 'x' } }, { type: 'working' });
  // the hash the editor holds is the old one: every save is refused until the memory is read again
  const conflict = reduceMemory(editing, { type: 'failed', code: 'conflict' });
  const typed = reduceMemory(conflict, { type: 'typed', field: 'text', value: 'y' });
  assert.deepEqual({ text: typed.text, problem: typed.problem }, { text: 'y', problem: 'memory.changed' });
  const gone = reduceMemory(editing, { type: 'failed', code: 'not_found', memories: [MEMORIES[1]] });
  assert.deepEqual({ problem: gone.problem, view: gone.view, memories: gone.memories }, { problem: 'memory.gone', view: 'edit', memories: [MEMORIES[1]] });
  assert.deepEqual(reduceMemory(editing, { type: 'failed', code: 'not_found' }).memories, MEMORIES, 'the list stays when it could not be read again');
});

test('a failed save says why: a taken path for a new memory, a change elsewhere for an open one', () => {
  const creating = run({ type: 'listed', memories: [] }, { type: 'new' }, { type: 'working' });
  assert.equal(reduceMemory(creating, { type: 'failed', code: 'conflict' }).problem, 'memory.exists');
  const editing = run({ type: 'listed', memories: MEMORIES }, { type: 'opened', memory: { ...MEMORIES[0], content: 'x' } }, { type: 'working' });
  const conflict = reduceMemory(editing, { type: 'failed', code: 'conflict' });
  assert.deepEqual({ problem: conflict.problem, busy: conflict.busy, view: conflict.view, text: conflict.text }, { problem: 'memory.changed', busy: false, view: 'edit', text: 'x' });
  assert.equal(reduceMemory(editing, { type: 'failed', code: 'not_found' }).problem, 'memory.gone');
  assert.equal(reduceMemory(editing, { type: 'failed', code: 'invalid_request' }).problem, 'memory.invalid');
  assert.equal(reduceMemory(editing, { type: 'failed', code: 'network' }).problem, 'error.network');
  assert.equal(reduceMemory(editing, { type: 'failed', code: 'who_knows' }).problem, 'error.upstream_error');
  // a check of the screen itself is told by its key
  assert.equal(reduceMemory(creating, { type: 'refused', problem: 'memory.path.slash' }).problem, 'memory.path.slash');
  for (const key of ['memory.exists', 'memory.changed', 'memory.gone', 'memory.invalid', 'error.conflict']) assert.ok(hasString(key), key);
});

test('a delete is asked about first, and back leaves the question before it leaves the editor', () => {
  const editing = run({ type: 'listed', memories: MEMORIES }, { type: 'opened', memory: { ...MEMORIES[0], content: 'x' } });
  const asked = reduceMemory(editing, { type: 'ask', what: 'delete' });
  assert.equal(asked.confirm, 'delete');
  const kept = reduceMemory(asked, { type: 'back' });
  assert.deepEqual({ confirm: kept.confirm, view: kept.view, text: kept.text }, { confirm: null, view: 'edit', text: 'x' });
  const left = reduceMemory(kept, { type: 'back' });
  assert.deepEqual({ view: left.view, item: left.item, memories: left.memories }, { view: 'list', item: null, memories: MEMORIES });
  // a failure closes the question and stays where it was
  const failed = reduceMemory(reduceMemory(asked, { type: 'working' }), { type: 'failed', code: 'rate_limited' });
  assert.deepEqual({ confirm: failed.confirm, problem: failed.problem, view: failed.view }, { confirm: null, problem: 'error.rate_limited', view: 'edit' });
  const clearing = run({ type: 'listed', memories: MEMORIES }, { type: 'ask', what: 'clear' });
  assert.deepEqual({ confirm: clearing.confirm, view: clearing.view }, { confirm: 'clear', view: 'list' });
  assert.equal(reduceMemory(clearing, { type: 'ask', what: 'everything' }).confirm, 'clear', 'only a delete and a clear are asked about');
});

test('after a change the list is read again and says what was done', () => {
  const editing = run({ type: 'listed', memories: MEMORIES }, { type: 'opened', memory: { ...MEMORIES[0], content: 'x' } }, { type: 'working' });
  const done = reduceMemory(editing, { type: 'listed', memories: [MEMORIES[1]], notice: { key: 'tool.memoryDeleted', vars: { path: '/notes/old.md' } } });
  assert.deepEqual(done, { ...initialMemory, memories: [MEMORIES[1]], notice: { key: 'tool.memoryDeleted', vars: { path: '/notes/old.md' } } });
  assert.equal(reduceMemory(done, { type: 'new' }).notice, null);
  for (const key of ['memory.saved', 'memory.cleared', 'tool.memoryDeleted']) assert.ok(hasString(key), key);
  // an action the reducer does not know changes nothing
  assert.equal(reduceMemory(done, { type: 'nonsense' }), done);
});

test('a session that started without memory is told only where memory is on', () => {
  assert.equal(memoryMissing({ memory: true }, { id: 'sesn_1', memory: false }), true);
  assert.equal(memoryMissing({ memory: true }, { id: 'sesn_1', memory: true }), false);
  assert.equal(memoryMissing({ memory: false }, { id: 'sesn_1', memory: false }), false);
  assert.equal(memoryMissing({ memory: true }, { id: 'sesn_1' }), false, 'an older server says nothing about it');
  assert.equal(memoryMissing(null, null), false);
  assert.ok(hasString('memory.sessionOff'));
});
