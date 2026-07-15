import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';

/**
 * Blocks two browser-borne attacks on a Web Desk that listens on the user's machine:
 * - DNS rebinding: a page on attacker.example re-points its name at 127.0.0.1 and talks to us same-origin.
 *   Every request must name a host we serve (loopback, HOST, or RAT_ALLOWED_HOSTS).
 * - Cross-site requests: a form or fetch from another site. A state-changing request or a WebSocket upgrade
 *   that carries an Origin must come from the host it is addressed to.
 * Requests with no Origin (curl, scripts) pass the second check; they cannot be forged by a web page.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface GuardConfig {
  /** Extra host names to accept (from RAT_ALLOWED_HOSTS and a non-wildcard HOST). '*' disables the host check. */
  allowedHosts: Set<string>;
}

/**
 * A configured name in the form hostName() gives a Host header: no port, IPv6 in brackets.
 * HOST=fd00::5 and RAT_ALLOWED_HOSTS=desk.lan:3000 would otherwise never match.
 */
function configuredHost(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (!v) return '';
  if (!v.startsWith('[') && (v.match(/:/g) || []).length > 1) return `[${v}]`;
  return hostName(v);
}

export function guardConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GuardConfig {
  const allowed = new Set<string>();
  for (const h of (env.RAT_ALLOWED_HOSTS || '').split(',')) {
    const v = h.trim() === '*' ? '*' : configuredHost(h);
    if (v) allowed.add(v);
  }
  const rawBind = (env.HOST || '').trim().toLowerCase();
  const bind = configuredHost(rawBind);
  if (bind && rawBind !== '0.0.0.0' && rawBind !== '::') allowed.add(bind);
  // Cloud Run fronts the app with its own domain names; it is not reachable by DNS rebinding.
  if (env.K_SERVICE) allowed.add('*');
  return { allowedHosts: allowed };
}

/** Host name without the port, lower-cased; IPv6 literals keep their brackets. */
export function hostName(hostHeader: string | undefined): string {
  const h = (hostHeader || '').trim().toLowerCase();
  if (!h) return '';
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end === -1 ? h : h.slice(0, end + 1);
  }
  const colon = h.lastIndexOf(':');
  return colon === -1 ? h : h.slice(0, colon);
}

export function isAllowedHost(hostHeader: string | undefined, cfg: GuardConfig): boolean {
  if (cfg.allowedHosts.has('*')) return true;
  const name = hostName(hostHeader);
  return Boolean(name) && (LOOPBACK_HOSTS.has(name) || cfg.allowedHosts.has(name));
}

/** True when there is no Origin, or the Origin's host:port equals the Host header. */
export function isSameOrigin(originHeader: string | undefined, hostHeader: string | undefined): boolean {
  if (!originHeader) return true;
  if (originHeader === 'null') return false;
  try {
    return new URL(originHeader).host.toLowerCase() === (hostHeader || '').trim().toLowerCase();
  } catch {
    return false;
  }
}

export function checkRequest(
  method: string,
  headers: IncomingMessage['headers'],
  cfg: GuardConfig,
  { upgrade = false }: { upgrade?: boolean } = {}
): string | null {
  if (!isAllowedHost(headers.host, cfg)) {
    return 'Host not allowed. Open the Web Desk at http://localhost:<port>, or add the name to RAT_ALLOWED_HOSTS.';
  }
  const origin = typeof headers.origin === 'string' ? headers.origin : undefined;
  if ((upgrade || !SAFE_METHODS.has(method.toUpperCase())) && !isSameOrigin(origin, headers.host)) {
    return 'Cross-origin request refused.';
  }
  return null;
}

export function requestGuard(cfg: GuardConfig = guardConfigFromEnv()) {
  return (req: Request, res: Response, next: NextFunction) => {
    const problem = checkRequest(req.method, req.headers, cfg);
    if (problem) {
      res.status(403).json({ ok: false, error: problem });
      return;
    }
    next();
  };
}
