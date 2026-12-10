// The frame of the app: sessions on the left, the conversation in the middle. The page
// keeps the open session in the address (`#/s/<id>`), so a reload comes back to it.
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import * as api from './api.js';
import { errorText, t } from './i18n.js';
import { Sidebar, titleOf } from './Sidebar.jsx';
import { fromEvents, initialState, reduce } from './state.js';
import { SignIn, StartBox, Transcript } from './Transcript.jsx';

const NARROW = '(max-width: 759.98px)';
const NEAR_BOTTOM = 80; // px from the end within which new rows keep the view at the end

const idFromHash = () => /^#\/s\/([A-Za-z0-9_-]+)$/.exec(window.location.hash)?.[1] ?? null;

// Changing the hash tells the listener below; clearing it with pushState does not, so that
// case is announced by hand.
function openSession(id) {
  if (id) {
    window.location.hash = `#/s/${id}`;
    return;
  }
  if (window.location.hash) window.history.pushState(null, '', window.location.pathname + window.location.search);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function view(state, action) {
  if (action.type === 'load') return fromEvents(action.events);
  if (action.type === 'frame') return reduce(state, action.frame);
  return initialState();
}

function SidebarIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="1.6" y="2.6" width="12.8" height="10.8" rx="2" />
      <path d="M6 2.6v10.8" />
    </svg>
  );
}

export function App() {
  const [signedIn, setSignedIn] = useState(null); // null until the first answer
  const [me, setMe] = useState(null);
  const [config, setConfig] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [activeId, setActiveId] = useState(idFromHash);
  const [record, setRecord] = useState(null); // the open session as the server describes it
  const [loading, setLoading] = useState(false);
  const [state, dispatch] = useReducer(view, undefined, initialState);
  const [failure, setFailure] = useState(null); // an error code to show
  const [creating, setCreating] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true); // wide screens
  const [drawerOpen, setDrawerOpen] = useState(false); // narrow screens
  const [expandAll, setExpandAll] = useState(false);
  const scroller = useRef(null);
  const atEnd = useRef(true);

  const fail = useCallback((error) => {
    if (error?.code !== 'unauthorized') setFailure(error?.code ?? 'internal_error');
  }, []);

  const refreshSessions = useCallback(() => api.listSessions().then((data) => setSessions(data.sessions)), []);

  // who is signed in, what the server offers, and the sessions
  useEffect(() => {
    api.setUnauthorizedHandler(() => setSignedIn(false));
    api
      .getMe()
      .then(async (user) => {
        setMe(user);
        setSignedIn(true);
        const [offered] = await Promise.all([api.getConfig(), refreshSessions()]);
        setConfig(offered);
      })
      .catch(fail);
    return () => api.setUnauthorizedHandler(null);
  }, [fail, refreshSessions]);

  useEffect(() => {
    const onHash = () => setActiveId(idFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // The open session: the stream is opened first and its frames are held until the list of
  // earlier events is applied, so nothing is missed and nothing is applied out of order.
  useEffect(() => {
    dispatch({ type: 'reset' });
    setRecord(null);
    atEnd.current = true;
    if (!activeId || !signedIn) return undefined;
    let open = true;
    let held = [];
    setLoading(true);
    const source = new EventSource(api.streamUrl(activeId));
    source.addEventListener('message', (message) => {
      let frame;
      try {
        frame = JSON.parse(message.data);
      } catch {
        return;
      }
      if (held) held.push(frame);
      else dispatch({ type: 'frame', frame });
    });
    source.addEventListener('end', () => source.close());
    source.onerror = () => source.close();
    Promise.all([api.getSession(activeId), api.getEvents(activeId)])
      .then(([session, list]) => {
        if (!open) return;
        setRecord(session);
        dispatch({ type: 'load', events: [...list.events, ...held] });
        held = null;
      })
      .catch((error) => {
        if (!open) return;
        fail(error);
        if (error.code === 'not_found') openSession(null);
      })
      .finally(() => open && setLoading(false));
    return () => {
      open = false;
      source.close();
    };
  }, [activeId, signedIn, fail]);

  // a finished turn may have given the session its title
  const status = state.status;
  useEffect(() => {
    if (status === 'idle' && signedIn && activeId) refreshSessions().catch(() => {});
  }, [status, signedIn, activeId, refreshSessions]);

  // new rows keep the view at the end, unless the reader has scrolled up
  useEffect(() => {
    const box = scroller.current;
    if (box && atEnd.current) box.scrollTop = box.scrollHeight;
  }, [state, loading]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        setExpandAll((value) => !value);
      } else if (event.key === 'Escape') {
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const narrow = () => window.matchMedia(NARROW).matches;
  const toggleSidebar = () => (narrow() ? setDrawerOpen((value) => !value) : setSidebarOpen((value) => !value));

  async function newSession() {
    if (!config || creating) return;
    setCreating(true);
    try {
      const model = config.models.find((item) => item.default) ?? config.models[0];
      const created = await api.createSession({ model: model.key, mode: config.modes[0] });
      await refreshSessions();
      setDrawerOpen(false);
      openSession(created.id);
    } catch (error) {
      fail(error);
    } finally {
      setCreating(false);
    }
  }

  async function signOut() {
    try {
      const { location } = await api.logout();
      window.location.assign(location || '/');
    } catch (error) {
      fail(error);
    }
  }

  const active = sessions.find((session) => session.id === activeId) ?? record;
  const models = config?.models ?? [];
  const modelLabel = (models.find((item) => item.key === active?.model) ?? models.find((item) => item.default))?.label;
  const sidebarShown = signedIn && (narrow() ? drawerOpen : sidebarOpen);

  return (
    <div className={`app${signedIn && sidebarOpen ? '' : ' is-collapsed'}${drawerOpen ? ' is-drawer' : ''}`}>
      {signedIn ? (
        <Sidebar sessions={sessions} activeId={activeId} username={me?.username} creating={creating || !config} onNew={newSession} onPick={() => setDrawerOpen(false)} onSignOut={signOut} />
      ) : null}
      {drawerOpen ? <div className="scrim" onClick={() => setDrawerOpen(false)} /> : null}
      <main className="term">
        {signedIn ? (
          <header className="topbar">
            <button type="button" className="icon-button" aria-label={sidebarShown ? t('sidebar.hide') : t('sidebar.show')} aria-expanded={sidebarShown} onClick={toggleSidebar}>
              <SidebarIcon />
            </button>
            <h1 className="topbar-title">{activeId && active ? titleOf(active) : 'CMA Desk'}</h1>
          </header>
        ) : null}
        <div
          className="scroll"
          ref={scroller}
          onScroll={(event) => {
            const box = event.currentTarget;
            atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM;
          }}
        >
          <StartBox model={signedIn ? modelLabel : undefined} />
          {signedIn === false ? <SignIn /> : null}
          {failure ? (
            <p className="banner is-error" role="alert">
              <span>{errorText(failure)}</span>
              <button type="button" className="text-button" onClick={() => setFailure(null)}>
                {t('error.dismiss')}
              </button>
            </p>
          ) : null}
          {loading ? <p className="quiet">{t('session.loading')}</p> : null}
          <Transcript state={state} expandAll={expandAll} />
          {state.banner ? (
            <p className={`banner is-${state.banner.level}`} role="status">
              {t(state.banner.textKey)}
            </p>
          ) : null}
        </div>
      </main>
    </div>
  );
}
