// 25: a session made before the memory store was deployed. Such a session has no store, and
// neither its agent version nor its tool list has the memory toolset. Whether it takes the
// tool list the web server sends now when the permission mode changes (which carries the
// toolset), and what a turn after that does.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, saveRaw, cleanup, log, describeError, allowAllTools, ALLOW } from './lib.mjs';

const client = createClient();
const made = { sessions: [], agents: [] };
const out = {};

const TOOLSET = 'memory_toolset_20261030';
const memoryToolset = { type: TOOLSET, default_config: { enabled: true, permission_policy: ALLOW } };
const attempt = async (fn) => {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
};
const memoryCalls = (frames) => frames.filter((frame) => frame.type === 'agent.tool_use' && /^memory_/.test(frame.name ?? '')).map((frame) => frame.name);
const turnOf = (turn) => ({
  memoryCalls: memoryCalls(turn.frames),
  answer: textOf(turn.frames).slice(0, 300),
  stop: turn.idle?.stop_reason?.type ?? null,
  errors: turn.frames.filter((frame) => frame.type === 'session.error').map((frame) => frame.error?.type ?? 'error'),
});

try {
  // the agent as it was before: no memory toolset in the definition
  const agent = await createTempAgent(client);
  made.agents.push(agent.id);
  // the session as the web server made it before: its own tool list, no toolset, no store
  const session = await createSession(client, { type: 'agent_with_overrides', id: agent.id, tools: allowAllTools() });
  made.sessions.push(session.id);
  out.before = turnOf(await runTurn(client, session.id, [userMessage('"준비됐습니다"라고만 답하세요.')]));
  log('before', JSON.stringify(out.before));

  // what a change of the permission mode sends now: the whole tool list, with the toolset
  const update = await attempt(() => client.beta.sessions.update(session.id, { agent: { tools: [...allowAllTools(), memoryToolset] } }, { maxRetries: 0 }));
  out.update = update.ok ? { ok: true } : update;
  log('update', JSON.stringify(out.update));

  out.after = turnOf(await runTurn(client, session.id, [userMessage('이전 대화에서 기억해 둔 내용이 있는지 확인하고 한 문장으로 답하세요.')]));
  log('after', JSON.stringify(out.after));

  // and back, as a second change of the mode would send it
  const again = await attempt(() => client.beta.sessions.update(session.id, { agent: { tools: [...allowAllTools(), memoryToolset] } }, { maxRetries: 0 }));
  out.updateAgain = again.ok ? { ok: true } : again;
} catch (error) {
  out.failed = describeError(error);
  log('FAILED', JSON.stringify(out.failed));
} finally {
  await cleanup(client, made);
  saveRaw('25-memory-older-session', out);
  log('RESULT', JSON.stringify(out, null, 1));
}
