import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileUrl } from '../ui/api.js';
import { setLang } from '../ui/i18n.js';
import { loadJsx, textOf } from './helpers/load-jsx.js';

const { SidePanel, formatSize, isImage } = await loadJsx('ui/SidePanel.jsx');

test('fileUrl encodes each part of the path and keeps the folders', () => {
  assert.equal(fileUrl('sesn_01', 'crowd.csv'), '/api/sessions/sesn_01/files/crowd.csv');
  assert.equal(fileUrl('sesn_01', 'charts/성수 crowd#1?.png'), '/api/sessions/sesn_01/files/charts/%EC%84%B1%EC%88%98%20crowd%231%3F.png');
  assert.equal(fileUrl('sesn_01', '100%.txt'), '/api/sessions/sesn_01/files/100%25.txt');
});

test('only raster images are previewed', () => {
  for (const name of ['a.png', 'b.JPG', 'c.jpeg', 'd.gif', 'charts/e.webp']) assert.equal(isImage(name), true, name);
  for (const name of ['a.svg', 'report.html', 'crowd.csv', 'png', 'a.png.txt', '']) assert.equal(isImage(name), false, name);
});

test('sizes read as B, kB and MB', () => {
  assert.equal(formatSize(0), '0 B');
  assert.equal(formatSize(812), '812 B');
  assert.equal(formatSize(1024), '1.0 kB');
  assert.equal(formatSize(48_300), '47.2 kB');
  assert.equal(formatSize(3_565_158), '3.4 MB');
  assert.equal(formatSize(undefined), '');
});

const SKILLS = [
  { name: 'seoul-chart', description: '조회한 표로 PNG 차트를 만든다.' },
  { name: 'seoul-report', description: '' },
];
const MCP = [{ name: 'seoul' }, { name: 'web' }];
const REGIONS = { app: 'ap-northeast-2', webSearch: 'ap-northeast-1' };
const FILES = [
  { name: 'seongsu-crowd.png', size: 48_300, modified: '2026-12-10T06:00:00.000Z' },
  { name: 'data/crowd 1.csv', size: 61, modified: '2026-12-10T06:00:00.000Z' },
];
const render = (props = {}) => renderToStaticMarkup(createElement(SidePanel, { sessionId: 'sesn_01', files: FILES, skills: SKILLS, mcp: MCP, regions: REGIONS, ...props }));

test('the files area lists the files with download links and says what stays', () => {
  const html = render();
  const shown = textOf(html);
  assert.match(shown, /Files/);
  assert.match(shown, /Only files saved to \/mnt\/outputs are kept/);
  assert.match(shown, /seongsu-crowd\.png\s*47\.2 kB/);
  assert.match(shown, /data\/crowd 1\.csv\s*61 B/);
  assert.match(html, /<a[^>]*href="\/api\/sessions\/sesn_01\/files\/seongsu-crowd\.png"[^>]*download=""/);
  assert.match(html, /<a[^>]*href="\/api\/sessions\/sesn_01\/files\/data\/crowd%201\.csv"[^>]*download=""/);
  assert.doesNotMatch(html, / style=/);
});

test('an image has a preview, another file has none', () => {
  const html = render();
  const images = html.match(/<img[^>]*>/g) ?? [];
  assert.equal(images.length, 1);
  assert.match(images[0], /src="\/api\/sessions\/sesn_01\/files\/seongsu-crowd\.png"/);
  assert.match(images[0], /alt="seongsu-crowd\.png"/);
  assert.match(images[0], /loading="lazy"/);
});

test('the files area says when there is nothing, no session, or a failed list', () => {
  assert.match(textOf(render({ files: [] })), /No files yet/);
  assert.match(textOf(render({ sessionId: null, files: null })), /Files of the open session appear here/);
  const failed = textOf(render({ files: null, filesFailed: true }));
  assert.match(failed, /Can't read the file list/);
  assert.doesNotMatch(textOf(render({ files: null })), /No files yet/, 'nothing is claimed before the list arrives');
});

test('a file name is shown as text, never as markup', () => {
  const html = render({ files: [{ name: '<img src=x onerror=alert(1)>.txt', size: 1 }] });
  assert.doesNotMatch(html, /<img src=x/);
  assert.ok(textOf(html).includes('<img src=x onerror=alert(1)>.txt'));
});

test('the skills area lists each skill as a button with its description', () => {
  const html = render();
  assert.match(html, /<button[^>]*>\/seoul-chart<\/button>/);
  assert.match(html, /<button[^>]*>\/seoul-report<\/button>/);
  assert.match(textOf(html), /\/seoul-chart\s*조회한 표로 PNG 차트를 만든다\./);
  assert.match(textOf(render({ skills: [] })), /No skills are installed/);
});

test('the MCP area names the servers and where web search is processed', () => {
  const shown = textOf(render());
  assert.match(shown, /MCP/);
  assert.match(shown, /seoul\s*Seoul open data: crowd levels, weather, air quality and subway arrivals/);
  assert.match(shown, /web\s*Web search through Amazon Bedrock AgentCore Web Search/);
  assert.match(shown, /Web search requests are processed in Tokyo \(ap-northeast-1\)\./);
});

test('the panel reads in Korean when the language is Korean', () => {
  setLang('ko');
  try {
    const shown = textOf(render({ files: [] }));
    assert.match(shown, /\/mnt\/outputs에 저장한 파일만 남습니다/);
    assert.match(shown, /아직 파일이 없습니다/);
    assert.match(shown, /웹 검색 요청은 도쿄\(ap-northeast-1\) 리전에서 처리됩니다\./);
  } finally {
    setLang('en');
  }
});
