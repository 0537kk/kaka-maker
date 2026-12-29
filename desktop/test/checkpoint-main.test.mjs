import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),req=createRequire(mainPath);
const hash=v=>req('node:crypto').createHash('sha256').update(v).digest('hex');
function hold(){let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);return {entered,ready,enter,release};}
test('真实主进程与 checkpoint core：恢复锁、运行/同步/在途媒体竞态、预览hash、旧gen、聊天云绑定保留、Hermes延迟重启及跨账号',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-checkpoint-ipc-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),protocols=new Map(),runtimes=[],requests=[];
 let userId=7,media=null,drain=null,drainFail=false,cloudHold=null,runFlag=false;
 const user=()=>({id:userId,org_id:9,role:'student',status:'active',capabilities:['class.read','work.read','work.manage','ai.use']});
 class Runtime {
   constructor(o){this.o=o;this.active=null;this.started=false;this.closed=false;runtimes.push(this);}
   async start(){this.started=true;}
   status(){return {state:'ready',ready:true,version:'fixture'};}
   async shutdown(){if(drain){const h=drain;drain=null;h.enter();await h.ready;}if(drainFail)throw Error('无法确认退出');this.closed=true;}
   async submit({projectId}){assert.equal(this.closed,false);this.active={projectId,taskId:'fixture-task'};return {ok:true,taskId:'fixture-task',sessionId:'fixture-new-session'};}
   async interrupt(){this.active=null;return {ok:true};}
 }
 const electron={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle:(n,f)=>protocols.set(n,f)},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const ctx=vm.createContext({require:n=>n==='electron'?electron:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:n==='./media-assets.cjs'?{...req(n),downloadMediaUrl:async()=>{const h=media;if(!h)throw Error('must mock');h.enter();await h.ready;return {mime:'image/png',buffer:Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])};}}:req(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{const p=new URL(url).pathname,b=opts.body?JSON.parse(opts.body):null;requests.push({p,b,method:opts.method});
  if(p==='/api/auth/login')return Response.json({token:'fixture-only-token'});
  if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
  if(p==='/api/auth/logout')return Response.json({ok:true});
  if(p==='/api/org/ai/runtime-config')return Response.json({data:{mode:'demo',models:[],allow_demo_fallback:true}});
  if(p==='/api/org/cloud/works'&&opts.method==='POST'){if(cloudHold){const h=cloudHold;cloudHold=null;h.enter();await h.ready;}return Response.json({data:{id:42,project_id:b.project_id,user_id:userId,org_id:9,can_edit:true,meeting_id:null}},{status:201});}
  if(p==='/api/org/cloud/works/42/revisions'&&opts.method==='POST')return Response.json({data:{id:42,user_id:userId,org_id:9},revision:{number:3}},{status:201});
  return Response.json({error:{code:'forbidden',message:'fixture拒绝'}},{status:403});},
 });
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();registerProjectProtocol();globalThis.fakeRun=(id)=>projectRuns.set("fixture-run",{runId:"fixture-run",projectId:id,epoch:sessionEpoch,final:false});globalThis.clearFakeRun=()=>projectRuns.clear();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 const login=await call('auth:login',{account:'A',password:'fixture'}),epoch=login.session_epoch;
 const created=await call('projects:create',{title:'课堂以外合成作品',expectedEpoch:epoch});const projectId=created.meta.id,env={projectId,expectedEpoch:epoch},fileEnv={id:projectId,expectedEpoch:epoch,expectedGeneration:0};
 assert.equal(created.fileGeneration,0);
 const write=(content,generation=0)=>call('projects:write',{...fileEnv,expectedGeneration:generation,path:'index.html',content});
 const cp=(n,p={})=>call('checkpoints:'+n,{...env,...p});
 assert.equal((await cp('list',{expectedEpoch:undefined})).ok,false);
 await write('old file');
 await call('projects:saveMessages',{...fileEnv,messages:[{role:'user',content:'retain this chat',at:'2026-12-29T12:00:00Z'}]});
 await call('projects:setCloud',{...fileEnv,cloudWorkId:42,cloudRevision:2,cloudPublishedRevision:1,cloudStatus:'published'});
 assert.equal((await cp('create',{label:'x',reason:'pre-restore'})).ok,false);
 const a=await cp('create',{label:'原版'});assert.equal(a.ok,true);const checkpointId=a.data.id;
 const waitFor=()=>cp('preview',{checkpointId});
 await write('new file');
 const preview=await waitFor();assert.equal(preview.ok,true);assert.equal(preview.data.modified,1);
 const restore=(over={})=>cp('restore',{checkpointId,expectedTreeHash:preview.data.currentTreeHash,expectedCheckpointHash:preview.data.checkpointTreeHash,confirmed:true,...over});
 assert.equal((await restore({confirmed:false})).ok,false);
 ctx.fakeRun(projectId);assert.equal((await restore()).error.code,'checkpoint_busy');ctx.clearFakeRun();
 runtimes.at(-1).active={projectId,taskId:'busy'};assert.equal((await restore()).error.code,'checkpoint_busy');runtimes.at(-1).active=null;
 // While a download is in flight, local restoration cannot race its write.
 media=hold();const pendingMedia=call('projects:save-media',{...fileEnv,kind:'image',url:'https://fixture.invalid/image.png'});await media.entered;assert.equal((await restore()).error.code,'checkpoint_busy');media.release();await pendingMedia;media=null;
 const projectDir=path.join((await call('app:info')).paths.projects,projectId);fs.rmSync(path.join(projectDir,'assets'),{recursive:true,force:true});
 // A cloud sync lease pins the exact snapshot. Expiring/finishing it during
 // a network request does not let restore cross the in-flight write.
 let lease=(await call('projects:begin-sync',{...fileEnv,operation:'sync'})).data.lockId;
 const cloud=(p,b,lockId=lease)=>call('cloud:request',{path:p,method:'POST',body:b,projectId,expectedEpoch:epoch,lockId});
 assert.equal((await cloud('/api/org/cloud/works',{project_id:projectId},'invalid')).ok,false);
 const snap=await call('projects:read-snapshot',{...fileEnv,lockId:lease});
 assert.equal((await restore()).error.code,'checkpoint_busy');
 cloudHold=hold();const pendingCloud=cloud('/api/org/cloud/works',{project_id:projectId,title:'synthetic'});
 const held=cloudHold;await held.entered;
 await call('projects:end-sync',{id:projectId,expectedEpoch:epoch,lockId:lease});
 assert.equal((await restore()).error.code,'checkpoint_busy');
 held.release();assert.equal((await pendingCloud).ok,false);
 assert.equal((await cloud('/api/org/cloud/works/42/revisions',{files:snap},lease)).ok,false);
 // Preview must be re-approved if a file changed before the restore.
 await write('different file');assert.equal((await restore()).error.code,'checkpoint_conflict');
 await write('new file');
 drainFail=true;assert.equal((await restore()).ok,false);assert.equal((await call('projects:read',{id:projectId,path:'index.html'})).content,'new file');
 drainFail=false;drain=hold();const priorCount=runtimes.length,prior=drain;const pending=restore();await prior.entered;
 await assert.rejects(write('should not write'),/恢复|检查点/);
 assert.equal((await call('engine:start',{projectId,expectedEpoch:epoch,expectedGeneration:0,instruction:'fixture'})).ok,false);
 assert.equal((await call('projects:begin-sync',{...fileEnv})).ok,false);
 prior.release();const restored=await pending;assert.equal(restored.ok,true);assert.equal(restored.data.fileGeneration,1);assert.equal(restored.data.backup.reason,'pre-restore');
 assert.equal(runtimes.length,priorCount);assert.equal((await call('projects:read',{id:projectId,path:'index.html'})).content,'old file');
 const after=await call('projects:get',{id:projectId,expectedEpoch:epoch});assert.equal(after.fileGeneration,1);assert.equal(after.meta.cloudWorkId,42);assert.equal(after.meta.cloudRevision,2);assert.equal(after.meta.cloudPublishedRevision,1);assert.equal(after.messages[0].content,'retain this chat');
 const backup=await cp('preview',{checkpointId:restored.data.backup.id});assert.equal(backup.ok,true);assert.equal(backup.data.modified,1);
 await assert.rejects(write('stale',0),/版本|恢复|检查点/);
 await assert.rejects(call('projects:write',{id:projectId,path:'index.html',content:'no generation'}),/版本|恢复|检查点/);
 assert.equal((await call('engine:start',{projectId,expectedEpoch:epoch,expectedGeneration:0,instruction:'stale'})).ok,false);
 assert.equal(runtimes.length,priorCount);
 const fresh=await call('engine:start',{projectId,expectedEpoch:epoch,expectedGeneration:1,instruction:'explicit new creative task'});assert.equal(fresh.ok,true);assert.equal(runtimes.length,priorCount+1);assert.equal(fresh.sessionId,'fixture-new-session');
 await call('engine:cancel',{taskId:fresh.taskId,expectedEpoch:epoch});
 await write('edited after restore',1);
 // Old actor epoch cannot access checkpoint IDs or write in the new account.
 await call('auth:logout');userId=8;const second=await call('auth:login',{account:'B',password:'fixture'});
 assert.equal((await cp('list',{expectedEpoch:second.session_epoch})).ok,false);assert.equal((await cp('restore',{checkpointId,expectedEpoch:second.session_epoch,expectedTreeHash:preview.data.currentTreeHash,expectedCheckpointHash:preview.data.checkpointTreeHash,confirmed:true})).ok,false);
 assert.equal(fs.readFileSync(path.join(projectDir,'index.html'),'utf8'),'edited after restore');
});
