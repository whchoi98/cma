// End-to-end smoke test of the deployed agent through web/cma.js.
//   node scripts/smoke.mjs
// Prints one [PASS] or [FAIL] line per check and exits 1 when a check failed.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCma } from '../web/cma.js';
import { MODELS, toolsForMode } from '../web/modes.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'web', 'package.json'));
const { AnthropicBedrock } = require('@anthropic-ai/bedrock-sdk');
const { S3Client, ListObjectsV2Command } = require('@aws-sdk/client-s3');
const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');

const TURN_TIMEOUT_MS = 300000;
const NAMES = ['AWS_REGION', 'CMA_RUNTIME_ARN', 'CMA_BUCKET'];

// Stack outputs come from the environment, or from scripts/deploy.sh when they are not set.
function loadEnv() {
  if (NAMES.every((name) => process.env[name])) return;
  const script = `. "${join(root, 'scripts', 'deploy.sh')}"; load_env; export_cma_env; for n in ${NAMES.join(' ')}; do printf '%s=%s\\n' "$n" "\${!n}"; done`;
  const out = execFileSync('bash', ['-c', script], { encoding: 'utf8' });
  for (const line of out.trim().split('\n')) {
    const at = line.indexOf('=');
    process.env[line.slice(0, at)] = line.slice(at + 1);
  }
  delete process.env.AWS_BEARER_TOKEN_BEDROCK;
}

let failed = 0;
function check(ok, label, detail = '') {
  if (!ok) failed += 1;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` (${detail})` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tail = (id) => `…${id.slice(-4)}`;

// Sends one message and waits for the session to go idle. Returns the stop reason.
async function turn(cma, id, text) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TURN_TIMEOUT_MS);
  const iterator = cma.stream(id, { signal: controller.signal })[Symbol.asyncIterator]();
  let next = iterator.next(); // opens the stream
  await sleep(1000);
  const started = Date.now();
  await cma.send(id, { type: 'user.message', content: [{ type: 'text', text }] });
  let stop = null;
  let deltas = 0;
  try {
    for (;;) {
      const { value, done } = await next;
      if (done) break;
      if (value.type === 'event_delta') deltas += 1;
      if (value.type === 'session.status_idle') { stop = value.stop_reason?.type ?? null; break; }
      next = iterator.next();
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
    await iterator.return?.();
  }
  return { stop: stop ?? (controller.signal.aborted ? 'timeout' : 'stream_ended'), deltas, seconds: Math.round((Date.now() - started) / 100) / 10 };
}

const textOf = (events) => events.filter((e) => e.type === 'agent.message').flatMap((e) => e.content ?? []).map((b) => b.text ?? '').join('\n');
function searchUrls(events) {
  const urls = new Set();
  for (const event of events) {
    if (event.type !== 'agent.mcp_tool_result') continue;
    const text = (event.content ?? []).map((b) => b.text ?? '').join(' ');
    for (const url of text.match(/https?:\/\/[^\s"'\\)<>]+/g) ?? []) urls.add(url);
  }
  return [...urls];
}

loadEnv();
const region = process.env.AWS_REGION;
const ssm = new SSMClient({ region });
const agentId = (await ssm.send(new GetParameterCommand({ Name: '/cma-desk/agent-id' }))).Parameter.Value;
const cma = createCma({
  client: new AnthropicBedrock({ awsRegion: region }),
  agentId,
  runtimeArn: process.env.CMA_RUNTIME_ARN,
  bucket: process.env.CMA_BUCKET,
  region,
});
const s3 = new S3Client({ region });
const made = [];

try {
  for (const model of MODELS) {
    const label = model.label;
    try {
      const session = await cma.createSession({ model: model.id, tools: toolsForMode('bypass'), title: `smoke ${model.key}` });
      made.push(session.id);
      const result = await turn(cma, session.id, '강남역 지금 혼잡도를 알려 주고, 서울 12월 축제를 웹에서 찾아 출처와 함께 한 줄로 알려 주세요');
      const events = await cma.listEvents(session.id);
      const uses = events.filter((e) => e.type === 'agent.mcp_tool_use');
      const answer = textOf(events);
      const cited = searchUrls(events).filter((url) => answer.includes(url));
      check(result.stop === 'end_turn', `${label}: turn ends with end_turn`, `${result.stop}, ${result.seconds} s, ${result.deltas} deltas, session ${tail(session.id)}`);
      check(uses.some((e) => e.name.startsWith('seoul___')), `${label}: a seoul___ tool was called`, uses.filter((e) => e.name.startsWith('seoul___')).map((e) => e.name).join(', '));
      check(uses.some((e) => e.name === 'web___WebSearch'), `${label}: web___WebSearch was called`, `${uses.filter((e) => e.name === 'web___WebSearch').length} call(s)`);
      check(cited.length > 0, `${label}: the answer cites a search result URL`, `${cited.length} URL(s)`);
      check(!events.some((e) => /tool_result$/.test(e.type) && e.is_error), `${label}: no tool result is an error`);
    } catch (error) {
      check(false, `${label}: session ran`, `${error.code ?? ''} ${error.status ?? ''} ${error.message}`.trim().slice(0, 300));
    }
  }

  try {
    const session = await cma.createSession({ model: MODELS.find((m) => m.default).id, tools: toolsForMode('bypass'), title: 'smoke chart' });
    made.push(session.id);
    const result = await turn(cma, session.id, "seoul-chart Skill로 다음 데이터를 막대 차트로 만들어 주세요. 강남구 54, 송파구 66, 마포구 37 (단위: 만 명). 제목은 '자치구 인구'입니다.");
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: process.env.CMA_BUCKET, Prefix: `outputs/${session.id}/` }));
    const files = (listed.Contents ?? []).map((object) => object.Key.split('/').pop());
    check(result.stop === 'end_turn', 'chart: turn ends with end_turn', `${result.stop}, ${result.seconds} s`);
    check(files.some((name) => name.endsWith('.png')), 'chart: a PNG is in the session output folder', files.join(', '));
  } catch (error) {
    check(false, 'chart: session ran', `${error.code ?? ''} ${error.status ?? ''} ${error.message}`.trim().slice(0, 300));
  }
} finally {
  for (const id of made) {
    try {
      await cma.deleteSession(id);
    } catch (error) {
      check(false, `session ${tail(id)} deleted`, `${error.code} ${error.message}`.slice(0, 200));
    }
  }
  console.log(`deleted ${made.length} session(s)`);
}

console.log(failed === 0 ? 'Result: all checks passed.' : `Result: ${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
