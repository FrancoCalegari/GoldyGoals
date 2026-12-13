const ACCESS_KEY = 'goldygoals_access_token';
const REFRESH_KEY = 'goldygoals_refresh_token';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getStoredTokens(): { accessToken: string | null; refreshToken: string | null } {
  return {
    accessToken: localStorage.getItem(ACCESS_KEY),
    refreshToken: localStorage.getItem(REFRESH_KEY),
  };
}

export function saveTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_KEY, accessToken);
  localStorage.setItem(REFRESH_KEY, refreshToken);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

export const UNAUTHORIZED_EVENT = 'goldygoals:unauthorized';

let refreshInFlight: Promise<string | null> | null = null;

async function refreshSession(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const { refreshToken } = getStoredTokens();
    if (!refreshToken) return null;

    const res = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });

    if (!res.ok) {
      clearTokens();
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      return null;
    }

    const json = (await res.json()) as { data: { accessToken: string; refreshToken: string } };
    saveTokens(json.data.accessToken, json.data.refreshToken);
    return json.data.accessToken;
  })();

  try {
    return await refreshInFlight;
  } finally {
    refreshInFlight = null;
  }
}

export async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: unknown; skipAuth?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (!options.skipAuth) {
    const { accessToken } = getStoredTokens();
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
  }

  let res = await fetch(`/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 401 && !options.skipAuth) {
    const newAccess = await refreshSession();
    if (newAccess) {
      headers.Authorization = `Bearer ${newAccess}`;
      res = await fetch(`/api/v1${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } else {
      clearTokens();
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
  }

  const json = (await res.json().catch(() => ({}))) as {
    data?: T;
    error?: { code?: string; message?: string };
  };

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json.error?.code ?? 'REQUEST_FAILED',
      json.error?.message ?? 'Ocurrió un error al comunicarse con el servidor',
    );
  }

  return json.data as T;
}

export async function uploadImage(file: File): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);

  const send = (token: string | null) =>
    fetch('/api/v1/uploads', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });

  let res = await send(getStoredTokens().accessToken);
  if (res.status === 401) {
    const fresh = await refreshSession();
    if (fresh) res = await send(fresh);
  }

  const json = (await res.json().catch(() => ({}))) as {
    data?: { url: string };
    error?: { code?: string; message?: string };
  };

  if (!res.ok || !json.data?.url) {
    throw new ApiError(
      res.status,
      json.error?.code ?? 'UPLOAD_FAILED',
      json.error?.message ?? 'No se pudo subir la imagen',
    );
  }

  return json.data.url;
}
