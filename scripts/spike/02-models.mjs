// 02: the three models. One temporary agent, one session per model through agent_with_overrides.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, summarize, saveFixture, saveRaw, cleanup, log, MODELS, describeError } from './lib.mjs';

const client = createClient();
const made = { sessions: [], agents: [] };
const results = {};

try {
  const agent = await createTempAgent(client);
  made.agents.push(agent.id);
  saveRaw('agent-create-response', agent);
  log('agent created, version', agent.version, 'keys', Object.keys(agent).join(','));

  for (const [label, model] of Object.entries(MODELS)) {
    const started = Date.now();
    try {
      const session = await createSession(client, { type: 'agent_with_overrides', id: agent.id, model });
      made.sessions.push(session.id);
      if (label === 'sonnet') saveRaw('session-create-response', session);
      const createdMs = Date.now() - started;
      const { frames, idle, firstFrameMs } = await runTurn(client, session.id, [userMessage('한 문장으로 자기소개를 해 주세요')]);
      results[label] = {
        model,
        createMs: createdMs,
        firstFrameMs,
        turnMs: Date.now() - started - createdMs,
        stop: idle?.stop_reason?.type ?? null,
        counts: summarize(frames),
        text: textOf(frames).slice(0, 200),
      };
      if (label === 'sonnet') saveFixture('text-turn', frames);
    } catch (error) {
      results[label] = { model, error: describeError(error) };
    }
    log(label, JSON.stringify(results[label]));
  }
} finally {
  await cleanup(client, made);
}
saveRaw('02-models-result', results);
const ok = Object.values(results).every((r) => r.stop === 'end_turn' && r.counts?.['agent.message']);
log(ok ? 'PASS: three models answered with end_turn' : 'FAIL: see the results above');
process.exit(ok ? 0 : 1);
