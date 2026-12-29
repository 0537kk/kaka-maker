// Password reset and authenticated phone binding. All rate/attempt state is
// SQLite-backed; production responses never expose account existence or codes.
import {row,run,tx,insertRow} from '../db.js';
import {guard,verifyPassword,hashPassword,validNewPassword} from '../auth.js';
import {identityError,auditAction} from '../permissions.js';
import {retireAuthTickets} from '../auth-mfa.js';
import {HttpError} from '../crud.js';
import {smsConfig,publicSmsStatus,SMS_LIMITS,SMS_EXPIRES,smsDigest,smsOtpDigest,safeOtpEqual,randomOtp,randomChallenge,deliverTencentSms,sameSmsConfig} from '../sms-service.js';
const BODY_LIMIT=4096,PHONE=/^1\d{10}$/,CODE=/^\d{6}$/,CHALLENGE=/^[a-f0-9]{32}$/;
const DAY=86400000,MIN=60000;
const err=(status,message,code)=>new HttpError(status,message,code);
const invalidCode=()=>err(400,'验证码错误或已过期，请重新获取','invalid_code');
const available=()=>{const c=smsConfig();if(!c.configured)throw err(503,'短信服务未接入，请联系管理员','sms_unavailable');return c;};
const object=o=>o&&typeof o==='object'&&!Array.isArray(o);
function payload(b,allowed){if(!object(b)||Object.keys(b).some(k=>!allowed.includes(k)))throw err(400,'请求参数不合法','invalid_request');}
function phoneValue(v){if(typeof v!=='string'||!PHONE.test(v))throw err(400,'手机号格式不正确','invalid_phone');return v;}
function currentPassword(v){if(typeof v!=='string'||v.length<1||v.length>128)throw err(400,'请输入当前密码','invalid_password');return v;}
function challengeValue(v,required=false){if((v===undefined&&!required))return null;if(typeof v!=='string'||!CHALLENGE.test(v))throw invalidCode();return v;}
function phoneHash(c,phone){return smsDigest(c,'phone-v1',phone);}
function ipHash(c,req){return smsDigest(c,'ip-v1',String(req.ip||'unknown').slice(0,128));}
function rateError(reply,seconds){reply.header('Retry-After',String(Math.max(1,Math.ceil(seconds))));throw err(429,'请求过于频繁，请稍后再试','sms_rate_limit');}
function rate(db,table,where,args,window,limit,at){
 const v=row(db,'SELECT COUNT(*) AS n, MIN(created_ms) AS oldest FROM '+table+' WHERE created_ms>?'+where,[at-window,...args]);
 return Number(v.n)>=limit?Math.max(1,Math.ceil((Number(v.oldest)+window-at)/1000)):0;
}
function sendWait(db,p,i,at){
 return Math.max(
  rate(db,'sms_challenges',' AND phone_digest=?',[p],MIN,1,at),
  rate(db,'sms_challenges',' AND phone_digest=?',[p],DAY,SMS_LIMITS.phone_per_day,at),
  rate(db,'sms_challenges',' AND ip_digest=?',[i],10*MIN,SMS_LIMITS.ip_per_10_minutes,at),
  rate(db,'sms_challenges',' AND ip_digest=?',[i],DAY,SMS_LIMITS.ip_per_day,at),
  rate(db,'sms_challenges','',[],MIN,SMS_LIMITS.global_per_minute,at),
  rate(db,'sms_challenges','',[],DAY,SMS_LIMITS.global_per_day,at));
}
function verifyWait(db,p,i,at){
 return Math.max(rate(db,'sms_verify_events',' AND phone_digest=?',[p],10*MIN,20,at),rate(db,'sms_verify_events',' AND ip_digest=?',[i],10*MIN,50,at),rate(db,'sms_verify_events','',[],MIN,600,at),rate(db,'sms_verify_events','',[],DAY,5000,at));
}
function currentAccount(db,req){
 const u=req.user&&row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);
 if(!u||req.auth?.scope==='meeting'||req.auth.exp<=Math.floor(Date.now()/1000)||u.role!==req.auth.role||u.org_id!==req.auth.org||Number(u.token_version||0)!==req.auth.tv||identityError(db,u))return null;
 return u;
}
function challengeAccount(db,config,c){
 if(c?.account_id==null)return null;
 const u=row(db,'SELECT * FROM users WHERE id=?',[c.account_id]);
 if(!u||identityError(db,u)||Number(u.token_version||0)!==c.account_tv||phoneHash(config,u.phone)!==c.account_phone_digest)return null;
 if(c.purpose==='reset'&&c.phone_digest!==c.account_phone_digest)return null;
 return u;
}
function invalidate(db,id,status,at=Date.now()){run(db,'UPDATE sms_challenges SET status=?,code_digest=NULL,updated_ms=? WHERE id=?',[status,at,id]);}
function expireOld(db,at){
 run(db,"UPDATE sms_challenges SET status='expired',code_digest=NULL,updated_ms=? WHERE status IN ('pending','sent') AND expires_ms<=?",[at,at]);
}
export function registerSmsRoutes(app,db){
 const auth=guard(db),tasks=new Set();
 app.addHook('onClose',async()=>{await Promise.allSettled([...tasks]);});
 app.get('/api/auth/sms/status',{logLevel:'silent'},async(_req,reply)=>{reply.header('Cache-Control','no-store');return {data:publicSmsStatus()};});
 app.get('/api/admin/sms/status',{preHandler:guard(db,['platform_admin'],'platform.manage'),logLevel:'silent'},async(_req,reply)=>{reply.header('Cache-Control','no-store');return {data:publicSmsStatus(true)};});

 function queueDelivery(config,challenge,phone,code){
  // Respond to public reset uniformly; provider timing/status must not expose
  // registered numbers. A durable pending challenge never auto-retries across
  // process interruption; only confirmed provider success enables consumption.
  let task;
  task=new Promise(resolve=>setImmediate(resolve)).then(async()=>{
   let ok=false;
   try{
    const current= smsConfig(),rec=row(db,'SELECT * FROM sms_challenges WHERE id=?',[challenge.id]);
    if(rec?.status==='pending'&&rec.expires_ms>Date.now()&&sameSmsConfig(config,current)&&challengeAccount(db,config,rec)){
     if(rec.purpose!=='bind'||!row(db,'SELECT id FROM users WHERE phone=?',[phone]))ok=await deliverTencentSms(config,phone,code,rec.purpose);
    }
   }catch{/* do not log provider/phone/code */}
   try{
    const at=Date.now();
    tx(db,()=>{
     const rec=row(db,'SELECT * FROM sms_challenges WHERE id=?',[challenge.id]);
     if(rec?.status!=='pending')return;
     if(ok&&rec.expires_ms>at&&sameSmsConfig(config,smsConfig())&&challengeAccount(db,config,rec))run(db,"UPDATE sms_challenges SET status='sent',updated_ms=? WHERE id=? AND status='pending'",[at,rec.id]);
     else invalidate(db,rec.id,rec.expires_ms<=at?'expired':'failed',at);
    });
   }catch{/* pending stays unusable on DB failure, never resend */}
  }).finally(()=>tasks.delete(task));
  tasks.add(task);
 }

 app.post('/api/auth/sms/send',{bodyLimit:BODY_LIMIT,logLevel:'silent',preHandler:async(req,reply)=>{if(req.body?.purpose==='bind')return auth(req,reply);}},async(req,reply)=>{
  reply.header('Cache-Control','no-store');const config=available(),b=req.body;
  payload(b,['phone','purpose','current_password']);
  if(!['reset','bind'].includes(b.purpose))throw err(400,'不支持的验证码用途（密码登录不使用短信）','invalid_purpose');
  if(b.purpose==='reset'&&Object.hasOwn(b,'current_password'))throw err(400,'请求参数不合法','invalid_request');
  const phone=phoneValue(b.phone),p=phoneHash(config,phone),i=ipHash(config,req),at=Date.now();
  const pw=b.purpose==='bind'?currentPassword(b.current_password):null,code=randomOtp(),id=randomChallenge();
  const result=tx(db,()=>{
   const wait=sendWait(db,p,i,at);if(wait)return {wait};
   expireOld(db,at);
   let u,error=null;
   if(b.purpose==='reset'){
    u=row(db,'SELECT * FROM users WHERE phone=?',[phone]);if(identityError(db,u))u=null;
   }else{
    u=currentAccount(db,req);
    if(!u)error=err(401,'登录状态已失效，请重新登录','session_revoked');
    else if(!verifyPassword(pw,u.password_hash))error=err(400,'当前密码不正确','invalid_password');
    else if(u.phone===phone||row(db,'SELECT id FROM users WHERE phone=?',[phone]))error=err(409,'请输入未被其他账号使用的新手机号','phone_taken');
   }
   const record={challenge_id:id,phone_digest:p,ip_digest:i,purpose:b.purpose,account_id:u?.id??null,account_tv:u?Number(u.token_version||0):null,account_phone_digest:u?phoneHash(config,u.phone):null,mode:config.mode,code_digest:null,status:error?'failed':!u?'suppressed':config.mode==='dev'?'sent':'pending',attempts:0,created_ms:at,updated_ms:at,expires_ms:at+SMS_EXPIRES*1000};
   if(!error&&u){
    // Supersede only this specific account/purpose/phone's outstanding codes.
    run(db,"UPDATE sms_challenges SET status='superseded',code_digest=NULL,updated_ms=? WHERE phone_digest=? AND purpose=? AND account_id=? AND status IN ('pending','sent')",[at,p,b.purpose,u.id]);
    record.code_digest=smsOtpDigest(config,record,code);
   }
   record.id=insertRow(db,'sms_challenges',record);return {record,error};
  });
  if(result.wait)rateError(reply,result.wait);
  if(result.error)throw result.error;
  if(result.record.status==='pending')queueDelivery(config,result.record,phone,code);
  return {ok:true,mode:config.mode,delivery:config.development?'dev':'accepted',development:config.development,challenge_id:id,expires_in:SMS_EXPIRES,retry_after:SMS_LIMITS.phone_interval_seconds,...(config.development?{dev_code:code}:{})};
 });

 function consume(req,reply,purpose){
  reply.header('Cache-Control','no-store');
  const config=available(),b=req.body,isBind=purpose==='bind';
  payload(b,isBind?['phone','code','current_password','challenge_id']:['phone','code','new_password','challenge_id']);
  const phone=phoneValue(b.phone),id=challengeValue(b.challenge_id,isBind);
  if(typeof b.code!=='string'||!CODE.test(b.code))throw invalidCode();
  const pw=isBind?currentPassword(b.current_password):null;
  if(!isBind&&!validNewPassword(b.new_password))throw err(400,'新密码不符合长度或强度要求','weak_password');
  const at=Date.now(),p=phoneHash(config,phone),i=ipHash(config,req);
  const result=tx(db,()=>{
   const wait=verifyWait(db,p,i,at);if(wait)return {wait};
   // Persist attempts even when verification fails. Return error as data so a
   // thrown exception outside this transaction cannot roll the limiter back.
   run(db,'DELETE FROM sms_verify_events WHERE created_ms<?',[at-2*DAY]);
   insertRow(db,'sms_verify_events',{phone_digest:p,ip_digest:i,created_ms:at});
   expireOld(db,at);
   const rec=id?row(db,'SELECT * FROM sms_challenges WHERE challenge_id=? AND phone_digest=? AND purpose=? AND mode=?',[id,p,purpose,config.mode]):
    row(db,'SELECT * FROM sms_challenges WHERE phone_digest=? AND purpose=? AND mode=? ORDER BY created_ms DESC,id DESC LIMIT 1',[p,purpose,config.mode]);
   const dummy={challenge_id:id||'0'.repeat(32),phone_digest:p,purpose,account_id:null,account_tv:null,account_phone_digest:null,mode:config.mode};
   const equal=safeOtpEqual(rec?.code_digest,smsOtpDigest(config,rec||dummy,b.code));
   let actor=null;
   if(isBind){
    actor=currentAccount(db,req);
    if(!actor)return {error:err(401,'登录状态已失效，请重新登录','session_revoked')};
    if(!verifyPassword(pw,actor.password_hash))return {error:err(400,'当前密码不正确','invalid_password')};
    if(!rec||rec.account_id!==actor.id)return {error:invalidCode()};
   }
   if(!rec||rec.status!=='sent'||rec.expires_ms<=at||rec.attempts>=SMS_LIMITS.attempts_per_code||!rec.code_digest)return {error:invalidCode()};
   const u=challengeAccount(db,config,rec);
   if(!u||(isBind?u.id!==actor.id:u.phone!==phone)){invalidate(db,rec.id,'superseded',at);return {error:invalidCode()};}
   if(!equal){
    const attempts=rec.attempts+1,locked=attempts>=SMS_LIMITS.attempts_per_code;
    run(db,'UPDATE sms_challenges SET attempts=?,status=?,code_digest=?,updated_ms=? WHERE id=? AND status=?',[attempts,locked?'locked':'sent',locked?null:rec.code_digest,at,rec.id,'sent']);
    return {error:invalidCode()};
   }
   if(isBind&&(u.phone===phone||row(db,'SELECT id FROM users WHERE phone=? AND id<>?',[phone,u.id]))){
    invalidate(db,rec.id,'superseded',at);return {error:err(409,'该手机号已被其他账号使用，请重新获取验证码','phone_taken')};
   }
   // Consume exactly once in the same transaction as credential mutation.
   const changed=run(db,"UPDATE sms_challenges SET status='used',code_digest=NULL,updated_ms=? WHERE id=? AND status='sent'",[at,rec.id]);
   if(!changed.changes)return {error:invalidCode()};
   if(isBind){
    run(db,'UPDATE users SET phone=?,token_version=token_version+1 WHERE id=?',[phone,u.id]);
    auditAction(db,{user:u},{action:'auth.phone.bind',target_type:'user',target_id:u.id});
   }else{
    run(db,'UPDATE users SET password_hash=?,must_change_password=0,token_version=token_version+1 WHERE id=?',[hashPassword(b.new_password),u.id]);
    auditAction(db,{user:u},{action:'auth.password.reset',target_type:'user',target_id:u.id});
   }
   retireAuthTickets(db,u.id);
   // A successful password/phone mutation invalidates all earlier challenges
   // for the account, including another purpose or recipient.
   run(db,"UPDATE sms_challenges SET status='superseded',code_digest=NULL,updated_ms=? WHERE account_id=? AND status IN ('pending','sent')",[at,u.id]);
   return {success:true};
  });
  if(result.wait)rateError(reply,result.wait);
  if(result.error)throw result.error;
  return {ok:true,requires_relogin:true,...(isBind?{phone}:{})};
 }
 app.post('/api/auth/password/reset',{bodyLimit:BODY_LIMIT,logLevel:'silent'},async(req,reply)=>consume(req,reply,'reset'));
 app.post('/api/auth/phone/bind',{preHandler:auth,bodyLimit:BODY_LIMIT,logLevel:'silent'},async(req,reply)=>consume(req,reply,'bind'));
}
