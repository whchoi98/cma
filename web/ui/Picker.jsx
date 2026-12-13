// A list to pick one item from with the keyboard, drawn the way a terminal draws it: `❯`
// before the item the arrows are on. Up and down move, Enter picks, a digit picks that
// item, Esc cancels. It takes the focus when it appears, and the item the arrows move to is
// brought into sight when the list scrolls in a box. `hint` is the line of keys under it.
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n.js';

export function Picker({ options, onPick, onCancel, label, hint = true }) {
  const [active, setActive] = useState(0);
  const box = useRef(null);

  useEffect(() => {
    box.current?.focus();
  }, []);

  // not when the list appears: the page decides then where it stands
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) box.current?.querySelector('.option.is-active')?.scrollIntoView({ block: 'nearest' });
    moved.current = true;
  }, [active]);

  function onKeyDown(event) {
    if (event.nativeEvent.isComposing) return;
    const digit = /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : -1;
    if (event.key === 'ArrowDown') setActive((active + 1) % options.length);
    else if (event.key === 'ArrowUp') setActive((active + options.length - 1) % options.length);
    else if (event.key === 'Enter') onPick(options[active]);
    else if (digit >= 0 && digit < options.length) onPick(options[digit]);
    else if (event.key === 'Escape') onCancel();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div className="picker" role="listbox" tabIndex={0} ref={box} aria-label={label} aria-activedescendant={`picker-option-${active}`} onKeyDown={onKeyDown}>
      {options.map((option, index) => (
        <div
          key={option.value}
          id={`picker-option-${index}`}
          role="option"
          aria-selected={index === active}
          className={`option${index === active ? ' is-active' : ''}`}
          onMouseEnter={() => setActive(index)}
          onClick={() => onPick(option)}
        >
          <span className="pointer" aria-hidden="true">
            {index === active ? '❯' : ' '}
          </span>
          <span>
            {index + 1}. {option.label}
            {option.note ? <span className="quiet"> {option.note}</span> : null}
          </span>
        </div>
      ))}
      {hint ? <div className="picker-hint">{t('picker.hint')}</div> : null}
    </div>
  );
}
