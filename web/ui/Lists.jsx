// Two lists the conversation and the dialogs share: the agent's task list and the lines an
// edit changes. Both are text: nothing in them is markup.
import { t } from './i18n.js';

const TODO_STATE = { completed: 'is-done', in_progress: 'is-active', pending: 'is-pending' };

// `[x]` done, `[ ]` to do; the task in progress is the bold one. `max` cuts a long list.
export function TodoList({ todos, max = Infinity }) {
  const shown = todos.slice(0, max);
  return (
    <ul className="todos">
      {shown.map((todo, index) => (
        <li key={index} className={`todo ${TODO_STATE[todo.status] ?? 'is-pending'}`}>
          <span className="todo-mark">{todo.status === 'completed' ? '[x]' : '[ ]'}</span> <span className="todo-text">{todo.content}</span>
        </li>
      ))}
      {todos.length > shown.length ? <li className="quiet">{t('todos.more', { n: todos.length - shown.length })}</li> : null}
    </ul>
  );
}

// `lines` are editDiff's: `-` for a line that goes, `+` for one that comes. A blank follows
// the sign, so a line that is itself a list item ("- 11:00") is not read as "--".
export function DiffLines({ lines }) {
  return (
    <div className="diff">
      {lines.map((line, index) => (
        <div key={index} className={`diff-line${line.sign === '+' ? ' is-add' : line.sign === '-' ? ' is-del' : ''}`}>
          {`${line.sign} ${line.text}`}
        </div>
      ))}
    </div>
  );
}
