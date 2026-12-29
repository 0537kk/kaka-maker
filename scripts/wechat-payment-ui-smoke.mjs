#!/usr/bin/env node
// Real bundled Web + isolated SQLite/HTTP API + cryptographically signed synthetic gateway.
// Never calls the real merchant endpoint; never accepts or sends money.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-pay-ui-'));
const pair=()=>crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const merchant=pair(),platform=pair(),appid='wx1234567890abcdef',mchid='1900000001',platformKeyId='PUB_KEY_ID_3000000001';
const merchantKey=path.join(dir,'merchant.pem'),platformKey=path.join(dir,'platform.pem'),apiKey=crypto.randomBytes(16).toString('hex');
fs.writeFileSync(merchantKey,merchant.privateKey,{mode:0o600});fs.writeFileSync(platformKey,platform.publicKey,{mode:0o600});
Object.assign(process.env,{NODE_ENV:'test',KAKA_PAYMENT_MODE:'wechat',KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_WXPAY_APPID:appid,KAKA_WXPAY_MCHID:mchid,KAKA_WXPAY_MERCHANT_SERIAL:'A'.repeat(40),KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:merchantKey,KAKA_WXPAY_PLATFORM_KEY_ID:platformKeyId,KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:platformKey,KAKA_WXPAY_API_V3_KEY:apiKey,KAKA_WXPAY_NOTIFY_URL:'https://fixture.invalid/api/payments/wechat/notify'});
const orders=new Map();let creates=0,queries=0,closes=0,app,browser,db;
const signatureHeaders=body=>{
 const timestamp=String(Math.floor(Date.now()/1000)),nonce=crypto.randomBytes(12).toString('hex');
 const signature=crypto.sign('RSA-SHA256',Buffer.concat([Buffer.from(timestamp+'\n'+nonce+'\n'),Buffer.from(body),Buffer.from('\n')]),platform.privateKey).toString('base64');
 return {'Wechatpay-Timestamp':timestamp,'Wechatpay-Nonce':nonce,'Wechatpay-Serial':platformKeyId,'Wechatpay-Signature':signature,'Content-Type':'application/json'};
};
const response=(json,status=200)=>{const raw=json===null?'':JSON.stringify(json);return new Response(status===204?null:raw,{status,headers:signatureHeaders(raw)});};
const transaction=(o,state='SUCCESS',override={})=>({appid,mchid,out_trade_no:o.out_trade_no,trade_type:'NATIVE',trade_state:state,trade_state_desc:'fixture',transaction_id:'4200000000000000000000000001',success_time:new Date().toISOString(),amount:{total:o.amount.total,payer_total:o.amount.total,currency:'CNY',payer_currency:'CNY'},...override});
const paymentFetchImpl=async(input,init={})=>{
 const url=new URL(String(input));assert.equal(url.origin,'https://api.mch.weixin.qq.com');assert.equal(init.redirect,'error');
 const method=init.method||'GET',body=init.body?String(init.body):'';
 const headers=new Headers(init.headers),auth=headers.get('authorization')||'';
 assert.match(auth,/^WECHATPAY2-SHA256-RSA2048 /);
 const fields=Object.fromEntries([...auth.matchAll(/(\w+)="([^"]+)"/g)].map(m=>[m[1],m[2]]));
 assert.equal(fields.mchid,mchid);assert.equal(headers.get('wechatpay-serial'),platformKeyId);
 assert.ok(crypto.verify('RSA-SHA256',Buffer.from(method+'\n'+url.pathname+url.search+'\n'+fields.timestamp+'\n'+fields.nonce_str+'\n'+body+'\n'),merchant.publicKey,Buffer.from(fields.signature,'base64')));
 if(method==='POST'&&url.pathname==='/v3/pay/transactions/native'){
  const order=JSON.parse(body);assert.equal(order.appid,appid);assert.equal(order.mchid,mchid);assert.equal(order.amount.currency,'CNY');assert.ok(Number.isInteger(order.amount.total));assert.equal(order.notify_url,'https://fixture.invalid/api/payments/wechat/notify');
  assert.ok(!orders.has(order.out_trade_no),'unexpected repeated upstream create');orders.set(order.out_trade_no,{...order,state:'NOTPAY'});creates++;
  return response({code_url:'weixin://wxpay/bizpayurl?pr=SyntheticOnly123'});
 }
 const match=url.pathname.match(/^\/v3\/pay\/transactions\/out-trade-no\/([^/]+)(\/close)?$/);
 assert.ok(match,'unexpected provider request');const order=orders.get(decodeURIComponent(match[1]));
 if(!order)return response({code:'ORDER_NOT_EXIST',message:'fixture not found'},404);
 if(method==='GET'){queries++;assert.equal(url.searchParams.get('mchid'),mchid);return response(transaction(order,order.state));}
 assert.equal(method,'POST');assert.equal(match[2],'/close');closes++;assert.equal(JSON.parse(body).mchid,mchid);order.state='CLOSED';return response(null,204);
};
function notification(o,override={}){
 const t=transaction(o,'SUCCESS',override),nonce=crypto.randomBytes(6).toString('hex'),aad='transaction';
 const cipher=crypto.createCipheriv('aes-256-gcm',Buffer.from(apiKey),Buffer.from(nonce));cipher.setAAD(Buffer.from(aad));
 const ciphertext=Buffer.concat([cipher.update(JSON.stringify(t),'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64');
 return JSON.stringify({id:'EV-'+crypto.randomBytes(8).toString('hex'),create_time:new Date().toISOString(),event_type:'TRANSACTION.SUCCESS',resource_type:'encrypt-resource',summary:'fixture',resource:{original_type:'transaction',algorithm:'AEAD_AES_256_GCM',nonce,associated_data:aad,ciphertext}});
}
try{
 const {openDb,insertRow,row,run}=await import('../cloud-api/src/db.js');const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');const {buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'Synthetic payment school',code:'PAY-UI',balance_points:5}),otherOrg=insertRow(db,'orgs',{name:'Other synthetic school',code:'PAY-OTHER',balance_points:0});
 const account=(phone,role,org_id)=>{const id=insertRow(db,'users',{name:'Synthetic '+role,phone,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(32).toString('hex'))});return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const orgAdmin=account('13999840011','org_admin',org),otherAdmin=account('13999840012','org_admin',otherOrg),admin=account('13999840013','platform_admin',null);
 run(db,"INSERT OR REPLACE INTO platform_settings(key,value_json) VALUES('billing.points_per_yuan','100')");
 app=await buildApp({db,cloudDir:path.join(dir,'files'),paymentFetchImpl});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,token,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:token?{authorization:'Bearer '+token}:{}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 const notify=(raw,headers=signatureHeaders(raw))=>app.inject({method:'POST',url:'/api/payments/wechat/notify',payload:raw,headers});
 const balance=()=>row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points;
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const errors=[],context=await browser.newContext({viewport:{width:1440,height:1000}});
 await context.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
 const p=await context.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(token=>localStorage.setItem('kaka_admin_token',token),orgAdmin.token);
 await p.goto(base+'/org/recharge');
 await p.getByTestId('payment-status').waitFor();
 assert.equal((await call('GET','/api/org/payment/status',orgAdmin.token)).data.mode,'wechat');
 await p.getByTestId('recharge-amount').fill('12.34');await p.getByTestId('recharge-create').click();
 await p.getByRole('button',{name:'确认创建',exact:true}).click();
 await p.getByTestId('wechat-pay-qr').waitFor();
 assert.equal(await p.getByTestId('recharge-simulate').count(),0);
 assert.equal(creates,1);assert.equal(balance(),5);
 const result=(await call('GET','/api/org/recharge-orders',orgAdmin.token)).data[0],o=orders.get(result.out_trade_no);
 assert.equal(result.amount_fen,1234);assert.equal(result.points,1234);assert.equal(result.status,'pending');assert.equal(o.amount.total,1234);
 await call('POST','/api/org/recharge-orders/'+result.id+'/reconcile',otherAdmin.token,{},404);
 const sim=await app.inject({method:'POST',url:'/api/admin/recharge-orders/'+result.id+'/pay-simulate',payload:{},headers:{authorization:'Bearer '+admin.token}});assert.ok(sim.statusCode>=400);assert.equal(balance(),5);
 const wrong=notification(o,{amount:{total:1233,payer_total:1233,currency:'CNY'}});assert.ok((await notify(wrong)).statusCode>=400);assert.equal(balance(),5);
 console.log('PASS actual browser explicit create, generated local QR, tenant isolation, no simulated or mismatched credit');
 o.state='SUCCESS';
 await p.getByTestId('wechat-reconcile').click();
 await p.waitForFunction(async({base,token,id})=>{const r=await fetch(base+'/api/org/recharge-orders',{headers:{authorization:'Bearer '+token}});return (await r.json()).data.find(o=>o.id===id)?.status==='paid';},{base,token:orgAdmin.token,id:result.id});
 assert.equal(balance(),1239);assert.ok(queries>=1);assert.equal(creates,1);
 const raw=notification(o),invalid={...signatureHeaders(raw),'Wechatpay-Signature':Buffer.from('invalid signature').toString('base64')};
 assert.ok((await notify(raw,invalid)).statusCode>=400);
 assert.equal((await notify(raw)).statusCode,204);assert.equal((await notify(raw)).statusCode,204);
 assert.equal(balance(),1239);assert.equal(row(db,"SELECT count(*) AS n FROM point_ledger WHERE ref_type='recharge_order' AND ref_id=?",[result.id]).n,1);
 assert.deepEqual(errors,[]);
 console.log('PASS signed reconciliation credits exactly once, signed callback duplicate no additional credit (2/2)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
