// The plan the agent presents in plan mode (the ExitPlanMode tool), where the prompt
// stands: the plan, then how to go on. A yes names the permission mode the work runs in;
// `No` (or Esc) opens a line for what should change in the plan.
import { useState } from 'react';
import { planChoices } from './custom.js';
import { t } from './i18n.js';
import { Markdown } from './Markdown.jsx';
import { Picker } from './Picker.jsx';
import { TextLine } from './TextLine.jsx';

const NO = 'no';

// `modes` are the modes the server offers. `onDecide({ mode })` approves the plan,
// `onDecide({ feedback })` sends it back; the feedback may be empty.
export function PlanDialog({ call, modes, onDecide }) {
  const [refusing, setRefusing] = useState(false);
  const options = [...planChoices(modes).map((mode) => ({ value: mode, label: t(`plan.yes.${mode}`) })), { value: NO, label: t('plan.no') }];
  return (
    <div className="ask" role="dialog" aria-label={t('plan.title')}>
      <div className="ask-title">{t('plan.ready')}</div>
      <div className="plan-box ask-plan">
        <Markdown text={String(call.input?.plan ?? '')} />
      </div>
      <div>{t('plan.proceed')}</div>
      {refusing ? (
        <TextLine label={t('plan.feedback')} hint={t('permission.reasonHint')} onSend={(text) => onDecide({ feedback: text })} onBack={() => setRefusing(false)} />
      ) : (
        <Picker options={options} label={t('plan.proceed')} hint={false} onPick={(option) => (option.value === NO ? setRefusing(true) : onDecide({ mode: option.value }))} onCancel={() => setRefusing(true)} />
      )}
    </div>
  );
}
