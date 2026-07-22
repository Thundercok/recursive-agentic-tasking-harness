/**
 * Browser side of RAT_API_TOKEN. Open the Web Desk once as `https://host/#token=<RAT_API_TOKEN>`:
 * the token moves to sessionStorage (the URL hash is cleared) and every /api request sends it.
 */

const KEY = 'rat-api-token';

export function tokenFromHash(hash: string): string {
  const m = /(?:^#|&)token=([^&]+)/.exec(hash);
  return m ? decodeURIComponent(m[1]).trim() : '';
}

export function installApiToken(win: Window = window): void {
  const fromHash = tokenFromHash(win.location.hash);
  if (fromHash) {
    win.sessionStorage.setItem(KEY, fromHash);
    win.history.replaceState(null, '', win.location.pathname + win.location.search);
  }
  const token = win.sessionStorage.getItem(KEY);
  if (!token) return;
  const original = win.fetch.bind(win);
  win.fetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, win.location.href);
    if (path.origin !== win.location.origin || !path.pathname.startsWith('/api/')) return original(input, init);
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set('X-RAT-Token', token);
    return original(input, { ...init, headers });
  };
}
