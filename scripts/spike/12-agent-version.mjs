// 12: which agent version a session uses after the agent is updated. A temporary agent answers
// with one fixed word per version, so the answer shows the version the turn ran with.
//   scripts/spike/run.sh 12-agent-version.mjs
import { createClient, createTempAgent, runTurn, userMessage, textOf, saveRaw, cleanup, log, env, MODELS, describeError } from './lib.mjs';

const client = createClient();
const e = env();
const made = { sessions: [], agents: [] };
const out = {};
const system = (word) => `어떤 메시지를 받아도 정확히 "${word}" 한 단어로만 답하세요. 도구는 호출하지 마세요.`;
const ask = async (sessionId) => textOf((await runTurn(client, sessionId, [userMessage('지금 답하세요.')])).frames).trim().slice(0, 40);
const open = async (agent) => {
  const session = await client.beta.sessions.create({ agent, environment_id: e.runtimeArn, title: 'cma-desk blog check' }, { maxRetries: 0 });
  made.sessions.push(session.id);
  return session;
};
const versionOf = async (sessionId) => (await client.beta.sessions.retrieve(sessionId)).agent?.version ?? null;

try {
  const agent = await createTempAgent(client, { model: MODELS.haiku, system: system('ALPHA') });
  made.agents.push(agent.id);
  out.created = { version: agent.version };

  const before = await open(agent.id);
  out.beforeUpdate = { sessionAgentVersion: before.agent?.version ?? null, answer: await ask(before.id) };
  log('session opened before the update', JSON.stringify(out.beforeUpdate));

  const updated = await client.beta.agents.update(agent.id, { system: system('BETA'), version: agent.version });
  out.updated = { version: updated.version };
  log('agent updated', JSON.stringify(out.updated));

  out.sameSessionAfterUpdate = { answer: await ask(before.id), sessionAgentVersion: await versionOf(before.id) };
  log('same session after the update', JSON.stringify(out.sameSessionAfterUpdate));

  const latest = await open(agent.id);
  out.newSessionById = { sessionAgentVersion: latest.agent?.version ?? null, answer: await ask(latest.id) };
  log('new session by agent ID', JSON.stringify(out.newSessionById));

  const pinned = await open({ type: 'agent', id: agent.id, version: agent.version });
  out.newSessionPinnedToFirst = { sessionAgentVersion: pinned.agent?.version ?? null, answer: await ask(pinned.id) };
  log('new session pinned to the first version', JSON.stringify(out.newSessionPinnedToFirst));

  const versions = [];
  for await (const version of client.beta.agents.versions.list(agent.id)) versions.push(version.version);
  out.versionsListed = versions;
  log('versions listed', JSON.stringify(versions));
} catch (error) {
  out.error = describeError(error);
  log('ERROR', JSON.stringify(out.error));
} finally {
  saveRaw('12-agent-version', out);
  await cleanup(client, made);
}
