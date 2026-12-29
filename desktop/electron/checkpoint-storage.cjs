// Local checkpoints contain only a complete, bounded project file tree. The
// account and project identity are supplied by the verified main-process session,
// never by the renderer. Every operation is synchronous and requires writers
// (including child processes and the engine) to be drained first.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {safeAccountPath,isVerifiedAccountStorage}=require('./account-storage.cjs');

const MAX_FILES=1024,MAX_ENTRIES=2048,MAX_BYTES=64*1024*1024,MAX_DEPTH=32;
const MAX_MANAGED=16*1024*1024,MAX_MANIFEST=8*1024*1024;
const PROJECT=/^[a-z0-9][a-z0-9-]{0,63}$/,CP=/^cp-[0-9a-f]{32}$/,HASH=/^[0-9a-f]{64}$/;
const TEMP=/^\.(?:create|restore-build|restore-done)-[0-9a-f]{32}$/;
const RESERVED=new Set(['meta.json','chats.json']);
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const random=()=>crypto.randomBytes(16).toString('hex');
const compare=(a,b)=>a<b?-1:a>b?1:0;
function fail(code,message){ const e=new Error(message);e.code=code;throw e; }
function valid(condition,code,message){ if(!condition)fail(code,message); }
function safe(storage,target,mustExist=false){
  try{return safeAccountPath(storage,target,{mustExist});}
  catch{fail('checkpoint_unsafe','检查点目录存在不安全的路径、链接或特殊文件。');}
}
function checkStorage(storage){
  valid(isVerifiedAccountStorage(storage)&&typeof storage.anchor==='string'&&typeof storage.root==='string'&&typeof storage.projects==='string'&&path.resolve(storage.anchor)===storage.anchor&&path.resolve(storage.root)===storage.root&&storage.projects===path.join(storage.root,'projects')&&/^accounts[\\/][a-f0-9]{64}[\\/]org-[1-9]\d*[\\/]user-[1-9]\d*$/.test(path.relative(storage.anchor,storage.root)), 'checkpoint_unsafe','当前没有已验证的账号工作区。');
  safe(storage,storage.root,true); const p=stat(storage,storage.projects);
  valid(p?.isDirectory(),'checkpoint_unsafe','账号项目目录不存在或不安全。');
}
function checkId(id){valid(typeof id==='string'&&PROJECT.test(id),'checkpoint_invalid','项目标识无效。');return id;}
function checkCp(id){valid(typeof id==='string'&&CP.test(id),'checkpoint_invalid','检查点标识无效。');return id;}
function stat(storage,at){
  safe(storage,at);
  let st;try{st=fs.lstatSync(at);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  valid(st.isDirectory()||(st.isFile()&&st.nlink===1),'checkpoint_unsafe','检查点不允许链接或特殊文件。');
  valid((st.mode&0o7000)===0,'checkpoint_unsafe','检查点不支持特殊权限位。');
  return st;
}
function dir(storage,at,create=false){
  let st=stat(storage,at);
  if(!st&&create){fs.mkdirSync(at,{mode:0o700});syncDir(path.dirname(at));st=stat(storage,at);}
  if(!st)return null;
  valid(st.isDirectory(),'checkpoint_unsafe','检查点目录结构不安全。');
  return at;
}
function accountRoot(storage,create=false){checkStorage(storage);return dir(storage,path.join(storage.root,'checkpoints'),create);}
function cpRoot(storage,id,create=false){checkId(id);const root=accountRoot(storage,create);return root?dir(storage,path.join(root,id),create):null;}
function projectRoot(storage,id){checkId(id);checkStorage(storage);return path.join(storage.projects,id);}
function mustProject(storage,id){const root=projectRoot(storage,id);valid(dir(storage,root),'checkpoint_missing','项目不存在或已被删除。');return root;}
function mode(st){return st.mode&0o777;}
function cleanName(name){
  // Refuse ambiguous/platform-special names rather than omitting them.
  return typeof name==='string'&&name!=='.'&&name!=='..'&&name.length>0&&Buffer.byteLength(name)<=255&&!/[\x00-\x1f\x7f\\/:*?"<>|]/.test(name)&&!/[ .]$/.test(name)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)&&!name.includes('\ufffd');
}
const pathKey=name=>name.normalize('NFC').toLowerCase();
function relName(rel,code='checkpoint_unsafe'){
  const parts=typeof rel==='string'?rel.split('/'):[];
  valid(parts.length&&parts.every(cleanName)&&Buffer.byteLength(rel)<=2048,code,'检查点包含模糊或不安全的文件名。');
  valid(parts.length<=MAX_DEPTH,code==='checkpoint_corrupt'?code:'checkpoint_limit','项目目录层级超过检查点上限（32层）。');
  valid(!RESERVED.has(pathKey(parts[0])),code,'检查点不能包含根管理文件。');
  return parts;
}
function fdRead(storage,at,st,max,code='checkpoint_limit'){
  valid(st&&st.isFile()&&st.nlink===1,'checkpoint_unsafe','检查点文件不是普通文件。');
  valid(Number.isSafeInteger(st.size)&&st.size>=0&&st.size<=max,code,'检查点文件超出安全读取上限。');
  safe(storage,at,true);
  const fd=fs.openSync(at,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const before=fs.fstatSync(fd);
    valid(before.isFile()&&before.nlink===1&&before.dev===st.dev&&before.ino===st.ino&&before.size===st.size&&before.mtimeMs===st.mtimeMs&&before.mode===st.mode,'checkpoint_conflict','检查点读取期间文件发生变化。');
    const buf=Buffer.alloc(before.size);
    let offset=0;
    while(offset<buf.length){const n=fs.readSync(fd,buf,offset,buf.length-offset,offset);valid(n>0,'checkpoint_conflict','检查点读取期间文件发生变化。');offset+=n;}
    const after=fs.fstatSync(fd);
    valid(after.nlink===1&&after.size===before.size&&after.mtimeMs===before.mtimeMs&&after.ctimeMs===before.ctimeMs&&after.mode===before.mode,'checkpoint_conflict','检查点读取期间文件发生变化。');
    return buf;
  }finally{fs.closeSync(fd);}
}
function entriesOf(storage,root){
  safe(storage,root,true);
  const out=[],handle=fs.opendirSync(root);
  try{
    for(let entry;(entry=handle.readSync());){
      out.push(entry.name);
      valid(out.length<=MAX_ENTRIES+2,'checkpoint_limit','项目目录条目超过检查点上限。');
    }
  }finally{handle.closeSync();}
  return out.sort(compare);
}
function treeHash(entries){return sha(JSON.stringify(entries));}
function managedHash(managed,rootMode){return sha(JSON.stringify({rootMode,managed:managed.map(({name,mode,size,hash})=>({name,mode,size,hash}))}));}
function scan(storage,root,{projectId=null,allowEmpty=false}={}){
  const rootStat=stat(storage,root);
  valid(rootStat?.isDirectory(),'checkpoint_unsafe','项目或检查点目录无效。');
  const entries=[],managed=[],seen=new Set();let fileCount=0,directoryCount=0,totalBytes=0;
  const visit=(base,parts)=>{
    for(const name of entriesOf(storage,base)){
      valid(cleanName(name),'checkpoint_unsafe','检查点包含模糊或不安全的文件名。');
      const rel=[...parts,name].join('/'),key=pathKey(rel);
      valid(!seen.has(key),'checkpoint_unsafe','检查点存在重复或大小写冲突的路径。');seen.add(key);
      const at=path.join(base,name),st=stat(storage,at);
      valid(st,'checkpoint_conflict','检查点读取期间文件发生变化。');
      if(!parts.length&&RESERVED.has(key)){
        valid(projectId&&name===key&&st.isFile(),'checkpoint_unsafe','项目根管理文件身份无效。');
        const bytes=fdRead(storage,at,st,MAX_MANAGED);
        if(name==='meta.json'){
          let meta;try{meta=JSON.parse(bytes.toString('utf8'));}catch{}
          valid(meta&&meta.id===projectId,'checkpoint_unsafe','项目身份无效。');
        }
        managed.push({name,mode:mode(st),size:bytes.length,hash:sha(bytes),bytes});
        continue;
      }
      relName(rel);
      valid(entries.length<MAX_ENTRIES,'checkpoint_limit','项目条目超过检查点上限（2048项）。');
      if(st.isDirectory()){
        entries.push({path:rel,type:'directory',mode:mode(st)});directoryCount++;
        visit(at,[...parts,name]);
      }else{
        valid(++fileCount<=MAX_FILES,'checkpoint_limit','项目文件超过检查点上限（1024个）。');
        valid(st.size<=MAX_BYTES-totalBytes,'checkpoint_limit','项目文件超过检查点总大小上限（64 MiB）。');
        const buf=fdRead(storage,at,st,MAX_BYTES-totalBytes);totalBytes+=buf.length;
        entries.push({path:rel,type:'file',mode:mode(st),size:buf.length,hash:sha(buf)});
      }
    }
  };
  visit(root,[]);
  if(projectId)valid(managed.some(m=>m.name==='meta.json'),'checkpoint_unsafe','项目身份文件不存在。');
  entries.sort((a,b)=>compare(a.path,b.path));managed.sort((a,b)=>compare(a.name,b.name));
  valid(allowEmpty||fileCount>0,'checkpoint_limit','空作品不创建或恢复检查点，请先保存至少一个作品文件。');
  const hash=treeHash(entries),metadataHash=projectId?managedHash(managed,mode(rootStat)):null;
  return {entries,managed,rootMode:mode(rootStat),treeHash:hash,metadataHash,fileCount,directoryCount,totalBytes};
}
function syncDir(at){
  // Windows does not expose directory fsync through Node. Same-volume rename
  // and the journal still protect process interruption; no absolute power-loss promise.
  if(process.platform==='win32')return;
  const fd=fs.openSync(at,fs.constants.O_RDONLY);
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function writeDurable(at,bytes,fileMode=0o600){
  const fd=fs.openSync(at,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
  try{fs.writeFileSync(fd,bytes);fs.fchmodSync(fd,fileMode);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function copyTree(storage,source,target,tree,{managed=false}={}){
  fs.mkdirSync(target,{mode:0o700});
  const dirs=[];
  for(const e of tree.entries){
    const parts=relName(e.path),dest=path.join(target,...parts);
    safe(storage,dest);
    if(e.type==='directory'){fs.mkdirSync(dest,{mode:0o700});dirs.push({dest,mode:e.mode});}
    else{
      const at=path.join(source,...parts),st=stat(storage,at),buf=fdRead(storage,at,st,e.size);
      valid(mode(st)===e.mode&&buf.length===e.size&&sha(buf)===e.hash,'checkpoint_conflict','复制检查点期间文件发生变化。');
      writeDurable(dest,buf,e.mode);
    }
  }
  if(managed)for(const m of tree.managed)writeDurable(path.join(target,m.name),m.bytes,m.mode);
  for(const d of dirs.reverse()){fs.chmodSync(d.dest,d.mode);syncDir(d.dest);}
  if(managed)fs.chmodSync(target,tree.rootMode);
  syncDir(target);
}
function keys(obj,allowed){return obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join(',')===allowed.slice().sort().join(',');}
function labelValue(v){valid(typeof v==='string'&&v.trim().length>=1&&v.trim().length<=80&&!/[\x00-\x1f\x7f]/.test(v),'checkpoint_invalid','检查点名称须为1–80字的单行文本。');return v.trim();}
function dto(m){const {id,label,reason,createdAt,treeHash,fileCount,directoryCount,totalBytes}=m;return {id,label,reason,createdAt,treeHash,fileCount,directoryCount,totalBytes};}
function readJson(storage,at,limit){
  const st=stat(storage,at);
  valid(st?.isFile(),'checkpoint_corrupt','检查点清单文件缺失。');
  try{return JSON.parse(fdRead(storage,at,st,limit,'checkpoint_corrupt').toString('utf8'));}
  catch(e){if(e.code?.startsWith('checkpoint_'))throw e;fail('checkpoint_corrupt','检查点清单损坏。');}
}
function validateManifest(m,id,projectId){
  const bad=()=>fail('checkpoint_corrupt','检查点清单损坏或身份不匹配。');
  if(!keys(m,['version','projectId','id','label','reason','createdAt','treeHash','fileCount','directoryCount','totalBytes','entries'])||m.version!==1||m.id!==id||m.projectId!==projectId||!CP.test(m.id)||!['manual','pre-restore'].includes(m.reason)||!HASH.test(m.treeHash)||typeof m.createdAt!=='string'||!Number.isFinite(Date.parse(m.createdAt))||new Date(m.createdAt).toISOString()!==m.createdAt||!Array.isArray(m.entries)||m.entries.length>MAX_ENTRIES)bad();
  try{if(labelValue(m.label)!==m.label)bad();}catch{bad();}
  let count=0,dirs=0,size=0,last=null;const seen=new Set(),byPath=new Map();
  for(const e of m.entries){
    if(!e||!['file','directory'].includes(e.type)||!Number.isInteger(e.mode)||e.mode<0||e.mode>0o777||!keys(e,e.type==='file'?['path','type','mode','size','hash']:['path','type','mode']))bad();
    const parts=relName(e.path,'checkpoint_corrupt'),key=pathKey(e.path);
    if(seen.has(key)||(last!==null&&compare(last,e.path)>=0)||(parts.length>1&&byPath.get(parts.slice(0,-1).join('/'))!=='directory'))bad();
    seen.add(key);byPath.set(e.path,e.type);last=e.path;
    if(e.type==='file'){
      if(!Number.isSafeInteger(e.size)||e.size<0||!HASH.test(e.hash)||++count>MAX_FILES)bad();
      size+=e.size;if(size>MAX_BYTES)bad();
    }else dirs++;
  }
  if(count===0||count!==m.fileCount||dirs!==m.directoryCount||size!==m.totalBytes||treeHash(m.entries)!==m.treeHash)bad();
  return m;
}
function readCheckpoint(storage,projectId,id,{verify=false}={}){
  checkCp(id);const root=cpRoot(storage,projectId);
  const at=root?path.join(root,id):null;
  valid(at&&dir(storage,at),'checkpoint_missing','检查点不存在。');
  try{
    valid(entriesOf(storage,at).join(',')==='files,manifest.json','checkpoint_corrupt','检查点目录内容不完整。');
    const m=validateManifest(readJson(storage,path.join(at,'manifest.json'),MAX_MANIFEST),id,projectId);
    if(verify){
      const files=path.join(at,'files'),tree=scan(storage,files);
      valid(tree.treeHash===m.treeHash,'checkpoint_corrupt','检查点实际文件与清单不一致。');
      return {manifest:m,files,tree};
    }
    return {manifest:m,files:path.join(at,'files')};
  }catch(e){if(e.code==='checkpoint_corrupt')throw e;fail('checkpoint_corrupt','检查点内容损坏或包含不安全文件。');}
}
function ownTemp(storage,root,prefix){
  const target=path.join(root,prefix+random());safe(storage,target);fs.mkdirSync(target,{mode:0o700});return target;
}
function removeStaging(at){
  // Only internally created staging directories, never a named checkpoint
  // or the live project, are eligible for recursive cleanup.
  try{fs.rmSync(at,{recursive:true,force:true});}catch{/* preserve residue for diagnosis */}
}
function saveCheckpoint(storage,id,root,tree,label,reason){
  const cp=cpRoot(storage,id,true),checkpointId='cp-'+random(),dest=path.join(cp,checkpointId);
  const temp=ownTemp(storage,cp,'.create-');
  try{
    copyTree(storage,root,path.join(temp,'files'),tree);
    const actual=scan(storage,path.join(temp,'files'));
    valid(actual.treeHash===tree.treeHash,'checkpoint_conflict','检查点副本校验不一致。');
    const manifest={version:1,projectId:id,id:checkpointId,label,reason,createdAt:new Date().toISOString(),treeHash:tree.treeHash,fileCount:tree.fileCount,directoryCount:tree.directoryCount,totalBytes:tree.totalBytes,entries:tree.entries};
    writeDurable(path.join(temp,'manifest.json'),Buffer.from(JSON.stringify(manifest)));
    syncDir(temp);valid(!stat(storage,dest),'checkpoint_conflict','检查点标识冲突。');
    fs.renameSync(temp,dest);syncDir(cp);
    return dto(manifest);
  }catch(e){removeStaging(temp);throw e;}
}
function currentProject(storage,id){
  recoverCheckpointRestore(storage,id);
  const root=mustProject(storage,id);
  return {root,tree:scan(storage,root,{projectId:id})};
}
function listCheckpoints(storage,id){
  recoverCheckpointRestore(storage,id);mustProject(storage,id);
  const root=cpRoot(storage,id);
  if(!root)return [];
  const out=[];
  for(const name of entriesOf(storage,root)){
    if(TEMP.test(name)){valid(stat(storage,path.join(root,name))?.isDirectory(),'checkpoint_corrupt','检查点残留目录不安全。');continue;}
    valid(CP.test(name),'checkpoint_corrupt','检查点目录包含未知条目。');
    out.push(dto(readCheckpoint(storage,id,name).manifest));
  }
  return out.sort((a,b)=>compare(b.createdAt,a.createdAt)||compare(b.id,a.id));
}
function createCheckpoint(storage,id,options={}){
  valid(options&&typeof options==='object'&&Object.keys(options).every(k=>['label','reason'].includes(k))&&(options.reason===undefined||options.reason==='manual'),'checkpoint_invalid','检查点创建参数无效。');
  const label=labelValue(options.label);
  const {root,tree}=currentProject(storage,id);
  return saveCheckpoint(storage,id,root,tree,label,'manual');
}
function diff(current,prior){
  const a=new Map(current.map(e=>[e.path,e])),b=new Map(prior.map(e=>[e.path,e]));
  const changes=[];let added=0,removed=0,modified=0;
  for(const rel of [...new Set([...a.keys(),...b.keys()])].sort(compare)){
    const old=a.get(rel),next=b.get(rel);
    if(old&&next&&JSON.stringify(old)===JSON.stringify(next))continue;
    const kind=!old?'added':!next?'removed':'modified';
    if(kind==='added')added++;else if(kind==='removed')removed++;else modified++;
    changes.push({path:rel,kind,type:(next||old).type,...(old?{currentType:old.type,...(old.type==='file'?{currentSize:old.size}:{})}:{}),...(next?{checkpointType:next.type,...(next.type==='file'?{checkpointSize:next.size}:{})}:{})});
  }
  return {changes,added,removed,modified};
}
function previewCheckpoint(storage,id,checkpointId){
  checkCp(checkpointId);const {tree}=currentProject(storage,id);
  const {manifest}=readCheckpoint(storage,id,checkpointId,{verify:true});
  return {checkpoint:dto(manifest),currentTreeHash:tree.treeHash,checkpointTreeHash:manifest.treeHash,...diff(tree.entries,manifest.entries)};
}
function journalCheck(storage,pending,id){
  const j=readJson(storage,path.join(pending,'journal.json'),16384);
  valid(keys(j,['version','projectId','transaction','backupId','targetId','oldTreeHash','newTreeHash','metadataHash'])&&j.version===1&&j.projectId===id&&typeof j.transaction==='string'&&/^[a-f0-9]{32}$/.test(j.transaction)&&CP.test(j.backupId)&&CP.test(j.targetId)&&HASH.test(j.oldTreeHash)&&HASH.test(j.newTreeHash)&&HASH.test(j.metadataHash),'checkpoint_recovery_required','恢复日志损坏；为保全文件，已禁止打开该项目。');
  valid(entriesOf(storage,pending).every(n=>['journal.json','original','staged'].includes(n)),'checkpoint_recovery_required','恢复日志目录存在异常条目；已保留数据。');
  return j;
}
function assertTree(storage,root,id,hash,metadataHash){
  const actual=scan(storage,root,{projectId:id});
  valid(actual.treeHash===hash&&actual.metadataHash===metadataHash,'checkpoint_recovery_required','恢复中的完整文件树校验不一致；已保留原始数据。');
  return actual;
}
function finishPending(storage,pending,j,{cleanup=true}={}){
  const cp=path.dirname(pending),done=path.join(cp,'.restore-done-'+j.transaction);
  valid(!stat(storage,done),'checkpoint_recovery_required','恢复日志存在冲突；已保留数据。');
  fs.renameSync(pending,done);syncDir(cp);
  if(cleanup)removeStaging(done);
}
function recoverPending(storage,id){
  const cp=cpRoot(storage,id);
  if(!cp)return null;
  const pending=path.join(cp,'restore-pending');
  if(!dir(storage,pending))return null;
  try{
    const j=journalCheck(storage,pending,id),root=projectRoot(storage,id),original=path.join(pending,'original'),staged=path.join(pending,'staged');
    const hasCurrent=!!dir(storage,root),hasOriginal=!!dir(storage,original),hasStaged=!!dir(storage,staged);
    // Before either rename, or after rollback. The original live tree is still present.
    if(hasCurrent&&!hasOriginal){
      assertTree(storage,root,id,j.oldTreeHash,j.metadataHash);
      let clean=true;
      if(hasStaged)try{assertTree(storage,staged,id,j.newTreeHash,j.metadataHash);}catch{clean=false;}
      finishPending(storage,pending,j,{cleanup:clean});
      return 'rolled_back';
    }
    // Rename-away completed, but the replacement did not. Recover the intact
    // original by same-volume rename instead of copying over a live directory.
    if(!hasCurrent&&hasOriginal){
      assertTree(storage,original,id,j.oldTreeHash,j.metadataHash);
      fs.renameSync(original,root);syncDir(storage.projects);syncDir(pending);
      assertTree(storage,root,id,j.oldTreeHash,j.metadataHash);
      let clean=true;
      if(hasStaged)try{assertTree(storage,staged,id,j.newTreeHash,j.metadataHash);}catch{clean=false;}
      finishPending(storage,pending,j,{cleanup:clean});
      return 'rolled_back';
    }
    // Second rename completed. Only finalize when the committed tree, original,
    // and independent backup checkpoint are all intact. Never delete ambiguous data.
    if(hasCurrent&&hasOriginal&&!hasStaged){
      assertTree(storage,root,id,j.newTreeHash,j.metadataHash);
      assertTree(storage,original,id,j.oldTreeHash,j.metadataHash);
      const backup=readCheckpoint(storage,id,j.backupId,{verify:true});
      valid(backup.manifest.treeHash===j.oldTreeHash,'checkpoint_recovery_required','恢复前备份校验失败；已保留原始目录。');
      finishPending(storage,pending,j);
      return 'committed';
    }
    fail('checkpoint_recovery_required','恢复日志显示异常的文件树状态；已保留原始数据。');
  }catch(e){
    if(e.code==='checkpoint_recovery_required')throw e;
    fail('checkpoint_recovery_required','检查点恢复尚未完成，已保留数据并禁止访问该项目。');
  }
}
function hasPendingCheckpointRecovery(storage,id){
  const cp=cpRoot(storage,checkId(id));
  return !!(cp&&dir(storage,path.join(cp,'restore-pending')));
}
function recoverCheckpointRestore(storage,id){return recoverPending(storage,checkId(id))!==null;}
function recoverAccountCheckpoints(storage){
  const root=accountRoot(storage),result={recovered:[],blocked:[]};
  if(!root)return result;
  for(const id of entriesOf(storage,root)){
    valid(PROJECT.test(id),'checkpoint_recovery_required','账号检查点目录存在未知项目标识。');
    try{if(recoverCheckpointRestore(storage,id))result.recovered.push(id);}
    catch(e){result.blocked.push({projectId:id,code:e.code||'checkpoint_recovery_required',message:e.code?.startsWith('checkpoint_')?e.message:'检查点恢复尚未完成，已保留数据。'});}
  }
  return result;
}
function restoreCheckpoint(storage,id,checkpointId,options={}){
  checkCp(checkpointId);
  valid(keys(options,['expectedTreeHash','expectedCheckpointHash'])&&HASH.test(options.expectedTreeHash)&&HASH.test(options.expectedCheckpointHash),'checkpoint_invalid','恢复必须先查看并确认检查点差异。');
  const {root,tree}=currentProject(storage,id);
  const target=readCheckpoint(storage,id,checkpointId,{verify:true});
  valid(tree.treeHash===options.expectedTreeHash&&target.manifest.treeHash===options.expectedCheckpointHash,'checkpoint_conflict','作品或检查点在预览后发生变化，请重新查看差异。');
  const backup=saveCheckpoint(storage,id,root,tree,'恢复前自动备份','pre-restore');
  const cp=cpRoot(storage,id,true),transaction=random(),build=path.join(cp,'.restore-build-'+transaction),pending=path.join(cp,'restore-pending');
  safe(storage,build);fs.mkdirSync(build,{mode:0o700});
  const j={version:1,projectId:id,transaction,backupId:backup.id,targetId:checkpointId,oldTreeHash:tree.treeHash,newTreeHash:target.manifest.treeHash,metadataHash:tree.metadataHash};
  const response={checkpoint:dto(target.manifest),backup,restoredTreeHash:target.manifest.treeHash};
  try{
    // Stage the selected immutable contents while preserving the *current*
    // managed metadata and chats. Do not copy them from the checkpoint.
    copyTree(storage,target.files,path.join(build,'staged'),{...target.tree,managed:tree.managed,rootMode:tree.rootMode},{managed:true});
    assertTree(storage,path.join(build,'staged'),id,j.newTreeHash,j.metadataHash);
    assertTree(storage,root,id,j.oldTreeHash,j.metadataHash);
    writeDurable(path.join(build,'journal.json'),Buffer.from(JSON.stringify(j)));syncDir(build);
    valid(!stat(storage,pending),'checkpoint_recovery_required','已有未完成的恢复。');
    fs.renameSync(build,pending);syncDir(cp);
    // Same filesystem (account root), synchronous exclusive writers: no
    // partial old/new mix. On process exit the durable journal repairs either
    // interrupted rename before the app can enumerate/open this project again.
    fs.renameSync(root,path.join(pending,'original'));syncDir(storage.projects);syncDir(pending);
    fs.renameSync(path.join(pending,'staged'),root);syncDir(storage.projects);syncDir(pending);
    valid(recoverPending(storage,id)==='committed','checkpoint_recovery_required','恢复结果未完成验证。');
    return response;
  }catch(e){
    // When an ordinary write/rename fails, put the old directory back before
    // returning. If filesystem damage also prevents rollback, keep journal and
    // all available trees; the project must not be opened until recovered.
    const state=recoverPending(storage,id);
    removeStaging(build);
    if(state==='committed')return response;
    if(e.code?.startsWith('checkpoint_'))throw e;
    fail('checkpoint_unsafe','恢复未完成，恢复前检查点已保留；请检查本机磁盘空间或权限。');
  }
}
// Avoid exposing filesystem internals in renderer errors. A known validation
// error retains its code; I/O failures always leave the previous or staged
// tree intact and communicate an actionable local-storage problem.
function publicOperation(fn){
  return (...args)=>{try{return fn(...args);}catch(e){
    if(e.code?.startsWith('checkpoint_'))throw e;
    fail('checkpoint_unsafe','检查点文件操作失败，请检查本机磁盘空间与权限。');
  }};
}
module.exports={listCheckpoints:publicOperation(listCheckpoints),createCheckpoint:publicOperation(createCheckpoint),previewCheckpoint:publicOperation(previewCheckpoint),restoreCheckpoint:publicOperation(restoreCheckpoint),hasPendingCheckpointRecovery:publicOperation(hasPendingCheckpointRecovery),recoverCheckpointRestore:publicOperation(recoverCheckpointRestore),recoverAccountCheckpoints:publicOperation(recoverAccountCheckpoints)};
