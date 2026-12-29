import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),req=createRequire(mainPath);
const crypto=req('node:crypto');
const pause=()=>{let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);return {entered,ready,enter,release};};
test('真实主进程与chat归档核心：当前hash/激活代际/独占锁/安全关闭Hermes/无自动重启/旧写入及事件拒绝/云元数据与作品文件保持',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-chat-main-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),events=[],requests=[],runtimes=[];let userId=7,role='student',drain=null,drainFail=false,shareHold=null;
 const user=()=>({id:userId,org_id:9,role,status:'active',capabilities:['class.read','work.read','work.manage','ai.use','public_share.manage','teaching_tools.use']});
 class Runtime{
  constructor(o){this.o=o;this.active=null;this.closed=false;runtimes.push(this);}
  async start(){}
  status(){return {state:'ready',ready:true,version:'fixture'};}
  async shutdown(){if(drain){const h=drain;drain=null;h.enter();await h.ready;}if(drainFail)throw Error('无法确认退出');this.closed=true;}
  async submit({projectId,text,requestId,epoch,generation}){
    const ctx={projectId,requestId,epoch,generation},taskId='fixture-task-'+runtimes.length+'-'+Date.now();
    this.active={projectId,taskId,sessionId:'fixture-session-'+runtimes.length,requestId,epoch,generation,context:ctx};
    this.o.onEvent({type:'started',task:taskId,sessionId:this.active.sessionId,...ctx});
    return {ok:true,taskId,sessionId:this.active.sessionId,mode:'hermes-agent'};
  }
  async interrupt(){this.active=null;return {ok:true};}
 }
 const electron={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const ctx=vm.createContext({require:n=>n==='electron'?electron:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:req(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{const p=new URL(url).pathname;requests.push({p,method:opts.method});
  if(p==='/api/auth/login')return Response.json({token:'fixture-only-token'});
  if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
  if(p==='/api/auth/logout')return Response.json({ok:true});
  if(p==='/api/org/ai/runtime-config')return Response.json({data:{mode:'demo',models:[],allow_demo_fallback:true}});
  if(p==='/api/org/cloud/works/42'&&shareHold){const h=shareHold;shareHold=null;h.enter();await h.ready;return Response.json({error:{code:'forbidden',message:'fixture blocked'}},{status:403});}
  return Response.json({error:{code:'forbidden',message:'fixture denied'}},{status:403});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';mainWindow={isDestroyed:()=>false,webContents:{send:(n,v)=>capture(n,v)}};registerIpc();globalThis.fakeRun=(id)=>projectRuns.set("fixture",{runId:"fixture",projectId:id,epoch:sessionEpoch});globalThis.clearRun=()=>projectRuns.clear();',Object.assign(ctx,{capture:(n,v)=>events.push({n,v})}),{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 const login=await call('auth:login',{account:'A',password:'fixture'}),epoch=login.session_epoch;
 const created=await call('projects:create',{title:'保留文件作品',expectedEpoch:epoch}),projectId=created.meta.id;
 const env={projectId,expectedEpoch:epoch,expectedGeneration:0},fileEnv={id:projectId,expectedEpoch:epoch,expectedGeneration:0};
 const c=(action,over={})=>call('chats:'+action,{...env,...over});
 assert.equal((await c('current')).ok,false);assert.equal((await call('projects:activate',fileEnv)).ok,true);
 const empty=await c('current');assert.equal(empty.ok,true);assert.equal(empty.data.messageCount,0);assert.equal(empty.data.hasMessages,false);
 assert.equal((await c('current',{expectedEpoch:undefined})).ok,false);assert.equal((await c('current',{expectedGeneration:undefined})).ok,false);
 const m1={role:'user',content:'第一轮私有文字',at:'2026-12-29T12:00:00Z'},m2={role:'assistant',content:'第一轮回复',at:'2026-12-29T12:00:01Z'};
 const save=(messages,over={})=>call('projects:saveMessages',{...fileEnv,messages,...over});
 const saved=await save([m1,m2]);assert.equal(saved.ok,true);assert.equal(saved.messageCount,2);assert.match(saved.currentHash,/^[a-f0-9]{64}$/);
 await assert.rejects(save([{...m1,role:'system'}]));await assert.rejects(save(Array.from({length:201},()=>m1)));await assert.rejects(save([m1],{expectedEpoch:undefined}));
 const current=await c('current');assert.equal(current.data.currentHash,saved.currentHash);assert.equal(current.data.messageCount,2);
 await call('projects:write',{...fileEnv,path:'index.html',content:'<h1>retain file</h1>'});await call('projects:setCloud',{...fileEnv,cloudWorkId:42,cloudRevision:7,cloudPublishedRevision:5,cloudStatus:'published'});
 const root=path.join((await call('app:info')).paths.projects,projectId),metaBefore=fs.readFileSync(path.join(root,'meta.json'));
 const old=()=>c('startNew',{label:'第一轮历史',expectedCurrentHash:current.data.currentHash,confirmed:true});
 assert.equal((await c('startNew',{label:'第一轮历史',expectedCurrentHash:current.data.currentHash,confirmed:false})).ok,false);
 assert.equal((await c('startNew',{label:'第一轮历史',expectedCurrentHash:'a'.repeat(64),confirmed:true})).ok,false);
 assert.equal(runtimes.length,1);
 // An exact runtime event carries the previous generation/request ID; an
 // unbound event cannot be forwarded to the renderer.
 const r=await call('engine:start',{...env,instruction:'显式第一次创作',requestId:'first-request'});
 assert.equal(r.ok,true);assert.equal(r.epoch,epoch);assert.equal(r.generation,0);assert.equal(r.projectId,projectId);assert.equal(r.requestId,'first-request');
 const oldRuntime=runtimes.at(-1);const oldTask=oldRuntime.active;
 const started=events.find(e=>e.n==='engine:event'&&e.v.type==='started');assert.equal(started.v.requestId,'first-request');assert.equal(started.v.generation,0);
 assert.equal((await old()).error.code,'chat_busy');
 oldRuntime.active=null;
 ctx.fakeRun(projectId);assert.equal((await old()).error.code,'chat_busy');ctx.clearRun();
 const lease=await call('projects:begin-sync',{...fileEnv,operation:'sync'});assert.equal(lease.ok,true);assert.equal((await old()).error.code,'chat_busy');await call('projects:end-sync',{id:projectId,expectedEpoch:epoch,lockId:lease.data.lockId});
 shareHold=pause();const shareGate=shareHold;const share=call('sharing:list',{projectId,expectedEpoch:epoch});await shareGate.entered;assert.equal((await old()).error.code,'chat_busy');shareGate.release();await share;
 // A failure to confirm exit never modifies chat or creates fake archive.
 drainFail=true;assert.equal((await old()).ok,false);assert.equal((await c('current')).data.currentHash,current.data.currentHash);assert.equal((await c('list')).data.length,0);
 drainFail=false;drain=pause();const held=drain,pending=old();await held.entered;
 await assert.rejects(save([m1]),/会话|检查点|恢复/);
 assert.equal((await call('engine:start',{...env,instruction:'do not send',requestId:'blocked'})).ok,false);
 assert.equal((await call('sharing:list',{projectId,expectedEpoch:epoch})).ok,false);
 assert.equal(fs.readFileSync(path.join(root,'chats.json'),'utf8').includes('第一轮私有文字'),true);
 held.release();const archived=await pending;assert.equal(archived.ok,true);assert.equal(archived.data.fileGeneration,1);assert.equal(archived.data.archive.messageCount,2);assert.equal(archived.data.messageCount,0);
 assert.equal(runtimes.length,1);assert.equal(oldRuntime.closed,true);assert.deepEqual(fs.readFileSync(path.join(root,'meta.json')),metaBefore);assert.equal(fs.readFileSync(path.join(root,'index.html'),'utf8'),'<h1>retain file</h1>');assert.equal(JSON.parse(fs.readFileSync(path.join(root,'chats.json'),'utf8')).length,0);
 // Old renderer writes and old runtime callbacks cannot enter new chat.
 await assert.rejects(save([m1,m2]),/版本|恢复|会话/);
 const prior=events.length;oldRuntime.o.onEvent({type:'chunk',task:oldTask.taskId,projectId,requestId:'first-request',epoch,generation:0,text:'OLD SECRET'});assert.equal(events.length,prior);
 assert.equal((await c('read',{archiveId:archived.data.archive.id})).ok,false);
 const next={...env,expectedGeneration:1};assert.equal((await call('projects:activate',{...fileEnv,expectedGeneration:1})).ok,true);
 const nextGet=await call('projects:get',{id:projectId,expectedEpoch:epoch});assert.equal(nextGet.messages.length,0);assert.equal(nextGet.fileGeneration,1);
 const list=await c('list',next);assert.equal(list.ok,true);assert.equal(list.data.length,1);
 const history=await c('read',{...next,archiveId:list.data[0].id});assert.equal(history.ok,true);assert.deepEqual(JSON.parse(JSON.stringify(history.data.messages)),[m1,m2]);
 assert.equal(runtimes.length,1);const newRun=await call('engine:start',{...next,instruction:'只发这一条新指令',requestId:'second-request'});assert.equal(newRun.ok,true);assert.equal(runtimes.length,2);assert.notEqual(newRun.sessionId,r.sessionId);assert.equal(newRun.generation,1);
 const newest=runtimes.at(-1);const oldCount=events.length;newest.o.onEvent({type:'chunk',projectId,task:'fake',requestId:'first-request',epoch,generation:0,text:'STALE'});assert.equal(events.length,oldCount);
 // Other account and old generation have no access to history.
 await call('auth:logout');userId=8;const b=await call('auth:login',{account:'B',password:'fixture'});const different=await call('projects:create',{title:'B',expectedEpoch:b.session_epoch});await call('projects:activate',{id:different.meta.id,expectedEpoch:b.session_epoch,expectedGeneration:0});
 assert.equal((await c('read',{expectedEpoch:b.session_epoch,expectedGeneration:0,archiveId:archived.data.archive.id})).ok,false);
 assert.equal((await call('chats:read',{projectId:different.meta.id,expectedEpoch:b.session_epoch,expectedGeneration:0,archiveId:archived.data.archive.id})).ok,false);
 // A journal can be found only during a request, e.g. after a previous
 // interrupted process or writer. Recover BEFORE checking the caller's old
 // file generation; do not let old writes reopen the just-cleared transcript.
 async function interruptedHistory(title){
   const p=(await call('projects:create',{title,expectedEpoch:b.session_epoch})).meta.id;
   const fileContext={id:p,expectedEpoch:b.session_epoch,expectedGeneration:0};
   assert.equal((await call('projects:activate',fileContext)).ok,true);
   await call('projects:write',{...fileContext,path:'index.html',content:'unchanged file'});
   const message={role:'user',content:'journal original '+title,at:'2026-12-29T12:00:00Z'};
   const saved=await call('projects:saveMessages',{...fileContext,messages:[message]});
   const script=`
     const fs=require('node:fs'),path=require('node:path');
     const {accountStorage}=require(${JSON.stringify(req.resolve('./account-storage.cjs'))});
     const {startNewChat}=require(${JSON.stringify(req.resolve('./chat-archives.cjs'))});
     const storage=accountStorage(${JSON.stringify(dir)},'https://fixture.invalid',${JSON.stringify(user())},{id:9,status:'active'});
     const rename=fs.renameSync;fs.renameSync=(src,dst,...args)=>{const r=rename(src,dst,...args);if(path.basename(dst)==='.pending')process.exit(72);return r;};
     startNewChat(storage,${JSON.stringify(p)},{label:'遗留归档',expectedCurrentHash:${JSON.stringify(saved.currentHash)}});
   `;
   const crash=spawnSync(process.execPath,['-e',script],{encoding:'utf8'});assert.equal(crash.status,72,crash.stderr);
   const root=path.join((await call('app:info')).paths.projects,p);
   return {p,fileContext,message,root};
 }
 for(const firstOperation of ['save','write','current']){
   const f=await interruptedHistory(firstOperation);
   if(firstOperation==='save')await assert.rejects(call('projects:saveMessages',{...f.fileContext,messages:[{...f.message,content:'stale chat'}]}),/版本|代际/);
   else if(firstOperation==='write')await assert.rejects(call('projects:write',{...f.fileContext,path:'index.html',content:'stale file'}),/版本|代际/);
   else{const stale=await call('chats:current',{projectId:f.p,expectedEpoch:b.session_epoch,expectedGeneration:0});assert.equal(stale.ok,false);}
   const recovered=await call('projects:get',{id:f.p,expectedEpoch:b.session_epoch});
   assert.equal(recovered.fileGeneration,1);assert.equal(recovered.messages.length,0);
   assert.equal(fs.readFileSync(path.join(f.root,'index.html'),'utf8'),'unchanged file');
   assert.equal((await call('projects:activate',{...f.fileContext,expectedGeneration:1})).ok,true);
   const reloaded={projectId:f.p,expectedEpoch:b.session_epoch,expectedGeneration:1};
   const list=await call('chats:list',reloaded);assert.equal(list.ok,true);assert.equal(list.data.length,1);
   const history=await call('chats:read',{...reloaded,archiveId:list.data[0].id});assert.equal(history.data.messages[0].content,f.message.content);
 }
});
