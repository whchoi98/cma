// What a key does in the prompt box, as a function of the key and the state of the box, so
// that the rules can be tested without a browser. The component applies the result.
import { completions, slashPrefix } from './commands.js';

// The list under the box: commands and skills that match the word after a leading slash.
// Earlier input that was called back shows no list, so the arrows go on through the history.
export function menuFor(value, skills, at, hidden = []) {
  const prefix = slashPrefix(value);
  return prefix === null || at >= 0 ? [] : completions(prefix, skills, hidden);
}

// `at` is how far back in the history the box is (-1 is the draft), `before` and `after`
// are the text on either side of the caret. Null leaves the key to the text area.
//   { type: 'send', text }       send this text
//   { type: 'fill', text }       put this text in the box
//   { type: 'menu', index }      move to this item of the list
//   { type: 'recall', at, text } show this earlier input
export function promptKey({ key, shiftKey = false, composing = false }, { value, prefix, menu, index, at, history, draft, before, after }) {
  // While Hangul is being composed, Enter and the arrows belong to the input method.
  if (composing) return null;
  const open = menu.length > 0;
  const name = open ? menu[index].name : '';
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
