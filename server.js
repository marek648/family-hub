import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf-8'));

const ROOT_DRIVE_FOLDER_ID =
  process.env.FAMILY_HUB_DRIVE_FOLDER_ID || '1igs39UmlkhzMqOwuEFj3U53HPiaD9TpK';
const DRIVE_COOKIE_NAME = 'fh_drive_tok';
const DRIVE_SESSION_TTL_SEC = 3300; // 55 minutes (within Google OAuth 1h token lifetime)
const FOLDER_MIME = 'application/vnd.google-apps.folder';

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();

function isSecureRequest(req) {
  return (
    Boolean(process.env.K_SERVICE) ||
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https'
  );
}

function setDriveSessionCookie(req, res, uid, driveAccessToken) {
  const payload = Buffer.from(
    JSON.stringify({
      uid,
      tok: driveAccessToken,
      exp: Date.now() + DRIVE_SESSION_TTL_SEC * 1000,
    }),
    'utf-8'
  ).toString('base64url');
  const secureAttr = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${DRIVE_COOKIE_NAME}=${payload}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DRIVE_SESSION_TTL_SEC}${secureAttr}`
  );
}

function clearDriveSessionCookie(req, res) {
  const secureAttr = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${DRIVE_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureAttr}`
  );
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = val;
  }
  return out;
}

async function verifyFirebaseBearer(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) return null;
  return adminAuth.verifyIdToken(idToken);
}

async function getDriveSession(req) {
  const decoded = await verifyFirebaseBearer(req);
  if (!decoded) return { errorStatus: 401, error: 'Missing or invalid Firebase ID token.' };

  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[DRIVE_COOKIE_NAME];
  if (!raw) return { decoded, session: null };

  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf-8'));
    if (
      parsed &&
      parsed.uid === decoded.uid &&
      typeof parsed.tok === 'string' &&
      parsed.tok.length > 10 &&
      typeof parsed.exp === 'number' &&
      parsed.exp > Date.now()
    ) {
      return { decoded, session: parsed };
    }
  } catch {
    // Ignore malformed cookie
  }
  return { decoded, session: null };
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
      const { session, errorStatus, error } = await getDriveSession(req);
      if (errorStatus) return res.status(errorStatus).json({ error });
      if (!session) {
        return res.status(401).json({ error: 'Google Drive session expired. Please reconnect Drive.' });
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
            Authorization: `Bearer ${session.tok}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        }
      );

      if (driveRes.status === 401) {
        clearDriveSessionCookie(req, res);
        return res.status(401).json({ error: 'Google Drive session expired. Please reconnect Drive.' });
      }
      if (!driveRes.ok) {
        const text = await driveRes.text();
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
  res.json({ status: 'ok', folderId: ROOT_DRIVE_FOLDER_ID });
});

app.post('/api/auth/sign-out', (req, res) => {
  clearDriveSessionCookie(req, res);
  res.json({ ok: true });
});

app.post('/api/auth/verify-drive-access', async (req, res) => {
  try {
    const decoded = await verifyFirebaseBearer(req);
    if (!decoded) {
      return res.status(401).json({ authorized: false, error: 'Missing Firebase ID token.' });
    }

    const driveAccessToken =
      typeof req.body?.driveAccessToken === 'string' ? req.body.driveAccessToken.trim() : '';
    if (!driveAccessToken) {
      return res.status(400).json({ authorized: false, error: 'Missing Google Drive access token.' });
    }

    // 0. Check which scopes were actually granted on Google's granular consent screen
    const tokenInfoRes = await fetch('https://oauth2.googleapis.com/tokeninfo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ access_token: driveAccessToken }),
    });
    if (tokenInfoRes.ok) {
      const tokenInfo = await tokenInfoRes.json();
      const grantedScopes = String(tokenInfo?.scope || '').split(/\s+/);
      const hasDriveRead =
        grantedScopes.includes('https://www.googleapis.com/auth/drive.readonly') ||
        grantedScopes.includes('https://www.googleapis.com/auth/drive');
      if (!hasDriveRead) {
        console.warn('verify-drive-access: missing drive.readonly scope for uid', decoded.uid);
        return res.status(403).json({
          authorized: false,
          reason: 'missing_drive_scope',
          error:
            'Google Drive permission was not checked on the Google sign-in screen. Tap "Grant Google Drive Access" and check the Google Drive permission box (or "Select all") before clicking Continue.',
        });
      }
    }

    // 1. Confirm the Drive token belongs to the same signed-in Google account
    const aboutRes = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)',
      {
        headers: { Authorization: `Bearer ${driveAccessToken}` },
      }
    );

    if (aboutRes.status === 401) {
      clearDriveSessionCookie(req, res);
      return res.status(401).json({
        authorized: false,
        reason: 'drive_token_expired',
        error: 'Google Drive session expired. Please sign in again.',
      });
    }

    if (aboutRes.status === 403) {
      return res.status(403).json({
        authorized: false,
        reason: 'missing_drive_scope',
        error:
          'Google Drive permission was not granted. Tap "Grant Google Drive Access" and check the Google Drive permission box before clicking Continue.',
      });
    }

    if (!aboutRes.ok) {
      const detail = await aboutRes.text();
      return res.status(502).json({
        authorized: false,
        error: `Unable to verify Google Drive account (${aboutRes.status}). ${detail.slice(0, 200)}`,
      });
    }

    const aboutData = await aboutRes.json();
    const driveEmail = (aboutData?.user?.emailAddress || '').toLowerCase();
    const firebaseEmail = (decoded.email || '').toLowerCase();

    if (firebaseEmail && driveEmail && driveEmail !== firebaseEmail) {
      clearDriveSessionCookie(req, res);
      return res.status(403).json({
        authorized: false,
        reason: 'account_mismatch',
        error: 'Signed-in Google Drive account does not match your app account.',
      });
    }

    // 2. Verify live access to the private family-hub shared Drive folder
    const folderUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      ROOT_DRIVE_FOLDER_ID
    )}?fields=id,name,mimeType,trashed,capabilities(canEdit,canAddChildren)&supportsAllDrives=true`;

    const folderRes = await fetch(folderUrl, {
      headers: { Authorization: `Bearer ${driveAccessToken}` },
    });

    const memberRef = adminDb.collection('members').doc(decoded.uid);

    if (folderRes.status === 403 || folderRes.status === 404) {
      console.warn('verify-drive-access: folder access denied/not found', folderRes.status, decoded.uid);
      clearDriveSessionCookie(req, res);
      await memberRef.delete().catch(() => {});
      return res.status(403).json({
        authorized: false,
        reason: 'no_folder_access',
        error: 'Your Google account does not have access to the shared family-hub Drive folder.',
      });
    }

    if (!folderRes.ok) {
      const detail = await folderRes.text();
      return res.status(502).json({
        authorized: false,
        error: `Google Drive check failed (${folderRes.status}). ${detail.slice(0, 200)}`,
      });
    }

    const folderData = await folderRes.json();
    if (folderData?.trashed) {
      clearDriveSessionCookie(req, res);
      await memberRef.delete().catch(() => {});
      return res.status(403).json({
        authorized: false,
        reason: 'folder_trashed',
        error: 'The shared family-hub folder is currently in Trash.',
      });
    }

    const driveRole =
      folderData?.capabilities?.canEdit || folderData?.capabilities?.canAddChildren
        ? 'editor'
        : 'viewer';

    const memberDoc = {
      uid: decoded.uid,
      email: decoded.email || driveEmail || '',
      displayName: decoded.name || aboutData?.user?.displayName || decoded.email || 'Family Member',
      photoURL: decoded.picture || '',
      hasDriveAccess: true,
      driveRole,
      folderId: ROOT_DRIVE_FOLDER_ID,
      folderName: folderData?.name || 'family-hub',
      verifiedAt: new Date().toISOString(),
    };

    await memberRef.set(memberDoc, { merge: true });
    setDriveSessionCookie(req, res, decoded.uid, driveAccessToken);

    return res.json({
      authorized: true,
      member: memberDoc,
    });
  } catch (err) {
    console.error('verify-drive-access error:', err);
    return res.status(401).json({
      authorized: false,
      error: err instanceof Error ? err.message : 'Authentication verification failed.',
    });
  }
});

app.get('/api/drive/status', async (req, res) => {
  try {
    const { session, errorStatus, error } = await getDriveSession(req);
    if (errorStatus) return res.status(errorStatus).json({ connected: false, error });
    if (!session) return res.json({ connected: false });

    // Light liveness check on root folder so revoked/expired tokens are detected immediately
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        ROOT_DRIVE_FOLDER_ID
      )}?fields=id,trashed&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${session.tok}` },
      }
    );
    if (checkRes.status === 401 || checkRes.status === 403 || checkRes.status === 404) {
      clearDriveSessionCookie(req, res);
      return res.json({ connected: false });
    }
    return res.json({ connected: checkRes.ok, expiresAt: session.exp });
  } catch (err) {
    console.error('drive status error:', err);
    return res.status(401).json({ connected: false });
  }
});

app.get('/api/drive/list', async (req, res) => {
  try {
    const { session, errorStatus, error } = await getDriveSession(req);
    if (errorStatus) return res.status(errorStatus).json({ error });
    if (!session) {
      return res.status(401).json({ error: 'Google Drive session expired. Please reconnect Drive.' });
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

    const driveRes = await fetch(url, {
      headers: { Authorization: `Bearer ${session.tok}` },
    });
    if (driveRes.status === 401) {
      clearDriveSessionCookie(req, res);
      return res.status(401).json({ error: 'Google Drive session expired. Please reconnect Drive.' });
    }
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
    const { session, errorStatus, error } = await getDriveSession(req);
    if (errorStatus) return res.status(errorStatus).json({ error });
    if (!session) {
      return res.status(401).json({ error: 'Google Drive session expired. Please reconnect Drive.' });
    }

    const fileId = String(req.params.fileId || '').trim();
    if (!isSafeDriveId(fileId)) {
      return res.status(400).json({ error: 'Invalid fileId.' });
    }

    const driveRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${session.tok}` },
      }
    );
    if (driveRes.status === 401) {
      clearDriveSessionCookie(req, res);
      return res.status(401).json({ error: 'Google Drive session expired. Please reconnect Drive.' });
    }
    if (!driveRes.ok) {
      const text = await driveRes.text();
      return res.status(driveRes.status).send(text.slice(0, 200));
    }

    const contentType = driveRes.headers.get('content-type') || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    const arrayBuf = await driveRes.arrayBuffer();
    return res.send(Buffer.from(arrayBuf));
  } catch (err) {
    console.error('drive media error:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Media fetch failed.' });
  }
});

app.post('/api/drive/folder', async (req, res) => {
  try {
    const { session, errorStatus, error } = await getDriveSession(req);
    if (errorStatus) return res.status(errorStatus).json({ error });
    if (!session) {
      return res.status(401).json({ error: 'Google Drive session expired. Please reconnect Drive.' });
    }

    const parentId = String(req.body?.parentId || '').trim();
    const name = String(req.body?.name || '').trim().slice(0, 140);
    if (!isSafeDriveId(parentId) || !name) {
      return res.status(400).json({ error: 'Invalid parentId or folder name.' });
    }

    const driveRes = await fetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink&supportsAllDrives=true',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name,
          mimeType: FOLDER_MIME,
          parents: [parentId],
        }),
      }
    );
    if (driveRes.status === 401) {
      clearDriveSessionCookie(req, res);
      return res.status(401).json({ error: 'Google Drive session expired. Please reconnect Drive.' });
    }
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
