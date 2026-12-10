import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from 'jose';
import { createAuth, createIdTokenVerifier, signCookie, verifyCookie, AuthError } from '../auth.js';

const KEY = 'k'.repeat(64);
const T0 = 1_800_000_000_000;
const config = {
  authMode: 'cognito',
  region: 'ap-northeast-2',
  publicBaseUrl: 'https://app.example.com',
  cognito: { domain: 'cma-desk-demo.auth.example', clientId: 'client-1', userPoolId: 'pool-1' },
  sessionTtlHours: 12,
};

function make(overrides = {}) {
  const calls = [];
  const state = { now: T0 };
  const auth = createAuth({
    config,
    cookieKey: KEY,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return overrides.tokenResponse ?? { ok: true, status: 200, json: async () => ({ id_token: 'the-id-token' }) };
    },
    verifyIdToken: overrides.verifyIdToken ?? (async (token) => { calls.push({ verify: token }); return { sub: 'sub-1', 'cognito:username': 'demo' }; }),
    now: () => state.now,
    ...overrides.deps,
  });
  return { auth, calls, state };
}

const cookieValue = (setCookie, name) => {
  const line = [setCookie].flat().find((item) => item.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).split(';')[0] : null;
};
const attributes = (setCookie, name) => [setCookie].flat().find((item) => item.startsWith(`${name}=`)).split('; ').slice(1);
const request = (url, cookies = {}) => ({ url, headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') } });

function startLogin(auth) {
  const { location, setCookie } = auth.loginRedirect();
  const url = new URL(location);
  return { url, state: url.searchParams.get('state'), login: cookieValue(setCookie, 'cmad_login'), setCookie };
}

test('loginRedirect sets a 10 minute login cookie and an S256 challenge', () => {
  const { auth } = make();
  const { url, login, setCookie } = startLogin(auth);
  assert.equal(`${url.origin}${url.pathname}`, 'https://cma-desk-demo.auth.example/oauth2/authorize');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), 'client-1');
  assert.equal(url.searchParams.get('scope'), 'openid profile');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example.com/auth/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const payload = verifyCookie(login, KEY, T0);
  assert.equal(payload.exp, T0 + 10 * 60 * 1000);
  assert.equal(payload.state, url.searchParams.get('state'));
  assert.equal(createHash('sha256').update(payload.verifier).digest('base64url'), url.searchParams.get('code_challenge'));
  assert.ok(payload.verifier.length >= 43);
  assert.ok(attributes(setCookie, 'cmad_login').includes('Max-Age=600'));
});

test('two logins get different state and verifier', () => {
  const { auth } = make();
  const a = verifyCookie(startLogin(auth).login, KEY, T0);
  const b = verifyCookie(startLogin(auth).login, KEY, T0);
  assert.notEqual(a.state, b.state);
  assert.notEqual(a.verifier, b.verifier);
});

test('callback with a different state is refused', async () => {
  const { auth, calls } = make();
  const { login } = startLogin(auth);
  await assert.rejects(() => auth.handleCallback(request('/auth/callback?code=c&state=other', { cmad_login: login })), (error) => error instanceof AuthError && error.code === 'state_mismatch');
  assert.equal(calls.length, 0);
});

test('callback without a login cookie, or after it expired, is refused', async () => {
  const { auth, calls, state } = make();
  const { login, state: value } = startLogin(auth);
  await assert.rejects(() => auth.handleCallback(request(`/auth/callback?code=c&state=${value}`)), AuthError);
  state.now = T0 + 10 * 60 * 1000 + 1;
  await assert.rejects(() => auth.handleCallback(request(`/auth/callback?code=c&state=${value}`, { cmad_login: login })), AuthError);
  assert.equal(calls.length, 0);
});

test('callback with an error from the login page is refused without a token request', async () => {
  const { auth, calls } = make();
  const { login, state } = startLogin(auth);
  await assert.rejects(() => auth.handleCallback(request(`/auth/callback?error=access_denied&state=${state}`, { cmad_login: login })), (error) => error.code === 'login_denied');
  await assert.rejects(() => auth.handleCallback(request(`/auth/callback?state=${state}`, { cmad_login: login })), (error) => error.code === 'missing_code');
  assert.equal(calls.length, 0);
});

test('callback exchanges the code with the verifier and sets the session cookie', async () => {
  const { auth, calls } = make();
  const { login, state } = startLogin(auth);
  const verifier = verifyCookie(login, KEY, T0).verifier;
  const { user, setCookie } = await auth.handleCallback(request(`/auth/callback?code=the-code&state=${state}`, { cmad_login: login }));
  assert.deepEqual(user, { sub: 'sub-1', username: 'demo' });

  const token = calls[0];
  assert.equal(token.url, 'https://cma-desk-demo.auth.example/oauth2/token');
  assert.equal(token.init.method, 'POST');
  assert.equal(token.init.headers['content-type'], 'application/x-www-form-urlencoded');
  const body = new URLSearchParams(token.init.body);
  assert.deepEqual(Object.fromEntries(body), { grant_type: 'authorization_code', client_id: 'client-1', code: 'the-code', redirect_uri: 'https://app.example.com/auth/callback', code_verifier: verifier });
  assert.deepEqual(calls[1], { verify: 'the-id-token' });

  const session = verifyCookie(cookieValue(setCookie, 'cmad_session'), KEY, T0);
  assert.equal(session.sub, 'sub-1');
  assert.equal(session.username, 'demo');
  assert.equal(session.exp, T0 + 12 * 3600 * 1000);
  assert.ok(attributes(setCookie, 'cmad_session').includes('Max-Age=43200'));
  assert.equal(cookieValue(setCookie, 'cmad_login'), '');
  assert.ok(attributes(setCookie, 'cmad_login').includes('Max-Age=0'));

  assert.deepEqual(auth.userFromRequest(request('/api/me', { cmad_session: cookieValue(setCookie, 'cmad_session') })), { sub: 'sub-1', username: 'demo' });
});

test('callback fails when the token endpoint or the id token check fails', async () => {
  const refused = make({ tokenResponse: { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) } });
  const a = startLogin(refused.auth);
  await assert.rejects(() => refused.auth.handleCallback(request(`/auth/callback?code=c&state=${a.state}`, { cmad_login: a.login })), (error) => error instanceof AuthError && error.code === 'token_exchange_failed');

  const noToken = make({ tokenResponse: { ok: true, status: 200, json: async () => ({}) } });
  const b = startLogin(noToken.auth);
  await assert.rejects(() => noToken.auth.handleCallback(request(`/auth/callback?code=c&state=${b.state}`, { cmad_login: b.login })), (error) => error.code === 'token_exchange_failed');

  const bad = make({ verifyIdToken: async () => { throw new Error('signature verification failed'); } });
  const c = startLogin(bad.auth);
  await assert.rejects(() => bad.auth.handleCallback(request(`/auth/callback?code=c&state=${c.state}`, { cmad_login: c.login })), (error) => error instanceof AuthError && error.code === 'invalid_id_token');
});

test('a tampered session cookie yields null', () => {
  const { auth } = make();
  const good = signCookie({ kind: 'session', sub: 'sub-1', username: 'demo', exp: T0 + 1000 }, KEY);
  const [body, signature] = good.split('.');
  const forged = Buffer.from(JSON.stringify({ kind: 'session', sub: 'admin', username: 'admin', exp: T0 + 1000 })).toString('base64url');
  assert.deepEqual(auth.userFromRequest(request('/', { cmad_session: good })), { sub: 'sub-1', username: 'demo' });
  assert.equal(auth.userFromRequest(request('/', { cmad_session: `${forged}.${signature}` })), null);
  assert.equal(auth.userFromRequest(request('/', { cmad_session: `${body}.${signature.slice(0, -2)}AA` })), null);
  assert.equal(auth.userFromRequest(request('/', { cmad_session: body })), null);
  assert.equal(auth.userFromRequest(request('/', { cmad_session: signCookie({ kind: 'session', sub: 'sub-1', username: 'demo', exp: T0 + 1000 }, 'another-key') })), null);
  assert.equal(auth.userFromRequest(request('/')), null);
  assert.equal(auth.userFromRequest({ url: '/', headers: {} }), null);
});

test('an expired session cookie yields null', () => {
  const { auth, state } = make();
  const cookie = signCookie({ kind: 'session', sub: 'sub-1', username: 'demo', exp: T0 + 1000 }, KEY);
  state.now = T0 + 999;
  assert.notEqual(auth.userFromRequest(request('/', { cmad_session: cookie })), null);
  state.now = T0 + 1000;
  assert.equal(auth.userFromRequest(request('/', { cmad_session: cookie })), null);
});

test('a login cookie is not accepted as a session cookie', () => {
  const { auth } = make();
  const { login } = startLogin(auth);
  assert.equal(auth.userFromRequest(request('/', { cmad_session: login })), null);
});

test('session cookie has HttpOnly, Secure, SameSite=Lax and Path=/', async () => {
  const { auth } = make();
  const { login, state, setCookie: loginCookie } = startLogin(auth);
  const { setCookie } = await auth.handleCallback(request(`/auth/callback?code=c&state=${state}`, { cmad_login: login }));
  for (const [cookies, name] of [[setCookie, 'cmad_session'], [loginCookie, 'cmad_login'], [auth.logout().setCookie, 'cmad_session']]) {
    const list = attributes(cookies, name);
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(list.includes(attribute), `${name} has ${attribute}`);
  }
});

test('logout clears the session cookie and goes to the Cognito logout page', () => {
  const { auth } = make();
  const { location, setCookie } = auth.logout();
  const url = new URL(location);
  assert.equal(`${url.origin}${url.pathname}`, 'https://cma-desk-demo.auth.example/logout');
  assert.equal(url.searchParams.get('client_id'), 'client-1');
  assert.equal(url.searchParams.get('logout_uri'), 'https://app.example.com/');
  assert.equal(cookieValue(setCookie, 'cmad_session'), '');
  assert.ok(attributes(setCookie, 'cmad_session').includes('Max-Age=0'));
});

test('dev mode returns the fixed user without a cookie', () => {
  const auth = createAuth({ config: { ...config, authMode: 'dev' }, cookieKey: KEY, now: () => T0 });
  assert.deepEqual(auth.userFromRequest({ url: '/', headers: {} }), { sub: 'dev-user', username: 'dev' });
});

test('signCookie and verifyCookie: round trip, wrong key, garbage', () => {
  const value = signCookie({ a: 1, exp: T0 + 5 }, KEY);
  assert.deepEqual(verifyCookie(value, KEY, T0), { a: 1, exp: T0 + 5 });
  assert.equal(verifyCookie(value, 'other', T0), null);
  assert.equal(verifyCookie(value, KEY, T0 + 5), null);
  for (const garbage of ['', 'a', 'a.b', '..', 'e30.e30', null, undefined, 42]) assert.equal(verifyCookie(garbage, KEY, T0), null);
  assert.equal(verifyCookie(signCookie({ a: 1 }, KEY), KEY, T0), null, 'a payload without exp is refused');
});

test('id token verifier checks signature, issuer, audience, token_use and expiry', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const issuer = 'https://cognito-idp.ap-northeast-2.amazonaws.com/pool-1';
  const verify = createIdTokenVerifier({ region: 'ap-northeast-2', userPoolId: 'pool-1', clientId: 'client-1', jwks: createLocalJWKSet({ keys: [jwk] }) });
  const token = (claims, { key = privateKey, iss = issuer, aud = 'client-1', exp = '5m' } = {}) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(iss).setAudience(aud).setSubject('sub-1').setIssuedAt().setExpirationTime(exp).sign(key);

  const claims = await verify(await token({ token_use: 'id', 'cognito:username': 'demo' }));
  assert.equal(claims.sub, 'sub-1');
  assert.equal(claims['cognito:username'], 'demo');
  await assert.rejects(async () => verify(await token({ token_use: 'access' })), /token_use/);
  await assert.rejects(async () => verify(await token({ token_use: 'id' }, { aud: 'other-client' })));
  await assert.rejects(async () => verify(await token({ token_use: 'id' }, { iss: 'https://cognito-idp.ap-northeast-2.amazonaws.com/pool-2' })));
  await assert.rejects(async () => verify(await token({ token_use: 'id' }, { exp: Math.floor(Date.now() / 1000) - 60 })));
  await assert.rejects(async () => verify(await token({ token_use: 'id' }, { key: other.privateKey })));
  await assert.rejects(async () => verify('not-a-token'));
});
