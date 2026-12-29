import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import vm from 'node:vm';import crypto from 'node:crypto';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=','base64');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const proof={filename:'合成课件.png',format:'png',mime:'image/png',size_bytes:png.length,sha256:digest(png)};
function binary(bytes=png,headers={}){return new Response(bytes,{headers:{'Content-Type':proof.mime,'Content-Length':String(proof.size_bytes),'X-Content-SHA256':proof.sha256,...headers}});}
test('dedicated native course resource capabilities, fixed endpoints, proof and exclusive OS-selected save',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-course-asset-')),target=path.join(dir,'saved.png');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let role='student',id=7,handoff=false,capable=true,epoch,selected=target,reply=null,dialogHook=null,fetchHook=null,dialogs=0;
 const handlers=new Map(),requests=[];
 function user(){return {id,org_id:9,role,status:'active',capabilities:role==='platform_admin'?[]:capable?['meeting.read',...(handoff?[]:['class.read','course.read'])]:[]};}
 class Runtime{constructor(){this.active=null;}async start(){}async shutdown(){}status(){return{state:'ready',ready:true};}async interrupt(){return{ok:true};}}
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return'1'},getPath(){return dir},whenReady(){return{then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false}},shell:{openPath:async()=>''},dialog:{async showSaveDialog(...args){dialogs++;if(dialogHook)await dialogHook();assert.equal(args.at(-1).defaultPath,proof.filename);return selected?{canceled:false,filePath:selected}:{canceled:true};}}};
 const ctx=vm.createContext({require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,Uint8Array,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,fetch:async(url,options)=>{
  const p=new URL(url).pathname;if(p==='/api/auth/login')return Response.json({token:'synthetic-token-'+id+'-long'});
  if(p==='/api/auth/me')return Response.json({user:user(),org:role==='platform_admin'?null:{id:9,status:'active'},capabilities:user().capabilities});
  if(p==='/api/auth/logout')return Response.json({ok:true});
  if(p.includes('/assets/')){requests.push({url,options});if(fetchHook)await fetchHook();return reply||binary();}
  return Response.json({error:{code:'forbidden',message:'fixture'}},{status:403});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p)),login=async()=>{epoch=(await call('auth:login',{account:'fixture',password:'fixture'})).session_epoch;};
 const envelope=(over={})=>({assetId:3,meetingId:null,expectedEpoch:epoch,requestId:'synthetic-request-0001',proof,...over});
 const resource=(m,over={})=>call('course-assets:'+m,envelope(over));
 assert.ok(handlers.has('course-assets:preview'),'private resource IPC is registered');
 assert.equal((await resource('preview')).ok,false);assert.equal(requests.length,0);
 await login();assert.ok(Number.isSafeInteger(epoch));
 for(const bad of [{assetId:'3'},{meetingId:'5'},{expectedEpoch:undefined},{expectedEpoch:epoch-1},{url:'https://outside.invalid/'},{path:'/tmp/unsafe'},{token:'secret'},{proof:{...proof,filename:'../x.png'}},{proof:{...proof,mime:'text/html'}},{proof:{...proof,sha256:'x'}},{proof:{...proof,size_bytes:9*1024*1024}}])assert.equal((await resource('preview',bad)).ok,false,JSON.stringify(bad));
 assert.equal(requests.length,0);
 const p=await resource('preview');assert.equal(p.ok,true);assert.deepEqual(Buffer.from(p.data.bytes),png);assert.equal(p.data.mime,'image/png');assert.equal(requests[0].url,'https://fixture.invalid/api/org/assets/3/preview');assert.equal(requests[0].options.redirect,'error');assert.equal(requests[0].options.headers.Authorization,'Bearer synthetic-token-7-long');assert.equal(dialogs,0);
 const before=requests.length;for(const p of ['/api/org/assets/3/download','/api/org/meetings/4/assets/3/preview?x=y','/api/org/%61ssets/3/preview','/api/org/lessons/1/assets/uploads','/api/org/asset-uploads/abc/content'])assert.equal((await call('cloud:request',{method:'GET',path:p})).ok,false);assert.equal(requests.length,before);
 for(const b of [binary(Buffer.from(png).fill(2)),binary(png,{'Content-Length':'1'}),binary(png,{'Content-Type':'text/html'}),binary(png,{'X-Content-SHA256':'0'.repeat(64)}),binary(png,{'Content-Encoding':'gzip'}),binary(png.subarray(0,-1))]){reply=b;assert.equal((await resource('preview')).ok,false);}
 reply=null;selected=null;const old=requests.length;assert.equal((await resource('download')).data.cancelled,true);assert.equal(requests.length,old);
 selected=target;assert.equal((await resource('download')).ok,true);assert.deepEqual(fs.readFileSync(target),png);assert.equal(requests.at(-1).url,'https://fixture.invalid/api/org/assets/3/download');
 const saved=fs.readFileSync(target);assert.equal((await resource('download')).ok,false);assert.deepEqual(fs.readFileSync(target),saved);assert.equal(fs.readdirSync(dir).filter(x=>x.includes('.course-resource-')).length,0);
 selected=path.join(dir,'bad.png');reply=binary(Buffer.from(png).fill(0));assert.equal((await resource('download')).ok,false);assert.equal(fs.existsSync(selected),false);assert.equal(fs.readdirSync(dir).filter(x=>x.includes('.course-resource-')).length,0);
 selected=path.join(dir,'cancel.png');reply=null;let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);fetchHook=async()=>{enter();await ready;};const pending=resource('download');await entered;assert.equal((await call('course-assets:cancel',{expectedEpoch:epoch,requestId:'synthetic-request-0001'})).ok,true);release();assert.equal((await pending).ok,false);assert.equal(fs.existsSync(selected),false);fetchHook=null;
 let finish,shown;const shownP=new Promise(r=>shown=r),finishP=new Promise(r=>finish=r);selected=path.join(dir,'stale.png');dialogHook=async()=>{shown();await finishP;};const pendingDialog=resource('download');await shownP;id=8;await login();finish();assert.equal((await pendingDialog).ok,false);assert.equal(fs.existsSync(selected),false);dialogHook=null;
 handoff=true;id=9;await login();const previous=requests.length;assert.equal((await resource('preview')).ok,false);assert.equal(requests.length,previous);const hp=await resource('preview',{meetingId:11});assert.equal(hp.ok,true);assert.equal(requests.at(-1).url,'https://fixture.invalid/api/org/meetings/11/assets/3/preview');
 handoff=false;capable=false;id=10;await login();const no=requests.length;assert.equal((await resource('preview',{meetingId:11})).ok,false);assert.equal(requests.length,no);
});
