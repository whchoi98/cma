// 04: AgentCore Web Search through the Tokyo gateway, called by a Seoul session.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, summarize, saveFixture, saveRaw, cleanup, log } from './lib.mjs';

const client = createClient();
const made = { sessions: [], agents: [] };
let ok = false;
try {
  const agent = await createTempAgent(client);
  made.agents.push(agent.id);
  const session = await createSession(client, agent.id);
  made.sessions.push(session.id);
  const { frames, idle } = await runTurn(client, session.id, [userMessage('서울 12월 축제를 웹에서 찾아 출처와 함께 알려 주세요')]);
  saveFixture('web-search', frames);

  const uses = frames.filter((frame) => frame.type === 'agent.mcp_tool_use');
  const results = frames.filter((frame) => frame.type === 'agent.mcp_tool_result');
  log('counts', JSON.stringify(summarize(frames)));
  for (const use of uses) log('mcp_tool_use', JSON.stringify({ server: use.mcp_server_name, name: use.name, input: use.input }));
  const urls = new Set();
  for (const result of results) {
    const blocks = result.content ?? [];
    const text = blocks.map((block) => block.text ?? JSON.stringify(block)).join(' ');
    for (const url of text.match(/https?:\/\/[^\s"'\\)<>]+/g) ?? []) urls.add(url);
    log('mcp_tool_result', JSON.stringify({ is_error: result.is_error, blockTypes: blocks.map((b) => b.type), bytes: text.length, head: text.slice(0, 700) }));
  }
  const answer = textOf(frames);
  const cited = [...urls].filter((url) => answer.includes(url));
  log('stop', idle?.stop_reason?.type, 'result urls', urls.size, 'cited in the answer', cited.length);
  log('answer', answer.slice(0, 900));
  saveRaw('04-web-result', { uses: uses.map((u) => ({ server: u.mcp_server_name, name: u.name, input: u.input })), urls: [...urls], cited });
  ok = uses.some((use) => use.mcp_server_name === 'web' && use.name === 'web___WebSearch') && results.some((r) => !r.is_error) && cited.length > 0;
} finally {
  await cleanup(client, made);
}
log(ok ? 'PASS: web___WebSearch was called and the answer cites a result URL' : 'FAIL: see above');
process.exit(ok ? 0 : 1);
