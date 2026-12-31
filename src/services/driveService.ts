import { DRIVE_CONFIG } from '../config';
import type { DriveFile } from '../types';
import { fetchWorkspaceApi, getAccessToken, clearAccessToken } from './googleAuth';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const imageObjectUrlCache = new Map<string, string>();

export function clearDriveImageCache(): void {
  for (const url of imageObjectUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  imageObjectUrlCache.clear();
}

export async function listFolderChildren(
  folderId: string,
  options?: { onlyFolders?: boolean; onlyImages?: boolean }
): Promise<DriveFile[]> {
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

export async function findSubfolderByName(parentId: string, name: string): Promise<DriveFile | null> {
  const safeName = name.replace(/'/g, "\\'");
  const q = encodeURIComponent(
    `'${parentId}' in parents and name = '${safeName}' and mimeType = '${FOLDER_MIME}' and trashed = false`
  );
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,webViewLink)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const data = await fetchWorkspaceApi<{ files?: DriveFile[] }>(url, {}, { interactive: false });
  return data.files?.[0] || null;
}

export async function downloadDriveJson<T = unknown>(fileId: string): Promise<T> {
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
  if (!res.ok) {
    throw new Error(`Unable to read Drive file (${res.status})`);
  }
  return (await res.json()) as T;
}

export async function fetchDriveImageUrl(fileId: string): Promise<string> {
  const existing = imageObjectUrlCache.get(fileId);
  if (existing) return existing;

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
  if (!res.ok) {
    throw new Error(`Failed to fetch Drive image (${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  imageObjectUrlCache.set(fileId, objectUrl);
  return objectUrl;
}

export async function createDriveFolder(parentId: string, name: string): Promise<DriveFile> {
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

export async function uploadFileToDrive(
  parentId: string,
  file: File
): Promise<DriveFile> {
  const token = await getAccessToken({ interactive: false });
  const metadata = {
    name: file.name,
    parents: [parentId],
  };

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' })
  );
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
