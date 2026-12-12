// Captures the screens of the sample mode into docs/screens/: 1280px and 390px wide, dark
// and light. Nothing here reaches AWS; the sample server replays stored events.
//
//   cd web && npm run build
//   CMA_UI_PLAYWRIGHT=<folder of the playwright or playwright-core package> node scripts/capture-screens.mjs
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'docs', 'screens');

if (!process.env.CMA_UI_PLAYWRIGHT) {
  console.error('Set CMA_UI_PLAYWRIGHT to the folder of the playwright (or playwright-core) package.');
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(join(resolve(process.env.CMA_UI_PLAYWRIGHT), 'index.mjs')).href);

const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['index.js'], {
  cwd: join(root, 'web'),
  env: { ...process.env, DATA_MODE: 'sample', AUTH_MODE: 'dev', HOST: '127.0.0.1', PORT: String(port) },
  stdio: 'ignore',
});

async function waitFor(check, what, timeoutMs = 20_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > until) throw new Error(`timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const call = async (method, path, body) => {
  const response = await fetch(base + path, {
    method,
    headers: { 'X-CMA-Desk': '1', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
  return response.status === 204 ? null : response.json();
};

// One session with the given messages, each sent after the turn before it has ended.
async function session(mode, messages) {
  const { id } = await call('POST', '/api/sessions', { model: 'sonnet', mode });
  for (const text of messages) {
    await call('POST', `/api/sessions/${id}/messages`, { text });
    await waitFor(async () => (await call('GET', `/api/sessions/${id}`)).status === 'idle', `turn of "${text}"`);
  }
  return id;
}

const SHOTS = [
  { name: 'desk-1280', width: 1280, height: 900, scale: 1 },
  { name: 'desk-390', width: 390, height: 844, scale: 2 },
];

let browser;
try {
  await waitFor(async () => (await fetch(`${base}/healthz`)).ok, 'sample server');
  await mkdir(out, { recursive: true });

  await session('auto', ['부동산 실거래가 추세를 보고서로 만들어줘']);
  await session('auto', ['강남역 2호선 도착 정보를 알려줘']);
  await session('auto', ['서울숲 주변 미세먼지를 알려줘', '주말 날씨도 알려줘']);
  // stops at the permission question of its fourth turn, and is left there
  const asking = await session('ask', ['성수동 주말 나들이 계획을 도와줘', '이번 주말 성수동 혼잡도를 알려줘', '성수동에서 이번 주말에 열리는 팝업 행사를 찾아줘', '혼잡도 예측을 차트로 만들어줘']);
  const all = await session('auto', ['무엇을 할 수 있어?', '이번 주말 성수동 혼잡도를 알려줘', '성수동에서 이번 주말에 열리는 팝업 행사를 찾아줘', '혼잡도 예측을 차트로 만들어줘']);

  browser = await chromium.launch();
  for (const shot of SHOTS) {
    for (const scheme of ['dark', 'light']) {
      const context = await browser.newContext({ viewport: { width: shot.width, height: shot.height }, deviceScaleFactor: shot.scale, colorScheme: scheme });
      const page = await context.newPage();
      const capture = (suffix) => page.screenshot({ path: join(out, `${shot.name}-${scheme}${suffix}.png`) });
      const open = async (id) => {
        await page.goto(`${base}/#/s/${id}`);
        await page.reload();
        await page.waitForSelector('.row.agent');
        await page.evaluate(() => document.fonts.ready);
      };

      await open(all);
      await page.evaluate(() => document.querySelector('.scroll').scrollTo(0, 0));
      await capture('');

      await page.evaluate(() => document.querySelector('.row.tool:nth-of-type(n+4)')?.scrollIntoView({ block: 'start' }));
      await capture('-search');

      if (shot.width < 760) {
        await page.click('.topbar .icon-button');
        await page.waitForTimeout(300);
        await capture('-drawer');
        await page.click('.scrim', { position: { x: shot.width - 20, y: 400 } }); // beside the drawer
        await page.waitForTimeout(300);
      }

      // files, skills and MCP: a column on a wide screen, a drawer on a narrow one
      await page.click('.topbar .icon-button >> nth=1');
      await page.waitForSelector('.panel', { state: 'visible' });
      await page.waitForTimeout(300);
      await capture('-panel');

      await open(asking);
      await page.waitForSelector('.ask');
      await capture('-dialog');

      // The screens of the tools the page answers. Each needs the page itself: it is the
      // page that answers a task list and that shows a question or a plan. Their sessions
      // are deleted at the end, so every pass sees the same list of sessions.
      const driven = [];
      const drive = async (mode, text) => {
        const { id } = await call('POST', '/api/sessions', { model: 'sonnet', mode });
        driven.push(id);
        await page.goto(`${base}/#/s/${id}`);
        await page.reload();
        await page.fill('.prompt-box textarea', text);
        await page.keyboard.press('Enter');
        return id;
      };
      const ended = (id) =>
        waitFor(async () => (await call('GET', `/api/sessions/${id}`)).status === 'idle' && (await page.locator('.status-line').count()) === 0 && (await page.locator('.row.agent').count()) > 0, 'end of the turn');

      await ended(await drive('auto', '주말 나들이 할 일 정리해줘'));
      await capture('-todos');

      await drive('ask', '어디로 갈지 질문해줘');
      await page.waitForSelector('.ask-question');
      await capture('-question');

      await drive('plan', '성수동 주말 나들이 계획 세워줘');
      await page.waitForSelector('.ask-plan');
      await capture('-plan');

      await ended(await drive('auto', '메모 파일 수정해줘'));
      await page.locator('.diff').last().scrollIntoViewIfNeeded();
      await capture('-diff');
      await context.close();
      for (const id of driven) await call('DELETE', `/api/sessions/${id}`);
    }
  }
  console.log(`captured into ${out}`);
} finally {
  await browser?.close();
  server.kill();
}
