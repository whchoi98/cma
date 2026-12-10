// Builds the browser UI into dist/: one script and one stylesheet with a content hash in
// their names, the fonts the stylesheet uses, index.html that points at them, the icons
// and the manifest, the service worker with the version and the list of files it keeps,
// and build.json with the version of this build.
//
//   node build-ui.mjs
import { build as bundle } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ui = join(here, 'ui');

// The version of a build: it changes exactly when something a browser would load does. The
// names of the assets carry their content hashes; the page, the worker, the manifest and
// the icons (`[name, bytes]`) go in by content.
export function versionOf({ assets, html, worker, manifest, icons }) {
  const hash = createHash('sha256');
  for (const part of [assets.join('\n'), html, worker, manifest]) hash.update(part).update('\0');
  for (const [name, bytes] of icons) hash.update(name).update('\0').update(bytes).update('\0');
  return hash.digest('hex').slice(0, 12);
}

// Puts `value` where the worker's source has `mark`.
function fill(text, mark, value) {
  const parts = text.split(mark);
  if (parts.length < 2) throw new Error(`${mark} is not in the service worker`);
  return parts.join(value);
}

export async function build({ outDir = join(here, 'dist') } = {}) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, 'assets'), { recursive: true });
  const result = await bundle({
    absWorkingDir: here,
    entryPoints: { app: join(ui, 'main.jsx') },
    outdir: join(outDir, 'assets'),
    entryNames: '[name]-[hash]',
    assetNames: '[name]-[hash]',
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    minify: true,
    loader: { '.woff2': 'file' },
    define: { 'process.env.NODE_ENV': '"production"' },
    metafile: true,
    logLevel: 'warning',
  });

  const assets = Object.keys(result.metafile.outputs)
    .map((path) => basename(path))
    .sort();
  const one = (pattern) => {
    const found = assets.filter((name) => pattern.test(name));
    if (found.length !== 1) throw new Error(`expected one asset for ${pattern}, found ${found.length}`);
    return `/assets/${found[0]}`;
  };
  const html = (await readFile(join(ui, 'index.html'), 'utf8'))
    .replace('%JS%', one(/^app-.+\.js$/))
    .replace('%CSS%', one(/^app-.+\.css$/))
    .replace('%MONO%', one(/^CMADeskMono-Regular-.+\.woff2$/));
  await writeFile(join(outDir, 'index.html'), html);

  // the icons and the manifest, as they are
  const iconNames = (await readdir(join(ui, 'icons'))).filter((name) => /^[A-Za-z0-9._-]+\.(png|svg)$/.test(name)).sort();
  await mkdir(join(outDir, 'icons'), { recursive: true });
  const icons = [];
  for (const name of iconNames) {
    const bytes = await readFile(join(ui, 'icons', name));
    await writeFile(join(outDir, 'icons', name), bytes);
    icons.push([name, bytes]);
  }
  const manifest = await readFile(join(ui, 'manifest.webmanifest'), 'utf8');
  await writeFile(join(outDir, 'manifest.webmanifest'), manifest);

  // The service worker: sw.js and sw-logic.js as one classic script, then the version of
  // this build and the files of the frame it keeps for opening without a network.
  const worker = await bundle({
    absWorkingDir: here,
    entryPoints: [join(ui, 'sw.js')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    write: false,
    logLevel: 'warning',
  });
  const source = worker.outputFiles[0].text;
  const version = versionOf({ assets, html, worker: source, manifest, icons });
  const precache = ['/', ...assets.map((name) => `/assets/${name}`), ...iconNames.map((name) => `/icons/${name}`)];
  await writeFile(join(outDir, 'sw.js'), fill(fill(source, '%CMAD_VERSION%', version), '%CMAD_PRECACHE%', precache.join(',')));

  await writeFile(join(outDir, 'build.json'), `${JSON.stringify({ version })}\n`);
  return { version, assets, precache };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version, assets } = await build();
  console.log(`built ${assets.length} assets, version ${version}`);
}
