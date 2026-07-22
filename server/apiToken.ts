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
      res.status(401).json({ ok: false, error: 'API token missing or wrong. Send Authorization: Bearer <RAT_API_TOKEN>.' });
      return;
    }
    next();
  };
}
