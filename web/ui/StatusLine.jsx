// The line above the prompt while the agent works: `✶ Working… (12s · 148 tokens · esc to
// interrupt)`. It also says when the stream is being opened again. The seconds tick here;
// what the line says is decided in progress.js.
import { useEffect, useState } from 'react';
import { progressLine } from './progress.js';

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
      </div>
    </div>
  );
}
