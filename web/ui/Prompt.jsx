// The prompt box: `> ` and a text area that grows with its text. Enter sends, Shift+Enter
// breaks the line, the arrows walk through earlier input, and a leading `/` opens the list
// of commands and skills (Tab fills the name, Enter runs a command).
import { useEffect, useRef, useState } from 'react';
import { slashPrefix } from './commands.js';
import { t } from './i18n.js';
import { menuFor, promptKey } from './keys.js';

export function Prompt({ value, onChange, onSubmit, onStop, history, skills, hidden, running, inputRef, children }) {
  const [at, setAt] = useState(-1); // how far back in the history the box is; -1 is the draft
  const draft = useRef('');
  const [picked, setPicked] = useState(0);
  const prefix = slashPrefix(value);
  const menu = menuFor(value, skills, at, hidden);
  const index = Math.min(picked, Math.max(menu.length - 1, 0));
  const canStop = running && value.trim() === '';

  useEffect(() => setPicked(0), [prefix]);

  function apply(action) {
    if (action.type === 'send') {
      const text = action.text.trim();
      if (!text) return;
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
      { value, prefix, menu, index, at, history, draft: draft.current, before: value.slice(0, box.selectionStart), after: value.slice(box.selectionEnd) },
    );
    if (!action) return;
    event.preventDefault();
    apply(action);
  }

  // a click on an item does what Enter does on it
  const choose = (position) => apply(promptKey({ key: 'Enter' }, { value, prefix, menu, index: position, at, history, draft: draft.current, before: value, after: '' }));

  return (
    <div className="prompt">
      <div className="prompt-box">
        <span className="prompt-mark" aria-hidden="true">
          &gt;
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
          />
        </div>
        <button
          type="button"
          className="prompt-action"
          aria-label={canStop ? t('prompt.stop') : t('prompt.send')}
          disabled={!canStop && value.trim() === ''}
          onClick={() => (canStop ? onStop() : apply({ type: 'send', text: value }))}
        >
          {canStop ? '■' : '↵'}
        </button>
      </div>
      {menu.length > 0 ? (
        <ul id="prompt-menu" className="menu" role="listbox" aria-label={t('prompt.menu')}>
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
              <span className="menu-name">/{item.name}</span>
              <span className="menu-about">{item.descriptionKey ? t(item.descriptionKey) : item.description}</span>
            </li>
          ))}
        </ul>
      ) : (
        children
      )}
    </div>
  );
}
