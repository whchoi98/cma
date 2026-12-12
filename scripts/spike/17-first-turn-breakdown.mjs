// 17: where the extra time of a new session's first turn goes. New sessions run two turns
// without tools; for each turn the script prints when the frames that mark the stages arrived
// (seconds from the moment the message was sent).
//   scripts/spike/run.sh 17-first-turn-breakdown.mjs [--runs 3]
import { createClient, saveRaw, cleanup, log } from './lib.mjs';
import { deployedAgentId, createDeployedSession, timedTurn, stats, seconds } from './deployed.mjs';

const at = process.argv.indexOf('--runs');
const runs = at > 0 ? Number(process.argv[at + 1]) : 3;
const client = createClient();
const made = { sessions: [], agents: [] };
const out = { runs, rows: [] };

const firstOf = (frames, type) => seconds(frames.find((frame) => frame.type === type)?.arrivedMs ?? null);

// The stages of one turn: the session starts running, the model request starts, the first
// piece of the answer arrives, the model request ends, the session goes idle.
function stages(turn) {
  return {
    running: firstOf(turn.frames, 'session.status_running'),
    modelStart: firstOf(turn.frames, 'span.model_request_start'),
    firstDelta: seconds(turn.firstDeltaMs),
    modelEnd: firstOf(turn.frames, 'span.model_request_end'),
    idle: seconds(turn.totalMs),
  };
}

try {
  const agentId = await deployedAgentId();
  for (let i = 0; i < runs; i += 1) {
    const session = await createDeployedSession(client, agentId, { model: 'haiku' });
    made.sessions.push(session.id);
    const t1 = stages(await timedTurn(client, session.id, '도구를 사용하지 말고 "준비됐습니다"라고만 답해 주세요.'));
    const t2 = stages(await timedTurn(client, session.id, '도구를 사용하지 말고 "확인했습니다"라고만 답해 주세요.'));
    out.rows.push({ t1, t2 });
    log('run', i + 1, JSON.stringify({ t1, t2 }));
  }
  const col = (turn, key) => stats(out.rows.map((row) => row[turn][key]));
  out.summary = Object.fromEntries(['t1', 't2'].map((turn) => [turn, Object.fromEntries(['running', 'modelStart', 'firstDelta', 'modelEnd', 'idle'].map((key) => [key, col(turn, key)]))]));
  log('SUMMARY', JSON.stringify(out.summary));
} catch (error) {
  out.error = String(error?.message ?? error).slice(0, 600);
  log('ERROR', out.error);
} finally {
  saveRaw('17-first-turn-breakdown', out);
  await cleanup(client, made);
}
