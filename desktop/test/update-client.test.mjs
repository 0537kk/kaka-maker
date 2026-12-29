import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import crypto from 'node:crypto';
const modulePath=fileURLToPath(new URL('../electron/update-client.cjs',import.meta.url)),req=createRequire(modulePath);
const digest=ch=>ch.repeat(64),trust={schema:1,product_id:'cn.kakamaker.desktop',channel:'stable',platform:'darwin',arch:'arm64',origin:'https://fixture.invalid',feed_path:'stable/feed.json',key_id:'fixture-key',public_key:'synthetic stub public key'};
const signed=(sequence,version,d='a')=>({available:version!=='1.0.0',product_id:trust.product_id,channel:'stable',platform:'darwin',arch:'arm64',sequence,version,issued_at:'2026-01-01T00:00:00.000Z',expires_at:'2026-01-02T00:00:00.000Z',notes:['合成发布说明'],artifact:{name:'Fixture.zip',path:'releases/Fixture.zip',url:'https://fixture.invalid/releases/Fixture.zip',bytes:123,sha256:digest('b')},prior:{sequence,version,digest:digest(d)}});
const error=(code,message='fake-internal-secret')=>Object.assign(Error(message),{code});
function compare(a,b){
 const parse=v=>{if(typeof v!=='string'||!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v))throw error('invalid_update_version');return v.split('.').map(Number);};
 const ap=parse(a),bp=parse(b);for(let i=0;i<3;i++)if(ap[i]!==bp[i])return ap[i]>bp[i]?1:-1;return 0;
}
function harness(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-update-client-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const resources=path.join(dir,'resources'),data=path.join(dir,'user');fs.mkdirSync(resources);fs.mkdirSync(data);
 const calls=[],state={reply:signed(2,'1.2.0'),packaged:true};
 const core={compareStableVersions:compare,parseStrictJson:JSON.parse,validateUpdateTrust(raw,{platform,arch,productId,channel}){
   if(raw.schema!==1||raw.platform!==platform||raw.arch!==arch||raw.product_id!==productId||raw.channel!==channel||raw.origin!==trust.origin)throw error('invalid_update_trust');
   return Object.freeze({...raw});
 },fetchSignedUpdate:async args=>{
   calls.push(args);return typeof state.reply==='function'?state.reply(args):state.reply;
 }};
 const ctx=vm.createContext({module:{exports:{}},require:n=>n==='./signed-update.cjs'?core:req(n),process:{...process,env:{KAKA_UPDATE_URL:'https://should-not-call.invalid',KAKA_UPDATE_TRUST:path.join(dir,'untrusted.json')}},Buffer,URL,TextDecoder});
 vm.runInContext(fs.readFileSync(modulePath,'utf8'),ctx,{filename:modulePath});
 const {createUpdateClient,offlineUpdateInfo}=ctx.module.exports;
 const install=(raw=trust)=>fs.writeFileSync(path.join(resources,'update-trust.json'),JSON.stringify(raw));
 const client=()=>createUpdateClient({isPackaged:()=>state.packaged,userData:()=>data,resourcesPath:()=>resources,currentVersion:()=> '1.0.0',platform:'darwin',arch:'arm64',fetchImpl:async()=>{throw Error('real fetch blocked');}});
 const stateFile=()=>path.join(data,'signed-update-state',fs.readdirSync(path.join(data,'signed-update-state')).find(x=>x.endsWith('.json')));
 return {dir,resources,data,calls,state,install,client,stateFile,offlineUpdateInfo};
}
test('offline bundled history compares stable version numerically and never returns arbitrary feed link or claims latest',t=>{
 const h=harness(t),file=path.join(h.resources,'update.json');
 const get=(version)=>h.offlineUpdateInfo({files:[file],currentVersion:'2.10.3'});
 for(const v of ['2.9.99','2.10.3','02.11.0','2.10.4-beta','999']){fs.writeFileSync(file,JSON.stringify({version:v,notes:['合成'],feed_url:'https://untrusted.invalid',arbitrary:'private'}));const r=get(v);assert.equal(r.status,'offline');assert.equal(r.has_update,false);assert.equal(r.signed,false);assert.equal(r.feed_url,undefined);assert.equal(r.arbitrary,undefined);}
 fs.writeFileSync(file,JSON.stringify({version:'2.11.0',notes:['仅历史说明'],feed_url:'https://untrusted.invalid'}));assert.equal(get().has_update,true);
 fs.rmSync(file);assert.equal(get().has_update,false);assert.equal(h.calls.length,0);
});
test('no network or state written for dev/missing/invalid trust; configured trust only read packaged resource',async t=>{
 const h=harness(t),c=h.client(),untrustedPath=path.join(h.dir,'untrusted.json');fs.writeFileSync(untrustedPath,JSON.stringify(trust));
 assert.equal(h.calls.length,0);assert.equal((await c.check()).status,'not_configured');assert.equal(h.calls.length,0);assert.deepEqual(fs.readdirSync(h.data),[]);
 h.install();h.state.packaged=false;assert.equal((await c.check()).status,'not_configured');assert.equal(h.calls.length,0);
 h.state.packaged=true;h.install({...trust,platform:'win32'});const invalid=await c.check();assert.equal(invalid.status,'error');assert.equal(invalid.code,'invalid_update_trust');assert.equal(h.calls.length,0);assert.doesNotMatch(invalid.message,/fake-internal-secret/);assert.deepEqual(fs.readdirSync(h.data),[]);
});
test('explicit signed check coalesces, persists only monotonic prior, rejects replay/equivocation/failed pin without exposing link',async t=>{
 const h=harness(t);h.install();const c=h.client();
 let finish;h.state.reply=()=>new Promise(resolve=>finish=resolve);
 const one=c.check(),two=c.check();assert.equal(h.calls.length,1);finish(signed(7,'1.2.0'));const [a,b]=await Promise.all([one,two]);
 assert.equal(a.status,'update_available');assert.equal(a.signed,true);assert.equal(a.artifact.url,'https://fixture.invalid/releases/Fixture.zip');assert.equal(a.artifact.sha256,digest('b'));assert.equal(b.version,a.version);
 const file=h.stateFile(),stored=fs.readFileSync(file,'utf8');assert.deepEqual(JSON.parse(stored),{schema:1,sequence:7,version:'1.2.0',digest:digest('a')});assert.doesNotMatch(stored,/fixture|https|public_key|student|artifact/);
 const reload=h.client();
 for(const r of [signed(6,'1.2.0'),signed(7,'1.2.0','c'),signed(8,'1.1.0')]){
   h.state.reply=r;const rejected=await reload.check();assert.equal(rejected.status,'error');assert.equal(rejected.code,'update_replay');assert.equal(rejected.artifact,undefined);assert.equal(fs.readFileSync(file,'utf8'),stored);
 }
 h.state.reply=()=>{throw error('update_signature_invalid','dangerous raw provider text');};const failed=await reload.check();assert.equal(failed.status,'error');assert.equal(failed.code,'update_signature_invalid');assert.equal(failed.artifact,undefined);assert.doesNotMatch(failed.message,/dangerous/);
 h.state.reply=signed(7,'1.2.0');assert.equal((await reload.check()).status,'update_available');assert.equal(h.calls.at(-1).prior.sequence,7);
 h.state.reply=signed(9,'1.3.0','d');assert.equal((await reload.check()).version,'1.3.0');assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).sequence,9);
 fs.writeFileSync(file,'{"schema":1,"sequence":1,"sequence":2,"version":"1.0.0","digest":"'+digest('a')+'"}\n');
 const count=h.calls.length;assert.equal((await reload.check()).code,'update_state_invalid');assert.equal(h.calls.length,count);
});
test('concurrent client processes never overwrite higher verified sequence; failed writes expose no artifact',async t=>{
 const h=harness(t);h.install();const a=h.client(),b=h.client();
 let first;h.state.reply=()=>new Promise(resolve=>first=resolve);const slow=a.check();
 h.state.reply=signed(12,'1.4.0');assert.equal((await b.check()).status,'update_available');first(signed(10,'1.3.0'));
 const stale=await slow;assert.equal(stale.code,'update_replay');assert.equal(stale.artifact,undefined);
 const file=h.stateFile(),before=fs.readFileSync(file,'utf8');
 fs.writeFileSync(file+'.lock','blocked');h.state.reply=signed(13,'1.5.0','e');const busy=await b.check();assert.equal(busy.code,'update_state_busy');assert.equal(busy.artifact,undefined);assert.equal(fs.readFileSync(file,'utf8'),before);fs.rmSync(file+'.lock');
 // Same process remembers a successfully verified but not-yet-committed high water.
 h.state.reply=signed(12,'1.4.0');assert.equal((await b.check()).code,'update_replay');h.state.reply=signed(13,'1.5.0','e');assert.equal((await b.check()).status,'update_available');
});

test('state directory replaced during in-flight signed check cannot receive new state or return artifact',async t=>{
 const h=harness(t);h.install();const c=h.client();let finish;h.state.reply=()=>new Promise(resolve=>finish=resolve);
 const pending=c.check(),stateDir=path.join(h.data,'signed-update-state'),oldDir=stateDir+'-old';
 fs.renameSync(stateDir,oldDir);fs.mkdirSync(stateDir,{mode:0o700});finish(signed(7,'1.2.0'));
 const result=await pending;assert.equal(result.code,'update_state_invalid');assert.equal(result.artifact,undefined);
 assert.deepEqual(fs.readdirSync(stateDir),[]);assert.deepEqual(fs.readdirSync(oldDir),[]);
});
