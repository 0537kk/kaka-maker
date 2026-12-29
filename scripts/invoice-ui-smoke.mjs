#!/usr/bin/env node
// Real authenticated browser, temporary database, synthetic payment ledger and
// synthetic PDF containing no actual invoice. No tax or payment system call.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-invoice-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_PAYMENT_MODE:'disabled',KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
function fixturePdf(label){
 const stream='BT /F1 14 Tf 36 100 Td ('+label+') Tj ET';
 const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream'];
 let text='%PDF-1.4\n',offsets=[0];for(let i=0;i<objs.length;i++){offsets.push(Buffer.byteLength(text));text+=(i+1)+' 0 obj\n'+objs[i]+'\nendobj\n';}const start=Buffer.byteLength(text);text+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n';return Buffer.from(text);
}
const issuedPdf=fixturePdf('SYNTHETIC TEST FILE - NOT AN INVOICE'),correctedPdf=fixturePdf('SYNTHETIC CORRECTION TEST FILE');
const issuedFile=path.join(dir,'fixture-issued.pdf'),correctedFile=path.join(dir,'fixture-correction.pdf');fs.writeFileSync(issuedFile,issuedPdf);fs.writeFileSync(correctedFile,correctedPdf);
let app,db,browser;
try{
 const {openDb,insertRow,row,tx,addPoints}=await import('../cloud-api/src/db.js'),{hashPassword,signToken}=await import('../cloud-api/src/auth.js'),{buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);const org=insertRow(db,'orgs',{name:'Synthetic invoice school',code:'INV-UI',balance_points:0}),foreign=insertRow(db,'orgs',{name:'Other synthetic school',code:'INV-OTHER',balance_points:0});
 const account=(phone,role,org_id)=>{const id=insertRow(db,'users',{name:'Synthetic '+role,phone,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))});return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const manager=account('13999840301','org_admin',org),other=account('13999840302','org_admin',foreign),platform=account('13999840303','platform_admin',null),teacher=account('13999840304','teacher',org);
 const stamp=new Date().toISOString(),order=tx(db,()=>{
 const id=insertRow(db,'recharge_orders',{org_id:org,user_id:manager.id,amount:12.34,amount_fen:1234,points:1234,points_per_yuan:100,status:'paid',pay_method:'wechat',channel:'wechat',out_trade_no:'KK'+crypto.randomBytes(15).toString('hex'),transaction_id:'4200000000000000000000000002',checkout_version:1,idempotency_digest:crypto.randomBytes(32).toString('hex'),app_id:'wx1234567890abcdef',merchant_id:'1900000001',payment_state:'paid',provider_trade_state:'SUCCESS',paid_at:stamp,created_at:stamp,updated_at:stamp});
 insertRow(db,'recharge_payment_receipts',{order_id:id,channel:'wechat',transaction_id:'4200000000000000000000000002',points:1234,created_at:stamp});
 addPoints(db,org,{userId:manager.id,kind:'recharge',points:1234,note:'synthetic signed-payment fixture',refType:'recharge_order',refId:id});return id;
 });
 app=await buildApp({db,cloudDir:path.join(dir,'cloud')});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,user,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:user?{authorization:'Bearer '+user.token}:{}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const errors=[];
 async function page(u,route){const c=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});await c.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')||r.request().url().startsWith('blob:')?r.continue():r.abort());const p=await c.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));await p.addInitScript(t=>localStorage.setItem('kaka_admin_token',t),u.token);await p.goto(base+route);return p;}
 const institution=await page(manager,'/org/recharge');
 await institution.getByTestId('invoice-request-'+order).click();
 await institution.getByTestId('invoice-buyer-title').fill('Synthetic Test Organization');
 await institution.getByTestId('invoice-taxpayer-id').fill('91370000TEST000001');
 await institution.getByTestId('invoice-request-remark').fill('Synthetic internal note');
 await institution.getByRole('checkbox',{name:'确认申请资料及原订单全额金额',exact:true}).check();
 await institution.getByRole('button',{name:'确认提交发票申请',exact:true}).click();
 await institution.waitForFunction(async({base,token})=>{const r=await fetch(base+'/api/org/invoices',{headers:{authorization:'Bearer '+token}});return (await r.json()).data?.some(x=>x.status==='pending');},{base,token:manager.token});
 const invoices=(await call('GET','/api/org/invoices',manager)).data,invoice=invoices[0];assert.equal(invoice.status,'pending');assert.equal(invoice.amount_fen,1234);assert.equal(invoice.taxpayer_id,undefined);
 assert.equal((await call('GET','/api/org/invoices',other)).data.length,0);
 await call('GET','/api/org/invoices/'+invoice.id,other,undefined,404);
 await call('GET','/api/org/invoices/'+invoice.id,teacher,undefined,403);
 console.log('PASS institution applied one locked full amount invoice; other tenant and teacher denied');
 const operator=await page(platform,'/admin/invoices');await operator.getByTestId('invoice-review-'+invoice.id).click();
 await operator.getByTestId('invoice-review-decision').selectOption('approved');
 await operator.getByRole('checkbox',{name:'确认本次内部审核结果',exact:true}).check();await operator.getByRole('button',{name:'确认提交审核',exact:true}).click();
 await operator.getByTestId('invoice-issue-'+invoice.id).click();await operator.getByTestId('invoice-medium').selectOption('digital');
 await operator.getByTestId('invoice-actual-invoice-no').fill('12345678901234567890');
 await operator.getByTestId('invoice-issuer-title').fill('Synthetic Fixture Issuer');
 await operator.getByTestId('invoice-issued-at').fill(new Date().toISOString().slice(0,10));
 await operator.getByTestId('invoice-evidence-upload').setInputFiles(issuedFile);
 await operator.getByRole('checkbox',{name:'确认已实际在外部开具，并核对票号、金额和凭证',exact:true}).check();
 await operator.getByRole('button',{name:'确认登记实际开具',exact:true}).click();
 await operator.getByTestId('invoice-correct-'+invoice.id).waitFor();
 const issued=(await call('GET','/api/admin/invoices/'+invoice.id,platform)).data;
 assert.equal(issued.status,'issued');assert.equal(issued.amount_fen,1234);assert.equal(issued.evidence[0].sha256,crypto.createHash('sha256').update(issuedPdf).digest('hex'));
 const denied=await app.inject({method:'GET',url:'/api/org/invoices/'+invoice.id+'/evidence/issued',headers:{authorization:'Bearer '+other.token}});assert.equal(denied.statusCode,404);
 await institution.goto(base+'/org/invoices');await institution.getByTestId('invoice-detail-'+invoice.id).click();
 const [download]=await Promise.all([institution.waitForEvent('download'),institution.getByTestId('invoice-evidence-'+invoice.id+'-issued').click()]);
 const pieces=[];for await(const chunk of await download.createReadStream())pieces.push(chunk);assert.deepEqual(Buffer.concat(pieces),issuedPdf);assert.equal(download.suggestedFilename(),'invoice-'+invoice.id+'-issued.pdf');
 const authorized=await app.inject({method:'GET',url:'/api/org/invoices/'+invoice.id+'/evidence/issued',headers:{authorization:'Bearer '+manager.token}});assert.equal(authorized.statusCode,200);assert.equal(authorized.headers['content-disposition'],'attachment; filename="invoice-issued.pdf"');assert.equal(authorized.headers['x-content-type-options'],'nosniff');assert.deepEqual(authorized.rawPayload,issuedPdf);
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,1234);
 console.log('PASS platform approved + registered external synthetic PDF; owner downloads exact bytes, foreign tenant denied');
 await operator.getByTestId('invoice-correct-'+invoice.id).click();assert.equal(await operator.getByTestId('invoice-correction-method').locator('option[value="void"]').count(),0);
 await operator.getByTestId('invoice-correction-method').selectOption('red');await operator.getByTestId('invoice-actual-reference').fill('RED-TEST-0001');await operator.getByTestId('invoice-corrected-at').fill(new Date().toISOString().slice(0,10));await operator.getByTestId('invoice-action-reason').fill('Synthetic correction record');await operator.getByTestId('invoice-evidence-upload').setInputFiles(correctedFile);
 await operator.getByRole('checkbox',{name:'确认已实际在外部办理全额更正，并核对真实凭证',exact:true}).check();await operator.getByRole('button',{name:'确认登记实际更正',exact:true}).click();
 await operator.waitForFunction(async({base,token,id})=>{const r=await fetch(base+'/api/admin/invoices/'+id,{headers:{authorization:'Bearer '+token}});return (await r.json()).data?.status==='corrected';},{base,token:platform.token,id:invoice.id});
 const corrected=(await call('GET','/api/admin/invoices/'+invoice.id,platform)).data;assert.equal(corrected.status,'corrected');assert.equal(corrected.evidence.length,2);assert.equal(corrected.correction_method,'red');assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,1234);assert.deepEqual(errors,[]);
 console.log('PASS digital invoice permits red correction only; appended actual external evidence and preserved ledger (3/3)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
