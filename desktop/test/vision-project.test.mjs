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
import zlib from 'node:zlib';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath);
const binding={id:'kaka-vision',modality:'vision',label:'图片理解',provider:'doubao',provider_label:'豆包',upstream_model:'namespace/vision-test',demo:false,analyze_path:'/api/org/ai/vision-analyze',meeting_analyze_path:'/api/org/ai/vision-analyze/meetings/:meetingId',description:'fixture',binding_version:'a'.repeat(64)};
const pathVision=binding.analyze_path;
function crc32(b){let crc=0xffffffff;for(const v of b){crc^=v;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function chunk(type,data){const kind=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([kind,data])));return Buffer.concat([len,kind,data,crc]);}
function png(width=1,height=1,metadata=false){const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),...(metadata?[chunk('tEXt',Buffer.from('PrivateName\0EXIF FIXTURE'))]:[]),chunk('IDAT',zlib.deflateSync(Buffer.from([0,0,100,200,255]))),chunk('IEND',Buffer.alloc(0))]);}
const clean=png(),withMeta=png(1,1,true);
const uri='data:image/png;base64,'+clean.toString('base64');
const payload={confirmed:true,review_id:11,question:'这是什么？',image_data_uri:uri,expected_provider:binding.provider,expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version};
test('浏览器纯图片尺寸与元数据剥除：只接受受限 PNG/JPEG/WebP, 不读取目录或远程图片',async()=>{
 const {inspectRaster,stripCanvasPng}=await import('../src/vision-image.mjs');
 assert.equal(inspectRaster(withMeta).kind,'png');assert.equal(inspectRaster(withMeta).width,1);
 assert.deepEqual(Buffer.from(stripCanvasPng(withMeta)),clean);
 assert.throws(()=>inspectRaster(png(9000,1)),/尺寸|像素/);
 assert.throws(()=>inspectRaster(Buffer.from('<svg onload=alert(1)>')),/PNG|JPEG|WebP|图片/);
 assert.throws(()=>stripCanvasPng(png(2049,1)),/尺寸|像素/);
});
test('原生图片请求政策强制确认、绑定目标、无元数据PNG、最大尺寸，不能携带外部路径',()=>{
 const {normalizeVisionBinding,validateVisionPayload}=require('./vision-policy.cjs');
 assert.equal(normalizeVisionBinding(binding).binding_version,binding.binding_version);
 assert.equal(normalizeVisionBinding({...binding,analyze_path:'https://evil.invalid'}),null);
 assert.equal(normalizeVisionBinding({...binding,binding_version:'bad'}),null);
 assert.equal(validateVisionPayload(payload).expected_provider,'doubao');
 for(const p of [{...payload,confirmed:false},{...payload,image_data_uri:'https://fixture.invalid/picture.png'},{...payload,image_data_uri:'data:image/png;base64,'+withMeta.toString('base64')},{...payload,image_data_uri:'data:image/png;base64,'+png(2049,1).toString('base64')},{...payload,path:'/Users/private.png'},{...payload,expected_binding_version:undefined}])assert.throws(()=>validateVisionPayload(p));
});
test('真实主进程 IPC：图片确认及project/epoch必填，严格课堂与pin验证，跨身份不上传',async t=>{
 let deniedScopes=[];
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-vision-gate-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let currentBinding=binding,userId=7,meetingLive=true,defer=null;const requests=[],handlers=new Map();
 const user=()=>({id:userId,org_id:9,role:'student',status:'active',capabilities:['class.read','meeting.read','work.read','work.manage','ai.use']});
 class Runtime {constructor(o){this.o=o;this.active=null;}async start(){}async shutdown(){}status(){return {state:'ready',ready:true};}}
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const context={meeting:{id:33,org_id:9,class_id:12,lesson_id:18,state:'live',title:'课堂'},class:{id:12,org_id:9,name:'班级'},lesson:{id:18,title:'课'},my_usage:{used:1,cap:3,remaining:2}};
 const ctx=vm.createContext({require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{
   const p=new URL(url).pathname;requests.push({p,method:opts.method,b:opts.body?JSON.parse(opts.body):null});
   if(p==='/api/auth/login')return Response.json({token:'fixture-token-only-123456789'});
   if(p==='/api/org/student-protection/me')return Response.json({data:syntheticGrant(deniedScopes)});
   if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
   if(p==='/api/auth/logout')return Response.json({ok:true});
   if(p==='/api/org/ai/runtime-config'){if(defer){const d=defer;defer=null;d.enter();await d.ready;}return Response.json({data:{mode:'demo',models:[],package_entitlement:syntheticSharedPackage(),vision_model:currentBinding}});}
   if(p==='/api/org/meetings/current')return Response.json({data:meetingLive?context:null});
   if(p.startsWith(pathVision))return Response.json({data:{text:'fixture only',model:'kaka-vision',upstream_model:binding.upstream_model,provider:binding.provider,usage:{points:1,input_tokens:2,output_tokens:3}}});
   return Response.json({error:{code:'forbidden',message:'fixture拒绝'}},{status:403});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 const login=await call('auth:login',{account:'A',password:'x'}),epoch=login.session_epoch;
 const engine=await call('engine:status');assert.equal(engine.visionModel.id,'kaka-vision');assert.ok(!engine.models.some(m=>m.id==='kaka-vision'));
 const personal=await call('projects:create',{title:'personal'}),classroom=await call('projects:create',{title:'class',meetingId:33});
 const count=()=>requests.filter(x=>x.p.startsWith(pathVision)).length;
 const invoke=(over={})=>call('cloud:request',{method:'POST',path:pathVision,projectId:personal.meta.id,expectedEpoch:epoch,body:payload,...over});
 for(const args of [{expectedEpoch:undefined},{projectId:undefined},{body:{...payload,confirmed:false}},{body:{...payload,image_data_uri:'https://fixture.invalid'}}]){
   assert.equal((await invoke(args)).ok,false);assert.equal(count(),0);
 }
 assert.equal((await invoke({body:{...payload,review_id:undefined}})).error.code,'student_media_review_required');assert.equal(count(),0);
 deniedScopes=['media_upload'];assert.equal((await invoke()).error.code,'student_consent_required');assert.equal(count(),0);deniedScopes=['external_ai'];assert.equal((await invoke()).error.code,'student_consent_required');assert.equal(count(),0);deniedScopes=[];
 assert.equal((await invoke()).ok,true);assert.equal(count(),1);assert.equal(requests.filter(x=>x.p.startsWith(pathVision)).at(-1).p,pathVision);
 assert.equal((await invoke({projectId:classroom.meta.id})).ok,true);let last=requests.filter(x=>x.p.startsWith(pathVision)).at(-1);assert.equal(last.p,pathVision+'/meetings/33');assert.equal(last.b.meeting_id,33);
 assert.equal((await invoke({projectId:classroom.meta.id,path:pathVision+'/meetings/34'})).ok,false);assert.equal(count(),2);
 meetingLive=false;assert.equal((await invoke({projectId:classroom.meta.id})).ok,false);assert.equal(count(),2);
 currentBinding={...binding,binding_version:'b'.repeat(64)};
 assert.equal((await invoke()).error.code,'vision_model_changed');assert.equal(count(),2);
 currentBinding=binding;let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);defer={enter,ready};
 const inflight=invoke();await entered;await call('auth:logout');userId=8;await call('auth:login',{account:'B',password:'x'});release();assert.equal((await inflight).ok,false);assert.equal(count(),2);
 assert.equal((await invoke()).error.code,'session_changed');assert.equal(count(),2);
});
