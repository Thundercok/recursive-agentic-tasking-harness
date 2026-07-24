/**
 * Browser side of RAT_API_TOKEN. Open the Web Desk once as `https://host/#token=<RAT_API_TOKEN>`:
 * the token is saved in localStorage (falling back to sessionStorage if blocked), the URL hash is
 * cleared, and every same-origin /api/* request sends `X-RAT-Token`.
 */

const KEY = 'rat-api-token';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TokenWindowLike {
  location: {
    hash: string;
    href: string;
    origin: string;
    pathname: string;
    search: string;
  };
  history: {
    replaceState(data: unknown, unused: string, url?: string | URL | null): void;
  };
  localStorage?: StorageLike;
  sessionStorage?: StorageLike;
  fetch: typeof globalThis.fetch;
}

export function tokenFromHash(hash: string): string {
  const m = /(?:^#|&)token=([^&]+)/.exec(hash);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim(); // a stray % (e.g. #token=abc%) threw URIError at load and left a blank page
  }
}

function safeGet(store: StorageLike | undefined, key: string): string {
  try {
    return (store?.getItem(key) || '').trim();
  } catch {
    return '';
  }
}

function safeSet(store: StorageLike | undefined, key: string, value: string): boolean {
  if (!store) return false;
  try {
    if (value) store.setItem(key, value);
    else store.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function readStoredApiToken(win: Pick<TokenWindowLike, 'localStorage' | 'sessionStorage'> = window): string {
  const local = safeGet(win.localStorage, KEY);
  if (local) return local;
  const session = safeGet(win.sessionStorage, KEY);
  if (session) {
    safeSet(win.localStorage, KEY, session);
  }
  return session;
}

export function saveApiToken(
  rawToken: string,
  win: Pick<TokenWindowLike, 'localStorage' | 'sessionStorage'> = window
): string {
  const trimmed = rawToken.trim();
  if (!safeSet(win.localStorage, KEY, trimmed)) {
    safeSet(win.sessionStorage, KEY, trimmed);
  } else {
    safeSet(win.sessionStorage, KEY, trimmed);
  }
  return trimmed;
}

const patchedWindows = new WeakSet<object>();

export function installApiToken(win: TokenWindowLike = window): void {
  const fromHash = tokenFromHash(win.location.hash);
  if (fromHash) {
    saveApiToken(fromHash, win);
    win.history.replaceState(null, '', win.location.pathname + win.location.search);
  } else {
    // Migrate any pre-existing sessionStorage token to localStorage so mobile reloads keep it.
    readStoredApiToken(win);
  }

  if (patchedWindows.has(win)) return;
  patchedWindows.add(win);

  const original = win.fetch.bind(win);
  win.fetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
    const token = readStoredApiToken(win);
    if (!token) return original(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, win.location.href);
    if (path.origin !== win.location.origin || !path.pathname.startsWith('/api/')) {
      return original(input, init);
    }
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set('X-RAT-Token', token);
    return original(input, { ...init, headers });
  };
}
