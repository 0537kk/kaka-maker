#!/usr/bin/env node
// Browser refund approval against temporary SQLite / actual HTTP app.
// All provider responses are synthetic and signed with an ephemeral RSA key.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-refund-ui-'));
const pair=()=>crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const merchant=pair(),platform=pair(),appid='wx1234567890abcdef',mchid='1900000001',platformKeyId='PUB_KEY_ID_3000000001';
const merchantKey=path.join(dir,'m.pem'),platformKey=path.join(dir,'p.pem'),apiKey=crypto.randomBytes(16).toString('hex');
fs.writeFileSync(merchantKey,merchant.privateKey,{mode:0o600});fs.writeFileSync(platformKey,platform.publicKey,{mode:0o600});
Object.assign(process.env,{NODE_ENV:'test',KAKA_PAYMENT_MODE:'wechat',KAKA_WXPAY_REFUNDS_ENABLED:'true',KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_WXPAY_APPID:appid,KAKA_WXPAY_MCHID:mchid,KAKA_WXPAY_MERCHANT_SERIAL:'A'.repeat(40),KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:merchantKey,KAKA_WXPAY_PLATFORM_KEY_ID:platformKeyId,KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:platformKey,KAKA_WXPAY_API_V3_KEY:apiKey,KAKA_WXPAY_NOTIFY_URL:'https://fixture.invalid/api/payments/wechat/notify'});
let app,db,browser,paidOrder,refund,createRefunds=0,queryRefunds=0,refundState='PROCESSING';
const txn='4200000000000000000000000001',refundId='5030000000000000000000000001';
const now=()=>new Date().toISOString();
function sig(raw){const timestamp=String(Math.floor(Date.now()/1000)),nonce=crypto.randomBytes(12).toString('hex');
 const signature=crypto.sign('RSA-SHA256',Buffer.concat([Buffer.from(timestamp+'\n'+nonce+'\n'),Buffer.from(raw),Buffer.from('\n')]),platform.privateKey).toString('base64');
 return {'Wechatpay-Timestamp':timestamp,'Wechatpay-Nonce':nonce,'Wechatpay-Serial':platformKeyId,'Wechatpay-Signature':signature,'Content-Type':'application/json'};
}
function reply(json,status=200){const raw=JSON.stringify(json);return new Response(raw,{status,headers:sig(raw)});}
function refundDto(status=refundState){return {refund_id:refundId,out_refund_no:refund.out_refund_no,transaction_id:txn,out_trade_no:paidOrder.out_trade_no,channel:'ORIGINAL',user_received_account:'SYNTHETIC_NOT_REAL',status,create_time:now(),...(status==='SUCCESS'?{success_time:now()}:{}),funds_account:'AVAILABLE',amount:{total:paidOrder.amount.total,refund:paidOrder.amount.total,payer_total:paidOrder.amount.total,payer_refund:paidOrder.amount.total,settlement_refund:paidOrder.amount.total,settlement_total:paidOrder.amount.total,discount_refund:0,currency:'CNY'}};}
const fetchImpl=async(input,init={})=>{
 const url=new URL(String(input)),method=init.method||'GET',body=init.body?String(init.body):'';
 assert.equal(url.origin,'https://api.mch.weixin.qq.com');assert.equal(init.redirect,'error');
 const headers=new Headers(init.headers),auth=headers.get('authorization')||'';
 const h=Object.fromEntries([...auth.matchAll(/(\w+)="([^"]+)"/g)].map(m=>[m[1],m[2]]));assert.equal(h.mchid,mchid);assert.equal(headers.get('wechatpay-serial'),platformKeyId);
 assert.ok(crypto.verify('RSA-SHA256',Buffer.from(method+'\n'+url.pathname+url.search+'\n'+h.timestamp+'\n'+h.nonce_str+'\n'+body+'\n'),merchant.publicKey,Buffer.from(h.signature,'base64')));
 if(method==='POST'&&url.pathname==='/v3/pay/transactions/native'){assert.equal(paidOrder,undefined);paidOrder=JSON.parse(body);return reply({code_url:'weixin://wxpay/bizpayurl?pr=SyntheticRefundFixture'});}
 if(method==='GET'&&url.pathname.startsWith('/v3/pay/transactions/out-trade-no/')){assert.ok(paidOrder);return reply({appid,mchid,out_trade_no:paidOrder.out_trade_no,trade_type:'NATIVE',trade_state:'SUCCESS',trade_state_desc:'fixture',transaction_id:txn,success_time:now(),amount:{total:paidOrder.amount.total,payer_total:paidOrder.amount.total,currency:'CNY',payer_currency:'CNY'}});}
 if(method==='POST'&&url.pathname==='/v3/refund/domestic/refunds'){
  createRefunds++;assert.equal(createRefunds,1,'duplicate upstream refund');refund=JSON.parse(body);
  assert.equal(refund.transaction_id,txn);assert.equal(refund.out_trade_no,undefined);assert.equal(refund.notify_url,'https://fixture.invalid/api/payments/wechat/refund-notify');
  assert.deepEqual(refund.amount,{refund:paidOrder.amount.total,total:paidOrder.amount.total,currency:'CNY'});assert.ok(!body.includes('Synthetic internal reason'),'private reason must never be sent to payment provider');
  return reply(refundDto('PROCESSING'));
 }
 if(method==='GET'&&url.pathname.startsWith('/v3/refund/domestic/refunds/')){queryRefunds++;assert.equal(decodeURIComponent(url.pathname.split('/').at(-1)),refund.out_refund_no);return reply(refundDto());}
 throw Error('unexpected mock provider request');
};
function refundNotice(override={}){
 const d=refundDto('SUCCESS'),nonce=crypto.randomBytes(6).toString('hex'),aad='refund';
 const clear={mchid,out_trade_no:d.out_trade_no,transaction_id:d.transaction_id,out_refund_no:d.out_refund_no,refund_id:d.refund_id,refund_status:'SUCCESS',success_time:now(),user_received_account:'SYNTHETIC_NOT_REAL',amount:{total:d.amount.total,refund:d.amount.refund,payer_total:d.amount.payer_total,payer_refund:d.amount.payer_refund},...override};
 const cipher=crypto.createCipheriv('aes-256-gcm',Buffer.from(apiKey),Buffer.from(nonce));cipher.setAAD(Buffer.from(aad));
 const ciphertext=Buffer.concat([cipher.update(JSON.stringify(clear),'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64');
 return JSON.stringify({id:'RF-'+crypto.randomBytes(8).toString('hex'),create_time:now(),event_type:'REFUND.SUCCESS',resource_type:'encrypt-resource',summary:'fixture',resource:{original_type:'refund',algorithm:'AEAD_AES_256_GCM',nonce,associated_data:aad,ciphertext}});
}
try{
 const {openDb,insertRow,row,run}=await import('../cloud-api/src/db.js');const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');const {buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);const org=insertRow(db,'orgs',{name:'Synthetic refund school',code:'RF-UI',balance_points:5}),otherOrg=insertRow(db,'orgs',{name:'Other synthetic school',code:'RF-OTHER',balance_points:0});
 const add=(phone,role,org_id)=>{const id=insertRow(db,'users',{name:'Synthetic '+role,phone,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(32).toString('hex'))});return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const orgAdmin=add('13999840101','org_admin',org),otherAdmin=add('13999840102','org_admin',otherOrg),admin=add('13999840103','platform_admin',null);
 run(db,"INSERT OR REPLACE INTO platform_settings(key,value_json) VALUES('billing.points_per_yuan','100')");
 app=await buildApp({db,cloudDir:path.join(dir,'files'),paymentFetchImpl:fetchImpl});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,user,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:user?{authorization:'Bearer '+user.token}:{}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 const balance=()=>row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points;
 const order=(await call('POST','/api/org/recharge-orders',orgAdmin,{amount:'12.34',pay_method:'wechat',idempotency_key:crypto.randomBytes(16).toString('hex')},201)).data;
 const confirmed=(await call('POST','/api/org/recharge-orders/'+order.id+'/reconcile',orgAdmin,{})).data.order;
 assert.equal(confirmed.status,'paid');assert.equal(balance(),1239);
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const errors=[];
 async function page(user,route){const c=await browser.newContext({viewport:{width:1440,height:1000}});await c.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());const p=await c.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));await p.addInitScript(token=>localStorage.setItem('kaka_admin_token',token),user.token);await p.goto(base+route);return p;}
 const requester=await page(orgAdmin,'/org/recharge');await requester.getByTestId('refund-request-'+order.id).click();
 await requester.getByTestId('refund-reason').fill('Synthetic internal reason');
 await requester.getByRole('checkbox',{name:'确认申请全额原路退款',exact:true}).check();
 await requester.getByRole('button',{name:'确认提交申请',exact:true}).click();
 await requester.waitForFunction(async({base,token})=>{const r=await fetch(base+'/api/org/refunds',{headers:{authorization:'Bearer '+token}});return (await r.json()).data?.some(x=>x.status==='requested');},{base,token:orgAdmin.token});
 const requested=(await call('GET','/api/org/refunds',orgAdmin)).data[0];assert.equal(requested.status,'requested');assert.equal(balance(),1239);assert.equal(createRefunds,0);
 assert.equal((await call('GET','/api/org/refunds',otherAdmin)).data.length,0);
 console.log('PASS real institution browser requested full refund, no money request or debit before approval');
 const operator=await page(admin,'/admin/recharge');await operator.getByTestId('refund-approve-'+requested.id).click();
 await operator.getByRole('checkbox',{name:'确认真实全额原路退款并冻结积分',exact:true}).check();
 await operator.getByRole('button',{name:'确认审批并退款',exact:true}).click();
 await operator.waitForFunction(async({base,token,id})=>{const r=await fetch(base+'/api/admin/refunds',{headers:{authorization:'Bearer '+token}});return (await r.json()).data?.find(x=>x.id===id)?.status==='processing';},{base,token:admin.token,id:requested.id});
 assert.equal(createRefunds,1);assert.equal(balance(),5);assert.equal((await call('GET','/api/org/refunds',orgAdmin)).data[0].status,'processing');
 console.log('PASS explicit platform approval reserves points exactly once; provider acceptance is not completion');
 refundState='SUCCESS';await operator.getByTestId('refund-reconcile-'+requested.id).click();
 await operator.waitForFunction(async({base,token,id})=>{const r=await fetch(base+'/api/admin/refunds',{headers:{authorization:'Bearer '+token}});return (await r.json()).data?.find(x=>x.id===id)?.status==='completed';},{base,token:admin.token,id:requested.id});
 assert.equal(balance(),5);assert.ok(queryRefunds>=1);
 const n=refundNotice();const send=raw=>app.inject({method:'POST',url:'/api/payments/wechat/refund-notify',payload:raw,headers:sig(raw)});
 assert.equal((await send(n)).statusCode,204);assert.equal((await send(n)).statusCode,204);
 assert.ok((await send(refundNotice({transaction_id:'OTHER'}))).statusCode>=400);
 assert.equal(balance(),5);assert.equal(createRefunds,1);assert.deepEqual(errors,[]);
 console.log('PASS signed query completed refund; duplicate encrypted callback never repeats debit or refund (3/3)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
