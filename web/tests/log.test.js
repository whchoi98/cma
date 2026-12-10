import test from 'node:test';
import assert from 'node:assert/strict';
import { createLog } from '../log.js';

function capture() {
  const lines = [];
  return { stream: { write: (chunk) => { lines.push(chunk); return true; } }, lines };
}

test('log writes one JSON line and redacts sensitive keys at any depth', () => {
  const { stream, lines } = capture();
  const log = createLog(stream);
  log.info('request', {
    path: '/api/sessions',
    headers: { Authorization: 'Bearer abc', cookie: 'sid=1', 'Set-Cookie': ['a=b'], accept: 'text/html' },
    body: { text: '비밀 질문', events: [{ content: [{ text: 'x' }], input: { command: 'ls' }, name: 'bash' }] },
    password: 'p',
    id_token: 't',
    refreshToken: 'r',
    usage: { input_tokens: 3 },
  });
  assert.equal(lines.length, 1);
  assert.ok(lines[0].endsWith('\n'));
  assert.equal(lines[0].trimEnd().includes('\n'), false);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.level, 'info');
  assert.equal(entry.event, 'request');
  assert.ok(!Number.isNaN(Date.parse(entry.time)));
  assert.equal(entry.path, '/api/sessions');
  assert.deepEqual(entry.headers, { Authorization: '[redacted]', cookie: '[redacted]', 'Set-Cookie': '[redacted]', accept: 'text/html' });
  assert.deepEqual(entry.body, { text: '[redacted]', events: [{ content: '[redacted]', input: '[redacted]', name: 'bash' }] });
  assert.equal(entry.password, '[redacted]');
  assert.equal(entry.id_token, '[redacted]');
  assert.equal(entry.refreshToken, '[redacted]');
  assert.deepEqual(entry.usage, { input_tokens: 3 });
  for (const secret of ['Bearer abc', 'sid=1', '비밀 질문']) assert.equal(lines[0].includes(secret), false);
});

test('warn and error set the level, and an Error becomes its name, message, code and status', () => {
  const { stream, lines } = capture();
  const log = createLog(stream);
  log.warn('slow', { ms: 1200 });
  log.error('failed', { error: Object.assign(new Error('boom'), { code: 'upstream', status: 502 }) });
  assert.equal(JSON.parse(lines[0]).level, 'warn');
  const entry = JSON.parse(lines[1]);
  assert.equal(entry.level, 'error');
  assert.deepEqual(entry.error, { name: 'Error', message: 'boom', code: 'upstream', status: 502 });
});

test('fields cannot overwrite time, level or event, and odd values do not throw', () => {
  const { stream, lines } = capture();
  const log = createLog(stream);
  const loop = { name: 'loop' };
  loop.self = loop;
  log.info('odd', { level: 'fake', event: 'fake', time: 'fake', loop, big: 10n, nothing: undefined, fn: () => 1 });
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.level, 'info');
  assert.equal(entry.event, 'odd');
  assert.notEqual(entry.time, 'fake');
  assert.equal(entry.big, '10');
  assert.equal(entry.loop.name, 'loop');
  log.info('no fields');
  assert.equal(JSON.parse(lines[1]).event, 'no fields');
});
