#!/usr/bin/env node
// Synthetic guardian account; actual internal Web reminder and readiness status.
// No real guardian, WeChat API, SMS, or other external transmission.
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-notices-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
let app,db,browser;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js'),{hashPassword,signToken}=await import('../cloud-api/src/auth.js'),{buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);const org=insertRow(db,'orgs',{name:'Synthetic notice school',code:'NOTICE-UI'}),foreign=insertRow(db,'orgs',{name:'Other school',code:'NOTICE-OTHER'});
 const account=(phone,name,role,org_id)=>{const id=insertRow(db,'users',{name,phone,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))});return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const manager=account('13999840601','Synthetic manager','org_admin',org),student=account('13999840602','Synthetic child private name','student',org),other=account('13999840603','Other manager','org_admin',foreign),platform=account('13999840604','Synthetic platform','platform_admin',null);
 insertRow(db,'org_notify_settings',{org_id:org,master_enabled:1,bound:1,schedule_time:'18:00'});
 app=await buildApp({db,cloudDir:path.join(dir,'cloud')});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,authorization,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:authorization?{authorization}:{}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 const adminAuth='Bearer '+manager.token,pass='Synthetic-'+crypto.randomBytes(16).toString('hex');
 const legacy=(await call('GET','/api/org/notify-settings',adminAuth)).data;assert.equal(Number(legacy.bound),0);assert.equal(Number(legacy.master_enabled),0);
 await call('PUT','/api/org/notify-settings',adminAuth,{bound:1,master_enabled:1,schedule_time:'18:00'},409);
 const inv=(await call('POST','/api/org/guardian-links',adminAuth,{student_id:student.id,relationship:'parent',consent_verified:true,scope:'learning_summary'},201)).data;
 const parentAccount=(await call('POST','/api/guardian/claim',null,{invite_code:inv.invite_code,password:pass,confirm_scope:true},201)).data;
 assert.equal((await call('GET','/api/guardian/notices/preferences','Guardian '+parentAccount.session_token)).data.internal_enabled,false);
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const errors=[];
 async function page(route,u=null){const c=await browser.newContext({viewport:{width:1440,height:1000}});await c.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());const p=await c.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));if(u)await p.addInitScript(t=>localStorage.setItem('kaka_admin_token',t),u.token);await p.goto(base+route);return p;}
 const action=async(p,url,button,method='POST',expected=200)=>{const [r]=await Promise.all([p.waitForResponse(x=>x.url().endsWith(url)&&x.request().method()===method),p.getByRole('button',{name:button,exact:true}).click()]);assert.equal(r.status(),expected,await r.text());return r.json();};
 const parent=await page('/guardian');await parent.getByTestId('guardian-login-id').fill(parentAccount.login_id);await parent.getByTestId('guardian-login-password').fill(pass);
 const logged=(await action(parent,'/api/guardian/login','登录家长摘要')).data,parentAuth='Guardian '+logged.session_token;
 await parent.getByTestId('guardian-summary').waitFor();await parent.getByTestId('guardian-notice-opt-in').click();await parent.getByTestId('guardian-notice-pref-confirm').check();
 await action(parent,'/api/guardian/notices/preferences','确认开启站内提醒','PUT');
 assert.equal((await call('GET','/api/guardian/notices/preferences',parentAuth)).data.internal_enabled,true);
 const orgPage=await page('/org/mp-notify',manager);await orgPage.getByTestId('guardian-notice-org-status').waitFor();await orgPage.getByTestId('guardian-notice-org-toggle').click();await orgPage.getByTestId('guardian-notice-org-confirm').check();
 await action(orgPage,'/api/org/guardian-notices/settings','确认开启站内提醒','PUT');
 await orgPage.getByTestId('guardian-notice-recipient').selectOption(String(inv.id));await orgPage.getByTestId('guardian-notice-send').click();await orgPage.getByTestId('guardian-notice-send-confirm').check();
 const created=(await action(orgPage,'/api/org/guardian-notices','确认记录站内提醒','POST',201)).data;
 const history=(await call('GET','/api/org/guardian-notices',adminAuth)).data;assert.equal(history.length,1);assert.ok(!JSON.stringify(history).includes(student.token)&&!JSON.stringify(history).includes(inv.invite_code));
 const otherHistory=(await call('GET','/api/org/guardian-notices','Bearer '+other.token)).data;assert.equal(otherHistory.length,0);
 console.log('PASS parent explicit opt-in plus institution explicit single recipient notice; old fake WeChat binding rejected');
 await parent.getByTestId('guardian-notice-refresh').click();await parent.getByTestId('guardian-notice-read-'+created.id).waitFor();
 assert.ok(!JSON.stringify((await call('GET','/api/guardian/notices',parentAuth)).data).includes('Synthetic child private name'));
 await parent.getByTestId('guardian-notice-read-'+created.id).click();
 await parent.getByTestId('guardian-notice-status-'+created.id).getByText(/已读/).waitFor();
 console.log('PASS guardian sees only fixed internal notice and marks it read, no child content sent');
 await parent.getByTestId('guardian-notice-opt-out').click();await parent.getByTestId('guardian-notice-pref-confirm').check();
 await action(parent,'/api/guardian/notices/preferences','确认退订站内提醒','PUT');
 assert.equal((await call('GET','/api/guardian/notices/preferences',parentAuth)).data.internal_enabled,false);assert.equal((await call('GET','/api/guardian/notices',parentAuth)).data.length,0);
 assert.equal((await call('GET','/api/guardian/summary',parentAuth)).data.student_name,'Synthetic child private name');
 const wx=(await call('GET','/api/guardian/wechat/status',parentAuth)).data;assert.equal(wx.available,false);assert.equal(wx.mode,'not_connected');
 const adminPage=await page('/admin/wechat-mini',platform);await adminPage.getByTestId('wechat-notify-status').getByText(/微信通道未连接/).waitFor();assert.equal((await call('GET','/api/admin/wechat-notify/status','Bearer '+platform.token)).data.available,false);
 assert.deepEqual(errors,[]);console.log('PASS opt-out keeps summary access; actual external WeChat channel explicitly unavailable (3/3)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
