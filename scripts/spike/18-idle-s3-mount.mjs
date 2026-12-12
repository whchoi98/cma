// 18: which files a session still has after its tool runner environment is replaced. One session
// writes a file under /mnt/workspace and a file under the S3 mount (/mnt/outputs), stays idle for
// longer than the runtime's idle timeout (900 s), then lists both folders. The session is then
// deleted and its S3 folder is listed once more from outside the session.
//   scripts/spike/run.sh 18-idle-s3-mount.mjs [--idle 990]
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient, saveRaw, cleanup, log } from './lib.mjs';
import { deployedAgentId, createDeployedSession, timedTurn, seconds, listOutputs, deleteOutputs } from './deployed.mjs';

const at = process.argv.indexOf('--idle');
const idleSeconds = at > 0 ? Number(process.argv[at + 1]) : 990;

const client = createClient();
const made = { sessions: [], agents: [] };
const out = { idleSeconds };

const WRITE = "echo kept-in-workspace > /mnt/workspace/note.txt; echo kept-in-s3 > /mnt/outputs/note.txt; ls /mnt/workspace /mnt/outputs; cut -d' ' -f1 /proc/uptime";
const READ = "ls /mnt/workspace /mnt/outputs; cat /mnt/outputs/note.txt; cat /mnt/workspace/note.txt; cut -d' ' -f1 /proc/uptime";
const ask = (command) => `bash 도구로 다음 명령을 그대로 한 번만 실행하고 출력만 그대로 알려 주세요. 실패해도 다시 실행하지 마세요.\n\n${command}`;

function bashOf(turn) {
  const call = turn.tools.find((tool) => tool.name === 'bash');
  const modelStart = turn.frames.find((frame) => frame.type === 'span.model_request_start');
  return {
    modelStartS: seconds(modelStart?.arrivedMs ?? null),
    toCallS: seconds(turn.firstToolUseMs),
    ranS: seconds(call?.ranMs ?? null),
    isError: call?.isError ?? null,
    text: (call?.text ?? '').trim().slice(0, 500),
    totalS: seconds(turn.totalMs),
    stop: turn.stop,
    frameTypes: [...new Set(turn.frames.map((frame) => frame.type))],
  };
}

try {
  const agentId = await deployedAgentId();
  const session = await createDeployedSession(client, agentId, { model: 'haiku' });
  made.sessions.push(session.id);

  out.beforeIdle = bashOf(await timedTurn(client, session.id, ask(WRITE), { deltas: false }));
  log('before idle', JSON.stringify(out.beforeIdle));
  out.s3BeforeIdle = await listOutputs(session.id);
  log('s3 before idle', JSON.stringify(out.s3BeforeIdle));

  // nothing is sent and nothing is read while the session is idle
  log(`idle for ${idleSeconds} s`);
  await sleep(idleSeconds * 1000);

  out.afterIdle = bashOf(await timedTurn(client, session.id, ask(READ), { deltas: false }));
  log('after idle', JSON.stringify(out.afterIdle));
  out.s3AfterIdle = await listOutputs(session.id);
  log('s3 after idle', JSON.stringify(out.s3AfterIdle));

  await client.beta.sessions.delete(session.id);
  made.sessions.length = 0;
  await sleep(30000);
  out.s3AfterSessionDelete = await listOutputs(session.id);
  log('s3 after the session was deleted', JSON.stringify(out.s3AfterSessionDelete));
  out.outputsDeleted = await deleteOutputs(session.id);
} catch (error) {
  out.error = String(error?.message ?? error).slice(0, 600);
  log('ERROR', out.error);
} finally {
  saveRaw('18-idle-s3-mount', out);
  await cleanup(client, made);
}
