import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, test } from 'node:test';
import { initializeApp } from 'firebase-admin/app';
import { Timestamp, getFirestore } from 'firebase-admin/firestore';
import config from '../../firebase-applet-config.json' with { type: 'json' };
import { REDIRECT_URI, bearer, connect, defaultDrive, googleSignIn, startApp } from '../support/harness.js';

const EMAILS = { 'owner@oauth.test': 'owner', 'leaver@oauth.test': 'writer', 'other@oauth.test': 'reader' };
const db = getFirestore(initializeApp({ projectId: config.projectId }), config.firestoreDatabaseId);
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
let app;
let owner;

before(async () => {
  app = await startApp(EMAILS);
  owner = await googleSignIn('owner@oauth.test');
});
after(() => app.stop());

const post = (path, body, headers) =>
  fetch(app.url + path, { method: 'POST', body: new URLSearchParams(body), headers });
const register = async (body = { redirect_uris: [REDIRECT_URI], client_name: 'Raw' }) => {
  const res = await fetch(`${app.url}/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

/** Runs the flow by hand up to the authorization code. */
async function getCode(overrides = {}) {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const client = (await register()).body;
  const params = {
    client_id: client.client_id, redirect_uri: REDIRECT_URI, response_type: 'code', state: 's',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', ...overrides,
  };
  const res = await fetch(`${app.url}/oauth/authorize?${new URLSearchParams(params)}`, { redirect: 'manual' });
  const location = res.headers.get('location') && new URL(res.headers.get('location'));
  const requestId = location?.searchParams.get('request');
  if (!requestId) return { res, location };
  const approved = await fetch(`${app.url}/api/mcp/requests/${requestId}/approve`, { method: 'POST', headers: bearer(owner.idToken) });
  const callback = new URL((await approved.json()).redirectTo);
  return {
    requestId, callback, verifier, client,
    exchange: (extra = {}) => post('/oauth/token', {
      grant_type: 'authorization_code', client_id: client.client_id, code: callback.searchParams.get('code'),
      code_verifier: verifier, redirect_uri: REDIRECT_URI, ...extra,
    }),
  };
}
const refresh = (client, token) => post('/oauth/token', { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: token });
const mcpStatus = async (token) =>
  (await fetch(`${app.url}/mcp`, {
    method: 'POST',
    headers: { ...(token && bearer(token)), 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })).status;

test('discovery works without a token and matches the URL the client used', async () => {
  const res = await fetch(`${app.url}/mcp`, { method: 'POST' });
  assert.equal(res.status, 401);
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(res.headers.get('www-authenticate'))[1];
  const resource = await (await fetch(metadataUrl)).json();
  assert.equal(resource.resource, `${app.url}/mcp`);
  const as = await (await fetch(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
  assert.equal(as.issuer, app.url);
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.equal((await fetch(`${app.url}/.well-known/openid-configuration`)).status, 404);
});

test('Cloud Run and PUBLIC_BASE_URL produce https metadata', async () => {
  const [cloudRun, proxied] = await Promise.all([
    startApp(EMAILS, { K_SERVICE: 'family-hub' }),
    startApp(EMAILS, { PUBLIC_BASE_URL: 'https://hub.example.com/' }),
  ]);
  try {
    const resourceOf = async (a) => (await (await fetch(`${a.url}/.well-known/oauth-protected-resource/mcp`, { headers: { 'x-forwarded-for': '1.2.3.4', 'x-forwarded-host': 'evil.example' } })).json()).resource;
    assert.equal(await resourceOf(cloudRun), `${cloudRun.url.replace('http:', 'https:')}/mcp`);
    assert.equal(await resourceOf(proxied), 'https://hub.example.com/mcp');
    await fetch(`${cloudRun.url}/oauth/authorize`, { headers: { 'x-forwarded-for': '1.2.3.4' } });
    assert.doesNotMatch(cloudRun.log(), /ERR_ERL|ValidationError/);
  } finally {
    cloudRun.stop();
    proxied.stop();
  }
});

test('browser clients pass CORS preflight', async () => {
  for (const path of ['/mcp', '/oauth/token', '/oauth/register']) {
    const res = await fetch(app.url + path, { method: 'OPTIONS', headers: { origin: 'https://x.test', 'access-control-request-headers': 'authorization,mcp-method' } });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-headers'), 'authorization,mcp-method');
  }
});

test('registration rejects unsafe redirect URIs', async () => {
  for (const uri of ['http://evil.example/cb', 'javascript:alert(1)']) {
    const { status, body } = await register({ redirect_uris: [uri] });
    assert.deepEqual([status, body.error], [400, 'invalid_client_metadata']);
  }
});

test('authorize never redirects to an unregistered URI, and reports other errors to the client', async () => {
  const bad = await getCode({ redirect_uri: 'https://evil.example/cb' });
  assert.deepEqual([bad.res.status, bad.location], [400, null]);
  assert.equal((await getCode({ client_id: 'unknown' })).res.status, 400);
  assert.equal((await getCode({ code_challenge_method: 'plain' })).location.searchParams.get('error'), 'invalid_request');
  assert.equal((await getCode({ resource: 'https://other.example/mcp' })).location.searchParams.get('error'), 'invalid_target');
});

test('consent needs a signed-in family member and works once', async () => {
  const { requestId, callback } = await getCode();
  assert.equal(callback.searchParams.get('iss'), app.url);
  const again = await fetch(`${app.url}/api/mcp/requests/${requestId}/approve`, { method: 'POST', headers: bearer(owner.idToken) });
  assert.equal(again.status, 404);

  const params = { client_id: (await register()).body.client_id, redirect_uri: REDIRECT_URI, response_type: 'code', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' };
  const start = async () => new URL((await fetch(`${app.url}/oauth/authorize?${new URLSearchParams(params)}`, { redirect: 'manual' })).headers.get('location')).searchParams.get('request');
  const id = await start();
  const approve = (headers) => fetch(`${app.url}/api/mcp/requests/${id}/approve`, { method: 'POST', headers });
  assert.equal((await approve({})).status, 401);
  assert.equal((await approve(bearer('garbage'))).status, 401);
  const stranger = await googleSignIn('stranger@oauth.test');
  assert.equal((await approve(bearer(stranger.idToken))).status, 403);
  const denied = await (await fetch(`${app.url}/api/mcp/requests/${id}/deny`, { method: 'POST' })).json();
  assert.equal(new URL(denied.redirectTo).searchParams.get('error'), 'access_denied');
});

// What each assistant registers, as sent by Codex 0.177 and documented by Antigravity.
for (const client of [
  { client_name: 'Codex', redirect_uris: ['http://127.0.0.1:59443/callback'], token_endpoint_auth_method: 'none', application_type: 'native', scope: 'family-hub' },
  { client_name: 'Google Antigravity', redirect_uris: ['https://antigravity.google/oauth-callback'] },
  { client_name: 'Google Antigravity Remote', redirect_uris: ['https://antigravity.google.com/oauth/callback'] },
]) {
  test(`${client.client_name} can connect`, async () => {
    const { status, body } = await register(client);
    assert.equal(status, 201);
    const [redirectUri] = client.redirect_uris;
    const verifier = crypto.randomBytes(32).toString('base64url');
    const start = await fetch(`${app.url}/oauth/authorize?${new URLSearchParams({
      client_id: body.client_id, redirect_uri: redirectUri, response_type: 'code', state: 's',
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256', scope: 'family-hub', resource: `${app.url}/mcp`,
    })}`, { redirect: 'manual' });
    const requestId = new URL(start.headers.get('location')).searchParams.get('request');
    const approved = await fetch(`${app.url}/api/mcp/requests/${requestId}/approve`, { method: 'POST', headers: bearer(owner.idToken) });
    const callback = new URL((await approved.json()).redirectTo);
    assert.equal(callback.origin + callback.pathname, redirectUri);
    // client_id in a Basic header, the first thing Go's OAuth library tries
    const token = await post('/oauth/token', {
      grant_type: 'authorization_code', code: callback.searchParams.get('code'), code_verifier: verifier, redirect_uri: redirectUri,
    }, { authorization: `Basic ${Buffer.from(`${body.client_id}:`).toString('base64')}` });
    assert.equal(token.status, 200);
    assert.ok((await token.json()).refresh_token);
  });
}

test('codes need the right verifier, client and redirect URI, and replay kills the grant', async () => {
  const flow = await getCode();
  for (const wrong of [{ code_verifier: 'x'.repeat(43) }, { client_id: 'other' }, { redirect_uri: 'http://localhost/x' }]) {
    const res = await flow.exchange(wrong);
    assert.deepEqual([res.status, (await res.json()).error], [400, 'invalid_grant']);
  }
  const tokens = await (await flow.exchange()).json();
  assert.equal(await mcpStatus(tokens.access_token), 200);
  assert.equal((await flow.exchange()).status, 400);
  assert.equal(await mcpStatus(tokens.access_token), 401);
});

test('refresh rotates, tolerates a quick retry, and treats late reuse as theft', async () => {
  const flow = await getCode();
  const first = await (await flow.exchange()).json();
  const second = await (await refresh(flow.client, first.refresh_token)).json();
  assert.notEqual(second.refresh_token, first.refresh_token);
  assert.equal((await refresh(flow.client, first.refresh_token)).status, 200, 'retry within grace');
  assert.equal(await mcpStatus(first.refresh_token), 401, 'refresh token is not an access token');

  await db.doc(`mcpTokens/${sha256(first.refresh_token)}`).update({ rotatedAt: Timestamp.fromMillis(Date.now() - 120_000) });
  assert.equal((await refresh(flow.client, first.refresh_token)).status, 400);
  assert.equal(await mcpStatus(second.access_token), 401);
  assert.equal((await refresh(flow.client, second.refresh_token)).status, 400);
});

test('expired tokens are refused and swept; secrets are stored hashed', async () => {
  const flow = await getCode();
  const tokens = await (await flow.exchange()).json();
  const ref = db.doc(`mcpTokens/${sha256(tokens.access_token)}`);
  assert.ok((await ref.get()).exists);
  const dump = JSON.stringify((await db.collection('mcpTokens').get()).docs.map((d) => [d.id, d.data()]));
  assert.ok(!dump.includes(tokens.access_token) && !dump.includes(tokens.refresh_token));
  await ref.update({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
  assert.equal(await mcpStatus(tokens.access_token), 401);
  await register();
  for (let i = 0; i < 20 && (await ref.get()).exists; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await ref.get()).exists, false);
});

test('revocation endpoint and disconnecting in the app both cut access', async () => {
  const a = await getCode();
  const tokensA = await (await a.exchange()).json();
  assert.equal((await post('/oauth/revoke', { token: tokensA.refresh_token })).status, 200);
  assert.equal(await mcpStatus(tokensA.access_token), 401);

  const other = await googleSignIn('other@oauth.test');
  const session = await connect(app, other.idToken);
  const list = async (who) => (await (await fetch(`${app.url}/api/mcp/connections`, { headers: bearer(who.idToken) })).json()).connections;
  const [connection] = await list(other);
  assert.equal(connection.clientName, 'Test Assistant');
  const remove = (who) => fetch(`${app.url}/api/mcp/connections/${connection.id}`, { method: 'DELETE', headers: bearer(who.idToken) });
  assert.equal((await remove(owner)).status, 404, 'not someone else’s connection');
  assert.equal((await remove(other)).status, 200);
  assert.equal(await mcpStatus(session.provider.saved.access_token), 401);
});

test('unsharing the Drive folder cuts access; a Drive outage is a 503, not a sign-out', async () => {
  const leaver = await googleSignIn('leaver@oauth.test');
  const { provider } = await connect(app, leaver.idToken);
  const token = provider.saved.access_token;
  const reverify = () => fetch(`${app.url}/api/auth/verify-drive-access`, { method: 'POST', headers: bearer(owner.idToken) });
  const { 'leaver@oauth.test': _, ...rest } = EMAILS;
  app.writeDrive(defaultDrive(rest));
  await reverify(); // refreshes the one-minute permission cache
  assert.equal(await mcpStatus(token), 403);
  app.writeDrive(defaultDrive(EMAILS));
  await reverify();
  assert.equal(await mcpStatus(token), 200);

  const broken = await startApp(EMAILS);
  broken.writeDrive({ ...defaultDrive(EMAILS), down: true });
  const res = await fetch(`${broken.url}/mcp`, { method: 'POST', headers: bearer(token) });
  broken.stop();
  assert.equal(res.status, 503);
});
