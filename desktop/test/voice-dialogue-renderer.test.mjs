import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {syntheticSharedPackage} from './fixtures/package-entitlement.mjs';

const desktop=fileURLToPath(new URL('../',import.meta.url));
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;
try{({chromium}=createRequire(import.meta.url)('../../admin-web/node_modules/playwright-core'));}catch{}
test('teacher voice button opens local recorder, confirms one synthetic turn and closes without sending a chat',
  {skip:!chromium||!fs.existsSync(chrome)},async()=>{
  const bundle=await build({stdin:{contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import Workspace from './src/pages/Workspace.jsx';
    const user={id:7,org_id:9,role:'teacher',name:'测试'};
    createRoot(document.getElementById('root')).render(<Workspace user={user} session={{epoch:4,user,org:{id:9}}}
      access={{ai:true,workManage:true,workRead:true}} notify={()=>{}} engine={window.engine}/>);`,
    resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',
    define:{'process.env.NODE_ENV':'"production"'}});
  const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
  const processor=fs.readFileSync(path.join(desktop,'public/local-speech-processor.js'));
  const server=http.createServer((req,res)=>{
    if(req.url==='/local-speech-processor.js'){res.setHeader('Content-Type','application/javascript');return res.end(processor);}
    if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end('<div id="root"></div>');}
    res.writeHead(404);res.end();
  });
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const page=await browser.newPage(),errors=[],unexpected=[];
    page.setDefaultTimeout(7500);
    page.on('pageerror',e=>errors.push(e.message));
    const base='http://127.0.0.1:'+server.address().port;
    await page.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():(unexpected.push(r.request().url()),r.abort()));
    await page.goto(base+'/');
    await page.evaluate(entitlement=>{
      const voiceDialogueModel={id:'kaka-realtime',price_per_minute:10,provider_label:'Fixture',
        upstream_model:'fixture-audio',provider_host:'fixture.invalid',voice:'alloy'};
      const meta={id:'p-fixture',title:'合成作品',cloudWorkId:null,cloudStatus:'local'};
      window.engine={model:'kaka-local',models:[{id:'kaka-local',demo:true,provider:'local'}],
        state:'ready',ready:true,demo:true,packageEntitlement:entitlement,voiceDialogueModel};
      window.calls=[];
      Object.defineProperty(navigator,'mediaDevices',{value:{async getUserMedia(){
        const ctx=new AudioContext({sampleRate:48000}),dest=ctx.createMediaStreamDestination(),osc=ctx.createOscillator();
        osc.connect(dest);osc.start();await ctx.resume();window.source=ctx;
        return dest.stream;
      }}});
      window.kaka={
        engine:{onEvent:()=>()=>{},status:async()=>window.engine,start:()=>window.calls.push('chat')},
        projects:{onRunEvent:()=>()=>{},list:async()=>[meta],get:async()=>({meta,messages:[],files:[],fileGeneration:1})},
        mic:{begin:async()=>{window.calls.push('begin');return {ok:true};},end:async()=>{window.calls.push('stop');await window.source.close();}},
        voiceDialogue:{
          config:async()=>{window.calls.push('config');return {ok:true,data:voiceDialogueModel};},
          turn:async req=>{
            if(!req.confirmed||req.expectedTurn!==0||req.estimatedPoints!==1||req.projectId!==meta.id||
                !/^[a-f0-9]{64}$/.test(req.expectedAudioHash))throw Error('unexpected voice request');
            window.calls.push('turn');
            return {ok:true,data:{turn:1,requestId:req.requestId,points:1,balancePoints:99,transcript:'模拟回复',
              durationMs:(atob(req.audioDataUri.split(',')[1]).length-44)/32,audioDataUri:req.audioDataUri}};
          },
          end:async()=>window.calls.push('end'),
        }
      };
    },syntheticSharedPackage());
    await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js')).text});
    const button=name=>page.getByRole('button',{name,exact:true});
    await button('语音对话').click();
    await button('开始录音').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls),['config']);
    await button('开始录音').click();
    await page.getByText(/^[1-5] \/ 60 秒$/).or(page.getByRole('alert')).waitFor();
    assert.deepEqual(await page.getByRole('alert').allTextContents(),[]);
    await button('停止录音').click();
    const consent=page.getByLabel('确认本轮语音和费用');
    await consent.waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls),['config','begin','stop']);
    assert.ok(await button('发送本轮语音').isDisabled());
    await consent.check();await button('发送本轮语音').click();
    await page.getByText('模拟回复',{exact:true}).waitFor();
    assert.ok(await page.getByLabel('播放语音回复').isVisible());
    await button('结束对话').click();
    assert.deepEqual(await page.evaluate(()=>window.calls),['config','begin','stop','turn','end']);
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  }finally{await browser.close();server.close();}
});
