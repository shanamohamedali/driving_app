import { APP_HEADER, type Role } from '../index.ts';

let currentApp: Role | null = null;

/** Which app this is (customer, driver or admin). SignInGate sets it; every request then carries it. */
export function setApiApp(app: Role) {
  currentApp = app;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Calls the API under /api. The session lives in an httpOnly cookie, so
 * requests carry no token: each app is served from the same host as /api.
 * The app header picks which app's session cookie the API reads.
 */
export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    credentials: 'same-origin',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(currentApp ? { [APP_HEADER]: currentApp } : {}),
    },
  };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  const res = await fetch(`/api${path}`, init);
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `Request failed (${res.status})`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}
