import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {openDb,row,rows,run,insertRow,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
import {payRechargeOrder} from '../src/billing.js';
const API='/api/org/recharge-orders',NOTIFY='/api/payments/wechat/notify',APPID='wx1234567890abcdef',MCHID='1900000001',KEY_ID='PUB_KEY_ID_3000000001',AES='0123456789abcdefghijklmnopqrstuvwxyz'.slice(0,32);
const merchant=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),platform=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const key=()=>crypto.randomUUID();
function headers(raw){const ts=String(Math.floor(Date.now()/1000)),nonce=crypto.randomBytes(12).toString('hex');return {'content-type':'application/json','wechatpay-timestamp':ts,'wechatpay-nonce':nonce,'wechatpay-serial':KEY_ID,'wechatpay-signature':crypto.sign('RSA-SHA256',Buffer.concat([Buffer.from(ts+'\n'+nonce+'\n'),Buffer.from(raw),Buffer.from('\n')]),platform.privateKey).toString('base64'),'wechatpay-signature-type':'WECHATPAY2-SHA256-RSA2048'};}
function signed(body,status=200){const raw=body===null?'':JSON.stringify(body);return new Response(status===204?null:raw,{status,headers:headers(raw)});}
function transaction(o,patch={}){return {appid:APPID,mchid:MCHID,out_trade_no:o.out_trade_no,trade_type:'NATIVE',trade_state:'SUCCESS',trade_state_desc:'合成状态',transaction_id:'4200001234567890123456789012',success_time:new Date().toISOString(),amount:{total:o.amount_fen,currency:'CNY',payer_total:o.amount_fen,payer_currency:'CNY'},...patch};}
function notice(t,id=key()){
 const nonce=crypto.randomBytes(6).toString('hex'),aad='transaction',cipher=crypto.createCipheriv('aes-256-gcm',Buffer.from(AES),Buffer.from(nonce));cipher.setAAD(Buffer.from(aad));
 const ciphertext=Buffer.concat([cipher.update(JSON.stringify(t)),cipher.final(),cipher.getAuthTag()]).toString('base64');
 return JSON.stringify({id,create_time:new Date().toISOString(),event_type:'TRANSACTION.SUCCESS',resource_type:'encrypt-resource',summary:'fixture',resource:{original_type:'transaction',algorithm:'AEAD_AES_256_GCM',nonce,associated_data:aad,ciphertext}});
}
async function fixture(t,mode='wechat'){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'payments-test-')),db=openDb(path.join(dir,'test.sqlite'));
 const priv=path.join(dir,'merchant.pem'),pub=path.join(dir,'platform.pem');
 fs.writeFileSync(priv,merchant.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});fs.writeFileSync(pub,platform.publicKey.export({type:'spki',format:'pem'}),{mode:0o600});
 const env={NODE_ENV:'test',KAKA_PAYMENT_MODE:mode,KAKA_WXPAY_APPID:APPID,KAKA_WXPAY_MCHID:MCHID,KAKA_WXPAY_MERCHANT_SERIAL:'1234567890ABCDEF'.repeat(2)+'ABCDEF12',KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:priv,KAKA_WXPAY_PLATFORM_KEY_ID:KEY_ID,KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:pub,KAKA_WXPAY_API_V3_KEY:AES,KAKA_WXPAY_NOTIFY_URL:'https://fixture.invalid/api/payments/wechat/notify'};
 const prior=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 const org=insertRow(db,'orgs',{name:'Synthetic',code:'PAY',balance_points:5}),other=insertRow(db,'orgs',{name:'Other',code:'OTHER',balance_points:5});
 let n=0;const user=(role,org_id)=>insertRow(db,'users',{phone:'1398111'+String(++n).padStart(4,'0'),name:'Synthetic',role,org_id,status:'active',password_hash:'synthetic'});
 const admin=user('platform_admin',null),orgAdmin=user('org_admin',org),otherAdmin=user('org_admin',other),student=user('student',org);
 const requests=[],orders=new Map();let failCreate=false,queryOverride=null,closeFail=false,createInterceptor=null;
 const paymentFetchImpl=async(raw,opts)=>{
  const url=new URL(raw);assert.equal(url.origin,'https://api.mch.weixin.qq.com');assert.equal(opts.redirect,'error');
  const body=opts.body??'',auth=new Headers(opts.headers).get('authorization');
  const fields=Object.fromEntries([...auth.matchAll(/([a-z_]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
  assert.equal(fields.mchid,MCHID);
  assert.ok(crypto.verify('RSA-SHA256',Buffer.from(opts.method+'\n'+url.pathname+url.search+'\n'+fields.timestamp+'\n'+fields.nonce_str+'\n'+body+'\n'),merchant.publicKey,Buffer.from(fields.signature,'base64')));
  requests.push({method:opts.method,path:url.pathname,body});
  if(opts.method==='POST'&&url.pathname==='/v3/pay/transactions/native'){
   const b=JSON.parse(body);
   if(createInterceptor){const interceptor=createInterceptor;createInterceptor=null;return interceptor(b);}
   if(failCreate){failCreate=false;throw new Error('synthetic timeout');}
   const o={out_trade_no:b.out_trade_no,amount_fen:b.amount.total,state:'NOTPAY'};orders.set(o.out_trade_no,o);
   return signed({code_url:'weixin://wxpay/bizpayurl?pr=SyntheticOnly'});
  }
  const m=url.pathname.match(/^\/v3\/pay\/transactions\/out-trade-no\/([^/]+)(\/close)?$/);assert.ok(m);
  const o=orders.get(decodeURIComponent(m[1]));
  if(!o)return signed({code:'ORDER_NOT_EXIST',message:'not found'},404);
  if(opts.method==='GET')return queryOverride?queryOverride(o):signed(transaction(o,{trade_state:o.state,...(o.state==='SUCCESS'?{}:{transaction_id:undefined,success_time:undefined})}));
  if(closeFail)return signed({code:'SYSTEMERROR',message:'fixture'},500);
  o.state='CLOSED';return signed(null,204);
 };
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud'),paymentFetchImpl});
 const call=async(user,method,url,payload,status=200)=>{
  const result=await app.inject({method,url,headers:user?{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[user]))}:{},...(payload===undefined?{}:{payload})});
  assert.equal(result.statusCode,status,result.body);return result.statusCode===204?null:result.json();
 };
 const create=(extra={},status=201,user=orgAdmin)=>call(user,'POST',API,{amount:'12.34',pay_method:'wechat',idempotency_key:key(),...extra},status);
 const notify=async(raw,expected,customHeaders=headers(raw))=>{const r=await app.inject({method:'POST',url:NOTIFY,payload:raw,headers:customHeaders});if(expected===204)assert.equal(r.statusCode,204,r.body);else assert.ok(r.statusCode>=400,r.body);return r;};
 const balance=()=>row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points;
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 return {db,org,other,admin,orgAdmin,otherAdmin,student,requests,orders,call,create,notify,balance,failNext:()=>{failCreate=true;},overrideQuery:f=>{queryOverride=f;},failClose:v=>{closeFail=v;},interceptCreate:f=>{createInterceptor=f;}};
}
test('Native creation exact cents and locked rate, idempotency and no simulated or cross-org credit',async t=>{
 const f=await fixture(t),status=(await f.call(f.orgAdmin,'GET','/api/org/payment/status')).data;
 assert.equal(status.mode,'wechat');assert.equal(status.points_per_yuan,100);assert.equal(status.available,true);
 const idempotency_key=key(),first=(await f.create({idempotency_key})).data;
 assert.deepEqual([first.amount,first.amount_fen,first.points,first.status,first.channel,first.payment_state],[12.34,1234,1234,'pending','wechat','awaiting_payment']);
 assert.match(first.code_url,/^weixin:/);assert.equal(first.can_simulate,false);assert.equal(f.balance(),5);
 run(f.db,"INSERT OR REPLACE INTO platform_settings(key,value_json) VALUES('billing.points_per_yuan','200')");
 const retry=(await f.create({idempotency_key},200)).data;assert.equal(retry.id,first.id);assert.equal(retry.points,1234);assert.equal(f.requests.length,1);
 await f.create({idempotency_key,amount:12.35},409);
 for(const bad of [0,-1,'0.001','1e2',1.001,'100000.01',{},true])await f.create({amount:bad},400);
 await f.create({amount:10},403,f.student);await f.call(f.otherAdmin,'POST',API+'/'+first.id+'/reconcile',{},404);
 await f.call(f.orgAdmin,'POST',API+'/'+first.id+'/pay-simulate',{},409);assert.throws(()=>payRechargeOrder(f.db,first.id));
 assert.equal(f.balance(),5);assert.equal(f.requests.length,1);
});
test('create timeout keeps durable pending order; only signed not found allows retry same merchant order',async t=>{
 const f=await fixture(t);f.failNext();const idempotency_key=key(),a=(await f.create({idempotency_key})).data;
 assert.equal(a.status,'pending');assert.equal(a.payment_state,'unknown');assert.equal(f.balance(),5);assert.equal(f.requests.length,1);
 const b=(await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/reconcile',{})).data.order;assert.equal(b.payment_state,'not_found');assert.equal(f.requests.length,2);
 const retry=(await f.create({idempotency_key},200)).data;
 assert.equal(retry.id,a.id);assert.equal(retry.out_trade_no,a.out_trade_no);assert.equal(retry.payment_state,'awaiting_payment');assert.equal(f.requests.filter(r=>r.method==='POST'&&r.path.endsWith('/native')).length,2);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM recharge_orders').n,1);assert.equal(f.balance(),5);
});
test('signed callback and authenticated query settle exact snapshot once, reject mismatched amount/account/order and duplicate transaction',async t=>{
 const f=await fixture(t);const a=(await f.create({})).data,t1=transaction(a);
 for(const patch of [{appid:'wx0000000000000000'},{mchid:'1900000002'},{out_trade_no:'UNKNOWN12345'},{amount:{total:a.amount_fen-1,currency:'CNY',payer_total:a.amount_fen-1,payer_currency:'CNY'}},{amount:{total:a.amount_fen,currency:'USD',payer_total:a.amount_fen,payer_currency:'USD'}}]){
  await f.notify(notice({...t1,...patch}),400);
 }
 const raw=notice(t1),bad={...headers(raw),'wechatpay-signature':Buffer.from('bad').toString('base64')};await f.notify(raw,400,bad);
 assert.equal(f.balance(),5);
 f.orders.get(a.out_trade_no).state='SUCCESS';
 const paid=(await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/reconcile',{})).data.order;assert.equal(paid.status,'paid');assert.equal(f.balance(),5+a.points);
 await f.notify(raw,204);await f.notify(raw,204);assert.equal(f.balance(),5+a.points);
 assert.equal(row(f.db,"SELECT COUNT(*) n FROM point_ledger WHERE ref_type='recharge_order' AND ref_id=?",[a.id]).n,1);
 const other=(await f.create({})).data;await f.notify(notice(transaction(other)),400);assert.equal(f.balance(),5+a.points);
 const events=rows(f.db,'SELECT * FROM wechat_payment_notifications');assert.equal(events.length,1);assert.ok(!JSON.stringify(events).includes('ciphertext'));
});
test('close is provider-confirmed only; no local close of real paid or unverified order',async t=>{
 const f=await fixture(t),a=(await f.create({})).data;
 f.failClose(true);await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/close',{},502);
 assert.equal(row(f.db,'SELECT status FROM recharge_orders WHERE id=?',[a.id]).status,'pending');
 f.failClose(false);const closed=(await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/close',{})).data;assert.equal(closed.status,'closed');
 await f.notify(notice(transaction(a)),400);assert.equal(f.balance(),5);
 const b=(await f.create({})).data;f.orders.get(b.out_trade_no).state='SUCCESS';await f.call(f.orgAdmin,'POST',API+'/'+b.id+'/close',{},409);
 assert.equal(row(f.db,'SELECT status FROM recharge_orders WHERE id=?',[b.id]).status,'paid');
 assert.equal(f.balance(),5+b.points);
});
test('dev mock only explicit nonproduction and v8 old pending orders cannot simulate or settle',async t=>{
 const f=await fixture(t,'dev');const a=(await f.create({amount:10,pay_method:'alipay'})).data;
 assert.equal(a.channel,'mock');assert.equal(a.can_simulate,true);assert.equal(f.requests.length,0);
 await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/pay-simulate',{});assert.equal(f.balance(),1005);
 const duplicate=(await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/pay-simulate',{})).data;assert.equal(duplicate.idempotent,true);assert.equal(f.balance(),1005);
 const legacy=insertRow(f.db,'recharge_orders',{org_id:f.org,user_id:f.orgAdmin,amount:100,points:10000,status:'pending',channel:'mock',out_trade_no:'LEGACY1234'});
 await f.call(f.orgAdmin,'POST',API+'/'+legacy+'/pay-simulate',{},409);
 delete process.env.KAKA_PAYMENT_MODE;await f.create({},503);process.env.KAKA_PAYMENT_MODE='dev';process.env.NODE_ENV='production';
 assert.throws(()=>payRechargeOrder(f.db,a.id));assert.equal(f.balance(),1005);
});
test('v9 migration preserves old order balances and disables historical pending simulation without guessing',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'payment-migration-')),file=path.join(dir,'test.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file),org=insertRow(db,'orgs',{name:'Legacy',code:'LEG',balance_points:111});
 const id=insertRow(db,'recharge_orders',{org_id:org,amount:10,points:1000,status:'pending',channel:'mock',out_trade_no:'OLD1234'});
 db.exec('PRAGMA user_version=8');db.close();db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
 const o=row(db,'SELECT * FROM recharge_orders WHERE id=?',[id]);assert.deepEqual([o.amount,o.points,o.status,o.payment_state,o.checkout_version],[10,1000,'pending','legacy_unverified',0]);
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,111);db.close();
});

test('expired native lease cannot overwrite newer confirmed QR with stale timeout',async t=>{
 const f=await fixture(t);const idempotency_key=key();let release;
 f.interceptCreate(async()=>{await new Promise(resolve=>{release=resolve;});throw new Error('old timeout');});
 const original=f.create({idempotency_key});
 for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,5));assert.ok(release);
 const o=row(f.db,'SELECT * FROM recharge_orders');run(f.db,'UPDATE recharge_orders SET operation_until_ms=? WHERE id=?',[Date.now()-1,o.id]);
 const fresh=(await f.create({idempotency_key},200)).data;assert.equal(fresh.payment_state,'awaiting_payment');assert.match(fresh.code_url,/^weixin:/);
 release();await original;
 const final=(await f.call(f.orgAdmin,'GET',API+'/'+o.id)).data;assert.equal(final.payment_state,'awaiting_payment');assert.equal(final.code_url,fresh.code_url);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM recharge_orders').n,1);assert.equal(f.balance(),5);
});
test('expired close lease must not start provider close after a stale NOTPAY reply',async t=>{
 const f=await fixture(t),a=(await f.create({})).data;let release;
 f.overrideQuery(async o=>{await new Promise(r=>{release=r;});return signed(transaction(o,{trade_state:'NOTPAY',transaction_id:undefined,success_time:undefined}));});
 const old=f.call(f.orgAdmin,'POST',API+'/'+a.id+'/close',{},409);
 for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,5));assert.ok(release);
 run(f.db,'UPDATE recharge_orders SET operation_until_ms=? WHERE id=?',[Date.now()-1,a.id]);
 f.overrideQuery(null);await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/reconcile',{});
 release();await old;
 assert.equal(f.requests.filter(r=>r.path.endsWith('/close')).length,0);
 assert.equal(row(f.db,'SELECT status FROM recharge_orders WHERE id=?',[a.id]).status,'pending');
});
test('authenticated SUCCESS can settle after lease expiration, but REFUND with mismatched transaction cannot update paid evidence',async t=>{
 const f=await fixture(t),a=(await f.create({})).data;let release;
 f.overrideQuery(async o=>{await new Promise(r=>{release=r;});return signed(transaction(o));});
 const old=f.call(f.orgAdmin,'POST',API+'/'+a.id+'/reconcile',{});
 for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,5));assert.ok(release);
 run(f.db,'UPDATE recharge_orders SET operation_until_ms=? WHERE id=?',[Date.now()-1,a.id]);
 f.overrideQuery(null);await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/reconcile',{});
 release();await old;assert.equal(f.balance(),5+a.points);
 f.overrideQuery(o=>signed(transaction(o,{trade_state:'REFUND',transaction_id:'4200009999999999999999999999'})));
 await f.call(f.orgAdmin,'POST',API+'/'+a.id+'/reconcile',{},409);
 assert.equal(row(f.db,'SELECT provider_trade_state FROM recharge_orders WHERE id=?',[a.id]).provider_trade_state,'SUCCESS');
 assert.equal(f.balance(),5+a.points);
});
