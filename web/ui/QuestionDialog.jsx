// A question of the agent (the AskUserQuestion tool), where the prompt stands: one question
// at a time, its options to pick with the digits, the arrows and Enter, and a last choice
// that opens a line to type an answer of one's own. Esc skips the whole call.
import { useEffect, useRef, useState } from 'react';
import { OTHER, optionRows, questionsOf, selectionAnswer } from './custom.js';
import { t } from './i18n.js';
import { Picker } from './Picker.jsx';
import { TextLine } from './TextLine.jsx';

// One answer out of the options, or a typed one.
function Choice({ question, onDone, onCancel }) {
  const [typing, setTyping] = useState(false);
  if (typing) return <TextLine label={t('question.otherLabel')} hint={t('question.textHint')} onSend={(text) => (text.trim() ? onDone(text.trim()) : undefined)} onBack={() => setTyping(false)} />;
  return (
    <>
      <Picker options={optionRows(question, t('question.other'))} label={question.question} hint={false} onPick={(option) => (option.value === OTHER ? setTyping(true) : onDone(option.value))} onCancel={onCancel} />
      <div className="picker-hint keys-hint">{t('question.hint')}</div>
    </>
  );
}

// Any number of the options, and a typed one: a digit or the space bar checks, Enter
// confirms what is checked.
function Checks({ question, onDone, onCancel }) {
  const rows = optionRows(question, t('question.other'));
  const last = rows.length - 1;
  const [active, setActive] = useState(0);
  const [checked, setChecked] = useState([]);
  const [other, setOther] = useState('');
  const [typing, setTyping] = useState(false);
  const box = useRef(null);
  const answer = selectionAnswer(question, checked, other);

  useEffect(() => {
    if (!typing) box.current?.focus();
  }, [typing]);

  function toggle(index) {
    if (index !== last) setChecked((list) => (list.includes(index) ? list.filter((item) => item !== index) : [...list, index]));
    else if (other) setOther('');
    else setTyping(true);
  }

  function onKeyDown(event) {
    if (event.nativeEvent.isComposing) return;
    const digit = /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : -1;
    if (event.key === 'ArrowDown') setActive((active + 1) % rows.length);
    else if (event.key === 'ArrowUp') setActive((active + rows.length - 1) % rows.length);
    else if (event.key === ' ') toggle(active);
    else if (digit >= 0 && digit < rows.length) {
      setActive(digit);
      toggle(digit);
    } else if (event.key === 'Enter') {
      if (answer) onDone(answer);
      else toggle(active); // nothing checked yet: Enter checks the item it is on
    } else if (event.key === 'Escape') onCancel();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  if (typing) {
    return (
      <TextLine
        label={t('question.otherLabel')}
        hint={t('question.textHint')}
        onSend={(text) => {
          setOther(text.trim());
          setTyping(false);
        }}
        onBack={() => setTyping(false)}
      />
    );
  }
  return (
    <>
      <div className="picker" role="listbox" aria-multiselectable="true" tabIndex={0} ref={box} aria-label={question.question} aria-activedescendant={`check-option-${active}`} onKeyDown={onKeyDown}>
        {rows.map((row, index) => {
          const on = index === last ? other !== '' : checked.includes(index);
          return (
            <div key={row.value} id={`check-option-${index}`} role="option" aria-selected={on} className={`option${index === active ? ' is-active' : ''}`} onMouseEnter={() => setActive(index)} onClick={() => toggle(index)}>
              <span className="pointer" aria-hidden="true">
                {index === active ? '❯' : ' '}
              </span>
              <span>
                {on ? '[x]' : '[ ]'} {index + 1}. {row.label}
                {index === last && other ? `: ${other}` : ''}
                {row.note ? <span className="quiet"> {row.note}</span> : null}
              </span>
            </div>
          );
        })}
      </div>
      <div className="picker-hint keys-hint">{t('question.multiHint')}</div>
      {/* a phone has no Enter outside a text field */}
      <button type="button" className="text-button ask-action" disabled={!answer} onClick={() => onDone(answer)}>
        {t('question.confirm')}
      </button>
    </>
  );
}

// `onAnswer(answers)` gets one string per question, in order, or null when the user skipped.
export function QuestionDialog({ call, onAnswer }) {
  const questions = questionsOf(call.input);
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState([]);
  const question = questions[at];

  // a call without a question the screen can show is closed as skipped, so the agent goes on
  useEffect(() => {
    if (questions.length === 0) onAnswer(null);
  }, []);
  if (!question) return null;

  function take(answer) {
    const next = [...answers, answer];
    if (next.length >= questions.length) onAnswer(next);
    else {
      setAnswers(next);
      setAt(at + 1);
    }
  }

  const Kind = question.multiSelect ? Checks : Choice;
  return (
    <div className="ask" role="dialog" aria-label={t('question.title')}>
      <div className="ask-title">
        {question.header || t('question.title')}
        {questions.length > 1 ? <span className="ask-count"> {t('question.count', { n: at + 1, total: questions.length })}</span> : null}
      </div>
      <div className="ask-question">{question.question}</div>
      <Kind key={at} question={question} onDone={take} onCancel={() => onAnswer(null)} />
      <button type="button" className="text-button ask-action" onClick={() => onAnswer(null)}>
        {t('question.skip')}
      </button>
    </div>
  );
}
