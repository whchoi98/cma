// Who owns which CMA session and which CMA memory store, and how many sessions a user made
// today. CMA has no per-user isolation, so this table is the only boundary between users.
// No conversation text and no memory text is kept.
import { DeleteItemCommand, GetItemCommand, PutItemCommand, QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';

// `planTold`: the agent was told that plan mode is on and not yet that it is off.
const PATCHABLE = ['mode', 'allowTools', 'toolsDirty', 'planTold', 'title'];
const DAY_SECONDS = 86400;

// The calendar date in Korean time, as YYYY-MM-DD.
export function kstDay(ms = Date.now()) {
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function need(value, name) {
  if (typeof value !== 'string' || value === '') throw new Error(`store: ${name} must be a non-empty string`);
}

const sessionKey = (id) => `sess#${id}`;
// One item per user: the CMA memory store every session of the user is given (memory.js).
const MEMORY_KEY = 'memstore';
const dayKey = (day) => `day#${day}`;
const patchOf = (patch) => Object.fromEntries(PATCHABLE.filter((field) => patch[field] !== undefined).map((field) => [field, patch[field]]));
const newestFirst = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);

// The table kept in this process, for sample mode and tests. "Memory" here is the process's
// own; the CMA memory store of a user is the `memoryStores` map below.
export function createMemoryStore() {
  const sessions = new Map(); // "user\nid" -> record
  const days = new Map(); // "user\nday" -> count
  const memoryStores = new Map(); // user -> id of the user's CMA memory store
  const key = (user, id) => `${user}\n${id}`;
  return {
    async putSession(user, { id, title, model, mode, createdAt }) {
      need(user, 'user');
      need(id, 'id');
      sessions.set(key(user, id), { user, id, title, model, mode, allowTools: [], toolsDirty: false, planTold: false, createdAt });
    },
    async getSession(user, id) {
      need(user, 'user');
      need(id, 'id');
      const found = sessions.get(key(user, id));
      if (!found) return null;
      const { user: _owner, ...record } = found;
      return { ...record, allowTools: [...record.allowTools] };
    },
    async listSessions(user) {
      need(user, 'user');
      return [...sessions.values()]
        .filter((record) => record.user === user)
        .map(({ user: _owner, ...record }) => ({ ...record, allowTools: [...record.allowTools] }))
        .sort(newestFirst);
    },
    async updateSession(user, id, patch) {
      need(user, 'user');
      need(id, 'id');
      const found = sessions.get(key(user, id));
      if (!found) return;
      const changes = patchOf(patch);
      if (changes.allowTools) changes.allowTools = [...changes.allowTools];
      Object.assign(found, changes);
    },
    async deleteSession(user, id) {
      need(user, 'user');
      need(id, 'id');
      sessions.delete(key(user, id));
    },
    async takeDailySlot(user, day, limit) {
      need(user, 'user');
      need(day, 'day');
      const count = days.get(key(user, day)) ?? 0;
      if (count >= limit) return false;
      days.set(key(user, day), count + 1);
      return true;
    },
    async getMemoryStore(user) {
      need(user, 'user');
      return memoryStores.get(user) ?? null;
    },
    async claimMemoryStore(user, id) {
      need(user, 'user');
      need(id, 'id');
      if (!memoryStores.has(user)) memoryStores.set(user, id);
      return memoryStores.get(user);
    },
    async dropMemoryStore(user, id) {
      need(user, 'user');
      need(id, 'id');
      if (memoryStores.get(user) === id) memoryStores.delete(user);
    },
  };
}

const toRecord = (item) => ({
  id: item.id.S,
  title: item.title?.S ?? '',
  model: item.model?.S ?? '',
  mode: item.mode?.S ?? '',
  allowTools: (item.allowTools?.L ?? []).map((entry) => entry.S),
  toolsDirty: item.toolsDirty?.BOOL ?? false,
  planTold: item.planTold?.BOOL ?? false,
  createdAt: item.createdAt?.S ?? '',
});

const ENCODE = {
  mode: (value) => ({ S: String(value) }),
  title: (value) => ({ S: String(value) }),
  toolsDirty: (value) => ({ BOOL: Boolean(value) }),
  planTold: (value) => ({ BOOL: Boolean(value) }),
  allowTools: (value) => ({ L: value.map((name) => ({ S: String(name) })) }),
};

export function createStore({ ddb, table, now = Date.now }) {
  const keyOf = (user, sk) => ({ user: { S: user }, sk: { S: sk } });

  // The id of the user's CMA memory store, or null when none was made yet.
  async function getMemoryStore(user) {
    need(user, 'user');
    const out = await ddb.send(new GetItemCommand({ TableName: table, Key: keyOf(user, MEMORY_KEY), ConsistentRead: true }));
    return out.Item?.id?.S ?? null;
  }

  return {
    async putSession(user, { id, title, model, mode, createdAt }) {
      need(user, 'user');
      need(id, 'id');
      await ddb.send(new PutItemCommand({
        TableName: table,
        Item: {
          ...keyOf(user, sessionKey(id)),
          id: { S: id },
          title: { S: String(title ?? '') },
          model: { S: String(model ?? '') },
          mode: { S: String(mode ?? '') },
          allowTools: { L: [] },
          toolsDirty: { BOOL: false },
          planTold: { BOOL: false },
          createdAt: { S: String(createdAt ?? '') },
        },
      }));
    },

    async getSession(user, id) {
      need(user, 'user');
      need(id, 'id');
      const out = await ddb.send(new GetItemCommand({ TableName: table, Key: keyOf(user, sessionKey(id)), ConsistentRead: true }));
      return out.Item ? toRecord(out.Item) : null;
    },

    async listSessions(user) {
      need(user, 'user');
      const records = [];
      let start;
      do {
        const out = await ddb.send(new QueryCommand({
          TableName: table,
          KeyConditionExpression: '#u = :u AND begins_with(sk, :p)',
          ExpressionAttributeNames: { '#u': 'user' },
          ExpressionAttributeValues: { ':u': { S: user }, ':p': { S: 'sess#' } },
          ExclusiveStartKey: start,
        }));
        records.push(...(out.Items ?? []).map(toRecord));
        start = out.LastEvaluatedKey;
      } while (start);
      return records.sort(newestFirst);
    },

    // Changes only the caller's own record; a session of another user is left alone and no
    // record is created for it.
    async updateSession(user, id, patch) {
      need(user, 'user');
      need(id, 'id');
      const changes = Object.entries(patchOf(patch));
      if (!changes.length) return;
      const names = {};
      const values = {};
      const sets = changes.map(([field, value]) => {
        names[`#${field}`] = field;
        values[`:${field}`] = ENCODE[field](value);
        return `#${field} = :${field}`;
      });
      try {
        await ddb.send(new UpdateItemCommand({
          TableName: table,
          Key: keyOf(user, sessionKey(id)),
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression: 'attribute_exists(sk)',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }));
      } catch (error) {
        if (error?.name !== 'ConditionalCheckFailedException') throw error;
      }
    },

    async deleteSession(user, id) {
      need(user, 'user');
      need(id, 'id');
      await ddb.send(new DeleteItemCommand({ TableName: table, Key: keyOf(user, sessionKey(id)) }));
    },

    // Counts one more session for the day unless the limit is reached. One conditional write,
    // so two requests at the same moment cannot both take the last slot.
    async takeDailySlot(user, day, limit) {
      need(user, 'user');
      need(day, 'day');
      try {
        await ddb.send(new UpdateItemCommand({
          TableName: table,
          Key: keyOf(user, dayKey(day)),
          UpdateExpression: 'ADD n :one SET #ttl = :ttl',
          ConditionExpression: 'attribute_not_exists(n) OR n < :limit',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: {
            ':one': { N: '1' },
            ':limit': { N: String(limit) },
            ':ttl': { N: String(Math.floor(now() / 1000) + 2 * DAY_SECONDS) },
          },
        }));
        return true;
      } catch (error) {
        if (error?.name === 'ConditionalCheckFailedException') return false;
        throw error;
      }
    },

    getMemoryStore,

    // Records `id` as the user's memory store unless one is on record, and returns the id
    // that is on record afterwards. One conditional write, so of two requests that each
    // made a store only one is kept; the other learns the kept id and deletes its own.
    async claimMemoryStore(user, id) {
      need(user, 'user');
      need(id, 'id');
      for (let tries = 0; tries < 2; tries += 1) {
        try {
          await ddb.send(new PutItemCommand({
            TableName: table,
            Item: { ...keyOf(user, MEMORY_KEY), id: { S: id }, createdAt: { S: new Date(now()).toISOString() } },
            ConditionExpression: 'attribute_not_exists(sk)',
          }));
          return id;
        } catch (error) {
          if (error?.name !== 'ConditionalCheckFailedException') throw error;
        }
        const kept = await getMemoryStore(user);
        if (kept) return kept;
        // the record was dropped between the two calls: claim once more
      }
      throw new Error('store: the memory store record keeps changing');
    },

    // Forgets the user's memory store while `id` is the one on record; a newer record stays.
    async dropMemoryStore(user, id) {
      need(user, 'user');
      need(id, 'id');
      try {
        await ddb.send(new DeleteItemCommand({
          TableName: table,
          Key: keyOf(user, MEMORY_KEY),
          ConditionExpression: '#id = :id',
          ExpressionAttributeNames: { '#id': 'id' },
          ExpressionAttributeValues: { ':id': { S: id } },
        }));
      } catch (error) {
        if (error?.name !== 'ConditionalCheckFailedException') throw error;
      }
    },
  };
}
