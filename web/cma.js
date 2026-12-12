// The calls CMA Desk makes to Claude Managed Agents on Amazon Bedrock, behind one object.
// Call shapes are the ones recorded in docs/verification/phase1.md.

export class CmaError extends Error {
  constructor(code, status, message, options) {
    super(message, options);
    this.name = 'CmaError';
    this.code = code;
    this.status = status;
  }
}

// The first frame of a stream: the upstream stream is open, so events from now on arrive.
// CMA does not replay, so a reader lists the earlier events after this frame, not before.
export const STREAM_READY = Object.freeze({ type: 'stream.ready' });

const hasImageData = (block) => block?.type === 'image' && block.source && 'data' in block.source;

// An event as the browser may see it. `sent_by` names the caller's role (ARN and unique ID)
// and is left out; no other field of an event carries an identifier of the account. The
// bytes of an image the user sent are left out as well: CMA echoes them in every listing,
// and the screen shows only that an image was attached.
export function publicEvent(event) {
  if (!event || typeof event !== 'object') return event;
  const images = Array.isArray(event.content) && event.content.some(hasImageData);
  if (!('sent_by' in event) && !images) return event;
  const { sent_by: _sender, ...rest } = event;
  if (images) {
    rest.content = event.content.map((block) => {
      if (!hasImageData(block)) return block;
      const { data: _bytes, ...source } = block.source;
      return { ...block, source };
    });
  }
  return rest;
}

// CmaError.code -> the error code a browser sees. A 403 from CMA means the server's own
// role lacks a permission, which is not the user's doing: it shows as an upstream error.
const PUBLIC_CODES = { not_found: 'not_found', rate_limited: 'rate_limited', invalid: 'invalid_request', forbidden: 'upstream_error', upstream: 'upstream_error' };
export const publicCode = (error) => (error?.name === 'CmaError' && PUBLIC_CODES[error.code]) || 'upstream_error';

const CODES = new Map([
  [404, 'not_found'],
  [429, 'rate_limited'],
  [529, 'rate_limited'],
  [400, 'invalid'],
  [413, 'invalid'],
  [401, 'forbidden'],
  [403, 'forbidden'],
]);

// Account IDs do not belong in a message that can reach a log line or a browser.
const scrub = (text) => String(text).replace(/(^|[^0-9])[0-9]{12}(?=[^0-9]|$)/g, '$1<account>');

export function mapError(err) {
  if (err instanceof CmaError) return err;
  const status = Number.isInteger(err?.status) ? err.status : 502;
  return new CmaError(CODES.get(status) ?? 'upstream', status, scrub(err?.message ?? err), { cause: err });
}

const NO_RETRY = { maxRetries: 0 };
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const DELETE_WAIT_MS = 10000;
const DELETE_POLL_MS = 500;

export function createCma({ client, agentId, runtimeArn, bucket, region, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now }) {
  const sessions = client.beta.sessions;
  const call = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      throw mapError(error);
    }
  };

  async function send(id, event) {
    await call(() => sessions.events.send(id, { events: [event] }, NO_RETRY));
  }

  return {
    // Not retried: a retry after a lost response would leave a second session behind.
    async createSession({ model, tools, title }) {
      const session = await call(() => sessions.create({
        agent: { type: 'agent_with_overrides', id: agentId, model, tools },
        environment_id: runtimeArn,
        title,
        resources: [{
          type: 's3_mount',
          s3_uri: `s3://${bucket}/outputs/{session_id}/`,
          region,
          mount_path: '/mnt/outputs',
          mount_as: 'read_write',
          is_output: true,
        }],
      }, NO_RETRY));
      return { id: session.id, status: session.status };
    },

    getSession(id) {
      return call(() => sessions.retrieve(id));
    },

    // Full replacement of the session's tools. Refused with 400 while the session runs.
    async updateTools(id, tools) {
      await call(() => sessions.update(id, { agent: { tools } }));
    },

    // A running session is interrupted first and given up to 10 seconds to stop.
    async deleteSession(id) {
      let session;
      try {
        session = await call(() => sessions.retrieve(id));
      } catch (error) {
        if (error.code === 'not_found') return;
        throw error;
      }
      if (session.status === 'running') {
        await send(id, { type: 'user.interrupt' });
        const deadline = now() + DELETE_WAIT_MS;
        while (now() < deadline) {
          session = await call(() => sessions.retrieve(id));
          if (session.status !== 'running') break;
          await sleep(DELETE_POLL_MS);
        }
      }
      await call(() => sessions.delete(id));
    },

    send,

    // Every event of the session, oldest first.
    async listEvents(id) {
      const events = [];
      let page;
      for (let count = 0; count < MAX_PAGES; count += 1) {
        const params = { limit: PAGE_SIZE, order: 'asc' };
        if (page) params.page = page;
        const result = await call(() => sessions.events.list(id, params));
        events.push(...result.data);
        if (!result.next_page) return events;
        page = result.next_page;
      }
      throw new CmaError('upstream', 502, `session has more than ${MAX_PAGES * PAGE_SIZE} events`);
    },

    // STREAM_READY once the upstream is open, then events from now on, with partial text of
    // agent messages. Past events come from listEvents.
    async *stream(id, { signal } = {}) {
      try {
        const upstream = await sessions.events.stream(id, { event_deltas: ['agent.message'] }, { signal });
        yield STREAM_READY;
        for await (const frame of upstream) yield frame;
      } catch (error) {
        if (signal?.aborted) return;
        throw mapError(error);
      }
    },
  };
}
