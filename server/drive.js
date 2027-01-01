import { GoogleAuth } from 'google-auth-library';
import { DRIVE_CONFIG } from '../shared/config.js';

export const ROOT_DRIVE_FOLDER_ID =
  process.env.FAMILY_HUB_DRIVE_FOLDER_ID || DRIVE_CONFIG.rootFolderId;
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
const PERMISSION_CACHE_TTL_MS = 60_000; // 1 minute cache for normal browsing; login always bypasses
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';

// Cloud Run service account credentials — accesses the shared family-hub Drive folder
// without ever requesting restricted Drive scopes from end users.
const driveGoogleAuth = new GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/drive'],
});

export async function getServiceAccountDriveToken() {
  const client = await driveGoogleAuth.getClient();
  const tokenResponse = await client.getAccessToken();
  const token = typeof tokenResponse === 'string' ? tokenResponse : tokenResponse?.token;
  if (!token) {
    throw new Error('Unable to acquire Google Drive service account token.');
  }
  return token;
}

let permissionCache = null;

export async function fetchRootFolderPermissions(forceRefresh = false) {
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

export function isSafeDriveId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{5,128}$/.test(id);
}

async function driveFetch(url, init = {}) {
  const token = await getServiceAccountDriveToken();
  const res = await fetch(url, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const detail = await res.text();
    const err = new Error(`Google Drive API error (${res.status}): ${detail.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

/** All children of a folder (follows pagination). */
export async function listDriveChildren(folderId, { onlyFolders = false } = {}) {
  const conditions = [`'${folderId}' in parents`, 'trashed = false'];
  if (onlyFolders) conditions.push(`mimeType = '${FOLDER_MIME}'`);
  const files = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({
      q: conditions.join(' and '),
      fields: 'files(id,name,mimeType,modifiedTime,size,webViewLink),nextPageToken',
      orderBy: 'folder,name',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const data = await (await driveFetch(`${DRIVE_FILES_URL}?${params}`)).json();
    files.push(...(data.files || []));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return files;
}

/** File metadata, or null when it does not exist or is not shared with the service account. */
export async function getDriveFile(fileId) {
  const fields = 'id,name,mimeType,size,parents,trashed,thumbnailLink,webViewLink';
  try {
    const res = await driveFetch(
      `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?fields=${fields}&supportsAllDrives=true`
    );
    return await res.json();
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/** True when the file sits somewhere below the shared family-hub folder. */
export async function isInsideHub(file, maxDepth = 6) {
  let current = file;
  for (let depth = 0; current && depth < maxDepth; depth++) {
    const parentId = current.parents?.[0];
    if (!parentId) return false;
    if (parentId === ROOT_DRIVE_FOLDER_ID) return true;
    current = await getDriveFile(parentId);
  }
  return false;
}

export async function downloadDriveFile(fileId) {
  return driveFetch(
    `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`
  );
}

/** Drive-rendered JPEG/PNG preview; also covers formats such as HEIC. Null when unavailable. */
export async function downloadDriveThumbnail(thumbnailLink, size = 1024) {
  if (!thumbnailLink) return null;
  const url = new URL(thumbnailLink.replace(/=s\d+(-[a-z]+)?$/, `=s${size}`));
  // The service account token must only ever be sent to Google.
  if (url.protocol !== 'https:' || !/\.(googleusercontent|google)\.com$/.test(url.hostname)) return null;
  try {
    return await driveFetch(url);
  } catch {
    return null;
  }
}

export async function createDriveFolder(parentId, name) {
  const res = await driveFetch(
    `${DRIVE_FILES_URL}?fields=id,name,mimeType,webViewLink&supportsAllDrives=true`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    }
  );
  return res.json();
}
