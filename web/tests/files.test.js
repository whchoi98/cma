import test from 'node:test';
import assert from 'node:assert/strict';
import { createFiles, safeKey, uploadKey } from '../files.js';
import { fakeS3, s3Error } from './helpers/fake-s3.js';
import { withSession } from './helpers/session-server.js';

const read = async (body) => {
  const parts = [];
  for await (const part of body) parts.push(part);
  return Buffer.concat(parts);
};

test('safeKey rejects .., encoded .., backslash, NUL, leading slash and empty segments', () => {
  for (const p of ['../x', 'a/../../x', '%2e%2e/x', 'a%2f..%2fx', 'a\\b', 'a\0b', '/etc/passwd', 'a//b', '']) {
    assert.equal(safeKey('sesn_1', p), null, JSON.stringify(p));
  }
  assert.equal(safeKey('sesn_1', 'charts/a b.png'), 'outputs/sesn_1/charts/a b.png');
});

test('safeKey rejects the other unsafe shapes and decodes exactly once', () => {
  for (const p of ['a/./b', './a', 'a/', 'a%5Cb', 'a%00b', 'a\nb', 'a%0d%0ab', '%E0%A4%A', '100%.png', 'x'.repeat(501), `${'d/'.repeat(250)}x`, 5, null, undefined]) {
    assert.equal(safeKey('sesn_1', p), null, JSON.stringify(p));
  }
  for (const id of ['', '../sesn_2', 'a/b', 'sesn 1', null]) assert.equal(safeKey(id, 'a.png'), null, JSON.stringify(id));
  assert.equal(safeKey('sesn_1', 'x'.repeat(500)), `outputs/sesn_1/${'x'.repeat(500)}`);
  assert.equal(safeKey('sesn_1', '%EC%B0%A8%ED%8A%B8.png'), 'outputs/sesn_1/차트.png');
  assert.equal(safeKey('sesn_1', '차트 1.png'), 'outputs/sesn_1/차트 1.png');
  // a second layer of encoding stays as it is: it names a key with a percent sign
  assert.equal(safeKey('sesn_1', '%252e%252e/x'), 'outputs/sesn_1/%2e%2e/x');
  assert.equal(safeKey('sesn_1', 'a..b/..c/d...png'), 'outputs/sesn_1/a..b/..c/d...png');
});

test('list returns names relative to the session folder', async () => {
  const s3 = fakeS3({
    'outputs/sesn_1/': '',
    'outputs/sesn_1/chart.png': 'PNGDATA',
    'outputs/sesn_1/reports/': '',
    'outputs/sesn_1/reports/a.md': '# a',
    'outputs/sesn_1/reports/차트 2.csv': 'a,b',
    'outputs/sesn_10/other.png': 'x',
    'skills/seoul-chart/SKILL.md': 'x',
  }, { pageSize: 2 });
  const files = createFiles({ s3, bucket: 'bucket-x' });
  assert.deepEqual(await files.list('sesn_1'), [
    { name: 'chart.png', size: 7, modified: '2026-12-10T01:02:03.000Z' },
    { name: 'reports/a.md', size: 3, modified: '2026-12-10T01:02:03.000Z' },
    { name: 'reports/차트 2.csv', size: 3, modified: '2026-12-10T01:02:03.000Z' },
  ]);
  assert.ok(s3.calls.length >= 2, 'reads every page');
  for (const [name, input] of s3.calls) {
    assert.equal(name, 'ListObjectsV2Command');
    assert.equal(input.Prefix, 'outputs/sesn_1/');
  }
  assert.deepEqual(await files.list('sesn_2'), []);
  await assert.rejects(files.list('../sesn_1'));
});

test('html and svg are served as attachments; png inline', async () => {
  const s3 = fakeS3({
    'outputs/sesn_1/chart.png': 'PNGDATA',
    'outputs/sesn_1/photo.JPG': 'J',
    'outputs/sesn_1/a.jpeg': 'J',
    'outputs/sesn_1/a.gif': 'G',
    'outputs/sesn_1/a.webp': 'W',
    'outputs/sesn_1/report.html': '<script>alert(1)</script>',
    'outputs/sesn_1/logo.svg': '<svg onload="alert(1)"/>',
    'outputs/sesn_1/page.xhtml': '<html/>',
    'outputs/sesn_1/data.csv': 'a,b',
    'outputs/sesn_1/reports/보고서 1.md': '# 보고서',
    'outputs/sesn_1/noext': 'x',
    'outputs/sesn_1/evil.png.html': 'x',
  });
  const files = createFiles({ s3, bucket: 'bucket-x' });
  const png = await files.open('sesn_1', 'chart.png');
  assert.equal(png.contentType, 'image/png');
  assert.equal(png.disposition, 'inline; filename="chart.png"; filename*=UTF-8\'\'chart.png');
  assert.equal(png.size, 7);
  assert.equal((await read(png.body)).toString(), 'PNGDATA');
  for (const [name, type] of [['photo.JPG', 'image/jpeg'], ['a.jpeg', 'image/jpeg'], ['a.gif', 'image/gif'], ['a.webp', 'image/webp']]) {
    const file = await files.open('sesn_1', name);
    assert.equal(file.contentType, type, name);
    assert.ok(file.disposition.startsWith('inline;'), name);
  }
  for (const name of ['report.html', 'logo.svg', 'page.xhtml', 'noext', 'evil.png.html']) {
    const file = await files.open('sesn_1', name);
    assert.equal(file.contentType, 'application/octet-stream', name);
    assert.ok(file.disposition.startsWith('attachment;'), name);
  }
  const csv = await files.open('sesn_1', 'data.csv');
  assert.equal(csv.contentType, 'text/csv; charset=utf-8');
  assert.ok(csv.disposition.startsWith('attachment;'));
  const md = await files.open('sesn_1', 'reports/%EB%B3%B4%EA%B3%A0%EC%84%9C%201.md');
  assert.equal(md.contentType, 'text/markdown; charset=utf-8');
  assert.equal(md.disposition, 'attachment; filename="___ 1.md"; filename*=UTF-8\'\'%EB%B3%B4%EA%B3%A0%EC%84%9C%201.md');
});

test('open answers null for a missing file and for an unsafe path, without calling S3 for the latter', async () => {
  const s3 = fakeS3({ 'outputs/sesn_1/chart.png': 'x', 'outputs/sesn_2/secret.png': 'x' });
  const files = createFiles({ s3, bucket: 'bucket-x' });
  assert.equal(await files.open('sesn_1', 'missing.png'), null);
  s3.calls.length = 0;
  assert.equal(await files.open('sesn_1', '../sesn_2/secret.png'), null);
  assert.equal(await files.open('sesn_1', '..%2fsesn_2%2fsecret.png'), null);
  assert.deepEqual(s3.calls, []);
  s3.fail = s3Error('AccessDenied', 403);
  await assert.rejects(files.open('sesn_1', 'chart.png'), { name: 'AccessDenied' });
});

// ---------------------------------------------------------------- routes

const objects = () => ({
  'outputs/sesn_1/chart.png': 'PNGDATA',
  'outputs/sesn_1/report.html': '<script>alert(1)</script>',
  'outputs/sesn_1/reports/차트 1.csv': 'a,b',
  'outputs/sesn_2/secret.png': 'SECRET',
});

async function withFiles(t) {
  const s3 = fakeS3(objects());
  const s = await withSession(t, { files: createFiles({ s3, bucket: 'bucket-x' }) });
  assert.equal(s.id, 'sesn_1');
  const get = (user, path) => fetch(`${s.base}${path}`, { headers: { cookie: `u=${user}` } });
  return { ...s, s3, get };
}

test('files route lists the files of the session', async (t) => {
  const s = await withFiles(t);
  const res = await s.call('alice', 'GET', `/api/sessions/${s.id}/files`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.files.map((file) => file.name), ['chart.png', 'report.html', 'reports/차트 1.csv']);
  assert.deepEqual(Object.keys(res.body.files[0]), ['name', 'size', 'modified']);
});

test('download sends a png inline and an html file as an attachment', async (t) => {
  const s = await withFiles(t);
  const png = await s.get('alice', `/api/sessions/${s.id}/files/chart.png`);
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal(png.headers.get('content-length'), '7');
  assert.ok(png.headers.get('content-disposition').startsWith('inline;'));
  assert.equal(png.headers.get('cache-control'), 'no-store');
  assert.equal(png.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await png.text(), 'PNGDATA');

  const html = await s.get('alice', `/api/sessions/${s.id}/files/report.html`);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get('content-type'), 'application/octet-stream');
  assert.ok(html.headers.get('content-disposition').startsWith('attachment;'));

  const csv = await s.get('alice', `/api/sessions/${s.id}/files/reports/${encodeURIComponent('차트 1.csv')}`);
  assert.equal(csv.status, 200);
  assert.equal(await csv.text(), 'a,b');
});

test('download with an unsafe path answers 400 and never calls S3', async (t) => {
  const s = await withFiles(t);
  for (const path of ['a%2f..%2f..%2fsesn_2%2fsecret.png', '..%2fsesn_2%2fsecret.png', 'a%5Cb', 'a%00b', 'a//b', '%2Fetc%2Fpasswd', `${'x'.repeat(501)}`, '%E0%A4%A']) {
    const res = await s.get('alice', `/api/sessions/${s.id}/files/${path}`);
    assert.equal(res.status, 400, path);
    assert.deepEqual(await res.json(), { error: 'invalid_request' });
  }
  assert.deepEqual(s.s3.calls, []);
});

test('a path with plain .. segments never reaches another session', async (t) => {
  const s = await withFiles(t);
  for (const path of ['../sesn_2/secret.png', '%2e%2e/sesn_2/secret.png', '../../sesn_2/files/secret.png']) {
    const res = await s.get('alice', `/api/sessions/${s.id}/files/${path}`);
    assert.ok([400, 404].includes(res.status), `${path} -> ${res.status}`);
    assert.equal((await res.text()).includes('SECRET'), false);
  }
  assert.equal(s.s3.calls.some(([, input]) => String(input.Key ?? input.Prefix).includes('sesn_2')), false);
});

test('download of a missing file answers 404', async (t) => {
  const s = await withFiles(t);
  const res = await s.get('alice', `/api/sessions/${s.id}/files/missing.png`);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'not_found' });
});

test("files of another user's session answer 404", async (t) => {
  const s = await withFiles(t);
  for (const path of [`/api/sessions/${s.id}/files`, `/api/sessions/${s.id}/files/chart.png`, `/api/sessions/${s.id}/files/a%2f..%2fx`, '/api/sessions/sesn_2/files/secret.png']) {
    const res = await s.get('bob', path);
    assert.equal(res.status, 404, path);
    assert.deepEqual(await res.json(), { error: 'not_found' });
  }
  assert.deepEqual(s.s3.calls, []);
});

test('an S3 failure answers 502 and is logged', async (t) => {
  const s = await withFiles(t);
  s.s3.fail = s3Error('AccessDenied', 403);
  for (const path of [`/api/sessions/${s.id}/files`, `/api/sessions/${s.id}/files/chart.png`]) {
    const res = await s.get('alice', path);
    assert.equal(res.status, 502, path);
    assert.deepEqual(await res.json(), { error: 'upstream_error' });
  }
  assert.equal(s.logs.filter(([event]) => event === 's3_error').length, 2);
});

test('file routes are absent when the server has no file store', async (t) => {
  const s = await withSession(t);
  assert.equal((await s.call('alice', 'GET', `/api/sessions/${s.id}/files`)).status, 404);
});

test('uploadKey takes one plain file name and puts it under uploads/', () => {
  assert.equal(uploadKey('sesn_1', '인구 2026.csv'), 'outputs/sesn_1/uploads/인구 2026.csv');
  assert.equal(uploadKey('sesn_1', 'a..b.tar.gz'), 'outputs/sesn_1/uploads/a..b.tar.gz');
  // the name is taken as it is: nothing is decoded here
  assert.equal(uploadKey('sesn_1', '%2e%2e'), 'outputs/sesn_1/uploads/%2e%2e');
  assert.equal(uploadKey('sesn_1', 'x'.repeat(200)), `outputs/sesn_1/uploads/${'x'.repeat(200)}`);
  // a name typed on macOS arrives decomposed: the agent would not find it by the composed name
  assert.equal(uploadKey('sesn_1', '인구.csv'.normalize('NFD')), 'outputs/sesn_1/uploads/인구.csv');
  for (const name of ['', '.', '..', '.env', '.hidden.csv', 'a/b.csv', '../x', 'a\\b.csv', 'a\0b', 'a\nb.csv', ' ', ' a.csv', 'a.csv ', 'x'.repeat(201), 5, null, undefined]) {
    assert.equal(uploadKey('sesn_1', name), null, JSON.stringify(name));
  }
  for (const id of ['', '../sesn_2', 'a/b', null]) assert.equal(uploadKey(id, 'a.csv'), null, JSON.stringify(id));
});

test('put writes the bytes as a download-only object and answers the name the agent reads', async () => {
  const s3 = fakeS3();
  const files = createFiles({ s3, bucket: 'bucket-x' });
  const saved = await files.put('sesn_1', '표 1.csv', Buffer.from('a,b\n1,2\n'));
  assert.deepEqual(saved, { name: 'uploads/표 1.csv', path: '/mnt/outputs/uploads/표 1.csv', size: 8 });
  const [, input] = s3.calls.find((call) => call[0] === 'PutObjectCommand');
  assert.equal(input.Key, 'outputs/sesn_1/uploads/표 1.csv');
  assert.equal(input.ContentType, 'application/octet-stream');
  assert.equal(input.Body.toString(), 'a,b\n1,2\n');
  assert.equal((await files.put('sesn_1', '표 2.csv'.normalize('NFD'), Buffer.from('x'))).path, '/mnt/outputs/uploads/표 2.csv');
  assert.equal(await files.put('sesn_1', '../x', Buffer.from('x')), null);
  assert.equal(s3.calls.filter((call) => call[0] === 'PutObjectCommand').length, 2);
  assert.deepEqual((await files.list('sesn_1')).map((file) => file.name), ['uploads/표 1.csv', 'uploads/표 2.csv']);
});
