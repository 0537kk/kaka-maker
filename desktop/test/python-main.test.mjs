import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {spawnSync,spawn as realSpawn} from 'node:child_process';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),req=createRequire(mainPath);
const py=spawnSync('which',['python3'],{encoding:'utf8'}).stdout?.trim();
const wait=async(fn,timeout=6000)=>{const end=Date.now()+timeout;while(Date.now()<end){const v=fn();if(v)return v;await new Promise(r=>setTimeout(r,10));}throw Error('fixture wait timed out');};
test('真实main IPC+本地CPython：教学默认、源码hash/当前项目/身份代际门禁、原生需成人逐次确认、互斥与撤销进程', {skip:!py},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-python-main-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),events=[],requests=[],launches=[],runtimes=[];let role='student',userId=7,limited=false,revoked=false;
 const user=()=>({id:userId,org_id:9,role,status:'active',capabilities:['meeting.read','work.read','work.manage','ai.use',...(limited?[]:['class.read'])]});
 class Runtime {constructor(o){this.o=o;this.active=null;runtimes.push(this);}async start(){}async shutdown(){}status(){return {state:'ready',ready:true,version:'fixture'};}}
 const electron={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const ctx=vm.createContext({require:n=>n==='electron'?electron:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:n==='node:child_process'?{...req(n),spawn:(cmd,args,opts)=>{const child=realSpawn(cmd,args,opts);launches.push({cmd,args,opts,child});return child;}}:req(n),__dirname:path.dirname(mainPath),__filename:mainPath,
 process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid',KAKA_PYTHON:py,OPENAI_API_KEY:'FAKE_NEVER_REAL_SECRET',PYTHONPATH:'/fixture-do-not-forward',HTTP_PROXY:'http://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{const p=new URL(url).pathname;requests.push({p,method:opts.method});
   if(p==='/api/auth/login')return Response.json({token:'synthetic-token'});
   if(p==='/api/auth/me')return revoked?Response.json({error:{code:'session_revoked',message:'fixture revoked'}},{status:401}):Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
   if(p==='/api/auth/logout')return Response.json({ok:true});
   if(p==='/api/org/ai/runtime-config')return Response.json({data:{mode:'demo',models:[],allow_demo_fallback:true}});
   return Response.json({error:{code:'forbidden',message:'fixture forbidden'}},{status:403});},
 });
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';mainWindow={isDestroyed:()=>false,webContents:{send:(n,v)=>capture(n,v)}};registerIpc();',Object.assign(ctx,{capture:(n,v)=>events.push({n,v})}),{filename:mainPath});
 // Packaged resources, not an ambient development manifest or engine directory.
 electron.app.isPackaged=true;ctx.process.env.KAKA_RUNTIME_MANIFEST=path.join(dir,'other.json');ctx.process.env.KAKA_ENGINE_ROOT=path.join(dir,'other-engine');
 assert.equal(vm.runInContext('runtimeManifestPath()',ctx),path.join(dir,'runtime-manifest.json'));
 assert.equal(vm.runInContext('engineRootDir()',ctx),path.join(dir,'runtime-env','engine'));
 electron.app.isPackaged=false;delete ctx.process.env.KAKA_RUNTIME_MANIFEST;delete ctx.process.env.KAKA_ENGINE_ROOT;
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p)),pyEvent=(runId,type)=>events.find(e=>e.n==='project-run:event'&&e.v.runId===runId&&e.v.type===type)?.v;
 const output=runId=>events.filter(e=>e.n==='project-run:event'&&e.v.runId===runId&&e.v.type==='output').map(e=>e.v.text).join('');
 const done=runId=>wait(()=>pyEvent(runId,'exit')||pyEvent(runId,'error'));
 async function login(account){return(await call('auth:login',{account,password:'fixture'})).session_epoch;}
 async function project(title,epoch){const r=await call('projects:create',{title,expectedEpoch:epoch});return {id:r.meta.id,expectedEpoch:epoch,expectedGeneration:r.fileGeneration};}
 const activate=p=>call('projects:activate',p);
 const write=(p,content)=>call('projects:write',{...p,path:'lesson.py',content});
 const read=p=>call('projects:read',{...p,path:'lesson.py'});
 const run=async(p,runId,over={})=>call('projects:run-file',{...p,path:'lesson.py',expectedSourceHash:(await read(p)).sourceHash,runId,...over});
 const runEnv=(p,runId)=>({projectId:p.id,expectedEpoch:p.expectedEpoch,expectedGeneration:p.expectedGeneration,runId});
 let epoch=await login('student'),A=await project('A',epoch),B=await project('B',epoch);
 const oldPlatform=ctx.process.platform;ctx.process.platform='win32';
 for(const name of ['META.JSON','chats.json ','foo:secret','NUL.txt','foo/../index.html','LONGFI~1.PY']){
   await assert.rejects(()=>call('projects:write',{...A,path:name,content:'bad'}));
   await assert.rejects(()=>call('projects:read',{...A,path:name}));
 }
 ctx.process.platform=oldPlatform;

 await write(A,'name = input("name: ")\nprint("hello", name)');
 assert.match((await read(A)).sourceHash,/^[a-f0-9]{64}$/);
 assert.equal((await run(A,'run-not-active')).ok,false);
 assert.equal((await activate(A)).ok,true);
 assert.equal((await call('projects:stop-run',runEnv(B,'run-unknown-other'))).ok,false);
 assert.equal((await call('projects:stop-run',runEnv(A,'run-before-start-stop'))).ok,true);
 assert.equal((await run(A,'run-before-start-stop')).ok,false);
 for(const over of [{expectedEpoch:undefined},{expectedGeneration:undefined},{expectedSourceHash:undefined},{expectedSourceHash:'a'.repeat(64)},{mode:'native',confirmedNative:true},{mode:'fallback'}, {mode:'education',confirmedNative:true}])assert.equal((await run(A,'run-rejected-'+Math.random().toString(36).slice(2),over)).ok,false);
 assert.equal(launches.length,0);
 const r=await run(A,'run-education-1');assert.equal(r.ok,true);assert.equal(r.mode,'education');assert.equal(r.timeoutMs,30000);assert.equal(r.outputLimitBytes,65536);
 const firstLaunch=launches.at(-1);assert.deepEqual(firstLaunch.args.slice(0,5),['-I','-S','-B','-u','-c']);assert.equal(firstLaunch.args.length,6);assert.notEqual(firstLaunch.opts.cwd,path.join((await call('app:info')).paths.projects,A.id));
 assert.equal(firstLaunch.opts.env.PYTHONPATH,undefined);assert.equal(firstLaunch.opts.env.OPENAI_API_KEY,undefined);assert.equal(firstLaunch.opts.env.HTTP_PROXY,undefined);
 await wait(()=>output(r.runId).includes('name:'));
 const runA=runEnv(A,r.runId);
 assert.equal((await call('projects:run-input',{...runA,projectId:B.id,text:'bad'})).ok,false);
 assert.equal((await call('projects:run-input',{...runA,expectedEpoch:undefined,text:'bad'})).ok,false);
 assert.equal((await call('projects:run-input',{...runA,text:'bad\nother'})).ok,false);
 assert.equal((await call('projects:stop-run',{...runA,expectedGeneration:1})).ok,false);
 assert.equal((await run(A,'run-second-busy')).ok,false);
 assert.equal((await call('projects:begin-sync',{...A})).ok,false);
 assert.equal((await call('checkpoints:create',{projectId:A.id,expectedEpoch:epoch,label:'busy'})).ok,false);
 assert.equal((await call('engine:start',{projectId:A.id,expectedEpoch:epoch,expectedGeneration:0,instruction:'fixture never sent'})).ok,false);
 assert.equal((await call('cloud:request',{method:'POST',path:'/api/org/ai/image-generate',projectId:A.id,expectedEpoch:epoch,expectedGeneration:0,body:{prompt:'fixture'}})).ok,false);
 assert.equal(requests.filter(x=>x.p==='/api/org/ai/image-generate').length,0);
 assert.equal((await call('projects:run-input',{...runA,text:'Ada'})).ok,true);
 const exit=await done(r.runId);assert.equal(exit.code,0);assert.equal(exit.epoch,epoch);assert.equal(exit.generation,0);assert.equal(exit.sourceHash,r.sourceHash);assert.match(output(r.runId),/hello Ada/);
 assert.equal((await run(A,r.runId)).ok,false);
 await write(A,'import os\nprint("UNSAFE SHOULD NOT RUN")');
 const denied=await run(A,'run-education-denial');assert.equal(denied.ok,true);assert.equal((await done(denied.runId)).code,2);assert.doesNotMatch(output(denied.runId),/UNSAFE SHOULD NOT RUN/);
 await write(A,'input("waiting: ")');const waitA=await run(A,'run-wait-switch');await wait(()=>output(waitA.runId).includes('waiting:'));
 const old=launches.at(-1).child;assert.equal((await activate(B)).ok,true);assert.ok(old.exitCode!==null||old.signalCode!==null);
 assert.equal((await call('projects:run-input',{...runEnv(A,waitA.runId),text:'stale'})).ok,false);
 await write(B,'print("B")');const BRun=await run(B,'run-project-B-1');assert.equal(BRun.ok,true);assert.equal((await done(BRun.runId)).code,0);
 // Student handoff is still education-only, with no fallback.
 limited=true;epoch=await login('restricted');const C=await project('handoff',epoch);await activate(C);await write(C,'print(1)');
 assert.equal((await run(C,'run-handoff-native',{mode:'native',confirmedNative:true})).ok,false);
 // A normally logged-in adult can explicitly run pinned native source.
 limited=false;role='teacher';userId=8;epoch=await login('teacher');const T=await project('teacher',epoch);await activate(T);
 await write(T,'import os, pathlib\nprint("native", os.environ.get("OPENAI_API_KEY"), os.environ.get("PYTHONPATH"))\npathlib.Path("native-ok.txt").write_text("fixture")');
 assert.equal((await run(T,'run-native-unconfirmed',{mode:'native'})).ok,false);
 ctx.process.platform='win32';const countNative=launches.length;
 const winNative=await run(T,'run-native-win-disabled',{mode:'native',confirmedNative:true});
 assert.equal(winNative.ok,false);assert.equal(winNative.code,'native_platform_unavailable');assert.equal(launches.length,countNative);
 ctx.process.platform=oldPlatform;

 const n=await run(T,'run-native-confirmed',{mode:'native',confirmedNative:true});assert.equal(n.ok,true);assert.equal(n.mode,'native');assert.equal(n.timeoutMs,120000);
 assert.equal((await done(n.runId)).code,0);assert.match(output(n.runId),/native None None/);assert.equal((await call('projects:read',{...T,path:'native-ok.txt'})).content,'fixture');
 // A verified restart/revocation cancels the actual child and discards its old output.
 await write(T,'import time\nprint("ready", flush=True)\ntime.sleep(60)');
 const pending=await run(T,'run-logout-pending',{mode:'native',confirmedNative:true});assert.equal(pending.ok,true);await wait(()=>output(pending.runId).includes('ready'));
 const held=launches.at(-1).child;revoked=true;assert.equal((await call('auth:me')).ok,false);
 await wait(()=>held.exitCode!==null||held.signalCode!==null);
 assert.equal((await call('projects:run-input',{...runEnv(T,pending.runId),text:'late'})).ok,false);
 assert.equal(events.filter(e=>e.n==='auth:invalidated').length,1);
});
