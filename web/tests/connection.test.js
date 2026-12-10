import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnection } from '../ui/connection.js';
import { fromEvents, initialState, reduce } from '../ui/state.js';

const turn = () => new Promise((resolve) => setImmediate(resolve));
const at = (seconds) => new Date(Date.UTC(2026, 11, 10, 9, 0, seconds)).toISOString();
const user = (n) => ({ id: `sevt_${n}`, type: 'user.message', content: [{ type: 'text', text: `question ${n}` }], processed_at: at(n) });
const agent = (n) => ({ id: `sevt_${n}`, type: 'agent.message', content: [{ type: 'text', text: `answer ${n}` }], processed_at: at(n) });

// A connection whose stream, event list, timers, clock and network the test drives by hand.
function harness(options = {}) {
  const h = {
    calls: [], // 'open' and 'list' in the order they happened
    streams: [], // { handlers, closed }
    lists: [], // { resolve(events), reject(error) } per getEvents call
    timers: new Map(),
    frames: [],
    statuses: [],
    fatal: [],
    online: true,
    time: 0,
    listener: null,
  };
  let nextTimer = 1;
  h.connection = createConnection({
    sessionId: 'sesn_1',
    openStream(id, handlers) {
      h.calls.push('open');
      const stream = { id, handlers, closed: false, close: () => (stream.closed = true) };
      h.streams.push(stream);
      return stream;
    },
    getEvents(id) {
      h.calls.push('list');
      return new Promise((resolve, reject) => h.lists.push({ id, resolve, reject }));
    },
    onFrame: (frame) => h.frames.push(frame),
    onStatus: (status) => h.statuses.push(status),
    onFatal: (code) => h.fatal.push(code),
    signals: {
      isOnline: () => h.online,
      subscribe(listener) {
        h.listener = listener;
        return () => (h.listener = null);
      },
    },
    setTimer(run, ms) {
      h.timers.set(nextTimer, { run, ms });
      return nextTimer++;
    },
    clearTimer: (id) => h.timers.delete(id),
    now: () => h.time,
    ...options,
  });
  h.stream = () => h.streams.at(-1);
  h.waits = () => [...h.timers.values()].map((timer) => timer.ms);
  // runs the timer with this delay
  h.fire = (ms) => {
    const found = [...h.timers].find(([, timer]) => timer.ms === ms);
    assert.ok(found, `no timer of ${ms} ms among ${h.waits()}`);
    h.timers.delete(found[0]);
    found[1].run();
  };
  // the stream says it is ready and the list that follows answers with these events
  h.ready = async (events = []) => {
    h.stream().handlers.onReady();
    h.lists.at(-1).resolve(events);
    await turn();
  };
  return h;
}

test('start opens the stream before listing events, and lists once the stream is ready', async () => {
  const h = harness();
  h.connection.start();
  assert.deepEqual(h.calls, ['open']);
  await turn();
  assert.deepEqual(h.calls, ['open'], 'no list while the upstream stream is still opening');
  h.stream().handlers.onReady();
  assert.deepEqual(h.calls, ['open', 'list']);
  assert.equal(h.lists[0].id, 'sesn_1');
  assert.deepEqual(h.statuses, []);
  h.lists[0].resolve([]);
  await turn();
  assert.deepEqual(h.statuses, ['connected']);
});

test('frames from the list and the stream both reach onFrame', async () => {
  const h = harness();
  h.connection.start();
  await h.ready([user(1), agent(2)]);
  h.stream().handlers.onFrame(user(3));
  assert.deepEqual(h.frames.map((frame) => frame.id), ['sevt_1', 'sevt_2', 'sevt_3']);
});

test('the list can be handed on in one piece', async () => {
  const batches = [];
  const h = harness({ onEvents: (events) => batches.push(events.map((event) => event.id)) });
  h.connection.start();
  await h.ready([user(1), agent(2)]);
  h.stream().handlers.onFrame(user(3));
  assert.deepEqual(batches, [['sevt_1', 'sevt_2']]);
  assert.deepEqual(h.frames.map((frame) => frame.id), ['sevt_3']);
});

test('frames that arrive before the list wait for it, so the order is the order of the events', async () => {
  const h = harness();
  h.connection.start();
  h.stream().handlers.onReady();
  h.stream().handlers.onFrame(user(3));
  assert.deepEqual(h.frames, []);
  h.lists[0].resolve([user(1), agent(2)]);
  await turn();
  assert.deepEqual(h.frames.map((frame) => frame.id), ['sevt_1', 'sevt_2', 'sevt_3']);
  assert.deepEqual(h.statuses, ['connected']);
});

test('reconnects after an end event and lists events again', async () => {
  const h = harness();
  h.connection.start();
  await h.ready([user(1)]);
  h.stream().handlers.onEnd({ reason: 'error', code: 'upstream_error' });
  assert.equal(h.streams[0].closed, true);
  assert.deepEqual(h.statuses, ['connected', 'reconnecting']);
  assert.deepEqual(h.waits(), [1000]);
  h.fire(1000);
  assert.deepEqual(h.calls, ['open', 'list', 'open']);
  await h.ready([user(1), agent(2)]);
  assert.deepEqual(h.calls, ['open', 'list', 'open', 'list']);
  assert.deepEqual(h.statuses, ['connected', 'reconnecting', 'connected']);
  assert.deepEqual(h.frames.map((frame) => frame.id), ['sevt_1', 'sevt_1', 'sevt_2']); // the reducer drops the repeat
});

test('a stream that ends in the ordinary way is opened again without a word', async () => {
  const h = harness();
  h.connection.start();
  await h.ready([]);
  h.time = 600_000; // CMA closes a stream that was quiet for ten minutes
  h.stream().handlers.onEnd({ reason: 'done' });
  assert.deepEqual(h.statuses, ['connected']);
  h.fire(1000);
  await h.ready([]);
  assert.deepEqual(h.calls, ['open', 'list', 'open', 'list']);
  assert.deepEqual(h.statuses, ['connected', 'connected']);
});

test('events that arrived while disconnected appear exactly once after reconnect', async () => {
  let state = initialState();
  const h = harness({ onFrame: (frame) => (state = reduce(state, frame)) });
  h.connection.start();
  await h.ready([user(1), agent(2)]);
  h.stream().handlers.onFrame(user(3)); // seen live
  h.stream().handlers.onError(); // the connection drops; 4 and 5 happen meanwhile
  h.fire(1000);
  h.stream().handlers.onReady();
  h.stream().handlers.onFrame(user(7)); // live again, before the list has answered
  h.stream().handlers.onFrame(agent(6)); // a late frame of an event the list also has
  h.lists.at(-1).resolve([user(1), agent(2), user(3), agent(4), user(5), agent(6)]);
  await turn();
  h.stream().handlers.onFrame(agent(8));
  const all = [user(1), agent(2), user(3), agent(4), user(5), agent(6), user(7), agent(8)];
  assert.deepEqual(state.rows.map((row) => row.id), all.map((event) => event.id));
  assert.deepEqual(state.rows, fromEvents(all).rows);
});

test('backoff grows 1s, 2s, 4s and stops at 15s', async () => {
  const h = harness();
  h.connection.start();
  const waits = [];
  for (let i = 0; i < 7; i += 1) {
    h.stream().handlers.onError();
    waits.push(...h.waits());
    h.fire(h.waits()[0]);
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  assert.equal(h.streams.length, 8);
});

test('the delay starts over after a connection that held, not after one that dropped at once', async () => {
  const h = harness();
  h.connection.start();
  h.stream().handlers.onError();
  h.fire(1000);
  await h.ready([]); // connected at time 0
  h.time = 2_000;
  h.stream().handlers.onError(); // dropped after two seconds: the delay keeps growing
  assert.deepEqual(h.waits(), [2000]);
  h.fire(2000);
  await h.ready([]);
  h.time = 2_000 + 30_000;
  h.stream().handlers.onError(); // this one held for half a minute
  assert.deepEqual(h.waits(), [1000]);
});

test('offline status while navigator.onLine is false; reconnects on online', async () => {
  const h = harness();
  h.connection.start();
  await h.ready([]);
  h.online = false;
  h.stream().handlers.onError();
  assert.deepEqual(h.statuses, ['connected', 'offline']);
  assert.deepEqual(h.waits(), [], 'no retry timer while there is no network');
  h.online = true;
  h.listener('online');
  assert.deepEqual(h.calls, ['open', 'list', 'open']);
  await h.ready([]);
  assert.deepEqual(h.statuses, ['connected', 'offline', 'connected']);
});

test('going offline closes the stream at once; starting offline waits for the network', async () => {
  const h = harness();
  h.online = false;
  h.connection.start();
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.statuses, ['offline']);
  h.online = true;
  h.listener('online');
  await h.ready([]);
  h.online = false;
  h.listener('offline');
  assert.equal(h.stream().closed, true);
  assert.deepEqual(h.statuses, ['offline', 'connected', 'offline']);
});

test('coming back to the page opens a new stream and lists again', async () => {
  const h = harness();
  h.connection.start();
  await h.ready([user(1)]);
  h.listener('resume');
  assert.equal(h.streams[0].closed, true);
  assert.deepEqual(h.calls, ['open', 'list', 'open']);
  await h.ready([user(1), agent(2)]);
  assert.deepEqual(h.statuses, ['connected', 'connected']);
  assert.deepEqual(h.frames.map((frame) => frame.id), ['sevt_1', 'sevt_1', 'sevt_2']);
});

test('stop closes the stream and cancels the pending retry', async () => {
  const h = harness();
  h.connection.start();
  await h.ready([]);
  h.stream().handlers.onError();
  assert.deepEqual(h.waits(), [1000]);
  h.connection.stop();
  assert.deepEqual(h.waits(), []);
  assert.equal(h.listener, null);

  const open = harness();
  open.connection.start();
  open.stream().handlers.onReady();
  open.connection.stop();
  assert.equal(open.stream().closed, true);
  open.lists[0].resolve([user(1)]); // an answer that comes after the stop
  open.stream().handlers.onFrame(user(2));
  open.stream().handlers.onError();
  await turn();
  assert.deepEqual(open.frames, []);
  assert.deepEqual(open.statuses, []);
  assert.deepEqual(open.waits(), []);
});

test('a session that is gone ends the connection and is reported, with no retry', async () => {
  const ended = harness();
  ended.connection.start();
  ended.stream().handlers.onEnd({ reason: 'error', code: 'not_found' });
  assert.deepEqual(ended.fatal, ['not_found']);
  assert.deepEqual(ended.waits(), []);
  assert.deepEqual(ended.statuses, []);

  const listed = harness();
  listed.connection.start();
  listed.stream().handlers.onReady();
  listed.lists[0].reject(Object.assign(new Error('unauthorized'), { code: 'unauthorized' }));
  await turn();
  assert.deepEqual(listed.fatal, ['unauthorized']);
  assert.equal(listed.stream().closed, true);
  assert.deepEqual(listed.waits(), []);
});

test('a list that fails is tried again like a dropped stream', async () => {
  const h = harness();
  h.connection.start();
  h.stream().handlers.onReady();
  h.lists[0].reject(Object.assign(new Error('network'), { code: 'network' }));
  await turn();
  assert.equal(h.stream().closed, true);
  assert.deepEqual(h.statuses, ['reconnecting']);
  assert.deepEqual(h.waits(), [1000]);
});

test('the answer of an earlier attempt is dropped', async () => {
  const h = harness();
  h.connection.start();
  h.stream().handlers.onReady();
  h.stream().handlers.onError(); // drops while the list is on its way
  h.fire(1000);
  h.lists[0].resolve([user(1)]); // the first attempt's list answers late
  await turn();
  assert.deepEqual(h.frames, []);
  assert.deepEqual(h.statuses, ['reconnecting']);
  await h.ready([user(1), agent(2)]);
  assert.deepEqual(h.frames.map((frame) => frame.id), ['sevt_1', 'sevt_2']);
});

test('when ready does not come, the events are listed after a wait, and again once it comes', async () => {
  const h = harness({ readyWaitMs: 3000 });
  h.connection.start();
  assert.deepEqual(h.waits(), [3000]);
  h.fire(3000);
  assert.deepEqual(h.calls, ['open', 'list']);
  h.lists[0].resolve([user(1)]);
  await turn();
  assert.deepEqual(h.statuses, ['connected']);
  h.stream().handlers.onFrame(agent(2)); // already live
  await h.ready([user(1), agent(2), user(3)]); // ready after all: what the gap held is listed
  assert.deepEqual(h.calls, ['open', 'list', 'list']);
  assert.deepEqual(h.frames.map((frame) => frame.id), ['sevt_1', 'sevt_2', 'sevt_1', 'sevt_2', 'sevt_3']);
  assert.deepEqual(h.statuses, ['connected']);
});
