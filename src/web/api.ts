export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: unknown,
  ) {
    super(message);
  }
}

let csrfToken = '';
export function setCsrf(token: string | undefined) {
  if (token) csrfToken = token;
}

const CLIENT_KEY = 'vault.client';
export const advisorClient = {
  get: () => localStorage.getItem(CLIENT_KEY),
  set: (id: string | null) => (id ? localStorage.setItem(CLIENT_KEY, id) : localStorage.removeItem(CLIENT_KEY)),
};

async function refreshCsrf() {
  const r = await fetch('/api/auth/csrf', { credentials: 'same-origin' });
  setCsrf((await r.json()).csrfToken);
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } = {},
  retried = false,
): Promise<T> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') {
    if (!csrfToken) await refreshCsrf();
    headers['X-CSRF-Token'] = csrfToken;
  }
  const client = advisorClient.get();
  if (client) headers['X-Vault-Client'] = client;
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json() : await res.text();
  if (isJson && data && typeof data === 'object' && 'csrfToken' in data) setCsrf((data as { csrfToken: string }).csrfToken);
  if (!res.ok) {
    const body = (isJson ? data : {}) as { error?: string; message?: string };
    if (res.status === 403 && body.error === 'csrf' && !retried) {
      await refreshCsrf();
      return api<T>(path, opts, true);
    }
    throw new ApiError(res.status, body.error ?? 'error', body.message ?? `Request failed (${res.status})`, data);
  }
  return data as T;
}

export async function download(path: string, filename: string) {
  const headers: Record<string, string> = {};
  const client = advisorClient.get();
  if (client) headers['X-Vault-Client'] = client;
  const res = await fetch(`/api${path}`, { credentials: 'same-origin', headers });
  if (!res.ok) throw new ApiError(res.status, 'error', `Download failed (${res.status})`, null);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
