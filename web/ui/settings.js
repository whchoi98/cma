// What the browser remembers about the screen: five values under one key. Nothing of a
// conversation is kept here; a key that is not one of the five is never written.

export const SETTINGS_KEY = 'cmad.settings';

export const DEFAULT_SETTINGS = Object.freeze({ lang: 'en', theme: 'system', notifications: false, sidebarOpen: true, panelOpen: false });

const oneOf = (...values) => (value) => values.includes(value);
const isBoolean = (value) => typeof value === 'boolean';
const VALID = {
  lang: oneOf('en', 'ko'),
  theme: oneOf('system', 'dark', 'light'),
  notifications: isBoolean,
  sidebarOpen: isBoolean,
  panelOpen: isBoolean,
};

// The five settings: each value of `source` that is valid, the one of `base` otherwise.
function pick(source, base) {
  const settings = { ...base };
  if (!source || typeof source !== 'object') return settings;
  for (const key of Object.keys(VALID)) {
    if (Object.hasOwn(source, key) && VALID[key](source[key])) settings[key] = source[key];
  }
  return settings;
}

// The stored settings. A value that is missing, damaged or of the wrong kind is the default;
// a storage that cannot be read (private browsing, a blocked site) gives the defaults.
export function loadSettings(storage) {
  let stored = null;
  try {
    stored = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? 'null');
  } catch {
    stored = null;
  }
  return pick(stored, DEFAULT_SETTINGS);
}

// The settings with `patch` applied, written back and returned. An invalid value in the
// patch leaves that setting as it was. When the storage refuses the write the settings
// still hold for this page.
export function saveSettings(storage, patch) {
  const settings = pick(patch, loadSettings(storage));
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // the caller still gets the settings; createStorage below keeps them for the page
  }
  return settings;
}

// The storage the settings use in the page: `real` (localStorage) when it works. A write the
// browser refuses is kept here instead, so a choice lasts at least as long as the page.
export function createStorage(real) {
  const kept = new Map();
  return {
    getItem(key) {
      if (kept.has(key)) return kept.get(key);
      try {
        return real?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        real.setItem(key, value);
        kept.delete(key);
      } catch {
        kept.set(key, String(value));
      }
    },
  };
}
