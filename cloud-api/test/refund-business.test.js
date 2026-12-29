import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {openDb,row,rows,run,insertRow,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';

const PAY='/api/org/recharge-orders',ORG='/api/org/refunds',ADMIN='/api/admin/refunds',NOTIFY='/api/payments/wechat/refund-notify';
const APPID='wx1234567890abcdef',MCHID='1900000001',KEY_ID='PUB_KEY_ID_3000000001',AES='0123456789abcdefghijklmnopqrstuvwxyz'.slice(0,32);
const merchant=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),platform=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),id=()=>crypto.randomUUID();
function headers(raw){const ts=String(Math.floor(Date.now()/1000)),nonce=crypto.randomBytes(12).toString('hex');return {'content-type':'application/json','wechatpay-timestamp':ts,'wechatpay-nonce':nonce,'wechatpay-serial':KEY_ID,'wechatpay-signature':crypto.sign('RSA-SHA256',Buffer.concat([Buffer.from(ts+'\n'+nonce+'\n'),Buffer.from(raw),Buffer.from('\n')]),platform.privateKey).toString('base64'),'wechatpay-signature-type':'WECHATPAY2-SHA256-RSA2048'};}
function signed(data,status=200){const raw=data===null?'':JSON.stringify(data);return new Response(status===204?null:raw,{status,headers:headers(raw)});}
function refundDto(r,patch={}){
 const amount=r.amount_fen;
 return {refund_id:r.refund_id,out_refund_no:r.out_refund_no,transaction_id:r.transaction_id,out_trade_no:r.out_trade_no,channel:'ORIGINAL',status:r.status,create_time:new Date().toISOString(),...(r.status==='SUCCESS'?{success_time:new Date().toISOString()}:{}),funds_account:'AVAILABLE',user_received_account:'SyntheticOriginalAccount',amount:{total:amount,refund:amount,currency:'CNY',payer_total:amount,payer_refund:amount,settlement_total:amount,settlement_refund:amount,discount_refund:0},...patch};
}
function notice(r,status='SUCCESS',patch={},eventId=id()){
 const nonce=crypto.randomBytes(6).toString('hex'),aad='refund',cipher=crypto.createCipheriv('aes-256-gcm',Buffer.from(AES),Buffer.from(nonce));cipher.setAAD(Buffer.from(aad));
 const inner={mchid:MCHID,out_trade_no:r.out_trade_no,transaction_id:r.transaction_id,out_refund_no:r.out_refund_no,refund_id:r.refund_id,refund_status:status, ...(status==='SUCCESS'?{success_time:new Date().toISOString()}:{}),user_received_account:'SyntheticOriginalAccount',amount:{total:r.amount_fen,refund:r.amount_fen,payer_total:r.amount_fen,payer_refund:r.amount_fen},...patch};
 const ciphertext=Buffer.concat([cipher.update(JSON.stringify(inner)),cipher.final(),cipher.getAuthTag()]).toString('base64');
 return JSON.stringify({id:eventId,create_time:new Date().toISOString(),event_type:'REFUND.'+status,resource_type:'encrypt-resource',summary:'fixture',resource:{original_type:'refund',algorithm:'AEAD_AES_256_GCM',nonce,associated_data:aad,ciphertext}});
}
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'refund-test-')),db=openDb(path.join(dir,'test.sqlite')),priv=path.join(dir,'merchant.pem'),pub=path.join(dir,'platform.pem');
 fs.writeFileSync(priv,merchant.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});fs.writeFileSync(pub,platform.publicKey.export({type:'spki',format:'pem'}),{mode:0o600});
 const env={NODE_ENV:'test',KAKA_PAYMENT_MODE:'wechat',KAKA_WXPAY_APPID:APPID,KAKA_WXPAY_MCHID:MCHID,KAKA_WXPAY_MERCHANT_SERIAL:'1234567890ABCDEF'.repeat(2)+'ABCDEF12',KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:priv,KAKA_WXPAY_PLATFORM_KEY_ID:KEY_ID,KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:pub,KAKA_WXPAY_API_V3_KEY:AES,KAKA_WXPAY_NOTIFY_URL:'https://fixture.invalid/api/payments/wechat/notify',KAKA_WXPAY_REFUNDS_ENABLED:'true'};
 const prior=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 const org=insertRow(db,'orgs',{name:'Synthetic',code:'REF',balance_points:5}),other=insertRow(db,'orgs',{name:'Other',code:'OTH',balance_points:5});
 let n=0;const user=(role,org_id)=>insertRow(db,'users',{phone:'1398812'+String(++n).padStart(4,'0'),name:'Synthetic',role,org_id,status:'active',password_hash:'synthetic'});
 const admin=user('platform_admin',null),orgAdmin=user('org_admin',org),otherAdmin=user('org_admin',other),student=user('student',org);
 const orders=new Map(),refunds=new Map(),requests=[];let createBehavior=null,queryBehavior=null;
 const paymentFetchImpl=async(raw,opts)=>{
  const url=new URL(raw);assert.equal(url.origin,'https://api.mch.weixin.qq.com');assert.equal(opts.redirect,'error');
  const body=opts.body??'',fields=Object.fromEntries([...new Headers(opts.headers).get('authorization').matchAll(/([a-z_]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
  assert.ok(crypto.verify('RSA-SHA256',Buffer.from(opts.method+'\n'+url.pathname+url.search+'\n'+fields.timestamp+'\n'+fields.nonce_str+'\n'+body+'\n'),merchant.publicKey,Buffer.from(fields.signature,'base64')));
  requests.push({path:url.pathname,method:opts.method,body});
  if(opts.method==='POST'&&url.pathname==='/v3/pay/transactions/native'){
   const b=JSON.parse(body),o={out_trade_no:b.out_trade_no,amount_fen:b.amount.total,transaction_id:'4200'+crypto.randomBytes(12).toString('hex')};orders.set(o.out_trade_no,o);
   return signed({code_url:'weixin://wxpay/bizpayurl?pr=fixtureOnly'});
  }
  if(url.pathname.startsWith('/v3/pay/transactions/out-trade-no/')&&opts.method==='GET'){
   const o=orders.get(decodeURIComponent(url.pathname.split('/').at(-1)));assert.ok(o);
   return signed({appid:APPID,mchid:MCHID,out_trade_no:o.out_trade_no,trade_type:'NATIVE',trade_state:'SUCCESS',trade_state_desc:'fixture',transaction_id:o.transaction_id,success_time:new Date().toISOString(),amount:{total:o.amount_fen,currency:'CNY',payer_total:o.amount_fen,payer_currency:'CNY'}});
  }
  if(url.pathname==='/v3/refund/domestic/refunds'&&opts.method==='POST'){
   const b=JSON.parse(body),o=[...orders.values()].find(x=>x.transaction_id===b.transaction_id);assert.ok(o);
   assert.deepEqual(Object.keys(b).sort(),['amount','notify_url','out_refund_no','transaction_id']);
   assert.equal(b.notify_url,'https://fixture.invalid/api/payments/wechat/refund-notify');assert.deepEqual(b.amount,{refund:o.amount_fen,total:o.amount_fen,currency:'CNY'});
   if(createBehavior){const fn=createBehavior;createBehavior=null;return fn(b,o);}
   const r={...o,out_refund_no:b.out_refund_no,refund_id:'5000'+crypto.randomBytes(12).toString('hex'),status:'PROCESSING'};refunds.set(r.out_refund_no,r);
   return signed(refundDto(r));
  }
  if(url.pathname.startsWith('/v3/refund/domestic/refunds/')&&opts.method==='GET'){
   const no=decodeURIComponent(url.pathname.split('/').at(-1)),r=refunds.get(no);
   if(queryBehavior)return queryBehavior(no,r);
   return r?signed(refundDto(r)):signed({code:'RESOURCE_NOT_EXISTS',message:'fixture not found'},404);
  }
  assert.fail('Unexpected provider path '+url.pathname);
 };
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud'),paymentFetchImpl});
 const call=async(user,method,url,payload,status=200)=>{
  const result=await app.inject({method,url,headers:user?{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[user]))}:{},...(payload===undefined?{}:{payload})});
  assert.equal(result.statusCode,status,result.body);return result.statusCode===204?null:result.json();
 };
 const balance=()=>row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points;
 const paid=async(amount='12.34')=>{
  const order=(await call(orgAdmin,'POST',PAY,{amount,pay_method:'wechat',idempotency_key:id()},201)).data;
  return (await call(orgAdmin,'POST',PAY+'/'+order.id+'/reconcile',{})).data.order;
 };
 const request=async(order,expected=201,user=orgAdmin,reason='Internal refund reason')=>(await call(user,'POST',PAY+'/'+order.id+'/refund-request',{reason},expected)).data;
 const approve=async(r,expected=200,body={confirm:true})=>(await call(admin,'POST',ADMIN+'/'+r.id+'/approve',body,expected)).data;
 const reconcile=async(r,body={},expected=200,user=admin)=>(await call(user,'POST',(user===admin?ADMIN:ORG)+'/'+r.id+'/reconcile',body,expected)).data;
 const notify=async(raw,expected=204,h=headers(raw))=>{const res=await app.inject({method:'POST',url:NOTIFY,payload:raw,headers:h});if(expected===204)assert.equal(res.statusCode,204,res.body);else assert.ok(res.statusCode>=400,res.body);};
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 return {db,org,other,admin,orgAdmin,otherAdmin,student,orders,refunds,requests,call,balance,paid,request,approve,reconcile,notify,interceptCreate:f=>{createBehavior=f;},overrideQuery:f=>{queryBehavior=f;}};
}
const countHolds=f=>row(f.db,"SELECT COUNT(*) n FROM point_ledger WHERE kind='refund_hold' AND ref_type='refund'").n;
const countRelease=f=>row(f.db,"SELECT COUNT(*) n FROM point_ledger WHERE kind='refund_release' AND ref_type='refund'").n;

test('same tenant request then explicit platform approval freezes full original points; provider application alone never completes',async t=>{
 const f=await fixture(t),o=await f.paid();assert.equal(o.can_request_refund,true);assert.equal(f.balance(),1239);
 await f.request(o,404,f.otherAdmin);await f.request(o,403,f.student);
 const r=await f.request(o);assert.equal(r.status,'requested');assert.equal(r.points_state,'none');assert.equal(f.balance(),1239);
 const repeat=await f.request(o,200);assert.equal(repeat.id,r.id);
 await f.call(f.orgAdmin,'POST',ADMIN+'/'+r.id+'/approve',{confirm:true},403);
 await f.approve(r,400,{confirm:false});
 // Even an immediately signed provider SUCCESS application is not settlement.
 f.interceptCreate((b,order)=>{const remote={...order,out_refund_no:b.out_refund_no,refund_id:'5000'+crypto.randomBytes(12).toString('hex'),status:'SUCCESS'};f.refunds.set(remote.out_refund_no,remote);return signed(refundDto(remote));});
 const a=await f.approve(r);assert.equal(a.status,'processing');assert.equal(a.points_state,'held');assert.equal(a.frozen_points,o.points);assert.equal(f.balance(),5);assert.equal(countHolds(f),1);
 const repeated=await f.approve(r);assert.equal(repeated.out_refund_no,a.out_refund_no);assert.equal(countHolds(f),1);
 assert.equal(f.requests.filter(x=>x.method==='POST'&&x.path==='/v3/refund/domestic/refunds').length,1);
 const settlement=await f.reconcile(a);assert.equal(settlement.status,'completed');assert.equal(settlement.points_state,'deducted');assert.equal(settlement.frozen_points,0);assert.equal(f.balance(),5);
 assert.equal(row(f.db,'SELECT status FROM recharge_orders WHERE id=?',[o.id]).status,'paid');assert.equal(countRelease(f),0);
});
test('insufficient points, unauthorized/rejected/different tenant requests never submit or hold funds',async t=>{
 const f=await fixture(t),o=await f.paid(),r=await f.request(o);
 run(f.db,'UPDATE orgs SET balance_points=1 WHERE id=?',[f.org]);
 await f.approve(r,402);
 assert.equal(row(f.db,'SELECT status FROM recharge_refunds WHERE id=?',[r.id]).status,'requested');assert.equal(f.balance(),1);assert.equal(countHolds(f),0);
 assert.equal(f.requests.filter(x=>x.path.startsWith('/v3/refund/')).length,0);
 await f.call(f.otherAdmin,'GET',ORG+'/'+r.id,undefined,404);
 await f.call(f.admin,'POST',ADMIN+'/'+r.id+'/reject',{reason:'审核拒绝'},200);
 await f.approve(r,409);assert.equal(f.balance(),1);
 process.env.KAKA_WXPAY_REFUNDS_ENABLED='false';const o2=await f.paid('1.00');await f.request(o2,503);
});
test('signed callback signal queries only, validates amount/merchant/refund and exactly-once completion',async t=>{
 const f=await fixture(t),o=await f.paid(),r=await f.approve(await f.request(o)),remote=f.refunds.get(r.out_refund_no);
 assert.equal(f.balance(),5);const raw=notice(remote);
 // Callback says success but signed query is still PROCESSING: no completion or release.
 await f.notify(raw,502);assert.equal(row(f.db,'SELECT status FROM recharge_refunds WHERE id=?',[r.id]).status,'processing');
 await f.notify(notice(remote,'SUCCESS',{mchid:'1900000002'}),400);
 await f.notify(notice(remote,'SUCCESS',{amount:{total:1,refund:1,payer_total:1,payer_refund:1}}),400);
 await f.notify(raw,400,{...headers(raw),'wechatpay-signature':Buffer.from('bad').toString('base64')});
 remote.status='SUCCESS';await f.notify(raw);await f.notify(raw);
 assert.equal(row(f.db,'SELECT status FROM recharge_refunds WHERE id=?',[r.id]).status,'completed');assert.equal(f.balance(),5);assert.equal(countHolds(f),1);assert.equal(countRelease(f),0);
 const data=(await f.call(f.orgAdmin,'GET',ORG+'/'+r.id)).data;assert.equal(data.points_state,'deducted');assert.ok(!JSON.stringify(data).includes('SyntheticOriginalAccount'));
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM wechat_refund_notifications').n,1);
});
test('confirmed ABNORMAL followed by contradictory CLOSED keeps hold for manual review',async t=>{
 const f=await fixture(t),o=await f.paid(),r=await f.approve(await f.request(o)),remote=f.refunds.get(r.out_refund_no);
 remote.status='ABNORMAL';const a=await f.reconcile(r);assert.equal(a.status,'abnormal');assert.equal(a.points_state,'held');assert.equal(f.balance(),5);
 remote.status='CLOSED';await f.reconcile(r,{},409);await f.notify(notice(remote,'CLOSED'),400);assert.equal(f.balance(),5);assert.equal(countRelease(f),0);
 remote.status='SUCCESS';await f.reconcile(r,{},409);assert.equal(f.balance(),5);assert.equal(countRelease(f),0);assert.equal(countHolds(f),1);
});
test('unknown application timeout freezes once; only explicit platform retry on signed404 uses same refund number',async t=>{
 const f=await fixture(t),o=await f.paid(),r=await f.request(o);
 f.interceptCreate(()=>{throw new Error('fixture timeout');});
 const a=await f.approve(r);assert.equal(a.status,'unknown');assert.equal(a.points_state,'held');assert.equal(f.balance(),5);
 const b=await f.reconcile(a);assert.equal(b.status,'not_found');assert.equal(countHolds(f),1);
 await f.reconcile(a,{retry_create:true},403,f.orgAdmin);
 const c=await f.reconcile(a,{retry_create:true});assert.equal(c.out_refund_no,a.out_refund_no);assert.equal(c.status,'processing');
 const sent=f.requests.filter(x=>x.method==='POST'&&x.path==='/v3/refund/domestic/refunds');assert.equal(sent.length,2);assert.equal(JSON.parse(sent[0].body).out_refund_no,JSON.parse(sent[1].body).out_refund_no);
 f.refunds.delete(a.out_refund_no);await f.reconcile(c,{retry_create:true});assert.equal(f.requests.filter(x=>x.method==='POST'&&x.path==='/v3/refund/domestic/refunds').length,2);
 assert.equal(f.balance(),5);assert.equal(countHolds(f),1);
});
test('refund signed query mismatched refund ID, partial amount/non-original channel never releases or marks complete',async t=>{
 const f=await fixture(t),o=await f.paid(),r=await f.approve(await f.request(o)),remote=f.refunds.get(r.out_refund_no);
 f.overrideQuery((_no,x)=>signed(refundDto(x,{status:'CLOSED',refund_id:'5000-different'})));await f.reconcile(r,{},409);
 f.overrideQuery((_no,x)=>signed(refundDto(x,{status:'CLOSED',channel:'OTHER_BALANCE'})));await f.reconcile(r,{},502);
 f.overrideQuery((_no,x)=>signed(refundDto(x,{status:'CLOSED',amount:{...refundDto(x).amount,refund:1,payer_refund:1,settlement_refund:1}})));await f.reconcile(r,{},502);
 assert.equal(f.balance(),5);assert.equal(countRelease(f),0);
});
test('v10 additive migration preserves original paid receipts/points without guessing refunds',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'refund-migrate-')),file=path.join(dir,'db.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file),o=insertRow(db,'orgs',{name:'Preserve',code:'M',balance_points:42});
 db.exec('PRAGMA user_version=9');db.close();db=openDb(file);
 assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[o]).balance_points,42);
 assert.equal(row(db,'SELECT COUNT(*) n FROM recharge_refunds').n,0);db.close();
});

test('stale signed application still seals provider refund id and blocks a newer signed404 retry',async t=>{
 const f=await fixture(t),o=await f.paid(),r=await f.request(o);let sendRelease,queryRelease,providerId;
 f.interceptCreate(async(b,order)=>{await new Promise(resolve=>sendRelease=resolve);const remote={...order,out_refund_no:b.out_refund_no,refund_id:'5000'+crypto.randomBytes(12).toString('hex'),status:'PROCESSING'};providerId=remote.refund_id;f.refunds.set(remote.out_refund_no,remote);return signed(refundDto(remote));});
 const first=f.approve(r);
 for(let j=0;j<100&&!sendRelease;j++)await new Promise(x=>setTimeout(x,5));assert.ok(sendRelease);
 run(f.db,'UPDATE recharge_refunds SET operation_until_ms=? WHERE id=?',[Date.now()-1,r.id]);
 f.overrideQuery(async()=>{await new Promise(resolve=>queryRelease=resolve);return signed({code:'RESOURCE_NOT_EXISTS',message:'fixture'},404);});
 const newer=f.reconcile(r,{retry_create:true});
 for(let j=0;j<100&&!queryRelease;j++)await new Promise(x=>setTimeout(x,5));assert.ok(queryRelease);
 sendRelease();await first;queryRelease();await newer;
 const local=row(f.db,'SELECT * FROM recharge_refunds WHERE id=?',[r.id]);
 assert.equal(local.provider_refund_id,providerId);assert.equal(local.retry_blocked,1);assert.equal(local.points_state,'held');
 assert.equal(f.requests.filter(x=>x.method==='POST'&&x.path==='/v3/refund/domestic/refunds').length,1);assert.equal(countHolds(f),1);assert.equal(f.balance(),5);
});
test('stale CLOSED query cannot release points after a newer lease independently confirms SUCCESS',async t=>{
 const f=await fixture(t),r=await f.approve(await f.request(await f.paid())),remote=f.refunds.get(r.out_refund_no);let release;
 f.overrideQuery(async()=>{await new Promise(resolve=>release=resolve);return signed(refundDto(remote,{status:'CLOSED'}));});
 const older=f.reconcile(r,{},409);
 for(let j=0;j<100&&!release;j++)await new Promise(x=>setTimeout(x,5));assert.ok(release);
 run(f.db,'UPDATE recharge_refunds SET operation_until_ms=? WHERE id=?',[Date.now()-1,r.id]);
 remote.status='SUCCESS';f.overrideQuery(null);const newest=await f.reconcile(r);assert.equal(newest.status,'completed');
 release();await older;
 assert.equal(row(f.db,'SELECT status FROM recharge_refunds WHERE id=?',[r.id]).status,'completed');
 assert.equal(countRelease(f),0);assert.equal(countHolds(f),1);assert.equal(f.balance(),5);
});
test('busy query and signed callback never race economic settlement; duplicate after query acknowledges without requery',async t=>{
 const f=await fixture(t),r=await f.approve(await f.request(await f.paid())),remote=f.refunds.get(r.out_refund_no);let release;
 remote.status='SUCCESS';f.overrideQuery(async()=>{await new Promise(resolve=>release=resolve);return signed(refundDto(remote));});
 const current=f.reconcile(r);
 for(let j=0;j<100&&!release;j++)await new Promise(x=>setTimeout(x,5));assert.ok(release);
 const raw=notice(remote);await f.notify(raw,503);
 release();await current;const before=f.requests.length;await f.notify(raw);await f.notify(raw);assert.equal(f.requests.length,before);
 assert.equal(f.balance(),5);assert.equal(countHolds(f),1);assert.equal(countRelease(f),0);
});
test('refund window expired before request or approval never freezes points or calls WeChat',async t=>{
 const f=await fixture(t),o=await f.paid();
 run(f.db,'UPDATE recharge_orders SET paid_at=? WHERE id=?',[new Date(Date.now()-366*86400000).toISOString(),o.id]);
 await f.request(o,409);assert.equal((await f.call(f.orgAdmin,'GET',PAY+'/'+o.id)).data.can_request_refund,false);
 run(f.db,'UPDATE recharge_orders SET paid_at=? WHERE id=?',[new Date().toISOString(),o.id]);const r=await f.request(o);
 run(f.db,'UPDATE recharge_orders SET paid_at=? WHERE id=?',[new Date(Date.now()-366*86400000).toISOString(),o.id]);
 await f.approve(r,409);assert.equal(countHolds(f),0);assert.equal(f.balance(),1239);assert.equal(f.requests.filter(x=>x.path.startsWith('/v3/refund/')).length,0);
});

test('normal PROCESSING to signed CLOSED releases once even after creation switch disabled',async t=>{
 const f=await fixture(t),r=await f.approve(await f.request(await f.paid())),remote=f.refunds.get(r.out_refund_no);
 process.env.KAKA_WXPAY_REFUNDS_ENABLED='false';remote.status='CLOSED';
 const raw=notice(remote,'CLOSED');await f.notify(raw);await f.notify(raw);
 const c=await f.reconcile(r);assert.equal(c.status,'closed');assert.equal(c.points_state,'released');assert.equal(c.frozen_points,0);assert.equal(f.balance(),1239);assert.equal(countHolds(f),1);assert.equal(countRelease(f),1);
});

test('ABNORMAL can transition to independent signed SUCCESS without more debit; contradictory terminal evidence never releases hold',async t=>{
 const f=await fixture(t),r=await f.approve(await f.request(await f.paid())),remote=f.refunds.get(r.out_refund_no);remote.status='ABNORMAL';await f.reconcile(r);remote.status='SUCCESS';const done=await f.reconcile(r);assert.equal(done.status,'completed');assert.equal(f.balance(),5);assert.equal(countRelease(f),0);
 const second=await f.paid();const other=await f.request(second);f.interceptCreate((b,order)=>{const remote={...order,out_refund_no:b.out_refund_no,refund_id:'5000'+crypto.randomBytes(12).toString('hex'),status:'SUCCESS'};f.refunds.set(remote.out_refund_no,remote);return signed(refundDto(remote));});const r2=await f.approve(other);f.refunds.get(r2.out_refund_no).status='CLOSED';await f.reconcile(r2,{},409);assert.equal(row(f.db,'SELECT points_state FROM recharge_refunds WHERE id=?',[r2.id]).points_state,'held');assert.equal(countRelease(f),0);assert.equal(f.balance(),5);
});
