// The words of the progress line above the prompt: what the agent is doing, for how long,
// and how to stop it. A pure function of the state, the stream's condition and the clock.
import { activeTodo } from './custom.js';
import { labelParts } from './format.js';
import { t } from './i18n.js';

const QUIET_MS = 15_000; // no event for this long on a cold container: say what the wait is
const CONTAINER_IDLE_MS = 900_000; // AgentCore Runtime replaces a tool container idle this long

// `12s`, then `1m 12s`. Never negative: the start comes from the server's clock.
export function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export const formatTokens = (count) => (count < 1000 ? String(count) : `${(count / 1000).toFixed(1)}k`);

// `link` is the stream's condition (`connected`, `reconnecting`, `offline`, or null when no
// session is open), `lastFrameAt` when the last frame arrived by the browser's clock.
// Null when there is nothing to say, else { text, detail, note }.
export function progressLine({ state, link, now, lastFrameAt }) {
  if (link === 'offline') return { text: t('progress.offline'), detail: '', note: null };
  if (link === 'reconnecting') return { text: t('progress.reconnecting'), detail: '', note: null };
  if (state.status !== 'running') return null;

  // the task the agent marked as in progress says more than the name of a tool
  const todo = activeTodo(state.todos ?? []);
  const tool = state.rows.findLast((row) => row.kind === 'tool' && !row.settled && !row.asking && !row.denied);
  let text = t('progress.working');
  if (todo) text = `${todo.activeForm}…`;
  else if (tool) text = t('progress.running', { tool: labelParts(tool.label)[0] });
  else if (state.lastType === 'agent.thinking') text = t('progress.thinking');

  const parts = [];
  if (state.turnStartedAt !== null) parts.push(formatElapsed(now - state.turnStartedAt));
  if (state.turnTokens > 0) parts.push(t('progress.tokens', { n: formatTokens(state.turnTokens) }));
  parts.push(t('progress.interrupt'));

  // The first tool call of a session, or of a session that rested, waits for a container.
  const cold = state.lastToolAt === null || now - state.lastToolAt >= CONTAINER_IDLE_MS;
  const quiet = lastFrameAt !== null && now - lastFrameAt > QUIET_MS;
  return { text, detail: parts.join(' · '), note: cold && quiet ? t('progress.container') : null };
}
