// /api/auth/* 登录、会话、短信、交接令牌
import { rows, row, run, now } from '../db.js';
import { guard, hashPassword, verifyPassword, signToken, publicUser, randomCode, TOKEN_TTL_SECONDS } from '../auth.js';
import { HttpError } from '../crud.js';

const failures = new Map();
const SMS_PURPOSES = new Set(['login', 'bind', 'reset']);

export default async function authRoutes(app, { db }) {
  app.post('/api/auth/login', async (req, reply) => {
    const { account, password } = req.body || {};
    const phone = String(account || '').trim();
    const ip = req.ip; const ua = String(req.headers['user-agent'] || '').slice(0, 200);
    const key = `${ip}:${phone}`;
    const rec = failures.get(key);
    if (rec && rec.count >= 10 && Date.now() - rec.at < 10 * 60 * 1000) {
      return reply.code(429).send({ error: { message: '尝试次数过多，请稍后再试', type: 'rate_limit_error', code: 'too_many_attempts' } });
    }
    const user = row(db, 'SELECT * FROM users WHERE phone = ?', [phone]);
    const logFail = (reason) => {
      failures.set(key, { count: (rec && Date.now() - rec.at < 10 * 60 * 1000 ? rec.count : 0) + 1, at: Date.now() });
      run(db, 'INSERT INTO login_logs (user_id, phone, role, org_id, ip, ua, result, reason, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [user?.id ?? null, phone, user?.role ?? null, user?.org_id ?? null, ip, ua, 'failed', reason, now()]);
    };
    if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
      logFail('账号或密码错误');
      return reply.code(401).send({ error: { message: '账号或密码错误', type: 'authentication_error', code: 'invalid_credentials' } });
    }
    if (user.status === 'disabled' || user.status === 'deleted') {
      logFail('账号已停用');
      return reply.code(403).send({ error: { message: '账号已停用，请联系机构管理员', type: 'permission_error', code: 'account_disabled' } });
    }
    failures.delete(key);
    run(db, 'UPDATE users SET last_login_at = ? WHERE id = ?', [now(), user.id]);
    run(db, 'INSERT INTO login_logs (user_id, phone, role, org_id, ip, ua, result, reason, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [user.id, phone, user.role, user.org_id, ip, ua, 'success', null, now()]);
    const token = signToken(user);
    return { token, expires_in: TOKEN_TTL_SECONDS, user: publicUser({ ...user, last_login_at: now() }) };
  });

  app.get('/api/auth/me', { preHandler: guard(db) }, async (req) => {
    const org = req.user.org_id ? row(db, 'SELECT id, name, code, status, plan, balance_points, seats_teacher, seats_student, region, contract_end FROM orgs WHERE id = ?', [req.user.org_id]) : null;
    const policy = req.user.org_id ? row(db, 'SELECT * FROM account_policies WHERE org_id = ?', [req.user.org_id]) : null;
    return { user: publicUser(req.user), org, policy: policy || null };
  });

  app.post('/api/auth/logout', { preHandler: guard(db) }, async () => ({ ok: true }));

  app.post('/api/auth/password/change', { preHandler: guard(db) }, async (req) => {
    const { old_password, new_password } = req.body || {};
    if (!verifyPassword(String(old_password || ''), req.user.password_hash)) throw new HttpError(400, '当前密码不正确', 'invalid_password');
    if (String(new_password || '').length < 6) throw new HttpError(400, '新密码至少 6 位', 'weak_password');
    run(db, 'UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', [hashPassword(new_password), req.user.id]);
    return { ok: true, requires_relogin: true };
  });

  app.post('/api/auth/sms/send', async (req) => {
    const { phone, purpose = 'bind' } = req.body || {};
    if (!/^1\d{10}$/.test(String(phone || ''))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
    if (!SMS_PURPOSES.has(purpose)) throw new HttpError(400, '不支持的验证码用途', 'invalid_purpose');
    if (purpose === 'reset') {
      const u = row(db, 'SELECT id FROM users WHERE phone = ?', [phone]);
      if (!u) throw new HttpError(404, '该手机号未注册', 'not_found');
    }
    const code = randomCode(6);
    const expires = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    run(db, 'INSERT INTO sms_codes (phone, code, purpose, expires_at, used, created_at) VALUES (?,?,?,?,0,?)', [phone, code, purpose, expires, now()]);
    const mode = row(db, "SELECT value_json FROM platform_settings WHERE key = 'sms.mode'")?.value_json || '"dev"';
    // 开发/演示环境不真实发送短信，验证码随响应返回（上线需接入短信服务并关闭 dev_code 回显）
    return { ok: true, mode: JSON.parse(mode), dev_code: code, expires_in: 300 };
  });

  const consumeCode = (phone, code, purpose) => {
    const rec = row(db, 'SELECT * FROM sms_codes WHERE phone = ? AND purpose = ? AND used = 0 ORDER BY id DESC LIMIT 1', [phone, purpose]);
    if (!rec || rec.code !== String(code || '') || new Date(rec.expires_at).getTime() < Date.now()) {
      throw new HttpError(400, '验证码错误或已过期', 'invalid_code');
    }
    run(db, 'UPDATE sms_codes SET used = 1 WHERE id = ?', [rec.id]);
  };

  app.post('/api/auth/password/reset', async (req) => {
    const { phone, code, new_password } = req.body || {};
    if (String(new_password || '').length < 6) throw new HttpError(400, '新密码至少 6 位', 'weak_password');
    consumeCode(phone, code, 'reset');
    const u = row(db, 'SELECT id FROM users WHERE phone = ?', [phone]);
    if (!u) throw new HttpError(404, '该手机号未注册', 'not_found');
    run(db, 'UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', [hashPassword(new_password), u.id]);
    return { ok: true };
  });

  app.post('/api/auth/phone/bind', { preHandler: guard(db) }, async (req) => {
    const { phone, code } = req.body || {};
    if (!/^1\d{10}$/.test(String(phone || ''))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
    const taken = row(db, 'SELECT id FROM users WHERE phone = ? AND id <> ?', [phone, req.user.id]);
    if (taken) throw new HttpError(409, '该手机号已被其他账号使用', 'phone_taken');
    consumeCode(phone, code, 'bind');
    run(db, 'UPDATE users SET phone = ? WHERE id = ?', [phone, req.user.id]);
    return { ok: true, phone };
  });

  app.post('/api/auth/learn-handoff/redeem', async (req) => {
    const { token } = req.body || {};
    const h = row(db, 'SELECT * FROM handoffs WHERE token = ?', [String(token || '')]);
    if (!h || h.used || new Date(h.expires_at).getTime() < Date.now()) throw new HttpError(401, '交接令牌无效或已过期', 'invalid_handoff');
    run(db, 'UPDATE handoffs SET used = 1 WHERE id = ?', [h.id]);
    const user = row(db, 'SELECT * FROM users WHERE id = ?', [h.user_id]);
    if (!user) throw new HttpError(401, '账号不存在', 'invalid_handoff');
    return { token: signToken(user), user: publicUser(user), meeting_id: h.meeting_id };
  });

  app.get('/api/auth/login-logs', { preHandler: guard(db) }, async (req) => {
    return { data: rows(db, 'SELECT * FROM login_logs WHERE user_id = ? ORDER BY id DESC LIMIT 50', [req.user.id]) };
  });
}
