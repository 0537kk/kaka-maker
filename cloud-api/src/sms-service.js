// Tencent Cloud SMS SendSms 2021-01-11, fixed endpoint and TC3 signature.
// Credentials are supplied only by deployment environment; no DB settings can
// enable delivery. The provider receives one recipient and one six-digit OTP.
import crypto from 'node:crypto';
const URL='https://sms.tencentcloudapi.com/',HOST='sms.tencentcloudapi.com',CONTENT='application/json; charset=utf-8';
const FIELD_NAMES=['KAKA_SMS_SECRET_ID','KAKA_SMS_SECRET_KEY','KAKA_SMS_SDK_APP_ID','KAKA_SMS_REGION','KAKA_SMS_SIGN_NAME','KAKA_SMS_RESET_TEMPLATE_ID','KAKA_SMS_BIND_TEMPLATE_ID','KAKA_SMS_OTP_SECRET'];
export const SMS_LIMITS=Object.freeze({phone_per_day:5,phone_interval_seconds:60,ip_per_10_minutes:10,ip_per_day:30,global_per_minute:30,global_per_day:500,attempts_per_code:5});
export const SMS_EXPIRES=300;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const hmac=(key,data)=>crypto.createHmac('sha256',key).update(data).digest();
const visible=s=>typeof s==='string'&&s.length>=8&&s.length<=256&&/^[\x21-\x7e]+$/.test(s);
export function smsConfig(){
 const wanted=process.env.KAKA_SMS_MODE||'disabled',production=process.env.NODE_ENV==='production';
 const [secretId,secretKey,sdkAppId,region,signName,resetTemplate,bindTemplate,otpSecret]=FIELD_NAMES.map(k=>process.env[k]||'');
 if(wanted==='dev'&&!production){
  // Explicit development only; production can never use this public fallback.
  const key=hmac('kaka-sms-dev-only-v1',otpSecret||process.env.KAKA_JWT_SECRET||'local-demo-only');
  return {mode:'dev',configured:true,development:true,otpKey:key};
 }
 const ready=visible(secretId)&&visible(secretKey)&&/^\d{5,20}$/.test(sdkAppId)&&/^[a-z]{2}-[a-z][a-z0-9-]{1,30}$/.test(region)&&
  signName.trim().length>0&&signName.length<=80&&!/[\x00-\x1f\x7f]/.test(signName)&&/^\d{1,20}$/.test(resetTemplate)&&/^\d{1,20}$/.test(bindTemplate)&&resetTemplate!==bindTemplate&&otpSecret.length>=32&&otpSecret.length<=1024&&otpSecret.trim()===otpSecret&&otpSecret!==secretKey&&otpSecret!==process.env.KAKA_JWT_SECRET;
 if(wanted==='tencent'&&ready)return {mode:'tencent',configured:true,development:false,secretId,secretKey,sdkAppId,region,signName,resetTemplate,bindTemplate,otpKey:hmac(otpSecret,'kaka-sms-otp-v1')};
 return {mode:'disabled',configured:false,development:false,requestedTencent:wanted==='tencent'};
}
export function publicSmsStatus(admin=false){
 const c=smsConfig(),delivery=c.mode!=='disabled';
 const data={mode:c.mode,development:c.development,configured:c.configured,reset_available:delivery,bind_available:delivery,expires_in:SMS_EXPIRES,retry_after:SMS_LIMITS.phone_interval_seconds};
 return admin?{...data,provider:c.mode==='tencent'||c.requestedTencent?'tencent':null,configuration_ready:c.mode==='tencent',limits:{...SMS_LIMITS}}:data;
}
export function smsDigest(config,domain,...values){return hmac(config.otpKey,[domain,...values.map(v=>String(v??''))].join('\0')).toString('hex');}
export function smsOtpDigest(config,challenge,code){
 return smsDigest(config,'otp-v1',challenge.challenge_id,challenge.phone_digest,challenge.purpose,challenge.account_id,challenge.account_tv,challenge.account_phone_digest,challenge.mode,code);
}
export function safeOtpEqual(expected,actual){
 const a=typeof expected==='string'&&/^[a-f0-9]{64}$/.test(expected)?Buffer.from(expected,'hex'):Buffer.alloc(32);
 const b=typeof actual==='string'&&/^[a-f0-9]{64}$/.test(actual)?Buffer.from(actual,'hex'):Buffer.alloc(32,1);
 return crypto.timingSafeEqual(a,b);
}
export function randomOtp(){return String(crypto.randomInt(0,1000000)).padStart(6,'0');}
export function randomChallenge(){return crypto.randomBytes(16).toString('hex');}
export function signTencentSmsRequest(config,phone,code,timestamp=Math.floor(Date.now()/1000)){
 const body=JSON.stringify({PhoneNumberSet:['+86'+phone],SmsSdkAppId:config.sdkAppId,SignName:config.signName,TemplateId:config.templateId,TemplateParamSet:[code]});
 const date=new Date(timestamp*1000).toISOString().slice(0,10),scope=date+'/sms/tc3_request',signed='content-type;host;x-tc-action';
 const canonical='POST\n/\n\ncontent-type:'+CONTENT+'\nhost:'+HOST+'\nx-tc-action:sendsms\n\n'+signed+'\n'+sha(body);
 const stringToSign='TC3-HMAC-SHA256\n'+timestamp+'\n'+scope+'\n'+sha(canonical);
 const key=hmac(hmac(hmac('TC3'+config.secretKey,date),'sms'),'tc3_request');
 const authorization='TC3-HMAC-SHA256 Credential='+config.secretId+'/'+scope+', SignedHeaders='+signed+', Signature='+hmac(key,stringToSign).toString('hex');
 return {url:URL,body,headers:{Authorization:authorization,'Content-Type':CONTENT,Host:HOST,'X-TC-Action':'SendSms','X-TC-Timestamp':String(timestamp),'X-TC-Version':'2021-01-11','X-TC-Region':config.region}};
}
export async function deliverTencentSms(config,phone,code,purpose){
 try{
  const request=signTencentSmsRequest({...config,templateId:purpose==='reset'?config.resetTemplate:config.bindTemplate},phone,code);
  const res=await fetch(request.url,{method:'POST',headers:request.headers,body:request.body,redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!res.ok||!res.body){if(res.body)await res.body.cancel().catch(()=>{});return false;}
  const reader=res.body.getReader(),chunks=[];let length=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>65536){await reader.cancel();return false;}chunks.push(Buffer.from(value));}}
  finally{reader.releaseLock();}
  const data=JSON.parse(Buffer.concat(chunks).toString('utf8'))?.Response;
  return !data?.Error&&Array.isArray(data?.SendStatusSet)&&data.SendStatusSet.length===1&&data.SendStatusSet[0]?.Code==='Ok'&&data.SendStatusSet[0]?.PhoneNumber==='+86'+phone;
 }catch{return false;} // Never log provider payload, phone, OTP or signing credentials.
}
export function sameSmsConfig(a,b){
 return a.mode===b.mode&&a.mode==='tencent'&&a.otpKey.equals(b.otpKey)&&['secretId','secretKey','sdkAppId','region','signName','resetTemplate','bindTemplate'].every(k=>a[k]===b[k]);
}
