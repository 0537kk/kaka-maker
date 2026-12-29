// /api/auth/* 登录、会话、短信、交接令牌
import { rows, row, run, now, tx } from '../db.js';
import { guard, hashPassword, verifyPassword, signToken, publicUser, randomCode, TOKEN_TTL_SECONDS, validNewPassword, sessionCapabilities, isUnsafeProductionPassword } from '../auth.js';
import { HttpError } from '../crud.js';
import { identityError, auditAction } from '../permissions.js';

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
    if (process.env.NODE_ENV === 'production' && isUnsafeProductionPassword(password)) {
      logFail('演示或默认口令不可用于正式环境');
      return reply.code(403).send({error:{message:'当前口令不可用于正式环境，请联系管理员安全重置后登录',type:'permission_error',code:'unsafe_password'}});
    }
    const invalidIdentity = identityError(db,user);
    if (invalidIdentity) {
      logFail(invalidIdentity.message);
      return reply.code(403).send({error:{...invalidIdentity,type:'permission_error'}});
    }
    failures.delete(key);
    run(db, 'UPDATE users SET last_login_at = ? WHERE id = ?', [now(), user.id]);
    run(db, 'INSERT INTO login_logs (user_id, phone, role, org_id, ip, ua, result, reason, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [user.id, phone, user.role, user.org_id, ip, ua, 'success', null, now()]);
    const token = signToken(user);
    return { token, expires_in: TOKEN_TTL_SECONDS, user: publicUser({ ...user, last_login_at: now() }), capabilities: sessionCapabilities(user) };
  });

  app.get('/api/auth/me', { preHandler: guard(db) }, async (req) => {
    const org = req.user.org_id ? row(db, 'SELECT id, name, code, status, plan, balance_points, seats_teacher, seats_student, region, contract_end FROM orgs WHERE id = ?', [req.user.org_id]) : null;
    const policy = req.user.org_id ? row(db, 'SELECT * FROM account_policies WHERE org_id = ?', [req.user.org_id]) : null;
    return { user: publicUser(req.user,req.auth), org, policy: policy || null, capabilities: sessionCapabilities(req.user,req.auth) };
  });

  app.post('/api/auth/logout', { preHandler: guard(db) }, async (req) => {
    tx(db,()=>{
      run(db,'UPDATE users SET token_version=token_version+1 WHERE id=?',[req.user.id]);
      auditAction(db,req,{action:'auth.logout',target_type:'user',target_id:req.user.id});
    });
    return {ok:true};
  });

  app.post('/api/auth/password/change', { preHandler: guard(db) }, async (req) => {
    const { old_password, new_password } = req.body || {};
    if (!verifyPassword(String(old_password || ''), req.user.password_hash)) throw new HttpError(400, '当前密码不正确', 'invalid_password');
    if (!validNewPassword(new_password)) throw new HttpError(400, '新密码不符合长度或强度要求', 'weak_password');
    tx(db,()=>{
      run(db, 'UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', [hashPassword(new_password), req.user.id]);
      auditAction(db,req,{action:'auth.password.change',target_type:'user',target_id:req.user.id});
    });
    return { ok: true, requires_relogin: true };
  });

  app.post('/api/auth/sms/send', async (req) => {
    const { phone, purpose = 'bind' } = req.body || {};
    if (process.env.NODE_ENV === 'production') throw new HttpError(503,'短信服务未接入，请联系管理员','sms_unavailable');
    if (!/^1\d{10}$/.test(String(phone || ''))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
    if (!SMS_PURPOSES.has(purpose)) throw new HttpError(400, '不支持的验证码用途', 'invalid_purpose');
    if (purpose === 'reset') {
      const u = row(db, 'SELECT id FROM users WHERE phone = ?', [phone]);
      if (!u) throw new HttpError(404, '该手机号未注册', 'not_found');
    }
    const recent = row(db, "SELECT id FROM sms_codes WHERE phone = ? AND created_at > datetime('now','-60 seconds') LIMIT 1",[phone]);
    if (recent) throw new HttpError(429,'发送过于频繁，请稍后再试','sms_rate_limit');
    const code = randomCode(6);
    const expires = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    run(db, 'INSERT INTO sms_codes (phone, code, purpose, expires_at, used, created_at) VALUES (?,?,?,?,0,?)', [phone, code, purpose, expires, now()]);
    const mode = row(db, "SELECT value_json FROM platform_settings WHERE key = 'sms.mode'")?.value_json || '"dev"';
    // 开发/演示环境不真实发送短信，验证码随响应返回（上线需接入短信服务并关闭 dev_code 回显）
    return { ok: true, mode: JSON.parse(mode), dev_code: code, expires_in: 300 };
  });

  const consumeCode = (phone, code, purpose) => {
    if (process.env.NODE_ENV === 'production') throw new HttpError(503,'短信服务未接入，请联系管理员','sms_unavailable');
    const rec = row(db, 'SELECT * FROM sms_codes WHERE phone = ? AND purpose = ? AND used = 0 ORDER BY id DESC LIMIT 1', [phone, purpose]);
    if (!rec || rec.code !== String(code || '') || new Date(rec.expires_at).getTime() < Date.now()) {
      throw new HttpError(400, '验证码错误或已过期', 'invalid_code');
    }
    if (!run(db, 'UPDATE sms_codes SET used = 1 WHERE id = ? AND used = 0', [rec.id]).changes) throw new HttpError(400,'验证码已使用','invalid_code');
  };

  app.post('/api/auth/password/reset', async (req) => {
    const { phone, code, new_password } = req.body || {};
    if (!validNewPassword(new_password)) throw new HttpError(400, '新密码不符合长度或强度要求', 'weak_password');
    tx(db,()=>{
      consumeCode(phone, code, 'reset');
      const u = row(db, 'SELECT * FROM users WHERE phone = ?', [phone]);
      if (!u) throw new HttpError(404, '该手机号未注册', 'not_found');
      const invalid = identityError(db,u); if (invalid) throw new HttpError(403,invalid.message,invalid.code);
      run(db, 'UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', [hashPassword(new_password), u.id]);
      auditAction(db,{user:u},{action:'auth.password.reset',target_type:'user',target_id:u.id});
    });
    return { ok: true };
  });

  app.post('/api/auth/phone/bind', { preHandler: guard(db) }, async (req) => {
    const { phone, code } = req.body || {};
    if (!/^1\d{10}$/.test(String(phone || ''))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
    const taken = row(db, 'SELECT id FROM users WHERE phone = ? AND id <> ?', [phone, req.user.id]);
    if (taken) throw new HttpError(409, '该手机号已被其他账号使用', 'phone_taken');
    tx(db,()=>{
      consumeCode(phone, code, 'bind');
      run(db, 'UPDATE users SET phone = ?, token_version=token_version+1 WHERE id = ?', [phone, req.user.id]);
      auditAction(db,req,{action:'auth.phone.bind',target_type:'user',target_id:req.user.id});
    });
    return { ok: true, phone };
  });

  app.post('/api/auth/learn-handoff/redeem', async (req) => {
    const { token } = req.body || {};
    return tx(db,()=>{
      const h = row(db, 'SELECT * FROM handoffs WHERE token = ?', [String(token || '')]);
      const invalid = () => new HttpError(401,'交接令牌无效或已过期','invalid_handoff');
      if (!h || h.used || !Number.isFinite(Date.parse(h.expires_at)) || Date.parse(h.expires_at)<=Date.now() || h.issued_by==null || h.user_token_version==null) throw invalid();
      const user = row(db,'SELECT * FROM users WHERE id=?',[h.user_id]);
      const issuer = row(db,'SELECT * FROM users WHERE id=?',[h.issued_by]);
      if (identityError(db,user) || identityError(db,issuer) || user.role!=='student' || Number(user.token_version||0)!==Number(h.user_token_version) ||
          Number(user.org_id)!==Number(issuer.org_id) || !['org_admin','teacher'].includes(issuer.role)) throw invalid();
      const m = row(db,'SELECT m.*,c.teacher_id,c.status AS class_status,c.org_id AS class_org FROM meetings m JOIN classes c ON c.id=m.class_id WHERE m.id=? AND m.org_id=?',[h.meeting_id,user.org_id]);
      if (!m || m.state!=='live' || m.class_status!=='active' || Number(m.class_org)!==Number(user.org_id) ||
          (issuer.role==='teacher' && Number(m.teacher_id)!==Number(issuer.id)) ||
          !row(db,'SELECT 1 AS ok FROM class_members WHERE class_id=? AND user_id=?',[m.class_id,user.id])) throw invalid();
      if (!run(db,'UPDATE handoffs SET used=1 WHERE id=? AND used=0',[h.id]).changes) throw invalid();
      run(db,'INSERT OR IGNORE INTO meeting_members(meeting_id,user_id,joined_at) VALUES(?,?,?)',[m.id,user.id,now()]);
      auditAction(db,{user},{action:'auth.handoff.redeem',target_type:'meeting',target_id:m.id});
      const auth={scope:'meeting',meeting_id:m.id,class_id:m.class_id};
      return {token:signToken(user,auth),user:publicUser(user,auth),meeting_id:m.id,capabilities:sessionCapabilities(user,auth)};
    });
  });

  app.get('/api/auth/login-logs', { preHandler: guard(db) }, async (req) => {
    return { data: rows(db, 'SELECT * FROM login_logs WHERE user_id = ? ORDER BY id DESC LIMIT 50', [req.user.id]) };
  });
}
