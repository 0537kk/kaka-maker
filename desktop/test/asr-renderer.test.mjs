import {syntheticSharedPackage} from './fixtures/package-entitlement.mjs';
import {syntheticGrant} from './fixtures/student-grant.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const binding={id:'kaka-asr',modality:'asr',provider:'openai-compatible-asr',provider_label:'模拟语音服务',provider_host:'asr.fixture.invalid',upstream_model:'speech/model-v1',binding_version:'a'.repeat(64),price_per_minute:120,transcribe_path:'/api/org/ai/asr-transcribe',meeting_transcribe_path:'/api/org/ai/asr-transcribe/meetings/{meetingId}'};
const text='这是测试返回的纯文字 <img src=x onerror=window.executed=true>';
function sourceWav(){
 const fmt=Buffer.alloc(16);fmt.writeUInt16LE(1);fmt.writeUInt16LE(2,2);fmt.writeUInt32LE(48000,4);fmt.writeUInt32LE(192000,8);fmt.writeUInt16LE(4,12);fmt.writeUInt16LE(16,14);
 const audio=Buffer.alloc(60000*4);for(let i=0;i<60000;i++){const s=Math.round(Math.sin(i*0.03)*4000);audio.writeInt16LE(s,i*4);audio.writeInt16LE(s>>1,i*4+2);}
 const chunk=(name,data)=>{const b=Buffer.alloc(8);b.write(name);b.writeUInt32LE(data.length,4);return Buffer.concat([b,data,...(data.length%2?[Buffer.alloc(1)]:[])]);};
 const chunks=[chunk('fmt ',fmt),chunk('LIST',Buffer.from('INFORealName\u0000DO NOT UPLOAD metadata')),chunk('data',audio)],head=Buffer.alloc(12);head.write('RIFF');head.writeUInt32LE(4+chunks.reduce((n,c)=>n+c.length,0),4);head.write('WAVE',8);return Buffer.concat([head,...chunks]);
}
const result=(id,b=binding,points=3)=>({ok:true,data:{text,model:'kaka-asr',provider:b.provider,provider_label:b.provider_label,provider_host:b.provider_host,upstream_model:b.upstream_model,request_id:id,usage:{duration_ms:1250,points},balance_points:100,meeting:null}});
test('真实Workspace/Chromium：显式选本地PCM、可播放精确重编码语音与积分报价、发包明确同意/重新绑定、纯文字复制/追加草稿、切项目丢弃',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import Workspace from './src/pages/Workspace.jsx';
 function Fixture(){const [request,setRequest]=useState(null),[epoch,setEpoch]=useState(4),[ai,setAi]=useState(true);window.openFixtureProject=id=>setRequest({id,nonce:Date.now()});window.setEpoch=setEpoch;window.setAi=setAi;return React.createElement(Workspace,{key:epoch,user:{id:7,name:'测试'},session:{epoch,user:{id:7,org_id:9,role:'student',status:'active'},org:{id:9,status:'active'},studentProtection:${JSON.stringify(syntheticGrant())},capabilities:['work.read','work.manage','class.read',...(ai?['ai.use']:[])]},access:{ai,workManage:true,workRead:true},notify:msg=>window.notices.push(msg),engine:{packageEntitlement:${JSON.stringify(syntheticSharedPackage())},model:'kaka-local',state:'ready',ready:true,demo:true,asrModel:window.binding},openRequest:request});}
 createRoot(document.getElementById('root')).render(React.createElement(Fixture));`,sourcefile:'asr-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
   const page=await browser.newPage(),errors=[],remote=[];page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',r=>{if(r.request().url()==='https://asr.fixture.invalid/')return r.fulfill({contentType:'text/html',body:'<div id="root"></div>'});remote.push(r.request().url());return r.abort();});
   await page.goto('https://asr.fixture.invalid/');
   await page.evaluate(binding=>{
    window.binding=binding;window.pending=[];window.calls=[];window.hermes=[];window.writes=[];window.notices=[];window.clipboard='';window.mic=0;
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async x=>{window.clipboard=x;}}});
    Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>{window.mic++;throw Error('禁止麦克风');}}});
    window.confirm=()=>true;
    const items=[{id:'p-ours',title:'个人作品',cloudStatus:'local'},{id:'p-other',title:'另一作品',cloudStatus:'local'}];
    window.kaka={mediaReview:{request:async args=>{window.lastReviewArgs=args;const id=window.reviewId||31;window.reviewId=id;const record={id,operation:'asr_input',status:args.action==='create'?'pending':'approved',revision:args.action==='create'?1:2,expires_at:'2099-01-01T00:00:00.000Z'};return {ok:true,data:record};}},asr:{config:args=>{window.calls.push({kind:'config',args});return new Promise(resolve=>window.pending.push({kind:'config',args,resolve}));},transcribe:args=>{window.calls.push({kind:'transcribe',args});return new Promise(resolve=>window.pending.push({kind:'transcribe',args,resolve}));}},
     cloud:{request:async args=>{window.calls.push({kind:'cloud',args});return {ok:false,error:{message:'fixture不访问外部服务'}};}},
     engine:{onEvent:()=>()=>{},start:async args=>{window.hermes.push(args);return {ok:false,error:'fixture'};},cancel:async()=>({ok:true})},
     projects:{onRunEvent:()=>()=>{},list:async()=>items,get:async({id})=>({meta:items.find(m=>m.id===id),messages:[],files:[],fileGeneration:id==='p-ours'?2:1}),activate:async args=>({ok:true,projectId:args.id,generation:args.expectedGeneration}),saveMessages:async args=>{window.writes.push(args);return {ok:true};},write:async args=>{window.writes.push(args);return {ok:true};}}};
   },binding);
   await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
   const drawer=page.getByTestId('asr-tool'),open=page.getByRole('button',{name:'语音转文字',exact:true}),draft=page.getByLabel('跟咔咔说说你想做什么');
   const wait=kind=>page.waitForFunction(kind=>window.pending.some(x=>x.kind===kind),kind);
   const resolve=async(kind,data)=>{await wait(kind);return page.evaluate(({kind,data})=>{const i=window.pending.findIndex(x=>x.kind===kind),r=window.pending.splice(i,1)[0];r.resolve(data);return r.args;},{kind,data});};
   const num=()=>page.evaluate(()=>window.calls.filter(x=>x.kind==='transcribe').length);
   await draft.waitFor();await draft.fill('原有草稿');await open.click();await drawer.waitFor();
   const cfg=await resolve('config',{ok:true,data:{asr_model:binding}});assert.deepEqual(cfg,{projectId:'p-ours',expectedEpoch:4,expectedGeneration:2});
   await drawer.getByText(binding.provider_host,{exact:true}).waitFor();assert.ok(await drawer.getByText(binding.upstream_model,{exact:false}).isVisible());
   const file=drawer.getByLabel('选择本地 WAV 语音'),send=drawer.getByRole('button',{name:'确认转写',exact:true});
   assert.equal(await send.isDisabled(),true);
   await file.setInputFiles({name:'fake.mp3',mimeType:'audio/mpeg',buffer:Buffer.from('ID3 invalid audio')});await drawer.getByRole('alert').waitFor();assert.equal(await num(),0);
   await file.setInputFiles({name:'private-real-name.wav',mimeType:'audio/wav',buffer:sourceWav()});const preview=drawer.getByTestId('asr-local-preview');await preview.waitFor();
   const audio=preview.locator('audio');assert.equal(await audio.getAttribute('autoplay'),null);
   await page.waitForFunction(()=>Math.abs(document.querySelector('[data-testid="asr-local-preview"] audio')?.duration-1.25)<0.02);
   const src=await audio.getAttribute('src');assert.ok(src.startsWith('data:audio/wav;base64,'));const actual=Buffer.from(src.split(',')[1],'base64');assert.equal(actual.length,40044);assert.equal(actual.includes(Buffer.from('RealName')),false);assert.equal(actual.includes(Buffer.from('DO NOT UPLOAD')),false);
   assert.ok(await drawer.getByText(/预计 3 积分/).isVisible());assert.equal(await send.isDisabled(),true);
   const confirm=drawer.getByLabel('确认仅共享选中的语音');
   async function approveReview(){assert.equal(await send.isDisabled(),true);await drawer.getByLabel('确认提交本机构人工媒体审核').check();await drawer.getByRole('button',{name:'提交本机构人工审核'}).click();await drawer.getByTestId('student-media-input-status').getByText('待机构人工审核').waitFor();assert.equal(await send.isDisabled(),true);await drawer.getByRole('button',{name:'刷新审核状态'}).click();await drawer.getByTestId('student-media-input-status').getByText('已审核通过').waitFor();}
   await approveReview();

   await confirm.check();assert.equal(await num(),0);await send.click();
   const first=await resolve('transcribe',{ok:false,status:409,error:{code:'asr_model_changed',message:'绑定已改变，需重新确认'}});assert.equal(first.input.audio_data_uri,src);assert.equal(first.input.review_id,31);assert.equal(first.expectedAudioHash,createHash('sha256').update(actual).digest('hex'));assert.equal(first.expectedQuote.estimated_points,3);assert.equal(first.projectId,'p-ours');assert.equal(first.expectedEpoch,4);assert.equal(first.expectedGeneration,2);assert.equal(Object.hasOwn(first.input,'path'),false);assert.equal(Object.hasOwn(first.input,'meeting_id'),false);assert.equal(Object.hasOwn(first.input,'file_name'),false);
   const changed={...binding,price_per_minute:60,binding_version:'b'.repeat(64),provider_label:'已变化服务'};
   await resolve('config',{ok:true,data:{asr_model:changed}});await drawer.getByText(/预计 2 积分/).waitFor();assert.equal(await num(),1);assert.equal(await send.isDisabled(),true);assert.equal(await confirm.isChecked(),false);
   await confirm.check();await send.click();await wait('transcribe');const second=await page.evaluate(()=>window.pending.find(x=>x.kind==='transcribe').args);assert.notEqual(second.input.request_id,first.input.request_id);assert.equal(second.input.expected_binding_version,changed.binding_version);assert.equal(second.expectedQuote.price_per_minute,60);
   await resolve('transcribe',result(second.input.request_id,changed,2));const transcript=drawer.getByTestId('asr-transcript');await transcript.getByText(text,{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.executed),undefined);assert.equal(await page.evaluate(()=>window.clipboard),'');assert.equal(await draft.inputValue(),'原有草稿');
   await transcript.getByRole('button',{name:'复制转写文字'}).click();await page.waitForFunction(text=>window.clipboard===text,text);
   assert.equal(await page.evaluate(()=>window.hermes.length),0);await transcript.getByRole('button',{name:'追加到草稿（不发送）'}).click();await drawer.waitFor({state:'detached'});assert.equal(await draft.inputValue(),'原有草稿\n\n'+text);assert.equal(await page.evaluate(()=>window.writes.length),0);
   // Switching project drops a pending request and the exact local preview.
   await open.click();await resolve('config',{ok:true,data:{asr_model:binding}});await file.setInputFiles({name:'fixture.wav',mimeType:'audio/wav',buffer:sourceWav()});await preview.waitFor();await approveReview();await confirm.check();await send.click();await wait('transcribe');
   await page.evaluate(()=>window.openFixtureProject('p-other'));await drawer.waitFor({state:'detached'});const old=await page.evaluate(()=>window.pending.find(x=>x.kind==='transcribe').args);
   await resolve('transcribe',result(old.input.request_id));await page.waitForFunction(()=>document.querySelector('.km-doc-name')?.textContent==='另一作品');assert.equal(await transcript.count(),0);assert.equal(await draft.inputValue(),'');
   await open.click();const cfg2=await resolve('config',{ok:true,data:{asr_model:binding}});assert.equal(cfg2.expectedGeneration,1);await page.evaluate(()=>window.setAi(false));await drawer.waitFor({state:'detached'});assert.equal(await open.count(),0);
   assert.equal(await page.evaluate(()=>window.mic),0);assert.equal(await page.evaluate(()=>window.hermes.length),0);assert.equal(await page.evaluate(()=>window.writes.length),0);assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.kind==='cloud').length),0);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
