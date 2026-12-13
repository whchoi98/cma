// The /memory screen without its markup: the checks it makes before a save, the list it
// offers, and how its state moves between the list, the editor and a question.
import { formatBytes } from './attach.js';
import { errorKey } from './i18n.js';

// The limits of the service, as web/memory.js checks them. The server decides; these give
// the reason on the screen before a request is sent.
export const MAX_BYTES = 102_400;
const MAX_PATH_BYTES = 1024;
const MAX_SEGMENTS = 20;
// control and format characters, and the line and paragraph separators
const UNPRINTABLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

const encoder = new TextEncoder();
export const byteLength = (text) => (typeof text === 'string' ? encoder.encode(text).length : 0);

// Why a path cannot be used, as the key of a string, or null.
export function pathProblem(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return 'memory.path.slash';
  const segments = path.slice(1).split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return 'memory.path.segment';
  if (UNPRINTABLE.test(path)) return 'memory.path.chars';
  if (segments.length > MAX_SEGMENTS || byteLength(path.normalize('NFC')) > MAX_PATH_BYTES) return 'memory.path.long';
  return null;
}

export const contentProblem = (content) => (byteLength(content) > MAX_BYTES ? 'memory.tooLarge' : null);

const two = (number) => String(number).padStart(2, '0');

// `2026-12-12 15:37` in the time of this browser; empty for what is not a time.
export function stamp(iso) {
  const date = new Date(typeof iso === 'string' ? iso : NaN);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

// The choices of the list that are not a memory. An id of a memory has no colon.
export const ADD = ':add';
export const CLEAR = ':clear';
export const CLOSE = ':close';

// True until the first read of the list has answered. Nothing is started before that: the
// answer puts the dialog on the list, so it has to find it there.
export const loading = (state) => state.memories === null && !state.failed;

// The rows of the list as the state has it: every memory by its path, then what else can
// be done. `label` turns the key of a string into its text.
export function memoryOptions(state, label) {
  const close = { value: CLOSE, label: label('memory.close') };
  if (loading(state)) return [close];
  const list = Array.isArray(state.memories) ? state.memories : [];
  return [
    ...list.map((memory) => ({ value: memory.id, label: memory.path, note: [formatBytes(Number(memory.size) || 0), stamp(memory.updatedAt)].filter(Boolean).join(', ') })),
    { value: ADD, label: label('memory.add') },
    ...(list.length > 0 ? [{ value: CLEAR, label: label('memory.clear') }] : []),
    close,
  ];
}

// True when the server has memory and still started this session without it (the store
// could not be had): the user is told, because the agent will not remember.
export const memoryMissing = (config, created) => Boolean(config?.memory) && created?.memory === false;

// `memories` is null until the list has been read; `failed` and `problem` are keys of
// strings; `item` is the memory in the editor as it was loaded (null for a new one);
// `confirm` is the question on the screen (`delete`, `clear`); `notice` is `{ key, vars }`
// for what the last change did.
export const initialMemory = { view: 'list', memories: null, failed: null, item: null, path: '', text: '', busy: false, problem: null, confirm: null, notice: null };

// What a refused request means here. 409 is a taken path for a new memory and a change
// made elsewhere for an open one.
function problemOf(code, state) {
  if (code === 'conflict') return state.item ? 'memory.changed' : 'memory.exists';
  if (code === 'not_found') return 'memory.gone';
  if (code === 'invalid_request') return 'memory.invalid';
  return errorKey(code);
}

// One request at a time, and none before the list was read: an answer that comes late
// would otherwise take the place of what the user has started since.
const waiting = (state) => state.busy || loading(state);

const edit = (state, memory) => ({ ...state, view: 'edit', item: memory, path: memory.path, text: typeof memory.content === 'string' ? memory.content : '', busy: false, problem: null, confirm: null });

export function reduceMemory(state, action) {
  switch (action.type) {
    case 'listed': // the list as the server has it now: after the first read and after every change
      return { ...initialMemory, memories: action.memories, notice: action.notice ?? null };
    case 'list-failed':
      return { ...initialMemory, memories: state.memories, failed: errorKey(action.code) };
    case 'new':
      return waiting(state) ? state : { ...state, view: 'edit', item: null, path: '', text: '', problem: null, notice: null };
    case 'working':
      return { ...state, busy: true, problem: null, notice: null };
    case 'opened':
      return edit(state, action.memory);
    case 'reloaded': // the memory in the editor, read again: dropped when the user has left that editor
      return state.view === 'edit' && state.item?.id === action.memory.id ? edit(state, action.memory) : { ...state, busy: false };
    case 'typed': {
      if (action.field !== 'path' && action.field !== 'text') return state;
      // typing does not make an open memory current: a change made elsewhere stays said
      return { ...state, [action.field]: action.value, problem: state.problem === 'memory.changed' ? state.problem : null };
    }
    case 'refused': // a check of the screen itself
      return { ...state, problem: action.problem };
    case 'failed': // `memories` is the list read again, when the refusal says that it is not what the screen shows
      return { ...state, busy: false, confirm: null, problem: problemOf(action.code, state), memories: Array.isArray(action.memories) ? action.memories : state.memories };
    case 'ask':
      return !waiting(state) && (action.what === 'delete' || action.what === 'clear') ? { ...state, confirm: action.what, problem: null } : state;
    case 'back':
      return state.confirm ? { ...state, confirm: null } : { ...state, view: 'list', item: null, path: '', text: '', problem: null };
    default:
      return state;
  }
}
