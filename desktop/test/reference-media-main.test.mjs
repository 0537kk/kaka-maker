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
const binding={id:'kaka-image',provider:'doubao',provider_label:'豆包',provider_host:'ark.fixture.invalid',upstream_model:'doubao-seedream-5-5-261028',modes:['image_to_image'],price_per_call:8,binding_version:'a'.repeat(64)};
const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aixsAAAAASUVORK5CYII=';
const digest=createHash('sha256').update(Buffer.from(image.split(',')[1],'base64')).digest('hex');
const body={confirmed:true,request_id:'synthetic-reference-01',mode:'image_to_image',prompt:'合成图',image_data_uri:image,expected_provider:'doubao',expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version,expected_points:8};
test('真实main reference IPC requires adult, active project, exact model and source hash; explicit save only and stale result rejected',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-ref-main-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),requests=[];let role='teacher',config=binding,hold=null;
 const user=()=>({id:7,org_id:9,role,status:'active',capabilities:['meeting.read','work.read','work.manage','ai.use','class.read']});
 class Runtime{async start(){}async shutdown(){}status(){return {state:'ready',ready:true,version:'fixture'};}}
 const electron={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const ctx=vm.createContext({require:n=>n==='electron'?electron:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{const u=new URL(url);assert.equal(u.origin,'https://fixture.invalid');const p=u.pathname,b=opts.body?JSON.parse(opts.body):null;
 if(p==='/api/auth/login')return Response.json({token:'synthetic-only-token'});
 if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
 if(p==='/api/org/student-protection/me')return Response.json({data:syntheticGrant()});
 if(p==='/api/auth/logout')return Response.json({ok:true});
 if(p==='/api/org/ai/runtime-config')return Response.json({data:{mode:'demo',allow_demo_fallback:true,models:[],package_entitlement:syntheticSharedPackage(),reference_media_models:config?[config]:[]}});
 if(p==='/api/org/ai/reference-media/image'){requests.push(b);if(hold){const h=hold;hold=null;h.enter();await h.ready;}
 return Response.json({data:{url:image,model:binding.id,provider:binding.provider,upstream_model:binding.upstream_model,points:8,request_id:b.request_id}});}
 return Response.json({error:{code:'forbidden',message:'fixture拒绝'}},{status:403});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 const login=await call('auth:login',{account:'A',password:'fixture'}),epoch=login.session_epoch;
 const p=(await call('projects:create',{title:'本人'})).meta,q=(await call('projects:create',{title:'另一作品'})).meta;
 const env={projectId:p.id,expectedEpoch:epoch,expectedGeneration:0},activate=(id,e=epoch)=>call('projects:activate',{id,expectedEpoch:e,expectedGeneration:0});
 assert.equal((await call('reference:config',env)).ok,false);await activate(p.id);assert.equal((await call('reference:config',env)).data.length,1);
 const gen=(over={})=>call('reference:generate',{...env,kind:'image',input:body,expectedImageHash:digest,...over});
 assert.equal((await call('cloud:request',{method:'POST',path:'/api/org/ai/reference-media/image',body,projectId:p.id,expectedEpoch:epoch,expectedGeneration:0})).ok,false);
 for(const x of [{expectedEpoch:epoch+1},{projectId:q.id},{input:{...body,meeting_id:99}},{expectedImageHash:'f'.repeat(64)},{input:{...body,expected_points:9}}])assert.equal((await gen(x)).ok,false);
 assert.equal(requests.length,0);
 config={...binding,binding_version:'b'.repeat(64)};assert.equal((await gen()).ok,false);assert.equal(requests.length,0);config=binding;
 const done=await gen();assert.equal(done.ok,true,JSON.stringify(done));assert.equal(done.data.preview,image);assert.equal(requests.length,1);
 const home=(await call('app:info')).paths.projects;assert.equal(fs.existsSync(path.join(home,p.id,'assets')),false);
 assert.equal((await call('reference:save',{...env,receiptId:'forged'})).ok,false);
 const saved=await call('reference:save',{...env,receiptId:done.data.receiptId});assert.equal(saved.ok,true,JSON.stringify(saved));assert.deepEqual(fs.readFileSync(path.join(home,p.id,saved.data.path)),Buffer.from(image.split(',')[1],'base64'));
 const again=await call('reference:save',{...env,receiptId:done.data.receiptId});assert.equal(again.data.path,saved.data.path);
 let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);hold={enter,ready};
 const late=gen({input:{...body,request_id:'synthetic-reference-02'}});await entered;await activate(q.id);release();assert.equal((await late).ok,false);
 await call('auth:logout');role='student';const second=await call('auth:login',{account:'B',password:'fixture'});const student=(await call('projects:create',{title:'student'})).meta;await activate(student.id,second.session_epoch);
 assert.equal((await call('reference:config',{projectId:student.id,expectedEpoch:second.session_epoch,expectedGeneration:0})).error.code,'student_media_review_unsupported');
 assert.equal(requests.length,2);
});
