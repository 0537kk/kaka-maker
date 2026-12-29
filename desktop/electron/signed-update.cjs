// Signed release metadata only: never downloads an application, installs,
// launches an updater, or takes a URL/key from a renderer or remote response.
'use strict';
const crypto=require('node:crypto');
const {isIP}=require('node:net');
const {TextDecoder}=require('node:util');
const MAX_ENVELOPE_BYTES=64*1024;
const MAX_ARTIFACT_BYTES=8*1024**3;
const MAX_VALIDITY_MS=30*86400000;
const MAX_FUTURE_SKEW_MS=5*60000;
const TRUST_KEYS=['schema','product_id','channel','platform','arch','origin','feed_path','key_id','public_key'];
const PAYLOAD_KEYS=['schema','product_id','channel','platform','arch','version','sequence','issued_at','expires_at','notes','artifact'];
const ARTIFACT_KEYS=['name','path','bytes','sha256'];
const ENVELOPE_KEYS=['schema','key_id','payload','signature'];
const messages=Object.freeze({
 invalid_update_trust:'更新信任配置无效。',invalid_update_metadata:'更新元数据格式无效。',
 invalid_update_version:'更新版本号无效。',update_signature_invalid:'更新签名未能验证。',
 update_identity_mismatch:'更新不适用于当前产品、通道或平台。',update_expired:'更新签名已过期。',
 update_replay:'拒绝过时或回退的更新元数据。',update_state_invalid:'本地更新校验状态不完整。',
 update_transport_failed:'未能从已配置的 HTTPS 更新源核对版本。',update_too_large:'更新元数据超出安全大小限制。',
 update_key_mismatch:'签名私钥与配置的公开验证密钥不匹配。',
});
class SignedUpdateError extends Error{
 constructor(code){super(messages[code]||'未能核对签名更新。');this.name='SignedUpdateError';this.code=code;}
}
const fail=code=>{throw new SignedUpdateError(code);};
const canonicalHash=raw=>crypto.createHash('sha256').update(raw).digest('hex');
const SHA=/^[a-f0-9]{64}$/;
const isSha=v=>typeof v==='string'&&v.length===64&&SHA.test(v);
const CONTROL=/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\p{Cs}]/u;
const strictText=(v,max)=>typeof v==='string'&&v.length<=max&&!CONTROL.test(v);
const exact=(v,keys)=>{
 if(!v||typeof v!=='object'||Array.isArray(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v)))return false;
 const own=Reflect.ownKeys(v);
 return own.length===keys.length&&keys.every(k=>Object.hasOwn(v,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k),'value'));
};
function boundedBytes(raw,maxBytes=MAX_ENVELOPE_BYTES){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_ENVELOPE_BYTES)fail('invalid_update_metadata');
 if(typeof raw==='string'){
  if(raw.length>maxBytes||Buffer.byteLength(raw,'utf8')>maxBytes)fail('update_too_large');
  // Buffer conversion would replace a raw unpaired UTF-16 surrogate.
  if(/\p{Cs}/u.test(raw))fail('invalid_update_metadata');
  return Buffer.from(raw,'utf8');
 }
 if(!Buffer.isBuffer(raw)&&!(raw instanceof Uint8Array))fail('invalid_update_metadata');
 if(raw.byteLength>maxBytes)fail('update_too_large');
 return Buffer.from(raw);
}
function decodeUtf8(bytes){
 try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{fail('invalid_update_metadata');}
}
// JSON.parse silently discards duplicate object keys. Scan the bounded JSON
// grammar first, decode member names (including escapes), and reject repeats.
function parseStrictJson(raw,{maxBytes=MAX_ENVELOPE_BYTES}={}){
 const text=decodeUtf8(boundedBytes(raw,maxBytes));let at=0,nodes=0;
 const error=()=>fail('invalid_update_metadata');
 const space=()=>{while(at<text.length&&/[ \t\r\n]/.test(text[at]))at++;};
 const string=()=>{
  const start=at++;while(at<text.length){const c=text.charCodeAt(at++);
   if(c===34){try{return JSON.parse(text.slice(start,at));}catch{error();}}
   if(c===92){if(at>=text.length)error();at++;}else if(c<32)error();
  }error();
 };
 function value(depth){
  if(depth>32||++nodes>10000)error();space();const c=text[at];
  if(c==='"'){string();return;}
  if(c==='{'){
   const keys=new Set();at++;space();if(text[at]==='}'){at++;return;}
   for(;;){space();if(text[at]!=='"')error();const k=string();if(keys.has(k))error();keys.add(k);space();if(text[at++]!==':')error();
    value(depth+1);space();const end=text[at++];if(end==='}')return;if(end!==',')error();
   }
  }
  if(c==='['){
   at++;space();if(text[at]===']'){at++;return;}
   for(;;){value(depth+1);space();const end=text[at++];if(end===']')return;if(end!==',')error();}
  }
  for(const literal of ['true','false','null'])if(text.startsWith(literal,at)){at+=literal.length;return;}
  const n=/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at));
  if(!n)error();at+=n[0].length;
 }
 value(0);space();if(at!==text.length)error();
 try{return JSON.parse(text);}catch{error();}
}
function stableVersion(v){
 if(!strictText(v,32)||! /^(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})$/.test(v))fail('invalid_update_version');
 return v.split('.').map(Number);
}
function compareStableVersions(a,b){
 const x=stableVersion(a),y=stableVersion(b);
 for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i]?1:-1;
 return 0;
}
const platformValid=(p,a)=>p==='darwin'&&a==='arm64'||p==='win32'&&a==='x64';
const productValid=v=>strictText(v,120)&&/^[a-z0-9][a-z0-9-]{0,62}(?:\.[a-z0-9][a-z0-9-]{0,62})*$/.test(v);
const tokenValid=v=>strictText(v,64)&&/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)&&!v.includes('..')&&!v.endsWith('.');
function fileSegment(s){
 return strictText(s,128)&&/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)&&!s.includes('..')&&!s.endsWith('.')&&
 !/^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s)&&!/~\d+(?:\.|$)/.test(s);
}
function safeRelative(v){
 return strictText(v,512)&&v.split('/').length<=16&&v.split('/').every(fileSegment);
}
function originValid(v){
 if(!strictText(v,512)||!v.startsWith('https://'))return false;
 try{
  const u=new URL(v),host=u.hostname;
  const validHost=host.startsWith('[')&&host.endsWith(']')?isIP(host.slice(1,-1))===6:
   isIP(host)===4||host.length<=253&&host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  return u.protocol==='https:'&&u.origin===v&&u.pathname==='/'&&!u.username&&!u.password&&!u.search&&!u.hash&&validHost;
 }catch{return false;}
}
function publicKey(pem){
 if(typeof pem!=='string'||pem.length>2048)fail('invalid_update_trust');
 const normalized=pem.replace(/\r\n/g,'\n');
 const m=/^-----BEGIN PUBLIC KEY-----\n([A-Za-z0-9+/=\n]+)\n-----END PUBLIC KEY-----\n?$/.exec(normalized);
 if(!m)fail('invalid_update_trust');
 try{
  const key=crypto.createPublicKey({key:normalized,format:'pem',type:'spki'});
  if(key.asymmetricKeyType!=='ed25519'||key.type!=='public'||key.export({type:'spki',format:'der'}).toString('base64')!==m[1].replace(/\n/g,''))fail('invalid_update_trust');
  return key;
 }catch{fail('invalid_update_trust');}
}
const trusted=new WeakMap();
function validateUpdateTrust(raw,{platform=process.platform,arch=process.arch,productId='cn.kakamaker.desktop',channel='stable'}={}){
 if(!exact(raw,TRUST_KEYS)||raw.schema!==1||!platformValid(platform,arch)||raw.platform!==platform||raw.arch!==arch||
    !productValid(productId)||raw.product_id!==productId||channel!=='stable'||raw.channel!==channel||
    !originValid(raw.origin)||!safeRelative(raw.feed_path)||!raw.feed_path.startsWith('updates/')||!raw.feed_path.endsWith('.json')||
    !tokenValid(raw.key_id))fail('invalid_update_trust');
 const key=publicKey(raw.public_key);
 const clean=Object.freeze({schema:1,product_id:productId,channel,platform,arch,origin:raw.origin,feed_path:raw.feed_path,key_id:raw.key_id,
  public_key:key.export({type:'spki',format:'pem'}).toString()});
 trusted.set(clean,key);return clean;
}
function trustedKey(trust){if(!trust||!trusted.has(trust))fail('invalid_update_trust');return trusted.get(trust);}
const b64url=(v,max)=>{
 if(typeof v!=='string'||!v.length||v.length>max||! /^[A-Za-z0-9_-]+$/.test(v))fail('invalid_update_metadata');
 const b=Buffer.from(v,'base64url');if(b.toString('base64url')!==v)fail('invalid_update_metadata');return b;
};
function envelopeParts(input,trust){
 let raw=null,env=input;
 if(typeof input==='string'||Buffer.isBuffer(input)||input instanceof Uint8Array){
  raw=boundedBytes(input);env=parseStrictJson(raw);
 }
 if(!exact(env,ENVELOPE_KEYS)||env.schema!==1||typeof env.key_id!=='string'||typeof env.payload!=='string'||typeof env.signature!=='string')fail('invalid_update_metadata');
 if(env.payload.length>MAX_ENVELOPE_BYTES||env.signature.length>100||env.key_id.length>64)fail('update_too_large');
 if(env.key_id!==trust.key_id)fail('update_signature_invalid');
 const clean={schema:1,key_id:env.key_id,payload:env.payload,signature:env.signature},canonical=Buffer.from(JSON.stringify(clean));
 if(canonical.length>MAX_ENVELOPE_BYTES)fail('update_too_large');
 if(raw&&!raw.equals(canonical)&&!raw.equals(Buffer.concat([canonical,Buffer.from('\n')])))fail('invalid_update_metadata');
 const bytes=b64url(env.payload,MAX_ENVELOPE_BYTES),signature=b64url(env.signature,86);
 if(signature.length!==64)fail('invalid_update_metadata');
 return {bytes,signature};
}
function timestamp(v){
 if(!strictText(v,24)||! /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))fail('invalid_update_metadata');
 const n=Date.parse(v);if(!Number.isFinite(n)||new Date(n).toISOString()!==v)fail('invalid_update_metadata');return n;
}
function normalizedNotes(notes){
 if(!Array.isArray(notes)||notes.length>12||Object.keys(notes).length!==notes.length)fail('invalid_update_metadata');
 let sum=0;const copy=[];
 for(const note of notes){
  if(!strictText(note,500)||!note.trim()||Buffer.byteLength(note)>2000||
    /(?:\b[a-z][a-z0-9+.-]*:\/\/|www\.|(?:javascript|mailto|file|data):|<\/?[a-z][^>]*>)/i.test(note))fail('invalid_update_metadata');
  sum+=note.length;copy.push(note);
 }
 if(sum>6000)fail('invalid_update_metadata');return copy;
}
function normalizePayload(raw,trust,now){
 if(!exact(raw,PAYLOAD_KEYS)||raw.schema!==1||!Number.isSafeInteger(raw.sequence)||raw.sequence<=0||!Number.isSafeInteger(now)||now<0)fail('invalid_update_metadata');
 if(raw.product_id!==trust.product_id||raw.channel!==trust.channel||raw.platform!==trust.platform||raw.arch!==trust.arch)fail('update_identity_mismatch');
 stableVersion(raw.version);
 const issued=timestamp(raw.issued_at),expires=timestamp(raw.expires_at);
 if(issued>now+MAX_FUTURE_SKEW_MS||expires<=issued||expires-issued>MAX_VALIDITY_MS)fail('invalid_update_metadata');
 if(expires<=now)fail('update_expired');
 const notes=normalizedNotes(raw.notes),a=raw.artifact;
 if(!exact(a,ARTIFACT_KEYS)||!fileSegment(a.name)||!safeRelative(a.path)||a.path.split('/').at(-1)!==a.name||
    !Number.isSafeInteger(a.bytes)||a.bytes<=0||a.bytes>MAX_ARTIFACT_BYTES||!isSha(a.sha256))fail('invalid_update_metadata');
 return {schema:1,product_id:trust.product_id,channel:trust.channel,platform:trust.platform,arch:trust.arch,version:raw.version,sequence:raw.sequence,
  issued_at:raw.issued_at,expires_at:raw.expires_at,notes,artifact:{name:a.name,path:a.path,bytes:a.bytes,sha256:a.sha256}};
}
function normalizePrior(prior){
 if(prior==null)return null;
 if(!exact(prior,['sequence','version','digest'])||!Number.isSafeInteger(prior.sequence)||prior.sequence<=0||!isSha(prior.digest))fail('update_state_invalid');
 try{stableVersion(prior.version);}catch{fail('update_state_invalid');}
 return {sequence:prior.sequence,version:prior.version,digest:prior.digest};
}
function checkedResult(payload,bytes,trust,currentVersion,prior){
 const currentComparison=compareStableVersions(payload.version,currentVersion),pin=normalizePrior(prior),digest=canonicalHash(bytes);
 if(currentComparison<0||pin&&(payload.sequence<pin.sequence||payload.sequence===pin.sequence&&(digest!==pin.digest||payload.version!==pin.version)||
  payload.sequence>pin.sequence&&compareStableVersions(payload.version,pin.version)<0))fail('update_replay');
 const {version,sequence,issued_at,expires_at,product_id,channel,platform,arch}=payload;
 const artifact=Object.freeze({...payload.artifact,url:trust.origin+'/'+payload.artifact.path});
 return Object.freeze({available:currentComparison>0,product_id,channel,platform,arch,version,sequence,issued_at,expires_at,
  notes:Object.freeze([...payload.notes]),artifact,prior:Object.freeze({sequence,version,digest})});
}
function verifySignedUpdate(envelope,{trust,currentVersion,prior=null,now=Date.now()}={}){
 const key=trustedKey(trust),{bytes,signature}=envelopeParts(envelope,trust);
 // Do not parse or use any payload-controlled field before verification.
 let verified=false;try{verified=crypto.verify(null,bytes,key,signature);}catch{fail('update_signature_invalid');}
 if(!verified)fail('update_signature_invalid');
 const payload=normalizePayload(parseStrictJson(bytes),trust,now);
 if(!bytes.equals(Buffer.from(JSON.stringify(payload))))fail('invalid_update_metadata');
 return checkedResult(payload,bytes,trust,currentVersion,prior);
}
function signUpdate({trust,privateKey,payload,now=Date.now()}={}){
 const key=trustedKey(trust);let secret;
 try{
  secret=privateKey instanceof crypto.KeyObject?privateKey:crypto.createPrivateKey(privateKey);
  if(secret.type!=='private'||secret.asymmetricKeyType!=='ed25519'||!crypto.createPublicKey(secret).export({type:'spki',format:'der'}).equals(key.export({type:'spki',format:'der'})))fail('update_key_mismatch');
 }catch{fail('update_key_mismatch');}
 const clean=normalizePayload(payload,trust,now),bytes=Buffer.from(JSON.stringify(clean)),signature=crypto.sign(null,bytes,secret);
 const envelope={schema:1,key_id:trust.key_id,payload:bytes.toString('base64url'),signature:signature.toString('base64url')};
 if(Buffer.byteLength(JSON.stringify(envelope))>MAX_ENVELOPE_BYTES)fail('update_too_large');
 return Object.freeze(envelope);
}
function cancelBody(body){try{const pending=body?.cancel();pending?.catch?.(()=>{});}catch{/* underlying stream already closed */}}
async function fetchSignedUpdate({trust,currentVersion,prior=null,fetchImpl=globalThis.fetch,now=undefined,signal,timeoutMs=10000}={}){
 trustedKey(trust);stableVersion(currentVersion);const pin=normalizePrior(prior);
 if(typeof fetchImpl!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000||signal?.aborted)fail('update_transport_failed');
 if(signal!=null&&(typeof signal.addEventListener!=='function'||typeof signal.removeEventListener!=='function'))fail('update_transport_failed');
 const controller=new AbortController(),url=trust.origin+'/'+trust.feed_path;let reader,finished=false,rejectAbort;
 const abortPromise=new Promise((_,reject)=>{rejectAbort=reject;});
 const abort=()=>{controller.abort();cancelBody(reader);rejectAbort(new SignedUpdateError('update_transport_failed'));};
 const timer=setTimeout(abort,timeoutMs);
 signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 const task=async()=>{
  if(controller.signal.aborted)fail('update_transport_failed');
  let response;
  try{response=await fetchImpl(url,{method:'GET',headers:{Accept:'application/json'},credentials:'omit',redirect:'error',cache:'no-store',
   referrerPolicy:'no-referrer',signal:controller.signal});}catch{fail('update_transport_failed');}
  if(controller.signal.aborted||!response||!response.ok||response.status!==200||response.redirected||
     response.url&&response.url!==url||!response.headers||! /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get('content-type')||'')){
   cancelBody(response?.body);fail('update_transport_failed');
  }
  const length=response.headers.get('content-length');
  if(length!==null){if(!/^(?:0|[1-9][0-9]{0,15})$/.test(length)){cancelBody(response.body);fail('update_transport_failed');}
   if(Number(length)>MAX_ENVELOPE_BYTES){cancelBody(response.body);fail('update_too_large');}}
  if(!response.body||typeof response.body.getReader!=='function')fail('update_transport_failed');
  reader=response.body.getReader();const chunks=[];let total=0;
  try{
   for(;;){
    const {done,value}=await reader.read();if(controller.signal.aborted)fail('update_transport_failed');
    if(done){finished=true;break;}
    if(!(value instanceof Uint8Array))fail('update_transport_failed');
    total+=value.byteLength;if(total>MAX_ENVELOPE_BYTES)fail('update_too_large');if(value.byteLength)chunks.push(Buffer.from(value));
   }
  }catch(e){if(e instanceof SignedUpdateError)throw e;fail('update_transport_failed');}
  finally{if(!finished)cancelBody(reader);try{reader.releaseLock();}catch{}}
  return verifySignedUpdate(Buffer.concat(chunks,total),{trust,currentVersion,prior:pin,now:now??Date.now()});
 };
 try{return await Promise.race([task(),abortPromise]);}
 catch(e){if(e instanceof SignedUpdateError)throw e;fail('update_transport_failed');}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(!finished){controller.abort();cancelBody(reader);}}
}
module.exports={validateUpdateTrust,parseStrictJson,compareStableVersions,signUpdate,verifySignedUpdate,fetchSignedUpdate,
 SignedUpdateError,MAX_ENVELOPE_BYTES,MAX_ARTIFACT_BYTES};
