// Relays the frames of one CMA event stream to a browser as server-sent events.
import { once } from 'node:events';
import { publicCode, publicEvent, STREAM_READY } from './cma.js';

// `no-transform` and `X-Accel-Buffering` keep a proxy from buffering or compressing the stream.
const HEADERS = { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' };

// Writes `: connected`, a `ready` event once the upstream stream is open (the browser lists
// the earlier events after it), one `message` event per frame, a `: keepalive` comment every
// keepaliveMs, and an `end` event when the upstream finishes or fails. `signal` aborts when
// the client is gone: nothing is written after that. Never throws; the result says how the
// relay ended: { reason: 'done' | 'aborted' } or { reason: 'error', error }.
export async function relayStream({ res, frames, keepaliveMs = 10_000, signal }) {
  const open = () => !signal?.aborted && !res.writableEnded && !res.destroyed;

  // False when the client is gone. A slow client is waited for, so the buffer stays small.
  async function write(chunk) {
    if (!open()) return false;
    if (res.write(chunk)) return true;
    try {
      await once(res, 'drain', { signal });
    } catch {
      return false;
    }
    return open();
  }

  res.writeHead(200, HEADERS);
  const keepalive = setInterval(() => {
    if (open() && !res.writableNeedDrain) res.write(': keepalive\n\n');
  }, keepaliveMs);
  keepalive.unref?.();

  let outcome = { reason: 'done' };
  try {
    await write(': connected\n\n');
    for await (const frame of frames) {
      const chunk = frame === STREAM_READY ? 'event: ready\ndata: {}\n\n' : `event: message\ndata: ${JSON.stringify(publicEvent(frame))}\n\n`;
      if (!(await write(chunk))) break;
    }
  } catch (error) {
    outcome = { reason: 'error', error };
  } finally {
    clearInterval(keepalive);
  }

  if (!open()) return { reason: 'aborted' };
  const data = outcome.reason === 'error' ? { reason: 'error', code: publicCode(outcome.error) } : { reason: 'done' };
  res.write(`event: end\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
  return outcome;
}
