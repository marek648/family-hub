import React from 'react';
import { Lock, ShieldAlert, ExternalLink, LogOut, RefreshCw, CheckSquare } from 'lucide-react';
import { DRIVE_CONFIG } from '../config';

interface LoginGateProps {
  loading: boolean;
  verifying: boolean;
  signedInEmail?: string | null;
  accessDeniedReason?: string | null;
  missingDriveScope?: boolean;
  errorMessage?: string | null;
  showBrowserFallback: boolean;
  standaloneUrl: string;
  onSignIn: (forceConsent?: boolean) => void;
  onSignOut: () => void;
}

export const LoginGate: React.FC<LoginGateProps> = ({
  loading,
  verifying,
  signedInEmail,
  accessDeniedReason,
  missingDriveScope = false,
  errorMessage,
  showBrowserFallback,
  standaloneUrl,
  onSignIn,
  onSignOut,
}) => {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#f8f7f4] px-4 py-12">
      <div className="w-full max-w-md rounded-3xl border border-stone-200/90 bg-white p-8 shadow-xl shadow-stone-900/5">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-50 text-3xl shadow-inner">
            🏡
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900">Family Hub</h1>
          <p className="mt-2 text-sm leading-relaxed text-stone-600">
            Private space for family recipes, shared grocery lists, winter &amp; summer trip albums,
            and trip settlements.
          </p>
        </div>

        <div className="mb-5 rounded-2xl border border-stone-200/80 bg-stone-50/90 p-4">
          <div className="flex items-start gap-3">
            <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[#1f6f54]" />
            <div className="text-xs leading-relaxed text-stone-600">
              <p className="font-semibold text-stone-900">Protected by Google Drive access</p>
              <p className="mt-1">
                Sign in with a Google account that has access to the shared{' '}
                <span className="font-medium text-stone-900">{DRIVE_CONFIG.rootFolderName}</span>{' '}
                folder.
              </p>
              <p className="mt-2 flex items-start gap-1.5 text-[11px] font-medium text-emerald-800">
                <CheckSquare className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  On Google&apos;s permission screen, check the <strong>Google Drive</strong> box
                  (or <strong>Select all</strong>) before clicking Continue.
                </span>
              </p>
            </div>
          </div>
        </div>

        {missingDriveScope && (
          <div
            role="alert"
            className="mb-5 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
          >
            <div className="flex items-start gap-2.5">
              <CheckSquare className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
              <div>
                <p className="font-semibold text-amber-950">Google Drive checkbox wasn&apos;t ticked</p>
                <p className="mt-1 text-xs leading-relaxed">
                  {accessDeniedReason ||
                    'Please tap "Grant Google Drive Access" below and check the Google Drive permission box (or "Select all") on Google\'s screen.'}
                </p>
              </div>
            </div>
          </div>
        )}

        {accessDeniedReason && !missingDriveScope && (
          <div
            role="alert"
            className="mb-5 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
              <div>
                <p className="font-semibold text-red-900">Access restricted</p>
                <p className="mt-1 text-xs leading-relaxed">{accessDeniedReason}</p>
                {signedInEmail && (
                  <p className="mt-2 text-xs text-red-700">
                    Signed in as <span className="font-medium">{signedInEmail}</span>. Ask Marek to
                    share the <span className="font-medium">{DRIVE_CONFIG.rootFolderName}</span>{' '}
                    folder with this email, then tap Try Again.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {errorMessage && !accessDeniedReason && (
          <div
            role="alert"
            className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-900"
          >
            {errorMessage}
          </div>
        )}

        <div className="space-y-3">
          <button
            type="button"
            disabled={loading || verifying}
            onClick={() => onSignIn(missingDriveScope)}
            className="gsi-material-button flex min-h-[48px] w-full items-center justify-center gap-3 rounded-xl border border-stone-300 bg-white px-5 py-3 text-sm font-semibold text-stone-800 shadow-xs transition hover:bg-stone-50 active:scale-[0.99] disabled:opacity-60"
          >
            <svg
              version="1.1"
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 48 48"
              className="h-5 w-5 shrink-0"
              aria-hidden="true"
            >
              <path
                fill="#EA4335"
                d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
              />
              <path
                fill="#4285F4"
                d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
              />
              <path
                fill="#FBBC05"
                d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
              />
              <path
                fill="#34A853"
                d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"
              />
            </svg>
            <span>
              {verifying
                ? 'Verifying Google Drive folder access...'
                : loading
                  ? 'Checking session...'
                  : missingDriveScope
                    ? 'Grant Google Drive Access'
                    : accessDeniedReason
                      ? 'Try Again with Google'
                      : 'Sign in with Google'}
            </span>
          </button>

          {signedInEmail && (
            <button
              type="button"
              onClick={onSignOut}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-stone-200 px-4 py-2.5 text-sm font-medium text-stone-600 transition hover:bg-stone-100"
            >
              <LogOut className="h-4 w-4" />
              Switch Google Account
            </button>
          )}

          {showBrowserFallback && (
            <a
              href={standaloneUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-stone-800"
            >
              <ExternalLink className="h-4 w-4" />
              Open in Browser to Sign In
            </a>
          )}
        </div>

        {verifying && (
          <div className="mt-4 flex items-center justify-center gap-2 text-xs text-stone-500">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            Checking membership on your shared Drive folder...
          </div>
        )}
      </div>
    </div>
  );
};
