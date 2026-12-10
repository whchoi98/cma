// Builds the browser UI into dist/: one script and one stylesheet with a content hash in
// their names, the fonts the stylesheet uses, index.html that points at them, and
// build.json with the version of this build.
//
//   node build-ui.mjs
import { build as bundle } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ui = join(here, 'ui');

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

  // The names carry the content hashes, so the version changes exactly when a file does.
  const version = createHash('sha256').update(assets.join('\n')).update(html).digest('hex').slice(0, 12);
  await writeFile(join(outDir, 'build.json'), `${JSON.stringify({ version })}\n`);
  return { version, assets };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version, assets } = await build();
  console.log(`built ${assets.length} assets, version ${version}`);
}
