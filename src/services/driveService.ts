import { DRIVE_CONFIG } from '../config';
import { auth } from '../firebase';
import type { DriveFile } from '../types';
import {
  clearAccessToken,
  getCachedUploadToken,
  requestOnDemandUploadToken,
} from './googleAuth';

const imageObjectUrlCache = new Map<string, string>();
let serverSessionActive = false;

export function setServerDriveSessionActive(active: boolean): void {
  serverSessionActive = active;
}

export function isDriveSessionAvailable(): boolean {
  return serverSessionActive;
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
  clearAccessToken();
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
    throw new Error('Session expired. Please sign in again.');
  }
  return res;
}

export async function listFolderChildren(
  folderId: string,
  options?: { onlyFolders?: boolean; onlyImages?: boolean }
): Promise<DriveFile[]> {
  const params = new URLSearchParams({ folderId });
  if (options?.onlyFolders) params.set('onlyFolders', 'true');
  if (options?.onlyImages) params.set('onlyImages', 'true');
  const res = await fetchBackendDrive(`/api/drive/list?${params.toString()}`);
  if (!res.ok) throw new Error(`Google Drive API Error (${res.status})`);
  const data = (await res.json()) as { files?: DriveFile[] };
  return data.files || [];
}

export async function findSubfolderByName(parentId: string, name: string): Promise<DriveFile | null> {
  const params = new URLSearchParams({ folderId: parentId, onlyFolders: 'true', name });
  const res = await fetchBackendDrive(`/api/drive/list?${params.toString()}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { files?: DriveFile[] };
  return data.files?.[0] || null;
}

export async function downloadDriveJson<T = unknown>(fileId: string): Promise<T> {
  const res = await fetchBackendDrive(`/api/drive/media/${encodeURIComponent(fileId)}`);
  if (!res.ok) throw new Error(`Unable to read Drive file (${res.status})`);
  return (await res.json()) as T;
}

export async function fetchDriveImageUrl(fileId: string): Promise<string> {
  const existing = imageObjectUrlCache.get(fileId);
  if (existing) return existing;

  const res = await fetchBackendDrive(`/api/drive/media/${encodeURIComponent(fileId)}`);
  if (!res.ok) {
    throw new Error(`Failed to fetch Drive image (${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  imageObjectUrlCache.set(fileId, objectUrl);
  return objectUrl;
}

export async function createDriveFolder(parentId: string, name: string): Promise<DriveFile> {
  const res = await fetchBackendDrive('/api/drive/folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentId, name: name.trim() }),
  });
  if (!res.ok) throw new Error(`Create folder failed (${res.status})`);
  return (await res.json()) as DriveFile;
}

async function postDriveUpload(
  parentId: string,
  file: File,
  uploadToken: string | null
): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': file.type || 'application/octet-stream',
    'X-Parent-Id': parentId,
    'X-File-Name': encodeURIComponent(file.name),
    'X-File-Type': file.type || 'application/octet-stream',
  };
  if (uploadToken) {
    headers['X-Drive-Upload-Token'] = uploadToken;
  }
  return fetchBackendDrive('/api/drive/upload', {
    method: 'POST',
    headers,
    body: file,
  });
}

export async function uploadFileToDrive(parentId: string, file: File): Promise<DriveFile> {
  let uploadToken = getCachedUploadToken();
  let res = await postDriveUpload(parentId, file, uploadToken);

  if (res.status === 409) {
    const errData = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
    if (errData.code === 'needs_drive_file_scope') {
      clearAccessToken();
      uploadToken = await requestOnDemandUploadToken();
      res = await postDriveUpload(parentId, file, uploadToken);
    } else {
      throw new Error(errData.error || 'Upload conflict.');
    }
  }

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
