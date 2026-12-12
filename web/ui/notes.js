// What the local commands print into the conversation. A note is a list of blocks:
// `{ type: 'text', text, level? }`, `{ type: 'heading', text }` and
// `{ type: 'table', rows: [[left, right]] }`, and `{ type: 'todos', todos }` for a task list.
// Nothing here is sent to the agent.
import { formatBytes } from './attach.js';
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
  ['!', 'help.key.bash'],
  ['@', 'help.key.file'],
  ['Ctrl+V', 'help.key.paste'],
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

// `context` is the reducer's: the tokens of the last model request, which carried the whole
// conversation. No limit is shown: the service does not say what the model's window is.
export function contextNote(context) {
  if (!context) return [text(t('context.none'))];
  const total = context.input + context.cacheRead + context.cacheWrite;
  return [
    table([
      [t('context.total'), t('context.tokens', { n: count(total) })],
      [t('context.cacheRead'), count(context.cacheRead)],
      [t('context.cacheWrite'), count(context.cacheWrite)],
      [t('context.fresh'), count(context.input)],
      [t('context.output'), count(context.output)],
    ]),
    text(t('context.about')),
  ];
}

export const todosNote = (todos) => (todos && todos.length > 0 ? [{ type: 'todos', todos }] : [text(t('todos.empty'))]);

const TOOL_NAMES = { bash: 'Bash', write: 'Write', edit: 'Update', 'mcp:web': 'permission.tool.web' };
const toolLabel = (key) => (Object.hasOwn(TOOL_NAMES, key) ? (TOOL_NAMES[key].includes('.') ? t(TOOL_NAMES[key]) : TOOL_NAMES[key]) : key);

export function permissionsNote({ mode, allowTools = [], modes = [] }) {
  return [
    table([
      [t('status.mode'), modeLabel(mode)],
      [t('permissions.remembered'), allowTools.length > 0 ? allowTools.map(toolLabel).join(', ') : '-'],
    ]),
    heading(t('permissions.modes')),
    table(modes.map((item) => [modeLabel(item), t(`mode.about.${item}`)])),
    text(t('permissions.hint')),
  ];
}

const LANG_NAMES = { en: 'English', ko: '한국어' };

export function configNote({ settings, attach }) {
  return [
    table([
      [t('settings.lang'), LANG_NAMES[settings.lang] ?? settings.lang],
      [t('settings.theme'), t(`settings.theme.${settings.theme}`)],
      [t('settings.notifications'), t(settings.notifications ? 'settings.on' : 'settings.off')],
      [t('config.images'), String(attach?.images ?? 0)],
      [t('config.upload'), attach?.uploadBytes > 0 ? formatBytes(attach.uploadBytes) : t('config.noUpload')],
    ]),
    text(t('config.hint')),
  ];
}

export const unknownNote = (name) => [text(t('cmd.unknown', { name }), 'error')];

export const modelNotice = (model) => t('model.notice', { model });
