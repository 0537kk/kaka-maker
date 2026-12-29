#!/usr/bin/env node
// Actual compiled platform monitor -> Fastify with isolated synthetic DB, no external calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-ops-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
let app,db,browser;
try{
 const {openDb,insertRow,row,CURRENT_SCHEMA_VERSION}=await import('../cloud-api/src/db.js'),{hashPassword,signToken}=await import('../cloud-api/src/auth.js'),{buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'Synthetic institution (not in monitoring)',code:'OPS-UI'});
 function account(phone,name,role,org_id){const id=insertRow(db,'users',{phone,name,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))});return {token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};}
 const platform=account('13999840721','Synthetic platform operator','platform_admin',null),manager=account('13999840722','Synthetic institution operator','org_admin',org);
 const cloudDir=path.join(dir,'cloud');
 app=await buildApp({db,cloudDir});const base=await app.listen({port:0,host:'127.0.0.1'});
 const ready=async expected=>{const r=await app.inject({method:'GET',url:'/api/ready'});assert.equal(r.statusCode,expected,r.body);assert.deepEqual(r.json(),{ok:expected===200,service:'kaka-cloud'});return r.json();};
 await ready(200);const forbidden=await app.inject({method:'GET',url:'/api/admin/operations/status',headers:{authorization:'Bearer '+manager.token}});assert.equal(forbidden.statusCode,403);
 const before=await app.inject({method:'GET',url:'/api/admin/operations/status',headers:{authorization:'Bearer '+platform.token}});assert.equal(before.statusCode,200,before.body);const data=before.json().data;
 assert.equal(data.ready,true);assert.equal(data.schema_version,CURRENT_SCHEMA_VERSION);assert.ok(data.requests.total>=1);
 const serialized=JSON.stringify(data);assert.ok(!serialized.includes(dir)&&!serialized.includes('Synthetic institution')&&!serialized.includes(platform.token));
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 await context.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
 const page=await context.newPage(),errors=[];page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(t=>localStorage.setItem('kaka_admin_token',t),platform.token);await page.goto(base+'/admin/operations');
 await page.getByTestId('operations-status').waitFor();await page.getByTestId('operations-ready').getByText(/就绪/).waitFor();
 console.log('PASS public readiness minimal; platform authenticated monitor, other roles denied; no private contents');
 // Simulate missing storage without deleting a byte. Source is an empty temporary fixture.
 fs.renameSync(cloudDir,cloudDir+'.held');await ready(503);
 await page.getByTestId('operations-refresh').click();await page.getByTestId('operations-ready').getByText(/未就绪/).waitFor();
 assert.equal(await page.getByText(dir).count(),0);
 fs.renameSync(cloudDir+'.held',cloudDir);await ready(200);
 await page.getByTestId('operations-refresh').click();await page.getByTestId('operations-ready').getByText(/已就绪/).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS unavailable storage yields 503 then recovers; actual browser refresh (2/2)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
