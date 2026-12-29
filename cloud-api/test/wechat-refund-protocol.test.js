import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {HttpError} from '../src/crud.js';
import {getPaymentConfig,paymentStatus,createWechatPayClient} from '../src/wechat-pay-service.js';

const TIME=Date.parse('2026-12-29T12:00:00Z'),now=()=>TIME;
const HOST='https://api.mch.weixin.qq.com',ROOT='/v3/refund/domestic/refunds',APPID='wx1234567890abcdef',MCHID='1900000001',SERIAL='9'.repeat(40),KEY_ID='PUB_KEY_ID_3000000001',KEY='refund-fixture-0123456789abcdefgh'.slice(0,32);
const TRADE_NO='KK-order-1234567',TRANSACTION='4200001234567890123456789012',REFUND_NO='KK-refund_A|*@12345',REFUND_ID='50200207182018070300011301001',FEN=10000;
const INPUT={out_trade_no:TRADE_NO,transaction_id:TRANSACTION,out_refund_no:REFUND_NO,amount_fen:FEN};
const TIME_STR='2026-12-29T20:00:00+08:00',amount={total:FEN,refund:FEN,payer_total:FEN-100,payer_refund:FEN-100,settlement_total:FEN-50,settlement_refund:FEN-50,discount_refund:100,currency:'CNY'};
const result={refund_id:REFUND_ID,out_refund_no:REFUND_NO,transaction_id:TRANSACTION,out_trade_no:TRADE_NO,channel:'ORIGINAL',status:'PROCESSING',create_time:TIME_STR,amount};
const merchant=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),platform=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
function fixture(t,over={}){
 const dir=mkdtempSync(path.join(tmpdir(),'wechat-refund-protocol-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const privateFile=path.join(dir,'merchant.pem'),publicFile=path.join(dir,'platform.pem');
 writeFileSync(privateFile,merchant.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});writeFileSync(publicFile,platform.publicKey.export({type:'spki',format:'pem'}),{mode:0o600});
 const env={NODE_ENV:'test',KAKA_PAYMENT_MODE:'wechat',KAKA_WXPAY_REFUNDS_ENABLED:'true',KAKA_WXPAY_APPID:APPID,KAKA_WXPAY_MCHID:MCHID,KAKA_WXPAY_MERCHANT_SERIAL:SERIAL,KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:privateFile,KAKA_WXPAY_PLATFORM_KEY_ID:KEY_ID,KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:publicFile,KAKA_WXPAY_API_V3_KEY:KEY,KAKA_WXPAY_NOTIFY_URL:'https://fixture.invalid:9443/api/payments/wechat/notify',...over};
 return {env,config:getPaymentConfig(env)};
}
function headers(raw,{stamp=String(TIME/1000),nonce='fixture-refund-nonce',serial=KEY_ID,key=platform.privateKey}={}){
 return {'Wechatpay-Timestamp':stamp,'Wechatpay-Nonce':nonce,'Wechatpay-Serial':serial,'Wechatpay-Signature-Type':'WECHATPAY2-SHA256-RSA2048',
  'Wechatpay-Signature':crypto.sign('RSA-SHA256',Buffer.concat([Buffer.from(stamp+'\n'+nonce+'\n'),raw,Buffer.from('\n')]),key).toString('base64')};
}
function signed(value,{status=200,over={},raw=Buffer.from(JSON.stringify(value,null,2)+'\n')}={}){
 return new Response(raw,{status,headers:{'Content-Type':'application/json',...headers(raw),...over}});
}
function safe(e,code){
 assert.ok(e instanceof HttpError,e?.stack);if(code)assert.equal(e.code,code);
 assert.doesNotMatch(JSON.stringify(e)+e.message,/fixture-bank|private-fixture-text|PRIVATE KEY|merchant\.pem|platform\.pem|refund-fixture-0123456789abcdefgh/);
 return true;
}
function verifyRequest(url,opts,method,uri,body){
 const u=new URL(url);assert.equal(u.origin,HOST);assert.equal(u.pathname+u.search,uri);assert.equal(opts.method,method);assert.equal(opts.redirect,'error');assert.ok(opts.signal instanceof AbortSignal);
 const h=new Headers(opts.headers),auth=h.get('authorization');assert.equal(h.get('wechatpay-serial'),KEY_ID);assert.equal(h.get('accept'),'application/json');assert.match(auth,/^WECHATPAY2-SHA256-RSA2048 /);
 const f=Object.fromEntries([...auth.matchAll(/([a-z_]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
 assert.equal(f.mchid,MCHID);assert.equal(f.timestamp,String(TIME/1000));assert.equal(f.serial_no,SERIAL);
 const payload=opts.body??'';if(body)assert.deepEqual(JSON.parse(payload),body);else assert.equal(payload,'');
 assert.ok(crypto.verify('RSA-SHA256',Buffer.from(method+'\n'+uri+'\n'+f.timestamp+'\n'+f.nonce_str+'\n'+payload+'\n'),merchant.publicKey,Buffer.from(f.signature,'base64')));
}
function callback(transaction={},over={},resourceOver={}){
 const status=transaction.refund_status||'SUCCESS';
 const payload={mchid:MCHID,out_trade_no:TRADE_NO,transaction_id:TRANSACTION,out_refund_no:REFUND_NO,refund_id:REFUND_ID,refund_status:status,...(status==='SUCCESS'?{success_time:TIME_STR}:{}),user_received_account:'fixture-bank private',amount:{total:FEN,refund:FEN,payer_total:FEN-100,payer_refund:FEN-100},...transaction};
 const nonce='12byteNonce1',associated_data='refund',cipher=crypto.createCipheriv('aes-256-gcm',Buffer.from(KEY),Buffer.from(nonce));
 cipher.setAAD(Buffer.from(associated_data));const data=Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload))),cipher.final(),cipher.getAuthTag()]);
 return {id:'EV-refund-fixture-001',event_type:'REFUND.'+status,resource_type:'encrypt-resource',create_time:TIME_STR,summary:'退款通知',resource:{original_type:'refund',algorithm:'AEAD_AES_256_GCM',nonce,associated_data,ciphertext:data.toString('base64'),...resourceOver},...over};
}
test('退款默认关闭且仅real配置显式 env=true 开启；关闭后仍可查单和验退款通知',async t=>{
 const live=fixture(t);assert.equal(live.config.refunds_enabled,true);assert.equal(paymentStatus(live.config).refunds_enabled,true);
 for(const opts of [{KAKA_WXPAY_REFUNDS_ENABLED:undefined},{KAKA_WXPAY_REFUNDS_ENABLED:'false'},{KAKA_WXPAY_REFUNDS_ENABLED:'TRUE'},{KAKA_PAYMENT_MODE:'disabled'},{KAKA_PAYMENT_MODE:'dev'},{KAKA_PAYMENT_MODE:'dev',NODE_ENV:'production'},{KAKA_WXPAY_API_V3_KEY:'invalid'}]){
  const c=getPaymentConfig({...live.env,...opts});assert.equal(c.refunds_enabled,false);assert.equal(paymentStatus(c).refunds_enabled,false);
 }
 const closed=getPaymentConfig({...live.env,KAKA_WXPAY_REFUNDS_ENABLED:'false'});assert.equal(closed.available,true);
 let calls=0;
 const client=createWechatPayClient({config:closed,now,fetchImpl:async(url,opts)=>{calls++;verifyRequest(url,opts,'GET',ROOT+'/'+encodeURIComponent(REFUND_NO));return signed({...result,funds_account:'BASIC',user_received_account:'fixture-bank'});}});
 await assert.rejects(client.refundCreate(INPUT),e=>safe(e,'wechat_refunds_disabled'));assert.equal(calls,0);
 assert.deepEqual(await client.queryRefund(REFUND_NO),result);assert.equal(calls,1);
 const raw=Buffer.from(JSON.stringify(callback()));const event=client.verifyRefundNotification(headers(raw),raw);assert.equal(event.refund.status,'SUCCESS');assert.equal(calls,1);
 const disabled=getPaymentConfig({KAKA_PAYMENT_MODE:'disabled'}),noClient=createWechatPayClient({config:disabled,fetchImpl:()=>assert.fail('disabled mode accessed upstream')});
 await assert.rejects(noClient.queryRefund(REFUND_NO),e=>safe(e,'payment_unavailable'));assert.throws(()=>noClient.verifyRefundNotification(headers(raw),raw),e=>safe(e,'payment_unavailable'));
});
test('真实退款申请签名固定POST/transaction_id二选一、全额CNY、可信固定退款回调URL；仅返回最小受理状态',async t=>{
 const {config}=fixture(t);let calls=0;let reply={...result,funds_account:'BASIC',user_received_account:'fixture-bank'};
 const client=createWechatPayClient({config,now,fetchImpl:async(url,opts)=>{
  calls++;verifyRequest(url,opts,'POST',ROOT,{transaction_id:TRANSACTION,out_refund_no:REFUND_NO,notify_url:'https://fixture.invalid:9443/api/payments/wechat/refund-notify',amount:{refund:FEN,total:FEN,currency:'CNY'}});return signed(reply);
 }});
 assert.deepEqual(await client.refundCreate(INPUT),result);assert.equal(calls,1);
 // Transport may report SUCCESS at acceptance; adapter returns the actual
 // signed status but never performs business settlement or fabricates IDs.
 reply={...reply,status:'SUCCESS',success_time:TIME_STR};
 assert.deepEqual(await client.refundCreate(INPUT),{...result,status:'SUCCESS',success_time:TIME_STR});assert.equal(calls,2);
 for(const invalid of [{...INPUT,amount_fen:0},{...INPUT,amount_fen:100.1},{...INPUT,amount_fen:'100'},{...INPUT,transaction_id:'../x'},{...INPUT,out_trade_no:'../x'},{...INPUT,out_refund_no:'a'.repeat(65)},{...INPUT,out_refund_no:'foo/../../bar'},{...INPUT,currency:'USD'},{...INPUT,reason:'unexpected external message'},{...INPUT,notify_url:'https://evil.invalid'}])
   await assert.rejects(client.refundCreate(invalid),e=>safe(e,'invalid_payment_request'));
 assert.equal(calls,2);
 for(const invalid of [{...result,out_trade_no:'KK-other-123456'},{...result,transaction_id:'999900000000000'},{...result,out_refund_no:'other-refund-id'},{...result,amount:{...amount,total:FEN+1,refund:FEN+1}}]){
  reply=invalid;await assert.rejects(client.refundCreate(INPUT),e=>safe(e,'wechat_upstream_error'));
 }
});
test('退款查单准确GET路径及原文验签，退款状态四枚举且只允许精确全额原路；无appid/mchid伪造',async t=>{
 const {config}=fixture(t);let reply={...result,user_received_account:'fixture-bank',funds_account:'BASIC'};
 const client=createWechatPayClient({config,now,fetchImpl:async(url,opts)=>{verifyRequest(url,opts,'GET',ROOT+'/'+encodeURIComponent(REFUND_NO));return signed(reply);}});
 for(const status of ['PROCESSING','ABNORMAL','CLOSED','SUCCESS']){
  const expected={...result,status,...(status==='SUCCESS'?{success_time:TIME_STR}:{})};
  reply={...expected,user_received_account:'fixture-bank',funds_account:'BASIC',opaque:'private-fixture-text'};
  const r=await client.queryRefund(REFUND_NO);assert.deepEqual(r,expected);assert.equal(Object.hasOwn(r,'appid'),false);assert.equal(Object.hasOwn(r,'mchid'),false);
 }
 for(const invalid of [{...result,status:'FAILED'},{...result,status:'SUCCESS'},{...result,status:'SUCCESS',success_time:'2026-02-31T12:00:00Z'},{...result,create_time:'not-a-time'},
  {...result,channel:'BALANCE'},{...result,channel:'OTHER_BANKCARD'},{...result,refund_id:1},{...result,out_refund_no:'other-refund-id'}, {...result,transaction_id:'../wrong'}, {...result,out_trade_no:'../wrong'},
  {...result,amount:{...amount,refund:FEN-1}},{...result,amount:{...amount,currency:'USD'}},{...result,amount:{...amount,total:'10000'}},{...result,amount:{...amount,payer_refund:FEN+1}},
  {...result,amount:{...amount,settlement_refund:amount.settlement_total+1}},{...result,amount:{...amount,discount_refund:-1}},{...result,amount:{...amount,currency:undefined}},{...result,mchid:'1900000002'},{...result,appid:'wx0000000000000000'}]){
   reply=invalid;await assert.rejects(client.queryRefund(REFUND_NO),e=>safe(e,'wechat_upstream_error'));
 }
});
test('退款404不存在仅可信签名RESOURCE_NOT_EXISTS，申请异常与无签/不同路径错误不得变成不存在',async t=>{
 const {config}=fixture(t);let response=()=>signed({code:'RESOURCE_NOT_EXISTS',message:'private-fixture-text'},{status:404});
 const client=createWechatPayClient({config,now,fetchImpl:async()=>response()});
 await assert.rejects(client.queryRefund(REFUND_NO),e=>safe(e,'wechat_refund_not_found'));
 await assert.rejects(client.refundCreate(INPUT),e=>safe(e,'wechat_upstream_error'));
 response=()=>signed({code:'ORDER_NOT_EXIST',message:'private-fixture-text'},{status:404});await assert.rejects(client.queryRefund(REFUND_NO),e=>safe(e,'wechat_upstream_error'));
 response=()=>new Response(JSON.stringify({code:'RESOURCE_NOT_EXISTS'}),{status:404});await assert.rejects(client.queryRefund(REFUND_NO),e=>safe(e,'wechat_signature_invalid'));
 response=()=>signed({code:'RESOURCE_NOT_EXISTS'},{status:404,over:{'Wechatpay-Serial':'PUB_KEY_ID_9999'}});await assert.rejects(client.queryRefund(REFUND_NO),e=>safe(e,'wechat_signature_invalid'));
 const raw=Buffer.from(JSON.stringify(result)),tampered=Buffer.from(' '+raw.toString());response=()=>new Response(tampered,{status:200,headers:headers(raw)});
 await assert.rejects(client.queryRefund(REFUND_NO),e=>safe(e,'wechat_signature_invalid'));
 response=()=>{throw Error('private-fixture-text')};await assert.rejects(client.queryRefund(REFUND_NO),e=>safe(e,'wechat_upstream_error'));
});
test('退款回调独立AES验证三种事件、严格原文/商户/双订单号/金额与状态，不生成缺失currency/channel/appid',t=>{
 const {config}=fixture(t);const client=createWechatPayClient({config,now,fetchImpl:()=>assert.fail('verify must not fetch')});
 for(const status of ['SUCCESS','CLOSED','ABNORMAL']){
  const event=callback({refund_status:status}),raw=Buffer.from(JSON.stringify(event,null,2)+'\n'),h=headers(raw);
  const expected={id:event.id,event_type:'REFUND.'+status,create_time:TIME_STR,refund:{mchid:MCHID,out_trade_no:TRADE_NO,transaction_id:TRANSACTION,out_refund_no:REFUND_NO,refund_id:REFUND_ID,status,...(status==='SUCCESS'?{success_time:TIME_STR}:{}),amount:{total:FEN,refund:FEN,payer_total:FEN-100,payer_refund:FEN-100}}};
  assert.deepEqual(client.verifyRefundNotification(h,raw),expected);assert.deepEqual(client.verifyRefundNotification(h,raw),expected);
  assert.equal(Object.hasOwn(expected.refund,'appid'),false);assert.equal(Object.hasOwn(expected.refund,'channel'),false);assert.equal(Object.hasOwn(expected.refund.amount,'currency'),false);
 }
 const sample=callback(),raw=Buffer.from(JSON.stringify(sample)),h=headers(raw);
 assert.throws(()=>client.verifyRefundNotification(h,raw.toString()),e=>safe(e,'wechat_notification_invalid'));
 assert.throws(()=>client.verifyRefundNotification(h,Buffer.from(' '+raw.toString())),e=>safe(e,'wechat_signature_invalid'));
 assert.throws(()=>client.verifyRefundNotification(headers(raw,{stamp:String(TIME/1000-301)}),raw),e=>safe(e,'wechat_signature_invalid'));
 assert.throws(()=>client.verifyRefundNotification(headers(raw,{serial:'PUB_KEY_ID_9999'}),raw),e=>safe(e,'wechat_signature_invalid'));
 assert.throws(()=>client.verifyNotification(h,raw),e=>safe(e,'wechat_notification_invalid'));
 const corrupted=structuredClone(sample),encrypted=Buffer.from(corrupted.resource.ciphertext,'base64');encrypted[encrypted.length-1]^=1;corrupted.resource.ciphertext=encrypted.toString('base64');
 for(const event of [corrupted,callback({mchid:'1900000002'}),callback({refund_id:'../x'}),callback({out_trade_no:'../x'}),callback({out_refund_no:'../x'}),callback({transaction_id:3}),callback({refund_status:'PROCESSING'}),callback({refund_status:'SUCCESS',success_time:undefined}),callback({}, {event_type:'REFUND.CLOSED'}),callback({}, {event_type:'TRANSACTION.SUCCESS'}),callback({}, {}, {original_type:'transaction'}),callback({}, {}, {nonce:'short'}),callback({}, {}, {ciphertext:'@@@='}),callback({amount:{total:FEN,refund:FEN-1,payer_total:FEN-100,payer_refund:FEN-100}}),callback({amount:{total:FEN,refund:FEN,payer_total:FEN-100,payer_refund:FEN+1}}),callback({amount:{total:FEN,refund:FEN,payer_total:FEN-100}}),callback({amount:{total:FEN,refund:FEN,payer_total:FEN-100,payer_refund:FEN-100,currency:'USD'}})]){
   const b=Buffer.from(JSON.stringify(event));assert.throws(()=>client.verifyRefundNotification(headers(b),b),e=>safe(e,'wechat_notification_invalid'));
 }
});
test('退款申请响应对比发送时快照，而非在途调用方对象后续修改',async t=>{
 const {config}=fixture(t);
 for(const replyMatchesOriginal of [true,false]){
  let enter,finish;const entered=new Promise(r=>enter=r),response=new Promise(r=>finish=r);
  const client=createWechatPayClient({config,now,fetchImpl:async(url,opts)=>{
   verifyRequest(url,opts,'POST',ROOT,{transaction_id:TRANSACTION,out_refund_no:REFUND_NO,notify_url:'https://fixture.invalid:9443/api/payments/wechat/refund-notify',amount:{refund:FEN,total:FEN,currency:'CNY'}});
   enter();return response;
  }});
  const input={...INPUT},pending=client.refundCreate(input);
  // Attach both continuations before resolving the in-flight transport.
  const outcome=pending.then(value=>({value}),error=>({error}));
  await entered;input.transaction_id='9999999999999999';input.out_trade_no='KK-mutation-order';input.out_refund_no='KK-new-refund';input.amount_fen=7;
  const mutated={...result,transaction_id:input.transaction_id,out_trade_no:input.out_trade_no,out_refund_no:input.out_refund_no,amount:{total:7,refund:7,payer_total:7,payer_refund:7,settlement_total:7,settlement_refund:7,discount_refund:0,currency:'CNY'}};
  finish(signed(replyMatchesOriginal?result:mutated));
  const r=await outcome;
  if(replyMatchesOriginal)assert.deepEqual(r.value,result);
  else assert.ok(safe(r.error,'wechat_upstream_error'));
 }
});
