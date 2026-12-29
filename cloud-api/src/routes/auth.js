// /api/auth/* 登录、会话、短信、交接令牌
import { rows, row, run, now, tx } from '../db.js';
import { guard, hashPassword, verifyLoginPassword, issueToken, publicUser, validNewPassword, sessionCapabilities, isUnsafeProductionPassword,authRateDigest,mustChangePassword } from '../auth.js';
import { HttpError } from '../crud.js';
import { identityError, auditAction } from '../permissions.js';
import { registerSmsRoutes } from './sms.js';
import { demoAccountsEnabled } from '../demo-credentials.js';
import {activeMfaAccount,retireAuthTickets,consumeMfaChallenge} from '../auth-mfa.js';
import {loginRateGate,noteAuthFailure,noteAuthSuccess,authRateError} from '../login-rate-limit.js';
import {AUTH_BODY_LIMIT,validateAuthBody,currentAuthUser,sessionStage,recordAuthSession,reauthenticate,revokeIdentitySessions} from '../auth-session.js';
import {registerAuthMfaRoutes} from './auth-mfa.js';

export default async function authRoutes(app, { db }) {
  app.get('/api/auth/demo-status',async (_req,reply)=>{
    reply.header('Cache-Control','no-store, max-age=0');
    return {data:{enabled:demoAccountsEnabled()}};
  });
  app.post('/api/auth/login',{bodyLimit:AUTH_BODY_LIMIT,logLevel:'silent'},async (req,reply)=>{
    reply.header('Cache-Control','no-store, max-age=0');
    const b=req.body,okBody=Boolean(b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).length===2&&Object.hasOwn(b,'account')&&Object.hasOwn(b,'password'));
    const raw=okBody&&typeof b.account==='string'&&b.account.length<=32?b.account.trim():'';
    const phone=/^1[0-9]{10}$/.test(raw)?raw:null;
    const password=okBody?b.password:undefined;
    const result=tx(db,()=>{
      const gate=loginRateGate(db,{ip:req.ip,account:phone||'invalid'},authRateDigest);
      if(gate.retryAfter)return {wait:gate.retryAfter};
      const user=phone?row(db,'SELECT * FROM users WHERE phone=?',[phone]):null;
      const failure=(status,code,message)=>{
        noteAuthFailure(db,gate);
        // Preserve actual account audit history, not attacker-controlled phone
        // strings. The new limiter table contains keyed digests only.
        run(db,'INSERT INTO login_logs(user_id,phone,role,org_id,ip,ua,result,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
          [user?.id??null,user?.phone??null,user?.role??null,user?.org_id??null,String(req.ip||'unknown').slice(0,128),String(req.headers['user-agent']||'').slice(0,200),'failed',message,now()]);
        return {status,error:{message,type:status===401?'authentication_error':'permission_error',code}};
      };
      if(!verifyLoginPassword(password,user))return failure(401,'invalid_credentials','账号或密码错误');
      if(process.env.NODE_ENV==='production'&&isUnsafeProductionPassword(password))
        return failure(403,'unsafe_password','当前口令不可用于正式环境，请联系管理员安全重置后登录');
      const identity=identityError(db,user);
      if(identity)return failure(403,identity.code,identity.message);
      if(![0,1].includes(user.must_change_password))return failure(403,'credential_state_invalid','账号安全状态异常，请联系管理员');
      if(activeMfaAccount(db,user.id)&&process.env.NODE_ENV==='production'&&req.protocol!=='https')
        return failure(403,'auth_https_required','管理员安全验证需要 HTTPS');
      let session;
      try{session=sessionStage(db,user);}catch(e){
        if(e instanceof HttpError&&[403,503].includes(e.statusCode))return failure(e.statusCode,e.code,e.message);
        throw e;
      }
      noteAuthSuccess(db,gate);
      recordAuthSession(db,user,session.auth_stage,req);
      return {session};
    });
    if(result.wait)return authRateError(reply,result.wait);
    if(result.error)return reply.code(result.status).send({error:result.error});
    return result.session;
  });

  app.get('/api/auth/me', { preHandler: guard(db) }, async (req) => {
    const org = req.user.org_id ? row(db, 'SELECT id, name, code, status, plan, balance_points, seats_teacher, seats_student, region, contract_end FROM orgs WHERE id = ?', [req.user.org_id]) : null;
    const policy = req.user.org_id ? row(db, 'SELECT * FROM account_policies WHERE org_id = ?', [req.user.org_id]) : null;
    return { user: publicUser(req.user,req.auth), org, policy: policy || null, capabilities: sessionCapabilities(req.user,req.auth) };
  });

  app.post('/api/auth/logout', { preHandler: guard(db) }, async (req) => {
    tx(db,()=>{
      const user=currentAuthUser(db,req);
      // Cancelling a pending second factor removes only that ticket; it must
      // not log out other authenticated sessions of the same account.
      if(req.auth.scope==='mfa_pending'){consumeMfaChallenge(db,user,req.auth.challenge);return;}
      revokeIdentitySessions(db,user.id);
      auditAction(db,req,{action:'auth.logout',target_type:'user',target_id:user.id});
    });
    return {ok:true};
  });

  app.post('/api/auth/password/change',{preHandler:guard(db),bodyLimit:AUTH_BODY_LIMIT,logLevel:'silent'},async(req,reply)=>{
    reply.header('Cache-Control','no-store, max-age=0');
    validateAuthBody(req.body,['old_password','new_password','factor'],['old_password','new_password']);
    const {old_password,new_password,factor}=req.body;
    if(!validNewPassword(new_password)||new_password===old_password)throw new HttpError(400,'新密码须符合安全要求且与原密码不同','weak_password');
    const result=tx(db,()=>{
      const u=currentAuthUser(db,req);
      // A freshly MFA-verified password-change challenge is an already
      // confirmed second factor. Ordinary MFA sessions require a fresh one.
      const proof=reauthenticate(db,req,u,old_password,factor,{freshMfa:req.auth.scope!=='password_change'});
      if(proof.wait||proof.error)return proof;
      run(db,'UPDATE users SET password_hash=?,must_change_password=0 WHERE id=?',[hashPassword(new_password),u.id]);
      revokeIdentitySessions(db,u.id);
      run(db,"UPDATE sms_challenges SET status='superseded',code_digest=NULL,updated_ms=? WHERE account_id=? AND status IN ('pending','sent')",[Date.now(),u.id]);
      auditAction(db,req,{action:'auth.password.change',target_type:'user',target_id:u.id});
      return {};
    });
    if(result.wait)return authRateError(reply,result.wait);
    if(result.error)throw result.error;
    return {ok:true,requires_relogin:true};
  });

  registerSmsRoutes(app,db);
  registerAuthMfaRoutes(app,db);

  app.post('/api/auth/learn-handoff/redeem', async (req) => {
    const { token } = req.body || {};
    return tx(db,()=>{
      const h = row(db, 'SELECT * FROM handoffs WHERE token = ?', [String(token || '')]);
      const invalid = () => new HttpError(401,'交接令牌无效或已过期','invalid_handoff');
      if (!h || h.used || !Number.isFinite(Date.parse(h.expires_at)) || Date.parse(h.expires_at)<=Date.now() || h.issued_by==null || h.user_token_version==null) throw invalid();
      const user = row(db,'SELECT * FROM users WHERE id=?',[h.user_id]);
      const issuer = row(db,'SELECT * FROM users WHERE id=?',[h.issued_by]);
      if (identityError(db,user) || identityError(db,issuer) || mustChangePassword(user) || mustChangePassword(issuer) || activeMfaAccount(db,user.id) || user.role!=='student' || Number(user.token_version||0)!==Number(h.user_token_version) ||
          Number(user.org_id)!==Number(issuer.org_id) || !['org_admin','teacher'].includes(issuer.role)) throw invalid();
      const m = row(db,'SELECT m.*,c.teacher_id,c.status AS class_status,c.org_id AS class_org FROM meetings m JOIN classes c ON c.id=m.class_id WHERE m.id=? AND m.org_id=?',[h.meeting_id,user.org_id]);
      if (!m || m.state!=='live' || m.class_status!=='active' || Number(m.class_org)!==Number(user.org_id) ||
          (issuer.role==='teacher' && Number(m.teacher_id)!==Number(issuer.id)) ||
          !row(db,'SELECT 1 AS ok FROM class_members WHERE class_id=? AND user_id=?',[m.class_id,user.id])) throw invalid();
      const auth={scope:'meeting',meeting_id:m.id,class_id:m.class_id};
      let issued;
      try{issued=issueToken(user,{meeting_id:auth.meeting_id,class_id:auth.class_id});}catch(error){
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
