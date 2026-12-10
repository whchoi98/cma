// The list of sessions on the left, by day, and under it how the screen is set and who is
// signed in. A box here is one fill and one thin border; the open session is marked by its
// fill and brighter text.
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n.js';

// The server names a session `New session` until its first message gives it a title.
export const titleOf = (session) => (!session?.title || session.title === 'New session' ? t('session.untitled') : session.title);

const DAYS = ['today', 'yesterday', 'earlier'];

// Sessions by the day they were made, in the reader's time zone: [{ key, sessions }] for
// today, yesterday and earlier, without the empty ones. The order inside a day is kept. A
// session without a readable date is earlier; one dated after now (a clock that is off)
// is today.
export function groupByDay(sessions, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const days = { today: [], yesterday: [], earlier: [] };
  for (const session of sessions ?? []) {
    const made = Date.parse(session.createdAt);
    const key = Number.isNaN(made) ? 'earlier' : made >= today ? 'today' : made >= yesterday ? 'yesterday' : 'earlier';
    days[key].push(session);
  }
  return DAYS.filter((key) => days[key].length > 0).map((key) => ({ key, sessions: days[key] }));
}

function DeleteIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.6 8.5h6.8l.6-8.5M6.7 7v3.5M9.3 7v3.5" />
    </svg>
  );
}

// One session: its title and model, and a button that deletes it after one question.
function SessionItem({ session, model, current, onPick, onDelete }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancel = useRef(null);
  const remove = useRef(null);
  const asked = useRef(false);
  const mounted = useRef(true);
  const title = titleOf(session);

  useEffect(() => () => void (mounted.current = false), []);
  // The question takes the focus on its safe answer; the focus returns to the button after.
  useEffect(() => {
    if (asking) cancel.current?.focus();
    else if (asked.current) remove.current?.focus();
    asked.current = asking;
  }, [asking]);

  async function confirm() {
    setBusy(true);
    const deleted = await onDelete(session);
    if (deleted || !mounted.current) return; // the item leaves with the list
    setBusy(false);
    setAsking(false);
  }

  if (asking) {
    return (
      <li className="session-item is-asking">
        <div
          role="group"
          aria-label={t('sidebar.delete', { title })}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation(); // not an interrupt for the agent
            if (!busy) setAsking(false);
          }}
        >
          <span className="session-title">{title}</span>
          <span className="session-ask">
            <span>{t('sidebar.deleteAsk')}</span>
            <button type="button" className="text-button is-danger" disabled={busy} onClick={confirm}>
              {t('sidebar.deleteYes')}
            </button>
            <button type="button" className="text-button" ref={cancel} disabled={busy} onClick={() => setAsking(false)}>
              {t('sidebar.deleteNo')}
            </button>
          </span>
        </div>
      </li>
    );
  }
  return (
    <li className={`session-item${current ? ' is-current' : ''}`}>
      <a className="session-link" href={`#/s/${session.id}`} aria-current={current ? 'page' : undefined} onClick={onPick}>
        <span className="session-title">{title}</span>
        <span className="session-model">{model}</span>
      </a>
      <button type="button" className="icon-button session-delete" ref={remove} aria-label={t('sidebar.delete', { title })} title={t('sidebar.deleteYes')} onClick={() => setAsking(true)}>
        <DeleteIcon />
      </button>
    </li>
  );
}

// A setting with a few values: the chosen one is bold, the others are quiet buttons.
function Choice({ label, value, options, onChange }) {
  return (
    <div className="setting" role="group" aria-label={label}>
      <span className="setting-label">{label}</span>
      <span className="setting-options">
        {options.map(([key, text]) => (
          <button key={key} type="button" className="setting-option" aria-pressed={key === value} onClick={() => onChange(key)}>
            {text}
          </button>
        ))}
      </span>
    </div>
  );
}

// `install` is how the app can be installed here (pwa.js); the item shows for `available`
// and `ios`. `canNotify` says whether this browser has notices. `note` is a line about the
// last change of a setting (notices blocked, how to install on iOS).
export function Sidebar({ sessions, models = [], activeId, username, creating, settings, install = 'unavailable', canNotify = false, note = null, now, onNew, onPick, onDelete, onSetting, onNotifications, onInstall, onSignOut }) {
  const modelOf = (session) => models.find((model) => model.key === session.model)?.label ?? session.model;
  return (
    <aside className="sidebar" aria-label={t('sidebar.label')}>
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          &gt;_
        </span>
        <span>CMA Desk</span>
      </div>
      <button type="button" className="new-session" onClick={onNew} disabled={creating}>
        <span aria-hidden="true">+ </span>
        {t('sidebar.new')}
      </button>
      <nav className="session-list" aria-label={t('sidebar.label')}>
        {sessions.length === 0 ? (
          <p className="empty">{t('sidebar.empty')}</p>
        ) : (
          groupByDay(sessions, now).map((day) => (
            <section key={day.key} className="session-day">
              <h2>{t(`sidebar.${day.key}`)}</h2>
              <ul>
                {day.sessions.map((session) => (
                  <SessionItem key={session.id} session={session} model={modelOf(session)} current={session.id === activeId} onPick={onPick} onDelete={onDelete} />
                ))}
              </ul>
            </section>
          ))
        )}
      </nav>
      <div className="sidebar-foot">
        <div className="settings" aria-label={t('settings.label')}>
          <Choice
            label={t('settings.lang')}
            value={settings.lang}
            options={[
              ['en', 'English'],
              ['ko', '한국어'],
            ]}
            onChange={(lang) => onSetting({ lang })}
          />
          <Choice
            label={t('settings.theme')}
            value={settings.theme}
            options={['system', 'dark', 'light'].map((theme) => [theme, t(`settings.theme.${theme}`)])}
            onChange={(theme) => onSetting({ theme })}
          />
          {canNotify ? (
            <Choice
              label={t('settings.notifications')}
              value={settings.notifications ? 'on' : 'off'}
              options={[
                ['off', t('settings.off')],
                ['on', t('settings.on')],
              ]}
              onChange={(value) => onNotifications(value === 'on')}
            />
          ) : null}
          {install === 'available' || install === 'ios' ? (
            <button type="button" className="text-button install-item" onClick={onInstall}>
              {t('install.item')}
            </button>
          ) : null}
          {note ? (
            <p className="settings-note" role="status">
              {note}
            </p>
          ) : null}
        </div>
        <div className="account">
          <span className="account-name">{username}</span>
          <button type="button" className="text-button" onClick={onSignOut}>
            {t('sidebar.signout')}
          </button>
        </div>
      </div>
    </aside>
  );
}
