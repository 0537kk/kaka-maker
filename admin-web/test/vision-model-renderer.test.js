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
const vision={id:6,name:'kaka-vision',modality:'vision',provider:'doubao',upstream_model:null,enabled:0,input_price:2,output_price:3};
const code={id:5,name:'kaka-code',modality:'code',provider:'doubao',upstream_model:'bound-code',enabled:1,input_price:2,output_price:3};
const catalog=[{id:'actually-compatible',capability:'chat',input_modalities:['image','text'],output_modalities:['text'],vision_compatibility:'compatible'},
 {id:'vision-looking-name',capability:'chat',vision_compatibility:'unknown'},{id:'explicit-text-only',capability:'chat',input_modalities:['text'],output_modalities:['text'],vision_compatibility:'incompatible'},
 {id:'image-generation',capability:'image',input_modalities:['text'],output_modalities:['image'],vision_compatibility:'incompatible'}];
const config={providers:[{provider:'doubao',label:'豆包',base_url:'https://ark.cn-beijing.volces.com/api/v3',key_configured:true,key_hint:'••••2222',enabled:false,model_catalog:catalog}],independent_models:[{...code,enabled:true,ready:true,key_configured:true,provider_enabled:false},{...vision,enabled:false,ready:false,key_configured:true,provider_enabled:false}]};
test('real vision UI uses explicit metadata, confirms unknown and shared connection, preserves code and stops only vision',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import ModelPanel from './src/pages/CodeModelPanel.jsx';
 function Fixture(){const [models,setModels]=useState(window.models),[config,setConfig]=useState(window.config);const onSaved=r=>{setModels(v=>v.map(m=>m.id===r.model.id?r.model:m));setConfig(r.config);};
 return React.createElement(React.Fragment,{},...['code','vision'].map(slot=>React.createElement(ModelPanel,{slot,key:slot,models,config,onSaved,onReload:async()=>{}})));}createRoot(document.getElementById('root')).render(React.createElement(Fixture));`,sourcefile:'vision-fixture.jsx',resolveDir:root,loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());await page.setContent('<div id="root"></div>');
  await page.evaluate(({models,config})=>{window.models=models;window.config=config;window.requests=[];window.fetch=(url,opts)=>new Promise(resolve=>window.requests.push({url,body:opts.body?JSON.parse(opts.body):null,method:opts.method,resolve}));},{models:[code,vision],config});
  await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
  const panel=page.getByTestId('kaka-vision-panel'),codePanel=page.getByTestId('kaka-code-panel');
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  const pending=async path=>page.waitForFunction(p=>window.requests.some(x=>x.url===p),path);
  const respond=async(path,data,status=200)=>page.evaluate(({path,data,status})=>{const i=window.requests.findIndex(x=>x.url===path);window.requests.splice(i,1)[0].resolve(new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}}));},{path,data,status});
  const discover='/api/admin/ai-provider/discover',save='/api/admin/ai-models/6/integration';
  await panel.getByText('未配置 · 已停用',{exact:true}).waitFor();await codePanel.getByText('已启用 · 配置就绪',{exact:true}).waitFor();
  await button(panel,'配置视觉模型').click();const modal=page.getByTestId('kaka-vision-settings');await modal.waitFor();
  assert.equal(await modal.getByLabel('启用 kaka-vision',{exact:true}).isChecked(),false);assert.equal(await modal.getByLabel('kaka-vision 模型映射').inputValue(),'');
  await modal.getByLabel('kaka-vision API Key').fill('synthetic-vision-key');assert.equal(await page.evaluate(()=>window.requests.length),0);
  await button(modal,'读取可选模型').click();await pending(discover);
  await respond(discover,{data:{ok:true,model_catalog:catalog,model_mapping:{'kaka-chat':'vision-looking-name'}}});
  const select=modal.getByLabel('kaka-vision 模型映射');await select.locator('option[value="actually-compatible"]').waitFor({state:'attached'});
  assert.equal(await select.inputValue(),'');assert.equal(await modal.getByLabel('启用 kaka-vision',{exact:true}).isChecked(),false);
  for(const id of ['vision-looking-name','explicit-text-only','image-generation'])assert.equal(await select.locator('option[value="'+id+'"]').count(),0);
  await select.selectOption({label:'手动填写实际模型标识'});const manual=modal.getByLabel('kaka-vision 手动模型标识');
  await manual.fill('explicit-text-only');await button(modal,'保存视觉配置').click();assert.equal(await page.evaluate(()=>window.requests.length),0);
  await manual.fill('vision-looking-name');await modal.getByLabel('启用 kaka-vision',{exact:true}).check();
  await button(modal,'保存视觉配置').click();assert.equal(await page.evaluate(()=>window.requests.length),0);
  await modal.getByLabel('确认图像输入 + 文本输出',{exact:true}).check();await modal.getByLabel('确认修改共用连接').check();
  await button(modal,'保存视觉配置').click();await pending(save);
  const body=await page.evaluate(p=>window.requests.find(x=>x.url===p).body,save);
  assert.equal(body.confirm_vision_compatible,true);assert.equal(body.confirm_chat_compatible,undefined);assert.equal(body.confirm_shared_provider_change,true);assert.equal(body.auto_fill,false);assert.equal(body.enabled,true);assert.equal(body.upstream_model,'vision-looking-name');
  const bound={...vision,enabled:true,upstream_model:'vision-looking-name',vision_compatibility_confirmed:1};
  await respond(save,{data:{model:bound,auto_filled:[],config:{...config,independent_models:[config.independent_models[0],{...bound,ready:true,key_configured:true,provider_enabled:false}]}}});
  await panel.getByText('已启用 · 配置就绪',{exact:true}).waitFor();assert.ok(await codePanel.getByText('bound-code',{exact:true}).isVisible());assert.ok(await codePanel.getByText('已启用 · 配置就绪',{exact:true}).isVisible());
  await button(panel,'配置视觉模型').click();await modal.getByLabel('启用 kaka-vision',{exact:true}).waitFor();
  assert.equal(await modal.getByLabel('启用 kaka-vision',{exact:true}).isChecked(),true);
  await modal.getByLabel('kaka-vision 模型映射').selectOption('actually-compatible');
  assert.equal(await modal.getByLabel('启用 kaka-vision',{exact:true}).isChecked(),false);
  await button(modal,'取消').click();
  await button(panel,'停用视觉模型').click();await pending(save);assert.deepEqual(await page.evaluate(p=>window.requests.find(x=>x.url===p).body,save),{enabled:false,auto_fill:false});
  const stopped={...bound,enabled:false};await respond(save,{data:{model:stopped,auto_filled:[],config:{...config,independent_models:[config.independent_models[0],{...stopped,ready:false,key_configured:true}]}}});
  await panel.getByText('已绑定 · 已停用',{exact:true}).waitFor();assert.ok(await codePanel.getByText('已启用 · 配置就绪',{exact:true}).isVisible());assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
