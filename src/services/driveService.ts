import { DRIVE_CONFIG } from '../config';
import { auth } from '../firebase';
import type { DriveFile } from '../types';
import {
  fetchWorkspaceApi,
  getAccessToken,
  hasValidAccessToken,
  clearAccessToken,
} from './googleAuth';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const imageObjectUrlCache = new Map<string, string>();
let serverSessionActive = false;

export function setServerDriveSessionActive(active: boolean): void {
  serverSessionActive = active;
}

export function isDriveSessionAvailable(): boolean {
  return hasValidAccessToken() || serverSessionActive;
}

export function clearDriveImageCache(): void {
  for (const url of imageObjectUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  imageObjectUrlCache.clear();
}

async function getFirebaseIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in');
  return user.getIdToken();
}

export async function checkServerDriveSession(): Promise<boolean> {
  if (!auth.currentUser) {
    serverSessionActive = false;
    return false;
  }
  try {
    const idToken = await getFirebaseIdToken();
    const res = await fetch('/api/drive/status', {
      credentials: 'same-origin',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) {
      serverSessionActive = false;
      return false;
    }
    const data = (await res.json()) as { connected?: boolean };
    serverSessionActive = Boolean(data.connected);
    return serverSessionActive;
  } catch {
    serverSessionActive = false;
    return false;
  }
}

export async function clearServerDriveSession(): Promise<void> {
  serverSessionActive = false;
  await fetch('/api/auth/sign-out', {
    method: 'POST',
    credentials: 'same-origin',
  }).catch(() => {});
}

async function fetchBackendDrive(path: string, init: RequestInit = {}): Promise<Response> {
  const idToken = await getFirebaseIdToken();
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${idToken}`);
  const res = await fetch(path, { ...init, credentials: 'same-origin', headers });
  if (res.status === 401) {
    serverSessionActive = false;
    clearAccessToken();
    throw new Error('401 Unauthorized: Google Drive session expired. Please reconnect Drive.');
  }
  return res;
}

export async function listFolderChildren(
  folderId: string,
  options?: { onlyFolders?: boolean; onlyImages?: boolean }
): Promise<DriveFile[]> {
  if (hasValidAccessToken()) {
    const conditions = [`'${folderId}' in parents`, 'trashed = false'];
    if (options?.onlyFolders) {
      conditions.push(`mimeType = '${FOLDER_MIME}'`);
    } else if (options?.onlyImages) {
      conditions.push(`mimeType contains 'image/'`);
    }

    const q = encodeURIComponent(conditions.join(' and '));
    const fields = encodeURIComponent(
      'files(id,name,mimeType,modifiedTime,size,webViewLink,thumbnailLink,iconLink)'
    );
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&orderBy=folder,name&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true`;
    const data = await fetchWorkspaceApi<{ files?: DriveFile[] }>(url, {}, { interactive: false });
    return data.files || [];
  }

  const params = new URLSearchParams({ folderId });
  if (options?.onlyFolders) params.set('onlyFolders', 'true');
  if (options?.onlyImages) params.set('onlyImages', 'true');
  const res = await fetchBackendDrive(`/api/drive/list?${params.toString()}`);
  if (!res.ok) throw new Error(`Google Drive API Error (${res.status})`);
  const data = (await res.json()) as { files?: DriveFile[] };
  return data.files || [];
}

export async function findSubfolderByName(parentId: string, name: string): Promise<DriveFile | null> {
  if (hasValidAccessToken()) {
    const safeName = name.replace(/'/g, "\\'");
    const q = encodeURIComponent(
      `'${parentId}' in parents and name = '${safeName}' and mimeType = '${FOLDER_MIME}' and trashed = false`
    );
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,webViewLink)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`;
    const data = await fetchWorkspaceApi<{ files?: DriveFile[] }>(url, {}, { interactive: false });
    return data.files?.[0] || null;
  }

  const params = new URLSearchParams({ folderId: parentId, onlyFolders: 'true', name });
  const res = await fetchBackendDrive(`/api/drive/list?${params.toString()}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { files?: DriveFile[] };
  return data.files?.[0] || null;
}

export async function downloadDriveJson<T = unknown>(fileId: string): Promise<T> {
  if (hasValidAccessToken()) {
    const token = await getAccessToken({ interactive: false });
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    if (res.status === 401) {
      clearAccessToken();
      throw new Error('401 Unauthorized: Google Drive session expired.');
    }
    if (!res.ok) throw new Error(`Unable to read Drive file (${res.status})`);
    return (await res.json()) as T;
  }

  const res = await fetchBackendDrive(`/api/drive/media/${encodeURIComponent(fileId)}`);
  if (!res.ok) throw new Error(`Unable to read Drive file (${res.status})`);
  return (await res.json()) as T;
}

export async function fetchDriveImageUrl(fileId: string): Promise<string> {
  const existing = imageObjectUrlCache.get(fileId);
  if (existing) return existing;

  let res: Response;
  if (hasValidAccessToken()) {
    const token = await getAccessToken({ interactive: false });
    res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    if (res.status === 401) {
      clearAccessToken();
      throw new Error('401 Unauthorized: Google Drive session expired.');
    }
  } else {
    res = await fetchBackendDrive(`/api/drive/media/${encodeURIComponent(fileId)}`);
  }

  if (!res.ok) {
    throw new Error(`Failed to fetch Drive image (${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  imageObjectUrlCache.set(fileId, objectUrl);
  return objectUrl;
}

export async function createDriveFolder(parentId: string, name: string): Promise<DriveFile> {
  if (hasValidAccessToken()) {
    return fetchWorkspaceApi<DriveFile>(
      'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink&supportsAllDrives=true',
      {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          mimeType: FOLDER_MIME,
          parents: [parentId],
        }),
      },
      { interactive: false }
    );
  }

  const res = await fetchBackendDrive('/api/drive/folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentId, name: name.trim() }),
  });
  if (!res.ok) throw new Error(`Create folder failed (${res.status})`);
  return (await res.json()) as DriveFile;
}

export async function uploadFileToDrive(parentId: string, file: File): Promise<DriveFile> {
  if (hasValidAccessToken()) {
    const token = await getAccessToken({ interactive: false });
    const metadata = {
      name: file.name,
      parents: [parentId],
    };

    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', file);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size,webViewLink,thumbnailLink&supportsAllDrives=true',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      }
    );

    if (res.status === 401) {
      clearAccessToken();
      throw new Error('401 Unauthorized: Google Drive session expired.');
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Upload failed (${res.status}): ${text.slice(0, 180)}`);
    }
    return (await res.json()) as DriveFile;
  }

  const res = await fetchBackendDrive('/api/drive/upload', {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Parent-Id': parentId,
      'X-File-Name': encodeURIComponent(file.name),
      'X-File-Type': file.type || 'application/octet-stream',
    },
    body: file,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Upload failed (${res.status}): ${text.slice(0, 180)}`);
  }
  return (await res.json()) as DriveFile;
}

export async function resolveHubSectionFolders(): Promise<{
  recipes: DriveFile | null;
  winterTrips: DriveFile | null;
  summerTrips: DriveFile | null;
  settlements: DriveFile | null;
}> {
  const children = await listFolderChildren(DRIVE_CONFIG.rootFolderId, { onlyFolders: true });
  const byName = new Map(children.map((f) => [f.name.toLowerCase(), f]));
  return {
    recipes: byName.get(DRIVE_CONFIG.folders.recipes.toLowerCase()) || null,
    winterTrips: byName.get(DRIVE_CONFIG.folders.winterTrips.toLowerCase()) || null,
    summerTrips: byName.get(DRIVE_CONFIG.folders.summerTrips.toLowerCase()) || null,
    settlements: byName.get(DRIVE_CONFIG.folders.settlements.toLowerCase()) || null,
  };
}
