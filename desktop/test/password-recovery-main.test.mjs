import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),req=createRequire(mainPath);
const routes={status:'/api/auth/sms/status',send:'/api/auth/sms/send',reset:'/api/auth/password/reset'};
const channels={status:'auth:recovery-status',send:'auth:send-reset-code',reset:'auth:reset-password'};
const phone='13800000991',challenge_id='a'.repeat(32),code='123456',new_password='Synthetic-password-123!';
const reset={phone,code,new_password,challenge_id};
function hold(){let enter,release;return {entered:new Promise(r=>enter=r),ready:new Promise(r=>release=r),get enter(){return enter;},get release(){return release;}};}
function fixture(t,{packaged=false,base='https://fixture.invalid',production=false}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-recovery-main-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const handlers=new Map(),requests=[],state={mode:'tencent',development:false,configured:true,reset_available:true,bind_available:true,expires_in:300,retry_after:60},user={id:7,org_id:9,role:'student',status:'active',capabilities:['class.read','work.read','work.manage']};
 let delayed=null,resetError=false;
 class Runtime{constructor(){this.active=null;}async start(){}async shutdown(){}status(){return {state:'ready',ready:true,version:'fixture'};}}
 const electron={app:{isPackaged:packaged,setName(){},setPath(){},getVersion(){return '1'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const ctx=vm.createContext({require:n=>n==='electron'?electron:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:req(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:base,NODE_ENV:production?'production':'test'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{const u=new URL(url);assert.equal(u.origin,new URL(base).origin);const p=u.pathname,b=opts.body?JSON.parse(opts.body):null;requests.push({p,b,method:opts.method,redirect:opts.redirect,auth:opts.headers.Authorization});
   if(delayed?.path===p){const d=delayed;delayed=null;d.enter();await d.ready;}
   if(p===routes.status)return Response.json({data:{...state,unexpected_secret:'never-return',dev_code:'654321'}});
   if(p===routes.send)return Response.json({ok:true,mode:state.mode,delivery:state.mode==='dev'?'dev':'accepted',development:state.development,challenge_id,expires_in:300,retry_after:60,dev_code:code,token:'unexpected-token'});
   if(p===routes.reset){if(resetError)return Response.json({error:{code:'invalid_code',message:'unsafe provider echo 123456',dev_code:code}},{status:400});return Response.json({ok:true,requires_relogin:true,user:{id:7},token:'unexpected-login'});}
   if(p==='/api/auth/login')return Response.json({token:'fixture-account-token'});
   if(p==='/api/auth/me')return Response.json({user,org:{id:9,status:'active'},capabilities:user.capabilities});
   if(p==='/api/auth/logout')return Response.json({ok:true});
   return Response.json({data:{mode:'demo',models:[],allow_demo_fallback:true}});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();globalThis.savedToken=()=>{session={token:"still-unverified",user:null,org:null};};',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>{assert.ok(handlers.has(n),'缺少专用 '+n+' IPC');return handlers.get(n)(null,p);});
 return {call,requests,state,ctx,delay:p=>{const h=hold();delayed={...h,path:p};return h;},setResetError:v=>resetError=v};
}
test('忘记密码真实主进程 IPC：固定匿名路由/字段/挑战绑定，禁用、真实通道和失败结果不泄露验证码或token',async t=>{
 const f=fixture(t),{call,state,requests}=f,requestCount=p=>requests.filter(x=>x.p===p).length;
 const state0=await call(channels.status);
 assert.equal(state0.ok,true);assert.equal(state0.data.mode,'tencent');assert.equal(state0.data.reset_available,true);assert.equal(state0.data.dev_code_visible,false);assert.equal(Object.hasOwn(state0.data,'unexpected_secret'),false);assert.equal(Object.hasOwn(state0.data,'dev_code'),false);
 for(const p of [{phone:'123'},{phone,purpose:'bind'},{phone,token:'injected'},{phone,path:'/api/auth/phone/bind'}])assert.equal((await call(channels.send,p)).ok,false);
 assert.equal((await call(channels.reset,reset)).ok,false);assert.equal(requestCount(routes.send),0);assert.equal(requestCount(routes.reset),0);
 state.mode='disabled';state.reset_available=false;state.configured=false;assert.equal((await call(channels.send,{phone})).ok,false);assert.equal(requestCount(routes.send),0);
 state.mode='tencent';state.reset_available=true;state.configured=true;
 const sent=await call(channels.send,{phone});assert.equal(sent.ok,true);assert.equal(sent.data.challenge_id,challenge_id);assert.equal(sent.data.delivery,'accepted');assert.equal(Object.hasOwn(sent.data,'token'),false);assert.equal(Object.hasOwn(sent.data,'dev_code'),false);
 assert.deepEqual(requests.find(x=>x.p===routes.send).b,{phone,purpose:'reset'});
 for(const invalid of [{...reset,phone:'13800000992'},{...reset,challenge_id:'b'.repeat(32)},{...reset,code:'12345'},{...reset,new_password:'short'},{...reset,purpose:'bind'}])assert.equal((await call(channels.reset,invalid)).ok,false);
 assert.equal(requestCount(routes.reset),0);
 f.setResetError(true);const denied=await call(channels.reset,reset);assert.equal(denied.ok,false);assert.equal(denied.error.code,'invalid_code');assert.doesNotMatch(JSON.stringify(denied),/123456|unsafe provider echo|dev_code/);
 f.setResetError(false);const result=await call(channels.reset,reset);assert.equal(result.ok,true);assert.equal(result.data.requires_relogin,true);assert.equal(Object.hasOwn(result.data,'token'),false);assert.equal((await call('auth:me')).ok,false);assert.equal((await call(channels.reset,reset)).ok,false);assert.equal(requestCount(routes.reset),2);
 assert.deepEqual(requests.filter(x=>x.p===routes.reset).at(-1).b,reset);assert.equal(requestCount('/api/auth/login'),0);
 for(const r of requests.filter(x=>Object.values(routes).includes(x.p))){assert.equal(r.auth,undefined);assert.equal(r.redirect,'error');}
});
test('主进程拒有旧 token/登录在途及已登录账号，切换后旧匿名挑战、状态/发送结果不跨会话',async t=>{
 const {call,ctx,requests,delay}=fixture(t);
 ctx.savedToken();assert.equal((await call(channels.status)).ok,false);assert.equal((await call(channels.send,{phone})).ok,false);assert.equal(requests.filter(x=>x.p===routes.status||x.p===routes.send).length,0);await call('auth:logout');
 // Login before token issuance is already a session transition.
 const loginHold=delay('/api/auth/login'),login=call('auth:login',{account:'fixture',password:'fixture'});await loginHold.entered;
 assert.equal((await call(channels.status)).ok,false);assert.equal((await call(channels.send,{phone})).ok,false);loginHold.release();assert.equal((await login).ok,true);
 for(const [channel,p] of [[channels.status,undefined],[channels.send,{phone}],[channels.reset,reset]])assert.equal((await call(channel,p)).ok,false);
 assert.equal((await call('cloud:request',{method:'POST',path:routes.send,body:{phone,purpose:'reset'}})).ok,false);
 // Encoded traversal must not turn an org proxy request into an auth route.
 const before=requests.length;
 for(const p of ['/api/org/%2e%2e/auth/sms/send','/api/org/%2E%2E/auth/password/reset','/api/org/%2e%2e/auth/sms/status'])
   assert.equal((await call('cloud:request',{method:'POST',path:p,body:{phone,purpose:'reset'}})).ok,false);
 assert.equal(requests.length,before);
 await call('auth:logout');
 const statusHold=delay(routes.status),status=call(channels.status);await statusHold.entered;
 assert.equal((await call('auth:login',{account:'fixture',password:'fixture'})).ok,true);statusHold.release();assert.equal((await status).error.code,'session_changed');await call('auth:logout');
 const sendHold=delay(routes.send),send=call(channels.send,{phone});await sendHold.entered;assert.equal((await call(channels.send,{phone})).ok,false);
 assert.equal((await call('auth:login',{account:'fixture',password:'fixture'})).ok,true);sendHold.release();assert.equal((await send).error.code,'session_changed');
 await call('auth:logout');assert.equal((await call(channels.reset,reset)).ok,false);
 assert.equal((await call(channels.send,{phone})).ok,true);
 const resetHold=delay(routes.reset),pending=call(channels.reset,reset);await resetHold.entered;
 assert.equal((await call('auth:login',{account:'fixture',password:'fixture'})).ok,false);
 await call('auth:logout');resetHold.release();assert.equal((await pending).error.code,'session_changed');
 assert.equal((await call(channels.reset,reset)).ok,false);
});
test('只有明确未打包 loopback 非生产 dev 服务显示演示验证码；正式/远程环境 fail closed',async t=>{
 for(const [options,visible] of [[{base:'http://127.0.0.1:8787'},true],[{base:'http://127.0.0.1:8787',packaged:true},false],[{base:'http://127.0.0.1:8787',production:true},false],[{},false]]){
   const {call,state,requests}=fixture(t,options);Object.assign(state,{mode:'dev',development:true,configured:true,reset_available:true});
   const current=await call(channels.status);assert.equal(current.ok,true);assert.equal(current.data.mode,'dev');assert.equal(current.data.dev_code_visible,visible);
   const sent=await call(channels.send,{phone});assert.equal(sent.ok,visible);
   if(visible){assert.equal(sent.data.dev_code,code);assert.equal(sent.data.delivery,'dev');}
   else assert.equal(requests.filter(x=>x.p===routes.send).length,0);
 }
});
