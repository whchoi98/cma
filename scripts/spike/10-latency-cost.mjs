// 10: time, tokens and list cost per model, repeated. Each run is a new session of the deployed
// agent: two turns without tools (the second shows the prompt cache), then, for fewer runs, one
// turn that calls Seoul MCP and web search.
//   scripts/spike/run.sh 10-latency-cost.mjs [--runs 5] [--tool-runs 3]
import { createClient, saveRaw, cleanup, log } from './lib.mjs';
import { deployedAgentId, createDeployedSession, timedTurn, usageDelta, stats, seconds } from './deployed.mjs';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? Number(process.argv[at + 1]) : fallback;
};
const runs = arg('--runs', 5);
const toolRuns = arg('--tool-runs', 3);
const client = createClient();
const made = { sessions: [], agents: [] };
const out = { runs, toolRuns, plain: {}, tool: {} };

const QUESTION_1 = '서울을 한 문장으로 소개해 주세요. 도구는 호출하지 마세요.';
const QUESTION_2 = '부산도 한 문장으로 소개해 주세요. 도구는 호출하지 마세요.';
const TOOL_QUESTION = '강남역 지금 혼잡도를 알려 주고, 서울 12월 축제를 웹에서 찾아 출처와 함께 한 줄로 알려 주세요';

try {
  const agentId = await deployedAgentId();
  for (const model of ['haiku', 'sonnet', 'opus']) {
    const rows = [];
    for (let i = 0; i < runs; i += 1) {
      const session = await createDeployedSession(client, agentId, { model });
      made.sessions.push(session.id);
      const first = await timedTurn(client, session.id, QUESTION_1);
      const second = await timedTurn(client, session.id, QUESTION_2);
      const row = {
        createS: seconds(session.createMs),
        t1: { firstDeltaS: seconds(first.firstDeltaMs), totalS: seconds(first.totalMs), stop: first.stop, tools: first.tools.length, ...usageDelta(first.usage, null) },
        t2: { firstDeltaS: seconds(second.firstDeltaMs), totalS: seconds(second.totalMs), stop: second.stop, tools: second.tools.length, ...usageDelta(second.usage, first.usage) },
      };
      rows.push(row);
      log(model, 'plain', i + 1, JSON.stringify(row));
    }
    out.plain[model] = {
      rows,
      create: stats(rows.map((r) => r.createS)),
      firstDelta1: stats(rows.map((r) => r.t1.firstDeltaS)),
      total1: stats(rows.map((r) => r.t1.totalS)),
      firstDelta2: stats(rows.map((r) => r.t2.firstDeltaS)),
      total2: stats(rows.map((r) => r.t2.totalS)),
    };
  }
  for (const model of ['haiku', 'sonnet', 'opus']) {
    const rows = [];
    for (let i = 0; i < toolRuns; i += 1) {
      const session = await createDeployedSession(client, agentId, { model });
      made.sessions.push(session.id);
      const turn = await timedTurn(client, session.id, TOOL_QUESTION);
      const row = {
        totalS: seconds(turn.totalMs),
        firstToolUseS: seconds(turn.firstToolUseMs),
        stop: turn.stop,
        calls: turn.tools.map((t) => ({ name: t.name, ranS: seconds(t.ranMs), isError: t.isError })),
        ...usageDelta(turn.usage, null),
      };
      rows.push(row);
      log(model, 'tool', i + 1, JSON.stringify(row));
    }
    out.tool[model] = { rows, total: stats(rows.map((r) => r.totalS)), cost: stats(rows.map((r) => r.listCostCents)) };
  }
  log('SUMMARY', JSON.stringify({ plain: Object.fromEntries(Object.entries(out.plain).map(([k, v]) => [k, { create: v.create, firstDelta1: v.firstDelta1, total1: v.total1, firstDelta2: v.firstDelta2, total2: v.total2 }])), tool: Object.fromEntries(Object.entries(out.tool).map(([k, v]) => [k, { total: v.total, cost: v.cost }])) }));
} catch (error) {
  out.error = String(error?.message ?? error).slice(0, 600);
  log('ERROR', out.error);
} finally {
  saveRaw('10-latency-cost', out);
  await cleanup(client, made);
}
