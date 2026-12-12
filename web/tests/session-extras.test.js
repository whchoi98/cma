// Session routes behind the prompt's newer features: images and reminders in a message,
// answers to custom tool calls, plan mode, the session's title and uploaded files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CmaError } from '../cma.js';
import { createFiles } from '../files.js';
import { toolsForMode } from '../modes.js';
import { BASH_REMINDER, PLAN_OFF_REMINDER, PLAN_REMINDER, isPlanGoAhead, planGoAhead } from '../tools.js';
import { fakeS3 } from './helpers/fake-s3.js';
import { fakeCma, start, withSession } from './helpers/session-server.js';

const MODES = { allowedModes: ['ask', 'auto', 'plan', 'bypass'] };
const sends = (s) => s.cma.calls.filter((call) => call[0] === 'send').map((call) => call[2]);
const texts = (event) => event.content.filter((block) => block.type === 'text').map((block) => block.text);
const PNG = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };

test('a message in plan mode carries the plan reminder after the text', async (t) => {
  const s = await start(t, { config: MODES });
  const { body } = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'plan' });
  assert.equal((await s.call('alice', 'POST', `/api/sessions/${body.id}/messages`, { text: '주말 나들이 계획' })).status, 202);
  assert.deepEqual(texts(sends(s)[0]), ['주말 나들이 계획', PLAN_REMINDER]);
  assert.equal((await s.store.getSession('alice', body.id)).planTold, true);
});

// A session made in plan mode that has had one message, so the agent knows plan mode is on.
async function planned(t, config = MODES, cma = fakeCma()) {
  const s = await start(t, { config, cma });
  const { body } = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'plan' });
  s.path = `/api/sessions/${body.id}`;
  s.id = body.id;
  await s.call('alice', 'POST', `${s.path}/messages`, { text: '계획부터' });
  s.cma.calls.length = 0;
  return s;
}

test('the first message after plan mode was turned off says so, once', async (t) => {
  const s = await planned(t);
  assert.equal((await s.call('alice', 'POST', `${s.path}/mode`, { mode: 'ask' })).status, 200);
  await s.call('alice', 'POST', `${s.path}/messages`, { text: '이제 실행' });
  await s.call('alice', 'POST', `${s.path}/messages`, { text: '다음' });
  assert.deepEqual(sends(s).map(texts), [['이제 실행', PLAN_OFF_REMINDER], ['다음']]);
  assert.equal((await s.store.getSession('alice', s.id)).planTold, false);
});

test('going back into plan mode before the next message leaves nothing to announce', async (t) => {
  const s = await planned(t);
  await s.call('alice', 'POST', `${s.path}/mode`, { mode: 'auto' });
  await s.call('alice', 'POST', `${s.path}/mode`, { mode: 'plan' });
  await s.call('alice', 'POST', `${s.path}/messages`, { text: '계획' });
  assert.deepEqual(texts(sends(s)[0]), ['계획', PLAN_REMINDER]);
});

test('plan mode that was left before any message is not announced', async (t) => {
  // Shift+Tab passes through plan mode on its way to the next one
  const s = await withSession(t, { config: MODES });
  const path = `/api/sessions/${s.id}`;
  await s.call('alice', 'POST', `${path}/mode`, { mode: 'plan' });
  await s.call('alice', 'POST', `${path}/mode`, { mode: 'bypass' });
  await s.call('alice', 'POST', `${path}/messages`, { text: '시작' });
  assert.deepEqual(texts(sends(s)[0]), ['시작']);
});

test('a line that starts with ! is sent with the bash-mode reminder', async (t) => {
  const s = await withSession(t);
  await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: '! ls -la /mnt/outputs' });
  assert.deepEqual(texts(sends(s)[0]), ['! ls -la /mnt/outputs', BASH_REMINDER]);
});

test('images go before the text as base64 blocks', async (t) => {
  const s = await withSession(t);
  const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: '이 그림은?', images: [PNG, { mediaType: 'image/jpeg', data: '/9j/4AAQ' }] });
  assert.equal(res.status, 202);
  assert.deepEqual(sends(s)[0].content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4AAQ' } },
    { type: 'text', text: '이 그림은?' },
  ]);
});

test('a message with images may be larger than other request bodies', async (t) => {
  const s = await withSession(t);
  const big = { mediaType: 'image/png', data: 'A'.repeat(600_000) };
  assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: 'x', images: [big] })).status, 202);
  // the same size is refused where no image can be sent
  assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/title`, { title: 'A'.repeat(600_000) })).status, 400);
});

test('images of the wrong kind, too many or too large are refused before cma is called', async (t) => {
  const s = await withSession(t);
  const bad = [
    [{ mediaType: 'image/svg+xml', data: 'PHN2Zz4=' }],
    [{ mediaType: 'image/png', data: 'not base64!' }],
    [{ mediaType: 'image/png', data: '' }],
    [{ mediaType: 'image/png' }],
    ['iVBORw0KGgo='],
    [PNG, PNG, PNG, PNG, PNG],
    [{ mediaType: 'image/png', data: 'A'.repeat(1_500_004) }],
    'iVBORw0KGgo=',
  ];
  for (const images of bad) {
    const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/messages`, { text: 'x', images });
    assert.equal(res.status, 400, JSON.stringify(images).slice(0, 60));
  }
  assert.deepEqual(s.cma.calls, []);
});

test('a todo list call gets its result without an answer', async (t) => {
  const s = await withSession(t);
  const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/custom`, { toolUseId: 'sevt_5', name: 'TodoWrite' });
  assert.equal(res.status, 202);
  const [event] = sends(s);
  assert.equal(event.type, 'user.custom_tool_result');
  assert.equal(event.custom_tool_use_id, 'sevt_5');
  assert.match(event.content[0].text, /^Todos have been modified/);
  assert.equal('is_error' in event, false);
});

test('the answers to a question are sent as the result text', async (t) => {
  const s = await withSession(t);
  await s.call('alice', 'POST', `/api/sessions/${s.id}/custom`, { toolUseId: 'sevt_7', name: 'AskUserQuestion', answer: { answers: [{ question: '어느 구를 볼까요?', answer: '성동구' }] } });
  assert.equal(sends(s)[0].content[0].text, 'User has answered your questions: "어느 구를 볼까요?"="성동구". You can now continue with the user\'s answers in mind.');
  await s.call('alice', 'POST', `/api/sessions/${s.id}/custom`, { toolUseId: 'sevt_9', name: 'AskUserQuestion', answer: { cancelled: true } });
  assert.equal(sends(s)[1].is_error, true);
});

test('approving a plan switches the tools to the chosen mode before the result goes out', async (t) => {
  const s = await planned(t);
  await s.store.updateSession('alice', s.id, { allowTools: ['mcp:web'] });
  const res = await s.call('alice', 'POST', `${s.path}/custom`, { toolUseId: 'sevt_6', name: 'ExitPlanMode', answer: { approve: true, mode: 'auto' } });
  assert.equal(res.status, 202);
  assert.deepEqual(res.body, { mode: 'auto' });
  assert.deepEqual(s.cma.calls.map((call) => call[0]), ['updateTools', 'send', 'send']);
  assert.deepEqual(s.cma.calls[0], ['updateTools', s.id, toolsForMode('auto', ['mcp:web'])]);
  assert.equal(sends(s)[0].type, 'user.custom_tool_result');
  assert.match(sends(s)[0].content[0].text, /approved your plan/);
  // the auto policy takes the user's word from a message only: the go-ahead follows the result
  assert.deepEqual(sends(s)[1], planGoAhead());
  const record = await s.store.getSession('alice', s.id);
  assert.equal(record.mode, 'auto');
  // the go-ahead said that plan mode is off: the next message does not repeat it
  await s.call('alice', 'POST', `${s.path}/messages`, { text: '좋아요' });
  assert.deepEqual(texts(sends(s)[2]), ['좋아요']);
});

test('when the go-ahead cannot be sent, the next message of the user says that plan mode is off', async (t) => {
  const refuse = (id, event) => {
    if (isPlanGoAhead(event.content)) throw new CmaError('upstream', 502, 'no');
  };
  const s = await planned(t, MODES, fakeCma({ send: refuse }));
  const res = await s.call('alice', 'POST', `${s.path}/custom`, { toolUseId: 'sevt_6', name: 'ExitPlanMode', answer: { approve: true, mode: 'auto' } });
  assert.equal(res.status, 502);
  // the tools and the mode did change, and the result is out
  assert.equal((await s.store.getSession('alice', s.id)).mode, 'auto');
  assert.equal(sends(s)[0].type, 'user.custom_tool_result');
  await s.call('alice', 'POST', `${s.path}/messages`, { text: '진행해 주세요' });
  assert.deepEqual(texts(sends(s).at(-1)), ['진행해 주세요', PLAN_OFF_REMINDER]);
});

test('a plan cannot be approved into plan mode, a mode that is not offered, or no mode', async (t) => {
  const s = await start(t, { config: { allowedModes: ['ask', 'plan'] } });
  const { body } = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'plan' });
  s.cma.calls.length = 0;
  for (const mode of ['plan', 'bypass', undefined, 5]) {
    const res = await s.call('alice', 'POST', `/api/sessions/${body.id}/custom`, { toolUseId: 'sevt_6', name: 'ExitPlanMode', answer: { approve: true, mode } });
    assert.equal(res.status, 400, String(mode));
  }
  assert.deepEqual(s.cma.calls, []);
  assert.equal((await s.store.getSession('alice', body.id)).mode, 'plan');
});

test('a plan that is not approved keeps plan mode and sends the feedback', async (t) => {
  const s = await start(t, { config: MODES });
  const { body } = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'plan' });
  s.cma.calls.length = 0;
  const res = await s.call('alice', 'POST', `/api/sessions/${body.id}/custom`, { toolUseId: 'sevt_6', name: 'ExitPlanMode', answer: { approve: false, feedback: '차트는 빼 주세요' } });
  assert.equal(res.status, 202);
  assert.deepEqual(res.body, { mode: 'plan' });
  assert.deepEqual(s.cma.calls.map((call) => call[0]), ['send']);
  assert.equal(sends(s)[0].is_error, true);
  assert.ok(sends(s)[0].content[0].text.endsWith('차트는 빼 주세요'));
});

test('an approval while the session runs answers 409 and sends nothing', async (t) => {
  const refuse = () => { throw new CmaError('invalid', 400, 'Cannot update agent while session is running.'); };
  const s = await start(t, { config: MODES, cma: fakeCma({ updateTools: refuse }) });
  const { body } = await s.call('alice', 'POST', '/api/sessions', { model: 'sonnet', mode: 'plan' });
  const res = await s.call('alice', 'POST', `/api/sessions/${body.id}/custom`, { toolUseId: 'sevt_6', name: 'ExitPlanMode', answer: { approve: true, mode: 'ask' } });
  assert.equal(res.status, 409);
  assert.deepEqual(sends(s), []);
  assert.equal((await s.store.getSession('alice', body.id)).mode, 'plan');
});

test('a custom answer of the wrong shape is refused before cma is called', async (t) => {
  const s = await withSession(t);
  const bad = [
    { name: 'TodoWrite' },
    { toolUseId: '', name: 'TodoWrite' },
    { toolUseId: 'x'.repeat(201), name: 'TodoWrite' },
    { toolUseId: 'sevt_1', name: 'get_weather' },
    { toolUseId: 'sevt_1', name: 'AskUserQuestion', answer: { answers: [] } },
    { toolUseId: 'sevt_1', name: 'AskUserQuestion', answer: 'yes' },
    { toolUseId: 'sevt_1', name: 'ExitPlanMode', answer: {} },
  ];
  for (const body of bad) assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/custom`, body)).status, 400, JSON.stringify(body));
  assert.deepEqual(s.cma.calls, []);
});

test('the new routes of another user\'s session answer 404', async (t) => {
  const s = await withSession(t, { files: createFiles({ s3: fakeS3(), bucket: 'bucket-x' }) });
  assert.equal((await s.call('bob', 'POST', `/api/sessions/${s.id}/custom`, { toolUseId: 'sevt_1', name: 'TodoWrite' })).status, 404);
  assert.equal((await s.call('bob', 'POST', `/api/sessions/${s.id}/title`, { title: 'mine' })).status, 404);
  const put = await fetch(`${s.base}/api/sessions/${s.id}/uploads/a.csv`, { method: 'PUT', headers: { cookie: 'u=bob', 'x-cma-desk': '1' }, body: 'a,b\n' });
  assert.equal(put.status, 404);
  assert.deepEqual(s.cma.calls, []);
});

test('a session is renamed in the owner record', async (t) => {
  const s = await withSession(t);
  const res = await s.call('alice', 'POST', `/api/sessions/${s.id}/title`, { title: `  성수동   주말 계획\n${'가'.repeat(300)}` });
  assert.equal(res.status, 200);
  assert.equal(res.body.title, `성수동 주말 계획 ${'가'.repeat(190)}`);
  assert.equal((await s.store.getSession('alice', s.id)).title, res.body.title);
  for (const title of ['', '   ', 5, undefined]) assert.equal((await s.call('alice', 'POST', `/api/sessions/${s.id}/title`, { title })).status, 400);
  assert.deepEqual(s.cma.calls, []);
});

async function upload(s, user, name, body, headers = {}) {
  const res = await fetch(`${s.base}/api/sessions/${s.id}/uploads/${name}`, { method: 'PUT', headers: { cookie: `u=${user}`, 'x-cma-desk': '1', ...headers }, body });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('an uploaded file lands in the uploads folder of the session', async (t) => {
  const s3 = fakeS3();
  const s = await withSession(t, { files: createFiles({ s3, bucket: 'bucket-x' }) });
  const res = await upload(s, 'alice', encodeURIComponent('인구 2026.csv'), '구,인구\n성동구,280000\n', { 'content-type': 'text/csv' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { name: 'uploads/인구 2026.csv', path: '/mnt/outputs/uploads/인구 2026.csv', size: 28 });
  assert.equal(s3.objects[`outputs/${s.id}/uploads/인구 2026.csv`].toString(), '구,인구\n성동구,280000\n');
  const put = s3.calls.find((call) => call[0] === 'PutObjectCommand')[1];
  assert.equal(put.ContentType, 'application/octet-stream'); // never the type the browser named
  const listed = await s.call('alice', 'GET', `/api/sessions/${s.id}/files`);
  assert.deepEqual(listed.body.files.map((file) => file.name), ['uploads/인구 2026.csv']);
});

test('an upload needs the app header, a safe one-part name and a body within the limit', async (t) => {
  const s3 = fakeS3();
  const s = await withSession(t, { files: createFiles({ s3, bucket: 'bucket-x' }), config: { uploadLimitBytes: 64 } });
  const noHeader = await fetch(`${s.base}/api/sessions/${s.id}/uploads/a.csv`, { method: 'PUT', headers: { cookie: 'u=alice' }, body: 'x' });
  assert.equal(noHeader.status, 403);
  // fetch resolves `..` (and %2E%2E) before it sends: those names are covered by the uploadKey test
  for (const name of ['a%2Fb.csv', 'a%5Cb.csv', '.env', 'a%00.csv', '%20a.csv', `${'a'.repeat(201)}.csv`]) {
    assert.equal((await upload(s, 'alice', name, 'x')).status, 400, name);
  }
  assert.equal((await upload(s, 'alice', 'a/b.csv', 'x')).status, 404); // two path parts match no route
  assert.equal((await upload(s, 'alice', 'empty.csv', '')).status, 400);
  const large = await upload(s, 'alice', 'big.csv', 'x'.repeat(65));
  assert.equal(large.status, 413);
  assert.deepEqual(large.body, { error: 'too_large' });
  assert.deepEqual(Object.keys(s3.objects), []);
});

test('an upload that S3 refuses is an upstream error', async (t) => {
  const s3 = fakeS3();
  const s = await withSession(t, { files: createFiles({ s3, bucket: 'bucket-x' }) });
  s3.fail = Object.assign(new Error('AccessDenied'), { name: 'AccessDenied' });
  assert.equal((await upload(s, 'alice', 'a.csv', 'x')).status, 502);
});
