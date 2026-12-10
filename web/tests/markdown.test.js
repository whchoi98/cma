import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadJsx, textOf } from './helpers/load-jsx.js';

const { Markdown, safeHref } = await loadJsx('ui/Markdown.jsx');
const render = (text) => renderToStaticMarkup(createElement(Markdown, { text }));

test('safeHref allows http and https only', () => {
  assert.equal(safeHref('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
  assert.equal(safeHref('http://example.com/'), 'http://example.com/');
  assert.equal(safeHref('  https://example.com/x  '), 'https://example.com/x');
  for (const href of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'mailto:a@example.com',
    '/api/sessions',
    'relative/path',
    '//example.com/x',
    '#top',
    'https://',
    '',
    undefined,
    null,
    42,
  ]) {
    assert.equal(safeHref(href), null, String(href));
  }
});

test('a link opens in a new tab without an opener', () => {
  const html = render('출처: [성수동 일정](https://example.com/seongsu)');
  assert.match(html, /<a [^>]*href="https:\/\/example\.com\/seongsu"/);
  assert.match(html, /<a [^>]*target="_blank"/);
  assert.match(html, /<a [^>]*rel="noopener noreferrer"/);
});

test('a link that is not http or https is written as text', () => {
  for (const source of ['[click](javascript:alert(1))', '[click](/auth/logout)', '[click](data:text/html,x)']) {
    const html = render(source);
    assert.doesNotMatch(html, /<a /, source);
    assert.match(textOf(html), /click/);
  }
});

test('raw HTML in the text is shown as text, never as markup', () => {
  const html = render('before <script>alert(1)</script> <img src=x onerror=alert(1)> <b>bold</b> after');
  assert.doesNotMatch(html, /<script|<img|<b>/);
  assert.match(textOf(html), /<script>alert\(1\)<\/script>/);
});

test('an image is a link to its address, not a picture', () => {
  const html = render('![차트](https://example.com/chart.png)');
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a [^>]*href="https:\/\/example\.com\/chart\.png"/);
  assert.match(textOf(html), /차트/);
});

test('headings, lists, code and tables render without inline styles', () => {
  const html = render(['# 제목', '', '- **굵게** 와 `code`', '', '```py', 'print(1)', '```', '', '| 시각 | 단계 |', '|:---|---:|', '| 15:00 | 붐빔 |'].join('\n'));
  assert.match(html, /<h1/);
  assert.match(html, /<strong>굵게<\/strong>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<pre/);
  assert.match(html, /<table/);
  assert.match(html, /<td[^>]*>붐빔<\/td>/);
  assert.doesNotMatch(html, / style=/);
  assert.match(html, /class="[^"]*align-right/);
});

test('a single tilde is a range mark, only a double tilde strikes text out', () => {
  const ranges = render('| 일정 |\n|---|\n| 12/12~13, 11:00~20:00 |\n\n약 42,000~44,000명, 15~16시');
  assert.doesNotMatch(ranges, /<del>/);
  assert.ok(textOf(ranges).includes('12/12~13, 11:00~20:00'));
  assert.match(render('~~취소~~'), /<del>취소<\/del>/);
});
