// /api/auth/* 登录、会话、短信、交接令牌
import { rows, row, run, now, tx } from '../db.js';
import { guard, hashPassword, verifyPassword, issueToken, publicUser, randomCode, validNewPassword, sessionCapabilities, isUnsafeProductionPassword } from '../auth.js';
import { HttpError } from '../crud.js';
import { identityError, auditAction } from '../permissions.js';
import { registerSmsRoutes } from './sms.js';
import { demoAccountsEnabled } from '../demo-credentials.js';

const failures = new Map();


export default async function authRoutes(app, { db }) {
  app.get('/api/auth/demo-status',async (_req,reply)=>{
    reply.header('Cache-Control','no-store, max-age=0');
    return {data:{enabled:demoAccountsEnabled()}};
  });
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
    if (!user || typeof password!=='string' || !verifyPassword(password, user.password_hash)) {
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
    let issued;
    try {issued=issueToken(user);} catch(error) {
      if(error instanceof HttpError&&['account_expired','account_expiry_invalid'].includes(error.code)){
        logFail(error.message);
        return reply.code(403).send({error:{message:error.message,type:'permission_error',code:error.code}});
      }
      throw error;
    }
    failures.delete(key);
    run(db, 'UPDATE users SET last_login_at = ? WHERE id = ?', [now(), user.id]);
    run(db, 'INSERT INTO login_logs (user_id, phone, role, org_id, ip, ua, result, reason, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [user.id, phone, user.role, user.org_id, ip, ua, 'success', null, now()]);
    return {...issued,user:publicUser({...user,last_login_at:now()}),capabilities:sessionCapabilities(user)};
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

  registerSmsRoutes(app,db);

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
      const auth={scope:'meeting',meeting_id:m.id,class_id:m.class_id};
      let issued;
      try{issued=issueToken(user,auth);}catch(error){
        if(error instanceof HttpError&&['account_expired','account_expiry_invalid'].includes(error.code))throw invalid();
        throw error;
      }
      if (!run(db,'UPDATE handoffs SET used=1 WHERE id=? AND used=0',[h.id]).changes) throw invalid();
      run(db,'INSERT OR IGNORE INTO meeting_members(meeting_id,user_id,joined_at) VALUES(?,?,?)',[m.id,user.id,now()]);
      auditAction(db,{user},{action:'auth.handoff.redeem',target_type:'meeting',target_id:m.id});
      return {...issued,user:publicUser(user,auth),meeting_id:m.id,capabilities:sessionCapabilities(user,auth)};
    });
  });

  app.get('/api/auth/login-logs', { preHandler: guard(db) }, async (req) => {
    return { data: rows(db, 'SELECT * FROM login_logs WHERE user_id = ? ORDER BY id DESC LIMIT 50', [req.user.id]) };
  });
}
