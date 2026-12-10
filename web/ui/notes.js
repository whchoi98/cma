// What the local commands print into the conversation. A note is a list of blocks:
// `{ type: 'text', text, level? }`, `{ type: 'heading', text }` and
// `{ type: 'table', rows: [[left, right]] }`. Nothing here is sent to the agent.
import { COMMANDS } from './commands.js';
import { STRINGS, t } from './i18n.js';

const text = (value, level) => (level ? { type: 'text', level, text: value } : { type: 'text', text: value });
const heading = (value) => ({ type: 'heading', text: value });
const table = (rows) => ({ type: 'table', rows });
const count = (value) => Number(value ?? 0).toLocaleString('en-US');

const SHORTCUTS = [
  ['Enter', 'help.key.enter'],
  ['Shift+Enter', 'help.key.newline'],
  ['↑ ↓', 'help.key.history'],
  ['Esc', 'help.key.esc'],
  ['/', 'help.key.slash'],
  ['Tab', 'help.key.tab'],
  ['Shift+Tab', 'help.key.mode'],
  ['Ctrl+O', 'help.key.expand'],
];

export const modeLabel = (mode) => (Object.hasOwn(STRINGS.en, `mode.${mode}`) ? t(`mode.${mode}`) : String(mode));

export function helpNote({ hidden = [] } = {}) {
  return [
    heading(t('help.commands')),
    table(COMMANDS.filter((command) => !hidden.includes(command.name)).map((command) => [`/${command.name}`, t(command.descriptionKey)])),
    text(t('help.skills')),
    heading(t('help.shortcuts')),
    table(SHORTCUTS.map(([keys, key]) => [keys, t(key)])),
    text(t('help.auto')),
    text(t('help.workspace')),
  ];
}

export function statusNote({ model, mode, regions }) {
  return [
    table([
      [t('status.model'), model ?? '-'],
      [t('status.mode'), modeLabel(mode)],
      [t('status.region'), regions?.app ?? '-'],
      [t('status.webRegion'), regions?.webSearch ?? '-'],
    ]),
    text(t('status.global')),
  ];
}

// `usage` is the reducer's: token counts summed from model requests, cost and active time
// as the last `session.usage` event gave them (they are running totals of the session).
export function usageNote(usage) {
  const rows = [
    [t('usage.input'), count(usage?.input)],
    [t('usage.output'), count(usage?.output)],
  ];
  if (typeof usage?.costCents === 'number') rows.push([t('usage.cost'), `$${(usage.costCents / 100).toFixed(2)}`]);
  if (typeof usage?.activeSeconds === 'number') rows.push([t('usage.active'), t('usage.seconds', { n: count(Math.round(usage.activeSeconds)) })]);
  return [table(rows)];
}

export function mcpNote({ mcp, regions }) {
  const about = (name) => (Object.hasOwn(STRINGS.en, `mcp.${name}`) ? t(`mcp.${name}`) : '');
  return [table((mcp ?? []).map((server) => [server.name, about(server.name)])), text(t('mcp.webRegion', { region: regions?.webSearch ?? '-' }))];
}

export function skillsNote(skills) {
  if (!skills || skills.length === 0) return [text(t('skills.empty'))];
  return [table(skills.map((skill) => [`/${skill.name}`, skill.description ?? ''])), text(t('skills.hint'))];
}

export const unknownNote = (name) => [text(t('cmd.unknown', { name }), 'error')];

export const modelNotice = (model) => t('model.notice', { model });
