import test from 'node:test';
import assert from 'node:assert/strict';
import { createHeightSetter, createInstaller, followViewport, registerServiceWorker, setBadge, shouldNotify, showNotice } from '../ui/pwa.js';

// Something that takes listeners, as a window, a registration or a worker does.
function target(fields = {}) {
  const listeners = new Map();
  return {
    ...fields,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== listener));
    },
    emit(type, event = {}) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    },
    count: (type) => (listeners.get(type) ?? []).length,
  };
}

function setup({ controller = null, waiting = null } = {}) {
  const posted = [];
  const worker = (state) => target({ state, postMessage: (message) => posted.push(message) });
  const registration = target({ installing: null, waiting: waiting ? worker('installed') : null, updates: 0, update: async () => void (registration.updates += 1) });
  const container = target({ controller, register: async () => registration });
  const page = target({ visibilityState: 'visible' });
  let reloads = 0;
  const updates = [];
  const clock = { now: 0 };
  const options = { onUpdate: (apply) => updates.push(apply), container, reload: () => void (reloads += 1), page, now: () => clock.now };
  // a new worker is found, installs and waits
  const arrive = () => {
    const found = worker('installing');
    registration.installing = found;
    registration.emit('updatefound');
    found.state = 'installed';
    registration.installing = null;
    registration.waiting = found;
    found.emit('statechange');
    return found;
  };
  return { options, registration, container, page, posted, updates, clock, arrive, reloads: () => reloads };
}

test('onUpdate fires only when a controller already exists', async () => {
  const first = setup({ controller: null });
  await registerServiceWorker(first.options);
  first.arrive();
  assert.equal(first.updates.length, 0, 'a first installation is not a new version');

  const later = setup({ controller: {} });
  await registerServiceWorker(later.options);
  assert.equal(later.updates.length, 0, 'nothing before a worker has installed');
  later.arrive();
  assert.equal(later.updates.length, 1);
  assert.equal(typeof later.updates[0], 'function');
});

test('a worker that was already waiting when the page opened is announced', async () => {
  const s = setup({ controller: {}, waiting: true });
  await registerServiceWorker(s.options);
  assert.equal(s.updates.length, 1);
});

test('apply posts SKIP_WAITING and reloads once on controllerchange', async () => {
  const s = setup({ controller: {} });
  await registerServiceWorker(s.options);
  s.arrive();
  s.container.emit('controllerchange');
  assert.equal(s.reloads(), 0, 'a change the page did not ask for does not reload it');
  s.updates[0]();
  assert.deepEqual(s.posted, [{ type: 'SKIP_WAITING' }]);
  assert.equal(s.reloads(), 0, 'not before the new worker has taken over');
  s.container.emit('controllerchange');
  s.container.emit('controllerchange');
  assert.equal(s.reloads(), 1);
});

test('apply reloads at once when no worker is waiting any more', async () => {
  const s = setup({ controller: {} });
  await registerServiceWorker(s.options);
  s.arrive();
  s.registration.waiting = null; // another window switched already
  s.updates[0]();
  assert.deepEqual(s.posted, []);
  assert.equal(s.reloads(), 1);
});

test('nothing happens where service workers are not available or the registration fails', async () => {
  assert.equal(await registerServiceWorker({ onUpdate: () => assert.fail('no update'), container: undefined }), null);
  const failing = target({
    controller: null,
    register: async () => {
      throw new Error('SecurityError');
    },
  });
  assert.equal(await registerServiceWorker({ onUpdate: () => assert.fail('no update'), container: failing, page: target({}) }), null);
});

test('the page asks for a new version when it is shown again, at most once in 15 minutes', async () => {
  const s = setup({ controller: {} });
  await registerServiceWorker(s.options);
  const show = () => {
    s.page.visibilityState = 'visible';
    s.page.emit('visibilitychange');
  };
  s.clock.now = 5 * 60_000;
  show();
  assert.equal(s.registration.updates, 0, 'too soon after the page opened');
  s.clock.now = 16 * 60_000;
  s.page.visibilityState = 'hidden';
  s.page.emit('visibilitychange');
  assert.equal(s.registration.updates, 0, 'not when it is hidden');
  show();
  assert.equal(s.registration.updates, 1);
  s.clock.now = 20 * 60_000;
  show();
  assert.equal(s.registration.updates, 1);
  s.clock.now = 32 * 60_000;
  show();
  assert.equal(s.registration.updates, 2);
});

const idle = (type) => ({ type: 'session.status_idle', stop_reason: { type } });
const on = { hidden: true, enabled: true, permission: 'granted' };

test('shouldNotify: hidden + enabled + granted -> permission / done; otherwise null', () => {
  assert.equal(shouldNotify({ ...on, frame: idle('requires_action') }), 'permission');
  assert.equal(shouldNotify({ ...on, frame: idle('end_turn') }), 'done');
  for (const off of [{ hidden: false }, { enabled: false }, { permission: 'default' }, { permission: 'denied' }]) {
    assert.equal(shouldNotify({ ...on, ...off, frame: idle('requires_action') }), null, JSON.stringify(off));
    assert.equal(shouldNotify({ ...on, ...off, frame: idle('end_turn') }), null, JSON.stringify(off));
  }
  for (const frame of [idle('retries_exhausted'), { type: 'session.status_idle' }, { type: 'session.status_running' }, { type: 'agent.message' }, null, undefined]) {
    assert.equal(shouldNotify({ ...on, frame }), null);
  }
});

test('a tool call that asks is a permission notice too', () => {
  assert.equal(shouldNotify({ ...on, frame: { type: 'agent.tool_use', name: 'bash', evaluated_permission: 'ask' } }), 'permission');
  assert.equal(shouldNotify({ ...on, frame: { type: 'agent.mcp_tool_use', name: 'web___search', evaluated_permission: 'ask' } }), 'permission');
  assert.equal(shouldNotify({ ...on, frame: { type: 'agent.tool_use', name: 'bash', evaluated_permission: 'allow' } }), null);
  assert.equal(shouldNotify({ ...on, hidden: false, frame: { type: 'agent.tool_use', name: 'bash', evaluated_permission: 'ask' } }), null);
});

test('a notice goes through the service worker when there is one, with its fixed text only', async () => {
  const shown = [];
  await showNotice('permission', 'Permission needed', { registration: { showNotification: async (title, options) => void shown.push([title, options]) } });
  assert.deepEqual(shown, [['CMA Desk', { body: 'Permission needed', tag: 'cmad-permission', icon: '/icons/icon-192.png' }]]);

  const made = [];
  class Notice {
    constructor(title, options) {
      made.push([title, options]);
    }
    close() {}
  }
  await showNotice('done', 'Turn finished', { registration: null, Notice });
  assert.deepEqual(made, [['CMA Desk', { body: 'Turn finished', tag: 'cmad-done', icon: '/icons/icon-192.png' }]]);
});

test('a notice that cannot be shown does not throw', async () => {
  class Refuses {
    constructor() {
      throw new TypeError('Illegal constructor');
    }
  }
  await showNotice('done', 'Turn finished', { registration: null, Notice: Refuses });
  await showNotice('done', 'Turn finished', { registration: null, Notice: undefined });
  await showNotice('done', 'Turn finished', {
    registration: {
      showNotification: async () => {
        throw new Error('denied');
      },
    },
  });
});

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';
const IPAD_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const DESKTOP_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const browser = ({ userAgent = DESKTOP_CHROME, maxTouchPoints = 0, standalone = false, iosStandalone } = {}) =>
  target({ navigator: { userAgent, maxTouchPoints, standalone: iosStandalone }, matchMedia: (query) => ({ matches: query === '(display-mode: standalone)' && standalone }) });

test('installState is ios on iOS Safari without beforeinstallprompt', () => {
  assert.equal(createInstaller(browser({ userAgent: IPHONE_SAFARI, maxTouchPoints: 5 })).installState(), 'ios');
  assert.equal(createInstaller(browser({ userAgent: IPAD_SAFARI, maxTouchPoints: 5 })).installState(), 'ios', 'an iPad says it is a Mac');
  assert.equal(createInstaller(browser({ userAgent: IPAD_SAFARI, maxTouchPoints: 0 })).installState(), 'unavailable', 'Safari on a Mac');
  assert.equal(createInstaller(browser({ userAgent: IPHONE_CHROME, maxTouchPoints: 5 })).installState(), 'unavailable', 'another browser on iOS');
  assert.equal(createInstaller(browser({ userAgent: IPHONE_SAFARI, maxTouchPoints: 5, iosStandalone: true })).installState(), 'installed');
});

test('installState is available after beforeinstallprompt, and promptInstall resolves with the choice', async () => {
  for (const [outcome, expected] of [['accepted', true], ['dismissed', false]]) {
    const win = browser();
    const installer = createInstaller(win);
    let changes = 0;
    installer.subscribe(() => void (changes += 1));
    assert.equal(installer.installState(), 'unavailable');
    assert.equal(await installer.promptInstall(), false, 'nothing to prompt with');
    let prevented = false;
    let prompted = 0;
    win.emit('beforeinstallprompt', { preventDefault: () => void (prevented = true), prompt: async () => void (prompted += 1), userChoice: Promise.resolve({ outcome }) });
    assert.equal(prevented, true, 'the browser does not show its own prompt');
    assert.equal(installer.installState(), 'available');
    assert.equal(changes, 1);
    assert.equal(await installer.promptInstall(), expected);
    assert.equal(prompted, 1);
    assert.equal(installer.installState(), 'unavailable', 'a prompt can be used once');
    assert.equal(await installer.promptInstall(), false);
  }
});

test('installState is installed in a standalone window and after appinstalled', () => {
  assert.equal(createInstaller(browser({ standalone: true })).installState(), 'installed');
  const win = browser();
  const installer = createInstaller(win);
  win.emit('beforeinstallprompt', { preventDefault() {}, prompt: async () => {}, userChoice: Promise.resolve({ outcome: 'accepted' }) });
  win.emit('appinstalled');
  assert.equal(installer.installState(), 'installed');
});

test('setBadge sets the count, clears at 0, and does nothing without the API', () => {
  const calls = [];
  const nav = { setAppBadge: async (count) => void calls.push(['set', count]), clearAppBadge: async () => void calls.push(['clear']) };
  setBadge(2, nav);
  setBadge(0, nav);
  assert.deepEqual(calls, [['set', 2], ['clear']]);
  setBadge(1, {});
  setBadge(1, undefined);
  setBadge(1, { setAppBadge: () => Promise.reject(new Error('NotAllowedError')) });
});

test('followViewport gives the height the keyboard leaves free on a touch screen', () => {
  const viewport = target({ height: 844, scale: 1 });
  const scrolls = [];
  const win = { innerHeight: 844, visualViewport: viewport, matchMedia: () => ({ matches: true }), scrollTo: (...at) => scrolls.push(at) };
  const heights = [];
  const stop = followViewport(win, (height) => heights.push(height));
  assert.deepEqual(heights, [null], 'nothing covers the window at the start');
  viewport.height = 508.4; // the keyboard is up
  viewport.emit('resize');
  assert.deepEqual(heights, [null, 508]);
  assert.deepEqual(scrolls, [[0, 0]], 'the page is not left scrolled under the keyboard');
  viewport.height = 794; // a toolbar came in: not a keyboard
  viewport.emit('resize');
  assert.deepEqual(heights, [null, 508, null]);
  viewport.height = 422;
  viewport.scale = 2; // zoomed in by hand
  viewport.emit('resize');
  assert.deepEqual(heights, [null, 508, null, null]);
  stop();
  assert.equal(viewport.count('resize'), 0);
});

test('followViewport does nothing with a mouse or without the viewport API', () => {
  const viewport = target({ height: 400, scale: 1 });
  const heights = [];
  followViewport({ innerHeight: 900, visualViewport: viewport, matchMedia: () => ({ matches: false }), scrollTo() {} }, (height) => heights.push(height));
  followViewport({ innerHeight: 900, matchMedia: () => ({ matches: true }), scrollTo() {} }, (height) => heights.push(height))();
  assert.deepEqual(heights, []);
  assert.equal(viewport.count('resize'), 0);
});

test('the height of the app is one rule in a stylesheet of its own, without a style attribute', () => {
  const made = [];
  class Sheet {
    constructor() {
      this.text = null;
      made.push(this);
    }
    replaceSync(text) {
      this.text = text;
    }
  }
  const doc = { adoptedStyleSheets: ['the page stylesheet'] };
  const setHeight = createHeightSetter({ doc, Sheet });
  assert.equal(made.length, 0, 'nothing is made before a keyboard shows');
  setHeight(508);
  assert.equal(made.length, 1);
  assert.deepEqual(doc.adoptedStyleSheets, ['the page stylesheet', made[0]]);
  assert.equal(made[0].text, '.app{height:508px}');
  setHeight(null);
  assert.equal(made[0].text, '');
  setHeight(420);
  assert.equal(made.length, 1, 'the same stylesheet is used again');
  assert.equal(made[0].text, '.app{height:420px}');
});

test('the height setter does nothing where a stylesheet cannot be made', () => {
  class Refuses {
    constructor() {
      throw new TypeError('Illegal constructor');
    }
  }
  const doc = { adoptedStyleSheets: [] };
  const setHeight = createHeightSetter({ doc, Sheet: Refuses });
  setHeight(508);
  setHeight(null);
  assert.deepEqual(doc.adoptedStyleSheets, []);
  createHeightSetter({ doc, Sheet: undefined })(508);
});
