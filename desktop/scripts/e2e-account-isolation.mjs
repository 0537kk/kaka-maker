#!/usr/bin/env node
// Real current-source Electron IPC isolation check. Does not require an installed Hermes
// runtime or generate media. Build renderer first, then:
// node desktop/scripts/e2e-account-isolation.mjs
// Uses only an isolated SQLite API on an ephemeral loopback port and temporary userData/HOME.
// The synthetic API removes ai.use so model services cannot be contacted by this test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(import.meta.url);
const {_electron:electron}=require('../../admin-web/node_modules/playwright-core');
const exe=path.join(desktop,'node_modules','electron','dist','Electron.app','Contents','MacOS','Electron');
assert.ok(fs.existsSync(exe),'Current-source Electron executable is unavailable');
assert.ok(fs.existsSync(path.join(desktop,'dist','index.html')),'Build desktop renderer first');
const temp=fs.mkdtempSync('/tmp/kaka-account-isolation-');
const userData=path.join(temp,'userdata'), cloudData=path.join(temp,'cloud'), home=path.join(temp,'home'), tmp=path.join(temp,'tmp');
for(const dir of [userData,cloudData,home,tmp])fs.mkdirSync(dir,{recursive:true});
process.env.NODE_ENV='test';
if(process.env.KAKA_E2E_SMS){process.env.KAKA_SMS_MODE='dev';process.env.KAKA_SMS_OTP_SECRET=crypto.randomBytes(32).toString('hex');}
process.env.KAKA_DATA_DIR=cloudData;
process.env.KAKA_DB=path.join(cloudData,'rbac.sqlite');
process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');
process.env.KAKA_TOKEN_TTL='3600';
const {openDb,insertRow,row}=await import('../../cloud-api/src/db.js');
const {hashPassword}=await import('../../cloud-api/src/auth.js');
const {buildApp}=await import('../../cloud-api/src/app.js');
let db,app,server,client;
const passed=[];
function pass(name) {passed.push(name);console.log('PASS '+name);}
const password=crypto.randomBytes(18).toString('base64url');
const sentinel='SYNTHETIC ACCOUNT A PRIVATE CONTENT';
const legacyMarker='LEGACY ORIGINAL MUST REMAIN';
const legacyId='p-legacy-unowned';
const legacyRoot=path.join(userData,'projects',legacyId);
fs.mkdirSync(legacyRoot,{recursive:true});
fs.writeFileSync(path.join(legacyRoot,'meta.json'),JSON.stringify({id:legacyId,title:'Unassigned legacy fixture'}));
fs.writeFileSync(path.join(legacyRoot,'index.html'),legacyMarker);
const scopeFor=(info,account)=>{
  const p=info?.paths?.projects;
  assert.ok(p&&path.isAbsolute(p),'Authenticated account must have a project scope');
  const root=fs.realpathSync(p),base=fs.realpathSync(userData);
  assert.ok(root.startsWith(base+path.sep),'Scope escaped temporary userdata');
  assert.ok(root.endsWith(path.join('org-'+account.org,'user-'+account.id,'projects')),'Scope does not encode verified account identity');
  assert.ok(!root.startsWith(path.join(base,'projects')+path.sep),'Legacy root exposed');
  return root;
};
try {
  db=openDb(process.env.KAKA_DB);
  const orgA=insertRow(db,'orgs',{name:'Electron isolation test A',code:'ELECTRON-A'});
  const orgB=insertRow(db,'orgs',{name:'Electron isolation test B',code:'ELECTRON-B'});
  let i=0;
  const add=(org,role='student')=>{
    const account='1399988'+String(++i).padStart(4,'0');
    const id=insertRow(db,'users',{phone:account,name:'Synthetic '+role+' '+i,role,org_id:org,status:'active',password_hash:hashPassword(password)});
    return {account,id,org,role};
  };
  const a=add(orgA),b=add(orgA),c=add(orgB),platform=add(null,'platform_admin'),recoveryUser=add(orgB);
  app=await buildApp({db,cloudDir:path.join(cloudData,'files')});
  let blockedAiCalls=0,updateFixtureRequests=0;
  // Deliberately expose a restricted test capability subset, while all auth, data and
  // authorization requests still execute the production Fastify handlers over test SQLite.
  server=http.createServer(async(req,res)=>{
    try {
      if(/^\/(?:updates?|releases)(?:\/|\?|$)/.test(req.url))updateFixtureRequests++;
      if(req.url.startsWith('/api/org/ai/')) {blockedAiCalls++;res.writeHead(403,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'forbidden',message:'AI disabled in isolation fixture'}}));return;}
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const headers={...req.headers};delete headers.connection;delete headers['content-length'];delete headers['transfer-encoding'];
      const payload=chunks.length?Buffer.concat(chunks):undefined;
      const answer=await app.inject({method:req.method,url:req.url,headers,payload});
      let data=answer.body;
      if(answer.statusCode===200 && ['/api/auth/login','/api/auth/me'].includes(req.url)) {
        const fixture=JSON.parse(data);
        const filter=x=>x!=='ai.use';
        fixture.capabilities=(fixture.capabilities||[]).filter(filter);
        fixture.user.capabilities=(fixture.user.capabilities||[]).filter(filter);
        data=JSON.stringify(fixture);
      }
      const out={...answer.headers};delete out['content-length'];delete out.connection;delete out['transfer-encoding'];
      res.writeHead(answer.statusCode,out);res.end(data);
    } catch(e) {res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'test_fixture_failure',message:'Fixture failed'}}));}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const api='http://127.0.0.1:'+server.address().port;
  const isolatedEnv={
    PATH:process.env.PATH||'/usr/bin:/bin:/usr/sbin:/sbin',
    HOME:home,TMPDIR:tmp,LANG:'en_US.UTF-8',NODE_ENV:'test',
    KAKA_USER_DATA:userData,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:api,KAKA_DEVTOOLS:'',
    KAKA_RUNTIME_DIR:path.join(temp,'runtime'),KAKA_RUNTIME_MIRROR:api+'/runtime',
    // Fail closed if old startup code attempts to launch Hermes: never fall back to a
    // user's existing engine installation or download a runtime.
    KAKA_PYTHON:process.env.KAKA_E2E_PYTHON || path.join(temp,'disabled-python-for-isolation-test'),
  };
  client=await electron.launch({executablePath:exe,args:[desktop],cwd:desktop,env:isolatedEnv,timeout:30000});
  const page=await client.firstWindow({timeout:30000});
  await page.waitForFunction(()=>!!window.kaka?.projects,null,{timeout:15000});
  const native=await client.evaluate(({app})=>({userData:app.getPath('userData'),packaged:app.isPackaged}));
  assert.equal(native.packaged,false,'Never test an old packaged binary here');
  assert.equal(fs.realpathSync(native.userData),fs.realpathSync(userData),'Electron is not using isolated userdata');
  const info=()=>page.evaluate(()=>window.kaka.app.info());
  const login=async(user)=>{
    const result=await page.evaluate(({account,password})=>window.kaka.auth.login({account,password}),{account:user.account,password});
    assert.ok(result.ok,'Fixture account login failed: '+String(result.error?.code||result.error?.message||'unknown'));
    assert.equal(result.user.id,user.id);
    assert.ok(!result.capabilities.includes('ai.use'),'Model permission must remain disabled in this test');
    const me=await page.evaluate(()=>window.kaka.auth.me());assert.equal(me.user.id,user.id);
  };
  const logout=()=>page.evaluate(()=>window.kaka.auth.logout());
  const list=()=>page.evaluate(()=>window.kaka.projects.list());
  const preview=(id,file='index.html')=>client.evaluate(async({net},{id,file})=>{const res=await net.fetch('kaka://'+id+'/'+file);return {status:res.status,text:await res.text()};},{id,file});
  const call=(operation,arg)=>page.evaluate(async({operation,arg})=>{try{return {ok:true,value:await window.kaka.projects[operation](arg)};}catch(e){return {ok:false,message:e.message};}},{operation,arg});
  assert.equal((await info()).paths.projects,null);
  assert.equal((await call('list')).ok,false);
  pass('未验证身份没有工作区路径且IPC拒绝');
  // A development/current-source app has no embedded trusted update feed.
  // The genuine preload/main IPC may be called explicitly, but never invents
  // a signed update or sends the caller's credentials to the fixture API.
  const offlineUpdate=await page.evaluate(()=>window.kaka.app.updateInfo());
  assert.equal(offlineUpdate.status,'offline');assert.equal(offlineUpdate.signed,false);
  const unconfiguredUpdate=await page.evaluate(()=>window.kaka.app.checkUpdate());
  assert.equal(unconfiguredUpdate.status,'not_configured');assert.equal(unconfiguredUpdate.signed,false);
  assert.equal(unconfiguredUpdate.artifact,undefined);assert.equal(updateFixtureRequests,0);
  pass('真实Electron未配置签名更新源时显式检查安全拒绝，不显示下载链接');

  if(process.env.KAKA_E2E_SMS){
    // Explicit dev SMS service; this synthetic number will never receive a real message.
    const rec=await page.evaluate(()=>window.kaka.auth.recoveryStatus());assert.ok(rec.ok);assert.equal(rec.data.mode,'dev');assert.equal(rec.data.reset_available,true);
    const sent=await page.evaluate(phone=>window.kaka.auth.sendResetCode({phone}),recoveryUser.account);assert.ok(sent.ok,sent.error?.message);assert.match(sent.data.dev_code,/^\d{6}$/);
    const candidate='FixtureNew-'+crypto.randomBytes(10).toString('base64url');
    const resetArgs={phone:recoveryUser.account,code:sent.data.dev_code,new_password:candidate,challenge_id:sent.data.challenge_id};
    const invalid=await page.evaluate(args=>window.kaka.auth.resetPassword({...args,challenge_id:'invalid-challenge'}),resetArgs);assert.equal(invalid.ok,false);
    const changed=await page.evaluate(args=>window.kaka.auth.resetPassword(args),resetArgs);assert.ok(changed.ok,changed.error?.message);
    assert.equal((await info()).paths.projects,null);
    const previous=await page.evaluate(({account,password})=>window.kaka.auth.login({account,password}),{account:recoveryUser.account,password});assert.equal(previous.ok,false);
    const valid=await page.evaluate(({account,password})=>window.kaka.auth.login({account,password}),{account:recoveryUser.account,password:candidate});assert.ok(valid.ok);
    const inSession=await page.evaluate(phone=>window.kaka.auth.sendResetCode({phone}),recoveryUser.account);assert.equal(inSession.ok,false);
    await logout();
    pass('真实Electron专用找回密码IPC：测试验证码、旧挑战拒绝、重置不自动登录及登录态禁止');
  }
  await login(a);
  const aRoot=scopeFor(await info(),a);
  assert.ok(!(await list()).some(x=>x.id===legacyId));
  const created=await call('create',{title:'Account A project'});assert.ok(created.ok,created.message);
  const id=created.value.meta.id;
  assert.ok((await call('write',{id,path:'index.html',content:sentinel})).ok);
  assert.equal((await call('read',{id,path:'index.html'})).value.content,sentinel);
  const fileA=path.join(aRoot,id,'index.html');assert.equal(fs.readFileSync(fileA,'utf8'),sentinel);
  const ownPreview=await preview(id);assert.equal(ownPreview.status,200);assert.equal(ownPreview.text,sentinel);
  const linked=path.join(aRoot,id,'unsafe-link.html');fs.symlinkSync(path.join(legacyRoot,'index.html'),linked);
  try{assert.equal((await call('read',{id,path:'unsafe-link.html'})).ok,false);const result=await preview(id,'unsafe-link.html');assert.ok([403,404].includes(result.status));assert.notEqual(result.text,legacyMarker);}finally{fs.unlinkSync(linked);}
  pass('账号A写入并原生预览自己的工作区；拒绝链接越界，不读取旧无归属数据');
  // Current-source native checkpoint API: no Hermes or actual user files.
  const epoch=()=>page.evaluate(async()=> (await window.kaka.auth.me()).session_epoch);
  const cpCall=(op,args)=>page.evaluate(async({op,args})=>window.kaka.checkpoints[op](args),{op,args});
  const checkpointEpoch=await epoch(),cpEnv={projectId:id,expectedEpoch:checkpointEpoch};
  const cp=await cpCall('create',{...cpEnv,label:'Synthetic checkpoint A'});assert.ok(cp.ok,cp.error?.message);
  const cpId=cp.data.id;
  assert.ok((await call('write',{id,path:'index.html',content:'changed after checkpoint',expectedGeneration:0})).ok);
  assert.ok((await call('write',{id,path:'new.txt',content:'new after checkpoint',expectedGeneration:0})).ok);
  const before=await cpCall('preview',{...cpEnv,checkpointId:cpId});assert.ok(before.ok,before.error?.message);assert.ok(before.data.changes.length>=2);
  const request={...cpEnv,checkpointId:cpId,expectedTreeHash:before.data.currentTreeHash,expectedCheckpointHash:before.data.checkpointTreeHash,confirmed:true};
  const stale=await cpCall('restore',{...request,expectedTreeHash:'0'.repeat(64)});assert.equal(stale.ok,false);assert.equal(fs.readFileSync(fileA,'utf8'),'changed after checkpoint');
  const lease=await call('beginSync',{id,expectedEpoch:checkpointEpoch,expectedGeneration:0,operation:'sync'});assert.ok(lease.ok&&lease.value.ok);
  const conflict=await cpCall('restore',request);assert.equal(conflict.ok,false);
  assert.ok((await call('endSync',{id,expectedEpoch:checkpointEpoch,lockId:lease.value.data.lockId})).value.ok);
  const restored=await cpCall('restore',request);assert.ok(restored.ok,restored.error?.message);assert.equal(restored.data.fileGeneration,1);
  assert.equal(fs.readFileSync(fileA,'utf8'),sentinel);assert.equal(fs.existsSync(path.join(aRoot,id,'new.txt')),false);
  assert.equal((await preview(id)).text,sentinel);
  const checkpointList=await cpCall('list',cpEnv);assert.ok(checkpointList.ok);assert.ok(checkpointList.data.some(x=>x.id===restored.data.backup.id));
  assert.equal((await call('write',{id,path:'index.html',content:'stale overwrite',expectedGeneration:0})).ok,false);
  assert.equal(fs.readFileSync(fileA,'utf8'),sentinel);
  pass('真实Electron创建检查点、预览和恢复前备份；过期预览、同步锁和旧文件代际拒绝');
  if(process.env.KAKA_E2E_PYTHON){
    // A real CPython child, only synthetic code via the restricted interpreter.
    const sessionEpoch=await epoch(),generation=restored.data.fileGeneration;
    const write=async(code)=>{const v=await call('write',{id,path:'lesson.py',content:code,expectedEpoch:sessionEpoch,expectedGeneration:generation});assert.ok(v.ok,v.message);};
    const source=()=>call('read',{id,path:'lesson.py',expectedEpoch:sessionEpoch,expectedGeneration:generation});
    const activate=async(projectId,gen)=>{const a=await call('activate',{id:projectId,expectedEpoch:sessionEpoch,expectedGeneration:gen});assert.ok(a.ok&&a.value.ok,a.message||a.value?.error?.message);};
    await activate(id,generation);
    await page.evaluate(()=>{window.__pythonEvents=[];window.kaka.projects.onRunEvent(event=>window.__pythonEvents.push(event));});
    const events=(runId)=>page.evaluate(runId=>window.__pythonEvents.filter(x=>x.runId===runId),runId);
    const awaitEvent=async(runId,predicate)=>page.waitForFunction(({runId,predicate})=>window.__pythonEvents.some(x=>x.runId===runId&&(predicate==='exit'?x.type==='exit'||x.type==='error':x.type==='output'&&x.text.includes(predicate))),{runId,predicate},{timeout:12000});
    const start=async(runId,mode='education',hash)=>{const r=await source();assert.ok(r.value.sourceHash);return call('runFile',{id,path:'lesson.py',runId,expectedEpoch:sessionEpoch,expectedGeneration:generation,expectedSourceHash:hash||r.value.sourceHash,mode,...(mode==='native'?{confirmedNative:true}:{})});};
    await write('name = input("Synthetic input? ")\nprint("Hello", name)\nfor i in range(3):\n    print(i)\n');
    const runId='run_python_e2e_'+crypto.randomBytes(8).toString('hex');
    const wrong=await start('run_bad_hash_'+crypto.randomBytes(8).toString('hex'),'education','0'.repeat(64));assert.ok(!wrong.ok||!wrong.value.ok);
    const native=await start('run_native_denied_'+crypto.randomBytes(8).toString('hex'),'native');assert.ok(!native.ok||!native.value.ok);
    const started=await start(runId);assert.ok(started.ok&&started.value.ok,started.message||started.value?.error?.message);
    await awaitEvent(runId,'Synthetic input?');
    const input=await call('writeRun',{runId,projectId:id,expectedEpoch:sessionEpoch,expectedGeneration:generation,text:'Fixture'});
    assert.ok(input.ok&&input.value.ok);
    await awaitEvent(runId,'exit');
    const result=await events(runId),output=result.filter(x=>x.type==='output').map(x=>x.text).join('');
    assert.match(output,/Hello Fixture/);assert.match(output,/0\s+1\s+2/);assert.equal(result.find(x=>x.type==='exit').code,0);
    assert.ok(result.every(e=>e.epoch===sessionEpoch&&e.projectId===id&&e.generation===generation&&e.mode==='education'));
    pass('真实教学Python交互输入、循环输出、源哈希校验，学生完整模式拒绝');
    await write('open("forbidden-test.txt", "w")\n');
    const blockedId='run_blocked_'+crypto.randomBytes(8).toString('hex');const blocked=await start(blockedId);assert.ok(blocked.ok&&blocked.value.ok);await awaitEvent(blockedId,'exit');
    assert.notEqual((await events(blockedId)).find(x=>x.type==='exit')?.code,0);
    assert.equal(fs.existsSync(path.join(aRoot,id,'forbidden-test.txt')),false);
    await write('value = input("Waiting for stop")\nprint(value)\n');
    const stopId='run_stop_'+crypto.randomBytes(8).toString('hex');const waiting=await start(stopId);assert.ok(waiting.ok&&waiting.value.ok);await awaitEvent(stopId,'Waiting for stop');
    const other=await call('create',{title:'Synthetic next project'});assert.ok(other.ok);await activate(other.value.meta.id,other.value.fileGeneration??0);
    const oldInput=await call('writeRun',{runId:stopId,projectId:id,expectedEpoch:sessionEpoch,expectedGeneration:generation,text:'late'});assert.ok(!oldInput.ok||!oldInput.value.ok);
    await activate(id,generation);pass('教学模式禁止文件IO，切换项目停止旧Python且旧输入拒绝');
  }
  // Explicit new chat uses the currently activated project and persisted chat hash.
  const chatEpoch=await epoch(),chatGen=restored.data.fileGeneration,chatEnv={projectId:id,expectedEpoch:chatEpoch,expectedGeneration:chatGen};
  const chatCall=(op,args)=>page.evaluate(async({op,args})=>window.kaka.chats[op](args),{op,args});
  const activated=await call('activate',{id,expectedEpoch:chatEpoch,expectedGeneration:chatGen});assert.ok(activated.ok&&activated.value.ok);
  const chatMessages=[{role:'user',content:'Synthetic old conversation',at:'2026-01-01T00:00:00.000Z'},{role:'assistant',content:'Synthetic old reply',at:'2026-01-01T00:00:01.000Z'}];
  const saved=await call('saveMessages',{id,messages:chatMessages,expectedEpoch:chatEpoch,expectedGeneration:chatGen});assert.ok(saved.ok&&saved.value.ok);
  const chatCurrent=await chatCall('current',chatEnv);assert.ok(chatCurrent.ok);assert.equal(chatCurrent.data.messageCount,2);
  const requestChat={...chatEnv,label:'Synthetic archived conversation',expectedCurrentHash:chatCurrent.data.currentHash,confirmed:true};
  const rejectedChat=await chatCall('startNew',{...requestChat,expectedCurrentHash:'0'.repeat(64)});assert.equal(rejectedChat.ok,false);
  const archived=await chatCall('startNew',requestChat);assert.ok(archived.ok,archived.error?.message);assert.equal(archived.data.fileGeneration,chatGen+1);assert.equal(archived.data.messageCount,0);
  const fresh=await call('get',{id,expectedEpoch:chatEpoch});assert.ok(fresh.ok);assert.deepEqual(fresh.value.messages,[]);assert.equal(fs.readFileSync(fileA,'utf8'),sentinel);
  const archiveId=archived.data.archive.id,newChatEnv={...chatEnv,expectedGeneration:chatGen+1};
  const newActive=await call('activate',{id,expectedEpoch:chatEpoch,expectedGeneration:chatGen+1});assert.ok(newActive.ok&&newActive.value.ok);
  const history=await chatCall('read',{...newChatEnv,archiveId});assert.ok(history.ok);assert.deepEqual(history.data.messages,chatMessages);
  const oldSave=await call('saveMessages',{id,messages:chatMessages,expectedEpoch:chatEpoch,expectedGeneration:chatGen});assert.ok(!oldSave.ok||!oldSave.value.ok);
  assert.deepEqual((await call('get',{id,expectedEpoch:chatEpoch})).value.messages,[]);
  pass('真实Electron显式归档旧聊天并开启空上下文；旧代际拒绝且作品文件保持');
  assert.ok((await logout()).ok);
  assert.equal((await info()).paths.projects,null);
  assert.equal((await call('read',{id,path:'index.html'})).ok,false);
  const signedOutPreview=await preview(id);assert.ok([403,404].includes(signedOutPreview.status));assert.notEqual(signedOutPreview.text,sentinel);
  pass('退出后立即移除项目入口与原生预览');
  for(const account of [b,c]) {
    await login(account);
    const accountRoot=scopeFor(await info(),account);
    assert.notEqual(accountRoot,aRoot);
    assert.ok(!(await list()).some(x=>x.id===id));
    assert.equal((await call('get',{id})).ok,false);
    assert.equal((await cpCall('list',{projectId:id,expectedEpoch:await epoch()})).ok,false);
    assert.equal((await chatCall('read',{projectId:id,expectedEpoch:await epoch(),expectedGeneration:0,archiveId})).ok,false);
    assert.equal((await call('read',{id,path:'index.html'})).ok,false);
    assert.equal((await call('delete',{id})).ok,false);
    const deniedPreview=await preview(id);assert.ok([403,404].includes(deniedPreview.status));assert.notEqual(deniedPreview.text,sentinel);
    assert.equal((await call('write',{id,path:'index.html',content:'overwrite attempt'})).ok,false);
    assert.equal((await call('rename',{id,title:'overwrite attempt'})).ok,false);
    const other=await call('create',{title:'Independent account project'});
    assert.ok(other.ok);assert.notEqual(other.value.meta.id,id);
    assert.equal(fs.readFileSync(fileA,'utf8'),sentinel);
    pass((account.org===a.org?'同机构其他账号':'跨机构账号')+'无法枚举、读取或删除A作品');
    await logout();
  }
  await login(platform);
  assert.equal((await info()).paths.projects,null);
  assert.equal((await call('list')).ok,false);
  await logout();
  pass('总管理员不获得机构创作目录');
  await login(a);
  assert.equal(scopeFor(await info(),a),aRoot);
  assert.ok((await list()).some(x=>x.id===id));
  assert.equal((await call('read',{id,path:'index.html'})).value.content,sentinel);
  // Existing unowned legacy content is preserved bit-for-bit; no migration guesses.
  assert.equal(fs.readFileSync(path.join(legacyRoot,'index.html'),'utf8'),legacyMarker);
  assert.ok(!(await list()).some(x=>x.id===legacyId));
  pass('重新登录A恢复自己的作品且原旧目录保持原样');
  // Token revocation must also detach scope once the app verifies the identity.
  db.prepare('UPDATE users SET token_version=token_version+1 WHERE id=?').run(a.id);
  const revoked=await page.evaluate(()=>window.kaka.auth.me());
  assert.equal(revoked.ok,false);
  assert.equal((await info()).paths.projects,null);
  assert.equal((await call('list')).ok,false);
  assert.equal(fs.readFileSync(fileA,'utf8'),sentinel);
  pass('服务端撤销会话后工作区断开、数据保留');
  // An already signed token cannot outlive the account's explicit deadline.
  // This database is a throwaway fixture; no real user data or service is touched.
  await login(a);
  db.prepare('UPDATE users SET account_expires_at=? WHERE id=?').run(new Date(Date.now()-5000).toISOString(),a.id);
  const deadline=await page.evaluate(()=>window.kaka.auth.me());
  assert.equal(deadline.ok,false);assert.equal(deadline.error.code,'account_expired');
  assert.equal((await info()).paths.projects,null);assert.equal((await call('list')).ok,false);
  const expiredLogin=await page.evaluate(({account,password})=>window.kaka.auth.login({account,password}),{account:a.account,password});
  assert.equal(expiredLogin.ok,false);assert.equal(expiredLogin.error.code,'account_expired');
  assert.equal(fs.readFileSync(fileA,'utf8'),sentinel);
  db.prepare('UPDATE users SET account_expires_at=?,token_version=token_version+1 WHERE id=?').run(new Date(Date.now()+3600000).toISOString(),a.id);
  await login(a);assert.equal(scopeFor(await info(),a),aRoot);assert.equal((await call('read',{id,path:'index.html'})).value.content,sentinel);
  pass('真实Electron中账号精准到期拒新登录并立即分离工作区，续期后原作品仍在');
  console.log(JSON.stringify({passed:passed.length,blockedAiCalls,verification:'current-source Electron IPC, no Hermes generation'},null,2));
} finally {
  try{await client?.close();}finally{
    try {if(server)await new Promise(resolve=>server.close(resolve));}finally{
      try{await app?.close();}finally{try{db?.close();}finally{fs.rmSync(temp,{recursive:true,force:true});}}
    }
  }
}
