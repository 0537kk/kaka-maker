#!/usr/bin/env node
// Actual compiled admin UI -> Fastify -> local mock provider -> shared chat ledger.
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
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-billing-ui-'));
process.env.NODE_ENV='test';
process.env.KAKA_DB=path.join(dir,'smoke.sqlite');
process.env.KAKA_DATA_DIR=dir;
process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');
process.env.KAKA_AI_ENC_KEY=crypto.randomBytes(32).toString('hex');
const key='synthetic-'+crypto.randomBytes(16).toString('hex');
const password=crypto.randomBytes(18).toString('base64url');
const id='actual-image-text-endpoint';
const requests=[],originalFetch=globalThis.fetch;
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
 const admin=addUser('platform_admin','13999994701',null),teacher=addUser('teacher','13999994702',org);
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
 // Map only the synthetic HTTPS origin to the loopback fixture. Block other network access.
 process.env.KAKA_AI_ALLOWED_HOSTS='fixture.invalid';
 globalThis.fetch=(url,opts)=>{
   const target=new URL(url);
   assert.equal(target.origin,'https://fixture.invalid');
   return originalFetch(upstreamBase+target.pathname,opts);
 };
 app=await buildApp({db,cloudDir:path.join(dir,'files')});
 const base=await app.listen({host:'127.0.0.1',port:0});
 const runtime=async()=>{const r=await app.inject({method:'GET',url:'/api/org/ai/runtime-config',headers:{authorization:'Bearer '+teacher.token}});assert.equal(r.statusCode,200);return r.json().data;};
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
 const button=(name,root=page)=>root.getByRole('button',{name,exact:true});
 const rows=page.getByRole('row'),dialog=page.getByRole('dialog');
 const chatRow=rows.filter({hasText:'kaka-chat'});
 await chatRow.waitFor();
 assert.deepEqual(await page.getByRole('switch').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label'))),
   ['对话','生成图片','生成视频','生成播客','生成配音','语音听写','语音对话'].map(name=>name+'启用状态'));
 assert.equal(await rows.filter({hasText:/kaka-code|kaka-vision/}).count(),0);
 await button('供应商管理').click();
 await button('添加供应商').click();
 await dialog.getByLabel('供应商名称').fill('Fixture');
 await dialog.getByLabel('连接标识').fill('custom-fixture');
 await dialog.getByLabel('Base URL').fill('https://fixture.invalid');
 await dialog.getByLabel('API Key').fill(key);
 await dialog.getByLabel('启用连接').check();
 await button('保存连接',dialog).click();
 const providerRow=rows.filter({hasText:'Fixture'});
 await providerRow.waitFor();
 assert.equal(requests.length,0);
 await button('读取目录',providerRow).click();
 await dialog.getByText(id,{exact:true}).waitFor();
 await button('关闭',dialog).click();
 await button('模型管理').click();
 await button('配置',chatRow).click();
 await dialog.getByLabel('供应商',{exact:true}).selectOption('custom-fixture');
 const input=dialog.getByLabel('真实模型 ID',{exact:true});
 assert.equal(await input.inputValue(),'');
 await input.fill(id);
 await dialog.getByLabel(/允许对话接收图片输入/).check();
 await dialog.getByLabel('启用对话',{exact:true}).check();
 const [saved]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/admin/ai-capabilities/kaka-chat')),button('保存配置',dialog).click()]);
 assert.equal(saved.status(),200,(await saved.text()).replaceAll(key,'[redacted]'));
 assert.equal((await saved.json()).data.enabled,1);
 await chatRow.getByText('已启用',{exact:true}).waitFor();
 assert.ok(!await page.getByText(key).count(),'cleartext key rendered');
 const configured=await runtime();
 assert.equal(configured.default_model,'kaka-chat');assert.equal(configured.mode,'custom-fixture');
 assert.equal(configured.vision_model.id,'kaka-chat');assert.equal(configured.vision_model.upstream_model,id);
 assert.deepEqual(configured.named_models,original.named_models);
 assert.deepEqual(requests.map(x=>x.url),['/models']);assert.ok(requests[0].auth);
 console.log('PASS seven fixed slots, explicit directory lookup and chat binding');
 // Make a real browser canvas PNG (no actual external image or student data).
 const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=48;c.height=32;const x=c.getContext('2d');x.fillStyle='#1594dc';x.fillRect(0,0,48,32);x.fillStyle='#f0d040';x.fillRect(9,9,12,12);return c.toDataURL('image/png');});
 const payload={confirmed:true,question:'Describe the synthetic shapes',image_data_uri:image,expected_provider:configured.vision_model.provider,expected_upstream_model:configured.vision_model.upstream_model,expected_binding_version:configured.vision_model.binding_version};
 const headers={authorization:'Bearer '+teacher.token};
 const endpoint='/api/org/ai/vision-analyze';
 const rejectedConsent=await app.inject({method:'POST',url:endpoint,headers,payload:{...payload,confirmed:false}});
 assert.equal(rejectedConsent.statusCode,400);assert.equal(requests.length,1);
 const chat=await app.inject({method:'POST',url:endpoint,headers,payload});
 assert.equal(chat.statusCode,200,chat.body);assert.equal(chat.json().data.text,'synthetic visual answer');
 const usage=row(db,'SELECT * FROM usage_records WHERE org_id=? ORDER BY id DESC LIMIT 1',[org]);assert.equal(usage.model,'kaka-chat');assert.equal(usage.modality,'chat');assert.equal(usage.points,3);
 assert.equal(requests.at(-1).body.model,id);assert.ok(requests.at(-1).auth);assert.equal(requests.at(-1).body.messages[0].content[1].image_url.url,image);
 assert.ok(!JSON.stringify(usage).includes(image));
 const completion=await app.inject({method:'POST',url:'/api/org/ai/hermes/v1/chat/completions',headers,
   payload:{model:'kaka-chat',messages:[{role:'user',content:'Hello synthetic code'}]}});
 assert.equal(completion.statusCode,200,completion.body);assert.equal(completion.json().choices[0].message.content,'synthetic visual answer');
 assert.equal(requests.at(-1).body.model,id);assert.ok(requests.at(-1).auth);
 assert.equal(row(db,"SELECT COUNT(*) n FROM usage_records WHERE model='kaka-chat' AND points=3").n,2);
 console.log('PASS image consent and Hermes conversation use the same chat binding and price');
 await chatRow.getByRole('switch').click();
 await chatRow.getByText('已停用',{exact:true}).waitFor();
 assert.equal((await runtime()).vision_model,null);
 const calls=requests.length;
 const rejected=await app.inject({method:'POST',url:endpoint,headers,payload});
 assert.equal(rejected.statusCode,503);assert.equal(requests.length,calls);assert.deepEqual(errors,[]);
 console.log('PASS operator disable blocks further upstream requests (3/3)');
}finally{
 globalThis.fetch=originalFetch;
 await browser?.close();await app?.close();db?.close();
 if(upstream)await new Promise(resolve=>upstream.close(resolve));
 fs.rmSync(dir,{recursive:true,force:true});
}
