// Native private authentication tickets never enter the normal session,
// preload or account storage. No external URLs are accepted from renderer.
const RECOVERY=/^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){3}$/;
function secureAuthTransport(base){
 try{const u=new URL(base);return !u.username&&!u.password&&!u.search&&!u.hash&&(u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname));}catch{return false;}
}
function authStage(data){
 if(typeof data?.token!=='string'||!data.token||data.token.length>4096||/[\u0000-\u0020\u007f]/.test(data.token))throw Error('无法确认服务器验证阶段');
 const m=data.requires_mfa,p=data.requires_password_change,stage=data.auth_stage;
 if(stage===undefined){
  if((m!==undefined&&m!==false)||(p!==undefined&&p!==false))throw Error('无法确认服务器验证阶段');
  return {stage:'authenticated',token:data.token};
 }
 if(typeof m!=='boolean'||typeof p!=='boolean'||m&&p)throw Error('无法确认服务器验证阶段');
 if(stage==='authenticated'&&!m&&!p)return {stage:'authenticated',token:data.token};
 if(!((stage==='mfa_required'&&m&&!p)||(stage==='password_change_required'&&p&&!m))||!Number.isSafeInteger(data.expires_in)||data.expires_in<1||data.expires_in>600)throw Error('无法确认服务器受限会话期限');
 const caps=data.capabilities??data.user?.capabilities;
 if(caps!==undefined&&(!Array.isArray(caps)||caps.length!==0)||data.user?.capabilities!==undefined&&(!Array.isArray(data.user.capabilities)||data.user.capabilities.length!==0))throw Error('无法确认受限会话无业务权限');
 return {stage:m?'mfa':'password',token:data.token,expires_in:data.expires_in};
}
function fullSessionResponse(data){return Boolean(data?.user&&(data.user.must_change_password===undefined||data.user.must_change_password===false)&&data.requires_mfa!==true&&data.requires_password_change!==true&&(data.auth_stage===undefined||data.auth_stage==='authenticated'));}
function factorPayload(f){
 if(!f||Object.keys(f).sort().join(',')!=='code,type'||typeof f.code!=='string')throw Error('请输入动态验证码或恢复码');
 const code=f.code.trim();
 if(f.type==='totp'&&/^\d{6}$/.test(code))return {type:'totp',code};
 if(f.type==='recovery'&&code.length===19&&RECOVERY.test(code.toUpperCase()))return {type:'recovery',code:code.toUpperCase()};
 throw Error('请输入有效的动态验证码或未使用的恢复码');
}
const messages={
 invalid_credentials:'账号或密码不正确。',
 invalid_password:'当前密码不正确。',
 weak_password:'新密码不符合安全要求，请输入不同的安全密码。',
 unsafe_password:'当前口令不可用于正式环境，请联系管理员安全重置。',
 credential_state_invalid:'账号安全状态异常，请联系管理员。',
 too_many_attempts:'验证次数过多，请稍后手动重试。',
 mfa_verification_failed:'二次验证失败，请核对验证方式及验证码。',
 mfa_unavailable:'多因素验证服务暂不可用，请联系维护管理员。',
 mfa_required:'请先完成二次验证。',
 password_change_required:'请先修改临时密码。',
 session_revoked:'登录已失效，请重新登录。',
 token_expired:'会话已过期，请重新登录。',
 unauthorized:'请重新登录。',
 invalid_session:'服务器未确认有效会话，请重新登录。',
 invalid_token:'验证会话已失效，请重新登录。',
 auth_https_required:'账号安全操作需要 HTTPS 机构服务（本机开发地址除外）。',
 account_disabled:'账号已停用，请联系管理员。',
 org_disabled:'所属机构不可用，请联系管理员。',
 account_expired:'账号有效期已到期，请联系管理员续期后重新登录。',
 account_expiry_invalid:'账号有效期配置无效，请联系管理员核对。',
 org_service_not_started:'机构服务期限尚未开始，请联系平台管理员。',
 org_service_expired:'机构服务期限已结束，请联系平台管理员续期。',
 org_service_window_invalid:'机构服务期限配置异常，请联系平台管理员。',
 network_error:'暂无法连接机构服务，请核对网络后重试。',
 forbidden:'当前身份无权执行该安全操作。',
};
function securityRemoteFailure(r){
 const given=r?.error?.code,code=typeof given==='string'&&Object.hasOwn(messages,given)?given:'auth_security_failed';
 const status=Number.isInteger(r?.status)&&r.status>=0&&r.status<=599?r.status:503;
 const retry=r?.status===429&&Number.isSafeInteger(r.retry_after)&&r.retry_after>0&&r.retry_after<=86400?r.retry_after:null;
 return {ok:false,status,error:{code,message:messages[code]||'安全验证未完成，请重新核对或联系管理员。'},...(retry===null?{}:{retry_after:retry})};
}
module.exports={secureAuthTransport,authStage,fullSessionResponse,factorPayload,securityRemoteFailure};
