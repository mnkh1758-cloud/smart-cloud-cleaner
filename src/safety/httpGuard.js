import { config } from '../config.js';

/**
 * Real HTTP Host / Origin / CSRF / localhost guards (GOAL 02-A).
 */

function parseHostHeader(hostHeader) {
  const raw = String(hostHeader || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  // Strip IPv6 brackets if ever present; we only allow ipv4 loopback / localhost names.
  if (raw.startsWith('[')) return null;
  const parts = raw.split(':');
  const hostname = parts[0];
  const port = parts.length > 1 ? Number(parts[1]) : null;
  if (parts.length > 2) return null;
  if (port != null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    return null;
  }
  return { hostname, port, raw };
}

export function expectedHosts() {
  const port = Number(config.port);
  return new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    '127.0.0.1',
    'localhost',
  ]);
}

/**
 * Host must be loopback. Port may differ when launcher falls back (EADDRINUSE).
 */
export function isLocalHostHeader(hostHeader) {
  const parsed = parseHostHeader(hostHeader);
  if (!parsed) return false;
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    return false;
  }
  return true;
}

export function isLocalOrigin(origin) {
  if (!origin || origin === 'null') return true; // same-origin / file / no Origin
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:') return false;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return false;
    return true;
  } catch {
    return false;
  }
}

export function isLocalReferer(referer) {
  if (!referer) return true;
  try {
    const u = new URL(referer);
    if (u.protocol !== 'http:') return false;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Express middleware: Host must be localhost/127.0.0.1 with our port.
 */
export function requireLocalHost(req, res, next) {
  if (!isLocalHostHeader(req.headers.host)) {
    return res.status(403).json({
      error: 'localhost 以外の Host は拒否しました',
      blocked: true,
    });
  }
  return next();
}

/**
 * For mutating methods, Origin/Referer must also be local when present.
 */
export function requireLocalOrigin(req, res, next) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  const origin = req.get('origin');
  const referer = req.get('referer');
  if (origin && !isLocalOrigin(origin)) {
    return res.status(403).json({
      error: '不正な Origin を拒否しました',
      blocked: true,
    });
  }
  if (!origin && referer && !isLocalReferer(referer)) {
    return res.status(403).json({
      error: '不正な Referer を拒否しました',
      blocked: true,
    });
  }
  return next();
}

export function createCsrfGuard(csrfToken) {
  return function requireCsrf(req, res, next) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next();
    }
    const token = req.get('x-csrf-token') || req.body?.csrfToken;
    if (token !== csrfToken) {
      return res.status(403).json({
        error: 'CSRF トークンが不正です',
        blocked: true,
      });
    }
    return next();
  };
}
