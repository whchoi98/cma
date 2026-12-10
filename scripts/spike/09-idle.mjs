// 09: a session whose sandbox was released after the runtime's idle timeout (900 s).
// Writes a file, waits past the timeout, then asks for the file again. Takes about 17 minutes.
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, summarize, saveFixture, saveRaw, cleanup, log, describeError } from './lib.mjs';

const WAIT_MS = Number(process.env.SPIKE_IDLE_WAIT_MS ?? 16.5 * 60 * 1000);
const client = createClient();
const made = { sessions: [], agents: [] };
const out = {};
const toolTimes = (frames) => {
  const sent = frames.find((f) => f.type === 'user.message');
  const result = frames.find((f) => /tool_result$/.test(f.type));
  return { toFirstToolResultMs: sent && result ? Date.parse(result.processed_at) - Date.parse(sent.processed_at) : null, text: result ? (result.content ?? []).map((b) => b.text ?? '').join(' ').slice(0, 300) : null, isError: result?.is_error ?? null };
};
try {
  const agent = await createTempAgent(client);
  made.agents.push(agent.id);
  const session = await createSession(client, agent.id);
  made.sessions.push(session.id);

  const schema = await runTurn(client, session.id, [userMessage('도구를 호출하지 말고, web___WebSearch 도구의 입력 파라미터 이름과 타입만 나열해 주세요.')]);
  out.webSearchParams = textOf(schema.frames).slice(0, 600);
  log('web search params:', out.webSearchParams.replace(/\n/g, ' | '));

  const first = await runTurn(client, session.id, [userMessage('bash로 `echo keep-me > /mnt/workspace/keep.txt; hostname; date -u +%T`를 실행해 주세요.')], { timeoutMs: 300000 });
  out.first = { stop: first.idle?.stop_reason?.type ?? null, ...toolTimes(first.frames) };
  log('first', JSON.stringify(out.first));

  log(`waiting ${Math.round(WAIT_MS / 1000)} s for the idle timeout`);
  await new Promise((resolve) => setTimeout(resolve, WAIT_MS));

  const second = await runTurn(client, session.id, [userMessage('bash로 `cat /mnt/workspace/keep.txt; ls -la /mnt/workspace; hostname; date -u +%T`를 실행해 주세요.')], { timeoutMs: 300000 });
  out.second = { stop: second.idle?.stop_reason ?? null, counts: summarize(second.frames), ...toolTimes(second.frames), errors: second.frames.filter((f) => f.type === 'session.error').map((f) => f.error) };
  log('second', JSON.stringify(out.second));
  saveFixture('idle-resume', [...first.frames, ...second.frames]);
} catch (error) {
  out.error = describeError(error);
  log('ERROR', JSON.stringify(out.error));
} finally {
  saveRaw('09-idle-result', out);
  await cleanup(client, made);
}
