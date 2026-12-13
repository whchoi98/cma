// Slash commands of the prompt: which names exist, how an input is read, and what the
// menu offers while a name is being typed. Pure functions.

const NAMES = ['model', 'clear', 'resume', 'rename', 'plan', 'todos', 'permissions', 'memory', 'mcp', 'skills', 'usage', 'cost', 'context', 'status', 'config', 'theme', 'export', 'copy', 'help', 'notifications', 'install', 'logout'];

export const COMMANDS = NAMES.map((name) => ({
  name,
  descriptionKey: `cmd.${name}`,
}));

const isCommand = (name) => COMMANDS.some((command) => command.name === name);

// What a line that starts with `/` asks for. A command wins over a skill of the same name;
// a name that is neither is reported and never sent to the agent. Null for ordinary text,
// and a first word with a second slash in it is ordinary text too: it is a path, which the
// page itself puts in the prompt after an upload or an `@` choice (/mnt/outputs/uploads/a.txt).
export function parseSlash(input, skillNames = []) {
  if (typeof input !== 'string') return null;
  const match = /^\/([^\s/]*)(?=\s|$)\s*([\s\S]*)$/.exec(input.trim());
  if (!match) return null;
  const name = match[1].toLowerCase();
  const args = match[2].trim();
  if (isCommand(name)) return { type: 'command', name, args };
  if (skillNames.includes(name)) return { type: 'skill', name, args };
  return { type: 'unknown', name: match[1] };
}

// The message sent to the agent for `/<skill> <request>`.
export function skillMessage(name, args = '') {
  const request = args.trim();
  return request ? `\`${name}\` skill을 사용해 주세요. 요청: ${request}` : `\`${name}\` skill을 사용해 주세요.`;
}

// The name being typed after a leading slash, or null when the input is not at that point
// (no slash, the name is already followed by a space or a line break, or it is a path).
export function slashPrefix(input) {
  return typeof input === 'string' ? (/^\/([^\s/]*)$/.exec(input)?.[1] ?? null) : null;
}

// What the menu lists for a prefix: commands first, then skills. A skill is a name or
// `{ name, description }`; one named like a command is left out. `hidden` names commands
// that have nothing to offer here (`install` where the app cannot be installed, `memory`
// where the server has no memory store).
export function completions(prefix, skills = [], hidden = []) {
  const wanted = String(prefix ?? '').toLowerCase();
  const commands = COMMANDS.filter((command) => command.name.startsWith(wanted) && !hidden.includes(command.name));
  const rest = skills
    .map((skill) => (typeof skill === 'string' ? { name: skill } : skill))
    .filter((skill) => typeof skill?.name === 'string' && !isCommand(skill.name) && skill.name.startsWith(wanted));
  return [...commands, ...rest];
}
