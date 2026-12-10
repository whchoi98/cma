// 06: permission confirmation, session update while stopped and after a turn, deny, interrupt.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, summarize, saveFixture, saveRaw, cleanup, log, describeError, ALLOW, ASK } from './lib.mjs';

const client = createClient();
const made = { sessions: [], agents: [] };
const out = {};

const toolset = (bashPolicy) => [
  { type: 'agent_toolset_20260401', default_config: { enabled: true, permission_policy: ALLOW }, configs: [{ name: 'bash', enabled: true, permission_policy: bashPolicy }] },
  { type: 'mcp_toolset', mcp_server_name: 'seoul', default_config: { enabled: true, permission_policy: ALLOW } },
  { type: 'mcp_toolset', mcp_server_name: 'web', default_config: { enabled: true, permission_policy: ALLOW } },
];

const brief = (frame) => {
  const o = { type: frame.type };
  for (const key of ['name', 'evaluated_permission', 'evaluation', 'stop_reason', 'is_error', 'tool_use_id', 'result', 'deny_message']) {
    if (frame[key] !== undefined) o[key] = frame[key];
  }
  if (frame.type === 'user.tool_result' || frame.type === 'agent.tool_result') o.text = (frame.content ?? []).map((b) => b.text ?? `[${b.type}]`).join(' ').slice(0, 200);
  if (frame.type === 'session.error') o.error = frame.error;
  return o;
};
const show = (label, frames) => {
  log(`--- ${label}: ${frames.length} frames`);
  for (const frame of frames) {
    if (/^(span\.|session\.thread_|session\.usage)/.test(frame.type)) continue;
    log('   ', JSON.stringify(brief(frame)).slice(0, 420));
  }
};
const tryUpdate = async (label, sessionId, body) => {
  try {
    const updated = await client.beta.sessions.update(sessionId, body, { maxRetries: 0 });
    const bash = updated.agent.tools.find((t) => t.type === 'agent_toolset_20260401')?.configs?.find((c) => c.name === 'bash');
    out[label] = { ok: true, status: updated.status, bashPolicy: bash?.permission_policy?.type ?? null, agentVersion: updated.agent.version };
  } catch (error) {
    out[label] = { ok: false, ...describeError(error) };
  }
  log(label, JSON.stringify(out[label]));
};

try {
  const agent = await createTempAgent(client, { tools: toolset(ASK) });
  made.agents.push(agent.id);

  // A. ask -> update while stopped -> allow
  {
    const session = await createSession(client, agent.id);
    made.sessions.push(session.id);
    const ask = await runTurn(client, session.id, [userMessage('bash로 `echo hello-cma`를 실행하고 출력을 알려 주세요.')]);
    show('A1 ask', ask.frames);
    const use = ask.frames.find((frame) => frame.type === 'agent.tool_use' && frame.evaluated_permission === 'ask');
    out.ask = { stop: ask.idle?.stop_reason ?? null, toolUseId: Boolean(use), idsMatch: use ? ask.idle?.stop_reason?.event_ids?.includes(use.id) : null, toolUseBeforeIdleMs: use && ask.idle ? Date.parse(ask.idle.processed_at) - Date.parse(use.processed_at) : null };
    log('ask', JSON.stringify(out.ask));

    await tryUpdate('updateWhileRequiresAction', session.id, { agent: { tools: toolset(ALLOW) } });
    const afterUpdate = await client.beta.sessions.retrieve(session.id);
    out.statusWhileRequiresAction = afterUpdate.status;

    const allow = await runTurn(client, session.id, [{ type: 'user.tool_confirmation', tool_use_id: use.id, result: 'allow' }]);
    show('A2 allow', allow.frames);
    out.allow = { stop: allow.idle?.stop_reason?.type ?? null, counts: summarize(allow.frames), firstType: allow.frames[0]?.type };
    saveFixture('permission-allow', [...ask.frames, ...allow.frames]);

    // D. update after the turn ended, then see which policy the next call gets
    await tryUpdate('updateAfterTurn', session.id, { agent: { tools: toolset(ALLOW) } });
    const next = await runTurn(client, session.id, [userMessage('bash로 `echo second-call`을 실행해 주세요.')]);
    show('D next turn after the update', next.frames);
    const nextUse = next.frames.find((frame) => frame.type === 'agent.tool_use');
    out.afterUpdate = { evaluated: nextUse?.evaluated_permission ?? null, evaluation: nextUse?.evaluation ?? null, stop: next.idle?.stop_reason?.type ?? null };
    log('afterUpdate', JSON.stringify(out.afterUpdate));
    saveRaw('permission-after-update', next.frames);

    // E. the event list of the session, for the replay path (order, paging)
    const page = await client.beta.sessions.events.list(session.id, { limit: 100, order: 'asc' });
    out.list = { count: page.data.length, first: page.data[0]?.type, last: page.data.at(-1)?.type, hasMore: typeof page.hasNextPage === 'function' ? page.hasNextPage() : null, keys: Object.keys(page).filter((k) => !k.startsWith('_')).slice(0, 12) };
    log('events.list', JSON.stringify(out.list));
  }

  // B. deny with a message
  {
    const session = await createSession(client, agent.id);
    made.sessions.push(session.id);
    const ask = await runTurn(client, session.id, [userMessage('bash로 `echo hello-cma`를 실행하고 출력을 알려 주세요.')]);
    const use = ask.frames.find((frame) => frame.type === 'agent.tool_use' && frame.evaluated_permission === 'ask');
    const deny = await runTurn(client, session.id, [{ type: 'user.tool_confirmation', tool_use_id: use.id, result: 'deny', deny_message: '사용자가 이 명령을 거부했습니다. 다른 방법을 쓰지 말고 멈추세요.' }]);
    show('B deny', deny.frames);
    out.deny = { stop: deny.idle?.stop_reason?.type ?? null, counts: summarize(deny.frames), answer: textOf(deny.frames).slice(0, 200) };
    saveFixture('permission-deny', [...ask.frames, ...deny.frames]);
  }

  // C. interrupt while a command runs
  {
    const session = await createSession(client, { type: 'agent_with_overrides', id: agent.id, tools: toolset(ALLOW) });
    made.sessions.push(session.id);
    let sentAt = null;
    // update while running: expected to be refused
    let triedUpdate = false;
    const run = await runTurn(client, session.id, [userMessage('bash로 `sleep 45; echo finished`를 실행해 주세요.')], {
      onFrame: async (frame) => {
        if (frame.type === 'agent.tool_use' && sentAt === null) {
          sentAt = Date.now();
          if (!triedUpdate) { triedUpdate = true; await tryUpdate('updateWhileRunning', session.id, { agent: { tools: toolset(ASK) } }); }
          await client.beta.sessions.events.send(session.id, { events: [{ type: 'user.interrupt' }] }, { maxRetries: 0 });
        }
      },
    });
    show('C interrupt', run.frames);
    out.interrupt = { stop: run.idle?.stop_reason ?? null, msToIdle: sentAt ? Date.now() - sentAt : null, counts: summarize(run.frames) };
    saveFixture('interrupt', run.frames);
    // the session after an interrupt takes a new message
    const again = await runTurn(client, session.id, [userMessage('방금 명령은 취소했습니다. "확인"이라고만 답해 주세요.')]);
    out.afterInterrupt = { stop: again.idle?.stop_reason?.type ?? null, answer: textOf(again.frames).slice(0, 80) };
    log('afterInterrupt', JSON.stringify(out.afterInterrupt));
  }
} catch (error) {
  out.error = describeError(error);
  log('ERROR', JSON.stringify(out.error));
} finally {
  saveRaw('06-permissions-result', out);
  await cleanup(client, made);
}
log(JSON.stringify(out, null, 1).slice(0, 3000));
