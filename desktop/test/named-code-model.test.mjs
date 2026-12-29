import {syntheticSharedPackage} from './fixtures/package-entitlement.mjs';
import {syntheticGrant} from './fixtures/student-grant.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath);
const TOKEN='fixture-code-session-token-not-real-123456789';
const named={id:'kaka-code',label:'kaka-code · fixture coder',modality:'code',provider:'doubao',provider_label:'豆包',upstream_model:'namespace/code-v2.1',demo:false,gateway_path:'/api/org/ai/hermes/models/kaka-code/v1',meeting_gateway_path:'/api/org/ai/hermes/models/kaka-code/meetings/:meetingId/v1',supports_thinking:false,reasoning_efforts:[],description:'fixture code'};
const demo={mode:'demo',default_model:'kaka-local',models:[{id:'kaka-local',provider:'local',demo:true}],allow_demo_fallback:true,named_models:[named]};
const legacy={mode:'deepseek',default_model:'kaka-chat',gateway_path:'/api/org/ai/hermes/v1',models:[{id:'kaka-chat',label:'fixture chat',provider:'deepseek',upstream_model:'deepseek-chat'}],allow_demo_fallback:true,named_models:[named]};
test('named model upstream identifier and Hermes YAML: namespace/model allowed, unsafe or malformed code never becomes demo',()=>{
 const {validUpstreamModelId,namedGatewayPath}=require('./named-model.cjs');
 assert.ok(validUpstreamModelId('namespace/model-v2.1'));
 for(const v of ['../unsafe','a/../b','/absolute','a//b','a/','a\\b','a/"inject','a/../../b','a/%2e%2e','a\nb','a'.repeat(129)])assert.equal(validUpstreamModelId(v),false,v);
 assert.equal(namedGatewayPath('kaka-code',33),'/api/org/ai/hermes/models/kaka-code/meetings/33/v1');
 const {HermesRuntime}=require('./hermes-runtime.cjs');
 const cfg={mode:'doubao',provider:'doubao',id:'kaka-code',upstreamModel:'namespace/code-v2.1',gatewayBaseUrl:'http://127.0.0.1:8787'+named.gateway_path,token:TOKEN,named:true};
 const rt=new HermesRuntime({userData:'/tmp/fixture-code-unused',modelConfig:cfg});
 const model=rt._modelProfile();assert.equal(model.demo,false);assert.equal(model.upstreamModel,'namespace/code-v2.1');
 const yaml=rt._renderConfig(model);assert.match(yaml,/default: "namespace\/code-v2.1"/);assert.match(yaml,/models\/kaka-code\/v1/);assert.ok(!yaml.includes(TOKEN));
 for(const c of [{...cfg,upstreamModel:'a/../b'},{...cfg,token:'short'},{...cfg,gatewayBaseUrl:'http://fixture.invalid/api/org/ai/hermes/v1'}]){
   const invalid=new HermesRuntime({userData:'/tmp/fixture-code-invalid',modelConfig:c})._modelProfile();
   assert.equal(invalid.demo,false);assert.equal(invalid.unavailable,true);assert.equal(invalid.model,'kaka-code');
 }
});
test('真实主进程VM: demo仍是默认，显式code独立provider和课堂route，停用/失联不fallback，帐号及选择隔离',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-named-code-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),runtimes=[],submits=[],requests=[];
 let raw=demo,failConfig=false,userId=7;
 const user=()=>({id:userId,org_id:9,role:'student',status:'active',capabilities:['class.read','meeting.read','work.read','work.manage','ai.use']});
 class FakeRuntime {
   constructor(opts){this.opts=opts;this.active=null;this.stopped=false;runtimes.push(this);}
   async start(){assert.notEqual(this.opts.modelConfig.unavailable,true);this.opts.onEvent({type:'gateway',state:'ready'});}
   async shutdown(){this.stopped=true;}
   status(){return {ready:true,state:'ready',version:'fixture'};}
   async submit({projectId,shouldContinue}){assert.ok(!this.stopped);assert.notEqual(shouldContinue?.(),false);submits.push({projectId,config:this.opts.modelConfig});return {ok:true,taskId:'fixture-task'};}
   async interrupt(){this.active=null;return {ok:true};}
 }
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1.0.0'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const ctx=vm.createContext({require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:FakeRuntime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,
 process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{
   const p=new URL(url).pathname;requests.push({p,method:opts.method});
   if(p==='/api/auth/login')return Response.json({token:TOKEN});
   if(p==='/api/org/student-protection/me')return Response.json({data:syntheticGrant()});
   if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
   if(p==='/api/auth/logout')return Response.json({ok:true});
   if(p==='/api/org/ai/runtime-config'){if(failConfig)throw Error('fixture offline');return Response.json({data:{...raw,package_entitlement:syntheticSharedPackage()}});}
   if(p==='/api/org/meetings/current')return Response.json({data:{meeting:{id:33,org_id:9,class_id:12,lesson_id:18,state:'live',title:'测试'},class:{id:12,org_id:9,name:'班'},lesson:{id:18,title:'课程'},my_usage:{used:1,cap:3,remaining:2}}});
   return Response.json({error:{code:'forbidden',message:'fixture拒绝'}},{status:403});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 assert.equal((await call('auth:login',{account:'A',password:'x'})).ok,true);
 assert.equal(runtimes.at(-1).opts.modelConfig.id,'kaka-local');
 let status=await call('engine:status');assert.ok(status.models.some(x=>x.id==='kaka-code'&&x.provider==='doubao'));assert.equal(status.model,'kaka-local');
 assert.equal((await call('engine:set-model',{modelId:'kaka-code'})).ok,true);
 let cfg=runtimes.at(-1).opts.modelConfig;assert.equal(cfg.id,'kaka-code');assert.equal(cfg.provider,'doubao');assert.equal(cfg.upstreamModel,'namespace/code-v2.1');assert.match(cfg.gatewayBaseUrl,/\/models\/kaka-code\/v1$/);
 const personal=await call('projects:create',{title:'personal'}),teaching=await call('projects:create',{title:'class',meetingId:33});
 assert.equal((await call('engine:start',{projectId:teaching.meta.id,instruction:'synthetic'})).ok,true);
 assert.match(submits.at(-1).config.gatewayBaseUrl,/\/models\/kaka-code\/meetings\/33\/v1$/);
 assert.equal((await call('engine:start',{projectId:personal.meta.id,instruction:'synthetic'})).ok,true);
 assert.match(submits.at(-1).config.gatewayBaseUrl,/\/models\/kaka-code\/v1$/);
 raw=legacy;assert.equal((await call('engine:refresh-models')).ok,true);
 assert.equal((await call('engine:status')).model,'kaka-code');
 assert.equal((await call('engine:set-model',{modelId:'kaka-chat'})).ok,true);
 assert.equal(runtimes.at(-1).opts.modelConfig.provider,'deepseek');assert.match(runtimes.at(-1).opts.modelConfig.gatewayBaseUrl,/\/hermes\/v1$/);
 assert.equal((await call('engine:set-model',{modelId:'kaka-code'})).ok,true);
 const old=runtimes.at(-1),before=runtimes.length,beforeSubmits=submits.length;
 raw={...legacy,named_models:[]};status=(await call('engine:refresh-models')).status;
 assert.equal(status.model,'kaka-code');assert.equal(status.modelUnavailable,true);assert.equal(status.demo,false);assert.equal(status.ready,false);assert.equal(old.stopped,true);assert.equal(runtimes.length,before);
 assert.equal((await call('engine:start',{projectId:personal.meta.id,instruction:'do not send'})).code,'model_unavailable');assert.equal(submits.length,beforeSubmits);
 raw=legacy;status=(await call('engine:refresh-models')).status;assert.equal(status.modelUnavailable,true,'restored requires explicit re-selection');
 assert.equal((await call('engine:set-model',{modelId:'kaka-code'})).ok,true);
 failConfig=true;assert.equal((await call('engine:start',{projectId:personal.meta.id,instruction:'offline reject'})).code,'package_entitlement_unverified');status=await call('engine:status');assert.equal(status.modelUnavailable,true);assert.equal(submits.length,beforeSubmits);
 failConfig=false;raw=demo;userId=8;assert.equal((await call('auth:login',{account:'B',password:'x'})).ok,true);assert.equal((await call('engine:status')).model,'kaka-local');assert.equal(runtimes.at(-1).opts.modelConfig.id,'kaka-local');
 // A's explicitly invalidated code selection survives relogin even if the slot returned meanwhile.
 raw=legacy;userId=7;assert.equal((await call('auth:login',{account:'A',password:'x'})).ok,true);assert.equal((await call('engine:status')).modelUnavailable,true);
 assert.equal((await call('engine:set-model',{modelId:'kaka-chat'})).ok,true);assert.equal((await call('engine:start',{projectId:personal.meta.id,instruction:'explicit legacy'})).ok,true);assert.equal(submits.at(-1).config.id,'kaka-chat');
});
