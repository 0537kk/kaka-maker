#!/usr/bin/env node
// Actual compiled admin configuration -> Fastify -> loopback ASR multipart mock.
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import http from 'node:http';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-asr-ui-')),key='synthetic-'+crypto.randomBytes(16).toString('hex'),password=crypto.randomBytes(18).toString('base64url');
process.env.NODE_ENV='test';process.env.KAKA_ASR_TEST_LOOPBACK='1';process.env.KAKA_DATA_DIR=dir;process.env.KAKA_DB=path.join(dir,'test.sqlite');process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');process.env.KAKA_AI_ENC_KEY=crypto.randomBytes(32).toString('hex');
const model='gpt-fixture-transcribe',label='Synthetic Speech Provider';
const samples=16000,wav=Buffer.alloc(44+samples*2);wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(samples*2,40);
for(let i=0;i<samples;i++)wav.writeInt16LE((i%128)-64,44+i*2);
let db,app,browser,server;const requests=[];
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
 const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');const {buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);const org=insertRow(db,'orgs',{name:'Synthetic ASR institution',code:'ASR-UI',balance_points:1000});
 function user(role,phone,org_id){const id=insertRow(db,'users',{name:'Fixture '+role,role,phone,org_id,status:'active',password_hash:hashPassword(password)});return {id,phone,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};}
 const admin=user('platform_admin','13999850001',null),teacher=user('teacher','13999850002',org);
 insertRow(db,'ai_models',{name:'kaka-chat',provider:'deepseek',base_url:'https://api.deepseek.com',modality:'chat',enabled:1,is_default:1});
 app=await buildApp({db,cloudDir:path.join(dir,'files')});const base=await app.listen({port:0,host:'127.0.0.1'});
 server=http.createServer(async(req,res)=>{const chunks=[];for await(const x of req)chunks.push(x);requests.push({url:req.url,auth:req.headers.authorization===('Bearer '+key),contentType:req.headers['content-type'],body:Buffer.concat(chunks)});res.setHeader('content-type','application/json');res.end(JSON.stringify({text:'合成转录测试结果'}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const upstream='http://127.0.0.1:'+server.address().port+'/v1';
 const runtime=async()=>{const r=await app.inject({method:'GET',url:'/api/org/ai/runtime-config',headers:{authorization:'Bearer '+teacher.token}});assert.equal(r.statusCode,200);return r.json().data;};
 const initial=await runtime();assert.equal(initial.asr_model,null);
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const ctx=await browser.newContext({viewport:{width:1440,height:900}});await ctx.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());const page=await ctx.newPage(),errors=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/login');await page.locator('input[autocomplete="username"]').fill(admin.phone);await page.locator('input[autocomplete="current-password"]').fill(password);await page.locator('button[type="submit"]').click();await page.waitForURL(u=>!u.pathname.includes('login'));await page.goto(base+'/admin/billing');
 await page.getByRole('button',{name:'积分计费',exact:true}).click();
 const priceRow=page.getByRole('row').filter({hasText:'kaka-asr'});
 await priceRow.getByRole('button',{name:'修改单价'}).click();
 await page.getByLabel('每分钟积分',{exact:true}).fill('120');
 await page.getByRole('button',{name:'保存单价'}).click();
 await priceRow.getByText('120',{exact:true}).waitFor();
 await page.getByRole('button',{name:'供应商管理',exact:true}).click();
 const panel=page.getByTestId('kaka-asr-panel');await panel.getByText('未配置 · 已停用',{exact:true}).waitFor();await panel.getByRole('button',{name:'配置语音转文字'}).click();
 const modal=page.getByTestId('kaka-asr-settings');
 await modal.getByLabel('ASR 供应商名称').fill(label);await modal.getByLabel('ASR Base URL').fill(upstream);await modal.getByLabel('ASR API Key').fill(key);
 await modal.getByLabel('ASR 实际转录模型').fill(model);assert.equal(await modal.getByLabel('ASR 每分钟积分').count(),0);await modal.getByLabel('确认 ASR 协议兼容',{exact:true}).check();await modal.getByLabel('启用 kaka-asr',{exact:true}).check();
 await modal.getByRole('button',{name:'保存语音转文字配置'}).click();await panel.getByText('已启用 · 配置就绪',{exact:true}).waitFor();
 assert.equal(requests.length,0);const active=await runtime();assert.equal(active.mode,initial.mode);assert.equal(active.asr_model.upstream_model,model);assert.deepEqual(active.models,initial.models);
 console.log('PASS explicit independent ASR setup with zero upstream detection, old models unchanged');
 const r=active.asr_model,request_id=crypto.randomUUID(),payload={confirmed:true,audio_data_uri:'data:audio/wav;base64,'+wav.toString('base64'),request_id,expected_provider:r.provider,expected_upstream_model:r.upstream_model,expected_binding_version:r.binding_version};
 const call=async(body,status)=>{const response=await app.inject({method:'POST',url:'/api/org/ai/asr-transcribe',headers:{authorization:'Bearer '+teacher.token},payload:body});assert.equal(response.statusCode,status,response.body);return response.json();};
 await call({...payload,confirmed:false},400);assert.equal(requests.length,0);
 const result=(await call(payload,200)).data;assert.equal(result.text,'合成转录测试结果');assert.equal(result.usage.points,2);assert.equal(result.usage.duration_ms,1000);
 assert.equal(requests.length,1);assert.equal(requests[0].url,'/v1/audio/transcriptions');assert.ok(requests[0].auth&&requests[0].body.includes(wav)&&requests[0].body.includes(Buffer.from(model)));assert.match(requests[0].contentType,/multipart\/form-data/);
 const ledger=row(db,'SELECT * FROM usage_records WHERE org_id=? ORDER BY id DESC LIMIT 1',[org]);assert.equal(ledger.modality,'asr');assert.equal(ledger.points,2);assert.ok(!JSON.stringify(ledger).includes(result.text));
 await call(payload,409);assert.equal(requests.length,1);
 console.log('PASS canonical WAV, explicit consent, multipart mock transcript, minute pricing and deduplication');
 await panel.getByRole('button',{name:'停用语音转文字'}).click();await panel.getByText('已绑定 · 已停用',{exact:true}).waitFor();
 assert.equal((await runtime()).asr_model,null);await call({...payload,request_id:crypto.randomUUID()},503);assert.equal(requests.length,1);assert.deepEqual(errors,[]);
 console.log('PASS disabled provider rejects additional audio (3/3)');
}finally{await browser?.close();await app?.close();db?.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}fs.rmSync(dir,{recursive:true,force:true});}
