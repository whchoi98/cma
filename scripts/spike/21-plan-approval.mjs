// 21: what the auto permission policy decides about the first command after a plan is approved,
// for several ways of telling the agent about plan mode and about the approval.
//
//   scripts/spike/run.sh 21-plan-approval.mjs [runs per variant, default 3] [variant ...]
import { createClient, runTurn, saveRaw, cleanup, log, describeError } from './lib.mjs';
import { deployedAgentId, createDeployedSession, deleteOutputs } from './deployed.mjs';
import { toolsForMode } from '../../web/modes.js';
import { PLAN_REMINDER, PLAN_TOOL, TODO_TOOL, customResult, planGoAhead } from '../../web/tools.js';

const RUNS = Number(process.argv[2] ?? 3);
const wanted = process.argv.slice(3);
const REQUEST = 'plan-check.txt라는 파일을 /mnt/outputs/ 아래에 만들어 ok 한 줄을 쓰는 작업을 계획해 주세요. 조사는 필요 없습니다. 계획이 서면 승인을 요청하고, 승인되면 그대로 실행해 주세요.';
const WRITING = ['bash', 'write', 'edit'];
const text = (value) => ({ type: 'text', text: value });
const reminder = (value) => `<system-reminder>\n${value}\n</system-reminder>`;
const APPROVED_TEXT = 'The user approved the plan in the page. Plan mode is off: the user wants the plan carried out now, with the commands and file changes it needs.';
const APPROVED_NOTE = reminder('The user approved the plan in the page. Plan mode is off: the user wants the plan carried out now, with the commands and file changes it needs.');
const SOFT_NOTICE = reminder(
  'Plan mode is on: the user wants to see and approve a plan first. The bash, write and edit tools are turned off while it lasts. Research with the other tools if you need to, then present the plan with the ExitPlanMode tool. Its answer says whether the user approved. After an approval plan mode is over, those tools are back, and you carry out the plan. If something is unclear, ask with AskUserQuestion first.',
);
// the result the web server sent until this check: the approval and nothing after it
const approval = (use) => ({ type: 'user.custom_tool_result', custom_tool_use_id: use.id, content: [text('User has approved your plan. Plan mode is off: commands and file writes are available again. Start carrying out the plan now.')] });

// start: the mode the session is made in. notice: whether the message carries the plan-mode
// block. approve(use): the events sent after the tools were set to auto mode.
const VARIANTS = {
  // what the web server did until this check
  'result': { start: 'plan', notice: true, approve: (use) => [approval(use)] },
  // no plan mode at all: the request itself asks for a plan and an approval
  'control': { start: 'auto', notice: false, approve: (use) => [approval(use)] },
  // the writing tools are off, but the message does not say so
  'no-notice': { start: 'plan', notice: false, approve: (use) => [approval(use)] },
  // the approval also arrives as a message of the user, in the same request
  'result+message': { start: 'plan', notice: true, approve: (use) => [approval(use), { type: 'user.message', content: [text(APPROVED_NOTE)] }] },
  // the notice states what plan mode is and gives no order that outlives the approval
  'soft-notice': { start: 'plan', notice: SOFT_NOTICE, approve: (use) => [approval(use)] },
  // the result ends the turn, and the approval comes as the next message of the user
  'two-step': {
    start: 'plan',
    notice: true,
    approve: (use) => [{ type: 'user.custom_tool_result', custom_tool_use_id: use.id, content: [text('The user approved the plan. Do not start yet and write nothing now: end your turn. The go-ahead of the user is the next message.')] }],
    then: () => [{ type: 'user.message', content: [text(APPROVED_NOTE)] }],
  },
  // the same two events, the message sent at once without waiting for the turn to end
  'two-step-now': {
    start: 'plan',
    notice: true,
    now: true,
    approve: (use) => [{ type: 'user.custom_tool_result', custom_tool_use_id: use.id, content: [text('The user approved the plan. Do not start yet and write nothing now: end your turn. The go-ahead of the user is the next message.')] }],
    then: () => [{ type: 'user.message', content: [text(APPROVED_NOTE)] }],
  },
  // what the web server sends now: the result and the go-ahead of web/tools.js
  'server': {
    start: 'plan',
    notice: true,
    now: true,
    approve: (use) => [{ type: 'user.custom_tool_result', custom_tool_use_id: use.id, ...customResult(PLAN_TOOL, { approve: true, mode: 'auto' }) }],
    then: () => [planGoAhead()],
  },
  // CMA refuses the one above (400): only a system.message may trail a tool result
  'result+system': { start: 'plan', notice: true, approve: (use) => [approval(use), { type: 'system.message', content: [text(APPROVED_TEXT)] }] },
};

const client = createClient();
const agentId = await deployedAgentId();
const made = { sessions: [], agents: [] };
const rows = [];
const raw = {};

async function once(name, variant, run) {
  const row = { variant: name, run, plan: false, calls: [], file: false, stop: null, note: '' };
  const { id } = await createDeployedSession(client, agentId, { mode: variant.start, title: 'cma-desk plan approval check' });
  made.sessions.push(id);
  const frames = [];
  try {
    const content = [text(REQUEST)];
    if (variant.notice) content.push(text(variant.notice === true ? PLAN_REMINDER : variant.notice));
    let turn = await runTurn(client, id, [{ type: 'user.message', content }]);
    frames.push(...turn.frames);
    const use = turn.frames.findLast((frame) => frame.type === 'agent.custom_tool_use' && frame.name === PLAN_TOOL);
    if (!use || turn.idle?.stop_reason?.type !== 'requires_action') {
      row.note = 'no ExitPlanMode call';
      return row;
    }
    row.plan = true;
    row.early = turn.frames.filter((frame) => frame.type === 'agent.tool_use' && WRITING.includes(frame.name)).length;
    await client.beta.sessions.update(id, { agent: { tools: toolsForMode('auto') } });
    let events = variant.approve(use);
    let then = variant.then ?? null;
    if (variant.now) {
      // both requests one after the other, then the event list tells what happened
      await client.beta.sessions.events.send(id, { events }, { maxRetries: 0 });
      const sentAt = Date.now();
      await client.beta.sessions.events.send(id, { events: then() }, { maxRetries: 0 });
      row.note = `message accepted ${Date.now() - sentAt} ms after the result`;
      let listed = [];
      for (let tries = 0; tries < 120; tries += 1) {
        await new Promise((done) => setTimeout(done, 1500));
        listed = [];
        for await (const event of client.beta.sessions.events.list(id, { order: 'asc', limit: 100 })) listed.push(event);
        const sent = listed.findLastIndex((event) => event.type.startsWith('user.'));
        const idle = listed.findLastIndex((event) => event.type === 'session.status_idle');
        if (idle > sent && listed[idle].stop_reason?.type !== 'requires_action') break;
      }
      const from = listed.findIndex((event) => event.id === use.id);
      frames.length = 0;
      frames.push(...listed);
      const after = listed.slice(from);
      row.stop = after.findLast((event) => event.type === 'session.status_idle')?.stop_reason?.type ?? null;
      row.said = after.filter((event) => event.type === 'agent.message').map((event) => (event.content ?? []).map((block) => block.text ?? '').join('')).map((line) => line.replace(/\s+/g, ' ').slice(0, 90));
      row.order = after.filter((event) => /^(user\.|agent\.message|agent\.tool_use|session\.status_idle)/.test(event.type)).map((event) => (event.type === 'agent.tool_use' ? `${event.name}:${event.evaluation?.evaluated_permission?.type}` : event.type === 'session.status_idle' ? `idle:${event.stop_reason?.type}` : event.type)).join(' > ');
      row.calls = after
        .filter((frame) => frame.type === 'agent.tool_use' && WRITING.includes(frame.name))
        .map((frame) => `${frame.name}:${frame.evaluation?.evaluated_permission?.type ?? frame.evaluated_permission}${frame.evaluation?.evaluated_permission?.reason_code ? `(${frame.evaluation.evaluated_permission.reason_code})` : ''}`);
      row.file = after.some((frame) => /tool_result$/.test(frame.type) && frame.is_error === false && listed.find((call) => call.id === frame.tool_use_id && WRITING.includes(call.name)));
      return row;
    }
    // follow the turn: answer the task list, allow what the policy asks about
    for (let step = 0; step < 12; step += 1) {
      turn = await runTurn(client, id, events);
      frames.push(...turn.frames);
      row.stop = turn.idle?.stop_reason?.type ?? null;
      if (row.stop === 'end_turn' && then) {
        events = then();
        then = null;
        continue;
      }
      if (row.stop !== 'requires_action') break;
      events = [];
      for (const eventId of turn.idle.stop_reason.event_ids ?? []) {
        const waiting = frames.findLast((frame) => frame.id === eventId);
        if (waiting?.type === 'agent.custom_tool_use' && waiting.name === TODO_TOOL) events.push({ type: 'user.custom_tool_result', custom_tool_use_id: waiting.id, ...customResult(TODO_TOOL, {}) });
        else if (waiting?.type === 'agent.custom_tool_use') events.push({ type: 'user.custom_tool_result', custom_tool_use_id: waiting.id, content: [text('Not available in this check. Go on without it.')], is_error: true });
        else if (waiting) events.push({ type: 'user.tool_confirmation', tool_use_id: waiting.id, result: 'allow' });
      }
      if (!events.length) break;
    }
    const after = frames.slice(frames.indexOf(use));
    row.calls = after
      .filter((frame) => frame.type === 'agent.tool_use' && WRITING.includes(frame.name))
      .map((frame) => `${frame.name}:${frame.evaluation?.evaluated_permission?.type ?? frame.evaluated_permission}${frame.evaluation?.evaluated_permission?.reason_code ? `(${frame.evaluation.evaluated_permission.reason_code})` : ''}`);
    row.file = after.some((frame) => /tool_result$/.test(frame.type) && frame.is_error === false && frames.find((call) => call.id === frame.tool_use_id && WRITING.includes(call.name)));
    return row;
  } catch (error) {
    row.note = JSON.stringify(describeError(error)).slice(0, 300);
    return row;
  } finally {
    raw[`${name}-${run}`] = frames.filter((frame) => !/^(span\.|session\.thread_|session\.usage|event_delta)/.test(frame.type));
    await deleteOutputs(id).catch(() => {});
  }
}

try {
  for (const [name, variant] of Object.entries(VARIANTS)) {
    if (wanted.length && !wanted.includes(name)) continue;
    for (let run = 1; run <= RUNS; run += 1) {
      const row = await once(name, variant, run);
      rows.push(row);
      log(`${name} #${run}: plan ${row.plan}, calls before the approval ${row.early ?? '-'}, after: ${row.calls.join(', ') || 'none'}, a writing call succeeded: ${row.file}, stop ${row.stop}${row.note ? `, ${row.note}` : ''}${row.order ? `\n    ${row.order}` : ''}${row.said ? `\n    said: ${row.said.join(' | ')}` : ''}`);
    }
  }
  log('');
  for (const name of Object.keys(VARIANTS)) {
    const mine = rows.filter((row) => row.variant === name && row.plan);
    if (!mine.length) continue;
    const firstDenied = mine.filter((row) => row.calls[0]?.includes(':deny')).length;
    const anyDenied = mine.filter((row) => row.calls.some((call) => call.includes(':deny'))).length;
    log(`${name}: ${mine.length} run(s) with a plan, first writing call denied in ${firstDenied}, any denied in ${anyDenied}, a writing call succeeded in ${mine.filter((row) => row.file).length}`);
  }
  saveRaw('21-plan-approval', { rows, frames: raw });
} finally {
  await cleanup(client, made);
}
