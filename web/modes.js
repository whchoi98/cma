// Models and permission modes. The web server and the agent definition both read this table.
import { CUSTOM_TOOLS } from './tools.js';

export const MODELS = [
  { key: 'opus', label: 'Opus 5.5', id: 'global.anthropic.claude-opus-5-5' },
  { key: 'sonnet', label: 'Sonnet 5.5', id: 'global.anthropic.claude-sonnet-5-5', default: true },
  { key: 'haiku', label: 'Haiku 5.5', id: 'global.anthropic.claude-haiku-5-5' },
];

// In the order Shift+Tab walks through them.
export const MODES = ['ask', 'auto', 'plan', 'bypass'];
export const MODE_LABELS = { ask: 'ask permissions', auto: 'auto mode', plan: 'plan mode', bypass: 'bypass permissions' };

// Tools a mode can ask about. `mcp:web` is every tool of the `web` MCP server.
export const ASKABLE = ['bash', 'write', 'edit', 'mcp:web'];

// The tools that read and write the memory store attached to a session. CMA runs them
// itself. A session with a store is refused without this toolset, so every mode carries it.
export const MEMORY_TOOLSET = 'memory_toolset_20261030';

const ALLOW = 'always_allow';
// policy of the three writing tools, and of web search, per mode. Plan mode turns the
// writing tools off: the agent researches and presents a plan (tools.js, ExitPlanMode).
const POLICY = {
  ask: { write: 'always_ask', web: 'always_ask' },
  auto: { write: 'auto', web: ALLOW },
  plan: { write: null, web: 'always_ask' },
  bypass: { write: ALLOW, web: ALLOW },
};

const policy = (type) => ({ type });

// The `tools` array of an agent or a session for one mode: the built-in tools, the two MCP
// servers, the memory tools and the custom tools the web app answers. A tool named in
// `allowTools` ("don't ask again") is always allowed. Names outside ASKABLE are ignored.
// The memory tools are never asked about: the service takes no `auto` policy for them, and
// what they write stays in the user's own store, where /memory shows and changes it.
export function toolsForMode(mode, allowTools = []) {
  if (!Object.hasOwn(POLICY, mode)) throw new Error(`unknown mode: ${mode}`);
  const allowed = new Set(allowTools.filter((name) => ASKABLE.includes(name)));
  const pick = (key, fallback) => policy(allowed.has(key) ? ALLOW : fallback);
  return [
    {
      type: 'agent_toolset_20260401',
      default_config: { enabled: true, permission_policy: policy(ALLOW) },
      configs: ['bash', 'write', 'edit'].map((name) => (POLICY[mode].write === null ? { name, enabled: false } : { name, enabled: true, permission_policy: pick(name, POLICY[mode].write) })),
    },
    { type: 'mcp_toolset', mcp_server_name: 'seoul', default_config: { enabled: true, permission_policy: policy(ALLOW) } },
    { type: 'mcp_toolset', mcp_server_name: 'web', default_config: { enabled: true, permission_policy: pick('mcp:web', POLICY[mode].web) } },
    { type: MEMORY_TOOLSET, default_config: { enabled: true, permission_policy: policy(ALLOW) } },
    ...CUSTOM_TOOLS,
  ];
}

// The mode after `mode` in the allowed list, wrapping around. A mode outside the list goes
// to the first allowed one.
export function nextMode(mode, allowedModes) {
  const index = allowedModes.indexOf(mode);
  return allowedModes[(index + 1) % allowedModes.length];
}

export const modelById = (id) => MODELS.find((model) => model.id === id);
export const modelByKey = (key) => MODELS.find((model) => model.key === key);
export const defaultModel = () => MODELS.find((model) => model.default);
