// Shared helpers for the phase 1 verification scripts. Run them through scripts/spike/run.sh,
// which exports the stack outputs these helpers read.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMasker } from './mask.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const root = join(here, '..', '..');
const require = createRequire(join(root, 'web', 'package.json'));
const { AnthropicBedrock } = require('@anthropic-ai/bedrock-sdk');

export const MODELS = {
  opus: 'global.anthropic.claude-opus-5-5',
  sonnet: 'global.anthropic.claude-sonnet-5-5',
  haiku: 'global.anthropic.claude-haiku-5-5',
};

export function env() {
  const names = ['AWS_REGION', 'CMA_RUNTIME_ARN', 'CMA_SESSION_ROLE_ARN', 'CMA_SEOUL_GATEWAY_ARN', 'CMA_WEB_GATEWAY_ARN', 'CMA_BUCKET'];
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`missing environment: ${missing.join(', ')} (run through scripts/spike/run.sh)`);
  return {
    region: process.env.AWS_REGION,
    runtimeArn: process.env.CMA_RUNTIME_ARN,
    sessionRoleArn: process.env.CMA_SESSION_ROLE_ARN,
    seoulGatewayArn: process.env.CMA_SEOUL_GATEWAY_ARN,
    webGatewayArn: process.env.CMA_WEB_GATEWAY_ARN,
    bucket: process.env.CMA_BUCKET,
  };
}

// The requests the client sent, newest last: method, URL and the headers worth recording.
export const requests = [];

export function createClient(options = {}) {
  return new AnthropicBedrock({
    awsRegion: process.env.AWS_REGION,
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        method: init?.method ?? 'GET',
        url: String(url),
        beta: headers.get('anthropic-beta'),
        version: headers.get('anthropic-version'),
        signed: (headers.get('authorization') ?? '').startsWith('AWS4-HMAC-SHA256'),
      });
      return fetch(url, init);
    },
    ...options,
  });
}

export function log(...parts) {
  console.log(...parts);
}

export const ALLOW = { type: 'always_allow' };
export const ASK = { type: 'always_ask' };

export function mcpServers(e = env()) {
  return [
    { type: 'aws_agentcore_gateway', name: 'seoul', gateway_arn: e.seoulGatewayArn },
    { type: 'aws_agentcore_gateway', name: 'web', gateway_arn: e.webGatewayArn },
  ];
}

// Every built-in and MCP tool allowed without confirmation.
export function allowAllTools() {
  return [
    { type: 'agent_toolset_20260401', default_config: { enabled: true, permission_policy: ALLOW } },
    { type: 'mcp_toolset', mcp_server_name: 'seoul', default_config: { enabled: true, permission_policy: ALLOW } },
    { type: 'mcp_toolset', mcp_server_name: 'web', default_config: { enabled: true, permission_policy: ALLOW } },
  ];
}

export async function createTempAgent(client, overrides = {}) {
  const e = env();
  return client.beta.agents.create(
    {
      name: `cma-desk-spike-${Date.now()}`,
      description: 'Temporary agent of the CMA Desk phase 1 verification. Safe to archive.',
      model: MODELS.sonnet,
      system: 'You are a concise assistant used in an API verification. Answer in Korean.',
      execution_identity: { type: 'aws_role', role_arn: e.sessionRoleArn },
      mcp_servers: mcpServers(e),
      tools: allowAllTools(),
      ...overrides,
    },
    { maxRetries: 0 },
  );
}

export async function createSession(client, agent, params = {}) {
  const e = env();
  return client.beta.sessions.create(
    {
      agent,
      environment_id: e.runtimeArn,
      execution_identity: { type: 'aws_role', role_arn: e.sessionRoleArn },
      title: 'cma-desk spike',
      ...params,
    },
    { maxRetries: 0 },
  );
}

// Opens the stream, sends `events`, and collects frames until the session goes idle or ends.
// Returns { frames, idle, firstFrameMs }. `idle` is the session.status_idle frame, if any.
export async function runTurn(client, sessionId, events, { deltas, timeoutMs = 240000, onFrame } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('turn timed out')), timeoutMs);
  const frames = [];
  let idle = null;
  let firstFrameMs = null;
  const started = Date.now();
  try {
    const stream = await client.beta.sessions.events.stream(
      sessionId,
      deltas ? { event_deltas: deltas } : undefined,
      { signal: controller.signal },
    );
    if (events?.length) {
      await client.beta.sessions.events.send(sessionId, { events }, { maxRetries: 0 });
    }
    for await (const frame of stream) {
      if (firstFrameMs === null) firstFrameMs = Date.now() - started;
      frames.push(frame);
      if (onFrame) await onFrame(frame, frames);
      if (frame.type === 'session.status_idle') { idle = frame; break; }
      if (frame.type === 'session.status_terminated' || frame.type === 'session.deleted') break;
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return { frames, idle, firstFrameMs };
}

export function userMessage(text) {
  return { type: 'user.message', content: [{ type: 'text', text }] };
}

export function textOf(frames) {
  return frames
    .filter((frame) => frame.type === 'agent.message')
    .flatMap((frame) => frame.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

export function summarize(frames) {
  const counts = {};
  for (const frame of frames) counts[frame.type] = (counts[frame.type] ?? 0) + 1;
  return counts;
}

function masker() {
  const e = env();
  const tail = (arn) => arn.split('/').pop();
  return createMasker({
    literals: {
      [e.bucket]: '<bucket>',
      [tail(e.runtimeArn)]: 'cma_desk_runner-<id>',
      [tail(e.seoulGatewayArn)]: 'cma-desk-seoul-<id>',
      [tail(e.webGatewayArn)]: 'cma-desk-web-search-<id>',
    },
  });
}

// Web search results carry long excerpts of third-party pages. A fixture keeps the shape and
// the first 200 characters of each excerpt.
function trimSearchResults(frame) {
  if (frame?.type !== 'agent.mcp_tool_result' || !Array.isArray(frame.content)) return frame;
  const content = frame.content.map((block) => {
    if (block.type !== 'text' || !block.text.startsWith('{')) return block;
    try {
      const parsed = JSON.parse(block.text);
      if (!Array.isArray(parsed.results)) return block;
      parsed.results = parsed.results.map((result) => (typeof result.text === 'string' && result.text.length > 200 ? { ...result, text: `${result.text.slice(0, 200)}…` } : result));
      return { ...block, text: JSON.stringify(parsed) };
    } catch {
      return block;
    }
  });
  return { ...frame, content };
}

// Writes the masked frames to web/tests/fixtures/<name>.json and the raw ones to
// docs/verification/raw/<name>.json (ignored by git).
export function saveFixture(name, frames) {
  const mask = masker();
  const fixtures = join(root, 'web', 'tests', 'fixtures');
  const raw = join(root, 'docs', 'verification', 'raw');
  mkdirSync(fixtures, { recursive: true });
  mkdirSync(raw, { recursive: true });
  writeFileSync(join(raw, `${name}.json`), JSON.stringify(frames, null, 2) + '\n');
  writeFileSync(join(fixtures, `${name}.json`), JSON.stringify(mask(frames.map(trimSearchResults)), null, 2) + '\n');
  log(`saved fixture ${name}.json (${frames.length} frames)`);
}

export function saveRaw(name, value) {
  const raw = join(root, 'docs', 'verification', 'raw');
  mkdirSync(raw, { recursive: true });
  writeFileSync(join(raw, `${name}.json`), JSON.stringify(value, null, 2) + '\n');
}

// Deletes the sessions and archives the agents a script made. Failures are reported, not thrown.
export async function cleanup(client, { sessions = [], agents = [] }) {
  for (const id of sessions) {
    try { await client.beta.sessions.delete(id); log(`deleted session …${id.slice(-4)}`); }
    catch (error) { log(`could not delete session …${id.slice(-4)}: ${error.status ?? ''} ${error.message}`); }
  }
  for (const id of agents) {
    try { await client.beta.agents.archive(id); log(`archived agent …${id.slice(-4)}`); }
    catch (error) { log(`could not archive agent …${id.slice(-4)}: ${error.status ?? ''} ${error.message}`); }
  }
}

export function describeError(error) {
  return { status: error?.status, type: error?.error?.error?.type ?? error?.error?.type, message: String(error?.message ?? error).slice(0, 600) };
}
