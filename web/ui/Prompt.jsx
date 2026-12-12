// The prompt box: `> ` and a text area that grows with its text. Enter sends, Shift+Enter
// breaks the line, the arrows walk through earlier input, and a leading `/` opens the list
// of commands and skills (Tab fills the name, Enter runs a command). A leading `!` is bash
// mode, an `@` lists the files of the session, and images or files come in through the
// button, the clipboard or a drop.
import { useEffect, useRef, useState } from 'react';
import { slashPrefix } from './commands.js';
import { t } from './i18n.js';
import { mentionPrefix, menuFor, promptKey } from './keys.js';

// `files` are the files of the session for the `@` list (null while unknown). `attachments`
// are what goes with the next message: `{ id, label, name }`; `onAttach(fileList)` takes
// new ones and `onRemove(id)` drops one. Without `onAttach` nothing can be attached.
export function Prompt({ value, onChange, onSubmit, onStop, history, skills, hidden, running, inputRef, files = null, attachments = [], onAttach, onRemove, children }) {
  const [at, setAt] = useState(-1); // how far back in the history the box is; -1 is the draft
  const draft = useRef('');
  const [picked, setPicked] = useState(0);
  const [dropping, setDropping] = useState(false);
  const chooser = useRef(null);
  const prefix = slashPrefix(value);
  const mention = prefix === null ? mentionPrefix(value) : null;
  const menu = menuFor(value, skills, at, hidden, files);
  const index = Math.min(picked, Math.max(menu.length - 1, 0));
  const canStop = running && value.trim() === '' && attachments.length === 0;
  const canSend = value.trim() !== '' || attachments.length > 0;
  const bash = value.startsWith('!');

  useEffect(() => setPicked(0), [prefix, mention]);

  function apply(action) {
    if (action.type === 'send') {
      const text = action.text.trim();
      if (!text && attachments.length === 0) return; // images alone are a message
      setAt(-1);
      onSubmit(text);
    } else if (action.type === 'fill') {
      setAt(-1);
      onChange(action.text);
      inputRef.current?.focus();
    } else if (action.type === 'menu') {
      setPicked(action.index);
    } else {
      if (at < 0) draft.current = value;
      setAt(action.at);
      onChange(action.text);
    }
  }

  function onKeyDown(event) {
    const box = event.currentTarget;
    const action = promptKey(
      { key: event.key, shiftKey: event.shiftKey, composing: event.nativeEvent.isComposing || event.keyCode === 229 },
      { value, prefix, mention, menu, index, at, history, draft: draft.current, before: value.slice(0, box.selectionStart), after: value.slice(box.selectionEnd) },
    );
    if (!action) return;
    event.preventDefault();
    apply(action);
  }

  // a click on an item does what Enter does on it
  const choose = (position) => apply(promptKey({ key: 'Enter' }, { value, prefix, mention, menu, index: position, at, history, draft: draft.current, before: value, after: '' }));

  const hasFiles = (transfer) => Array.from(transfer?.types ?? []).includes('Files');
  const drop = onAttach
    ? {
        onDragOver(event) {
          if (!hasFiles(event.dataTransfer)) return;
          event.preventDefault(); // without this the browser opens the file
          setDropping(true);
        },
        onDragLeave(event) {
          // moving onto the text area inside the box is not leaving the box
          if (!event.currentTarget.contains(event.relatedTarget)) setDropping(false);
        },
        onDrop(event) {
          if (!hasFiles(event.dataTransfer)) return;
          event.preventDefault();
          setDropping(false);
          onAttach(event.dataTransfer.files);
        },
      }
    : {};

  return (
    <div className="prompt">
      {attachments.length > 0 ? (
        <ul className="attachments">
          {attachments.map((item) => (
            <li key={item.id}>
              {item.label}
              <button type="button" className="attachment-remove" aria-label={t('attach.remove', { name: item.name })} onClick={() => onRemove?.(item.id)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {dropping ? <div className="prompt-drop">{t('attach.drop')}</div> : null}
      <div className={`prompt-box${bash ? ' is-bash' : ''}${dropping ? ' is-drop' : ''}`} {...drop}>
        <span className="prompt-mark" aria-hidden="true">
          {bash ? '!' : '>'}
        </span>
        <div className="grow" data-value={value}>
          <textarea
            ref={inputRef}
            rows={1}
            value={value}
            aria-label={t('prompt.label')}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={menu.length > 0}
            aria-controls="prompt-menu"
            aria-activedescendant={menu.length > 0 ? `prompt-option-${index}` : undefined}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="send"
            onChange={(event) => {
              setAt(-1); // edited text is a new draft
              onChange(event.target.value);
            }}
            onKeyDown={onKeyDown}
            onPaste={(event) => {
              // a picture or a file on the clipboard is attached; text is pasted as text
              const pasted = event.clipboardData?.files;
              if (!onAttach || !pasted || pasted.length === 0) return;
              event.preventDefault();
              onAttach(pasted);
            }}
          />
        </div>
        {onAttach ? (
          <>
            <button type="button" className="prompt-action" aria-label={t('prompt.attach')} title={t('prompt.attach')} onClick={() => chooser.current?.click()}>
              +
            </button>
            <input
              ref={chooser}
              type="file"
              multiple
              hidden
              tabIndex={-1}
              onChange={(event) => {
                if (event.target.files.length > 0) onAttach(event.target.files);
                event.target.value = ''; // the same file can be picked again
              }}
            />
          </>
        ) : null}
        <button
          type="button"
          className="prompt-action"
          aria-label={canStop ? t('prompt.stop') : t('prompt.send')}
          disabled={!canStop && !canSend}
          onClick={() => (canStop ? onStop() : apply({ type: 'send', text: value }))}
        >
          {canStop ? '■' : '↵'}
        </button>
      </div>
      {menu.length > 0 ? (
        <ul id="prompt-menu" className="menu" role="listbox" aria-label={t(mention === null ? 'prompt.menu' : 'prompt.files')}>
          {menu.map((item, position) => (
            <li
              key={item.name}
              id={`prompt-option-${position}`}
              role="option"
              aria-selected={position === index}
              className={position === index ? 'is-active' : undefined}
              onMouseDown={(event) => {
                event.preventDefault(); // the text area keeps the focus
                choose(position);
              }}
            >
              <span className="menu-name">{item.path ? `@${item.name}` : `/${item.name}`}</span>
              <span className="menu-about">{item.path ?? (item.descriptionKey ? t(item.descriptionKey) : item.description)}</span>
            </li>
          ))}
        </ul>
      ) : (
        children
      )}
    </div>
  );
}
