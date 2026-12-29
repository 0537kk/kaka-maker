import {syntheticSharedPackage} from './fixtures/package-entitlement.mjs';
import {syntheticGrant} from './fixtures/student-grant.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath);
const pathAsr='/api/org/ai/asr-transcribe',binding={id:'kaka-asr',modality:'asr',provider:'openai-compatible-asr',provider_label:'模拟语音API',provider_host:'asr.fixture.invalid',upstream_model:'speech/model-v1',binding_version:'a'.repeat(64),price_per_minute:120,transcribe_path:pathAsr,meeting_transcribe_path:pathAsr+'/meetings/{meetingId}'};
function fixtureWav(){const b=Buffer.alloc(44+32000);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(32000,40);for(let i=0;i<16000;i++)b.writeInt16LE(Math.round(Math.sin(i*0.03)*1200),44+i*2);return b;}
const bytes=fixtureWav(),audioHash=createHash('sha256').update(bytes).digest('hex'),uri='data:audio/wav;base64,'+bytes.toString('base64');
const quote={provider_host:binding.provider_host,provider_label:binding.provider_label,price_per_minute:120,estimated_points:2};
const input={confirmed:true,review_id:11,audio_data_uri:uri,request_id:'asr-fixture-id-0001',expected_provider:binding.provider,expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version};
function hold(){let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);return {entered,ready,enter,release};}
test('真实main ASR：独立真实模型可用目录、固定IPC/音频pin/积分报价、当前project/epoch/gen、严格课堂和handoff、重复及在途结果拒绝',async t=>{
 let deniedScopes=[];
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-asr-main-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let userId=7,limited=false,meetingLive=true,remaining=3,selectedBinding=binding,configHold=null,postHold=null;
 const handlers=new Map(),requests=[],billable=[],seen=new Set(),runtimes=[];
 const user=()=>({id:userId,org_id:9,role:'student',status:'active',capabilities:['meeting.read','work.read','work.manage','ai.use',...(limited?[]:['class.read'])]});
 class Runtime{constructor(o){this.o=o;this.active=null;runtimes.push(this);}async start(){}async shutdown(){}status(){return {state:'ready',ready:true,version:'fixture'};}}
 const electron={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const ctx=vm.createContext({require:n=>n==='electron'?electron:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{const u=new URL(url);assert.equal(u.origin,'https://fixture.invalid');const p=u.pathname,b=opts.body?JSON.parse(opts.body):null;
   requests.push({p,method:opts.method,b,redirect:opts.redirect});
   if(p==='/api/auth/login')return Response.json({token:'synthetic-only-token'});
   if(p==='/api/org/student-protection/me')return Response.json({data:syntheticGrant(deniedScopes)});
   if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
   if(p==='/api/auth/logout')return Response.json({ok:true});
   if(p==='/api/org/ai/runtime-config'){if(configHold){const h=configHold;configHold=null;h.enter();await h.ready;}return Response.json({data:{mode:'demo',allow_demo_fallback:true,models:[],package_entitlement:syntheticSharedPackage(),asr_model:selectedBinding}});}
   if(p==='/api/org/meetings/current')return Response.json({data:meetingLive?{meeting:{id:33,org_id:9,class_id:12,lesson_id:18,state:'live',title:'合成课堂'},class:{id:12,org_id:9,name:'班级'},lesson:{id:18,title:'课'},my_usage:{used:1,cap:4,remaining}}:null});
   if(p===pathAsr||p===pathAsr+'/meetings/33'){
     assert.equal(opts.redirect,'error');const id=b.request_id;
     if(seen.has(id))return Response.json({error:{code:'asr_already_processed',message:'已处理，不重复扣费'}},{status:409});
     seen.add(id);billable.push({p,b});if(postHold){const h=postHold;postHold=null;h.enter();await h.ready;}
     return Response.json({data:{text:'合成转写 <script>原样文字</script>',model:'kaka-asr',provider:binding.provider,provider_label:binding.provider_label,upstream_model:binding.upstream_model,usage:{duration_ms:1000,points:2},balance_points:888,meeting:p===pathAsr?null:{id:33,cap_per_student:4},request_id:id}});
   }
   return Response.json({error:{code:'forbidden',message:'fixture拒绝'}},{status:403});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 const login=await call('auth:login',{account:'A',password:'fixture'}),expectedEpoch=login.session_epoch;
 const personal=(await call('projects:create',{title:'本人'})).meta,other=(await call('projects:create',{title:'另一作品'})).meta;
 const env={projectId:personal.id,expectedEpoch,expectedGeneration:0},activate=(id,epoch=expectedEpoch,gen=0)=>call('projects:activate',{id,expectedEpoch:epoch,expectedGeneration:gen});
 const status=await call('engine:status');assert.equal(status.asrModel.id,'kaka-asr');assert.equal(status.models.some(m=>m.id==='kaka-asr'),false);
 assert.equal((await call('asr:config',env)).ok,false);
 assert.equal((await activate(personal.id)).ok,true);
 assert.equal((await call('asr:config',env)).data.asr_model.upstream_model,binding.upstream_model);
 const invoke=(over={})=>call('asr:transcribe',{...env,input,expectedAudioHash:audioHash,expectedQuote:quote,...over});
 for(const over of [{expectedEpoch:undefined},{expectedGeneration:undefined},{projectId:other.id},{input:{...input,confirmed:false}},{input:{...input,meeting_id:33}},{expectedAudioHash:'b'.repeat(64)},{expectedQuote:{...quote,estimated_points:1}}])assert.equal((await invoke(over)).ok,false);
 assert.equal(billable.length,0);
 assert.equal((await invoke({input:{...input,review_id:undefined}})).error.code,'student_media_review_required');
 assert.equal((await call('cloud:request',{method:'POST',path:pathAsr,body:input})).ok,false);assert.equal(billable.length,0);
 selectedBinding={...binding,binding_version:'b'.repeat(64),price_per_minute:60};assert.equal((await invoke()).error.code,'asr_model_changed');assert.equal(billable.length,0);selectedBinding=null;assert.equal((await invoke()).error.code,'model_not_configured');selectedBinding=binding;
 deniedScopes=['media_upload'];assert.equal((await invoke()).error.code,'student_consent_required');assert.equal(billable.length,0);deniedScopes=['external_ai'];assert.equal((await invoke()).error.code,'student_consent_required');assert.equal(billable.length,0);deniedScopes=[];
 const first=await invoke();assert.equal(first.ok,true);assert.equal(first.data.usage.points,2);assert.equal(first.data.meeting,null);assert.equal(billable[0].p,pathAsr);assert.equal(Object.hasOwn(billable[0].b,'meeting_id'),false);assert.equal(billable[0].b.audio_data_uri,uri);
 const duplicate=await invoke();assert.equal(duplicate.ok,false);assert.equal(duplicate.error.code,'asr_already_processed');assert.equal(billable.length,1);
 const classroom=(await call('projects:create',{title:'课堂',meetingId:33,expectedEpoch})).meta;
 await activate(classroom.id);
 const classCall=(serial,over={})=>invoke({projectId:classroom.id,input:{...input,request_id:'asr-fixture-class-'+serial},...over});
 const c=await classCall('0001');assert.equal(c.ok,true);assert.equal(c.data.meeting.id,33);assert.equal(billable.at(-1).p,pathAsr+'/meetings/33');assert.equal(billable.at(-1).b.meeting_id,33);
 meetingLive=false;assert.equal((await classCall('0002')).ok,false);meetingLive=true;remaining=0;assert.equal((await classCall('0003')).ok,false);remaining=3;assert.equal(billable.length,2);
 // Project switch during binding check prevents any external audio dispatch.
 configHold=hold();const h=configHold,pending=classCall('0004');await h.entered;
 assert.equal((await classCall('0005')).error.code,'asr_busy');
 await activate(other.id);h.release();assert.equal((await pending).ok,false);assert.equal(billable.length,2);
 await activate(classroom.id);
 postHold=hold();const held=postHold,sent=classCall('0006');await held.entered;
 // Do not allow checkpoint/new chat while audio is in flight.
 assert.equal((await call('checkpoints:create',{projectId:classroom.id,expectedEpoch,label:'busy'})).ok,false);
 assert.equal((await call('chats:current',{projectId:classroom.id,expectedEpoch,expectedGeneration:0})).ok,false);
 await activate(other.id);held.release();assert.equal((await sent).ok,false);assert.equal(billable.length,3);
 await activate(personal.id);
 // Account switch after preflight does not upload old audio under new identity.
 configHold=hold();const acct=configHold,inflight=invoke({input:{...input,request_id:'asr-fixture-switch-001'}});await acct.entered;
 await call('auth:logout');userId=8;limited=true;const second=await call('auth:login',{account:'B-handoff',password:'fixture'});acct.release();assert.equal((await inflight).ok,false);assert.equal(billable.length,3);
 const p=(await call('projects:create',{title:'手工个人'})).meta;await activate(p.id,second.session_epoch);
 const handoff={projectId:p.id,expectedEpoch:second.session_epoch,expectedGeneration:0};
 assert.equal((await call('asr:transcribe',{...handoff,input:{...input,request_id:'asr-handoff-0001'},expectedAudioHash:audioHash,expectedQuote:quote})).ok,false);assert.equal(billable.length,3);
 const bound=(await call('projects:create',{title:'短时课堂作品',meetingId:33,expectedEpoch:second.session_epoch})).meta;await activate(bound.id,second.session_epoch);
 assert.equal((await call('asr:transcribe',{...handoff,projectId:bound.id,input:{...input,request_id:'asr-handoff-0002'},expectedAudioHash:audioHash,expectedQuote:quote})).ok,true);
 assert.equal(billable.at(-1).p,pathAsr+'/meetings/33');
 const home=(await call('app:info')).paths.projects;assert.equal(fs.readdirSync(path.join(home,bound.id)).some(n=>n.endsWith('.wav')),false);
});
