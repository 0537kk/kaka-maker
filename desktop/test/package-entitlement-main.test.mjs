import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import vm from 'node:vm';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath);
const shared={status:'shared',package_id:null,package_expires_at:null,allowed_models:null,code:null,message:null,blocked_models:[],local_demo_allowed:true,server_demo_allowed:true};
const restricted={status:'active',package_id:3,package_expires_at:'2099-01-31',allowed_models:['kaka-alt'],code:null,message:null,blocked_models:[{id:'kaka-chat',code:'package_model_not_allowed',message:'mock'}],local_demo_allowed:true,server_demo_allowed:false};
const expired={...restricted,status:'expired',package_expires_at:'2020-01-31',code:'package_expired',message:'mock',blocked_models:[{id:'kaka-chat',code:'package_expired',message:'mock'},{id:'kaka-alt',code:'package_expired',message:'mock'}]};
const real={mode:'deepseek',configured_default_model:'kaka-chat',default_model:'kaka-chat',gateway_path:'/api/org/ai/hermes/v1',models:[{id:'kaka-chat',provider:'deepseek',upstream_model:'deepseek-chat',demo:false},{id:'kaka-alt',provider:'deepseek',upstream_model:'fixture-alt',demo:false}],allow_demo_fallback:false};
test('strict package entitlement DTO rejects missing and inconsistent data, never uses local demo to satisfy paid entitlement',()=>{
 const {normalizePackageEntitlement,packageModelProblem}=require('./package-entitlement.cjs');
 const p=normalizePackageEntitlement({...shared,private_id:'bad'});assert.equal(p.status,'shared');assert.equal(Object.hasOwn(p,'private_id'),false);assert.equal(packageModelProblem(p,'kaka-chat'),null);
 const r=normalizePackageEntitlement(restricted);assert.equal(packageModelProblem(r,'kaka-chat').code,'package_model_not_allowed');assert.equal(packageModelProblem(r,'kaka-alt'),null);
 assert.equal(packageModelProblem(normalizePackageEntitlement(expired),'kaka-alt').code,'package_expired');
 for(const invalid of [undefined,{}, {...shared,local_demo_allowed:false},{...shared,allowed_models:[]},{...restricted,package_expires_at:null},{...restricted,allowed_models:['kaka-local']}])assert.equal(packageModelProblem(normalizePackageEntitlement(invalid),'kaka-chat').code,'package_entitlement_unverified');
});
test('真实主进程VM：非学生套餐动态撤销阻止指定付费，不切另一真实或演示，不登出；主动续期重选或本机可用',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-package-rights-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),runtimes=[],submits=[],requests=[],events=[];let policy=shared,oldService=false;
 const user=()=>({id:10,org_id:9,role:'teacher',status:'active',capabilities:['work.read','work.manage','ai.use','meeting.read','class.read']});
 class Runtime{constructor(o){this.opts=o;this.active=null;this.stopped=false;runtimes.push(this);}async start(){this.opts.onEvent({type:'gateway',state:'ready'});}async shutdown(){this.stopped=true;}status(){return{state:'ready',ready:true,version:'fixture'};}async interrupt(){this.active=null;return{ok:true};}async submit(o){assert.ok(!this.stopped&&o.shouldContinue());submits.push(this.opts.modelConfig);return {ok:true,taskId:'fixture'};}}
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return'1.0.0'},getPath(){return dir},whenReady(){return{then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false}},shell:{openPath:async()=>''}};
 const ctx=vm.createContext({require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,captureEvent:(n,v)=>events.push({n,v}),fetch:async(url,o)=>{const p=new URL(url).pathname;requests.push({p,method:o.method,body:o.body});if(p==='/api/auth/login')return Response.json({token:'synthetic-token-long-for-tests'});if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});if(p==='/api/auth/logout')return Response.json({ok:true});if(p==='/api/org/ai/runtime-config'){
   const raw=policy.status==='shared'?real:{...real,default_model:null,models:policy.status==='active'?real.models.slice(1):[],upstream_model:null};
   return Response.json({data:{...raw,...(oldService?{}:{package_entitlement:policy})}});
 }if(p==='/api/org/ai/image-generate')return Response.json({data:{url:'fixture'}});return Response.json({error:{code:'forbidden',message:'synthetic'}},{status:403});}});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+`\nuserData=${JSON.stringify(dir)};mainWindow={webContents:{send:(n,v)=>captureEvent(n,v)}};registerIpc();`,ctx,{filename:mainPath});const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 const a=await call('auth:login',{account:'A',password:'fixture'});assert.equal(a.ok,true);assert.equal((await call('engine:status')).model,'kaka-chat');
 const p=await call('projects:create',{title:'fixture'}),id=p.meta.id;await call('projects:write',{id,path:'index.html',content:'local'});
 assert.equal((await call('engine:start',{projectId:id,instruction:'paid'})).ok,true);assert.equal(submits.at(-1).id,'kaka-chat');
 const before=submits.length;policy=restricted;let denied=await call('engine:start',{projectId:id,instruction:'must not send'});assert.equal(denied.code,'package_model_not_allowed');assert.equal(submits.length,before);
 let st=await call('engine:status');assert.equal(st.model,'kaka-chat');assert.equal(st.modelUnavailable,true);assert.equal(st.demo,false);assert.ok(!st.models.some(m=>m.id==='kaka-alt'));assert.ok(st.models.some(m=>m.id==='kaka-local'));
 assert.equal((await call('engine:set-model',{modelId:'kaka-alt'})).ok,false);
 policy=shared;assert.equal((await call('engine:refresh-models')).status.modelUnavailable,true);
 assert.equal((await call('engine:set-model',{modelId:'kaka-chat'})).ok,true);assert.equal((await call('engine:start',{projectId:id,instruction:'selected explicitly'})).ok,true);
 policy=expired;const mediaBefore=requests.filter(r=>r.p==='/api/org/ai/image-generate').length;denied=await call('cloud:request',{method:'POST',path:'/api/org/ai/image-generate',projectId:id,expectedEpoch:a.session_epoch,body:{prompt:'no paid',model:'kaka-image'}});
 assert.equal(denied.error.code,'package_expired');assert.equal(requests.filter(r=>r.p==='/api/org/ai/image-generate').length,mediaBefore);
 denied=await call('engine:start',{projectId:id,instruction:'expired'});assert.equal(denied.code,'package_expired');assert.equal((await call('engine:status')).model,'kaka-chat');assert.equal(events.filter(e=>e.n==='auth:invalidated').length,0);
 assert.equal((await call('projects:get',{id})).meta.id,id);
 assert.equal((await call('engine:set-model',{modelId:'kaka-local'})).ok,true);assert.equal((await call('engine:start',{projectId:id,instruction:'offline explicit'})).ok,true);assert.equal(submits.at(-1).id,'kaka-local');
 policy=shared;assert.equal((await call('engine:refresh-models')).ok,true);assert.equal((await call('engine:status')).model,'kaka-local');
 assert.equal((await call('engine:set-model',{modelId:'kaka-chat'})).ok,true);oldService=true;denied=await call('engine:start',{projectId:id,instruction:'unverified old server'});assert.equal(denied.code,'package_entitlement_unverified');assert.equal((await call('engine:status')).model,'kaka-chat');assert.equal((await call('engine:set-model',{modelId:'kaka-local'})).ok,true);
 assert.equal((await call('engine:start',{projectId:id,instruction:'old server local only'})).ok,true);assert.equal(submits.at(-1).id,'kaka-local');
});
