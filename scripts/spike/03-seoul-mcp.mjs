// 03: the Seoul MCP server through the Seoul gateway.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, summarize, saveFixture, saveRaw, cleanup, log } from './lib.mjs';

const client = createClient();
const made = { sessions: [], agents: [] };
let ok = false;
try {
  const agent = await createTempAgent(client);
  made.agents.push(agent.id);
  const session = await createSession(client, agent.id);
  made.sessions.push(session.id);
  const { frames, idle } = await runTurn(client, session.id, [userMessage('강남역 지금 혼잡도를 알려 주세요')]);
  saveFixture('seoul-mcp', frames);

  const uses = frames.filter((frame) => frame.type === 'agent.mcp_tool_use');
  const results = frames.filter((frame) => frame.type === 'agent.mcp_tool_result');
  log('counts', JSON.stringify(summarize(frames)));
  for (const use of uses) {
    log('mcp_tool_use', JSON.stringify({ server: use.mcp_server_name, name: use.name, input: use.input, evaluated_permission: use.evaluated_permission, evaluation: use.evaluation, keys: Object.keys(use) }));
  }
  for (const result of results) {
    const text = (result.content ?? []).map((block) => block.text ?? `[${block.type}]`).join(' ');
    log('mcp_tool_result', JSON.stringify({ is_error: result.is_error, keys: Object.keys(result), bytes: text.length, head: text.slice(0, 300) }));
  }
  log('stop', idle?.stop_reason?.type);
  log('answer', textOf(frames).slice(0, 500));
  saveRaw('03-seoul-result', { uses: uses.map((u) => ({ server: u.mcp_server_name, name: u.name })), errors: results.filter((r) => r.is_error).length });
  ok = uses.some((use) => use.mcp_server_name === 'seoul') && results.length > 0 && results.every((result) => !result.is_error) && idle?.stop_reason?.type === 'end_turn';
} finally {
  await cleanup(client, made);
}
log(ok ? 'PASS: a seoul tool was called and returned without an error' : 'FAIL: see above');
process.exit(ok ? 0 : 1);
