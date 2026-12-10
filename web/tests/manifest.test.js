import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../build-ui.mjs';

const ui = fileURLToPath(new URL('../ui/', import.meta.url));
const outDir = mkdtempSync(join(tmpdir(), 'cmad-manifest-'));
test.after(() => rmSync(outDir, { recursive: true, force: true }));
await build({ outDir });

// Width and height of a PNG file, from its header.
function pngSize(path) {
  const bytes = readFileSync(path);
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${path} is a PNG`);
  assert.equal(bytes.subarray(12, 16).toString('latin1'), 'IHDR');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

test('manifest has standalone display, start_url /, and 192 and 512 icons that exist in dist', () => {
  const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'CMA Desk');
  assert.equal(manifest.short_name, 'CMA Desk');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.lang, 'ko');

  // the colour of the dark theme's terminal, as the stylesheet has it
  const dark = /--term:\s*(#[0-9a-f]{6})/i.exec(readFileSync(join(ui, 'styles.css'), 'utf8'))[1];
  assert.equal(manifest.background_color, dark);
  assert.equal(manifest.theme_color, dark);

  const icon = (size, purpose) => manifest.icons.find((item) => item.sizes === `${size}x${size}` && (item.purpose ?? 'any') === purpose);
  for (const [size, purpose] of [
    [192, 'any'],
    [512, 'any'],
    [512, 'maskable'],
  ]) {
    const found = icon(size, purpose);
    assert.ok(found, `${size} ${purpose}`);
    assert.equal(found.type, 'image/png');
    assert.match(found.src, /^\/icons\/[A-Za-z0-9._-]+\.png$/);
    const path = join(outDir, found.src);
    assert.ok(existsSync(path), `${found.src} is in dist`);
    assert.deepEqual(pngSize(path), [size, size]);
  }
});

test('the manifest names nothing of another origin and nothing of the environment', () => {
  const text = readFileSync(join(outDir, 'manifest.webmanifest'), 'utf8');
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /cloudfront|amazonaws|\d{12}/i);
});

test('the icon files are PNG of the size their name says, and the drawing is there', () => {
  for (const [name, size] of [
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-maskable-512.png', 512],
    ['apple-touch-icon-180.png', 180],
  ]) {
    assert.deepEqual(pngSize(join(ui, 'icons', name)), [size, size], name);
    assert.ok(existsSync(join(outDir, 'icons', name)), `${name} is in dist`);
  }
  const svg = readFileSync(join(ui, 'icons', 'icon.svg'), 'utf8');
  assert.match(svg, /^<svg[^>]*viewBox="0 0 512 512"/);
  assert.doesNotMatch(svg, /<script|href=|<image|<text/i, 'paths only: nothing to load and no font to depend on');
  assert.ok(existsSync(join(outDir, 'icons', 'icon.svg')));
});

test('index.html links the manifest and the icons and says how the app opens on a phone', () => {
  const html = readFileSync(join(outDir, 'index.html'), 'utf8');
  assert.match(html, /<meta name="viewport" content="[^"]*viewport-fit=cover[^"]*">/);
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon-180\.png">/);
  assert.match(html, /<link rel="icon" href="\/icons\/icon\.svg" type="image\/svg\+xml">/);
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(html, /<meta name="mobile-web-app-capable" content="yes">/);
  const colors = [...html.matchAll(/<meta name="theme-color" content="(#[0-9a-f]{6})"[^>]*>/gi)].map((match) => match[1]);
  const dark = /--term:\s*(#[0-9a-f]{6})/i.exec(readFileSync(join(ui, 'styles.css'), 'utf8'))[1];
  assert.ok(colors.includes(dark), 'the dark theme colour is among the theme colours');
});
