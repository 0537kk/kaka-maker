// Local, opt-in maintenance only. No network, no provider tasks, no automatic
// charge/refund, no migrations or service shutdown. Never log row-level data.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {CURRENT_SCHEMA_VERSION,row,run,tx} from './db.js';
import {createBackup,verifyBackup} from './backup.js';

const MIN=60000,DAY=86400000,INTERVAL=15*MIN,LEASE=5*MIN,BACKOFF=5*MIN,BATCH=1000,CAP=10000;
const CLEAN=['login_buckets','mfa_enrollments','mfa_challenges','sms_verify_events','org_rate_events','expired_sms_challenges','expired_media_reviews'];
const ABNORMAL=['wechat_pending','refund_held','video_pending'];
const CHECKOUT=fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'));
const countKeys=(keys,value=0)=>Object.fromEntries(keys.map(k=>[k,value]));
const token=()=>crypto.randomBytes(32).toString('hex');
const hex=/^[a-f0-9]{64}$/;
const safeMs=n=>Number.isSafeInteger(n)&&n>0&&n<8e15;
export class MaintenanceError extends Error{constructor(code,message){super(message);this.code=code;}}
const fail=(code,message)=>{throw new MaintenanceError(code,message);};
const guard=(condition,code,message)=>{if(!condition)fail(code,message);};
const invalid=()=>fail('invalid_maintenance_state','维护状态无法核对，请管理员检查本地数据库。');
const iso=n=>n===null?null:safeMs(n)?new Date(n).toISOString():invalid();
const validCount=(n,cap=CAP)=>Number.isSafeInteger(n)&&n>=0&&n<=cap;
function parseCounts(raw,keys,cap){
 if(raw===null)return null;
 let v;try{v=JSON.parse(raw);}catch{invalid();}
 if(!v||typeof v!=='object'||Array.isArray(v))invalid();
 // Pre-media maintenance snapshots may not have that field. In either case
 // null means the media schema was unavailable, not zero expired records.
 const media=keys.includes('expired_media_reviews');
 // Old persisted counters may contain a retired visitor-rate count. Keep
 // the historical snapshot in storage but never expose or act on that field.
 const optional=media?['expired_media_reviews','guardian_rate_events']:[];
 if(Object.keys(v).some(k=>!keys.includes(k)&&!optional.includes(k))||
   media&&Object.hasOwn(v,'guardian_rate_events')&&!validCount(v.guardian_rate_events,cap)||
   keys.some(k=>k==='expired_media_reviews'&&(v[k]===null||v[k]===undefined)?false:!validCount(v[k],cap)))invalid();
 return Object.fromEntries(keys.map(k=>[k,k==='expired_media_reviews'?(v[k]??null):v[k]]));
}
function stateRow(db){return row(db,'SELECT * FROM operations_maintenance_state WHERE id=1');}
function checkedState(s){
 if(!s)return null;
 if(!['running','succeeded','failed'].includes(s.status)||!Number.isSafeInteger(s.attempts)||s.attempts<1||!safeMs(s.started_ms)||!safeMs(s.next_run_ms)||
  (s.finished_ms!==null&&!safeMs(s.finished_ms))||(s.last_success_ms!==null&&!safeMs(s.last_success_ms))||
  (s.status==='running'?typeof s.lease_token!=='string'||!hex.test(s.lease_token)||!safeMs(s.lease_expires_ms)||s.lease_expires_ms!==s.started_ms+LEASE||s.finished_ms!==null:s.lease_token!==null||s.lease_expires_ms!==null||s.finished_ms===null)||
  (s.status==='failed'?s.failure_code!=='maintenance_failed':s.failure_code!==null))invalid();
 return s;
}
export function maintenanceStatus(db,{nowMs=Date.now()}={}){
 guard(safeMs(nowMs),'invalid_time','维护时钟无效。');
 const s=checkedState(stateRow(db));
 if(!s)return {state:'never_run',attempts:0,started_at:null,finished_at:null,last_success_at:null,next_run_at:null,needs_attention:false,cleanup:null,abnormal:null,count_cap:CAP};
 const cleanup=parseCounts(s.cleanup_json,CLEAN,BATCH),abnormal=parseCounts(s.abnormal_json,ABNORMAL,CAP);
 if((s.last_success_ms===null)!==(cleanup===null)||(cleanup===null)!==(abnormal===null))invalid();
 return {state:s.status,attempts:s.attempts,started_at:iso(s.started_ms),finished_at:iso(s.finished_ms),last_success_at:iso(s.last_success_ms),next_run_at:iso(s.status==='running'?s.lease_expires_ms:s.next_run_ms),
  needs_attention:s.status==='failed'||s.status==='running'&&s.lease_expires_ms<=nowMs||Boolean(abnormal&&Object.values(abnormal).some(n=>n>0)),cleanup,abnormal,count_cap:CAP};
}
export function claimMaintenance(db,{nowMs=Date.now()}={}){
 guard(safeMs(nowMs),'invalid_time','维护时钟无效。');
 return tx(db,()=>{
  const s=checkedState(stateRow(db));
  if(s&&s.status==='running'&&s.lease_expires_ms>nowMs)return {state:'busy'};
  if(s&&s.status!=='running'&&s.next_run_ms>nowMs)return {state:'not_due'};
  const id=token(),attempts=(s?.attempts??0)+1;
  if(!Number.isSafeInteger(attempts))invalid();
  if(!s)run(db,"INSERT INTO operations_maintenance_state(id,status,attempts,started_ms,next_run_ms,lease_token,lease_expires_ms) VALUES(1,'running',1,?,?,?,?)",[nowMs,nowMs,id,nowMs+LEASE]);
  else run(db,"UPDATE operations_maintenance_state SET status='running',attempts=?,started_ms=?,finished_ms=NULL,next_run_ms=?,lease_token=?,lease_expires_ms=?,failure_code=NULL WHERE id=1",[attempts,nowMs,nowMs,id,nowMs+LEASE]);
  return {state:'claimed',token:id};
 });
}
const owns=(s,id,at)=>s?.status==='running'&&typeof id==='string'&&s.lease_token===id&&s.lease_expires_ms>at&&s.started_ms<=at;
// Explicit retention allowlist: only currently expired authentication
// artifacts or events outside the longest active rate window. No user data,
// assignments, consent/review history, ledger, payment or media job mutation.
function clearExpired(db,at){
 const out=countKeys(CLEAN);
 const sweeps=[
  ['login_buckets','login_failure_buckets','expires_ms',at],
  ['mfa_enrollments','auth_mfa_enrollments','expires_ms',at],
  ['mfa_challenges','auth_mfa_challenges','expires_ms',at],
  ['sms_verify_events','sms_verify_events','created_ms',Math.max(0,at-2*DAY)],
  ['org_rate_events','org_rate_events','occurred_ms',Math.max(0,at-2*DAY)],
 ];
 for(const [key,table,col,cutoff] of sweeps)out[key]=Number(run(db,`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${col}<=? LIMIT ${BATCH})`,[cutoff]).changes);
 out.expired_sms_challenges=Number(run(db,`UPDATE sms_challenges SET status='expired',code_digest=NULL,updated_ms=? WHERE id IN (SELECT id FROM sms_challenges WHERE status IN ('pending','sent') AND expires_ms<=? LIMIT ${BATCH})`,[at,at]).changes);
 // The independent media review schema may not yet be applied in an
 // older staging build; never report a fabricated zero. The exact 6b
 // immutable receipt remains (hash, review, usage, points, size, identity).
 out.expired_media_reviews=null;
 if(row(db,"SELECT 1 ok FROM sqlite_master WHERE type='table' AND name='student_media_reviews'")){
  out.expired_media_reviews=Number(run(db,`UPDATE student_media_reviews SET status='expired',payload=NULL,revision=revision+1,updated_ms=?
   WHERE id IN (SELECT id FROM student_media_reviews WHERE status IN('generating','pending','approved') AND expires_ms<=? ORDER BY expires_ms,id LIMIT ${BATCH})
   AND status IN('generating','pending','approved') AND expires_ms<=?`,[at,at,at]).changes);
 }
 return out;
}
// Diagnostic only: an unknown/elapsed network response is not proof of
// payment, failure or refund. Existing signed-query/manual paths keep full
// responsibility. Counts deliberately capped, no row IDs or raw provider data.
function diagnose(db,at){
 const stale=(table,where,when,ms)=>Number(row(db,`SELECT COUNT(*) n FROM (SELECT id FROM ${table} WHERE (${where}) AND (julianday(${when}) IS NULL OR julianday(${when})<=julianday(?)) LIMIT ${CAP})`,[iso(Math.max(1,at-ms))]).n);
 return {
  wechat_pending:stale('recharge_orders',"checkout_version=1 AND channel='wechat' AND status='pending'","COALESCE(updated_at,created_at)",30*MIN),
  refund_held:stale('recharge_refunds',"points_state='held' AND status IN ('processing','unknown','not_found','abnormal')","updated_at",30*MIN),
  video_pending:stale('ai_media_jobs',"refunded=0 AND status IN ('queued','running','pending','submitted')","COALESCE(updated_at,created_at)",30*MIN),
 };
}
export function completeMaintenance(db,id,{nowMs=Date.now()}={}){
 guard(safeMs(nowMs),'invalid_time','维护时钟无效。');
 try{
  return tx(db,()=>{
   const s=checkedState(stateRow(db));if(!owns(s,id,nowMs))return {state:'stale'};
   const cleanup=clearExpired(db,nowMs),abnormal=diagnose(db,nowMs);
   const changed=run(db,"UPDATE operations_maintenance_state SET status='succeeded',finished_ms=?,last_success_ms=?,next_run_ms=?,lease_token=NULL,lease_expires_ms=NULL,cleanup_json=?,abnormal_json=? WHERE id=1 AND lease_token=?",[nowMs,nowMs,nowMs+INTERVAL,JSON.stringify(cleanup),JSON.stringify(abnormal),id]).changes;
   if(changed!==1)invalid();return {state:'succeeded'};
  });
 }catch{
  // The cleanup transaction was rolled back. Persist a fixed failure code
  // without leaking exception contents. Only the current lease may mark fail.
  return tx(db,()=>{
   const s=checkedState(stateRow(db));if(!owns(s,id,nowMs))return {state:'stale'};
   run(db,"UPDATE operations_maintenance_state SET status='failed',finished_ms=?,next_run_ms=?,failure_code='maintenance_failed',lease_token=NULL,lease_expires_ms=NULL WHERE id=1 AND lease_token=?",[nowMs,nowMs+BACKOFF,id]);
   return {state:'failed'};
  });
 }
}
export function runMaintenance(db,{nowMs}={}){
 const a=claimMaintenance(db,{nowMs:nowMs??Date.now()});
 // Real clock again after durable claim. An OS suspend between transactions
 // must not let an expired owner commit by reusing its old claim timestamp.
 return a.state==='claimed'?completeMaintenance(db,a.token,{nowMs:nowMs??Date.now()}):a;
}

// Only an existing, ordinary absolute path. Refuse path aliases except Apple's
// fixed /tmp and /var system wrappers. Never openDb() from operations CLI.
function existingPath(value,wantsDir=false){
 guard(typeof value==='string'&&path.isAbsolute(value)&&!/[\x00-\x1f\x7f]/.test(value)&&!value.split(/[\\/]/).includes('..'),'unsafe_path','维护路径必须为明确绝对安全路径。');
 const abs=path.resolve(value),root=path.parse(abs).root;let here=root;
 for(const part of abs.slice(root.length).split(path.sep).filter(Boolean)){
  here=path.join(here,part);let s=fs.lstatSync(here);
  if(s.isSymbolicLink()&&process.platform==='darwin'&&['/tmp','/var'].includes(here)&&fs.realpathSync(here)==='/private'+here){here='/private'+here;s=fs.lstatSync(here);}
  guard(!s.isSymbolicLink(),'unsafe_path','维护拒绝符号链接。');
 }
 const s=fs.lstatSync(here);
 guard(wantsDir?s.isDirectory():s.isFile()&&s.nlink===1,'unsafe_path','维护拒绝链接或非预期文件类型。');return here;
}
function within(a,b){const r=path.relative(a.toLowerCase(),b.toLowerCase());return !r||!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);}
function disjoint(a,b){guard(!within(a,b)&&!within(b,a),'unsafe_path','维护路径不得与数据源或源码目录重叠。');}
function safeDatabase(file){
 const p=existingPath(file);const fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
 try{const header=Buffer.alloc(16),s=fs.fstatSync(fd);guard(s.isFile()&&s.nlink===1&&s.size>=100&&fs.readSync(fd,header,0,16,0)===16&&header.equals(Buffer.from('SQLite format 3\0')),'invalid_database','维护仅支持明确现有 SQLite 数据库。');}finally{fs.closeSync(fd);}
 for(const suffix of ['-wal','-shm','-journal'])try{fs.lstatSync(p+suffix);existingPath(p+suffix);}catch(e){if(e.code!=='ENOENT')throw e;}
 return p;
}
export function maintenanceTick({dbPath,confirmMaintenance,env=process.env}={}){
 guard(env.KAKA_MAINTENANCE_ENABLED==='true'&&confirmMaintenance===true,'maintenance_disabled','维护默认停用，必须显式启用且确认运行。');
 const file=safeDatabase(dbPath);
 // Check read-only first: no creation or migration even for historical DB.
 const probe=new DatabaseSync(file,{readOnly:true});
 try{probe.exec('PRAGMA busy_timeout=5000');guard(row(probe,'PRAGMA user_version').user_version===CURRENT_SCHEMA_VERSION&&Boolean(row(probe,"SELECT 1 ok FROM sqlite_master WHERE type='table' AND name='operations_maintenance_state'")),'maintenance_schema_mismatch','维护要求已由当前服务迁移的数据库。');}finally{probe.close();}
 const db=new DatabaseSync(file);
 try{db.exec('PRAGMA busy_timeout=5000');guard(row(db,'PRAGMA user_version').user_version===CURRENT_SCHEMA_VERSION,'maintenance_schema_mismatch','数据库版本已变化。');const result=runMaintenance(db);return {result:result.state,data:maintenanceStatus(db)};}finally{db.close();}
}

const CATALOG='kaka-maintenance-catalog.json',LOCK='.kaka-maintenance-lock',NAME=/^kaka-managed-v1-\d{13}-[a-f0-9]{24}$/;
const digestManifest=m=>crypto.createHash('sha256').update(JSON.stringify(m)).digest('hex');
function same(a,b){return a.dev===b.dev&&a.ino===b.ino;}
function privatePath(p,dir=false){const s=fs.lstatSync(p);guard((dir?s.isDirectory():s.isFile()&&s.nlink===1)&&!s.isSymbolicLink()&&(process.platform==='win32'||(s.mode&0o077)===0),'unsafe_backup_root','备份轮换必须使用独立私有目录与普通文件。');return s;}
function readCatalog(root){
 const p=path.join(root,CATALOG);
 let s;try{s=privatePath(p);}catch(e){if(e.code!=='ENOENT')throw e;
  guard(fs.readdirSync(root).every(n=>n===LOCK),'unmanaged_backup_root','新轮换目录必须为空；不会认领已有备份。');return {schema:1,backups:[]};}
 guard(s.size<=1024*1024,'invalid_backup_catalog','备份轮换清单无效。');
 let c;const fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
 try{
  const opened=fs.fstatSync(fd);guard(same(s,opened)&&opened.isFile()&&opened.nlink===1&&opened.size<=1024*1024,'invalid_backup_catalog','备份轮换清单无效。');
  const bytes=Buffer.alloc(opened.size);let offset=0;while(offset<bytes.length){const n=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!n)break;offset+=n;}
  const final=fs.fstatSync(fd);guard(offset===opened.size&&same(opened,final)&&opened.size===final.size&&opened.mtimeMs===final.mtimeMs&&opened.ctimeMs===final.ctimeMs,'invalid_backup_catalog','备份轮换清单发生变化。');
  c=JSON.parse(bytes.toString('utf8'));
 }catch{fail('invalid_backup_catalog','备份轮换清单无效。');}finally{fs.closeSync(fd);}
 guard(c?.schema===1&&Object.keys(c).sort().join(',')==='backups,schema'&&Array.isArray(c.backups)&&c.backups.length<=1000,'invalid_backup_catalog','备份轮换清单无效。');
 const names=new Set();
 for(const e of c.backups){guard(e&&Object.keys(e).sort().join(',')==='created_ms,manifest_sha256,name'&&typeof e.name==='string'&&NAME.test(e.name)&&safeMs(e.created_ms)&&e.name.startsWith('kaka-managed-v1-'+String(e.created_ms)+'-')&&hex.test(e.manifest_sha256)&&!names.has(e.name),'invalid_backup_catalog','备份轮换清单无效。');names.add(e.name);}
 return c;
}
function saveCatalog(root,c){
 const file=path.join(root,CATALOG),tmp=path.join(root,'.catalog-'+token());
 const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(c)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 try{if(fs.existsSync(file))privatePath(file);fs.renameSync(tmp,file);syncDir(root);}finally{try{fs.unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
}
function syncDir(dir){if(process.platform==='win32')return;const fd=fs.openSync(dir,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function checkManaged(root,entry){const p=path.join(root,entry.name);privatePath(p,true);const manifest=verifyBackup({backup:p});guard(digestManifest(manifest)===entry.manifest_sha256,'backup_catalog_mismatch','已登记备份发生变化，拒绝轮换。');return p;}
export function backupCycle({dataDir,dbPath,backupRoot,confirmServiceStopped,includeLocalKey=false,retain=7,confirmPrune=false}={}){
 guard(confirmServiceStopped===true,'service_stop_confirmation_required','必须已停止所有写者并明确确认；维护工具不会自动停服。');
 guard(Number.isSafeInteger(retain)&&retain>=2&&retain<=100&&typeof confirmPrune==='boolean','invalid_retention','留存份数必须是2–100的整数。');
 const source=existingPath(dataDir,true),root=existingPath(backupRoot,true),sourceDb=safeDatabase(dbPath??path.join(source,'kaka.sqlite'));
 disjoint(root,source);disjoint(root,sourceDb);disjoint(root,CHECKOUT);
 const rootStat=privatePath(root,true),lock=path.join(root,LOCK);
 try{fs.mkdirSync(lock,{mode:0o700});}catch(e){if(e.code==='EEXIST')fail('backup_cycle_busy','已有轮换操作或未恢复的锁，必须人工核对。');throw e;}
 const lockStat=privatePath(lock,true);const assertRoot=()=>guard(same(rootStat,privatePath(root,true))&&same(lockStat,privatePath(lock,true)),'unsafe_backup_root','轮换目录或锁发生变化。');
 try{
  assertRoot();const c=readCatalog(root);
  // Verify every previously registered artifact BEFORE writing/pruning. Do not
  // touch unmanaged files even if their names resemble our backups.
  for(const entry of c.backups){assertRoot();checkManaged(root,entry);}
  guard(c.backups.length<1000,'backup_catalog_full','备份清单已达上限，请人工核对并轮换。');
  const at=Date.now(),name='kaka-managed-v1-'+String(at)+'-'+crypto.randomBytes(12).toString('hex'),out=path.join(root,name);
  const m=createBackup({dataDir:source,dbPath:sourceDb,out,confirmServiceStopped:true,includeLocalKey});
  const item={name,created_ms:at,manifest_sha256:digestManifest(m)};assertRoot();checkManaged(root,item);
  c.backups.push(item);saveCatalog(root,c);
  const candidates=[...c.backups].filter(x=>x.name!==name).sort((a,b)=>a.created_ms-b.created_ms||a.name.localeCompare(b.name)).slice(0,Math.max(0,c.backups.length-retain));
  let pruned=0;
  if(confirmPrune)for(const e of candidates){
   assertRoot();const p=checkManaged(root,e);
   // Retire under the private root first; a crash leaves a clear manual-review
   // state rather than silently adopting/deleting an unknown directory.
   const retired=path.join(root,'.retiring-'+e.name+'-'+token());
   fs.renameSync(p,retired);guard(digestManifest(verifyBackup({backup:retired}))===e.manifest_sha256,'backup_catalog_mismatch','待清理备份复验失败，停止轮换。');
   fs.rmSync(retired,{recursive:true,force:false});syncDir(root);c.backups=c.backups.filter(x=>x.name!==e.name);saveCatalog(root,c);pruned++;
  }
  return {backup_name:name,verified:c.backups.length,prune_candidates:candidates.length,pruned,local_key:m.local_key};
 }finally{
  // Never remove somebody else's lock.
  if(same(rootStat,privatePath(root,true))&&same(lockStat,privatePath(lock,true)))fs.rmdirSync(lock);
 }
}
