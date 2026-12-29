import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),req=createRequire(mainPath);

test('actual Electron main/preload IPC with independently signed synthetic envelope; fixed HTTPS only on explicit zero-arg request, replay/pin persistence and no artifact fetch',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-update-main-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const resources=path.join(dir,'resources'),userData=path.join(dir,'local');fs.mkdirSync(resources);fs.mkdirSync(userData);
 const {createUpdateClient,...client}=req('./update-client.cjs'),core=req('./signed-update.cjs');
 const keys=crypto.generateKeyPairSync('ed25519'),stamp=Date.now(),target={platform:'darwin',arch:'arm64'};
 const trust={schema:1,product_id:'cn.kakamaker.desktop',channel:'stable',...target,origin:'https://fixture-updates.invalid',feed_path:'updates/stable/manifest.json',key_id:'fixture-key',public_key:keys.publicKey.export({type:'spki',format:'pem'}).toString()};
 const normalized=core.validateUpdateTrust(trust,target),payload=extra=>({schema:1,product_id:trust.product_id,channel:'stable',...target,version:'1.2.0',sequence:6,issued_at:new Date(stamp-1000).toISOString(),expires_at:new Date(stamp+3600000).toISOString(),notes:['合成版本说明'],artifact:{name:'KakaMaker-fixture.zip',path:'releases/KakaMaker-fixture.zip',bytes:100,sha256:'a'.repeat(64)},...extra});
 let envelope=core.signUpdate({trust:normalized,privateKey:keys.privateKey,payload:payload(),now:stamp}),held=null;
 const calls=[],handlers=new Map(),shellCalls=[];
 const fetchImpl=async(url,opts)=>{calls.push({url:String(url),opts});if(held)return held();return new Response(JSON.stringify(envelope),{headers:{'content-type':'application/json'}});};
 const electron={app:{isPackaged:true,setName(){},setPath(){},getVersion:()=> '1.0.0',getPath:()=>userData,whenReady:()=>({then(){}}),on(){}},
   ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable:()=>false},shell:{openExternal:async u=>shellCalls.push(u),openPath:async u=>shellCalls.push(u)}};
 const env={KAKA_CLOUD_API:'https://fixture-cloud.invalid',KAKA_UPDATE_URL:'https://untrusted.invalid/secret',KAKA_UPDATE_TRUST:path.join(dir,'untrusted.json'),KAKA_UPDATE_PUBLIC_KEY:'untrusted-secret'};
 fs.writeFileSync(env.KAKA_UPDATE_TRUST,JSON.stringify(trust));
 const context=vm.createContext({require:n=>n==='electron'?electron:n==='./update-client.cjs'?{...client,createUpdateClient:options=>createUpdateClient({...options,fetchImpl,now:()=>stamp})}:req(n),
   __dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,...target,env,resourcesPath:resources},console,Buffer,URL,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,fetch:async()=>{throw Error('non-update network denied');}});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(userData)+';registerIpc();',context,{filename:mainPath});
 let bridge;
 const preloadPath=fileURLToPath(new URL('../electron/preload.cjs',import.meta.url));
 vm.runInNewContext(fs.readFileSync(preloadPath,'utf8'),{require:n=>n==='electron'?{contextBridge:{exposeInMainWorld(name,value){assert.equal(name,'kaka');bridge=value;}},ipcRenderer:{invoke:(channel,...args)=>Promise.resolve(handlers.get(channel)(null,...args))}}:req(n)},{filename:preloadPath});
 assert.equal(calls.length,0);
 fs.writeFileSync(path.join(resources,'update.json'),JSON.stringify({version:'0.9.9',channel:'stable',notes:['legacy fixture'],feed_url:'https://evil.invalid'}));
 const offline=await bridge.app.updateInfo();assert.equal(offline.status,'offline');assert.equal(offline.has_update,false);assert.equal(offline.feed_url,undefined);assert.equal(calls.length,0);
 assert.equal((await bridge.app.checkUpdate()).status,'not_configured');assert.equal(calls.length,0);assert.deepEqual(fs.readdirSync(userData),[]);
 fs.writeFileSync(path.join(resources,'update-trust.json'),JSON.stringify(trust));
 for(const arg of [{url:'https://malicious.invalid'},undefined,{}]){const invalid=await bridge.app.checkUpdate(arg);assert.equal(invalid.code,'invalid_update_request');}
 const invalidFrame=await handlers.get('app:check-update')({sender:{mainFrame:{}},senderFrame:{}});assert.equal(invalidFrame.code,'invalid_update_request');assert.equal(calls.length,0);
 // Repeated in-flight zero-argument requests merge into a single fixed metadata GET.
 let answer;held=()=>new Promise(resolve=>answer=resolve);const first=bridge.app.checkUpdate(),second=bridge.app.checkUpdate();
 await new Promise(r=>setImmediate(r));assert.equal(calls.length,1);answer(new Response(JSON.stringify(envelope),{headers:{'content-type':'application/json'}}));held=null;
 const [a,b]=await Promise.all([first,second]);assert.equal(a.status,'update_available');assert.equal(a.signed,true);assert.equal(a.artifact.url,'https://fixture-updates.invalid/releases/KakaMaker-fixture.zip');assert.equal(b.version,a.version);
 const request=calls[0];assert.equal(request.url,'https://fixture-updates.invalid/updates/stable/manifest.json');assert.equal(request.opts.method,'GET');assert.equal(request.opts.credentials,'omit');assert.equal(request.opts.redirect,'error');assert.ok(!Object.keys(request.opts.headers).some(k=>/authorization|cookie/i.test(k)));assert.deepEqual(shellCalls,[]);
 const stateDir=path.join(userData,'signed-update-state'),file=path.join(stateDir,fs.readdirSync(stateDir).find(n=>n.endsWith('.json'))),before=fs.readFileSync(file,'utf8');
 assert.equal(JSON.parse(before).sequence,6);assert.doesNotMatch(before,/fixture|https|PUBLIC KEY|untrusted/);
 envelope=core.signUpdate({trust:normalized,privateKey:keys.privateKey,payload:payload({sequence:5}),now:stamp});
 const lower=await bridge.app.checkUpdate();assert.equal(lower.code,'update_replay');assert.equal(lower.artifact,undefined);assert.equal(fs.readFileSync(file,'utf8'),before);
 envelope=core.signUpdate({trust:normalized,privateKey:keys.privateKey,payload:payload({sequence:6,notes:['Changed content at same sequence']}),now:stamp});
 assert.equal((await bridge.app.checkUpdate()).code,'update_replay');assert.equal(fs.readFileSync(file,'utf8'),before);
 envelope={...envelope,signature:crypto.randomBytes(64).toString('base64url')};assert.equal((await bridge.app.checkUpdate()).code,'update_signature_invalid');
 assert.equal(fs.readFileSync(file,'utf8'),before);
 fs.writeFileSync(file,'malformed record');const n=calls.length;assert.equal((await bridge.app.checkUpdate()).code,'update_state_invalid');assert.equal(calls.length,n);
 assert.ok(calls.every(c=>c.url==='https://fixture-updates.invalid/updates/stable/manifest.json'));assert.deepEqual(shellCalls,[]);
});
