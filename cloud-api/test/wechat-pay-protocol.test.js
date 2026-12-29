import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {HttpError} from '../src/crud.js';
import {getPaymentConfig,paymentStatus,createWechatPayClient} from '../src/wechat-pay-service.js';

const FIXED=Date.parse('2026-12-29T12:00:00Z'),clock=()=>FIXED;
const WX='https://api.mch.weixin.qq.com',APPID='wx1234567890abcdef',MCHID='1900000001',SERIAL='1234567890ABCDEF'.repeat(2)+'ABCDEF12',KEY_ID='PUB_KEY_ID_3000000001',AES_KEY='0123456789abcdefghijklmnopqrstuvwxyz'.slice(0,32);
const ORDER='order_A-1|*X',NOTIFY='https://fixture.invalid/api/payments/wechat/notify';
const merchant=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),platform=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const payer={openid:'private-fixture-openid'};
const total=12345,paid={appid:APPID,mchid:MCHID,out_trade_no:ORDER,transaction_id:'4200001234567890123456789012',trade_type:'NATIVE',trade_state:'SUCCESS',trade_state_desc:'支付成功',success_time:'2026-12-29T20:00:00+08:00',amount:{total,currency:'CNY',payer_total:total-5,payer_currency:'CNY'}};
function fixture(t,over={}){
 const dir=mkdtempSync(path.join(tmpdir(),'wechat-protocol-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const privateFile=path.join(dir,'merchant-key.pem'),publicFile=path.join(dir,'wechat-public.pem');
 writeFileSync(privateFile,merchant.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 writeFileSync(publicFile,platform.publicKey.export({type:'spki',format:'pem'}),{mode:0o600});
 const env={NODE_ENV:'test',KAKA_PAYMENT_MODE:'wechat',KAKA_WXPAY_APPID:APPID,KAKA_WXPAY_MCHID:MCHID,KAKA_WXPAY_MERCHANT_SERIAL:SERIAL,KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:privateFile,KAKA_WXPAY_PLATFORM_KEY_ID:KEY_ID,KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:publicFile,KAKA_WXPAY_API_V3_KEY:AES_KEY,KAKA_WXPAY_NOTIFY_URL:NOTIFY,...over};
 return {dir,env,config:getPaymentConfig(env)};
}
function signHeaders(raw,{ts=String(FIXED/1000),nonce='fixture_nonce_1234',serial=KEY_ID,key=platform.privateKey,sigType='WECHATPAY2-SHA256-RSA2048'}={}){
 const bytes=Buffer.isBuffer(raw)?raw:Buffer.from(raw);
 const msg=Buffer.concat([Buffer.from(ts+'\n'+nonce+'\n'),bytes,Buffer.from('\n')]);
 return {'Wechatpay-Timestamp':ts,'Wechatpay-Nonce':nonce,'Wechatpay-Serial':serial,'Wechatpay-Signature':crypto.sign('RSA-SHA256',msg,key).toString('base64'),'Wechatpay-Signature-Type':sigType};
}
function signed(value,{status=200,headerOverrides={},signatureOptions={},raw}={}){
 const bytes=raw!==undefined?Buffer.from(raw):value===null?Buffer.alloc(0):Buffer.from(JSON.stringify(value,null,2)+'\n');
 return new Response(status===204?null:bytes,{status,headers:{'Content-Type':'application/json',...signHeaders(bytes,signatureOptions),...headerOverrides}});
}
function assertHttp(error,code){
 assert.ok(error instanceof HttpError,error?.stack);
 if(code)assert.equal(error.code,code);
 const publicText=JSON.stringify(error)+error.message;
 assert.doesNotMatch(publicText,/fixture-private|private-fixture-openid|PRIVATE KEY|merchant-key\.pem|wechat-public\.pem|0123456789abcdefghijklmnopqrstv/);
 return true;
}
function assertSignedRequest(url,opts,{method,pathname,body}){
 const u=new URL(url);
 assert.equal(u.origin,WX);assert.equal(u.pathname+u.search,pathname);assert.equal(opts.method,method);
 assert.equal(opts.redirect,'error');assert.ok(opts.signal instanceof AbortSignal);assert.equal(new Headers(opts.headers).get('wechatpay-serial'),KEY_ID);assert.equal(new Headers(opts.headers).get('accept'),'application/json');
 const header=new Headers(opts.headers).get('authorization');assert.match(header,/^WECHATPAY2-SHA256-RSA2048 /);
 const parts=Object.fromEntries([...header.matchAll(/([a-z_]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
 assert.equal(parts.mchid,MCHID);assert.equal(parts.serial_no,SERIAL);assert.equal(parts.timestamp,String(FIXED/1000));assert.match(parts.nonce_str,/^[a-zA-Z0-9]{16,64}$/);
 const raw=opts.body??'';if(body===undefined)assert.equal(raw,'');else assert.deepEqual(JSON.parse(raw),body);
 const message=Buffer.from(method+'\n'+pathname+'\n'+parts.timestamp+'\n'+parts.nonce_str+'\n'+raw+'\n');
 assert.equal(crypto.verify('RSA-SHA256',message,merchant.publicKey,Buffer.from(parts.signature,'base64')),true);
 return parts.nonce_str;
}
test('资格配置严格环境开关、dev非生产显式、密钥文件及URL校验，安全状态不含商户/应用/密钥',t=>{
 const disabled=paymentStatus(getPaymentConfig({NODE_ENV:'test'}));assert.equal(disabled.mode,'disabled');assert.equal(disabled.available,false);assert.deepEqual(disabled.methods,[]);assert.equal(disabled.simulation_allowed,false);
 const demo=paymentStatus(getPaymentConfig({NODE_ENV:'development',KAKA_PAYMENT_MODE:'dev'}));assert.equal(demo.mode,'dev');assert.equal(demo.available,true);assert.deepEqual(demo.methods,['wechat','alipay']);assert.equal(demo.simulation_allowed,true);
 const prod=paymentStatus(getPaymentConfig({NODE_ENV:'production',KAKA_PAYMENT_MODE:'dev'}));assert.equal(prod.available,false);assert.equal(prod.simulation_allowed,false);
 const live=fixture(t,{NODE_ENV:'production'});
 const status=paymentStatus(live.config);assert.equal(status.mode,'wechat');assert.equal(status.available,true);assert.deepEqual(status.methods,['wechat']);assert.equal(status.simulation_allowed,false);
 assert.equal(live.config.appid,APPID);assert.equal(live.config.mchid,MCHID);assert.doesNotMatch(JSON.stringify(status),new RegExp(APPID+'|'+MCHID+'|'+AES_KEY+'|'+KEY_ID));assert.doesNotMatch(JSON.stringify(live.config),/PRIVATE KEY|merchant-key\.pem|wechat-public\.pem|0123456789abcdefghijklmnopqrstv/);
 const bads=[{KAKA_WXPAY_API_V3_KEY:'too-short'},{KAKA_WXPAY_API_V3_KEY:'中文'.repeat(16)},{KAKA_WXPAY_PLATFORM_KEY_ID:'not-public-key-id'},{KAKA_WXPAY_MERCHANT_SERIAL:'bad"\r\n'},{KAKA_WXPAY_MCHID:'invalid"merchant'},{KAKA_WXPAY_APPID:'bad-appid'},{KAKA_WXPAY_NOTIFY_URL:'http://fixture.invalid/api/payments/wechat/notify'},{KAKA_WXPAY_NOTIFY_URL:NOTIFY+'?secret=a'},{KAKA_WXPAY_NOTIFY_URL:'https://user:secret@fixture.invalid/api/payments/wechat/notify'},{KAKA_WXPAY_NOTIFY_URL:'https://fixture.invalid/api/other'},{KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:path.join(live.dir,'missing-fixture-private')},{KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:live.env.KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE}];
 for(const x of bads)assert.equal(paymentStatus(getPaymentConfig({...live.env,...x})).available,false,JSON.stringify(x));
 const devClient=createWechatPayClient({config:getPaymentConfig({NODE_ENV:'test',KAKA_PAYMENT_MODE:'dev'}),fetchImpl:()=>{assert.fail('不应访问网络')}});
 return assert.rejects(devClient.nativeCreate({out_trade_no:ORDER,amount_fen:total,description:'合成订单'}),e=>assertHttp(e,'payment_unavailable'));
});
test('Native下单固定官方 endpoint，使用准确原始body RSA签名/公钥ID，响应按原始bytes验签',async t=>{
 const {config}=fixture(t);let calls=0;const nonces=new Set();
 const expected={appid:APPID,mchid:MCHID,description:'合成充值',out_trade_no:ORDER,notify_url:NOTIFY,amount:{total,currency:'CNY'}};
 const valid=['weixin://wxpay/bizpayurl?pr=FixtureCode','weixin://wxpay/bizpayurl/up?pr=FixtureCode&groupid=00'];
 const client=createWechatPayClient({config,now:clock,fetchImpl:async(url,opts)=>{
  nonces.add(assertSignedRequest(url,opts,{method:'POST',pathname:'/v3/pay/transactions/native',body:expected}));return signed({code_url:valid[calls++],private_field:'fixture-private'});
 }});
 for(const code_url of valid)assert.deepEqual(await client.nativeCreate({out_trade_no:ORDER,amount_fen:total,description:'合成充值'}),{code_url});
 assert.equal(nonces.size,2);assert.equal(calls,2);
 for(const input of [{out_trade_no:'../other/path',amount_fen:total,description:'订单'},{out_trade_no:ORDER,amount_fen:0,description:'订单'},{out_trade_no:ORDER,amount_fen:1.1,description:'订单'},{out_trade_no:ORDER,amount_fen:'100',description:'订单'},{out_trade_no:ORDER,amount_fen:total,description:''},{out_trade_no:ORDER,amount_fen:total,description:'a'.repeat(128)}])await assert.rejects(client.nativeCreate(input),e=>assertHttp(e,'invalid_payment_request'));
 assert.equal(calls,2);
 for(const code_url of ['https://evil.invalid/qr','weixin://wxpay.evil.invalid/bizpayurl?pr=x','weixin://evil@wxpay/bizpayurl?pr=x','weixin://wxpay/bizpayurl?pr=','weixin://wxpay/bizpayurl?pr=x&pr=y','weixin://wxpay/bizpayurl?pr=x#evil','weixin://wxpay/../bizpayurl?pr=x','weixin://wxpay/bizpayurl?pr=%0A','weixin://wxpay:123/bizpayurl?pr=x','weixin://wxpay/bizpayurl/other?pr=x']){
  const c=createWechatPayClient({config,now:clock,fetchImpl:async()=>signed({code_url})});
  await assert.rejects(c.nativeCreate({out_trade_no:ORDER,amount_fen:total,description:'订单'}),e=>assertHttp(e));
 }
});
test('查单返回签名验证且商户/app/order/NATIVE一致的最小交易DTO，未付字段缺失不伪造',async t=>{
 const {config}=fixture(t);
 let result={...paid,payer,attach:'fixture-private'};
 const client=createWechatPayClient({config,now:clock,fetchImpl:async(url,opts)=>{
  assertSignedRequest(url,opts,{method:'GET',pathname:'/v3/pay/transactions/out-trade-no/'+encodeURIComponent(ORDER)+'?mchid='+MCHID});
  return signed(result);
 }});
 assert.deepEqual(await client.query(ORDER),paid);
 result={appid:APPID,mchid:MCHID,out_trade_no:ORDER,trade_state:'NOTPAY',trade_state_desc:'未支付'};
 assert.deepEqual(await client.query(ORDER),result);
 result={...paid,amount:{total,currency:'CNY'}};assert.deepEqual(await client.query(ORDER),result);
 for(const bad of [{...paid,appid:'wx0000000000000000'},{...paid,mchid:'1900000002'},{...paid,out_trade_no:'another-order'},{...paid,trade_type:'JSAPI'},{...paid,trade_state:'FAKE'},{...paid,transaction_id:42},{...paid,success_time:'2026-02-31T12:00:00Z'},{...paid,amount:{...paid.amount,total:'12345'}},{...paid,amount:{...paid.amount,currency:'USD'}},{...paid,amount:{...paid.amount,payer_total:total+1}},{...paid,amount:null}]){result=bad;await assert.rejects(client.query(ORDER),e=>assertHttp(e));}
});
test('成功及错误应答均要求公钥mode签名；精确原文、防篡改/旧未来时间/错serial、签名探测流量；404仅可信订单不存在信号',async t=>{
 const {config}=fixture(t);const code_url='weixin://wxpay/bizpayurl?pr=FixtureCode';
 const input={out_trade_no:ORDER,amount_fen:total,description:'订单'};
 const original=Buffer.from(JSON.stringify({code_url})),altered=Buffer.from(' '+original.toString());
 const variants=[
   ()=>new Response(altered,{headers:signHeaders(original)}),
   ()=>signed({code_url},{signatureOptions:{ts:String(FIXED/1000-301)}}),
   ()=>signed({code_url},{signatureOptions:{ts:String(FIXED/1000+301)}}),
   ()=>signed({code_url},{signatureOptions:{serial:'PUB_KEY_ID_9999'}}),
   ()=>signed({code_url},{signatureOptions:{key:merchant.privateKey}}),
   ()=>signed({code_url},{headerOverrides:{'Wechatpay-Signature':'WECHATPAY/SIGNTEST/FAKE'}}),
   ()=>signed({code_url},{signatureOptions:{sigType:'HMAC'}}),
   ()=>new Response(original,{status:200}),
 ];
 for(const response of variants){const c=createWechatPayClient({config,now:clock,fetchImpl:async()=>response()});await assert.rejects(c.nativeCreate(input),e=>assertHttp(e,'wechat_signature_invalid'));}
 let response=()=>signed({code:'ORDER_NOT_EXIST',message:'fixture-private'},{status:404});
 const query=createWechatPayClient({config,now:clock,fetchImpl:async()=>response()});
 await assert.rejects(query.query(ORDER),e=>assertHttp(e,'wechat_order_not_found'));
 response=()=>new Response(JSON.stringify({code:'ORDER_NOT_EXIST'}),{status:404});await assert.rejects(query.query(ORDER),e=>assertHttp(e,'wechat_signature_invalid'));
 response=()=>signed({code:'SYSTEM_ERROR',message:'fixture-private'},{status:500});await assert.rejects(query.query(ORDER),e=>assertHttp(e,'wechat_upstream_error'));
 response=()=>{throw Error('fixture-private network detail')};await assert.rejects(query.query(ORDER),e=>assertHttp(e,'wechat_upstream_error'));
});
test('关闭订单必须官方签名204空body，精确路径/body验签，未确认关闭不返回成功',async t=>{
 const {config}=fixture(t);let response=()=>signed(null,{status:204});
 const client=createWechatPayClient({config,now:clock,fetchImpl:async(url,opts)=>{
  assertSignedRequest(url,opts,{method:'POST',pathname:'/v3/pay/transactions/out-trade-no/'+encodeURIComponent(ORDER)+'/close',body:{mchid:MCHID}});
  return response();
 }});
 assert.deepEqual(await client.close(ORDER),{closed:true});
 response=()=>new Response(null,{status:204});await assert.rejects(client.close(ORDER),e=>assertHttp(e,'wechat_signature_invalid'));
 response=()=>signed({},{});await assert.rejects(client.close(ORDER),e=>assertHttp(e));
 response=()=>signed(null,{status:204,signatureOptions:{serial:'PUB_KEY_ID_9999'}});await assert.rejects(client.close(ORDER),e=>assertHttp(e,'wechat_signature_invalid'));
});
function notification(transaction=paid,{key=AES_KEY,nonce='twelvebyteiv',associated_data='transaction',over={},resourceOver={}}={}){
 const cipher=crypto.createCipheriv('aes-256-gcm',Buffer.from(key,'utf8'),Buffer.from(nonce,'utf8'));
 cipher.setAAD(Buffer.from(associated_data,'utf8'));
 const raw=Buffer.concat([cipher.update(Buffer.from(JSON.stringify(transaction))),cipher.final(),cipher.getAuthTag()]);
 return {id:'EV-fixture-0001',create_time:'2026-12-29T20:00:00+08:00',resource_type:'encrypt-resource',event_type:'TRANSACTION.SUCCESS',summary:'支付成功',resource:{original_type:'transaction',algorithm:'AEAD_AES_256_GCM',ciphertext:raw.toString('base64'),associated_data,nonce,...resourceOver},...over};
}
test('微信真实AES-256-GCM模拟：签名先校验原始Buffer，合法事件解密成最小交易，重复合法事件交业务幂等',t=>{
 const {config}=fixture(t);const noNetwork=()=>assert.fail('验回调不应发网络请求');
 const client=createWechatPayClient({config,now:clock,fetchImpl:noNetwork});
 const data=notification({...paid,payer,attach:'fixture-private'});
 data.create_time='2026-12-28T04:00:00Z'; // fresh signature may carry a legitimate retry of an older event
 const raw=Buffer.from(JSON.stringify(data,null,2)+'\n');const headers=signHeaders(raw);
 const expected={id:data.id,create_time:data.create_time,event_type:data.event_type,transaction:paid};
 assert.deepEqual(client.verifyNotification(headers,raw),expected);assert.deepEqual(client.verifyNotification(headers,raw),expected);
 assert.throws(()=>client.verifyNotification(headers,Buffer.from(raw.toString().replace('支付成功','已篡改'))),e=>assertHttp(e,'wechat_signature_invalid'));
 assert.throws(()=>client.verifyNotification(signHeaders(raw,{ts:String(FIXED/1000-1000)}),raw),e=>assertHttp(e,'wechat_signature_invalid'));
 const duplicateHeader={...headers,'wechatpay-serial':KEY_ID};assert.throws(()=>client.verifyNotification(duplicateHeader,raw),e=>assertHttp(e,'wechat_signature_invalid'));
 const tamper=structuredClone(data);const c=Buffer.from(tamper.resource.ciphertext,'base64');c[c.length-1]^=1;tamper.resource.ciphertext=c.toString('base64');
 const bads=[tamper,notification(paid,{key:'x'.repeat(32)}),notification(paid,{resourceOver:{algorithm:'AES-CBC'}}),notification(paid,{resourceOver:{nonce:'short'}}),notification(paid,{resourceOver:{ciphertext:'@@invalid!'}}),notification(paid,{resourceOver:{ciphertext:'AAAA'}}),notification(paid,{resourceOver:{associated_data:{oops:true}}}),notification(paid,{resourceOver:{original_type:'refund'}}),notification(paid,{over:{event_type:'REFUND.SUCCESS'}}),notification(paid,{over:{resource_type:'plain'}}),notification(paid,{over:{id:42}}),notification({...paid,trade_state:'NOTPAY'}),notification({...paid,mchid:'1900000002'}),notification({...paid,amount:{total,currency:'CNY'}}),notification({...paid,amount:{...paid.amount,payer_total:total+1}})];
 for(const value of bads){const bytes=Buffer.from(JSON.stringify(value));assert.throws(()=>client.verifyNotification(signHeaders(bytes),bytes),e=>assertHttp(e));}
 assert.throws(()=>client.verifyNotification(headers,raw.toString('utf8')),e=>assertHttp(e));
});
test('响应与通知限制总字节、严格UTF8及JSON重复键；流读取越界立刻取消',async t=>{
 const {config}=fixture(t);const badRaw=[
  Buffer.from('{"code_url":"weixin://wxpay/bizpayurl?pr=x","code_url":"weixin://wxpay/bizpayurl?pr=y"}'),
  Buffer.concat([Buffer.from('{"code_url":"weixin://wxpay/bizpayurl?pr=x","extra":"'),Buffer.from([0xff]),Buffer.from('"}')]),
 ];
 for(const body of badRaw){
  const client=createWechatPayClient({config,now:clock,fetchImpl:async()=>signed(null,{raw:body})});
  await assert.rejects(client.nativeCreate({out_trade_no:ORDER,amount_fen:total,description:'订单'}),e=>assertHttp(e));
 }
 let cancelled=false;
 const body=new ReadableStream({start(c){c.enqueue(new Uint8Array(1024*1024));c.enqueue(new Uint8Array(1));},cancel(){cancelled=true;}});
 const giant=createWechatPayClient({config,now:clock,fetchImpl:async()=>new Response(body,{headers:{'Content-Type':'application/json'}})});
 await assert.rejects(giant.query(ORDER),e=>assertHttp(e));assert.equal(cancelled,true);
 const notify=createWechatPayClient({config,now:clock,fetchImpl:()=>assert.fail('unexpected network')});
 const bytes=Buffer.alloc(1024*1024+1,'x');assert.throws(()=>notify.verifyNotification(signHeaders(bytes),bytes),e=>assertHttp(e));
});

test('超大但签名正确的密文以及停滞HTTP均安全失败，整次请求截止真实abort',async t=>{
 const {config}=fixture(t);
 const signedHuge=notification(paid,{resourceOver:{ciphertext:'A'.repeat(800000)}});
 const bytes=Buffer.from(JSON.stringify(signedHuge));
 const verifier=createWechatPayClient({config,now:clock,fetchImpl:()=>assert.fail('notify must not fetch')});
 assert.throws(()=>verifier.verifyNotification(signHeaders(bytes),bytes),e=>assertHttp(e,'wechat_notification_invalid'));
 let signal;
 t.mock.timers.enable({apis:['setTimeout']});
 const client=createWechatPayClient({config,now:clock,fetchImpl:(_url,opts)=>{signal=opts.signal;return new Promise(()=>{});}});
 const pending=assert.rejects(client.query(ORDER),e=>assertHttp(e,'wechat_upstream_error'));
 await Promise.resolve();assert.ok(signal instanceof AbortSignal);assert.equal(signal.aborted,false);
 t.mock.timers.tick(10000);await pending;assert.equal(signal.aborted,true);
});
