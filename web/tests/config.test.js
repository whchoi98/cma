import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError } from '../config.js';

const live = {
  AWS_REGION: 'ap-northeast-2',
  PUBLIC_BASE_URL: 'https://app.example.com/',
  COGNITO_DOMAIN: 'cma-desk-demo.auth.example',
  COGNITO_CLIENT_ID: 'client',
  COGNITO_USER_POOL_ID: 'pool',
  TABLE_NAME: 'cma-desk-sessions',
  BUCKET_NAME: 'bucket',
  RUNTIME_ARN: 'arn:runtime',
  COOKIE_KEY_SECRET_ID: 'cma-desk/cookie-key',
};
const sample = { DATA_MODE: 'sample', AUTH_MODE: 'dev', HOST: '127.0.0.1' };

test('live mode lists every missing variable in one error', () => {
  assert.throws(() => loadConfig({}), (error) => {
    assert.ok(error instanceof ConfigError);
    for (const name of Object.keys(live)) assert.ok(error.message.includes(name), `message names ${name}`);
    return true;
  });
});

test('live mode reads every variable', () => {
  const config = loadConfig(live);
  assert.equal(config.region, 'ap-northeast-2');
  assert.equal(config.dataMode, 'live');
  assert.equal(config.authMode, 'cognito');
  assert.equal(config.publicBaseUrl, 'https://app.example.com');
  assert.deepEqual(config.cognito, { domain: 'cma-desk-demo.auth.example', clientId: 'client', userPoolId: 'pool' });
  assert.equal(config.table, 'cma-desk-sessions');
  assert.equal(config.bucket, 'bucket');
  assert.equal(config.runtimeArn, 'arn:runtime');
  assert.equal(config.cookieKeySecretId, 'cma-desk/cookie-key');
  assert.equal(config.agentIdParam, '/cma-desk/agent-id');
  assert.equal(config.webSearchRegion, 'ap-northeast-1');
});

test('sample mode needs no AWS variables', () => {
  const config = loadConfig(sample);
  assert.equal(config.dataMode, 'sample');
  assert.equal(config.authMode, 'dev');
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.publicBaseUrl, 'http://127.0.0.1:8080');
});

test('dev auth is refused unless host is 127.0.0.1', () => {
  assert.throws(() => loadConfig({ ...sample, HOST: '0.0.0.0' }), /AUTH_MODE=dev/);
  assert.throws(() => loadConfig({ DATA_MODE: 'sample', AUTH_MODE: 'dev' }), /AUTH_MODE=dev/);
  assert.throws(() => loadConfig({ ...live, AUTH_MODE: 'dev' }), /AUTH_MODE=dev/);
});

test('ALLOWED_MODELS and ALLOWED_MODES reject unknown values', () => {
  assert.throws(() => loadConfig({ ...sample, ALLOWED_MODELS: 'sonnet,gpt' }), /ALLOWED_MODELS.*gpt/);
  assert.throws(() => loadConfig({ ...sample, ALLOWED_MODES: 'ask,yolo' }), /ALLOWED_MODES.*yolo/);
  assert.throws(() => loadConfig({ ...sample, ALLOWED_MODELS: ' , ' }), /ALLOWED_MODELS/);
  const config = loadConfig({ ...sample, ALLOWED_MODELS: 'haiku, sonnet', ALLOWED_MODES: 'ask,auto' });
  assert.deepEqual(config.allowedModels, ['haiku', 'sonnet']);
  assert.deepEqual(config.allowedModes, ['ask', 'auto']);
});

test('defaults: port 8080, limit 30, ttl 12, all models and modes', () => {
  const config = loadConfig(live);
  assert.equal(config.port, 8080);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.dailySessionLimit, 30);
  assert.equal(config.sessionTtlHours, 12);
  assert.deepEqual(config.allowedModels, ['opus', 'sonnet', 'haiku']);
  assert.deepEqual(config.allowedModes, ['ask', 'auto', 'plan', 'bypass']);
});

test('numbers and enums are validated', () => {
  assert.throws(() => loadConfig({ ...sample, PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ ...sample, PORT: '70000' }), /PORT/);
  assert.throws(() => loadConfig({ ...sample, SESSION_DAILY_LIMIT: '0' }), /SESSION_DAILY_LIMIT/);
  assert.throws(() => loadConfig({ ...sample, SESSION_TTL_HOURS: '1.5' }), /SESSION_TTL_HOURS/);
  assert.throws(() => loadConfig({ ...sample, DATA_MODE: 'prod' }), /DATA_MODE/);
  assert.throws(() => loadConfig({ ...live, AUTH_MODE: 'none' }), /AUTH_MODE/);
  assert.equal(loadConfig({ ...sample, PORT: '9000', SESSION_DAILY_LIMIT: '5', SESSION_TTL_HOURS: '2' }).port, 9000);
});

test('PUBLIC_BASE_URL must be https outside local addresses', () => {
  assert.throws(() => loadConfig({ ...live, PUBLIC_BASE_URL: 'http://app.example.com' }), /PUBLIC_BASE_URL/);
  assert.throws(() => loadConfig({ ...live, PUBLIC_BASE_URL: 'not a url' }), /PUBLIC_BASE_URL/);
  assert.equal(loadConfig({ ...live, PUBLIC_BASE_URL: 'http://localhost:8080' }).publicBaseUrl, 'http://localhost:8080');
});

test('the config object is frozen', () => {
  const config = loadConfig(sample);
  assert.throws(() => { config.port = 1; }, TypeError);
  assert.throws(() => { config.allowedModes.push('x'); }, TypeError);
});
