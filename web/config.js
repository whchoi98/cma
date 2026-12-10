// Reads the server's settings from environment variables. Every problem found is reported
// in one ConfigError, so a broken deployment is fixed in one round.
import { MODELS, MODES } from './modes.js';

export class ConfigError extends Error {
  constructor(problems) {
    super(`invalid configuration:\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export function loadConfig(env = process.env) {
  const problems = [];
  const get = (name) => (typeof env[name] === 'string' ? env[name].trim() : '');

  const required = (name) => {
    const value = get(name);
    if (!value) problems.push(`${name} is not set`);
    return value;
  };
  const integer = (name, fallback, min, max) => {
    const raw = get(name);
    if (!raw) return fallback;
    const value = Number(raw);
    if (!/^[0-9]+$/.test(raw) || value < min || value > max) {
      problems.push(`${name} must be an integer from ${min} to ${max}, got "${raw}"`);
      return fallback;
    }
    return value;
  };
  const oneOf = (name, fallback, allowed) => {
    const value = get(name) || fallback;
    if (!allowed.includes(value)) {
      problems.push(`${name} must be one of ${allowed.join(', ')}, got "${value}"`);
      return fallback;
    }
    return value;
  };
  const list = (name, allowed) => {
    const raw = get(name);
    if (!env[name] && !raw) return [...allowed];
    const values = raw.split(',').map((item) => item.trim()).filter(Boolean);
    const unknown = values.filter((item) => !allowed.includes(item));
    if (unknown.length) problems.push(`${name} has unknown values: ${unknown.join(', ')} (allowed: ${allowed.join(', ')})`);
    if (!values.length) problems.push(`${name} is empty`);
    return values;
  };

  const port = integer('PORT', 8080, 1, 65535);
  const host = get('HOST') || '0.0.0.0';
  const dataMode = oneOf('DATA_MODE', 'live', ['live', 'sample']);
  const authMode = oneOf('AUTH_MODE', 'cognito', ['cognito', 'dev']);

  // dev auth signs everyone in as one local user: only for a server bound to loopback
  if (authMode === 'dev' && host !== '127.0.0.1') {
    problems.push('AUTH_MODE=dev is allowed only with HOST=127.0.0.1');
  }

  const live = dataMode === 'live';
  const cognito = authMode === 'cognito';
  const region = live || cognito ? required('AWS_REGION') : get('AWS_REGION');

  let publicBaseUrl = cognito ? required('PUBLIC_BASE_URL') : get('PUBLIC_BASE_URL') || `http://127.0.0.1:${port}`;
  if (publicBaseUrl) {
    try {
      const url = new URL(publicBaseUrl);
      const local = LOCAL_HOSTS.has(url.hostname);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('scheme');
      publicBaseUrl = url.origin;
    } catch {
      problems.push(`PUBLIC_BASE_URL must be an https URL (http only for localhost), got "${publicBaseUrl}"`);
    }
  }

  const config = {
    port,
    host,
    region,
    dataMode,
    authMode,
    publicBaseUrl,
    cognito: {
      domain: cognito ? required('COGNITO_DOMAIN') : get('COGNITO_DOMAIN'),
      clientId: cognito ? required('COGNITO_CLIENT_ID') : get('COGNITO_CLIENT_ID'),
      userPoolId: cognito ? required('COGNITO_USER_POOL_ID') : get('COGNITO_USER_POOL_ID'),
    },
    table: live ? required('TABLE_NAME') : get('TABLE_NAME'),
    bucket: live ? required('BUCKET_NAME') : get('BUCKET_NAME'),
    runtimeArn: live ? required('RUNTIME_ARN') : get('RUNTIME_ARN'),
    agentIdParam: get('AGENT_ID_PARAM') || '/cma-desk/agent-id',
    cookieKeySecretId: cognito ? required('COOKIE_KEY_SECRET_ID') : get('COOKIE_KEY_SECRET_ID'),
    sessionTtlHours: integer('SESSION_TTL_HOURS', 12, 1, 720),
    dailySessionLimit: integer('SESSION_DAILY_LIMIT', 30, 1, 10000),
    allowedModels: list('ALLOWED_MODELS', MODELS.map((model) => model.key)),
    allowedModes: list('ALLOWED_MODES', MODES),
    webSearchRegion: get('WEB_SEARCH_REGION') || 'ap-northeast-1',
  };

  if (problems.length) throw new ConfigError(problems);
  return freeze(config);
}
