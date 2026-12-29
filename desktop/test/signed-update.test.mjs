import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const policy=async()=> (await import('../electron/signed-update.cjs')).default;
const cli=fileURLToPath(new URL('../scripts/sign-update.mjs',import.meta.url));
const opts={platform:'darwin',arch:'arm64'};
const now=Date.parse('2026-12-29T10:00:00.000Z'),product_id='cn.kakamaker.desktop';
const iso=ms=>new Date(ms).toISOString();
function pair(){return crypto.generateKeyPairSync('ed25519');}
const publicPem=keys=>keys.publicKey.export({type:'spki',format:'pem'}).toString();
const privatePem=keys=>keys.privateKey.export({type:'pkcs8',format:'pem'}).toString();
const rawTrust=(keys,extra={})=>({schema:1,product_id,channel:'stable',platform:'darwin',arch:'arm64',origin:'https://updates.example.invalid',feed_path:'updates/macos/stable.json',key_id:'release-2026',public_key:publicPem(keys),...extra});
const artifact={name:'KakaMaker-1.1.0-mac-arm64.zip',path:'releases/KakaMaker-1.1.0-mac-arm64.zip',bytes:1024,sha256:'a'.repeat(64)};
function payload(extra={}){return {schema:1,product_id,channel:'stable',platform:'darwin',arch:'arm64',version:'1.1.0',sequence:5,issued_at:iso(now-60000),expires_at:iso(now+86400000),notes:['改进课堂工作台。','Development fixture'],artifact:{...artifact},...extra};}
function envelope(bytes,keys,key_id='release-2026'){
 if(!Buffer.isBuffer(bytes))bytes=Buffer.from(typeof bytes==='string'?bytes:JSON.stringify(bytes));
 return {schema:1,key_id,payload:bytes.toString('base64url'),signature:crypto.sign(null,bytes,keys.privateKey).toString('base64url')};
}
const ec=code=>e=>e?.code===code&&!/secret-fixture|PRIVATE KEY|example\.invalid/.test(String(e.message));
function fixture(p){const keys=pair(),trust=p.validateUpdateTrust(rawTrust(keys),opts);return {keys,trust,verify:(e,extra={})=>p.verifySignedUpdate(e,{trust,currentVersion:'1.0.0',now,...extra})};}

test('strict trust and duplicate-free JSON with exact platform, stable channel, canonical HTTPS origin and Ed25519-only public key',async()=>{
 const p=await policy(),keys=pair(),trust=p.validateUpdateTrust(rawTrust(keys),opts);
 assert.deepEqual(trust,rawTrust(keys));assert.ok(Object.isFrozen(trust));
 for(const extra of [{schema:2},{product_id:'other.publisher.app'},{channel:'beta'},{platform:'win32'},{arch:'x64'},{origin:'http://updates.example.invalid'},{origin:'https://updates.example.invalid/'},{origin:'https://user:password@updates.example.invalid'},{origin:'https://updates.example.invalid/path'},{origin:'https://updates.example.invalid?secret-fixture=x'},{origin:'https://UPDATES.example.invalid'},{origin:'https://*'},{origin:'https://example..invalid'},{origin:'https://-bad.example.invalid'},{origin:'https://example.invalid.'},{feed_path:'https://evil.invalid/a.json'},{feed_path:'/updates/release.json'},{feed_path:'updates/../private.json'},{feed_path:'updates/%2e%2e/release.json'},{feed_path:'updates/a.json?secret-fixture=x'},{feed_path:'updates/a.txt'},{key_id:'a\nsecret-fixture'},{public_key:privatePem(keys)},{public_key:publicPem(keys)+publicPem(keys)},{remote_key:'secret-fixture'}]){
  assert.throws(()=>p.validateUpdateTrust(rawTrust(keys,extra),opts),ec('invalid_update_trust'));
 }
 const ecKey=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 assert.throws(()=>p.validateUpdateTrust(rawTrust(keys,{public_key:publicPem(ecKey)}),opts),ec('invalid_update_trust'));
 const white=p.validateUpdateTrust(rawTrust(keys,{product_id:'org.white-label.desktop'}),{...opts,productId:'org.white-label.desktop'});assert.equal(white.product_id,'org.white-label.desktop');
 for(const text of ['{"schema":1,"schema":1}','{"nested":{"a":1,"\\u0061":2}}','{"abc":1,}', '{"x":"raw\ncontrol"}','[1,2]x'])assert.throws(()=>p.parseStrictJson(text));
 assert.deepEqual(p.parseStrictJson('{\n "schema": 1,\n "nested": {"a":true}\n}'),{schema:1,nested:{a:true}});
});

test('strict stable version comparison numeric, no prerelease, build, padding, controls or enormous components',async()=>{
 const p=await policy();assert.equal(p.compareStableVersions('1.10.0','1.2.9'),1);assert.equal(p.compareStableVersions('0.9.0','1.0.0'),-1);assert.equal(p.compareStableVersions('1.0.0','1.0.0'),0);
 for(const bad of ['1.0','v1.0.0','1.00.0','1.0.0-beta.1','1.0.0+meta','1.0.0\n','-1.0.0','99999999999999999999.0.1',null])assert.throws(()=>p.compareStableVersions(bad,'1.0.0'),ec('invalid_update_version'));
});

test('independently signed canonical payload verifies, returns only checked same-origin artifact and persistent replay pin',async()=>{
 const p=await policy(),f=fixture(p),env=envelope(payload(),f.keys),result=f.verify(env);
 assert.equal(result.available,true);assert.equal(result.version,'1.1.0');assert.equal(result.product_id,product_id);
 assert.deepEqual(result.artifact,{...artifact,url:'https://updates.example.invalid/'+artifact.path});
 assert.deepEqual(result.notes,payload().notes);
 assert.deepEqual(result.prior,{sequence:5,version:'1.1.0',digest:crypto.createHash('sha256').update(Buffer.from(env.payload,'base64url')).digest('hex')});
 assert.deepEqual(f.verify(JSON.stringify(env)+'\n',{prior:result.prior}),result);
 assert.equal(f.verify(env,{currentVersion:'1.1.0',prior:result.prior}).available,false);
 assert.equal(Object.hasOwn(result,'signature'),false);assert.equal(Object.hasOwn(result,'payload'),false);
 assert.throws(()=>p.verifySignedUpdate(env,{trust:rawTrust(f.keys),currentVersion:'1.0.0',now}),ec('invalid_update_trust'));
 const own=p.signUpdate({trust:f.trust,privateKey:f.keys.privateKey,payload:payload(),now});assert.deepEqual(own,env);
 assert.throws(()=>p.signUpdate({trust:f.trust,privateKey:pair().privateKey,payload:payload(),now}),ec('update_key_mismatch'));
});

test('signature verified before payload interpretation; wrong key/key_id, modified payload and noncanonical envelope encoding rejected',async()=>{
 const p=await policy(),f=fixture(p),good=envelope(payload(),f.keys);
 assert.throws(()=>f.verify({...good,payload:Buffer.from(JSON.stringify(payload({version:'9.9.9'}))).toString('base64url')}),ec('update_signature_invalid'));
 assert.throws(()=>f.verify(envelope(payload(),pair())),ec('update_signature_invalid'));
 assert.throws(()=>f.verify({...good,key_id:'untrusted-key'}),ec('update_signature_invalid'));
 assert.throws(()=>f.verify({...good,payload:good.payload+'='}),ec('invalid_update_metadata'));
 assert.throws(()=>f.verify({...good,signature:good.signature+'='}),ec('invalid_update_metadata'));
 assert.throws(()=>f.verify({...good,public_key:publicPem(pair())}),ec('invalid_update_metadata'));
 assert.throws(()=>f.verify(envelope(Buffer.from([0xff,0xfe]),pair())),ec('update_signature_invalid'));
 assert.throws(()=>f.verify(envelope(Buffer.from([0xff,0xfe]),f.keys)),ec('invalid_update_metadata'));
 const noncanonical=JSON.stringify(payload(),null,2);
 assert.throws(()=>f.verify(envelope(noncanonical,f.keys)),ec('invalid_update_metadata'));
 assert.throws(()=>f.verify(envelope(JSON.stringify(payload()).replace('"sequence":5','"sequence":5,"sequence":5'),f.keys)),ec('invalid_update_metadata'));
 assert.throws(()=>f.verify(JSON.stringify(good).replace('"schema":1','"schema":1,"schema":1')),ec('invalid_update_metadata'));
});

test('valid cryptographic signatures cannot bypass identity, path, notes, length or control constraints',async()=>{
 const p=await policy(),f=fixture(p);
 const invalid=[{product_id:'other.publisher.app'},{channel:'beta'},{platform:'win32'},{arch:'x64'},{schema:2},{sequence:0},{sequence:Number.MAX_SAFE_INTEGER+1},{version:'1.0.0-rc.1'},{unknown:'secret-fixture'},
  {notes:['bad\nnote']},{notes:['bad\u202enote']},{notes:['<script>alert(1)</script>']},{notes:['Open https://evil.invalid/secret-fixture']},{notes:['a'.repeat(501)]},{notes:Array(13).fill('note')},
  {artifact:{...artifact,path:'https://evil.invalid/artifact.zip'}},{artifact:{...artifact,path:'releases/../artifact.zip'}},{artifact:{...artifact,path:'releases/%2e%2e/artifact.zip'}},{artifact:{...artifact,path:'releases/a.zip?secret-fixture=x'}},{artifact:{...artifact,path:'releases/a.zip#x'}},{artifact:{...artifact,path:'releases\\a.zip'}},{artifact:{...artifact,name:'NUL.txt',path:'releases/NUL.txt'}},{artifact:{...artifact,name:'else.zip'}},{artifact:{...artifact,bytes:0}},{artifact:{...artifact,sha256:'A'.repeat(64)}},{artifact:{...artifact,sha256:'a'.repeat(64)+'\n'}},{artifact:{...artifact,url:'https://evil.invalid'}}];
 for(const extra of invalid)assert.throws(()=>f.verify(envelope(payload(extra),f.keys)),e=>['invalid_update_metadata','invalid_update_version','update_identity_mismatch'].includes(e.code)&&!String(e.message).includes('secret-fixture'),JSON.stringify(extra).slice(0,100));
});

test('expiry, issuance skew and durable sequence/version/digest monotonic rules',async()=>{
 const p=await policy(),f=fixture(p),sign=extra=>envelope(payload(extra),f.keys),a=f.verify(sign({}));
 assert.throws(()=>f.verify(sign({issued_at:iso(now-86400000),expires_at:iso(now)})),ec('update_expired'));
 assert.throws(()=>f.verify(sign({issued_at:iso(now+300001),expires_at:iso(now+86400000)})),ec('invalid_update_metadata'));
 assert.throws(()=>f.verify(sign({issued_at:iso(now),expires_at:iso(now+30*86400000+1)})),ec('invalid_update_metadata'));
 assert.throws(()=>f.verify(sign({issued_at:'2026-12-29T10:00:00Z'})),ec('invalid_update_metadata'));
 assert.throws(()=>f.verify(sign({version:'0.9.9'})),ec('update_replay'));
 assert.throws(()=>f.verify(sign({sequence:4}),{prior:a.prior}),ec('update_replay'));
 assert.throws(()=>f.verify(sign({notes:['Changed signed payload at same sequence']}),{prior:a.prior}),ec('update_replay'));
 assert.throws(()=>f.verify(sign({sequence:6,version:'1.0.5'}),{prior:a.prior}),ec('update_replay'));
 assert.throws(()=>f.verify(sign({sequence:6}),{prior:{sequence:5,version:'1.1.0',digest:'bogus'}}),ec('update_state_invalid'));
 assert.throws(()=>f.verify(sign({sequence:6}),{prior:{...a.prior,digest:a.prior.digest+'\n'}}),ec('update_state_invalid'));
 assert.equal(f.verify(sign({sequence:6,version:'1.1.0'}),{prior:a.prior}).prior.sequence,6);
 assert.equal(f.verify(sign({sequence:7,version:'1.10.0'}),{prior:a.prior}).available,true);
});

test('explicit fetch only fixed configured HTTPS metadata with no credentials/redirect, bounded streaming, abort and no external calls',async()=>{
 const p=await policy(),f=fixture(p),good=JSON.stringify(envelope(payload(),f.keys));let calls=[];
 const run=(fetchImpl,extra={})=>p.fetchSignedUpdate({trust:f.trust,currentVersion:'1.0.0',now,fetchImpl,...extra});
 const response=()=>new Response(good,{status:200,headers:{'content-type':'application/json; charset=utf-8'}});
 const got=await run(async(url,init)=>{calls.push([url,init]);return response();});
 assert.equal(got.available,true);assert.equal(calls.length,1);const [url,init]=calls[0];assert.equal(String(url),'https://updates.example.invalid/updates/macos/stable.json');
 assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');assert.equal(init.cache,'no-store');assert.equal(init.referrerPolicy,'no-referrer');
 assert.ok(!Object.keys(init.headers).some(k=>/authorization|cookie/i.test(k)));
 await assert.rejects(run(async()=>{throw Error('secret-fixture');}),ec('update_transport_failed'));
 await assert.rejects(run(async()=>new Response('',{status:302,headers:{location:'https://evil.invalid'}})),ec('update_transport_failed'));
 await assert.rejects(run(async()=>{const r=response();Object.defineProperty(r,'url',{value:'https://evil.invalid/a'});return r;}),ec('update_transport_failed'));
 await assert.rejects(run(async()=>new Response(good,{headers:{'content-type':'text/html'}})),ec('update_transport_failed'));
 await assert.rejects(run(async()=>new Response(good,{headers:{'content-type':'application/json','content-length':'65537'}})),ec('update_too_large'));
 let cancelled=false;
 await assert.rejects(run(async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(65537));},cancel(){cancelled=true;}}),{headers:{'content-type':'application/json'}})),ec('update_too_large'));assert.equal(cancelled,true);
 await assert.rejects(run(async()=>new Promise(()=>{}),{timeoutMs:10}),ec('update_transport_failed'));
 const controller=new AbortController();controller.abort();await assert.rejects(run(async()=>{throw Error('must not fetch');},{signal:controller.signal}),ec('update_transport_failed'));
});

test('real offline CLI sign/verify complete local synthetic file, exclusive output, wrong key/permission/renamed or tampered artifact rejected',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'signed-update-fixture-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const keys=pair(),badKeys=pair();
 const trustPath=path.join(dir,'trust.json'),privatePath=path.join(dir,'key.pem'),metadata=path.join(dir,'metadata.json'),artifactPath=path.join(dir,artifact.name),output=path.join(dir,'envelope.json');
 fs.writeFileSync(trustPath,JSON.stringify(rawTrust(keys),null,2));fs.writeFileSync(privatePath,privatePem(keys),{mode:0o600});fs.writeFileSync(artifactPath,'Synthetic local release artifact only.');const stamp=Date.now();
 fs.writeFileSync(metadata,JSON.stringify({version:'1.1.0',sequence:5,issued_at:iso(stamp-1000),expires_at:iso(stamp+86400000),notes:['Synthetic CLI test'],artifact_path:artifact.path}));
 const signArgs=['sign','--trust',trustPath,'--private-key',privatePath,'--metadata',metadata,'--artifact',artifactPath,'--out',output];
 const verifyArgs=['verify-artifact','--trust',trustPath,'--envelope',output,'--artifact',artifactPath,'--current-version','1.0.0'];
 const run=args=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:10000,env:{...process.env,KAKA_UNUSED_SECRET:'secret-fixture'}});
 const safeError=(args,code)=>{const r=run(args);assert.notEqual(r.status,0);assert.match(r.stderr,new RegExp(code));assert.doesNotMatch(r.stderr,/PRIVATE KEY|secret-fixture|signed-update-fixture-/);return r;};
 let r=run(signArgs);assert.equal(r.status,0,r.stderr);assert.ok(JSON.parse(r.stdout).ok);const before=fs.readFileSync(output);
 const p=await policy(),trust=p.validateUpdateTrust(rawTrust(keys),opts),result=p.verifySignedUpdate(before,{trust,currentVersion:'1.0.0'});
 assert.equal(result.artifact.bytes,fs.statSync(artifactPath).size);assert.equal(result.artifact.sha256,crypto.createHash('sha256').update(fs.readFileSync(artifactPath)).digest('hex'));
 r=run(verifyArgs);assert.equal(r.status,0,r.stderr);assert.ok(JSON.parse(r.stdout).ok);
 safeError(signArgs,'output_exists');assert.deepEqual(fs.readFileSync(output),before);
 const another=path.join(dir,'second.json'),badSign=[...signArgs];badSign[badSign.indexOf('--out')+1]=another;
 fs.writeFileSync(privatePath,privatePem(badKeys),{mode:0o600});safeError(badSign,'update_key_mismatch');assert.equal(fs.existsSync(another),false);
 fs.writeFileSync(privatePath,privatePem(keys),{mode:0o600});
 if(process.platform!=='win32'){fs.chmodSync(privatePath,0o644);safeError(badSign,'private_key_permissions');fs.chmodSync(privatePath,0o600);}
 const renamed=path.join(dir,'renamed.zip');fs.copyFileSync(artifactPath,renamed);const badVerify=[...verifyArgs];badVerify[badVerify.indexOf('--artifact')+1]=renamed;
 safeError(badVerify,'artifact_mismatch');
 fs.appendFileSync(artifactPath,'tamper');safeError(verifyArgs,'artifact_mismatch');
 safeError([...signArgs,'--out',another],'invalid_arguments');
});
