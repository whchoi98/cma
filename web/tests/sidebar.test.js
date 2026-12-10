import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLang } from '../ui/i18n.js';
import { loadJsx, textOf } from './helpers/load-jsx.js';

const { Sidebar, groupByDay } = await loadJsx('ui/Sidebar.jsx');

// Local times, so the test reads the same in every time zone.
const at = (year, month, day, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute);
const NOW = at(2026, 12, 10, 15, 30);
const session = (id, when, fields = {}) => ({ id, title: `title ${id}`, model: 'sonnet', mode: 'ask', createdAt: when instanceof Date ? when.toISOString() : when, ...fields });

test('sessions are grouped into today, yesterday and earlier, in that order', () => {
  const sessions = [session('a', at(2026, 12, 10, 9)), session('b', at(2026, 12, 10, 0, 0)), session('c', at(2026, 12, 9, 23, 59)), session('d', at(2026, 12, 8, 23, 59)), session('e', at(2026, 11, 1))];
  const groups = groupByDay(sessions, NOW);
  assert.deepEqual(
    groups.map((group) => [group.key, group.sessions.map((item) => item.id)]),
    [
      ['today', ['a', 'b']],
      ['yesterday', ['c']],
      ['earlier', ['d', 'e']],
    ],
  );
});

test('a group without sessions is left out', () => {
  assert.deepEqual(groupByDay([], NOW), []);
  const groups = groupByDay([session('old', at(2026, 10, 3))], NOW);
  assert.deepEqual(
    groups.map((group) => group.key),
    ['earlier'],
  );
});

test('yesterday is the day before, also on the first of a month', () => {
  const groups = groupByDay([session('a', at(2026, 11, 30, 22))], at(2026, 12, 1, 1));
  assert.deepEqual(
    groups.map((group) => group.key),
    ['yesterday'],
  );
});

test('a session without a readable date is earlier; one dated after now is today', () => {
  const groups = groupByDay([session('skew', at(2026, 12, 10, 15, 31)), session('none', ''), session('bad', 'not a date')], NOW);
  assert.deepEqual(
    groups.map((group) => [group.key, group.sessions.map((item) => item.id)]),
    [
      ['today', ['skew']],
      ['earlier', ['none', 'bad']],
    ],
  );
});

const MODELS = [
  { key: 'opus', label: 'Opus 5.5' },
  { key: 'sonnet', label: 'Sonnet 5.5', default: true },
];
const SETTINGS = { lang: 'en', theme: 'system', notifications: false, sidebarOpen: true, panelOpen: false };
const render = (props = {}) =>
  renderToStaticMarkup(
    createElement(Sidebar, {
      sessions: [session('s1', at(2026, 12, 10, 9), { title: '성수동 주말 나들이', model: 'opus' }), session('s2', at(2026, 12, 9, 9), { title: 'New session' }), session('s3', at(2026, 12, 1, 9), { title: '부동산 추세 보고서', model: 'retired' })],
      models: MODELS,
      activeId: 's1',
      username: 'demo',
      settings: SETTINGS,
      now: NOW,
      ...props,
    }),
  );

test('the list shows the day headings and the title and model of each session', () => {
  const html = render();
  const shown = textOf(html);
  assert.match(shown, /Today\s*성수동 주말 나들이\s*Opus 5\.5/);
  assert.match(shown, /Yesterday\s*New session\s*Sonnet 5\.5/);
  assert.match(shown, /Earlier\s*부동산 추세 보고서\s*retired/, 'a model the server no longer offers shows its key');
  assert.match(html, /href="#\/s\/s1"[^>]*aria-current="page"/);
  assert.doesNotMatch(html, / style=/);
});

test('every session has a delete button named after it', () => {
  const html = render();
  assert.match(html, /<button[^>]*aria-label="Delete session: 성수동 주말 나들이"/);
  assert.match(html, /<button[^>]*aria-label="Delete session: 부동산 추세 보고서"/);
});

test('the foot shows the user, the language and theme choices and sign out', () => {
  const html = render({ settings: { ...SETTINGS, lang: 'en', theme: 'dark' } });
  const shown = textOf(html);
  assert.match(shown, /demo/);
  assert.match(shown, /Language\s*English\s*한국어/);
  assert.match(shown, /Theme\s*System\s*Dark\s*Light/);
  assert.match(shown, /Sign out/);
  assert.match(html, /<button[^>]*aria-pressed="true"[^>]*>English<\/button>/);
  assert.match(html, /<button[^>]*aria-pressed="false"[^>]*>한국어<\/button>/);
  assert.match(html, /<button[^>]*aria-pressed="true"[^>]*>Dark<\/button>/);
  assert.match(html, /<button[^>]*aria-pressed="false"[^>]*>System<\/button>/);
});

test('the list reads in Korean when the language is Korean', () => {
  setLang('ko');
  try {
    const shown = textOf(render({ settings: { ...SETTINGS, lang: 'ko' } }));
    assert.match(shown, /오늘\s*성수동 주말 나들이/);
    assert.match(shown, /어제\s*새 세션/);
    assert.match(shown, /언어\s*English\s*한국어/);
    assert.match(shown, /테마\s*시스템\s*다크\s*라이트/);
  } finally {
    setLang('en');
  }
});

test('an empty list says so', () => {
  assert.match(textOf(render({ sessions: [] })), /No sessions yet/);
});

test('the notifications row and the install item show only where they can work', () => {
  const plain = textOf(render());
  assert.doesNotMatch(plain, /Notifications|Install app/);
  const html = render({ canNotify: true, install: 'available', settings: { ...SETTINGS, notifications: true } });
  assert.match(textOf(html), /Notifications\s*Off\s*On/);
  assert.match(html, /<button[^>]*aria-pressed="true"[^>]*>On<\/button>/);
  assert.match(html, /<button[^>]*>Install app<\/button>/);
  assert.match(textOf(render({ install: 'ios' })), /Install app/);
  assert.doesNotMatch(textOf(render({ install: 'installed' })), /Install app/);
});

test('a line about the last change of a setting shows under the settings', () => {
  const html = render({ note: 'Notifications are blocked for this site. Allow them in the browser settings.' });
  assert.match(html, /<p class="settings-note" role="status">Notifications are blocked for this site\./);
});
