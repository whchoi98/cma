import test from 'node:test';
import assert from 'node:assert/strict';
import { syncAgent } from '../../agent/sync.mjs';

const definition = { name: 'cma-desk', model: 'm', system: 's', execution_identity: { type: 'aws_role', role_arn: 'r' }, mcp_servers: [], tools: [], skills: [] };

function fakes({ stored = null, agents = [] } = {}) {
  const calls = [];
  const byId = new Map(agents.map((a) => [a.id, a]));
  const client = {
    beta: {
      agents: {
        retrieve: async (id) => { calls.push(['retrieve', id]); const a = byId.get(id); if (!a) throw Object.assign(new Error('not found'), { status: 404 }); return a; },
        update: async (id, body) => { calls.push(['update', id, body]); return { ...byId.get(id), version: byId.get(id).version + 1 }; },
        create: async (body, options) => { calls.push(['create', body, options]); return { id: 'agent_new', version: 1, archived_at: null, name: body.name }; },
        list: async function* () { calls.push(['list']); for (const a of agents) if (!a.archived_at) yield a; },
      },
    },
  };
  // the SDK's list() is an async iterable
  const list = client.beta.agents.list;
  client.beta.agents.list = (...args) => list(...args);
  const params = { value: stored };
  const store = {
    get: async () => params.value,
    put: async (value) => { calls.push(['put', value]); params.value = value; },
  };
  return { client, store, calls, params };
}

test('updates the agent whose id is stored, without execution_identity', async () => {
  const f = fakes({ stored: 'agent_a', agents: [{ id: 'agent_a', name: 'cma-desk', version: 3, archived_at: null }] });
  const result = await syncAgent({ client: f.client, store: f.store, definition });
  assert.deepEqual(result, { id: 'agent_a', version: 4, action: 'updated' });
  const update = f.calls.find((c) => c[0] === 'update');
  assert.equal(update[2].version, 3);
  assert.equal('execution_identity' in update[2], false);
  assert.equal(f.calls.some((c) => c[0] === 'create'), false);
});

test('finds an agent by name when nothing is stored', async () => {
  const f = fakes({ agents: [{ id: 'agent_x', name: 'other', version: 1, archived_at: null }, { id: 'agent_b', name: 'cma-desk', version: 1, archived_at: null }] });
  const result = await syncAgent({ client: f.client, store: f.store, definition });
  assert.deepEqual(result, { id: 'agent_b', version: 2, action: 'updated' });
  assert.equal(f.params.value, 'agent_b');
});

test('creates once, with no retries, when no agent exists', async () => {
  const f = fakes();
  const result = await syncAgent({ client: f.client, store: f.store, definition });
  assert.deepEqual(result, { id: 'agent_new', version: 1, action: 'created' });
  const create = f.calls.find((c) => c[0] === 'create');
  assert.deepEqual(create[2], { maxRetries: 0 });
  assert.deepEqual(create[1].execution_identity, definition.execution_identity);
  assert.equal(f.params.value, 'agent_new');
});

test('a stored id of an archived or missing agent falls back to the name search', async () => {
  const archived = fakes({ stored: 'agent_old', agents: [{ id: 'agent_old', name: 'cma-desk', version: 2, archived_at: '2026-12-01T00:00:00Z' }] });
  assert.equal((await syncAgent({ client: archived.client, store: archived.store, definition })).action, 'created');
  const missing = fakes({ stored: 'agent_gone', agents: [{ id: 'agent_b', name: 'cma-desk', version: 1, archived_at: null }] });
  assert.deepEqual(await syncAgent({ client: missing.client, store: missing.store, definition }), { id: 'agent_b', version: 2, action: 'updated' });
});

test('an error other than not-found from retrieve is not swallowed', async () => {
  const f = fakes({ stored: 'agent_a' });
  f.client.beta.agents.retrieve = async () => { throw Object.assign(new Error('denied'), { status: 403 }); };
  await assert.rejects(() => syncAgent({ client: f.client, store: f.store, definition }), /denied/);
  assert.equal(f.calls.some((c) => c[0] === 'create'), false);
});
