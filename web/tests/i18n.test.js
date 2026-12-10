import test from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, getLang, setLang, t } from '../ui/i18n.js';

test('en and ko have the same keys', () => {
  assert.deepEqual(Object.keys(STRINGS.ko).sort(), Object.keys(STRINGS.en).sort());
  for (const lang of ['en', 'ko']) {
    for (const [key, value] of Object.entries(STRINGS[lang])) assert.ok(typeof value === 'string' && value.length > 0, `${lang}.${key}`);
  }
});

test('t falls back to the key for a missing string and fills {vars}', (context) => {
  context.after(() => setLang('en'));
  setLang('en');
  assert.equal(t('no.such.key'), 'no.such.key');
  assert.equal(t('tool.more', { n: 12 }), '… +12 lines (ctrl+o to expand)');
  assert.equal(t('start.model', { model: 'Sonnet 5.5' }), 'model: Sonnet 5.5');
  // a variable the caller did not give stays visible, and a value is never read as a pattern
  assert.equal(t('tool.more'), '… +{n} lines (ctrl+o to expand)');
  assert.equal(t('start.model', { model: '$& {model}' }), 'model: $& {model}');
});

test('setLang switches the language and ignores one it does not have', (context) => {
  context.after(() => setLang('en'));
  setLang('ko');
  assert.equal(getLang(), 'ko');
  assert.equal(t('signin.title'), STRINGS.ko['signin.title']);
  assert.notEqual(STRINGS.ko['signin.title'], STRINGS.en['signin.title']);
  setLang('fr');
  assert.equal(getLang(), 'ko');
});

test('every notice the reducer can emit has a string', () => {
  for (const key of ['notice.interrupted', 'notice.refusal', 'error.retrying', 'error.exhausted', 'error.terminal', 'session.terminated']) {
    assert.ok(Object.hasOwn(STRINGS.en, key), key);
  }
});
