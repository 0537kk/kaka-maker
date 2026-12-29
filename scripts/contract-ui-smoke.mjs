#!/usr/bin/env node
// Actual browser and temporary API/SQLite, synthetic contract draft and PDF.
// No real negotiations, external messages, electronic signatures or documents.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-contract-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
function fixturePdf(){
 const stream='BT /F1 14 Tf 36 100 Td (SYNTHETIC TEST - NOT A SIGNED CONTRACT) Tj ET';
 const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream'];
 let text='%PDF-1.4\n',offsets=[0];for(let i=0;i<objs.length;i++){offsets.push(Buffer.byteLength(text));text+=(i+1)+' 0 obj\n'+objs[i]+'\nendobj\n';}const start=Buffer.byteLength(text);text+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n';return Buffer.from(text);
}
const pdf=fixturePdf(),file=path.join(dir,'fixture-contract.pdf');fs.writeFileSync(file,pdf);
let app,db,browser;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js'),{hashPassword,signToken}=await import('../cloud-api/src/auth.js'),{buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);const org=insertRow(db,'orgs',{name:'Synthetic contract school',code:'CON-UI',balance_points:50,contract_start:'2025-01-01',contract_end:'2025-12-31'}),foreign=insertRow(db,'orgs',{name:'Other synthetic school',code:'CON-OTHER'});
 const account=(phone,role,org_id)=>{const id=insertRow(db,'users',{name:'Synthetic '+role,phone,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))});return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const manager=account('13999840401','org_admin',org),other=account('13999840402','org_admin',foreign),platform=account('13999840403','platform_admin',null),teacher=account('13999840404','teacher',org);
 app=await buildApp({db,cloudDir:path.join(dir,'cloud')});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,user,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:user?{authorization:'Bearer '+user.token}:{}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const errors=[];
 async function page(u,route){const c=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});await c.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')||r.request().url().startsWith('blob:')?r.continue():r.abort());const p=await c.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));await p.addInitScript(t=>localStorage.setItem('kaka_admin_token',t),u.token);await p.goto(base+route);return p;}
 const post=async(p,suffix,button,expected=200)=>{const [r]=await Promise.all([p.waitForResponse(x=>x.url().endsWith(suffix)&&x.request().method()==='POST'),p.getByRole('button',{name:button,exact:true}).click()]);assert.equal(r.status(),expected,await r.text());};
 const op=await page(platform,'/admin/contracts');
 await op.getByTestId('contract-create').click();
 await op.getByTestId('contract-org-id').selectOption(String(org));await op.getByTestId('contract-title').fill('Synthetic contract v1');
 await op.getByTestId('contract-party-a').fill('Synthetic platform company');await op.getByTestId('contract-party-b').fill('Synthetic organization');
 await op.getByTestId('contract-start-date').fill('2027-01-01');await op.getByTestId('contract-end-date').fill('2027-12-31');await op.getByTestId('contract-amount').fill('12.34');
 await op.getByTestId('contract-terms').fill('Synthetic first draft. Literal <script>window.syntheticExecuted=1</script> must never run.');
 await op.getByRole('checkbox',{name:'确认创建平台内部合同草稿（不签署、不共享）',exact:true}).check();
 await post(op,'/api/admin/contracts','确认创建草稿',201);
 const firstResponse=await call('GET','/api/admin/contracts',platform);const id=firstResponse.data[0].id;
 const detail=async(u)=> (await call('GET','/api/'+(u===platform?'admin':'org')+'/contracts/'+id,u)).data;
 const first=await detail(platform);assert.equal(first.status,'draft');assert.equal(first.current_version.amount_fen,1234);
 assert.equal((await call('GET','/api/org/contracts',manager)).data.length,0);await call('GET','/api/org/contracts/'+id,manager,undefined,404);await call('GET','/api/org/contracts/'+id,teacher,undefined,403);
 const earlyAudit=await call('GET','/api/org/permission-audit-logs',manager);assert.ok(!JSON.stringify(earlyAudit).includes(first.current_version.content_hash));assert.ok(!JSON.stringify(earlyAudit).includes('contract.create'));
 await op.getByTestId('contract-share-'+id).click();await op.getByRole('checkbox',{name:'确认仅共享此版本供机构内容核对',exact:true}).check();await post(op,'/api/admin/contracts/'+id+'/share-review','确认共享内容核对');
 const institution=await page(manager,'/org/contracts');await institution.getByTestId('contract-review-'+id).click();
 await institution.getByTestId('contract-review-decision').selectOption('request_changes');await institution.getByTestId('contract-review-reason').fill('Synthetic request to revise scope');
 await institution.getByRole('checkbox',{name:'确认已阅读并核对此版本内容（不是电子签名）',exact:true}).check();await post(institution,'/api/org/contracts/'+id+'/review','确认提交内容核对');
 assert.equal((await detail(manager)).status,'changes_requested');await call('GET','/api/org/contracts/'+id,other,undefined,404);
 console.log('PASS private draft hidden before sharing, exact shared version reviewed by authorized institution only');
 await op.reload();await op.getByTestId('contract-add-version-'+id).click();await op.getByTestId('contract-title').fill('Synthetic private revision v2');await op.getByTestId('contract-terms').fill('Synthetic revised draft. Plain text, not signed.');
 await op.getByRole('checkbox',{name:'确认创建独立新版本；旧版本和核对记录保留，需重新共享核对',exact:true}).check();
 await post(op,'/api/admin/contracts/'+id+'/versions','确认创建新版本');
 const second=await detail(platform);assert.equal(second.status,'draft');assert.notEqual(second.current_version.id,first.current_version.id);assert.notEqual(second.current_version.content_hash,first.current_version.content_hash);
 const hidden=await detail(manager);assert.equal(hidden.status,'shared_history');assert.equal(hidden.current_version.id,first.current_version.id);assert.ok(!JSON.stringify(hidden).includes('Synthetic private revision v2'));const hiddenAudit=await call('GET','/api/org/permission-audit-logs',manager);assert.ok(!JSON.stringify(hiddenAudit).includes(second.current_version.content_hash));assert.ok(!JSON.stringify(hiddenAudit).includes('contract.new_version'));await call('GET','/api/org/contracts/'+id+'/versions/'+second.current_version.id,manager,undefined,404);
 assert.equal(await institution.evaluate(()=>window.syntheticExecuted),undefined);
 await op.getByTestId('contract-share-'+id).click();await op.getByRole('checkbox',{name:'确认仅共享此版本供机构内容核对',exact:true}).check();await post(op,'/api/admin/contracts/'+id+'/share-review','确认共享内容核对');
 await institution.reload();await institution.getByTestId('contract-review-'+id).click();await institution.getByTestId('contract-review-decision').selectOption('confirm_for_offline_review');
 await institution.getByRole('checkbox',{name:'确认已阅读并核对此版本内容（不是电子签名）',exact:true}).check();await post(institution,'/api/org/contracts/'+id+'/review','确认提交内容核对');
 const reviewed=await detail(manager);assert.equal(reviewed.status,'review_confirmed');assert.equal(reviewed.current_version.id,second.current_version.id);
 console.log('PASS new draft retained privately, old shared version readonly, explicit review bound to new hash');
 await op.reload();await op.getByTestId('contract-offline-'+id).click();
 await op.getByTestId('contract-actual-no').fill('SYNTHETIC-NOT-CONTRACT-001');await op.getByTestId('contract-signed-at').fill(new Date().toISOString().slice(0,10));await op.getByTestId('contract-evidence-file').setInputFiles(file);
 await op.getByRole('checkbox',{name:'确认双方已在线下实际签署并核对原始PDF',exact:true}).check();
 await post(op,'/api/admin/contracts/'+id+'/offline-record','确认登记线下签署凭证');
 const recorded=await detail(platform);assert.equal(recorded.status,'offline_recorded');assert.equal(recorded.current_version.id,second.current_version.id);
 const attached=await app.inject({method:'GET',url:'/api/org/contracts/'+id+'/evidence',headers:{authorization:'Bearer '+manager.token}});assert.equal(attached.statusCode,200);assert.equal(attached.headers['content-disposition'],'attachment; filename="contract-record.pdf"');assert.deepEqual(attached.rawPayload,pdf);
 const foreignEvidence=await app.inject({method:'GET',url:'/api/org/contracts/'+id+'/evidence',headers:{authorization:'Bearer '+other.token}});assert.equal(foreignEvidence.statusCode,404);
 assert.deepEqual({...row(db,'SELECT balance_points,contract_start,contract_end FROM orgs WHERE id=?',[org])},{balance_points:50,contract_start:'2025-01-01',contract_end:'2025-12-31'});assert.deepEqual(errors,[]);
 console.log('PASS external synthetic signed-file registration, exact private bytes, original organization operating configuration unchanged (3/3)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
