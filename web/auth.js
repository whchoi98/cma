// Cognito hosted UI login (authorization code with PKCE) and the signed session cookie.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export class AuthError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

const LOGIN_COOKIE = 'cmad_login';
const SESSION_COOKIE = 'cmad_session';
const LOGIN_TTL_MS = 10 * 60 * 1000;
const ATTRIBUTES = 'HttpOnly; Secure; SameSite=Lax; Path=/';
const DEV_USER = Object.freeze({ sub: 'dev-user', username: 'dev' });

const hmac = (body, key) => createHmac('sha256', key).update(body).digest();

// `<base64url JSON>.<base64url HMAC-SHA256>`. The payload carries its own expiry (`exp`, ms).
export function signCookie(payload, key) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmac(body, key).toString('base64url')}`;
}

// The payload, or null when the value is malformed, signed with another key, or expired.
export function verifyCookie(value, key, nowMs) {
  if (typeof value !== 'string') return null;
  const parts = value.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = hmac(parts[0], key);
  const given = Buffer.from(parts[1], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || typeof payload.exp !== 'number' || payload.exp <= nowMs) return null;
  return payload;
}

function readCookie(req, name) {
  const header = req?.headers?.cookie;
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

const setCookie = (name, value, maxAgeSeconds) => `${name}=${value}; Max-Age=${maxAgeSeconds}; ${ATTRIBUTES}`;
const sameText = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
};

// Checks an ID token of the user pool: signature (the pool's JWKS), issuer, audience, expiry
// and token_use. Returns the claims.
export function createIdTokenVerifier({ region, userPoolId, clientId, jwks }) {
  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
  const keys = jwks ?? createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, { issuer, audience: clientId, algorithms: ['RS256'] });
    if (payload.token_use !== 'id') throw new Error('token_use is not id');
    return payload;
  };
}

export function createAuth({ config, cookieKey, fetchImpl = fetch, verifyIdToken, now = Date.now }) {
  const dev = config.authMode === 'dev';
  const base = dev ? null : `https://${config.cognito.domain}`;
  const redirectUri = `${config.publicBaseUrl}/auth/callback`;
  const sessionSeconds = config.sessionTtlHours * 3600;

  return {
    loginRedirect() {
      const verifier = randomBytes(32).toString('base64url');
      const state = randomBytes(16).toString('base64url');
      const url = new URL(`${base}/oauth2/authorize`);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: config.cognito.clientId,
        redirect_uri: redirectUri,
        scope: 'openid profile',
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
      }).toString();
      const cookie = signCookie({ kind: 'login', state, verifier, exp: now() + LOGIN_TTL_MS }, cookieKey);
      return { location: url.toString(), setCookie: [setCookie(LOGIN_COOKIE, cookie, LOGIN_TTL_MS / 1000)] };
    },

    async handleCallback(req) {
      const query = new URL(req.url, config.publicBaseUrl).searchParams;
      const login = verifyCookie(readCookie(req, LOGIN_COOKIE), cookieKey, now());
      if (!login || login.kind !== 'login') throw new AuthError('login_expired', 'the login attempt is missing or older than 10 minutes');
      if (!sameText(query.get('state') ?? '', login.state)) throw new AuthError('state_mismatch', 'state does not match the login attempt');
      if (query.get('error')) throw new AuthError('login_denied', 'the login page returned an error');
      const code = query.get('code');
      if (!code) throw new AuthError('missing_code', 'the callback has no code');

      let idToken;
      try {
        const response = await fetchImpl(`${base}/oauth2/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: config.cognito.clientId,
            code,
            redirect_uri: redirectUri,
            code_verifier: login.verifier,
          }).toString(),
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error(`token endpoint answered ${response.status}`);
        idToken = (await response.json()).id_token;
        if (typeof idToken !== 'string' || !idToken) throw new Error('no id_token in the answer');
      } catch (error) {
        throw new AuthError('token_exchange_failed', String(error.message));
      }

      let claims;
      try {
        claims = await verifyIdToken(idToken);
      } catch (error) {
        throw new AuthError('invalid_id_token', String(error.message));
      }
      if (typeof claims?.sub !== 'string' || !claims.sub) throw new AuthError('invalid_id_token', 'the id token has no sub');

      const user = { sub: claims.sub, username: String(claims['cognito:username'] ?? claims.sub).slice(0, 128) };
      const session = signCookie({ kind: 'session', ...user, exp: now() + sessionSeconds * 1000 }, cookieKey);
      return { user, setCookie: [setCookie(SESSION_COOKIE, session, sessionSeconds), setCookie(LOGIN_COOKIE, '', 0)] };
    },

    logout() {
      const cleared = [setCookie(SESSION_COOKIE, '', 0)];
      if (dev) return { location: '/', setCookie: cleared };
      const url = new URL(`${base}/logout`);
      url.search = new URLSearchParams({ client_id: config.cognito.clientId, logout_uri: `${config.publicBaseUrl}/` }).toString();
      return { location: url.toString(), setCookie: cleared };
    },

    // Removes a login attempt that failed, so the next one starts clean.
    clearLoginCookie() {
      return [setCookie(LOGIN_COOKIE, '', 0)];
    },

    userFromRequest(req) {
      if (dev) return { ...DEV_USER };
      const session = verifyCookie(readCookie(req, SESSION_COOKIE), cookieKey, now());
      if (!session || session.kind !== 'session' || typeof session.sub !== 'string' || !session.sub) return null;
      return { sub: session.sub, username: String(session.username ?? session.sub) };
    },
  };
}
