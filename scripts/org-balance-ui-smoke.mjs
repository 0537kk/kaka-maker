#!/usr/bin/env node
// Actual management browser with isolated accounting database.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-balance-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
let app,db,browser;
try{
 const {openDb,row,insertRow,addPoints,tx}=await import('../cloud-api/src/db.js'),{hashPassword,signToken}=await import('../cloud-api/src/auth.js'),{buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);const org=insertRow(db,'orgs',{name:'Synthetic balance school',code:'BAL-UI',balance_points:1000});
 const uid=insertRow(db,'users',{name:'Synthetic platform',phone:'13999840201',role:'platform_admin',status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))}),token=signToken(row(db,'SELECT * FROM users WHERE id=?',[uid]));
 app=await buildApp({db,cloudDir:path.join(dir,'cloud')});const base=await app.listen({port:0,host:'127.0.0.1'});
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const context=await browser.newContext({viewport:{width:1440,height:1000}});await context.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
 const p=await context.newPage();p.setDefaultTimeout(12000);await p.addInitScript(t=>localStorage.setItem('kaka_admin_token',t),token);
 await p.goto(base+'/admin/orgs');await p.getByRole('row').filter({hasText:'Synthetic balance school'}).getByRole('button',{name:'编辑'}).click();
 const edit=p.getByRole('dialog',{name:'编辑机构'});await edit.waitFor();assert.equal(await edit.getByText('初始积分余额',{exact:true}).count(),0);
 tx(db,()=>addPoints(db,org,{kind:'refund_hold',points:-600,refType:'refund',refId:1,note:'synthetic hold'}));
 await edit.getByPlaceholder('例如：咔咔创客演示机构').fill('Synthetic renamed school');
 const [saved]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/admin/orgs/'+org)&&r.request().method()==='PUT'),edit.getByRole('button',{name:'保存',exact:true}).click()]);
 assert.equal(saved.status(),200);assert.equal(Object.hasOwn(saved.request().postDataJSON(),'balance_points'),false);assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,400);
 await p.getByRole('button',{name:'新建机构',exact:true}).click();const form=p.getByRole('dialog',{name:'新建机构'});await form.getByPlaceholder('例如：咔咔创客演示机构').fill('Synthetic new opening');
 await form.getByPlaceholder('例如：KAKA-DEMO').fill('BAL-CREATE');await form.locator('.field').filter({hasText:'初始积分余额'}).locator('input').fill('123');
 const [created]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/admin/orgs')&&r.request().method()==='POST'),form.getByRole('button',{name:'创建',exact:true}).click()]);
 assert.equal(created.status(),201);const c=(await created.json()).data;assert.equal(c.balance_points,123);
 const ledger=row(db,"SELECT points,balance_after FROM point_ledger WHERE org_id=? AND kind='initial_grant'",[c.id]);assert.equal(ledger.points,123);assert.equal(ledger.balance_after,123);
 console.log('PASS institution profile cannot overwrite concurrent refund hold; initial grant separately posted to ledger (2/2)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
