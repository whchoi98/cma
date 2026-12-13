// 27: what the web search service returns for a Korean query, and which request input
// changes it. Calls InvokeWebSearch (the API behind the Web Search Tool connector) with the
// AWS CLI, so no gateway, agent or session is involved and nothing is created.
//
//   node scripts/spike/27-web-search-api.mjs [label]
//
// Each line is one search. `title` counts the results by the script of the title (kana
// means Japanese, Hangul means Korean), which is what a screen shows. `any` looks at the
// title and the extract, so a page in English that quotes kana or Hangul counts too. Then
// the hosts. The result goes to docs/verification/raw/27-web-search-api-<label>.json.
import { execFileSync } from 'node:child_process';
import { saveRaw, log } from './lib.mjs';

const [label = 'run'] = process.argv.slice(2);
const TOKYO = 'ap-northeast-1';
const KANA = /[぀-ヿ]/;
const HANGUL = /[가-힣]/;
const languageOf = (text) => (KANA.test(text) ? 'ja' : HANGUL.test(text) ? 'ko' : 'other');
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

// The list the system prompt gives the agent for Korean topics (agent/system-prompt.md).
const KOREAN_SITES = ['kr', 'naver.com', 'daum.net', 'tistory.com', 'chosun.com', 'donga.com', 'hankyung.com', 'sedaily.com', 'newsis.com'];
const daysAgo = (days) => `${new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)}T00:00:00Z`;
const recent = { publishedDateFilter: { publishedAfter: daysAgo(30) } };
const korean = { domainFilter: { include: KOREAN_SITES } };

const LONG = '성수 팝업스토어 12월 오픈 2026 성수동 연말 팝업';
const GROUPS = [
  {
    title: 'country and Region, the same query',
    searches: [
      { name: 'Tokyo, no country', query: LONG, filters: recent },
      { name: 'Tokyo, country KR', query: LONG, filters: recent, country: 'KR' },
      { name: 'us-east-1', query: LONG, filters: recent, region: 'us-east-1' },
      { name: 'us-west-2', query: LONG, filters: recent, region: 'us-west-2' },
      { name: 'ap-southeast-2', query: LONG, filters: recent, region: 'ap-southeast-2' },
    ],
  },
  {
    title: 'the words of the query, no filter',
    searches: [
      { name: 'two words', query: '성수동 팝업스토어' },
      { name: 'with 일정', query: '성수동 팝업스토어 일정' },
      { name: 'with 12월', query: '성수동 팝업스토어 12월' },
      { name: 'with 최신 소식 2026년', query: '성수동 팝업스토어 최신 소식 2026년' },
    ],
  },
  {
    title: 'Korean sites only (domainFilter.include)',
    searches: [
      { name: 'two words', query: '성수동 팝업스토어', filters: korean },
      { name: 'two words, last 30 days', query: '성수동 팝업스토어', filters: { ...korean, ...recent } },
      { name: 'with 12월', query: '성수동 팝업스토어 12월', filters: korean },
      { name: 'only "kr"', query: '성수동 팝업스토어', filters: { domainFilter: { include: ['kr'] } } },
    ],
  },
  {
    title: 'other topics, without and with the Korean sites',
    searches: [
      { name: '전시, no filter', query: '서울 전시회 추천' },
      { name: '전시, Korean sites', query: '서울 전시회 추천', filters: korean },
      { name: '축제, no filter', query: '서울 겨울 축제' },
      { name: '축제, Korean sites', query: '서울 겨울 축제', filters: korean },
      { name: '금리, no filter', query: '한국은행 기준금리' },
      { name: '금리, Korean sites', query: '한국은행 기준금리', filters: korean },
      { name: '맛집, no filter', query: '을지로 맛집 추천' },
      { name: '맛집, Korean sites', query: '을지로 맛집 추천', filters: korean },
    ],
  },
];

function search({ query, filters, country, region = TOKYO }) {
  const args = ['bedrock-agentcore', 'invoke-web-search', '--region', region, '--web-search-id', 'web-search.v1', '--search-query', query, '--max-results', '10', '--output', 'json'];
  if (filters) args.push('--filters', JSON.stringify(filters));
  if (country) args.push('--user-location', `country=${country}`);
  try {
    return { results: JSON.parse(execFileSync('aws', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).results ?? [] };
  } catch (error) {
    // the last line of the CLI's message, without the account in an ARN
    return { error: String(error.stderr ?? error.message).trim().split('\n').pop().replace(/\d{12}/g, '<account>') };
  }
}

const out = { label, at: new Date().toISOString(), koreanSites: KOREAN_SITES, groups: [] };
const totals = {};
for (const group of GROUPS) {
  log(`== ${group.title}`);
  const rows = [];
  for (const item of group.searches) {
    const { results, error } = search(item);
    if (error) {
      rows.push({ ...item, error });
      log(`${item.name}: ERROR ${error}`);
      continue;
    }
    const languages = { ko: 0, ja: 0, other: 0 };
    const titleLanguages = { ko: 0, ja: 0, other: 0 };
    for (const result of results) {
      languages[languageOf(`${result.title ?? ''} ${result.text ?? ''}`)] += 1;
      titleLanguages[languageOf(String(result.title ?? ''))] += 1;
    }
    const hosts = results.map((result) => hostOf(result.url));
    rows.push({ ...item, results: results.length, titleLanguages, languages, hosts, titles: results.map((result) => String(result.title ?? '').slice(0, 80)) });
    log(`${item.name}: n=${results.length} title ko=${titleLanguages.ko} ja=${titleLanguages.ja} | any ko=${languages.ko} ja=${languages.ja}  ${hosts.join(' ')}`);
  }
  out.groups.push({ title: group.title, rows });
  const sum = { searches: 0, results: 0, koTitles: 0, jaTitles: 0, koAny: 0, jaAny: 0 };
  for (const row of rows.filter((row) => !row.error)) {
    sum.searches += 1;
    sum.results += row.results;
    sum.koTitles += row.titleLanguages.ko;
    sum.jaTitles += row.titleLanguages.ja;
    sum.koAny += row.languages.ko;
    sum.jaAny += row.languages.ja;
  }
  totals[group.title] = sum;
}
saveRaw(`27-web-search-api-${label}`, out);
log('SUMMARY', JSON.stringify(totals));
process.exit(out.groups.some((group) => group.rows.some((row) => row.error)) ? 1 : 0);
