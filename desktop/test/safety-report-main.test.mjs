import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import vm from 'node:vm';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath),P='/api/org/safety-reports';
const payload={request_id:'synthetic-request-0001',category:'privacy',audience:'org_only',description:'测试文字',confirm_share:true};
test('安全反馈精确 IPC：仅本人学生提交、短时课堂只提交、班级老师显式共享、教师仅读取与确认处理',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-safety-ipc-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),requests=[];let role='student',id=7,handoff=false,hold=null;
 function user(){return {id,org_id:9,role,status:'active',capabilities:role==='student'?['meeting.read','work.read','work.manage','safety_report.create',...(handoff?[]:['class.read','safety_report.read_own'])]:role==='teacher'?['class.read','safety_report.review_class']:['class.read','safety_report.review_org']};}
 class Runtime{constructor(){this.active=null;}async start(){}async shutdown(){}status(){return {state:'ready',ready:true};}async interrupt(){return {ok:true};}}
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return'1'},getPath(){return dir},whenReady(){return{then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false}},shell:{openPath:async()=>''}};
 const inputContext={require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,fetch:async(url,o)=>{const u=new URL(url),p=u.pathname;requests.push({p:u.pathname+u.search,m:o.method,b:o.body?JSON.parse(o.body):undefined,redirect:o.redirect});if(p==='/api/auth/login')return Response.json({token:'synthetic-token-'+id+'-long'});if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});if(p==='/api/auth/logout')return Response.json({ok:true});if(p.startsWith(P)){if(hold){const h=hold;hold=null;h.enter();await h.ready;}return Response.json({data:{id:12,revision:1,category:'technical',audience:'org_and_class_teacher',status:'submitted',class_id:3,class_name:'合成班级',created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',description:'不可通过短时课堂重放读取',actions:[{id:1}],student_name:'不得投影'}});}return Response.json({error:{code:'forbidden',message:'fixture'}},{status:403});}}; const ctx=vm.createContext(inputContext);
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p)),login=()=>call('auth:login',{account:'fixture',password:'fixture'});let epoch=(await login()).session_epoch;
 const req=(m,p=P,b=undefined,over={})=>call('cloud:request',{method:m,path:p,body:b,expectedEpoch:epoch,...over});const count=()=>requests.filter(r=>r.p.startsWith(P)).length;
 for(const [m,p,b,over] of [
  ['POST',P,{...payload,project_id:'private'}],['POST',P,{...payload,description:'x'.repeat(501)}],['POST',P,{...payload,confirm_share:false}],['POST',P,{...payload,audience:'org_and_class_teacher',class_id:3}],['POST',P+'?class_id=3',payload],['POST',P+'/7/actions',{action:'reply',revision:1,confirm:true,response:'test'}],['GET',P+'?student_id=99'],['GET',P+'?page=1&page=2'],['GET',P+'/7/attachment'],['GET',P,undefined,{expectedEpoch:undefined}],['GET',P,undefined,{projectId:'private'}],['POST',P+'/',payload]
 ])assert.equal((await req(m,p,b,over)).ok,false);
 assert.equal(count(),0);
 assert.equal((await req('POST',P,payload)).ok,true);assert.deepEqual(requests.at(-1).b,payload);assert.equal(requests.at(-1).redirect,'error');
 assert.equal((await req('GET',P+'?page=1&page_size=20&status=all')).ok,true);assert.equal((await req('GET',P+'/7')).ok,true);
 assert.equal((await req('POST',P,{...payload,category:'classroom',audience:'org_and_class_teacher',class_id:3})).ok,true);
 assert.equal((await req('POST',P,{...payload,category:'classroom',audience:'org_and_class_teacher'})).ok,false);
 let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);hold={enter,ready};const pending=req('GET',P+'/7');await entered;id=8;handoff=true;epoch=(await login()).session_epoch;release();assert.equal((await pending).error.code,'session_changed');
 const keep=count();assert.equal((await req('GET',P)).ok,false);assert.equal((await req('GET',P+'/7')).ok,false);assert.equal((await req('POST',P,{...payload,class_id:3})).ok,false);assert.equal(count(),keep);const handoffResult=await req('POST',P,{...payload,category:'technical',audience:'org_and_class_teacher'});assert.equal(handoffResult.ok,true);assert.equal(handoffResult.data.data.description,undefined);assert.equal(handoffResult.data.data.actions,undefined);assert.equal(handoffResult.data.data.student_name,undefined);assert.equal(handoffResult.data.data.status,'submitted');assert.equal(handoffResult.data.data.revision,1);assert.equal(requests.at(-1).b.class_id,undefined);
 role='teacher';handoff=false;epoch=(await login()).session_epoch;assert.equal((await req('POST',P,payload)).ok,false);assert.equal((await req('GET',P)).ok,true);assert.equal((await req('POST',P+'/7/actions',{revision:1,action:'close',confirm:true})).ok,false);assert.equal((await req('POST',P+'/7/actions',{revision:1,action:'reply',confirm:true,response:'合成答复',actor_id:99})).ok,false);assert.equal((await req('POST',P+'/7/actions',{revision:1,action:'reply',confirm:true,response:'合成答复'})).ok,true);
 role='org_admin';epoch=(await login()).session_epoch;const last=count();assert.equal((await req('GET',P)).ok,false);assert.equal(count(),last);
 role='student';handoff=false;id=9;
 const secondContext=vm.createContext({...inputContext,process:{...inputContext.process,env:{...inputContext.process.env,KAKA_CLOUD_API:'http://remote-fixture.invalid'}}});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',secondContext,{filename:mainPath});
 const blockedLogin=await login();assert.equal(blockedLogin.error?.code,'auth_https_required');
 // Simulate a legacy verified in-memory token only to exercise defense in
 // depth in the report proxy; actual new insecure login is denied above.
 vm.runInContext(`session={token:'synthetic-legacy-only',user:null,org:null};if(!applyVerifiedMe(${JSON.stringify({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities})}))throw Error('fixture legacy account');globalThis.syntheticEpoch=()=>sessionEpoch;`,secondContext);
 epoch=secondContext.syntheticEpoch();const before=count();const insecure=await req('POST',P,payload);
 assert.equal(insecure.error?.code,'safety_https_required');assert.equal(count(),before);
 assert.equal((await req('GET',P)).error?.code,'safety_https_required');assert.equal(count(),before);
 const localContext=vm.createContext({...inputContext,process:{...inputContext.process,env:{...inputContext.process.env,KAKA_CLOUD_API:'http://127.0.0.1:8787'}}});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',localContext,{filename:mainPath});
 epoch=(await login()).session_epoch;assert.equal((await req('POST',P,payload)).ok,true);assert.equal(count(),before+1);


});
