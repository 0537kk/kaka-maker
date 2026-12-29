import {tx} from '../db.js';
import {guard,authRateDigest} from '../auth.js';
import {HttpError} from '../crud.js';
import {auditAction} from '../permissions.js';
import {loginRateGate,noteAuthFailure,noteAuthSuccess,authRateError} from '../login-rate-limit.js';
import {activeMfaAccount,mfaStatus,startMfaEnrollment,cancelMfaEnrollment,confirmMfaEnrollment,disableMfa,regenerateRecoveryCodes,
  verifyMfaFactor,validMfaChallenge,consumeMfaChallenge} from '../auth-mfa.js';
import {AUTH_BODY_LIMIT,MFA_FAILED,requireAuthHttps,validateAuthBody,currentAuthUser,sessionStage,recordAuthSession,reauthenticate,revokeIdentitySessions} from '../auth-session.js';

export function registerAuthMfaRoutes(app,db){
 const auth=guard(db),opts={onRequest:requireAuthHttps,preHandler:auth,logLevel:'silent',bodyLimit:AUTH_BODY_LIMIT};
 const admin=u=>['platform_admin','org_admin'].includes(u.role);
 const manage=user=>{
  if(!admin(user)&&!activeMfaAccount(db,user.id))throw new HttpError(403,'仅管理员可启用二次验证','forbidden');
 };
 const out=(reply,result)=>{
  if(result.wait)return authRateError(reply,result.wait);
  if(result.error)throw result.error;
  return result.data;
 };
 const audit=(req,action,detail={})=>auditAction(db,req,{action:'auth.mfa.'+action,target_type:'user',target_id:req.user.id,detail});
 app.get('/api/auth/mfa/status',opts,req=>{
  const u=currentAuthUser(db,req),s=mfaStatus(db,u);
  return {data:{...s,available:s.available&&(admin(u)||s.enabled)}};
 });
 app.post('/api/auth/mfa/verify',opts,(req,reply)=>{
  validateAuthBody(req.body,['type','code']);
  if(req.auth.scope!=='mfa_pending')throw MFA_FAILED();
  const result=tx(db,()=>{
   const user=currentAuthUser(db,req),active=activeMfaAccount(db,user.id);
   if(!active||!validMfaChallenge(db,user,req.auth.challenge))return {error:MFA_FAILED()};
   const rate=loginRateGate(db,{purpose:'mfa',ip:req.ip,account:String(user.id)},authRateDigest);
   if(rate.retryAfter)return {wait:rate.retryAfter};
   if(!verifyMfaFactor(db,active,req.body)){
    noteAuthFailure(db,rate);return {error:MFA_FAILED()};
   }
   if(!consumeMfaChallenge(db,user,req.auth.challenge))throw MFA_FAILED();
   const session=sessionStage(db,user,{mfaVerified:true});
   noteAuthSuccess(db,rate);
   recordAuthSession(db,user,session.auth_stage,req);
   audit(req,'verify');
   return {data:session};
  });
  return out(reply,result);
 });
 app.post('/api/auth/mfa/enroll/start',opts,(req,reply)=>{
  validateAuthBody(req.body,['current_password','factor'],['current_password']);
  return out(reply,tx(db,()=>{
   const user=currentAuthUser(db,req);manage(user);
   const proof=reauthenticate(db,req,user,req.body.current_password,req.body.factor);
   if(proof.wait||proof.error)return proof;
   return {data:{data:startMfaEnrollment(db,user)}};
  }));
 });
 app.post('/api/auth/mfa/enroll/confirm',opts,(req,reply)=>{
  validateAuthBody(req.body,['enrollment_id','code']);
  return out(reply,tx(db,()=>{
   const user=currentAuthUser(db,req);manage(user);
   const rate=loginRateGate(db,{purpose:'mfa',ip:req.ip,account:String(user.id)},authRateDigest);
   if(rate.retryAfter)return {wait:rate.retryAfter};
   const recovery_codes=confirmMfaEnrollment(db,user,req.body.enrollment_id,req.body.code);
   if(!recovery_codes){noteAuthFailure(db,rate);return {error:MFA_FAILED()};}
   noteAuthSuccess(db,rate);
   revokeIdentitySessions(db,user.id);audit(req,'enable',{enabled:true});
   return {data:{ok:true,requires_relogin:true,recovery_codes}};
  }));
 });
 app.post('/api/auth/mfa/enroll/cancel',opts,req=>{
  validateAuthBody(req.body,['enrollment_id']);
  return tx(db,()=>{const user=currentAuthUser(db,req);manage(user);cancelMfaEnrollment(db,user,req.body.enrollment_id);return {ok:true};});
 });
 const mutate=(action,fn)=>(req,reply)=>{
  validateAuthBody(req.body,['current_password','factor'],['current_password','factor']);
  return out(reply,tx(db,()=>{
   const user=currentAuthUser(db,req);
   if(!activeMfaAccount(db,user.id))throw new HttpError(409,'尚未启用二次验证','mfa_not_enabled');
   const proof=reauthenticate(db,req,user,req.body.current_password,req.body.factor);
   if(proof.wait||proof.error)return proof;
   const data=fn(user);
   revokeIdentitySessions(db,user.id);audit(req,action);
   return {data:{ok:true,requires_relogin:true,...data}};
  }));
 };
 app.post('/api/auth/mfa/disable',opts,mutate('disable',user=>{disableMfa(db,user.id);return {};}));
 app.post('/api/auth/mfa/recovery/regenerate',opts,mutate('regenerate',user=>({recovery_codes:regenerateRecoveryCodes(db,user.id)})));
 app.post('/api/auth/sessions/revoke-all',opts,(req,reply)=>{
  validateAuthBody(req.body,['current_password','factor'],['current_password']);
  return out(reply,tx(db,()=>{
   const user=currentAuthUser(db,req);
   const proof=reauthenticate(db,req,user,req.body.current_password,req.body.factor);
   if(proof.wait||proof.error)return proof;
   revokeIdentitySessions(db,user.id);
   auditAction(db,req,{action:'auth.sessions.revoke_all',target_type:'user',target_id:user.id});
   return {data:{ok:true,requires_relogin:true}};
  }));
 });
}
