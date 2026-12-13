import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS, completions, parseSlash, skillMessage, slashPrefix } from '../ui/commands.js';

const SKILLS = ['seoul-chart', 'seoul-report', 'model'];

// the list itself is checked in parity.test.js

test('plain text is not a slash command', () => {
  assert.equal(parseSlash('hello', []), null);
  assert.equal(parseSlash('성수동 /help 알려줘', SKILLS), null);
  assert.equal(parseSlash('', SKILLS), null);
  assert.equal(parseSlash(undefined, SKILLS), null);
});

test('a line that starts with a path is plain text: the page itself puts such paths in the prompt', () => {
  assert.equal(parseSlash('/mnt/outputs/a.md 를 보여줘', SKILLS), null);
  assert.equal(parseSlash('/mnt/outputs/uploads/notes.txt', SKILLS), null);
  assert.equal(parseSlash('  /mnt/workspace/ 안의 파일을 정리해줘', []), null);
  // a name before the second slash that is a command or a skill does not make it one
  assert.equal(parseSlash('/model/opus', SKILLS), null);
  assert.equal(parseSlash('/seoul-chart/강남역', SKILLS), null);
});

test('/model parses as a command with args', () => {
  assert.deepEqual(parseSlash('/model opus', []), { type: 'command', name: 'model', args: 'opus' });
  assert.deepEqual(parseSlash('/help', []), { type: 'command', name: 'help', args: '' });
  assert.deepEqual(parseSlash('  /status  ', []), { type: 'command', name: 'status', args: '' });
  assert.deepEqual(parseSlash('/HELP', []), { type: 'command', name: 'help', args: '' });
});

test('a skill name parses as a skill with the rest as args', () => {
  assert.deepEqual(parseSlash('/seoul-chart 강남역', SKILLS), { type: 'skill', name: 'seoul-chart', args: '강남역' });
  assert.deepEqual(parseSlash('/seoul-report', SKILLS), { type: 'skill', name: 'seoul-report', args: '' });
  assert.deepEqual(parseSlash('/seoul-chart 첫 줄\n둘째 줄 ', SKILLS), { type: 'skill', name: 'seoul-chart', args: '첫 줄\n둘째 줄' });
});

test('a command wins over a skill with the same name', () => {
  assert.deepEqual(parseSlash('/model haiku', SKILLS), { type: 'command', name: 'model', args: 'haiku' });
});

test('an unknown name is reported, not sent', () => {
  assert.deepEqual(parseSlash('/foo', SKILLS), { type: 'unknown', name: 'foo' });
  assert.deepEqual(parseSlash('/foo bar', SKILLS), { type: 'unknown', name: 'foo' });
  assert.deepEqual(parseSlash('/', SKILLS), { type: 'unknown', name: '' });
  // a skill the list does not have is unknown too
  assert.deepEqual(parseSlash('/seoul-chart 강남역', []), { type: 'unknown', name: 'seoul-chart' });
});

test('skillMessage names the skill and carries the request', () => {
  assert.equal(skillMessage('seoul-chart', '강남역 승하차 인원'), '`seoul-chart` skill을 사용해 주세요. 요청: 강남역 승하차 인원');
  assert.equal(skillMessage('seoul-chart', ''), '`seoul-chart` skill을 사용해 주세요.');
  assert.equal(skillMessage('seoul-chart'), '`seoul-chart` skill을 사용해 주세요.');
});

test('completions list commands before skills and filter by prefix', () => {
  const all = completions('', [{ name: 'seoul-chart', description: '차트를 만든다' }, 'seoul-report']);
  assert.deepEqual(all.slice(0, COMMANDS.length), COMMANDS);
  assert.deepEqual(all.slice(COMMANDS.length), [{ name: 'seoul-chart', description: '차트를 만든다' }, { name: 'seoul-report' }]);
  assert.deepEqual(
    completions('s', SKILLS).map((item) => item.name),
    ['skills', 'status', 'seoul-chart', 'seoul-report'],
  );
  assert.deepEqual(completions('MO', SKILLS).map((item) => item.name), ['model'], 'a skill named like a command is listed once');
  assert.deepEqual(completions('zzz', SKILLS), []);
});

test('slashPrefix is the word being typed after a leading slash', () => {
  assert.equal(slashPrefix('/'), '');
  assert.equal(slashPrefix('/mo'), 'mo');
  assert.equal(slashPrefix('/model '), null, 'the menu closes once the name is complete');
  assert.equal(slashPrefix('hello /mo'), null);
  assert.equal(slashPrefix(''), null);
  assert.equal(slashPrefix('/a\nb'), null);
  assert.equal(slashPrefix('/mnt/out'), null, 'a path is not a name being typed');
  assert.equal(slashPrefix('/mnt/'), null);
});

test('a command the screen hides is left out of the menu', () => {
  assert.ok(completions('', []).some((item) => item.name === 'install'));
  assert.ok(!completions('', [], ['install']).some((item) => item.name === 'install'));
  assert.deepEqual(completions('ins', [], ['install']), []);
  assert.deepEqual(
    completions('n', [], ['install']).map((item) => item.name),
    ['notifications'],
  );
  // typed in full it is still the command, so the screen can say why it does nothing
  assert.deepEqual(parseSlash('/install'), { type: 'command', name: 'install', args: '' });
});

test('/memory is a command, and a server without memory hides it from the menu', () => {
  assert.deepEqual(parseSlash('/memory'), { type: 'command', name: 'memory', args: '' });
  assert.ok(COMMANDS.some((command) => command.name === 'memory' && command.descriptionKey === 'cmd.memory'));
  assert.deepEqual(completions('mem', []).map((item) => item.name), ['memory']);
  assert.deepEqual(completions('mem', [], ['memory']), []);
});
