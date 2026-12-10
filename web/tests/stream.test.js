import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { relayStream } from '../stream.js';
import { CmaError, STREAM_READY } from '../cma.js';
import { withSession } from './helpers/session-server.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const turns = (n = 5) => new Promise((resolve) => { let left = n; const step = () => ((left -= 1) > 0 ? setImmediate(step) : resolve()); setImmediate(step); });

function fakeRes({ full = [] } = {}) {
  const res = new EventEmitter();
  Object.assign(res, {
    chunks: [], status: null, headers: null, writableEnded: false, destroyed: false, writableNeedDrain: false,
    writeHead(status, headers) { res.status = status; res.headers = headers; },
    // `full` lists the write calls (0-based) after which the buffer counts as full
    write(chunk) {
      const index = res.chunks.push(chunk) - 1;
      if (!full.includes(index)) return true;
      res.writableNeedDrain = true;
      return false;
    },
    end() { res.writableEnded = true; res.emit('close'); },
    drain() { res.writableNeedDrain = false; res.emit('drain'); },
    text: () => res.chunks.join(''),
  });
  return res;
}

async function* from(frames, { fail } = {}) {
  for (const frame of frames) yield frame;
  if (fail) throw fail;
}

// frames that never come until the signal aborts (or the gate opens)
function quiet(signal) {
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  signal?.addEventListener('abort', () => open());
  return { open, frames: (async function* () { await gate; })() };
}

const messages = (text) => text.split('\n\n').filter((block) => block.startsWith('event: message\n')).map((block) => JSON.parse(block.slice('event: message\ndata: '.length)));

test('relays each frame as one message event with single-line JSON', async () => {
  const frames = [
    { id: 'sevt_1', type: 'agent.message', content: [{ type: 'text', text: '첫 줄\n둘째 줄\r\n\n끝' }] },
    { type: 'event_delta', event_id: 'sevt_2', delta: { type: 'content_delta', index: 0, content: { type: 'text', text: 'a' } } },
  ];
  const res = fakeRes();
  await relayStream({ res, frames: from(frames) });
  assert.equal(res.status, 200);
  assert.deepEqual(res.headers, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  assert.equal(res.text(), [
    ': connected\n\n',
    `event: message\ndata: ${JSON.stringify(frames[0])}\n\n`,
    `event: message\ndata: ${JSON.stringify(frames[1])}\n\n`,
    'event: end\ndata: {"reason":"done"}\n\n',
  ].join(''));
  for (const block of res.text().split('\n\n').filter(Boolean)) assert.ok(block.split('\n').length <= 2, block);
  assert.deepEqual(messages(res.text()), frames);
});

test('the ready marker goes out as a ready event, before the frames and not as a message', async () => {
  const frames = [STREAM_READY, { id: 'sevt_1', type: 'session.status_running' }];
  const res = fakeRes();
  await relayStream({ res, frames: from(frames) });
  assert.equal(res.text(), [
    ': connected\n\n',
    'event: ready\ndata: {}\n\n',
    `event: message\ndata: ${JSON.stringify(frames[1])}\n\n`,
    'event: end\ndata: {"reason":"done"}\n\n',
  ].join(''));
  assert.deepEqual(messages(res.text()), [frames[1]]);
});

test('removes sent_by from a relayed frame', async () => {
  const events = fixture('text-turn');
  const sent = events.find((event) => event.type === 'user.message');
  assert.ok(sent.sent_by.arn, 'the fixture carries the caller role');
  const res = fakeRes();
  await relayStream({ res, frames: from(events) });
  assert.equal(res.text().includes('sent_by'), false);
  assert.equal(res.text().includes(sent.sent_by.arn), false);
  assert.equal(res.text().includes(sent.sent_by.role_id), false);
  const relayed = messages(res.text());
  assert.equal(relayed.length, events.length);
  const { sent_by: _sender, ...rest } = sent;
  assert.deepEqual(relayed.find((event) => event.type === 'user.message'), rest);
});

test('writes a keepalive comment while the upstream is quiet', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { open, frames } = quiet();
  const res = fakeRes();
  const done = relayStream({ res, frames, keepaliveMs: 10 });
  await turns();
  assert.equal(res.text(), ': connected\n\n');
  t.mock.timers.tick(9);
  assert.equal(res.text(), ': connected\n\n');
  t.mock.timers.tick(1);
  assert.equal(res.text(), ': connected\n\n: keepalive\n\n');
  t.mock.timers.tick(20);
  assert.equal(res.text(), ': connected\n\n: keepalive\n\n: keepalive\n\n: keepalive\n\n');
  open();
  await done;
  const length = res.chunks.length;
  t.mock.timers.tick(100);
  assert.equal(res.chunks.length, length, 'no keepalive after the end');
});

test('writes an end event when the upstream finishes', async () => {
  const res = fakeRes();
  const outcome = await relayStream({ res, frames: from([]) });
  assert.equal(res.text(), ': connected\n\nevent: end\ndata: {"reason":"done"}\n\n');
  assert.equal(res.writableEnded, true);
  assert.deepEqual(outcome, { reason: 'done' });
});

test('stops without an end event when the signal aborts', async () => {
  const controller = new AbortController();
  const { frames } = quiet(controller.signal);
  const res = fakeRes();
  const done = relayStream({ res, frames, signal: controller.signal });
  await turns();
  res.destroyed = true; // the client went away
  controller.abort();
  assert.deepEqual(await done, { reason: 'aborted' });
  assert.equal(res.text(), ': connected\n\n');
  assert.equal(res.writableEnded, false);
});

test('an upstream error ends the response with an end event, not a crash', async () => {
  const res = fakeRes();
  const fail = new CmaError('rate_limited', 429, 'Too many requests for role arn:aws:iam::...');
  const outcome = await relayStream({ res, frames: from([{ id: 'sevt_1', type: 'session.status_running' }], { fail }) });
  assert.equal(res.text(), ': connected\n\nevent: message\ndata: {"id":"sevt_1","type":"session.status_running"}\n\nevent: end\ndata: {"reason":"error","code":"rate_limited"}\n\n');
  assert.equal(res.writableEnded, true);
  assert.equal(outcome.reason, 'error');
  assert.equal(outcome.error, fail);

  const other = fakeRes();
  await relayStream({ res: other, frames: from([], { fail: new TypeError('socket hang up at 10.0.0.1') }) });
  assert.equal(other.text(), ': connected\n\nevent: end\ndata: {"reason":"error","code":"upstream_error"}\n\n');
});

test('waits for the client to drain before the next frame', async () => {
  const frames = [{ id: 'sevt_1', type: 'a' }, { id: 'sevt_2', type: 'b' }];
  const res = fakeRes({ full: [1] }); // the first message fills the buffer
  const done = relayStream({ res, frames: from(frames), keepaliveMs: 5 });
  await turns();
  assert.equal(res.chunks.length, 2, 'the second frame waits');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(res.chunks.length, 2, 'no keepalive into a full buffer');
  res.drain();
  await done;
  assert.deepEqual(messages(res.text()), frames);
  assert.ok(res.text().endsWith('event: end\ndata: {"reason":"done"}\n\n'));
});

test('a client that goes away while the buffer is full ends the relay', async () => {
  const controller = new AbortController();
  const res = fakeRes({ full: [1] });
  const done = relayStream({ res, frames: from([{ id: 'sevt_1' }, { id: 'sevt_2' }]), signal: controller.signal });
  await turns();
  res.destroyed = true;
  controller.abort();
  assert.deepEqual(await done, { reason: 'aborted' });
  assert.equal(res.chunks.length, 2);
});

// ---------------------------------------------------------------- route

async function readUntil(response, marker, ms = 3000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + ms;
  while (!text.includes(marker) && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return { text, reader };
}

const until = async (check, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  return check();
};

test("stream route answers 404 for another user's session", async (t) => {
  const s = await withSession(t);
  const res = await s.call('bob', 'GET', `/api/sessions/${s.id}/stream`);
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { error: 'not_found' });
  assert.deepEqual(s.cma.calls, []);
});

test('stream route relays the frames of the session as server-sent events', async (t) => {
  const events = fixture('deltas');
  const s = await withSession(t, { stream: () => from(events) });
  const response = await fetch(`${s.base}/api/sessions/${s.id}/stream`, { headers: { cookie: 'u=alice' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(response.headers.get('cache-control'), 'no-store, no-transform');
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const text = await response.text();
  assert.ok(text.startsWith(': connected\n\n'));
  assert.ok(text.endsWith('event: end\ndata: {"reason":"done"}\n\n'));
  assert.equal(messages(text).length, events.length);
  assert.equal(text.includes('sent_by'), false);
  assert.equal(s.cma.calls[0][0], 'stream');
  assert.equal(s.cma.calls[0][1], s.id);
});

test('aborts the upstream when the client disconnects', async (t) => {
  let signal;
  const s = await withSession(t, { stream: (id, options) => { signal = options.signal; return quiet(options.signal).frames; } });
  const client = new AbortController();
  const response = await fetch(`${s.base}/api/sessions/${s.id}/stream`, { headers: { cookie: 'u=alice' }, signal: client.signal });
  const { text } = await readUntil(response, ': connected');
  assert.ok(text.includes(': connected'));
  assert.equal(signal.aborted, false);
  client.abort();
  assert.equal(await until(() => signal.aborted), true);
});

test('an upstream failure is logged and ends the stream with its code', async (t) => {
  const s = await withSession(t, { stream: () => from([], { fail: new CmaError('not_found', 404, 'gone') }) });
  const response = await fetch(`${s.base}/api/sessions/${s.id}/stream`, { headers: { cookie: 'u=alice' } });
  assert.equal(response.status, 200);
  assert.ok((await response.text()).endsWith('event: end\ndata: {"reason":"error","code":"not_found"}\n\n'));
  assert.equal(await until(() => s.logs.some(([event]) => event === 'stream_failed')), true);
});

test('shutdown ends an open stream and aborts its upstream', async (t) => {
  let signal;
  const s = await withSession(t, { stream: (id, options) => { signal = options.signal; return quiet(options.signal).frames; } });
  const response = await fetch(`${s.base}/api/sessions/${s.id}/stream`, { headers: { cookie: 'u=alice' } });
  const { text, reader } = await readUntil(response, ': connected');
  assert.ok(text.includes(': connected'));
  const stopped = s.server.shutdown({ graceMs: 2000 });
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += new TextDecoder().decode(value);
  }
  assert.ok(rest.includes('event: end\n'));
  await stopped;
  assert.equal(await until(() => signal.aborted), true);
});
