import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Env } from './types';

export const CAMBODIA_TZ = 'Asia/Phnom_Penh';

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derivedKey = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    const [salt, key] = storedHash.split(':');
    if (!salt || !key) return false;
    const keyBuffer = Buffer.from(key, 'hex');
    const derivedBuffer = scryptSync(password, salt, 64);
    if (keyBuffer.length !== derivedBuffer.length) return false;
    return timingSafeEqual(keyBuffer, derivedBuffer);
  } catch {
    return false;
  }
}

export function generateSecureToken(bytes = 32): string {
  return randomBytes(bytes).toString('hex');
}

export function getPhnomPenhParts(input: Date | number = Date.now()) {
  const dateObj = input instanceof Date ? input : new Date(input);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CAMBODIA_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(dateObj);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour || '00';
  return {
    yyyy: map.year || '2026',
    mm: map.month || '01',
    dd: map.day || '01',
    hh: hour,
    min: map.minute || '00',
    sec: map.second || '00',
  };
}

export function formatPhnomPenhDate(input: Date | number = Date.now()): string {
  const p = getPhnomPenhParts(input);
  return `${p.yyyy}-${p.mm}-${p.dd}`;
}

export function formatPhnomPenhTime(input: Date | number = Date.now()): string {
  const p = getPhnomPenhParts(input);
  return `${p.hh}:${p.min}:${p.sec}`;
}

export function formatPhnomPenhDateTime(input: Date | number = Date.now()): string {
  const p = getPhnomPenhParts(input);
  return `${p.yyyy}-${p.mm}-${p.dd} ${p.hh}:${p.min}:${p.sec}`;
}

export function formatNowTimestamp(input: Date | number = Date.now()): string {
  const p = getPhnomPenhParts(input);
  return `${p.yyyy}-${p.mm}-${p.dd} ${p.hh}:${p.min}`;
}

export function formatShortTime(input: Date | number = Date.now()): string {
  const p = getPhnomPenhParts(input);
  return `${p.hh}:${p.min}`;
}

export function parseCookies(cookieHeader?: string | null): Record<string, string> {
  const list: Record<string, string> = {};
  if (!cookieHeader) return list;
  cookieHeader.split(';').forEach((cookie) => {
    const parts = cookie.split('=');
    const key = parts.shift()?.trim();
    if (key) {
      try {
        list[key] = decodeURIComponent(parts.join('=').trim());
      } catch {
        list[key] = parts.join('=').trim();
      }
    }
  });
  return list;
}

export function isSecureRequest(req: Request): boolean {
  try {
    const url = new URL(req.url);
    if (url.protocol === 'https:') return true;
  } catch {
    // ignore
  }
  const forwardedProto = String(req.headers.get('x-forwarded-proto') || '').toLowerCase();
  return forwardedProto.includes('https');
}

export function buildSessionCookie(
  req: Request,
  name: string,
  value: string,
  maxAgeSeconds: number
): string {
  const isHttps = isSecureRequest(req);
  const sameSite = isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; ${sameSite}; Max-Age=${maxAgeSeconds}`;
}

export function getClientIp(req: Request): string {
  return (
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    '127.0.0.1'
  );
}

export function isOriginAllowed(origin: string | null, env: Env): boolean {
  if (!origin) return true;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    return true;
  }
  const configured = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (configured.length === 0) {
    return /^https?:\/\/[^/\s]+$/i.test(origin);
  }
  return configured.some((allowed) => {
    if (allowed === '*') return true;
    if (allowed.startsWith('*.')) {
      const suffix = allowed.slice(1).toLowerCase();
      try {
        const host = new URL(origin).hostname.toLowerCase();
        return host.endsWith(suffix);
      } catch {
        return false;
      }
    }
    return allowed.toLowerCase() === origin.toLowerCase();
  });
}

export function applyCorsHeaders(headers: Headers, req: Request, env: Env) {
  const origin = req.headers.get('origin');
  headers.set('Vary', 'Origin');
  if (origin && isOriginAllowed(origin, env)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');
  } else if (!origin) {
    headers.set('Access-Control-Allow-Origin', '*');
  }
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  headers.set(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Player-Token, X-Admin-Token, X-Master-Token, X-CSRF-Token, X-Requested-With, CF-Connecting-IP, CF-RAY'
  );
}

export function jsonResponse(
  req: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string | string[]>
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Surrogate-Control': 'no-store',
  });
  applyCorsHeaders(headers, req, env);

  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else {
        headers.set(k, v);
      }
    }
  }

  return new Response(JSON.stringify(data), { status, headers });
}
