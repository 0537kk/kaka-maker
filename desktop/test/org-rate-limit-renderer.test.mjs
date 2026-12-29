import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const course={id:1,title:'合成课程',source:'official',description:'合成内容',lesson_count:1,tags:[]};
const opts={skip:!chromium||!fs.existsSync(chrome)};
async function mount(browser,component){
 const p=await browser.newPage(),errors=[],net=[];p.setDefaultTimeout(6000);p.on('pageerror',e=>errors.push(e.message));await p.route('**/*',r=>{net.push(r.request().url());return r.abort();});await p.setContent('<div id="root"></div>');
 await p.evaluate(course=>{window.calls=[];window.notices=[];window.listFail=false;window.detailFail=true;
   const meta={id:'fixture',title:'保留作品',cloudStatus:'local'};
   const deny={ok:false,status:429,error:{code:'org_rate_limited',message:'mock rate'},retry_after:2};
   window.kaka={cloud:{request:async({path})=>{window.calls.push(path);if(path.startsWith('/api/org/courses?'))return window.listFail?deny:{ok:true,data:{data:[course]}};if(path==='/api/org/courses/1')return window.detailFail?deny:{ok:true,data:{data:{...course,lessons:[{id:1,title:'实际合成课时'}]}}};return {ok:false,status:403,error:{code:'forbidden'}};}},
    engine:{onEvent:()=>()=>{},status:async()=>({}),start:async()=>{window.calls.push('engine:start');return {ok:false,code:'org_rate_limited',error:'mock rate',retry_after:3};},cancel:async()=>({ok:true})},projects:{onRunEvent:()=>()=>{},list:async()=>[meta],get:async()=>({meta,messages:[],files:[],fileGeneration:0}),saveMessages:async({messages})=>({ok:true,messageCount:messages.length})}};
 },course);
 const source=`import React from'react';import{createRoot}from'react-dom/client';import Courses from './src/pages/Courses.jsx';import Workspace from './src/pages/Workspace.jsx';const fixture={session:{epoch:4,user:{id:1,org_id:2,role:'teacher'},org:{id:2},capabilities:['ai.use','work.read','work.manage']},user:{id:1,name:'合成教师'},access:{ai:true,workManage:true,workRead:true},notify:x=>window.notices.push(x),engine:{model:'kaka-chat',state:'ready',ready:true,models:[{id:'kaka-chat',provider:'deepseek',upstream_model:'fixture',demo:false},{id:'kaka-local',provider:'local',demo:true}],packageEntitlement:{status:'shared',allowed_models:null}}};createRoot(document.getElementById('root')).render(${component==='Courses'?'<Courses/>':'<Workspace {...fixture}/>'});`;
 const b=await build({stdin:{contents:source,sourcefile:'rate-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});await p.addScriptTag({content:b.outputFiles.find(x=>x.path.endsWith('.js')).text});return{p,errors,net};
}
test('真实课程详情 429 显示等待时间，保留课程上下文，不自动重试',opts,async()=>{
 const b=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});try{
  const h=await mount(b,'Courses'),p=h.p;await p.getByRole('button',{name:/合成课程/}).click();const dialog=p.getByRole('dialog',{name:'课程详情'});await dialog.getByText(/2 秒/).waitFor();assert.equal(await dialog.getByRole('button',{name:/重试/}).isDisabled(),true);
  await p.evaluate(()=>window.detailFail=false);await p.waitForTimeout(2200);assert.equal(await p.evaluate(()=>window.calls.filter(x=>x==='/api/org/courses/1').length),1);
  await dialog.getByRole('button',{name:/重试/}).click();await dialog.getByText('实际合成课时').waitFor();assert.equal(await p.evaluate(()=>window.calls.filter(x=>x==='/api/org/courses/1').length),2);assert.deepEqual(h.errors,[]);assert.deepEqual(h.net,[]);
 }finally{await b.close();}
});
test('真实Workspace遇到AI请求频率429保留草稿，保持模型和作品，不自动发送',opts,async()=>{
 const b=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});try{
  const h=await mount(b,'Workspace'),p=h.p;await p.getByText('保留作品',{exact:true}).first().waitFor();await p.locator('#km-prompt').fill('本机草稿，不自动重发');await p.getByRole('button',{name:'发送',exact:true}).click();
  await p.waitForFunction(()=>window.notices.some(x=>/3 秒/.test(x)));assert.equal(await p.locator('#km-prompt').inputValue(),'本机草稿，不自动重发');assert.match(await p.getByRole('button',{name:'选择模型'}).innerText(),/fixture/);assert.equal(await p.evaluate(()=>window.calls.filter(x=>x==='engine:start').length),1);assert.deepEqual(h.errors,[]);assert.deepEqual(h.net,[]);
 }finally{await b.close();}
});
