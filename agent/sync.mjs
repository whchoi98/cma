// Creates the CMA agent once and updates it afterwards. Run through `scripts/deploy.sh agent`,
// which exports the stack outputs this script reads.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { buildAgentDefinition, AGENT_NAME } from './definition.mjs';

export const PARAMETER_NAME = '/cma-desk/agent-id';

async function retrieveLive(client, id) {
  try {
    const agent = await client.beta.agents.retrieve(id);
    return agent.archived_at ? null : agent;
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

async function findByName(client, name) {
  for await (const agent of client.beta.agents.list()) {
    if (agent.name === name && !agent.archived_at) return agent;
  }
  return null;
}

// Updates the agent whose ID is stored, else the live agent with the same name, and creates
// one only when neither exists. `store` is `{ get(): Promise<string|null>, put(id) }`.
export async function syncAgent({ client, store, definition }) {
  const storedId = await store.get();
  const existing = (storedId && (await retrieveLive(client, storedId))) || (await findByName(client, definition.name));

  if (existing) {
    // the execution role is set at creation; an update does not take it
    const { execution_identity: _role, ...changes } = definition;
    const updated = await client.beta.agents.update(existing.id, { ...changes, version: existing.version });
    if (storedId !== existing.id) await store.put(existing.id);
    return { id: existing.id, version: updated.version, action: 'updated' };
  }

  // not retried: a retry after a lost response would leave two agents
  const created = await client.beta.agents.create(definition, { maxRetries: 0 });
  await store.put(created.id);
  return { id: created.id, version: created.version, action: 'created' };
}

function ssmStore(ssm, commands) {
  return {
    async get() {
      try {
        const out = await ssm.send(new commands.GetParameterCommand({ Name: PARAMETER_NAME }));
        return out.Parameter?.Value ?? null;
      } catch (error) {
        if (error?.name === 'ParameterNotFound') return null;
        throw error;
      }
    },
    async put(value) {
      await ssm.send(new commands.PutParameterCommand({ Name: PARAMETER_NAME, Value: value, Type: 'String', Overwrite: true }));
    },
  };
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const require = createRequire(join(here, '..', 'web', 'package.json'));
  const { AnthropicBedrock } = require('@anthropic-ai/bedrock-sdk');
  const commands = require('@aws-sdk/client-ssm');

  const names = ['AWS_REGION', 'CMA_SESSION_ROLE_ARN', 'CMA_SEOUL_GATEWAY_ARN', 'CMA_WEB_GATEWAY_ARN', 'CMA_BUCKET'];
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`missing environment: ${missing.join(', ')} (run scripts/deploy.sh agent)`);

  const definition = buildAgentDefinition({
    sessionRoleArn: process.env.CMA_SESSION_ROLE_ARN,
    seoulGatewayArn: process.env.CMA_SEOUL_GATEWAY_ARN,
    webGatewayArn: process.env.CMA_WEB_GATEWAY_ARN,
    bucket: process.env.CMA_BUCKET,
    region: process.env.AWS_REGION,
    system: readFileSync(join(here, 'system-prompt.md'), 'utf8').trim(),
  });
  const client = new AnthropicBedrock({ awsRegion: process.env.AWS_REGION });
  const store = ssmStore(new commands.SSMClient({ region: process.env.AWS_REGION }), commands);

  const result = await syncAgent({ client, store, definition });
  console.log(`agent ${AGENT_NAME} ${result.action}: …${result.id.slice(-4)}, agent version ${result.version}, id stored in ${PARAMETER_NAME}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`agent sync failed: ${error?.status ?? ''} ${String(error?.message ?? error).replace(/[0-9]{12}/g, '<account>')}`);
    process.exit(1);
  });
}
