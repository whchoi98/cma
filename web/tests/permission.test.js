import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { choiceToBody, createAnswerGate, decide, dialogBody, dialogTitle, nextMode, toolName } from '../ui/permission.js';
import { loadJsx, textOf } from './helpers/load-jsx.js';

const { PermissionDialog } = await loadJsx('ui/PermissionDialog.jsx');

const bash = { id: 'evt_1', key: 'bash', label: 'Bash(python3 chart.py)', input: { command: 'python3 chart.py' } };
const write = { id: 'evt_2', key: 'write', label: 'Write(/mnt/outputs/report.md)', input: { file_path: '/mnt/outputs/report.md', content: '# Report' } };
const web = { id: 'evt_3', key: 'mcp:web', label: 'web - WebSearch (MCP)(query: "성수동 팝업")', input: { query: '성수동 팝업' } };

test('decide auto-allows remembered tools and asks for the first other one', () => {
  const { auto, ask } = decide([bash, write, web], ['bash']);
  assert.deepEqual(auto, [bash]);
  assert.equal(ask, write);
});

test('decide returns ask null when nothing is pending', () => {
  assert.deepEqual(decide([], ['bash']), { auto: [], ask: null });
  assert.deepEqual(decide([bash], ['bash']), { auto: [bash], ask: null });
  assert.equal(decide([bash]).ask, bash);
});

test('choice 1 allows, 2 allows and remembers the key, 3 denies with the message', () => {
  assert.deepEqual(choiceToBody(bash, 1), { toolUseId: 'evt_1', result: 'allow' });
  assert.deepEqual(choiceToBody(web, 2), { toolUseId: 'evt_3', result: 'allow', remember: 'mcp:web' });
  assert.deepEqual(choiceToBody(bash, 3, ' use a table instead '), { toolUseId: 'evt_1', result: 'deny', denyMessage: 'use a table instead' });
});

test('choice 3 without a message still sends deny', () => {
  assert.deepEqual(choiceToBody(bash, 3), { toolUseId: 'evt_1', result: 'deny' });
  assert.deepEqual(choiceToBody(bash, 3, '   '), { toolUseId: 'evt_1', result: 'deny' });
});

test('dialog titles: bash, write, edit, mcp:web, other', () => {
  assert.equal(dialogTitle(bash), 'Bash command');
  assert.equal(dialogTitle(write), 'Write file');
  assert.equal(dialogTitle({ ...write, key: 'edit' }), 'Edit file');
  assert.equal(dialogTitle(web), 'Web search');
  assert.equal(dialogTitle({ id: 'evt_9', key: 'mcp:seoul', label: 'seoul - get_weather (MCP)()', input: {} }), 'Tool use');
});

test('the dialog shows what the call would do: the whole command, the file, the search words', () => {
  const long = { ...bash, input: { command: `python3 - <<'PY'\n${'x = 1\n'.repeat(40)}PY` } };
  assert.equal(dialogBody(long), long.input.command); // not cut: the user approves all of it
  assert.equal(dialogBody(write), '/mnt/outputs/report.md');
  assert.equal(dialogBody(web), '성수동 팝업');
  assert.equal(dialogBody({ id: 'evt_9', key: 'mcp:seoul', label: 'seoul - get_weather (MCP)(place: "성수")', input: { place: '성수' } }), 'seoul - get_weather (MCP)(place: "성수")');
  assert.equal(dialogBody({ ...bash, input: {} }), 'Bash(python3 chart.py)');
});

test('tool names for the second choice', () => {
  assert.deepEqual([bash, write, web].map(toolName), ['Bash', 'Write', 'Web search']);
  assert.equal(toolName({ key: 'mcp:seoul' }), 'mcp:seoul');
});

test('nextMode walks the offered modes and wraps around', () => {
  const modes = ['ask', 'auto', 'bypass'];
  assert.deepEqual(['ask', 'auto', 'bypass'].map((mode) => nextMode(mode, modes)), ['auto', 'bypass', 'ask']);
  assert.equal(nextMode('bypass', ['ask', 'auto']), 'ask'); // a mode that is no longer offered
  assert.equal(nextMode('ask', ['ask']), 'ask');
});

const render = (props) => renderToStaticMarkup(createElement(PermissionDialog, { onChoice() {}, ...props }));

test('the dialog shows the title, the call, the question and three numbered choices', () => {
  const text = textOf(render({ pending: bash, canRemember: true }));
  assert.match(text, /Bash command\s*python3 chart\.py\s*Do you want to proceed\?/);
  assert.match(text, /❯\s*1\. Yes\s*2\. Yes, and don't ask again for Bash in this session\s*3\. No, and tell the agent what to do differently \(esc\)/);
});

test('a tool that cannot be remembered gets no second choice', () => {
  const text = textOf(render({ pending: { ...bash, key: 'read' }, canRemember: false }));
  assert.doesNotMatch(text, /don't ask again/);
  assert.match(text, /1\. Yes\s*2\. No, and tell the agent what to do differently \(esc\)/);
});

test('the dialog is announced as a dialog named by its title', () => {
  const html = render({ pending: web, canRemember: true });
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-label="Web search"/);
  assert.doesNotMatch(html, / style=/);
});

// timers the test fires by hand
function clock() {
  const timers = new Map();
  let next = 1;
  return {
    setTimer(run, ms) {
      timers.set(next, { run, ms });
      return next++;
    },
    clearTimer: (id) => timers.delete(id),
    fire() {
      for (const [id, timer] of [...timers]) {
        timers.delete(id);
        timer.run();
      }
    },
    waits: () => [...timers.values()].map((timer) => timer.ms),
  };
}

test('an answer given before the session has stopped is sent when it stops', () => {
  const sent = [];
  const time = clock();
  const gate = createAnswerGate({ send: (answer) => sent.push(answer), ...time });
  gate.setWaiting(false);
  gate.submit('first');
  gate.submit('second');
  assert.deepEqual(sent, []);
  gate.setWaiting(true);
  assert.deepEqual(sent, ['first', 'second']);
});

test('an answer given while the session waits is sent at once', () => {
  const sent = [];
  const gate = createAnswerGate({ send: (answer) => sent.push(answer), ...clock() });
  gate.setWaiting(true);
  gate.submit('now');
  assert.deepEqual(sent, ['now']);
});

test('an answer is sent after the wait even when the stop never arrives', () => {
  const sent = [];
  const time = clock();
  const gate = createAnswerGate({ send: (answer) => sent.push(answer), waitMs: 1500, ...time });
  gate.setWaiting(false);
  gate.submit('late');
  assert.deepEqual(time.waits(), [1500]);
  time.fire();
  assert.deepEqual(sent, ['late']);
});

test('a held answer is sent once: the stop and the timer do not both send it', () => {
  const sent = [];
  const time = clock();
  const gate = createAnswerGate({ send: (answer) => sent.push(answer), ...time });
  gate.setWaiting(false);
  gate.submit('once');
  gate.setWaiting(true);
  time.fire();
  gate.setWaiting(false);
  gate.setWaiting(true);
  assert.deepEqual(sent, ['once']);
  assert.deepEqual(time.waits(), []);
});
