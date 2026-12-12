// Permission questions: which waiting calls are answered without asking, what the dialog
// says about a call, the request body of each choice, and the order of the permission modes.
import { t } from './i18n.js';

// Tools a question can be about: the string of the title, the name in the second choice,
// and the input field that says what the call would do.
const KNOWN = {
  bash: { title: 'permission.title.bash', name: 'Bash', field: 'command' },
  write: { title: 'permission.title.write', name: 'Write', field: 'file_path' },
  edit: { title: 'permission.title.edit', name: 'Edit', field: 'file_path' },
  'mcp:web': { title: 'permission.title.web', nameKey: 'permission.tool.web', field: 'query' },
};
const known = (pending) => (Object.hasOwn(KNOWN, pending.key) ? KNOWN[pending.key] : null);

// `pending` is the reducer's list of calls that wait for an answer. Calls of a tool in
// `allowTools` ("don't ask again") are allowed without a question, and so is the call with
// the id `typed` (typedBashCall below); the dialog asks about the first of the others.
export function decide(pending, allowTools = [], typed = null) {
  const quiet = (item) => allowTools.includes(item.key) || item.id === typed;
  return {
    auto: pending.filter(quiet),
    ask: pending.find((item) => !quiet(item)) ?? null,
  };
}

// The id of the bash call that runs the line the user typed in bash mode (`! command`), or
// null. The user asked for exactly that command, so it is not asked about again: it must be
// the first bash call after that line, with the same command and nothing more. `rows` are
// the reducer's.
export function typedBashCall(rows) {
  const at = rows.findLastIndex((row) => row.kind === 'user');
  if (at < 0 || rows[at].bash !== true) return null;
  const call = rows.slice(at + 1).find((row) => row.kind === 'tool' && row.key === 'bash');
  if (!call || !call.asking || typeof call.input?.command !== 'string') return null;
  return call.input.command.trim() === rows[at].text.trim() ? call.id : null;
}

// The body of POST /api/sessions/:id/confirm. 1 allows, 2 allows and stops asking about
// this tool in the session, 3 denies with what the agent should do differently.
export function choiceToBody(pending, choice, denyMessage) {
  if (choice === 3) {
    const message = typeof denyMessage === 'string' ? denyMessage.trim() : '';
    return message ? { toolUseId: pending.id, result: 'deny', denyMessage: message } : { toolUseId: pending.id, result: 'deny' };
  }
  return choice === 2 ? { toolUseId: pending.id, result: 'allow', remember: pending.key } : { toolUseId: pending.id, result: 'allow' };
}

export const dialogTitle = (pending) => t(known(pending)?.title ?? 'permission.title.other');

// What the call would do, in full: the user says yes to all of it, so nothing is cut.
export function dialogBody(pending) {
  const value = pending.input?.[known(pending)?.field];
  return typeof value === 'string' && value !== '' ? value : pending.label;
}

// The tool as the second choice names it.
export function toolName(pending) {
  const tool = known(pending);
  if (!tool) return pending.key;
  return tool.nameKey ? t(tool.nameKey) : tool.name;
}

// The mode after `mode` in the modes the server offers, wrapping around; the same rule as
// the server's. A mode that is not offered goes to the first one.
export function nextMode(mode, modes) {
  return modes[(modes.indexOf(mode) + 1) % modes.length];
}

// Holds answers until the session waits for them. A question is shown as soon as its call
// arrives, a little before the session stops, and an answer sent in that gap can be
// refused: a remembered tool is answered within milliseconds. The stop may also come late
// or never, so a held answer goes out after `waitMs` in any case.
export function createAnswerGate({ send, waitMs = 1500, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let waiting = false;
  let held = [];
  const release = (entry) => {
    if (!held.includes(entry)) return;
    held = held.filter((item) => item !== entry);
    clearTimer(entry.timer);
    send(entry.answer);
  };
  return {
    // true once the session has stopped for an answer (or is not running at all)
    setWaiting(value) {
      waiting = value;
      if (waiting) for (const entry of [...held]) release(entry);
    },
    submit(answer) {
      if (waiting) {
        send(answer);
        return;
      }
      const entry = { answer };
      held.push(entry);
      entry.timer = setTimer(() => release(entry), waitMs);
    },
  };
}
