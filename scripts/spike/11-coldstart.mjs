// 11: how long the first tool call of a new session takes, and what the wait is made of.
// Sequential new sessions run four turns (echo, echo, a Python import, the same import again);
// then the same number of sessions start at the same moment and run the first turn only.
//   scripts/spike/run.sh 11-coldstart.mjs [--runs 5]
import { createClient, saveRaw, cleanup, log } from './lib.mjs';
import { deployedAgentId, createDeployedSession, timedTurn, stats, seconds } from './deployed.mjs';

const at = process.argv.indexOf('--runs');
const runs = at > 0 ? Number(process.argv[at + 1]) : 5;
const client = createClient();
const made = { sessions: [], agents: [] };
const out = { runs, sequential: [], parallel: [] };

const run = (command) => `bash 도구로 다음 명령을 그대로 한 번만 실행하고 출력만 알려 주세요. 다른 도구는 호출하지 마세요.\n\n${command}`;
const ECHO = "echo ready; cut -d' ' -f1 /proc/uptime";
const IMPORT = 'python3 -c "import time; t=time.time(); import pandas, matplotlib; print(round(time.time()-t, 2))"';

// The bash call of a turn: seconds from the message to the call, and how long the call ran.
// modelStartS is when the first model request of the turn started.
function bashOf(turn) {
  const call = turn.tools.find((tool) => tool.name === 'bash');
  const modelStart = turn.frames.find((frame) => frame.type === 'span.model_request_start');
  return { modelStartS: seconds(modelStart?.arrivedMs ?? null), toCallS: seconds(turn.firstToolUseMs), ranS: seconds(call?.ranMs ?? null), text: (call?.text ?? '').trim().slice(0, 80), totalS: seconds(turn.totalMs), stop: turn.stop };
}

try {
  const agentId = await deployedAgentId();
  for (let i = 0; i < runs; i += 1) {
    const session = await createDeployedSession(client, agentId, { model: 'haiku' });
    made.sessions.push(session.id);
    const row = { createS: seconds(session.createMs) };
    row.echo1 = bashOf(await timedTurn(client, session.id, run(ECHO), { deltas: false }));
    row.echo2 = bashOf(await timedTurn(client, session.id, run(ECHO), { deltas: false }));
    row.import1 = bashOf(await timedTurn(client, session.id, run(IMPORT), { deltas: false }));
    row.import2 = bashOf(await timedTurn(client, session.id, run(IMPORT), { deltas: false }));
    out.sequential.push(row);
    log('sequential', i + 1, JSON.stringify(row));
  }
  const sessions = await Promise.all(Array.from({ length: runs }, () => createDeployedSession(client, agentId, { model: 'haiku' })));
  made.sessions.push(...sessions.map((s) => s.id));
  const turns = await Promise.all(sessions.map((s) => timedTurn(client, s.id, run(ECHO), { deltas: false })));
  out.parallel = turns.map((turn, i) => ({ createS: seconds(sessions[i].createMs), echo1: bashOf(turn) }));
  for (const row of out.parallel) log('parallel', JSON.stringify(row));
  out.summary = {
    echo1Ran: stats(out.sequential.map((r) => r.echo1.ranS)),
    echo2Ran: stats(out.sequential.map((r) => r.echo2.ranS)),
    import1Ran: stats(out.sequential.map((r) => r.import1.ranS)),
    import2Ran: stats(out.sequential.map((r) => r.import2.ranS)),
    echo1ToCall: stats(out.sequential.map((r) => r.echo1.toCallS)),
    echo2ToCall: stats(out.sequential.map((r) => r.echo2.toCallS)),
    import1ToCall: stats(out.sequential.map((r) => r.import1.toCallS)),
    import2ToCall: stats(out.sequential.map((r) => r.import2.toCallS)),
    echo1ModelStart: stats(out.sequential.map((r) => r.echo1.modelStartS)),
    echo2ModelStart: stats(out.sequential.map((r) => r.echo2.modelStartS)),
    import1ModelStart: stats(out.sequential.map((r) => r.import1.modelStartS)),
    import2ModelStart: stats(out.sequential.map((r) => r.import2.modelStartS)),
    echo1Total: stats(out.sequential.map((r) => r.echo1.totalS)),
    echo2Total: stats(out.sequential.map((r) => r.echo2.totalS)),
    import1Total: stats(out.sequential.map((r) => r.import1.totalS)),
    import2Total: stats(out.sequential.map((r) => r.import2.totalS)),
    parallelEcho1Ran: stats(out.parallel.map((r) => r.echo1.ranS)),
  };
  log('SUMMARY', JSON.stringify(out.summary));
} catch (error) {
  out.error = String(error?.message ?? error).slice(0, 600);
  log('ERROR', out.error);
} finally {
  saveRaw('11-coldstart', out);
  await cleanup(client, made);
}
