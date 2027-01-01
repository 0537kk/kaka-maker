import {syntheticSharedPackage} from './fixtures/package-entitlement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=req(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const local={id:'kaka-local',label:'kaka-local',provider:'local',demo:true};
const chat={id:'kaka-chat',label:'DeepSeek',provider:'deepseek',upstream_model:'deepseek-chat',demo:false};
const code={id:'kaka-code',label:'独立编程模型',provider:'doubao',upstream_model:'namespace/code-v2',demo:false,named:true,modality:'code'};
const base={packageEntitlement:syntheticSharedPackage(),state:'ready',ready:true,models:[local,chat,code],model:'kaka-local',mode:'hermes-local-demo',provider:'local',demo:true,modelUnavailable:false};
test('真实 Workspace DOM 隐藏旧编程入口，失效状态保留草稿并要求重选对话',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import Workspace from './src/pages/Workspace.jsx';
 function Fixture(){const [engine,setEngine]=useState(window.currentEngine);return React.createElement(Workspace,{user:{id:7,name:'测试'},session:{epoch:4,user:{id:7,org_id:9},org:{id:9}},access:{ai:true,workManage:true,workRead:true},notify:msg=>window.notices.push(msg),engine,onModelChange:setEngine});}
 createRoot(document.getElementById('root')).render(React.createElement(Fixture));`,sourcefile:'code-model-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
   const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());
   await page.setContent('<div id="root"></div>');
   await page.evaluate(initial=>{
     window.currentEngine=initial;window.notices=[];window.modelSelections=[];window.aiCalls=[];
     const meta={id:'p-fixture',title:'合成作品',cloudWorkId:null,cloudStatus:'local'};
     window.kaka={engine:{
       onEvent:()=>()=>{},status:async()=>window.currentEngine,refreshModels:async()=>({ok:true,status:window.currentEngine}),
       setModel:async({modelId})=>{
         window.modelSelections.push(modelId);
         const m=window.currentEngine.models.find(x=>x.id===modelId);
         if(!m)return {ok:false,error:'模型不可用'};
         window.currentEngine={...window.currentEngine,model:m.id,mode:m.demo?'hermes-local-demo':m.provider,provider:m.provider,demo:!!m.demo,upstreamModel:m.upstream_model||null,modelUnavailable:false,modelError:null,state:'ready',ready:true};
         return {ok:true,model:m.id,modelLabel:m.label};
       },
       start:async args=>{window.aiCalls.push({args,model:window.currentEngine.model});return {ok:false,error:'fixture 无外部请求'};},cancel:async()=>({ok:true})
     },projects:{onRunEvent:()=>()=>{},list:async()=>[meta],get:async()=>({meta,messages:[],files:[]}),saveMessages:async()=>({ok:true})}};
   },base);
   await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
   const model=page.getByRole('button',{name:'选择模型',exact:true}),draft=page.getByLabel('跟咔咔说说你想做什么'),send=page.getByRole('button',{name:'发送',exact:true});
   await draft.waitFor();assert.match(await model.innerText(),/kaka-local/);
   const shortcuts=page.locator('[aria-label="创作工具"] button');
   assert.deepEqual((await shortcuts.allTextContents()).map(s=>s.trim()),['生成图片','生成视频','生成播客','生成配音']);
   const talk=page.getByRole('button',{name:'语音对话',exact:true});
   assert.ok(await talk.isVisible());assert.ok(await talk.isDisabled());
   assert.ok(await page.getByRole('button',{name:'语音转文字',exact:true}).isVisible());
   assert.equal(await send.count(),0);
   await model.click();
   assert.ok(await page.getByText('DeepSeek',{exact:true}).isVisible());
   assert.equal(await page.getByRole('option',{name:/kaka-code|编程模型|namespace/}).count(),0);
   assert.equal(await page.evaluate(()=>window.aiCalls.length),0);
   await draft.fill('保留的草稿');
   assert.equal(await talk.count(),0);assert.ok(await send.isVisible());
   await page.evaluate(()=>{window.currentEngine={...window.currentEngine,model:'kaka-code',mode:'model-unavailable',modelUnavailable:true,modelError:'编程模型已停用，请主动重选。',state:'idle',ready:false,demo:false,models:window.currentEngine.models.filter(m=>m.id!=='kaka-code')};});
   await page.getByRole('button',{name:'刷新模型',exact:true}).click();
   await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]').textContent.includes('不可用'));
   assert.equal(await send.isDisabled(),true);assert.equal(await draft.inputValue(),'保留的草稿');
   assert.equal(await page.getByRole('option',{name:/kaka-code/}).count(),0);
   await draft.press('Enter');assert.equal(await page.evaluate(()=>window.aiCalls.length),0);
   await page.evaluate(c=>{window.currentEngine.models.push(c);window.currentEngine.modelError='编程模型已恢复，请主动重新选择。';},code);
   await page.getByRole('button',{name:'刷新模型',exact:true}).click();
   assert.equal(await page.getByRole('option',{name:/kaka-code|编程模型|namespace/}).count(),0);
   assert.equal(await send.isDisabled(),true);
   assert.deepEqual(await page.evaluate(()=>window.modelSelections),[]);
   await page.getByRole('option',{name:'deepseek-chat',exact:true}).click();
   await page.waitForFunction(()=>document.querySelector('[aria-label="选择模型"]').textContent.includes('deepseek-chat'));
   assert.equal(await draft.inputValue(),'保留的草稿');await send.click();
   await page.waitForFunction(()=>window.aiCalls.length===1);
   assert.equal(await page.evaluate(()=>window.aiCalls[0].model),'kaka-chat');
   assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
