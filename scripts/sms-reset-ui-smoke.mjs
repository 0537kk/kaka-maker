#!/usr/bin/env node
// Actual compiled Web password recovery -> temporary API and explicitly dev SMS.
// No real phone, SMS gateway, paid messages, or existing account.
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-sms-ui-'));
process.env.NODE_ENV='test';process.env.KAKA_SMS_MODE='dev';process.env.KAKA_SMS_OTP_SECRET=crypto.randomBytes(32).toString('hex');process.env.KAKA_DATA_DIR=dir;process.env.KAKA_DB=path.join(dir,'test.sqlite');process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');
const oldPassword='Old-'+crypto.randomBytes(12).toString('base64url'),newPassword='New-'+crypto.randomBytes(12).toString('base64url');
let browser,app,db;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
 const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');const {buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);const org=insertRow(db,'orgs',{name:'Synthetic recovery school',code:'SMS-UI'}),phone='13999840001';
 const id=insertRow(db,'users',{name:'Synthetic recovery account',phone,role:'org_admin',org_id:org,status:'active',password_hash:hashPassword(oldPassword)});
 const oldToken=signToken(row(db,'SELECT * FROM users WHERE id=?',[id]));
 app=await buildApp({db,cloudDir:path.join(dir,'files')});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,payload,expected=200,token)=>{const r=await app.inject({method,url,payload,headers:token?{authorization:'Bearer '+token}:{}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 async function page(){const c=await browser.newContext({viewport:{width:1440,height:900}});await c.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());const p=await c.newPage();p.setDefaultTimeout(10000);await p.goto(base+'/login');return p;}
 const p=await page(),errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.getByRole('button',{name:'忘记密码？',exact:true}).click();const form=p.getByTestId('password-reset-form');
 await form.getByLabel('手机号',{exact:true}).fill(phone);
 const [sent]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/auth/sms/send')),form.getByRole('button',{name:'发送验证码',exact:true}).click()]);
 const ticket=await sent.json();assert.equal(sent.status(),200);assert.equal(ticket.mode,'dev');assert.match(ticket.dev_code,/^\d{6}$/);assert.ok(ticket.challenge_id);
 await form.getByText(/仅本地开发演示验证码/).waitFor();await form.getByLabel('短信验证码').fill(ticket.dev_code);
 await form.getByLabel('新密码',{exact:true}).fill(newPassword);await form.getByLabel('再次输入新密码',{exact:true}).fill(newPassword);
 await form.getByRole('button',{name:'确认重置密码'}).click();await form.waitFor({state:'detached'});
 assert.ok(p.url().includes('/login'));assert.ok(await p.locator('input[autocomplete="current-password"]').isVisible());
 await call('GET','/api/auth/me',undefined,401,oldToken);
 await call('POST','/api/auth/login',{account:phone,password:oldPassword},401);
 await call('POST','/api/auth/login',{account:phone,password:newPassword});
 await call('POST','/api/auth/password/reset',{phone,code:ticket.dev_code,new_password:oldPassword,challenge_id:ticket.challenge_id},400);
 console.log('PASS genuine Web dev reset, previous session revoked, old code cannot repeat, no auto-login');
 process.env.NODE_ENV='production'; // contradictory dev setting must be disabled in production.
 const status=await call('GET','/api/auth/sms/status');assert.equal((status.data||status).reset_available,false);
 const again=await page();await again.getByRole('button',{name:'忘记密码？',exact:true}).click();
 const pf=again.getByTestId('password-reset-form');await pf.getByLabel('手机号',{exact:true}).fill(phone);
 assert.equal(await pf.getByRole('button',{name:'发送验证码',exact:true}).isEnabled(),false);
 const disabled=await call('POST','/api/auth/sms/send',{phone,purpose:'reset'},503);assert.equal(disabled.dev_code,undefined);
 assert.deepEqual(errors,[]);console.log('PASS production rejects dev mode and cannot expose a verification code (2/2)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
