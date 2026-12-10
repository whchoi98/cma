import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../build-ui.mjs';

const outDir = mkdtempSync(join(tmpdir(), 'cmad-build-'));
test.after(() => rmSync(outDir, { recursive: true, force: true }));
const built = await build({ outDir });

test('build writes hashed assets, index.html that references them, and build.json', () => {
  const assets = readdirSync(join(outDir, 'assets'));
  const one = (pattern) => {
    const found = assets.filter((name) => pattern.test(name));
    assert.equal(found.length, 1, `${pattern}: ${found.join(', ')}`);
    return found[0];
  };
  const js = one(/^app-[A-Za-z0-9]{8}\.js$/);
  const css = one(/^app-[A-Za-z0-9]{8}\.css$/);
  const mono = one(/^CMADeskMono-Regular-[A-Za-z0-9]{8}\.woff2$/);
  one(/^CMADeskMono-Bold-[A-Za-z0-9]{8}\.woff2$/);
  one(/^NanumSquare_acR-[A-Za-z0-9]{8}\.woff2$/);
  one(/^NanumSquare_acB-[A-Za-z0-9]{8}\.woff2$/);
  // every name passes the server's rule for static file names
  for (const name of assets) assert.match(name, /^[A-Za-z0-9._-]+$/);

  const html = readFileSync(join(outDir, 'index.html'), 'utf8');
  assert.ok(html.includes(`<script type="module" src="/assets/${js}"></script>`));
  assert.ok(html.includes(`<link rel="stylesheet" href="/assets/${css}">`));
  assert.ok(html.includes(`href="/assets/${mono}"`), 'the fixed-width font is preloaded');
  assert.doesNotMatch(html, /%[A-Z_]+%/, 'no placeholder is left');

  // the stylesheet points at the hashed font files
  assert.ok(readFileSync(join(outDir, 'assets', css), 'utf8').includes(mono));

  const info = JSON.parse(readFileSync(join(outDir, 'build.json'), 'utf8'));
  assert.match(info.version, /^[0-9a-f]{12}$/);
  assert.equal(built.version, info.version);
  assert.ok(statSync(join(outDir, 'assets', js)).size > 10_000);
});

test('built index.html has no inline script or style', () => {
  const html = readFileSync(join(outDir, 'index.html'), 'utf8');
  for (const tag of html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g) ?? []) {
    assert.match(tag, /^<script type="module" src="\/assets\/[^"]+"><\/script>$/);
  }
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /javascript:/i);
  // everything the page loads comes from this origin
  for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.match(url, /^\/(assets|icons)\/|^\/manifest\.webmanifest$/, url);
});

test('the same sources give the same version', async () => {
  const again = mkdtempSync(join(tmpdir(), 'cmad-build-'));
  try {
    assert.equal((await build({ outDir: again })).version, built.version);
  } finally {
    rmSync(again, { recursive: true, force: true });
  }
});

test('the bundle does not load anything from another origin', () => {
  const assets = readdirSync(join(outDir, 'assets'));
  const css = readFileSync(join(outDir, 'assets', assets.find((name) => name.endsWith('.css'))), 'utf8');
  assert.doesNotMatch(css, /url\(\s*["']?(https?:)?\/\//i);
  assert.doesNotMatch(css, /@import/i);
});
