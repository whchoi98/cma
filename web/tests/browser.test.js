// The screen in a real browser, against the sample server (scripted turns, no AWS). The
// tests run only when CMA_UI_PLAYWRIGHT names the folder of an installed playwright or
// playwright-core package; without it they are skipped.
//
//   CMA_UI_PLAYWRIGHT=<folder> npm run test:browser
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAuth } from '../auth.js';
import { loadConfig } from '../config.js';
import { createSampleCma, createSampleDependencies, loadSampleScript } from '../sample.js';
import { createServer } from '../server.js';

const folder = process.env.CMA_UI_PLAYWRIGHT;
const skip = folder ? false : 'set CMA_UI_PLAYWRIGHT to the folder of the playwright package';

// The messages of the four scripted turns: text, Seoul MCP, web search, chart (asks for bash).
const MESSAGES = ['무엇을 할 수 있어?', '성수동 혼잡도 알려줘', '성수동 팝업 소식 찾아줘', '차트로 그려줘'];
// What an agent or a tool could send to break out of the text it is shown as.
const HOSTILE = '<script>window.__ran = 1</script><img src=x onerror="window.__ran = 2"><iframe srcdoc="<script>parent.__ran = 3</script>"></iframe>';
// a 1x1 PNG, to stand in for a chart the agent saved
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(check, what, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

const freePort = () =>
  new Promise((done, fail) => {
    const probe = createNetServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

// The script with text in it that would run or draw something if the screen put it on the
// page as HTML: in the agent's answer, in a tool's input and result, and in a command the
// user is asked about.
function hostileScript() {
  const script = loadSampleScript();
  const [text, seoul, , chart] = script.turns;
  text.events.find((event) => event.type === 'agent.message').content[0].text = `${HOSTILE}\n\n[a link](javascript:window.__ran=6)`;
  seoul.events.find((event) => event.type === 'agent.mcp_tool_use').input = { place: HOSTILE };
  seoul.events.find((event) => event.type === 'agent.mcp_tool_result').content[0].text = `${HOSTILE}\nsecond line`;
  chart.events.find((event) => event.type === 'agent.tool_use').input.command = `echo '${HOSTILE}'`;
  return { turns: [text, seoul, chart] };
}

// One turn whose answer has two tables: a short value next to a long cell and an address,
// as a search answer has it, and one with more columns than a phone is wide.
const TABLE = [
  '이번 달 성수동 팝업은 두 건입니다.',
  '',
  '| 팝업 | 기간 | 비고 |',
  '| --- | --- | --- |',
  '| OpenAI ChatGPT 팝업 "닷생 본부" (Scène, 성수동) | 12/17~20 | 한국 첫 ChatGPT 팝업입니다. 올리브영, 무신사 등 8개 기업이 참여합니다. 네이버지도에서 사전 예약합니다. 12/18~20에는 크리에이터 토크가 하루 2회 열립니다. 현장 대기는 받지 않습니다. |',
  '| 샤넬 홀리데이 팝업 | 11/21~12/31 | 성수 지역으로 표시됩니다. |',
  '| 일정 안내 | 12/1 | https://example.com/seongsu/popup-december-2026/schedule-and-reservation-guide |',
  '',
  '| 장소 | 월요일 | 화요일 | 수요일 | 목요일 | 금요일 | 토요일 | 일요일 | 주간평균 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  '| 성수카페거리 | 21,000명 | 22,500명 | 23,000명 | 24,500명 | 31,000명 | 46,000명 | 41,500명 | 29,900명 |',
].join('\n');
function tableScript() {
  const [text] = loadSampleScript().turns;
  text.events.find((event) => event.type === 'agent.message').content[0].text = TABLE;
  return { turns: [text] };
}

// A sample server of its own: sessions in memory, one frame every frameMs.
async function startServer(staticDir, { frameMs, script = loadSampleScript() }) {
  const port = await freePort();
  // One server plays more sessions than a user may start in a day by default (30), and the
  // daily limit is not what these tests look at.
  const config = loadConfig({ DATA_MODE: 'sample', AUTH_MODE: 'dev', HOST: '127.0.0.1', PORT: String(port), SESSION_DAILY_LIMIT: '1000' });
  const server = createServer({
    config,
    auth: createAuth({ config, cookieKey: 'browser-tests-only-cookie-key-0123456789' }),
    ...createSampleDependencies(),
    cma: createSampleCma(script, { frameMs }),
    log: { info() {}, warn() {}, error() {} },
    staticDir,
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  const base = `http://127.0.0.1:${port}`;

  async function call(method, path, body) {
    const response = await fetch(base + path, {
      method,
      headers: { 'X-CMA-Desk': '1', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json().catch(() => null);
    return { status: response.status, data };
  }
  const idle = (id) => until(async () => (await call('GET', `/api/sessions/${id}`)).data?.status === 'idle', `session ${id} idle`);
  // A session that has already played the first `turns` scripted turns.
  async function prepared(turns, mode = 'ask') {
    const { data } = await call('POST', '/api/sessions', { model: 'sonnet', mode });
    for (const text of MESSAGES.slice(0, turns)) await say(data.id, text);
    return data.id;
  }
  async function say(id, text) {
    const sent = await call('POST', `/api/sessions/${id}/messages`, { text });
    assert.ok(sent.status < 300, `message refused: ${sent.status}`);
    await idle(id);
  }
  const events = async (id) => (await call('GET', `/api/sessions/${id}/events`)).data.events;
  const close = () =>
    new Promise((done) => {
      server.closeAllConnections();
      server.close(done);
    });
  return { base, call, idle, prepared, say, events, close };
}

async function setup() {
  const { chromium } = await import(pathToFileURL(join(resolve(folder), 'index.mjs')).href);
  const { build } = await import('../build-ui.mjs');
  const outDir = mkdtempSync(join(tmpdir(), 'cmad-browser-'));
  await build({ outDir });
  // `fast` for whole flows, `slow` (the pace of the real sample server) for what happens in
  // the middle of a turn, `hostile` for text that tries to become markup, `tables` for an
  // answer that is hard to lay out
  const [fast, slow, hostile, tables] = await Promise.all([
    startServer(outDir, { frameMs: 8 }),
    startServer(outDir, { frameMs: 40 }),
    startServer(outDir, { frameMs: 8, script: hostileScript() }),
    startServer(outDir, { frameMs: 8, script: tableScript() }),
  ]);
  const browser = await chromium.launch();
  return {
    fast,
    slow,
    hostile,
    tables,
    browser,
    async close() {
      await browser.close();
      await Promise.all([fast.close(), slow.close(), hostile.close(), tables.close()]);
      rmSync(outDir, { recursive: true, force: true });
    },
  };
}

const env = skip ? null : await setup();
test.after(() => env?.close());

const browserTest = (name, run) => test(name, { skip, timeout: 90_000 }, run);

// A page of its own (own storage) on `path`. `before(page)` runs before the first load.
async function openPage(t, server, { path = '/', before, ...options } = {}) {
  const context = await env.browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await before?.(page);
  await page.goto(server.base + path);
  await page.locator('.prompt-box textarea').waitFor();
  return { context, page, errors };
}

const box = (page) => page.locator('.prompt-box textarea');
const sessionOf = (page) => new URL(page.url()).hash.split('/').pop();
const count = (page, selector, n) => page.waitForFunction(([s, wanted]) => document.querySelectorAll(s).length >= wanted, [selector, n], { timeout: 20_000 });
const flat = (text) => text.replace(/\s+/g, ' ').trim();
const kinds = (page) => page.locator('.transcript .row').evaluateAll((rows) => rows.map((row) => row.className.split(' ')[1]));
const styled = (page) => page.evaluate(() => document.querySelectorAll('[style]').length);

async function send(page, text) {
  await box(page).fill(text);
  await page.keyboard.press('Enter');
}

// The turn has ended: the screen shows `agents` answers, the server is idle and the line
// that says the agent is working is gone.
async function settled(page, server, agents) {
  await count(page, '.row.agent', agents);
  await server.idle(sessionOf(page));
  await page.locator('.status-line').waitFor({ state: 'detached' });
}

browserTest('a message shows the user row, a tool row with a preview and the agent reply', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(1, 'auto');
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 1);

  await send(page, MESSAGES[1]);
  await settled(page, fast, 2);

  assert.deepEqual((await kinds(page)).slice(-3), ['user', 'tool', 'agent']);
  assert.equal(await page.locator('.row.user').last().locator('.body').innerText(), MESSAGES[1]);
  const tool = page.locator('.row.tool');
  assert.equal(await tool.count(), 1);
  assert.match(await tool.getAttribute('class'), /\bis-done\b/);
  assert.match(await tool.locator('.tool-label').innerText(), /get_population/);
  // three lines of the result, and how many more there are
  assert.equal((await tool.locator('pre.out').innerText()).split('\n').length, 3);
  assert.match(await tool.locator('.more').innerText(), /\+51 lines \(ctrl\+o to expand\)/);
  assert.match(await page.locator('.row.agent').last().innerText(), /성수/);
  assert.equal(await box(page).inputValue(), '');
  assert.deepEqual(errors, []);
});

browserTest('ctrl+o expands a tool result', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(2, 'auto');
  const { page } = await openPage(t, fast, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 2);
  const lines = async () => (await page.locator('.row.tool pre.out').innerText()).split('\n').length;
  assert.equal(await lines(), 3);

  await page.keyboard.press('Control+o');
  await page.locator('.row.tool .more').waitFor({ state: 'detached' });
  assert.equal(await lines(), 54);

  await page.keyboard.press('Control+o');
  await page.locator('.row.tool .more').waitFor();
  assert.equal(await lines(), 3);
});

browserTest('permission dialog: key 1 allows, key 3 opens the reason line, esc denies', async (t) => {
  const { fast } = env;
  const [allowed, denied] = await Promise.all([fast.prepared(3), fast.prepared(3)]);
  const { page } = await openPage(t, fast, { path: `/#/s/${allowed}` });
  await count(page, '.row.agent', 3);

  await send(page, MESSAGES[3]);
  const ask = page.locator('.ask');
  await ask.waitFor();
  assert.equal(await ask.getAttribute('aria-label'), 'Bash command');
  assert.match(await ask.locator('.ask-call').innerText(), /mkdir -p \/mnt\/workspace\/chart/);
  assert.deepEqual((await ask.locator('.option').allInnerTexts()).map(flat), ['❯ 1. Yes', "2. Yes, and don't ask again for Bash in this session", '3. No, and tell the agent what to do differently (esc)']);
  // the question has taken the place of the prompt, and the call waits
  assert.equal(await box(page).count(), 0);
  assert.match(await page.locator('.row.tool').last().getAttribute('class'), /\bis-asking\b/);

  await page.keyboard.press('1');
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 5);
  assert.match(await page.locator('.row.tool').last().getAttribute('class'), /\bis-done\b/);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');

  // the other session: 3 opens the line for a reason, Esc there goes back to the choices,
  // Esc on the choices opens the line again, Enter sends the refusal
  await page.goto(`${fast.base}/#/s/${denied}`);
  await count(page, '.row.agent', 3);
  await send(page, MESSAGES[3]);
  await ask.waitFor();
  await page.keyboard.press('3');
  const reason = ask.locator('.ask-reason input');
  await reason.waitFor();
  assert.equal(await reason.evaluate((input) => input === document.activeElement), true);
  await page.keyboard.press('Escape');
  await ask.locator('.picker').waitFor();
  assert.equal(await ask.count(), 1, 'still asking');
  await page.keyboard.press('Escape');
  await reason.waitFor();
  await reason.fill('표로 보여줘');
  await page.keyboard.press('Enter');
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 5);

  const confirmation = (await fast.events(denied)).find((event) => event.type === 'user.tool_confirmation');
  assert.equal(confirmation.result, 'deny');
  assert.equal(confirmation.deny_message, '표로 보여줘');
  assert.doesNotMatch(await page.locator('.row.tool').last().getAttribute('class'), /\bis-done\b/);
});

browserTest('choice 2 lets the next call of the same tool pass without a dialog', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(3);
  const { page } = await openPage(t, fast, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 3);
  const confirms = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/confirm')) confirms.push(request.postDataJSON());
  });

  await send(page, MESSAGES[3]);
  await page.locator('.ask').waitFor();
  await page.keyboard.press('2');
  await page.locator('.ask').waitFor({ state: 'detached' });
  await settled(page, fast, 5);
  assert.equal(confirms.length, 1);
  assert.equal(confirms[0].remember, 'bash');

  // the script comes round to the chart turn again
  for (const text of MESSAGES.slice(0, 3)) await fast.say(id, text);
  await count(page, '.row.agent', 8);
  await send(page, MESSAGES[3]);
  await settled(page, fast, 10);

  assert.equal(await page.locator('.ask').count(), 0);
  assert.equal(confirms.length, 1, 'no second question was answered');
  assert.match(await page.locator('.row.tool').last().getAttribute('class'), /\bis-done\b/);
  const calls = (await fast.events(id)).filter((event) => event.type === 'agent.tool_use');
  assert.deepEqual(calls.map((event) => event.evaluated_permission), ['ask', 'allow']);
});

browserTest('shift+tab cycles ask permissions, auto mode, plan mode, bypass permissions', async (t) => {
  const { fast } = env;
  const { page } = await openPage(t, fast);
  const mode = page.locator('.mode-switch');
  assert.equal(await mode.innerText(), 'ask permissions');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await mode.innerText(), 'auto mode');
  assert.equal(await page.locator('.mode-switch.is-warn').count(), 0);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await mode.innerText(), 'plan mode');
  assert.equal(await page.locator('.mode-switch.is-plan').count(), 1);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await mode.innerText(), 'bypass permissions');
  assert.equal(await page.locator('.mode-switch.is-plan').count(), 0);
  assert.equal(await page.locator('.mode-switch.is-warn').count(), 1);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await mode.innerText(), 'ask permissions');
  // the caret never left the prompt
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');

  // on an open session the server learns the new mode
  const id = await fast.prepared(1);
  await page.goto(`${fast.base}/#/s/${id}`);
  await count(page, '.row.agent', 1);
  await page.keyboard.press('Shift+Tab');
  await until(async () => (await fast.call('GET', `/api/sessions/${id}`)).data.mode === 'auto', 'the mode of the session');
  assert.equal(await mode.innerText(), 'auto mode');
});

browserTest('esc while working interrupts and the working line disappears', async (t) => {
  const { slow } = env;
  const id = await slow.prepared(1, 'auto');
  const { page } = await openPage(t, slow, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 1);

  await send(page, MESSAGES[1]);
  await page.locator('.status-line').waitFor();
  assert.match(await page.locator('.status-line').innerText(), /esc to interrupt/);
  await page.locator('.row.tool').waitFor();
  await page.keyboard.press('Escape');

  await page.locator('.status-line').waitFor({ state: 'detached' });
  await page.locator('.row.notice').waitFor();
  assert.match(await page.locator('.row.notice').innerText(), /Interrupted · What should the agent do instead\?/);
  await slow.idle(id);
  await sleep(600);
  assert.equal(await page.locator('.row.agent').count(), 1, 'the answer never came');
  assert.equal(await page.locator('.prompt-action').last().getAttribute('aria-label'), 'Send');
  assert.ok((await slow.events(id)).some((event) => event.type === 'user.interrupt'));
});

browserTest('reload during a pending permission shows the dialog again', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(3);
  const { page } = await openPage(t, fast, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 3);
  await send(page, MESSAGES[3]);
  await page.locator('.ask').waitFor();
  await fast.idle(id); // the session waits for the answer

  await page.reload();
  const ask = page.locator('.ask');
  await ask.waitFor();
  assert.equal(await ask.getAttribute('aria-label'), 'Bash command');
  assert.match(await ask.locator('.ask-call').innerText(), /mkdir -p \/mnt\/workspace\/chart/);
  assert.equal(await page.locator('.row.agent').count(), 4);

  await page.keyboard.press('1');
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 5);
  assert.match(await page.locator('.row.tool').last().getAttribute('class'), /\bis-done\b/);
});

browserTest('/model opens a new session and shows the fixed-model notice', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(1);
  const { page } = await openPage(t, fast, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 1);
  assert.match(await page.locator('.prompt-foot').innerText(), /Sonnet 5\.5/);

  await send(page, '/model');
  const options = page.locator('.row.local .option');
  await options.first().waitFor();
  const labels = (await options.allInnerTexts()).map(flat);
  assert.equal(labels.length, 3);
  assert.ok(labels.some((label) => /Sonnet 5\.5 \(current\)/.test(label)), labels.join(' | '));
  assert.match(await page.locator('.row.local').innerText(), /The model is fixed for a session\. Pick the model of a new session/);
  await page.keyboard.press(String(labels.findIndex((label) => label.includes('Haiku 5.5')) + 1));

  await page.waitForFunction((old) => location.hash.startsWith('#/s/') && !location.hash.endsWith(old), id);
  const created = sessionOf(page);
  await page.locator('.row.local').waitFor();
  assert.match(await page.locator('.row.local').innerText(), /The model is fixed for a session\. A new session will start with Haiku 5\.5\./);
  assert.match(await page.locator('.start').innerText(), /model: Haiku 5\.5/);
  assert.match(await page.locator('.prompt-foot').innerText(), /Haiku 5\.5/);
  assert.equal(await page.locator('.transcript .row.agent').count(), 0);
  assert.equal((await fast.call('GET', `/api/sessions/${created}`)).data.model, 'haiku');
  // the session it left is still there, with its model
  assert.equal((await fast.call('GET', `/api/sessions/${id}`)).data.model, 'sonnet');
});

browserTest('a tool result containing <script> is shown as text and runs nothing', async (t) => {
  const { hostile } = env;
  const { page } = await openPage(t, hostile);
  const literal = '<script>window.__ran = 1</script>';
  const harm = () =>
    page.evaluate(() => ({
      ran: window.__ran ?? null,
      elements: document.querySelectorAll('.term script, .term img, .term iframe, .term [onerror]').length,
      scripts: [...document.scripts].filter((script) => !new URL(script.src, location.href).pathname.startsWith('/assets/')).length,
      links: [...document.querySelectorAll('a')].filter((link) => /^\s*javascript:/i.test(link.getAttribute('href') ?? '')).length,
    }));
  const harmless = { ran: null, elements: 0, scripts: 0, links: 0 };

  await send(page, MESSAGES[0]); // the agent's answer carries the markup
  await settled(page, hostile, 1);
  await send(page, MESSAGES[1]); // the tool's input and result carry it
  await settled(page, hostile, 2);
  await page.keyboard.press('Control+o');
  const tool = page.locator('.row.tool').first();
  assert.ok((await tool.locator('.tool-label').innerText()).includes(literal));
  assert.ok((await tool.locator('pre.out').innerText()).includes(HOSTILE));
  assert.deepEqual(await harm(), harmless);

  await send(page, MESSAGES[3]); // the command the user is asked about carries it
  await page.locator('.ask').waitFor();
  assert.ok((await page.locator('.ask-call').innerText()).includes(HOSTILE));
  assert.deepEqual(await harm(), harmless);

  // the same conversation read from the history
  await page.reload();
  await page.locator('.ask').waitFor();
  await count(page, '.row.tool', 2);
  assert.ok((await page.locator('.row.tool').first().locator('pre.out').innerText()).includes(literal));
  assert.ok((await page.locator('.ask-call').innerText()).includes(HOSTILE));
  assert.deepEqual(await harm(), harmless);
});

browserTest('a table keeps a date on one line next to a long cell, and a wide table scrolls in its own box', async (t) => {
  const { tables } = env;
  for (const width of [1280, 390]) {
    const { page } = await openPage(t, tables, { viewport: { width, height: 844 } });
    await send(page, MESSAGES[0]);
    await settled(page, tables, 1);
    // the lines each cell of the second column is drawn on
    const lines = await page.locator('.row.agent .md-table:first-of-type td:nth-child(2)').evaluateAll((cells) =>
      cells.map((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      }),
    );
    assert.deepEqual(lines, [1, 1, 1], `dates at ${width}px`);
    const sizes = await page.evaluate(() => {
      const [first, wide] = [...document.querySelectorAll('.md-table')].map((box) => ({ box: box.clientWidth, table: box.scrollWidth }));
      return { page: document.documentElement.scrollWidth, window: window.innerWidth, first, wide };
    });
    assert.equal(sizes.page, sizes.window, `the page is not wider than the screen at ${width}px`);
    // the address wraps, so the first table fits; nine columns of words do not fit a phone
    assert.equal(sizes.first.table, sizes.first.box, `the first table fits at ${width}px`);
    if (width === 390) assert.ok(sizes.wide.table > sizes.wide.box, 'the wide table scrolls inside its box on a phone');
    else assert.equal(sizes.wide.table, sizes.wide.box);
  }
});

browserTest('at 390px the session list opens as a drawer and the prompt stays visible', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(2, 'auto');
  const { page } = await openPage(t, fast, { path: `/#/s/${id}`, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await count(page, '.row.agent', 2);
  const inView = async (selector) => {
    const rect = await page.locator(selector).boundingBox();
    return rect !== null && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 390.5 && rect.y + rect.height <= 844.5;
  };

  assert.equal(await page.locator('.sidebar').isVisible(), false);
  assert.equal(await inView('.prompt-box'), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'nothing is wider than the screen');

  await page.locator('.topbar .icon-button').first().click();
  await page.locator('.app.is-drawer').waitFor();
  await page.locator('.sidebar').waitFor({ state: 'visible' });
  await sleep(250); // the drawer slides in
  assert.equal(await inView('.sidebar'), true);
  assert.equal(await page.locator('.scrim').isVisible(), true);
  assert.equal(await page.locator('.topbar .icon-button').first().getAttribute('aria-expanded'), 'true');

  // picking a session closes the drawer, and the prompt is where it was
  await page.locator(`.session-link[href="#/s/${id}"]`).click();
  await page.locator('.app.is-drawer').waitFor({ state: 'detached' });
  await sleep(250);
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  assert.equal(await inView('.prompt-box'), true);
});

browserTest('no element uses an inline style attribute', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(3);
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 3);
  assert.equal(await styled(page), 0);

  await send(page, MESSAGES[3]);
  await page.locator('.ask').waitFor();
  assert.equal(await styled(page), 0, 'with the permission dialog');
  await page.keyboard.press('1');
  await settled(page, fast, 5);
  await send(page, '/help');
  await send(page, '/status');
  await send(page, '/model');
  await page.locator('.row.local .picker').waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+o');
  await page.locator('.topbar .icon-button').nth(1).click();
  await page.locator('.panel').waitFor({ state: 'visible' });
  await box(page).fill('/');
  await page.locator('.menu').waitFor();

  assert.equal(await styled(page), 0, 'after the whole flow');
  assert.deepEqual(errors.filter((text) => /Content Security Policy|Refused to/i.test(text)), []);
});

browserTest('the prompt has the focus when the page opens and when a session opens', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(1, 'auto');
  const { page } = await openPage(t, fast);
  const focused = () => box(page).evaluate((input) => input === document.activeElement);
  assert.equal(await focused(), true);

  await page.locator(`.session-link[href="#/s/${id}"]`).click();
  await count(page, '.row.agent', 1);
  assert.equal(await focused(), true);
  // a key pressed while nothing has the focus still goes to the prompt
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.type('a');
  assert.equal(await box(page).inputValue(), 'a');
});

browserTest('a first message sent before the server has said what it offers still goes out', async (t) => {
  const { fast } = env;
  const { page } = await openPage(t, fast, {
    serviceWorkers: 'block',
    async before(target) {
      // the prompt is on the screen while the list of models and modes is still on its way
      await target.route('**/api/config', async (route) => {
        await sleep(700);
        await route.continue();
      });
    },
  });
  await send(page, MESSAGES[0]);
  assert.equal(await box(page).inputValue(), '', 'the message is taken');

  await until(() => page.url().includes('#/s/'), 'a session for the message', 5000);
  await settled(page, fast, 1);
  assert.equal(await page.locator('.row.user .body').innerText(), MESSAGES[0]);
  assert.equal(await box(page).inputValue(), '');
  assert.match(await page.locator('.prompt-foot').innerText(), /Sonnet 5\.5 · ask permissions/);
});

browserTest('arrow up recalls earlier input, and a recalled /help shows no command list', async (t) => {
  const { fast } = env;
  const { page } = await openPage(t, fast);
  await send(page, MESSAGES[0]);
  await settled(page, fast, 1);
  await send(page, '/help');
  await page.locator('.row.local').waitFor();

  await page.keyboard.press('ArrowUp');
  assert.equal(await box(page).inputValue(), '/help');
  assert.equal(await page.locator('.menu').count(), 0);
  await page.keyboard.press('ArrowUp');
  assert.equal(await box(page).inputValue(), MESSAGES[0]);
  await page.keyboard.press('ArrowDown');
  assert.equal(await box(page).inputValue(), '/help');
  await page.keyboard.press('ArrowDown');
  assert.equal(await box(page).inputValue(), '');
  // typed, not recalled: the list is there
  await box(page).fill('/he');
  await page.locator('.menu').waitFor();
  assert.match(await page.locator('.menu .is-active').innerText(), /\/help/);
});

browserTest('offline during a turn shows the offline line, and the missed rows arrive after the network is back', async (t) => {
  const { slow } = env;
  const id = await slow.prepared(2, 'auto');
  const { context, page } = await openPage(t, slow, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 2);

  await send(page, MESSAGES[2]);
  await count(page, '.row.tool', 2);
  await context.setOffline(true);
  await page.waitForFunction(() => /Offline/.test(document.querySelector('.status-line')?.textContent ?? ''), null, { timeout: 10_000 });
  await slow.idle(id); // the turn ends while the page cannot hear it
  await sleep(300);
  assert.equal(await page.locator('.row.agent').count(), 2);

  await context.setOffline(false);
  await settled(page, slow, 3);
  assert.equal(await page.locator('.banner.is-error').count(), 0);
  // what the screen shows now is what a fresh load of the session shows
  const rows = async () => (await page.locator('.transcript .row').allInnerTexts()).map(flat);
  const before = await rows();
  await page.reload();
  await count(page, '.transcript .row', before.length);
  assert.deepEqual(await rows(), before);
});

browserTest('the panel lists the files of the session, and a skill goes to the prompt', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(1, 'auto');
  const modified = new Date().toISOString();
  const { page } = await openPage(t, fast, {
    path: `/#/s/${id}`,
    serviceWorkers: 'block',
    async before(target) {
      await target.route('**/api/sessions/*/files', (route) => route.fulfill({ json: { files: [{ name: 'seongsu-crowd.png', size: 48_312, modified }, { name: 'crowd.csv', size: 61, modified }] } }));
      await target.route('**/api/sessions/*/files/seongsu-crowd.png', (route) => route.fulfill({ body: PNG, contentType: 'image/png' }));
    },
  });
  await count(page, '.row.agent', 1);
  const toggle = page.locator('.topbar .icon-button').nth(1);
  assert.equal(await page.locator('.panel').isVisible(), false);

  await toggle.click();
  await page.locator('.panel').waitFor({ state: 'visible' });
  await count(page, '.file', 2);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.deepEqual((await page.locator('.file-line').allInnerTexts()).map(flat), ['seongsu-crowd.png 47.2 kB', 'crowd.csv 61 B']);
  const link = page.locator('.file-name').first();
  assert.equal(await link.getAttribute('href'), `/api/sessions/${id}/files/seongsu-crowd.png`);
  assert.notEqual(await link.getAttribute('download'), null);
  await page.waitForFunction(() => document.querySelector('.file-preview img')?.naturalWidth > 0);
  assert.equal(await page.locator('.file-preview').count(), 1, 'only the picture has a preview');
  assert.match(await page.locator('.panel').innerText(), /Only files saved to \/mnt\/outputs are kept/);
  assert.match(await page.locator('.panel').innerText(), /Web search requests are processed in Tokyo \(ap-northeast-1\)\./);

  await page.locator('.skill-name', { hasText: '/seoul-chart' }).click();
  assert.equal(await box(page).inputValue(), '/seoul-chart ');
  assert.equal(await box(page).evaluate((input) => input === document.activeElement), true);
});

browserTest('language and theme are kept after a reload', async (t) => {
  const { fast } = env;
  const { page } = await openPage(t, fast, { colorScheme: 'dark' });
  const look = () => page.evaluate(() => ({ lang: document.documentElement.lang, theme: document.documentElement.dataset.theme ?? null, background: getComputedStyle(document.body).backgroundColor }));
  const dark = await look();
  assert.equal(dark.lang, 'en');

  await page.locator('.setting-option', { hasText: '한국어' }).click();
  await page.locator('.setting-option', { hasText: '라이트' }).click();
  const light = await look();
  assert.equal(light.lang, 'ko');
  assert.equal(light.theme, 'light');
  assert.notEqual(light.background, dark.background);
  assert.equal(flat(await page.locator('.new-session').innerText()), '+ 새 세션');
  assert.equal(await page.locator('.mode-switch').innerText(), '권한 확인');

  await page.reload();
  await box(page).waitFor();
  assert.deepEqual(await look(), light);
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ['cmad.settings']);
});

browserTest('delete asks in place, esc cancels, and delete removes the session', async (t) => {
  const { fast } = env;
  const [other, open] = [await fast.prepared(1, 'auto'), await fast.prepared(1, 'auto')];
  const { page } = await openPage(t, fast, { path: `/#/s/${open}` });
  await count(page, '.row.agent', 1);
  const item = (id) => page.locator('.session-item', { has: page.locator(`.session-link[href="#/s/${id}"]`) });
  const asking = page.locator('.session-item.is-asking');

  await item(other).hover();
  await item(other).locator('.session-delete').click();
  assert.equal(flat(await asking.innerText()), `${MESSAGES[0]} Delete this session? Delete Cancel`);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel');
  await page.keyboard.press('Escape');
  await asking.waitFor({ state: 'detached' });
  assert.equal(await item(other).count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('session-delete')), true);

  const listed = () => page.locator('.session-item').count();
  const before = await listed();
  await item(other).locator('.session-delete').click();
  await asking.locator('.is-danger').click();
  await until(async () => (await listed()) === before - 1, 'one session less in the list');
  assert.equal(await item(other).count(), 0);
  assert.equal(await asking.count(), 0);
  assert.equal((await fast.call('GET', `/api/sessions/${other}`)).status, 404);
  assert.equal(sessionOf(page), open, 'the open session stays open');
  assert.equal(await page.locator('.transcript .row').count(), 2);

  // deleting the open session leads back to the start
  await item(open).hover();
  await item(open).locator('.session-delete').click();
  await asking.locator('.is-danger').click();
  await until(async () => (await listed()) === before - 2, 'two sessions less in the list');
  await page.waitForFunction(() => !location.hash.startsWith('#/s/') && document.querySelectorAll('.transcript .row').length === 0);
  assert.equal(await item(open).count(), 0);
  assert.equal(await page.locator('.banner.is-error').count(), 0);
  assert.equal((await fast.call('GET', `/api/sessions/${open}`)).status, 404);
});

browserTest('the service worker serves the app shell and leaves /api/* to the network', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(1, 'auto');
  const { page } = await openPage(t, fast, { path: `/#/s/${id}` });
  await count(page, '.row.agent', 1);
  // the first visit is taken over by the worker without a reload
  await until(() => page.evaluate(() => navigator.serviceWorker.controller !== null), 'a controlling service worker');
  assert.equal(await page.locator('.update').count(), 0, 'a first visit is not an update');

  const served = [];
  page.on('response', (response) => served.push([new URL(response.url()).pathname, response.fromServiceWorker()]));
  await page.reload();
  await count(page, '.row.agent', 1);
  await until(() => served.some(([path]) => path.endsWith('/stream')), 'the stream request');
  const from = (test) => served.filter(([path]) => test(path)).map(([, worker]) => worker);
  assert.deepEqual(from((path) => path === '/'), [true]);
  assert.ok(from((path) => path.startsWith('/assets/')).length >= 2);
  assert.ok(from((path) => path.startsWith('/assets/')).every(Boolean));
  assert.ok(from((path) => path.startsWith('/api/')).length >= 4);
  assert.ok(from((path) => path.startsWith('/api/')).every((worker) => worker === false));

  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    const paths = [];
    for (const name of names) for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
    return { names, paths };
  });
  assert.equal(cached.names.length, 1);
  assert.match(cached.names[0], /^cmad-[0-9a-f]{12}$/);
  assert.ok(cached.paths.includes('/'));
  assert.deepEqual(cached.paths.filter((path) => !(path === '/' || path.startsWith('/assets/') || path.startsWith('/icons/'))), []);

  const manifest = await page.evaluate(async () => {
    const response = await fetch(document.querySelector('link[rel="manifest"]').href);
    return { status: response.status, type: response.headers.get('content-type'), cache: response.headers.get('cache-control'), body: await response.json() };
  });
  assert.equal(manifest.status, 200);
  assert.match(manifest.type, /^application\/manifest\+json/);
  assert.equal(manifest.cache, 'no-cache');
  assert.equal(manifest.body.display, 'standalone');
  assert.equal(manifest.body.name, 'CMA Desk');
});

// ---- the parts that follow a terminal coding agent: tasks, questions, plans, bash mode,
// ---- file changes, attachments and the commands around them

// A session nothing was said in yet.
const fresh = async (server, mode = 'ask') => (await server.call('POST', '/api/sessions', { model: 'sonnet', mode })).data.id;
const results = async (server, id) => (await server.events(id)).filter((event) => event.type === 'user.custom_tool_result');
const resultText = (event) => event.content.map((block) => block.text).join('');

browserTest('the task list is answered by the page, shown under the working line and kept in the transcript', async (t) => {
  const { slow } = env;
  const id = await fresh(slow, 'auto');
  const { page, errors } = await openPage(t, slow, { path: `/#/s/${id}` });

  await send(page, '주말 나들이 할 일 정리해줘');
  // while the turn runs the list stands under the working line, the task in progress in bold
  const active = page.locator('.status-todos .todo.is-active');
  await active.waitFor();
  assert.equal(await active.locator('.todo-text').evaluate((node) => getComputedStyle(node).fontWeight), '700');
  assert.match(await page.locator('.status-todos').innerText(), /\[ \]/);
  assert.equal(await styled(page), 0);

  await settled(page, slow, 2);
  assert.equal(await page.locator('.ask').count(), 0, 'no dialog for the task list');
  const rows = page.locator('.row.custom');
  assert.equal(await rows.count(), 4);
  assert.deepEqual(await rows.evaluateAll((list) => list.map((row) => row.classList.contains('is-done'))), [true, true, true, true]);
  assert.equal(await rows.first().locator('.tool-label').innerText(), 'Update Todos');
  const last = rows.last().locator('.todo');
  assert.ok((await last.count()) >= 3);
  assert.equal(await rows.last().locator('.todo.is-done').count(), await last.count(), 'every task is done at the end');
  assert.match(await last.first().innerText(), /^\[x\]/);
  assert.equal(await last.first().locator('.todo-text').evaluate((node) => getComputedStyle(node).textDecorationLine), 'line-through');
  // each call got one result, and none of the sentences for the agent is on the screen
  assert.equal((await results(slow, id)).length, 4);
  assert.doesNotMatch(await page.locator('.transcript').innerText(), /Todos have been modified/);
  assert.deepEqual(errors, []);
});

browserTest('a question dialog asks one question at a time and sends the answers to the agent', async (t) => {
  const { fast } = env;
  const id = await fresh(fast);
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${id}` });

  await send(page, '어디로 갈지 질문해줘');
  const ask = page.locator('.ask');
  await ask.waitFor();
  assert.equal(await ask.getAttribute('aria-label'), 'Question');
  assert.equal(flat(await ask.locator('.ask-title').innerText()), '지역 1 of 2');
  assert.equal(await ask.locator('.ask-question').innerText(), '어느 지역을 볼까요?');
  assert.deepEqual((await ask.locator('.option').allInnerTexts()).map(flat), [
    '❯ 1. 성수동 성수카페거리와 연무장길 주변',
    '2. 홍대 홍대입구역과 연남동 주변',
    '3. 잠실 잠실 관광특구와 석촌호수 주변',
    '4. Other',
  ]);
  assert.equal(await box(page).count(), 0, 'the question has taken the place of the prompt');
  assert.match(await page.locator('.row.custom').last().getAttribute('class'), /\bis-asking\b/);
  assert.equal(await styled(page), 0);

  await page.keyboard.press('2');
  await page.waitForFunction(() => document.querySelector('.ask-question')?.textContent === '어떤 정보를 함께 볼까요?');
  assert.equal(flat(await ask.locator('.ask-title').innerText()), '정보 2 of 2');
  const confirm = ask.locator('.ask-action', { hasText: 'Confirm' });
  assert.equal(await confirm.isDisabled(), true, 'nothing is checked yet');
  await page.keyboard.press('1');
  await page.keyboard.press('3');
  assert.deepEqual(await ask.locator('.option').evaluateAll((list) => list.map((option) => option.getAttribute('aria-selected'))), ['true', 'false', 'true', 'false']);
  await page.keyboard.press('3'); // a digit unchecks as well
  await page.keyboard.press('3');
  await page.keyboard.press('Enter');
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 2);

  const [sent] = await results(fast, id);
  assert.match(resultText(sent), /"어느 지역을 볼까요\?"="홍대", "어떤 정보를 함께 볼까요\?"="혼잡도, 행사"/);
  const row = page.locator('.row.custom').last();
  assert.match(await row.getAttribute('class'), /\bis-done\b/);
  assert.deepEqual(await row.locator('.qa-answer').allInnerTexts(), ['홍대', '혼잡도, 행사']);
  assert.doesNotMatch(await row.innerText(), /User has answered/);
  assert.match(await page.locator('.row.agent').last().innerText(), /홍대/);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
  assert.deepEqual(errors, []);
});

browserTest('a question takes a typed answer, and esc skips the question so the agent goes on', async (t) => {
  const { fast } = env;
  const [typed, skipped] = await Promise.all([fresh(fast), fresh(fast)]);
  const { page } = await openPage(t, fast, { path: `/#/s/${typed}` });
  const ask = page.locator('.ask');

  await send(page, '질문해줘');
  await ask.waitFor();
  await page.keyboard.press('4');
  const line = ask.locator('.ask-reason input');
  await line.waitFor();
  await line.fill('강남');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.ask-question')?.textContent === '어떤 정보를 함께 볼까요?');
  await page.keyboard.press('2');
  await page.keyboard.press('4'); // Other in a multi-select: a typed item next to the checked one
  await line.waitFor();
  await line.fill('주차');
  await page.keyboard.press('Enter');
  await ask.locator('.option', { hasText: 'Other: 주차' }).waitFor();
  await ask.locator('.ask-action', { hasText: 'Confirm' }).click();
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 2);
  assert.match(resultText((await results(fast, typed))[0]), /"어느 지역을 볼까요\?"="강남", "어떤 정보를 함께 볼까요\?"="날씨, 주차"/);

  await page.goto(`${fast.base}/#/s/${skipped}`);
  await box(page).waitFor();
  await send(page, '질문해줘');
  await ask.waitFor();
  await page.keyboard.press('Escape');
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 2);
  const [sent] = await results(fast, skipped);
  assert.equal(sent.is_error, true);
  assert.equal(await page.locator('.row.custom .qa-answer').count(), 0);
  assert.match(await page.locator('.row.custom').last().innerText(), /Not answered/);
});

browserTest('at 390px a question is answered by touch alone', async (t) => {
  const { fast } = env;
  const id = await fresh(fast);
  const { page } = await openPage(t, fast, { path: `/#/s/${id}`, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await box(page).fill('질문해줘');
  await page.locator('.prompt-action').last().tap();
  const ask = page.locator('.ask');
  await ask.waitFor();
  await ask.locator('.option', { hasText: '잠실' }).tap();
  await page.waitForFunction(() => document.querySelector('.ask-question')?.textContent === '어떤 정보를 함께 볼까요?');
  await ask.locator('.option', { hasText: '날씨' }).tap();
  // the line about digits, Enter and Esc is for a keyboard
  assert.equal(await ask.locator('.picker-hint').isVisible(), false);
  const confirm = ask.locator('.ask-action', { hasText: 'Confirm' });
  const size = await confirm.boundingBox();
  assert.ok(size.height >= 44, `a finger needs 44px, the button has ${size.height}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'nothing is wider than the phone');
  await confirm.tap();
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 2);
  assert.match(resultText((await results(fast, id))[0]), /="잠실", "어떤 정보를 함께 볼까요\?"="날씨"/);
});

browserTest('plan mode: the plan is approved into a mode, or sent back with what should change', async (t) => {
  const { fast } = env;
  const [approved, refused] = await Promise.all([fresh(fast, 'plan'), fresh(fast, 'plan')]);
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${approved}` });
  const mode = page.locator('.mode-switch');
  await page.waitForFunction(() => document.querySelector('.mode-switch')?.textContent === 'plan mode');
  const ask = page.locator('.ask');

  await send(page, '성수동 주말 나들이 계획 세워줘');
  await ask.waitFor();
  assert.equal(await ask.getAttribute('aria-label'), 'Plan');
  assert.ok((await ask.locator('.ask-plan').innerText()).length > 40, 'the plan is in the dialog');
  assert.deepEqual((await ask.locator('.option').allInnerTexts()).map(flat), [
    '❯ 1. Yes, in auto mode',
    '2. Yes, and ask before each command and file change',
    '3. Yes, without permission checks',
    '4. No, keep planning (esc)',
  ]);
  assert.equal(await styled(page), 0);

  // approved with "ask": the mode changes with it, and the first file change is asked about
  await page.keyboard.press('2');
  await page.waitForFunction(() => document.querySelector('.ask')?.getAttribute('aria-label') !== 'Plan');
  await ask.locator('.ask-detail').waitFor();
  assert.equal(await mode.innerText(), 'ask permissions');
  assert.equal((await fast.call('GET', `/api/sessions/${approved}`)).data.mode, 'ask');
  assert.match(await ask.locator('.ask-call').first().innerText(), /\/mnt\/outputs\/seongsu-weekend\.md/);
  await page.keyboard.press('1');
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 3);
  const outcome = page.locator('.row.custom .plan-outcome');
  assert.equal(await outcome.innerText(), 'Approved');
  assert.match(await outcome.getAttribute('class'), /\bis-ok\b/);
  assert.doesNotMatch(await page.locator('.row.custom').innerText(), /User has approved/);

  // refused: Esc opens the line for what should change, the mode stays
  await page.goto(`${fast.base}/#/s/${refused}`);
  await box(page).waitFor();
  await send(page, '성수동 주말 나들이 계획 세워줘');
  await ask.waitFor();
  await page.keyboard.press('Escape');
  const line = ask.locator('.ask-reason input');
  await line.waitFor();
  await line.fill('카페는 빼줘');
  await page.keyboard.press('Enter');
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 2);
  assert.equal(await mode.innerText(), 'plan mode');
  assert.match(resultText((await results(fast, refused))[0]), /카페는 빼줘/);
  assert.match(await page.locator('.plan-outcome').getAttribute('class'), /\bis-no\b/);
  assert.equal(await page.locator('.plan-feedback').innerText(), '카페는 빼줘');
  assert.deepEqual(errors, []);
});

browserTest('a line that starts with ! runs as a command without a second question, but not in plan mode', async (t) => {
  const { fast } = env;
  const [id, planning] = await Promise.all([fresh(fast), fresh(fast, 'plan')]);
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${id}` });
  const confirms = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/confirm')) confirms.push(request.postDataJSON());
  });

  await box(page).fill('!ls -la /mnt/outputs');
  assert.equal(await page.locator('.prompt-box.is-bash').count(), 1);
  assert.equal(await page.locator('.prompt-mark').innerText(), '!');
  assert.match(await page.locator('.prompt-foot').innerText(), /bash mode: the line runs as a shell command/);
  await page.keyboard.press('Enter');
  await settled(page, fast, 1);

  assert.equal(await page.locator('.ask').count(), 0);
  assert.equal(confirms.length, 1, 'the page allowed the command the user typed');
  assert.equal(confirms[0].result, 'allow');
  const typed = page.locator('.row.user.is-bash');
  assert.equal(await typed.locator('.gutter').innerText(), '!');
  assert.equal(await typed.locator('.body').innerText(), 'ls -la /mnt/outputs');
  const tool = page.locator('.row.tool').last();
  assert.match(await tool.getAttribute('class'), /\bis-done\b/);
  assert.match(await tool.innerText(), /ls -la \/mnt\/outputs/);
  assert.match(await tool.innerText(), /sample mode: nothing ran/);
  assert.equal(await page.locator('.prompt-box.is-bash').count(), 0);
  // the line comes back as it was typed
  await page.keyboard.press('ArrowUp');
  assert.equal(await box(page).inputValue(), '!ls -la /mnt/outputs');

  await page.goto(`${fast.base}/#/s/${planning}`);
  await page.waitForFunction(() => document.querySelector('.mode-switch')?.textContent === 'plan mode');
  await send(page, '!rm -rf /mnt/outputs');
  await page.waitForFunction(() => document.querySelector('.prompt-foot').innerText.includes('Bash mode does not run in plan mode'));
  assert.equal(await box(page).inputValue(), '!rm -rf /mnt/outputs', 'the line is still in the box');
  assert.equal((await fast.events(planning)).filter((event) => event.type === 'user.message').length, 0, 'nothing was sent');
  assert.deepEqual(errors, []);
});

browserTest('a file change shows what it writes in the permission dialog and as a diff in the transcript', async (t) => {
  const { fast } = env;
  const id = await fresh(fast);
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${id}` });
  const ask = page.locator('.ask');

  await send(page, '메모 파일 수정해줘');
  await ask.waitFor();
  assert.match(await ask.locator('.ask-call').first().innerText(), /\/mnt\/outputs\/seongsu-note\.md/);
  assert.ok((await ask.locator('pre.ask-detail').innerText()).length > 10, 'the content to write');
  await page.keyboard.press('1');

  // the edit: the lines it takes away and the lines it puts in
  await ask.locator('.diff').waitFor();
  assert.deepEqual(await ask.locator('.diff-line').evaluateAll((lines) => lines.map((line) => line.className.replace('diff-line', '').trim())), ['is-del', 'is-add', 'is-add', '']);
  assert.match(await ask.locator('.diff-line.is-del').first().innerText(), /^-/);
  assert.match(await ask.locator('.diff-line.is-add').first().innerText(), /^\+/);
  const colour = (selector) => ask.locator(selector).first().evaluate((node) => getComputedStyle(node).color);
  assert.notEqual(await colour('.diff-line.is-add'), await colour('.diff-line.is-del'));
  assert.equal(await styled(page), 0);
  await page.keyboard.press('1');
  await ask.waitFor({ state: 'detached' });
  await settled(page, fast, 2);

  const tools = page.locator('.row.tool');
  assert.equal(await tools.count(), 3); // write, edit, read
  assert.match(await tools.nth(0).innerText(), /Wrote \d+ lines? to/);
  assert.equal(await tools.nth(1).locator('.diff-line.is-add').count(), 2);
  assert.equal(await tools.nth(1).locator('.diff-line.is-del').count(), 1);
  // what was read stays folded until it is asked for
  const read = tools.nth(2);
  assert.match(await read.innerText(), /Read \d+ lines?/);
  assert.equal(await read.locator('pre.out').count(), 0);
  await page.keyboard.press('Control+o');
  await read.locator('pre.out').waitFor();
  assert.deepEqual(errors, []);
});

browserTest('an image goes with the message as a chip, and an uploaded file is offered after @', async (t) => {
  const { fast } = env;
  const id = await fresh(fast, 'auto');
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${id}` });
  const chooser = page.locator('.prompt-box input[type=file]');
  assert.equal(await page.locator('.prompt-action').first().getAttribute('aria-label'), 'Attach images or files');

  await chooser.setInputFiles([
    { name: 'shot.png', mimeType: 'image/png', buffer: PNG },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('성수동 메모') },
  ]);
  const chips = page.locator('.attachments li');
  await chips.first().waitFor();
  assert.match(flat(await chips.first().innerText()), /^\[Image #1\]/);
  assert.equal(await page.locator('.attachments img').count(), 0, 'a chip is text');
  // the uploaded file: its path is in the box, and the list after @ knows it
  await page.waitForFunction(() => document.querySelector('.prompt-box textarea').value.includes('/mnt/outputs/uploads/notes.txt'));
  assert.equal((await fast.call('GET', `/api/sessions/${id}/files`)).data.files.some((file) => file.name === 'uploads/notes.txt'), true);
  await box(page).fill('@note');
  const menu = page.locator('.menu');
  await menu.waitFor();
  assert.equal(await menu.getAttribute('aria-label'), 'Files of this session');
  assert.equal(flat(await menu.locator('li').first().innerText()), '@uploads/notes.txt /mnt/outputs/uploads/notes.txt');
  await page.keyboard.press('Enter');
  assert.equal(await box(page).inputValue(), '/mnt/outputs/uploads/notes.txt ');
  assert.equal(await styled(page), 0);

  // a second picture, taken off again
  await chooser.setInputFiles([{ name: 'second.png', mimeType: 'image/png', buffer: PNG }]);
  await page.waitForFunction(() => document.querySelectorAll('.attachments li').length === 2);
  await page.locator('.attachment-remove').last().click();
  await page.waitForFunction(() => document.querySelectorAll('.attachments li').length === 1);

  // the line starts with the path the page put in the box: it is a message, not a command
  await box(page).fill('/mnt/outputs/uploads/notes.txt 와 이 그림을 설명해줘');
  await page.keyboard.press('Enter');
  await settled(page, fast, 1);
  assert.equal(await page.locator('.attachments').count(), 0, 'the chip went with the message');
  assert.match(await page.locator('.row.user').last().innerText(), /\/mnt\/outputs\/uploads\/notes\.txt 와 이 그림을 설명해줘/);
  assert.match(await page.locator('.row.user .user-images').innerText(), /1/);
  assert.match(await page.locator('.row.agent').last().innerText(), /이미지 1장/);
  const message = (await fast.events(id)).find((event) => event.type === 'user.message');
  assert.equal(message.content.find((block) => block.type === 'text').text, '/mnt/outputs/uploads/notes.txt 와 이 그림을 설명해줘');
  const picture = message.content.find((block) => block.type === 'image');
  assert.equal(picture.source.type, 'base64');
  assert.match(picture.source.media_type, /^image\/(png|jpeg|webp)$/);
  assert.deepEqual(errors, []);
});

browserTest('a file held over the prompt shows where it will go', async (t) => {
  const { fast } = env;
  const { page } = await openPage(t, fast);
  const drag = (type) =>
    page.locator('.prompt-box').evaluate((target, name) => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'a.txt', { type: 'text/plain' }));
      target.dispatchEvent(new DragEvent(name, { dataTransfer: data, bubbles: true, cancelable: true }));
    }, type);
  await drag('dragover');
  await page.locator('.prompt-box.is-drop').waitFor();
  assert.equal(await page.locator('.prompt-drop').innerText(), 'Drop to attach');
  await drag('dragleave');
  await page.locator('.prompt-box.is-drop').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.prompt-drop').count(), 0);
});

browserTest('the Copy button under an answer copies that answer, says so for a moment and takes no line of its own', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(2, 'auto');
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${id}`, permissions: ['clipboard-read', 'clipboard-write'] });
  await count(page, '.row.agent', 2);
  const answers = (await fast.events(id)).filter((event) => event.type === 'agent.message').map(resultText);
  assert.equal(answers.length, 2);
  const button = (n) => page.locator('.row.agent').nth(n).locator('.copy');
  const opacity = (n) => button(n).evaluate((node) => getComputedStyle(node).opacity);
  const label = (n, text) => page.waitForFunction(([index, wanted]) => document.querySelectorAll('.row.agent')[index].querySelector('.copy').textContent === wanted, [n, text]);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

  // until the pointer is on an answer only the last one shows its button
  await page.mouse.move(0, 0);
  assert.deepEqual([await opacity(0), await opacity(1)], ['0', '1']);
  await page.locator('.row.agent').first().hover();
  assert.equal(await opacity(0), '1');

  // the button stands in the empty line between its row and the next one
  const placed = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.transcript .row')];
    const at = rows.findIndex((row) => row.classList.contains('agent'));
    const [row, next, copy] = [rows[at], rows[at + 1], rows[at].querySelector('.copy')].map((node) => node.getBoundingClientRect());
    return { gap: next.top - row.bottom, above: copy.top - row.bottom, below: next.top - copy.bottom };
  });
  assert.ok(placed.gap > 0 && Math.abs(placed.above) < 1 && placed.below > -1, JSON.stringify(placed));

  await button(0).click();
  await label(0, 'Copied');
  assert.equal(await clipboard(), answers[0], 'the text as the agent wrote it');
  await label(0, 'Copy');

  // with the keyboard
  await button(1).focus();
  await page.keyboard.press('Enter');
  await label(1, 'Copied');
  assert.equal(await clipboard(), answers[1]);

  // a browser that refuses the clipboard
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('refused'));
  });
  await button(0).click();
  await label(0, "Can't copy");
  assert.equal(await clipboard(), answers[1], 'what was copied before is still there');

  assert.equal(await styled(page), 0);
  assert.deepEqual(errors, []);
});

browserTest('/export saves the conversation, /copy copies the last answer, /rename and /theme change the session and the look', async (t) => {
  const { fast } = env;
  const id = await fast.prepared(2, 'auto');
  const { page, errors } = await openPage(t, fast, { path: `/#/s/${id}`, permissions: ['clipboard-read', 'clipboard-write'] });
  await count(page, '.row.agent', 2);
  const said = () => page.locator('.transcript').innerText();

  const [download] = await Promise.all([page.waitForEvent('download'), send(page, '/export')]);
  assert.match(download.suggestedFilename(), /\.md$/);
  const saved = await (await import('node:fs/promises')).readFile(await download.path(), 'utf8');
  assert.match(saved, new RegExp(MESSAGES[0].replace('?', '\\?')));
  assert.match(saved, /get_population/);
  await page.waitForFunction((name) => document.querySelector('.transcript').innerText.includes(`Saved ${name}`), download.suggestedFilename());

  await send(page, '/copy');
  await page.waitForFunction(() => document.querySelector('.transcript').innerText.includes('Copied the last answer'));
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /성수/);

  await send(page, '/rename 성수동 나들이');
  await page.waitForFunction(() => document.querySelector('.transcript').innerText.includes('Renamed to 성수동 나들이'));
  assert.equal((await fast.call('GET', `/api/sessions/${id}`)).data.title, '성수동 나들이');
  await page.locator('.sidebar', { hasText: '성수동 나들이' }).waitFor();

  await send(page, '/theme light');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await send(page, '/theme neon');
  await page.waitForFunction(() => document.querySelector('.transcript').innerText.includes('No such theme: neon'));

  for (const [command, expected] of [
    ['/todos', /No tasks yet/],
    ['/context', /Context of the last model request/],
    ['/permissions', /Shift\+Tab switches the mode/],
    ['/config', /Images per message/],
    ['/cost', /\$/],
  ]) {
    await send(page, command);
    await until(async () => expected.test(await said()), `the note of ${command}`);
  }
  assert.equal(await styled(page), 0);
  assert.deepEqual(errors.filter((text) => /Content Security Policy|Refused to/i.test(text)), []);
});

// ---- memory across sessions: the rows of the memory tools and the /memory dialog

// The store of the test user is one for the whole server: each test starts from an empty one.
const emptyMemory = async (server) => assert.equal((await server.call('DELETE', '/api/memory')).status, 204);
const memories = async (server) => (await server.call('GET', '/api/memory')).data.memories;
const dialog = (page) => page.locator('.ask.memory');
const area = (page) => page.locator('.memory-text textarea');
// the browser reports every refused request on its console; a test that makes the server
// say 409 expects that line and no other
const unexpected = (errors) => errors.filter((message) => !/status of 409 \(Conflict\)/.test(message));

browserTest('what the agent saved is a Memory row, /memory lists it, and an edit made there is saved', async (t) => {
  const { fast } = env;
  await emptyMemory(fast);
  const { page, errors } = await openPage(t, fast);

  await send(page, '담당 지역은 성동구라는 걸 기억해 줘');
  await settled(page, fast, 1);
  const row = page.locator('.row.tool').first();
  assert.equal(await row.locator('.tool-label').innerText(), 'Memory(write /user/notes.md)');
  assert.match(flat(await row.innerText()), /Saved 2 lines to memory \/user\/notes\.md 사용자가 기억해 달라고 한 내용 - 담당 지역은 성동구라는 걸 기억해 줘/);
  assert.doesNotMatch(await page.locator('.transcript').innerText(), /memstore_|Listed as:/);
  assert.equal(await page.locator('.ask').count(), 0, 'a memory tool asks nothing');

  // the command opens the dialog where the prompt stands, with the keys on its list
  await send(page, '/memory');
  await dialog(page).waitFor();
  assert.equal(await box(page).count(), 0);
  await page.locator('.memory-list .option').first().waitFor();
  await until(async () => (await dialog(page).locator('.option').count()) === 4, 'the list of one memory');
  assert.match(flat(await dialog(page).locator('.option').first().innerText()), /^❯ 1\. \/user\/notes\.md \d+ B, \d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'listbox');

  // 1 opens the memory in the editor, which takes the focus
  await page.keyboard.press('1');
  await area(page).waitFor();
  assert.equal(await dialog(page).locator('.ask-title').innerText(), '/user/notes.md');
  assert.equal(await area(page).inputValue(), '사용자가 기억해 달라고 한 내용\n- 담당 지역은 성동구라는 걸 기억해 줘\n');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
  await area(page).fill('사용자 선호\n- 담당 지역: 마포구\n');
  assert.match(await dialog(page).innerText(), /44 of 102,400 bytes/);
  await page.keyboard.press('Control+Enter');
  await dialog(page).locator('[role="status"]').waitFor();
  assert.equal(await dialog(page).locator('[role="status"]').innerText(), 'Saved /user/notes.md');
  const [saved] = await memories(fast);
  assert.equal((await fast.call('GET', `/api/memory/${saved.id}`)).data.content, '사용자 선호\n- 담당 지역: 마포구\n');

  // esc closes the dialog, also when a click on the page took the focus from its list (the
  // agent is not interrupted by that key while the dialog is open): the command gets its
  // line and the prompt is back with the focus
  await page.evaluate(() => document.activeElement.blur());
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  await page.keyboard.press('Escape');
  await box(page).waitFor();
  assert.equal(await dialog(page).count(), 0);
  assert.match(flat(await page.locator('.row.local').last().innerText()), /^> \/memory ⎿ Memories: 1$/);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
  assert.equal(await styled(page), 0);
  assert.deepEqual(errors, []);
});

browserTest('/memory adds a memory under a path, refuses a bad or a taken path, and asks before it deletes', async (t) => {
  const { fast } = env;
  await emptyMemory(fast);
  const { page, errors } = await openPage(t, fast);

  await send(page, '/memory');
  await dialog(page).locator('text=Nothing is saved yet.').waitFor();
  assert.deepEqual(await dialog(page).locator('.option').allInnerTexts().then((list) => list.map(flat)), ['❯ 1. Add a memory', '2. Close']);

  // a new memory: the path first, Enter goes on to the text
  await page.keyboard.press('1');
  const path = dialog(page).locator('.memory-path input');
  await path.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'INPUT');
  await path.fill('user/preferences.md');
  await page.keyboard.press('Control+Enter');
  assert.match(await dialog(page).locator('[role="alert"]').innerText(), /^The path starts with \//);
  assert.deepEqual(await memories(fast), [], 'nothing was sent');
  await path.fill('/user/preferences.md');
  assert.equal(await dialog(page).locator('[role="alert"]').count(), 0, 'typing clears what was wrong');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
  await page.keyboard.type('답변은 표로 한다');
  await page.keyboard.press('Control+Enter');
  await dialog(page).locator('[role="status"]').waitFor();
  assert.equal(await dialog(page).locator('[role="status"]').innerText(), 'Saved /user/preferences.md');
  assert.deepEqual((await memories(fast)).map((memory) => memory.path), ['/user/preferences.md']);

  // the same path again is refused by the server, and said in the editor
  await page.keyboard.press('2');
  await path.waitFor();
  await path.fill('/user/preferences.md');
  await area(page).fill('다른 내용');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await dialog(page).locator('[role="alert"]').waitFor();
  assert.match(await dialog(page).locator('[role="alert"]').innerText(), /^A memory is already at this path\./);
  await page.keyboard.press('Escape');
  await page.locator('.memory-list').waitFor();

  // a delete is asked about: Enter alone keeps the memory, 2 deletes it
  await page.keyboard.press('1');
  await area(page).waitFor();
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await dialog(page).locator('text=Delete /user/preferences.md? The agent will no longer read it.').waitFor();
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('button', { name: 'Delete' }).waitFor();
  assert.equal((await memories(fast)).length, 1);
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await dialog(page).locator('.ask-question').waitFor();
  await page.keyboard.press('2');
  await dialog(page).locator('[role="status"]').waitFor();
  assert.equal(await dialog(page).locator('[role="status"]').innerText(), 'Deleted memory /user/preferences.md');
  assert.deepEqual(await memories(fast), []);
  assert.equal(await styled(page), 0);
  assert.deepEqual(unexpected(errors), []);
});

browserTest('a memory that changed while it was open is not overwritten: the editor says so and reads it again', async (t) => {
  const { fast } = env;
  await emptyMemory(fast);
  const made = (await fast.call('POST', '/api/memory', { path: '/user/preferences.md', content: '답변은 표로 한다\n' })).data;
  await fast.call('POST', '/api/memory', { path: '/notes/todo.md', content: '할 일\n' });
  const { page, errors } = await openPage(t, fast);

  await send(page, '/memory');
  await until(async () => (await dialog(page).locator('.option').count()) === 5, 'the list of two memories');
  await page.keyboard.press('2');
  await area(page).waitFor();
  assert.equal(await area(page).inputValue(), '답변은 표로 한다\n');
  // the agent of another session changes it meanwhile
  const elsewhere = await fast.call('POST', `/api/memory/${made.id}`, { content: '답변은 목록으로 한다\n', sha: made.sha });
  assert.equal(elsewhere.status, 200);
  await area(page).fill('답변은 표로 한다\n담당 지역은 성동구\n');
  await page.keyboard.press('Control+Enter');
  await dialog(page).locator('[role="alert"]').waitFor();
  assert.match(await dialog(page).locator('[role="alert"]').innerText(), /^This memory changed after it was opened\./);
  assert.equal((await fast.call('GET', `/api/memory/${made.id}`)).data.content, '답변은 목록으로 한다\n', 'the other change stands');

  await dialog(page).getByRole('button', { name: 'Read again' }).click();
  await until(async () => (await area(page).inputValue()) === '답변은 목록으로 한다\n', 'the text as it is now');
  assert.equal(await dialog(page).locator('[role="alert"]').count(), 0);
  await area(page).fill('답변은 목록으로 한다\n담당 지역은 성동구\n');
  await page.keyboard.press('Control+Enter');
  await dialog(page).locator('[role="status"]').waitFor();
  assert.equal((await fast.call('GET', `/api/memory/${made.id}`)).data.content, '답변은 목록으로 한다\n담당 지역은 성동구\n');

  // delete all: asked about, then the store is empty
  await page.keyboard.press('4');
  await dialog(page).locator('text=Delete every memory? This cannot be undone, and sessions that are open can no longer use memory.').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.memory-list').waitFor();
  assert.equal((await memories(fast)).length, 2, 'esc keeps them');
  await page.keyboard.press('4');
  await dialog(page).locator('.ask-question').waitFor();
  await page.keyboard.press('2');
  await dialog(page).locator('text=Deleted every memory. A new session starts with an empty memory.').waitFor();
  assert.deepEqual(await memories(fast), []);
  assert.deepEqual(unexpected(errors), []);
});

browserTest('a memory that was deleted elsewhere says so when it is opened or saved, and is taken from the list', async (t) => {
  const { fast } = env;
  await emptyMemory(fast);
  const kept = (await fast.call('POST', '/api/memory', { path: '/notes/todo.md', content: '할 일\n' })).data;
  const gone = (await fast.call('POST', '/api/memory', { path: '/user/preferences.md', content: '답변은 표로 한다\n' })).data;
  const { page, errors } = await openPage(t, fast);
  const rows = () => dialog(page).locator('.option').allInnerTexts().then((list) => list.map(flat));

  await send(page, '/memory');
  await until(async () => (await rows()).length === 5, 'the list of two memories');
  // the agent of another session deletes one while the list is on the screen
  assert.equal((await fast.call('DELETE', `/api/memory/${gone.id}`)).status, 204);
  await dialog(page).locator('.option', { hasText: '/user/preferences.md' }).click();
  await dialog(page).locator('[role="alert"]').waitFor();
  assert.equal(await dialog(page).locator('[role="alert"]').innerText(), 'This memory no longer exists');
  await until(async () => (await rows()).length === 4, 'the list as it is now');
  assert.ok((await rows()).every((row) => !row.includes('/user/preferences.md')));

  // the same for a memory that is open: the save is refused, and back shows the list without it
  await dialog(page).locator('.option', { hasText: '/notes/todo.md' }).click();
  await area(page).waitFor();
  assert.equal((await fast.call('DELETE', `/api/memory/${kept.id}`)).status, 204);
  await area(page).fill('할 일\n- 회의 준비\n');
  await page.keyboard.press('Control+Enter');
  await dialog(page).locator('[role="alert"]').waitFor();
  assert.equal(await dialog(page).locator('[role="alert"]').innerText(), 'This memory no longer exists');
  assert.equal(await area(page).inputValue(), '할 일\n- 회의 준비\n', 'what was typed is still there to copy');
  await page.keyboard.press('Escape');
  await dialog(page).locator('text=Nothing is saved yet.').waitFor();
  assert.deepEqual(await rows(), ['❯ 1. Add a memory', '2. Close']);
  // the browser reports each refused request on its console
  assert.deepEqual(errors.filter((message) => !/status of 404 \(Not Found\)/.test(message)), []);
});

browserTest('a long list of memories scrolls inside the dialog and keeps the pointer in sight, also at 390px', async (t) => {
  const { fast } = env;
  await emptyMemory(fast);
  for (let index = 0; index < 30; index += 1) {
    const made = await fast.call('POST', '/api/memory', { path: `/notes/${String(index).padStart(2, '0')}-성수동 팝업 방문 기록.md`, content: `기록 ${index}\n` });
    assert.equal(made.status, 201);
  }
  const { page, errors } = await openPage(t, fast, { viewport: { width: 390, height: 780 } });

  await send(page, '/memory');
  await until(async () => (await dialog(page).locator('.option').count()) === 33, 'the list of thirty memories');
  const inSight = () =>
    page.evaluate(() => {
      const list = document.querySelector('.memory-list').getBoundingClientRect();
      const active = document.querySelector('.memory-list .option.is-active').getBoundingClientRect();
      return active.top >= list.top - 1 && active.bottom <= list.bottom + 1;
    });
  assert.ok(await page.evaluate(() => document.querySelector('.memory-list').scrollHeight > document.querySelector('.memory-list').clientHeight), 'the list is longer than its box');
  assert.equal(await inSight(), true);
  // up from the first row goes to the last one, which is below the box until it scrolls
  await page.keyboard.press('ArrowUp');
  assert.match(flat(await dialog(page).locator('.option.is-active').innerText()), /33\. Close$/);
  await until(inSight, 'the last row in sight');
  await page.keyboard.press('ArrowDown');
  await until(inSight, 'the first row in sight again');
  // the dialog is inside the window and nothing is wider than the page
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const frame = await dialog(page).boundingBox();
  assert.ok(frame.y >= 0 && frame.y + frame.height <= 780, 'the dialog fits the window');
  await page.keyboard.press('Escape');
  await box(page).waitFor();
  assert.match(flat(await page.locator('.row.local').last().innerText()), /Memories: 30$/);
  assert.deepEqual(errors, []);
});
