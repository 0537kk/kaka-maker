import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=require('playwright-core'));}catch{}
const model={id:5,name:'kaka-code',modality:'code',provider:'deepseek',base_url:'https://api.deepseek.com',upstream_model:null,enabled:0,input_price:2,output_price:3,currency:'CNY'};
const chat={id:1,name:'kaka-chat',modality:'chat',provider:'deepseek',upstream_model:'deepseek-chat',enabled:1};
const catalog=[{id:'deepseek-chat',capability:'chat'},{id:'test-code-endpoint',capability:'chat'},{id:'test-image-gen',capability:'image'},{id:'test-embedding',capability:'other'}];
const config={selected_provider:'deepseek',providers:[{provider:'deepseek',label:'DeepSeek',base_url:'https://api.deepseek.com',key_configured:true,key_hint:'••••1111',enabled:true,model_catalog:catalog}],independent_models:[{...model,enabled:false,ready:false,key_configured:true,provider_enabled:true}]};
test('real code admin DOM: async discovery is explicit, chat-only choice, shared confirmation, independent save and actual stop', {skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import CodeModelPanel from './src/pages/CodeModelPanel.jsx';
 function Fixture(){const [models,setModels]=useState(window.models),[config,setConfig]=useState(window.config);
 return React.createElement(CodeModelPanel,{models,config,onSaved:r=>{setModels(v=>v.map(m=>m.id===r.model.id?r.model:m));if(r.config)setConfig(r.config);},onReload:async()=>{},modelLoading:false,providerLoading:false});}
 createRoot(document.getElementById('root')).render(React.createElement(Fixture));`,sourcefile:'code-fixture.jsx',resolveDir:root,loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
   const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());await page.setContent('<div id="root"></div>');
   await page.evaluate(({models,config})=>{window.models=models;window.config=config;window.requests=[];window.fetch=(url,opts)=>new Promise(resolve=>window.requests.push({url,body:opts.body?JSON.parse(opts.body):null,method:opts.method,resolve}));},{models:[chat,model],config});
   await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
   const panel=page.getByTestId('kaka-code-panel');
   const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
   const pending=async path=>page.waitForFunction(p=>window.requests.some(x=>x.url===p),path);
   const respond=async(path,data,status=200)=>page.evaluate(({path,data,status})=>{const i=window.requests.findIndex(x=>x.url===path);window.requests.splice(i,1)[0].resolve(new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}}));},{path,data,status});
   const discover='/api/admin/ai-provider/discover',save='/api/admin/ai-models/5/integration';
   await panel.getByText('未配置 · 已停用',{exact:true}).waitFor();
   await button(panel,'配置代码模型').click();const modal=page.getByTestId('kaka-code-settings');
   await modal.waitFor();assert.equal(await modal.getByLabel('启用 kaka-code',{exact:true}).isChecked(),false);
   assert.equal(await modal.getByLabel('kaka-code 模型映射').inputValue(),'');
   await modal.getByLabel('kaka-code API Key').fill('synthetic-only-key');assert.equal(await page.evaluate(()=>window.requests.length),0);
   await button(modal,'读取可选模型').click();await pending(discover);assert.equal(await modal.getByLabel('kaka-code 模型映射').inputValue(),'');
   await respond(discover,{data:{ok:true,models:catalog.map(x=>x.id),model_catalog:catalog,model_mapping:{'kaka-chat':'deepseek-chat'}}});
   await modal.getByLabel('kaka-code 模型映射').locator('option[value="test-code-endpoint"]').waitFor({state:'attached'});
   assert.equal(await modal.getByLabel('kaka-code 模型映射').inputValue(),'');assert.equal(await modal.getByLabel('启用 kaka-code',{exact:true}).isChecked(),false);
   assert.equal(await modal.getByLabel('kaka-code 模型映射').locator('option[value="test-image-gen"]').count(),0);
   await modal.getByLabel('kaka-code 模型映射').selectOption('test-code-endpoint');await modal.getByLabel('启用 kaka-code',{exact:true}).check();
   await button(modal,'保存代码配置').click();assert.equal(await page.evaluate(()=>window.requests.some(x=>x.url.endsWith('/integration'))),false);
   await modal.getByLabel('确认修改共用连接').check();await button(modal,'保存代码配置').click();await pending(save);
   const saved=await page.evaluate(p=>window.requests.find(x=>x.url===p).body,save);
   assert.equal(saved.auto_fill,false);assert.equal(saved.enabled,true);assert.equal(saved.upstream_model,'test-code-endpoint');assert.equal(saved.confirm_shared_provider_change,true);assert.equal(saved.is_default,undefined);assert.equal(saved.clear_key,undefined);
   await respond(save,{error:{code:'shared_provider_change_requires_confirmation',message:'共用连接变化，请确认'}},409);
   await modal.getByText(/共用连接变化|重新确认/).first().waitFor();assert.equal(await modal.getByLabel('确认修改共用连接').isChecked(),false);assert.equal(await page.evaluate(()=>window.requests.length),0);
   await modal.getByLabel('确认修改共用连接').check();await button(modal,'保存代码配置').click();await pending(save);
   const bound={...model,enabled:true,upstream_model:'test-code-endpoint'};
   await respond(save,{data:{model:bound,auto_filled:[],config:{...config,independent_models:[{...bound,ready:true,key_configured:true,provider_enabled:true}]}}});
   await panel.getByText('已启用 · 配置就绪',{exact:true}).waitFor();
   await button(panel,'停用代码模型').click();await pending(save);const stop=await page.evaluate(p=>window.requests.find(x=>x.url===p).body,save);
   assert.deepEqual(stop,{enabled:false,auto_fill:false});
   const stopped={...bound,enabled:false};
   await respond(save,{data:{model:stopped,auto_filled:[],config:{...config,independent_models:[{...stopped,ready:false,key_configured:true,provider_enabled:true}]}}});
   await panel.getByText('已绑定 · 已停用',{exact:true}).waitFor();
   assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
