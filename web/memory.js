// Memory across sessions. Every user has one CMA memory store: it is made on first use, its
// id is kept in the owner table (store.js) and it is attached to every session the user
// starts (sessions.js), so the agent of a new session reads what an earlier one saved. The
// routes here let the user see and change what is in it.
//
// CMA has no per-user isolation. The id of a store is read from the caller's own record and
// never taken from a request, so a user reaches only their own store; a memory id of another
// store is answered with 404 by CMA itself.

const MAX_CONTENT_BYTES = 102_400; // the limit of the service for one memory
const MAX_PATH_BYTES = 1024;
const MAX_SEGMENTS = 20;
// room for 102,400 bytes of text once JSON has escaped its quotes and line breaks
const BODY_LIMIT = 512 * 1024;
const MEMORY_ID = /^[A-Za-z0-9_-]{1,200}$/;
const SHA256 = /^[0-9a-f]{64}$/;
// control and format characters, and the line and paragraph separators
const UNPRINTABLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

// The path of a memory as the service takes it, or null: `/` first, 1 to 20 segments, none
// empty, `.` or `..`, no unprintable character, at most 1,024 bytes, composed form (a name
// typed on macOS may arrive decomposed).
export function memoryPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/')) return null;
  const path = value.normalize('NFC');
  const segments = path.slice(1).split('/');
  if (segments.length > MAX_SEGMENTS || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  if (UNPRINTABLE.test(path) || Buffer.byteLength(path) > MAX_PATH_BYTES) return null;
  return path;
}

const validContent = (value) => typeof value === 'string' && Buffer.byteLength(value) <= MAX_CONTENT_BYTES;
const isGone = (error) => error?.name === 'CmaError' && error.code === 'not_found';

// Whose store is whose. `cma` makes and deletes stores, `store` is the owner table.
export function createUserMemory({ store, cma, log }) {
  // The store of the user, made when the user has none. Of two requests that each made one
  // only the first is kept on record; the other deletes its own and uses the kept one.
  async function ensure(user) {
    const known = await store.getMemoryStore(user);
    if (known) return known;
    const { id } = await cma.createMemoryStore();
    let kept;
    try {
      kept = await store.claimMemoryStore(user, id);
    } catch (error) {
      // without its record nobody could find the store again
      await cma.deleteMemoryStore(id).catch((failure) => log?.warn('memory_store_orphan', { error: failure }));
      throw error;
    }
    if (kept !== id) await cma.deleteMemoryStore(id).catch((failure) => log?.warn('memory_store_orphan', { error: failure }));
    return kept;
  }

  // Forgets the store on record if CMA no longer has it (deleted outside the app). True
  // when it was forgotten: the caller may then start over with a new store.
  async function forgetIfGone(user, id) {
    if (await cma.memoryStoreExists(id)) return false;
    await store.dropMemoryStore(user, id);
    log?.warn('memory_store_gone', { user });
    return true;
  }

  return {
    // The store of the user without making one: null for a user who saved nothing yet.
    find: (user) => store.getMemoryStore(user),
    ensure,
    forgetIfGone,

    // The store a new session of the user is given, or null when it cannot be had: memory
    // is an extra, and a session without it still works.
    async forSession(user) {
      try {
        return await ensure(user);
      } catch (error) {
        log?.warn('memory_unavailable', { user, error });
        return null;
      }
    },

    // Deletes the store of the user with everything in it.
    async clear(user) {
      const id = await store.getMemoryStore(user);
      if (!id) return;
      await cma.deleteMemoryStore(id);
      await store.dropMemoryStore(user, id);
    },
  };
}

export function registerMemoryRoutes(router, { memory, cma }) {
  // A route of one memory: the id is checked, and a user without a store has no memories.
  const one = (handler) => async (ctx) => {
    if (!MEMORY_ID.test(ctx.params.id)) return ctx.error('invalid_request');
    const storeId = await memory.find(ctx.user.sub);
    if (!storeId) return ctx.error('not_found');
    return handler(ctx, storeId);
  };

  router.get('/api/memory', async (ctx) => {
    const storeId = await memory.find(ctx.user.sub);
    if (!storeId) return ctx.json(200, { memories: [] });
    try {
      return ctx.json(200, { memories: await cma.listMemories(storeId) });
    } catch (error) {
      // only the store itself can be missing here
      if (!isGone(error) || !(await memory.forgetIfGone(ctx.user.sub, storeId))) throw error;
      return ctx.json(200, { memories: [] });
    }
  });

  router.get('/api/memory/:id', one(async (ctx, storeId) => ctx.json(200, await cma.getMemory(storeId, ctx.params.id))));

  router.post('/api/memory', async (ctx) => {
    const path = memoryPath(ctx.body.path);
    const { content } = ctx.body;
    if (!path || !validContent(content)) return ctx.error('invalid_request');
    const user = ctx.user.sub;
    const storeId = await memory.ensure(user);
    try {
      return ctx.json(201, await cma.createMemory(storeId, { path, content }));
    } catch (error) {
      if (!isGone(error) || !(await memory.forgetIfGone(user, storeId))) throw error;
    }
    // the store on record was gone: the memory goes into a new one
    return ctx.json(201, await cma.createMemory(await memory.ensure(user), { path, content }));
  }, { limit: BODY_LIMIT });

  // Replaces the text of a memory the user read: `sha` is the hash it had then. A memory
  // the agent changed in the meantime answers 409, and the screen reads it again.
  router.post('/api/memory/:id', one(async (ctx, storeId) => {
    const { content, sha } = ctx.body;
    if (!validContent(content) || typeof sha !== 'string' || !SHA256.test(sha)) return ctx.error('invalid_request');
    return ctx.json(200, await cma.updateMemory(storeId, ctx.params.id, { content, sha }));
  }), { limit: BODY_LIMIT });

  router.delete('/api/memory/:id', one(async (ctx, storeId) => {
    await cma.deleteMemory(storeId, ctx.params.id);
    ctx.empty();
  }));

  // Everything the agent remembers about the user. Sessions that are open keep working;
  // their memory tools answer that the store is gone.
  router.delete('/api/memory', async (ctx) => {
    await memory.clear(ctx.user.sub);
    ctx.empty();
  });
}
