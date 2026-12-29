#!/usr/bin/env node
// Actual compiled admin UI -> Fastify -> local mock provider -> independent ledger.
// No production DB, real credentials, generated media or external network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('../admin-web/node_modules/playwright-core');
const chrome=process.env.KAKA_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-code-ui-'));
process.env.NODE_ENV='test';
process.env.KAKA_DB=path.join(dir,'smoke.sqlite');
process.env.KAKA_DATA_DIR=dir;
process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');
process.env.KAKA_AI_ENC_KEY=crypto.randomBytes(32).toString('hex');
const key='synthetic-'+crypto.randomBytes(16).toString('hex');
const password=crypto.randomBytes(18).toString('base64url');
const id='deepseek-chat';
const requests=[];
let browser,app,db,upstream;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
 const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');
 const {buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'CODE SMOKE',code:'CODE-SMOKE',balance_points:1000});
 function addUser(role,phone,org_id){
  const uid=insertRow(db,'users',{name:'Synthetic '+role,phone,org_id,role,status:'active',password_hash:hashPassword(password)});
  return {phone,uid,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[uid]))};
 }
 const admin=addUser('platform_admin','13999994701',null),student=addUser('student','13999994702',org);
 insertRow(db,'ai_models',{name:'kaka-chat',provider:'deepseek',base_url:'https://api.deepseek.com',modality:'chat',input_price:1,output_price:2,enabled:1,is_default:1});
 upstream=http.createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
  requests.push({url:req.url,body,auth:req.headers.authorization===('Bearer '+key)});
  res.setHeader('content-type','application/json');
  if(req.headers.authorization!==('Bearer '+key)){res.statusCode=401;res.end(JSON.stringify({error:{message:'test invalid credential'}}));return;}
  if(req.url==='/models'){res.end(JSON.stringify({data:[{id,output_modalities:['text']},{id:'image-generator',output_modalities:['image']}]}));return;}
  if(req.url==='/chat/completions'&&body?.model===id){
   res.end(JSON.stringify({id:'synthetic-code',object:'chat.completion',model:id,choices:[{index:0,message:{role:'assistant',content:'synthetic code answer'},finish_reason:'stop'}],usage:{prompt_tokens:1000,completion_tokens:1000,total_tokens:2000}}));return;
  }
  res.statusCode=400;res.end(JSON.stringify({error:{message:'unexpected test route'}}));
 });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const upstreamBase='http://127.0.0.1:'+upstream.address().port;
 const {grantSyntheticStudentConsents}=await import('../cloud-api/test/support/student-consent-fixtures.js');
 grantSyntheticStudentConsents(db,null,['external_ai']);
 app=await buildApp({db,cloudDir:path.join(dir,'files')});
 const base=await app.listen({host:'127.0.0.1',port:0});
 const runtime=async()=>{const r=await app.inject({method:'GET',url:'/api/org/ai/runtime-config',headers:{authorization:'Bearer '+student.token}});assert.equal(r.statusCode,200);return r.json().data;};
 const original=await runtime();assert.equal(original.mode,'demo');assert.deepEqual(original.named_models,[]);
 browser=await chromium.launch({executablePath:chrome,headless:true,args:['--no-sandbox']});
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
 const page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/login');
 await page.locator('input[autocomplete="username"]').fill(admin.phone);
 await page.locator('input[autocomplete="current-password"]').fill(password);
 await page.locator('button[type="submit"]').click();
 await page.waitForURL(u=>!u.pathname.includes('login'));
 await page.goto(base+'/admin/billing');
 const panel=page.getByTestId('kaka-code-panel');
 await panel.getByText('未配置 · 已停用',{exact:true}).waitFor();
 await panel.getByRole('button',{name:'配置代码模型'}).click();
 const modal=page.getByTestId('kaka-code-settings');
 await modal.getByLabel('kaka-code Base URL').fill(upstreamBase);
 await modal.getByLabel('kaka-code API Key').fill(key);assert.equal(requests.length,0);
 await modal.getByRole('button',{name:'读取可选模型'}).click();
 await modal.getByLabel('kaka-code 模型映射').locator('option[value="'+id+'"]').waitFor({state:'attached'});
 assert.equal(await modal.getByLabel('kaka-code 模型映射').inputValue(),'');
 await modal.getByLabel('kaka-code 模型映射').selectOption(id);
 await modal.getByLabel('启用 kaka-code',{exact:true}).check();
 const share=modal.getByLabel('确认修改共用连接');if(await share.count())await share.check();
 await modal.getByRole('button',{name:'保存代码配置'}).click();
 await panel.getByText(/已启用 · (配置就绪|真实通道就绪)/).waitFor();
 assert.ok(!await page.getByText(key).count(),'cleartext key rendered');
 const configured=await runtime();assert.equal(configured.mode,'demo');assert.equal(configured.default_model,original.default_model);assert.deepEqual(configured.models,original.models);
 assert.equal(configured.named_models[0].id,'kaka-code');assert.equal(configured.named_models[0].upstream_model,id);
 assert.deepEqual(requests.map(x=>x.url),['/models']);assert.ok(requests[0].auth);
 console.log('PASS browser explicit discovery and binding; legacy demo remains');
 const chat=await app.inject({method:'POST',url:'/api/org/ai/hermes/models/kaka-code/v1/chat/completions',headers:{authorization:'Bearer '+student.token},payload:{model:'kaka-code',messages:[{role:'user',content:'Hello synthetic code'}]}});
 assert.equal(chat.statusCode,200,chat.body);assert.equal(chat.json().choices[0].message.content,'synthetic code answer');
 const usage=row(db,'SELECT * FROM usage_records WHERE org_id=? ORDER BY id DESC LIMIT 1',[org]);assert.equal(usage.model,'kaka-code');assert.equal(usage.modality,'code');assert.equal(usage.points,5);
 assert.equal(requests.at(-1).body.model,id);assert.ok(requests.at(-1).auth);
 console.log('PASS named gateway uses actual upstream ID and independent ledger');
 await panel.getByRole('button',{name:'停用代码模型'}).click();await panel.getByText('已绑定 · 已停用',{exact:true}).waitFor();
 assert.deepEqual((await runtime()).named_models,[]);
 const calls=requests.length;
 const rejected=await app.inject({method:'POST',url:'/api/org/ai/hermes/models/kaka-code/v1/chat/completions',headers:{authorization:'Bearer '+student.token},payload:{model:'kaka-code',messages:[{role:'user',content:'synthetic'}]}});
 assert.equal(rejected.statusCode,503);assert.equal(requests.length,calls);assert.deepEqual(errors,[]);
 console.log('PASS operator disable blocks further upstream requests (3/3)');
}finally{
 await browser?.close();await app?.close();db?.close();
 if(upstream)await new Promise(resolve=>upstream.close(resolve));
 fs.rmSync(dir,{recursive:true,force:true});
}
