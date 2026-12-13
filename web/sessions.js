// Session API routes: the owner check, the daily limit and the calls that drive one CMA session.
import { pipeline } from 'node:stream/promises';
import { ASKABLE, MODELS, MODES, modelByKey, toolsForMode } from './modes.js';
import { kstDay } from './store.js';
import { publicEvent } from './cma.js';
import { relayStream } from './stream.js';
import { safeKey, uploadKey } from './files.js';
import { CUSTOM_TOOL_NAMES, PLAN_TOOL, customResult, messageContent, planGoAhead } from './tools.js';

const DEFAULT_TITLE = 'New session';
const MAX_TITLE = 200;
const AUTO_TITLE = 60;
const MAX_TEXT = 100_000;
const MAX_DENY_MESSAGE = 2_000;
const MAX_ID = 200;

// What one message may carry besides its text. CMA takes a request of about 2 MiB, so the
// images of one message share 1.5 million base64 characters; the screen shrinks a larger
// picture before it sends it.
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGES = 4;
const MAX_IMAGE_CHARS = 1_500_000;
const MESSAGE_BODY_LIMIT = 2 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const UPLOAD_LIMIT = 10 * 1024 * 1024;

// The images of a message as `{ mediaType, data }`, or null when the list is not valid.
function imagesOf(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_IMAGES) return null;
  let chars = 0;
  for (const image of value) {
    const data = image?.data;
    if (!IMAGE_TYPES.includes(image?.mediaType) || typeof data !== 'string' || data === '') return null;
    chars += data.length;
    if (chars > MAX_IMAGE_CHARS || data.length % 4 !== 0 || !BASE64.test(data)) return null;
  }
  return value.map(({ mediaType, data }) => ({ mediaType, data }));
}

// The first `max` characters, never half of a surrogate pair.
const cut = (text, max) => Array.from(text).slice(0, max).join('');

// CMA answers 400 to a tools update while the session runs.
const isRunningRefusal = (error) => error?.name === 'CmaError' && error.code === 'invalid' && /session is running/i.test(error.message);

// `memory` (memory.js) gives each new session the memory store of its user; without it
// sessions have no memory across sessions.
export function registerSessionRoutes(router, { config, store, cma, files, memory = null, now = Date.now, log }) {
  const uploadLimit = config.uploadLimitBytes ?? UPLOAD_LIMIT;
  // Every route of one session starts here: a session that is not the caller's answers 404
  // before any call to CMA.
  const owned = (handler) => async (ctx) => {
    const record = await store.getSession(ctx.user.sub, ctx.params.id);
    if (!record) return ctx.error('not_found');
    return handler(ctx, record);
  };

  router.get('/api/config', async (ctx) => {
    const models = MODELS.filter((model) => config.allowedModels.includes(model.key));
    const preset = models.find((model) => model.default) ?? models[0];
    ctx.json(200, {
      models: models.map((model) => ({ key: model.key, label: model.label, default: model === preset })),
      modes: MODES.filter((mode) => config.allowedModes.includes(mode)),
      askable: ASKABLE,
      mcp: [{ name: 'seoul' }, { name: 'web' }],
      regions: { app: config.region, webSearch: config.webSearchRegion },
      attach: { images: MAX_IMAGES, imageChars: MAX_IMAGE_CHARS, uploadBytes: files?.put ? uploadLimit : 0 },
      memory: Boolean(memory),
    });
  });

  router.get('/api/sessions', async (ctx) => {
    const sessions = await store.listSessions(ctx.user.sub);
    ctx.json(200, { sessions: sessions.map(({ id, title, model, mode, createdAt }) => ({ id, title, model, mode, createdAt })) });
  });

  router.post('/api/sessions', async (ctx) => {
    const { model, mode, title } = ctx.body;
    const chosen = typeof model === 'string' && config.allowedModels.includes(model) ? modelByKey(model) : undefined;
    if (!chosen || !config.allowedModes.includes(mode) || (title !== undefined && typeof title !== 'string')) return ctx.error('invalid_request');
    if (!(await store.takeDailySlot(ctx.user.sub, kstDay(now()), config.dailySessionLimit))) return ctx.error('daily_limit');

    const name = cut(title?.trim() || DEFAULT_TITLE, MAX_TITLE);
    const params = { model: chosen.id, tools: toolsForMode(mode), title: name };
    let memoryStoreId = memory ? await memory.forSession(ctx.user.sub) : null;
    let id;
    try {
      ({ id } = await cma.createSession({ ...params, memoryStoreId }));
    } catch (error) {
      // CMA refuses a session that names a store it no longer has. If the store on record
      // is gone (deleted outside the app), the user gets a new one and the session is made
      // once more; any other refusal is passed on.
      const gone = memoryStoreId && error?.name === 'CmaError' && error.code === 'not_found' && (await memory.forgetIfGone(ctx.user.sub, memoryStoreId));
      if (!gone) throw error;
      memoryStoreId = await memory.forSession(ctx.user.sub);
      ({ id } = await cma.createSession({ ...params, memoryStoreId }));
    }
    try {
      await store.putSession(ctx.user.sub, { id, title: name, model: chosen.key, mode, createdAt: new Date(now()).toISOString() });
    } catch (error) {
      // without its owner record nobody could list or delete the session
      await cma.deleteSession(id).catch(() => {});
      throw error;
    }
    return ctx.json(201, { id, model: chosen.key, mode, title: name, memory: Boolean(memoryStoreId) });
  });

  router.get('/api/sessions/:id', owned(async (ctx, record) => {
    // only the status leaves the server: the session object names the runtime and the role
    const { status } = await cma.getSession(record.id);
    ctx.json(200, { id: record.id, title: record.title, model: record.model, mode: record.mode, allowTools: record.allowTools, status });
  }));

  router.get('/api/sessions/:id/events', owned(async (ctx, record) => {
    ctx.json(200, { events: (await cma.listEvents(record.id)).map(publicEvent) });
  }));

  // Live events from now on (CMA does not replay): the screen loads the history first.
  router.get('/api/sessions/:id/stream', owned(async (ctx, record) => {
    const controller = new AbortController();
    // fires when the browser disconnects, and after a normal end
    ctx.res.on('close', () => controller.abort());
    ctx.streams.add(ctx.res);
    const frames = cma.stream(record.id, { signal: controller.signal });
    const outcome = await relayStream({ res: ctx.res, frames, signal: controller.signal });
    if (outcome.reason === 'error') log?.warn('stream_failed', { session: record.id, error: outcome.error });
  }));

  // Applies a pending "don't ask again" before the next message. A running session refuses
  // the update: the message still goes out and the flag stays set for the message after it.
  async function applyTools(user, record) {
    try {
      await cma.updateTools(record.id, toolsForMode(record.mode, record.allowTools));
    } catch (error) {
      if (!isRunningRefusal(error)) throw error;
      log?.warn('tools_update_deferred', { session: record.id });
      return;
    }
    await store.updateSession(user, record.id, { toolsDirty: false });
  }

  // The agent learns of plan mode from a block added to each message sent in that mode, and
  // once more from the first message after the user turned it off (tools.js). `planTold`
  // remembers that the agent has heard of plan mode and not yet that it is over.
  router.post('/api/sessions/:id/messages', owned(async (ctx, record) => {
    const { text } = ctx.body;
    const images = imagesOf(ctx.body.images);
    if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_TEXT || !images) return ctx.error('invalid_request');
    if (record.toolsDirty) await applyTools(ctx.user.sub, record);
    const plan = record.mode === 'plan';
    await cma.send(record.id, { type: 'user.message', content: messageContent({ text, images, plan, planLeft: record.planTold && !plan }) });
    // the message is out: a failed update of the record must not make the client send it again
    const patch = {};
    if (record.planTold !== plan) patch.planTold = plan;
    if (record.title === DEFAULT_TITLE) patch.title = cut(text.trim().replace(/\s+/g, ' '), AUTO_TITLE);
    if (Object.keys(patch).length) {
      await store.updateSession(ctx.user.sub, record.id, patch).catch((error) => log?.warn('record_update_failed', { session: record.id, error }));
    }
    return ctx.json(202, {});
  }), { limit: MESSAGE_BODY_LIMIT });

  // The answer to a call of one of the custom tools (tools.js). Approving a plan is also a
  // change of mode: the writing tools come back before the agent reads the approval.
  router.post('/api/sessions/:id/custom', owned(async (ctx, record) => {
    const { toolUseId, name, answer = {} } = ctx.body;
    const valid = typeof toolUseId === 'string' && toolUseId !== '' && toolUseId.length <= MAX_ID
      && CUSTOM_TOOL_NAMES.includes(name)
      && answer !== null && typeof answer === 'object' && !Array.isArray(answer);
    const result = valid ? customResult(name, answer) : null;
    if (!result) return ctx.error('invalid_request');

    let { mode } = record;
    const approved = name === PLAN_TOOL && answer.approve === true;
    if (approved) {
      mode = answer.mode;
      if (mode === 'plan' || !config.allowedModes.includes(mode)) return ctx.error('invalid_request');
      try {
        await cma.updateTools(record.id, toolsForMode(mode, record.allowTools));
      } catch (error) {
        if (isRunningRefusal(error)) return ctx.error('session_running');
        throw error;
      }
      // the go-ahead below says that plan mode is off, so the next message need not
      await store.updateSession(ctx.user.sub, record.id, { mode, toolsDirty: false, planTold: false });
    }
    await cma.send(record.id, { type: 'user.custom_tool_result', custom_tool_use_id: toolUseId, ...result });
    if (approved) {
      // The auto policy takes the user's word from a message, not from a tool result
      // (tools.js, PLAN_GO_AHEAD). CMA queues this one behind the agent's short reply.
      try {
        await cma.send(record.id, planGoAhead());
      } catch (error) {
        // the result is out and the go-ahead is not: the next message of the user says it
        await store.updateSession(ctx.user.sub, record.id, { planTold: true }).catch((failure) => log?.warn('record_update_failed', { session: record.id, error: failure }));
        throw error;
      }
    }
    return ctx.json(202, { mode });
  }));

  // The name in the session list. CMA keeps the title the session was made with.
  router.post('/api/sessions/:id/title', owned(async (ctx, record) => {
    const { title } = ctx.body;
    if (typeof title !== 'string' || title.trim() === '') return ctx.error('invalid_request');
    const name = cut(title.trim().replace(/\s+/g, ' '), MAX_TITLE);
    await store.updateSession(ctx.user.sub, record.id, { title: name });
    return ctx.json(200, { title: name });
  }));

  router.post('/api/sessions/:id/confirm', owned(async (ctx, record) => {
    const { toolUseId, result, denyMessage, remember } = ctx.body;
    const valid = typeof toolUseId === 'string' && toolUseId !== '' && toolUseId.length <= MAX_ID
      && (result === 'allow' || result === 'deny')
      && (denyMessage === undefined || (typeof denyMessage === 'string' && denyMessage.length <= MAX_DENY_MESSAGE))
      && (remember === undefined || (result === 'allow' && ASKABLE.includes(remember)));
    if (!valid) return ctx.error('invalid_request');

    if (remember !== undefined) {
      const allowTools = [...new Set([...record.allowTools, remember])];
      await store.updateSession(ctx.user.sub, record.id, { allowTools, toolsDirty: true });
    }
    const event = { type: 'user.tool_confirmation', tool_use_id: toolUseId, result };
    if (result === 'deny' && denyMessage) event.deny_message = denyMessage;
    await cma.send(record.id, event);
    return ctx.json(202, {});
  }));

  router.post('/api/sessions/:id/interrupt', owned(async (ctx, record) => {
    await cma.send(record.id, { type: 'user.interrupt' });
    ctx.json(202, {});
  }));

  router.post('/api/sessions/:id/mode', owned(async (ctx, record) => {
    const { mode } = ctx.body;
    if (!config.allowedModes.includes(mode)) return ctx.error('invalid_request');
    if ((await cma.getSession(record.id)).status === 'running') return ctx.error('session_running');
    try {
      await cma.updateTools(record.id, toolsForMode(mode, record.allowTools));
    } catch (error) {
      // the session started running between the two calls
      if (isRunningRefusal(error)) return ctx.error('session_running');
      throw error;
    }
    await store.updateSession(ctx.user.sub, record.id, { mode, toolsDirty: false });
    return ctx.json(200, { mode });
  }));

  if (files) {
    // S3 trouble is the server's, not the user's
    const failed = (ctx, record, error) => {
      log?.warn('s3_error', { session: record.id, error });
      return ctx.error('upstream_error');
    };

    router.get('/api/sessions/:id/files', owned(async (ctx, record) => {
      let list;
      try {
        list = await files.list(record.id);
      } catch (error) {
        return failed(ctx, record, error);
      }
      return ctx.json(200, { files: list });
    }));

    router.get('/api/sessions/:id/files/*', owned(async (ctx, record) => {
      const path = ctx.params['*'];
      if (!safeKey(record.id, path)) return ctx.error('invalid_request');
      let file;
      try {
        file = await files.open(record.id, path);
      } catch (error) {
        return failed(ctx, record, error);
      }
      if (!file) return ctx.error('not_found');
      const headers = { 'Content-Type': file.contentType, 'Content-Disposition': file.disposition };
      if (Number.isFinite(file.size)) headers['Content-Length'] = file.size;
      ctx.res.writeHead(200, headers);
      // a client that leaves, or S3 failing halfway, ends the response: both streams are destroyed
      await pipeline(file.body, ctx.res).catch(() => {});
      return undefined;
    }));
  }

  if (files?.put) {
    // A file for the agent: it appears under /mnt/outputs/uploads of the session.
    router.put('/api/sessions/:id/uploads/:name', owned(async (ctx, record) => {
      if (!uploadKey(record.id, ctx.params.name) || ctx.body.length === 0) return ctx.error('invalid_request');
      let saved;
      try {
        saved = await files.put(record.id, ctx.params.name, ctx.body);
      } catch (error) {
        log?.warn('s3_error', { session: record.id, error });
        return ctx.error('upstream_error');
      }
      return ctx.json(201, saved);
    }), { body: 'raw', limit: uploadLimit });
  }

  router.delete('/api/sessions/:id', owned(async (ctx, record) => {
    await cma.deleteSession(record.id);
    await store.deleteSession(ctx.user.sub, record.id);
    ctx.empty();
  }));
}
