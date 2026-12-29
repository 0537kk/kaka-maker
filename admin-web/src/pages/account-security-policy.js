// Login tickets remain in the provider's transient memory, never ordinary
// storage. A legacy ordinary token still needs a successful authenticated /me.
const bad=()=>Error('服务器未返回可确认的身份验证阶段，请重新登录。');
export function secureAuthOrigin(value=globalThis.window?.location?.href){
 try{const u=new URL(typeof value==='string'?value:value?.href);return !u.username&&!u.password&&(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname));}catch{return false;}
}
export function authStage(data){
 if(typeof data?.token!=='string'||!data.token||data.token.length>4096||/[\u0000-\u0020\u007f]/.test(data.token))throw bad();
 const m=data.requires_mfa,p=data.requires_password_change,stage=data.auth_stage;
 if(stage===undefined){
   if((m!==undefined&&m!==false)||(p!==undefined&&p!==false))throw bad();
   return {stage:'authenticated',token:data.token};
 }
 if(typeof m!=='boolean'||typeof p!=='boolean'||(m&&p))throw bad();
 if(stage==='authenticated'&&!m&&!p)return {stage:'authenticated',token:data.token};
 if(!((stage==='mfa_required'&&m&&!p)||(stage==='password_change_required'&&p&&!m))||!Number.isSafeInteger(data.expires_in)||data.expires_in<1||data.expires_in>600)throw bad();
 const caps=data.capabilities??data.user?.capabilities;
 if(caps!==undefined&&(!Array.isArray(caps)||caps.length!==0)||data.user?.capabilities!==undefined&&(!Array.isArray(data.user.capabilities)||data.user.capabilities.length!==0))throw bad();
 return {stage:m?'mfa':'password',token:data.token,expires_in:data.expires_in};
}
export function fullSessionResponse(res){return Boolean(res?.user&&(res.user.must_change_password===undefined||res.user.must_change_password===false)&&res.requires_mfa!==true&&res.requires_password_change!==true&&(res.auth_stage===undefined||res.auth_stage==='authenticated'));}
const RECOVERY=/^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){3}$/;
export function factorPayload(type,raw){
 const code=typeof raw==='string'?raw.trim():'';
 if(type==='totp'&&/^\d{6}$/.test(code))return {type,code};
 if(type==='recovery'&&RECOVERY.test(code.toUpperCase())&&code.length===19)return {type,code:code.toUpperCase()};
 throw Error(type==='totp'?'请输入身份验证器中的 6 位动态验证码。':'请输入一枚完整、未使用的恢复码。');
}
const iso=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
export function mfaStatus(raw){
 if(!raw||typeof raw.available!=='boolean'||typeof raw.enabled!=='boolean'||!Number.isSafeInteger(raw.recovery_codes_remaining)||raw.recovery_codes_remaining<0||raw.recovery_codes_remaining>8||
   typeof raw.pending_enrollment!=='boolean'||(raw.pending_enrollment?!iso(raw.enrollment_expires_at):raw.enrollment_expires_at!==null))throw Error('服务器未返回可确认的多因素验证状态。');
 return {available:raw.available,enabled:raw.enabled,recovery_codes_remaining:raw.recovery_codes_remaining,pending_enrollment:raw.pending_enrollment,enrollment_expires_at:raw.enrollment_expires_at};
}
export function enrollmentData(raw){
 if(!raw||typeof raw.enrollment_id!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(raw.enrollment_id)||
   typeof raw.secret_base32!=='string'||! /^[A-Z2-7]{32}$/.test(raw.secret_base32)||!iso(raw.expires_at))throw Error('服务器未返回可确认的绑定资料，请联系管理员。');
 // Manual authenticator entry only. Never store or navigate the URI.
 return {enrollment_id:raw.enrollment_id,secret_base32:raw.secret_base32,expires_at:raw.expires_at};
}
export function recoveryCodes(raw){
 if(!Array.isArray(raw)||raw.length!==8||new Set(raw).size!==8||raw.some(c=>typeof c!=='string'||c.length!==19||!RECOVERY.test(c)))throw Error('服务器未返回可确认的恢复码，请使用验证器重新登录后生成新恢复码。');
 return [...raw];
}
const SAFE_ERRORS={
 invalid_credentials:'账号或密码不正确。',
 unsafe_password:'当前口令不可用于正式环境，请联系管理员安全重置。',
 credential_state_invalid:'账号安全状态异常，请联系管理员。',
 invalid_session:'服务器未确认有效会话，请重新登录。',
 invalid_token:'验证会话已失效，请重新登录。',
 forbidden:'当前身份无权执行此安全操作。',
 invalid_password:'当前密码不正确。',
 weak_password:'请输入符合安全要求的新密码，不能使用原密码或演示口令。',
 too_many_attempts:'验证尝试次数过多，请稍后手动重试。',
 mfa_verification_failed:'二次验证失败，请重新核对验证方式及验证码。',
 mfa_unavailable:'多因素验证服务暂不可用，请联系管理员。',
 mfa_required:'请先完成二次验证后再继续。',
 password_change_required:'请先完成临时密码修改后再继续。',
 session_revoked:'登录状态已失效，请重新登录。',
 token_expired:'验证或登录状态已过期，请重新登录。',
 challenge_expired:'验证会话已过期，请重新登录。',
 auth_https_required:'账号安全操作必须使用 HTTPS 服务（本机开发地址除外）。',
 account_disabled:'账号已停用，请联系管理员。',
 org_disabled:'所属机构不可用，请联系管理员。',
 account_expired:'账号有效期已到期，请联系管理员续期后重新登录。',
 account_expiry_invalid:'账号有效期配置异常，请联系管理员。',
 org_service_not_started:'所属机构服务期限尚未开始，请联系平台管理员。',
 org_service_expired:'所属机构服务期限已结束，请联系平台管理员续期。',
 org_service_window_invalid:'所属机构服务期限配置异常，请联系平台管理员。',
};
export const isAuthSecurityPath=path=>/^\/auth\/(?:login|logout|me|password\/change|mfa\/[a-z/-]+|sessions\/revoke-all)$/.test(path);
export function safeAuthError(code,wait){const message=SAFE_ERRORS[code]||'账号安全验证未完成，请重新核对或联系管理员。';return Number.isSafeInteger(wait)&&wait>0&&wait<=86400?message+' 请等待 '+wait+' 秒后手动重试。':message;}
