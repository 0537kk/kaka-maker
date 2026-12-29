import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import vm from 'node:vm';import crypto from 'node:crypto';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),req=createRequire(mainPath),policy=req('./brand-identity.cjs');
const original=JSON.parse(fs.readFileSync(new URL('../brand.json',import.meta.url),'utf8')),clone={...original,slug:'starlab',product_name:'星火创客',name_en:'STAR LAB',short_name:'星火',persona:'小星',ascii_name:'StarLab',product_id:'cn.starlab.desktop',api_base:'https://starlab.fixture.invalid',accent_color:'#147D64',mark:'S'};
test('actual main VM selects white-label storage before name, exposes compiled brand/API, old-brand trusted update rejected before fixed metadata GET',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-brand-main-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const resources=path.join(d,'resources'),appData=path.join(d,'app-data'),originalData=path.join(appData,original.product_name);fs.mkdirSync(resources);fs.mkdirSync(originalData,{recursive:true});fs.writeFileSync(path.join(originalData,'session.bin'),'old fixture');
 const config=path.join(d,'brand.json');fs.writeFileSync(config,JSON.stringify(clone));const handlers=new Map(),calls=[],appCalls=[];let dataRoot=null;
 const target={platform:'darwin',arch:'arm64'},core=req('./signed-update.cjs'),client=req('./update-client.cjs'),keys=crypto.generateKeyPairSync('ed25519'),stamp=Date.now();
 const trust={schema:1,product_id:original.product_id,channel:'stable',...target,origin:'https://updates.fixture.invalid',feed_path:'updates/stable/manifest.json',key_id:'release-1',public_key:keys.publicKey.export({type:'spki',format:'pem'}).toString()};
 const newTrust={...trust,product_id:clone.product_id},trusted=core.validateUpdateTrust(newTrust,{...target,productId:clone.product_id});
 const payload={schema:1,product_id:clone.product_id,channel:'stable',...target,version:'1.1.0',sequence:1,issued_at:new Date(stamp-1000).toISOString(),expires_at:new Date(stamp+60000).toISOString(),notes:['合成白标版本'],artifact:{name:'StarLab-fixture.zip',path:'releases/StarLab-fixture.zip',bytes:123,sha256:'a'.repeat(64)}};
 const envelope=core.signUpdate({trust:trusted,privateKey:keys.privateKey,payload,now:stamp});
 const electron={app:{isPackaged:true,getPath:k=>k==='appData'?appData:dataRoot,setPath:(k,v)=>{dataRoot=v;appCalls.push(['path',k,v]);},setName:v=>appCalls.push(['name',v]),getVersion:()=> '1.0.0',whenReady:()=>({then(){}}),on(){}},
   ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable:()=>false},shell:{}};
 const context=vm.createContext({require:n=>n==='electron'?electron:n==='./brand-identity.cjs'?{...policy,loadBrandConfig:()=>policy.loadBrandConfig(config)}:n==='./update-client.cjs'?{...client,createUpdateClient:opts=>client.createUpdateClient({...opts,now:()=>stamp,fetchImpl:async(url)=>{calls.push(String(url));return new Response(JSON.stringify(envelope),{headers:{'content-type':'application/json'}});}})}:req(n),
  __dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,...target,env:{},resourcesPath:resources},console,Buffer,URL,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,fetch:async()=>{throw Error('all cloud/network denied');}});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData=app.getPath("userData");registerIpc();',context,{filename:mainPath});
 const info=await handlers.get('app:info')();assert.equal(info.brand.product_id,clone.product_id);assert.equal(info.brand.slug,clone.slug);assert.equal(info.name,clone.product_name);assert.equal(info.persona,clone.persona);assert.equal(info.apiBase,clone.api_base);assert.match(dataRoot,/starlab--cn\.starlab\.desktop$/);assert.equal(appCalls[0][0],'path');assert.equal(appCalls[1][0],'name');
 assert.deepEqual(fs.readdirSync(dataRoot),['.brand-identity.json']);assert.equal(fs.readFileSync(path.join(originalData,'session.bin'),'utf8'),'old fixture');
 // Recognize old unbound and foreign cache only as inert files, never send a
 // previously saved bearer to a new product or changed API origin.
 electron.safeStorage.isEncryptionAvailable=()=>true;
 electron.safeStorage.decryptString=bytes=>bytes.toString('utf8');
 electron.safeStorage.encryptString=text=>Buffer.from(text,'utf8');
 const sessionFile=path.join(dataRoot,'session.bin'),store=entry=>fs.writeFileSync(sessionFile,Buffer.from(JSON.stringify(entry),'utf8').toString('base64'));
 for(const binding of [undefined,{slug:original.slug,product_id:original.product_id,server_hash:'a'.repeat(64)},{slug:clone.slug,product_id:clone.product_id,server_hash:'b'.repeat(64)}]){
   store({token:'synthetic-foreign-token',binding});vm.runInContext('session={token:null,user:null,org:null};restoreSession();',context);assert.equal(vm.runInContext('session.token',context),null);
 }
 // First prove an unverified purported token cannot replace a persisted session.
 vm.runInContext('session={token:"synthetic-unverified-ticket",user:null,org:null};sessionVerified=false;persistSession();',context);
 assert.equal(JSON.parse(Buffer.from(fs.readFileSync(sessionFile,'utf8'),'base64').toString('utf8')).token,'synthetic-foreign-token');
 // This fixture specifically exercises binding a previously verified normal session.
 vm.runInContext('session={token:"synthetic-own-token",user:{id:7,role:"teacher",org_id:9,status:"active"},org:{id:9,status:"active"}};sessionVerified=true;persistSession();sessionVerified=false;session={token:null,user:null,org:null};restoreSession();',context);
 assert.equal(vm.runInContext('session.token',context),'synthetic-own-token');
 const persisted=JSON.parse(Buffer.from(fs.readFileSync(sessionFile,'utf8'),'base64').toString('utf8'));assert.equal(persisted.binding.slug,clone.slug);assert.equal(persisted.binding.product_id,clone.product_id);assert.equal(persisted.binding.server_hash,req('./account-storage.cjs').serverIdentity(clone.api_base));
 vm.runInContext('session={token:null,user:null,org:null};',context);
 assert.equal(calls.length,0);fs.writeFileSync(path.join(resources,'update-trust.json'),JSON.stringify(trust));const rejected=await handlers.get('app:check-update')(null);assert.equal(rejected.code,'invalid_update_trust');assert.equal(calls.length,0);
 fs.writeFileSync(path.join(resources,'update-trust.json'),JSON.stringify(newTrust));const ok=await handlers.get('app:check-update')(null);assert.equal(ok.status,'update_available');assert.equal(ok.artifact.url,'https://updates.fixture.invalid/releases/StarLab-fixture.zip');assert.equal(calls.length,1);assert.ok(fs.existsSync(path.join(dataRoot,'signed-update-state')));assert.equal(fs.existsSync(path.join(originalData,'signed-update-state')),false);
});
