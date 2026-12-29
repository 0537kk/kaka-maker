import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {openDb,insertRow,row} from '../../cloud-api/src/db.js';
import {buildApp} from '../../cloud-api/src/app.js';
import {signToken} from '../../cloud-api/src/auth.js';
import {runMaintenance} from '../../cloud-api/src/maintenance.js';
const req=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req('playwright-core'));}catch{}
test('actual Chrome + real loopback monitoring shows bounded durable maintenance results without mutation or sensitive details',{skip:!chromium||!fs.existsSync(chrome)},async t=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ops-maint-chrome-'))),cloud=path.join(dir,'cloud');fs.mkdirSync(cloud);
 const db=openDb(path.join(dir,'kaka.sqlite')),prev=process.env.KAKA_JWT_SECRET;process.env.KAKA_JWT_SECRET=crypto.randomBytes(48).toString('hex');
 const org=insertRow(db,'orgs',{name:'PRIVATE_FIXTURE_ORG',balance_points:1000}),platform=insertRow(db,'users',{name:'Synthetic Platform',phone:'13800000991',role:'platform_admin',status:'active',password_hash:'fixture'}),staff=insertRow(db,'users',{name:'Synthetic Staff',phone:'13800000992',role:'org_admin',org_id:org,status:'active',password_hash:'fixture'});
 const tkn=id=>signToken(row(db,'SELECT * FROM users WHERE id=?',[id]));const app=await buildApp({db,cloudDir:cloud});const base=await app.listen({host:'127.0.0.1',port:0});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 t.after(async()=>{await browser.close();await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});if(prev===undefined)delete process.env.KAKA_JWT_SECRET;else process.env.KAKA_JWT_SECRET=prev;});
 async function pageFor(user){const context=await browser.newContext(),page=await context.newPage(),remote=[],calls=[];page.setDefaultTimeout(15000);await context.addInitScript(token=>{if(location.origin!=='null')localStorage.setItem('kaka_admin_token',token);},tkn(user));await page.route('**/*',r=>{const url=new URL(r.request().url());if(url.origin!==base){remote.push(url.origin);return r.abort();}if(url.pathname.startsWith('/api/'))calls.push({path:url.pathname,method:r.request().method()});return r.continue();});await page.goto(base+'/admin/operations');return {context,page,remote,calls};}
 const p=await pageFor(platform),panel=p.page.getByTestId('operations-maintenance');await panel.getByText('尚未运行',{exact:true}).waitFor();assert.match(await panel.textContent(),/不能据此判断外部服务正常/);
 const old=new Date(Date.now()-86400000).toISOString();insertRow(db,'recharge_orders',{org_id:org,user_id:staff,amount:1,points:100,status:'pending',channel:'wechat',checkout_version:1,payment_state:'unknown',created_at:old,updated_at:old,out_trade_no:'PRIVATE_FIXTURE_ORDER'});
 assert.equal(runMaintenance(db).state,'succeeded');await panel.getByRole('button',{name:'刷新维护状态'}).click();await panel.getByText('最近维护成功',{exact:true}).waitFor();
 await panel.getByTestId('maintenance-abnormal-wechat_pending').getByText('1',{exact:true}).waitFor();assert.match(await panel.textContent(),/不会自动关闭、结算、退款/);assert.doesNotMatch(await panel.textContent(),/PRIVATE_FIXTURE/);assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,1000);assert.equal(row(db,'SELECT status FROM recharge_orders').status,'pending');
 assert.ok(p.calls.filter(x=>x.path==='/api/admin/operations/maintenance').length>=2);assert.ok(p.calls.filter(x=>x.path==='/api/admin/operations/maintenance').every(x=>x.method==='GET'));assert.deepEqual(p.remote,[]);
 const unauthorized=await pageFor(staff);await unauthorized.page.getByTestId('permission-denied').waitFor();assert.equal(await unauthorized.page.getByTestId('operations-maintenance').count(),0);assert.equal(unauthorized.calls.filter(x=>x.path==='/api/admin/operations/maintenance').length,0);assert.deepEqual(unauthorized.remote,[]);
});
