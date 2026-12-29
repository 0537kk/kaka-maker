#!/usr/bin/env node
// Synthetic student opt-in report -> actual institution review -> student own reply and anonymous platform summary.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-safety-report-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
let app,db,browser;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js'),{hashPassword,signToken}=await import('../cloud-api/src/auth.js'),{buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'Synthetic safety school',code:'REPORT-UI'}),foreign=insertRow(db,'orgs',{name:'Other school',code:'REPORT-OTHER'});
 const account=(phone,name,role,org_id)=>{const id=insertRow(db,'users',{name,phone,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))});return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const manager=account('13999840711','Synthetic manager','org_admin',org),student=account('13999840712','Synthetic child','student',org),other=account('13999840713','Other manager','org_admin',foreign),platform=account('13999840714','Synthetic platform','platform_admin',null),teacher=account('13999840715','Synthetic teacher','teacher',org);
 const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher.id,name:'Synthetic class'});
 insertRow(db,'class_members',{class_id:cls,user_id:student.id});
 app=await buildApp({db,cloudDir:path.join(dir,'cloud')});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,user,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:{authorization:'Bearer '+user.token}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 const reports='/api/org/safety-reports',description='Synthetic concern, no attachments or private history',replyText='Synthetic institution reply: we will review the issue.';
 const body={request_id:crypto.randomUUID(),category:'privacy',audience:'org_only',description,confirm_share:true};
 const created=(await call('POST',reports,student,body,201)).data;
 assert.equal((await call('GET',reports,teacher)).data.length,0);assert.equal((await call('GET',reports,other)).data.length,0);
 assert.ok(!JSON.stringify(await call('GET',reports,manager)).includes(description),'list must not show detail');
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const errors=[];
 async function page(route,user){const ctx=await browser.newContext({viewport:{width:1440,height:1000}});await ctx.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());const p=await ctx.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));await p.addInitScript(t=>localStorage.setItem('kaka_admin_token',t),user.token);await p.goto(base+route);return p;}
 const adminPage=await page('/org/safety-reports',manager);
 await adminPage.getByTestId('safety-report-list').waitFor();await adminPage.getByTestId('safety-report-detail-'+created.id).click();const desc=adminPage.getByTestId('safety-report-description');await desc.waitFor();assert.equal(await desc.textContent(),description);
 console.log('PASS student explicit org-only synthetic report; teacher/foreign tenant see no record; list excludes detail');
 async function act(action,button,response){const inDetail=adminPage.getByTestId('safety-detail-'+action);if(await inDetail.isVisible())await inDetail.click();else await adminPage.getByTestId('safety-report-'+action+'-'+created.id).click();if(response!==undefined)await adminPage.getByTestId('safety-report-response').fill(response);await adminPage.getByTestId('safety-report-confirm').check();const [r]=await Promise.all([adminPage.waitForResponse(x=>x.url().endsWith(reports+'/'+created.id+'/actions')&&x.request().method()==='POST'),adminPage.getByRole('button',{name:button,exact:true}).click()]);assert.equal(r.status(),200,await r.text());}
 await act('acknowledge','确认标记受理');
 await act('reply','确认记录学生回复',replyText);
 const own=(await call('GET',reports+'/'+created.id,student)).data;assert.equal(own.status,'replied');assert.ok(JSON.stringify(own.actions).includes(replyText));
 await act('close','确认结束处理');assert.equal((await call('GET',reports+'/'+created.id,student)).data.status,'closed');
 console.log('PASS actual institution acknowledge/reply/close; student sees own reply only');
 const platformPage=await page('/admin/safety-reports',platform);await platformPage.getByTestId('safety-report-summary').waitFor();const summary=await call('GET','/api/admin/safety-reports/summary?period_days=30',platform);
 assert.ok(!JSON.stringify(summary).includes(description)&&!JSON.stringify(summary).includes(replyText)&&!JSON.stringify(summary).includes('Synthetic child'));assert.equal(await platformPage.getByText(description).count(),0);assert.deepEqual(errors,[]);
 console.log('PASS platform anonymous summary only (3/3)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
