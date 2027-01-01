// Preloaded into the real server (`node --import`). Replaces Google Drive with an in-memory tree
// read from the JSON file in FAKE_DRIVE, so tests exercise server.js without test hooks in it.
import fs from 'node:fs';
import { GoogleAuth } from 'google-auth-library';

const SA_TOKEN = 'fake-service-account-token';
GoogleAuth.prototype.getClient = async () => ({ getAccessToken: async () => ({ token: SA_TOKEN }) });

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const read = () => JSON.parse(fs.readFileSync(process.env.FAKE_DRIVE, 'utf-8'));
const json = (body, status = 200) => Response.json(body, { status });
const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const isDrive = url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/drive/v3/files');
  if (!isDrive && !url.hostname.endsWith('.googleusercontent.com')) return realFetch(input, init);
  if (new Headers(init.headers).get('authorization') !== `Bearer ${SA_TOKEN}`) return json({}, 401);
  if (!isDrive) return new Response(PIXEL, { headers: { 'content-type': 'image/png' } });

  const drive = read();
  if (drive.down) return json({ error: 'backend error' }, 500);
  const [, id, sub] = url.pathname.replace('/drive/v3/files', '').split('/');

  if (init.method === 'POST') {
    const file = { ...JSON.parse(init.body), id: `created-${drive.files.length}` };
    drive.files.push(file);
    fs.writeFileSync(process.env.FAKE_DRIVE, JSON.stringify(drive));
    return json(file);
  }
  if (sub === 'permissions') return json({ permissions: drive.permissions });
  if (id) {
    const file = drive.files.find((f) => f.id === id);
    if (!file) return json({ error: 'not found' }, 404);
    if (url.searchParams.get('alt') !== 'media') return json(file);
    return file.json !== undefined ? json(file.json) : new Response(PIXEL);
  }

  // Listing: two files per page, so pagination is exercised everywhere.
  const q = url.searchParams.get('q');
  const parent = /'([^']+)' in parents/.exec(q)[1];
  const mime = /mimeType = '([^']+)'/.exec(q)?.[1];
  const all = drive.files.filter((f) => f.parents?.[0] === parent && (!mime || f.mimeType === mime));
  const start = Number(url.searchParams.get('pageToken') || 0);
  return json({
    files: all.slice(start, start + 2),
    ...(start + 2 < all.length ? { nextPageToken: String(start + 2) } : {}),
  });
};
