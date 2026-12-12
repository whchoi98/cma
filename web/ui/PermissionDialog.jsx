// The question before a tool call that needs the user's yes: what would run, then the
// choices to pick with 1, 2, 3, the arrows and Enter. `No` (or Esc) opens a line for what
// the agent should do differently; Enter sends it, Esc goes back to the choices.
import { useState } from 'react';
import { editDiff } from './format.js';
import { t } from './i18n.js';
import { DiffLines } from './Lists.jsx';
import { Picker } from './Picker.jsx';
import { dialogBody, dialogTitle, toolName } from './permission.js';
import { TextLine } from './TextLine.jsx';

// What a file tool would change, under the path: the lines of an edit, the whole content
// of a write. Like the command of a bash call, nothing is left out; a long one scrolls.
function Change({ pending }) {
  const input = pending.input ?? {};
  if (pending.key === 'edit') {
    const { lines } = editDiff(input.old_string, input.new_string);
    return lines.length > 0 ? (
      <div className="ask-detail">
        <DiffLines lines={lines} />
      </div>
    ) : null;
  }
  if (pending.key === 'write' && typeof input.content === 'string' && input.content !== '') return <pre className="ask-call ask-detail">{input.content}</pre>;
  return null;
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
      <Change pending={pending} />
      <div>{t('permission.proceed')}</div>
      {refusing ? (
        <TextLine label={t('permission.reason')} hint={t('permission.reasonHint')} onSend={(text) => onChoice(3, text)} onBack={() => setRefusing(false)} />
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
