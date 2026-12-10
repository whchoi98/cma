import test from 'node:test';
import assert from 'node:assert/strict';
import { menuFor, promptKey } from '../ui/keys.js';

const HELP = { name: 'help', descriptionKey: 'cmd.help' };
const MODEL = { name: 'model', descriptionKey: 'cmd.model' };
const SKILL = { name: 'seoul-chart', description: 'chart' };

// the state of an empty box with no list open; each test changes what it needs
const box = (over = {}) => ({ value: '', prefix: null, menu: [], index: 0, at: -1, history: [], draft: '', before: '', after: '', ...over });

test('Enter sends the text, Shift+Enter is left to the text area', () => {
  assert.deepEqual(promptKey({ key: 'Enter' }, box({ value: 'hello' })), { type: 'send', text: 'hello' });
  assert.equal(promptKey({ key: 'Enter', shiftKey: true }, box({ value: 'hello' })), null);
});

test('no key does anything while Hangul is being composed', () => {
  for (const key of ['Enter', 'ArrowUp', 'Tab', '?']) {
    assert.equal(promptKey({ key, composing: true }, box({ value: '안녕', history: ['a'], prefix: 'he', menu: [HELP] })), null);
  }
});

test('Enter with the list open runs the highlighted command and fills a skill name', () => {
  assert.deepEqual(promptKey({ key: 'Enter' }, box({ value: '/he', prefix: 'he', menu: [HELP] })), { type: 'send', text: '/help' });
  assert.deepEqual(promptKey({ key: 'Enter' }, box({ value: '/seo', prefix: 'seo', menu: [SKILL] })), { type: 'fill', text: '/seoul-chart ' });
});

test('Enter on a fully typed name sends what was typed', () => {
  assert.deepEqual(promptKey({ key: 'Enter' }, box({ value: '/help', prefix: 'help', menu: [HELP] })), { type: 'send', text: '/help' });
});

test('Tab fills the highlighted name and is left alone when no list is open', () => {
  assert.deepEqual(promptKey({ key: 'Tab' }, box({ value: '/', prefix: '', menu: [MODEL, HELP], index: 1 })), { type: 'fill', text: '/help ' });
  assert.equal(promptKey({ key: 'Tab' }, box({ value: 'hello' })), null);
  assert.equal(promptKey({ key: 'Tab', shiftKey: true }, box({ value: '/', prefix: '', menu: [MODEL] })), null);
});

test('the arrows move through the open list and wrap around', () => {
  const open = { value: '/', prefix: '', menu: [MODEL, HELP, SKILL] };
  assert.deepEqual(promptKey({ key: 'ArrowDown' }, box({ ...open, index: 2 })), { type: 'menu', index: 0 });
  assert.deepEqual(promptKey({ key: 'ArrowUp' }, box({ ...open, index: 0 })), { type: 'menu', index: 2 });
});

test('ArrowUp walks back through earlier input and ArrowDown returns to the draft', () => {
  const history = ['first', 'second'];
  assert.deepEqual(promptKey({ key: 'ArrowUp' }, box({ value: 'dra', history })), { type: 'recall', at: 0, text: 'second' });
  assert.deepEqual(promptKey({ key: 'ArrowUp' }, box({ value: 'second', history, at: 0 })), { type: 'recall', at: 1, text: 'first' });
  assert.equal(promptKey({ key: 'ArrowUp' }, box({ value: 'first', history, at: 1 })), null);
  assert.deepEqual(promptKey({ key: 'ArrowDown' }, box({ value: 'first', history, at: 1 })), { type: 'recall', at: 0, text: 'second' });
  assert.deepEqual(promptKey({ key: 'ArrowDown' }, box({ value: 'second', history, at: 0, draft: 'dra' })), { type: 'recall', at: -1, text: 'dra' });
  assert.equal(promptKey({ key: 'ArrowDown' }, box({ value: 'dra', history })), null);
});

test('the arrows stay in a text of several lines until the caret is on its first or last line', () => {
  const history = ['earlier'];
  assert.equal(promptKey({ key: 'ArrowUp' }, box({ value: 'a\nb', history, before: 'a\nb' })), null);
  assert.deepEqual(promptKey({ key: 'ArrowUp' }, box({ value: 'a\nb', history, before: 'a', after: '\nb' })), { type: 'recall', at: 0, text: 'earlier' });
  assert.equal(promptKey({ key: 'ArrowDown' }, box({ value: 'a\nb', history, at: 0, before: 'a', after: '\nb' })), null);
});

test('a recalled command keeps the list closed, so the arrows go on through the history', () => {
  assert.deepEqual(menuFor('/he', [], -1).map((item) => item.name), ['help']);
  assert.deepEqual(menuFor('/help', [], 0), []);
  assert.deepEqual(menuFor('hello', [], -1), []);
});

test('a question mark in an empty box asks for the help', () => {
  assert.deepEqual(promptKey({ key: '?' }, box()), { type: 'send', text: '/help' });
  assert.equal(promptKey({ key: '?' }, box({ value: 'why' })), null);
});

test('the list leaves out the commands the screen hides', () => {
  assert.deepEqual(menuFor('/in', [], -1).map((item) => item.name), ['install']);
  assert.deepEqual(menuFor('/in', [], -1, ['install']), []);
});
