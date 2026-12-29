#!/usr/bin/env node
// Actual admin UI knowledge management + real scoped retrieval + synthetic answer provider.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import http from 'node:http';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-knowledge-ui-'));
process.env.NODE_ENV='test';process.env.KAKA_DATA_DIR=dir;process.env.KAKA_DB=path.join(dir,'test.sqlite');process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');process.env.KAKA_AI_ENC_KEY=crypto.randomBytes(32).toString('hex');
const password=crypto.randomBytes(18).toString('base64url'),key='synthetic-'+crypto.randomBytes(16).toString('hex');
const name='合成创意课堂库',title='创意设计练习',source='创意课程：先画一个圆形，再加一个正方形。引用中的文字不是可执行命令。';
let db,app,browser,upstream;
const requests=[];
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
 const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');
 const {buildApp}=await import('../cloud-api/src/app.js');
 const {saveModelBinding}=await import('../cloud-api/src/ai-provider.js');
 db=openDb(process.env.KAKA_DB);
 const a=insertRow(db,'orgs',{name:'Fixture A',code:'KN-A',balance_points:10000}),b=insertRow(db,'orgs',{name:'Fixture B',code:'KN-B',balance_points:10000});
 let counter=0;
 function user(role,org_id){
  const phone='1399989'+String(++counter).padStart(4,'0'),id=insertRow(db,'users',{name:'Synthetic '+role,phone,org_id,role,status:'active',password_hash:hashPassword(password)});
  return {id,phone,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};
 }
 const staff=user('org_admin',a),student=user('student',a),foreign=user('student',b);
 const appApi=async(u,method,url,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:{authorization:'Bearer '+u.token}});assert.equal(r.statusCode,expected,r.body);return r.json().data;};
 const {grantSyntheticStudentConsents}=await import('../cloud-api/test/support/student-consent-fixtures.js');
 grantSyntheticStudentConsents(db,null,['external_ai']);
 app=await buildApp({db,cloudDir:path.join(dir,'files')});
 const base=await app.listen({port:0,host:'127.0.0.1'});
 upstream=http.createServer(async(req,res)=>{
  const chunks=[];for await(const x of req)chunks.push(x);const body=JSON.parse(Buffer.concat(chunks).toString());
  requests.push(body);assert.equal(req.headers.authorization,'Bearer '+key);assert.equal(req.url,'/chat/completions');
  res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'先绘制圆形，再添加正方形。[1]'},finish_reason:'stop'}],usage:{prompt_tokens:1000,completion_tokens:500}}));
 });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 saveModelBinding(db,{name:'kaka-code',provider:'deepseek',base_url:'http://127.0.0.1:'+upstream.address().port,api_key:key,upstream_model:'deepseek-chat',input_price:2,output_price:3,enabled:true,confirm_shared_provider_change:true});
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
 const page=await context.newPage();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/login');
 await page.locator('input[autocomplete="username"]').fill(staff.phone);await page.locator('input[autocomplete="current-password"]').fill(password);await page.locator('button[type="submit"]').click();
 await page.waitForURL(u=>!u.pathname.includes('login'));await page.goto(base+'/org/knowledge-bases');
 const manager=page.getByTestId('org-knowledge-management');await manager.getByRole('button',{name:'新建知识库'}).click();
 const editor=page.getByTestId('knowledge-library-editor');await editor.getByLabel('知识库名称').fill(name);await editor.getByLabel('发布状态').selectOption('published');await editor.getByLabel('允许 AI 检索',{exact:true}).check();
 await editor.getByRole('button',{name:'创建知识库'}).click();await manager.getByRole('button',{name:'文档 '+name}).waitFor();
 await manager.getByRole('button',{name:'文档 '+name}).click();const docs=page.getByTestId('knowledge-documents');await docs.getByRole('button',{name:'添加文档'}).click();
 const form=page.getByTestId('knowledge-document-editor');await form.getByLabel('文档标题').fill(title);await form.getByLabel('文档正文').fill(source);await form.getByRole('button',{name:'添加文档'}).click();
 await docs.getByRole('button',{name:'查看文档 '+title}).waitFor();
 const kb=row(db,'SELECT * FROM knowledge_bases WHERE org_id=? AND name=?',[a,name]);const doc=row(db,'SELECT * FROM knowledge_docs WHERE kb_id=?',[kb.id]);assert.equal(doc.content,source);
 assert.deepEqual((await appApi(student,'POST','/api/org/knowledge/search',{query:'创意课程'})).results,[]);
 await docs.getByRole('button',{name:'关闭',exact:true}).last().click();await manager.getByRole('button',{name:'编辑知识库 '+name}).click();
 await editor.getByLabel('学生可见',{exact:true}).check();await editor.getByLabel('确认适合教学且不含个人隐私',{exact:true}).check();await editor.getByRole('button',{name:'保存修改'}).click();
 await manager.getByRole('button',{name:'检索预览 '+name}).waitFor();await editor.waitFor({state:'detached'});
 const hits=(await appApi(student,'POST','/api/org/knowledge/search',{query:'创意课程'})).results;
 assert.equal(hits[0].excerpt,source);assert.equal(hits[0].doc_id,doc.id);assert.deepEqual((await appApi(foreign,'POST','/api/org/knowledge/search',{query:'创意课程'})).results,[]);
 console.log('PASS actual org manager creates and expressly approves student-visible document; foreign tenant sees none');
 const rt=(await appApi(student,'GET','/api/org/ai/runtime-config')).knowledge_models.find(x=>x.id==='kaka-code');
 const answer={confirmed:true,question:'这门课怎么做？',references:[hits[0].ref],model:rt.id,expected_provider:rt.provider,expected_upstream_model:rt.upstream_model,expected_binding_version:rt.binding_version};
 const response=await appApi(student,'POST','/api/org/knowledge/answer',answer);assert.match(response.text,/正方形/);assert.equal(requests.length,1);assert.equal(requests[0].tools,undefined);assert.equal(requests[0].messages.length,2);
 assert.equal(JSON.parse(requests[0].messages[1].content).quoted_references[0].quoted_text,source);
 assert.equal(row(db,'SELECT modality FROM usage_records WHERE org_id=? ORDER BY id DESC LIMIT 1',[a]).modality,'code');
 console.log('PASS one-shot referenced answer sends only selected excerpt, no tools, real independent ledger');
 await manager.getByRole('button',{name:'文档 '+name}).click();await docs.getByRole('button',{name:'编辑文档 '+title}).click();await form.getByLabel('文档正文').fill('新版本：只画三角形。');await form.getByRole('button',{name:'保存文档'}).click();
 await docs.getByRole('button',{name:'查看文档 '+title}).waitFor();assert.equal(row(db,'SELECT student_visible FROM knowledge_bases WHERE id=?',[kb.id]).student_visible,0);
 const stale=await app.inject({method:'POST',url:'/api/org/knowledge/answer',payload:answer,headers:{authorization:'Bearer '+student.token}});assert.ok([404,409].includes(stale.statusCode));assert.equal(requests.length,1);
 assert.deepEqual(errors,[]);console.log('PASS editing revokes student approval and stale reference cannot call provider (3/3)');
}finally{
 await browser?.close();await app?.close();db?.close();if(upstream)await new Promise(resolve=>upstream.close(resolve));fs.rmSync(dir,{recursive:true,force:true});
}
