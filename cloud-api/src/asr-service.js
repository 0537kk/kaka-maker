// Independent, consent-bound ASR. Only a pinned public HTTPS destination
// or explicitly enabled test loopback. No audio or transcript is persisted.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {TextDecoder} from 'node:util';
import {row,run,tx,now,insertRow,addPoints} from './db.js';
import {HttpError} from './crud.js';
import {encryptSecret,decryptSecret,normalizeModelName,validateApiKey} from './ai-provider.js';
export const ASR_ID='kaka-asr',ASR_PROVIDER='openai-compatible-asr',ASR_PATH='/api/org/ai/asr-transcribe';
const MAX_WAV=44+960000*2,PREFIX='data:audio/wav;base64,',MAX_ENCODED=4*Math.ceil(MAX_WAV/3),MAX_RESPONSE=128*1024;
export const ASR_BODY_LIMIT=MAX_ENCODED+4096;
const SHA=/^[a-f0-9]{64}$/,ID=/^[A-Za-z0-9_-]{16,128}$/;
const plain=o=>o&&typeof o==='object'&&!Array.isArray(o);
const fail=(status,message,code)=>{throw new HttpError(status,message,code);};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function check(ok,status,message,code){if(!ok)fail(status,message,code);}
function validHost(host){
 return typeof host==='string'&&host.length<=253&&host.includes('.')&&net.isIP(host)===0&&host.split('.').every(p=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))&&!/(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(host);
}
export function allowedAsrHosts(){return [...new Set(['api.openai.com',...String(process.env.KAKA_ASR_ALLOWED_HOSTS||'').split(',').map(x=>x.trim().toLowerCase()).filter(validHost)])].slice(0,64);}
export function testLoopbackAllowed(){return process.env.NODE_ENV==='test'&&process.env.KAKA_ASR_TEST_LOOPBACK==='1';}
export function normalizeAsrBase(value){
 check(typeof value==='string',400,'请填写 ASR HTTPS Base URL','invalid_asr_base_url');
 const raw=value.trim();
 check(raw.length>0&&raw.length<=280&&/^(?:https|http):\/\/[^/\s]+(?:\/[A-Za-z0-9._/-]*)?$/.test(raw)&&!/[\\%?#]/.test(raw),400,'ASR 地址不能含凭据、查询或编码路径','invalid_asr_base_url');
 let u;try{u=new URL(raw);}catch{fail(400,'ASR 地址格式不合法','invalid_asr_base_url');}
 const rawPath=raw.slice(raw.indexOf('://')+3).split('/').slice(1);
 check(!u.username&&!u.password&&!u.search&&!u.hash&&!rawPath.some((p,i)=>p==='.'||p==='..'||(!p&&i<rawPath.length-1)),400,'ASR 地址路径无效','invalid_asr_base_url');
 const loopback=testLoopbackAllowed()&&u.protocol==='http:'&&/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}(?:\/|$)/.test(raw)&&u.hostname==='127.0.0.1'&&!!u.port;
 check(loopback||(u.protocol==='https:'&&!u.port&&validHost(u.hostname)&&allowedAsrHosts().includes(u.hostname)),400,'ASR 供应商必须为部署允许的公网 HTTPS 主机','invalid_asr_host');
 const pathname=u.pathname.replace(/\/+$/,'');
 check(!pathname.endsWith('/audio/transcriptions'),400,'填写 Base URL，不要包含 /audio/transcriptions','invalid_asr_base_url');
 return u.origin+pathname;
}
export function isPublicAddress(address){
 const family=net.isIP(address);
 if(family===4){const [a,b,c]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===0||b===168||b===88&&c===99)||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);}
 if(family===6){const parts=address.toLowerCase().split(':'),a=parseInt(parts[0],16),b=parseInt(parts[1]||'0',16);return a>=0x2000&&a<=0x3fff&&a!==0x2002&&a!==0x3fff&&!(a===0x2001&&(b<0x200||b===0xdb8));}
 return false;
}
const configRow=db=>row(db,'SELECT * FROM asr_config WHERE id=1');
function label(value){check(typeof value==='string'&&value.trim().length>0&&value.trim().length<=80&&!/[\x00-\x1f\x7f]/.test(value),400,'请输入1–80字符的供应商名称','invalid_asr_label');return value.trim();}
function price(value,zero=false){check(Number.isSafeInteger(value)&&value>=(zero?0:1)&&value<=1000000,400,'ASR 积分/分钟须为1–1000000整数','invalid_asr_price');return value;}
export function getAsrRuntime(db){
 const c=configRow(db);
 if(!c||!c.enabled||!c.compatible_confirmed||!c.base_url||!c.provider_label||!c.upstream_model||!c.api_key_enc)return null;
 try{
  const base=normalizeAsrBase(c.base_url),upstreamModel=normalizeModelName(c.upstream_model),providerLabel=label(c.provider_label),pointsPerMinute=price(c.price_per_minute);
  const apiKey=validateApiKey(decryptSecret(c.api_key_enc));
  const bindingVersion=crypto.createHash('sha256').update(JSON.stringify([ASR_PROVIDER,base,providerLabel,upstreamModel,c.api_key_enc,pointsPerMinute,c.revision,c.enabled,c.compatible_confirmed])).digest('hex');
  return {provider:ASR_PROVIDER,providerLabel,providerHost:new URL(base).host,baseUrl:base,upstreamModel,pointsPerMinute,bindingVersion,apiKey};
 }catch{return null;}
}
export function asrModelForClient(db){
 const r=getAsrRuntime(db);if(!r)return null;
 return {id:ASR_ID,modality:'asr',provider:r.provider,provider_label:r.providerLabel,provider_host:r.providerHost,upstream_model:r.upstreamModel,binding_version:r.bindingVersion,price_per_minute:r.pointsPerMinute,transcribe_path:ASR_PATH,meeting_transcribe_path:ASR_PATH+'/meetings/{meetingId}'};
}
export function publicAsrConfig(db){
 const c=configRow(db);
 return {id:ASR_ID,provider:ASR_PROVIDER,provider_label:c?.provider_label||'',base_url:c?.base_url||'',upstream_model:c?.upstream_model||'',enabled:!!c?.enabled,compatible_confirmed:!!c?.compatible_confirmed,price_per_minute:c?.price_per_minute||0,key_configured:!!c?.api_key_enc,key_hint:c?.key_last4?'••••••••'+c.key_last4:null,ready:!!getAsrRuntime(db),revision:c?.revision||1,allowed_hosts:allowedAsrHosts(),test_loopback_allowed:testLoopbackAllowed()};
}
export function saveAsrConfig(db,b){
 const allowed=['revision','enabled','provider_label','base_url','upstream_model','price_per_minute','confirm_asr_compatible','api_key','clear_api_key'];
 check(plain(b)&&Object.keys(b).every(k=>allowed.includes(k))&&Number.isSafeInteger(b.revision)&&b.revision>=1,400,'ASR 配置参数无效','invalid_asr_config');
 check(!own(b,'enabled')||typeof b.enabled==='boolean',400,'ASR 启用状态无效','invalid_asr_enabled');
 check(!own(b,'confirm_asr_compatible')||typeof b.confirm_asr_compatible==='boolean',400,'ASR 兼容性确认无效','invalid_asr_compatibility');
 check(!own(b,'clear_api_key')||typeof b.clear_api_key==='boolean',400,'ASR 密钥变更无效','invalid_asr_key');
 check(!own(b,'api_key')||typeof b.api_key==='string',400,'ASR 密钥必须是字符串','invalid_asr_key');
 check(!own(b,'upstream_model')||typeof b.upstream_model==='string',400,'ASR 模型标识必须是字符串','invalid_asr_model');
 check(!(b.clear_api_key&&own(b,'api_key')),400,'不能同时清除和写入 ASR 密钥','invalid_asr_key');
 return tx(db,()=>{
  const before=configRow(db);check(before&&before.revision===b.revision,409,'ASR 配置已变更，请刷新后重试','stale_revision');
  const enabled=b.enabled??!!before.enabled;
  const providerLabel=own(b,'provider_label')?(b.provider_label===''&&!enabled?'':label(b.provider_label)):before.provider_label;
  const base=own(b,'base_url')?(b.base_url===''&&!enabled?'':normalizeAsrBase(b.base_url)):before.base_url;
  const model=own(b,'upstream_model')?(b.upstream_model===''&&!enabled?'':normalizeModelName(b.upstream_model)):before.upstream_model;
  const points=own(b,'price_per_minute')?price(b.price_per_minute,!enabled):before.price_per_minute;
  const addressChanged=base!==before.base_url;
  check(!addressChanged||!before.api_key_enc||own(b,'api_key')||b.clear_api_key,400,'更改 ASR 地址必须重新填写独立密钥或清除并停用','invalid_asr_key');
  let enc=before.api_key_enc,last4=before.key_last4;
  if(b.clear_api_key){enc=null;last4=null;}
  if(own(b,'api_key')){const key=validateApiKey(b.api_key);enc=encryptSecret(key);last4=key.slice(-4);}
  check(!enc||!!base,400,'保存 ASR 密钥须指定对应供应商地址','invalid_asr_base_url');
  const changed=addressChanged||model!==before.upstream_model||providerLabel!==before.provider_label||!!b.clear_api_key;
  const compatible=b.confirm_asr_compatible===true?true:(changed||b.confirm_asr_compatible===false?false:!!before.compatible_confirmed);
  if(compatible)check(!!providerLabel&&!!base&&!!model,400,'请输入实际供应商、地址和转写模型后确认协议兼容','invalid_asr_compatibility');
  if(enabled){
   check(compatible&&!!enc&&!!providerLabel&&!!base&&!!model,400,'启用 ASR 必须配置独立密钥、实际模型并确认转写协议兼容','invalid_asr_compatibility');
   normalizeAsrBase(base);price(points);
   try{validateApiKey(decryptSecret(enc));}catch{fail(400,'ASR 独立密钥无法解密，请重新输入','invalid_asr_key');}
  }
  run(db,'UPDATE asr_config SET provider_label=?,base_url=?,upstream_model=?,api_key_enc=?,key_last4=?,price_per_minute=?,enabled=?,compatible_confirmed=?,revision=revision+1,updated_at=? WHERE id=1',[providerLabel,base,model,enc,last4,points,Number(enabled),Number(compatible),now()]);
  return publicAsrConfig(db);
 });
}
export function validateAsrAudio(uri){
 const bad=()=>fail(400,'只接受1–60秒、16kHz单声道PCM16标准WAV（不含元数据）','invalid_asr_audio');
 if(typeof uri!=='string'||!uri.startsWith(PREFIX)||uri.length>PREFIX.length+MAX_ENCODED)bad();
 const encoded=uri.slice(PREFIX.length);if(encoded.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))bad();
 const wav=Buffer.from(encoded,'base64');
 if(wav.length<44+32000||wav.length>MAX_WAV||wav.toString('base64')!==encoded)bad();
 if(wav.toString('latin1',0,4)!=='RIFF'||wav.readUInt32LE(4)!==wav.length-8||wav.toString('latin1',8,16)!=='WAVEfmt '||wav.readUInt32LE(16)!==16||wav.readUInt16LE(20)!==1||wav.readUInt16LE(22)!==1||wav.readUInt32LE(24)!==16000||wav.readUInt32LE(28)!==32000||wav.readUInt16LE(32)!==2||wav.readUInt16LE(34)!==16||wav.toString('latin1',36,40)!=='data'||wav.readUInt32LE(40)!==wav.length-44||(wav.length-44)%2!==0)bad();
 const sampleCount=(wav.length-44)/2;if(sampleCount<16000||sampleCount>960000)bad();
 return {wav,sampleCount,duration_ms:sampleCount/16};
}
export function validateAsrRequest(b){
 const allowed=['confirmed','audio_data_uri','request_id','expected_provider','expected_upstream_model','expected_binding_version','meeting_id','review_id'];
 check(plain(b)&&Object.keys(b).every(k=>allowed.includes(k))&&typeof b.request_id==='string'&&ID.test(b.request_id),400,'ASR 请求参数无效','invalid_asr_request');
 check(b.confirmed===true,400,'请先明确确认向所示供应商发送此音频','asr_confirmation_required');
 check(typeof b.expected_provider==='string'&&typeof b.expected_upstream_model==='string'&&typeof b.expected_binding_version==='string'&&SHA.test(b.expected_binding_version),400,'请重新确认当前 ASR 模型与计费','invalid_asr_binding');
 check(!own(b,'meeting_id')||Number.isSafeInteger(b.meeting_id)&&b.meeting_id>0,400,'课堂编号不正确','invalid_meeting');
}
export function assertAsrBinding(rt,b){
 check(rt,503,'语音转写入口尚未配置或已停用，请联系平台管理员','model_not_configured');
 check(b.expected_provider===rt.provider&&b.expected_upstream_model===rt.upstreamModel&&b.expected_binding_version===rt.bindingVersion,409,'语音转写供应商、模型或价格已变更，请重新确认','asr_model_changed');
}
export function asrPoints(rt,audio){return Math.max(1,Math.ceil(rt.pointsPerMinute*audio.sampleCount/960000));}
// Permanent request status tombstones prevent automatic retries even across
// crashes; no audio hash/fingerprint or transcript result is retained.
const requestDigest=requestId=>crypto.createHash('sha256').update(requestId).digest('hex');
export function rejectDuplicateAsr(db,orgId,userId,requestId){
 const old=row(db,'SELECT status FROM asr_requests WHERE org_id=? AND user_id=? AND request_id=?',[orgId,userId,requestDigest(requestId)]);if(!old)return;
 if(old.status==='pending')fail(409,'此转写请求正在处理或先前中断，不会重复发送','asr_in_progress');
 if(old.status==='succeeded')fail(409,'请求已结算，出于隐私不保存结果，不会重复发送或扣费','asr_already_processed');
 fail(409,'此请求已结束，需重新明确确认新的请求','asr_request_finished');
}
export function claimAsr(db,{orgId,userId,meetingId,requestId,rt,audio,points}){
 return tx(db,()=>{rejectDuplicateAsr(db,orgId,userId,requestId);return insertRow(db,'asr_requests',{org_id:orgId,user_id:userId,meeting_id:meetingId,request_id:requestDigest(requestId),status:'pending',binding_version:rt.bindingVersion,sample_count:audio.sampleCount,points,created_at:now()});});
}
export function failAsr(db,id){run(db,"UPDATE asr_requests SET status='failed',finished_at=? WHERE id=? AND status='pending'",[now(),id]);}
export function settleAsr(db,{id,orgId,userId,meetingId,rt,audio,points,revalidate=()=>{}}){
 return tx(db,()=>{
  revalidate();
  const req=row(db,'SELECT * FROM asr_requests WHERE id=?',[id]);
  check(req?.status==='pending'&&req.org_id===orgId&&req.user_id===userId&&req.meeting_id===meetingId&&req.points===points,409,'转写请求已结束','asr_request_finished');
  const usageId=insertRow(db,'usage_records',{org_id:orgId,user_id:userId,meeting_id:meetingId,model:ASR_ID,modality:'asr',input_tokens:0,output_tokens:0,points,upstream_cost:0,source:ASR_PROVIDER,detail:JSON.stringify({mode:'asr-transcription',provider_label:rt.providerLabel,upstream_model:rt.upstreamModel,duration_ms:audio.duration_ms,sample_count:audio.sampleCount,price_per_minute:rt.pointsPerMinute,cost_basis:'按实际PCM采样时长向上取整平台积分，供应商账单另计'}),created_at:now()});
  const balance=addPoints(db,orgId,{userId,kind:'ai_usage',points:-points,note:'语音转写 · '+ASR_ID,refType:'asr_usage',refId:usageId});
  run(db,"UPDATE asr_requests SET status='succeeded',usage_id=?,finished_at=? WHERE id=? AND status='pending'",[usageId,now(),id]);
  return {balance_points:balance,usage_id:usageId};
 });
}
async function resolvePinned(baseUrl){
 const normalized=normalizeAsrBase(baseUrl),u=new URL(normalized);
 if(u.protocol==='http:'&&testLoopbackAllowed()&&u.hostname==='127.0.0.1')return {u,address:'127.0.0.1',family:4};
 let timer,results;
 try{results=await Promise.race([dns.lookup(u.hostname,{all:true,verbatim:true}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('DNS timeout')),5000);})]);}
 catch{fail(502,'无法解析语音转写供应商','upstream_unreachable');}finally{clearTimeout(timer);}
 check(results.length>0&&results.every(r=>isPublicAddress(r.address)),502,'语音转写供应商未解析为安全公网地址','upstream_unreachable');
 return {u,address:results[0].address,family:results[0].family};
}
function multipart(rt,audio){
 let boundary;do{boundary='kaka-asr-'+crypto.randomBytes(24).toString('hex');}while(audio.wav.includes(Buffer.from(boundary)));
 const body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="model"\r\n\r\n'+rt.upstreamModel+'\r\n'),Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n'),Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n'),audio.wav,Buffer.from('\r\n--'+boundary+'--\r\n')]);
 return {body,contentType:'multipart/form-data; boundary='+boundary};
}
export async function transcribeAsr(rt,audio,beforeSend=()=>{}){
 const {u,address,family}=await resolvePinned(rt.baseUrl);
 const {body,contentType}=multipart(rt,audio);
 beforeSend(); // renew consent/authorization after asynchronous DNS
 const dest=new URL(u.origin+u.pathname.replace(/\/+$/,'')+'/audio/transcriptions');
 return new Promise((resolve,reject)=>{
  const bad=()=>new HttpError(502,'语音转写供应商返回无效文本，未扣除机构积分','upstream_bad_response');
  const transport=u.protocol==='https:'?https:http;
  const lookup=(_host,options,cb)=>{if(options?.all)cb(null,[{address,family}]);else cb(null,address,family);};
  const req=transport.request(dest,{method:'POST',agent:false,lookup,family,autoSelectFamily:false,...(u.protocol==='https:'?{servername:u.hostname,rejectUnauthorized:true}:{}),headers:{Authorization:'Bearer '+rt.apiKey,'Content-Type':contentType,'Content-Length':body.length,Accept:'application/json'},signal:AbortSignal.timeout(120000)},res=>{
   if(!res.statusCode||res.statusCode<200||res.statusCode>=300){reject(new HttpError(res.statusCode===429?429:502,'语音转写供应商请求失败，未扣除机构积分','upstream_error'));res.destroy();return;}
   const chunks=[];let size=0;
   res.on('data',chunk=>{size+=chunk.length;if(size>MAX_RESPONSE){reject(bad());res.destroy();return;}chunks.push(chunk);});
   res.on('error',()=>reject(bad()));res.on('aborted',()=>reject(bad()));
   res.on('end',()=>{try{const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));if(typeof data?.text!=='string'||!data.text.trim()||data.text.length>20000)throw new Error('bad text');resolve(data.text);}catch{reject(bad());}});
  });
  req.on('error',()=>reject(new HttpError(502,'无法连接语音转写供应商，未扣除机构积分','upstream_unreachable')));
  req.end(body);
 });
}
