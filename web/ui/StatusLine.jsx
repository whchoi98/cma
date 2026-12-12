// The line above the prompt while the agent works: `✶ Working… (12s · 148 tokens · esc to
// interrupt)`. It also says when the stream is being opened again, and while the agent
// works its task list stands under the line. The seconds tick here; what the line says is
// decided in progress.js.
import { useEffect, useState } from 'react';
import { todoCounts } from './custom.js';
import { t } from './i18n.js';
import { TodoList } from './Lists.jsx';
import { progressLine } from './progress.js';

const MAX_TODOS = 10;

// `quiet` is a ref to the time the last frame arrived.
export function StatusLine({ state, link, quiet }) {
  const [, setTick] = useState(0);
  const shown = state.status === 'running' || link === 'reconnecting' || link === 'offline';

  useEffect(() => {
    if (!shown) return undefined;
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => clearInterval(timer);
  }, [shown]);

  const line = progressLine({ state, link, now: Date.now(), lastFrameAt: quiet.current });
  if (!line) return null;
  const todos = state.status === 'running' ? (state.todos ?? []) : [];
  return (
    <div className="status-line">
      <span className="status-mark" aria-hidden="true">
        ✶
      </span>
      <div>
        {/* only the words are a live region: the seconds would be read out every second */}
        <span role="status">{line.text}</span>
        {line.detail ? <span className="quiet"> ({line.detail})</span> : null}
        {line.note ? <div className="quiet">{line.note}</div> : null}
        {todos.length > 0 ? (
          <div className="status-todos" aria-label={t('todos.label')}>
            <TodoList todos={todos} max={MAX_TODOS} />
            <div className="quiet">{t('todos.progress', todoCounts(todos))}</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
