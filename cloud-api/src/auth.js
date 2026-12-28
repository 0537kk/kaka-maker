// 咔咔创客 · 认证：scrypt 口令哈希 + HMAC-SHA256 签名令牌（Bearer）
import crypto from 'node:crypto';
import { row } from './db.js';

export const TOKEN_TTL_SECONDS = Number(process.env.KAKA_TOKEN_TTL || 7 * 24 * 3600);
const SECRET = process.env.KAKA_JWT_SECRET || 'kaka-dev-secret-change-in-production';

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored = '') {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(String(password), salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export function signToken(user) {
  const payload = {
    uid: Number(user.id), role: user.role, org: user.org_id ?? null,
    tv: Number(user.token_version || 0), exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token) {
  try {
    const [body, sig] = String(token).split('.');
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
    const a = Buffer.from(sig); const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, phone: u.phone, name: u.name, role: u.role, org_id: u.org_id, status: u.status,
    package_id: u.package_id, package_expire_at: u.package_expire_at, valid_until: u.valid_until,
    last_login_at: u.last_login_at, created_at: u.created_at,
  };
}

export function guard(db, roles = null) {
  return async (req, reply) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : (req.query?.token || '');
    if (!token) return reply.code(401).send({ error: { message: '未登录或登录已过期', type: 'authentication_error', code: 'unauthorized' } });
    const payload = verifyToken(token);
    if (!payload) return reply.code(401).send({ error: { message: '登录已过期，请重新登录', type: 'authentication_error', code: 'token_expired' } });
    const user = row(db, 'SELECT * FROM users WHERE id = ?', [payload.uid]);
    if (!user || ['disabled', 'deleted'].includes(user.status) || Number(user.token_version || 0) !== Number(payload.tv)) {
      return reply.code(401).send({ error: { message: '登录状态已失效', type: 'authentication_error', code: 'session_revoked' } });
    }
    if (roles && !roles.includes(user.role)) {
      return reply.code(403).send({ error: { message: '无权访问该资源', type: 'permission_error', code: 'forbidden' } });
    }
    req.user = user;
    req.auth = payload;
  };
}

export function randomCode(len = 6) {
  let out = '';
  for (let i = 0; i < len; i++) out += crypto.randomInt(0, 10);
  return out;
}
