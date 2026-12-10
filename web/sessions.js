// Session API routes: the owner check, the daily limit and the calls that drive one CMA session.
import { pipeline } from 'node:stream/promises';
import { ASKABLE, MODELS, MODES, modelByKey, toolsForMode } from './modes.js';
import { kstDay } from './store.js';
import { publicEvent } from './cma.js';
import { relayStream } from './stream.js';
import { safeKey } from './files.js';

const DEFAULT_TITLE = 'New session';
const MAX_TITLE = 200;
const AUTO_TITLE = 60;
const MAX_TEXT = 100_000;
const MAX_DENY_MESSAGE = 2_000;
const MAX_ID = 200;

// The first `max` characters, never half of a surrogate pair.
const cut = (text, max) => Array.from(text).slice(0, max).join('');

// CMA answers 400 to a tools update while the session runs.
const isRunningRefusal = (error) => error?.name === 'CmaError' && error.code === 'invalid' && /session is running/i.test(error.message);

export function registerSessionRoutes(router, { config, store, cma, files, now = Date.now, log }) {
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
    const { id } = await cma.createSession({ model: chosen.id, tools: toolsForMode(mode), title: name });
    try {
      await store.putSession(ctx.user.sub, { id, title: name, model: chosen.key, mode, createdAt: new Date(now()).toISOString() });
    } catch (error) {
      // without its owner record nobody could list or delete the session
      await cma.deleteSession(id).catch(() => {});
      throw error;
    }
    return ctx.json(201, { id, model: chosen.key, mode, title: name });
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

  router.post('/api/sessions/:id/messages', owned(async (ctx, record) => {
    const { text } = ctx.body;
    if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_TEXT) return ctx.error('invalid_request');
    if (record.toolsDirty) await applyTools(ctx.user.sub, record);
    await cma.send(record.id, { type: 'user.message', content: [{ type: 'text', text }] });
    if (record.title === DEFAULT_TITLE) {
      // the message is out: a failed title update must not make the client send it again
      const title = cut(text.trim().replace(/\s+/g, ' '), AUTO_TITLE);
      await store.updateSession(ctx.user.sub, record.id, { title }).catch((error) => log?.warn('title_update_failed', { session: record.id, error }));
    }
    return ctx.json(202, {});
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

  router.delete('/api/sessions/:id', owned(async (ctx, record) => {
    await cma.deleteSession(record.id);
    await store.deleteSession(ctx.user.sub, record.id);
    ctx.empty();
  }));
}
