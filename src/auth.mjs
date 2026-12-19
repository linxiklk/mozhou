import crypto from 'node:crypto';
import { get, nowIso, run } from './db.mjs';
import { AppError } from './lib/errors.mjs';
import { PUBLIC_ORIGIN, READER_COOKIE, SESSION_COOKIE, SESSION_DAYS } from './config.mjs';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 64 * 1024 * 1024 };
const SESSION_MAX_AGE = SESSION_DAYS * 24 * 60 * 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw new AppError('请输入正确的邮箱地址。', { status: 400, code: 'INVALID_EMAIL' });
  }
  return email;
}

export function normalizeDisplayName(value, fallback = '读者') {
  const raw = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const name = Array.from(raw).slice(0, 24).join('') || fallback;
  return name;
}

export function validatePassword(password) {
  const value = typeof password === 'string' ? password : '';
  if (value.length < 8 || value.length > 128) {
    throw new AppError('密码长度需为 8–128 个字符。', { status: 400, code: 'WEAK_PASSWORD' });
  }
  return value;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltHex, hashHex] = String(stored || '').split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const options = { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 };
    const actual = await new Promise((resolve, reject) => {
      crypto.scrypt(String(password), salt, expected.length, options, (error, key) => {
        if (error) reject(error);
        else resolve(key);
      });
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    email: String(row.email),
    name: String(row.name),
    createdAt: String(row.created_at),
  };
}

export function parseCookies(header) {
  const result = {};
  String(header || '')
    .split(';')
    .forEach((part) => {
      const index = part.indexOf('=');
      if (index < 0) return;
      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (!key || result[key] !== undefined) return;
      try {
        result[key] = decodeURIComponent(value);
      } catch {
        result[key] = value;
      }
    });
  return result;
}

export function requestToken(req) {
  const auth = String(req.headers.authorization || '');
  const bearer = auth.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer) return bearer.trim();
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE] || '';
}

function sessionHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function getUserByToken(token) {
  if (!token) return null;
  const row = get(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    sessionHash(token),
    nowIso(),
  );
  return row || null;
}

export function createSession(userId, userAgent = '') {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_MAX_AGE * 1000);
  run(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    sessionHash(token),
    userId,
    now.toISOString(),
    expires.toISOString(),
    String(userAgent || '').slice(0, 200),
  );
  return { token, expiresAt: expires.toISOString(), maxAge: SESSION_MAX_AGE };
}

export function destroySession(token) {
  if (!token) return;
  run('DELETE FROM sessions WHERE token_hash = ?', sessionHash(token));
}

export function cleanupSessions() {
  run('DELETE FROM sessions WHERE expires_at <= ?', nowIso());
}

function cookieAttributes(req, { maxAge, httpOnly = true, sameSite = 'Lax' }) {
  const secure = PUBLIC_ORIGIN.startsWith('https://') || String(req.headers['x-forwarded-proto'] || '').includes('https');
  const parts = ['Path=/', `Max-Age=${Number(maxAge)}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function appendSessionCookie(req, res, token, maxAge = SESSION_MAX_AGE) {
  res.appendHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieAttributes(req, { maxAge })}`,
  );
}

export function clearSessionCookie(req, res) {
  res.appendHeader('Set-Cookie', `${SESSION_COOKIE}=; ${cookieAttributes(req, { maxAge: 0 })}`);
}

/**
 * 阅读人数按“账号 + 设备”去重：登录用户以账号为准，游客以设备 cookie 为准。
 * 仅在打开章节时调用，避免给每个请求都下发 cookie。
 */
export function getReaderKey(req, res, user) {
  if (user) return `u:${user.id}`;
  const cookies = parseCookies(req.headers.cookie);
  let visitor = cookies[READER_COOKIE];
  if (!/^[a-f0-9]{32}$/.test(String(visitor || ''))) {
    visitor = crypto.randomBytes(16).toString('hex');
    res.appendHeader(
      'Set-Cookie',
      `${READER_COOKIE}=${visitor}; ${cookieAttributes(req, { maxAge: 365 * 24 * 60 * 60, httpOnly: true })}`,
    );
  }
  return `g:${visitor}`;
}

export function requireUser(user) {
  if (!user) {
    throw new AppError('请先登录后再继续。', { status: 401, code: 'AUTH_REQUIRED' });
  }
  return user;
}
