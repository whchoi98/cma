// What a key does in the prompt box, as a function of the key and the state of the box, so
// that the rules can be tested without a browser. The component applies the result.
import { completions, slashPrefix } from './commands.js';

const MAX_FILES = 8;

// The word being typed after an `@` at the end of the input, or null. The `@` starts the
// input or follows a space, so an address such as a@b.c is not one.
export function mentionPrefix(value) {
  return typeof value === 'string' ? (/(?:^|\s)@([^\s@]*)$/.exec(value)?.[1] ?? null) : null;
}

// The files of the session whose name holds the word, each with the path the agent reads
// it at. `files` is the list of the files panel: names under /mnt/outputs.
export function fileMenu(prefix, files) {
  const wanted = String(prefix ?? '').toLowerCase();
  return (Array.isArray(files) ? files : [])
    .filter((file) => typeof file?.name === 'string' && file.name.toLowerCase().includes(wanted))
    .slice(0, MAX_FILES)
    .map((file) => ({ name: file.name, path: `/mnt/outputs/${file.name}` }));
}

// The list under the box: commands and skills that match the word after a leading slash,
// or the session's files after an `@`. Earlier input that was called back shows no list,
// so the arrows go on through the history.
export function menuFor(value, skills, at, hidden = [], files = null) {
  if (at >= 0) return [];
  const prefix = slashPrefix(value);
  if (prefix !== null) return completions(prefix, skills, hidden);
  const mention = mentionPrefix(value);
  return mention === null ? [] : fileMenu(mention, files);
}

// `at` is how far back in the history the box is (-1 is the draft), `before` and `after`
// are the text on either side of the caret. Null leaves the key to the text area.
//   { type: 'send', text }       send this text
//   { type: 'fill', text }       put this text in the box
//   { type: 'menu', index }      move to this item of the list
//   { type: 'recall', at, text } show this earlier input
// `mention` is the word after an `@` when the list holds files.
export function promptKey({ key, shiftKey = false, composing = false }, { value, prefix, mention = null, menu, index, at, history, draft, before, after }) {
  // While Hangul is being composed, Enter and the arrows belong to the input method.
  if (composing) return null;
  const open = menu.length > 0;
  const name = open ? menu[index].name : '';
  // a file: its path takes the place of the @word
  if (open && menu[index].path && mention !== null && (key === 'Enter' || key === 'Tab') && !shiftKey) {
    return { type: 'fill', text: `${value.slice(0, value.length - mention.length - 1)}${menu[index].path} ` };
  }
  if (key === 'Enter' && !shiftKey) {
    if (!open || name === prefix) return { type: 'send', text: value };
    // A command runs at once; a skill is filled in so the request can follow.
    return menu[index].descriptionKey ? { type: 'send', text: `/${name}` } : { type: 'fill', text: `/${name} ` };
  }
  if (key === 'Tab' && !shiftKey && open) return { type: 'fill', text: `/${name} ` };
  if (open && (key === 'ArrowDown' || key === 'ArrowUp')) return { type: 'menu', index: (index + (key === 'ArrowDown' ? 1 : menu.length - 1)) % menu.length };
  if (key === 'ArrowUp' && at + 1 < history.length && !before.includes('\n')) return { type: 'recall', at: at + 1, text: history[history.length - 2 - at] };
  if (key === 'ArrowDown' && at >= 0 && !after.includes('\n')) return { type: 'recall', at: at - 1, text: at === 0 ? draft : history[history.length - at] };
  if (key === '?' && value === '') return { type: 'send', text: '/help' };
  return null;
}
