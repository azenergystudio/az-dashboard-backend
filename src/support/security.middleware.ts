import type { NextFunction, Request, Response } from 'express';

/**
 * Basic security headers for every API response (no extra package needed).
 * The frontend's own headers are set by the web server (Caddy) – see deploy/.
 */
export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
  if (process.env.NODE_ENV === 'production')
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

/**
 * Sign-in brute-force protection: after 10 failed sign-ins for the same
 * address or email within 15 minutes, further attempts are refused for 15
 * minutes. In memory (resets on restart) – enough for one server.
 */
const WINDOW = 15 * 60_000;
const LIMIT = 10;
const failures = new Map<string, { count: number; first: number }>();

function key(kind: string, value: string) {
  return `${kind}:${value.toLowerCase()}`;
}

export function loginBlocked(ip: string, email: string) {
  const now = Date.now();
  return [key('ip', ip), key('email', email)].some((k) => {
    const entry = failures.get(k);
    if (!entry) return false;
    if (now - entry.first > WINDOW) {
      failures.delete(k);
      return false;
    }
    return entry.count >= LIMIT;
  });
}

export function recordLoginFailure(ip: string, email: string) {
  const now = Date.now();
  for (const k of [key('ip', ip), key('email', email)]) {
    const entry = failures.get(k);
    if (!entry || now - entry.first > WINDOW) failures.set(k, { count: 1, first: now });
    else entry.count++;
  }
  if (failures.size > 10_000) failures.clear();
}

export function clearLoginFailures(ip: string, email: string) {
  failures.delete(key('ip', ip));
  failures.delete(key('email', email));
}
