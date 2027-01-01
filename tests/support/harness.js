import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';

// Never let these tests reach the real Firebase project.
assert.ok(
  process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST,
  'Run through `npm run test:integration`, which starts the Firebase emulators.'
);

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FOLDER = 'application/vnd.google-apps.folder';
export const REDIRECT_URI = 'http://localhost/callback';

const folder = (id, name, parent) => ({ id, name, mimeType: FOLDER, parents: [parent], webViewLink: `https://drive.google.com/${id}` });

export function defaultDrive(emails) {
  const recipe = (id, title, extra = {}) => ({
    id, title, servings: 2, healthRating: 4,
    ingredients: [{ name: 'Rice', amount: 100, unit: 'g', aisle: 'Pasta, Rice & Dry Goods' }],
    steps: ['Cook.'], ...extra,
  });
  return {
    permissions: Object.entries(emails).map(([emailAddress, role]) => ({ emailAddress, role, type: 'user' })),
    files: [
      { id: 'root-folder', name: 'family-hub', mimeType: FOLDER, owners: [] },
      folder('sec-recipes', 'Recipes', 'root-folder'),
      folder('sec-winter', 'Winter Trips', 'root-folder'),
      folder('sec-summer', 'Summer Trips', 'root-folder'),
      folder('sec-settle', 'Settlements & Balances', 'root-folder'),
      folder('trip-solden', 'Solden - 11-2025', 'sec-winter'),
      folder('trip-ischgl', 'Ischgl - 11-2026', 'sec-winter'),
      folder('trip-jasna', 'Jasna - 01-2026', 'sec-winter'),
      folder('trip-egypt', 'Egypt', 'sec-summer'),
      { id: 'photo-1', name: 'a.heic', mimeType: 'image/heic', size: '9000000', parents: ['trip-solden'], thumbnailLink: 'https://lh3.googleusercontent.com/x=s220', webViewLink: 'https://drive.google.com/photo-1' },
      { id: 'photo-2', name: 'b.jpg', mimeType: 'image/jpeg', size: '68', parents: ['trip-solden'] },
      { id: 'movie-1', name: 'c.mp4', mimeType: 'video/mp4', parents: ['trip-solden'] },
      { id: 'evil-thumb', name: 'd.heic', mimeType: 'image/heic', size: '10', parents: ['trip-solden'], thumbnailLink: 'https://evil.example/x=s220' },
      { id: 'outside-photo', name: 'private.jpg', mimeType: 'image/jpeg', size: '10', parents: ['elsewhere'] },
      folder('images-dir', 'images', 'sec-recipes'),
      { id: 'curry-image', name: 'Curry.jpg', mimeType: 'image/jpeg', parents: ['images-dir'] },
      { id: 'recipes-json', name: 'recipes.json', mimeType: 'application/json', parents: ['sec-recipes'], json: [
        recipe('drive-curry', 'Drive Curry', { image: 'images/curry.jpg' }),
        recipe('drive-too-long', 'x'.repeat(200)),
      ] },
      { id: 'bases-json', name: 'bases.json', mimeType: 'application/json', parents: ['sec-recipes'], json: [
        { id: 'drive-base', name: 'Drive Base', items: [] },
      ] },
      folder('settle-ski', 'SkiWelt', 'sec-settle'),
      { id: 'settle-json', name: 'skiwelt.json', mimeType: 'application/json', parents: ['settle-ski'], json: {
        id: 'skiwelt', tripName: 'SkiWelt', totalCost: 10, participants: [], expenses: [],
        transfers: [{ id: 't1', from: 'A', to: 'B', amount: 5, paid: false }],
      } },
    ],
  };
}

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/** Starts the real server.js against the emulators and a fake Drive. */
export async function startApp(emails, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-hub-'));
  const driveFile = path.join(dir, 'drive.json');
  const writeDrive = (drive) => fs.writeFileSync(driveFile, JSON.stringify(drive));
  writeDrive(defaultDrive(emails));
  const port = await freePort();
  const fake = new URL('./fakeGoogle.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--import', fake, 'server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), FAKE_DRIVE: driveFile, FAMILY_HUB_DRIVE_FOLDER_ID: 'root-folder', ...env },
  });
  let log = '';
  await new Promise((resolve, reject) => {
    const onData = (data) => {
      log += data;
      if (log.includes('running at')) resolve();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', () => reject(new Error(`server exited:\n${log}`)));
  });
  return {
    url: `http://127.0.0.1:${port}`,
    log: () => log,
    drive: () => JSON.parse(fs.readFileSync(driveFile, 'utf-8')),
    writeDrive,
    stop() {
      child.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Signs in to the Auth emulator with a Google account. */
export async function googleSignIn(email) {
  const claims = JSON.stringify({ sub: `google-${email}`, email, email_verified: true, name: email.split('@')[0] });
  const res = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=test`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        postBody: `id_token=${encodeURIComponent(claims)}&providerId=google.com`,
        requestUri: 'http://localhost',
        returnSecureToken: true,
      }),
    }
  );
  const data = await res.json();
  assert.ok(data.idToken, JSON.stringify(data));
  return { idToken: data.idToken, uid: data.localId };
}

export const bearer = (token) => ({ authorization: `Bearer ${token}` });

/** In-memory OAuth client that "opens the browser" by approving the consent request directly. */
export class TestAuthProvider {
  constructor(app, idToken) {
    Object.assign(this, { app, idToken });
  }
  redirectUrl = 'http://localhost:53682/callback'; // any loopback port must match the registration
  clientMetadata = { client_name: 'Test Assistant', redirect_uris: [REDIRECT_URI] };
  state = () => 'state-123';
  clientInformation = () => this.client;
  saveClientInformation = (client) => void (this.client = client);
  tokens = () => this.saved;
  saveTokens = (tokens) => void (this.saved = tokens);
  saveCodeVerifier = (verifier) => void (this.verifier = verifier);
  codeVerifier = () => this.verifier;
  saveDiscoveryState = (state) => void (this.discovery = state);
  discoveryState = () => this.discovery;
  async redirectToAuthorization(url) {
    const consent = await fetch(url, { redirect: 'manual' });
    const consentUrl = new URL(consent.headers.get('location'));
    assert.equal(consentUrl.pathname, '/connect');
    this.requestId = consentUrl.searchParams.get('request');
    const res = await fetch(`${this.app.url}/api/mcp/requests/${this.requestId}/approve`, {
      method: 'POST',
      headers: bearer(this.idToken),
    });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    this.callback = new URL(data.redirectTo);
  }
}

/** Full discovery → registration → consent → token flow with the official MCP client. */
export async function connect(app, idToken, mode = 'auto') {
  const provider = new TestAuthProvider(app, idToken);
  const open = async () => {
    const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode } });
    const transport = new StreamableHTTPClientTransport(new URL(`${app.url}/mcp`), { authProvider: provider });
    return { client, transport };
  };
  const first = await open();
  await assert.rejects(first.client.connect(first.transport), UnauthorizedError);
  assert.equal(provider.callback.searchParams.get('state'), 'state-123');
  await first.transport.finishAuth(provider.callback.searchParams);
  const { client, transport } = await open();
  await client.connect(transport);

  const callRaw = (name, args = {}) => client.callTool({ name, arguments: args });
  return {
    client,
    provider,
    callRaw,
    async call(name, args) {
      const result = await callRaw(name, args);
      assert.ok(!result.isError, `${name}: ${result.content[0].text}`);
      return JSON.parse(result.content[0].text);
    },
    async fails(name, args, pattern) {
      const result = await callRaw(name, args);
      assert.equal(result.isError, true, `${name} should fail`);
      assert.match(result.content[0].text, pattern);
    },
  };
}
