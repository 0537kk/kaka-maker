import {syntheticSharedPackage} from './fixtures/package-entitlement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=req(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const binding={id:'kaka-chat',modality:'vision',label:'图片理解',provider:'doubao',provider_label:'豆包',upstream_model:'namespace/vision-v1',demo:false,analyze_path:'/api/org/ai/vision-analyze',meeting_analyze_path:'/api/org/ai/vision-analyze/meetings/:meetingId',description:'fixture',binding_version:'a'.repeat(64)};
const binding2={...binding,provider:'custom-vision',provider_label:'合成视觉',upstream_model:'namespace/vision-v2',binding_version:'b'.repeat(64)};
const CONFIG='/api/org/ai/runtime-config',ANALYZE=binding.analyze_path;
function crc32(b){let crc=0xffffffff;for(const v of b){crc^=v;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function chunk(type,data){const kind=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([kind,data])));return Buffer.concat([len,kind,data,crc]);}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(2);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=6;
const source=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('tEXt',Buffer.from('Comment\0SYNTHETIC PRIVATE METADATA')),chunk('IDAT',zlib.deflateSync(Buffer.from([0,30,120,250,255,220,10,40,255]))),chunk('IEND',Buffer.alloc(0))]);
function chunkTypes(b){const a=[];for(let p=8;p+12<=b.length;){const len=b.readUInt32BE(p);a.push(b.toString('ascii',p+4,p+8));p+=12+len;}return a;}
test('真实 Workspace/Chromium：选单张文件、本地 Canvas 去元数据、确认后才上传、目标变化重确认、纯文本及切项目丢弃',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import Workspace from './src/pages/Workspace.jsx';
 function Fixture(){const [engine,setEngine]=useState(window.currentEngine),[request,setRequest]=useState(null);window.setFixtureEngine=setEngine;window.openFixtureProject=id=>setRequest({id,nonce:Date.now()});return React.createElement(Workspace,{user:{id:7,name:'测试'},session:{epoch:4,user:{id:7,org_id:9},org:{id:9}},access:{ai:true,workManage:true,workRead:true},notify:msg=>window.notices.push(msg),engine,onModelChange:setEngine,openRequest:request});}
 createRoot(document.getElementById('root')).render(React.createElement(Fixture));`,sourcefile:'vision-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
   const page=await browser.newPage(),errors=[],remote=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>{remote.push(r.request().url());return r.abort();});
   await page.setContent('<div id="root"></div>');
   await page.evaluate(binding=>{
     window.currentBinding=binding;window.pending=[];window.apiCalls=[];window.aiCalls=[];window.projectWrites=[];window.notices=[];window.copied=null;
     Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>{window.copied=t;}}});
     window.currentEngine={packageEntitlement:binding.fixtureEntitlement,model:'kaka-local',state:'ready',ready:true,demo:true,mode:'hermes-local-demo',models:[{id:'kaka-local',provider:'local',demo:true}],visionModel:null};
     const items=[{id:'p-fixture',title:'当前合成作品',cloudWorkId:null,cloudStatus:'local'},{id:'p-other',title:'另一个作品',cloudWorkId:null,cloudStatus:'local'}];
     window.kaka={cloud:{request:args=>{window.apiCalls.push(args);if(args.path==='/api/org/ai/runtime-config')return Promise.resolve({ok:true,status:200,data:{data:{vision_model:window.currentBinding}}});return new Promise(resolve=>window.pending.push({args,resolve}));}},
       engine:{onEvent:()=>()=>{},start:async args=>{window.aiCalls.push(args);return {ok:false,error:'fixture'};},cancel:async()=>({ok:true})},
       projects:{onRunEvent:()=>()=>{},list:async()=>items,get:async({id})=>({meta:items.find(x=>x.id===id),messages:[],files:[]}),saveMessages:async args=>{window.projectWrites.push(args);return {ok:true};},write:async args=>{window.projectWrites.push(args);return {ok:true};}}
     };
   },{...binding,fixtureEntitlement:syntheticSharedPackage()});
   await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
   const launch=page.getByRole('button',{name:'添加图片',exact:true});
   await page.getByRole('button',{name:'添加附件与工具'}).click();await launch.waitFor();assert.equal(await launch.isDisabled(),true);
   await page.evaluate(b=>window.setFixtureEngine({...window.currentEngine,visionModel:b}),binding);
   await page.waitForFunction(()=>!document.querySelector('[aria-label="添加图片"]').disabled);
   await launch.click();const modal=page.getByTestId('vision-tool');await modal.waitFor();
   await modal.getByText('豆包 · namespace/vision-v1',{exact:true}).waitFor();
   const file=modal.getByLabel('选择一张本地图片'),question=modal.getByLabel('图片理解问题'),accept=modal.getByLabel('确认仅共享选中图片'),send=modal.getByRole('button',{name:'确认发送图片理解'});
   const uploads=()=>page.evaluate(()=>window.apiCalls.filter(x=>x.method==='POST').length);
   await file.setInputFiles({name:'invalid.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg onload="window.executed=true"/>')});
   await modal.getByText(/无法识别图片/).waitFor();assert.equal(await uploads(),0);
   // Actual Chromium WebP and JPEG encoders exercise the predecode format parsers.
   for(const mime of ['image/jpeg','image/webp']){
     const encoded=await page.evaluate(mime=>{const c=document.createElement('canvas');c.width=3;c.height=2;const g=c.getContext('2d');g.fillStyle='#ee8833';g.fillRect(0,0,3,2);return c.toDataURL(mime).split(',')[1];},mime);
     await file.setInputFiles({name:mime==='image/jpeg'?'fixture.jpg':'fixture.webp',mimeType:mime,buffer:Buffer.from(encoded,'base64')});
     await modal.getByTestId('vision-local-preview').waitFor();
     await modal.getByRole('button',{name:'移除图片'}).click();
   }
   await file.setInputFiles({name:'PRIVATE-filename.png',mimeType:'image/png',buffer:source});
   const img=modal.getByRole('img',{name:'本地 PNG 发送预览'});await img.waitFor();
   const preview=await img.getAttribute('src');const sanitized=Buffer.from(preview.split(',')[1],'base64');
   const chunks=chunkTypes(sanitized);assert.ok(chunks.includes('IDAT'));assert.ok(chunks.every(x=>['IHDR','PLTE','tRNS','IDAT','IEND'].includes(x)));assert.ok(!sanitized.includes(Buffer.from('SYNTHETIC PRIVATE METADATA')));
   assert.equal(await uploads(),0);await question.fill('请描述图里的颜色。');assert.equal(await send.isDisabled(),true);await accept.check();assert.equal(await send.isDisabled(),false);
   await send.click();
   const waitPost=()=>page.waitForFunction(()=>window.pending.some(x=>x.args.path==='/api/org/ai/vision-analyze'));
   await waitPost();
   const first=await page.evaluate(()=>window.pending[0].args);
   assert.equal(first.projectId,'p-fixture');assert.equal(first.expectedEpoch,4);assert.equal(first.body.image_data_uri,preview);assert.deepEqual(Object.keys(first.body).sort(),['confirmed','expected_binding_version','expected_provider','expected_upstream_model','image_data_uri','question'].sort());
   assert.equal(first.body.expected_binding_version,binding.binding_version);
   const {validateVisionPayload}=req('../electron/vision-policy.cjs');assert.doesNotThrow(()=>validateVisionPayload(first.body));
   assert.equal(await page.evaluate(()=>window.aiCalls.length),0);
   await page.evaluate(b=>{window.currentBinding=b;window.pending.shift().resolve({ok:false,status:409,error:{code:'vision_model_changed',message:'fixture 服务商改变，请确认'}});},binding2);
   await modal.getByText('custom-vision · namespace/vision-v2',{exact:true}).waitFor();
   assert.equal(await accept.isChecked(),false);assert.equal(await send.isDisabled(),true);assert.equal(await uploads(),1);
   await accept.check();await send.click();await waitPost();
   const second=await page.evaluate(()=>window.pending[0].args);
   assert.equal(second.body.expected_provider,binding2.provider);assert.equal(second.body.expected_binding_version,binding2.binding_version);
   const resultText='<script>window.executed=true</script> 文本结果';
   await page.evaluate(({b,text})=>window.pending.shift().resolve({ok:true,status:200,data:{data:{text,model:'kaka-chat',provider:b.provider,upstream_model:b.upstream_model,usage:{points:7,input_tokens:10,output_tokens:11},balance_points:50}}}),{b:binding2,text:resultText});
   await modal.getByTestId('vision-result').waitFor();
   assert.ok(await modal.getByText(resultText,{exact:true}).isVisible());
   assert.ok(await modal.getByText('本次 7 积分',{exact:true}).isVisible());
   assert.equal(await page.evaluate(()=>window.executed),undefined);assert.equal(await page.evaluate(()=>window.copied),null);
   await modal.getByRole('button',{name:'复制文字结果'}).click();assert.equal(await page.evaluate(()=>window.copied),resultText);
   assert.equal(await page.evaluate(()=>window.projectWrites.length),0);
   await modal.getByRole('button',{name:'丢弃并关闭'}).click();await modal.waitFor({state:'detached'});
   await page.getByRole('button',{name:'添加附件与工具'}).click();await launch.click();await modal.getByText('custom-vision · namespace/vision-v2',{exact:true}).waitFor();assert.equal(await modal.getByTestId('vision-local-preview').count(),0);assert.equal(await question.inputValue(),'');
   await file.setInputFiles({name:'cancel.png',mimeType:'image/png',buffer:source});await img.waitFor();await question.fill('取消测试');await modal.getByRole('button',{name:'取消',exact:true}).click();await modal.waitFor({state:'detached'});assert.equal(await uploads(),2);
   await page.getByRole('button',{name:'添加附件与工具'}).click();await launch.click();await modal.getByText('custom-vision · namespace/vision-v2',{exact:true}).waitFor();await file.setInputFiles({name:'switch.png',mimeType:'image/png',buffer:source});await img.waitFor();await question.fill('切换时丢弃');await accept.check();await send.click();await waitPost();
   await page.evaluate(()=>window.openFixtureProject('p-other'));await modal.waitFor({state:'detached'});
   const before=await page.evaluate(()=>window.notices.length);
   await page.evaluate(b=>window.pending.shift().resolve({ok:true,status:200,data:{data:{text:'旧项目结果不得出现',model:'kaka-chat',provider:b.provider,upstream_model:b.upstream_model,usage:{points:1}}}}),binding2);
   await page.waitForFunction(()=>document.querySelector('.km-doc-name')?.textContent==='另一个作品');
   assert.equal(await page.evaluate(()=>window.notices.length),before);assert.equal(await page.getByTestId('vision-result').count(),0);
   assert.equal(await page.evaluate(()=>window.aiCalls.length),0);assert.equal(await page.evaluate(()=>window.projectWrites.length),0);
   assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
