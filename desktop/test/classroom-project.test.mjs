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
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url));
const localRequire=createRequire(mainPath);
const user={id:7,org_id:9,role:'student',status:'active',capabilities:['work.read','work.manage','ai.use','meeting.read']};
const org={id:9,status:'active'};
const context=(over={})=>({meeting:{id:33,org_id:9,class_id:12,lesson_id:18,state:'live',title:'课上创作'},class:{id:12,org_id:9,name:'一班'},lesson:{id:18,title:'第一课'},my_usage:{used:1,cap:3,remaining:2},...over});

test('课堂来源只能来自已验证 live/current 服务器数据；新AI额度/身份/课堂不一致 fail closed',()=>{
  const {classroomFromContext,checkClassroomContext,meetingGatewayPath}=localRequire('./classroom-project.cjs');
  const source=classroomFromContext(context(),33,9);
  assert.deepEqual(source,{meetingId:33,classId:12,lessonId:18,title:'课上创作',className:'一班'});
  for(const c of [null,context({meeting:{...context().meeting,state:'ended'}}),context({class:{...context().class,id:44}}),context({meeting:{...context().meeting,org_id:10}})])assert.throws(()=>classroomFromContext(c,33,9));
  assert.throws(()=>classroomFromContext(context(),99,9));
  assert.throws(()=>checkClassroomContext(context({my_usage:{used:3,cap:3,remaining:0}}),source,9,{needsQuota:true}),/次数/);
  assert.throws(()=>checkClassroomContext(context({my_usage:null}),source,9,{needsQuota:true}),/额度/);
  assert.doesNotThrow(()=>checkClassroomContext(context({my_usage:{used:3,cap:3,remaining:0}}),source,9,{needsQuota:false}));
  assert.equal(meetingGatewayPath(33),'/api/org/ai/hermes/meetings/33/v1');
});
test('同步和首开草稿是显式项目级关联，不从活动课堂改挂个人项目',async()=>{
  const {classroomSyncFields,workMatchesClassroom,initialDraftFor}=await import('../src/classroom-work.mjs');
  const source={meetingId:33,classId:12,lessonId:18,title:'课',className:'班'};
  assert.deepEqual(classroomSyncFields({id:'p-old'}),{});
  assert.deepEqual(classroomSyncFields({id:'p-class',classroom:source}),{meeting_id:33,class_id:12});
  assert.equal(workMatchesClassroom({id:'p-old'},{meeting_id:null,class_id:12}),true);
  assert.equal(workMatchesClassroom({id:'p-old'},{meeting_id:33,class_id:12}),false);
  assert.equal(workMatchesClassroom({classroom:source},{meeting_id:33,class_id:12}),true);
  assert.equal(workMatchesClassroom({classroom:source},{meeting_id:33,class_id:99}),false);
  assert.equal(initialDraftFor('p-other',{id:'p-class',nonce:1,draft:'草稿'}),'');
  assert.equal(initialDraftFor('p-class',{id:'p-class',nonce:1,draft:'草稿'}),'草稿');
});
test('真实主进程IPC：课堂 create / metadata、严格 Hermes 路由、个人作品恢复、media和过期拒绝',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-classroom-ipc-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const handlers=new Map(),runtimes=[],calls=[];
  let current=context(),defer=null,deniedScopes=[];
  class FakeRuntime {
    constructor(opts){this.opts=opts;this.active=null;this.stopped=false;runtimes.push(this);}
    async start(){this.opts.onEvent({type:'gateway',state:'ready'});}
    async shutdown(){this.stopped=true;}
    status(){return {state:'ready',ready:true,version:'0.18.21'};}
    async submit({projectId,shouldContinue}){assert.ok(!this.stopped);assert.notEqual(shouldContinue?.(),false);calls.push({projectId,route:this.opts.modelConfig.gatewayBaseUrl});return {ok:true,taskId:'fake-task'};}
    async interrupt(){this.active=null;return {ok:true};}
  }
  const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1.0.0'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
  const requests=[];
  const ctx=vm.createContext({require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:FakeRuntime}:localRequire(n),__dirname:path.dirname(mainPath),__filename:mainPath,
    process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
    fetch:async(url,opts)=>{const p=new URL(url).pathname;requests.push({p,method:opts.method,body:opts.body?JSON.parse(opts.body):undefined});
      if(p==='/api/auth/login')return Response.json({token:'fixture-token-never-real-123456789'});
      if(p==='/api/org/student-protection/me')return Response.json({data:syntheticGrant(deniedScopes)});
      if(p==='/api/auth/me')return Response.json({user,org,capabilities:user.capabilities});
      if(p==='/api/auth/logout')return Response.json({ok:true});
      if(p==='/api/org/ai/runtime-config')return Response.json({data:{mode:'deepseek',default_model:'fixture-chat',models:[{id:'fixture-chat',provider:'deepseek',upstream_model:'deepseek-chat',label:'fixture'}],gateway_path:'/api/org/ai/hermes/v1',allow_demo_fallback:false,package_entitlement:syntheticSharedPackage()}});
      if(p==='/api/org/meetings/current'){
        if(defer){const d=defer;defer=null;d.enter();await d.ready;return Response.json({data:current});}
        return Response.json({data:current});
      }
      if(p==='/api/org/media-reviews/status')return Response.json({data:{image:{ready:true,enabled:true,model:'kaka-image',provider:'doubao',upstream_model:'fixture-image',binding_version:'a'.repeat(64),format:'png'},audio:{ready:false,enabled:false,model:'kaka-voice',format:'wav'},video:{ready:false,enabled:false,model:'kaka-video',format:null}}});
      if(p==='/api/org/ai/image-generate')return Response.json({data:{status:'pending_review',model:'kaka-image',points:4,balance_points:20,usage_id:8,review:{id:12,student_id:7,operation:'image_output',direction:'output',status:'pending',revision:1,format:'png',sha256:'b'.repeat(64),size_bytes:32,meeting_id:33,created_at:'2026-01-01T00:00:00.000Z',expires_at:'2099-01-01T00:00:00.000Z',reviewed_at:null,usage_id:8,points:4,balance_points:20}}});
      return Response.json({error:{code:'forbidden',message:'fixture拒绝'}},{status:403});
    }});
  vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
  const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
  const login=await call('auth:login',{account:'x',password:'y'});assert.equal(login.ok,true);
  assert.equal((await call('engine:set-model',{modelId:'fixture-chat'})).ok,true);
  const old=await call('projects:create',{title:'个人'});
  const n=await call('projects:create',{title:'课堂作品',meetingId:33,classId:999,classroom:{meetingId:999}});
  const id=n.meta.id;
  assert.equal(n.meta.classroom.meetingId,33);assert.equal(n.meta.classroom.classId,12);assert.equal(n.messages.length,0);
  const oldMeta=(await call('projects:get',{id:old.meta.id})).meta;assert.equal(oldMeta.classroom,undefined);
  await assert.rejects(call('projects:create',{meetingId:999}),/课堂/);
  await call('projects:setCloud',{id,classroom:{meetingId:999},cloudWorkId:4});
  assert.equal((await call('projects:get',{id})).meta.classroom.meetingId,33);
  assert.equal((await call('engine:start',{projectId:id,instruction:'明确点击发送'})).ok,true);
  assert.match(calls.at(-1).route,/\/meetings\/33\/v1$/);
  assert.equal((await call('engine:start',{projectId:old.meta.id,instruction:'个人'})).ok,true);
  assert.match(calls.at(-1).route,/\/hermes\/v1$/);
  assert.equal((await call('projects:activate',{id,expectedEpoch:login.session_epoch,expectedGeneration:0})).ok,true);
  const env={projectId:id,expectedEpoch:login.session_epoch,expectedGeneration:0},generation={prompt:'画图',model:'kaka-image',request_id:'media-fixture-request-123',confirmed_org_review:true,expected_binding_version:'a'.repeat(64)};
  assert.equal((await call('cloud:request',{method:'POST',path:'/api/org/ai/image-generate',...env,body:{...generation,meeting_id:999}})).ok,false);
  const generated=await call('cloud:request',{method:'POST',path:'/api/org/ai/image-generate',...env,body:generation});assert.equal(generated.ok,true,JSON.stringify(generated));

  assert.equal(requests.filter(x=>x.p==='/api/org/ai/image-generate').at(-1).body.meeting_id,33);
  const mediaCalls=requests.filter(x=>x.p==='/api/org/ai/image-generate').length;
  deniedScopes=['external_ai'];assert.equal((await call('cloud:request',{method:'POST',path:'/api/org/ai/image-generate',projectId:id,body:{prompt:'不可外发'}})).error.code,'student_consent_required');assert.equal(requests.filter(x=>x.p==='/api/org/ai/image-generate').length,mediaCalls);deniedScopes=[];assert.equal((await call('engine:set-model',{modelId:'fixture-chat'})).ok,true);
  assert.equal((await call('cloud:request',{method:'POST',path:'/api/org/ai/image-generate',body:{prompt:'missing project'}})).status,400);
  assert.equal(requests.filter(x=>x.p==='/api/org/ai/image-generate').length,mediaCalls);
  assert.equal((await call('cloud:request',{method:'POST',path:'/api/org/ai/image-generate',projectId:'not-found',body:{prompt:'unknown project'}})).ok,false);
  assert.equal(requests.filter(x=>x.p==='/api/org/ai/image-generate').length,mediaCalls);

  current=context({my_usage:{used:3,cap:3,remaining:0}});
  assert.equal((await call('engine:start',{projectId:id,instruction:'不应发送'})).ok,false);
  const paidBefore=requests.filter(x=>x.p==='/api/org/ai/image-generate').length;
  assert.equal((await call('cloud:request',{method:'POST',path:'/api/org/ai/image-generate',projectId:id,body:{prompt:'不发'}})).ok,false);
  assert.equal(requests.filter(x=>x.p==='/api/org/ai/image-generate').length,paidBefore);
  current=null;
  assert.equal((await call('engine:start',{projectId:id,instruction:'下课不能回落个人'})).ok,false);
  await assert.rejects(call('projects:create',{meetingId:33}),/课堂/);
  current=context();
  let canceledEnter,canceledRelease;const canceledEntered=new Promise(r=>canceledEnter=r),canceledReady=new Promise(r=>canceledRelease=r);
  defer={enter:canceledEnter,ready:canceledReady};const paidCount=calls.length;
  const canceled=call('engine:start',{projectId:id,requestId:'fixture-cancel',instruction:'取消时不能启动'});
  await canceledEntered;
  assert.equal((await call('engine:cancel',{requestId:'wrong'})).ignored,true);
  assert.equal((await call('engine:cancel',{requestId:'fixture-cancel'})).ok,true);
  canceledRelease();
  assert.equal((await canceled).code,'cancelled');assert.equal(calls.length,paidCount);
  const priorEpoch=(await call('auth:me')).session_epoch;
  let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);defer={enter,ready};
  const delayed=call('projects:create',{meetingId:33});
  const rejection=assert.rejects(delayed,/登录会话已变更/);
  await entered;await call('auth:logout');release();await rejection;
  await call('auth:login',{account:'x',password:'y'});
  const oldRequestCount=requests.length;
  assert.equal((await call('cloud:request',{method:'POST',path:'/api/org/cloud/works',body:{project_id:id},expectedEpoch:priorEpoch})).error.code,'session_changed');
  assert.equal(requests.length,oldRequestCount);
  await assert.rejects(call('projects:setCloud',{id,cloudWorkId:99,expectedEpoch:priorEpoch}),/会话已变更/);
  assert.equal((await call('projects:get',{id})).meta.cloudWorkId,4);

});
