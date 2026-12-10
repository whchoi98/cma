// Draws the PNG icons of the app from web/ui/icons/icon.svg with a headless browser and
// writes them beside it. The PNG files are committed; run this again after the drawing
// changes.
//
//   CMA_UI_PLAYWRIGHT=<folder of the playwright or playwright-core package> node scripts/make-icons.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (!process.env.CMA_UI_PLAYWRIGHT) {
  console.error('Set CMA_UI_PLAYWRIGHT to the folder of the playwright (or playwright-core) package.');
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(join(resolve(process.env.CMA_UI_PLAYWRIGHT), 'index.mjs')).href);

const icons = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'ui', 'icons');
const drawing = await readFile(join(icons, 'icon.svg'), 'utf8');

// `full` fills the square (the system cuts the corners itself); `scale` shrinks the prompt
// mark towards the middle. A maskable icon keeps the mark inside the middle 80%.
const FILES = [
  { name: 'icon-192.png', size: 192, full: false, scale: 1 },
  { name: 'icon-512.png', size: 512, full: false, scale: 1 },
  { name: 'icon-maskable-512.png', size: 512, full: true, scale: 0.72 },
  { name: 'apple-touch-icon-180.png', size: 180, full: true, scale: 0.86 },
];

function variant({ size, full, scale }) {
  const once = (text, from, to) => {
    if (text.split(from).length !== 2) throw new Error(`expected ${from} once in icon.svg`);
    return text.replace(from, to);
  };
  let svg = once(drawing, '<svg ', `<svg width="${size}" height="${size}" `);
  if (full) svg = once(svg, 'rx="112"', 'rx="0"');
  return once(svg, '<g id="glyph"', `<g id="glyph" transform="translate(256 256) scale(${scale}) translate(-256 -256)"`);
}

const browser = await chromium.launch();
try {
  for (const file of FILES) {
    const page = await browser.newPage({ viewport: { width: file.size, height: file.size }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html><body style="margin:0">${variant(file)}</body></html>`);
    await writeFile(join(icons, file.name), await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: file.size, height: file.size } }));
    await page.close();
    console.log(`${file.name} ${file.size}x${file.size}`);
  }
} finally {
  await browser.close();
}
