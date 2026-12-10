// How tool calls and their results are written on the screen. Pure functions; the text they
// return is always put on the page as text, never as markup.

const MAX_ARGS = 120;
const MAX_LINE = 500;

// name on the screen and the input field that says what the call is about
const BUILTIN = {
  bash: ['Bash', 'command'],
  read: ['Read', 'file_path'],
  write: ['Write', 'file_path'],
  edit: ['Edit', 'file_path'],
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

// What a permission answer covers: `bash`, `write`, `edit`, another built-in tool's name, or
// `mcp:<server>` for every tool of one MCP server.
export function toolKey(event) {
  if (isMcp(event)) return `mcp:${event.mcp_server_name}`;
  return typeof event?.name === 'string' && event.name ? event.name : 'tool';
}

// `Bash(python3 chart.py)` for a built-in tool, `seoul - get_crowd (MCP)(place: "성수카페거리")`
// for an MCP tool. The argument part is one line of at most 120 characters.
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
