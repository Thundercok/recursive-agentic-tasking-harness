import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installApiToken,
  readStoredApiToken,
  saveApiToken,
  tokenFromHash,
  type TokenWindowLike,
} from './apiToken.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

test('token is read from the URL hash', () => {
  assert.equal(tokenFromHash('#token=abc'), 'abc');
  assert.equal(tokenFromHash('#x=1&token=a%2Bb'), 'a+b');
  assert.equal(tokenFromHash('#other'), '');
  assert.equal(tokenFromHash(''), '');
});

test('a token with a stray % does not throw (it used to blank the page at load)', () => {
  assert.equal(tokenFromHash('#token=abc%'), 'abc%');
  assert.equal(tokenFromHash('#token=a%20b'), 'a b');
});

test('installApiToken persists hash token in localStorage across mobile tab reloads and sends X-RAT-Token', async () => {
  const localStorage = memoryStorage();
  const sessionStorage = memoryStorage();
  let replacedUrl = '';
  let seenToken: string | null = null;

  const fakeWin: TokenWindowLike = {
    location: {
      hash: '#token=phone-secret-123',
      href: 'http://100.64.1.2:3000/#token=phone-secret-123',
      origin: 'http://100.64.1.2:3000',
      pathname: '/',
      search: '',
    },
    history: {
      replaceState: (_data, _unused, url) => {
        replacedUrl = String(url ?? '');
      },
    },
    localStorage,
    sessionStorage,
    fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenToken = new Headers(init?.headers).get('X-RAT-Token');
      return new Response('{}', { status: 200 });
    }) as typeof globalThis.fetch,
  };

  installApiToken(fakeWin);
  assert.equal(replacedUrl, '/');
  assert.equal(localStorage.getItem('rat-api-token'), 'phone-secret-123');

  // Simulate mobile Safari evicting sessionStorage on background tab reload:
  sessionStorage.removeItem('rat-api-token');
  fakeWin.location.hash = '';
  assert.equal(readStoredApiToken(fakeWin), 'phone-secret-123');

  await fakeWin.fetch('/api/health');
  assert.equal(seenToken, 'phone-secret-123');

  // Updating token dynamically via inline mobile prompt updates subsequent requests without reload:
  saveApiToken('rotated-456', fakeWin);
  await fakeWin.fetch('/api/rat-core/trees');
  assert.equal(seenToken, 'rotated-456');
});
