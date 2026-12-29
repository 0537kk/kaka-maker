// Anonymous password recovery has a deliberately narrow, non-secret wire
// contract. Renderer values never select a URL, SMS purpose or provider.
const ROUTES=Object.freeze({status:'/api/auth/sms/status',send:'/api/auth/sms/send',reset:'/api/auth/password/reset'});
const PHONE=/^1\d{10}$/,CODE=/^\d{6}$/,CHALLENGE=/^[a-f0-9]{32}$/;
class RecoveryError extends Error {}
const recoveryError=(code,message,status=400,retryAfter)=>Object.assign(new RecoveryError(message),{code,status,...(retryAfter===undefined?{}:{retryAfter})});
const failure=e=>e instanceof RecoveryError?{ok:false,status:e.status,error:{code:e.code,message:e.message,...(Number.isInteger(e.retryAfter)?{retry_after:e.retryAfter}:{})}}:{ok:false,status:503,error:{code:'recovery_unavailable',message:'无法确认密码恢复服务。请联系机构管理员。'}};
const messages={
  invalid_phone:'请输入正确的 11 位注册手机号。',
  invalid_code:'验证码错误或已过期，请重新核对，必要时重新获取。',
  weak_password:'新密码不符合安全要求，请设置较长且非演示的密码。',
  sms_unavailable:'短信服务未启用或暂不可用，请联系机构管理员。',
  sms_rate_limit:'请求过于频繁，请稍后再试。',
  too_many_attempts:'验证次数过多，请稍后再试或联系机构管理员。',
  network_error:'暂时无法连接云端，请检查网络后重试。若已提交请求，不要立即重复发送或重置。',
  session_changed:'登录会话已变更，旧请求已丢弃。',
};
function remoteFailure(r){
  // Never expose a raw SMS vendor error, unexpected response body, phone,
  // OTP, login token or diagnostic field to the unauthenticated renderer.
  const code=typeof r?.error?.code==='string'&&Object.hasOwn(messages,r.error.code)?r.error.code:r?.status===429?'sms_rate_limit':'recovery_unavailable';
  const status=Number.isInteger(r?.status)&&r.status>=400&&r.status<=599?r.status:r?.status===0?0:503;
  const retry=r?.status===429||code==='sms_rate_limit'||code==='too_many_attempts'?(Number.isInteger(r?.retry_after)&&r.retry_after>0&&r.retry_after<=86400?r.retry_after:60):undefined;
  return {ok:false,status,error:{code,message:messages[code]||'密码恢复请求暂未完成，请联系机构管理员。',...(retry?{retry_after:retry}:{})}};
}
function transport(base,packaged,nodeEnv){
  let u;try{u=new URL(base);}catch{return {safe:false,devVisible:false};}
  const local=['127.0.0.1','localhost','[::1]'].includes(u.hostname);
  const safe=!u.username&&!u.password&&!u.search&&!u.hash&&(u.protocol==='https:'||u.protocol==='http:'&&local);
  return {safe,devVisible:safe&&local&&!packaged&&nodeEnv!=='production'};
}
const timed=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function normalizeStatus(raw,devVisible){
  if(!raw||!['disabled','dev','tencent'].includes(raw.mode)||typeof raw.development!=='boolean'||typeof raw.configured!=='boolean'||
     typeof raw.reset_available!=='boolean'||!timed(raw.expires_in,1,600)||!timed(raw.retry_after,1,600))
    throw recoveryError('recovery_unavailable','云端未返回可确认的短信服务状态，请联系机构管理员。',503);
  const echo=raw.mode==='dev'&&raw.development===true&&devVisible;
  const ready=raw.reset_available&&(raw.mode==='tencent'&&raw.configured||raw.mode==='dev'&&echo);
  return {mode:raw.mode,development:raw.development,configured:raw.configured,reset_available:ready,expires_in:raw.expires_in,retry_after:raw.retry_after,dev_code_visible:echo};
}
function sendPayload(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).join(',')!=='phone'||typeof input.phone!=='string'||!PHONE.test(input.phone))
    throw recoveryError('invalid_phone',messages.invalid_phone);
  return {phone:input.phone,purpose:'reset'};
}
function resetPayload(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='challenge_id,code,new_password,phone'||
     typeof input.phone!=='string'||!PHONE.test(input.phone)||typeof input.code!=='string'||!CODE.test(input.code)||
     typeof input.challenge_id!=='string'||!CHALLENGE.test(input.challenge_id))
    throw recoveryError('invalid_code','请输入正确手机号、手动填写六位验证码，并使用本次已获取的验证码挑战。');
  if(typeof input.new_password!=='string'||input.new_password.length<6||input.new_password.length>128)
    throw recoveryError('weak_password',messages.weak_password);
  return {phone:input.phone,code:input.code,new_password:input.new_password,challenge_id:input.challenge_id};
}
function normalizeChallenge(raw,status){
  if(!raw||raw.ok!==true||raw.mode!==status.mode||raw.development!==status.development||
     typeof raw.challenge_id!=='string'||!CHALLENGE.test(raw.challenge_id)||
     !timed(raw.expires_in,1,600)||!timed(raw.retry_after,1,600)||
     raw.delivery!==(status.mode==='dev'?'dev':'accepted'))
    throw recoveryError('recovery_unavailable','短信服务状态或响应已变化，请重新核对后操作；不要连续重复请求。',503);
  const data={mode:raw.mode,delivery:raw.delivery,challenge_id:raw.challenge_id,expires_in:raw.expires_in,retry_after:raw.retry_after};
  if(status.dev_code_visible){
    if(typeof raw.dev_code!=='string'||!CODE.test(raw.dev_code))throw recoveryError('recovery_unavailable','开发演示验证码未返回，请联系管理员。',503);
    data.dev_code=raw.dev_code;
  }
  return data;
}
module.exports={ROUTES,recoveryError,failure,remoteFailure,transport,normalizeStatus,sendPayload,resetPayload,normalizeChallenge};
