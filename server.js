import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { GoogleAuth } from 'google-auth-library';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf-8'));

const ROOT_DRIVE_FOLDER_ID =
  process.env.FAMILY_HUB_DRIVE_FOLDER_ID || '1igs39UmlkhzMqOwuEFj3U53HPiaD9TpK';
const LEGACY_DRIVE_COOKIE = 'fh_drive_tok';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const PERMISSION_CACHE_TTL_MS = 60_000; // 1 minute cache for normal browsing; login always bypasses

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

// Cloud Run service account credentials — accesses the shared family-hub Drive folder
// without ever requesting restricted Drive scopes from end users.
const driveGoogleAuth = new GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/drive'],
});

async function getServiceAccountDriveToken() {
  const client = await driveGoogleAuth.getClient();
  const tokenResponse = await client.getAccessToken();
  const token = typeof tokenResponse === 'string' ? tokenResponse : tokenResponse?.token;
  if (!token) {
    throw new Error('Unable to acquire Google Drive service account token.');
  }
  return token;
}

let permissionCache = null;

async function fetchRootFolderPermissions(forceRefresh = false) {
  if (
    !forceRefresh &&
    permissionCache &&
    Date.now() - permissionCache.fetchedAt < PERMISSION_CACHE_TTL_MS
  ) {
    return permissionCache;
  }

  const saToken = await getServiceAccountDriveToken();

  // 1. Verify root folder exists and is not trashed
  const folderUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    ROOT_DRIVE_FOLDER_ID
  )}?fields=id,name,trashed,owners(emailAddress,displayName)&supportsAllDrives=true`;
  const folderRes = await fetch(folderUrl, {
    headers: { Authorization: `Bearer ${saToken}` },
  });

  if (!folderRes.ok) {
    const detail = await folderRes.text();
    throw new Error(
      `Service account cannot access family-hub Drive folder (${folderRes.status}): ${detail.slice(0, 200)}`
    );
  }

  const folderData = await folderRes.json();
  const members = new Map();

  for (const owner of folderData.owners || []) {
    const email = (owner?.emailAddress || '').trim().toLowerCase();
    if (email && !email.endsWith('.gserviceaccount.com')) {
      members.set(email, 'editor');
    }
  }

  // 2. Fetch all sharing permissions on the root folder (paginated)
  let pageToken = '';
  do {
    const params = new URLSearchParams({
      fields: 'permissions(emailAddress,role,type,deleted),nextPageToken',
      pageSize: '100',
      supportsAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const permRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        ROOT_DRIVE_FOLDER_ID
      )}/permissions?${params.toString()}`,
      {
        headers: { Authorization: `Bearer ${saToken}` },
      }
    );

    if (!permRes.ok) {
      const detail = await permRes.text();
      throw new Error(
        `Unable to read family-hub Drive sharing permissions (${permRes.status}): ${detail.slice(0, 200)}`
      );
    }

    const permData = await permRes.json();
    for (const p of permData.permissions || []) {
      if (p?.deleted) continue;
      const email = (p?.emailAddress || '').trim().toLowerCase();
      if (!email || email.endsWith('.gserviceaccount.com')) continue;

      const isEditor =
        p.role === 'owner' ||
        p.role === 'organizer' ||
        p.role === 'fileOrganizer' ||
        p.role === 'writer';

      if (isEditor) {
        members.set(email, 'editor');
      } else if (!members.has(email)) {
        members.set(email, 'viewer');
      }
    }

    pageToken = permData.nextPageToken || '';
  } while (pageToken);

  permissionCache = {
    folderName: folderData?.name || 'family-hub',
    trashed: Boolean(folderData?.trashed),
    members,
    fetchedAt: Date.now(),
  };

  return permissionCache;
}

const app = express();

function isSecureRequest(req) {
  return (
    Boolean(process.env.K_SERVICE) ||
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https'
  );
}

function clearLegacyDriveCookie(req, res) {
  const secureAttr = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${LEGACY_DRIVE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureAttr}`
  );
}

async function verifyFirebaseBearer(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) return null;
  return adminAuth.verifyIdToken(idToken);
}

async function authorizeFamilyMember(req, { forceRefresh = false, requireEditor = false } = {}) {
  const decoded = await verifyFirebaseBearer(req);
  if (!decoded) {
    return { errorStatus: 401, reason: 'unauthenticated', error: 'Missing or invalid Firebase ID token.' };
  }

  const email = (decoded.email || '').trim().toLowerCase();
  if (!email || decoded.email_verified === false) {
    return {
      errorStatus: 403,
      reason: 'unverified_email',
      error: 'A verified Google account email is required.',
    };
  }

  const perms = await fetchRootFolderPermissions(forceRefresh);
  if (perms.trashed) {
    return {
      errorStatus: 403,
      reason: 'folder_trashed',
      error: 'The shared family-hub folder is currently in Trash.',
    };
  }

  const driveRole = perms.members.get(email);
  if (!driveRole) {
    return {
      errorStatus: 403,
      reason: 'no_folder_access',
      error: 'Your Google account does not have access to the shared family-hub Drive folder.',
      decoded,
    };
  }

  if (requireEditor && driveRole !== 'editor') {
    return {
      errorStatus: 403,
      reason: 'read_only_member',
      error: 'Editor access on the shared family-hub folder is required for this action.',
      decoded,
    };
  }

  return {
    decoded,
    email,
    driveRole,
    folderName: perms.folderName,
  };
}

function isSafeDriveId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{5,128}$/.test(id);
}

// Raw upload route before express.json() so binary images pass untouched
app.post(
  '/api/drive/upload',
  express.raw({ type: '*/*', limit: '25mb' }),
  async (req, res) => {
    try {
      const authResult = await authorizeFamilyMember(req, { requireEditor: true });
      if (authResult.errorStatus) {
        return res.status(authResult.errorStatus).json({ error: authResult.error });
      }

      const parentId = String(req.headers['x-parent-id'] || '').trim();
      const rawName = String(req.headers['x-file-name'] || 'upload.bin');
      const fileName = decodeURIComponent(rawName).slice(0, 200);
      const mimeType = String(req.headers['x-file-type'] || 'application/octet-stream');

      if (!isSafeDriveId(parentId)) {
        return res.status(400).json({ error: 'Invalid parent folder ID.' });
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'Empty upload payload.' });
      }

      // Prefer user's optional non-sensitive drive.file token (uses user's Drive quota);
      // otherwise attempt service account token.
      const userUploadToken = String(req.headers['x-drive-upload-token'] || '').trim();
      const uploadToken = userUploadToken || (await getServiceAccountDriveToken());

      const boundary = `fh_boundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const metadataPart = Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({
          name: fileName,
          parents: [parentId],
        })}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        'utf-8'
      );
      const closingPart = Buffer.from(`\r\n--${boundary}--`, 'utf-8');
      const multipartBody = Buffer.concat([metadataPart, req.body, closingPart]);

      const driveRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size,webViewLink,thumbnailLink&supportsAllDrives=true',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${uploadToken}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        }
      );

      if (!driveRes.ok) {
        const text = await driveRes.text();
        if (
          !userUploadToken &&
          driveRes.status === 403 &&
          text.toLowerCase().includes('storagequotaexceeded')
        ) {
          return res.status(409).json({
            code: 'needs_drive_file_scope',
            error:
              'Direct uploads need a one-time Google Drive upload permission (or upload directly into the shared Drive folder).',
          });
        }
        if (userUploadToken && driveRes.status === 401) {
          return res.status(409).json({
            code: 'needs_drive_file_scope',
            error: 'Upload permission expired. Please grant upload permission again.',
          });
        }
        return res.status(driveRes.status).json({ error: `Drive upload failed: ${text.slice(0, 200)}` });
      }
      const data = await driveRes.json();
      return res.json(data);
    } catch (err) {
      console.error('drive upload error:', err);
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Upload failed.' });
    }
  }
);

app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', folderId: ROOT_DRIVE_FOLDER_ID, authMode: 'service-account' });
});

app.post('/api/auth/sign-out', (req, res) => {
  clearLegacyDriveCookie(req, res);
  res.json({ ok: true });
});

app.post('/api/auth/verify-drive-access', async (req, res) => {
  try {
    clearLegacyDriveCookie(req, res);
    const authResult = await authorizeFamilyMember(req, { forceRefresh: true });

    if (authResult.errorStatus) {
      if (authResult.decoded?.uid && authResult.reason === 'no_folder_access') {
        await adminDb.collection('members').doc(authResult.decoded.uid).delete().catch(() => {});
      }
      return res.status(authResult.errorStatus).json({
        authorized: false,
        reason: authResult.reason,
        error: authResult.error,
      });
    }

    const { decoded, email, driveRole, folderName } = authResult;
    const memberRef = adminDb.collection('members').doc(decoded.uid);
    const memberDoc = {
      uid: decoded.uid,
      email,
      displayName: decoded.name || email || 'Family Member',
      photoURL: decoded.picture || '',
      hasDriveAccess: true,
      driveRole,
      folderId: ROOT_DRIVE_FOLDER_ID,
      folderName,
      verifiedAt: new Date().toISOString(),
    };

    await memberRef.set(memberDoc, { merge: true });

    return res.json({
      authorized: true,
      member: memberDoc,
    });
  } catch (err) {
    console.error('verify-drive-access error:', err);
    return res.status(502).json({
      authorized: false,
      error: err instanceof Error ? err.message : 'Authentication verification failed.',
    });
  }
});

app.get('/api/drive/status', async (req, res) => {
  try {
    const authResult = await authorizeFamilyMember(req);
    if (authResult.errorStatus) {
      return res.status(authResult.errorStatus).json({ connected: false, error: authResult.error });
    }
    return res.json({
      connected: true,
      role: authResult.driveRole,
      folderName: authResult.folderName,
    });
  } catch (err) {
    console.error('drive status error:', err);
    return res.status(502).json({ connected: false });
  }
});

app.get('/api/drive/list', async (req, res) => {
  try {
    const authResult = await authorizeFamilyMember(req);
    if (authResult.errorStatus) {
      return res.status(authResult.errorStatus).json({ error: authResult.error });
    }

    const folderId = String(req.query.folderId || '').trim();
    if (!isSafeDriveId(folderId)) {
      return res.status(400).json({ error: 'Invalid folderId.' });
    }

    const conditions = [`'${folderId}' in parents`, 'trashed = false'];
    if (req.query.onlyFolders === 'true') {
      conditions.push(`mimeType = '${FOLDER_MIME}'`);
    } else if (req.query.onlyImages === 'true') {
      conditions.push(`mimeType contains 'image/'`);
    }
    if (typeof req.query.name === 'string' && req.query.name.trim()) {
      const safeName = req.query.name.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      conditions.push(`name = '${safeName}'`);
    }

    const q = encodeURIComponent(conditions.join(' and '));
    const fields = encodeURIComponent(
      'files(id,name,mimeType,modifiedTime,size,webViewLink,thumbnailLink,iconLink)'
    );
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&orderBy=folder,name&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true`;

    const saToken = await getServiceAccountDriveToken();
    const driveRes = await fetch(url, {
      headers: { Authorization: `Bearer ${saToken}` },
    });
    if (!driveRes.ok) {
      const text = await driveRes.text();
      return res.status(driveRes.status).json({ error: text.slice(0, 200) });
    }
    const data = await driveRes.json();
    return res.json(data);
  } catch (err) {
    console.error('drive list error:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Drive list failed.' });
  }
});

app.get('/api/drive/media/:fileId', async (req, res) => {
  try {
    const authResult = await authorizeFamilyMember(req);
    if (authResult.errorStatus) {
      return res.status(authResult.errorStatus).json({ error: authResult.error });
    }

    const fileId = String(req.params.fileId || '').trim();
    if (!isSafeDriveId(fileId)) {
      return res.status(400).json({ error: 'Invalid fileId.' });
    }

    const saToken = await getServiceAccountDriveToken();
    const driveRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${saToken}` },
      }
    );
    if (!driveRes.ok) {
      const text = await driveRes.text();
      return res.status(driveRes.status).send(text.slice(0, 200));
    }

    const contentType = driveRes.headers.get('content-type') || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=600');
    const arrayBuf = await driveRes.arrayBuffer();
    return res.send(Buffer.from(arrayBuf));
  } catch (err) {
    console.error('drive media error:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Media fetch failed.' });
  }
});

app.post('/api/drive/folder', async (req, res) => {
  try {
    const authResult = await authorizeFamilyMember(req, { requireEditor: true });
    if (authResult.errorStatus) {
      return res.status(authResult.errorStatus).json({ error: authResult.error });
    }

    const parentId = String(req.body?.parentId || '').trim();
    const name = String(req.body?.name || '').trim().slice(0, 140);
    if (!isSafeDriveId(parentId) || !name) {
      return res.status(400).json({ error: 'Invalid parentId or folder name.' });
    }

    const saToken = await getServiceAccountDriveToken();
    const driveRes = await fetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink&supportsAllDrives=true',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${saToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name,
          mimeType: FOLDER_MIME,
          parents: [parentId],
        }),
      }
    );
    if (!driveRes.ok) {
      const text = await driveRes.text();
      return res.status(driveRes.status).json({ error: text.slice(0, 200) });
    }
    const data = await driveRes.json();
    return res.json(data);
  } catch (err) {
    console.error('drive folder create error:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Create folder failed.' });
  }
});

const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`Family Hub running at http://localhost:${port}`);
});
