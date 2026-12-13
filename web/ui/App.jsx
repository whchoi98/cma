// The frame of the app: sessions on the left, the conversation in the middle with the
// prompt under it, files, skills and MCP servers on the right. The page keeps the open
// session in the address (`#/s/<id>`), so a reload comes back to it.
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import * as api from './api.js';
import { browserImages, encodeImage, formatBytes, imageLabels, splitFiles, uploadName } from './attach.js';
import { parseSlash, skillMessage } from './commands.js';
import { createConnection } from './connection.js';
import { PLAN, QUESTION, answerBody, autoAnswers, needsUser, planBody, waitsForUser } from './custom.js';
import { exportMarkdown, exportName, lastAnswer } from './export.js';
import { toolKey, typedLines } from './format.js';
import { errorText, setLang, t } from './i18n.js';
import { mentionPrefix } from './keys.js';
import { memoryMissing } from './memory.js';
import { MemoryDialog } from './MemoryDialog.jsx';
import { configNote, contextNote, helpNote, mcpNote, modeLabel, modelNotice, permissionsNote, skillsNote, statusNote, todosNote, unknownNote, usageNote } from './notes.js';
import { PermissionDialog } from './PermissionDialog.jsx';
import { choiceToBody, createAnswerGate, decide, nextMode, typedBashCall } from './permission.js';
import { PlanDialog } from './PlanDialog.jsx';
import { Prompt } from './Prompt.jsx';
import { QuestionDialog } from './QuestionDialog.jsx';
import { createHeightSetter, followViewport, installState, onInstallChange, promptInstall, registerServiceWorker, setBadge, shouldNotify, showNotice } from './pwa.js';
import { createStorage, loadSettings, saveSettings } from './settings.js';
import { Sidebar, titleOf } from './Sidebar.jsx';
import { SidePanel } from './SidePanel.jsx';
import { initialState, reduce, reduceAll } from './state.js';
import { StatusLine } from './StatusLine.jsx';
import { SignIn, StartBox, Transcript } from './Transcript.jsx';

const NARROW = '(max-width: 759.98px)'; // the session list is a drawer
const OVERLAY = '(max-width: 1099.98px)'; // the panel on the right is a drawer
const TOUCH = '(hover: none) and (pointer: coarse)';
const NEAR_BOTTOM = 80; // px from the end within which new rows keep the view at the end
const HINT_MS = 4000; // how long a line under the prompt stays
const SIDE_NOTE_MS = 8000; // how long a line under the settings stays
const THEME_COLORS = { dark: '#161a20', light: '#ffffff' }; // --term of each theme, for the window's title bar
const THEMES = ['dark', 'light', 'system'];
const TODO_TRIES = 3; // how often the answer to a task list is sent before its error is shown
const RETRY_MS = 1000;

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
  if (action.type === 'events') return reduceAll(state, action.events);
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

// A window with a column marked on one side: the session list (left) or the panel (right).
function ColumnIcon({ side }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="1.6" y="2.6" width="12.8" height="10.8" rx="2" />
      <path d={side === 'right' ? 'M10 2.6v10.8' : 'M6 2.6v10.8'} />
    </svg>
  );
}

// localStorage when the browser gives it; reading the property itself can throw.
function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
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
  const [link, setLink] = useState(null); // the stream of the open session: connected, reconnecting, offline
  const [state, dispatch] = useReducer(view, undefined, initialState);
  const [notes, setNotes] = useState([]); // what local commands printed
  const [inputs, setInputs] = useState([]); // what was typed in this session, oldest first
  const [draft, setDraft] = useState('');
  const [failure, setFailure] = useState(null); // an error code to show
  const [creating, setCreating] = useState(false);
  const storage = useRef(null);
  if (!storage.current) storage.current = createStorage(browserStorage());
  const [settings, setSettings] = useState(() => loadSettings(storage.current)); // language, theme, which columns are open
  const [drawerOpen, setDrawerOpen] = useState(false); // the session list on a narrow screen
  const [panelDrawer, setPanelDrawer] = useState(false); // the panel where it lies over the conversation
  const [files, setFiles] = useState({ id: null, list: null, failed: false }); // output files of the open session
  const [updater, setUpdater] = useState(null); // lets a new version take over, once one waits
  const [install, setInstall] = useState(installState); // how the app can be installed here
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const [attempt, retry] = useReducer((count) => count + 1, 0); // reads who is signed in again
  const [sideNote, setSideNote] = useState(null); // a line under the settings
  const sideTimer = useRef(null);
  const worker = useRef(null); // the service worker's registration, for notices
  const [, redraw] = useReducer((count) => count + 1, 0);
  const [expandAll, setExpandAll] = useState(false);
  const [allowTools, setAllowTools] = useState([]); // tools not to ask about again in this session
  const [sent, setSent] = useState([]); // ids of the calls an answer was sent for: permission questions and custom tools
  const [images, setImages] = useState([]); // images that go with the next message: { id, name, mediaType, data, chars }
  const tries = useRef(new Map()); // how often the answer to a task list failed, by the id of the call
  const [hint, setHint] = useState(null); // a line shown for a moment under the prompt
  const [memoryInput, setMemoryInput] = useState(null); // the line that opened the memory dialog, while it is open
  const hintTimer = useRef(null);
  const switching = useRef(false); // a mode change is on its way
  const gate = useRef(null); // holds permission answers until the session waits for them
  const quiet = useRef(null); // when the last frame of the stream arrived (ms)
  const scroller = useRef(null);
  const prompt = useRef(null);
  const atEnd = useRef(true);
  const carry = useRef(null); // { id, note?, message?, images? } for the session that is about to open
  const early = useRef(null); // a first message sent before the server said what it offers
  const live = useRef({}); // the latest values, for listeners that are attached once
  live.current = { state, activeId, drawerOpen, panelDrawer, signedIn, images, cycleMode, deliver, notice };
  if (!gate.current) gate.current = createAnswerGate({ send: (entry) => live.current.deliver(entry) });
  setLang(settings.lang); // before anything below writes a word

  const update = useCallback((patch) => setSettings(saveSettings(storage.current, patch)), []);

  // The language and the theme of the page. `system` leaves the theme to the browser.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.lang = settings.lang;
    if (settings.theme === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', settings.theme);
    // the bar of the window follows a theme chosen here, and the system's otherwise
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      if (!meta.dataset.system) meta.dataset.system = meta.content;
      meta.content = THEME_COLORS[settings.theme] ?? meta.dataset.system;
    }
  }, [settings.lang, settings.theme]);

  // The app as an installed app: the service worker and its new versions, whether it can
  // be installed, the height a phone's keyboard leaves free, and the network.
  useEffect(() => {
    registerServiceWorker({ onUpdate: (apply) => setUpdater(() => apply) }).then((registration) => {
      worker.current = registration;
    });
    const stopInstall = onInstallChange(() => setInstall(installState()));
    const stopViewport = followViewport(window, createHeightSetter());
    const network = () => {
      setOnline(navigator.onLine !== false);
      if (navigator.onLine !== false && live.current.signedIn === null) retry(); // the start that failed offline
    };
    window.addEventListener('online', network);
    window.addEventListener('offline', network);
    return () => {
      stopInstall();
      stopViewport();
      window.removeEventListener('online', network);
      window.removeEventListener('offline', network);
      clearTimeout(sideTimer.current);
    };
  }, []);

  // Which columns are drawers depends on the width of the window.
  useEffect(() => {
    const widths = [window.matchMedia(NARROW), window.matchMedia(OVERLAY)];
    for (const width of widths) width.addEventListener('change', redraw);
    return () => {
      for (const width of widths) width.removeEventListener('change', redraw);
    };
  }, []);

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
      .catch((error) => {
        // a message that waited for this start goes back into the prompt
        if (early.current) {
          setDraft(early.current.text);
          setImages(early.current.images ?? []);
        }
        early.current = null;
        // offline the frame comes from the cache and says so; the start is tried again online
        if (error?.code !== 'network' || navigator.onLine !== false) fail(error);
      });
    return () => api.setUnauthorizedHandler(null);
  }, [fail, refreshSessions, attempt]);

  useEffect(() => {
    const onHash = () => setActiveId(idFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // The open session. The connection opens the stream, lists the events so far and keeps
  // both going (connection.js); what the server knows about the session is read beside it.
  useEffect(() => {
    const handed = carry.current?.id === activeId ? carry.current : null;
    carry.current = null;
    dispatch({ type: 'reset' });
    setRecord(null);
    setNotes(handed?.note ? [{ id: noteId(), at: 0, ...handed.note }] : []);
    setInputs([]);
    setAllowTools([]);
    setSent([]);
    tries.current = new Map();
    setLink(null);
    setFiles({ id: activeId, list: null, failed: false });
    quiet.current = null;
    atEnd.current = true;
    if (!activeId || !signedIn) return undefined;
    let open = true;
    let first = true; // the first list of this session, and the first time the stream is up
    setLoading(true);
    const gone = (error) => {
      if (!open) return;
      setLoading(false);
      fail(error);
      if (error.code === 'not_found') openSession(null);
    };
    api
      .getSession(activeId)
      .then((session) => {
        if (!open) return;
        setRecord(session);
        setMode(session.mode);
        setAllowTools(session.allowTools ?? []);
      })
      .catch(gone);
    const connection = createConnection({
      sessionId: activeId,
      openStream: api.openStream,
      getEvents: (id) => api.getEvents(id).then((data) => data.events),
      onFrame(frame) {
        quiet.current = Date.now();
        dispatch({ type: 'frame', frame });
        live.current.notice(frame);
      },
      onEvents(events) {
        dispatch({ type: 'events', events });
        if (!first) return;
        // what was typed in this session before, for the arrows
        const typed = typedLines(events);
        setInputs((list) => [...typed, ...list]);
      },
      onStatus(status) {
        setLink(status);
        setLoading(false);
        if (status !== 'connected' || !first) return;
        first = false;
        if (!handed?.message) return;
        // the first message of a new session goes out once its events are sure to arrive
        setInputs((list) => [...list, handed.message]);
        quiet.current = Date.now();
        api.sendMessage(activeId, handed.message, handed.images ?? []).catch(fail);
      },
      onFatal: (code) => gone({ code }),
    });
    connection.start();
    if (!window.matchMedia(TOUCH).matches) prompt.current?.focus();
    return () => {
      open = false;
      connection.stop();
    };
  }, [activeId, signedIn, fail]);

  // Permission questions: a tool the user said not to ask about again is allowed without a
  // word, and so is the command the user typed in bash mode; the first of the others is
  // asked about. A question leaves the screen as soon as its answer is sent.
  const typedBash = typedBashCall(state.rows);
  const { auto, ask } = decide(
    state.pending.filter((item) => !sent.includes(item.id)),
    allowTools,
    typedBash,
  );
  const autoIds = auto.map((item) => item.id).join(' ');
  const askId = ask?.id ?? null;
  useEffect(() => {
    for (const item of auto) answer(item, 1);
  }, [autoIds]); // the ids say when the list changed
  useEffect(() => gate.current.setWaiting(state.status !== 'running'), [state.status]);

  // Calls of the custom tools: a task list is answered by the screen itself, a question or
  // a plan gets its dialog once no permission question stands in front of it.
  const customAuto = autoAnswers(state.custom, sent);
  const customAutoIds = customAuto.map((call) => call.id).join(' ');
  useEffect(() => {
    for (const call of customAuto) answerCustom(call, { toolUseId: call.id, name: call.name, answer: {} });
  }, [customAutoIds]);
  const customWaiting = waitsForUser(state.custom, sent);
  const customAsk = ask ? null : (customWaiting.find((call) => call.name === QUESTION || call.name === PLAN) ?? null);
  const dialogId = askId ?? customAsk?.id ?? (memoryInput === null ? null : 'memory');

  // the number on the app's icon: the questions that wait for an answer
  const waiting = state.pending.filter((item) => !sent.includes(item.id) && !auto.includes(item)).length + customWaiting.length;
  useEffect(() => setBadge(waiting), [waiting]);

  // The prompt has the focus from the start and again after a question, as in a terminal.
  // Not on a phone, where the focus would bring up the keyboard unasked.
  useEffect(() => {
    if (signedIn && !dialogId && !window.matchMedia(TOUCH).matches) prompt.current?.focus();
  }, [signedIn, dialogId]);

  useEffect(() => () => clearTimeout(hintTimer.current), []);

  // a finished turn may have given the session its title
  const status = state.status;
  useEffect(() => {
    if (status === 'idle' && signedIn && activeId) refreshSessions().catch(() => {});
  }, [status, signedIn, activeId, refreshSessions]);

  // The files the agent saved, read while the panel is shown: when it opens, when a session
  // opens and each time a turn ends.
  const narrow = () => window.matchMedia(NARROW).matches;
  const overlay = () => window.matchMedia(OVERLAY).matches;
  const sidebarShown = Boolean(signedIn) && (narrow() ? drawerOpen : settings.sidebarOpen);
  const panelShown = Boolean(signedIn) && (overlay() ? panelDrawer : settings.panelOpen);
  const loadFiles = useCallback((id) => {
    const keep = (change) => setFiles((current) => (current.id === id ? { ...current, ...change } : current));
    api.listFiles(id).then(
      (data) => keep({ list: data.files, failed: false }),
      (error) => {
        if (error.code !== 'unauthorized') keep({ failed: true });
      },
    );
  }, []);
  const working = status === 'running';
  const filesFor = useRef({ shown: false, id: null, working: false });
  useEffect(() => {
    const before = filesFor.current;
    filesFor.current = { shown: panelShown, id: activeId, working };
    if (!panelShown || !activeId) return;
    const opened = !before.shown || before.id !== activeId;
    const turnEnded = before.working && !working;
    if (opened || turnEnded) loadFiles(activeId);
  }, [panelShown, activeId, working, loadFiles]);

  // an `@` in the prompt lists the files of the session: read them when the word starts
  const mentioning = mentionPrefix(draft) !== null;
  useEffect(() => {
    if (mentioning && activeId) loadFiles(activeId);
  }, [mentioning, activeId, loadFiles]);

  // new rows keep the view at the end, unless the reader has scrolled up
  useEffect(() => {
    const box = scroller.current;
    if (box && atEnd.current) box.scrollTop = box.scrollHeight;
  }, [state, notes, loading, draft, link]);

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
        else if (live.current.panelDrawer) setPanelDrawer(false);
        else if (live.current.state.status === 'running') interrupt();
        else setDraft('');
      } else if (event.key === 'Tab' && event.shiftKey && (document.activeElement === prompt.current || idleFocus())) {
        event.preventDefault(); // elsewhere Shift+Tab still moves the focus back
        live.current.cycleMode();
      } else if ((event.key.length === 1 || event.keyCode === 229) && !event.ctrlKey && !event.metaKey && !event.altKey && idleFocus()) {
        prompt.current?.focus(); // typing anywhere goes to the prompt, as in a terminal
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [interrupt]);

  const toggleSidebar = () => (narrow() ? setDrawerOpen((value) => !value) : update({ sidebarOpen: !settings.sidebarOpen }));
  const togglePanel = () => (overlay() ? setPanelDrawer((value) => !value) : update({ panelOpen: !settings.panelOpen }));

  const models = config?.models ?? [];
  const active = sessions.find((session) => session.id === activeId) ?? record;
  const model = models.find((item) => item.key === active?.model) ?? models.find((item) => item.default) ?? models[0];

  // A new session with this model and mode. `handoff` is a note to show in it or a message
  // (with its images) to send once it is open. The id of the session, or null when none
  // was made.
  async function startSession(modelKey, modeKey, handoff = {}) {
    if (!config || creating) return null;
    setCreating(true);
    try {
      const created = await api.createSession({ model: modelKey, mode: modeKey });
      if (memoryMissing(config, created)) flash(t('memory.sessionOff'));
      carry.current = { id: created.id, ...handoff };
      await refreshSessions();
      setDrawerOpen(false);
      openSession(created.id);
      return created.id;
    } catch (error) {
      fail(error);
      return null;
    } finally {
      setCreating(false);
    }
  }

  // The prompt is on the screen before the server has said which models and modes it
  // offers. A first message sent in that moment waits here and goes out with the answer.
  useEffect(() => {
    if (!config || !early.current) return;
    const { text, message, images: attached = [] } = early.current;
    early.current = null;
    startSession(model?.key, mode, { message, images: attached }).then((made) => {
      if (made) return;
      setDraft(text);
      setImages(attached);
    });
  }, [config]);

  // A notice for a frame of the stream while the app is in the background: that a question
  // waits or that the turn has ended, never what it is about.
  function notice(frame) {
    const kind = shouldNotify({ hidden: document.hidden, enabled: settings.notifications, permission: globalThis.Notification?.permission, frame });
    if (!kind) return;
    if (kind === 'permission') {
      // A call that is answered without a question is no reason for a notice: a tool the
      // user said not to ask about again, the command typed in bash mode. A stop for a
      // custom tool alone has no permission question either (its own frame told of it).
      const stopped = frame.type === 'session.status_idle';
      const asked = stopped ? state.pending : [{ id: frame.id, key: toolKey(frame) }];
      const typed = stopped ? typedBash : typedBashCall([...state.rows, { kind: 'tool', id: frame.id, key: toolKey(frame), input: frame.input, asking: true }]);
      if (!asked.some((item) => !allowTools.includes(item.key) && item.id !== typed)) return;
    }
    showNotice(kind, t(`notify.${kind}`), { registration: worker.current });
  }

  function sideSay(text) {
    clearTimeout(sideTimer.current);
    setSideNote(text);
    sideTimer.current = setTimeout(() => setSideNote(null), SIDE_NOTE_MS);
  }

  // Turns notices on or off. Turning them on asks the browser for its permission; `say`
  // gets a line about the outcome.
  async function setNotifications(wanted, say) {
    if (!wanted) {
      update({ notifications: false });
      return say(t('notify.off'));
    }
    if (!('Notification' in window)) return say(t('cmd.unavailable'));
    let permission = Notification.permission;
    if (permission === 'default') permission = (await Promise.resolve(Notification.requestPermission()).catch(() => 'denied')) ?? Notification.permission;
    if (permission !== 'granted') return say(t('notify.blocked'), 'error');
    update({ notifications: true });
    return say(t('notify.on'));
  }

  // Installs the app where the browser offers it, and says how where it does not.
  async function runInstall(say) {
    const how = installState();
    if (how === 'available') return say(t((await promptInstall()) ? 'install.done' : 'install.cancelled'));
    if (how === 'ios') return say(t('install.ios'));
    return say(t(how === 'installed' ? 'install.already' : 'cmd.unavailable'));
  }

  function flash(text) {
    clearTimeout(hintTimer.current);
    setHint(text);
    hintTimer.current = setTimeout(() => setHint(null), HINT_MS);
  }

  // Puts the open session in a permission mode (its tools change at once); without a
  // session the mode is kept for the one that is made next. Not while the agent works.
  // False when the mode could not be changed.
  async function switchMode(next) {
    if (!config || switching.current) return false;
    if (state.status === 'running') {
      flash(t('mode.running'));
      return false;
    }
    if (next === mode) return true;
    if (!activeId) {
      setMode(next);
      return true;
    }
    switching.current = true;
    try {
      setMode((await api.setMode(activeId, next)).mode);
      return true;
    } catch (error) {
      if (error.code === 'session_running') flash(t('mode.running'));
      else fail(error);
      return false;
    } finally {
      switching.current = false;
    }
  }

  // the next permission mode, in the order the server lists them
  function cycleMode() {
    if (config) switchMode(nextMode(mode, config.modes));
  }

  // The answer to a permission question: 1 yes, 2 yes and don't ask again, 3 no. The
  // question leaves the screen at once; the answer goes out when the session waits for it.
  function answer(item, choice, denyMessage) {
    setSent((list) => [...list, item.id]);
    if (choice === 2) setAllowTools((list) => [...new Set([...list, item.key])]);
    gate.current.submit({ session: activeId, item, body: choiceToBody(item, choice, denyMessage) });
  }

  // The answer to a call of a custom tool, written by custom.js. Like a permission answer
  // it leaves the screen at once and goes out when the session waits for it.
  function answerCustom(call, body) {
    setSent((list) => [...list, call.id]);
    gate.current.submit({ session: activeId, item: call, custom: body });
  }

  // If an answer cannot be sent, the question comes back. The answer to a task list has
  // no question to come back to: it is sent again a few times, then the error is shown.
  function deliver({ session, item, body, custom }) {
    if (custom) {
      const again = () => setSent((list) => list.filter((id) => id !== item.id));
      api
        .custom(session, custom)
        .then((answered) => {
          // an approved plan goes on in the mode the user picked
          if (answered?.mode && session === live.current.activeId) setMode(answered.mode);
        })
        .catch((error) => {
          if (needsUser(item)) {
            fail(error);
            again();
            return;
          }
          const count = (tries.current.get(item.id) ?? 0) + 1;
          tries.current.set(item.id, count);
          if (count < TODO_TRIES) setTimeout(again, RETRY_MS * count);
          else fail(error);
        });
      return;
    }
    api.confirm(session, body).catch((error) => {
      fail(error);
      setSent((list) => list.filter((id) => id !== item.id));
      setAllowTools((list) => list.filter((key) => key !== item.key)); // asked again, not allowed without a word again
    });
  }

  // Deletes a session after the list asked once. The open one is closed first, so its
  // stream does not report a session that is gone. False when it could not be deleted.
  async function removeSession(session) {
    if (session.id === live.current.activeId) openSession(null);
    try {
      await api.deleteSession(session.id);
    } catch (error) {
      if (error.code !== 'not_found') {
        fail(error);
        return false;
      }
    }
    await refreshSessions().catch(() => {});
    return true;
  }

  // A skill picked in the panel: its name goes to the prompt, ready for the request.
  function fillSkill(name) {
    setDraft(`/${name} `);
    setPanelDrawer(false);
    prompt.current?.focus();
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
    else if (note.picker.kind === 'theme') update({ theme: option.value });
    else openSession(option.value);
  }

  function runTheme(args, input, say) {
    const wanted = args.toLowerCase();
    if (!wanted) {
      const options = THEMES.map((theme) => ({ value: theme, label: t(`settings.theme.${theme}`), note: theme === settings.theme ? t('model.current') : '' }));
      addNote(input, [line(t('theme.pick'))], { kind: 'theme', options });
    } else if (THEMES.includes(wanted)) {
      update({ theme: wanted });
      say(t('theme.set', { theme: t(`settings.theme.${wanted}`) }));
    } else say(t('theme.unknown', { name: args }), 'error');
  }

  async function runRename(args, say) {
    if (!activeId) return say(t('session.needed'), 'error');
    if (!args) return say(t('rename.usage'));
    try {
      const { title } = await api.rename(activeId, args);
      setRecord((current) => (current ? { ...current, title } : current));
      await refreshSessions().catch(() => {});
      return say(t('rename.done', { title }));
    } catch (error) {
      return fail(error);
    }
  }

  // The conversation as a Markdown file, made in the browser: nothing is sent anywhere.
  function runExport(say) {
    if (!state.rows.some((row) => row.kind !== 'notice')) return say(t('export.none'));
    const now = new Date();
    const title = activeId && active ? titleOf(active) : 'CMA Desk';
    const name = exportName(title, now);
    const url = URL.createObjectURL(new Blob([exportMarkdown({ title, model: model?.label ?? '-', exportedAt: now.toISOString(), rows: state.rows })], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return say(t('export.done', { name }));
  }

  async function runCopy(say) {
    const answered = lastAnswer(state.rows);
    if (!answered) return say(t('copy.none'));
    try {
      await navigator.clipboard.writeText(answered);
      return say(t('copy.done'));
    } catch {
      return say(t('copy.failed'), 'error');
    }
  }

  // `/plan` turns plan mode on; what follows the command is sent as the first request in it.
  async function runPlan(args, say) {
    if (!config?.modes.includes('plan')) return say(t('plan.unavailable'), 'error');
    if (!(await switchMode('plan'))) return undefined;
    say(t('plan.on'));
    return args ? send(args, args, 'plan') : undefined;
  }

  function runCommand({ name, args }, input) {
    const say = (text, level) => addNote(input, [line(text, level)]);
    if (name === 'help') addNote(input, helpNote({ hidden: hiddenCommands }));
    else if (name === 'notifications') setNotifications(!settings.notifications, say);
    else if (name === 'install') runInstall(say);
    else if (name === 'status') addNote(input, statusNote({ model: model?.label, mode, regions: config?.regions }));
    else if (name === 'usage' || name === 'cost') addNote(input, usageNote(state.usage));
    else if (name === 'context') addNote(input, contextNote(state.context));
    else if (name === 'todos') addNote(input, todosNote(state.todos));
    else if (name === 'permissions') addNote(input, permissionsNote({ mode, allowTools, modes: config?.modes ?? [] }));
    else if (name === 'config') addNote(input, configNote({ settings, attach: config?.attach }));
    else if (name === 'theme') runTheme(args, input, say);
    else if (name === 'rename') runRename(args, say);
    else if (name === 'export') runExport(say);
    else if (name === 'copy') runCopy(say);
    else if (name === 'plan') runPlan(args, say);
    else if (name === 'mcp') addNote(input, mcpNote({ mcp: config?.mcp, regions: config?.regions }));
    else if (name === 'skills') addNote(input, skillsNote(skills));
    else if (name === 'memory') {
      if (config?.memory) setMemoryInput(input);
      else say(t('memory.off'), 'error');
    }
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
    }
  }

  // Sends a message of the user with the images attached: `text` as typed (it goes back
  // into the prompt when the message cannot be sent), `message` as the agent gets it.
  async function send(text, message, modeKey = mode) {
    if (message.startsWith('!') && modeKey === 'plan') {
      flash(t('plan.noBash'));
      setDraft(text);
      return;
    }
    const attached = images;
    setImages([]);
    const body = message || imageLabels(attached.length); // images alone still need a line of text
    const back = () => {
      setDraft(text);
      setImages(attached);
    };
    if (!activeId) {
      // the first message opens a session and is sent once that session is on the screen
      if (!config) early.current = { text, message: body, images: attached };
      else if (!(await startSession(model?.key, modeKey, { message: body, images: attached }))) back();
      return;
    }
    try {
      quiet.current = Date.now(); // the wait for the first event starts here
      await api.sendMessage(activeId, body, attached);
    } catch (error) {
      fail(error);
      back();
    }
  }

  async function submit(text) {
    setDraft('');
    atEnd.current = true;
    if (text) setInputs((list) => (list[list.length - 1] === text ? list : [...list, text]));
    const parsed = parseSlash(
      text,
      skills.map((skill) => skill.name),
    );
    if (parsed?.type === 'command') return runCommand(parsed, text);
    if (parsed?.type === 'unknown') return addNote(text, unknownNote(parsed.name));
    return send(text, parsed?.type === 'skill' ? skillMessage(parsed.name, parsed.args) : text);
  }

  // A file that is not an image is saved in the session's folder, where the agent reads it,
  // and its path is put in the prompt. Without a session one is made first.
  async function upload(file, limits) {
    const name = uploadName(file.name);
    const size = formatBytes(limits.uploadBytes);
    if (!(limits.uploadBytes > 0)) return flash(t('attach.noUpload'));
    if (file.size > limits.uploadBytes) return flash(t('attach.tooLarge', { name, size }));
    if (file.size === 0) return flash(t('attach.failed', { name }));
    const id = live.current.activeId ?? (await startSession(model?.key, mode));
    if (!id) return undefined;
    flash(t('attach.uploading', { name }));
    try {
      const saved = await api.uploadFile(id, name, file);
      setDraft((current) => `${current && !/\s$/.test(current) ? `${current} ` : current}${saved.path} `);
      flash(t('attach.uploaded', { name }));
      return loadFiles(id);
    } catch (error) {
      if (error.code === 'unauthorized') return undefined;
      return flash(t(error.code === 'too_large' ? 'attach.tooLarge' : 'attach.failed', { name, size }));
    }
  }

  // Files from the button, the clipboard or a drop. Images go with the next message, made
  // smaller in the browser until they fit; anything else is uploaded.
  async function attach(list) {
    const limits = config?.attach;
    if (!limits) return;
    const { images: pictures, others } = splitFiles(list);
    let kept = live.current.images;
    for (const file of pictures) {
      if (kept.length >= limits.images) {
        flash(t('attach.tooMany', { n: limits.images }));
        break;
      }
      const room = limits.imageChars - kept.reduce((sum, image) => sum + image.chars, 0);
      try {
        kept = [...kept, { id: noteId(), name: file.name, ...(await encodeImage(file, room, browserImages)) }];
        setImages(kept);
      } catch (error) {
        flash(t(error.message === 'unreadable' ? 'attach.unreadable' : 'attach.imageTooLarge'));
      }
    }
    for (const file of others) await upload(file, limits);
    if (!window.matchMedia(TOUCH).matches) prompt.current?.focus();
  }

  const hiddenCommands = [
    ...(install === 'available' || install === 'ios' ? [] : ['install']),
    ...(config && !config.modes.includes('plan') ? ['plan'] : []),
    ...(config && !config.memory ? ['memory'] : []),
  ];

  // The memory dialog closed: the command gets its line of output, as every command does.
  function closeMemory({ count }) {
    addNote(memoryInput, [line(count === null ? t('memory.closed') : t('tool.memoryCount', { n: count }))]);
    setMemoryInput(null);
  }

  // the line under the prompt: a hint on the left, the model and the permission mode on the right
  const foot = (
    <div className="prompt-foot">
      <span role="status">{hint ?? t(draft.startsWith('!') ? 'prompt.bashOn' : 'prompt.shortcuts')}</span>
      <span>
        {model?.label}
        {mode ? (
          <>
            {' · '}
            <button
              type="button"
              className={`mode-switch${mode === 'bypass' ? ' is-warn' : mode === 'plan' ? ' is-plan' : ''}`}
              title={t('mode.switch')}
              onClick={() => {
                cycleMode();
                if (!window.matchMedia(TOUCH).matches) prompt.current?.focus(); // the caret stays in the prompt
              }}
            >
              {modeLabel(mode)}
            </button>
            <span className="foot-keys" aria-hidden="true">
              {' (⇧⇥)'}
            </span>
          </>
        ) : null}
      </span>
    </div>
  );

  return (
    <div className={`app${signedIn && settings.sidebarOpen ? '' : ' is-collapsed'}${drawerOpen ? ' is-drawer' : ''}${signedIn && settings.panelOpen ? ' has-panel' : ''}${panelDrawer ? ' is-panel-drawer' : ''}`}>
      {signedIn ? (
        <Sidebar
          sessions={sessions}
          models={models}
          activeId={activeId}
          username={me?.username}
          creating={creating || !config}
          settings={settings}
          install={install}
          canNotify={'Notification' in window}
          note={sideNote}
          onNew={() => startSession(model?.key, mode)}
          onPick={() => setDrawerOpen(false)}
          onDelete={removeSession}
          onSetting={update}
          onNotifications={(wanted) => setNotifications(wanted, sideSay)}
          onInstall={() => runInstall(sideSay)}
          onSignOut={signOut}
        />
      ) : null}
      {drawerOpen || panelDrawer ? (
        <div
          className="scrim"
          onClick={() => {
            setDrawerOpen(false);
            setPanelDrawer(false);
          }}
        />
      ) : null}
      <main className="term">
        {signedIn ? (
          <header className="topbar">
            <button type="button" className="icon-button" aria-label={sidebarShown ? t('sidebar.hide') : t('sidebar.show')} aria-expanded={sidebarShown} onClick={toggleSidebar}>
              <ColumnIcon side="left" />
            </button>
            <h1 className="topbar-title">{activeId && active ? titleOf(active) : 'CMA Desk'}</h1>
            <button type="button" className="icon-button" aria-label={panelShown ? t('panel.hide') : t('panel.show')} aria-expanded={panelShown} onClick={togglePanel}>
              <ColumnIcon side="right" />
            </button>
          </header>
        ) : null}
        {updater ? (
          <p className="update" role="status">
            <span>{t('update.notice')}</span>
            <button type="button" className="text-button" onClick={updater}>
              {t('update.reload')}
            </button>
          </p>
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
          {!online && !(signedIn && activeId) ? (
            <p className="banner is-info" role="status">
              {t('offline.notice')}
            </p>
          ) : null}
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
              <StatusLine state={state} link={link} quiet={quiet} />
              {memoryInput !== null ? (
                // it stays until the user closes it: a question of the agent waits behind it,
                // so nothing typed in the editor is lost
                <>
                  <MemoryDialog onClose={closeMemory} />
                  {foot}
                </>
              ) : ask ? (
                <>
                  <PermissionDialog key={ask.id} pending={ask} canRemember={(config?.askable ?? []).includes(ask.key)} onChoice={(choice, denyMessage) => answer(ask, choice, denyMessage)} />
                  {foot}
                </>
              ) : customAsk?.name === QUESTION ? (
                <>
                  <QuestionDialog key={customAsk.id} call={customAsk} onAnswer={(answers) => answerCustom(customAsk, answerBody(customAsk, answers))} />
                  {foot}
                </>
              ) : customAsk?.name === PLAN ? (
                <>
                  <PlanDialog key={customAsk.id} call={customAsk} modes={config?.modes ?? []} onDecide={(decision) => answerCustom(customAsk, planBody(customAsk, decision))} />
                  {foot}
                </>
              ) : (
                <Prompt
                  value={draft}
                  onChange={setDraft}
                  onSubmit={submit}
                  onStop={interrupt}
                  history={inputs}
                  skills={skills}
                  hidden={hiddenCommands}
                  running={state.status === 'running'}
                  inputRef={prompt}
                  files={files.id === activeId ? files.list : null}
                  attachments={images.map((image, index) => ({ id: image.id, label: `[Image #${index + 1}]`, name: t('attach.image', { n: index + 1 }) }))}
                  onAttach={config?.attach ? attach : undefined}
                  onRemove={(id) => setImages((list) => list.filter((image) => image.id !== id))}
                >
                  {foot}
                </Prompt>
              )}
            </div>
          ) : null}
        </div>
      </main>
      {signedIn ? (
        <SidePanel
          sessionId={activeId}
          files={files.id === activeId ? files.list : null}
          filesFailed={files.id === activeId && files.failed}
          skills={skills}
          mcp={config?.mcp}
          regions={config?.regions}
          onRefresh={() => activeId && loadFiles(activeId)}
          onSkill={fillSkill}
        />
      ) : null}
    </div>
  );
}
