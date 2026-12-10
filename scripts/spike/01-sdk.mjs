// 01: the SDK surface. What the client sends, and whether per-request options are honored.
//   scripts/spike/run.sh 01-sdk.mjs          full check
//   node scripts/spike/01-sdk.mjs --ping     used by scripts/preflight.sh: exit 0 when the
//                                            agent list call answers
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createClient, requests, log, root, describeError } from './lib.mjs';

const require = createRequire(join(root, 'web', 'package.json'));
const client = createClient();

if (process.argv.includes('--ping')) {
  try {
    await client.beta.agents.list({ limit: 1 }, { maxRetries: 0 });
    process.exit(0);
  } catch (error) {
    console.error(JSON.stringify(describeError(error)));
    process.exit(1);
  }
}

log('bedrock-sdk', require('@anthropic-ai/bedrock-sdk/package.json').version, 'sdk', require('@anthropic-ai/sdk/package.json').version);
log('awsRegion', client.awsRegion, 'default maxRetries', client.maxRetries);

const page = await client.beta.agents.list({ limit: 5 }, { maxRetries: 0 });
log('agents.list ->', page.data.length, 'agent(s) on the first page');
const sessions = await client.beta.sessions.list({ limit: 5 });
log('sessions.list ->', sessions.data.length, 'session(s) on the first page');

for (const request of requests) {
  const url = new URL(request.url);
  log(`${request.method} ${url.host}${url.pathname}${url.search}  beta=${request.beta}  version=${request.version}  sigv4=${request.signed}`);
}

// a request that must fail: does maxRetries: 0 send it exactly once?
const before = requests.length;
try {
  await client.beta.sessions.retrieve('sesn_does_not_exist', undefined, { maxRetries: 0 });
} catch (error) {
  log('retrieve of a missing session ->', JSON.stringify(describeError(error)));
}
log('requests sent for the failing call with maxRetries 0:', requests.length - before);
