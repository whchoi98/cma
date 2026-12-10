// The conversation, drawn the way a terminal coding agent prints it: `> ` before the
// user's input, `● ` before the agent's text and before each tool call, and the result of
// a call under `⎿`. Everything that comes from a tool or the user is put on the page as
// text; only the agent's text goes through Markdown.
import { memo, useState } from 'react';
import { labelParts, previewLines, searchResults } from './format.js';
import { getLang, t } from './i18n.js';
import { ExternalLink, Markdown } from './Markdown.jsx';
import { Picker } from './Picker.jsx';

const SHOWN_LINES = 3;
const SHOWN_RESULTS = 3;
const EXPANDED_LINES = 1000;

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

function ToolResult({ row, running, expanded, onToggle }) {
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
    <div className="row user">
      <span className="gutter" aria-hidden="true">
        &gt;
      </span>
      <div className="body">{row.text}</div>
    </div>
  );
});

const AgentRow = memo(function AgentRow({ row }) {
  return (
    <div className="row agent">
      <span className="gutter" aria-hidden="true">
        ●
      </span>
      <div className="body">
        <Markdown text={row.text} />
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
  const out = [];
  let next = 0;
  const local = (limit) => {
    for (; next < notes.length && notes[next].at <= limit; next += 1) {
      out.push(<LocalRow key={notes[next].id} note={notes[next]} onPick={onPick} onCancel={onCancel} lang={lang} />);
    }
  };
  state.rows.forEach((row, index) => {
    local(index);
    if (row.kind === 'user') out.push(<UserRow key={row.id} row={row} />);
    else if (row.kind === 'agent') out.push(<AgentRow key={row.id} row={row} />);
    else if (row.kind === 'tool') out.push(<ToolRow key={row.id} row={row} running={running} expandAll={expandAll} lang={lang} />);
    else out.push(<NoticeRow key={row.id} row={row} lang={lang} />);
  });
  local(Infinity);
  return (
    <div className="transcript" role="log">
      {out}
    </div>
  );
}
