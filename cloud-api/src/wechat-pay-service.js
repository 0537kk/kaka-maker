// WeChat Pay APIv3 Native, public-key mode. No SDK downloads, no client-side
// merchant credential, no simulation fallback. Business settlement belongs
// to the order ledger; this module only authenticates wire messages.
import fs from 'node:fs';
import crypto from 'node:crypto';
import {TextDecoder} from 'node:util';
import {HttpError} from './crud.js';

const ORIGIN='https://api.mch.weixin.qq.com';
const NATIVE_PATH='/v3/pay/transactions/native',ORDER_PATH='/v3/pay/transactions/out-trade-no/',REFUND_PATH='/v3/refund/domestic/refunds';
const SIGNATURE_TYPE='WECHATPAY2-SHA256-RSA2048';
const MAX_BYTES=1024*1024,MAX_KEY_BYTES=32768,MAX_CIPHERTEXT_BYTES=768*1024,TIMEOUT_MS=10000,CLOCK_WINDOW=300;
const ORDER=/^[A-Za-z0-9_\-|*]{6,32}$/;
const states=new Set(['SUCCESS','REFUND','NOTPAY','CLOSED','REVOKED','USERPAYING','PAYERROR']);
const refundStates=new Set(['SUCCESS','CLOSED','PROCESSING','ABNORMAL']);
const refundEvents=new Set(['REFUND.SUCCESS','REFUND.CLOSED','REFUND.ABNORMAL']);
const REFUND_NO=/^[A-Za-z0-9_\-|*@]{1,64}$/;
const credentials=new WeakMap(),safeErrors=new WeakSet();
const safeError=(status,message,code)=>{const e=new HttpError(status,message,code);safeErrors.add(e);return e;};
const unavailable=()=>safeError(503,'微信支付通道尚未启用或配置不完整。','payment_unavailable');
const invalidRequest=()=>safeError(400,'微信支付订单参数不符合要求。','invalid_payment_request');
const upstreamError=()=>safeError(502,'无法确认微信支付服务响应，请保留订单并重新核对。','wechat_upstream_error');
const invalidSignature=notify=>safeError(notify?401:502,'微信支付报文的签名或时间校验未通过。','wechat_signature_invalid');
const invalidNotification=()=>safeError(400,'微信支付通知格式或内容校验未通过。','wechat_notification_invalid');
const missingOrder=()=>safeError(404,'微信支付已确认该商户订单不存在。','wechat_order_not_found');
const missingRefund=()=>safeError(404,'微信支付已确认该商户退款单不存在。','wechat_refund_not_found');
const refundsDisabled=()=>safeError(503,'微信原路退款申请尚未启用。','wechat_refunds_disabled');
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const cleanText=(value,max,min=1)=>typeof value==='string'&&value.length>=min&&[...value].length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
const orderValid=value=>typeof value==='string'&&ORDER.test(value);
const refundNoValid=value=>typeof value==='string'&&REFUND_NO.test(value);
const providerIdValid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,32}$/.test(value);

function publicConfig(mode,reason,metadata={}){
  const available=mode==='wechat'||mode==='dev',simulation_allowed=mode==='dev';
  return Object.freeze({mode,available,methods:Object.freeze(mode==='wechat'?['wechat']:simulation_allowed?['wechat','alipay']:[]),simulation_allowed,refunds_enabled:false,reason,...metadata});
}
function boundedFile(file){
  if(typeof file!=='string'||!file||file.length>4096||file.includes('\0'))throw Error('invalid key path');
  // Only bounded regular files; a configured pipe/device must never make
  // config reading block or stream arbitrary bytes.
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK);
  try{
    const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size<1||stat.size>MAX_KEY_BYTES)throw Error('invalid key file');
    const result=Buffer.alloc(MAX_KEY_BYTES+1);let count=0;
    while(count<result.length){
      const n=fs.readSync(fd,result,count,result.length-count,null);if(n===0)break;count+=n;
    }
    if(count<1||count>MAX_KEY_BYTES||count!==stat.size)throw Error('key file changed');
    return result.subarray(0,count);
  }finally{fs.closeSync(fd);}
}
function rsa2048(key){return key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails?.modulusLength===2048;}
function validNotifyUrl(value){
  if(typeof value!=='string'||value.length>255||/[\x00-\x20\x7f\\]/.test(value))return null;
  let u;try{u=new URL(value);}catch{return null;}
  if(u.protocol!=='https:'||!u.hostname||u.username||u.password||u.search||u.hash||u.pathname!=='/api/payments/wechat/notify'||
     !/^https:\/\/[^/?#]+\/api\/payments\/wechat\/notify$/.test(value)||u.href.length>255)return null;
  return u.href;
}

/** Credentials are read only from the explicit server environment and kept in
 * a private WeakMap, never included in status DTOs or raw exception messages. */
export function getPaymentConfig(env=process.env){
  const mode=env?.KAKA_PAYMENT_MODE;
  if(mode==='dev')return env.NODE_ENV==='production'?publicConfig('disabled','production_simulation_disabled'):publicConfig('dev','development_simulation');
  if(mode!=='wechat')return publicConfig('disabled',mode&&mode!=='disabled'?'unsupported_payment_mode':'payment_disabled');
  try{
    const appid=env.KAKA_WXPAY_APPID,mchid=env.KAKA_WXPAY_MCHID,merchantSerial=env.KAKA_WXPAY_MERCHANT_SERIAL,platformKeyId=env.KAKA_WXPAY_PLATFORM_KEY_ID;
    const apiKey=env.KAKA_WXPAY_API_V3_KEY,notifyUrl=validNotifyUrl(env.KAKA_WXPAY_NOTIFY_URL);
    if(typeof appid!=='string'||!/^wx[A-Za-z0-9]{16,30}$/.test(appid)||typeof mchid!=='string'||!/^\d{6,32}$/.test(mchid)||
       typeof merchantSerial!=='string'||!/^[0-9A-Fa-f]{16,64}$/.test(merchantSerial)||
       typeof platformKeyId!=='string'||!/^PUB_KEY_ID_\d{1,52}$/.test(platformKeyId)||
       typeof apiKey!=='string'||Buffer.byteLength(apiKey,'utf8')!==32||/[\x00-\x1f\x7f]/.test(apiKey)||!notifyUrl)throw Error('invalid configuration');
    const merchantPem=boundedFile(env.KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE),platformPem=boundedFile(env.KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE);
    let merchantPrivate,platformPublic;
    try{
      if(!/^-----BEGIN (?:RSA )?PRIVATE KEY-----\r?\n/.test(merchantPem.toString('ascii'))||
         !/^-----BEGIN (?:RSA )?PUBLIC KEY-----\r?\n/.test(platformPem.toString('ascii')))throw Error('wrong key format');
      merchantPrivate=crypto.createPrivateKey({key:merchantPem,format:'pem'});
      platformPublic=crypto.createPublicKey({key:platformPem,format:'pem'});
    }finally{merchantPem.fill(0);platformPem.fill(0);}
    if(!rsa2048(merchantPrivate)||!rsa2048(platformPublic)||
       crypto.createPublicKey(merchantPrivate).export({type:'spki',format:'der'}).equals(platformPublic.export({type:'spki',format:'der'})))
      throw Error('invalid RSA key');
    // Refund notification has an independent route, derived only from the
    // already validated merchant server origin. No request may supply it.
    const refundNotifyUrl=new URL('/api/payments/wechat/refund-notify',notifyUrl).href;
    const refunds_enabled=env.KAKA_WXPAY_REFUNDS_ENABLED==='true'&&refundNotifyUrl.length<=256;
    const config=publicConfig('wechat','wechat_ready',{appid,mchid,refunds_enabled});
    credentials.set(config,{merchantPrivate,platformPublic,merchantSerial:merchantSerial.toUpperCase(),platformKeyId,apiKey:Buffer.from(apiKey,'utf8'),notifyUrl,refundNotifyUrl});
    return config;
  }catch{return publicConfig('disabled','wechat_configuration_invalid');}
}
export function paymentStatus(config=getPaymentConfig()){
  const mode=config?.mode==='wechat'&&credentials.has(config)?'wechat':config?.mode==='dev'&&config?.available===true&&config?.simulation_allowed===true?'dev':'disabled';
  return {mode,available:mode!=='disabled',methods:mode==='wechat'?['wechat']:mode==='dev'?['wechat','alipay']:[],simulation_allowed:mode==='dev',refunds_enabled:mode==='wechat'&&config.refunds_enabled===true,
    reason:mode==='wechat'?'wechat_ready':mode==='dev'?'development_simulation':['production_simulation_disabled','wechat_configuration_invalid','unsupported_payment_mode','payment_disabled'].includes(config?.reason)?config.reason:'payment_disabled'};
}

// Strict canonical base64: Node's permissive decoder alone also accepts
// invalid characters and non-canonical padding. No sign-test or alternate key.
function base64(value,max,exact){
  if(typeof value!=='string'||!value.length||value.length>max||value.length%4!==0||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))return null;
  const bytes=Buffer.from(value,'base64');
  return (exact===undefined||bytes.length===exact)&&bytes.toString('base64')===value?bytes:null;
}
function header(headers,name,optional=false){
  if(!headers)throw Error('headers');
  let value;
  if(typeof headers.get==='function')value=headers.get(name);
  else{
    const entries=Object.entries(headers).filter(([k])=>k.toLowerCase()===name);
    if(entries.length>1)throw Error('duplicate header');
    value=entries[0]?.[1];
  }
  if(value===undefined||value===null){if(optional)return null;throw Error('missing header');}
  if(typeof value!=='string'||!value.length)throw Error('invalid header');
  return value;
}
function clockSeconds(now){
  const ms=now();if(typeof ms!=='number'||!Number.isFinite(ms)||ms<0)throw Error('clock');
  return Math.floor(ms/1000);
}
function verifyRaw(creds,headers,raw,now,notify=false){
  try{
    if(!Buffer.isBuffer(raw)||raw.length>MAX_BYTES)throw Error('body');
    const stamp=header(headers,'wechatpay-timestamp'),nonce=header(headers,'wechatpay-nonce'),serial=header(headers,'wechatpay-serial');
    const type=header(headers,'wechatpay-signature-type',true),signed=header(headers,'wechatpay-signature');
    if(serial!==creds.platformKeyId||(type!==null&&type!==SIGNATURE_TYPE)||!/^\d{1,12}$/.test(stamp)||
       !integer(Number(stamp),1,Number.MAX_SAFE_INTEGER)||String(Number(stamp))!==stamp||
       Math.abs(Number(stamp)-clockSeconds(now))>CLOCK_WINDOW||!/^[A-Za-z0-9_-]{1,64}$/.test(nonce))throw Error('signature metadata');
    const signature=base64(signed,344,256);if(!signature)throw Error('signature bytes');
    const message=Buffer.concat([Buffer.from(stamp+'\n'+nonce+'\n','utf8'),raw,Buffer.from('\n')]);
    if(!crypto.verify('RSA-SHA256',message,{key:creds.platformPublic,padding:crypto.constants.RSA_PKCS1_PADDING},signature))throw Error('invalid signature');
  }catch{throw invalidSignature(notify);}
}

const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
function strictJson(raw,onInvalid){
  try{
    const text=utf8.decode(raw),parsed=JSON.parse(text);
    if(!object(parsed))throw Error('not an object');
    // JSON.parse accepts repeated keys. Reject them (including escaped keys)
    // and excessive nesting before trusting any signed financial field.
    let i=0,nodes=0;
    const ws=()=>{while(i<text.length&&/[\x20\t\r\n]/.test(text[i]))i++;};
    function string(){
      const start=i++;
      while(text[i]!=='"'){if(text[i]==='\\')i++;i++;if(i>=text.length)throw Error('string');}
      i++;return JSON.parse(text.slice(start,i));
    }
    function visit(depth){
      if(depth>32||++nodes>100000)throw Error('complex JSON');
      ws();
      if(text[i]==='{'){
        i++;ws();const keys=new Set();
        if(text[i]==='}'){i++;return;}
        for(;;){
          ws();const key=string();if(keys.has(key))throw Error('duplicate key');keys.add(key);ws();i++;
          visit(depth+1);ws();if(text[i++]==='}')return;
        }
      }else if(text[i]==='['){
        i++;ws();if(text[i]===']'){i++;return;}
        for(;;){visit(depth+1);ws();if(text[i++]==']')return;}
      }else if(text[i]==='"'){string();}
      else{while(i<text.length&&!/[\x20\t\r\n,}\]]/.test(text[i]))i++;}
    }
    visit(0);ws();if(i!==text.length)throw Error('trailing bytes');return parsed;
  }catch{throw onInvalid();}
}
function rfc3339(value){
  if(typeof value!=='string'||value.length>64)return false;
  const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if(!m)return false;
  const [year,month,day,hour,minute,second,offHour,offMin]=m.slice(1).map(Number);
  const leap=year%4===0&&(year%100!==0||year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  return year>=1&&month>=1&&month<=12&&day>=1&&day<=days[month-1]&&hour<=23&&minute<=59&&second<=59&&
    (m[7]===undefined||offHour<=23&&offMin<=59)&&Number.isFinite(Date.parse(value));
}
function normalizeTransaction(raw,config,{requestedOrder,notify=false}={}){
  const bad=notify?invalidNotification:upstreamError;
  if(!object(raw)||raw.appid!==config.appid||raw.mchid!==config.mchid||!orderValid(raw.out_trade_no)||
     requestedOrder!==undefined&&raw.out_trade_no!==requestedOrder||
     typeof raw.trade_state!=='string'||!states.has(raw.trade_state)||!cleanText(raw.trade_state_desc,256))throw bad();
  const paid=raw.trade_state==='SUCCESS'||raw.trade_state==='REFUND';
  if(notify&&raw.trade_state!=='SUCCESS')throw bad();
  if((paid||raw.trade_type!==undefined)&&raw.trade_type!=='NATIVE')throw bad();
  const result={appid:raw.appid,mchid:raw.mchid,out_trade_no:raw.out_trade_no,trade_state:raw.trade_state,trade_state_desc:raw.trade_state_desc};
  if(raw.trade_type!==undefined)result.trade_type=raw.trade_type;
  if(paid||raw.transaction_id!==undefined){
    if(typeof raw.transaction_id!=='string'||!/^[A-Za-z0-9_-]{1,32}$/.test(raw.transaction_id))throw bad();
    result.transaction_id=raw.transaction_id;
  }
  if(paid||raw.success_time!==undefined){if(!rfc3339(raw.success_time))throw bad();result.success_time=raw.success_time;}
  if(paid||raw.amount!==undefined){
    if(!object(raw.amount))throw bad();
    const a=raw.amount,amount={};
    if(paid||a.total!==undefined){if(!integer(a.total,1,2147483647))throw bad();amount.total=a.total;}
    if(paid||a.currency!==undefined){if(a.currency!=='CNY')throw bad();amount.currency=a.currency;}
    if(notify||a.payer_total!==undefined){
      if(!integer(a.payer_total,0,2147483647)||a.total!==undefined&&a.payer_total>a.total)throw bad();
      amount.payer_total=a.payer_total;
    }
    if(notify||a.payer_currency!==undefined){if(a.payer_currency!=='CNY')throw bad();amount.payer_currency=a.payer_currency;}
    result.amount=amount;
  }
  // Payer openid, bank, custom attachment and arbitrary provider data are
  // intentionally discarded rather than copied into the order ledger.
  return result;
}
// Ordinary domestic refund replies intentionally omit appid/mchid. Merchant
// identity is the authenticated outbound API context; all four identifiers
// and the full amount must independently match the immutable local snapshot.
// A notification instead contains mchid but no currency or refund channel.
function normalizeRefund(raw,config,{requestedRefund,original,notify=false,eventType}={}){
  const bad=notify?invalidNotification:upstreamError;
  if(!object(raw)||!providerIdValid(raw.refund_id)||!refundNoValid(raw.out_refund_no)||
     !providerIdValid(raw.transaction_id)||!orderValid(raw.out_trade_no)||
     requestedRefund!==undefined&&raw.out_refund_no!==requestedRefund||
     original&&(raw.out_refund_no!==original.out_refund_no||raw.transaction_id!==original.transaction_id||raw.out_trade_no!==original.out_trade_no)||
     raw.mchid!==undefined&&raw.mchid!==config.mchid||raw.appid!==undefined&&raw.appid!==config.appid)throw bad();
  const status=notify?raw.refund_status:raw.status;
  if(!refundStates.has(status)||notify&&(raw.mchid!==config.mchid||eventType!=='REFUND.'+status||!refundEvents.has(eventType))||
     (!notify||raw.channel!==undefined)&&raw.channel!=='ORIGINAL')throw bad();
  const result={refund_id:raw.refund_id,out_refund_no:raw.out_refund_no,transaction_id:raw.transaction_id,out_trade_no:raw.out_trade_no,status};
  if(notify)result.mchid=raw.mchid;
  else{
    if(!rfc3339(raw.create_time))throw bad();
    result.channel=raw.channel;result.create_time=raw.create_time;
  }
  if(status==='SUCCESS'||raw.success_time!==undefined){if(!rfc3339(raw.success_time))throw bad();result.success_time=raw.success_time;}
  const a=raw.amount;
  if(!object(a)||!integer(a.total,1,2147483647)||a.refund!==a.total||
     original&&a.total!==original.amount_fen||
     !integer(a.payer_total,0,a.total)||!integer(a.payer_refund,0,a.payer_total)||
     (!notify||a.currency!==undefined)&&a.currency!=='CNY')throw bad();
  const amount={total:a.total,refund:a.refund,payer_total:a.payer_total,payer_refund:a.payer_refund};
  if(!notify){
    if(!integer(a.settlement_total,0,a.total)||!integer(a.settlement_refund,0,a.settlement_total)||!integer(a.discount_refund,0,a.refund))throw bad();
    amount.settlement_total=a.settlement_total;amount.settlement_refund=a.settlement_refund;amount.discount_refund=a.discount_refund;amount.currency=a.currency;
  }
  // Do not expose the user's receiving account, funding source, or any
  // undisclosed identity/currency fields. In particular, a refund callback
  // cannot by itself establish the channel or currency.
  result.amount=amount;
  return result;
}
function decodeNotification(creds,headers,rawBody,now,{originalType,events,summaryMax}){
  if(!Buffer.isBuffer(rawBody)||rawBody.length===0||rawBody.length>MAX_BYTES)throw invalidNotification();
  verifyRaw(creds,headers,rawBody,now,true);
  const e=strictJson(rawBody,invalidNotification),r=e.resource;
  if(typeof e.id!=='string'||!/^[A-Za-z0-9_-]{1,36}$/.test(e.id)||!rfc3339(e.create_time)||!events.has(e.event_type)||
     e.resource_type!=='encrypt-resource'||!cleanText(e.summary,summaryMax)||!object(r)||r.original_type!==originalType||r.algorithm!=='AEAD_AES_256_GCM'||
     !cleanText(r.nonce,16)||Buffer.byteLength(r.nonce,'utf8')!==12||
     r.associated_data!==undefined&&(!cleanText(r.associated_data,16,0)||Buffer.byteLength(r.associated_data,'utf8')>16))throw invalidNotification();
  const encrypted=base64(r.ciphertext,MAX_BYTES);
  if(!encrypted||encrypted.length<17||encrypted.length>MAX_CIPHERTEXT_BYTES)throw invalidNotification();
  let clear;
  try{
    const decipher=crypto.createDecipheriv('aes-256-gcm',creds.apiKey,Buffer.from(r.nonce,'utf8'),{authTagLength:16});
    decipher.setAAD(Buffer.from(r.associated_data??'','utf8'));
    decipher.setAuthTag(encrypted.subarray(encrypted.length-16));
    clear=Buffer.concat([decipher.update(encrypted.subarray(0,-16)),decipher.final()]);
  }catch{throw invalidNotification();}
  try{return {id:e.id,event_type:e.event_type,create_time:e.create_time,payload:strictJson(clear,invalidNotification)};}
  finally{clear.fill(0);}
}
function validCodeUrl(value){
  if(typeof value!=='string'||value.length>256||!/^weixin:\/\/wxpay\/bizpayurl(?:\/up)?\?/.test(value)||/[\x00-\x20\x7f\\#]/.test(value))return false;
  try{
    const u=new URL(value);
    if(u.protocol!=='weixin:'||u.hostname!=='wxpay'||u.username||u.password||u.port||u.hash||
       !['/bizpayurl','/bizpayurl/up'].includes(u.pathname))return false;
    const seen=new Set();
    for(const [name,val] of u.searchParams){
      if(seen.has(name)||!/^[a-zA-Z0-9_]{1,32}$/.test(name)||!/^[A-Za-z0-9._~+\/=\-]{1,128}$/.test(val))return false;
      seen.add(name);
    }
    return seen.has('pr');
  }catch{return false;}
}
function discard(response){try{const p=response?.body?.cancel();p?.catch(()=>{});}catch{/* already closed */}}
async function boundedResponse(response,signal){
  if(!response||!integer(response.status,100,599)||!response.headers||response.redirected)throw upstreamError();
  const advertised=header(response.headers,'content-length',true);
  if(advertised!==null&&(!/^\d{1,15}$/.test(advertised)||Number(advertised)>MAX_BYTES)){discard(response);throw upstreamError();}
  if(response.body===null)return Buffer.alloc(0);
  if(typeof response.body?.getReader!=='function')throw upstreamError();
  const reader=response.body.getReader();const parts=[];let size=0,completed=false;
  try{
    const onAbort=()=>{try{reader.cancel().catch(()=>{});}catch{/* already closed */}};
    signal.addEventListener('abort',onAbort,{once:true});
    try{
      for(;;){
        if(signal.aborted)throw upstreamError();
        const {done,value}=await reader.read();if(done)break;
        if(!(value instanceof Uint8Array))throw upstreamError();
        size+=value.byteLength;if(size>MAX_BYTES)throw upstreamError();
        parts.push(Buffer.from(value));
      }
      if(signal.aborted)throw upstreamError();
      completed=true;return Buffer.concat(parts,size);
    }finally{signal.removeEventListener('abort',onAbort);}
  }finally{
    if(!completed)try{reader.cancel().catch(()=>{});}catch{/* already closed */}
    try{reader.releaseLock();}catch{/* stream closing */}
  }
}

export function createWechatPayClient({config=getPaymentConfig(),fetchImpl=fetch,now=()=>Date.now()}={}){
  function requireWechat(){const c=credentials.get(config);if(config?.mode!=='wechat'||!c)throw unavailable();return c;}
  async function exchange(method,path,body,operation){
    const c=requireWechat(),payload=body===undefined?'':JSON.stringify(body);
    const controller=new AbortController();let timer;
    try{
      const timestamp=String(clockSeconds(now)),nonce=crypto.randomBytes(16).toString('hex');
      const message=Buffer.from(method+'\n'+path+'\n'+timestamp+'\n'+nonce+'\n'+payload+'\n','utf8');
      const signature=crypto.sign('RSA-SHA256',message,{key:c.merchantPrivate,padding:crypto.constants.RSA_PKCS1_PADDING}).toString('base64');
      const headers={Accept:'application/json','User-Agent':'KAKA-Maker/1.0','Wechatpay-Serial':c.platformKeyId,
        Authorization:SIGNATURE_TYPE+' mchid="'+config.mchid+'",nonce_str="'+nonce+'",timestamp="'+timestamp+'",serial_no="'+c.merchantSerial+'",signature="'+signature+'"'};
      if(body!==undefined)headers['Content-Type']='application/json';
      const url=ORIGIN+path;
      const work=async()=>{
        const response=await fetchImpl(url,{method,headers,...(body!==undefined?{body:payload}:{}),signal:controller.signal,redirect:'error',cache:'no-store'});
        if(controller.signal.aborted||response?.redirected||response?.url&&response.url!==url){discard(response);throw upstreamError();}
        const raw=await boundedResponse(response,controller.signal);
        verifyRaw(c,response.headers,raw,now);
        if(operation==='close'&&response.status===204&&raw.length===0)return {closed:true};
        if(response.status===200&&operation!=='close')return strictJson(raw,upstreamError);
        // Never treat an unsigned/ambiguous error as a nonexistent order.
        if(operation==='query'&&response.status===404&&strictJson(raw,upstreamError).code==='ORDER_NOT_EXIST')throw missingOrder();
        if(operation==='refund-query'&&response.status===404&&strictJson(raw,upstreamError).code==='RESOURCE_NOT_EXISTS')throw missingRefund();
        throw upstreamError();
      };
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(upstreamError());},TIMEOUT_MS);});
      return await Promise.race([work(),timeout]);
    }catch(e){if(safeErrors.has(e))throw e;throw upstreamError();}
    finally{clearTimeout(timer);}
  }
  async function nativeCreate(input){
    const c=requireWechat();
    if(!object(input)||Object.keys(input).sort().join(',')!=='amount_fen,description,out_trade_no'||
       !orderValid(input.out_trade_no)||!integer(input.amount_fen,1,2147483647)||!cleanText(input.description,127)||!input.description.trim())throw invalidRequest();
    const payload={appid:config.appid,mchid:config.mchid,description:input.description,out_trade_no:input.out_trade_no,notify_url:c.notifyUrl,amount:{total:input.amount_fen,currency:'CNY'}};
    const result=await exchange('POST',NATIVE_PATH,payload,'create');
    if(!validCodeUrl(result.code_url))throw upstreamError();
    return {code_url:result.code_url};
  }
  async function query(out_trade_no){
    requireWechat();if(!orderValid(out_trade_no))throw invalidRequest();
    const uri=ORDER_PATH+encodeURIComponent(out_trade_no)+'?mchid='+encodeURIComponent(config.mchid);
    const result=await exchange('GET',uri,undefined,'query');
    return normalizeTransaction(result,config,{requestedOrder:out_trade_no});
  }
  async function close(out_trade_no){
    requireWechat();if(!orderValid(out_trade_no))throw invalidRequest();
    return exchange('POST',ORDER_PATH+encodeURIComponent(out_trade_no)+'/close',{mchid:config.mchid},'close');
  }
  async function refundCreate(input){
    const c=requireWechat();
    if(config.refunds_enabled!==true||c.refundNotifyUrl.length>256)throw refundsDisabled();
    if(!object(input)||Object.keys(input).sort().join(',')!=='amount_fen,out_refund_no,out_trade_no,transaction_id')throw invalidRequest();
    const original=Object.freeze({out_trade_no:input.out_trade_no,transaction_id:input.transaction_id,out_refund_no:input.out_refund_no,amount_fen:input.amount_fen});
    if(!orderValid(original.out_trade_no)||!providerIdValid(original.transaction_id)||!refundNoValid(original.out_refund_no)||
       !integer(original.amount_fen,1,2147483647))throw invalidRequest();
    // WeChat requires exactly one of transaction_id and out_trade_no in
    // the wire request; the latter is still mandatory for local matching.
    // Support only one full original-route refund, never partial/custom
    // accounts, caller-supplied URL, SMS, reason or arbitrary other fields.
    const payload={transaction_id:original.transaction_id,out_refund_no:original.out_refund_no,notify_url:c.refundNotifyUrl,
      amount:{refund:original.amount_fen,total:original.amount_fen,currency:'CNY'}};
    const result=await exchange('POST',REFUND_PATH,payload,'refund-create');
    // A signed 200 is acceptance, not business confirmation; only the
    // caller's subsequent authenticated refund query can finalize accounting.
    return normalizeRefund(result,config,{original});
  }
  async function queryRefund(out_refund_no){
    requireWechat();if(!refundNoValid(out_refund_no))throw invalidRequest();
    const result=await exchange('GET',REFUND_PATH+'/'+encodeURIComponent(out_refund_no),undefined,'refund-query');
    return normalizeRefund(result,config,{requestedRefund:out_refund_no});
  }
  function verifyNotification(headers,rawBody){
    const {id,event_type,create_time,payload}=decodeNotification(requireWechat(),headers,rawBody,now,{originalType:'transaction',events:new Set(['TRANSACTION.SUCCESS']),summaryMax:64});
    return {id,event_type,create_time,transaction:normalizeTransaction(payload,config,{notify:true})};
  }
  function verifyRefundNotification(headers,rawBody){
    // Existing refund results remain verifiable when new applications are
    // disabled, but still require fully configured merchant credentials.
    const {id,event_type,create_time,payload}=decodeNotification(requireWechat(),headers,rawBody,now,{originalType:'refund',events:refundEvents,summaryMax:16});
    return {id,event_type,create_time,refund:normalizeRefund(payload,config,{notify:true,eventType:event_type})};
  }
  return Object.freeze({nativeCreate,query,close,verifyNotification,refundCreate,queryRefund,verifyRefundNotification});
}
