import test from 'node:test';
import assert from 'node:assert/strict';
import { formatElapsed, formatTokens, progressLine } from '../ui/progress.js';
import { setLang } from '../ui/i18n.js';
import { fromEvents, initialState } from '../ui/state.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadJsx, textOf } from './helpers/load-jsx.js';

const { StatusLine } = await loadJsx('ui/StatusLine.jsx');

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString();
const running = { id: 'sevt_1', type: 'session.status_running', processed_at: at(0) };
const bash = { id: 'sevt_2', type: 'agent.tool_use', name: 'bash', input: { command: 'python3 chart.py' }, evaluated_permission: 'allow', processed_at: at(1) };
const seoul = { id: 'sevt_3', type: 'agent.mcp_tool_use', mcp_server_name: 'seoul', name: 'seoul___get_population', input: { place: '성수' }, evaluated_permission: 'allow', processed_at: at(1) };
const tokens = (output) => ({ id: 'sevt_4', type: 'span.model_request_end', model_usage: { input_tokens: 10, output_tokens: output }, processed_at: at(2) });
const line = (events, extra = {}) => progressLine({ state: fromEvents(events), link: 'connected', now: T0 + 12_000, lastFrameAt: T0 + 12_000, ...extra });

test('nothing is shown while the session is idle and the stream is fine', () => {
  assert.equal(progressLine({ state: initialState(), link: 'connected', now: T0, lastFrameAt: null }), null);
  assert.equal(progressLine({ state: initialState(), link: null, now: T0, lastFrameAt: null }), null);
});

test('a running turn shows Working with the seconds and how to interrupt', () => {
  assert.deepEqual(line([running]), { text: 'Working…', detail: '12s · esc to interrupt', note: null });
});

test('the tokens of the turn join the line once there are some', () => {
  assert.equal(line([running, tokens(148)]).detail, '12s · 148 tokens · esc to interrupt');
  assert.equal(line([running, tokens(2140)]).detail, '12s · 2.1k tokens · esc to interrupt');
});

test('thinking and a running tool have their own words', () => {
  assert.equal(line([running, { id: 'sevt_9', type: 'agent.thinking', processed_at: at(1) }]).text, 'Thinking…');
  assert.equal(line([running, bash]).text, 'Running Bash…');
  assert.equal(line([running, seoul]).text, 'Running seoul - get_population (MCP)…');
  const done = { id: 'sevt_5', type: 'agent.tool_result', tool_use_id: 'sevt_2', content: [{ type: 'text', text: 'ok' }], processed_at: at(3) };
  assert.equal(line([running, bash, done]).text, 'Working…');
});

test('a call that waits for permission is not running', () => {
  assert.equal(line([running, { ...bash, evaluated_permission: 'ask' }]).text, 'Working…');
});

test('a lost stream shows instead of the progress, running or not', () => {
  assert.deepEqual(line([running], { link: 'reconnecting' }), { text: 'Reconnecting…', detail: '', note: null });
  assert.deepEqual(line([], { link: 'offline' }), { text: 'Offline. Waiting for the network…', detail: '', note: null });
});

test('a quiet turn on a cold tool container says the container is starting', () => {
  const note = 'Starting the tool container…';
  assert.equal(line([running], { now: T0 + 16_000, lastFrameAt: T0 + 500 }).note, note, 'a new session: no tool has run yet');
  assert.equal(line([running], { now: T0 + 15_000, lastFrameAt: T0 + 500 }).note, null, 'not yet');
  assert.equal(line([running], { now: T0 + 60_000, lastFrameAt: T0 + 50_000 }).note, null, 'events keep coming');
  const ran = [running, bash, { id: 'sevt_5', type: 'agent.tool_result', tool_use_id: 'sevt_2', content: [], processed_at: at(3) }];
  const idle = (n) => ({ id: `sevt_i${n}`, type: 'session.status_idle', stop_reason: { type: 'end_turn' }, processed_at: at(n) });
  const warm = [...ran, idle(5), { ...running, id: 'sevt_7', processed_at: at(8) }];
  assert.equal(line(warm, { now: T0 + 40_000, lastFrameAt: T0 + 8_000 }).note, null, 'a tool ran half a minute ago: the container is up');
  const later = [...ran, idle(5), { ...running, id: 'sevt_8', processed_at: at(1000) }];
  assert.equal(line(later, { now: T0 + 1_020_000, lastFrameAt: T0 + 1_000_000 }).note, note, 'the container is replaced after 900 idle seconds');
});

test('elapsed time and token counts are short', () => {
  assert.deepEqual([0, 9_999, 59_000, 60_000, 72_500, 3_600_000].map(formatElapsed), ['0s', '9s', '59s', '1m 0s', '1m 12s', '60m 0s']);
  assert.equal(formatElapsed(-5_000), '0s', 'a clock that runs behind the server shows no negative time');
  assert.deepEqual([0, 999, 1_000, 1_249, 12_345, 1_500_000].map(formatTokens), ['0', '999', '1.0k', '1.2k', '12.3k', '1500.0k']);
});

test('the line follows the language', (context) => {
  setLang('ko');
  context.after(() => setLang('en'));
  assert.deepEqual(line([running, bash]), { text: 'Bash 실행 중…', detail: '12s · esc로 중단', note: null });
});

test('the status line draws the mark, the words and the detail in brackets, or nothing', () => {
  const render = (props) => renderToStaticMarkup(createElement(StatusLine, { quiet: { current: null }, ...props }));
  assert.equal(render({ state: initialState(), link: 'connected' }), '');
  const html = render({ state: fromEvents([{ ...running, processed_at: new Date().toISOString() }, bash]), link: 'connected' });
  assert.match(textOf(html), /^✶\s*Running Bash…\s*\(\d+s · esc to interrupt\)$/);
  assert.match(html, /role="status"[^>]*>Running Bash…</, 'only the words are announced, not every second');
  assert.doesNotMatch(html, / style=/);
  assert.match(textOf(render({ state: initialState(), link: 'reconnecting' })), /^✶\s*Reconnecting…$/);
});
