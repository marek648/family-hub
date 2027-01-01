import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';

export interface McpConnection {
  id: string;
  clientName: string;
  createdAt: string;
}

export interface McpStatus {
  serverUrl: string;
  connections: McpConnection[];
}

export async function mcpApi<T>(path: string, user: User | null, method = 'GET'): Promise<T> {
  const headers: Record<string, string> = {};
  if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  const res = await fetch(`/api/mcp/${path}`, { method, headers });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

/** Opens Claude with the "Add custom connector" form already filled in. */
export function claudeInstallUrl(serverUrl: string) {
  const name = encodeURIComponent('Family Hub');
  const url = encodeURIComponent(serverUrl);
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${name}&connectorUrl=${url}`;
}

/**
 * The user's connected assistants; null until known. Reloads when the person comes back to this
 * tab, so the page notices by itself that connecting in the other tab succeeded.
 */
export function useMcpStatus(user: User | null) {
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [error, setError] = useState<unknown>(null);

  const reload = useCallback(async () => {
    if (!user) return;
    try {
      setStatus(await mcpApi<McpStatus>('connections', user));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [user]);

  useEffect(() => {
    setStatus(null);
    void reload();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [reload]);

  return { status, error, reload };
}
