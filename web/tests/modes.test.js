import test from 'node:test';
import assert from 'node:assert/strict';
import { MODELS, MODES, MODE_LABELS, ASKABLE, MEMORY_TOOLSET, toolsForMode, nextMode, modelById, modelByKey } from '../modes.js';
import { CUSTOM_TOOLS } from '../tools.js';

const toolset = (tools) => tools.find((x) => x.type === 'agent_toolset_20260401');
const mcp = (tools, name) => tools.find((x) => x.mcp_server_name === name);
const configs = (tools) => toolset(tools).configs.map((c) => [c.name, c.permission_policy.type]);

test('ask mode asks for bash, write, edit and web search', () => {
  const t = toolsForMode('ask');
  assert.equal(toolset(t).default_config.permission_policy.type, 'always_allow');
  assert.deepEqual(configs(t), [['bash', 'always_ask'], ['write', 'always_ask'], ['edit', 'always_ask']]);
  assert.equal(mcp(t, 'seoul').default_config.permission_policy.type, 'always_allow');
  assert.equal(mcp(t, 'web').default_config.permission_policy.type, 'always_ask');
});

test('auto mode uses auto for bash, write, edit and allows web search', () => {
  const t = toolsForMode('auto');
  assert.deepEqual(configs(t), [['bash', 'auto'], ['write', 'auto'], ['edit', 'auto']]);
  assert.equal(mcp(t, 'seoul').default_config.permission_policy.type, 'always_allow');
  assert.equal(mcp(t, 'web').default_config.permission_policy.type, 'always_allow');
});

test('bypass mode allows everything', () => {
  const t = toolsForMode('bypass');
  assert.equal(toolset(t).default_config.permission_policy.type, 'always_allow');
  assert.deepEqual(configs(t), [['bash', 'always_allow'], ['write', 'always_allow'], ['edit', 'always_allow']]);
  assert.equal(mcp(t, 'web').default_config.permission_policy.type, 'always_allow');
});

test('allowTools turns one tool to always_allow in ask mode', () => {
  const t = toolsForMode('ask', ['bash', 'mcp:web']);
  assert.deepEqual(configs(t), [['bash', 'always_allow'], ['write', 'always_ask'], ['edit', 'always_ask']]);
  assert.equal(mcp(t, 'web').default_config.permission_policy.type, 'always_allow');
});

test('allowTools turns an auto tool to always_allow in auto mode', () => {
  assert.deepEqual(configs(toolsForMode('auto', ['write'])), [['bash', 'auto'], ['write', 'always_allow'], ['edit', 'auto']]);
});

test('allowTools ignores a name that is not askable', () => {
  assert.deepEqual(toolsForMode('ask', ['read', 'mcp:seoul', '__proto__']), toolsForMode('ask'));
});

test('every mode carries the four toolsets and the three custom tools, and never web_fetch or web_search', () => {
  for (const mode of MODES) {
    const t = toolsForMode(mode);
    assert.deepEqual(t.map((x) => x.type), ['agent_toolset_20260401', 'mcp_toolset', 'mcp_toolset', 'memory_toolset_20261030', 'custom', 'custom', 'custom']);
    assert.deepEqual(t.slice(4), CUSTOM_TOOLS);
    assert.ok(t.slice(0, 4).every((x) => x.default_config.enabled === true));
    assert.ok(toolset(t).configs.every((c) => !['web_fetch', 'web_search'].includes(c.name)));
    if (mode !== 'plan') assert.ok(toolset(t).configs.every((c) => c.enabled === true));
  }
});

test('plan mode turns bash, write and edit off and asks before a web search', () => {
  const t = toolsForMode('plan');
  assert.deepEqual(toolset(t).configs, [{ name: 'bash', enabled: false }, { name: 'write', enabled: false }, { name: 'edit', enabled: false }]);
  assert.equal(toolset(t).default_config.permission_policy.type, 'always_allow'); // read, glob, grep
  assert.equal(mcp(t, 'seoul').default_config.permission_policy.type, 'always_allow');
  assert.equal(mcp(t, 'web').default_config.permission_policy.type, 'always_ask');
});

test('plan mode keeps the writing tools off whatever the user allowed before', () => {
  const t = toolsForMode('plan', ['bash', 'write', 'mcp:web']);
  assert.ok(toolset(t).configs.every((c) => c.enabled === false));
  assert.equal(mcp(t, 'web').default_config.permission_policy.type, 'always_allow');
});

// A session with a memory store attached is refused without this toolset, and the service
// takes no `auto` policy for it (docs/verification/memory-store.md).
test('the memory toolset is in every mode, allowed without a question, whatever the user allowed', () => {
  assert.equal(MEMORY_TOOLSET, 'memory_toolset_20261030');
  for (const mode of MODES) {
    for (const allowed of [[], ['bash', 'write', 'edit', 'mcp:web']]) {
      const memory = toolsForMode(mode, allowed).find((x) => x.type === MEMORY_TOOLSET);
      assert.deepEqual(memory, { type: 'memory_toolset_20261030', default_config: { enabled: true, permission_policy: { type: 'always_allow' } } });
    }
  }
});

test('unknown mode throws', () => assert.throws(() => toolsForMode('nope'), /unknown mode/));

test('nextMode cycles within allowed modes', () => {
  assert.equal(nextMode('ask', ['ask', 'auto', 'bypass']), 'auto');
  assert.equal(nextMode('bypass', ['ask', 'auto', 'bypass']), 'ask');
  assert.equal(nextMode('ask', ['ask', 'auto']), 'auto');
  assert.equal(nextMode('auto', ['ask', 'auto']), 'ask');
});

test('nextMode from a mode that is not allowed goes to the first allowed one', () => {
  assert.equal(nextMode('bypass', ['ask', 'auto']), 'ask');
});

test('models: three, Sonnet is the default, lookups by id and key', () => {
  assert.deepEqual(MODELS.map((m) => m.id), ['global.anthropic.claude-opus-5-5', 'global.anthropic.claude-sonnet-5-5', 'global.anthropic.claude-haiku-5-5']);
  assert.deepEqual(MODELS.filter((m) => m.default).map((m) => m.key), ['sonnet']);
  assert.equal(modelById('global.anthropic.claude-haiku-5-5').label, 'Haiku 5.5');
  assert.equal(modelByKey('opus').id, 'global.anthropic.claude-opus-5-5');
  assert.equal(modelById('claude-3'), undefined);
  assert.equal(modelByKey('constructor'), undefined);
});

test('mode names and askable keys', () => {
  assert.deepEqual(MODES, ['ask', 'auto', 'plan', 'bypass']);
  assert.deepEqual(MODE_LABELS, { ask: 'ask permissions', auto: 'auto mode', plan: 'plan mode', bypass: 'bypass permissions' });
  assert.deepEqual(ASKABLE, ['bash', 'write', 'edit', 'mcp:web']);
});
