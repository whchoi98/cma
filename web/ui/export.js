// The conversation as a Markdown file, and the last answer for the clipboard. Pure
// functions of the reducer's rows.
import { PLAN, QUESTION, TODO, parseAnswers, planOutcome, questionsOf, todosOf } from './custom.js';
import { editDiff } from './format.js';

const MAX_RESULT_LINES = 60;
const MAX_NAME = 40;

// A fenced block whose fence is longer than any run of backticks inside it.
function fenced(language, body) {
  const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${language}\n${body}\n${fence}`;
}

function clip(text) {
  const lines = String(text ?? '').replace(/\n+$/, '').split('\n');
  return lines.length > MAX_RESULT_LINES ? [...lines.slice(0, MAX_RESULT_LINES), `… +${lines.length - MAX_RESULT_LINES} lines`].join('\n') : lines.join('\n');
}

function toolSection(row) {
  const parts = [`### Tool: ${row.label}`];
  if (row.key === 'edit') {
    const { lines } = editDiff(row.input?.old_string, row.input?.new_string);
    if (lines.length > 0) parts.push(fenced('diff', lines.map((line) => `${line.sign}${line.text}`).join('\n')));
  }
  if (row.denied) parts.push('(denied)');
  else if (row.result && row.key !== 'edit') parts.push(fenced('text', clip(row.result.text)));
  return parts;
}

function customSection(row) {
  if (row.name === TODO) {
    const marks = { completed: '- [x] ', in_progress: '- [ ] ', pending: '- [ ] ' };
    return ['### Todos', todosOf(row.input).map((todo) => `${marks[todo.status]}${todo.content}${todo.status === 'in_progress' ? ' (in progress)' : ''}`).join('\n')];
  }
  if (row.name === QUESTION) {
    const answers = row.result && !row.result.isError ? parseAnswers(row.result.text) : [];
    const lines = questionsOf(row.input).map((item, index) => `- ${item.question} → ${answers[index]?.answer ?? '(no answer)'}`);
    return ['### Question', lines.join('\n')];
  }
  if (row.name === PLAN) {
    const outcome = planOutcome(row.result);
    const state = !outcome ? 'waiting' : outcome.approved ? 'approved' : 'not approved';
    const parts = [`### Plan (${state})`, String(row.input?.plan ?? '')];
    if (outcome?.feedback) parts.push(`Feedback: ${outcome.feedback}`);
    return parts;
  }
  return [`### ${row.name}`];
}

function userSection(row) {
  const parts = ['## User', row.bash ? fenced('bash', row.text) : row.text];
  if (row.images > 0) parts.push(`(${row.images} ${row.images === 1 ? 'image' : 'images'})`);
  return parts;
}

// `rows` are the reducer's. Notices and what local commands printed are left out.
export function exportMarkdown({ title, model, exportedAt, rows }) {
  const parts = [`# ${title}`, `- Model: ${model}\n- Exported: ${exportedAt}`];
  for (const row of rows) {
    if (row.kind === 'user') parts.push(...userSection(row));
    else if (row.kind === 'agent' && row.text) parts.push('## Agent', row.text);
    else if (row.kind === 'tool') parts.push(...toolSection(row));
    else if (row.kind === 'custom') parts.push(...customSection(row));
  }
  return `${parts.join('\n\n')}\n`;
}

const two = (value) => String(value).padStart(2, '0');

// `cma-desk-<title>-<yyyymmdd>-<hhmm>.md` (UTC), with nothing in it a file system refuses.
export function exportName(title, date) {
  const words = String(title ?? '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  const name = Array.from(words).slice(0, MAX_NAME).join('').replace(/-+$/, '') || 'session';
  const stamp = `${date.getUTCFullYear()}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}-${two(date.getUTCHours())}${two(date.getUTCMinutes())}`;
  return `cma-desk-${name}-${stamp}.md`;
}

// The text of the last answer of the agent, or null when there is none.
export function lastAnswer(rows) {
  const row = rows.findLast((item) => item.kind === 'agent' && item.text);
  return row ? row.text : null;
}
