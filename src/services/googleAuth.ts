import { GoogleAuthProvider, reauthenticateWithPopup, signInWithPopup } from 'firebase/auth';
import { auth } from '../firebase';

// Non-sensitive scope used ONLY on-demand if an editor uploads binary photos directly from the UI.
// Never requested during normal Google Sign-In (so users never see Google's unverified app warning).
export const UPLOAD_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

const DEFAULT_EXPIRY_S = 3300;
const EXPIRY_BUFFER_S = 180;

// In-memory only: NEVER persisted to localStorage, sessionStorage, or IndexedDB.
let cachedUploadToken: string | null = null;
let uploadTokenExpiryMs: number | null = null;

export function getCachedUploadToken(): string | null {
  if (
    cachedUploadToken &&
    uploadTokenExpiryMs &&
    Date.now() < uploadTokenExpiryMs - EXPIRY_BUFFER_S * 1000
  ) {
    return cachedUploadToken;
  }
  return null;
}

export function setCachedUploadToken(token: string, expiresInSeconds = DEFAULT_EXPIRY_S): void {
  cachedUploadToken = token;
  uploadTokenExpiryMs = Date.now() + expiresInSeconds * 1000;
}

export function clearAccessToken(): void {
  cachedUploadToken = null;
  uploadTokenExpiryMs = null;
}

export async function requestOnDemandUploadToken(): Promise<string> {
  const existing = getCachedUploadToken();
  if (existing) return existing;

  const provider = new GoogleAuthProvider();
  provider.addScope(UPLOAD_DRIVE_SCOPE);
  provider.setCustomParameters({
    prompt: 'select_account',
    include_granted_scopes: 'true',
  });

  const user = auth.currentUser;
  const result = user
    ? await reauthenticateWithPopup(user, provider)
    : await signInWithPopup(auth, provider);
  const cred = GoogleAuthProvider.credentialFromResult(result);
  const token = cred?.accessToken;
  if (!token) {
    throw new Error('Google Drive upload permission was not granted.');
  }
  setCachedUploadToken(token);
  return token;
}
