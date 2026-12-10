// 07: partial text through event_deltas, and what a session on a missing runtime reports.
import { createClient, createTempAgent, createSession, runTurn, userMessage, summarize, saveFixture, saveRaw, cleanup, log, env, describeError } from './lib.mjs';

const client = createClient();
const made = { sessions: [], agents: [] };
const out = {};
try {
  const agent = await createTempAgent(client);
  made.agents.push(agent.id);

  // deltas
  {
    const session = await createSession(client, agent.id);
    made.sessions.push(session.id);
    const started = Date.now();
    let firstDeltaMs = null;
    const { frames, idle } = await runTurn(client, session.id, [userMessage('서울의 사계절을 세 문장으로 소개해 주세요.')], {
      deltas: ['agent.message', 'agent.thinking'],
      onFrame: (frame) => { if (firstDeltaMs === null && /delta/.test(frame.type)) firstDeltaMs = Date.now() - started; },
    });
    saveFixture('deltas', frames);
    out.deltas = { stop: idle?.stop_reason?.type ?? null, counts: summarize(frames), firstDeltaMs, turnMs: Date.now() - started };
    log('deltas', JSON.stringify(out.deltas));
    const seen = new Set();
    for (const frame of frames) {
      if (!/delta|agent\.message|agent\.thinking|start|stop/.test(frame.type) || seen.has(frame.type)) continue;
      seen.add(frame.type);
      log('  sample', JSON.stringify(frame).slice(0, 500));
    }
  }

  // a runtime that does not exist
  {
    const missing = env().runtimeArn.replace(/-[A-Za-z0-9]{10}$/, '-AAAAAAAAAA');
    try {
      const session = await createSession(client, agent.id, { environment_id: missing });
      made.sessions.push(session.id);
      out.missingRuntimeCreate = { ok: true, status: session.status };
      const { frames, idle } = await runTurn(client, session.id, [userMessage('bash로 `echo hi`를 실행해 주세요.')], { timeoutMs: 180000 });
      saveFixture('session-error', frames);
      out.missingRuntimeTurn = { stop: idle?.stop_reason ?? null, counts: summarize(frames), errors: frames.filter((f) => f.type === 'session.error').map((f) => f.error) };
    } catch (error) {
      out.missingRuntimeCreate = { ok: false, ...describeError(error) };
      saveFixture('session-error', [{ type: 'http_error', ...describeError(error) }]);
    }
    log('missing runtime', JSON.stringify({ create: out.missingRuntimeCreate, turn: out.missingRuntimeTurn }).slice(0, 1500));
  }
} catch (error) {
  out.error = describeError(error);
  log('ERROR', JSON.stringify(out.error));
} finally {
  saveRaw('07-deltas-result', out);
  await cleanup(client, made);
}
