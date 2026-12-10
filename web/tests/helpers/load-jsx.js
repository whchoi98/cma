// Loads a JSX module of the screen in a Node test: esbuild bundles it with the packages
// left as imports, and the bundle is written under node_modules so they resolve.
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = fileURLToPath(new URL('../../', import.meta.url));
const out = join(web, 'node_modules', '.cache', 'cma-desk-tests');

// Plain modules of the screen stay outside the bundle, so the test and the component share
// one copy of them (the language chosen with setLang, for one).
const sharedModules = {
  name: 'shared-modules',
  setup(build) {
    build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, (args) => ({ path: pathToFileURL(resolve(dirname(args.importer), args.path)).href, external: true }));
  },
};

export async function loadJsx(relative) {
  mkdirSync(out, { recursive: true });
  const outfile = join(out, `${relative.replace(/[^A-Za-z0-9]+/g, '-')}-${process.pid}.mjs`);
  await build({
    entryPoints: [join(web, relative)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    jsx: 'automatic',
    plugins: [sharedModules],
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

// The text a reader sees in a piece of markup: tags removed, entities decoded.
export function textOf(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
}
