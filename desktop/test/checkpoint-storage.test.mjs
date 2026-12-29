import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {accountStorage}=require('../electron/account-storage.cjs');
const {listCheckpoints,createCheckpoint,previewCheckpoint,restoreCheckpoint,recoverCheckpointRestore,recoverAccountCheckpoints,hasPendingCheckpointRecovery}=require('../electron/checkpoint-storage.cjs');
const org={id:12,status:'active'};
const account=(userData,id)=>accountStorage(userData,'https://test.invalid',{id,org_id:12,role:'student',status:'active',capabilities:['work.read','work.manage']},org);
function fixture(t){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-checkpoint-'));
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const a=account(tmp,1),b=account(tmp,2);
 const id='p-test',root=path.join(a.projects,id),other=path.join(b.projects,id);
 for(const dest of [root,other]){fs.mkdirSync(dest);fs.writeFileSync(path.join(dest,'meta.json'),JSON.stringify({id,cloudWorkId:21,cloudRevision:5,title:'old'}));fs.writeFileSync(path.join(dest,'chats.json'),'[{"text":"private chat"}]');}
 fs.writeFileSync(path.join(root,'index.html'),'old');
 fs.writeFileSync(path.join(other,'index.html'),'private other');
 const checkpointRoot=path.join(a.root,'checkpoints',id);
 return {tmp,a,b,id,root,other,checkpointRoot};
}
const pin=p=>({expectedTreeHash:p.currentTreeHash,expectedCheckpointHash:p.checkpointTreeHash});
const expectCode=code=>e=>e?.code===code;
const write=(root,name,bytes)=>fs.writeFileSync(path.join(root,name),bytes);
const read=(root,name)=>fs.readFileSync(path.join(root,name),'utf8');
test('snapshot includes hidden files, nested metadata, empty directories and permissions; excludes only root metadata/chat',t=>{
 const {a,id,root,checkpointRoot}=fixture(t);
 fs.mkdirSync(path.join(root,'.hidden'));
 fs.mkdirSync(path.join(root,'empty'));
 write(root,'.hidden/meta.json','nested');
 write(root,'script.sh','echo hello');
 fs.chmodSync(path.join(root,'script.sh'),0o700);
 const cp=createCheckpoint(a,id,{label:'第一版'});
 assert.match(cp.id,/^cp-[a-f0-9]{32}$/);
 assert.equal(cp.label,'第一版');
 assert.equal(cp.reason,'manual');
 assert.match(cp.treeHash,/^[a-f0-9]{64}$/);
 assert.equal(cp.fileCount,3);assert.equal(cp.directoryCount,2);
 assert.equal(cp.totalBytes,3+6+10);
 assert.deepEqual(listCheckpoints(a,id),[cp]);
 const contents=path.join(checkpointRoot,cp.id,'files');
 assert.equal(read(contents,'.hidden/meta.json'),'nested');
 assert.equal(fs.existsSync(path.join(contents,'meta.json')),false);
 assert.equal(fs.existsSync(path.join(contents,'chats.json')),false);
 assert.equal(fs.statSync(path.join(contents,'empty')).isDirectory(),true);
 if(process.platform!=='win32')assert.equal(fs.statSync(path.join(contents,'script.sh')).mode&0o777,0o700);
 assert.deepEqual(fs.readdirSync(root).sort(),['.hidden','chats.json','empty','index.html','meta.json','script.sh']);
 assert.deepEqual(previewCheckpoint(a,id,cp.id).changes,[]);
});
test('restore previews exact additions/removals/modifications; backup remains usable and current private metadata/chats preserved',t=>{
 const {a,id,root}=fixture(t);
 fs.mkdirSync(path.join(root,'old-empty'));write(root,'removed.txt','back');
 const cp=createCheckpoint(a,id,{label:'old'});
 write(root,'index.html','new');fs.rmSync(path.join(root,'old-empty'),{recursive:true});fs.unlinkSync(path.join(root,'removed.txt'));
 write(root,'new.txt','new');fs.mkdirSync(path.join(root,'new-dir'));
 const meta=JSON.stringify({id,cloudWorkId:999,cloudRevision:27,title:'current',classroom:{meetingId:42}});
 write(root,'meta.json',meta);write(root,'chats.json','[{"text":"latest private chat"}]');
 const p=previewCheckpoint(a,id,cp.id);
 assert.equal(p.added,2);assert.equal(p.removed,2);assert.equal(p.modified,1);
 assert.deepEqual(p.changes.map(c=>[c.path,c.kind]),[['index.html','modified'],['new-dir','removed'],['new.txt','removed'],['old-empty','added'],['removed.txt','added']]);
 const result=restoreCheckpoint(a,id,cp.id,pin(p));
 assert.equal(result.restoredTreeHash,cp.treeHash);assert.equal(result.checkpoint.id,cp.id);
 assert.equal(result.backup.reason,'pre-restore');assert.equal(result.backup.treeHash,p.currentTreeHash);
 assert.equal(read(root,'index.html'),'old');assert.equal(read(root,'removed.txt'),'back');assert.equal(fs.existsSync(path.join(root,'new.txt')),false);
 assert.equal(read(root,'meta.json'),meta);assert.equal(read(root,'chats.json'),'[{"text":"latest private chat"}]');
 const q=previewCheckpoint(a,id,result.backup.id);
 restoreCheckpoint(a,id,result.backup.id,pin(q));
 assert.equal(read(root,'index.html'),'new');assert.equal(read(root,'new.txt'),'new');assert.equal(read(root,'meta.json'),meta);
 assert.equal(listCheckpoints(a,id).length,3);
});
test('stale preview and modified checkpoint bytes/manifest or extraneous content fail closed',t=>{
 const {a,id,root,checkpointRoot}=fixture(t);
 const cp=createCheckpoint(a,id,{label:'old'});
 write(root,'index.html','new');
 const p=previewCheckpoint(a,id,cp.id);
 write(root,'index.html','changed again');
 assert.throws(()=>restoreCheckpoint(a,id,cp.id,pin(p)),expectCode('checkpoint_conflict'));
 const dir=path.join(checkpointRoot,cp.id,'files');
 write(dir,'index.html','tamper');
 assert.throws(()=>previewCheckpoint(a,id,cp.id),expectCode('checkpoint_corrupt'));
 assert.equal(read(root,'index.html'),'changed again');
 write(dir,'index.html','old');write(dir,'extra','invalid');
 assert.throws(()=>previewCheckpoint(a,id,cp.id),expectCode('checkpoint_corrupt'));
 fs.unlinkSync(path.join(dir,'extra'));
 const manifest=path.join(checkpointRoot,cp.id,'manifest.json');
 const altered=JSON.parse(fs.readFileSync(manifest,'utf8'));altered.entries[0].path='../evil';
 fs.writeFileSync(manifest,JSON.stringify(altered));
 assert.throws(()=>previewCheckpoint(a,id,cp.id),expectCode('checkpoint_corrupt'));
 assert.equal(read(root,'index.html'),'changed again');
});
test('no account crossover, path traversal, symbolic/hard links or invalid management metadata',t=>{
 const {a,b,id,root,other,checkpointRoot}=fixture(t);
 const cp=createCheckpoint(a,id,{label:'private'});
 assert.deepEqual(listCheckpoints(b,id),[]);
 assert.throws(()=>previewCheckpoint(b,id,cp.id),expectCode('checkpoint_missing'));
 assert.throws(()=>listCheckpoints(a,'../'+id),expectCode('checkpoint_invalid'));
 assert.throws(()=>previewCheckpoint(a,id,'../../'+cp.id),expectCode('checkpoint_invalid'));
 assert.throws(()=>listCheckpoints(null,id),expectCode('checkpoint_unsafe'));
 fs.symlinkSync(other,path.join(root,'link'));
 assert.throws(()=>createCheckpoint(a,id,{label:'bad'}),expectCode('checkpoint_unsafe'));fs.unlinkSync(path.join(root,'link'));
 fs.linkSync(path.join(other,'index.html'),path.join(root,'hard'));
 assert.throws(()=>previewCheckpoint(a,id,cp.id),expectCode('checkpoint_unsafe'));fs.unlinkSync(path.join(root,'hard'));
 fs.unlinkSync(path.join(root,'chats.json'));fs.symlinkSync(path.join(other,'chats.json'),path.join(root,'chats.json'));
 assert.throws(()=>createCheckpoint(a,id,{label:'bad'}),expectCode('checkpoint_unsafe'));
 fs.unlinkSync(path.join(root,'chats.json'));
 write(root,'meta.json',JSON.stringify({id:'not-this-project'}));
 assert.throws(()=>createCheckpoint(a,id,{label:'bad'}),expectCode('checkpoint_unsafe'));
 assert.equal(read(other,'index.html'),'private other');
 assert.equal(fs.readdirSync(checkpointRoot).length,1);
});
test('empty, oversized and too-deep trees are rejected without incomplete checkpoints',t=>{
 const {a,id,root}=fixture(t);
 fs.unlinkSync(path.join(root,'index.html'));
 assert.throws(()=>createCheckpoint(a,id,{label:'empty'}),expectCode('checkpoint_limit'));
 write(root,'index.html','ok');const oversized=path.join(root,'big');
 fs.closeSync(fs.openSync(oversized,'w'));fs.truncateSync(oversized,64*1024*1024);
 assert.throws(()=>createCheckpoint(a,id,{label:'big'}),expectCode('checkpoint_limit'));fs.unlinkSync(oversized);
 const deep=path.join(root,...Array(33).fill('a'));fs.mkdirSync(deep,{recursive:true});
 assert.throws(()=>createCheckpoint(a,id,{label:'deep'}),expectCode('checkpoint_limit'));fs.rmSync(path.join(root,'a'),{recursive:true});
 for(let i=0;i<1024;i++)write(root,'file-'+i,'x');
 assert.throws(()=>createCheckpoint(a,id,{label:'many'}),expectCode('checkpoint_limit'));
 fs.rmSync(root,{recursive:true});assert.throws(()=>listCheckpoints(a,id),expectCode('checkpoint_missing'));
});
test('failure of second rename rolls back complete original and keeps usable pre-restore checkpoint',t=>{
 const {a,id,root}=fixture(t);
 const cp=createCheckpoint(a,id,{label:'old'});write(root,'index.html','new');write(root,'keep.txt','keep');
 const p=previewCheckpoint(a,id,cp.id);
 const native=fs.renameSync;
 let failed=false;
 fs.renameSync=(src,dst,...args)=>{
  if(dst===root&&path.basename(src)==='staged'&&!failed){failed=true;const e=new Error('injected second rename failure');e.code='EIO';throw e;}
  return native(src,dst,...args);
 };
 try{assert.throws(()=>restoreCheckpoint(a,id,cp.id,pin(p)));}finally{fs.renameSync=native;}
 assert.equal(failed,true);
 assert.equal(read(root,'index.html'),'new');assert.equal(read(root,'keep.txt'),'keep');
 const backup=listCheckpoints(a,id).find(c=>c.reason==='pre-restore');
 assert.equal(backup.treeHash,p.currentTreeHash);
 assert.deepEqual(previewCheckpoint(a,id,backup.id).changes,[]);
});
test('abrupt process exit after rename-away is recovered before project enumeration',t=>{
 const {tmp,a,id,root}=fixture(t);
 const cp=createCheckpoint(a,id,{label:'old'});write(root,'index.html','new');write(root,'keep.txt','keep');
 const p=previewCheckpoint(a,id,cp.id);
 const script=`
 const fs=require('node:fs'),path=require('node:path');
 const {accountStorage}=require(${JSON.stringify(require.resolve('../electron/account-storage.cjs'))});
 const {restoreCheckpoint}=require(${JSON.stringify(require.resolve('../electron/checkpoint-storage.cjs'))});
 const a=accountStorage(${JSON.stringify(tmp)},'https://test.invalid',{id:1,org_id:12,role:'student',status:'active',capabilities:['work.read','work.manage']},{id:12,status:'active'});
 const native=fs.renameSync;
 fs.renameSync=(src,dst,...args)=>{ const ret=native(src,dst,...args); if(src===${JSON.stringify(root)}&&path.basename(dst)==='original')process.exit(73);return ret;};
 restoreCheckpoint(a,${JSON.stringify(id)},${JSON.stringify(cp.id)},${JSON.stringify(pin(p))});
 `;
 const child=spawnSync(process.execPath,['-e',script],{encoding:'utf8'});
 assert.equal(child.status,73,child.stderr);
 assert.equal(fs.existsSync(root),false);
 assert.equal(hasPendingCheckpointRecovery(a,id),true);
 const recovered=recoverAccountCheckpoints(a);
 assert.deepEqual(recovered,{recovered:[id],blocked:[]});
 assert.equal(hasPendingCheckpointRecovery(a,id),false);
 assert.equal(read(root,'index.html'),'new');assert.equal(read(root,'keep.txt'),'keep');
 assert.equal(listCheckpoints(a,id).length,2);
});
test('abrupt process exit after installing restored tree retains committed whole tree and usable old backup',t=>{
 const {tmp,a,id,root}=fixture(t);
 const cp=createCheckpoint(a,id,{label:'old'});write(root,'index.html','new');write(root,'keep.txt','keep');
 const p=previewCheckpoint(a,id,cp.id);
 const script=`
 const fs=require('node:fs'),path=require('node:path');
 const {accountStorage}=require(${JSON.stringify(require.resolve('../electron/account-storage.cjs'))});
 const {restoreCheckpoint}=require(${JSON.stringify(require.resolve('../electron/checkpoint-storage.cjs'))});
 const a=accountStorage(${JSON.stringify(tmp)},'https://test.invalid',{id:1,org_id:12,role:'student',status:'active',capabilities:['work.read','work.manage']},{id:12,status:'active'});
 const native=fs.renameSync;
 fs.renameSync=(src,dst,...args)=>{ const ret=native(src,dst,...args); if(dst===${JSON.stringify(root)}&&path.basename(src)==='staged')process.exit(74);return ret;};
 restoreCheckpoint(a,${JSON.stringify(id)},${JSON.stringify(cp.id)},${JSON.stringify(pin(p))});
 `;
 const child=spawnSync(process.execPath,['-e',script],{encoding:'utf8'});
 assert.equal(child.status,74,child.stderr);
 assert.equal(recoverCheckpointRestore(a,id),true);
 assert.equal(read(root,'index.html'),'old');assert.equal(fs.existsSync(path.join(root,'keep.txt')),false);
 const backup=listCheckpoints(a,id).find(c=>c.reason==='pre-restore');
 assert.equal(backup.treeHash,p.currentTreeHash);
 restoreCheckpoint(a,id,backup.id,pin(previewCheckpoint(a,id,backup.id)));
 assert.equal(read(root,'index.html'),'new');assert.equal(read(root,'keep.txt'),'keep');
});

test('forged storage object with identical paths is not a verified account session',t=>{
 const {a,id}=fixture(t);
 assert.throws(()=>listCheckpoints({...a},id),expectCode('checkpoint_unsafe'));
});
test('failure creating checkpoint leaves original and publishes no partial checkpoint',t=>{
 const {a,id,root,checkpointRoot}=fixture(t);
 const native=fs.openSync;
 let triggered=false;
 fs.openSync=(at,...args)=>{
  if(typeof at==='string'&&at.includes('.create-')&&at.endsWith('manifest.json')){triggered=true;throw Object.assign(new Error('injected disk full'),{code:'ENOSPC'});}
  return native(at,...args);
 };
 try{assert.throws(()=>createCheckpoint(a,id,{label:'bad'}));}finally{fs.openSync=native;}
 assert.equal(triggered,true);assert.equal(read(root,'index.html'),'old');
 assert.deepEqual(listCheckpoints(a,id),[]);
 assert.equal(fs.readdirSync(checkpointRoot).some(n=>/^cp-/.test(n)),false);
});
test('untrusted journal cannot overwrite a current project or block unrelated checkpoint projects',t=>{
 const {a,id,root,checkpointRoot}=fixture(t);
 const cp=createCheckpoint(a,id,{label:'old'});
 const pending=path.join(checkpointRoot,'restore-pending');fs.mkdirSync(pending);
 write(pending,'journal.json',JSON.stringify({projectId:'../../other'}));
 write(root,'index.html','current');
 const second='p-second',sroot=path.join(a.projects,second);fs.mkdirSync(sroot);write(sroot,'meta.json',JSON.stringify({id:second}));write(sroot,'index.html','second');
 const s=createCheckpoint(a,second,{label:'second'});
 const result=recoverAccountCheckpoints(a);
 assert.equal(result.blocked.length,1);assert.equal(result.blocked[0].projectId,id);
 assert.equal(result.blocked[0].code,'checkpoint_recovery_required');
 assert.throws(()=>previewCheckpoint(a,id,cp.id),expectCode('checkpoint_recovery_required'));
 assert.equal(read(root,'index.html'),'current');
 assert.deepEqual(listCheckpoints(a,second),[s]);assert.equal(read(sroot,'index.html'),'second');
});
