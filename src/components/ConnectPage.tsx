import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Bot, Check, Copy, ShieldAlert, Trash2 } from 'lucide-react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { auth } from '../firebase';

interface ConnectRequest {
  clientName: string;
  redirectHost: string;
  isLocalApp: boolean;
}

interface Connection {
  id: string;
  clientName: string;
  createdAt: string;
}

const PRIMARY_BUTTON =
  'flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1f6f54] px-5 text-sm font-semibold text-white shadow-xs transition hover:bg-[#175741] disabled:opacity-50';
const SECONDARY_BUTTON =
  'flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl border border-stone-300 bg-white px-5 text-sm font-semibold text-stone-800 transition hover:bg-stone-50 disabled:opacity-50';

async function api<T>(path: string, user: User | null, method = 'GET'): Promise<T> {
  const headers: Record<string, string> = {};
  if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  const res = await fetch(`/api/mcp/${path}`, { method, headers });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : 'Something went wrong. Please try again.';

/**
 * /connect?request=<id>: consent screen an AI assistant sends people to.
 * /connect: how to connect an assistant, and the list of connected ones.
 */
export const ConnectPage: React.FC = () => {
  const requestId = new URLSearchParams(window.location.search).get('request');
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      onAuthStateChanged(auth, (u) => {
        setUser(u);
        setReady(true);
      }),
    []
  );

  const signIn = async () => {
    setError(null);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const switchAccount = async () => {
    setError(null);
    await signOut(auth);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f8f7f4] p-4">
      <main className="w-full max-w-lg rounded-3xl border border-stone-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-[#1f6f54]">
          <Bot className="h-7 w-7" aria-hidden="true" />
        </div>

        {!ready ? (
          <p className="text-sm text-stone-600">Loading…</p>
        ) : requestId ? (
          <Consent requestId={requestId} user={user} onSignIn={signIn} onError={setError} />
        ) : user ? (
          <Connections user={user} onError={setError} />
        ) : (
          <>
            <h1 className="text-xl font-bold text-stone-900">Connect an AI assistant</h1>
            <p className="mt-2 mb-5 text-sm text-stone-600">
              Sign in to see how to connect one and which ones have access.
            </p>
            <button type="button" onClick={signIn} className={`${PRIMARY_BUTTON} w-full`}>
              Sign in with Google
            </button>
          </>
        )}

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-900">
            {error}
          </p>
        )}

        {user && (
          <p className="mt-5 text-xs text-stone-500">
            Signed in as {user.email}.{' '}
            <button type="button" onClick={switchAccount} className="font-semibold underline">
              Use another account
            </button>
          </p>
        )}
      </main>
    </div>
  );
};

const Consent: React.FC<{
  requestId: string;
  user: User | null;
  onSignIn: () => void;
  onError: (msg: string | null) => void;
}> = ({ requestId, user, onSignIn, onError }) => {
  const [request, setRequest] = useState<ConnectRequest | null>(null);
  const [status, setStatus] = useState<'idle' | 'busy' | 'done'>('idle');

  useEffect(() => {
    api<ConnectRequest>(`requests/${encodeURIComponent(requestId)}`, null)
      .then(setRequest)
      .catch((err) => onError(messageOf(err)));
  }, [requestId, onError]);

  const decide = async (decision: 'approve' | 'deny') => {
    setStatus('busy');
    onError(null);
    try {
      const { redirectTo } = await api<{ redirectTo: string }>(
        `requests/${encodeURIComponent(requestId)}/${decision}`,
        decision === 'approve' ? user : null,
        'POST'
      );
      setStatus('done');
      window.location.assign(redirectTo);
    } catch (err) {
      onError(messageOf(err));
      setStatus('idle');
    }
  };

  if (!request) {
    return <h1 className="text-xl font-bold text-stone-900">Connect an AI assistant</h1>;
  }
  if (status === 'done') {
    return (
      <>
        <h1 className="text-xl font-bold text-stone-900">Returning to {request.clientName}…</h1>
        <p className="mt-2 text-sm text-stone-600">You can close this page if it stays open.</p>
      </>
    );
  }

  return (
    <>
      <h1 className="text-xl font-bold break-words text-stone-900">
        Connect {request.clientName} to Family Hub?
      </h1>
      <p className="mt-2 text-sm text-stone-600">It will act as you and can:</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-stone-700">
        <li>see, add, change and delete recipes, grocery bases, shopping lists and settlements</li>
        <li>see trip albums and photos, and create trip folders</li>
      </ul>
      <div className="mt-4 flex gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>
          {request.isLocalApp ? 'Access goes to an app on this device' : 'Access goes to'} (
          <strong className="break-all">{request.redirectHost}</strong>). Continue only if you
          started this yourself just now.
        </p>
      </div>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row-reverse">
        {user ? (
          <button
            type="button"
            onClick={() => decide('approve')}
            disabled={status === 'busy'}
            className={PRIMARY_BUTTON}
          >
            Allow access
          </button>
        ) : (
          <button type="button" onClick={onSignIn} className={PRIMARY_BUTTON}>
            Sign in with Google
          </button>
        )}
        <button
          type="button"
          onClick={() => decide('deny')}
          disabled={status === 'busy'}
          className={SECONDARY_BUTTON}
        >
          Cancel
        </button>
      </div>
    </>
  );
};

const Connections: React.FC<{ user: User; onError: (msg: string | null) => void }> = ({
  user,
  onError,
}) => {
  const [serverUrl, setServerUrl] = useState('');
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<{ serverUrl: string; connections: Connection[] }>('connections', user);
      setServerUrl(data.serverUrl);
      setConnections(data.connections);
    } catch (err) {
      onError(messageOf(err));
    }
  }, [user, onError]);

  useEffect(() => {
    load();
  }, [load]);

  const copy = async () => {
    await navigator.clipboard.writeText(serverUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const disconnect = async (connection: Connection) => {
    onError(null);
    try {
      await api(`connections/${encodeURIComponent(connection.id)}`, user, 'DELETE');
      await load();
    } catch (err) {
      onError(messageOf(err));
    }
  };

  return (
    <>
      <h1 className="text-xl font-bold text-stone-900">Connect an AI assistant</h1>
      <p className="mt-2 text-sm text-stone-600">
        Add this address as a custom connector (in Claude: Settings → Connectors → Add custom
        connector), then sign in with the Google account you use here.
      </p>
      {serverUrl && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 p-2 pl-3">
          <code className="flex-1 text-sm break-all text-stone-900">{serverUrl}</code>
          <button
            type="button"
            onClick={copy}
            aria-label="Copy address"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-200"
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          </button>
        </div>
      )}

      {connections && (
        <section className="mt-6">
          <h2 className="text-sm font-bold text-stone-900">Connected assistants</h2>
          {connections.length === 0 ? (
            <p className="mt-1 text-sm text-stone-500">None yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-stone-100">
              {connections.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-stone-800">{c.clientName}</p>
                    <p className="text-xs text-stone-500">
                      Connected {new Date(c.createdAt).toLocaleDateString('en-GB')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => disconnect(c)}
                    aria-label={`Disconnect ${c.clientName}`}
                    className="flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl border border-stone-200 px-3 text-xs font-semibold text-stone-700 hover:bg-red-50 hover:text-red-800"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Disconnect
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <a
        href="/"
        className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold text-[#1f6f54]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to Family Hub
      </a>
    </>
  );
};
