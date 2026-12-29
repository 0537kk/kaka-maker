#!/usr/bin/env node
// Actual compiled platform/org managers + scoped MCP JSON-RPC. Synthetic data only.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-teaching-ui-')),password=crypto.randomBytes(18).toString('base64url');
process.env.NODE_ENV='test';process.env.KAKA_DATA_DIR=dir;process.env.KAKA_DB=path.join(dir,'test.sqlite');process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');
let db,app,browser;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
 const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');
 const {buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);
 const a=insertRow(db,'orgs',{name:'Teaching A',code:'TA'}),b=insertRow(db,'orgs',{name:'Teaching B',code:'TB'});
 let counter=0;
 const user=(role,org_id)=>{const phone='1399987'+String(++counter).padStart(4,'0'),id=insertRow(db,'users',{name:'Synthetic '+role,phone,org_id,role,status:'active',password_hash:hashPassword(password)});return {id,phone,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const platform=user('platform_admin',null),org=user('org_admin',a),student=user('student',a),foreign=user('student',b);
 const series=insertRow(db,'course_series',{org_id:a,source:'school',status:'published',title:'Synthetic course'});
 const lesson=insertRow(db,'lessons',{series_id:series,title:'Synthetic class lesson',summary:'Shapes only',minutes:40,status:'published'});
 insertRow(db,'lesson_assets',{lesson_id:lesson,title:'Synthetic material',kind:'ppt',url:'https://outside.invalid/private',file_path:'/private/secret',content:'TEST PRIVATE BODY'});
 insertRow(db,'mcp_connectors',{name:'Legacy untrusted registration',endpoint:'https://outside.invalid/secret?key=synthetic',transport:'http',enabled:1});
 app=await buildApp({db,cloudDir:path.join(dir,'files')});const base=await app.listen({port:0,host:'127.0.0.1'});
 const api=async(u,method,url,payload,expected=200,extra={})=>{const r=await app.inject({method,url,payload,headers:{authorization:'Bearer '+u.token,...extra}});assert.equal(r.statusCode,expected,r.body);return r.body?r.json():null;};
 const rpc=async(u,method,params={},expected=200)=>api(u,'POST','/api/org/mcp',{jsonrpc:'2.0',id:1,method,params},expected,{accept:'application/json, text/event-stream','mcp-protocol-version':'2025-06-18'});
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const errors=[];
 async function login(u,url){
  const ctx=await browser.newContext({viewport:{width:1440,height:900}});
  await ctx.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
  const page=await ctx.newPage();page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/login');await page.locator('input[autocomplete="username"]').fill(u.phone);await page.locator('input[autocomplete="current-password"]').fill(password);await page.locator('button[type="submit"]').click();await page.waitForURL(v=>!v.pathname.includes('login'));await page.goto(base+url);
  return page;
 }
 const p=await login(platform,'/admin/mcp-connectors'),pm=p.getByTestId('admin-teaching-features');
 const course='course_lesson_outline',feature=pm.getByTestId('teaching-feature-'+course);
 await feature.getByRole('button',{name:/开放/}).click();const confirm=p.getByTestId('teaching-platform-confirm');await confirm.getByRole('button',{name:'确认开放'}).click();
 await feature.getByRole('button',{name:/停用/}).waitFor();
 assert.equal((await api(student,'GET','/api/org/teaching-features/catalog')).data.tools.length,0);
 await pm.getByRole('button',{name:'历史连接登记'}).click();await pm.getByTestId('legacy-connectors').getByText('Legacy untrusted registration').waitFor();
 assert.equal(await pm.getByText(/outside.invalid\/secret/).count(),0);
 console.log('PASS platform requires explicit open; legacy external location not exposed');
 const o=await login(org,'/org/teaching-tools'),om=o.getByTestId('org-teaching-features'),of=om.getByTestId('teaching-feature-'+course);
 await of.getByRole('button',{name:/配置/}).click();const edit=o.getByTestId('teaching-org-settings');
 await edit.getByLabel('机构启用',{exact:true}).check();await edit.getByLabel('学生可使用',{exact:true}).check();await edit.getByLabel('确认允许学生使用',{exact:true}).check();await edit.getByRole('button',{name:'保存授权'}).click();await edit.waitFor({state:'detached'});
 assert.equal((await api(student,'GET','/api/org/teaching-features/catalog')).data.tools[0].key,course);
 assert.equal((await api(foreign,'GET','/api/org/teaching-features/catalog')).data.tools.length,0);
 const init=await rpc(student,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'Synthetic desktop',version:'1.0'}});
 assert.equal(init.result.protocolVersion,'2025-06-18');
 await api(student,'POST','/api/org/mcp',{jsonrpc:'2.0',method:'notifications/initialized'},202,{accept:'application/json, text/event-stream','mcp-protocol-version':'2025-06-18'});
 assert.deepEqual((await rpc(student,'tools/list',{})).result.tools.map(t=>t.name),[course]);
 const result=(await rpc(student,'tools/call',{name:course,arguments:{lesson_id:lesson}})).result.structuredContent;
 assert.equal(result.lesson_id,lesson);assert.equal(result.materials[0].title,'Synthetic material');assert.ok(!JSON.stringify(result).includes('PRIVATE BODY')&&!JSON.stringify(result).includes('outside.invalid'));
 console.log('PASS real institutional and student grant, protocol lists and calls safe scoped metadata');
 await pm.getByRole('button',{name:'内置教学工具'}).click();await feature.getByRole('button',{name:/停用/}).click();await confirm.getByRole('button',{name:'确认停用'}).click();await feature.getByRole('button',{name:/开放/}).waitFor();
 await rpc(student,'tools/call',{name:course,arguments:{lesson_id:lesson}},403);
 await feature.getByRole('button',{name:/开放/}).click();await confirm.getByRole('button',{name:'确认开放'}).click();await feature.getByRole('button',{name:/停用/}).waitFor();
 assert.equal((await api(student,'GET','/api/org/teaching-features/catalog')).data.tools.length,0);
 assert.deepEqual(errors,[]);console.log('PASS platform revoke immediately denies and reopening does not restore access (3/3)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
