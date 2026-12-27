import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * RAT_API_TOKEN: when set, every /api/* request must carry it, as `Authorization: Bearer <token>`
 * or `X-RAT-Token: <token>`. Needed before the Web Desk is reached through a tunnel (ngrok etc.).
 * Unset: no token check (local use, as before).
 */

export function apiTokenFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return (env.RAT_API_TOKEN || '').trim();
}

export function tokenMatches(presented: string | undefined, expected: string): boolean {
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The token from a request's headers, or '' when none was sent. */
export function presentedToken(headers: Request['headers']): string {
  const auth = typeof headers.authorization === 'string' ? headers.authorization : '';
  const bearer = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (bearer) return bearer[1].trim();
  const custom = headers['x-rat-token'];
  return typeof custom === 'string' ? custom.trim() : '';
}

export function apiTokenGuard(expected: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!expected || req.method === 'OPTIONS') {
      next();
      return;
    }
    if (!tokenMatches(presentedToken(req.headers), expected)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="rat"');
      res.status(401).json({
        ok: false,
        error:
          'API token missing or wrong. In the browser, open the Web Desk once as /#token=<RAT_API_TOKEN> ' +
          '(saved in this browser); from scripts, send Authorization: Bearer <RAT_API_TOKEN>.',
      });
      return;
    }
    next();
  };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * The start-up line about who can reach the API. Off loopback with no RAT_API_TOKEN, anyone who can
 * reach the port can run agents and edit files; with a token, the browser needs it once in the URL hash.
 */
export function exposureNotice(host: string, token: string, url: string): string {
  const h = host.trim().toLowerCase();
  if (token) return `API token on: open the Web Desk once as ${url}/#token=<RAT_API_TOKEN>.`;
  if (LOOPBACK.has(h) || h.startsWith('127.')) return '';
  return (
    `warning: HOST=${host} with no RAT_API_TOKEN: anyone who can reach this port can run agents and edit files. ` +
    'Set RAT_API_TOKEN to a long random value, or unset HOST to stay on 127.0.0.1.'
  );
}

/**
 * Why the server must not start: off loopback with no token, anyone who can reach the port can run agents and edit
 * files (on Cloud Run, K_SERVICE binds 0.0.0.0 and the Host check allows every name). RAT_ALLOW_NO_TOKEN=1 starts it
 * anyway, with the warning.
 */
export function openBindRefusal(
  host: string,
  token: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  const notice = exposureNotice(host, token, '');
  if (!notice.startsWith('warning') || env.RAT_ALLOW_NO_TOKEN?.trim() === '1') return null;
  return `${notice.replace(/^warning: /, '')} Set RAT_ALLOW_NO_TOKEN=1 to start anyway.`;
}
