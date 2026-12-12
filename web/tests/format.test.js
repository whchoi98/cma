import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatToolLabel, labelParts, previewLines, resultText, searchResults, toolKey } from '../ui/format.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const builtin = (name, input) => ({ type: 'agent.tool_use', name, input });
const mcp = (server, name, input) => ({ type: 'agent.mcp_tool_use', mcp_server_name: server, name, input });

test('builtin labels: Bash(cmd), Read(path), Grep(pattern)', () => {
  assert.equal(formatToolLabel(builtin('bash', { command: 'python3 chart.py' })), 'Bash(python3 chart.py)');
  assert.equal(formatToolLabel(builtin('read', { file_path: '/mnt/skills/seoul-chart/SKILL.md' })), 'Read(/mnt/skills/seoul-chart/SKILL.md)');
  assert.equal(formatToolLabel(builtin('write', { file_path: '/mnt/outputs/a.md', content: '# 보고서' })), 'Write(/mnt/outputs/a.md)');
  assert.equal(formatToolLabel(builtin('edit', { file_path: '/mnt/workspace/a.py', old_string: 'a', new_string: 'b' })), 'Update(/mnt/workspace/a.py)');
  assert.equal(formatToolLabel(builtin('glob', { pattern: '**/*.csv', path: '/mnt/workspace' })), 'Glob(**/*.csv)');
  assert.equal(formatToolLabel(builtin('grep', { pattern: 'TODO', path: '.' })), 'Grep(TODO)');
  assert.equal(formatToolLabel(builtin('web_fetch', { url: 'https://example.com/a' })), 'WebFetch(https://example.com/a)');
  // a command of several lines is one line in the label
  assert.equal(formatToolLabel(builtin('bash', { command: 'cd /mnt/workspace\n  python3 chart.py\n' })), 'Bash(cd /mnt/workspace python3 chart.py)');
  // a tool this table does not know, and inputs of an unexpected shape
  assert.equal(formatToolLabel(builtin('notebook', { path: 'a.ipynb', cell: 3 })), 'Notebook(a.ipynb)');
  assert.equal(formatToolLabel(builtin('bash', { timeout_ms: 1000 })), 'Bash({"timeout_ms":1000})');
  assert.equal(formatToolLabel(builtin('bash', {})), 'Bash()');
  assert.equal(formatToolLabel(builtin('bash', undefined)), 'Bash()');
  assert.equal(formatToolLabel({ type: 'agent.tool_use' }), 'Tool()');
  for (const event of fixture('skills-outputs').filter((item) => item.type === 'agent.tool_use')) {
    assert.match(formatToolLabel(event), /^(Bash|Read|Write|Edit|Glob|Grep)\(.+\)$/);
  }
});

test('mcp label strips the target prefix and names the server', () => {
  assert.equal(formatToolLabel(mcp('seoul', 'seoul___get_crowd', { place: '성수카페거리' })), 'seoul - get_crowd (MCP)(place: "성수카페거리")');
  assert.equal(formatToolLabel(mcp('web', 'web___WebSearch', { query: '성수동 팝업 12월', maxResults: 5 })), 'web - WebSearch (MCP)(query: "성수동 팝업 12월", maxResults: 5)');
  assert.equal(formatToolLabel(mcp('web', 'web___WebSearch', { query: 'a', filters: { domainFilter: { include: ['seoul.go.kr'] } }, safe: true })), 'web - WebSearch (MCP)(query: "a", filters: {"domainFilter":{"include":["seoul.go.kr"]}}, safe: true)');
  assert.equal(formatToolLabel(mcp('seoul', 'get_weather', {})), 'seoul - get_weather (MCP)');
  assert.equal(formatToolLabel(mcp('seoul', 'a___b___c', { x: 1 })), 'seoul - b___c (MCP)(x: 1)');
  const use = fixture('seoul-mcp').find((event) => event.type === 'agent.mcp_tool_use');
  assert.equal(formatToolLabel(use), 'seoul - get_population (MCP)(place: "강남역")');
});

test('label input is cut at 120 characters with an ellipsis', () => {
  const long = formatToolLabel(builtin('bash', { command: 'x'.repeat(300) }));
  assert.equal(long, `Bash(${'x'.repeat(120)}…)`);
  assert.equal(formatToolLabel(builtin('bash', { command: 'x'.repeat(120) })), `Bash(${'x'.repeat(120)})`);
  const korean = formatToolLabel(mcp('web', 'web___WebSearch', { query: '가'.repeat(200) }));
  assert.equal(korean, `web - WebSearch (MCP)(${`query: "${'가'.repeat(200)}`.slice(0, 120)}…)`);
  // never half of an emoji
  const emoji = formatToolLabel(builtin('bash', { command: '😀'.repeat(130) }));
  assert.equal(emoji, `Bash(${'😀'.repeat(120)}…)`);
});

test('toolKey names what a permission answer covers', () => {
  assert.equal(toolKey(builtin('bash', {})), 'bash');
  assert.equal(toolKey(builtin('write', {})), 'write');
  assert.equal(toolKey(builtin('edit', {})), 'edit');
  assert.equal(toolKey(builtin('read', {})), 'read');
  assert.equal(toolKey(mcp('web', 'web___WebSearch', {})), 'mcp:web');
  assert.equal(toolKey(mcp('seoul', 'seoul___get_crowd', {})), 'mcp:seoul');
  assert.equal(toolKey({ type: 'agent.tool_use' }), 'tool');
});

test('previewLines keeps 3 lines and counts the rest', () => {
  const text = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n');
  assert.deepEqual(previewLines(text), { lines: ['line 1', 'line 2', 'line 3'], more: 12 });
  assert.deepEqual(previewLines('a\nb'), { lines: ['a', 'b'], more: 0 });
  assert.deepEqual(previewLines('a\r\nb\r\nc\r\nd\r\n\n'), { lines: ['a', 'b', 'c'], more: 1 });
  assert.deepEqual(previewLines('a\nb\nc\nd', 1), { lines: ['a'], more: 3 });
  assert.deepEqual(previewLines(''), { lines: [], more: 0 });
  assert.deepEqual(previewLines(undefined), { lines: [], more: 0 });
  // one very long line (a JSON result) is cut, and a huge text does not take long
  const one = previewLines(`{"data":"${'x'.repeat(300000)}"}`);
  assert.equal(one.lines.length, 1);
  assert.equal(Array.from(one.lines[0]).length, 501);
  assert.ok(one.lines[0].endsWith('…'));
  const huge = previewLines(`${'가나다라\n'.repeat(100000)}`);
  assert.deepEqual(huge, { lines: ['가나다라', '가나다라', '가나다라'], more: 99997 });
});

test('previewLines reads a long run of blank lines in linear time', () => {
  // a result with tens of thousands of blank lines in the middle froze the tab
  const text = `first${'\n'.repeat(60000)}last${'\r\n'.repeat(3)}`;
  const started = performance.now();
  const preview = previewLines(text);
  const elapsed = performance.now() - started;
  assert.deepEqual(preview, { lines: ['first', '', ''], more: 59998 });
  assert.ok(elapsed < 1000, `took ${Math.round(elapsed)} ms`);
  assert.deepEqual(previewLines('\n'.repeat(60000)), { lines: [], more: 0 });
  assert.deepEqual(previewLines('a\r'), { lines: ['a'], more: 0 });
});

test('resultText keeps markup as plain text', () => {
  const html = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  assert.equal(resultText({ content: [{ type: 'text', text: html }] }), html);
  assert.equal(resultText({ content: [{ type: 'text', text: 'a' }, { type: 'image', source: {} }, { type: 'text', text: 'b' }] }), 'a\n[image]\nb');
  assert.equal(resultText({ content: [] }), '');
  assert.equal(resultText({}), '');
  assert.equal(resultText({ content: 'plain' }), 'plain');
  assert.equal(resultText({ content: [{ type: 'text' }, null, { text: 5 }] }), '\n[unknown]\n[unknown]');
  const result = fixture('permission-allow').find((event) => event.type === 'user.tool_result');
  assert.equal(resultText(result), 'hello-cma');
});

test('searchResults drops non-http links', () => {
  const text = JSON.stringify({ id: 'x', results: [
    { title: '서울시', url: 'https://www.seoul.go.kr/a?b=1', text: '…' },
    { title: 'bad', url: 'javascript:alert(1)' },
    { title: 'data', url: 'data:text/html,<script>alert(1)</script>' },
    { title: 'relative', url: '/local/path' },
    { title: 'plain http', url: 'http://example.com/' },
    { url: 'https://example.com/no-title' },
    { title: 'no url' },
    'not an object',
  ] });
  assert.deepEqual(searchResults(text), [
    { title: '서울시', url: 'https://www.seoul.go.kr/a?b=1' },
    { title: 'plain http', url: 'http://example.com/' },
    { title: 'https://example.com/no-title', url: 'https://example.com/no-title' },
  ]);
  assert.equal(searchResults('not json'), null);
  assert.equal(searchResults('{"data":{}}'), null);
  assert.equal(searchResults('[1,2]'), null);
  assert.equal(searchResults(''), null);
  assert.equal(searchResults(undefined), null);
  assert.deepEqual(searchResults('{"results":[]}'), []);
  const real = fixture('web-search').find((event) => event.type === 'agent.mcp_tool_result');
  const found = searchResults(resultText(real));
  assert.ok(found.length >= 3);
  for (const item of found) assert.match(item.url, /^https?:\/\//);
});

test('labelParts splits a label into the tool name and its arguments', () => {
  assert.deepEqual(labelParts('Bash(python3 chart.py)'), ['Bash', '(python3 chart.py)']);
  assert.deepEqual(labelParts('Bash(echo "(a)")'), ['Bash', '(echo "(a)")']);
  assert.deepEqual(labelParts('seoul - get_crowd (MCP)(place: "성수카페거리")'), ['seoul - get_crowd (MCP)', '(place: "성수카페거리")']);
  assert.deepEqual(labelParts('seoul - list_places (MCP)'), ['seoul - list_places (MCP)', '']);
  assert.deepEqual(labelParts('Bash()'), ['Bash', '()']);
  assert.deepEqual(labelParts('plain'), ['plain', '']);
  assert.deepEqual(labelParts(''), ['', '']);
});
