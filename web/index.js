// Entry point: reads the configuration, builds the dependencies and starts the server.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, ConfigError } from './config.js';
import { createLog } from './log.js';
import { createAuth, createIdTokenVerifier } from './auth.js';
import { createServer } from './server.js';

const here = dirname(fileURLToPath(import.meta.url));
const log = createLog();

async function liveDependencies(config) {
  const [{ AnthropicBedrock }, { DynamoDBClient }, { SSMClient, GetParameterCommand }, { S3Client }, { createCma }, { createStore }, { createFiles }, { createSkills }] = await Promise.all([
    import('@anthropic-ai/bedrock-sdk'),
    import('@aws-sdk/client-dynamodb'),
    import('@aws-sdk/client-ssm'),
    import('@aws-sdk/client-s3'),
    import('./cma.js'),
    import('./store.js'),
    import('./files.js'),
    import('./skills.js'),
  ]);
  const ssm = new SSMClient({ region: config.region });
  const s3 = new S3Client({ region: config.region });
  const agentId = (await ssm.send(new GetParameterCommand({ Name: config.agentIdParam }))).Parameter?.Value;
  if (!agentId) throw new Error(`SSM parameter ${config.agentIdParam} has no value`);
  return {
    cma: createCma({ client: new AnthropicBedrock({ awsRegion: config.region }), agentId, runtimeArn: config.runtimeArn, bucket: config.bucket, region: config.region }),
    store: createStore({ ddb: new DynamoDBClient({ region: config.region }), table: config.table }),
    files: createFiles({ s3, bucket: config.bucket }),
    skills: createSkills({ s3, bucket: config.bucket }),
  };
}

async function cookieKey(config) {
  if (config.authMode === 'dev') return 'dev-only-cookie-key';
  const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
  const client = new SecretsManagerClient({ region: config.region });
  const value = (await client.send(new GetSecretValueCommand({ SecretId: config.cookieKeySecretId }))).SecretString;
  if (!value || value.length < 32) throw new Error('the cookie key secret is missing or shorter than 32 characters');
  return value;
}

async function main() {
  const config = loadConfig(process.env);
  // sample mode replays scripted turns from memory and loads no AWS client
  const { cma, store, files, skills } = config.dataMode === 'live'
    ? await liveDependencies(config)
    : (await import('./sample.js')).createSampleDependencies();
  const auth = createAuth({
    config,
    cookieKey: await cookieKey(config),
    verifyIdToken: config.authMode === 'cognito'
      ? createIdTokenVerifier({ region: config.region, userPoolId: config.cognito.userPoolId, clientId: config.cognito.clientId })
      : undefined,
  });
  const server = createServer({ config, auth, store, cma, files, skills, log, staticDir: join(here, 'dist') });

  process.on('SIGTERM', () => {
    log.info('shutdown', { reason: 'SIGTERM' });
    server.shutdown().then(() => process.exit(0));
  });
  server.listen(config.port, config.host, () => {
    log.info('listening', { host: config.host, port: config.port, dataMode: config.dataMode, authMode: config.authMode });
  });
}

main().catch((error) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    log.error('startup_failed', { error });
  }
  process.exit(1);
});
