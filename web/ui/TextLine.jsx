// One line of text to type inside a dialog: Enter sends it, Esc goes back to the choices.
// It takes the focus when it appears.
import { useEffect, useRef, useState } from 'react';

export function TextLine({ label, hint, onSend, onBack }) {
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
          aria-label={label}
          placeholder={label}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="send"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="picker-hint">{hint}</div>
    </>
  );
}
