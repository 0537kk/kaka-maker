export const PUBLIC_SMS_STATUS='/auth/sms/status';
export const ADMIN_SMS_STATUS='/admin/sms/status';
export const SEND_SMS='/auth/sms/send';
export const RESET_PASSWORD='/auth/password/reset';
const MODES=new Set(['disabled','dev','tencent']);
const safeSeconds=n=>Number.isSafeInteger(n)&&n>=1&&n<=86400;
const weak=new Set(['123456','1234567890','0123456789','password123','qwerty12345','kaka123456','org123456','teacher123','student123','KakaDevOnlyFixture!2026'].map(v=>v.toLowerCase()));
export const validResetPhone=phone=>typeof phone==='string'&&/^1\d{10}$/.test(phone.trim());
export const validResetCode=code=>typeof code==='string'&&/^\d{6}$/.test(code);
export const explicitlyDev=s=>s?.mode==='dev'&&s.development===true;
export const resetAvailable=s=>Boolean(s?.reset_available===true&&(explicitlyDev(s)||s.mode==='tencent'&&s.development===false&&s.configured===true));
export function parseSmsStatus(reply,{admin=false}={}){
 const d=reply?.data??reply;
 if(!d||!MODES.has(d.mode)||!['development','configured','reset_available','bind_available'].every(k=>typeof d[k]==='boolean')||!safeSeconds(d.expires_in)||!safeSeconds(d.retry_after)||d.development!==(d.mode==='dev'))throw Error('短信状态未确认');
 if((d.mode==='disabled'&&(d.configured||d.reset_available||d.bind_available))||(d.mode==='tencent'&&!d.configured&&(d.reset_available||d.bind_available)))throw Error('短信状态未确认');
 const out={mode:d.mode,development:d.development,configured:d.configured,reset_available:d.reset_available,bind_available:d.bind_available,expires_in:d.expires_in,retry_after:d.retry_after};
 if(admin){if(!['tencent',null].includes(d.provider)||typeof d.configuration_ready!=='boolean')throw Error('短信状态未确认');out.provider=d.provider;out.configuration_ready=d.configuration_ready;out.limits={};for(const k of ['phone_per_day','phone_interval_seconds','ip_per_10_minutes','ip_per_day','global_per_minute','global_per_day','attempts_per_code'])if(Number.isSafeInteger(d.limits?.[k])&&d.limits[k]>0)out.limits[k]=d.limits[k];}
 return out;
}
export function adminSmsState(s){
 if(!s)return {label:'短信状态未确认',tone:'amber'};
 if(explicitlyDev(s))return {label:'本地演示 · 不真实发送',tone:'amber'};
 if(s.mode==='tencent'&&s.provider==='tencent'&&s.configuration_ready===true&&s.configured===true&&s.development===false)return {label:'腾讯云 · 配置就绪',tone:'green'};
 return {label:'未配置 · 已停用',tone:'gray'};
}
export function parseResetDelivery(d,status){
 if(d?.ok!==true||!resetAvailable(status)||d.mode!==status.mode||d.development!==status.development||!safeSeconds(d.expires_in)||!safeSeconds(d.retry_after)||typeof d.challenge_id!=='string'||!/^[a-f0-9]{32}$/.test(d.challenge_id))throw Error('发送结果未能核对，请刷新短信状态后再试。');
 const localDev=explicitlyDev(status)&&d.mode==='dev'&&d.development===true&&d.delivery==='dev';
 const accepted=status.mode==='tencent'&&d.mode==='tencent'&&d.development===false&&d.delivery==='accepted';
 if(!localDev&&!accepted)throw Error('短信通道状态已变化，请刷新后再试。');
 return {mode:d.mode,development:d.development,delivery:d.delivery,challengeId:d.challenge_id,expiresIn:d.expires_in,retryAfter:d.retry_after,devCode:localDev&&validResetCode(d.dev_code)?d.dev_code:null};
}
export function passwordProblem(password,confirmation,status){
 const min=explicitlyDev(status)?6:10;
 if(typeof password!=='string'||password.length<min||password.length>128)return `新密码须为 ${min}–128 个字符。`;
 if(!explicitlyDev(status)&&weak.has(password.toLowerCase()))return '请不要使用常见弱密码或演示密码。';
 if(password!==confirmation)return '两次输入的新密码不一致。';
 return '';
}
export function smsError(error,action='send'){
 if(error?.code==='invalid_code')return '验证码错误或已过期，请核对后重试或重新发送。';
 if(error?.code==='too_many_attempts')return '验证码尝试次数过多，请等待后重新发送。';
 if(error?.status===429||error?.code==='sms_rate_limit')return '操作过于频繁，请稍后再试。';
 if(error?.status===503||error?.code==='sms_unavailable')return '短信服务暂不可用，请联系管理员或稍后重试。';
 if(error?.code==='weak_password')return '新密码不符合长度或安全要求，请重新设置。';
 if(error?.code==='invalid_phone')return '请输入正确的11位手机号。';
 if(error?.status===0)return action==='send'?'无法确认发送结果，请等待冷却后再试。':'无法确认重置结果，请勿连续重复提交，稍后重新核对。';
 return action==='send'?'未能确认发送请求，请稍后重试。':'未能确认密码重置，请核对验证码及密码或稍后重试。';
}
export const secondsRemaining=(until,now=Date.now())=>Math.max(0,Math.ceil((Number(until||0)-now)/1000));
