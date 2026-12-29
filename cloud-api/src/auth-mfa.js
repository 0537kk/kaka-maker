import crypto from 'node:crypto';
import {row,rows,run,insertRow} from './db.js';
import {HttpError} from './crud.js';

const ALPHABET='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TTL=10*60*1000,TICKET_CAP=30000,SETUP_CAP=10000,RECOVERY_COUNT=8;
const TOKEN=/^[A-Za-z0-9_-]{43}$/,RECOVERY=/^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){3}$/;
const bad=()=>new HttpError(401,'二次验证失败，请重新确认','mfa_verification_failed');
const unavailable=()=>new HttpError(503,'管理员二次验证密钥暂不可用，请联系维护负责人','mfa_unavailable');
export function mfaAvailable(){
 const k=process.env.KAKA_AUTH_MFA_KEY;
 return typeof k==='string'&&k.length>=32&&k.length<=1024&&Buffer.byteLength(k,'utf8')>=32&&
  k.trim()===k&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(k)&&k!==process.env.KAKA_JWT_SECRET&&k!==process.env.KAKA_AI_ENC_KEY&&k!=='kaka-dev-secret-change-in-production';
}
function domainKey(purpose){
 if(!mfaAvailable())throw unavailable();
 return crypto.createHmac('sha256',process.env.KAKA_AUTH_MFA_KEY).update('kaka-auth-mfa-v1\0'+purpose).digest();
}
function encode32(bytes){
 let bits=0,accumulator=0,text='';
 for(const b of bytes){accumulator=(accumulator<<8)|b;bits+=8;while(bits>=5){bits-=5;text+=ALPHABET[(accumulator>>bits)&31];}}
 if(bits)text+=ALPHABET[(accumulator<<(5-bits))&31];
 return text;
}
function seal(bytes,id){
 const key=domainKey('totp-encryption'),iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
 cipher.setAAD(Buffer.from('kaka-auth-mfa-totp-v1\0'+id));
 const ct=Buffer.concat([cipher.update(bytes),cipher.final()]);
 return ['m1',iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),ct.toString('base64url')].join('.');
}
function decodePart(text,length){
 if(typeof text!=='string'||!/^[A-Za-z0-9_-]+$/.test(text))throw unavailable();
 const bytes=Buffer.from(text,'base64url');
 if(bytes.length!==length||bytes.toString('base64url')!==text)throw unavailable();
 return bytes;
}
function open(account){
 try{
  const [marker,iv,tag,ct,...extra]=String(account.secret_ciphertext||'').split('.');
  if(marker!=='m1'||extra.length)throw unavailable();
  const decipher=crypto.createDecipheriv('aes-256-gcm',domainKey('totp-encryption'),decodePart(iv,12));
  decipher.setAAD(Buffer.from('kaka-auth-mfa-totp-v1\0'+account.user_id));
  decipher.setAuthTag(decodePart(tag,16));
  return Buffer.concat([decipher.update(decodePart(ct,20)),decipher.final()]);
 }catch{throw unavailable();}
}
export function activeMfaAccount(db,id){return row(db,'SELECT * FROM auth_mfa_accounts WHERE user_id=?',[id])||null;}
export function mfaReady(account){
 if(!account)return mfaAvailable();
 try{return open(account).length===20;}catch{return false;}
}
function tokenDigest(value,purpose){
 if(typeof value!=='string'||!TOKEN.test(value))return null;
 const bytes=Buffer.from(value,'base64url');
 if(bytes.length!==32||bytes.toString('base64url')!==value)return null;
 return crypto.createHash('sha256').update('kaka-auth-mfa-'+purpose+'-v1\0').update(bytes).digest('hex');
}
export function randomMfaTicket(){return crypto.randomBytes(32).toString('base64url');}
function recoveryDigest(userId,code){return crypto.createHmac('sha256',domainKey('recovery-digest')).update(String(userId)+'\0'+code).digest('hex');}
function normalizeRecovery(code){
 if(typeof code!=='string'||code.length!==19)return null;
 const c=code.toUpperCase();return RECOVERY.test(c)?c:null;
}
function timingEqual(a,b){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&crypto.timingSafeEqual(x,y);}
export function totpCode(secret,step){
 const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));
 const mac=crypto.createHmac('sha1',secret).update(counter).digest(),offset=mac[mac.length-1]&15;
 return String((mac.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');
}
function matchingStep(secret,code,at,last){
 if(typeof code!=='string'||!/^[0-9]{6}$/.test(code)||!Number.isSafeInteger(at)||at<30000||!Number.isSafeInteger(last))return null;
 const current=Math.floor(at/30000);
 let match=null;
 for(const step of [current-1,current,current+1]){
  const eligible=timingEqual(totpCode(secret,step),code);
  if(eligible&&step>last)match=step;
 }
 return match;
}
// All mutation functions below are called inside the caller's transaction.
export function verifyMfaFactor(db,account,factor,at=Date.now()){
 if(!account||!factor||typeof factor!=='object'||Array.isArray(factor)||
    Object.keys(factor).length!==2||!Object.hasOwn(factor,'type')||!Object.hasOwn(factor,'code'))return false;
 // Losing a key fails closed for both TOTP and recovery mechanisms.
 if(!mfaReady(account))throw unavailable();
 if(factor.type==='totp'){
  const step=matchingStep(open(account),factor.code,at,account.last_step);
  return step!==null&&run(db,'UPDATE auth_mfa_accounts SET last_step=?,updated_ms=? WHERE user_id=? AND last_step<?',[step,at,account.user_id,step]).changes===1;
 }
 if(factor.type==='recovery'){
  const code=normalizeRecovery(factor.code);
  if(!code)return false;
  return run(db,'UPDATE auth_mfa_recovery_codes SET used_ms=? WHERE user_id=? AND code_digest=? AND used_ms IS NULL',
    [at,account.user_id,recoveryDigest(account.user_id,code)]).changes===1;
 }
 return false;
}
export function mfaStatus(db,user,at=Date.now()){
 const account=activeMfaAccount(db,user.id);
 const pending=row(db,'SELECT expires_ms FROM auth_mfa_enrollments WHERE user_id=? AND token_version=? AND expires_ms>?',[user.id,Number(user.token_version||0),at]);
 return {available:mfaReady(account),enabled:Boolean(account),recovery_codes_remaining:account?row(db,'SELECT COUNT(*) n FROM auth_mfa_recovery_codes WHERE user_id=? AND used_ms IS NULL',[user.id]).n:0,
  pending_enrollment:Boolean(pending),enrollment_expires_at:pending?new Date(pending.expires_ms).toISOString():null};
}
export function startMfaEnrollment(db,user,at=Date.now()){
 if(!mfaAvailable())throw unavailable();
 run(db,'DELETE FROM auth_mfa_enrollments WHERE expires_ms<=?',[at]);
 // Bound pending enrollments; replacement for the same account is permitted.
 if(!row(db,'SELECT user_id FROM auth_mfa_enrollments WHERE user_id=?',[user.id])&&row(db,'SELECT COUNT(*) n FROM auth_mfa_enrollments').n>=SETUP_CAP)throw unavailable();
 const secret=crypto.randomBytes(20),secret_base32=encode32(secret),enrollment_id=randomMfaTicket();
 run(db,`INSERT INTO auth_mfa_enrollments(user_id,token_digest,secret_ciphertext,token_version,created_ms,expires_ms)
  VALUES(?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_digest=excluded.token_digest,secret_ciphertext=excluded.secret_ciphertext,
  token_version=excluded.token_version,created_ms=excluded.created_ms,expires_ms=excluded.expires_ms`,
  [user.id,tokenDigest(enrollment_id,'setup'),seal(secret,user.id),Number(user.token_version||0),at,at+TTL]);
 const label=encodeURIComponent('KakaMaker:account-'+user.id);
 return {enrollment_id,secret_base32,otpauth_uri:`otpauth://totp/${label}?secret=${secret_base32}&issuer=KakaMaker&algorithm=SHA1&digits=6&period=30`,expires_at:new Date(at+TTL).toISOString()};
}
export function cancelMfaEnrollment(db,user,enrollmentId){
 const digest=tokenDigest(enrollmentId,'setup');if(!digest)throw bad();
 run(db,'DELETE FROM auth_mfa_enrollments WHERE user_id=? AND token_digest=? AND token_version=?',[user.id,digest,Number(user.token_version||0)]);
}
export function regenerateRecoveryCodes(db,userId,at=Date.now()){
 const codes=new Set();
 while(codes.size<RECOVERY_COUNT)codes.add(encode32(crypto.randomBytes(10)).match(/.{4}/g).join('-'));
 run(db,'DELETE FROM auth_mfa_recovery_codes WHERE user_id=?',[userId]);
 for(const code of codes)insertRow(db,'auth_mfa_recovery_codes',{user_id:userId,code_digest:recoveryDigest(userId,code),created_ms:at});
 return [...codes];
}
export function confirmMfaEnrollment(db,user,enrollmentId,code,at=Date.now()){
 const digest=tokenDigest(enrollmentId,'setup');
 const pending=digest&&row(db,'SELECT * FROM auth_mfa_enrollments WHERE user_id=? AND token_digest=? AND token_version=? AND expires_ms>? AND created_ms<=?',[user.id,digest,Number(user.token_version||0),at,at]);
 if(!pending)return null;
 const step=matchingStep(open(pending),code,at,-1);
 if(step===null)return null;
 run(db,`INSERT INTO auth_mfa_accounts(user_id,secret_ciphertext,last_step,enabled_ms,updated_ms) VALUES(?,?,?,?,?)
  ON CONFLICT(user_id) DO UPDATE SET secret_ciphertext=excluded.secret_ciphertext,last_step=excluded.last_step,enabled_ms=excluded.enabled_ms,updated_ms=excluded.updated_ms`,
  [user.id,pending.secret_ciphertext,step,at,at]);
 run(db,'DELETE FROM auth_mfa_enrollments WHERE user_id=?',[user.id]);
 return regenerateRecoveryCodes(db,user.id,at);
}
export function disableMfa(db,userId){
 run(db,'DELETE FROM auth_mfa_accounts WHERE user_id=?',[userId]);
 run(db,'DELETE FROM auth_mfa_recovery_codes WHERE user_id=?',[userId]);
}
export function storeMfaChallenge(db,user,ticket,expiresMs,at=Date.now()){
 const digest=tokenDigest(ticket,'challenge');if(!digest||expiresMs<=at||expiresMs>at+TTL)throw bad();
 run(db,'DELETE FROM auth_mfa_challenges WHERE expires_ms<=?',[at]);
 const previous=rows(db,'SELECT token_digest FROM auth_mfa_challenges WHERE user_id=? ORDER BY issued_ms DESC,token_digest DESC',[user.id]);
 for(const old of previous.slice(4))run(db,'DELETE FROM auth_mfa_challenges WHERE token_digest=?',[old.token_digest]);
 if(row(db,'SELECT COUNT(*) n FROM auth_mfa_challenges').n>=TICKET_CAP)throw unavailable();
 insertRow(db,'auth_mfa_challenges',{token_digest:digest,user_id:user.id,token_version:Number(user.token_version||0),issued_ms:at,expires_ms:expiresMs});
}
export function validMfaChallenge(db,user,ticket,at=Date.now()){
 const digest=tokenDigest(ticket,'challenge');
 return Boolean(digest&&row(db,'SELECT token_digest FROM auth_mfa_challenges WHERE token_digest=? AND user_id=? AND token_version=? AND issued_ms<=? AND expires_ms>?',[digest,user.id,Number(user.token_version||0),at,at]));
}
export function consumeMfaChallenge(db,user,ticket,at=Date.now()){
 const digest=tokenDigest(ticket,'challenge');
 return !!digest&&run(db,'DELETE FROM auth_mfa_challenges WHERE token_digest=? AND user_id=? AND token_version=? AND expires_ms>?',[digest,user.id,Number(user.token_version||0),at]).changes===1;
}
// Call only inside the same transaction as the credential-version mutation.
export function retireAuthTickets(db,userId){
 run(db,'DELETE FROM auth_mfa_challenges WHERE user_id=?',[userId]);
 run(db,'DELETE FROM auth_mfa_enrollments WHERE user_id=?',[userId]);
 run(db,'UPDATE handoffs SET used=1 WHERE used=0 AND (user_id=? OR issued_by=?)',[userId,userId]);
}
