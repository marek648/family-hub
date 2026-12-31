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

const ROOT_DRIVE_FOLDER_ID = process.env.FAMILY_HUB_DRIVE_FOLDER_ID || '1igs39UmlkhzMqOwuEFj3U53HPiaD9TpK';

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);
const adminDb = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', folderId: ROOT_DRIVE_FOLDER_ID });
});

app.post('/api/auth/verify-drive-access', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ authorized: false, error: 'Missing Firebase ID token.' });
    }

    const idToken = authHeader.slice('Bearer '.length).trim();
    const decoded = await adminAuth.verifyIdToken(idToken);

    const driveAccessToken = typeof req.body?.driveAccessToken === 'string' ? req.body.driveAccessToken.trim() : '';
    if (!driveAccessToken) {
      return res.status(400).json({ authorized: false, error: 'Missing Google Drive access token.' });
    }

    // 1. Confirm the Drive token belongs to the same signed-in Google account
    const aboutRes = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)',
      {
        headers: { Authorization: `Bearer ${driveAccessToken}` },
      }
    );

    if (aboutRes.status === 401) {
      return res.status(401).json({
        authorized: false,
        reason: 'drive_token_expired',
        error: 'Google Drive session expired. Please sign in again.',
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
      await memberRef.delete().catch(() => {});
      return res.status(403).json({
        authorized: false,
        reason: 'folder_trashed',
        error: 'The shared family-hub folder is currently in Trash.',
      });
    }

    const driveRole =
      folderData?.capabilities?.canEdit || folderData?.capabilities?.canAddChildren ? 'editor' : 'viewer';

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
