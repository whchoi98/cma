// 13: does a turn finish when nothing is connected to the session? The client drops its stream
// at the first tool call, waits without any connection, and then reads the event list and the
// output folder.
//   scripts/spike/run.sh 13-detached-turn.mjs
import { createClient, saveRaw, cleanup, log } from './lib.mjs';
import { deployedAgentId, createDeployedSession, timedTurn, listOutputs, deleteOutputs, seconds } from './deployed.mjs';

const client = createClient();
const made = { sessions: [], agents: [] };
const out = {};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const REQUEST = "seoul-chart Skill로 다음 데이터를 막대 차트로 만들어 주세요. 강남구 54, 송파구 66, 마포구 37 (단위: 만 명). 제목은 '자치구 인구'입니다.";

try {
  const agentId = await deployedAgentId();
  const session = await createDeployedSession(client, agentId, { model: 'sonnet' });
  made.sessions.push(session.id);
  const sentAt = Date.now();
  const turn = await timedTurn(client, session.id, REQUEST, {
    deltas: false,
    onFrame: (frame) => (frame.type === 'agent.tool_use' ? 'stop' : undefined),
  });
  out.dropped = { atS: seconds(turn.totalMs), framesSeen: turn.frames.length, lastFrame: turn.frames.at(-1)?.type ?? null };
  log('stream dropped', JSON.stringify(out.dropped));

  // nothing is connected from here; the status is read once every five seconds
  const polls = [];
  let status = null;
  for (let i = 0; i < 60; i += 1) {
    await sleep(5000);
    status = (await client.beta.sessions.retrieve(session.id)).status;
    polls.push({ atS: seconds(Date.now() - sentAt), status });
    if (status === 'idle') break;
  }
  out.idleAtS = polls.at(-1)?.atS ?? null;
  out.statusesSeen = [...new Set(polls.map((p) => p.status))];

  const events = [];
  for await (const event of client.beta.sessions.events.list(session.id, { limit: 100, order: 'asc' })) events.push(event);
  const dropTime = sentAt + turn.totalMs;
  const after = events.filter((event) => event.processed_at && Date.parse(event.processed_at) > dropTime);
  const idle = events.filter((event) => event.type === 'session.status_idle').at(-1);
  const answer = events.filter((event) => event.type === 'agent.message').at(-1);
  out.events = {
    total: events.length,
    afterTheDrop: after.length,
    typesAfterTheDrop: Object.fromEntries(Object.entries(after.reduce((acc, event) => ({ ...acc, [event.type]: (acc[event.type] ?? 0) + 1 }), {}))),
    stop: idle?.stop_reason?.type ?? null,
    answerChars: (answer?.content ?? []).map((block) => block.text ?? '').join('').length,
    toolErrors: events.filter((event) => /tool_result$/.test(event.type) && event.is_error).length,
  };
  out.outputs = await listOutputs(session.id);
  log('result', JSON.stringify(out));
  out.outputsDeleted = await deleteOutputs(session.id);
} catch (error) {
  out.error = String(error?.message ?? error).slice(0, 600);
  log('ERROR', out.error);
} finally {
  saveRaw('13-detached-turn', out);
  await cleanup(client, made);
}
