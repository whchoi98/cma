// Helpers for the checks that run against the deployed agent `cma-desk` (scripts 10 and later).
// Run them through scripts/spike/run.sh.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { root, env, MODELS, userMessage } from './lib.mjs';
import { toolsForMode } from '../../web/modes.js';

const require = createRequire(join(root, 'web', 'package.json'));
const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');
const { S3Client, ListObjectsV2Command, DeleteObjectCommand } = require('@aws-sdk/client-s3');

export async function deployedAgentId() {
  const ssm = new SSMClient({ region: env().region });
  const out = await ssm.send(new GetParameterCommand({ Name: '/cma-desk/agent-id' }));
  return out.Parameter.Value;
}

// A session of the deployed agent, made the way the web server makes one.
export async function createDeployedSession(client, agentId, { model = 'sonnet', mode = 'bypass', title = 'cma-desk blog check' } = {}) {
  const e = env();
  const started = Date.now();
  const session = await client.beta.sessions.create(
    {
      agent: { type: 'agent_with_overrides', id: agentId, model: MODELS[model], tools: toolsForMode(mode) },
      environment_id: e.runtimeArn,
      title,
      resources: [{ type: 's3_mount', s3_uri: `s3://${e.bucket}/outputs/{session_id}/`, region: e.region, mount_path: '/mnt/outputs', mount_as: 'read_write', is_output: true }],
    },
    { maxRetries: 0 },
  );
  return { id: session.id, createMs: Date.now() - started, session };
}

const isToolUse = (frame) => frame.type === 'agent.tool_use' || frame.type === 'agent.mcp_tool_use';
const isToolResult = (frame) => /tool_result$/.test(frame.type);
const resultText = (frame) => (frame.content ?? []).map((block) => block.text ?? '').join('\n');

// Sends one message and reads the stream until the session goes idle. Times are milliseconds
// from the moment the message is sent. `onFrame` may return 'stop' to drop the stream early.
export async function timedTurn(client, sessionId, text, { timeoutMs = 300000, deltas = true, onFrame } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('turn timed out')), timeoutMs);
  const frames = [];
  const out = { firstDeltaMs: null, firstToolUseMs: null, totalMs: null, stop: null, usage: null, dropped: false };
  try {
    const stream = await client.beta.sessions.events.stream(sessionId, deltas ? { event_deltas: ['agent.message'] } : undefined, { signal: controller.signal });
    const sent = Date.now();
    await client.beta.sessions.events.send(sessionId, { events: [userMessage(text)] }, { maxRetries: 0 });
    for await (const frame of stream) {
      const ms = Date.now() - sent;
      frames.push({ ...frame, arrivedMs: ms });
      if (frame.type === 'event_delta' && out.firstDeltaMs === null) out.firstDeltaMs = ms;
      if (isToolUse(frame) && out.firstToolUseMs === null) out.firstToolUseMs = ms;
      if (frame.type === 'session.usage') out.usage = frame.usage;
      if (frame.type === 'session.status_idle') { out.stop = frame.stop_reason?.type ?? null; out.totalMs = ms; break; }
      if (frame.type === 'session.status_terminated' || frame.type === 'session.deleted') { out.stop = frame.type; out.totalMs = ms; break; }
      if (onFrame && (await onFrame(frame, ms)) === 'stop') { out.dropped = true; out.totalMs = ms; break; }
    }
  } catch (error) {
    out.stop = `error: ${String(error?.message ?? error).slice(0, 200)}`;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return { ...out, frames, tools: toolCalls(frames) };
}

// One row per tool call: its name, how long the service says it ran (processed_at of the call
// to processed_at of the result), and the start of the result text.
export function toolCalls(frames) {
  const calls = [];
  for (const use of frames.filter(isToolUse)) {
    const result = frames.find((frame) => isToolResult(frame) && (frame.tool_use_id === use.id || frame.mcp_tool_use_id === use.id));
    calls.push({
      name: use.mcp_server_name ? `${use.mcp_server_name}:${use.name}` : use.name,
      input: JSON.stringify(use.input ?? {}).slice(0, 200),
      ranMs: result ? Date.parse(result.processed_at) - Date.parse(use.processed_at) : null,
      isError: result?.is_error ?? null,
      text: result ? resultText(result).slice(0, 600) : null,
    });
  }
  return calls;
}

// What one turn added to the session's cumulative usage.
export function usageDelta(after, before) {
  const cache = (u) => (u?.cache_creation?.ephemeral_5m_input_tokens ?? 0) + (u?.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  const num = (u, key) => Number(u?.[key] ?? 0);
  return {
    input: num(after, 'input_tokens') - num(before, 'input_tokens'),
    output: num(after, 'output_tokens') - num(before, 'output_tokens'),
    cacheWrite: cache(after) - cache(before),
    cacheRead: num(after, 'cache_read_input_tokens') - num(before, 'cache_read_input_tokens'),
    activeSeconds: Math.round((num(after, 'active_seconds') - num(before, 'active_seconds')) * 100) / 100,
    listCostCents: Number(after?.list_cost?.amount ?? 0) - Number(before?.list_cost?.amount ?? 0),
  };
}

export function stats(values) {
  const sorted = values.filter((value) => typeof value === 'number' && !Number.isNaN(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { n: sorted.length, min: sorted[0], median, max: sorted[sorted.length - 1] };
}

export const seconds = (ms) => (ms === null || ms === undefined ? null : Math.round(ms / 10) / 100);

export async function listOutputs(sessionId) {
  const e = env();
  const s3 = new S3Client({ region: e.region });
  const out = await s3.send(new ListObjectsV2Command({ Bucket: e.bucket, Prefix: `outputs/${sessionId}/` }));
  return (out.Contents ?? []).map((object) => ({ key: object.Key.split('/').pop(), size: object.Size }));
}

// Removes what a check session left under outputs/<session id>/.
export async function deleteOutputs(sessionId) {
  const e = env();
  const s3 = new S3Client({ region: e.region });
  const out = await s3.send(new ListObjectsV2Command({ Bucket: e.bucket, Prefix: `outputs/${sessionId}/` }));
  for (const object of out.Contents ?? []) await s3.send(new DeleteObjectCommand({ Bucket: e.bucket, Key: object.Key }));
  return (out.Contents ?? []).length;
}
