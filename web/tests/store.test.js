import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, createMemoryStore, kstDay } from '../store.js';

const conditional = () => Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' });

// An in-memory DynamoDB that understands exactly the commands and expressions the store
// sends. Anything else throws, so a changed expression fails the tests.
function fakeDdb({ pageSize = 2 } = {}) {
  const items = new Map();
  const sent = [];
  const key = (k) => `${k.user.S}\n${k.sk.S}`;
  return {
    sent,
    items,
    async send(command) {
      const name = command.constructor.name;
      const input = command.input;
      sent.push({ name, input });
      assert.equal(input.TableName, 't');
      const names = input.ExpressionAttributeNames ?? {};
      const values = input.ExpressionAttributeValues ?? {};
      const attr = (token) => names[token] ?? token;
      switch (name) {
        case 'PutItemCommand':
          if (input.ConditionExpression !== undefined) {
            assert.equal(input.ConditionExpression, 'attribute_not_exists(sk)');
            if (items.has(key(input.Item))) throw conditional();
          }
          items.set(key(input.Item), structuredClone(input.Item));
          return {};
        case 'GetItemCommand':
          return { Item: structuredClone(items.get(key(input.Key))) };
        case 'DeleteItemCommand':
          if (input.ConditionExpression !== undefined) {
            assert.equal(input.ConditionExpression, '#id = :id');
            assert.equal(attr('#id'), 'id');
            if (items.get(key(input.Key))?.id?.S !== values[':id'].S) throw conditional();
          }
          items.delete(key(input.Key));
          return {};
        case 'QueryCommand': {
          assert.equal(input.KeyConditionExpression, '#u = :u AND begins_with(sk, :p)');
          assert.equal(attr('#u'), 'user');
          const all = [...items.values()]
            .filter((item) => item.user.S === values[':u'].S && item.sk.S.startsWith(values[':p'].S))
            .sort((a, b) => (a.sk.S < b.sk.S ? -1 : 1));
          const from = input.ExclusiveStartKey ? all.findIndex((item) => item.sk.S === input.ExclusiveStartKey.sk.S) + 1 : 0;
          const page = all.slice(from, from + pageSize);
          const more = from + pageSize < all.length;
          return { Items: structuredClone(page), LastEvaluatedKey: more ? { user: page.at(-1).user, sk: page.at(-1).sk } : undefined };
        }
        case 'UpdateItemCommand': {
          const item = items.get(key(input.Key));
          if (input.ConditionExpression === 'attribute_exists(sk)') {
            if (!item) throw conditional();
          } else if (input.ConditionExpression === 'attribute_not_exists(n) OR n < :limit') {
            if (item?.n && !(Number(item.n.N) < Number(values[':limit'].N))) throw conditional();
          } else {
            throw new Error(`fake ddb: unknown condition ${input.ConditionExpression}`);
          }
          const next = item ? structuredClone(item) : structuredClone(input.Key);
          const match = /^(?:ADD (\S+) (:\S+) )?SET (.+)$/.exec(input.UpdateExpression);
          if (!match) throw new Error(`fake ddb: unknown update ${input.UpdateExpression}`);
          if (match[1]) next[attr(match[1])] = { N: String(Number(next[attr(match[1])]?.N ?? 0) + Number(values[match[2]].N)) };
          for (const part of match[3].split(', ')) {
            const [left, right] = part.split(' = ');
            assert.ok(values[right], `value for ${right}`);
            next[attr(left)] = structuredClone(values[right]);
          }
          items.set(key(input.Key), next);
          return {};
        }
        default:
          throw new Error(`fake ddb: unknown command ${name}`);
      }
    },
  };
}

const session = (id, createdAt) => ({ id, title: `title ${id}`, model: 'global.anthropic.claude-sonnet-5-5', mode: 'ask', createdAt });

const implementations = {
  memory: () => ({ store: createMemoryStore({ now: () => 1_800_000_000_000 }) }),
  dynamodb: () => { const ddb = fakeDdb(); return { store: createStore({ ddb, table: 't', now: () => 1_800_000_000_000 }), ddb }; },
};

for (const [label, make] of Object.entries(implementations)) {
  test(`${label}: putSession then getSession returns the record with defaults`, async () => {
    const { store } = make();
    await store.putSession('alice', session('sesn_1', '2026-12-10T01:00:00.000Z'));
    assert.deepEqual(await store.getSession('alice', 'sesn_1'), {
      id: 'sesn_1', title: 'title sesn_1', model: 'global.anthropic.claude-sonnet-5-5', mode: 'ask', allowTools: [], toolsDirty: false, planTold: false, createdAt: '2026-12-10T01:00:00.000Z',
    });
  });

  test(`${label}: getSession returns null for another user`, async () => {
    const { store } = make();
    await store.putSession('alice', session('sesn_1', '2026-12-10T01:00:00.000Z'));
    assert.equal(await store.getSession('bob', 'sesn_1'), null);
    assert.equal(await store.getSession('alice', 'sesn_2'), null);
  });

  test(`${label}: listSessions returns only the caller's sessions, newest first`, async () => {
    const { store } = make();
    await store.putSession('alice', session('sesn_b', '2026-12-10T02:00:00.000Z'));
    await store.putSession('alice', session('sesn_a', '2026-12-10T03:00:00.000Z'));
    await store.putSession('alice', session('sesn_c', '2026-12-10T01:00:00.000Z'));
    await store.putSession('bob', session('sesn_z', '2026-12-10T04:00:00.000Z'));
    await store.takeDailySlot('alice', '2026-12-10', 5);
    assert.deepEqual((await store.listSessions('alice')).map((s) => s.id), ['sesn_a', 'sesn_b', 'sesn_c']);
    assert.deepEqual((await store.listSessions('carol')), []);
  });

  test(`${label}: updateSession changes only the fields in the patch`, async () => {
    const { store } = make();
    await store.putSession('alice', session('sesn_1', '2026-12-10T01:00:00.000Z'));
    await store.updateSession('alice', 'sesn_1', { mode: 'auto' });
    await store.updateSession('alice', 'sesn_1', { allowTools: ['bash', 'mcp:web'], toolsDirty: true });
    await store.updateSession('alice', 'sesn_1', { title: '강남역 혼잡도' });
    await store.updateSession('alice', 'sesn_1', {});
    assert.deepEqual(await store.getSession('alice', 'sesn_1'), {
      id: 'sesn_1', title: '강남역 혼잡도', model: 'global.anthropic.claude-sonnet-5-5', mode: 'auto', allowTools: ['bash', 'mcp:web'], toolsDirty: true, planTold: false, createdAt: '2026-12-10T01:00:00.000Z',
    });
    await store.updateSession('alice', 'sesn_1', { planTold: true });
    assert.equal((await store.getSession('alice', 'sesn_1')).planTold, true);
    assert.equal((await store.listSessions('alice'))[0].planTold, true);
    await store.updateSession('alice', 'sesn_1', { planTold: false });
    assert.equal((await store.getSession('alice', 'sesn_1')).planTold, false);
  });

  test(`${label}: updateSession does not create a record for a session that is not the caller's`, async () => {
    const { store } = make();
    await store.putSession('alice', session('sesn_1', '2026-12-10T01:00:00.000Z'));
    await store.updateSession('bob', 'sesn_1', { mode: 'bypass' });
    assert.equal(await store.getSession('bob', 'sesn_1'), null);
    assert.equal((await store.getSession('alice', 'sesn_1')).mode, 'ask');
  });

  test(`${label}: updateSession ignores fields outside the patch list`, async () => {
    const { store } = make();
    await store.putSession('alice', session('sesn_1', '2026-12-10T01:00:00.000Z'));
    await store.updateSession('alice', 'sesn_1', { model: 'other', id: 'x', user: 'bob' });
    assert.equal((await store.getSession('alice', 'sesn_1')).model, 'global.anthropic.claude-sonnet-5-5');
  });

  test(`${label}: deleteSession removes the caller's record only`, async () => {
    const { store } = make();
    await store.putSession('alice', session('sesn_1', '2026-12-10T01:00:00.000Z'));
    await store.deleteSession('bob', 'sesn_1');
    assert.notEqual(await store.getSession('alice', 'sesn_1'), null);
    await store.deleteSession('alice', 'sesn_1');
    assert.equal(await store.getSession('alice', 'sesn_1'), null);
  });

  test(`${label}: takeDailySlot allows up to the limit and refuses the next`, async () => {
    const { store } = make();
    assert.deepEqual([await store.takeDailySlot('alice', '2026-12-10', 2), await store.takeDailySlot('alice', '2026-12-10', 2), await store.takeDailySlot('alice', '2026-12-10', 2)], [true, true, false]);
    assert.equal(await store.takeDailySlot('bob', '2026-12-10', 2), true);
  });

  test(`${label}: takeDailySlot counts each day separately`, async () => {
    const { store } = make();
    assert.equal(await store.takeDailySlot('alice', '2026-12-10', 1), true);
    assert.equal(await store.takeDailySlot('alice', '2026-12-10', 1), false);
    assert.equal(await store.takeDailySlot('alice', '2026-12-11', 1), true);
  });

  test(`${label}: an empty user or session id is refused`, async () => {
    const { store } = make();
    await assert.rejects(() => store.getSession('', 'sesn_1'), /user/);
    await assert.rejects(() => store.putSession('alice', { ...session('', 'x') }), /id/);
  });
}

for (const [label, make] of Object.entries(implementations)) {
  test(`${label}: a user has no memory store until one is claimed`, async () => {
    const { store } = make();
    assert.equal(await store.getMemoryStore('alice'), null);
  });

  test(`${label}: the first claim of a user is kept and a later claim gets that id back`, async () => {
    const { store } = make();
    assert.equal(await store.claimMemoryStore('alice', 'memstore_a'), 'memstore_a');
    assert.equal(await store.claimMemoryStore('alice', 'memstore_b'), 'memstore_a');
    assert.equal(await store.getMemoryStore('alice'), 'memstore_a');
    assert.equal(await store.getMemoryStore('bob'), null);
    assert.equal(await store.claimMemoryStore('bob', 'memstore_b'), 'memstore_b');
  });

  test(`${label}: dropping a memory store forgets it only while it is the one on record`, async () => {
    const { store } = make();
    await store.claimMemoryStore('alice', 'memstore_a');
    await store.dropMemoryStore('alice', 'memstore_old');
    assert.equal(await store.getMemoryStore('alice'), 'memstore_a');
    await store.dropMemoryStore('alice', 'memstore_a');
    assert.equal(await store.getMemoryStore('alice'), null);
    await store.dropMemoryStore('alice', 'memstore_a'); // nothing left to drop
    assert.equal(await store.claimMemoryStore('alice', 'memstore_c'), 'memstore_c');
  });

  test(`${label}: the memory store of a user is not one of the user's sessions`, async () => {
    const { store } = make();
    await store.claimMemoryStore('alice', 'memstore_a');
    await store.putSession('alice', session('sesn_1', '2026-12-10T01:00:00.000Z'));
    assert.deepEqual((await store.listSessions('alice')).map((record) => record.id), ['sesn_1']);
    assert.equal(await store.getSession('alice', 'memstore'), null);
  });

  test(`${label}: the memory store calls need a user and an id`, async () => {
    const { store } = make();
    await assert.rejects(() => store.getMemoryStore(''), /user/);
    await assert.rejects(() => store.claimMemoryStore('alice', ''), /id/);
    await assert.rejects(() => store.dropMemoryStore('alice'), /id/);
  });
}

test('DynamoDB store keeps the memory store of a user under the key memstore, written only when absent', async () => {
  const { store, ddb } = implementations.dynamodb();
  await store.claimMemoryStore('alice', 'memstore_a');
  const put = ddb.sent.find((entry) => entry.name === 'PutItemCommand');
  assert.deepEqual(put.input.Item.user, { S: 'alice' });
  assert.deepEqual(put.input.Item.sk, { S: 'memstore' });
  assert.deepEqual(put.input.Item.id, { S: 'memstore_a' });
  assert.equal(put.input.ConditionExpression, 'attribute_not_exists(sk)');
  ddb.sent.length = 0;
  await store.getMemoryStore('alice');
  assert.equal(ddb.sent[0].input.ConsistentRead, true);
});

test('DynamoDB store passes on a failure to claim a memory store that is not the condition', async () => {
  const boom = Object.assign(new Error('throttled'), { name: 'ProvisionedThroughputExceededException' });
  const store = createStore({ ddb: { send: async () => { throw boom; } }, table: 't' });
  await assert.rejects(() => store.claimMemoryStore('alice', 'memstore_a'), boom);
  await assert.rejects(() => store.dropMemoryStore('alice', 'memstore_a'), boom);
});

test('DynamoDB store sends the conditional update expression', async () => {
  const { store, ddb } = implementations.dynamodb();
  await store.takeDailySlot('alice', '2026-12-10', 30);
  const { name, input } = ddb.sent.at(-1);
  assert.equal(name, 'UpdateItemCommand');
  assert.deepEqual(input.Key, { user: { S: 'alice' }, sk: { S: 'day#2026-12-10' } });
  assert.equal(input.UpdateExpression, 'ADD n :one SET #ttl = :ttl');
  assert.equal(input.ConditionExpression, 'attribute_not_exists(n) OR n < :limit');
  assert.deepEqual(input.ExpressionAttributeNames, { '#ttl': 'ttl' });
  assert.deepEqual(input.ExpressionAttributeValues, { ':one': { N: '1' }, ':limit': { N: '30' }, ':ttl': { N: String(1_800_000_000 + 2 * 86400) } });
});

test('DynamoDB store keys a session as user and sess#<id>, and reads consistently', async () => {
  const { store, ddb } = implementations.dynamodb();
  await store.putSession('alice', session('sesn_1', '2026-12-10T01:00:00.000Z'));
  await store.getSession('alice', 'sesn_1');
  assert.deepEqual(ddb.sent[0].input.Item.sk, { S: 'sess#sesn_1' });
  assert.deepEqual(ddb.sent[1].input.Key, { user: { S: 'alice' }, sk: { S: 'sess#sesn_1' } });
  assert.equal(ddb.sent[1].input.ConsistentRead, true);
});

test('DynamoDB store follows LastEvaluatedKey when listing', async () => {
  const { store, ddb } = implementations.dynamodb();
  for (let i = 0; i < 5; i += 1) await store.putSession('alice', session(`sesn_${i}`, `2026-12-10T0${i}:00:00.000Z`));
  assert.equal((await store.listSessions('alice')).length, 5);
  assert.equal(ddb.sent.filter((c) => c.name === 'QueryCommand').length, 3);
});

test('DynamoDB store throws an error that is not the condition failure', async () => {
  const ddb = { send: async () => { throw Object.assign(new Error('throttled'), { name: 'ProvisionedThroughputExceededException' }); } };
  const store = createStore({ ddb, table: 't' });
  await assert.rejects(() => store.takeDailySlot('alice', '2026-12-10', 30), /throttled/);
  await assert.rejects(() => store.updateSession('alice', 'sesn_1', { mode: 'auto' }), /throttled/);
});

test('kstDay gives the date in Korean time', () => {
  assert.equal(kstDay(Date.parse('2026-12-10T14:59:59Z')), '2026-12-10');
  assert.equal(kstDay(Date.parse('2026-12-10T15:00:00Z')), '2026-12-11');
});
