// Offline-only private SQLite + cloud blob backup/restore.
// Never import app/db.js: opening the application database would migrate it.
// All source database bytes are read through bounded regular-file descriptors;
// SQLite operates exclusively on a private disposable copy of DB/WAL/journal.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

const DB='kaka.sqlite',CLOUD='cloud',KEY='.ai-secret.key',MANIFEST='manifest.json';
const SCHEMA=1,MAX_MANIFEST=64*1024*1024,MAX_ENTRIES=200000,CHUNK=1024*1024;
const FILE_MODE=0o600,DIR_MODE=0o700,NOFOLLOW=fs.constants.O_NOFOLLOW??0;
const CHECKOUT=fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'));
const cmp=(a,b)=>a<b?-1:a>b?1:0,fold=s=>s.normalize('NFC').toLowerCase();
const hex=/^[a-f0-9]{64}$/;
export class BackupError extends Error{
 constructor(code,message){super(message);this.name='BackupError';this.code=code;}
}
function fail(code,message){throw new BackupError(code,message);}
function requireSafe(ok,code,message){if(!ok)fail(code,message);}
const badPath=()=>fail('unsafe_path','路径不安全：拒绝相对路径、软链、硬链、特殊文件或路径冲突。');
const changed=()=>fail('source_changed','源文件或目录在操作期间发生变化；请停止全部写入进程后重新备份。');
const badManifest=()=>fail('invalid_manifest','备份清单不合法、不完整或不符合当前清单版本。');
const mismatch=()=>fail('backup_integrity_failed','备份文件、目录、大小、权限或 SHA-256 校验失败。');
const exists=()=>fail('destination_exists','目标必须是全新且尚不存在的目录，拒绝覆盖。');
function statMaybe(p){
 try{return fs.lstatSync(p,{bigint:true});}catch(e){if(e?.code==='ENOENT')return null;throw e;}
}
function absolute(v){
 requireSafe(typeof v==='string'&&path.isAbsolute(v)&&!/[\x00-\x1f\x7f]/.test(v),'invalid_path','请提供明确的绝对路径。');
 const components=v.split(process.platform==='win32'?/[\\/]/:/\//);
 requireSafe(!components.includes('..'),'unsafe_path','不接受包含父目录跳转的路径。');
 return path.resolve(v);
}
// Resolve only the standard macOS system aliases needed for /tmp and
// os.tmpdir(). All user-supplied symbolic path components are refused.
function safeLocation(value,{missingFinal=false}={}){
 const abs=absolute(value),root=path.parse(abs).root,parts=abs.slice(root.length).split(path.sep).filter(Boolean);
 let here=root,st=statMaybe(root);
 if(!parts.length){if(!st?.isDirectory()||st.isSymbolicLink())badPath();return {abs:here,st};}
 for(let i=0;i<parts.length;i++){
  here=path.join(here,parts[i]);st=statMaybe(here);
  const last=i===parts.length-1;
  if(!st){if(last&&missingFinal)return {abs:here,st:null};badPath();}
  if(st.isSymbolicLink()){
   const alias=process.platform==='darwin'&&['/tmp','/var'].includes(here),real=alias?fs.realpathSync(here):null;
   if(!alias||real!=='/private'+here)badPath();
   here=real;st=statMaybe(here);
  }
  if(!st||st.isSymbolicLink()||!last&&!st.isDirectory())badPath();
 }
 return {abs:here,st};
}
function requireDirectory(loc){
 if(!loc.st?.isDirectory()||loc.st.isSymbolicLink())badPath();
 return loc;
}
function requireFile(loc){
 if(!loc.st?.isFile()||loc.st.isSymbolicLink()||loc.st.nlink!==1n||loc.st.size>BigInt(Number.MAX_SAFE_INTEGER))badPath();
 return loc;
}
function within(parent,child){
 const r=path.relative(fold(parent),fold(child));return r===''||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r));
}
function fingerprint(s){return [s.dev,s.ino,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');}
function identity(s){return [s.dev,s.ino].map(String).join(':');}
function entry(loc,rel){return {abs:loc.abs,rel,st:loc.st,stamp:fingerprint(loc.st)};}
function sameEntry(e){
 const current=safeLocation(e.abs);
 if(current.abs!==e.abs||!current.st||fingerprint(current.st)!==e.stamp)changed();
 return current.st;
}
function component(name){
 const norm=typeof name==='string'?name.normalize('NFKC'):'';
 // Preserve exact Unicode names when safe; normalization is for collision
 // detection only. Refuse ambiguous platform-specific paths rather than omit.
 requireSafe(typeof name==='string'&&name.length>0&&Buffer.byteLength(name,'utf8')<=255&&!/[\\/<>:"|?*\x00-\x1f\x7f-\x9f]/.test(name)&&!/[ .]$/.test(name)&&name!=='.'&&name!=='..'&&
  !/[\\/:]/.test(norm)&&norm!=='.'&&norm!=='..'&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(norm),'unsafe_path','文件名存在路径跳转、平台歧义或不可移植字符。');
 return name;
}
function relativePath(rel){
 requireSafe(typeof rel==='string'&&rel.length>0&&Buffer.byteLength(rel,'utf8')<=4096&&!rel.startsWith('/')&&!rel.endsWith('/')&&!rel.includes('\\'),'unsafe_path','备份相对路径不合法。');
 for(const p of rel.split('/'))component(p);
 return rel;
}
function joinRel(root,rel){return path.join(root,...relativePath(rel).split('/'));}
function registerCollision(seen,rel){
 relativePath(rel);const key=fold(rel);
 requireSafe(!seen.has(key),'path_collision','备份路径存在重复或大小写/Unicode冲突。');
 seen.add(key);
}
function entriesIn(dir){
 return fs.readdirSync(dir,{encoding:'buffer'}).map(b=>{
  const s=b.toString('utf8');requireSafe(Buffer.from(s,'utf8').equals(b),'unsafe_path','文件名不是可安全恢复的 UTF-8。');return component(s);
 }).sort(cmp);
}
function scanTree(root,{prefix='',privateTree=false}={}){
 const files=[],directories=[],seen=new Set(),initial=requireDirectory(safeLocation(root)),base=entry(initial,prefix);
 function walk(d,rel){
  sameEntry(d);
  if(privateTree)privateMode(d.st,true);
  if(rel){registerCollision(seen,rel);directories.push(d);}
  const names=entriesIn(d.abs);
  for(const name of names){
   const p=path.join(d.abs,name),r=rel?rel+'/'+name:name,loc=safeLocation(p);
   if(loc.abs!==p)badPath();
   if(loc.st.isDirectory())walk(entry(loc,r),r);
   else{
    requireFile(loc);if(privateTree)privateMode(loc.st,false);registerCollision(seen,r);files.push(entry(loc,r));
   }
   requireSafe(files.length+directories.length<=MAX_ENTRIES,'backup_too_many_entries','文件或目录数量超过安全处理上限；没有跳过任何条目。');
  }
  sameEntry(d);
 }
 walk(base,prefix);
 files.sort((a,b)=>cmp(a.rel,b.rel));directories.sort((a,b)=>cmp(a.rel,b.rel));
 return {base,files,directories};
}
function privateMode(st,isDir){
 if(process.platform==='win32')return;
 const mode=Number(st.mode&0o777n);
 requireSafe((mode&0o077)===0&&(isDir?(mode&0o500)===0o500:(mode&0o400)!==0),'unsafe_permissions','备份文件须为仅所有者可读，目录须为仅所有者可访问。');
}
function mkdirPrivate(p){fs.mkdirSync(p,{mode:DIR_MODE});fs.chmodSync(p,DIR_MODE);}
function writeAll(fd,buf){let offset=0;while(offset<buf.length){const n=fs.writeSync(fd,buf,offset,buf.length-offset);if(n<=0)fail('write_failed','无法完整写入备份文件。');offset+=n;}}
function readStable(e,{dest,collect=false,maxBytes=Number.MAX_SAFE_INTEGER}={}){
 const expected=Number(e.st.size);
 requireSafe(expected<=maxBytes,'file_too_large','备份清单或选定密钥文件大小不合法。');
 sameEntry(e);
 let src,out;const hash=crypto.createHash('sha256'),parts=collect?[]:null,buffer=Buffer.allocUnsafe(Math.min(CHUNK,Math.max(1,expected)));
 let count=0;
 try{
  src=fs.openSync(e.abs,fs.constants.O_RDONLY|NOFOLLOW);
  const opened=fs.fstatSync(src,{bigint:true});
  if(!opened.isFile()||opened.nlink!==1n||fingerprint(opened)!==e.stamp)changed();
  if(dest!==undefined){out=fs.openSync(dest,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|NOFOLLOW,FILE_MODE);fs.fchmodSync(out,FILE_MODE);}
  while(count<expected){
   const n=fs.readSync(src,buffer,0,Math.min(buffer.length,expected-count),null);
   if(n<=0)changed();
   const block=buffer.subarray(0,n);hash.update(block);
   if(out!==undefined)writeAll(out,block);if(parts)parts.push(Buffer.from(block));count+=n;
  }
  if(fs.readSync(src,buffer,0,1,null)!==0||fingerprint(fs.fstatSync(src,{bigint:true}))!==e.stamp)changed();
  if(out!==undefined)fs.fsyncSync(out);
 }finally{if(out!==undefined)fs.closeSync(out);if(src!==undefined)fs.closeSync(src);}
 sameEntry(e);
 return {size_bytes:count,sha256:hash.digest('hex'),...(parts?{bytes:Buffer.concat(parts)}:{})};
}
function writePrivate(file,bytes){
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|NOFOLLOW,FILE_MODE);
 try{fs.fchmodSync(fd,FILE_MODE);writeAll(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function fileEntry(p,rel){return entry(requireFile(safeLocation(p)),rel);}
function optionalFile(p,rel){
 const loc=safeLocation(p,{missingFinal:true});return loc.st?entry(requireFile(loc),rel):null;
}
function syncDirectory(p){
 if(process.platform==='win32')return;
 let fd;try{fd=fs.openSync(p,fs.constants.O_RDONLY|NOFOLLOW);fs.fsyncSync(fd);}
 catch(e){if(!['EINVAL','ENOTSUP','EBADF'].includes(e?.code))throw e;}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
function syncTree(root){
 const scan=scanTree(root);
 for(const d of [...scan.directories].sort((a,b)=>b.rel.length-a.rel.length))syncDirectory(d.abs);
 syncDirectory(root);
}
function makeTemp(parent,prefix){
 const p=fs.mkdtempSync(path.join(parent,prefix));fs.chmodSync(p,DIR_MODE);return {abs:p,id:identity(requireDirectory(safeLocation(p)).st)};
}
function cleanupTemp(temp){
 if(!temp)return;
 const st=statMaybe(temp.abs);if(!st)return;
 if(!st.isDirectory()||st.isSymbolicLink()||identity(st)!==temp.id)fail('temp_changed','私有临时目录身份已变化；已停止清理，避免删除其他文件。');
 fs.rmSync(temp.abs,{recursive:true,force:false});
}
function destination(out,sources){
 requireSafe(process.platform!=='win32','platform_unsupported','此 CLI 暂仅支持 macOS/Linux 的安全原子新目录发布；Windows 请在受支持的服务端执行。');
 const loc=safeLocation(out,{missingFinal:true});if(loc.st)exists();
 const parent=requireDirectory(safeLocation(path.dirname(loc.abs)));
 requireSafe(!within(CHECKOUT,loc.abs),'destination_in_checkout','备份或恢复目标不得位于源码 checkout 内。');
 for(const source of sources)requireSafe(!within(source,loc.abs)&&!within(loc.abs,source),'overlapping_paths','备份来源与目标不能重叠或相互嵌套。');
 return {abs:loc.abs,parent:parent.abs,parentId:identity(parent.st)};
}
function publish(payload,target){
 const parent=requireDirectory(safeLocation(target.parent));
 if(identity(parent.st)!==target.parentId)changed();
 let claim=null,published=false;
 // POSIX rename can replace an existing empty directory. First atomically
 // claim the exact non-existent destination, then rename over our own empty
 // private placeholder only. Never delete/replace somebody else's directory.
 try{
  try{fs.mkdirSync(target.abs,{mode:DIR_MODE});}catch(e){if(e?.code==='EEXIST')exists();throw e;}
  const own=requireDirectory(safeLocation(target.abs));claim=identity(own.st);
  fs.chmodSync(target.abs,DIR_MODE);
  const checked=requireDirectory(safeLocation(target.abs));
  requireSafe(identity(checked.st)===claim&&fs.readdirSync(target.abs).length===0,'destination_changed','目标占位目录发生变化，已停止发布。');
  fs.renameSync(payload,target.abs);published=true;syncDirectory(target.parent);
 }finally{
  if(claim&&!published){const st=statMaybe(target.abs);if(st?.isDirectory()&&!st.isSymbolicLink()&&identity(st)===claim&&fs.readdirSync(target.abs).length===0)fs.rmdirSync(target.abs);}
 }
}
function sourcePlan(dataDir,dbPath,includeLocalKey){
 const root=requireDirectory(safeLocation(dataDir)),rootEntry=entry(root,'');
 const tree=scanTree(path.join(root.abs,CLOUD),{prefix:CLOUD});
 const db=fileEntry(dbPath===undefined?path.join(root.abs,DB):absolute(dbPath),DB);
 requireSafe(!within(tree.base.abs,db.abs)&&fold(db.abs)!==fold(path.join(root.abs,KEY)),'invalid_db_path','SQLite 源文件不能位于 cloud 树中或与本地密钥重合。');
 const side=['-wal','-shm','-journal'].map(s=>({suffix:s,file:optionalFile(db.abs+s,DB+s)}));
 const local=optionalFile(path.join(root.abs,KEY),KEY);
 if(includeLocalKey&&!local)fail('local_key_missing','未发现默认本地 .ai-secret.key；外部密钥须单独保管，不会从环境中读取。');
 return {root:rootEntry,tree,db,side,local,includeLocalKey};
}
function requireSqliteHeader(file){
 // A zero-byte/truncated database must never become a plausible newly
 // initialized SQLite database when the disposable copy is opened writable.
 const e=fileEntry(file,DB);
 requireSafe(e.st.size>=100n,'sqlite_integrity_failed','SQLite 源或备份数据库为空、截断或文件头无效。');
 const buffer=Buffer.alloc(100),fd=fs.openSync(file,fs.constants.O_RDONLY|NOFOLLOW);
 try{
  requireSafe(fingerprint(fs.fstatSync(fd,{bigint:true}))===e.stamp,'source_changed','SQLite 文件在校验时发生变化。');
  let n=0;while(n<buffer.length){const got=fs.readSync(fd,buffer,n,buffer.length-n,n);if(got===0)break;n+=got;}
  requireSafe(n===buffer.length&&buffer.subarray(0,16).equals(Buffer.from('SQLite format 3\0','utf8')),'sqlite_integrity_failed','SQLite 源或备份数据库为空、截断或文件头无效。');
 }finally{fs.closeSync(fd);}
 sameEntry(e);
}
function sqliteCheck(db){
 db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;');
 const result=db.prepare('PRAGMA integrity_check').all();
 requireSafe(result.length===1&&result[0].integrity_check==='ok','sqlite_integrity_failed','SQLite 完整性检查失败；未发布备份或恢复。');
 const version=db.prepare('PRAGMA user_version').get().user_version;
 requireSafe(Number.isSafeInteger(version)&&version>=0&&version<=2147483647,'sqlite_integrity_failed','SQLite user_version 不合法。');
 return version;
}
function sqliteSnapshot(staging,dest){
 let source,target;
 try{
  requireSqliteHeader(staging);
  source=new DatabaseSync(staging);
  const version=sqliteCheck(source);
  source.prepare('VACUUM INTO ?').run(dest);
  source.close();source=null;
  fs.chmodSync(dest,FILE_MODE);
  requireSqliteHeader(dest);
  target=new DatabaseSync(dest);
  target.exec('PRAGMA journal_mode=DELETE;');
  requireSafe(sqliteCheck(target)===version,'sqlite_integrity_failed','SQLite 备份前后版本不一致。');
  target.close();target=null;
  const fd=fs.openSync(dest,fs.constants.O_RDONLY|NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  for(const s of ['-wal','-shm','-journal'])requireSafe(!statMaybe(dest+s),'sqlite_integrity_failed','SQLite 备份不是独立数据库。');
  return version;
 }catch(e){if(e instanceof BackupError)throw e;fail('sqlite_integrity_failed','SQLite 一致备份或完整性检查失败。');}
 finally{source?.close();target?.close();}
}
function scratchBase(forbidden=[]){
 const base=requireDirectory(safeLocation(os.tmpdir())).abs;
 requireSafe(!within(CHECKOUT,base)&&forbidden.every(p=>!within(p,base)),'unsafe_scratch_path','系统临时目录不得位于原数据、备份树或源码 checkout 内。');
 return base;
}
function verifySqlite(e,expected,hash,forbidden=[]){
 // Verification never lets SQLite open the actual backup file, where even a
 // read-only WAL connection could create a sidecar. Scratch has mode 0700 and
 // must never modify the original input tree, including misconfigured TMPDIR.
 const base=scratchBase([path.dirname(e.abs),...forbidden]),temp=makeTemp(base,'.kaka-db-verify-');
 let db;
 try{
  const file=path.join(temp.abs,DB),copied=readStable(e,{dest:file});
  requireSafe(copied.sha256===hash.sha256&&copied.size_bytes===hash.size_bytes,'backup_integrity_failed','备份数据库哈希不一致。');
  requireSqliteHeader(file);
  db=new DatabaseSync(file,{readOnly:true});
  const journal=db.prepare('PRAGMA journal_mode').get().journal_mode;
  requireSafe(journal==='delete','sqlite_integrity_failed','SQLite 备份必须为不依赖 WAL/JOURNAL 的独立文件。');
  requireSafe(sqliteCheck(db)===expected,'sqlite_integrity_failed','SQLite user_version 与清单不一致。');
 }catch(e){if(e instanceof BackupError)throw e;fail('sqlite_integrity_failed','SQLite 完整性检查失败。');}
 finally{db?.close();cleanupTemp(temp);}
}
function meta(e,h){return {path:e.rel,size_bytes:h.size_bytes,sha256:h.sha256};}
function manifestOf({version,files,directories,local}){
 return {schema_version:SCHEMA,created_at:new Date().toISOString(),db_user_version:version,files:files.sort((a,b)=>cmp(a.path,b.path)),directories:[...directories].sort(cmp),local_key:local};
}
const serialize=m=>Buffer.from(JSON.stringify(m,null,2)+'\n','utf8');
function keys(v,required){return v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===required.length&&required.every(k=>Object.hasOwn(v,k));}
function parseManifest(bytes){
 let m;try{m=JSON.parse(bytes.toString('utf8'));}catch{badManifest();}
 if(!keys(m,['schema_version','created_at','db_user_version','files','directories','local_key'])||m.schema_version!==SCHEMA||
    typeof m.created_at!=='string'||!Number.isFinite(Date.parse(m.created_at))||new Date(m.created_at).toISOString()!==m.created_at||
    !Number.isSafeInteger(m.db_user_version)||m.db_user_version<0||m.db_user_version>2147483647||
    !Array.isArray(m.files)||!Array.isArray(m.directories)||m.files.length+m.directories.length>MAX_ENTRIES||
    !keys(m.local_key,['present','included'])||typeof m.local_key.present!=='boolean'||typeof m.local_key.included!=='boolean'||m.local_key.included&&!m.local_key.present)badManifest();
 const seen=new Set(),dirs=new Set(),fileNames=new Set();let previous=null;
 for(const d of m.directories){
  if(typeof d!=='string'||(d!==CLOUD&&!d.startsWith(CLOUD+'/'))||(previous!==null&&cmp(previous,d)>=0))badManifest();
  registerCollision(seen,d);dirs.add(d);previous=d;
 }
 if(!dirs.has(CLOUD))badManifest();
 for(const d of dirs){if(d!==CLOUD&&!dirs.has(path.posix.dirname(d)))badManifest();}
 previous=null;
 for(const f of m.files){
  if(!keys(f,['path','size_bytes','sha256'])||typeof f.path!=='string'||!(f.path===DB||f.path===KEY||f.path.startsWith(CLOUD+'/'))||
     !Number.isSafeInteger(f.size_bytes)||f.size_bytes<0||typeof f.sha256!=='string'||!hex.test(f.sha256)||(previous!==null&&cmp(previous,f.path)>=0))badManifest();
  registerCollision(seen,f.path);fileNames.add(f.path);previous=f.path;
  if(f.path.startsWith(CLOUD+'/')&&!dirs.has(path.posix.dirname(f.path)))badManifest();
 }
 if(!fileNames.has(DB)||fileNames.has(KEY)!==m.local_key.included)badManifest();
 // Machine-written canonical JSON only; duplicate keys, disguising an
 // extra field, alternate ordering and malformed UTF-8 cannot pass.
 const canonical={schema_version:m.schema_version,created_at:m.created_at,db_user_version:m.db_user_version,
  files:m.files.map(f=>({path:f.path,size_bytes:f.size_bytes,sha256:f.sha256})),directories:m.directories,
  local_key:{present:m.local_key.present,included:m.local_key.included}};
 if(!serialize(canonical).equals(bytes))badManifest();
 return canonical;
}
function compareTree(a,b){
 if(a.base.stamp!==b.base.stamp||a.files.length!==b.files.length||a.directories.length!==b.directories.length)changed();
 for(const [x,y] of [[a.files,b.files],[a.directories,b.directories]])for(let i=0;i<x.length;i++)if(x[i].rel!==y[i].rel||x[i].stamp!==y[i].stamp)changed();
}
function validateKey(bytes){
 const raw=bytes.toString('utf8');
 requireSafe(Buffer.from(raw,'utf8').equals(bytes)&&/^[a-fA-F0-9]{64}$/.test(raw.trim()),'invalid_local_key','默认本地密钥文件格式不合法；没有复制秘密。');
}
function compareHash(actual,expected){
 requireSafe(actual.size_bytes===expected.size_bytes&&actual.sha256===expected.sha256,'backup_integrity_failed','备份文件大小或 SHA-256 校验失败。');
}
function verifyInternal(backup,forbiddenScratchRoots=[]){
 const root=requireDirectory(safeLocation(backup)),tree=scanTree(root.abs,{privateTree:true}),byPath=new Map(tree.files.map(e=>[e.rel,e]));
 const manifestEntry=byPath.get(MANIFEST);if(!manifestEntry)badManifest();
 const manifestRead=readStable(manifestEntry,{collect:true,maxBytes:MAX_MANIFEST}),manifest=parseManifest(manifestRead.bytes);
 const fileSet=new Set(manifest.files.map(f=>f.path));fileSet.add(MANIFEST);
 requireSafe(byPath.size===fileSet.size&&[...fileSet].every(p=>byPath.has(p))&&tree.directories.length===manifest.directories.length&&tree.directories.every((d,i)=>d.rel===manifest.directories[i]),'backup_integrity_failed','备份文件树与清单不一致。');
 for(const f of manifest.files){
  const h=readStable(byPath.get(f.path),f.path===KEY?{collect:true,maxBytes:1024}:{});
  compareHash(h,f);if(f.path===KEY)validateKey(h.bytes);
 }
 const dbMeta=manifest.files.find(f=>f.path===DB);
 verifySqlite(byPath.get(DB),manifest.db_user_version,dbMeta,[root.abs,...forbiddenScratchRoots]);
 compareTree(tree,scanTree(root.abs,{privateTree:true}));
 const last=readStable(manifestEntry,{collect:true,maxBytes:MAX_MANIFEST});compareHash(last,manifestRead);
 return {manifest,tree,byPath,manifestEntry,manifestRead};
}
function confirmSource(plan,hashes){
 sameEntry(plan.root);compareTree(plan.tree,scanTree(plan.tree.base.abs,{prefix:CLOUD}));
 compareHash(readStable(plan.db),hashes.get(DB));
 for(const s of plan.side){
  const actual=optionalFile(plan.db.abs+s.suffix,DB+s.suffix);
  if(Boolean(actual)!==Boolean(s.file)||actual&&actual.stamp!==s.file.stamp)changed();
  if(actual)compareHash(readStable(actual),hashes.get(DB+s.suffix));
 }
 for(const file of plan.tree.files){const h=readStable(file);compareHash(h,hashes.get(file.rel));}
 const local=optionalFile(path.join(plan.root.abs,KEY),KEY);
 if(Boolean(local)!==Boolean(plan.local)||local&&local.stamp!==plan.local.stamp)changed();
 if(plan.includeLocalKey&&local)compareHash(readStable(local),hashes.get(KEY));
 // Directory/sidecar entries could change during the second hashes.
 sameEntry(plan.root);compareTree(plan.tree,scanTree(plan.tree.base.abs,{prefix:CLOUD}));sameEntry(plan.db);
 for(const s of plan.side){const actual=optionalFile(plan.db.abs+s.suffix,DB+s.suffix);if(Boolean(actual)!==Boolean(s.file)||actual&&actual.stamp!==s.file.stamp)changed();}
}
function wrapped(fn){
 try{return fn();}catch(e){if(e instanceof BackupError)throw e;throw new BackupError('backup_failed','备份或恢复未完成，请检查权限、磁盘空间及停机状态；未允许覆盖现有目标。');}
}
export function createBackup({dataDir,out,dbPath,confirmServiceStopped,includeLocalKey=false}={}){
 return wrapped(()=>{
  requireSafe(confirmServiceStopped===true,'service_stop_confirmation_required','请先停止全部写入服务并明确确认已停服。');
  requireSafe(typeof includeLocalKey==='boolean','invalid_option','本地密钥选项必须明确选择。');
  const plan=sourcePlan(dataDir,dbPath,includeLocalKey),target=destination(out,[plan.root.abs,plan.db.abs,...plan.side.filter(s=>s.file).map(s=>s.file.abs)]);
  scratchBase([plan.root.abs]);
  const temp=makeTemp(target.parent,'.kaka-backup-');
  try{
   const payload=path.join(temp.abs,'payload'),sqlite=path.join(temp.abs,'sqlite-work');mkdirPrivate(payload);mkdirPrivate(sqlite);
   const hashes=new Map(),files=[];
   const stageDb=path.join(sqlite,DB),original=readStable(plan.db,{dest:stageDb});hashes.set(DB,original);
   for(const s of plan.side)if(s.file)hashes.set(DB+s.suffix,readStable(s.file,s.suffix==='-shm'?{}:{dest:stageDb+s.suffix}));
   const version=sqliteSnapshot(stageDb,path.join(payload,DB));
   const dbEntry=fileEntry(path.join(payload,DB),DB);files.push(meta(dbEntry,readStable(dbEntry)));
   for(const dir of plan.tree.directories)mkdirPrivate(joinRel(payload,dir.rel));
   for(const file of plan.tree.files){const h=readStable(file,{dest:joinRel(payload,file.rel)});hashes.set(file.rel,h);files.push(meta(file,h));}
   if(plan.includeLocalKey){const h=readStable(plan.local,{dest:path.join(payload,KEY),collect:true,maxBytes:1024});validateKey(h.bytes);hashes.set(KEY,h);files.push(meta(plan.local,h));}
   const m=manifestOf({version,files,directories:plan.tree.directories.map(d=>d.rel),local:{present:!!plan.local,included:includeLocalKey}});
   writePrivate(path.join(payload,MANIFEST),serialize(m));
   verifyInternal(payload,[plan.root.abs]);
   confirmSource(plan,hashes);syncTree(payload);
   // Publish only the verified package, not private SQLite scratch or sidecars.
   publish(payload,target);return m;
  }finally{cleanupTemp(temp);}
 });
}
export function verifyBackup({backup}={}){return wrapped(()=>verifyInternal(backup).manifest);}
export function restoreBackup({backup,out}={}){
 return wrapped(()=>{
  const checked=verifyInternal(backup),target=destination(out,[checked.tree.base.abs]),temp=makeTemp(target.parent,'.kaka-restore-');
  try{
   const payload=path.join(temp.abs,'payload');mkdirPrivate(payload);
   const {manifest:m}=checked;
   for(const dir of m.directories)mkdirPrivate(joinRel(payload,dir));
   for(const item of m.files){
    const source=checked.byPath.get(item.path);
    const copy=readStable(source,{dest:joinRel(payload,item.path)});compareHash(copy,item);
   }
   // No manifest copied into the application's restored operational data.
   const actual=scanTree(payload,{privateTree:true});
   requireSafe(actual.files.length===m.files.length&&actual.directories.length===m.directories.length&&actual.directories.every((d,i)=>d.rel===m.directories[i]),'backup_integrity_failed','恢复文件树不完整。');
   for(let i=0;i<m.files.length;i++){requireSafe(actual.files[i].rel===m.files[i].path,'backup_integrity_failed','恢复文件路径不一致。');compareHash(readStable(actual.files[i]),m.files[i]);}
   verifySqlite(fileEntry(path.join(payload,DB),DB),m.db_user_version,m.files.find(f=>f.path===DB),[checked.tree.base.abs,payload]);
   const again=verifyInternal(checked.tree.base.abs);compareTree(checked.tree,again.tree);compareHash(again.manifestRead,checked.manifestRead);
   syncTree(payload);publish(payload,target);return m;
  }finally{cleanupTemp(temp);}
 });
}
