#!/usr/bin/env node
// Actual institution review -> owner explicit issue -> anonymous static card -> revoke.
// Synthetic fixtures only; does not publish real student work or upload to the internet.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-share-ui-')),password=crypto.randomBytes(18).toString('base64url');
process.env.NODE_ENV='test';process.env.KAKA_DB=path.join(dir,'test.sqlite');process.env.KAKA_DATA_DIR=dir;process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');
let browser,app,db;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
 const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');
 const {buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'PRIVATE ORG SYNTHETIC',code:'PS-A'}),other=insertRow(db,'orgs',{name:'OTHER TENANT',code:'PS-B'});
 let counter=0;
 function user(role,org_id,name){const phone='1399986'+String(++counter).padStart(4,'0'),id=insertRow(db,'users',{name,phone,org_id,role,status:'active',password_hash:hashPassword(password)});return {id,phone,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};}
 const owner=user('student',org,'PRIVATE OWNER SYNTHETIC'),reviewer=user('org_admin',org,'Synthetic reviewer'),foreign=user('org_admin',other,'Foreign');
 const {grantSyntheticStudentConsents}=await import('../cloud-api/test/support/student-consent-fixtures.js');
 grantSyntheticStudentConsents(db,null,['public_share']);
 app=await buildApp({db,cloudDir:path.join(dir,'files')});const base=await app.listen({port:0,host:'127.0.0.1'});
 async function call(u,method,url,payload,expected=200){const r=await app.inject({method,url,payload,headers:u?{authorization:'Bearer '+u.token}:{}});assert.equal(r.statusCode,expected,r.body);return r.body?r.json():null;}
 const work=(await call(owner,'POST','/api/org/cloud/works',{project_id:'p-share-demo',title:'PRIVATE ORIGINAL TITLE',description:'PRIVATE ORIGINAL DETAILS'},201)).data;
 const rev=(await call(owner,'POST','/api/org/cloud/works/'+work.id+'/revisions',{files:[{path:'index.html',content:'<script>window.PRIVATE_SOURCE_SCRIPT=1</script><p>Private project</p>'}]},201)).revision;
 await call(owner,'POST','/api/org/cloud/works/'+work.id+'/publish',{revision_id:rev.id});
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 async function context(){const ctx=await browser.newContext({viewport:{width:1440,height:900}});await ctx.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());return ctx;}
 const ctx=await context(),page=await ctx.newPage(),errors=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/login');
 const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=60;c.height=40;const x=c.getContext('2d');x.fillStyle='#baddfa';x.fillRect(0,0,60,40);return c.toDataURL('image/png');});
 const title='合成几何作品',desc='只公开这个静态几何图形。';
 const s=(await call(owner,'POST','/api/org/public-shares',{work_id:work.id,revision_id:rev.id,title,description:desc,image_data_uri:image,confirm_image_from_work:true,confirm_public_content:true,confirm_guardian_permission:true,confirm_image_rights:true,confirm_copyright:true},201)).data;
 assert.equal(s.status,'pending');assert.ok(!(await call(owner,'GET','/api/org/public-shares/'+s.id)).data.public_path);
 await call(foreign,'GET','/api/org/public-shares/'+s.id,undefined,404);
 await page.locator('input[autocomplete="username"]').fill(reviewer.phone);await page.locator('input[autocomplete="current-password"]').fill(password);await page.locator('button[type="submit"]').click();await page.waitForURL(u=>!u.pathname.includes('login'));await page.goto(base+'/org/public-shares');
 const manager=page.getByTestId('org-public-shares'),item=manager.getByTestId('public-share-'+s.id);
 await item.waitFor();await manager.getByRole('button',{name:'审核分享 '+title}).click();
 const panel=page.getByTestId('public-share-review');await panel.getByTestId('public-share-version').waitFor();await panel.getByTestId('public-share-png').waitFor();
 assert.ok((await panel.innerText()).includes(title));assert.ok(!(await panel.innerText()).includes('PRIVATE_SOURCE_SCRIPT'));
 const boxes=panel.locator('input[type="checkbox"]:visible');assert.ok(await boxes.count()>=3);
 for(const checkbox of await boxes.all())await checkbox.check();
 await panel.getByRole('button',{name:'批准公开分享',exact:true}).click();
 await panel.waitFor({state:'detached'});
 const approved=(await call(owner,'GET','/api/org/public-shares/'+s.id)).data;assert.equal(approved.status,'approved');assert.equal(approved.link_state,'not_issued');
 console.log('PASS actual institution reviews the exact approved static card, no anonymous link yet');
 const link=(await call(owner,'POST','/api/org/public-shares/'+s.id+'/issue',{revision:approved.revision,days:3,confirm_public_share:true})).data;
 assert.match(link.public_path,/^\/share\/[A-Za-z0-9_-]{43}$/);
 const visitor=await (await context()).newPage();visitor.on('pageerror',e=>errors.push(e.message));
 const answer=await visitor.goto(base+link.public_path);assert.equal(answer.status(),200);
 const body=await visitor.locator('body').innerText();assert.ok(body.includes(title)&&body.includes(desc));assert.ok(!body.includes('PRIVATE'));
 assert.equal(await visitor.locator('script').count(),0);assert.equal(await visitor.evaluate(()=>window.PRIVATE_SOURCE_SCRIPT),undefined);
 await visitor.locator('img').first().waitFor();assert.ok(await visitor.locator('img').first().evaluate(el=>el.complete&&el.naturalWidth>0));
 assert.match(answer.headers()['content-security-policy'],/script-src 'none'/);
 assert.match(answer.headers()['x-robots-tag'],/noindex/);assert.match(answer.headers()['cache-control'],/no-store/);
 assert.equal((await app.inject({method:'GET',url:link.public_path+'/index.html'})).statusCode,404);
 console.log('PASS anonymous browser shows only escaped static card and PNG, no original source or identity');
 await page.reload();await manager.getByRole('button',{name:'查看分享 '+title}).click();await panel.getByRole('button',{name:'撤销分享',exact:true}).click();
 await page.getByLabel('撤销理由').fill('Synthetic revocation test');await page.getByRole('button',{name:'确认撤销',exact:true}).click();
 await panel.waitFor({state:'detached'});
 const revoked=await visitor.reload();assert.equal(revoked.status(),410);assert.equal((await app.inject({method:'GET',url:link.public_path+'/preview.png'})).statusCode,410);
 assert.deepEqual(errors,[]);console.log('PASS operator revocation blocks both page and preview (3/3)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
