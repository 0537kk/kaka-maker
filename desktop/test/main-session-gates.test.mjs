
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
  const handlers=new Map(),protocols=new Map(),events=[],signals=[];
  let serverMode='good',requests=[],defer=null;
  const runtimes=[];
  class FakeRuntime {
    constructor(opts){this.opts=opts;this.active=null;this.stopped=false;runtimes.push(this);}
    async start(){this.opts.onEvent({type:'gateway',state:'ready'});}
    async shutdown(){this.stopped=true;this.opts.onEvent({type:'chunk',text:'old-shutdown-event'});}
    async interrupt(id){this.interrupted=id;this.active=null;return {ok:true};}
  }
  const org={id:9,name:'测试机构',status:'active'};
  const user={id:10,role:'student',status:'active',org_id:9,capabilities:['work.read','work.manage','ai.use','class.read']};
  let role='student';
  const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url));
  const localRequire=createRequire(mainPath);
  const stub={
    app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1.0.0'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},
    ipcMain:{handle:(n,f)=>handlers.set(n,f)}, protocol:{registerSchemesAsPrivileged(){},handle:(n,f)=>protocols.set(n,f)},
    safeStorage:{isEncryptionAvailable(){return false;}}, shell:{openPath:async()=>''},
  };
  const ctx=vm.createContext({
    require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:FakeRuntime}:localRequire(n),__dirname:path.dirname(mainPath),__filename:mainPath,
    process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1'},platform:process.platform,resourcesPath:dir},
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
    const all=['list','create','get','rename','delete','files','delete-file','run-file','run-input','stop-run','read','write','save-media','mkdir','saveMessages','setCloud','read-snapshot'];
    for(const n of all)await assert.rejects(call('projects:'+n,{}),/没有本机作品访问权限/,n);
    assert.equal((await call('app:open-projects-dir')).ok,false);
    assert.equal((await call('app:show-item','projects')).ok,false);
    const denied=await protocols.get('kaka')({url:'kaka://fake/index.html',headers:new Headers(),method:'GET'});
    assert.equal(denied.status,403);
  };
  await gate();
  serverMode='network';
  assert.equal((await call('auth:login',{account:'test',password:'test'})).ok,false);
  await gate();
  serverMode='good';role='platform_admin';
  assert.equal((await call('auth:login',{account:'test',password:'test'})).ok,true);
  await gate();assert.equal((await call('cloud:request',{method:'GET',path:'/api/admin/orgs'})).status,403);
  role='student';
  assert.equal((await call('auth:login',{account:'test',password:'test'})).ok,true);
  assert.equal(ctx.testSignedIn(),true);
  const created=await call('projects:create',{title:'合成作品'});
  await call('projects:write',{id:created.meta.id,path:'index.html',content:'test preview'});
  assert.equal((await call('projects:get',{id:created.meta.id})).meta.title,'合成作品');
  const preview=await protocols.get('kaka')({url:`kaka://${created.meta.id}/index.html`,headers:new Headers(),method:'GET'});
  assert.equal(preview.status,200);assert.equal(await preview.text(),'test preview');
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
  await log.entered;assert.equal(ctx.testSignedIn(),false);await gate();
  assert.equal((await call('auth:login',{account:'test4',password:'test'})).ok,true);
  log.release();assert.equal((await loggingOut).ok,true);assert.equal(ctx.testSignedIn(),true);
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
  assert.ok(events.some(e=>e.n==='auth:invalidated'));await gate();
});
