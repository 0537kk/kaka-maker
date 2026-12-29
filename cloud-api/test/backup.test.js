import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import {createBackup,verifyBackup,restoreBackup} from '../src/backup.js';

const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const digest=file=>sha(fs.readFileSync(file));
const cli=fileURLToPath(new URL('../scripts/backup.mjs',import.meta.url));
const posixTest=process.platform==='win32'?test.skip:test;
function fixture(t,{wal=true,key=true}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-backup-test-')),dataDir=path.join(root,'source'),out=path.join(root,'backup'),restored=path.join(root,'restored');
 fs.mkdirSync(path.join(dataDir,'cloud','works','中文 项目','empty'),{recursive:true});
 fs.writeFileSync(path.join(dataDir,'cloud','works','中文 项目','index.html'),'<html>synthetic work</html>');
 fs.writeFileSync(path.join(dataDir,'cloud','.hidden'),Buffer.from([0,1,3,255]));
 fs.writeFileSync(path.join(dataDir,'cloud','zero'),Buffer.alloc(0));
 fs.writeFileSync(path.join(dataDir,'other-private-config'), 'do-not-copy-this');
 const secret=crypto.randomBytes(32).toString('hex');
 if(key)fs.writeFileSync(path.join(dataDir,'.ai-secret.key'),secret+'\n',{mode:0o600});
 const dbPath=path.join(dataDir,'kaka.sqlite');
 if(wal){
  // Simulate a stopped writer that left committed WAL pages. Construct a
  // standalone synthetic snapshot pair while the fixture writer is quiescent,
  // then close the writer; no live production file is ever opened.
  const work=path.join(root,'wal-writer.sqlite'),db=new DatabaseSync(work);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE fixture_items(id INTEGER PRIMARY KEY,value TEXT); PRAGMA user_version=7; INSERT INTO fixture_items VALUES(17,'checkpointed'); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO fixture_items VALUES(18,'committed-in-wal');");
  fs.copyFileSync(work,dbPath);fs.copyFileSync(work+'-wal',dbPath+'-wal');db.close();
 }else{
  const db=new DatabaseSync(dbPath);db.exec("CREATE TABLE fixture_items(id INTEGER PRIMARY KEY,value TEXT); PRAGMA user_version=3; INSERT INTO fixture_items VALUES(17,'checkpointed')");db.close();
 }
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {root,dataDir,dbPath,out,restored,secret};
}
function manifestAt(dir){return JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));}
function writeManifest(dir,m){fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(m,null,2)+'\n');}
function contents(file){const db=new DatabaseSync(file,{readOnly:true});try{return {version:db.prepare('PRAGMA user_version').get().user_version,items:db.prepare('SELECT id,value FROM fixture_items ORDER BY id').all().map(x=>({...x})),oldTable:db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='users'").get().n};}finally{db.close();}}
function privateModes(dir){
 const st=fs.lstatSync(dir);assert.equal(st.mode&0o777,0o700);
 for(const item of fs.readdirSync(dir)){const fp=path.join(dir,item),s=fs.lstatSync(fp);if(s.isDirectory())privateModes(fp);else assert.equal(s.mode&0o777,0o600);}
}
posixTest('WAL-aware independent consistent SQLite + full private cloud tree, default key excluded, source untouched, restore new no migration',t=>{
 const f=fixture(t),rawDb=digest(f.dbPath),rawWal=digest(f.dbPath+'-wal');
 const info=createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true});
 assert.equal(info.schema_version,1);assert.equal(info.db_user_version,7);assert.equal(info.local_key.present,true);assert.equal(info.local_key.included,false);
 assert.equal(fs.existsSync(path.join(f.out,'.ai-secret.key')),false);assert.ok(!JSON.stringify(info).includes(f.secret));
 assert.equal(digest(f.dbPath),rawDb);assert.equal(digest(f.dbPath+'-wal'),rawWal);assert.equal(fs.existsSync(f.dbPath+'-shm'),false);
 assert.deepEqual(fs.readdirSync(f.out).sort(),['cloud','kaka.sqlite','manifest.json']);
 const m=manifestAt(f.out);assert.deepEqual(m,info);assert.ok(m.directories.includes('cloud/works/中文 项目/empty'));assert.ok(m.files.some(x=>x.path==='cloud/zero'&&x.size_bytes===0));
 for(const item of m.files)assert.equal(digest(path.join(f.out,item.path)),item.sha256);
 const sourceDir=path.join(f.dataDir,'cloud');assert.equal(digest(path.join(sourceDir,'.hidden')),digest(path.join(f.out,'cloud','.hidden')));
 privateModes(f.out);assert.deepEqual(verifyBackup({backup:f.out}),m);assert.deepEqual(fs.readdirSync(f.out).sort(),['cloud','kaka.sqlite','manifest.json']);
 restoreBackup({backup:f.out,out:f.restored});assert.deepEqual(fs.readdirSync(f.restored).sort(),['cloud','kaka.sqlite']);privateModes(f.restored);
 assert.deepEqual(contents(path.join(f.restored,'kaka.sqlite')),{version:7,items:[{id:17,value:'checkpointed'},{id:18,value:'committed-in-wal'}],oldTable:0});
 assert.equal(fs.existsSync(path.join(f.restored,'cloud','works','中文 项目','empty')),true);
 assert.equal(fs.existsSync(path.join(f.restored,'other-private-config')),false);
});
posixTest('explicit default local key original bytes only; custom SQLite input restored under standard name; external env keys never included',t=>{
 const f=fixture(t,{wal:false});
 const custom=path.join(f.root,'custom.sqlite');fs.renameSync(f.dbPath,custom);
 const external=path.join(f.root,'external-secret-key');fs.writeFileSync(external,'EXTERNAL_KEY_SHOULD_NOT_COPY');
 const previous=process.env.KAKA_AI_ENC_KEY_FILE;process.env.KAKA_AI_ENC_KEY_FILE=external;t.after(()=>{if(previous===undefined)delete process.env.KAKA_AI_ENC_KEY_FILE;else process.env.KAKA_AI_ENC_KEY_FILE=previous;});
 const m=createBackup({dataDir:f.dataDir,dbPath:custom,out:f.out,confirmServiceStopped:true,includeLocalKey:true});
 assert.deepEqual(m.local_key,{present:true,included:true});assert.ok(m.files.some(x=>x.path==='.ai-secret.key'));assert.ok(!JSON.stringify(m).includes(f.secret));
 assert.equal(fs.readFileSync(path.join(f.out,'.ai-secret.key'),'utf8'),f.secret+'\n');assert.ok(!fs.existsSync(path.join(f.out,'external-secret-key')));
 restoreBackup({backup:f.out,out:f.restored});assert.equal(fs.readFileSync(path.join(f.restored,'.ai-secret.key'),'utf8'),f.secret+'\n');assert.equal(contents(path.join(f.restored,'kaka.sqlite')).version,3);
});
posixTest('missing confirmation, existing targets including empty directories, nested source/destination and missing optional key safely rejected',t=>{
 const f=fixture(t,{key:false});
 assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out}),/停服|停止/);assert.ok(!fs.existsSync(f.out));
 assert.throws(()=>createBackup({dataDir:f.dataDir,out:path.join(f.dataDir,'nested'),confirmServiceStopped:true}));assert.ok(!fs.existsSync(path.join(f.dataDir,'nested')));
 assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true,includeLocalKey:true}));assert.ok(!fs.existsSync(f.out));
 fs.mkdirSync(f.out);assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true}));assert.deepEqual(fs.readdirSync(f.out),[]);
 fs.rmdirSync(f.out);createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true});
 fs.mkdirSync(f.restored);fs.writeFileSync(path.join(f.restored,'sentinel'),'keep');assert.throws(()=>restoreBackup({backup:f.out,out:f.restored}));assert.equal(fs.readFileSync(path.join(f.restored,'sentinel'),'utf8'),'keep');
 assert.throws(()=>restoreBackup({backup:f.out,out:path.join(f.out,'nested')}));
 assert.throws(()=>restoreBackup({backup:f.out,out:f.dataDir}));
});
posixTest('backup verification rejects tampered file, missing/extra file and corrupt SQLite even with recomputed file hash',t=>{
 const f=fixture(t,{wal:false});createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true});
 const file=path.join(f.out,'cloud','.hidden'),old=fs.readFileSync(file);fs.writeFileSync(file,'tampered');
 assert.throws(()=>verifyBackup({backup:f.out}));assert.throws(()=>restoreBackup({backup:f.out,out:f.restored}));assert.ok(!fs.existsSync(f.restored));
 fs.writeFileSync(file,old);verifyBackup({backup:f.out});
 const extra=path.join(f.out,'extra');fs.writeFileSync(extra,'extra',{mode:0o600});assert.throws(()=>verifyBackup({backup:f.out}));fs.unlinkSync(extra);
 fs.unlinkSync(file);assert.throws(()=>verifyBackup({backup:f.out}));fs.writeFileSync(file,old,{mode:0o600});
 const dbFile=path.join(f.out,'kaka.sqlite'),m=manifestAt(f.out);fs.writeFileSync(dbFile,'not sqlite');
 const e=m.files.find(x=>x.path==='kaka.sqlite');e.size_bytes=fs.statSync(dbFile).size;e.sha256=digest(dbFile);writeManifest(f.out,m);
 assert.throws(()=>verifyBackup({backup:f.out}));assert.throws(()=>restoreBackup({backup:f.out,out:f.restored}));assert.ok(!fs.existsSync(f.restored));
});
posixTest('manifest traversal, duplicate paths, case/Unicode collisions and symlink/hardlink/source unsafe parents all fail closed',t=>{
 const f=fixture(t,{wal:false}),cloud=path.join(f.dataDir,'cloud'),outside=path.join(f.root,'outside');fs.writeFileSync(outside,'SECRET OUTSIDE');
 const sl=path.join(cloud,'symlink'),hl=path.join(cloud,'hardlink');
 fs.symlinkSync(outside,sl);assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true}));fs.unlinkSync(sl);
 fs.linkSync(outside,hl);assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true}));fs.unlinkSync(hl);
 const alias=path.join(f.root,'aliased');fs.symlinkSync(f.dataDir,alias);assert.throws(()=>createBackup({dataDir:alias,out:f.out,confirmServiceStopped:true}));fs.unlinkSync(alias);
 createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true});
 const backupCloud=path.join(f.out,'cloud'),file=path.join(backupCloud,'.hidden'),saved=fs.readFileSync(file);fs.unlinkSync(file);fs.symlinkSync(outside,file);assert.throws(()=>verifyBackup({backup:f.out}));fs.unlinkSync(file);
 fs.linkSync(outside,file);assert.throws(()=>verifyBackup({backup:f.out}));fs.unlinkSync(file);fs.writeFileSync(file,saved,{mode:0o600});
 const original=manifestAt(f.out);
 for(const mutate of [m=>{m.files[0].path='../escape';},m=>{m.files.push({...m.files[0]});},m=>{m.files.push({...m.files[0],path:m.files[0].path.toUpperCase()});},m=>{m.directories.push('cloud/../outside');},m=>{m.directories.push('Cloud');}, m=>{m.files.push({path:'cloud/é',size_bytes:0,sha256:sha(Buffer.alloc(0))},{path:'cloud/e\u0301',size_bytes:0,sha256:sha(Buffer.alloc(0))});}]){
  const m=structuredClone(original);mutate(m);writeManifest(f.out,m);assert.throws(()=>verifyBackup({backup:f.out}));
 }
 writeManifest(f.out,original);verifyBackup({backup:f.out});
});
posixTest('empty cloud tree is preserved, CLI strict absolute flags and no secret content in stdout/stderr',t=>{
 const f=fixture(t,{wal:false});fs.rmSync(path.join(f.dataDir,'cloud'),{recursive:true});fs.mkdirSync(path.join(f.dataDir,'cloud'));
 const runCli=(args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',env:{...process.env,NODE_NO_WARNINGS:'1'}});
 const bad=runCli(['create','--data-dir',f.dataDir,'--out',f.out]);assert.notEqual(bad.status,0);assert.ok(!fs.existsSync(f.out));
 const bad2=runCli(['create','--data-dir','relative','--out',f.out,'--confirm-service-stopped']);assert.notEqual(bad2.status,0);
 const ok=runCli(['create','--data-dir',f.dataDir,'--out',f.out,'--confirm-service-stopped']);assert.equal(ok.status,0,ok.stderr);assert.ok(!ok.stdout.includes(f.secret)&&!ok.stderr.includes(f.secret));assert.equal(JSON.parse(ok.stdout).ok,true);
 const verification=runCli(['verify','--backup',f.out]);assert.equal(verification.status,0,verification.stderr);
 const restore=runCli(['restore','--backup',f.out,'--out',f.restored]);assert.equal(restore.status,0,restore.stderr);assert.deepEqual(fs.readdirSync(path.join(f.restored,'cloud')),[]);
 assert.notEqual(runCli(['restore','--backup',f.out,'--out',f.restored]).status,0);
 assert.notEqual(runCli(['verify','--backup',f.out,'--include-local-key']).status,0);
});

function startRace(t,root,where,mode){
 const shared=new SharedArrayBuffer(4),state=new Int32Array(shared);
 const worker=new Worker(`
 const {workerData}=require('node:worker_threads'),fs=require('node:fs'),state=new Int32Array(workerData.shared);
 Atomics.store(state,0,1);Atomics.notify(state,0);
 const until=Date.now()+5000;
 try{
  while(Date.now()<until){
   if(fs.readdirSync(workerData.root).some(n=>n.startsWith('.kaka-backup-'))){
    if(workerData.mode==='source')fs.writeFileSync(workerData.where,'Changed while backup is running');
    else fs.mkdirSync(workerData.where,{mode:0o700});
    Atomics.store(state,0,2);Atomics.notify(state,0);process.exit(0);
   }
   Atomics.wait(state,0,1,1);
  }
 }catch{}
 Atomics.store(state,0,-1);Atomics.notify(state,0);process.exit(0);
 `,{eval:true,workerData:{shared,root,where,mode}});
 t.after(async()=>{await worker.terminate();});
 if(Atomics.load(state,0)===0)Atomics.wait(state,0,0,5000);
 assert.equal(Atomics.load(state,0),1,'concurrent fixture process ready');
 return state;
}
posixTest('actual concurrent source change fails and private temporary tree is cleaned, no destination published',t=>{
 const f=fixture(t,{wal:false});fs.writeFileSync(path.join(f.dataDir,'cloud','large-fixture'),Buffer.alloc(12*1024*1024,42));
 const state=startRace(t,f.root,path.join(f.dataDir,'cloud','.hidden'),'source');
 assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true}));
 assert.equal(Atomics.load(state,0),2);assert.equal(fs.readFileSync(path.join(f.dataDir,'cloud','.hidden'),'utf8'),'Changed while backup is running');
 assert.ok(!fs.existsSync(f.out));assert.ok(!fs.readdirSync(f.root).some(n=>n.startsWith('.kaka-backup-')));
});
posixTest('destination created by another writer after precheck is not removed, overwritten or populated',t=>{
 const f=fixture(t,{wal:false});fs.writeFileSync(path.join(f.dataDir,'cloud','large-fixture'),Buffer.alloc(12*1024*1024,7));
 const state=startRace(t,f.root,f.out,'destination');
 assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true}));
 assert.equal(Atomics.load(state,0),2);assert.deepEqual(fs.readdirSync(f.out),[]);assert.ok(!fs.readdirSync(f.root).some(n=>n.startsWith('.kaka-backup-')));
});
posixTest('target below checkout and custom database under cloud are refused before any backup publication',t=>{
 const f=fixture(t,{wal:false}),checkoutOut=fileURLToPath(new URL('../../.backup-fixture-refused-'+crypto.randomUUID(),import.meta.url));
 t.after(()=>{if(fs.existsSync(checkoutOut))fs.rmSync(checkoutOut,{recursive:true,force:true});});
 assert.throws(()=>createBackup({dataDir:f.dataDir,out:checkoutOut,confirmServiceStopped:true}));assert.ok(!fs.existsSync(checkoutOut));
 const inside=path.join(f.dataDir,'cloud','unsafe-db.sqlite');fs.copyFileSync(f.dbPath,inside);
 assert.throws(()=>createBackup({dataDir:f.dataDir,dbPath:inside,out:f.out,confirmServiceStopped:true}));assert.ok(!fs.existsSync(f.out));
});

posixTest('zero-byte, truncated or invalid SQLite source and rehashed empty backup cannot masquerade as valid new database',t=>{
 const f=fixture(t,{wal:false}),original=fs.readFileSync(f.dbPath);
 for(const invalid of [Buffer.alloc(0),original.subarray(0,50),Buffer.alloc(120,1)]){
  fs.writeFileSync(f.dbPath,invalid);
  assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true}));
  assert.ok(!fs.existsSync(f.out));
 }
 fs.writeFileSync(f.dbPath,original);createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true});
 const m=manifestAt(f.out);fs.writeFileSync(path.join(f.out,'kaka.sqlite'),Buffer.alloc(0));
 const db=m.files.find(x=>x.path==='kaka.sqlite');db.sha256=sha(Buffer.alloc(0));db.size_bytes=0;m.db_user_version=0;writeManifest(f.out,m);
 assert.throws(()=>verifyBackup({backup:f.out}));assert.throws(()=>restoreBackup({backup:f.out,out:f.restored}));assert.ok(!fs.existsSync(f.restored));
});

if(process.platform==='win32')test('Windows new backup publication explicitly fails without creating a destination',t=>{
 const f=fixture(t,{wal:false,key:false});
 assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true}),e=>e.code==='platform_unsupported');
 assert.ok(!fs.existsSync(f.out));
});

posixTest('scratch TMPDIR inside original source or verified backup refuses before any source-directory changes',t=>{
 const f=fixture(t,{wal:false}),previous=process.env.TMPDIR;
 t.after(()=>{if(previous===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=previous;});
 const stamp=p=>{const s=fs.lstatSync(p,{bigint:true});return [s.mtimeNs,s.ctimeNs].join(':');};
 const sourceStamp=stamp(f.dataDir);process.env.TMPDIR=f.dataDir;
 assert.throws(()=>createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true}));assert.equal(stamp(f.dataDir),sourceStamp);assert.ok(!fs.existsSync(f.out));
 if(previous===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=previous;
 createBackup({dataDir:f.dataDir,out:f.out,confirmServiceStopped:true});
 const backupStamp=stamp(f.out),cloudStamp=stamp(path.join(f.out,'cloud'));process.env.TMPDIR=path.join(f.out,'cloud');
 assert.throws(()=>verifyBackup({backup:f.out}));assert.equal(stamp(f.out),backupStamp);assert.equal(stamp(path.join(f.out,'cloud')),cloudStamp);
 assert.throws(()=>restoreBackup({backup:f.out,out:f.restored}));assert.equal(stamp(path.join(f.out,'cloud')),cloudStamp);assert.ok(!fs.existsSync(f.restored));
});
