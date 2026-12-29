import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import vm from 'node:vm';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),req=createRequire(mainPath),brand=req('./brand-identity.cjs');
const original=JSON.parse(fs.readFileSync(new URL('../brand.json',import.meta.url),'utf8')),clone={...original,slug:'starlab',product_name:'星火创客',name_en:'STAR LAB',short_name:'星火',persona:'小星',ascii_name:'StarLab',product_id:'cn.starlab.desktop',api_base:'http://127.0.0.1:18099',mark:'S'};
function harness(t,{packaged=false,nodeEnv='development',base='http://127.0.0.1:8787',profile=original}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-demo-status-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const handlers=new Map(),requests=[];
 const calls={reply:async()=>Response.json({data:{enabled:true}})};
 let dataRoot=dir;
 const electron={app:{isPackaged:packaged,setName(){},setPath:(_k,v)=>{dataRoot=v;},getPath:k=>k==='appData'?dir:dataRoot,getVersion:()=> '1.0.0',whenReady:()=>({then(){}}),on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable:()=>false},shell:{}};
 const context=vm.createContext({require:n=>n==='electron'?electron:n==='./brand-identity.cjs'?{...brand,loadBrandConfig:()=>brand.validateBrandConfig(profile)}:req(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,resourcesPath:dir,env:{NODE_ENV:nodeEnv,KAKA_CLOUD_API:base}},console,Buffer,URL,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,fetch:async(url,opts)=>{requests.push({url,opts});return calls.reply();}});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData=app.getPath("userData");registerIpc();',context,{filename:mainPath});
 let bridge;
 vm.runInNewContext(fs.readFileSync(new URL('../electron/preload.cjs',import.meta.url),'utf8'),{require:n=>n==='electron'?{contextBridge:{exposeInMainWorld:(_,v)=>bridge=v},ipcRenderer:{invoke:(ch,...args)=>Promise.resolve(handlers.get(ch)(null,...args))}}:req(n)});
 return {requests,calls,bridge,context};
}
test('native demo status only fixed credential-free public GET in local original developer app; packaged/production/remote/clone no dispatch',async t=>{
 const h=harness(t);assert.equal(h.requests.length,0);
 assert.equal((await h.bridge.auth.demoStatus({url:'https://evil.invalid'})).enabled,false);assert.equal(h.requests.length,0);
 assert.equal((await h.bridge.auth.demoStatus()).enabled,true);assert.equal(h.requests.length,1);
 const r=h.requests[0];assert.equal(r.url,'http://127.0.0.1:8787/api/auth/demo-status');assert.equal(r.opts.method,'GET');assert.equal(r.opts.credentials,'omit');assert.equal(r.opts.redirect,'error');assert.ok(!Object.keys(r.opts.headers).some(k=>/authorization|cookie/i.test(k)));assert.equal(r.opts.body,undefined);
 for(const options of [{packaged:true},{nodeEnv:'production'},{base:'http://remote.invalid'},{base:'https://remote.invalid'},{profile:clone}]){
  const x=harness(t,options);assert.equal((await x.bridge.auth.demoStatus()).enabled,false);assert.equal(x.requests.length,0);
 }
});
test('demo status strict boolean only, malformed/failed/aborted session transitions deny; no raw response details',async t=>{
 const h=harness(t);
 for(const reply of [()=>Response.json({data:{enabled:false}}),()=>Response.json({data:{enabled:'true'}}),()=>Response.json({data:{enabled:true,phone:'fake'}}),()=>Response.json({data:{enabled:true},extra:true}),()=>new Response('not-json'),()=>Response.json({data:{enabled:true}},{status:503}),()=>{throw Error('simulated private failure');}]){
   h.calls.reply=reply;const r=await h.bridge.auth.demoStatus();assert.equal(r.enabled,false);assert.deepEqual(Object.keys(r),['enabled']);
 }
 let finish;h.calls.reply=()=>new Promise(resolve=>finish=resolve);
 const pending=h.bridge.auth.demoStatus();vm.runInContext('sessionEpoch++;authOperation++;session={token:"fixture-only",user:null,org:null};',h.context);finish(Response.json({data:{enabled:true}}));assert.equal((await pending).enabled,false);
 const count=h.requests.length;assert.equal((await h.bridge.auth.demoStatus()).enabled,false);assert.equal(h.requests.length,count);
});

test('admin public status parser rejects malformed/duplicate/extra fields and remote origins without requesting',async()=>{
 const {readDemoStatus}=await import('../../admin-web/src/pages/demo-status.js');
 const local={href:'http://127.0.0.1:18999/login'},remote={href:'https://remote.fixture.invalid/login'};let calls=0;
 for(const body of ['{}','{"data":{"enabled":"true"}}','{"data":{"enabled":true,"enabled":false}}','{"data":{"enabled":false,"enabled":true}}','{"data":{"enabled":true},"other":1}','{"data":{"enabled":true,"user":"synthetic"}}','{"data":{"enabled":true}}'+ ' '.repeat(2050)]){
  assert.equal(await readDemoStatus(local,async()=>{calls++;return new Response(body,{headers:{'content-type':'application/json'}});}),false);
 }
 assert.equal(await readDemoStatus(local,async()=>{calls++;return Response.json({data:{enabled:true}});}),true);
 const count=calls;assert.equal(await readDemoStatus(remote,async()=>{calls++;return Response.json({data:{enabled:true}});}),false);assert.equal(calls,count);
});
