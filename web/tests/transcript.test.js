import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fromEvents } from '../ui/state.js';
import { setLang } from '../ui/i18n.js';
import { loadJsx, textOf } from './helpers/load-jsx.js';

const { SignIn, StartBox, Transcript } = await loadJsx('ui/Transcript.jsx');
const render = (events, props = {}) => renderToStaticMarkup(createElement(Transcript, { state: fromEvents(events), ...props }));
const text = (content) => [{ type: 'text', text: content }];

let next = 0;
const event = (type, fields = {}) => ({ id: `sevt_${++next}`, type, processed_at: '2026-12-10T05:00:00Z', ...fields });
const running = () => event('session.status_running');
const idle = (stop = { type: 'end_turn' }) => event('session.status_idle', { stop_reason: stop });
const bash = (command, permission = 'allow') => event('agent.tool_use', { name: 'bash', input: { command }, evaluated_permission: permission });
const result = (call, content, isError = false) => event('agent.tool_result', { tool_use_id: call.id, content: text(content), is_error: isError });

test('a user row starts with > and an agent row with ●', () => {
  const html = render([running(), event('user.message', { content: text('성수동 혼잡도를 알려줘') }), event('agent.message', { content: text('지금 **붐빔** 단계입니다.') }), idle()]);
  const shown = textOf(html);
  assert.match(shown, />\s*성수동 혼잡도를 알려줘/);
  assert.match(shown, /●\s*지금 붐빔 단계입니다\./);
  assert.match(html, /<strong>붐빔<\/strong>/, 'agent text is Markdown');
  assert.doesNotMatch(html, / style=/);
});

test('a tool row shows the label, the first three lines and how many follow', () => {
  const call = bash('ls -la /mnt/outputs');
  const html = render([running(), call, result(call, 'line 1\nline 2\nline 3\nline 4\nline 5\n'), idle()]);
  const shown = textOf(html);
  assert.match(shown, /●\s*Bash\(ls -la \/mnt\/outputs\)/);
  assert.match(shown, /⎿/);
  for (const line of ['line 1', 'line 2', 'line 3']) assert.ok(shown.includes(line), line);
  assert.ok(!shown.includes('line 4'));
  assert.ok(shown.includes('… +2 lines (ctrl+o to expand)'));
  assert.match(html, /<b>Bash<\/b>/, 'the tool name is bold');
});

test('expandAll shows every line and no hint to expand', () => {
  const call = bash('seq 5');
  const shown = textOf(render([running(), call, result(call, '1\n2\n3\n4\nfive'), idle()], { expandAll: true }));
  assert.ok(shown.includes('five'));
  assert.ok(!shown.includes('ctrl+o to expand'));
});

test('a result of three lines or fewer has no hint', () => {
  const call = bash('date');
  assert.ok(!textOf(render([running(), call, result(call, 'Thu Dec 10'), idle()])).includes('ctrl+o'));
});

test('an error result is marked as an error', () => {
  const call = bash('false');
  const failed = render([running(), call, result(call, 'exit status 1', true), idle()]);
  assert.match(failed, /class="[^"]*\bis-error\b/);
  assert.ok(textOf(failed).includes('exit status 1'));
  const fine = bash('true');
  assert.doesNotMatch(render([running(), fine, result(fine, 'ok'), idle()]), /\bis-error\b/);
});

test('markup in a tool result and in a tool label is shown as text', () => {
  const call = bash('echo "<img src=x onerror=alert(1)>"');
  const html = render([running(), call, result(call, '<script>alert(1)</script>'), idle()]);
  assert.doesNotMatch(html, /<script|<img/);
  assert.ok(textOf(html).includes('<script>alert(1)</script>'));
});

test('web search results are a count and a list of titles with links', () => {
  const call = event('agent.mcp_tool_use', { mcp_server_name: 'web', name: 'web___WebSearch', input: { query: '성수동 팝업' }, evaluated_permission: 'allow' });
  const found = { results: [1, 2, 3, 4, 5].map((n) => ({ title: `결과 ${n}`, url: `https://example.com/r/${n}`, text: 'body' })).concat({ title: 'bad', url: 'javascript:alert(1)' }) };
  const done = event('agent.mcp_tool_result', { mcp_tool_use_id: call.id, content: text(JSON.stringify(found)) });
  const html = render([running(), call, done, idle()]);
  const shown = textOf(html);
  assert.match(shown, /●\s*web - WebSearch \(MCP\)\(query: "성수동 팝업"\)/);
  assert.ok(shown.includes('5 results'));
  assert.ok(shown.includes('결과 1'));
  assert.match(html, /<a [^>]*href="https:\/\/example\.com\/r\/1"[^>]*>/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /javascript:/);
  assert.ok(!shown.includes('결과 4'), 'three are shown until expanded');
  assert.ok(shown.includes('… +2 results (ctrl+o to expand)'));
  assert.ok(textOf(render([running(), call, done, idle()], { expandAll: true })).includes('결과 5'));
});

test('a call that waits for an answer and a call that is running say so', () => {
  const asked = bash('python3 chart.py', 'ask');
  const waiting = textOf(render([running(), asked, idle({ type: 'requires_action', event_ids: [asked.id] })]));
  assert.ok(waiting.includes('Waiting for permission'));
  const call = bash('sleep 30');
  assert.ok(textOf(render([running(), call])).includes('Running…'));
  // nothing is said about a call without a result once the session is idle
  assert.ok(!textOf(render([running(), call, idle()])).includes('Running…'));
});

test('a denied call is marked and says it was denied', () => {
  const asked = bash('rm -rf /mnt/outputs', 'ask');
  const html = render([running(), asked, idle({ type: 'requires_action', event_ids: [asked.id] }), event('user.tool_confirmation', { tool_use_id: asked.id, result: 'deny' })]);
  assert.match(html, /\bis-denied\b/);
  assert.ok(textOf(html).includes('Denied'));
});

test('notices use their string and show the detail', (context) => {
  context.after(() => setLang('en'));
  const events = [running(), event('user.interrupt'), event('session.error', { error: { message: 'model overloaded', retry_status: { type: 'retrying' } } }), idle()];
  const shown = textOf(render(events));
  assert.ok(shown.includes('Interrupted'));
  assert.ok(shown.includes('model overloaded'));
  setLang('ko');
  assert.ok(textOf(render(events)).includes('중단'));
});

test('the start box names the app, the service, the model and the working folder', () => {
  const shown = textOf(renderToStaticMarkup(createElement(StartBox, { model: 'Sonnet 5.5' })));
  assert.ok(shown.includes('CMA Desk'));
  assert.ok(shown.includes('Claude Managed Agents on Amazon Bedrock'));
  assert.ok(shown.includes('/help for help'));
  assert.ok(shown.includes('model: Sonnet 5.5'));
  assert.ok(shown.includes('cwd: /mnt/workspace'));
  assert.ok(!shown.includes('Claude Code'));
});

test('signed out: Sign in to start and one login link', () => {
  const html = renderToStaticMarkup(createElement(SignIn));
  assert.ok(textOf(html).includes('Sign in to start'));
  assert.equal(html.match(/<a /g).length, 1);
  assert.match(html, /<a [^>]*href="\/auth\/login"/);
});

test('the output of a local command sits where it was printed', () => {
  const events = [running(), event('user.message', { content: text('첫 질문') }), event('agent.message', { content: text('첫 답') }), idle(), event('user.message', { content: text('둘째 질문') })];
  const notes = [
    { id: 'n1', at: 2, input: '/status', blocks: [{ type: 'table', rows: [['Model', 'Sonnet 5.5']] }, { type: 'text', text: 'global profile' }] },
    { id: 'n2', at: 3, input: '/foo', blocks: [{ type: 'text', level: 'error', text: 'Unknown command: /foo' }] },
  ];
  const html = render(events, { notes });
  const shown = textOf(html);
  const order = ['첫 질문', '첫 답', '/status', 'Sonnet 5.5', 'global profile', '둘째 질문', 'Unknown command: /foo'].map((piece) => shown.indexOf(piece));
  assert.ok(order.every((position) => position >= 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(html, /class="note-error"/);
});

test('a note with a list to pick from shows numbered options and a pointer on the first', () => {
  const notes = [{ id: 'n1', at: 0, input: '/model', blocks: [{ type: 'text', text: 'Pick' }], picker: { options: [{ value: 'opus', label: 'Opus 5.5' }, { value: 'sonnet', label: 'Sonnet 5.5', note: '(current)' }] } }];
  const html = render([], { notes });
  const shown = textOf(html);
  assert.match(shown, /❯\s*1\. Opus 5\.5/);
  assert.match(shown, /2\. Sonnet 5\.5 \(current\)/);
  assert.match(html, /role="listbox"/);
  assert.equal(html.match(/role="option"/g).length, 2);
});

test('the key hint of a list stands under its options and goes away with the list', () => {
  const note = { id: 'n1', at: 0, input: '/resume', blocks: [{ type: 'text', text: 'Pick a session to open' }] };
  const open = render([], { notes: [{ ...note, picker: { options: [{ value: 'a', label: 'First' }] } }] });
  assert.match(textOf(open), /1\. First\s*Enter to select, Esc to cancel/);
  const closed = render([], { notes: [{ ...note, blocks: [...note.blocks, { type: 'text', text: 'Cancelled' }] }] });
  assert.doesNotMatch(closed, /Enter to select/);
});

// ---------------------------------------------------------------- the Copy button of an answer

const copyButtons = (html) => html.match(/<button[^>]*class="copy[^"]*"[^>]*>[^<]*<\/button>/g) ?? [];
const rowsOf = (html) => html.split('<div class="row ').slice(1);

test('a finished answer has a Copy button and no other kind of row has one', (context) => {
  context.after(() => setLang('en'));
  setLang('en');
  const call = bash('date');
  const events = [running(), event('user.message', { content: text('무슨 요일이야?') }), call, result(call, 'Thu Dec 10'), event('agent.message', { content: text('목요일입니다.') }), idle()];
  const notes = [{ id: 'n1', at: 0, input: '/status', blocks: [{ type: 'text', text: 'ok' }] }];
  const html = render(events, { notes });
  const buttons = copyButtons(html);
  assert.equal(buttons.length, 1);
  assert.match(buttons[0], /^<button type="button"[^>]*>Copy<\/button>$/);
  assert.deepEqual(rowsOf(html).filter((row) => row.includes('class="copy')).map((row) => row.split(/[ "]/)[0]), ['agent']);
  assert.doesNotMatch(html, / style=/);
  setLang('ko');
  assert.match(copyButtons(render(events))[0], />복사<\/button>$/);
});

test('an answer that is still streaming has no Copy button', () => {
  const frames = [
    running(),
    { type: 'event_start', event: { id: 'sevt_live', type: 'agent.message' } },
    { type: 'event_delta', event_id: 'sevt_live', delta: { type: 'content_delta', index: 0, content: { type: 'text', text: '쓰는 중' } } },
  ];
  const html = render(frames);
  assert.ok(textOf(html).includes('쓰는 중'));
  assert.equal(copyButtons(html).length, 0);
});

test('an answer without text has no Copy button', () => {
  assert.equal(copyButtons(render([running(), event('agent.message', { content: [] }), idle()])).length, 0);
});

test('the last answer is marked once the turn has ended, so that its Copy button shows without a pointer on it', () => {
  const call = bash('date');
  const events = [running(), event('agent.message', { content: text('첫 답') }), call, result(call, 'Thu Dec 10'), event('agent.message', { content: text('둘째 답') })];
  const during = render(events);
  assert.equal(copyButtons(during).length, 2);
  assert.doesNotMatch(during, /\bis-last\b/, 'nothing is marked while the agent works');
  const marked = rowsOf(render([...events, idle()])).filter((row) => row.startsWith('agent is-last"'));
  assert.equal(marked.length, 1);
  assert.ok(marked[0].includes('둘째 답'));
});

test('an answer that a tool call follows is not marked: the turn waits there or was cut off', () => {
  const waiting = [running(), event('agent.message', { content: text('차트를 만들겠습니다.') }), bash('python3 chart.py', 'ask'), idle({ type: 'requires_action' })];
  const html = render(waiting);
  assert.equal(copyButtons(html).length, 1, 'the button is there for a pointer');
  assert.doesNotMatch(html, /\bis-last\b/);
});
