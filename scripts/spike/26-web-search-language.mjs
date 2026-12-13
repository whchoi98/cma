// 26: what language the web search results and the answer are in, and how the agent works
// with the results. Each question runs in a session of its own on a temporary agent that
// has the system prompt of the app.
//
//   scripts/spike/run.sh 26-web-search-language.mjs <label> [head|worktree|live]
//
// `head` (the default) takes agent/system-prompt.md as it is committed, `worktree` as it
// is on disk, so the same questions measure a prompt before and after a change. `live`
// makes no agent: its sessions run on the deployed agent, with every tool allowed as in
// bypass mode, and are deleted at the end. The result goes to
// docs/verification/raw/26-web-search-language-<label>.json.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolsForMode } from '../../web/modes.js';
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, saveRaw, cleanup, log, describeError, root, env, MODELS } from './lib.mjs';

const [label = 'baseline', source = 'head'] = process.argv.slice(2);
if (!['head', 'worktree', 'live'].includes(source)) {
  console.error('usage: 26-web-search-language.mjs <label> [head|worktree|live]');
  process.exit(2);
}
const system =
  source === 'live'
    ? null
    : source === 'worktree'
      ? readFileSync(join(root, 'agent', 'system-prompt.md'), 'utf8')
      : execFileSync('git', ['-C', root, 'show', 'HEAD:agent/system-prompt.md'], { encoding: 'utf8' });

// The deployed agent, as the web server names it when it makes a session (web/cma.js).
function deployedAgent() {
  const id = execFileSync('aws', ['ssm', 'get-parameter', '--name', '/cma-desk/agent-id', '--query', 'Parameter.Value', '--output', 'text'], { encoding: 'utf8' }).trim();
  return { type: 'agent_with_overrides', id, model: MODELS.sonnet, tools: toolsForMode('bypass') };
}

// The same request as createSession in web/cma.js, without a memory store: the session runs
// as the role the agent has and gets the output mount.
function createLiveSession(client, agent) {
  const e = env();
  return client.beta.sessions.create(
    {
      agent,
      environment_id: e.runtimeArn,
      title: 'cma-desk spike 26',
      resources: [{ type: 's3_mount', s3_uri: `s3://${e.bucket}/outputs/{session_id}/`, region: e.region, mount_path: '/mnt/outputs', mount_as: 'read_write', is_output: true }],
    },
    { maxRetries: 0 },
  );
}

// What a user of the demo asks: Seoul, places in it, Korean news, and a topic that is not
// about Korea.
const QUESTIONS = [
  '이번 주말 서울에서 볼 만한 전시회를 찾아줘',
  '성수동 팝업스토어 최신 소식 찾아줘',
  'Amazon Bedrock AgentCore의 최근 새 기능을 찾아서 정리해줘',
  '을지로에서 저녁 먹기 좋은 식당을 찾아줘',
  '한국은행 기준금리의 최근 결정을 알려줘',
];

const KANA = /[\u3040-\u30ff]/;
const HANGUL = /[\uac00-\ud7a3]/;
const languageOf = (text) => (KANA.test(text) ? 'ja' : HANGUL.test(text) ? 'ko' : 'other');
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

// The results of one search call: the service sends one text block that holds JSON.
function resultsOf(frame) {
  for (const block of frame.content ?? []) {
    try {
      const parsed = JSON.parse(block.text ?? '');
      if (Array.isArray(parsed?.results)) return parsed.results;
    } catch {
      // not the JSON block
    }
  }
  return [];
}

function measure(frames, seconds) {
  const uses = frames.filter((frame) => frame.type === 'agent.mcp_tool_use' && frame.name === 'web___WebSearch');
  const found = new Map();
  const searches = uses.map((use) => {
    const result = frames.find((frame) => frame.type === 'agent.mcp_tool_result' && frame.mcp_tool_use_id === use.id);
    const results = result ? resultsOf(result) : [];
    // `languages` looks at the title and the extract, `titles` at the title alone: the title
    // is what the screen and the sources of an answer show. A page in English that quotes
    // Hangul or kana counts as Korean or Japanese in `languages` only.
    const languages = { ko: 0, ja: 0, other: 0 };
    const titles = { ko: 0, ja: 0, other: 0 };
    for (const item of results) {
      const language = languageOf(`${item.title ?? ''} ${item.text ?? ''}`);
      languages[language] += 1;
      titles[languageOf(String(item.title ?? ''))] += 1;
      if (item.url) found.set(item.url, language);
    }
    return {
      input: use.input,
      include: Array.isArray(use.input?.filters?.domainFilter?.include),
      koreanSites: use.input?.filters?.domainFilter?.include?.includes?.('kr') === true,
      exclude: Array.isArray(use.input?.filters?.domainFilter?.exclude),
      isError: result?.is_error === true,
      results: results.length,
      languages,
      titles,
      japanese: results.filter((item) => languageOf(`${item.title ?? ''} ${item.text ?? ''}`) === 'ja').map((item) => ({ title: String(item.title ?? '').slice(0, 60), host: hostOf(item.url) })),
    };
  });
  const answer = textOf(frames);
  const links = [...new Set(answer.match(/https?:\/\/[^\s"'\\)<>\]]+/g) ?? [])];
  // the language of each page the answer links to, for the links that a search returned
  const cited = { ko: 0, ja: 0, other: 0, notFromSearch: 0 };
  for (const link of links) cited[found.get(link) ?? 'notFromSearch'] += 1;
  return {
    seconds,
    searches,
    cited,
    hasSources: answer.includes('출처'),
    otherTools: frames.filter((frame) => (frame.type === 'agent.mcp_tool_use' || frame.type === 'agent.tool_use') && frame.name !== 'web___WebSearch').map((frame) => frame.name),
    thinking: frames.filter((frame) => frame.type === 'agent.thinking').length,
    messages: frames.filter((frame) => frame.type === 'agent.message').length,
    answerChars: answer.length,
    answerHasKana: KANA.test(answer),
    kanaLines: answer.split('\n').filter((line) => KANA.test(line)).map((line) => line.slice(0, 120)),
    links: links.length,
    linkHosts: [...new Set(links.map(hostOf))],
    answer,
  };
}

const client = createClient();
const made = { sessions: [], agents: [] };
const out = { label, source, systemChars: system?.length ?? null, turns: [] };
try {
  let agent;
  if (source === 'live') {
    agent = deployedAgent();
  } else {
    agent = (await createTempAgent(client, { system })).id;
    made.agents.push(agent);
  }
  for (const question of QUESTIONS) {
    const session = source === 'live' ? await createLiveSession(client, agent) : await createSession(client, agent);
    made.sessions.push(session.id);
    const started = Date.now();
    const { frames, idle } = await runTurn(client, session.id, [userMessage(question)], { timeoutMs: 300000 });
    const turn = { question, stop: idle?.stop_reason?.type ?? null, ...measure(frames, Math.round((Date.now() - started) / 100) / 10) };
    out.turns.push(turn);
    const { answer, ...shown } = turn;
    log('turn', JSON.stringify(shown));
  }
} catch (error) {
  out.failed = describeError(error);
  log('FAILED', JSON.stringify(out.failed));
} finally {
  await cleanup(client, made);
  saveRaw(`26-web-search-language-${label}`, out);
}
const total = (pick) => out.turns.reduce((sum, turn) => sum + pick(turn), 0);
log(
  'SUMMARY',
  JSON.stringify({
    label,
    source,
    turns: out.turns.length,
    searches: total((turn) => turn.searches.length),
    results: total((turn) => turn.searches.reduce((sum, search) => sum + search.results, 0)),
    koreanResults: total((turn) => turn.searches.reduce((sum, search) => sum + search.languages.ko, 0)),
    japaneseResults: total((turn) => turn.searches.reduce((sum, search) => sum + search.languages.ja, 0)),
    koreanTitles: total((turn) => turn.searches.reduce((sum, search) => sum + search.titles.ko, 0)),
    japaneseTitles: total((turn) => turn.searches.reduce((sum, search) => sum + search.titles.ja, 0)),
    searchErrors: total((turn) => turn.searches.filter((search) => search.isError).length),
    withInclude: total((turn) => turn.searches.filter((search) => search.include).length),
    withKoreanSites: total((turn) => turn.searches.filter((search) => search.koreanSites).length),
    citedKorean: total((turn) => turn.cited.ko),
    citedJapanese: total((turn) => turn.cited.ja),
    answersWithKana: out.turns.filter((turn) => turn.answerHasKana).length,
    answersWithSources: out.turns.filter((turn) => turn.hasSources).length,
  }),
);
process.exit(out.failed ? 1 : 0);
