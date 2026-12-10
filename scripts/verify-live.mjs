#!/usr/bin/env node
// Checks the deployed CMA Desk the way a person uses it: through CloudFront, with a login.
//
//   CMA_UI_PLAYWRIGHT=<folder of the playwright or playwright-core package> node scripts/verify-live.mjs
//
// It creates two temporary users (cma-desk-e2e-<6 hex>) whose random passwords exist only in
// this process, signs in on the Cognito page, runs the checks, and then deletes the sessions
// of those users and the users themselves, also when a check fails. The CloudFront address,
// the Cognito domain and other identifiers are masked in everything it prints.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
    .replace(/sesn_[A-Za-z0-9]+/g, '<session>');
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
  const user = { name, password, context: null, page: null, sessions: 0, clean: true };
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
  user.context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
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
    await send(page, '/model haiku');
    await page.waitForFunction(() => location.hash.startsWith('#/s/'), null, { timeout: 60_000 });
    firstSession = sessionOf(page);
    const record = (await api(page, `/api/sessions/${firstSession}`)).body;
    expect(record?.model === 'haiku' && record?.mode === 'ask', `the session is ${record?.model} / ${record?.mode}`);
    const started = Date.now();
    await send(page, '현재 디렉터리의 파일을 `ls`로 보여 주세요');
    expect((await turn(page, 180_000)) === 'ask', 'the turn ended without asking for permission');
    const dialog = flat(await lastText(page, '.ask'));
    expect(/bash/i.test(dialog), `the dialog is not about bash: ${dialog.slice(0, 80)}`);
    await page.keyboard.press('1');
    await page.locator('.ask').waitFor({ state: 'detached', timeout: 15_000 });
    const more = await allowAll(page, 180_000);
    const tools = await page.locator('.row.tool').count();
    const output = flat(await lastText(page, '.row.tool pre.out'));
    const answer = flat(await lastText(page, '.row.agent'));
    expect(tools >= 1 && output, 'no tool row with output');
    expect(answer.length > 0, 'no answer row');
    return `${1 + more} question(s), ${tools} tool row(s), turn ${((Date.now() - started) / 1000).toFixed(1)} s`;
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

  // another user cannot see the first user's session
  await check("another user gets 404 for the first user's session", async () => {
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
    return 'the session, its events, files, stream and a message all answer 404';
  });

  await check('the sessions of the first user are deleted through the app', async () => {
    const count = await deleteSessions(first);
    deleted += count;
    return `${count} session(s) deleted`;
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
  // Whatever happened: no session and no user of this run stays behind.
  for (const user of users) {
    try {
      if (!user.clean) {
        const me = user.page ? await api(user.page, '/api/me').catch(() => ({ status: 0 })) : { status: 0 };
        if (me.status !== 200) await signIn(user);
        deleted += await deleteSessions(user);
      }
    } catch (error) {
      fail(`sessions of ${user.name} could not be deleted: ${flat(error.message).slice(0, 200)}`);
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
