// The list of sessions on the left. A box here is one fill and one thin border; the open
// session is marked by its fill and brighter text.
import { t } from './i18n.js';

// The server names a session `New session` until its first message gives it a title.
export const titleOf = (session) => (!session?.title || session.title === 'New session' ? t('session.untitled') : session.title);

export function Sidebar({ sessions, activeId, username, creating, onNew, onPick, onSignOut }) {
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
          <ul>
            {sessions.map((session) => (
              <li key={session.id}>
                <a className="session-link" href={`#/s/${session.id}`} aria-current={session.id === activeId ? 'page' : undefined} onClick={onPick}>
                  {titleOf(session)}
                </a>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <div className="account">
        <span className="account-name">{username}</span>
        <button type="button" className="text-button" onClick={onSignOut}>
          {t('sidebar.signout')}
        </button>
      </div>
    </aside>
  );
}
