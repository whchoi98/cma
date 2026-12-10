import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, SETTINGS_KEY, createStorage, loadSettings, saveSettings } from '../ui/settings.js';

// localStorage as far as the settings use it
function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    raw: (key) => items.get(key),
  };
}

const DEFAULTS = { lang: 'en', theme: 'system', notifications: false, sidebarOpen: true, panelOpen: false };

test('the settings live under cmad.settings and start from the defaults', () => {
  assert.equal(SETTINGS_KEY, 'cmad.settings');
  assert.deepEqual(DEFAULT_SETTINGS, DEFAULTS);
});

test('missing or corrupt settings fall back to defaults', () => {
  assert.deepEqual(loadSettings(memoryStorage()), DEFAULTS);
  for (const stored of ['{bad', '"text"', 'null', '[1,2]', '42', '']) {
    assert.deepEqual(loadSettings(memoryStorage({ [SETTINGS_KEY]: stored })), DEFAULTS, `stored: ${stored}`);
  }
});

test('a value of the wrong kind falls back alone; the valid ones are kept', () => {
  const stored = JSON.stringify({ lang: 'fr', theme: 'light', notifications: 'yes', sidebarOpen: false, panelOpen: 1 });
  assert.deepEqual(loadSettings(memoryStorage({ [SETTINGS_KEY]: stored })), { lang: 'en', theme: 'light', notifications: false, sidebarOpen: false, panelOpen: false });
  const inherited = JSON.stringify({ lang: 'constructor', theme: '__proto__' });
  assert.deepEqual(loadSettings(memoryStorage({ [SETTINGS_KEY]: inherited })), DEFAULTS);
});

test('saveSettings merges a patch and keeps other keys', () => {
  const storage = memoryStorage();
  assert.deepEqual(saveSettings(storage, { lang: 'ko' }), { ...DEFAULTS, lang: 'ko' });
  assert.deepEqual(saveSettings(storage, { theme: 'dark', panelOpen: true }), { ...DEFAULTS, lang: 'ko', theme: 'dark', panelOpen: true });
  assert.deepEqual(loadSettings(storage), { ...DEFAULTS, lang: 'ko', theme: 'dark', panelOpen: true });
});

test('an invalid value in a patch leaves the setting as it was', () => {
  const storage = memoryStorage();
  saveSettings(storage, { theme: 'dark' });
  assert.deepEqual(saveSettings(storage, { theme: 'neon', lang: 7, sidebarOpen: 'no' }), { ...DEFAULTS, theme: 'dark' });
});

test('settings never contain conversation text', () => {
  const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ lang: 'ko', draft: '성수동 혼잡도 알려줘' }) });
  saveSettings(storage, { theme: 'light', draft: 'secret', messages: [{ text: 'hello' }], sessions: ['sesn_01'] });
  const written = JSON.parse(storage.raw(SETTINGS_KEY));
  assert.deepEqual(Object.keys(written).sort(), ['lang', 'notifications', 'panelOpen', 'sidebarOpen', 'theme']);
  assert.deepEqual(written, { ...DEFAULTS, lang: 'ko', theme: 'light' });
  assert.doesNotMatch(storage.raw(SETTINGS_KEY), /secret|hello|sesn_01|혼잡도/);
});

test('a storage that fails or is absent gives the defaults and does not stop a save', () => {
  const broken = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    },
  };
  assert.deepEqual(loadSettings(broken), DEFAULTS);
  assert.deepEqual(saveSettings(broken, { lang: 'ko' }), { ...DEFAULTS, lang: 'ko' });
  assert.deepEqual(loadSettings(null), DEFAULTS);
  assert.deepEqual(saveSettings(undefined, { panelOpen: true }), { ...DEFAULTS, panelOpen: true });
});

test('loadSettings hands out a copy, not the defaults themselves', () => {
  const first = loadSettings(memoryStorage());
  first.lang = 'ko';
  assert.equal(loadSettings(memoryStorage()).lang, 'en');
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS));
});

test('createStorage passes reads and writes through to a storage that works', () => {
  const real = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ lang: 'ko' }) });
  const storage = createStorage(real);
  assert.equal(loadSettings(storage).lang, 'ko');
  saveSettings(storage, { theme: 'light' });
  assert.deepEqual(JSON.parse(real.raw(SETTINGS_KEY)), { ...DEFAULTS, lang: 'ko', theme: 'light' });
});

test('a storage that refuses writes keeps the choices for this page', () => {
  const real = {
    getItem: () => null,
    setItem() {
      throw new Error('quota');
    },
  };
  const storage = createStorage(real);
  saveSettings(storage, { lang: 'ko' });
  assert.deepEqual(saveSettings(storage, { theme: 'dark' }), { ...DEFAULTS, lang: 'ko', theme: 'dark' });
  assert.deepEqual(loadSettings(storage), { ...DEFAULTS, lang: 'ko', theme: 'dark' });
});

test('createStorage works when the browser gives no storage at all', () => {
  for (const real of [null, undefined]) {
    const storage = createStorage(real);
    assert.deepEqual(loadSettings(storage), DEFAULTS);
    saveSettings(storage, { panelOpen: true });
    assert.deepEqual(saveSettings(storage, { lang: 'ko' }), { ...DEFAULTS, panelOpen: true, lang: 'ko' });
  }
});
