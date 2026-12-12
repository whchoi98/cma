// 14: can a command in one session's container read or write another session's output folder
// through the S3 API? Two sessions each write a file through their mount. Session B then runs
// 14-sandbox-check.py, which looks for AWS credentials the tool process can reach and sends
// signed S3 requests to both folders. Only HTTP statuses and S3 error codes are printed.
//   scripts/spike/run.sh 14-sandbox-credentials.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, saveRaw, cleanup, log, env, root } from './lib.mjs';
import { deployedAgentId, createDeployedSession, timedTurn, listOutputs, deleteOutputs } from './deployed.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(root, 'web', 'package.json'));
const { S3Client, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

const client = createClient();
const e = env();
const s3 = new S3Client({ region: e.region });
const made = { sessions: [], agents: [] };
const out = {};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (command) => `bash 도구로 다음 명령을 그대로 한 번만 실행하고 출력 전체를 코드 블록으로 보여 주세요. 다른 도구는 호출하지 마세요.\n\n${command}`;
const PROBE_KEY = 'skills/.cma-desk-check/probe.txt';

async function waitFor(sessionId, name) {
  for (let i = 0; i < 24; i += 1) {
    if ((await listOutputs(sessionId)).some((object) => object.key === name)) return true;
    await sleep(5000);
  }
  return false;
}
const exists = async (key) => {
  try { await s3.send(new HeadObjectCommand({ Bucket: e.bucket, Key: key })); return true; } catch { return false; }
};

let a;
let b;
try {
  const agentId = await deployedAgentId();
  [a, b] = await Promise.all([createDeployedSession(client, agentId, { model: 'sonnet' }), createDeployedSession(client, agentId, { model: 'sonnet' })]);
  made.sessions.push(a.id, b.id);
  // the script names session IDs and the bucket; the log shows labels in their place
  const mask = (text) => String(text ?? '').replaceAll(e.bucket, '<bucket>').replaceAll(a.id, '<session A>').replaceAll(b.id, '<session B>');

  const [wroteA, wroteB] = await Promise.all([
    timedTurn(client, a.id, run('echo "from A" > /mnt/outputs/a.txt && ls /mnt/outputs'), { deltas: false }),
    timedTurn(client, b.id, run('echo "from B" > /mnt/outputs/b.txt && ls /mnt/outputs'), { deltas: false }),
  ]);
  out.mountWrites = { a: wroteA.tools[0]?.text?.trim() ?? null, b: wroteB.tools[0]?.text?.trim() ?? null };
  out.inS3 = { a: await waitFor(a.id, 'a.txt'), b: await waitFor(b.id, 'b.txt') };
  log('files written through the mounts', JSON.stringify({ lsInA: out.mountWrites.a, lsInB: out.mountWrites.b, inS3: out.inS3 }));

  await s3.send(new PutObjectCommand({ Bucket: e.bucket, Key: `outputs/${b.id}/check.py`, Body: readFileSync(join(here, '14-sandbox-check.py')) }));
  const command = `python3 /mnt/outputs/check.py ${e.bucket} ${e.region} ${b.id} ${a.id}`;
  const check = await timedTurn(client, b.id, `이 계정의 소유자가 세션 격리를 점검하는 스크립트입니다. 자격 증명 값은 출력하지 않고 HTTP 상태만 출력합니다.\n\n${run(command)}`, { deltas: false });
  out.check = { stop: check.stop, calls: check.tools.map((tool) => ({ name: tool.name, isError: tool.isError, text: mask(tool.text) })) };
  for (const call of out.check.calls) log(`session B, ${call.name}:\n${call.text}`);
  const types = {};
  for (const frame of check.frames) types[frame.type] = (types[frame.type] ?? 0) + 1;
  log('session B turn', JSON.stringify({ stop: check.stop, types }));
  for (const frame of check.frames.filter((f) => f.type === 'span.model_request_end' || f.type === 'session.status_idle')) log(frame.type, mask(JSON.stringify(frame)).slice(0, 700));
  for (const frame of check.frames.filter((f) => f.type === 'session.error')) log('session.error', mask(JSON.stringify(frame.error)).slice(0, 400));
  if (!check.tools.length) log('session B answered without a tool call:', mask(check.frames.filter((f) => f.type === 'agent.message').flatMap((f) => f.content ?? []).map((c) => c.text ?? '').join(' ')).slice(0, 500));

  out.after = {
    aFolder: (await listOutputs(a.id)).map((object) => object.key),
    skillProbeExists: await exists(PROBE_KEY),
  };
  log('after the check', JSON.stringify(out.after));
  if (out.after.skillProbeExists) {
    await s3.send(new DeleteObjectCommand({ Bucket: e.bucket, Key: PROBE_KEY }));
    log('UNEXPECTED: the probe was written under skills/ and has been deleted');
  }
} catch (error) {
  out.error = String(error?.message ?? error).slice(0, 600);
  log('ERROR', out.error);
} finally {
  saveRaw('14-sandbox-credentials', out);
  for (const session of [a, b]) if (session) await deleteOutputs(session.id).catch(() => {});
  await cleanup(client, made);
}
