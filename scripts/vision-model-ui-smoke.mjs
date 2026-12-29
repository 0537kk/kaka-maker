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
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-vision-ui-'));
process.env.NODE_ENV='test';
process.env.KAKA_DB=path.join(dir,'smoke.sqlite');
process.env.KAKA_DATA_DIR=dir;
process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');
process.env.KAKA_AI_ENC_KEY=crypto.randomBytes(32).toString('hex');
const key='synthetic-'+crypto.randomBytes(16).toString('hex');
const password=crypto.randomBytes(18).toString('base64url');
const id='actual-image-text-endpoint';
const requests=[];
let browser,app,db,upstream;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
 const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');
 const {buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'VISION SMOKE',code:'VISION-SMOKE',balance_points:1000});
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
  if(req.url==='/models'){res.end(JSON.stringify({data:[{id,input_modalities:['text','image'],output_modalities:['text']},{id:'image-generator',output_modalities:['image']}]}));return;}
  if(req.url==='/chat/completions'&&body?.model===id){
   res.end(JSON.stringify({id:'synthetic-vision',object:'chat.completion',model:id,choices:[{index:0,message:{role:'assistant',content:'synthetic visual answer'},finish_reason:'stop'}],usage:{prompt_tokens:1000,completion_tokens:1000,total_tokens:2000}}));return;
  }
  res.statusCode=400;res.end(JSON.stringify({error:{message:'unexpected test route'}}));
 });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const upstreamBase='http://127.0.0.1:'+upstream.address().port;
 const {grantSyntheticStudentConsents}=await import('../cloud-api/test/support/student-consent-fixtures.js');
 grantSyntheticStudentConsents(db,null,['external_ai','media_upload']);
 app=await buildApp({db,cloudDir:path.join(dir,'files')});
 const base=await app.listen({host:'127.0.0.1',port:0});
 const runtime=async()=>{const r=await app.inject({method:'GET',url:'/api/org/ai/runtime-config',headers:{authorization:'Bearer '+student.token}});assert.equal(r.statusCode,200);return r.json().data;};
 const original=await runtime();assert.equal(original.mode,'demo');assert.equal(original.vision_model,null);
 browser=await chromium.launch({executablePath:chrome,headless:true,args:['--no-sandbox']});
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
 const page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(8000);
 await page.goto(base+'/login');
 await page.locator('input[autocomplete="username"]').fill(admin.phone);
 await page.locator('input[autocomplete="current-password"]').fill(password);
 await page.locator('button[type="submit"]').click();
 await page.waitForURL(u=>!u.pathname.includes('login'));
 await page.goto(base+'/admin/billing');
 const panel=page.getByTestId('kaka-vision-panel');
 await panel.getByText('未配置 · 已停用',{exact:true}).waitFor();
 await panel.getByRole('button',{name:'配置视觉模型'}).click();
 const modal=page.getByTestId('kaka-vision-settings');
 await modal.getByLabel('kaka-vision 供应商').selectOption('doubao');
 await modal.getByLabel('kaka-vision Base URL').fill(upstreamBase);
 await modal.getByLabel('kaka-vision API Key').fill(key);assert.equal(requests.length,0);
 const [discovery]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/admin/ai-provider/discover')),modal.getByRole('button',{name:'读取可选模型'}).click()]);
 const result=await discovery.json();assert.equal(result.data?.ok,true,JSON.stringify(result).replaceAll(key,'[redacted]'));assert.ok(result.data.model_catalog.some(x=>x.id===id&&x.vision_compatibility==='compatible'),JSON.stringify(result.data.model_catalog));
 await modal.getByLabel('kaka-vision 模型映射').locator('option[value="'+id+'"]').waitFor({state:'attached'});
 assert.equal(await modal.getByLabel('kaka-vision 模型映射').inputValue(),'');
 await modal.getByLabel('kaka-vision 模型映射').selectOption(id);
 await modal.getByLabel('启用 kaka-vision',{exact:true}).check();
 const share=modal.getByLabel('确认修改共用连接');if(await share.count())await share.check();
 await modal.getByRole('button',{name:'保存视觉配置'}).click();
 await panel.getByText(/已启用 · (配置就绪|真实通道就绪)/).waitFor();
 assert.ok(!await page.getByText(key).count(),'cleartext key rendered');
 const configured=await runtime();assert.equal(configured.mode,'demo');assert.equal(configured.default_model,original.default_model);assert.deepEqual(configured.models,original.models);
 assert.equal(configured.vision_model.id,'kaka-vision');assert.equal(configured.vision_model.upstream_model,id);assert.deepEqual(configured.named_models,original.named_models);
 assert.deepEqual(requests.map(x=>x.url),['/models']);assert.ok(requests[0].auth);
 console.log('PASS browser explicit discovery and binding; legacy demo remains');
 // Make a real browser canvas PNG (no actual external image or student data).
 const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=48;c.height=32;const x=c.getContext('2d');x.fillStyle='#1594dc';x.fillRect(0,0,48,32);x.fillStyle='#f0d040';x.fillRect(9,9,12,12);return c.toDataURL('image/png');});
 const payload={confirmed:true,question:'Describe the synthetic shapes',image_data_uri:image,expected_provider:configured.vision_model.provider,expected_upstream_model:configured.vision_model.upstream_model,expected_binding_version:configured.vision_model.binding_version};
 const headers={authorization:'Bearer '+student.token};
 const endpoint='/api/org/ai/vision-analyze';
 const rejectedConsent=await app.inject({method:'POST',url:endpoint,headers,payload:{...payload,confirmed:false}});
 assert.equal(rejectedConsent.statusCode,400);assert.equal(requests.length,1);
 const chat=await app.inject({method:'POST',url:endpoint,headers,payload});
 assert.equal(chat.statusCode,200,chat.body);assert.equal(chat.json().data.text,'synthetic visual answer');
 const usage=row(db,'SELECT * FROM usage_records WHERE org_id=? ORDER BY id DESC LIMIT 1',[org]);assert.equal(usage.model,'kaka-vision');assert.equal(usage.modality,'vision');
 assert.equal(requests.at(-1).body.model,id);assert.ok(requests.at(-1).auth);assert.equal(requests.at(-1).body.messages[0].content[1].image_url.url,image);
 assert.ok(!JSON.stringify(usage).includes(image));
 console.log('PASS consent + genuine canvas PNG routes to independent vision and ledger');
 await panel.getByRole('button',{name:'停用视觉模型'}).click();await panel.getByText('已绑定 · 已停用',{exact:true}).waitFor();
 assert.equal((await runtime()).vision_model,null);
 const calls=requests.length;
 const rejected=await app.inject({method:'POST',url:endpoint,headers,payload});
 assert.equal(rejected.statusCode,503);assert.equal(requests.length,calls);assert.deepEqual(errors,[]);
 console.log('PASS operator disable blocks further upstream requests (3/3)');
}finally{
 await browser?.close();await app?.close();db?.close();
 if(upstream)await new Promise(resolve=>upstream.close(resolve));
 fs.rmSync(dir,{recursive:true,force:true});
}
