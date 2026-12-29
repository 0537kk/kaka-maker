import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import vm from 'node:vm';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath);
test('native 429 parsing: only validated Retry-After; same session and no automatic retry',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-rate-limit-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const handlers=new Map(),requests=[],events=[];
 const user={id:1,org_id:2,role:'teacher',status:'active',capabilities:['course.read','work.read','work.manage']};
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return'1.0.0'},getPath(){return dir},whenReady(){return{then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false}},shell:{openPath:async()=>''}};
 class RuntimeStub{constructor(o){this.o=o;this.active=null;}async start(){}async shutdown(){}async interrupt(){return {ok:true};}status(){return {state:'ready',ready:true};}}
 let retry='12';const ctx=vm.createContext({require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:RuntimeStub}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,captureEvent:(n,v)=>events.push({n,v}),fetch:async(url,o)=>{const p=new URL(url).pathname;requests.push({p,method:o.method});if(p==='/api/auth/login')return Response.json({token:'synthetic-token-only-for-test'});if(p==='/api/auth/me')return Response.json({user,org:{id:2,status:'active'},capabilities:user.capabilities});if(p==='/api/org/courses')return Response.json({error:{code:'org_rate_limited',message:'mock'}},{status:429,headers:{'Retry-After':retry}});return Response.json({error:{code:'forbidden',message:'mock'}},{status:403});}});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+`\nuserData=${JSON.stringify(dir)};mainWindow={webContents:{send:(n,v)=>captureEvent(n,v)}};registerIpc();`,ctx,{filename:mainPath});const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));const a=await call('auth:login',{account:'fixture',password:'fixture'});assert.equal(a.ok,true);
 const result=await call('cloud:request',{method:'GET',path:'/api/org/courses',expectedEpoch:a.session_epoch});assert.equal(result.status,429);assert.equal(result.error.code,'org_rate_limited');assert.equal(result.retry_after,12);assert.match(result.error.message,/12 秒/);assert.equal(requests.filter(r=>r.p==='/api/org/courses').length,1);assert.equal(events.filter(e=>e.n==='auth:invalidated').length,0);assert.equal((await call('auth:me')).ok,true);
 retry='wrong';const next=await call('cloud:request',{method:'GET',path:'/api/org/courses',expectedEpoch:a.session_epoch});assert.equal('retry_after'in next,false);assert.match(next.error.message,/稍后手动重试/);assert.equal(events.filter(e=>e.n==='auth:invalidated').length,0);
});
test('Hermes local gateway preserves bounded structured org-rate limit error code; not model output or invented timer',()=>{
 const {HermesRuntime}=require('./hermes-runtime.cjs');const seen=[];const rt=new HermesRuntime({userData:'/tmp/fixture-unused-rate',onEvent:x=>seen.push(x)});
 rt.active={taskId:'a',projectId:'p',sessionId:'s',context:{epoch:1,generation:0},liveText:''};
 rt._onGatewayEvent({type:'error',session_id:'s',payload:{code:'org_rate_limited',status:429,retry_after:8,message:'mock'}});
 const e=seen.at(-1);assert.equal(e.code,'org_rate_limited');assert.equal(e.retry_after,8);assert.match(e.message,/8 秒/);
 rt.active={taskId:'a2',projectId:'p',sessionId:'s',context:{epoch:1,generation:0},liveText:''};rt._onGatewayEvent({type:'error',session_id:'s',payload:{code:'upstream_error',message:'ordinary'}});assert.equal(seen.at(-1).code,undefined);
 rt.active={taskId:'a3',projectId:'p',sessionId:'s',context:{epoch:1,generation:0},liveText:''};
 rt._onGatewayEvent({type:'error',session_id:'s',payload:{message:"Error code: 429 - {'error':{'code':'org_rate_limited','message':'本机构该范围访问频率已达上限，请等待 9 秒后重试'}}"}});
 assert.equal(seen.at(-1).code,'org_rate_limited');assert.equal(seen.at(-1).retry_after,9);assert.match(seen.at(-1).message,/9 秒/);

});
