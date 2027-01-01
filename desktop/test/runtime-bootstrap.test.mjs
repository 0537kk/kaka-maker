import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const modulePath=fileURLToPath(new URL('../electron/runtime-bootstrap.cjs',import.meta.url));
const req=createRequire(modulePath),{runtimeTarget}=req('./runtime-platform.cjs');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function harness(t,{platform='win32',arch='x64',probe={platform:'win32',machine:'AMD64',bits:64,version:'3.12.13'},download=null,extract=null}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-bootstrap-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const launches=[],requests=[];
 const env={KAKA_RUNTIME_DIR:path.join(dir,'evil-root'),KAKA_TAR:path.join(dir,'evil-tar'),KAKA_PYTHON:path.join(dir,'evil-python'),PYTHONHOME:'fake-invalid-home',PYTHONPATH:'fake-invalid-path',SystemRoot:'C:\\Windows'};
 const fakeSpawn=(cmd,args,opts)=>{
   launches.push({cmd,args,opts});
   const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.exitCode=null;
   child.kill=(sig)=>{child.exitCode=1;child.emit('close',1,sig);};
   queueMicrotask(()=>{if(args[0]==='-xzf'){if(extract)extract(path.resolve(opts.cwd || dir,args[3]));}else child.stdout.write('KAKA_RUNTIME_OK '+JSON.stringify(probe)+'\n');child.stdout.end();child.stderr.end();child.exitCode=0;child.emit('exit',0,null);child.emit('close',0,null);});
   return child;
 };
 const ctx=vm.createContext({require:n=>n==='node:child_process'?{spawn:fakeSpawn}:req(n),module:{exports:{}},process:{...process,platform,arch,env},console,Buffer,URL,AbortController,AbortSignal,setTimeout,clearTimeout,fetch:async(url,opts)=>{requests.push({url,opts});if(download)return new Response(download,{headers:{'content-length':String(download.length)}});throw Error('synthetic blocked fetch');}});
 vm.runInContext(fs.readFileSync(modulePath,'utf8'),ctx,{filename:modulePath});
 const {RuntimeBootstrap}=ctx.module.exports;
 return {dir,ctx,requests,launches,newBootstrap:opts=>new RuntimeBootstrap({app:{isPackaged:true},userData:dir,mirrorBases:['https://runtime.invalid/runtime'],...opts})};
}
function pe(){
 const p=Buffer.alloc(256);p.write('MZ');p.writeUInt32LE(64,60);p.write('PE\0\0',64);p.writeUInt16LE(0x8664,68);p.writeUInt16LE(2,70);p.writeUInt16LE(32,84);p.writeUInt16LE(2,86);p.writeUInt16LE(0x20b,88);return p;
}
function fixture(root,{marker=true}={}){
 const target=runtimeTarget('win32','x64'),checks=[];
 for(const rel of target.criticalPaths){
   const data=/\.(exe|dll)$/.test(rel)?pe():Buffer.from('synthetic not executable fixture');
   const f=path.join(root,...rel.split('/'));fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,data);
   checks.push({path:rel,bytes:data.length,sha256:digest(data)});
 }
 const m={schema:2,platform:'win32',arch:'x64',pythonVersion:'3.12.13',runtimeVersion:'fixture.2',engineVersion:'1',engineRoot:target.engineRoot,python:target.python,sitePackages:target.sitePackages,checks,archive:{file:'fixture-win32-x64.tar.gz',bytes:1,sha256:'a'.repeat(64)}};
 if(marker)fs.writeFileSync(path.join(root,'.kaka-runtime-installed.json'),JSON.stringify({schema:2,platform:'win32',arch:'x64',pythonVersion:m.pythonVersion,runtimeVersion:m.runtimeVersion,archiveSha256:m.archive.sha256,bytes:1,installedAt:'2026-01-01T00:00:00Z'}));
 return m;
}
test('wrong platform manifest rejects before filesystem preparation or network; packaged runtime ignores overrides',async t=>{
 const h=harness(t),legacy=JSON.parse(fs.readFileSync(new URL('../../releases/runtime-mirror/runtime-manifest.json',import.meta.url),'utf8'));
 const boot=h.newBootstrap({manifest:legacy});
 assert.equal(boot.rootDir,path.join(h.dir,'runtime-env'));
 const r=await boot.ensure();assert.equal(r.ok,false);assert.equal(h.requests.length,0);assert.equal(h.launches.length,0);
 assert.deepEqual(fs.readdirSync(h.dir),[]);
});
test('Windows cached environment binds marker platform, PE64 files and real interpreter probe DTO; packaged env cannot redirect imports',async t=>{
 const h=harness(t),root=path.join(h.dir,'runtime-env');const m=fixture(root);
 const boot=h.newBootstrap({manifest:m});
 const r=await boot.ensure();
 assert.equal(r.ok,true);assert.equal(r.source,'cache');assert.equal(h.requests.length,0);assert.equal(h.launches.length,1);
 assert.equal(h.launches[0].cmd,path.join(root,'runtime','python','python.exe'));
 assert.equal(h.launches[0].opts.env.PYTHONHOME,undefined);
 assert.equal(h.launches[0].opts.env.PYTHONPATH,path.join(root,...m.sitePackages.split('/'))+path.delimiter+path.join(root,'engine'));
 const markerFile=path.join(root,'.kaka-runtime-installed.json'),marker=JSON.parse(fs.readFileSync(markerFile,'utf8'));
 fs.writeFileSync(markerFile,JSON.stringify({...marker,arch:'arm64'}));assert.equal(boot._checkRoot(root,m).ok,false);
 fs.writeFileSync(markerFile,JSON.stringify(marker));
 const binary=path.join(root,...m.python.split('/')),bad=pe();bad.writeUInt16LE(0xaa64,68);fs.writeFileSync(binary,bad);
 assert.equal(boot._checkRoot(root,m).ok,false);
 fs.writeFileSync(binary,pe());
});
test('Windows probe refuses wrong actual platform, architecture, bitness and Python version',async t=>{
 for(const patch of [{platform:'darwin'},{machine:'ARM64'},{bits:32},{version:'3.12.1'}]){
  const h=harness(t,{probe:{platform:'win32',machine:'AMD64',bits:64,version:'3.12.13',...patch}}),root=path.join(h.dir,'runtime-env'),m=fixture(root);
  const boot=h.newBootstrap({manifest:m});
  await assert.rejects(()=>boot._probePython(root,m));
 }
});
test('Windows strict archive preflight rejects untrusted bytes before system tar spawn',async t=>{
 const h=harness(t),m=fixture(path.join(h.dir,'runtime-env')),boot=h.newBootstrap({manifest:m});
 boot.manifest=m;
 const file=path.join(h.dir,'bad.tar.gz'),stage=path.join(h.dir,'stage');fs.writeFileSync(file,Buffer.from('not gzip'));fs.mkdirSync(stage);
 await assert.rejects(()=>boot._extract(file,stage));assert.equal(h.launches.length,0);
});

test('Windows invalid mirror origins cannot emit any network request',async t=>{
 for(const base of ['http://remote.invalid/runtime','https://user:secret@remote.invalid/runtime','https://remote.invalid/runtime?key=secret','https://remote.invalid/runtime#token','file:///runtime','https://remote.invalid/runtime?']){
  const h=harness(t),m=fixture(path.join(h.dir,'fixture-only'));
  const boot=h.newBootstrap({manifest:m,mirrorBases:[base]});
  const result=await boot.ensure();assert.equal(result.ok,false);assert.equal(h.requests.length,0);assert.equal(h.launches.length,0);
  assert.doesNotMatch(result.error,/user:secret|key=secret|token/);
 }
 const h=harness(t),m=fixture(path.join(h.dir,'fixture-only')),boot=h.newBootstrap({manifest:m,mirrorBases:['https://mirror.invalid//foreign.invalid/runtime']});
 await boot.ensure();assert.equal(h.requests.length,1);
 assert.equal(new URL(h.requests[0].url).origin,'https://mirror.invalid');assert.equal(h.requests[0].opts.redirect,'error');
});

function archiveForFixture(){
 const target=runtimeTarget('win32','x64'),parts=[];
 for(const rel of target.criticalPaths){
   const data=/\.(exe|dll)$/.test(rel)?pe():Buffer.from('synthetic not executable fixture'),h=Buffer.alloc(512);
   h.write(rel,0,100);h.write('0000644\0',100);h.write('0000000\0',108);h.write('0000000\0',116);
   h.write(data.length.toString(8).padStart(11,'0')+'\0',124);h.write('00000000000\0',136);h.fill(32,148,156);
   h.write('0',156);h.write('ustar\0',257);h.write('00',263);h.write(h.reduce((n,x)=>n+x,0).toString(8).padStart(6,'0')+'\0 ',148);
   parts.push(h,data,Buffer.alloc((512-data.length%512)%512));
 }
 return zlib.gzipSync(Buffer.concat([...parts,Buffer.alloc(1024)]));
}
test('Windows download path checks bytes/SHA and USTAR before fixed system tar, then probes and replaces previous root',async t=>{
 const archive=archiveForFixture(),h=harness(t,{download:archive,extract:stage=>fixture(stage,{marker:false})});
 const m=fixture(path.join(h.dir,'fixture-only'),{marker:false});
 m.archive={...m.archive,bytes:archive.length,sha256:digest(archive)};
 const root=path.join(h.dir,'runtime-env');fs.mkdirSync(root);fs.writeFileSync(path.join(root,'old.txt'),'old');
 const boot=h.newBootstrap({manifest:m});
 const res=await boot.ensure();
 assert.equal(res.ok,true,res.error);assert.equal(res.source,'download');assert.equal(h.requests.length,1);
 assert.equal(h.launches.length,2);assert.equal(h.launches[0].cmd,'C:\\Windows\\System32\\tar.exe');
 assert.equal(h.launches[0].opts.shell,false);assert.equal(h.launches[0].opts.windowsHide,true);
 assert.equal(fs.existsSync(path.join(root,'old.txt')),false);
 const marker=JSON.parse(fs.readFileSync(path.join(root,'.kaka-runtime-installed.json'),'utf8'));
 assert.equal(marker.schema,2);assert.equal(marker.platform,'win32');assert.equal(marker.arch,'x64');assert.equal(marker.archiveSha256,m.archive.sha256);
 assert.equal(fs.readdirSync(h.dir).some(p=>p.startsWith('.kaka-runtime-')||p.includes('.kaka-previous-')),false);
 const negative=harness(t,{download:archive});const oldRoot=path.join(negative.dir,'runtime-env');fs.mkdirSync(oldRoot);fs.writeFileSync(path.join(oldRoot,'keep.txt'),'old');
 const bad=negative.newBootstrap({manifest:{...m,archive:{...m.archive,sha256:'0'.repeat(64)}}});
 const rejected=await bad.ensure();assert.equal(rejected.ok,false);assert.equal(negative.launches.length,0);assert.equal(fs.readFileSync(path.join(oldRoot,'keep.txt'),'utf8'),'old');
});

test('white-label runtime manifest identity mismatch fails before any outgoing mirror request; default legacy preserved',async t=>{
 const h=harness(t,{platform:'darwin',arch:'arm64'}),legacy=JSON.parse(fs.readFileSync(new URL('../../releases/runtime-mirror/runtime-manifest.json',import.meta.url),'utf8'));
 const stock={slug:'kaka',product_id:'cn.kakamaker.desktop'},clone={slug:'starlab',product_id:'cn.starlab.desktop'};
 assert.equal(h.newBootstrap({manifest:legacy,expectedBrand:stock})._loadManifest().schema,1);
 const wrong=h.newBootstrap({manifest:legacy,expectedBrand:clone});assert.equal((await wrong.ensure()).ok,false);assert.equal(h.requests.length,0);
 const newBrand={...legacy,brand:{...legacy.brand,...clone}};assert.equal(h.newBootstrap({manifest:newBrand,expectedBrand:clone})._loadManifest().brand.slug,'starlab');
 assert.equal((await h.newBootstrap({manifest:newBrand,expectedBrand:stock}).ensure()).ok,false);assert.equal(h.requests.length,0);
});

function portable(t) {
  const archive=archiveForFixture();
  const h=harness(t,{extract:stage=>fixture(stage,{marker:false})});
  const m=fixture(path.join(h.dir,'fixture-only'),{marker:false});
  m.archive={...m.archive,bytes:archive.length,sha256:digest(archive)};
  const manifestPath=path.join(h.dir,'创客 1.3','KakaMaker-win32-x64','resources','runtime-manifest.json');
  const userData=path.join(h.dir,'中文 账户');
  const file=path.join(h.dir,'创客 1.3','runtime-mirror',m.archive.file);
  fs.mkdirSync(path.dirname(manifestPath),{recursive:true});
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(manifestPath,JSON.stringify(m));
  fs.writeFileSync(file,archive);
  return {...h,file,archive,userData,boot:h.newBootstrap({manifestPath,userData})};
}

test('Windows portable ZIP installs from sibling mirror without a network or external Python, then reuses its cache',async t=>{
  const h=portable(t);
  const result=await h.boot.ensure();
  assert.equal(result.ok,true,result.error);
  assert.equal(result.source,'portable');
  assert.equal(h.requests.length,0);
  assert.equal(h.launches.length,2);
  const tar=h.launches[0];
  assert.equal(tar.opts.cwd,h.userData);
  assert.ok(tar.args.every(arg=>/^[ -~]+$/.test(arg) && !path.isAbsolute(arg) && !arg.includes('..')));
  assert.notEqual(path.resolve(tar.opts.cwd,tar.args[1]),h.file);
  assert.equal((await h.boot.ensure()).source,'cache');
  assert.deepEqual(fs.readFileSync(h.file),h.archive);
});

test('Windows portable ZIP never extracts a modified runtime or replaces an existing installation on failure',async t=>{
  const h=portable(t);
  const old=path.join(h.userData,'runtime-env','keep');
  fs.mkdirSync(path.dirname(old),{recursive:true});
  fs.writeFileSync(old,'keep');
  fs.writeFileSync(h.file,Buffer.alloc(h.archive.length));
  const result=await h.boot.ensure();
  assert.equal(result.ok,false);
  assert.match(result.error,/SHA-256/);
  assert.equal(h.launches.length,0);
  assert.equal(fs.readFileSync(old,'utf8'),'keep');
});

test('macOS bundled archive is read from Resources, checked before unpacking and optional in thin builds',async t=>{
  const h=harness(t,{platform:'darwin',arch:'arm64'});
  const manifestPath=path.join(h.dir,'Resources','runtime-manifest.json');
  const boot=h.newBootstrap({manifestPath});
  const archive=Buffer.from('bundled archive');
  const manifest={schema:1,archive:{file:'runtime.tar.gz',bytes:archive.length,sha256:digest(archive)}};
  const file=path.join(path.dirname(manifestPath),manifest.archive.file);
  fs.mkdirSync(path.dirname(file));
  const destination=path.join(h.dir,'checked');
  assert.equal(await boot._copyPortableArchive(manifest,destination),false);
  fs.writeFileSync(file,archive);
  assert.equal(await boot._copyPortableArchive(manifest,destination),true);
  assert.deepEqual(fs.readFileSync(destination),archive);
  fs.writeFileSync(file,Buffer.alloc(archive.length));
  await assert.rejects(boot._copyPortableArchive(manifest,destination+'-bad'),/SHA-256/);
});
