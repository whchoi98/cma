// 19: custom tools (todo list, question, plan), a plan-mode tool set applied by a session
// update, and the input fields of write and edit.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, summarize, saveFixture, saveRaw, cleanup, log, describeError, ALLOW } from './lib.mjs';
import { CUSTOM_TOOLS } from '../../web/tools.js';

const client = createClient();
const made = { sessions: [], agents: [] };
const out = {};

const mcp = [
  { type: 'mcp_toolset', mcp_server_name: 'seoul', default_config: { enabled: true, permission_policy: ALLOW } },
  { type: 'mcp_toolset', mcp_server_name: 'web', default_config: { enabled: true, permission_policy: ALLOW } },
];
const builtin = (writing) => ({
  type: 'agent_toolset_20260401',
  default_config: { enabled: true, permission_policy: ALLOW },
  configs: ['bash', 'write', 'edit'].map((name) => (writing ? { name, enabled: true, permission_policy: ALLOW } : { name, enabled: false })),
});
const tools = (writing) => [builtin(writing), ...mcp, ...CUSTOM_TOOLS];

const brief = (frame) => {
  const o = { type: frame.type };
  for (const key of ['id', 'name', 'input', 'evaluated_permission', 'stop_reason', 'is_error', 'tool_use_id', 'custom_tool_use_id']) {
    if (frame[key] !== undefined) o[key] = frame[key];
  }
  if (/tool_result$/.test(frame.type)) o.text = (frame.content ?? []).map((b) => b.text ?? `[${b.type}]`).join(' ').slice(0, 300);
  return o;
};
const show = (label, frames) => {
  log(`--- ${label}: ${frames.length} frames`);
  for (const frame of frames) {
    if (/^(span\.|session\.thread_|session\.usage)/.test(frame.type)) continue;
    log('   ', JSON.stringify(brief(frame)).slice(0, 700));
  }
};
const customUse = (frames, name) => frames.findLast((frame) => frame.type === 'agent.custom_tool_use' && frame.name === name);
const result = (use, text, extra = {}) => ({ type: 'user.custom_tool_result', custom_tool_use_id: use.id, content: [{ type: 'text', text }], ...extra });

try {
  const agent = await createTempAgent(client, {
    tools: tools(true),
    system: 'You are a concise assistant used in an API verification. Answer in Korean. Use the TodoWrite tool to track multi-step work, AskUserQuestion to ask the user a multiple-choice question, and ExitPlanMode to present a plan when the user says plan mode is on.',
  });
  made.agents.push(agent.id);
  out.agentTools = agent.tools.map((tool) => tool.type === 'custom' ? `custom:${tool.name}` : tool.type);

  // A. todo list: the call, the stop, the result, the rest of the turn
  const session = await createSession(client, agent.id);
  made.sessions.push(session.id);
  {
    const first = await runTurn(client, session.id, [userMessage('TodoWrite 도구로 할 일 세 개(자료 조회, 정리, 답 작성)를 등록하고 첫 번째를 in_progress로 표시하세요. 등록한 뒤 "등록했습니다"라고만 답하세요.')]);
    show('A1 todo', first.frames);
    const use = customUse(first.frames, 'TodoWrite');
    out.todo = { use: use ? brief(use) : null, stop: first.idle?.stop_reason ?? null, idsMatch: use ? first.idle?.stop_reason?.event_ids?.includes(use.id) : null };
    const rest = await runTurn(client, session.id, [result(use, 'Todos have been modified successfully.')]);
    show('A2 todo result', rest.frames);
    out.todoAfter = { stop: rest.idle?.stop_reason?.type ?? null, counts: summarize(rest.frames), answer: textOf(rest.frames).slice(0, 120) };
    saveFixture('custom-todo', [...first.frames, ...rest.frames]);
  }

  // B. a question with choices
  {
    const first = await runTurn(client, session.id, [userMessage('AskUserQuestion 도구로 "어느 구를 볼까요?"를 강남구와 성동구 두 선택지로 물어보세요. 답을 받으면 그 구 이름만 답하세요.')]);
    show('B1 question', first.frames);
    const use = customUse(first.frames, 'AskUserQuestion');
    out.question = { use: use ? brief(use) : null, stop: first.idle?.stop_reason?.type ?? null };
    const rest = await runTurn(client, session.id, [result(use, 'User has answered your questions: "어느 구를 볼까요?"="성동구". You can now continue with the user\'s answers in mind.')]);
    show('B2 answer', rest.frames);
    out.questionAfter = { stop: rest.idle?.stop_reason?.type ?? null, answer: textOf(rest.frames).slice(0, 120) };
    saveFixture('custom-question', [...first.frames, ...rest.frames]);
  }

  // C. plan mode: writing tools turned off by a session update, the plan, tools back on
  // while the session waits, then the approval
  {
    try {
      const updated = await client.beta.sessions.update(session.id, { agent: { tools: tools(false) } }, { maxRetries: 0 });
      const set = updated.agent.tools.find((tool) => tool.type === 'agent_toolset_20260401');
      out.planUpdate = { ok: true, configs: set?.configs ?? null, custom: updated.agent.tools.filter((tool) => tool.type === 'custom').map((tool) => tool.name) };
    } catch (error) {
      out.planUpdate = { ok: false, ...describeError(error) };
    }
    log('planUpdate', JSON.stringify(out.planUpdate));
    const reminder = '<system-reminder>\nPlan mode is on. Do not run commands or write files. Research with the read-only tools if needed, then present your plan with the ExitPlanMode tool and wait for approval.\n</system-reminder>';
    const first = await runTurn(client, session.id, [{ type: 'user.message', content: [{ type: 'text', text: 'bash로 `echo plan-check`를 실행해 주세요.' }, { type: 'text', text: reminder }] }]);
    show('C1 plan', first.frames);
    const use = customUse(first.frames, 'ExitPlanMode');
    out.plan = { use: use ? brief(use) : null, stop: first.idle?.stop_reason?.type ?? null, bashCalls: first.frames.filter((frame) => frame.type === 'agent.tool_use' && frame.name === 'bash').length, userMessage: brief(first.frames.find((frame) => frame.type === 'user.message') ?? {}) };
    out.planUserContent = first.frames.find((frame) => frame.type === 'user.message')?.content?.map((block) => block.type) ?? null;
    if (use) {
      try {
        await client.beta.sessions.update(session.id, { agent: { tools: tools(true) } }, { maxRetries: 0 });
        out.planApproveUpdate = { ok: true };
      } catch (error) {
        out.planApproveUpdate = { ok: false, ...describeError(error) };
      }
      const rest = await runTurn(client, session.id, [result(use, 'User has approved your plan. Plan mode is off. You can now run commands and write files. Start with the plan.')]);
      show('C2 approved', rest.frames);
      out.planAfter = { stop: rest.idle?.stop_reason?.type ?? null, bashCalls: rest.frames.filter((frame) => frame.type === 'agent.tool_use' && frame.name === 'bash').length, answer: textOf(rest.frames).slice(0, 160) };
      saveFixture('plan-mode', [...first.frames, ...rest.frames]);
    } else {
      saveRaw('plan-mode-no-call', first.frames);
    }
  }

  // D. the input and the result of write, edit and read
  {
    const turn = await runTurn(client, session.id, [userMessage('write 도구로 /mnt/workspace/note.txt 에 "첫 줄\\n둘째 줄\\n셋째 줄"을 쓰고, edit 도구로 "둘째 줄"을 "바꾼 줄"로 바꾼 뒤, read 도구로 파일을 읽어 주세요. 끝나면 "완료"라고만 답하세요.')]);
    show('D write, edit, read', turn.frames);
    out.files = turn.frames.filter((frame) => frame.type === 'agent.tool_use').map((frame) => ({ name: frame.name, keys: Object.keys(frame.input ?? {}) }));
    saveFixture('write-edit', turn.frames);
  }

  // E. a wrong custom tool result id, and a result sent twice
  {
    const first = await runTurn(client, session.id, [userMessage('TodoWrite 도구로 첫 번째 할 일을 completed로 바꾸세요. 끝나면 "완료"라고만 답하세요.')]);
    const use = customUse(first.frames, 'TodoWrite');
    const rest = await runTurn(client, session.id, [result(use, 'Todos have been modified successfully.')]);
    out.secondTodo = { use: use ? brief(use) : null, stop: rest.idle?.stop_reason?.type ?? null };
    try {
      await client.beta.sessions.events.send(session.id, { events: [result(use, 'again')] }, { maxRetries: 0 });
      out.resultTwice = { ok: true };
    } catch (error) {
      out.resultTwice = { ok: false, ...describeError(error) };
    }
    log('resultTwice', JSON.stringify(out.resultTwice));
  }

  // F. custom tools named in a session's own tool list
  {
    try {
      const other = await createSession(client, { type: 'agent_with_overrides', id: agent.id, tools: tools(false) });
      made.sessions.push(other.id);
      out.override = { ok: true, tools: other.agent.tools.map((tool) => tool.type === 'custom' ? `custom:${tool.name}` : tool.type) };
    } catch (error) {
      out.override = { ok: false, ...describeError(error) };
    }
    log('override', JSON.stringify(out.override));
  }
} catch (error) {
  out.error = describeError(error);
  log('ERROR', JSON.stringify(out.error));
} finally {
  saveRaw('19-custom-tools-result', out);
  await cleanup(client, made);
}
log(JSON.stringify(out, null, 1).slice(0, 6000));
