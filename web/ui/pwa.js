// The app as an installed app: the service worker and its new versions, installation,
// notices while the app is in the background, the badge on its icon, and the height the
// on-screen keyboard leaves free. What these need from the browser is passed in, so they
// run in a test.

const CHECK_MS = 15 * 60 * 1000; // how often an app that stays open asks for a new version

// Registers /sw.js. `onUpdate(apply)` is called when a new version has installed beside
// the one that runs this page; `apply()` lets it take over and reloads the page once it
// has. A first installation is not a new version. Resolves with the registration, or null
// where there is no service worker.
export async function registerServiceWorker({ onUpdate, container = globalThis.navigator?.serviceWorker, reload = () => globalThis.location.reload(), page = globalThis.document, now = Date.now, url = '/sw.js' } = {}) {
  if (!container) return null;
  let registration;
  try {
    registration = await container.register(url);
  } catch {
    return null; // the app works without it
  }
  let applied = false;
  let reloaded = false;
  container.addEventListener('controllerchange', () => {
    if (!applied || reloaded) return;
    reloaded = true;
    reload();
  });
  const apply = () => {
    const waiting = registration.waiting;
    if (!waiting) return reload(); // another window has switched to the new version already
    applied = true;
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return undefined;
  };
  const announce = () => {
    if (container.controller) onUpdate?.(apply);
  };
  const follow = (worker) =>
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed') announce();
    });
  if (registration.waiting) announce();
  follow(registration.installing);
  registration.addEventListener('updatefound', () => follow(registration.installing));

  // The browser looks for a new worker when a page is opened. An installed app can stay
  // open for days, so it also asks when it comes back to the front.
  let checked = now();
  page?.addEventListener?.('visibilitychange', () => {
    if (page.visibilityState !== 'visible' || now() - checked < CHECK_MS) return;
    checked = now();
    registration.update().catch(() => {});
  });
  return registration;
}

const IOS = /iPad|iPhone|iPod/;
const OTHER_IOS_BROWSER = /CriOS|FxiOS|EdgiOS|OPiOS/;

// Whether and how the app can be installed from this window.
//   installState(): 'available' (the browser offered a prompt), 'ios' (Safari on iOS: the
//   Share menu adds it to the home screen), 'installed', 'unavailable'
//   promptInstall(): shows the browser's prompt; true when the user accepted
//   subscribe(listener): called when the state may have changed
export function createInstaller(win) {
  let deferred = null;
  let installed = false;
  const listeners = new Set();
  const changed = () => listeners.forEach((listener) => listener());
  win.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // the app offers the installation itself
    deferred = event;
    changed();
  });
  win.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    changed();
  });
  const standalone = () => Boolean(win.matchMedia?.('(display-mode: standalone)').matches) || win.navigator?.standalone === true;
  const iosSafari = () => {
    const { userAgent = '', maxTouchPoints = 0 } = win.navigator ?? {};
    const ios = IOS.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1); // an iPad says it is a Mac
    return ios && /Safari/.test(userAgent) && !OTHER_IOS_BROWSER.test(userAgent);
  };
  return {
    installState() {
      if (installed || standalone()) return 'installed';
      if (deferred) return 'available';
      return iosSafari() ? 'ios' : 'unavailable';
    },
    async promptInstall() {
      const event = deferred;
      if (!event) return false;
      deferred = null; // a prompt can be shown once
      changed();
      try {
        await event.prompt();
        return (await event.userChoice)?.outcome === 'accepted';
      } catch {
        return false;
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// The browser offers its prompt soon after the page loads, so the listener is set here.
const installer = typeof window === 'undefined' ? null : createInstaller(window);
export const installState = () => installer?.installState() ?? 'unavailable';
export const promptInstall = () => installer?.promptInstall() ?? Promise.resolve(false);
export const onInstallChange = (listener) => installer?.subscribe(listener) ?? (() => {});

// Which notice a frame of the stream is worth while the app is in the background and the
// user turned notices on: 'permission' when the agent waits for an answer, 'done' when a
// turn has ended, null otherwise.
export function shouldNotify({ hidden, enabled, permission, frame }) {
  if (!hidden || !enabled || permission !== 'granted') return null;
  if (frame?.type === 'session.status_idle') {
    const reason = frame.stop_reason?.type;
    return reason === 'requires_action' ? 'permission' : reason === 'end_turn' ? 'done' : null;
  }
  // a question or a plan waits for an answer; a task list is answered by the screen itself
  if (frame?.type === 'agent.custom_tool_use') return frame.name === 'TodoWrite' ? null : 'input';
  // the question is on the screen from the tool call on; the waiting state may come late
  const call = frame?.type === 'agent.tool_use' || frame?.type === 'agent.mcp_tool_use';
  return call && frame.evaluated_permission === 'ask' ? 'permission' : null;
}

// Shows a notice with the fixed text given: never a tool line or a word of the
// conversation. Through the service worker where there is one (Android shows no other);
// a second notice of the same kind takes the place of the first.
export async function showNotice(kind, body, { registration, Notice = globalThis.Notification } = {}) {
  const options = { body, tag: `cmad-${kind}`, icon: '/icons/icon-192.png' };
  try {
    if (registration?.showNotification) {
      await registration.showNotification('CMA Desk', options);
      return;
    }
    const notice = new Notice('CMA Desk', options);
    notice.onclick = () => {
      globalThis.focus?.();
      notice.close();
    };
  } catch {
    // a notice is a convenience: the question waits on the screen either way
  }
}

// The number on the app's icon: how many permission questions wait. 0 clears it.
export function setBadge(count, nav = globalThis.navigator) {
  if (!nav?.setAppBadge) return;
  try {
    const done = count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge?.();
    done?.catch?.(() => {});
  } catch {
    // not allowed here
  }
}

const TOUCH = '(hover: none) and (pointer: coarse)';
const KEYBOARD_MIN = 80; // px; a toolbar that slides in is shorter than this

// On a touch screen the on-screen keyboard covers the lower part of the window without
// making the page shorter. `apply(px)` gets the height that stays visible while a keyboard
// is up and `apply(null)` when it is gone. Returns a function that stops following.
export function followViewport(win, apply) {
  const viewport = win.visualViewport;
  if (!viewport || !win.matchMedia?.(TOUCH).matches) return () => {};
  const update = () => {
    const height = Math.round(viewport.height);
    const covered = viewport.scale === 1 && win.innerHeight - height > KEYBOARD_MIN; // not when zoomed by hand
    apply(covered ? height : null);
    if (covered) win.scrollTo(0, 0); // iOS scrolls the page up under the keyboard
  };
  viewport.addEventListener('resize', update);
  update();
  return () => viewport.removeEventListener('resize', update);
}

// A function that sets the height of the app in px, or gives it back to the stylesheet
// with null. The page's CSP allows no inline style, so the height is one rule in a
// stylesheet made here; it comes after the page's own and wins.
export function createHeightSetter({ doc = globalThis.document, Sheet = globalThis.CSSStyleSheet } = {}) {
  let sheet = null;
  return (px) => {
    try {
      if (!sheet) {
        if (px === null) return;
        sheet = new Sheet();
        doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
      }
      sheet.replaceSync(px === null ? '' : `.app{height:${px}px}`);
    } catch {
      sheet = null; // an older browser: the app keeps the height of the window
    }
  };
}
