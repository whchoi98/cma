// Rewrites every fixture from its raw recording, after a change to mask.mjs.
//   scripts/spike/run.sh remask.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, saveFixture } from './lib.mjs';

const fixtures = join(root, 'web', 'tests', 'fixtures');
const raw = join(root, 'docs', 'verification', 'raw');
for (const file of readdirSync(fixtures).filter((name) => name.endsWith('.json'))) {
  saveFixture(file.replace(/\.json$/, ''), JSON.parse(readFileSync(join(raw, file), 'utf8')));
}
