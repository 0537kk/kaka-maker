
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

test('主进程真实 IPC / kaka:// 处理器由已验证会话门禁，撤销时停止旧任务',async(t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-desktop-rbac-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const handlers=new Map(),protocols=new Map(),events=[],signals=[],opened=[];
  let mediaDelay=null;
  let serverMode='good',requests=[],defer=null;
  const runtimes=[];
  class FakeRuntime {
    constructor(opts){this.opts=opts;this.active=null;this.stopped=false;runtimes.push(this);}
    async start(){this.opts.onEvent({type:'gateway',state:'ready'});}
    async shutdown(){this.stopped=true;this.opts.onEvent({type:'chunk',text:'old-shutdown-event'});}
    status(){return {state:'ready',ready:true,version:'0.18.21'};}
    async interrupt(id){this.interrupted=id;this.active=null;return {ok:true};}
  }
  const org={id:9,name:'测试机构',status:'active'};
  const user={id:10,role:'teacher',status:'active',org_id:9,capabilities:['work.read','work.manage','ai.use','class.read']};
  let role='teacher';
  const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url));
  const localRequire=createRequire(mainPath);
  const stub={
    app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1.0.0'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},
    ipcMain:{handle:(n,f)=>handlers.set(n,f)}, protocol:{registerSchemesAsPrivileged(){},handle:(n,f)=>protocols.set(n,f)},
    safeStorage:{isEncryptionAvailable(){return false;}}, shell:{openPath:async(p)=>{opened.push(p);return '';}}
  };
  const ctx=vm.createContext({
    require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:FakeRuntime}:n==='./media-assets.cjs'?{...localRequire(n),downloadMediaUrl:async()=>{const d=mediaDelay;if(!d)throw Error('unexpected media download');d.enter();await d.ready;return {mime:'image/png',buffer:Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])};}}:localRequire(n),__dirname:path.dirname(mainPath),__filename:mainPath,
    process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_PYTHON:process.execPath},platform:process.platform,resourcesPath:dir},
    console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
    fetch:async(url,opts)=>{
      const p=new URL(url).pathname; requests.push({p,method:opts.method,auth:opts.headers.Authorization});
      if(defer&&p===defer.path){const d=defer;defer=null;d.enter();await d.ready;return d.response;}
      if(p==='/api/auth/login')return Response.json({token:'fixture-test-token',user:{...user,role}});
      if(p==='/api/auth/me'){
        if(serverMode==='denied')return Response.json({error:{code:'org_disabled',message:'机构已停用'}},{status:403});
        if(serverMode==='network')throw new Error('fixture offline');
        const u=role==='platform_admin'?{...user,role,org_id:null,capabilities:['course.read','work.read']}:user;
        return Response.json({user:u,org:role==='platform_admin'?null:org,capabilities:u.capabilities});
      }
      if(p==='/api/auth/logout')return Response.json({ok:true});
      if(p==='/api/org/ai/runtime-config')return Response.json({data:{mode:'demo',default_model:'kaka-local',models:[{id:'kaka-local',provider:'local',demo:true}],allow_demo_fallback:true}});
      return Response.json({error:{code:serverMode==='denied'?'account_disabled':'forbidden',message:'拒绝访问'}},{status:403});
    },
  });
  const src=fs.readFileSync(mainPath,'utf8');
  vm.runInContext(src+`\n
    userData=${JSON.stringify(dir)}; projectsRoot=path.join(userData,'projects');fs.mkdirSync(projectsRoot);
    mainWindow={webContents:{send:(n,v)=>captureEvent(n,v)}};
    registerIpc();registerProjectProtocol();
    globalThis.addFakeRun=(child)=>{projectRuns.set('old-run',{runId:'old-run',projectId:'fake-project',child,epoch:sessionEpoch,final:false});};
    globalThis.testSignedIn=()=>signedIn('work.manage');
  `,Object.assign(ctx,{captureEvent:(n,v)=>events.push({n,v})}),{filename:mainPath});
  const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
  const gate=async()=>{
    const all=['list','create','get','rename','delete','files','delete-file','read','write','save-media','mkdir','saveMessages','setCloud','read-snapshot'];
    for(const n of all)await assert.rejects(call('projects:'+n,{}),/没有本机作品访问权限/,n);
    for(const n of ['activate','run-file','run-input','stop-run'])assert.equal((await call('projects:'+n,{})).ok,false,n);
    assert.equal((await call('app:open-projects-dir')).ok,false);
    assert.equal((await call('app:show-item','projects')).ok,false);
    const denied=await protocols.get('kaka')({url:'kaka://fake/index.html',headers:new Headers(),method:'GET'});
    assert.equal(denied.status,403);
  };
  fs.mkdirSync(path.join(dir,'projects','p-legacy'));fs.writeFileSync(path.join(dir,'projects','p-legacy','index.html'),'untouched legacy');
  await gate();assert.equal((await call('app:info')).paths.projects,null);assert.equal((await call('app:info')).legacy_projects_pending,true);
  serverMode='network';
  assert.equal((await call('auth:login',{account:'test',password:'test'})).ok,false);
  await gate();
  serverMode='good';role='platform_admin';
  assert.equal((await call('auth:login',{account:'test',password:'test'})).ok,true);
  await gate();assert.equal((await call('app:info')).paths.projects,null);assert.equal((await call('cloud:request',{method:'GET',path:'/api/admin/orgs'})).status,403);
  role='teacher';
  assert.equal((await call('auth:login',{account:'test',password:'test'})).ok,true);
  assert.equal(ctx.testSignedIn(),true);
  const created=await call('projects:create',{title:'合成作品'});
  await call('projects:write',{id:created.meta.id,path:'index.html',content:'test preview'});
  assert.equal((await call('projects:get',{id:created.meta.id})).meta.title,'合成作品');
  const preview=await protocols.get('kaka')({url:`kaka://${created.meta.id}/index.html`,headers:new Headers(),method:'GET'});
  assert.equal(preview.status,200);assert.equal(await preview.text(),'test preview');
  const homeA=(await call('app:info')).paths.projects,accountA=path.dirname(homeA);
  assert.match(homeA,/accounts\/[0-9a-f]{64}\/org-9\/user-10\/projects$/);
  assert.equal(runtimes.at(-1).opts.userData,path.join(accountA,'hermes-runtime'));
  assert.notEqual(homeA,path.join(dir,'projects'));
  assert.equal(fs.readFileSync(path.join(dir,'projects','p-legacy','index.html'),'utf8'),'untouched legacy');
  // A 的媒体请求在途中切换 B：旧会话无法保存到任一新目录。
  let enterMedia,finishMedia;const initialMedia=new Promise(r=>enterMedia=r),finishMediaPromise=new Promise(r=>finishMedia=r);
  mediaDelay={enter:enterMedia,ready:finishMediaPromise};
  const pendingMedia=call('projects:save-media',{id:created.meta.id,kind:'image',url:'https://fixture.invalid/test.png'});
  const cancelledMedia=assert.rejects(pendingMedia,/会话已变更/);
  await initialMedia;
  user.id=11;
  const loginB=await call('auth:login',{account:'B',password:'test'});assert.equal(loginB.ok,true);
  finishMedia();await cancelledMedia;mediaDelay=null;
  const homeB=(await call('app:info')).paths.projects,accountB=path.dirname(homeB);
  assert.notEqual(homeA,homeB);assert.equal(runtimes.at(-1).opts.userData,path.join(accountB,'hermes-runtime'));
  assert.equal((await call('projects:list')).length,0);
  for(const handler of ['get','read','write','delete'])await assert.rejects(call('projects:'+handler,{id:created.meta.id,path:'index.html',content:'bad'}),/项目不存在/);
  assert.equal((await protocols.get('kaka')({url:'kaka://'+created.meta.id+'/index.html',headers:new Headers(),method:'GET'})).status,404);
  assert.equal((await call('app:open-projects-dir')).ok,true);assert.equal(opened.at(-1),homeB);
  assert.equal((await call('app:show-item','projects')).ok,true);assert.equal(opened.at(-1),homeB);
  const projectB=await call('projects:create',{title:'B'}),bDir=path.join(homeB,projectB.meta.id),aDir=path.join(homeA,created.meta.id);
  fs.symlinkSync(aDir,path.join(homeB,'p-linked'));fs.symlinkSync(path.join(aDir,'index.html'),path.join(bDir,'linked.html'));fs.symlinkSync(aDir,path.join(bDir,'subdir'));fs.symlinkSync(aDir,path.join(bDir,'assets'));
  await assert.rejects(call('projects:get',{id:'p-linked'}),/链接/);
  await assert.rejects(call('projects:read',{id:projectB.meta.id,path:'linked.html'}),/链接/);
  await assert.rejects(call('projects:write',{id:projectB.meta.id,path:'subdir/index.html',content:'bad'}),/链接/);
  await assert.rejects(call('projects:save-media',{id:projectB.meta.id,kind:'image',url:'data:image/png;base64,iVBORw0KGgo='}),/链接/);
  assert.equal((await protocols.get('kaka')({url:'kaka://'+projectB.meta.id+'/linked.html',headers:new Headers(),method:'GET'})).status,404);
  await assert.rejects(call('projects:read-snapshot',{id:projectB.meta.id}),/链接/); // no partial or misleading snapshot
  fs.unlinkSync(path.join(bDir,'assets'));fs.unlinkSync(path.join(bDir,'linked.html'));fs.unlinkSync(path.join(bDir,'subdir'));
  await call('projects:write',{id:projectB.meta.id,path:'safe.py',content:'print(1)'});
  const runtimeB=path.join(accountB,'hermes-runtime'),heldRuntime=runtimeB+'-held';
  const runB={id:projectB.meta.id,expectedEpoch:loginB.session_epoch,expectedGeneration:0};
  assert.equal((await call('projects:activate',runB)).ok,true);
  const sourceB=await call('projects:read',{...runB,path:'safe.py'});
  fs.renameSync(runtimeB,heldRuntime);fs.symlinkSync(path.join(accountA,'hermes-runtime'),runtimeB);
  try{const denial=await call('projects:run-file',{...runB,path:'safe.py',runId:'linked-home-test',expectedSourceHash:sourceB.sourceHash});assert.equal(denial.ok,false);assert.match(denial.error,/链接/);}finally{fs.unlinkSync(runtimeB);fs.renameSync(heldRuntime,runtimeB);}
  await call('projects:write',{id:projectB.meta.id,path:'index.html',content:'B file'});
  await call('projects:delete-file',{id:projectB.meta.id,path:'index.html'});
  assert.equal(fs.readdirSync(path.join(accountB,'trash','files')).length,1);assert.equal(fs.existsSync(path.join(accountA,'trash','files')),false);
  user.org_id=19;org.id=19;
  assert.equal((await call('auth:login',{account:'B-other-org',password:'test'})).ok,true);
  assert.notEqual((await call('app:info')).paths.projects,homeB);assert.equal((await call('projects:list')).length,0);
  user.id=10;user.org_id=9;org.id=9;
  assert.equal((await call('auth:login',{account:'A',password:'test'})).ok,true);
  assert.equal((await call('app:info')).paths.projects,homeA);
  assert.equal((await call('projects:read',{id:created.meta.id,path:'index.html'})).content,'test preview');
  assert.equal(fs.existsSync(path.join(aDir,'assets')),false);
  const normal=await call('cloud:request',{method:'GET',path:'/api/org/private'});
  assert.equal(normal.status,403); assert.equal(ctx.testSignedIn(),true);assert.equal(events.filter(e=>e.n==='auth:invalidated').length,0);
  // 同一个本地模型也必须在切换账号/会话后重建，旧 runtime 的所有回调丢弃。
  const prior=runtimes.at(-1);
  const beforeSwitch=events.length;
  assert.equal((await call('auth:login',{account:'test2',password:'test'})).ok,true);
  assert.ok(prior.stopped);assert.notEqual(runtimes.at(-1),prior);
  prior.opts.onEvent({type:'chunk',text:'old-private-context'});
  assert.ok(!events.slice(beforeSwitch).some(e=>e.v?.text==='old-private-context'||e.v?.text==='old-shutdown-event'));
  const nowRuntime=runtimes.at(-1);
  nowRuntime.active={taskId:'current-task'};
  assert.equal((await call('engine:cancel',{})).ignored,true);
  assert.equal((await call('engine:cancel',{taskId:'old-task'})).ignored,true);
  assert.equal(nowRuntime.active.taskId,'current-task');
  assert.equal((await call('engine:cancel',{taskId:'current-task'})).ok,true);
  // 旧云端响应即使成功也不能在新登录后返回数据。
  function hold(path,response){
    let enter,release;
    const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);
    defer={path,response,enter,ready};
    return {entered,release};
  }
  const old=hold('/api/org/slow',Response.json({data:{secret:'old-account-only'}}));
  const oldRequest=call('cloud:request',{method:'GET',path:'/api/org/slow'});
  await old.entered;
  assert.equal((await call('auth:login',{account:'test3',password:'test'})).ok,true);
  old.release();const stale=await oldRequest;
  assert.equal(stale.error.code,'session_changed');assert.equal(stale.data,undefined);
  // 旧 logout HTTP 仍在等待时新登录，不允许完成旧请求后清除新身份。
  const log=hold('/api/auth/logout',Response.json({ok:true}));
  const loggingOut=call('auth:logout');
  await log.entered;assert.equal(ctx.testSignedIn(),false);await gate();assert.equal((await call('app:info')).paths.projects,null);
  const beforeLogin=requests.filter(x=>x.p==='/api/auth/login').length;
  const newLogin=call('auth:login',{account:'test4',password:'test'});
  await new Promise(r=>setTimeout(r,5));assert.equal(requests.filter(x=>x.p==='/api/auth/login').length,beforeLogin,'wait for old global logout before sending new credentials');
  log.release();assert.equal((await loggingOut).ok,true);assert.equal((await newLogin).ok,true);assert.equal(ctx.testSignedIn(),true);
  // 两个登录并发时只保留最后一次操作。
  const slowLogin=hold('/api/auth/login',Response.json({token:'old-fixture-token',user}));
  const firstLogin=call('auth:login',{account:'old',password:'test'});
  await slowLogin.entered;
  assert.equal((await call('auth:login',{account:'new',password:'test'})).ok,true);
  slowLogin.release();assert.equal((await firstLogin).error.code,'session_changed');assert.equal(ctx.testSignedIn(),true);
  ctx.addFakeRun({kill:sig=>signals.push(sig)});
  serverMode='denied';
  assert.equal((await call('cloud:request',{method:'GET',path:'/api/org/private'})).status,403);
  assert.equal(ctx.testSignedIn(),false);assert.ok(signals.includes('SIGTERM'));
  assert.ok(events.some(e=>e.n==='auth:invalidated'));await gate();assert.equal((await call('app:info')).paths.projects,null);assert.equal(fs.readFileSync(path.join(dir,'projects','p-legacy','index.html'),'utf8'),'untouched legacy');
});

test('legacy family capabilities are not projected into desktop sessions; ordinary protection/inbox remain',()=>{
 const {capabilitiesFromMe}=createRequire(import.meta.url)('../electron/session-policy.cjs');
 const caps=['guardian.read','guardian.manage','student_protection.read','notify.manage','work.read'];
 assert.deepEqual(capabilitiesFromMe({capabilities:caps,user:{capabilities:caps}}),['student_protection.read','notify.manage','work.read']);
});
