// How tool calls and their results are written on the screen. Pure functions; the text they
// return is always put on the page as text, never as markup.
import { GO_AHEAD } from './custom.js';

const MAX_ARGS = 120;
const MAX_LINE = 500;

// name on the screen and the input field that says what the call is about
const BUILTIN = {
  bash: ['Bash', 'command'],
  read: ['Read', 'file_path'],
  write: ['Write', 'file_path'],
  edit: ['Update', 'file_path'],
  glob: ['Glob', 'pattern'],
  grep: ['Grep', 'pattern'],
  web_fetch: ['WebFetch', 'url'],
  web_search: ['WebSearch', 'query'],
};

// The first `max` characters, never half of a surrogate pair, with an ellipsis when cut.
function cut(text, max) {
  if (text.length <= max) return text;
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}…`;
}

const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
const isMcp = (event) => event?.type === 'agent.mcp_tool_use';

// The tools of the memory toolset are named memory_<what they do>. Every call names the
// store first; the screen says what is done and to which path, and leaves the store out.
const MEMORY_PREFIX = 'memory_';
const MEMORY_VERBS = { memory_str_replace: 'update' };
const isMemory = (name) => typeof name === 'string' && name.startsWith(MEMORY_PREFIX);

function memoryLabel(name, input) {
  const verb = Object.hasOwn(MEMORY_VERBS, name) ? MEMORY_VERBS[name] : name.slice(MEMORY_PREFIX.length);
  const about = typeof input.path === 'string' ? input.path : typeof input.query === 'string' ? JSON.stringify(input.query) : '';
  return `Memory(${cut(oneLine(about ? `${verb} ${about}` : verb), MAX_ARGS)})`;
}

// What a permission answer covers: `bash`, `write`, `edit`, another built-in tool's name, or
// `mcp:<server>` for every tool of one MCP server.
export function toolKey(event) {
  if (isMcp(event)) return `mcp:${event.mcp_server_name}`;
  return typeof event?.name === 'string' && event.name ? event.name : 'tool';
}

// `Bash(python3 chart.py)` for a built-in tool, `seoul - get_crowd (MCP)(place: "성수카페거리")`
// for an MCP tool, `Memory(read /user/preferences.md)` for a memory tool. The argument part
// is one line of at most 120 characters.
export function formatToolLabel(event) {
  const input = event?.input && typeof event.input === 'object' ? event.input : {};
  if (isMcp(event)) {
    const name = String(event.name ?? '');
    const tool = name.includes('___') ? name.slice(name.indexOf('___') + 3) : name;
    const args = Object.entries(input).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(', ');
    const head = `${event.mcp_server_name} - ${tool} (MCP)`;
    return args ? `${head}(${cut(oneLine(args), MAX_ARGS)})` : head;
  }
  const name = toolKey(event);
  if (isMemory(name)) return memoryLabel(name, input);
  const known = Object.hasOwn(BUILTIN, name) ? BUILTIN[name] : null;
  const title = known ? known[0] : `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  let arg = known && typeof input[known[1]] === 'string' ? input[known[1]] : Object.values(input).find((value) => typeof value === 'string');
  if (arg === undefined) arg = Object.keys(input).length > 0 ? JSON.stringify(input) : '';
  return `${title}(${cut(oneLine(arg), MAX_ARGS)})`;
}

// A label as [tool name, arguments]: `Bash` and `(python3 chart.py)`. The name of an MCP
// tool ends with ` (MCP)`.
export function labelParts(label) {
  if (typeof label !== 'string') return ['', ''];
  const mcp = /^(.*? \(MCP\))(\(.*\))?$/s.exec(label);
  if (mcp) return [mcp[1], mcp[2] ?? ''];
  const open = label.indexOf('(');
  return open < 0 ? [label, ''] : [label.slice(0, open), label.slice(open)];
}

// The first `max` lines of a result and how many lines follow. A line longer than 500
// characters is cut: a result can be one line of several hundred KB.
export function previewLines(text, max = 3) {
  if (typeof text !== 'string' || text === '') return { lines: [], more: 0 };
  // Trailing line breaks are dropped by counting from the end. A regex such as
  // /(\r?\n)+$/ takes quadratic time on a long run of line breaks in the middle.
  let stop = text.length;
  while (stop > 0 && text[stop - 1] === '\n') {
    stop -= 1;
    if (stop > 0 && text[stop - 1] === '\r') stop -= 1;
  }
  const body = text.slice(0, stop);
  if (body === '') return { lines: [], more: 0 };
  const lines = [];
  let from = 0;
  let total = 0;
  for (;;) {
    const end = body.indexOf('\n', from);
    total += 1;
    if (lines.length < max) {
      const line = body.slice(from, end < 0 ? Math.min(body.length, from + MAX_LINE * 2 + 2) : Math.min(end, from + MAX_LINE * 2 + 2));
      lines.push(cut(line.endsWith('\r') ? line.slice(0, -1) : line, MAX_LINE));
    }
    if (end < 0) break;
    from = end + 1;
  }
  return { lines, more: total - lines.length };
}

// The text of an event's content blocks, one block per line. A block that is not text is
// named: `[image]`.
export function resultText(event) {
  const content = event?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (block?.type === 'text') return typeof block.text === 'string' ? block.text : '';
      return `[${typeof block?.type === 'string' ? block.type : 'unknown'}]`;
    })
    .join('\n');
}

const linesOf = (text) => (typeof text === 'string' && text !== '' ? text.replace(/\r?\n$/, '').split(/\r?\n/) : []);

// How many lines a text has; a line break at the end does not start another line.
export const lineCount = (text) => linesOf(text).length;

// What an edit changes, as lines to print: `-` for a line that goes, `+` for one that
// comes, and one unchanged line on each side for the place. The lines the two strings
// share at the start and at the end are the unchanged ones.
export function editDiff(before, after) {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const removed = a.slice(head, a.length - tail);
  const added = b.slice(head, b.length - tail);
  if (removed.length === 0 && added.length === 0) return { lines: [], added: 0, removed: 0 };
  const line = (sign) => (text) => ({ sign, text: cut(text, MAX_LINE) });
  const lines = [
    ...(head > 0 ? [a[head - 1]].map(line(' ')) : []),
    ...removed.map(line('-')),
    ...added.map(line('+')),
    ...(tail > 0 ? [a[a.length - tail]].map(line(' ')) : []),
  ];
  return { lines, added: added.length, removed: removed.length };
}

// The line under a finished write, edit or read: the string to print and its numbers.
// Null for another tool, a call without a result and a call that failed.
export function fileSummary(row) {
  if (!row?.result || row.result.isError) return null;
  const input = row.input ?? {};
  const path = typeof input.file_path === 'string' ? input.file_path : '';
  if (row.key === 'write') return { key: 'tool.wrote', vars: { n: lineCount(input.content), path } };
  if (row.key === 'edit') {
    const { added, removed } = editDiff(input.old_string, input.new_string);
    return { key: 'tool.updated', vars: { path, added, removed } };
  }
  if (row.key === 'read') return { key: 'tool.readLines', vars: { n: lineCount(row.result.text) } };
  return null;
}

// A result of a memory tool is written for the model (docs/verification/memory-store.md):
// the stored text stands between two marker lines that carry one random value, and a
// sentence that quotes the marker as `<memory-text-…>` tells the model how to read them.
const MEMORY_OPEN = /^<memory-text-[0-9a-f]+>$/;
const MEMORY_NOTE = '<memory-text-…>';
const STORE_ID = /memstore_[A-Za-z0-9_-]+/g;

// What the tool said, without that sentence and without the id of the store, and the
// stored text as it is (null when the result has no marker lines). The closing line is
// the last one with the value of the opening line: stored text cannot know the value.
function memoryParts(text) {
  const lines = (typeof text === 'string' ? text : '').split(/\r?\n/);
  const open = lines.findIndex((line) => MEMORY_OPEN.test(line));
  const close = open < 0 ? -1 : lines.lastIndexOf(`</${lines[open].slice(1)}`);
  const said = (part) => part.filter((line) => !line.includes(MEMORY_NOTE)).map((line) => line.replace(STORE_ID, 'the store'));
  if (close <= open) return { said: said(lines), stored: null };
  return { said: said(lines.slice(0, open)), stored: lines.slice(open + 1, close) };
}

function joined(lines) {
  let stop = lines.length;
  while (stop > 0 && lines[stop - 1] === '') stop -= 1;
  return lines.slice(0, stop).join('\n');
}

// What to print under a finished call of a memory tool, or null for another row. `key` and
// `vars` are the line that says what happened; `text` is printed under it (`fold`: only
// once expanded), `lines` are the lines of a change. A view with `text` alone is what the
// service said: a failed call, or a result of a shape this screen does not know.
// What was written comes from the call's input, as for the file tools.
export function memoryView(row) {
  if (!isMemory(row?.key) || !row.result) return null;
  const input = row.input ?? {};
  const path = typeof input.path === 'string' ? input.path : '';
  const { said, stored } = memoryParts(row.result.text);
  const plain = { text: joined([...said, ...(stored ?? [])]) };
  if (row.result.isError) return plain;
  if (row.key === 'memory_write' || row.key === 'memory_append') {
    const text = typeof input.content === 'string' ? input.content : '';
    return { key: row.key === 'memory_write' ? 'tool.memoryWrote' : 'tool.memoryAppended', vars: { n: lineCount(text), path }, text };
  }
  if (row.key === 'memory_str_replace') {
    const { lines, added, removed } = editDiff(input.old_str, input.new_str);
    return { key: 'tool.memoryUpdated', vars: { path, added, removed }, lines };
  }
  if (row.key === 'memory_delete') return { key: 'tool.memoryDeleted', vars: { path } };
  if (!stored) return plain;
  if (row.key === 'memory_read') {
    const text = stored.join('\n');
    return { key: 'tool.readLines', vars: { n: lineCount(text) }, text, fold: true };
  }
  if (row.key === 'memory_list') {
    // called without `store` the tool lists the stores attached to the session, by id
    if (typeof input.store !== 'string') return { text: joined(stored.map((line) => line.replace(STORE_ID, 'the store'))) };
    return { key: 'tool.memoryCount', vars: { n: stored.filter((line) => /^- \d+ bytes, /.test(line)).length }, text: joined(stored) };
  }
  if (row.key === 'memory_search') {
    // a match is headed `<store> <path> (<size>)`; its lines follow indented
    const heads = stored.filter((line) => /^memstore_\S+ \//.test(line)).length;
    return { key: 'tool.memoryMatches', vars: { n: heads }, text: joined(stored.map((line) => line.replace(/^memstore_\S+ (?=\/)/, ''))) };
  }
  return plain;
}

// A block the server added after the user's text (web/tools.js): plan mode, bash mode.
const isReminder = (block) => block?.type === 'text' && typeof block.text === 'string' && block.text.startsWith('<system-reminder>');

// A `user.message` as the user sent it: the text typed, how many images came with it, and
// whether the line was typed in bash mode (`! command`). The first text block is the
// user's own whatever it says; a reminder after it is left out. `hidden` marks the one
// message the user did not type: the go-ahead the server sends after an approved plan.
export function userParts(event) {
  const content = Array.isArray(event?.content) ? event.content : null;
  if (!content) return { text: resultText(event), images: 0, bash: false };
  if (content.length === 1 && content[0]?.type === 'text' && content[0].text === GO_AHEAD) return { text: '', images: 0, bash: false, hidden: true };
  const lines = [];
  let images = 0;
  let typed = false;
  for (const block of content) {
    if (block?.type === 'image') images += 1;
    else if (block?.type !== 'text') lines.push(`[${typeof block?.type === 'string' ? block.type : 'unknown'}]`);
    else if (!typed || !isReminder(block)) lines.push(typeof block.text === 'string' ? block.text : '');
    if (block?.type === 'text') typed = true;
  }
  const text = lines.join('\n');
  const bash = /^!\s*\S/.test(text);
  return { text: bash ? text.replace(/^!\s*/, '') : text, images, bash };
}

// The same message as the line to call back with the arrows: a line of bash mode keeps
// its `!`.
export function typedLine(event) {
  const { text, bash } = userParts(event);
  return bash ? `! ${text}` : text;
}

// What was typed in a session, oldest first, for the arrows of the prompt. The go-ahead of
// the server is a `user.message` too, and nobody typed it.
export function typedLines(events) {
  return events.filter((event) => event.type === 'user.message' && !userParts(event).hidden).map(typedLine);
}

function httpUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

// The links of a web search result (`{ results: [{ title, url }] }` as JSON text), or null
// when the text is not such a result. Only http and https links are kept.
export function searchResults(text) {
  if (typeof text !== 'string') return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.results)) return null;
  const found = [];
  for (const item of parsed.results) {
    const url = httpUrl(item?.url);
    if (url) found.push({ title: typeof item.title === 'string' && item.title ? item.title : url, url });
  }
  return found;
}
