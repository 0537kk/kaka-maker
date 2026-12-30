import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../scripts/pack-win.mjs',import.meta.url));
const fixtures=()=>['--development-unsigned','--python-root','C:\\Trusted\\Python312','--site-packages','D:\\build\\engine\\.venv\\Lib\\site-packages','--electron-zip-dir','D:\\verified-zips','--electron-sha256','a'.repeat(64),'--mirror-base','https://mirror.example.invalid/runtime','--out','D:\\out\\win-x64'];
const host={platform:'win32',arch:'x64'};
const policy=()=>import('../scripts/pack-win-policy.mjs');
const temp=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pack-win-fixture-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
const errorCode=(code)=>e=>e.code===code;
const pe=(machine=0x8664,magic=0x20b)=>{const b=Buffer.alloc(512);b.write('MZ');b.writeUInt32LE(0x80,60);b.write('PE\0\0',0x80,'latin1');b.writeUInt16LE(machine,0x84);b.writeUInt16LE(1,0x86);b.writeUInt16LE(112,0x94);b.writeUInt16LE(2,0x96);b.writeUInt16LE(magic,0x98);return b;};
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');

test('actual pack CLI refuses non-Windows or non-x64 before inspecting inputs or creating files',async()=>{
 const {parsePackWinArgs}=await policy();
 for(const [platform,arch] of [['darwin','arm64'],['linux','x64'],['win32','arm64']]){
  assert.throws(()=>parsePackWinArgs(fixtures(),{platform,arch}),errorCode('windows_x64_required'));
 }
 if(process.platform!=='win32'||process.arch!=='x64'){
  const result=spawnSync(process.execPath,[cli,...fixtures()],{encoding:'utf8'});
  assert.notEqual(result.status,0);assert.match(result.stderr,/windows_x64_required/);
  assert.doesNotMatch(result.stderr,/Trusted|verified-zips|a{32}/);
 }
});
test('strict explicitly unsigned Windows arguments; fully qualified local dirs, verified ZIP digest and trusted mirror',async()=>{
 const {parsePackWinArgs}=await policy(),opts=parsePackWinArgs(fixtures(),host);
 assert.equal(opts.pythonRoot,'C:\\Trusted\\Python312');assert.equal(opts.sitePackages,'D:\\build\\engine\\.venv\\Lib\\site-packages');assert.equal(opts.electronSha256,'a'.repeat(64));assert.equal(opts.mirrorBase,'https://mirror.example.invalid/runtime');assert.equal(opts.developmentUnsigned,true);
 const replace=(flag,val)=>{const a=fixtures();a[a.indexOf(flag)+1]=val;return a;};
 assert.throws(()=>parsePackWinArgs(fixtures().slice(1),host),errorCode('development_unsigned_required'));
 for(const args of [[...fixtures(),'--out','C:\\exists'],[...fixtures(),'--unknown'],replace('--electron-sha256','not-a-hash'),replace('--site-packages','D:\\mac\\lib\\python3.12\\site-packages'),replace('--python-root','C:relative'),replace('--python-root','\\\\server\\share'),replace('--out','D:\\foo\\..\\bar'),replace('--python-root','C:\\folder\\NUL.txt'),replace('--python-root','C:\\private\\folder:stream')])assert.throws(()=>parsePackWinArgs(args,host));
 for(const url of ['http://example.invalid/runtime','https://user:pass@mirror.example.invalid/runtime','https://mirror.example.invalid/runtime?token=secret','https://mirror.example.invalid/runtime#anchor','https://mirror.example.invalid/a/../runtime','https://mirror.example.invalid/a%2fb','file:///C:/data','http://192.168.0.5/runtime'])assert.throws(()=>parsePackWinArgs(replace('--mirror-base',url),host));
 assert.equal(parsePackWinArgs(replace('--mirror-base','http://127.0.0.1:8787/runtime/'),host).mirrorBase,'http://127.0.0.1:8787/runtime');
});
test('portable USTAR paths reject traversal, ADS, devices, DOS short-name aliases, case collision, conflicting parents and overlong fields',async()=>{
 const {validatePortablePath,createPathRegistry}=await policy();
 for(const p of ['/engine/x','engine/../file','engine//x','engine\\x','engine/con.txt','engine/COM¹.log','engine/file:ads','engine/a.','engine/a ','engine/LONGNA~1','engine/'+('a'.repeat(101)),'engine/'+('a'.repeat(100))+'/'+('b'.repeat(100))+'/'+('c'.repeat(100))])assert.throws(()=>validatePortablePath(p,{archive:true}));
 assert.equal(validatePortablePath('engine/.venv/Lib/site-packages/fastapi/__init__.py',{archive:true}),'engine/.venv/Lib/site-packages/fastapi/__init__.py');
 const reg=createPathRegistry();reg.add('engine/Foo/bar.py',false);
 for(const [p,dir] of [['engine/foo/x.py',false],['engine/Foo/bar.py',false],['engine/Foo/bar.py/x',false],['engine/Foo',false]])assert.throws(()=>reg.add(p,dir));
});
test('same input tree can be copied only as regular files, never follows links, removes private caches, and prevents case/collision/size escape',async t=>{
 const {scanPackTree,copyPackTree,skipDependencyPath}=await policy();const root=temp(t),src=path.join(root,'src'),out=path.join(root,'out');
 fs.mkdirSync(src);fs.mkdirSync(path.join(src,'fastapi'));fs.writeFileSync(path.join(src,'fastapi','__init__.py'),'fixture');
 fs.mkdirSync(path.join(src,'certifi'));fs.writeFileSync(path.join(src,'certifi','cacert.pem'),'public certificate fixture');
 fs.mkdirSync(path.join(src,'__pycache__'));fs.writeFileSync(path.join(src,'__pycache__','cache.pyc'),'cache');
 fs.writeFileSync(path.join(src,'.env'),'sensitive fixture');fs.writeFileSync(path.join(src,'creds.key'),'private fixture');fs.writeFileSync(path.join(src,'local.pth'),'import unwanted');
 fs.mkdirSync(path.join(src,'example-1.dist-info'));fs.writeFileSync(path.join(src,'example-1.dist-info','direct_url.json'),'private local path');
 const entries=scanPackTree(src,{prefix:'engine/.venv/Lib/site-packages',archive:true,skip:skipDependencyPath});
 assert.deepEqual(entries.filter(x=>!x.directory).map(x=>x.relative),['certifi/cacert.pem','fastapi/__init__.py']);
 copyPackTree(src,out,{prefix:'engine/.venv/Lib/site-packages',archive:true,skip:skipDependencyPath});
 assert.equal(fs.readFileSync(path.join(out,'certifi','cacert.pem'),'utf8'),'public certificate fixture');assert.equal(fs.existsSync(path.join(out,'.env')),false);assert.equal(fs.existsSync(path.join(out,'local.pth')),false);
 const privateFile=path.join(root,'outside.txt');fs.writeFileSync(privateFile,'outside');
 const link=path.join(src,'link');let madeLink=false;
 try{fs.symlinkSync(privateFile,link,'file');madeLink=true;}
 catch(e){if(process.platform!=='win32'||!['EPERM','EACCES','ENOSYS','UNKNOWN'].includes(e.code))throw e;t.diagnostic('Windows symlink fixture unavailable: OS did not grant symlink creation ('+e.code+'); symlink case not executed.');}
 if(madeLink){assert.throws(()=>scanPackTree(src,{skip:skipDependencyPath}));fs.unlinkSync(link);}
 fs.linkSync(privateFile,path.join(src,'hard'));assert.throws(()=>scanPackTree(src,{skip:skipDependencyPath}));fs.unlinkSync(path.join(src,'hard'));
 assert.throws(()=>scanPackTree(src,{maxBytes:1,skip:skipDependencyPath}));
 assert.throws(()=>copyPackTree(src,out,{skip:skipDependencyPath})); // never overwrite
});
test('tracked engine selection excludes developer/config/credentials, never includes untracked files, rejects tracked symlink mode',async()=>{
 const {selectTrackedEngineFiles}=await policy();
 const entry=(p,mode='100644',stage=0)=>mode+' '+('a'.repeat(40))+' '+stage+'\t'+p+'\0';
 const records=entry('engine/kaka/brand.json')+entry('engine/hermes_cli/web_server.py')+entry('engine/uv.lock')+entry('engine/.env')+entry('engine/tests/test_tmp.py')+entry('engine/skills/safe/SKILL.md')+entry('engine/kaka/private.key');
 assert.deepEqual(selectTrackedEngineFiles(records),['hermes_cli/web_server.py','kaka/brand.json','skills/safe/SKILL.md','uv.lock']);
 assert.throws(()=>selectTrackedEngineFiles(records+entry('engine/kaka/linked.py','120000')));
 assert.throws(()=>selectTrackedEngineFiles(records+entry('engine/KAKA/BRAND.JSON')));
 assert.throws(()=>selectTrackedEngineFiles(records+entry('engine/kaka/bad.py','100644',2)));
});
test('synthetic Windows x64 PE inputs must be regular executable PE32+ and reject x86, ARM64, invalid/truncated headers',async t=>{
 const {verifyWindowsPythonFiles}=await policy();const root=temp(t),python=path.join(root,'python.exe'),dll=path.join(root,'python312.dll');
 fs.writeFileSync(python,pe());fs.writeFileSync(dll,pe());assert.equal(verifyWindowsPythonFiles(root),true);
 for(const b of [pe(0x14c),pe(0xaa64),pe(0x8664,0x10b),Buffer.from('MZ'),Buffer.alloc(512)]){fs.writeFileSync(python,b);assert.throws(()=>verifyWindowsPythonFiles(root));}
 fs.writeFileSync(python,pe());fs.writeFileSync(path.join(root,'python312._pth'),'embedded path');assert.throws(()=>verifyWindowsPythonFiles(root));
});
test('verified Electron ZIP is staged under exact lock version name only; wrong digest/missing/linked input rejected',async t=>{
 const {stageElectronZip}=await policy();const root=temp(t),src=path.join(root,'provided'),dst=path.join(root,'stage');
 fs.mkdirSync(src);fs.mkdirSync(dst);const filename='electron-v33.4.11-win32-x64.zip',bytes=Buffer.from('Synthetic zip fixture bytes');fs.writeFileSync(path.join(src,filename),bytes);
 assert.throws(()=>stageElectronZip({zipDir:src,stageDir:dst,electronVersion:'33.4.11',expectedSha256:'f'.repeat(64)}));assert.deepEqual(fs.readdirSync(dst),[]);
 const result=stageElectronZip({zipDir:src,stageDir:dst,electronVersion:'33.4.11',expectedSha256:hash(bytes)});assert.equal(result.filename,filename);assert.equal(result.sha256,hash(bytes));assert.deepEqual(fs.readFileSync(path.join(dst,filename)),bytes);
 assert.throws(()=>stageElectronZip({zipDir:src,stageDir:dst,electronVersion:'33.4.11',expectedSha256:hash(bytes)}));assert.throws(()=>stageElectronZip({zipDir:src,stageDir:dst,electronVersion:'33.4.10',expectedSha256:hash(bytes)}));
 const linked=path.join(root,'linked');fs.mkdirSync(linked);const newStage=path.join(root,'new-stage');fs.mkdirSync(newStage);
 fs.linkSync(path.join(src,filename),path.join(linked,filename));
 assert.throws(()=>stageElectronZip({zipDir:linked,stageDir:newStage,electronVersion:'33.4.11',expectedSha256:hash(bytes)}));
 assert.deepEqual(fs.readdirSync(newStage),[]);
});
test('same-version runtime rebuilds publish distinct content addresses without replacing legacy or earlier bytes',async t=>{
 const {publishRuntimeArchive}=await policy(),root=temp(t),mirror=path.join(root,'mirror');
 fs.mkdirSync(mirror);
 const legacy='kaka-hermes-runtime-0.18.21-kaka.2.tar.gz';
 fs.writeFileSync(path.join(mirror,legacy),'legacy');
 const stage=path.join(root,'archive.tar.gz');
 const payloadA=Buffer.from('first archive'),payloadB=Buffer.from('second archive');
 fs.writeFileSync(stage,payloadA);
 const a=publishRuntimeArchive(stage,mirror,{platform:'darwin',arch:'arm64'});
 assert.equal(a.sha256,hash(payloadA));assert.ok(a.file.includes(a.sha256));
 assert.equal(a.bytes,payloadA.length);
 if(process.platform!=='win32')assert.equal(fs.statSync(path.join(mirror,a.file)).mode&0o777,0o644);
 fs.writeFileSync(stage,payloadB);
 const b=publishRuntimeArchive(stage,mirror,{platform:'darwin',arch:'arm64'});
 assert.notEqual(a.file,b.file);assert.deepEqual(fs.readFileSync(path.join(mirror,a.file)),payloadA);
 assert.deepEqual(fs.readFileSync(path.join(mirror,b.file)),payloadB);
 assert.equal(fs.readFileSync(path.join(mirror,legacy),'utf8'),'legacy');
 assert.equal(fs.readFileSync(path.join(mirror,b.file+'.sha256'),'utf8'),b.sha256+'  '+b.file+'\n');
 assert.deepEqual(publishRuntimeArchive(stage,mirror,{platform:'darwin',arch:'arm64'}),b);
 const w=publishRuntimeArchive(stage,mirror,{platform:'win32',arch:'x64'});
 assert.notEqual(w.file,b.file);assert.ok(w.file.endsWith('-win32-x64.tar.gz'));
 for(const entry of [a,b,w])assert.ok(entry.file.length+7<=128);
 fs.writeFileSync(path.join(mirror,b.file),'corrupted');
 assert.throws(()=>publishRuntimeArchive(stage,mirror,{platform:'darwin',arch:'arm64'}));
 assert.equal(fs.readFileSync(path.join(mirror,b.file),'utf8'),'corrupted');
});
test('runtime publishing refuses unsafe target and linked staging files',async t=>{
 const {publishRuntimeArchive}=await policy(),root=temp(t),mirror=path.join(root,'mirror');
 fs.mkdirSync(mirror);const stage=path.join(root,'archive.tar.gz');
 fs.writeFileSync(stage,'archive');assert.throws(()=>publishRuntimeArchive(stage,mirror,{platform:'linux',arch:'x64'}));
 const link=path.join(root,'link.tar.gz');fs.symlinkSync(stage,link);
 assert.throws(()=>publishRuntimeArchive(link,mirror,{platform:'darwin',arch:'arm64'}));
 assert.deepEqual(fs.readdirSync(mirror),[]);
});

test('dependency copy includes only valid wheel RECORD inventory, never external/unlisted private files; declared bytes verified',async t=>{
 const {planDependencyRecords,verifyDependencyRecords,copyPackTree}=await policy(),root=temp(t),site=path.join(root,'site-packages'),dest=path.join(root,'stage');
 fs.mkdirSync(site);fs.mkdirSync(path.join(site,'demo'));fs.mkdirSync(path.join(site,'demo-1.0.dist-info'));
 const dist='demo-1.0.dist-info',data={'demo/__init__.py':'print("fixture")','demo/data,example.txt':'demo data',[dist+'/METADATA']:'Name: demo\nVersion: 1.0\n',[dist+'/WHEEL']:'Wheel-Version: 1.0\n'};
 for(const [name,value] of Object.entries(data))fs.writeFileSync(path.join(site,...name.split('/')),value);
 const csv=s=>s.includes(',')?'"'+s.replace(/"/g,'""')+'"':s;
 const line=(name,value)=>[csv(name),'sha256='+Buffer.from(hash(value),'hex').toString('base64url'),Buffer.byteLength(value)].join(',');
 const record=[...Object.entries(data).map(([n,v])=>line(n,v)),dist+'/RECORD,,','../../Scripts/not-here.exe,,','demo/.env,,',dist+'/direct_url.json,,'].join('\r\n')+'\r\n';
 fs.writeFileSync(path.join(site,dist,'RECORD'),record);
 fs.writeFileSync(path.join(site,'unlisted-private-notes.txt'),'do-not-copy');
 fs.writeFileSync(path.join(site,'demo','.env'),'private line');
 fs.writeFileSync(path.join(site,dist,'direct_url.json'),'private path');
 const plan=planDependencyRecords(site);
 copyPackTree(site,dest,{skip:plan.skip});
 assert.deepEqual(fs.readdirSync(dest).sort(),['demo',dist].sort());
 assert.equal(fs.existsSync(path.join(dest,'demo','.env')),false);
 assert.equal(fs.existsSync(path.join(dest,dist,'direct_url.json')),false);
 assert.equal(fs.existsSync(path.join(dest,'unlisted-private-notes.txt')),false);
 assert.equal(verifyDependencyRecords(dest,plan),5);
 fs.writeFileSync(path.join(dest,'demo','__init__.py'),'modified');assert.throws(()=>verifyDependencyRecords(dest,plan));
 for(const extra of ['C:/private/file.txt,,','../secret.txt,,','../../Scripts/../secret.txt,,','demo/NUL.txt,,','demo/INIT.txt,,\ndemo/init.txt,,','"not closed,,','unknown/inventory-file.txt,,']){
  fs.writeFileSync(path.join(site,dist,'RECORD'),record+extra+'\r\n');
  assert.throws(()=>planDependencyRecords(site),undefined,extra);
 }
 fs.unlinkSync(path.join(site,dist,'RECORD'));assert.throws(()=>planDependencyRecords(site));
});

test('Windows tracked renderer includes the reviewed local audio worklet but no other public or private file',async()=>{const {selectTrackedDesktopFiles}=await policy();const entry=(p,mode='100644')=>mode+' '+('a'.repeat(40))+' 0\t'+p+'\0';const records=entry('desktop/index.html')+entry('desktop/brand.json')+entry('desktop/src/main.jsx')+entry('desktop/electron/main.cjs')+entry('desktop/public/local-speech-processor.js')+entry('desktop/public/private.json');assert.deepEqual(selectTrackedDesktopFiles(records),['brand.json','electron/main.cjs','index.html','public/local-speech-processor.js','src/main.jsx']);assert.throws(()=>selectTrackedDesktopFiles(entry('desktop/index.html')+entry('desktop/public/local-speech-processor.js','120000')));});
