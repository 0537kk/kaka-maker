import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {openDb,insertRow,row,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp,VERSION} from '../src/app.js';
import {signToken} from '../src/auth.js';

const OPS='/api/admin/operations/status';
const READY='/api/ready';
const prod={NODE_ENV:'production'};
function envFor(t,values){
  const prior=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));
  for(const [k,v] of Object.entries(values)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  t.after(()=>{for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
}
async function fixture(t,{production=false,proxy,logger=false}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ops-fixture-')),file=path.join(dir,'fixture.sqlite'),cloudDir=path.join(dir,'cloud'),runtimeDir=path.join(dir,'mirror');
  fs.mkdirSync(cloudDir);fs.mkdirSync(runtimeDir);
  envFor(t,{NODE_ENV:production?'production':'test',KAKA_TRUST_PROXY:undefined,KAKA_TRUSTED_PROXY_CIDRS:proxy,
    KAKA_JWT_SECRET:crypto.randomBytes(40).toString('hex'),KAKA_RUNTIME_DIR:runtimeDir});
  const db=openDb(file);
  const org=insertRow(db,'orgs',{name:'Synthetic org',code:'OPS'});
  const ids={};
  for(const [i,role] of ['platform_admin','org_admin','teacher','student'].entries())ids[role]=insertRow(db,'users',{name:'Synthetic '+role,phone:'1381089'+String(i).padStart(4,'0'),role,org_id:role==='platform_admin'?null:org,status:'active',password_hash:'fixture'});
  const auth=role=>'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[ids[role]]));
  const app=await buildApp({db,cloudDir,logger});let closed=false;
  const closeDb=()=>{if(!closed){db.close();closed=true;}};
  t.after(async()=>{await app.close();closeDb();fs.rmSync(dir,{recursive:true,force:true});});
  function call(url,role,opts={}){return app.inject({method:'GET',...opts,url,headers:{...(role?{authorization:auth(role)}:{}),...(opts.headers||{})}});}
  return {dir,file,cloudDir,runtimeDir,db,app,closeDb,call,auth};
}
const noStore=res=>assert.match(res.headers['cache-control'],/no-store/i);
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const countsKeys=['total','success','redirect','client_error','server_error','other'];

test('explicit trusted proxy CIDRs only; reject all-proxy production legacy flag and malformed/wildcard/broad mapped ranges',async()=>{
  const {trustedProxyConfig}=await import('../src/ops-config.js');
  assert.equal(trustedProxyConfig({}),false);
  assert.equal(trustedProxyConfig(prod),false);
  assert.equal(trustedProxyConfig({KAKA_TRUST_PROXY:'true'}),true);
  assert.equal(trustedProxyConfig({...prod,KAKA_TRUST_PROXY:'false'}),false);
  assert.deepEqual(trustedProxyConfig({...prod,KAKA_TRUST_PROXY:'true',KAKA_TRUSTED_PROXY_CIDRS:'127.0.0.1, 127.0.0.1/32,10.1.2.3/24,2001:0DB8:0:0::/64,2001:db8::/64,::ffff:192.0.2.5'}),['127.0.0.1','10.1.2.0/24','2001:db8::/64','192.0.2.5']);
  assert.deepEqual(trustedProxyConfig({...prod,KAKA_TRUSTED_PROXY_CIDRS:'::1'}),['::1']);
  const reject=env=>assert.throws(()=>trustedProxyConfig(env),e=>e.code==='invalid_trusted_proxy_config'&&!String(e.message).includes('secret-marker'));
  reject({...prod,KAKA_TRUST_PROXY:'true'});
  reject({...prod,KAKA_TRUST_PROXY:'false',KAKA_TRUSTED_PROXY_CIDRS:'127.0.0.1'});
  for(const v of ['*','all','loopback','10.0.0.1/0','0.0.0.0/0','0.0.0.1/1','::/0','::ffff:0.0.0.1/97','::ffff:0.0.0.0/96','::fffe:0:0/95','192.0.2.2/33','2001:db8::/129','127.0.0.01','127.0.0.1/255.255.255.0','fe80::1%en0','[::1]','10.0.0.1,','10.0.0.1,,10.0.0.2','10.0.0.1\n','secret-marker','a'.repeat(4097),Array(65).fill('127.0.0.1').join(',')])reject({...prod,KAKA_TRUSTED_PROXY_CIDRS:v});
  assert.deepEqual(trustedProxyConfig({...prod,KAKA_TRUSTED_PROXY_CIDRS:'::ffff:c000:0200/120'}),['192.0.2.0/24']);
});

test('startup rejects unbounded production proxy trust before creating a new application database',async t=>{
  envFor(t,{NODE_ENV:'production',KAKA_JWT_SECRET:crypto.randomBytes(40).toString('hex'),KAKA_TRUST_PROXY:'true',KAKA_TRUSTED_PROXY_CIDRS:undefined});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ops-invalid-')),file=path.join(dir,'must-not-exist.sqlite');
  envFor(t,{KAKA_DB:file});t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  await assert.rejects(buildApp(),e=>e.code==='invalid_trusted_proxy_config');
  assert.equal(fs.existsSync(file),false);
});

test('trusted immediate proxy only can establish HTTPS; untrusted forwarded proto and forged forwarded addresses denied before parsing institutional protection/report bodies',async t=>{
  const f=await fixture(t,{production:true,proxy:'192.0.2.10/32,2001:db8:1::/64'});
  const headers={'x-forwarded-proto':'https','x-forwarded-for':'192.0.2.10'};
  for(const remoteAddress of ['203.0.113.7','192.0.2.11','2001:db8:2::1']){
    let r;
    for(const [url,role,code] of [['/api/org/student-content-events/1/acknowledge','org_admin','institution_https_required'],['/api/org/safety-reports','student','safety_report_https_required']]){
      r=await f.call(url,role,{method:'POST',remoteAddress,headers:{...headers,'content-type':'application/json'},payload:'{"broken":'});
      assert.equal(r.statusCode,403,r.body);assert.equal(r.json().error.code,code);
    }
  }
  for(const remoteAddress of ['192.0.2.10','::ffff:192.0.2.10','2001:db8:1::a']){
    const r=await f.call('/api/org/student-content-events','org_admin',{remoteAddress,headers});
    assert.equal(r.statusCode,200,r.body);
    assert.equal((await f.call('/api/org/safety-reports','student',{remoteAddress,headers})).statusCode,200);
    const clear=await f.call('/api/org/student-content-events','org_admin',{remoteAddress,headers:{'x-forwarded-proto':'http'}});
    assert.equal(clear.statusCode,403);assert.equal(clear.json().error.code,'institution_https_required');
  }
});

test('public readiness is fixed non-sensitive read-only 200/503 response; health remains compatible when storage/schema/database unavailable',async t=>{
  const f=await fixture(t);
  const oldFetch=globalThis.fetch;let external=0;globalThis.fetch=async()=>{external++;throw new Error('Unexpected external call');};t.after(()=>{globalThis.fetch=oldFetch;});
  const hashes=[sha(f.file),sha(f.file+'-wal')],mtime=fs.statSync(f.cloudDir).mtimeMs;
  let r=await f.call(READY);assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json(),{ok:true,service:'kaka-cloud'});noStore(r);
  assert.deepEqual([sha(f.file),sha(f.file+'-wal')],hashes);assert.equal(fs.statSync(f.cloudDir).mtimeMs,mtime);assert.deepEqual(fs.readdirSync(f.cloudDir),[]);assert.equal(external,0);
  fs.rmdirSync(f.cloudDir);
  r=await f.call(READY);assert.equal(r.statusCode,503,r.body);assert.deepEqual(r.json(),{ok:false,service:'kaka-cloud'});noStore(r);assert.equal(fs.existsSync(f.cloudDir),false);
  fs.mkdirSync(f.cloudDir);f.db.exec('PRAGMA user_version=15');
  r=await f.call(READY);assert.equal(r.statusCode,503);assert.equal(row(f.db,'PRAGMA user_version').user_version,15);
  f.db.exec('PRAGMA user_version='+CURRENT_SCHEMA_VERSION);r=await f.call(READY);assert.equal(r.statusCode,200);
  const liveHealth=await f.call('/api/health');assert.equal(liveHealth.statusCode,200);assert.equal(liveHealth.json().schema_version,CURRENT_SCHEMA_VERSION);
  const platformAuthorization=f.auth('platform_admin');f.closeDb();
  const privateUnavailable=await f.call(OPS,null,{headers:{authorization:platformAuthorization}});assert.equal(privateUnavailable.statusCode,503);noStore(privateUnavailable);assert.ok(!Object.hasOwn(privateUnavailable.json(),'data'));
  r=await f.call(READY);assert.equal(r.statusCode,503);assert.deepEqual(r.json(),{ok:false,service:'kaka-cloud'});noStore(r);
  const health=await f.call('/api/health');assert.equal(health.statusCode,200);const h=health.json();
  assert.equal(h.ok,true);assert.equal(h.version,VERSION);assert.equal(h.version,JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8')).version);assert.equal(h.service,'kaka-cloud');
  assert.equal(h.schema_version,null);assert.ok(Number.isFinite(Date.parse(h.started_at))&&Number.isFinite(Date.parse(h.time)));
  assert.ok(h.build_commit===null||/^[a-f0-9]{7,64}$/i.test(h.build_commit));
  assert.equal(external,0);
});

test('private platform operations fixed DTO, cumulative categories, all other roles forbidden and schema mismatch visible only to platform',async t=>{
  const f=await fixture(t);
  let r=await f.call(OPS,'platform_admin');assert.equal(r.statusCode,200,r.body);noStore(r);
  const baseline=r.json().data;
  assert.deepEqual(Object.keys(baseline).sort(),['ready','service','version','schema_version','uptime_seconds','checked_at','checks','requests'].sort());
  assert.deepEqual(baseline.checks,{database:'ok',schema:'ok',cloud_storage:'ok',admin_web:'ok'});
  assert.equal(baseline.ready,true);assert.equal(baseline.service,'kaka-cloud');assert.equal(baseline.version,VERSION);assert.equal(baseline.schema_version,CURRENT_SCHEMA_VERSION);
  assert.equal(new Date(baseline.checked_at).toISOString(),baseline.checked_at);
  assert.ok(Number.isSafeInteger(baseline.uptime_seconds)&&baseline.uptime_seconds>=0);
  assert.deepEqual(baseline.requests,{total:0,success:0,redirect:0,client_error:0,server_error:0,other:0});
  assert.equal((await f.call(OPS)).statusCode,401);
  for(const role of ['org_admin','teacher','student']){const x=await f.call(OPS,role);assert.equal(x.statusCode,403);noStore(x);}
  assert.equal((await f.call(READY)).statusCode,200);
  assert.equal((await f.call('/')).statusCode,302);
  assert.equal((await f.call('/api/missing?private_marker=fixture-secret')).statusCode,404);
  fs.rmdirSync(f.cloudDir);assert.equal((await f.call(READY)).statusCode,503);
  f.db.exec('PRAGMA user_version=15');r=await f.call(OPS,'platform_admin');
  assert.equal(r.statusCode,200);const s=r.json().data;assert.equal(s.ready,false);assert.equal(s.schema_version,15);
  assert.deepEqual(s.checks,{database:'ok',schema:'mismatch',cloud_storage:'unavailable',admin_web:'ok'});
  assert.deepEqual(Object.keys(s.requests),countsKeys);
  assert.deepEqual(s.requests,{total:9,success:2,redirect:1,client_error:5,server_error:1,other:0});
  assert.ok(!r.body.includes('fixture-secret')&&!r.body.includes(f.dir)&&!r.body.includes('Synthetic org'));
  fs.mkdirSync(f.cloudDir);f.db.exec('PRAGMA user_version='+CURRENT_SCHEMA_VERSION);
  const me=await f.call('/api/auth/me','platform_admin');assert.equal(me.statusCode,200);
  assert.ok(me.json().user?.capabilities?.includes('operations.read')||me.json().data?.user?.capabilities?.includes('operations.read')||me.json().capabilities?.includes('operations.read'));
});

test('readiness checks missing admin entry and database safely without writes or migration',async t=>{
  const {readinessSnapshot}=await import('../src/operations.js');
  const f=await fixture(t),adminWebDir=path.join(f.dir,'web');
  fs.mkdirSync(adminWebDir);
  let s=readinessSnapshot({db:f.db,cloudDir:f.cloudDir,adminWebDir});
  assert.equal(s.ready,false);assert.deepEqual(s.checks,{database:'ok',schema:'ok',cloud_storage:'ok',admin_web:'unavailable'});
  assert.deepEqual(fs.readdirSync(adminWebDir),[]);
  fs.writeFileSync(path.join(adminWebDir,'index.html'),'<html>Fixture</html>');
  s=readinessSnapshot({db:f.db,cloudDir:f.cloudDir,adminWebDir});assert.equal(s.ready,true);
  f.closeDb();s=readinessSnapshot({db:f.db,cloudDir:f.cloudDir,adminWebDir});
  assert.equal(s.ready,false);assert.equal(s.schema_version,null);assert.equal(s.checks.database,'unavailable');assert.equal(s.checks.schema,'unavailable');
});

test('production request logging never emits raw paths/query tokens, credentials, payload or forwarded identity',async t=>{
  const logs=[];
  const f=await fixture(t,{production:true,proxy:'192.0.2.10',logger:{level:'info',stream:{write:s=>logs.push(String(s))}}});
  const privatePath='private-path-fixture',privateBody='private-body-fixture',privateHeader='private-bearer-fixture';
  await f.call('/api/'+privatePath+'?token='+privateHeader,null,{method:'POST',headers:{authorization:'Bearer '+privateHeader,'content-type':'application/json','x-forwarded-for':'198.51.100.17'},payload:JSON.stringify({password:privateBody})});
  await f.call(OPS,'platform_admin');
  for(const secret of [privatePath,privateBody,privateHeader,'198.51.100.17'])assert.ok(!logs.join('').includes(secret),secret);
});

test('public runtime downloads regular mirror file by validated descriptor and refuse symlinks, hardlinks, directories and traversal',async t=>{
  const f=await fixture(t);
  const payload=Buffer.from('Synthetic runtime bytes'),outside=path.join(f.dir,'private-fixture.key');
  fs.writeFileSync(outside,'DO NOT SERVE PRIVATE FIXTURE');
  fs.writeFileSync(path.join(f.runtimeDir,'kaka-test.tar.gz'),payload);
  fs.writeFileSync(path.join(f.runtimeDir,'runtime-manifest.json'),'{"fixture":true}');
  fs.mkdirSync(path.join(f.runtimeDir,'directory'));
  if(process.platform!=='win32')fs.symlinkSync(outside,path.join(f.runtimeDir,'leak-link.txt'));
  fs.linkSync(outside,path.join(f.runtimeDir,'leak-hardlink.txt'));
  let r=await f.call('/runtime/kaka-test.tar.gz');assert.equal(r.statusCode,200);assert.deepEqual(r.rawPayload,payload);assert.equal(r.headers['content-length'],String(payload.length));assert.ok(r.headers.etag);
  r=await f.call('/runtime/runtime-manifest.json');assert.equal(r.statusCode,200);assert.deepEqual(r.json(),{fixture:true});noStore(r);
  for(const file of ['leak-link.txt','leak-hardlink.txt','directory','..%2fprivate-fixture.key','missing']){
    r=await f.call('/runtime/'+file);assert.ok([400,404].includes(r.statusCode),r.body);
    assert.ok(!r.body.includes('DO NOT SERVE PRIVATE FIXTURE')&&!r.body.includes(f.dir));
  }
});

test('runtime storage helper independently rejects noncanonical filename and symlink mirror root',async t=>{
  const {openRuntimeFile}=await import('../src/runtime-file.js');
  const f=await fixture(t);
  fs.writeFileSync(path.join(f.runtimeDir,'not canonical file.txt'),'Synthetic fixture');
  const unsafe=openRuntimeFile(f.runtimeDir,'not canonical file.txt');
  if(unsafe){await new Promise(resolve=>{unsafe.stream.once('close',resolve);unsafe.stream.destroy();});}
  assert.equal(unsafe,null);
  if(process.platform!=='win32'){
    const dir=path.join(f.dir,'other-mirror');fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'test.txt'),'Synthetic other fixture');
    const linked=path.join(f.dir,'linked-mirror');fs.symlinkSync(dir,linked,'dir');
    const reject=openRuntimeFile(linked,'test.txt');
    if(reject){await new Promise(resolve=>{reject.stream.once('close',resolve);reject.stream.destroy();});}
    assert.equal(reject,null);
  }
});
