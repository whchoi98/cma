// What the agent remembers for this user across sessions (the /memory command), where the
// prompt stands: the list of memories, one memory in an editor, and a question before
// anything is deleted. The state and its checks are in memory.js; this file draws them and
// makes the requests.
import { useEffect, useReducer, useRef } from 'react';
import * as api from './api.js';
import { formatBytes } from './attach.js';
import { t } from './i18n.js';
import { ADD, CLEAR, CLOSE, MAX_BYTES, byteLength, contentProblem, initialMemory, loading, memoryOptions, pathProblem, reduceMemory, stamp } from './memory.js';
import { Picker } from './Picker.jsx';

const YES = 'yes';
const NO = 'no';
const number = (value) => value.toLocaleString('en-US');

// Before a delete. Cancel is the first choice, so Enter alone deletes nothing.
function Confirm({ state, on }) {
  const clearing = state.confirm === 'clear';
  const question = clearing ? t('memory.clearAsk') : t('memory.deleteAsk', { path: state.item?.path ?? '' });
  const options = [
    { value: NO, label: t('memory.keep') },
    { value: YES, label: t(clearing ? 'memory.clear' : 'memory.delete') },
  ];
  return (
    <>
      <div className="ask-question">{question}</div>
      {state.busy ? <div className="picker-hint">{t('memory.working')}</div> : <Picker options={options} label={question} onPick={(option) => (option.value === YES ? on.confirm() : on.back())} onCancel={on.back} />}
    </>
  );
}

// What went wrong, by the key of its string.
function Problem({ problem }) {
  return problem ? (
    <div className="note-error" role="alert">
      {t(problem)}
    </div>
  ) : null;
}

function List({ state, on }) {
  const options = memoryOptions(state, t);
  return (
    <>
      <div className="quiet">{t('memory.about')}</div>
      {state.notice ? <div role="status">{t(state.notice.key, state.notice.vars)}</div> : null}
      <Problem problem={state.problem ?? state.failed} />
      {loading(state) ? <div className="quiet">{t('memory.loading')}</div> : null}
      {state.memories?.length === 0 ? <div className="quiet">{t('memory.empty')}</div> : null}
      {state.confirm ? (
        <Confirm state={state} on={on} />
      ) : (
        <>
          {/* a list of another length is another list: the pointer starts at its top again */}
          <div className="memory-list">
            <Picker key={options.length} options={options} label={t('memory.title')} hint={false} onPick={on.pick} onCancel={on.close} />
          </div>
          <div className="picker-hint">{t(state.busy ? 'memory.working' : 'memory.listHint')}</div>
        </>
      )}
    </>
  );
}

// One memory: its text in a text area that grows with it. A saved memory keeps its path;
// a new one is given a path first.
function Editor({ state, on }) {
  const creating = !state.item;
  const path = useRef(null);
  const area = useRef(null);

  useEffect(() => {
    (creating ? path : area).current?.focus();
  }, [state.item?.id]);

  // The keys of the editor, wherever the focus is inside it (a button that was clicked
  // keeps it). The question before a delete has its own keys and stops them there.
  function onKeyDown(event) {
    // Enter that ends a Hangul syllable belongs to the input method
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) on.save();
    else if (event.key === 'Enter' && event.target === path.current) area.current?.focus();
    else if (event.key === 'Escape') on.back();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div onKeyDown={onKeyDown}>
      {creating ? (
        <label className="memory-path">
          <span>{t('memory.pathLabel')}</span>
          <input
            ref={path}
            type="text"
            value={state.path}
            placeholder="/user/preferences.md"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(event) => on.type('path', event.target.value)}
          />
        </label>
      ) : (
        <div className="quiet">{[formatBytes(Number(state.item.size) || 0), t('memory.changedAt', { when: stamp(state.item.updatedAt) })].join(', ')}</div>
      )}
      <div className="grow memory-text" data-value={state.text}>
        <textarea ref={area} value={state.text} aria-label={t('memory.textLabel')} spellCheck={false} onChange={(event) => on.type('text', event.target.value)} />
      </div>
      <div className="quiet">{t('memory.size', { n: number(byteLength(state.text)), max: number(MAX_BYTES) })}</div>
      <div className="quiet">{t('memory.firstLine')}</div>
      {/* a read of the list that failed is the list's to say */}
      <Problem problem={state.problem} />
      {state.confirm ? (
        <Confirm state={state} on={on} />
      ) : (
        <>
          <div className="memory-actions">
            {/* marked as off while a request runs, not disabled: a disabled button drops the
                focus to the page, and the keys of the editor with it */}
            <button type="button" className="text-button" aria-disabled={state.busy || undefined} onClick={on.save}>
              {t('memory.save')}
            </button>
            {state.problem === 'memory.changed' ? (
              <button type="button" className="text-button" aria-disabled={state.busy || undefined} onClick={on.reload}>
                {t('memory.reload')}
              </button>
            ) : null}
            {creating ? null : (
              <button type="button" className="text-button is-danger" aria-disabled={state.busy || undefined} onClick={() => on.ask('delete')}>
                {t('memory.delete')}
              </button>
            )}
            <button type="button" className="text-button" onClick={on.back}>
              {t('memory.back')}
            </button>
          </div>
          <div className="picker-hint">{t(state.busy ? 'memory.working' : 'memory.editHint')}</div>
        </>
      )}
    </div>
  );
}

// The dialog as its state says. `on` holds what the user can do: pick(option),
// type(field, value), save(), ask(what), confirm(), back(), reload(), close().
export function MemoryPanel({ state, on }) {
  const editing = state.view === 'edit';
  return (
    <div className="ask memory" role="dialog" aria-label={t('memory.title')}>
      <div className="ask-title">{editing ? (state.item ? state.item.path : t('memory.add')) : t('memory.title')}</div>
      {editing ? <Editor state={state} on={on} /> : <List state={state} on={on} />}
    </div>
  );
}

// `onClose({ count })` gets how many memories the store held when the dialog closed, or
// null when the list was never read.
export function MemoryDialog({ onClose }) {
  const [state, dispatch] = useReducer(reduceMemory, initialMemory);
  const now = useRef(state);
  now.current = state;
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  // an answer that arrives after the dialog closed has nowhere to go
  const tell = (action) => {
    if (open.current) dispatch(action);
  };

  // Reads the list. It is read again after every change, with what the change did.
  async function load(notice) {
    try {
      const { memories } = await api.listMemories();
      tell({ type: 'listed', memories: Array.isArray(memories) ? memories : [], notice });
    } catch (error) {
      tell({ type: 'list-failed', code: error.code });
    }
  }
  useEffect(() => {
    load();
  }, []);

  // One request at a time; a refusal is told where the user is. A memory that is gone is
  // not what the list shows any more, so the list is read again with that refusal.
  async function attempt(work) {
    if (now.current.busy) return;
    dispatch({ type: 'working' });
    try {
      await work();
    } catch (error) {
      const memories = error.code === 'not_found' ? await api.listMemories().then((answer) => answer.memories, () => null) : null;
      tell({ type: 'failed', code: error.code, memories });
    }
  }

  // `answer` is `opened` for a row of the list and `reloaded` for the memory in the editor
  const read = (id, answer) => attempt(async () => tell({ type: answer, memory: await api.getMemory(id) }));
  const close = () => onClose({ count: now.current.memories ? now.current.memories.length : null });

  const on = {
    pick(option) {
      if (option.value === CLOSE) close();
      else if (option.value === ADD) dispatch({ type: 'new' });
      else if (option.value === CLEAR) dispatch({ type: 'ask', what: 'clear' });
      else read(option.value, 'opened');
    },
    type: (field, value) => dispatch({ type: 'typed', field, value }),
    save() {
      const { busy, item, path, text } = now.current;
      if (busy) return undefined;
      const problem = (item ? null : pathProblem(path)) ?? contentProblem(text);
      if (problem) return dispatch({ type: 'refused', problem });
      return attempt(async () => {
        // the hash is of the text this edit started from: a change made since is refused (409)
        const saved = item ? await api.updateMemory(item.id, { content: text, sha: item.sha }) : await api.createMemory({ path, content: text });
        await load({ key: 'memory.saved', vars: { path: saved?.path ?? item?.path ?? path } });
      });
    },
    ask: (what) => dispatch({ type: 'ask', what }),
    confirm() {
      const { confirm, item } = now.current;
      if (confirm === 'clear') {
        attempt(async () => {
          await api.clearMemory();
          await load({ key: 'memory.cleared' });
        });
      } else if (confirm === 'delete' && item) {
        attempt(async () => {
          await api.deleteMemory(item.id);
          await load({ key: 'tool.memoryDeleted', vars: { path: item.path } });
        });
      }
    },
    back: () => dispatch({ type: 'back' }),
    reload: () => now.current.item && read(now.current.item.id, 'reloaded'),
    close,
  };

  // Esc when the focus is nowhere (a click on the page took it from the list): the key is
  // still for the dialog, and not for the page, where it would interrupt the agent.
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      const focus = document.activeElement;
      if (focus && focus !== document.body) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (now.current.view === 'list' && !now.current.confirm) close();
      else dispatch({ type: 'back' });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return <MemoryPanel state={state} on={on} />;
}
