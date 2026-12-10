import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS } from '../ui/commands.js';
import { setLang } from '../ui/i18n.js';
import { helpNote, mcpNote, modelNotice, skillsNote, statusNote, unknownNote, usageNote } from '../ui/notes.js';

// every piece of text in a note, in order
const textOf = (blocks) =>
  blocks
    .flatMap((block) => (block.type === 'table' ? block.rows.flat() : [block.text]))
    .join('\n');

test('/help lists every command, the shortcuts and the two cautions', () => {
  const text = textOf(helpNote());
  for (const command of COMMANDS) assert.ok(text.includes(`/${command.name}`), command.name);
  for (const key of ['Enter', 'Shift+Enter', 'Esc', 'Ctrl+O', 'Tab']) assert.ok(text.includes(key), key);
  assert.match(text, /auto mode .*more model tokens/);
  assert.match(text, /\/mnt\/workspace .*idle/);
  assert.match(text, /\/mnt\/outputs/);
});

test('/status names the model, the permission mode, both regions and the global profile', () => {
  const text = textOf(statusNote({ model: 'Sonnet 5.5', mode: 'ask', regions: { app: 'ap-northeast-2', webSearch: 'ap-northeast-1' } }));
  assert.ok(text.includes('Sonnet 5.5'));
  assert.ok(text.includes('ask permissions'));
  assert.ok(text.includes('ap-northeast-2'));
  assert.ok(text.includes('ap-northeast-1'));
  assert.match(text, /global inference profile.*another region/);
});

test('/usage shows the token counts and the cost of the last usage event', () => {
  const text = textOf(usageNote({ input: 64386, output: 677, costCents: 12, activeSeconds: 95.4 }));
  assert.ok(text.includes('64,386'));
  assert.ok(text.includes('677'));
  assert.ok(text.includes('$0.12'));
  assert.ok(text.includes('95'));
  // before the first usage event there is no cost and no time to show
  const empty = textOf(usageNote({ input: 0, output: 0, costCents: null, activeSeconds: null }));
  assert.ok(!empty.includes('$'));
  assert.ok(empty.includes('0'));
});

test('/mcp lists the servers and says where web search runs', () => {
  const text = textOf(mcpNote({ mcp: [{ name: 'seoul' }, { name: 'web' }, { name: 'other' }], regions: { app: 'ap-northeast-2', webSearch: 'ap-northeast-1' } }));
  assert.ok(text.includes('seoul'));
  assert.ok(text.includes('web'));
  assert.ok(text.includes('other'), 'a server without a description is still listed');
  assert.ok(text.includes('ap-northeast-1'));
});

test('/skills lists names and descriptions, or says there are none', () => {
  const text = textOf(skillsNote([{ name: 'seoul-chart', description: '차트를 만든다' }]));
  assert.ok(text.includes('/seoul-chart'));
  assert.ok(text.includes('차트를 만든다'));
  assert.ok(textOf(skillsNote([])).length > 0);
});

test('an unknown command is an error line that names it', () => {
  assert.deepEqual(unknownNote('foo'), [{ type: 'text', level: 'error', text: 'Unknown command: /foo' }]);
});

test('the model notice is the fixed sentence with the model name', (context) => {
  context.after(() => setLang('en'));
  assert.equal(modelNotice('Opus 5.5'), 'The model is fixed for a session. A new session will start with Opus 5.5.');
  setLang('ko');
  assert.ok(modelNotice('Opus 5.5').includes('Opus 5.5'));
});

test('/help leaves out the commands the screen hides', () => {
  const rows = (note) => note.find((block) => block.type === 'table').rows.map(([name]) => name);
  assert.ok(rows(helpNote()).includes('/install'));
  assert.ok(!rows(helpNote({ hidden: ['install'] })).includes('/install'));
  assert.ok(rows(helpNote({ hidden: ['install'] })).includes('/notifications'));
});
