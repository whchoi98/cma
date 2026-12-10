// The question before a tool call that needs the user's yes: what would run, then the
// choices to pick with 1, 2, 3, the arrows and Enter. `No` (or Esc) opens a line for what
// the agent should do differently; Enter sends it, Esc goes back to the choices.
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n.js';
import { Picker } from './Picker.jsx';
import { dialogBody, dialogTitle, toolName } from './permission.js';

function Reason({ onSend, onBack }) {
  const [text, setText] = useState('');
  const input = useRef(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  function onKeyDown(event) {
    // Enter that ends a Hangul syllable belongs to the input method
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') onSend(text);
    else if (event.key === 'Escape') onBack();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <>
      <div className="ask-reason">
        <span aria-hidden="true">&gt;</span>
        <input
          ref={input}
          type="text"
          value={text}
          aria-label={t('permission.reason')}
          placeholder={t('permission.reason')}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="send"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="picker-hint">{t('permission.reasonHint')}</div>
    </>
  );
}

// `onChoice(choice, denyMessage)`: 1 yes, 2 yes and don't ask again, 3 no. A tool that
// cannot be remembered gets no second choice.
export function PermissionDialog({ pending, canRemember, onChoice }) {
  const [refusing, setRefusing] = useState(false);
  const title = dialogTitle(pending);
  const options = [
    { value: 1, label: t('permission.yes') },
    ...(canRemember ? [{ value: 2, label: t('permission.remember', { tool: toolName(pending) }) }] : []),
    { value: 3, label: t('permission.no') },
  ];

  return (
    <div className="ask" role="dialog" aria-label={title}>
      <div className="ask-title">{title}</div>
      <pre className="ask-call">{dialogBody(pending)}</pre>
      <div>{t('permission.proceed')}</div>
      {refusing ? (
        <Reason onSend={(text) => onChoice(3, text)} onBack={() => setRefusing(false)} />
      ) : (
        <Picker
          options={options}
          label={t('permission.proceed')}
          hint={false}
          onPick={(option) => (option.value === 3 ? setRefusing(true) : onChoice(option.value))}
          onCancel={() => setRefusing(true)}
        />
      )}
    </div>
  );
}
