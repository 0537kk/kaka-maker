import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {openDb,row,rows,run,insertRow,tx,addPoints,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
const ORG='/api/org/invoices',ADMIN='/api/admin/invoices',PAY='/api/org/recharge-orders',REFUND='/api/admin/refunds';
const APPID='wx1234567890abcdef',MCHID='1900000001',pdf=tag=>Buffer.from('%PDF-1.7\n% SYNTHETIC FIXTURE '+tag+'\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const date=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const key=()=>crypto.randomUUID(),tax='913100001234567890',buyer='Synthetic Unit';
const merchant=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),platform=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'invoice-test-')),db=openDb(path.join(dir,'test.sqlite'));
 const priv=path.join(dir,'merchant.pem'),pub=path.join(dir,'platform.pem');
 fs.writeFileSync(priv,merchant.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});fs.writeFileSync(pub,platform.publicKey.export({type:'spki',format:'pem'}),{mode:0o600});
 const env={NODE_ENV:'test',KAKA_PAYMENT_MODE:'wechat',KAKA_WXPAY_APPID:APPID,KAKA_WXPAY_MCHID:MCHID,KAKA_WXPAY_MERCHANT_SERIAL:'1234567890ABCDEF'.repeat(2)+'ABCDEF12',KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:priv,KAKA_WXPAY_PLATFORM_KEY_ID:'PUB_KEY_ID_3000000001',KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:pub,KAKA_WXPAY_API_V3_KEY:'0123456789abcdefghijklmnopqrstuvwxyz'.slice(0,32),KAKA_WXPAY_NOTIFY_URL:'https://fixture.invalid/api/payments/wechat/notify',KAKA_WXPAY_REFUNDS_ENABLED:'true'};
 const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 const org=insertRow(db,'orgs',{name:'Synthetic',code:'IV',balance_points:5}),other=insertRow(db,'orgs',{name:'Other',code:'IO',balance_points:5});
 let n=0;const user=(role,org_id)=>insertRow(db,'users',{name:'Synthetic',phone:'1398734'+String(++n).padStart(4,'0'),role,org_id,status:'active',password_hash:'synthetic'});
 const admin=user('platform_admin',null),orgAdmin=user('org_admin',org),otherAdmin=user('org_admin',other),student=user('student',org);
 const calls=[];
 const paymentFetchImpl=async(url,opts)=>{calls.push({url:String(url),method:opts.method});assert.equal(new URL(url).origin,'https://api.mch.weixin.qq.com');throw new Error('synthetic provider timeout');};
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud'),paymentFetchImpl});
 const call=async(user,method,url,payload,status=200,binary=false)=>{
  const r=await app.inject({method,url,headers:user?{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[user]))}:{},...(payload===undefined?{}:{payload})});
  if(Array.isArray(status))assert.ok(status.includes(r.statusCode),r.body);else assert.equal(r.statusCode,status,r.body);return binary?r:r.json();
 };
 function paid({channel='wechat',status='paid',receipt=true,tenant=org,owner=orgAdmin}={}){
  return tx(db,()=>{
   const tid='4200'+crypto.randomBytes(12).toString('hex'),id=insertRow(db,'recharge_orders',{org_id:tenant,user_id:owner,amount:12.34,amount_fen:1234,points:1234,points_per_yuan:100,status,pay_method:'wechat',channel,out_trade_no:'KK'+crypto.randomBytes(15).toString('hex'),checkout_version:1,idempotency_digest:key(),app_id:APPID,merchant_id:MCHID,payment_state:status==='paid'?'paid':'awaiting_payment',provider_trade_state:status==='paid'?'SUCCESS':'NOTPAY',transaction_id:tid,paid_at:new Date().toISOString()});
   if(receipt&&status==='paid'){insertRow(db,'recharge_payment_receipts',{order_id:id,channel,transaction_id:channel==='wechat'?tid:null,points:1234,created_at:new Date().toISOString()});addPoints(db,tenant,{userId:owner,kind:'recharge',points:1234,note:'synthetic',refType:'recharge_order',refId:id});}
   return row(db,'SELECT * FROM recharge_orders WHERE id=?',[id]);
  });
 }
 const request=async(o,extra={},expected=201,user=orgAdmin)=>(await call(user,'POST',PAY+'/'+o.id+'/invoice-request',{request_id:key(),buyer_title:buyer,taxpayer_id:tax,invoice_kind:'ordinary',remark:'Internal fixture',...extra},expected)).data;
 const review=async(i,decision='approved',expected=200,extra={})=>(await call(admin,'POST',ADMIN+'/'+i.id+'/review',{revision:i.revision,decision,...extra},expected)).data;
 const issue=async(i,extra={},expected=200)=>(await call(admin,'POST',ADMIN+'/'+i.id+'/issue-record',{revision:i.revision,actual_invoice_no:'12345678901234567890',medium:'digital',issued_at:date(),issuer_title:'Synthetic Issuer',amount_fen:i.amount_fen,evidence_base64:pdf('issued-'+i.id).toString('base64'),confirmed_external_issued:true,...extra},expected)).data;
 const correct=async(i,extra={},expected=200)=>(await call(admin,'POST',ADMIN+'/'+i.id+'/correction-record',{revision:i.revision,method:'red',actual_reference:'99887766554433221100',corrected_at:date(),amount_fen:i.amount_fen,reason:'External verified correction',evidence_base64:pdf('red-'+i.id).toString('base64'),confirmed_external_correction:true,...extra},expected)).data;
 const balance=()=>row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points;
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 return {db,org,other,admin,orgAdmin,otherAdmin,student,paid,call,request,review,issue,correct,balance,calls};
}
test('verified historic real paid order remains invoice eligible with disabled payment config; scoped detail and stable request',async t=>{
 const f=await fixture(t),o=f.paid(),request_id=key();delete process.env.KAKA_PAYMENT_MODE;
 assert.equal((await f.call(f.orgAdmin,'GET',PAY+'/'+o.id)).data.can_request_invoice,true);
 const r=await f.request(o,{request_id});assert.equal(r.amount_fen,1234);assert.equal(r.status,'pending');assert.equal(r.revision,1);
 const again=await f.request(o,{request_id},200);assert.equal(again.id,r.id);
 await f.request(o,{request_id,buyer_title:'Different unit'},409);await f.request(o,{},409);
 await f.request(o,{},404,f.otherAdmin);await f.request(o,{},403,f.student);
 const list=(await f.call(f.orgAdmin,'GET',ORG)).data;
 assert.equal(list.length,1);assert.ok(!Object.hasOwn(list[0],'taxpayer_id'));assert.ok(!JSON.stringify(list).includes(tax));
 const detail=(await f.call(f.orgAdmin,'GET',ORG+'/'+r.id)).data;assert.equal(detail.taxpayer_id,tax);
 await f.call(f.otherAdmin,'GET',ORG+'/'+r.id,undefined,404);
 await f.call(f.student,'GET',ORG,undefined,403);
 await f.call(f.orgAdmin,'POST',ADMIN+'/'+r.id+'/review',{revision:1,decision:'approved'},403);
 assert.equal(f.calls.length,0);
});
test('no invoice for mock/old unpaid/missing receipt; bad tax ID and unsupported invoice kind rejected',async t=>{
 const f=await fixture(t);
 for(const o of [f.paid({channel:'mock'}),f.paid({status:'pending'}),f.paid({receipt:false})])await f.request(o,{},409);
 const o=f.paid();for(const change of [{taxpayer_id:'123'},{taxpayer_id:'ß'+'1'.repeat(16)},{invoice_kind:'special'},{buyer_title:' '},{request_id:'x'},{amount_fen:1}])await f.request(o,change,400);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM invoice_requests').n,0);
});
test('revision CAS, withdrawal/rejected/cancelled history allow new batch, one live issue',async t=>{
 const f=await fixture(t),o=f.paid();
 const a=await f.request(o);await f.call(f.orgAdmin,'POST',ORG+'/'+a.id+'/withdraw',{revision:99},409);
 const w=(await f.call(f.orgAdmin,'POST',ORG+'/'+a.id+'/withdraw',{revision:a.revision})).data;assert.equal(w.status,'withdrawn');
 const b=await f.request(o),rejected=await f.review(b,'rejected');assert.equal(rejected.status,'rejected');
 const c=await f.request(o),approved=await f.review(c);await f.review(c,'approved',409);
 await f.call(f.admin,'POST',ADMIN+'/'+approved.id+'/cancel',{revision:approved.revision,reason:'Not issued',confirm_not_issued:false},400);
 const cancelled=(await f.call(f.admin,'POST',ADMIN+'/'+approved.id+'/cancel',{revision:approved.revision,reason:'Not issued',confirm_not_issued:true})).data;
 assert.equal(cancelled.status,'cancelled');const current=await f.request(o);assert.equal(current.status,'pending');
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM invoice_requests WHERE order_id=?',[o.id]).n,4);
});
test('external issue only approved and actual amount/number/PDF, download exact bytes/scope and unique evidence/number',async t=>{
 const f=await fixture(t),o=f.paid(),r=await f.request(o);
 await f.issue(r,{},409);const a=await f.review(r);
 await f.issue(a,{confirmed_external_issued:false},400);await f.issue(a,{amount_fen:1233},400);
 await f.issue(a,{evidence_base64:'not-pdf'},400);
 const issued=await f.issue(a);assert.equal(issued.status,'issued');assert.equal(issued.actual_invoice_no,'12345678901234567890');assert.equal(issued.amount_fen,1234);
 const download=await f.call(f.orgAdmin,'GET',ORG+'/'+issued.id+'/evidence/issued',undefined,200,true);
 assert.deepEqual(download.rawPayload,pdf('issued-'+issued.id));assert.match(download.headers['content-disposition'],/attachment/);assert.match(download.headers['cache-control'],/no-store/);
 assert.equal(download.headers['x-content-type-options'],'nosniff');
 await f.call(f.otherAdmin,'GET',ORG+'/'+issued.id+'/evidence/issued',undefined,404);
 await f.call(f.student,'GET',ORG+'/'+issued.id+'/evidence/issued',undefined,403);
 const list=(await f.call(f.admin,'GET',ADMIN)).data;assert.ok(!JSON.stringify(list).includes(pdf('issued-'+issued.id).toString('base64'))&&!JSON.stringify(list).includes(tax));
 await f.request(o,{},409);
 const next=await f.review(await f.request(f.paid()));await f.issue(next,{},409);
 await f.issue(next,{actual_invoice_no:'12345678901234567891',evidence_base64:pdf('issued-'+issued.id).toString('base64')},409);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM invoice_evidence').n,1);
 run(f.db,"UPDATE invoice_evidence SET pdf_blob=? WHERE invoice_id=?",[pdf('tampered'),issued.id]);
 await f.call(f.orgAdmin,'GET',ORG+'/'+issued.id+'/evidence/issued',undefined,409);
});
test('digital invoice can only be externally red-corrected with separate evidence; corrected history immutable',async t=>{
 const f=await fixture(t),o=f.paid(),issued=await f.issue(await f.review(await f.request(o)));
 await f.correct(issued,{method:'void'},400);await f.correct(issued,{confirmed_external_correction:false},400);
 await f.correct(issued,{evidence_base64:pdf('issued-'+issued.id).toString('base64')},409);
 const c=await f.correct(issued);assert.equal(c.status,'corrected');assert.equal(c.correction_method,'red');assert.equal(c.tax_followup_required,false);assert.equal(c.actual_invoice_no,issued.actual_invoice_no);
 assert.equal(c.evidence.length,2);await f.request(o,{},409);await f.correct(issued,{},409);
 assert.equal(f.calls.length,0);
});
test('mutually exclusive invoice pending/approved and refunds; issued needs explicit follow-up checkbox and real correction only clears',async t=>{
 const f=await fixture(t),o=f.paid();const p=await f.request(o);
 await f.call(f.orgAdmin,'POST',PAY+'/'+o.id+'/refund-request',{reason:'fixture'},409);
 const approved=await f.review(p);await f.call(f.orgAdmin,'POST',PAY+'/'+o.id+'/refund-request',{reason:'fixture'},409);
 const issued=await f.issue(approved);const refund=(await f.call(f.orgAdmin,'POST',PAY+'/'+o.id+'/refund-request',{reason:'fixture'},201)).data;
 assert.equal(refund.invoice_followup_required,true);
 const before=f.balance();await f.call(f.admin,'POST',REFUND+'/'+refund.id+'/approve',{confirm:true},409);assert.equal(f.balance(),before);
 await f.call(f.admin,'POST',REFUND+'/'+refund.id+'/approve',{confirm:true,confirm_invoice_followup:true});
 assert.equal(f.balance(),before-o.points);const follow=(await f.call(f.orgAdmin,'GET',ORG+'/'+issued.id)).data;assert.equal(follow.tax_followup_required,true);
 const corrected=await f.correct(follow);assert.equal(corrected.tax_followup_required,false);assert.equal(row(f.db,'SELECT status FROM recharge_orders WHERE id=?',[o.id]).status,'paid');
 assert.equal(f.calls.length,1);
 const o2=f.paid();const r2=(await f.call(f.orgAdmin,'POST',PAY+'/'+o2.id+'/refund-request',{},201)).data;await f.request(o2,{},409);
 await f.call(f.admin,'POST',REFUND+'/'+r2.id+'/reject',{reason:'Reject synthetic request'});
 assert.equal((await f.request(o2)).status,'pending');
});
test('v11 migration additive, historical paid/ledger evidence remains untouched',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'invoice-migrate-')),file=path.join(dir,'db.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file),org=insertRow(db,'orgs',{name:'Legacy',code:'M',balance_points:42});
 db.exec('PRAGMA user_version=10');db.close();db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,42);assert.equal(row(db,'SELECT COUNT(*) n FROM invoice_requests').n,0);db.close();
});

test('真实纸票号码按票代码组合唯一；无代码冲突与重复实际纠正引用拒绝',async t=>{
 const f=await fixture(t);
 const a=await f.issue(await f.review(await f.request(f.paid())),{medium:'paper',actual_invoice_no:'12345678',invoice_code:'1111111111'});
 const b=await f.issue(await f.review(await f.request(f.paid())),{medium:'paper',actual_invoice_no:'12345678',invoice_code:'2222222222'});
 const c=await f.review(await f.request(f.paid()));
 await f.issue(c,{medium:'paper',actual_invoice_no:'12345678'},409);
 await f.correct(a,{method:'void',actual_reference:'12345678'},200);
 await f.correct(b,{method:'void',actual_reference:'12345678'},409);
 assert.equal((await f.call(f.admin,'GET',ADMIN+'/'+b.id)).data.status,'issued');
});
test('同时发票与退款请求互斥，两个同revision审核仅一成功，原金额/收据不变',async t=>{
 const f=await fixture(t),o=f.paid(),b={request_id:key(),buyer_title:buyer,taxpayer_id:tax,invoice_kind:'ordinary'};
 const [a,r]=await Promise.all([f.call(f.orgAdmin,'POST',PAY+'/'+o.id+'/invoice-request',b,[201,409]),f.call(f.orgAdmin,'POST',PAY+'/'+o.id+'/refund-request',{},[201,409])]);
 assert.equal(Number(!!a.data)+Number(!!r.data),1);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM invoice_requests WHERE order_id=?',[o.id]).n+row(f.db,'SELECT COUNT(*) n FROM recharge_refunds WHERE order_id=?',[o.id]).n,1);
 const v=await f.request(f.paid());
 const changes=await Promise.all([f.call(f.admin,'POST',ADMIN+'/'+v.id+'/review',{revision:v.revision,decision:'approved'},[200,409]),f.call(f.admin,'POST',ADMIN+'/'+v.id+'/review',{revision:v.revision,decision:'rejected'},[200,409])]);
 assert.equal(changes.filter(x=>x.data).length,1);assert.equal(row(f.db,'SELECT revision FROM invoice_requests WHERE id=?',[v.id]).revision,2);
});

test('historic valid merchant/application syntax follows payment protocol, evidence refuses inconsistent tenant or status',async t=>{
 const f=await fixture(t),o=f.paid();
 run(f.db,"UPDATE recharge_orders SET app_id='wxAbcdefghijklmnop',merchant_id='123456' WHERE id=?",[o.id]);
 delete process.env.KAKA_PAYMENT_MODE;
 const issued=await f.issue(await f.review(await f.request(o)));
 await f.call(f.orgAdmin,'GET',ORG+'/'+issued.id+'/evidence/issued',undefined,200,true);
 // Synthetic corrupted DB records must not expose another institution's PDF.
 run(f.db,'UPDATE invoice_requests SET org_id=? WHERE id=?',[f.other,issued.id]);
 await f.call(f.otherAdmin,'GET',ORG+'/'+issued.id+'/evidence/issued',undefined,404);
 await f.call(f.otherAdmin,'GET',ORG+'/'+issued.id,undefined,404);
 assert.equal((await f.call(f.otherAdmin,'GET',ORG)).data.length,0);
 run(f.db,"UPDATE invoice_requests SET org_id=?,status='approved' WHERE id=?",[f.org,issued.id]);
 await f.call(f.orgAdmin,'GET',ORG+'/'+issued.id+'/evidence/issued',undefined,409);
});
