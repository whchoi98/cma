// 16: what happens to a bash call that runs longer than two minutes. The reference says a call
// with no `timeout_ms` stops after 2 minutes. One session runs `sleep 150` without the
// parameter, then the same command with `timeout_ms: 200000`.
//   scripts/spike/run.sh 16-bash-timeout.mjs
import { createClient, saveRaw, cleanup, log } from './lib.mjs';
import { deployedAgentId, createDeployedSession, timedTurn, seconds } from './deployed.mjs';

const client = createClient();
const made = { sessions: [], agents: [] };
const out = {};
const COMMAND = 'sleep 150; echo done';

const ask = (extra) => `bash 도구로 다음 명령을 그대로 한 번만 실행하고 결과만 알려 주세요. 실패해도 다시 실행하지 마세요. ${extra}\n\n${COMMAND}`;

function bashOf(turn) {
  const calls = turn.tools.filter((tool) => tool.name === 'bash');
  return {
    calls: calls.map((call) => ({ input: call.input, ranS: seconds(call.ranMs), isError: call.isError, text: (call.text ?? '').trim().slice(0, 300) })),
    totalS: seconds(turn.totalMs),
    stop: turn.stop,
  };
}

try {
  const agentId = await deployedAgentId();
  const session = await createDeployedSession(client, agentId, { model: 'haiku' });
  made.sessions.push(session.id);
  out.noTimeout = bashOf(await timedTurn(client, session.id, ask('timeout_ms 파라미터는 지정하지 마세요.'), { deltas: false, timeoutMs: 400000 }));
  log('no timeout_ms', JSON.stringify(out.noTimeout));
  out.withTimeout = bashOf(await timedTurn(client, session.id, ask('도구 입력에 timeout_ms를 200000으로 지정하세요.'), { deltas: false, timeoutMs: 400000 }));
  log('timeout_ms 200000', JSON.stringify(out.withTimeout));
} catch (error) {
  out.error = String(error?.message ?? error).slice(0, 600);
  log('ERROR', out.error);
} finally {
  saveRaw('16-bash-timeout', out);
  await cleanup(client, made);
}
