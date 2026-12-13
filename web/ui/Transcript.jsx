// The conversation, drawn the way a terminal coding agent prints it: `> ` before the
// user's input (`! ` before a line of bash mode), `● ` before the agent's text and before
// each tool call, and the result of a call under `⎿`. Everything that comes from a tool or
// the user is put on the page as text; only the agent's text, a plan included, goes through
// Markdown.
import { memo, useEffect, useRef, useState } from 'react';
import { PLAN, QUESTION, TODO, parseAnswers, planOutcome, questionsOf, todosOf } from './custom.js';
import { editDiff, fileSummary, labelParts, memoryView, previewLines, searchResults } from './format.js';
import { getLang, t } from './i18n.js';
import { DiffLines, TodoList } from './Lists.jsx';
import { ExternalLink, Markdown } from './Markdown.jsx';
import { Picker } from './Picker.jsx';

const SHOWN_LINES = 3;
const SHOWN_RESULTS = 3;
const SHOWN_DIFF = 8;
const EXPANDED_LINES = 1000;
const COPIED_MS = 2000;
const COPY_LABEL = { idle: 'copy.button', done: 'copy.button.done', failed: 'copy.button.failed' };

export function StartBox({ model }) {
  return (
    <section className="start">
      <p className="start-line">
        <b>CMA Desk</b>
        <span>{t('start.tagline')}</span>
      </p>
      <p className="start-line start-meta">
        <span>{t('start.help')}</span>
        {model ? <span>{t('start.model', { model })}</span> : null}
        <span>{t('start.cwd')}</span>
      </p>
    </section>
  );
}

export function SignIn() {
  return (
    <section className="signin">
      <p>{t('signin.title')}</p>
      <p>
        <span className="pointer" aria-hidden="true">
          ❯{' '}
        </span>
        <a className="choice" href="/auth/login">
          {t('signin.action')}
        </a>
      </p>
    </section>
  );
}

// `⎿` and what stands after it. The corner is drawn by the stylesheet (the fixed-width
// font has no such character); the character stays in the text for copying.
function Under({ children }) {
  return (
    <div className="under">
      <span className="elbow" aria-hidden="true">
        ⎿
      </span>
      <div className="under-body">{children}</div>
    </div>
  );
}

function More({ expanded, onToggle, label }) {
  return (
    <button type="button" className="more" aria-expanded={expanded} title={t('tool.toggle')} onClick={onToggle}>
      {label}
    </button>
  );
}

function SearchResults({ found, expanded, onToggle }) {
  const shown = expanded ? found : found.slice(0, SHOWN_RESULTS);
  const hidden = found.length - shown.length;
  return (
    <>
      <div>{found.length === 0 ? t('tool.noResults') : found.length === 1 ? t('tool.result') : t('tool.results', { n: found.length })}</div>
      {shown.length > 0 ? (
        <ul className="results">
          {shown.map((item, index) => (
            <li key={index}>
              <ExternalLink className="result-title" href={item.url}>
                {item.title}
              </ExternalLink>{' '}
              <span className="result-url">{item.url}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? <More expanded={false} onToggle={onToggle} label={t('tool.moreResults', { n: hidden })} /> : null}
    </>
  );
}

function Output({ text, expanded, onToggle }) {
  const { lines, more } = previewLines(text, expanded ? EXPANDED_LINES : SHOWN_LINES);
  if (lines.length === 0) return <div className="quiet">{t('tool.noOutput')}</div>;
  return (
    <>
      <pre className="out">{lines.join('\n')}</pre>
      {more > 0 && !expanded ? <More expanded={false} onToggle={onToggle} label={t('tool.more', { n: more })} /> : null}
      {more > 0 && expanded ? <div className="quiet">{t('tool.cut', { n: more })}</div> : null}
    </>
  );
}

function toolState(row, running) {
  if (row.result?.isError) return 'is-error';
  if (row.denied) return 'is-denied';
  if (row.settled) return 'is-done';
  if (row.asking) return 'is-asking';
  return running ? 'is-running' : 'is-idle';
}

// The lines of a change (editDiff's), cut to a few until expanded.
function Diff({ lines, expanded, onToggle }) {
  const shown = expanded ? lines.slice(0, EXPANDED_LINES) : lines.slice(0, SHOWN_DIFF);
  return (
    <>
      {shown.length > 0 ? <DiffLines lines={shown} /> : null}
      {lines.length > shown.length ? <More expanded={false} onToggle={onToggle} label={t(expanded ? 'tool.cut' : 'tool.more', { n: lines.length - shown.length })} /> : null}
    </>
  );
}

// Under a write, an edit or a read that worked: what it did in one line, then the content
// written, the lines changed, or (expanded only) the text read. The tool's own result line
// says less than the call's input does.
function FileResult({ row, summary, expanded, onToggle }) {
  const line = t(summary.key, summary.vars);
  if (row.key === 'edit') {
    return (
      <>
        <div>{line}</div>
        <Diff lines={editDiff(row.input.old_string, row.input.new_string).lines} expanded={expanded} onToggle={onToggle} />
      </>
    );
  }
  if (row.key === 'write') {
    return (
      <>
        <div>{line}</div>
        {typeof row.input.content === 'string' && row.input.content !== '' ? <Output text={row.input.content} expanded={expanded} onToggle={onToggle} /> : null}
      </>
    );
  }
  return (
    <>
      <More expanded={expanded} onToggle={onToggle} label={line} />
      {expanded ? <Output text={row.result.text} expanded onToggle={onToggle} /> : null}
    </>
  );
}

// Under a finished call of a memory tool (format.js memoryView): what it did in one line,
// then the text saved, the lines changed, the entries found, or (expanded only) the text
// read. A view without such a line is what the service said, as plain output.
function MemoryResult({ view, expanded, onToggle }) {
  if (!view.key) return <Output text={view.text} expanded={expanded} onToggle={onToggle} />;
  const line = t(view.key, view.vars);
  if (view.fold) {
    return (
      <>
        <More expanded={expanded} onToggle={onToggle} label={line} />
        {expanded ? <Output text={view.text} expanded onToggle={onToggle} /> : null}
      </>
    );
  }
  return (
    <>
      <div>{line}</div>
      {view.lines ? <Diff lines={view.lines} expanded={expanded} onToggle={onToggle} /> : null}
      {view.text ? <Output text={view.text} expanded={expanded} onToggle={onToggle} /> : null}
    </>
  );
}

function ToolResult({ row, running, expanded, onToggle }) {
  const memory = memoryView(row);
  if (memory) {
    return (
      <Under>
        <MemoryResult view={memory} expanded={expanded} onToggle={onToggle} />
      </Under>
    );
  }
  const summary = fileSummary(row);
  if (summary) {
    return (
      <Under>
        <FileResult row={row} summary={summary} expanded={expanded} onToggle={onToggle} />
      </Under>
    );
  }
  if (row.result) {
    const found = row.key === 'mcp:web' && !row.result.isError ? searchResults(row.result.text) : null;
    return <Under>{found ? <SearchResults found={found} expanded={expanded} onToggle={onToggle} /> : <Output text={row.result.text} expanded={expanded} onToggle={onToggle} />}</Under>;
  }
  if (row.denied) return <Under>{t('tool.denied')}</Under>;
  if (row.asking) return <Under><span className="quiet">{t('tool.waiting')}</span></Under>;
  if (!row.settled && running) return <Under><span className="quiet">{t('tool.running')}</span></Under>;
  return null;
}

const ToolRow = memo(function ToolRow({ row, running, expandAll }) {
  const [open, setOpen] = useState(false);
  const [name, args] = labelParts(row.label);
  return (
    <div className={`row tool ${toolState(row, running)}`}>
      <span className="gutter" aria-hidden="true">
        ●
      </span>
      <div className="body">
        <div className="tool-label">
          <b>{name}</b>
          {args}
        </div>
        <ToolResult row={row} running={running} expanded={expandAll || open} onToggle={() => setOpen((value) => !value)} />
      </div>
    </div>
  );
});

const UserRow = memo(function UserRow({ row }) {
  return (
    <div className={`row user${row.bash ? ' is-bash' : ''}`}>
      <span className="gutter" aria-hidden="true">
        {row.bash ? '!' : '>'}
      </span>
      <div className="body">
        {row.text}
        {row.images > 0 ? <div className="user-images">{t('user.images', { n: row.images })}</div> : null}
      </div>
    </div>
  );
});

// What each question of the call asked and what the user answered. The options stay in
// the dialog; the sentence the server wrote around the answers is for the agent.
function Answers({ row }) {
  const answers = row.result && !row.result.isError ? parseAnswers(row.result.text) : null;
  return (
    <>
      {questionsOf(row.input).map((item, index) => (
        <div key={index} className="qa">
          <div className="qa-question">{item.question}</div>
          {answers ? <div className="qa-answer">{(answers.find((answer) => answer.question === item.question) ?? answers[index])?.answer ?? ''}</div> : null}
        </div>
      ))}
      {answers ? null : <div className="quiet">{t(row.settled ? 'question.cancelled' : 'question.waiting')}</div>}
    </>
  );
}

// While the plan waits for approval it is in the dialog; the row shows it once it is decided.
function PlanBody({ row }) {
  const outcome = planOutcome(row.result);
  return (
    <>
      {outcome || row.settled ? (
        <div className="plan-box">
          <Markdown text={String(row.input?.plan ?? '')} />
        </div>
      ) : null}
      {outcome ? (
        <div className={`plan-outcome ${outcome.approved ? 'is-ok' : 'is-no'}`}>{t(outcome.approved ? 'plan.approved' : 'plan.rejected')}</div>
      ) : (
        <div className="quiet">{t(row.settled ? 'plan.rejected' : 'plan.waiting')}</div>
      )}
      {outcome?.feedback ? <div className="plan-feedback">{outcome.feedback}</div> : null}
    </>
  );
}

// A row that ended without a result was cut off by an interrupt.
function customState(row) {
  if (row.result?.isError) return 'is-error';
  if (row.settled) return row.result ? 'is-done' : 'is-denied';
  return row.name === TODO ? 'is-idle' : 'is-asking';
}

const CUSTOM = {
  [TODO]: { title: 'todos.title', body: (row) => <TodoList todos={todosOf(row.input)} /> },
  [QUESTION]: { title: 'question.title', body: (row) => <Answers row={row} /> },
  [PLAN]: { title: 'plan.title', body: (row) => <PlanBody row={row} /> },
};

// A call of a custom tool: the task list, a question, a plan. The result the server sent
// is never printed: it is a sentence for the agent.
const CustomRow = memo(function CustomRow({ row }) {
  const kind = Object.hasOwn(CUSTOM, row.name) ? CUSTOM[row.name] : null;
  return (
    <div className={`row tool custom ${customState(row)}`}>
      <span className="gutter" aria-hidden="true">
        ●
      </span>
      <div className="body">
        <div className="tool-label">
          <b>{kind ? t(kind.title) : row.name}</b>
        </div>
        {kind ? <Under>{kind.body(row)}</Under> : null}
      </div>
    </div>
  );
});

// The button under an answer. It copies the answer as the agent wrote it (the Markdown, as
// `/copy` does for the last answer) and says for a moment whether that worked. A browser
// that has no clipboard for the page (an address that is not https) throws, which is a
// failure like any other.
function CopyButton({ text }) {
  const [outcome, setOutcome] = useState('idle');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    let next = 'done';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      next = 'failed';
    }
    clearTimeout(timer.current);
    setOutcome(next);
    timer.current = setTimeout(() => setOutcome('idle'), COPIED_MS);
  };
  return (
    <button type="button" className={outcome === 'idle' ? 'copy' : `copy is-${outcome}`} title={t('copy.button.title')} onClick={copy}>
      {t(COPY_LABEL[outcome])}
    </button>
  );
}

// An answer can be copied once all of it is there. `last` marks the answer a turn ended
// with: its button shows without a pointer on it.
const AgentRow = memo(function AgentRow({ row, last }) {
  return (
    <div className={last ? 'row agent is-last' : 'row agent'}>
      <span className="gutter" aria-hidden="true">
        ●
      </span>
      <div className="body">
        <Markdown text={row.text} />
        {row.text && !row.streaming ? <CopyButton text={row.text} /> : null}
      </div>
    </div>
  );
});

const NoticeRow = memo(function NoticeRow({ row }) {
  return (
    <div className={`row notice is-${row.level}`}>
      <span className="gutter" aria-hidden="true" />
      <div className="body">
        <Under>
          <div>{t(row.textKey)}</div>
          {row.detail ? <div className="quiet">{row.detail}</div> : null}
        </Under>
      </div>
    </div>
  );
});

function Blocks({ blocks }) {
  return blocks.map((block, index) => {
    if (block.type === 'heading') return <div key={index} className="note-heading">{block.text}</div>;
    if (block.type === 'todos') return <TodoList key={index} todos={block.todos} />;
    if (block.type === 'table') {
      return (
        <dl key={index} className="note-table">
          {block.rows.map(([left, right], position) => (
            <div key={position} className="note-pair">
              <dt>{left}</dt>
              <dd>{right}</dd>
            </div>
          ))}
        </dl>
      );
    }
    return <div key={index} className={block.level === 'error' ? 'note-error' : undefined}>{block.text}</div>;
  });
}

// What a local command printed: the command as the user typed it, and its output under `⎿`.
// It never went to the agent. A note may end in a list to pick from.
const LocalRow = memo(function LocalRow({ note, onPick, onCancel }) {
  return (
    <div className="row local">
      <span className="gutter" aria-hidden="true">
        &gt;
      </span>
      <div className="body">
        <div className="local-input">{note.input}</div>
        <Under>
          <Blocks blocks={note.blocks} />
          {note.picker ? <Picker options={note.picker.options} label={note.input} onPick={(option) => onPick(note, option)} onCancel={() => onCancel(note)} /> : null}
        </Under>
      </div>
    </div>
  );
});

// `notes` are the outputs of local commands, each placed before the row it was printed at
// (`at` is the number of rows the conversation had then). `lang` is passed down so that
// rows are drawn again when the language changes.
export function Transcript({ state, expandAll = false, notes = [], onPick, onCancel }) {
  const running = state.status === 'running';
  const lang = getLang();
  // the answer a turn ended with: the last row, once the agent has stopped. An answer that
  // a tool call or a notice follows is a sentence on the way, and is not marked.
  const end = running ? null : state.rows.at(-1);
  const lastAnswerId = end?.kind === 'agent' && end.text ? end.id : null;
  const out = [];
  let next = 0;
  const local = (limit) => {
    for (; next < notes.length && notes[next].at <= limit; next += 1) {
      out.push(<LocalRow key={notes[next].id} note={notes[next]} onPick={onPick} onCancel={onCancel} lang={lang} />);
    }
  };
  state.rows.forEach((row, index) => {
    local(index);
    if (row.kind === 'user') out.push(<UserRow key={row.id} row={row} lang={lang} />);
    else if (row.kind === 'agent') out.push(<AgentRow key={row.id} row={row} last={row.id === lastAnswerId} lang={lang} />);
    else if (row.kind === 'tool') out.push(<ToolRow key={row.id} row={row} running={running} expandAll={expandAll} lang={lang} />);
    else if (row.kind === 'custom') out.push(<CustomRow key={row.id} row={row} lang={lang} />);
    else out.push(<NoticeRow key={row.id} row={row} lang={lang} />);
  });
  local(Infinity);
  return (
    <div className="transcript" role="log">
      {out}
    </div>
  );
}
