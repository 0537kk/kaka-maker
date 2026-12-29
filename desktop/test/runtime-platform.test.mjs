import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {runtimeTarget,validateRuntimeManifest,preflightRuntimeArchive,assertPe64,safeProjectRelative,isWindowsPathComponent,activateRuntimeDirectory,systemTarPath,completePythonAllowed}=require('../electron/runtime-platform.cjs');
const win={platform:'win32',arch:'x64'},mac={platform:'darwin',arch:'arm64'};
const legacy=JSON.parse(fs.readFileSync(new URL('../../releases/runtime-mirror/runtime-manifest.json',import.meta.url),'utf8'));
const hash='a'.repeat(64);
const manifest=()=>{const target=runtimeTarget('win32','x64');return {schema:2,...win,pythonVersion:'3.12.13',runtimeVersion:'fixture.1',engineVersion:'1',engineRoot:target.engineRoot,python:target.python,sitePackages:target.sitePackages,archive:{file:'fixture-win32-x64.tar.gz',bytes:1500,sha256:hash},checks:target.criticalPaths.map(path=>({path,bytes:1,sha256:hash}))};};
const tmp=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-runtime-platform-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
test('schema2 target, exact layout and critical checks; legacy Mac arm64 exclusively',()=>{
 assert.equal(validateRuntimeManifest(legacy,mac),legacy);
 for(const target of [win,{platform:'darwin',arch:'x64'},{platform:'linux',arch:'x64'}])assert.throws(()=>validateRuntimeManifest(legacy,target));
 assert.equal(validateRuntimeManifest(manifest(),win).python,'runtime/python/python.exe');
 for(const patch of [{platform:'darwin'},{arch:'arm64'},{python:'runtime/python/bin/python3.12'},{sitePackages:'engine/.venv/lib/python3.12/site-packages'},{pythonVersion:'3.13.0'},{schema:1},{archive:{file:'../fixture-win32-x64.tar.gz',bytes:1,sha256:hash}},{archive:{file:'legacy.tar.gz',bytes:1,sha256:hash}},{archive:{file:'fixture-win32-x64.tar.gz',bytes:'1',sha256:hash}},{checks:manifest().checks.slice(1)}])assert.throws(()=>validateRuntimeManifest({...manifest(),...patch},win));
 assert.throws(()=>validateRuntimeManifest(manifest(),mac));
 const m=manifest();m.checks.push({...m.checks[0],path:m.checks[0].path.toUpperCase()});assert.throws(()=>validateRuntimeManifest(m,win));
});
function tar(entries,{badChecksum=false,tail=Buffer.alloc(1024)}={}){
 const parts=[];
 for(const {name,type='0',data=Buffer.from('fixture'),prefix='',size=data.length} of entries){
   let h=Buffer.alloc(512);
   h.write(name,0,100);h.write('0000644\0',100);h.write('0000000\0',108);h.write('0000000\0',116);
   h.write(size.toString(8).padStart(11,'0')+'\0',124);h.write('00000000000\0',136);
   h.fill(32,148,156);h.write(type,156);h.write('ustar\0',257);h.write('00',263);h.write(prefix,345,155);
   const sum=h.reduce((n,x)=>n+x,0);h.write((sum+(badChecksum?1:0)).toString(8).padStart(6,'0')+'\0 ',148);
   parts.push(h,data,Buffer.alloc((512-data.length%512)%512));
 }
 return zlib.gzipSync(Buffer.concat([...parts,tail]));
}
test('bounded streaming USTAR preflight accepts ordinary target roots and rejects adversarial paths/types/overflow',async t=>{
 const dir=tmp(t),file=path.join(dir,'fixture.tar.gz'),zero=Buffer.alloc(0);
 const valid=[{name:'engine/',type:'5',data:zero},{name:'runtime/python/',type:'5',data:zero},{name:'long-file.txt',prefix:'engine/long-directory',data:Buffer.from('hello')},{name:'python.exe',prefix:'runtime/python'}];
 const verify=async(entries,opts={},tarOpts={})=>{fs.writeFileSync(file,tar(entries,tarOpts));return preflightRuntimeArchive(file,{...win,...opts});};
 const good=await verify(valid);assert.equal(good.entries,4);assert.equal(good.fileCount,2);
 for(const name of ['../escape','/absolute','C:/escape','engine/../outside','engine/a\\evil','engine/a:secret','engine/CON.py','engine/COM¹.txt','engine/NUL','engine/lpt9.foo','engine/a.','engine/a ','engine/a//b','engine/./a','engine/LONGFI~1.PY','engine/.kaka-runtime-installed.json/../../bad','other/file']){
   await assert.rejects(()=>verify([...valid,{name}]),undefined,name);
 }
 for(const type of ['1','2','3','4','6','7','x','g','L','K','S'])await assert.rejects(()=>verify([...valid,{name:'engine/bad',type}]));
 await assert.rejects(()=>verify([...valid,{name:'ENGINE/case'}]));
 await assert.rejects(()=>verify([...valid,{name:'engine/LONG-directory/other'}]));
 await assert.rejects(()=>verify([...valid,{name:'engine/long-directory/long-file.txt/sub'}]));
 await assert.rejects(()=>verify([...valid,{name:'engine/long-directory/long-file.txt'}]));
 await assert.rejects(()=>verify(valid,{maxEntries:3}));
 await assert.rejects(()=>verify(valid,{maxBytes:3}));
 await assert.rejects(()=>verify(valid,{}, {badChecksum:true}));
 await assert.rejects(()=>verify(valid,{}, {tail:Buffer.alloc(512)}));
 await assert.rejects(()=>verify(valid,{}, {tail:Buffer.concat([Buffer.alloc(1024),Buffer.from('bad')])}));
 await assert.rejects(()=>verify([{name:'engine/file',size:0o77777777777}],{maxBytes:100}));
});
test('Windows portable work paths block metadata aliases, ADS/devices/dot spaces and short aliases',()=>{
 for(const rel of ['META.JSON','Chats.Json','meta.json.','chats.json ','foo/../meta.json','foo/./bar','foo//bar','a:secret','C:\\escape','\\\\server\\file','NUL.txt','COM¹.txt','foo/CON','foo/LPT9.jpg','foo/prn','file.','file ','META~1.JSON','foo\u0000bar'])assert.throws(()=>safeProjectRelative(rel,{platform:'win32'}),undefined,rel);
 assert.equal(safeProjectRelative('图片/项目一.py',{platform:'win32'}),'图片/项目一.py');
 assert.equal(safeProjectRelative('sub\\课题.py',{platform:'win32'}),'sub/课题.py');
 assert.equal(isWindowsPathComponent('普通 文件.py'),true);
 assert.equal(safeProjectRelative('normal/../file.txt',{platform:'darwin'}),'file.txt');
 assert.equal(completePythonAllowed('win32'),false);assert.equal(completePythonAllowed('darwin'),true);
 assert.match(systemTarPath({platform:'win32',systemRoot:'C:\\Windows',isPackaged:true,override:'evil.exe'}),/^C:\\Windows\\System32\\tar\.exe$/);
 assert.throws(()=>systemTarPath({platform:'win32',systemRoot:'relative'}));assert.throws(()=>systemTarPath({platform:'win32',systemRoot:'\\\\server\\root'}));
 assert.equal(systemTarPath({platform:'darwin',isPackaged:true,override:'/tmp/evil'}),'/usr/bin/tar');
});
test('PE64 machine/optional header validation rejects fake architecture and malformed offsets',t=>{
 const d=tmp(t),file=path.join(d,'python.exe');const pe=Buffer.alloc(256);pe.write('MZ');pe.writeUInt32LE(64,60);pe.write('PE\0\0',64);pe.writeUInt16LE(0x8664,68);pe.writeUInt16LE(2,70);pe.writeUInt16LE(32,84);pe.writeUInt16LE(0x0002,86);pe.writeUInt16LE(0x020b,88);
 fs.writeFileSync(file,pe);assert.equal(assertPe64(file),true);
 for(const [at,n] of [[68,0xaa64],[68,0x14c],[88,0x10b],[86,0],[84,1]]){const changed=Buffer.from(pe);changed.writeUInt16LE(n,at);fs.writeFileSync(file,changed);assert.throws(()=>assertPe64(file));}
 const changed=Buffer.from(pe);changed.writeUInt32LE(0xffffffff,60);fs.writeFileSync(file,changed);assert.throws(()=>assertPe64(file));
});
test('runtime switch restores previous installation if activation rename fails, removes only old directory after success',t=>{
 const d=tmp(t),active=path.join(d,'runtime-env'),stage=path.join(d,'stage');
 fs.mkdirSync(active);fs.mkdirSync(stage);fs.writeFileSync(path.join(active,'old'),'old');fs.writeFileSync(path.join(stage,'new'),'new');
 assert.throws(()=>activateRuntimeDirectory(stage,active,{rename:(a,b)=>{if(a===stage)throw Error('synthetic locked DLL');fs.renameSync(a,b);}}));
 assert.equal(fs.readFileSync(path.join(active,'old'),'utf8'),'old');assert.equal(fs.readFileSync(path.join(stage,'new'),'utf8'),'new');
 activateRuntimeDirectory(stage,active);assert.equal(fs.readFileSync(path.join(active,'new'),'utf8'),'new');assert.equal(fs.existsSync(path.join(active,'old')),false);
});
