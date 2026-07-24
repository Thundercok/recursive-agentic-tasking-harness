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

export function readStoredApiToken(
  win: Pick<TokenWindowLike, 'localStorage' | 'sessionStorage'> = window
): string {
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

function attachTokenInit(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  win: Pick<TokenWindowLike, 'location' | 'localStorage' | 'sessionStorage'>
): RequestInit | undefined {
  const token = readStoredApiToken(win);
  if (!token) return init;
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let path: URL;
  try {
    path = new URL(url, win.location.href);
  } catch {
    return init;
  }
  if (path.origin !== win.location.origin || !path.pathname.startsWith('/api/')) {
    return init;
  }
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined)
  );
  headers.set('X-RAT-Token', token);
  return { ...init, headers };
}

/**
 * Fetch wrapper that attaches `X-RAT-Token` on same-origin `/api/*` requests
 * even in environments where `window.fetch` is readonly/non-configurable.
 */
export function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  win?: TokenWindowLike
): Promise<Response> {
  const targetWin = win ?? (typeof window !== 'undefined' ? (window as unknown as TokenWindowLike) : undefined);
  if (!targetWin) {
    return globalThis.fetch(input, init);
  }
  const nextInit = attachTokenInit(input, init, targetWin);
  return targetWin.fetch(input, nextInit);
}

const patchedWindows = new WeakSet<object>();

function assignFetchSafely(win: TokenWindowLike, wrapped: typeof globalThis.fetch): boolean {
  const desc = Object.getOwnPropertyDescriptor(win, 'fetch');
  const canDirectAssign = !desc || (desc.writable === true && !desc.get);

  if (canDirectAssign) {
    try {
      win.fetch = wrapped;
      return true;
    } catch {
      // Fall through to Object.defineProperty
    }
  }

  if (!desc || desc.configurable !== false) {
    try {
      Object.defineProperty(win, 'fetch', {
        value: wrapped,
        writable: true,
        configurable: true,
        enumerable: desc?.enumerable ?? true,
      });
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

export function installApiToken(win: TokenWindowLike = window): void {
  const fromHash = tokenFromHash(win.location.hash);
  if (fromHash) {
    saveApiToken(fromHash, win);
    try {
      win.history.replaceState(null, '', win.location.pathname + win.location.search);
    } catch {
      // Sandboxed iframes or restricted WebViews may forbid replaceState; keep running.
    }
  } else {
    // Migrate any pre-existing sessionStorage token to localStorage so mobile reloads keep it.
    readStoredApiToken(win);
  }

  if (patchedWindows.has(win)) return;
  if (typeof win.fetch !== 'function') return;

  const original = win.fetch.bind(win);
  const wrapped: typeof globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const nextInit = attachTokenInit(input, init, win);
    return original(input, nextInit);
  };

  if (assignFetchSafely(win, wrapped)) {
    patchedWindows.add(win);
  }
}
