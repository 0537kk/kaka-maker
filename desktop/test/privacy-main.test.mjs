import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import vm from 'node:vm';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath),P='/api/org/privacy-requests';
test('真实 Electron main handler VM：隐私固定本人路径、HTTPS/epoch/no redirect/无缓存、响应上限及旧账号在途数据丢弃',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-privacy-ipc-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),requests=[];let role='student',id=7,handoff=false,hold=null,oversize=false;
 const user=()=>({id,org_id:9,role,status:'active',capabilities:role==='student'?['meeting.read','work.read','work.manage','privacy.request','privacy.read_own',...(handoff?[]:['class.read'])]:['class.read','privacy.review']});
 class Runtime{constructor(){this.active=null;}async start(){}async shutdown(){}status(){return {state:'ready',ready:true};}async interrupt(){return {ok:true};}}
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return'1'},getPath(){return dir},whenReady(){return{then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false}},shell:{openPath:async()=>''}};
 const inputContext={require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,fetch:async(url,o)=>{
  const u=new URL(url),p=u.pathname;requests.push({p:p+u.search,m:o.method,b:o.body?JSON.parse(o.body):undefined,redirect:o.redirect,cache:o.cache,credentials:o.credentials});
  if(p==='/api/auth/login')return Response.json({token:'synthetic-token-'+id+'-long'});
  if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
  if(p==='/api/auth/logout')return Response.json({ok:true});
  if(p.startsWith(P)){
   if(hold){const h=hold;hold=null;h.enter();await h.ready;}
   if(oversize){oversize=false;return new Response('x'.repeat(300000));}
   return Response.json({data:{id:12,status:'pending',revision:1,kind:'export'}});
  }return Response.json({error:{code:'forbidden',message:'fixture'}},{status:403});
 }};
 const ctx=vm.createContext(inputContext);vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p)),login=()=>call('auth:login',{account:'fixture',password:'fixture'});let epoch=(await login()).session_epoch;
 const req=(m,p=P,b,over={})=>call('cloud:request',{method:m,path:p,body:b,expectedEpoch:epoch,...over});
 const count=()=>requests.filter(x=>x.p.startsWith(P)).length;
 const payload={kind:'export',request_id:'synthetic-privacy-000',confirm:true};
 for(const [m,p,b,over] of [['POST',P,{...payload,student_id:9}],['GET',P+'?student_id=9'],['POST',P+'/12/process',{revision:1,confirm:true}],['GET',P+'/12/export?format=html'],['GET',P,undefined,{expectedEpoch:undefined}],['GET',P,undefined,{projectId:'other'}]])
  assert.equal((await req(m,p,b,over)).ok,false);
 assert.equal(count(),0);assert.equal((await req('POST',P,payload)).ok,true);
 assert.deepEqual(requests.at(-1).b,payload);assert.equal(requests.at(-1).redirect,'error');assert.equal(requests.at(-1).cache,'no-store');assert.equal(requests.at(-1).credentials,'omit');
 oversize=true;assert.equal((await req('GET',P)).error.code,'privacy_response_limit');
 let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);hold={enter,ready};const pending=req('GET',P+'/12/export?format=json');await entered;id=8;handoff=true;epoch=(await login()).session_epoch;release();assert.equal((await pending).error.code,'session_changed');
 const before=count();assert.equal((await req('GET',P)).ok,false);assert.equal(count(),before);
 role='teacher';handoff=false;epoch=(await login()).session_epoch;assert.equal((await req('GET',P)).ok,false);assert.equal(count(),before);
 role='student';id=9;
 const insecure=vm.createContext({...inputContext,process:{...inputContext.process,env:{...inputContext.process.env,KAKA_CLOUD_API:'http://remote-fixture.invalid'}}});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',insecure,{filename:mainPath});
 // Legacy injected token for defense-in-depth only. New HTTP login is denied.
 vm.runInContext(`session={token:'synthetic-legacy-only',user:null,org:null};if(!applyVerifiedMe(${JSON.stringify({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities})}))throw Error('fixture');globalThis.fixtureEpoch=()=>sessionEpoch;`,insecure);
 epoch=insecure.fixtureEpoch();assert.equal((await req('POST',P,payload)).error.code,'privacy_https_required');assert.equal(count(),before);
});
