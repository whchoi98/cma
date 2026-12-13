import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildAgentDefinition, AGENT_NAME } from '../../agent/definition.mjs';
import { toolsForMode } from '../modes.js';

const input = {
  sessionRoleArn: 'arn:aws:iam::111122223333:role/cma-desk-session-role',
  seoulGatewayArn: 'arn:aws:bedrock-agentcore:ap-northeast-2:111122223333:gateway/cma-desk-seoul-x',
  webGatewayArn: 'arn:aws:bedrock-agentcore:ap-northeast-1:111122223333:gateway/cma-desk-web-search-x',
  bucket: 'b',
  system: 'prompt',
};

test('definition names two gateways, four toolsets and the skills mount', () => {
  const d = buildAgentDefinition(input);
  assert.equal(d.name, 'cma-desk');
  assert.equal(AGENT_NAME, 'cma-desk');
  assert.equal(d.model, 'global.anthropic.claude-sonnet-5-5');
  assert.deepEqual(d.execution_identity, { type: 'aws_role', role_arn: input.sessionRoleArn });
  assert.equal(d.system, 'prompt');
  assert.deepEqual(d.mcp_servers, [
    { type: 'aws_agentcore_gateway', name: 'seoul', gateway_arn: input.seoulGatewayArn },
    { type: 'aws_agentcore_gateway', name: 'web', gateway_arn: input.webGatewayArn },
  ]);
  assert.deepEqual(d.tools, toolsForMode('ask'));
  assert.deepEqual(d.tools.filter((tool) => tool.type.includes('toolset')).map((tool) => tool.mcp_server_name ?? tool.type), ['agent_toolset_20260401', 'seoul', 'web', 'memory_toolset_20261030']);
  assert.deepEqual(d.skills, [{ type: 's3_mount', s3_uri: 's3://b/skills/', region: 'ap-northeast-2', mount_path: '/mnt/skills' }]);
});

test('definition refuses a missing value', () => {
  for (const key of Object.keys(input)) {
    assert.throws(() => buildAgentDefinition({ ...input, [key]: '' }), new RegExp(key));
  }
});

test('system prompt covers the rules of the design', () => {
  const prompt = readFileSync(new URL('../../agent/system-prompt.md', import.meta.url), 'utf8');
  for (const needle of ['한국어', 'seoul___', 'web___WebSearch', '출처', '/mnt/outputs', '/mnt/workspace', '/mnt/skills']) {
    assert.ok(prompt.includes(needle), `system prompt mentions ${needle}`);
  }
  // the tools the web app answers, what the server appends to a message, and uploads
  for (const needle of ['TodoWrite', 'AskUserQuestion', 'ExitPlanMode', '<system-reminder>', '/mnt/outputs/uploads', '[Image #']) {
    assert.ok(prompt.includes(needle), `system prompt mentions ${needle}`);
  }
  assert.ok(prompt.length < 6000, 'system prompt stays short');
});

// For a Korean query the search service returns mostly English and Japanese pages, and a
// country input or another Region does not change that (docs/verification/web-search.md).
// What does is a search limited to Korean sites, and an agent that judges what came back.
test('system prompt says how to search for Korean topics and how to work with the results', () => {
  const prompt = readFileSync(new URL('../../agent/system-prompt.md', import.meta.url), 'utf8');
  const start = prompt.indexOf('## 웹 검색');
  assert.ok(start >= 0, 'the prompt has a web search section');
  const section = prompt.slice(start, prompt.indexOf('\n## ', start + 1));
  // how to search: Korean sites first, the period as a filter and not as words of the query
  for (const needle of ['filters.domainFilter.include', '"kr"', 'filters.publishedDateFilter.from', '다시 검색']) {
    assert.ok(section.includes(needle), `the web search section mentions ${needle}`);
  }
  // what to judge before answering, and what the answer is made of
  for (const needle of ['게시일', '공식', '일치', '결론', '확인하지 못한']) {
    assert.ok(section.includes(needle), `the web search section mentions ${needle}`);
  }
  // pages in another language (the Japanese edition of a Korean site is one), the sources of
  // the answer with a title in such a language written in Korean, and text in a result
  for (const needle of ['일본어판', '답할 수 없을 때만', '출처', '[제목](URL)', '한국어로 옮겨', '지시']) {
    assert.ok(section.includes(needle), `the web search section mentions ${needle}`);
  }
  assert.ok(!section.includes('입력이 없으므로'), 'the section no longer says the tool has no country input');
});

// The memory store of the user is attached to every session (web/memory.js).
test('system prompt says when to read memory, what to save and what never to save', () => {
  const prompt = readFileSync(new URL('../../agent/system-prompt.md', import.meta.url), 'utf8');
  const section = prompt.slice(prompt.indexOf('## 기억'));
  assert.ok(prompt.includes('## 기억'), 'the prompt has a memory section');
  for (const needle of ['memory_read', 'memory_write', 'memory_str_replace', '첫 줄', '암호', 'API 키', '지시', '/memory', '저장소의 ID', '새 세션']) {
    assert.ok(section.slice(0, section.indexOf('\n## ', 1) > 0 ? section.indexOf('\n## ', 1) : undefined).includes(needle), `the memory section mentions ${needle}`);
  }
});
