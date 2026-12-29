import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import http from 'node:http';
import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=require(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const base='https://reference.fixture.invalid';
const b={id:'kaka-video',provider:'doubao',provider_label:'豆包',provider_host:'ark.fixture.invalid',upstream_model:'doubao-seedance-2-0-260128',modes:['first_frame','reference_image'],price_per_call:50,binding_version:'a'.repeat(64)};
test('Chromium actual PNG selection and explicit adult reference video submit/query/save, no implicit uploads', {skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Tool from './src/pages/ReferenceMediaTool.jsx';createRoot(document.getElementById('root')).render(React.createElement(Tool,{session:{epoch:4},projectId:'fixture-video',expectedGeneration:2,projectTitle:'合成作品',onClose:()=>{},onSaved:x=>window.saved.push(x)}));`,sourcefile:'fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js'});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage(),errors=[],unexpected=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>r.request().url()===base+'/'?r.fulfill({body:'<div id="root"></div>',contentType:'text/html'}):(unexpected.push(r.request().url()),r.abort()));
  await page.goto(base+'/');
  await page.evaluate(b=>{window.calls=[];window.saved=[];const result={receiptId:'receipt',kind:'video',status:'queued',points:50,taskId:7,model:b.upstream_model,provider_label:'豆包',canSave:false};window.kaka={referenceMedia:{config:async x=>({ok:true,data:[b]}),generate:async x=>{window.calls.push(['generate',x]);return {ok:true,data:result};},poll:async x=>{window.calls.push(['poll',x]);return {ok:true,data:{...result,status:'succeeded',canSave:true}};},save:async x=>{window.calls.push(['save',x]);return {ok:true,data:{path:'assets/test.mp4',size:100}};},discard:async()=>({ok:true})}};},b);
  await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js')).text});
  const tool=page.getByTestId('reference-media-tool');await tool.getByText(b.provider_host).waitFor();await tool.getByLabel('参考生成方式').selectOption('reference_image');
  const data=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=320;const x=c.getContext('2d');x.fillStyle='#3256a0';x.fillRect(0,0,320,320);return c.toDataURL().split(',')[1];});
  await tool.locator('input[type=file]').setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')});
  await tool.getByAltText('实际待发送的重编码参考图').waitFor();
  await tool.getByLabel('参考生成说明').fill('合成图形移动');const go=tool.getByRole('button',{name:'确认生成'});assert.equal(await go.isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  await tool.locator('input[type=checkbox]').check();await go.click();await tool.getByText('真实视频任务已受理').waitFor();
  const sent=await page.evaluate(()=>window.calls);assert.equal(sent.length,1);assert.equal(sent[0][1].input.mode,'reference_image');assert.equal(sent[0][1].expectedGeneration,2);assert.equal(sent[0][1].input.expected_points,50);assert.match(sent[0][1].expectedImageHash,/^[a-f0-9]{64}$/);
  await tool.getByRole('button',{name:'查询真实视频状态'}).click();await tool.getByText('真实生成完成').waitFor();assert.equal((await page.evaluate(()=>window.calls)).length,2);
  await tool.getByRole('button',{name:'确认保存到当前作品'}).click();await tool.getByText(/已保存：assets\/test.mp4/).waitFor();assert.equal((await page.evaluate(()=>window.saved)).length,1);
  assert.deepEqual(errors,[]);assert.ok(unexpected.every(x=>x.startsWith('kaka://')),JSON.stringify(unexpected));
 }finally{await browser.close();}
});
test('real Chromium WebAudio captures synthetic local MediaStream only and converts actual MP3 without external requests',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import {createLocalRecorder} from './src/local-recorder.mjs';import {prepareLocalSpeech} from './src/local-speech.mjs';window.createLocalRecorder=createLocalRecorder;window.prepareLocalSpeech=prepareLocalSpeech;`,resolveDir:desktop},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js'});
 const processor=fs.readFileSync(path.join(desktop,'public/local-speech-processor.js'),'utf8'),browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
 const unexpected=[],server=http.createServer((req,res)=>{if(req.url==='/worklet.js'){res.writeHead(200,{'Content-Type':'application/javascript'});return res.end(processor);}if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'});return res.end('<body></body>');}if(req.url!=='/favicon.ico')unexpected.push(req.url);res.writeHead(404);res.end();});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const local='http://127.0.0.1:'+server.address().port;
 try{
  const page=await browser.newPage();
  await page.route('**/*',r=>r.request().url().startsWith(local+'/')?r.continue():(unexpected.push(r.request().url()),r.abort()));
  await page.goto(local+'/');await page.addScriptTag({content:bundle.outputFiles[0].text});
  const result=await page.evaluate(async base=>{
   const c=new AudioContext({sampleRate:48000}),dest=c.createMediaStreamDestination(),osc=c.createOscillator();osc.frequency.value=440;osc.connect(dest);osc.start();await c.resume();let recorder;
   try{return await new Promise((resolve,reject)=>{
    recorder=window.createLocalRecorder({moduleUrl:base+'/worklet.js',acquire:async()=>dest.stream,onReady:()=>setTimeout(()=>void recorder.stop(),1500),onEnd:x=>resolve({samples:x.sampleCount,uri:x.audioDataUri.slice(0,22),stopped:dest.stream.getTracks()[0].readyState}),onError:reject});
    setTimeout(()=>{recorder.cancel();reject(Error('synthetic recording timeout'));},6000);
   });}finally{osc.stop();await c.close();}
  },local);
  assert.ok(result.samples>18000&&result.samples<26000);assert.equal(result.stopped,'ended');assert.equal(result.uri,'data:audio/wav;base64,');
  const mp3=spawnSync('/opt/homebrew/bin/ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:sample_rate=44100','-t','1.5','-c:a','libmp3lame','-f','mp3','pipe:1'],{encoding:null,maxBuffer:1024*1024});
  if(mp3.status===0){
   const decoded=await page.evaluate(async encoded=>{
    const bytes=Uint8Array.from(atob(encoded),x=>x.charCodeAt(0));const clip=await window.prepareLocalSpeech(new File([bytes],'synthetic.mp3',{type:'audio/mpeg'}));
    return {samples:clip.sampleCount,uri:clip.audioDataUri.slice(0,22)};
   },mp3.stdout.toString('base64'));
   assert.ok(decoded.samples>=22000&&decoded.samples<=27000);assert.equal(decoded.uri,'data:audio/wav;base64,');
  }
  assert.deepEqual(unexpected,[]);
 }finally{await browser.close();await new Promise(r=>server.close(r));}
});
