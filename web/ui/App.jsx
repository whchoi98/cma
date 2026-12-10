// The frame of the app: sessions on the left, the conversation in the middle with the
// prompt under it. The page keeps the open session in the address (`#/s/<id>`), so a
// reload comes back to it.
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import * as api from './api.js';
import { parseSlash, skillMessage } from './commands.js';
import { resultText } from './format.js';
import { errorText, t } from './i18n.js';
import { helpNote, mcpNote, modelNotice, skillsNote, statusNote, unknownNote, usageNote } from './notes.js';
import { Prompt } from './Prompt.jsx';
import { Sidebar, titleOf } from './Sidebar.jsx';
import { fromEvents, initialState, reduce } from './state.js';
import { SignIn, StartBox, Transcript } from './Transcript.jsx';

const NARROW = '(max-width: 759.98px)';
const TOUCH = '(hover: none) and (pointer: coarse)';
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

const line = (text, level) => (level ? { type: 'text', level, text } : { type: 'text', text });
let noteCount = 0;
const noteId = () => `note-${(noteCount += 1)}`;

// True when a key press would go nowhere: nothing that takes typing or keys has the focus.
function idleFocus() {
  const element = document.activeElement;
  return !element || element === document.body || !element.matches('input, textarea, select, button, a, [tabindex]');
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
  const [skills, setSkills] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [activeId, setActiveId] = useState(idFromHash);
  const [record, setRecord] = useState(null); // the open session as the server describes it
  const [mode, setMode] = useState(null); // permission mode of the open session, or of the next one
  const [loading, setLoading] = useState(false);
  const [state, dispatch] = useReducer(view, undefined, initialState);
  const [notes, setNotes] = useState([]); // what local commands printed
  const [inputs, setInputs] = useState([]); // what was typed in this session, oldest first
  const [draft, setDraft] = useState('');
  const [failure, setFailure] = useState(null); // an error code to show
  const [creating, setCreating] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true); // wide screens
  const [drawerOpen, setDrawerOpen] = useState(false); // narrow screens
  const [expandAll, setExpandAll] = useState(false);
  const scroller = useRef(null);
  const prompt = useRef(null);
  const atEnd = useRef(true);
  const carry = useRef(null); // { id, note?, message? } for the session that is about to open
  const live = useRef({}); // the latest values, for listeners that are attached once
  live.current = { state, activeId, drawerOpen };

  const fail = useCallback((error) => {
    if (error?.code !== 'unauthorized') setFailure(error?.code ?? 'internal_error');
  }, []);

  const refreshSessions = useCallback(() => api.listSessions().then((data) => setSessions(data.sessions)), []);

  // who is signed in, what the server offers, the sessions and the skills
  useEffect(() => {
    api.setUnauthorizedHandler(() => setSignedIn(false));
    api
      .getMe()
      .then(async (user) => {
        setMe(user);
        setSignedIn(true);
        const [offered] = await Promise.all([api.getConfig(), refreshSessions()]);
        setConfig(offered);
        setMode((current) => current ?? offered.modes[0]);
        api
          .listSkills()
          .then((data) => setSkills(data.skills))
          .catch(() => {}); // the commands still work without the list
      })
      .catch(fail);
    return () => api.setUnauthorizedHandler(null);
  }, [fail, refreshSessions]);

  useEffect(() => {
    const onHash = () => setActiveId(idFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // The open session. The stream is opened first; once it is open the earlier events are
  // listed, and frames that arrived meanwhile are applied after the list, so nothing is
  // missed and nothing is applied out of order.
  useEffect(() => {
    const handed = carry.current?.id === activeId ? carry.current : null;
    carry.current = null;
    dispatch({ type: 'reset' });
    setRecord(null);
    setNotes(handed?.note ? [{ id: noteId(), at: 0, ...handed.note }] : []);
    setInputs([]);
    atEnd.current = true;
    if (!activeId || !signedIn) return undefined;
    let open = true;
    let held = [];
    let listed = false;
    setLoading(true);
    const source = new EventSource(api.streamUrl(activeId));
    const list = () => {
      if (listed) return;
      listed = true;
      Promise.all([api.getSession(activeId), api.getEvents(activeId)])
        .then(([session, data]) => {
          if (!open) return undefined;
          setRecord(session);
          setMode(session.mode);
          dispatch({ type: 'load', events: [...data.events, ...held] });
          held = null;
          const typed = data.events.filter((event) => event.type === 'user.message').map(resultText);
          setInputs(handed?.message ? [...typed, handed.message] : typed);
          return handed?.message ? api.sendMessage(activeId, handed.message) : undefined;
        })
        .catch((error) => {
          if (!open) return;
          fail(error);
          if (error.code === 'not_found') openSession(null);
        })
        .finally(() => open && setLoading(false));
    };
    source.addEventListener('open', list);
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
    source.onerror = () => {
      source.close();
      list(); // without a stream the conversation so far is still shown
    };
    if (!window.matchMedia(TOUCH).matches) prompt.current?.focus();
    return () => {
      open = false;
      source.close();
    };
  }, [activeId, signedIn, fail]);

  // The prompt has the focus from the start, as in a terminal. Not on a phone, where the
  // focus would bring up the keyboard over a page nobody has touched yet.
  useEffect(() => {
    if (signedIn && !window.matchMedia(TOUCH).matches) prompt.current?.focus();
  }, [signedIn]);

  // a finished turn may have given the session its title
  const status = state.status;
  useEffect(() => {
    if (status === 'idle' && signedIn && activeId) refreshSessions().catch(() => {});
  }, [status, signedIn, activeId, refreshSessions]);

  // new rows keep the view at the end, unless the reader has scrolled up
  useEffect(() => {
    const box = scroller.current;
    if (box && atEnd.current) box.scrollTop = box.scrollHeight;
  }, [state, notes, loading, draft]);

  const interrupt = useCallback(() => {
    const id = live.current.activeId;
    if (id) api.interrupt(id).catch(fail);
  }, [fail]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.isComposing) return;
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        setExpandAll((value) => !value);
      } else if (event.key === 'Escape') {
        if (live.current.drawerOpen) setDrawerOpen(false);
        else if (live.current.state.status === 'running') interrupt();
        else setDraft('');
      } else if ((event.key.length === 1 || event.keyCode === 229) && !event.ctrlKey && !event.metaKey && !event.altKey && idleFocus()) {
        prompt.current?.focus(); // typing anywhere goes to the prompt, as in a terminal
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [interrupt]);

  const narrow = () => window.matchMedia(NARROW).matches;
  const toggleSidebar = () => (narrow() ? setDrawerOpen((value) => !value) : setSidebarOpen((value) => !value));

  const models = config?.models ?? [];
  const active = sessions.find((session) => session.id === activeId) ?? record;
  const model = models.find((item) => item.key === active?.model) ?? models.find((item) => item.default) ?? models[0];

  // A new session with this model and mode. `handoff` is a note to show in it or a message
  // to send once it is open. False when no session was made.
  async function startSession(modelKey, modeKey, handoff = {}) {
    if (!config || creating) return false;
    setCreating(true);
    try {
      const created = await api.createSession({ model: modelKey, mode: modeKey });
      carry.current = { id: created.id, ...handoff };
      await refreshSessions();
      setDrawerOpen(false);
      openSession(created.id);
      return true;
    } catch (error) {
      fail(error);
      return false;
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

  const addNote = (input, blocks, picker) => setNotes((list) => [...list, { id: noteId(), at: live.current.state.rows.length, input, blocks, picker }]);

  function closePicker(note, text) {
    setNotes((list) => list.map((item) => (item.id === note.id ? { ...item, picker: undefined, blocks: [...item.blocks, line(text)] } : item)));
    prompt.current?.focus();
  }

  function pick(note, option) {
    closePicker(note, option.label);
    if (note.picker.kind === 'model') startSession(option.value, mode, { note: { input: note.input, blocks: [line(modelNotice(option.label))] } });
    else openSession(option.value);
  }

  function runCommand({ name, args }, input) {
    if (name === 'help') addNote(input, helpNote());
    else if (name === 'status') addNote(input, statusNote({ model: model?.label, mode, regions: config?.regions }));
    else if (name === 'usage') addNote(input, usageNote(state.usage));
    else if (name === 'mcp') addNote(input, mcpNote({ mcp: config?.mcp, regions: config?.regions }));
    else if (name === 'skills') addNote(input, skillsNote(skills));
    else if (name === 'clear') startSession(model?.key, mode);
    else if (name === 'logout') signOut();
    else if (name === 'resume') {
      if (sessions.length === 0) addNote(input, [line(t('sidebar.empty'))]);
      else addNote(input, [line(t('resume.pick'))], { kind: 'resume', options: sessions.map((session) => ({ value: session.id, label: titleOf(session) })) });
    } else if (name === 'model') {
      const wanted = args.toLowerCase();
      const named = wanted ? models.find((item) => item.key === wanted || item.label.toLowerCase().startsWith(wanted)) : null;
      if (named) startSession(named.key, mode, { note: { input, blocks: [line(modelNotice(named.label))] } });
      else if (wanted) addNote(input, [line(t('model.unknown', { name: args }), 'error')]);
      else {
        const options = models.map((item) => ({ value: item.key, label: item.label, note: item.key === model?.key ? t('model.current') : '' }));
        addNote(input, [line(t('model.pick'))], { kind: 'model', options });
      }
    } else addNote(input, [line(t('cmd.unavailable'))]); // notifications and install: set up with the app features
  }

  async function submit(text) {
    setDraft('');
    atEnd.current = true;
    setInputs((list) => (list[list.length - 1] === text ? list : [...list, text]));
    const parsed = parseSlash(
      text,
      skills.map((skill) => skill.name),
    );
    if (parsed?.type === 'command') return runCommand(parsed, text);
    if (parsed?.type === 'unknown') return addNote(text, unknownNote(parsed.name));
    const message = parsed?.type === 'skill' ? skillMessage(parsed.name, parsed.args) : text;
    if (!activeId) {
      // the first message opens a session and is sent once that session is on the screen
      if (!(await startSession(model?.key, mode, { message }))) setDraft(text);
      return undefined;
    }
    try {
      await api.sendMessage(activeId, message);
    } catch (error) {
      fail(error);
      setDraft(text);
    }
    return undefined;
  }

  const sidebarShown = signedIn && (narrow() ? drawerOpen : sidebarOpen);

  return (
    <div className={`app${signedIn && sidebarOpen ? '' : ' is-collapsed'}${drawerOpen ? ' is-drawer' : ''}`}>
      {signedIn ? (
        <Sidebar
          sessions={sessions}
          activeId={activeId}
          username={me?.username}
          creating={creating || !config}
          onNew={() => startSession(model?.key, mode)}
          onPick={() => setDrawerOpen(false)}
          onSignOut={signOut}
        />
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
          <StartBox model={signedIn ? model?.label : undefined} />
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
          <Transcript state={state} expandAll={expandAll} notes={notes} onPick={pick} onCancel={(note) => closePicker(note, t('picker.cancelled'))} />
          {state.banner ? (
            <p className={`banner is-${state.banner.level}`} role="status">
              {t(state.banner.textKey)}
            </p>
          ) : null}
          {signedIn ? (
            <div className="dock">
              <Prompt value={draft} onChange={setDraft} onSubmit={submit} onStop={interrupt} history={inputs} skills={skills} running={state.status === 'running'} inputRef={prompt}>
                <div className="prompt-foot">
                  <span>{t('prompt.shortcuts')}</span>
                  <span>{model?.label}</span>
                </div>
              </Prompt>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
