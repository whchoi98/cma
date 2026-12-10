import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createSkills, parseFrontMatter } from '../skills.js';
import { fakeS3, s3Error } from './helpers/fake-s3.js';
import { start } from './helpers/session-server.js';

const skillFile = (name, description, body = '# 본문\n') => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`;

test('parseFrontMatter reads name and description and ignores the body', () => {
  const text = '---\nname: seoul-chart\ndescription: 숫자를 차트로 만든다. 조건: 표가 있을 때\nlicense: MIT\nallowed-tools:\n  - bash\n---\n\n# 제목\n\nname: other\ndescription: 본문의 줄\n---\nname: third\n';
  assert.deepEqual(parseFrontMatter(text), { name: 'seoul-chart', description: '숫자를 차트로 만든다. 조건: 표가 있을 때' });
  assert.deepEqual(parseFrontMatter('﻿---\r\nname: "a-b"\r\ndescription: \'it\'\'s quoted\'\r\n---\r\nbody'), { name: 'a-b', description: "it's quoted" });
  assert.deepEqual(parseFrontMatter('---\nname: x   \ndescription: "say \\"hi\\""\n---\n'), { name: 'x', description: 'say "hi"' });
  assert.deepEqual(parseFrontMatter('---\ndescription: d\nname: x\n---'), { name: 'x', description: 'd' });
  assert.deepEqual(parseFrontMatter('---\nname: x\n---\n'), { name: 'x', description: '' });
});

test('parseFrontMatter joins a block scalar into one line', () => {
  assert.deepEqual(parseFrontMatter('---\nname: x\ndescription: >-\n  첫 줄\n  둘째 줄\n\n  셋째 줄\nlicense: MIT\n---\nbody'), { name: 'x', description: '첫 줄 둘째 줄 셋째 줄' });
  assert.deepEqual(parseFrontMatter('---\ndescription: |\n  a\n  b\nname: x\n---\n'), { name: 'x', description: 'a b' });
});

test('parseFrontMatter returns null without front matter', () => {
  for (const text of ['# 제목\n\nname: x\n', '', 'name: x\n---\n', '---\nname: x\ndescription: never closed\n', '---\ndescription: no name\n---\n', '---\nname:\n---\n', ' ---\nname: x\n---\n', null, undefined, 5]) {
    assert.equal(parseFrontMatter(text), null, JSON.stringify(text));
  }
});

test('the skills of this repository parse, each under its folder name', () => {
  const root = new URL('../../skills/', import.meta.url);
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== 'tests').map((entry) => entry.name);
  assert.ok(folders.length >= 3);
  for (const folder of folders) {
    const parsed = parseFrontMatter(readFileSync(new URL(`${folder}/SKILL.md`, root), 'utf8'));
    assert.equal(parsed?.name, folder);
    assert.ok(parsed.description.length > 20, folder);
  }
});

const bucketObjects = () => ({
  'skills/README.md': 'not a skill',
  'skills/seoul-chart/SKILL.md': skillFile('seoul-chart', '차트를 만든다.', `${'x'.repeat(20000)}\n`),
  'skills/seoul-chart/scripts/chart.py': 'print(1)',
  'skills/seoul-briefing/SKILL.md': skillFile('seoul-briefing', '브리핑을 쓴다.'),
  'skills/broken/SKILL.md': '# no front matter',
  'skills/empty/readme.txt': 'no skill file',
  'outputs/sesn_1/SKILL.md': skillFile('not-a-skill', 'x'),
});

test('list reads name and description from each skill folder', async () => {
  const s3 = fakeS3(bucketObjects());
  const skills = createSkills({ s3, bucket: 'bucket-x' });
  assert.deepEqual(await skills.list(), [
    { name: 'seoul-briefing', description: '브리핑을 쓴다.' },
    { name: 'seoul-chart', description: '차트를 만든다.' },
  ]);
  const lists = s3.calls.filter(([name]) => name === 'ListObjectsV2Command');
  assert.equal(lists.length, 1);
  assert.equal(lists[0][1].Prefix, 'skills/');
  assert.equal(lists[0][1].Delimiter, '/');
  const gets = s3.calls.filter(([name]) => name === 'GetObjectCommand');
  assert.deepEqual(gets.map(([, input]) => input.Key).sort(), ['skills/broken/SKILL.md', 'skills/empty/SKILL.md', 'skills/seoul-briefing/SKILL.md', 'skills/seoul-chart/SKILL.md']);
  for (const [, input] of gets) assert.equal(input.Range, 'bytes=0-8191');
});

test('skills list is cached for 60 seconds', async () => {
  const s3 = fakeS3(bucketObjects());
  let clock = 1_000_000;
  const skills = createSkills({ s3, bucket: 'bucket-x', now: () => clock });
  const [first, same] = await Promise.all([skills.list(), skills.list()]);
  assert.deepEqual(first, same);
  const loaded = s3.calls.length;
  assert.equal(s3.calls.filter(([name]) => name === 'ListObjectsV2Command').length, 1, 'two callers share one load');
  clock += 59_999;
  await skills.list();
  assert.equal(s3.calls.length, loaded);
  s3.objects['skills/new-one/SKILL.md'] = skillFile('new-one', '새 Skill.');
  clock += 1;
  assert.deepEqual((await skills.list()).map((skill) => skill.name), ['new-one', 'seoul-briefing', 'seoul-chart']);
  assert.ok(s3.calls.length > loaded);

  const short = createSkills({ s3: fakeS3(bucketObjects()), bucket: 'bucket-x', ttlMs: 10, now: () => clock });
  await short.list();
  clock += 10;
  await short.list();
});

test('a failed refresh serves the last list; a failed first load throws', async () => {
  const s3 = fakeS3(bucketObjects());
  let clock = 0;
  const skills = createSkills({ s3, bucket: 'bucket-x', now: () => clock });
  const first = await skills.list();
  s3.fail = s3Error('SlowDown', 503);
  clock += 60_000;
  assert.deepEqual(await skills.list(), first);
  s3.fail = null;
  s3.objects['skills/new-one/SKILL.md'] = skillFile('new-one', '새 Skill.');
  clock += 60_000;
  assert.equal((await skills.list()).length, 3);

  const down = fakeS3(bucketObjects());
  down.fail = s3Error('AccessDenied', 403);
  const cold = createSkills({ s3: down, bucket: 'bucket-x' });
  await assert.rejects(cold.list(), { name: 'AccessDenied' });
  down.fail = null;
  assert.equal((await cold.list()).length, 2, 'a failure is not cached');
});

test('skills route answers the list to a signed-in user', async (t) => {
  const s = await start(t, { skills: createSkills({ s3: fakeS3(bucketObjects()), bucket: 'bucket-x' }) });
  const res = await s.call('alice', 'GET', '/api/skills');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { skills: [{ name: 'seoul-briefing', description: '브리핑을 쓴다.' }, { name: 'seoul-chart', description: '차트를 만든다.' }] });
  assert.equal((await fetch(`${s.base}/api/skills`)).status, 401);
});

test('skills route answers 502 when the list cannot be read, and 404 without a skill store', async (t) => {
  const down = fakeS3({});
  down.fail = s3Error('AccessDenied', 403);
  const s = await start(t, { skills: createSkills({ s3: down, bucket: 'bucket-x' }) });
  const res = await s.call('alice', 'GET', '/api/skills');
  assert.equal(res.status, 502);
  assert.deepEqual(res.body, { error: 'upstream_error' });
  assert.equal(s.logs.some(([event]) => event === 's3_error'), true);
  const none = await start(t);
  assert.equal((await none.call('alice', 'GET', '/api/skills')).status, 404);
});
