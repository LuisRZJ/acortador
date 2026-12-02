import crypto from 'node:crypto';
import net from 'node:net';

export const SESSION_COOKIE_NAME = 'gooshort_session';
export const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 días
const MAX_AUTH_FAILURES = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutos

// Almacén en memoria por instancia para limitar intentos fallidos por IP
const authFailureStore = new Map();

export function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : (forwarded || req.socket?.remoteAddress || '');
  return String(raw).split(',')[0].trim() || 'unknown';
}

export function verifyPassword(input, expected) {
  if (typeof input !== 'string' || typeof expected !== 'string') return false;
  if (!input || !expected) return false;

  const inputHash = crypto.createHash('sha256').update(input, 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(inputHash, expectedHash);
}

export function getSessionSecret() {
  return process.env.SESSION_SECRET || process.env.BACKUP_PASSWORD || '';
}

export function createSessionToken(secret, ttlSeconds = DEFAULT_SESSION_TTL_SECONDS, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('Se requiere un secreto de sesión válido.');
  }

  const payload = {
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
    jti: crypto.randomBytes(12).toString('hex')
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifySessionToken(token, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!token || typeof token !== 'string' || !secret || typeof secret !== 'string') {
    return false;
  }

  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
    return false;
  }

  const encodedPayload = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!encodedPayload || !providedSig) return false;

  const expectedSig = crypto.createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }

  try {
    const payloadJson = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson);
    if (!payload || typeof payload.exp !== 'number') return false;
    return payload.exp > nowSeconds;
  } catch (e) {
    return false;
  }
}

export function parseCookies(req) {
  const header = req.headers?.cookie;
  if (!header || typeof header !== 'string') return {};

  const cookies = {};
  const pairs = header.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch (e) {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function verifySessionCookie(req, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE_NAME];
  return verifySessionToken(token, secret, nowSeconds);
}

function isHttpsRequest(req) {
  const proto = req.headers?.['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return Boolean(req.socket?.encrypted);
}

export function buildSessionCookie(token, req, maxAgeSeconds = DEFAULT_SESSION_TTL_SECONDS) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookie(req) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0'
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function applyCors(req, res, options = {}) {
  const {
    methods = 'GET, POST, OPTIONS',
    allowHeaders = 'Content-Type',
    allowCredentials = true
  } = options;

  const origin = req.headers?.origin;
  res.setHeader('Vary', 'Origin');

  // Peticiones same-origin o sin header Origin (curl, navegación directa)
  if (!origin) {
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', allowHeaders);
    return true;
  }

  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch (e) {
    return false;
  }

  const host = req.headers?.host;
  const isSameHost = Boolean(host && originUrl.host === host);

  const allowedEnv = (process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
  const isExplicitlyAllowed = allowedEnv.includes(origin);

  if (!isSameHost && !isExplicitlyAllowed) {
    return false;
  }

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', allowHeaders);
  if (allowCredentials) {
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  return true;
}

export function checkRateLimit(ip, now = Date.now()) {
  if (!ip) return { allowed: true, retryAfterSeconds: 0 };
  const entry = authFailureStore.get(ip);
  if (!entry) return { allowed: true, retryAfterSeconds: 0 };

  if (now - entry.firstFailureAt > RATE_LIMIT_WINDOW_MS) {
    authFailureStore.delete(ip);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (entry.count >= MAX_AUTH_FAILURES) {
    const remainingMs = RATE_LIMIT_WINDOW_MS - (now - entry.firstFailureAt);
    const retryAfterSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordAuthFailure(ip, now = Date.now()) {
  if (!ip) return;
  const entry = authFailureStore.get(ip);
  if (!entry || now - entry.firstFailureAt > RATE_LIMIT_WINDOW_MS) {
    authFailureStore.set(ip, { count: 1, firstFailureAt: now });
  } else {
    entry.count += 1;
    authFailureStore.set(ip, entry);
  }

  // Limpieza oportunista para evitar crecimiento indefinido
  if (authFailureStore.size > 1000) {
    for (const [k, v] of authFailureStore.entries()) {
      if (now - v.firstFailureAt > RATE_LIMIT_WINDOW_MS) {
        authFailureStore.delete(k);
      }
    }
  }
}

export function clearAuthFailures(ip) {
  if (ip) authFailureStore.delete(ip);
}

export function resetRateLimitStore() {
  authFailureStore.clear();
}

export function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function expandIpv6(ipv6) {
  const withoutZone = ipv6.split('%')[0];
  const parts = withoutZone.split('::');
  if (parts.length > 2) return null;

  const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const zeros = Array(missing).fill('0');
  const full = [...left, ...zeros, ...right].map(block => block.padStart(4, '0').toLowerCase());
  return full.length === 8 ? full : null;
}

export function anonymizeIp(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') return 'Desconocida';
  let clean = rawIp.split(',')[0].trim();
  if (!clean) return 'Desconocida';

  if (clean.toLowerCase().startsWith('::ffff:')) {
    const mapped = clean.slice(7);
    if (net.isIPv4(mapped)) {
      clean = mapped;
    }
  }

  const version = net.isIP(clean);
  if (version === 4) {
    const octets = clean.split('.');
    return `${octets[0]}.${octets[1]}.${octets[2]}.0`;
  }

  if (version === 6) {
    const blocks = expandIpv6(clean);
    if (!blocks) return 'Desconocida';
    return `${blocks[0]}:${blocks[1]}:${blocks[2]}::`;
  }

  return 'Desconocida';
}

export function createVisitorHash(rawIp, secret = 'gooshort-visitor-salt') {
  if (!rawIp || typeof rawIp !== 'string') return 'Desconocida';
  const clean = rawIp.split(',')[0].trim();
  if (!clean || !net.isIP(clean)) return 'Desconocida';
  return crypto
    .createHmac('sha256', String(secret))
    .update(clean)
    .digest('hex')
    .slice(0, 12);
}
