// Shared login-stage issuance and credential reauthentication. Mutations run
// inside the caller's transaction.
import {row,run,now} from './db.js';
import {HttpError} from './crud.js';
import {issueToken,verifyToken,publicUser,sessionCapabilities,mustChangePassword,verifyLoginPassword,authRateDigest} from './auth.js';
import {identityError} from './permissions.js';
import {activeMfaAccount,mfaReady,randomMfaTicket,storeMfaChallenge,verifyMfaFactor,retireAuthTickets} from './auth-mfa.js';
import {loginRateGate,noteAuthFailure,noteAuthSuccess} from './login-rate-limit.js';
export const AUTH_BODY_LIMIT=4096;
export const MFA_FAILED=()=>new HttpError(401,'二次验证失败，请重新确认','mfa_verification_failed');

export async function requireAuthHttps(req,reply){
 reply.header('Cache-Control','no-store, max-age=0');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https')
  return reply.code(403).send({error:{message:'管理员安全验证需要 HTTPS',code:'auth_https_required'}});
}
export function validateAuthBody(body,fields,required=fields){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!fields.includes(k))||required.some(k=>!Object.hasOwn(body,k)))
  throw new HttpError(400,'认证请求参数不合法','invalid_request');
}
export function currentAuthUser(db,req){
 const user=req.user&&row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);
 if(!user||user.role!==req.user.role||user.org_id!==req.user.org_id||Number(user.token_version||0)!==req.auth.tv||
    req.auth.exp<=Math.floor(Date.now()/1000)||identityError(db,user))throw new HttpError(401,'登录状态已失效','session_revoked');
 return user;
}
export function sessionStage(db,user,{mfaVerified=false}={}){
 const active=activeMfaAccount(db,user.id);
 user.mfa_enabled=Boolean(active);
 let stage='authenticated',scope,challenge;
 if(active&&!mfaReady(active))throw new HttpError(503,'管理员二次验证密钥暂不可用，请联系维护负责人','mfa_unavailable');
 if(active&&!mfaVerified){stage='mfa_required';scope='mfa_pending';challenge=randomMfaTicket();}
 else if(mustChangePassword(user)){stage='password_change_required';scope='password_change';}
 const issued=issueToken(user,{scope,challenge,mfa_verified:!!active&&mfaVerified});
 if(challenge){
  const claims=verifyToken(issued.token);
  if(!claims)throw new HttpError(403,'账号有效期即将到期，请联系管理员','account_expired');
  storeMfaChallenge(db,user,challenge,claims.exp*1000);
 }
 const auth={scope};
 return {...issued,user:publicUser(stage==='authenticated'?{...user,last_login_at:now()}:user,auth),capabilities:sessionCapabilities(user,auth),auth_stage:stage,
   requires_password_change:stage==='password_change_required',requires_mfa:stage==='mfa_required'};
}
export function recordAuthSession(db,user,stage,req){
 const authenticated=stage==='authenticated';
 if(authenticated)run(db,'UPDATE users SET last_login_at=? WHERE id=?',[now(),user.id]);
 run(db,'INSERT INTO login_logs(user_id,phone,role,org_id,ip,ua,result,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
  [user.id,user.phone,user.role,user.org_id,String(req.ip||'unknown').slice(0,128),String(req.headers['user-agent']||'').slice(0,200),authenticated?'success':'challenge',authenticated?null:stage,now()]);
}
export function reauthenticate(db,req,user,password,factor,{freshMfa=true}={}){
 const gate=loginRateGate(db,{purpose:'reauth',ip:req.ip,account:String(user.id)},authRateDigest);
 if(gate.retryAfter)return {wait:gate.retryAfter};
 if(!verifyLoginPassword(password,user)){
  noteAuthFailure(db,gate);return {error:new HttpError(400,'当前密码不正确','invalid_password')};
 }
 const account=activeMfaAccount(db,user.id);
 if(account&&freshMfa&&!verifyMfaFactor(db,account,factor)){
  noteAuthFailure(db,gate);return {error:MFA_FAILED()};
 }
 if((!account||!freshMfa)&&factor!==undefined){
  noteAuthFailure(db,gate);return {error:new HttpError(400,'当前操作无需另行提供二次验证码','invalid_request')};
 }
 noteAuthSuccess(db,gate);return {};
}
export function revokeIdentitySessions(db,id){
 run(db,'UPDATE users SET token_version=COALESCE(token_version,0)+1 WHERE id=?',[id]);
 retireAuthTickets(db,id);
}
