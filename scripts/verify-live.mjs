#!/usr/bin/env node
// Checks the deployed CMA Desk the way a person uses it: through CloudFront, with a login.
//
//   CMA_UI_PLAYWRIGHT=<folder of the playwright or playwright-core package> node scripts/verify-live.mjs
//
// It creates two temporary users (cma-desk-e2e-<6 hex>) whose random passwords exist only in
// this process, signs in on the Cognito page, runs the checks, and then deletes the sessions
// of those users, what the agent remembered for them (their memory stores) and the users
// themselves, also when a check fails. The CloudFront address, the Cognito domain and other
// identifiers are masked in everything it prints.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const REGION = 'ap-northeast-2';
const CORE_STACK = 'cma-desk-core';
const EDGE_STACK = 'cma-desk-edge';
const STREAM_SECONDS = 90; // longer than the 60 seconds CloudFront waits for the origin

if (!process.env.CMA_UI_PLAYWRIGHT) {
  console.error('Set CMA_UI_PLAYWRIGHT to the folder of the playwright (or playwright-core) package.');
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(join(resolve(process.env.CMA_UI_PLAYWRIGHT), 'index.mjs')).href);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const flat = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
const hidden = []; // [value, label] pairs that never reach the output
const mask = (text) => {
  let out = String(text);
  for (const [value, label] of hidden) out = out.split(value).join(label);
  return out
    .replace(/\b\d{12}\b/g, '<account>')
    .replace(/arn:aws[^\s"']+/g, '<arn>')
    .replace(/sesn_[A-Za-z0-9]+/g, '<session>')
    .replace(/memstore_[A-Za-z0-9]+/g, '<memory store>')
    .replace(/mem_[A-Za-z0-9]+/g, '<memory>');
};

// Runs the AWS CLI. `input` goes to standard input, so a password is never an argument.
// The CLI opens /dev/stdin by path, which fails on the socket Node.js gives a child as its
// standard input; `cat |` puts a real pipe in between.
function aws(args, input) {
  return new Promise((done, fail) => {
    const all = [...args, '--region', REGION, '--output', 'json'];
    const env = { ...process.env, AWS_PAGER: '' };
    const child = input === undefined ? spawn('aws', all, { env }) : spawn('bash', ['-c', 'cat | aws "$@"', 'aws', ...all], { env });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', fail);
    child.on('close', (code) => {
      if (code !== 0) return fail(new Error(`aws ${args[0]} ${args[1]}: ${mask(flat(err)).slice(0, 300)}`));
      done(out.trim() ? JSON.parse(out) : null);
    });
    child.stdin.end(input ?? '');
  });
}
async function stackOutput(stack, key) {
  const found = await aws(['cloudformation', 'describe-stacks', '--stack-name', stack]);
  const value = found.Stacks[0].Outputs?.find((output) => output.OutputKey === key)?.OutputValue;
  if (!value) throw new Error(`stack ${stack} has no output ${key}`);
  return value;
}

const domain = await stackOutput(EDGE_STACK, 'DistributionDomainName');
const cognito = await stackOutput(CORE_STACK, 'CognitoDomain');
const pool = await stackOutput(CORE_STACK, 'UserPoolId');
hidden.push([domain, '<address>'], [cognito, '<cognito>'], [pool, '<pool>']);
const base = `https://${domain}`;

let fails = 0;
let onScreen = null; // the page of the check that runs, for the app's own error line
const pass = (line) => console.log(`- [PASS] ${mask(line)}`);
const fail = (line) => {
  fails += 1;
  console.log(`- [FAIL] ${mask(line)}`);
};
// Runs one check. `run` returns the detail of a pass or throws what went wrong.
async function check(name, run) {
  try {
    const detail = await run();
    pass(detail ? `${name}: ${detail}` : name);
    return true;
  } catch (error) {
    // what the app itself said on the screen, when it said something
    const shown = flat(await onScreen?.locator('.banner.is-error').allInnerTexts().then((texts) => texts.join(' '), () => ''));
    fail(`${name}: ${flat(error.message).slice(0, 300)}${shown ? ` (the app shows: ${shown.slice(0, 160)})` : ''}`);
    return false;
  }
}
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

// ---------------------------------------------------------------- temporary users
const users = [];
async function createUser() {
  const name = `cma-desk-e2e-${randomBytes(3).toString('hex')}`;
  // upper case, lower case and a digit are certain; the rest is random
  const password = `Aa1${randomBytes(24).toString('base64url')}`;
  hidden.push([password, '<password>']);
  await aws(['cognito-idp', 'admin-create-user', '--user-pool-id', pool, '--username', name, '--message-action', 'SUPPRESS']);
  // `clean`: no session of the user is left. `stored`: the user may have a memory store
  // (every session the user starts is given one).
  const user = { name, password, context: null, page: null, sessions: 0, clean: true, stored: false };
  users.push(user);
  // the argument names standard input; the password itself travels there
  await aws(['cognito-idp', 'admin-set-user-password', '--user-pool-id', pool, '--username', name, '--permanent', '--password', 'file:///dev/stdin'], password);
  return user;
}

const browser = await chromium.launch();
const problems = [];

// Opens the app in a new browser context and signs in on the Cognito page.
async function signIn(user) {
  await user.context?.close().catch(() => {});
  // the clipboard is read back by the check of the Copy button
  user.context = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await user.context.newPage();
  user.page = page;
  page.on('pageerror', (error) => problems.push(`pageerror ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text().slice(0, 200));
  });
  await page.goto(`${base}/`);
  await page.locator('.signin a.choice').click();
  await page.waitForURL((url) => url.hostname === cognito, { timeout: 30_000 });
  // The page holds one form per screen width: only one is visible. A newer sign-in page
  // asks for the name first and the password on a second step.
  await page.locator('input[name="username"]:visible').first().fill(user.name);
  const password = page.locator('input[name="password"]:visible').first();
  if (!(await password.count())) {
    await page.locator('button[type="submit"]:visible, input[type="submit"]:visible').first().click();
    await password.waitFor({ timeout: 15_000 });
  }
  await password.fill(user.password);
  await page.locator('input[name="signInSubmitButton"]:visible, button[type="submit"]:visible, input[type="submit"]:visible').first().click();
  await page.waitForURL((url) => url.hostname === domain && !url.pathname.startsWith('/auth/'), { timeout: 30_000 });
  await page.locator('.prompt-box textarea').waitFor({ timeout: 30_000 });
  return page;
}

// ---------------------------------------------------------------- the screen
// A request from the page, as the app sends it: changes carry the X-CMA-Desk header.
const api = (page, path, init) =>
  page.evaluate(
    async ([target, options = {}]) => {
      const headers = { ...(options.headers ?? {}) };
      if (options.method && options.method !== 'GET') headers['X-CMA-Desk'] = '1';
      const response = await fetch(target, { ...options, headers });
      const text = await response.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        // not JSON: the status is what the caller reads
      }
      return { status: response.status, body };
    },
    [path, init],
  );
const sessionOf = (page) => {
  const hash = new URL(page.url()).hash;
  return hash.startsWith('#/s/') ? hash.slice(4) : '';
};
const lastText = (page, selector) =>
  page.evaluate((query) => {
    const all = document.querySelectorAll(query);
    return all.length ? all[all.length - 1].innerText : '';
  }, selector);
async function send(page, text) {
  await page.locator('.prompt-box textarea').fill(text);
  await page.keyboard.press('Enter');
}
// Waits for the turn `send` started: 'ask' when a question shows, 'idle' when it ended.
async function turn(page, timeout) {
  const start = Date.now();
  let began = false;
  for (;;) {
    const line = flat(await lastText(page, '.status-line'));
    if (line) began = true;
    if ((await page.locator('.ask').count()) > 0) return 'ask';
    if ((began || Date.now() - start > 8000) && !line) {
      const record = await api(page, `/api/sessions/${sessionOf(page)}`);
      if (record.body?.status === 'idle') {
        await sleep(400);
        if ((await page.locator('.ask').count()) > 0) return 'ask';
        if (!flat(await lastText(page, '.status-line'))) return 'idle';
      }
    }
    if (Date.now() - start > timeout) throw new Error(`the turn did not end in ${Math.round(timeout / 1000)} s`);
    await sleep(250);
  }
}
// Answers every question with 1 (allow once) until the turn ends; returns how many it saw.
async function allowAll(page, timeout) {
  let asked = 0;
  for (;;) {
    if ((await turn(page, timeout)) === 'idle') return asked;
    asked += 1;
    await page.keyboard.press('1');
    await page.locator('.ask').waitFor({ state: 'detached', timeout: 15_000 });
  }
}
// Deletes every session of the signed-in user through the app's own route.
async function deleteSessions(user) {
  const listed = await api(user.page, '/api/sessions');
  expect(listed.status === 200, `the session list answered ${listed.status}`);
  const sessions = listed.body?.sessions ?? [];
  for (const session of sessions) {
    const gone = await api(user.page, `/api/sessions/${session.id}`, { method: 'DELETE' });
    expect(gone.status === 204, `deleting a session answered ${gone.status}`);
  }
  const left = (await api(user.page, '/api/sessions')).body?.sessions?.length ?? -1;
  expect(left === 0, `${left} session(s) left after deleting`);
  user.clean = true;
  return sessions.length;
}

// Deletes what the agent remembered for the signed-in user (the memory store and its
// record) through the app's own route.
async function clearMemory(user) {
  const gone = await api(user.page, '/api/memory', { method: 'DELETE' });
  expect(gone.status === 204, `deleting the memory answered ${gone.status}`);
  const left = (await api(user.page, '/api/memory')).body?.memories?.length ?? -1;
  expect(left === 0, `${left} memory(ies) left after deleting`);
  user.stored = false;
}

// ---------------------------------------------------------------- the tools the page answers
const eventsOf = async (page, id) => (await api(page, `/api/sessions/${id}/events`)).body?.events ?? [];
const WRITING = ['bash', 'write', 'edit'];
const writingCalls = (events) => events.filter((event) => event.type === 'agent.tool_use' && WRITING.includes(event.name));
const agentText = async (page) => flat((await page.locator('.row.agent').allInnerTexts()).join(' '));
// True when the turn is over: the session went idle after the last thing the user or the
// page sent, and not to wait for an answer.
function over(events, messages) {
  if (events.filter((event) => event.type === 'user.message').length < messages) return false;
  const sent = events.findLastIndex((event) => event.type.startsWith('user.'));
  const idle = events.findLastIndex((event) => event.type === 'session.status_idle');
  return idle > sent && events[idle].stop_reason?.type !== 'requires_action';
}
// Follows the turn to its end and returns the events of the session. A dialog is answered
// with 1 (allow once) when `allow` is set and fails the check otherwise.
async function ended(page, id, timeout, { messages = 1, allow = true } = {}) {
  const start = Date.now();
  for (;;) {
    if ((await page.locator('.ask').count()) > 0) {
      expect(allow, `a dialog showed: ${flat(await lastText(page, '.ask')).slice(0, 80)}`);
      await page.keyboard.press('1');
      await page.locator('.ask').waitFor({ state: 'detached', timeout: 15_000 });
    }
    const events = await eventsOf(page, id);
    if (over(events, messages) && !flat(await lastText(page, '.status-line'))) {
      await sleep(500); // the last row is on the screen
      return events;
    }
    if (Date.now() - start > timeout) throw new Error(`the turn did not end in ${Math.round(timeout / 1000)} s`);
    await sleep(1000);
  }
}
// Waits for the dialog that holds `selector`; fails when the turn ends without it.
async function dialog(page, id, selector, timeout) {
  const start = Date.now();
  for (;;) {
    if ((await page.locator(selector).count()) > 0) return;
    expect(!over(await eventsOf(page, id), 1), 'the turn ended without the dialog');
    if (Date.now() - start > timeout) throw new Error(`no dialog in ${Math.round(timeout / 1000)} s`);
    await sleep(1000);
  }
}
// Presses Shift+Tab until the open session is in the `wanted` mode.
async function switchTo(page, wanted) {
  const id = sessionOf(page);
  for (let presses = 0; ; presses += 1) {
    const mode = (await api(page, `/api/sessions/${id}`)).body?.mode;
    if (mode === wanted) return presses;
    expect(presses < 4, `the session is in ${mode} mode after ${presses} presses`);
    const switched = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/sessions/${id}/mode`, { timeout: 30_000 });
    await page.locator('.prompt-box textarea').click();
    await page.keyboard.press('Shift+Tab');
    expect((await switched).status() === 200, 'the mode change was refused');
  }
}
// Opens a Sonnet 5.5 session in the mode the app is in, the way a person does.
async function newSession(page, user) {
  // a dialog that a failed check left open has taken the place of the prompt (the editor of
  // the memory dialog needs one Esc for the list and one more to close)
  for (let presses = 0; presses < 3 && (await page.locator('.ask').count()) > 0; presses += 1) {
    await page.keyboard.press('Escape');
    await sleep(400);
  }
  await page.locator('.prompt-box textarea').waitFor({ timeout: 60_000 });
  user.sessions += 1;
  user.clean = false;
  user.stored = true;
  const before = sessionOf(page);
  await send(page, '/model sonnet');
  await page.waitForFunction((old) => location.hash.startsWith('#/s/') && location.hash.slice(4) !== old, before, { timeout: 60_000 });
  return sessionOf(page);
}
// A square PNG of one colour.
function solidPng(size, rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from(rgb))]);
  const pixels = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

console.log('# cma-desk live');
console.log('');
console.log(`Run at ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}.`);
console.log('');

let deleted = 0;
try {
  const first = await createUser();
  let page = null;
  const signedIn = await check('a new user signs in on the Cognito page and /api/me answers 200', async () => {
    const started = Date.now();
    page = await signIn(first);
    onScreen = page;
    const me = await api(page, '/api/me');
    expect(me.status === 200, `/api/me answered ${me.status}`);
    return `${((Date.now() - started) / 1000).toFixed(1)} s from the first page to the prompt`;
  });
  if (!signedIn) throw new Error('no login: the other checks cannot run');

  await check('the service worker is active and /api/ answers come from the network', async () => {
    const active = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then((registration) => Boolean(registration.active)), new Promise((done) => setTimeout(() => done(false), 20_000))]));
    expect(active, 'no active service worker after 20 s');
    const shell = await page.reload();
    await page.locator('.prompt-box textarea').waitFor();
    expect(shell.fromServiceWorker(), 'the page was not served by the service worker after a reload');
    const [answer] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/me'),
      page.evaluate(() => fetch('/api/me').then((response) => response.status)),
    ]);
    expect(!answer.fromServiceWorker(), '/api/me was answered by the service worker');
    return 'the page comes from the worker after a reload, /api/me does not';
  });

  // Haiku 5.5 in ask mode: the command needs a yes, and the answer shows its result
  let firstSession = '';
  await check('Haiku 5.5 with ask permissions: bash asks first, 1 allows it, the result and an answer show', async () => {
    // the line under the prompt names the model once the server has said what it offers
    await page.waitForFunction(() => /(Opus|Sonnet|Haiku) \d/.test(document.querySelector('.prompt-foot')?.textContent ?? ''), null, { timeout: 30_000 });
    first.sessions += 1; // counted before the request, so a session made by a failed step is still deleted
    first.clean = false;
    first.stored = true;
    await send(page, '/model haiku');
    await page.waitForFunction(() => location.hash.startsWith('#/s/'), null, { timeout: 60_000 });
    firstSession = sessionOf(page);
    const record = (await api(page, `/api/sessions/${firstSession}`)).body;
    expect(record?.model === 'haiku' && record?.mode === 'ask', `the session is ${record?.model} / ${record?.mode}`);
    const started = Date.now();
    // a command that prints something wherever it runs: `ls` in an empty folder prints nothing
    await send(page, '`echo cma-desk-live` 명령을 bash로 실행해 주세요');
    expect((await turn(page, 180_000)) === 'ask', 'the turn ended without asking for permission');
    const dialog = flat(await lastText(page, '.ask'));
    expect(/bash/i.test(dialog), `the dialog is not about bash: ${dialog.slice(0, 80)}`);
    await page.keyboard.press('1');
    await page.locator('.ask').waitFor({ state: 'detached', timeout: 15_000 });
    const more = await allowAll(page, 180_000);
    const tools = await page.locator('.row.tool').count();
    const output = flat(await lastText(page, '.row.tool pre.out'));
    const answer = flat(await lastText(page, '.row.agent'));
    expect(tools >= 1 && output.includes('cma-desk-live'), `the tool row does not show what the command printed: ${output.slice(0, 80) || 'no output'}`);
    expect(answer.length > 0, 'no answer row');
    return `${1 + more} question(s), ${tools} tool row(s), turn ${((Date.now() - started) / 1000).toFixed(1)} s`;
  });

  // The answer of the turn above, copied with the button under it: the clipboard holds the
  // text as the agent wrote it, which the event list has.
  await check('the Copy button under an answer puts that answer on the clipboard', async () => {
    expect(firstSession && sessionOf(page) === firstSession, 'the first session is not on the screen');
    const events = (await api(page, `/api/sessions/${firstSession}/events`)).body?.events ?? [];
    const answers = events
      .filter((event) => event.type === 'agent.message')
      .map((event) => (Array.isArray(event.content) ? event.content : []).filter((block) => block?.type === 'text').map((block) => block.text).join('\n'));
    const wanted = answers.findLast((text) => text);
    expect(wanted, 'the session has no answer with text');
    const row = page.locator('.row.agent').last();
    await row.hover();
    await row.locator('.copy').click({ timeout: 10_000 });
    await page.waitForFunction(() => /^(Copied|복사됨)$/.test([...document.querySelectorAll('.row.agent .copy')].at(-1)?.textContent ?? ''), null, { timeout: 10_000 });
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied === wanted, `the clipboard holds ${copied.length} characters and the answer has ${wanted.length}`);
    return `${copied.length} characters, the same as the answer in the event list`;
  });

  // A stream nobody writes to stays open past CloudFront's origin wait. It runs in the page
  // while the next check works in another session.
  const quiet = firstSession
    ? page.evaluate(
        ([id, seconds]) =>
          new Promise((done) => {
            const source = new EventSource(`/api/sessions/${id}/stream`);
            const started = Date.now();
            let ready = 0;
            let errors = 0;
            source.addEventListener('ready', () => (ready += 1));
            source.onerror = () => (errors += 1);
            setTimeout(() => {
              const open = source.readyState === EventSource.OPEN;
              source.close();
              done({ ready, errors, open, seconds: Math.round((Date.now() - started) / 1000) });
            }, seconds * 1000);
          }),
        [firstSession, STREAM_SECONDS],
      )
    : null;

  await check('the seoul-chart skill makes a PNG that the Files panel lists and downloads', async () => {
    // the button makes the session at once, so the request below goes into an open one
    first.sessions += 1;
    first.clean = false;
    await page.locator('.new-session').click();
    await page.waitForFunction((old) => location.hash.startsWith('#/s/') && location.hash.slice(4) !== old, firstSession, { timeout: 60_000 });
    const made = sessionOf(page);
    await page.locator('.prompt-box textarea').click();
    // auto mode: the skill runs several commands
    const switched = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/sessions/${made}/mode`, { timeout: 30_000 });
    await page.keyboard.press('Shift+Tab');
    expect((await switched).status() === 200, 'the mode change was refused');
    const record = (await api(page, `/api/sessions/${made}`)).body;
    expect(record?.mode === 'auto', `the session is in ${record?.mode} mode`);
    await page.locator('.topbar .icon-button').nth(1).click();
    await page.locator('.panel').waitFor({ state: 'visible' });
    await page.locator('.skill-name', { hasText: '/seoul-chart' }).click();
    await page.keyboard.type('성수카페거리의 시간대별 혼잡도 예측을 막대 차트로 만들어줘.');
    const started = Date.now();
    const sent = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/sessions/${made}/messages`, { timeout: 30_000 });
    await page.keyboard.press('Enter');
    expect((await sent).status() < 300, 'the request was not accepted');
    await allowAll(page, 600_000);
    await page.waitForFunction(() => document.querySelectorAll('.file').length > 0, null, { timeout: 60_000 });
    const links = await page.locator('.file-name').evaluateAll((list) => list.map((link) => link.getAttribute('href')));
    let png = null;
    for (const link of links) {
      const got = await page.evaluate(async (href) => {
        const response = await fetch(href);
        const bytes = new Uint8Array(await response.arrayBuffer());
        return { status: response.status, type: response.headers.get('content-type'), size: bytes.length, magic: [...bytes.slice(0, 4)].map((byte) => byte.toString(16).padStart(2, '0')).join('') };
      }, link);
      if (got.status === 200 && got.type === 'image/png' && got.magic === '89504e47') png = got;
    }
    expect(png, `no PNG among ${links.length} file(s)`);
    return `${links.length} file(s), a PNG of ${png.size} bytes, turn ${Math.round((Date.now() - started) / 1000)} s`;
  });

  if (quiet) {
    await check(`a stream without messages stays open for ${STREAM_SECONDS} seconds through CloudFront`, async () => {
      const seen = await quiet;
      expect(seen.ready === 1 && seen.errors === 0 && seen.open, `ready ${seen.ready}, errors ${seen.errors}, open ${seen.open} after ${seen.seconds} s`);
      return `one ready event, no error, still open after ${seen.seconds} s`;
    });
  }

  // The tools the page answers, plan mode and attachments: each in a new Sonnet 5.5 session.
  await check('TodoWrite is answered by the page: the task list shows and nothing is asked', async () => {
    await switchTo(page, 'auto');
    const id = await newSession(page, first);
    const record = (await api(page, `/api/sessions/${id}`)).body;
    expect(record?.model === 'sonnet' && record?.mode === 'auto', `the session is ${record?.model} / ${record?.mode}`);
    const started = Date.now();
    await send(page, 'TodoWrite 도구로 할 일 세 개(물 끓이기, 차 우리기, 잔에 따르기)를 목록으로 만들고 하나씩 완료로 표시해 주세요. 다른 도구는 쓰지 않습니다.');
    const events = await ended(page, id, 240_000, { allow: false });
    const calls = events.filter((event) => event.type === 'agent.custom_tool_use' && event.name === 'TodoWrite').length;
    const answers = events.filter((event) => event.type === 'user.custom_tool_result').length;
    expect(calls >= 1, 'the agent did not call TodoWrite');
    expect(answers === calls, `${calls} call(s) got ${answers} answer(s)`);
    const rows = page.locator('.row.custom');
    expect((await rows.count()) >= 1, 'no task list row');
    const tasks = await rows.last().locator('.todo').count();
    const done = await rows.last().locator('.todo.is-done').count();
    expect(tasks >= 3, `the last list has ${tasks} task(s)`);
    return `${calls} call(s), each answered once, ${done} of ${tasks} tasks done in the last list, turn ${((Date.now() - started) / 1000).toFixed(1)} s`;
  });

  await check('a picture goes with the message and the agent reads an uploaded file at /mnt/outputs/uploads', async () => {
    await switchTo(page, 'auto');
    const id = await newSession(page, first);
    const code = randomBytes(4).toString('hex');
    await page.locator('.prompt-box input[type=file]').setInputFiles([
      { name: 'colour.png', mimeType: 'image/png', buffer: solidPng(64, [220, 30, 30]) },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(`확인 코드는 ${code}입니다.\n`) },
    ]);
    await page.locator('.attachments li').first().waitFor({ timeout: 30_000 });
    // the upload went through the web server into the session's folder
    await page.waitForFunction(() => document.querySelector('.prompt-box textarea').value.includes('/mnt/outputs/uploads/notes.txt'), null, { timeout: 30_000 });
    const listed = (await api(page, `/api/sessions/${id}/files`)).body?.files ?? [];
    expect(listed.some((file) => file.name === 'uploads/notes.txt'), 'the uploaded file is not in the file list');
    const started = Date.now();
    // the line starts with the path the page put in the box: it is a message, not a command
    await page.locator('.prompt-box textarea').fill('/mnt/outputs/uploads/notes.txt 파일을 읽고 확인 코드를 그대로 적어 주세요. 그리고 첨부한 그림의 색을 한 단어로 말해 주세요.');
    await page.keyboard.press('Enter');
    const events = await ended(page, id, 240_000);
    const message = events.find((event) => event.type === 'user.message');
    const pictures = (message?.content ?? []).filter((block) => block.type === 'image').length;
    expect(pictures === 1, `the message carries ${pictures} picture(s)`);
    const answer = await agentText(page);
    expect(answer.includes(code), 'the answer does not have the code from the uploaded file');
    expect(/빨|붉|레드|red/i.test(answer), `the answer does not name the colour: ${answer.slice(-80)}`);
    return `the code from the file and the colour are in the answer, turn ${((Date.now() - started) / 1000).toFixed(1)} s`;
  });

  await check('AskUserQuestion opens a question box and the chosen option reaches the agent', async () => {
    const id = await newSession(page, first);
    const started = Date.now();
    await send(page, 'AskUserQuestion 도구로 "어느 지역을 볼까요?"라는 질문 하나를 선택지 성수동, 홍대, 잠실과 함께 물어봐 주세요. 하나만 고르는 질문입니다. 답을 받으면 고른 지역 이름을 한 문장으로 말해 주세요.');
    await dialog(page, id, '.ask .ask-question', 180_000);
    const options = (await page.locator('.ask .option').allInnerTexts()).map(flat);
    const wanted = options.findIndex((option) => option.includes('홍대'));
    expect(wanted >= 0, `no option names 홍대: ${options.join(' | ').slice(0, 120)}`);
    await page.keyboard.press(String(wanted + 1));
    // a question that takes several answers waits for Enter
    if ((await page.locator('.ask .picker[aria-multiselectable="true"]').count()) > 0) await page.keyboard.press('Enter');
    await page.locator('.ask').waitFor({ state: 'detached', timeout: 15_000 });
    const events = await ended(page, id, 180_000);
    const result = events.find((event) => event.type === 'user.custom_tool_result');
    const sent = (result?.content ?? []).map((block) => block.text ?? '').join('');
    expect(sent.includes('홍대'), 'the result sent to the agent does not name the chosen option');
    expect((await agentText(page)).includes('홍대'), 'the answer does not name the chosen option');
    return `${options.length} options with the typed one, option ${wanted + 1} chosen and named in the answer, turn ${((Date.now() - started) / 1000).toFixed(1)} s`;
  });

  await check('plan mode: no bash, write or edit call before the plan is approved, and the file is written after', async () => {
    await switchTo(page, 'auto');
    const id = await newSession(page, first);
    // on a session that exists the change of mode is a change of its tools
    await switchTo(page, 'plan');
    const started = Date.now();
    await send(page, 'plan-check.txt라는 파일을 /mnt/outputs/ 아래에 만들어 ok 한 줄을 쓰는 작업을 계획해 주세요. 조사는 필요 없습니다. 계획이 서면 승인을 요청하고, 승인되면 그대로 실행해 주세요.');
    await dialog(page, id, '.ask .ask-plan', 240_000);
    expect(flat(await page.locator('.ask .ask-plan').innerText()).length > 20, 'the dialog has no plan');
    const early = writingCalls(await eventsOf(page, id)).length;
    expect(early === 0, `${early} call(s) of bash, write or edit before the approval`);
    await page.keyboard.press('1'); // yes, in auto mode
    await page.waitForFunction(() => !document.querySelector('.ask .ask-plan'), null, { timeout: 30_000 });
    // the server sends its go-ahead as a second user message right after the approval, and
    // the turn that carries out the plan ends after that one
    const events = await ended(page, id, 300_000, { messages: 2 });
    const mode = (await api(page, `/api/sessions/${id}`)).body?.mode;
    expect(mode === 'auto', `the session is in ${mode} mode after the approval`);
    const late = writingCalls(events).length;
    expect(late >= 1, 'no bash, write or edit call after the approval');
    const refused = events.filter((event) => event.type === 'agent.tool_result' && event.is_error).length;
    expect(refused === 0, `${refused} call(s) refused by the permission policy after the approval`);
    const said = await page.locator('.row.user').count();
    expect(said === 1, `${said} user rows: the go-ahead of the server shows as a message of the user`);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    // what the session saved reaches the bucket a little after the turn
    let files = [];
    for (let tries = 0; tries < 30 && !files.some((file) => file.name === 'plan-check.txt'); tries += 1) {
      if (tries) await sleep(2000);
      files = (await api(page, `/api/sessions/${id}/files`)).body?.files ?? [];
    }
    expect(files.some((file) => file.name === 'plan-check.txt'), `plan-check.txt is not among ${files.length} file(s) after 60 s`);
    return `0 writing calls before the approval, ${late} after, plan-check.txt is in the files, ${seconds} s with the approval`;
  });

  // Memory across sessions: one session saves a fact, a new session knows it, and the user
  // sees it in the /memory dialog. The alias is random, so the answer cannot be a guess.
  let firstMemory = '';
  await check('memory: what one session saved a new session recalls, and /memory lists it', async () => {
    const alias = `sora-${randomBytes(4).toString('hex')}`;
    const stored = async () => {
      const listed = (await api(page, '/api/memory')).body?.memories ?? [];
      const texts = await Promise.all(listed.map(async (memory) => ({ id: memory.id, text: (await api(page, `/api/memory/${memory.id}`)).body?.content ?? '' })));
      return { count: listed.length, holding: texts.find((memory) => memory.text.includes(alias)) };
    };
    const saving = await newSession(page, first);
    let started = Date.now();
    await send(page, `제 프로젝트의 별칭은 ${alias}입니다. 다음 세션에서도 알 수 있도록 기억해 주세요.`);
    const saved = await ended(page, saving, 240_000);
    const writes = saved.filter((event) => event.type === 'agent.tool_use' && ['memory_write', 'memory_append', 'memory_str_replace'].includes(event.name));
    expect(writes.length >= 1, 'the agent called no memory tool that writes');
    expect(writes.every((event) => event.evaluated_permission === 'allow'), 'a memory call was not allowed outright');
    expect((await page.locator('.row.tool .tool-label').allInnerTexts()).some((label) => label.startsWith('Memory(')), 'no Memory row on the screen');
    const shown = flat(await page.locator('.transcript').innerText());
    expect(!/memstore_|memory-text-/.test(shown), 'the conversation shows the id of the store or a marker line');
    const kept = await stored();
    expect(kept.holding, `none of the ${kept.count} memory(ies) holds the alias`);
    firstMemory = kept.holding.id;
    const saveSeconds = ((Date.now() - started) / 1000).toFixed(1);

    const asking = await newSession(page, first);
    started = Date.now();
    await send(page, '제 프로젝트의 별칭이 무엇인지 한 줄로 답해 주세요. 모르면 모른다고 답해 주세요.');
    await ended(page, asking, 240_000);
    expect((await agentText(page)).includes(alias), 'the new session does not name the alias');
    const recallSeconds = ((Date.now() - started) / 1000).toFixed(1);

    // the dialog stands where the prompt stood and lists the memory; Esc gives the prompt back
    await send(page, '/memory');
    await page.locator('.ask.memory .memory-list .option').nth(kept.count + 2).waitFor({ timeout: 30_000 }); // the memories, then add, delete all, close
    const rows = (await page.locator('.ask.memory .memory-list .option').allInnerTexts()).map(flat);
    expect(rows.slice(0, kept.count).every((row) => /^❯? ?\d+\. \/\S+ /.test(row)), `a row of the list has no path: ${rows.slice(0, kept.count).join(' | ').slice(0, 120)}`);
    await page.keyboard.press('Escape');
    await page.locator('.prompt-box textarea').waitFor({ timeout: 15_000 });

    // what the dialog sends when the user adds, edits and deletes a memory, with the role of
    // the web server: an edit that started from an older text must be refused
    const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const made = await api(page, '/api/memory', json({ path: '/verify/live-check.md', content: 'made by the live check\n' }));
    expect(made.status === 201 && made.body?.id && made.body?.sha, `adding a memory answered ${made.status}`);
    const again = await api(page, '/api/memory', json({ path: '/verify/live-check.md', content: 'a second one\n' }));
    expect(again.status === 409, `adding a memory at a taken path answered ${again.status}`);
    const edited = await api(page, `/api/memory/${made.body.id}`, json({ content: 'changed by the live check\n', sha: made.body.sha }));
    expect(edited.status === 200 && edited.body?.sha && edited.body.sha !== made.body.sha, `editing the memory answered ${edited.status}`);
    const stale = await api(page, `/api/memory/${made.body.id}`, json({ content: 'from the older text\n', sha: made.body.sha }));
    expect(stale.status === 409, `an edit that started from the older text answered ${stale.status}`);
    const removed = await api(page, `/api/memory/${made.body.id}`, { method: 'DELETE' });
    expect(removed.status === 204, `deleting the memory answered ${removed.status}`);
    expect((await stored()).count === kept.count, 'the list is not what it was before the added memory');
    return `${writes.length} writing call(s) in ${saveSeconds} s, the alias named by a new session in ${recallSeconds} s, /memory lists ${kept.count} memory(ies); add 201, taken path 409, edit 200, stale edit 409, delete 204`;
  });

  // another user cannot see the first user's session or memory
  await check("another user gets 404 for the first user's session and memory", async () => {
    expect(firstSession, 'the first user has no session to ask for');
    const second = await createUser();
    const other = await signIn(second);
    const seen = [];
    for (const path of ['', '/events', '/files', '/stream']) {
      const answer = await api(other, `/api/sessions/${firstSession}${path}`);
      seen.push(answer.status);
    }
    const posted = await api(other, `/api/sessions/${firstSession}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hello' }) });
    seen.push(posted.status);
    expect(seen.every((status) => status === 404), `answers were ${seen.join(', ')}`);
    // the store is looked up by who asks, never by what the request names
    expect(firstMemory, 'the first user has no memory to ask for');
    const own = await api(other, '/api/memory');
    expect(own.status === 200 && own.body?.memories?.length === 0, `the other user's own list answered ${own.status} with ${own.body?.memories?.length} memory(ies)`);
    const read = await api(other, `/api/memory/${firstMemory}`);
    const changed = await api(other, `/api/memory/${firstMemory}`, { method: 'DELETE' });
    expect(read.status === 404 && changed.status === 404, `reading the memory answered ${read.status}, deleting it ${changed.status}`);
    expect((await api(page, `/api/memory/${firstMemory}`)).status === 200, 'the memory of the first user is gone');
    return 'the session, its events, files, stream and a message all answer 404; so do reading and deleting the memory, and the other user\'s own list is empty';
  });

  await check('the sessions of the first user are deleted through the app', async () => {
    const count = await deleteSessions(first);
    deleted += count;
    return `${count} session(s) deleted`;
  });

  await check('the memory of the first user is deleted through the app', async () => {
    const before = (await api(page, '/api/memory')).body?.memories?.length ?? -1;
    expect(before >= 1, `${before} memory(ies) before deleting`);
    await clearMemory(first);
    return `${before} memory(ies) deleted with the store`;
  });

  await check('after signing out /api/me answers 401', async () => {
    await send(page, '/logout');
    await page.locator('.signin a.choice').waitFor({ timeout: 30_000 });
    expect(new URL(page.url()).hostname === domain, 'the sign-out did not come back to the app');
    const me = await api(page, '/api/me');
    expect(me.status === 401, `/api/me answered ${me.status}`);
    return 'back on the sign-in screen';
  });
} catch (error) {
  fail(flat(error.message).slice(0, 300));
} finally {
  // Whatever happened: no session, no memory store and no user of this run stays behind.
  for (const user of users) {
    try {
      if (!user.clean || user.stored) {
        const me = user.page ? await api(user.page, '/api/me').catch(() => ({ status: 0 })) : { status: 0 };
        if (me.status !== 200) await signIn(user);
      }
      if (!user.clean) deleted += await deleteSessions(user);
    } catch (error) {
      fail(`sessions of ${user.name} could not be deleted: ${flat(error.message).slice(0, 200)}`);
    }
    try {
      // after the sessions it was attached to
      if (user.stored) await clearMemory(user);
    } catch (error) {
      fail(`the memory of ${user.name} could not be deleted: ${flat(error.message).slice(0, 200)}`);
    }
    try {
      await aws(['cognito-idp', 'admin-delete-user', '--user-pool-id', pool, '--username', user.name]);
    } catch (error) {
      fail(`user ${user.name} could not be deleted: ${flat(error.message).slice(0, 200)}`);
    }
  }
  await browser.close();
}

await check('no temporary user is left in the user pool', async () => {
  const listed = await aws(['cognito-idp', 'list-users', '--user-pool-id', pool, '--filter', 'username ^= "cma-desk-e2e-"']);
  const left = listed?.Users?.length ?? 0;
  expect(left === 0, `${left} temporary user(s) left`);
  return `${users.length} created and deleted, ${deleted} session(s) deleted in all`;
});

if (problems.length) {
  console.log('');
  console.log(`Browser errors seen (${problems.length}):`);
  for (const problem of [...new Set(problems)].slice(0, 10)) console.log(`- ${mask(flat(problem))}`);
}
console.log('');
console.log(fails === 0 ? 'Result: all checks passed.' : `Result: ${fails} check(s) failed.`);
process.exit(fails === 0 ? 0 : 1);
