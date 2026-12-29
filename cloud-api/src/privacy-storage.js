// Only verified never-public private cloud drafts may be removed. Metadata is
// detached transactionally, and separately durable cleanup receipts let an
// interrupted same-filesystem quarantine/delete be explicitly retried.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {row,rows,run,insertRow,updateRow,tx} from './db.js';
import {authRateDigest} from './auth.js';
const MAX_FILES=2500,MAX_BYTES=256*1024*1024,MAX_FILE=8*1024*1024,MAX_REVS=64;
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const positive=x=>Number.isSafeInteger(x)&&x>0;
const stamp=()=>new Date(Date.now()).toISOString();
class UnsafeStorage extends Error{}
export const isUnverifiedStorage=e=>e instanceof UnsafeStorage;
const unsafe=()=>{throw new UnsafeStorage('storage_unverified');};
function stat(p){return fs.lstatSync(p,{bigint:true,throwIfNoEntry:false});}
const ident=s=>({dev:String(s.dev),ino:String(s.ino)});
function sameIdentity(s,p){return !!s&&String(s.dev)===p.dev&&String(s.ino)===p.ino;}
function safeDir(p,device){
 const st=stat(p);if(!st||!st.isDirectory()||st.isSymbolicLink()||device&&String(st.dev)!==device||fs.realpathSync(p)!==p)unsafe();return st;
}
function baseRoot(cloud){const p=path.resolve(cloud),s=safeDir(p);return {p,device:String(s.dev)};}
function nameOk(value){return typeof value==='string'&&value.length>0&&Buffer.byteLength(value,'utf8')<=240&&!/[\\\u0000-\u001f\u007f-\u009f\p{Cf}\p{Cs}]/u.test(value)&&!value.split('/').some(x=>!x||x==='.'||x==='..'||x.endsWith('.')||x.endsWith(' ')||x.includes(':'))&&!value.startsWith('/')&&value.split('/').length<=20;}
function folded(rel){return rel.normalize('NFC').toLowerCase();}
function steps(root,rel){
 const pieces=rel.split('/');let p=root;
 for(const part of pieces.slice(0,-1)){p=path.join(p,part);safeDir(p);}
 return path.join(p,pieces.at(-1));
}
function entryDigest(rel,kind,st,hash=''){
 return authRateDigest('privacy-storage-entry',[rel,kind,String(st.dev),String(st.ino),kind==='file'?String(st.size):'',hash]);
}
function inventory(root,device,expected=null){
 const rootStat=safeDir(root,device),found=[],caseKeys=new Set();
 let count=0,total=0;
 function scan(parent,prefix=''){
  for(const name of fs.readdirSync(parent)){
   const rel=prefix?prefix+'/'+name:name;
   if(!nameOk(rel)||++count>MAX_FILES||caseKeys.has(folded(rel)))unsafe();caseKeys.add(folded(rel));
   const p=path.join(parent,name),st=stat(p);
   if(!st||st.isSymbolicLink()||String(st.dev)!==device)unsafe();
   if(st.isDirectory()){
    safeDir(p,device);if(expected&&expected.get(rel)?.kind!=='dir')unsafe();
    found.push({rel,kind:'dir',proof:entryDigest(rel,'dir',st),identity:ident(st)});scan(p,rel);
   }else if(st.isFile()){
    if(st.nlink!==1n||st.size>BigInt(MAX_FILE)||st.size<0n)unsafe();
    const size=Number(st.size);total+=size;if(total>MAX_BYTES)unsafe();
    const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    let content;
    try{
     const before=fs.fstatSync(fd,{bigint:true});if(!before.isFile()||before.nlink!==1n||!sameIdentity(before,ident(st))||before.size!==st.size)unsafe();
     content=fs.readFileSync(fd);
     const after=fs.fstatSync(fd,{bigint:true});if(!sameIdentity(after,ident(st))||after.size!==st.size||after.mtimeNs!==before.mtimeNs||content.length!==size)unsafe();
    }finally{fs.closeSync(fd);}
    const hash=sha(content),wanted=expected&&expected.get(rel);if(expected&&(!wanted||wanted.kind!=='file'||wanted.size!==size||wanted.sha256!==hash))unsafe();
    found.push({rel,kind:'file',proof:entryDigest(rel,'file',st,hash),identity:ident(st),size,hash,mtime:st.mtimeNs,ctime:st.ctimeNs});
   }else unsafe();
  }
 }
 scan(root);if(expected&&expected.size!==found.length)unsafe();
 return {root:ident(rootStat),found,total};
}
function expectedTree(db,w){
 const revs=rows(db,'SELECT id,number,storage_dir,manifest_json,size_bytes FROM work_revisions WHERE work_id=? ORDER BY number LIMIT ?',[w.id,MAX_REVS+1]);
 if(revs.length>MAX_REVS||(!revs.length&&w.current_revision_id!==null)||(revs.length&&!revs.some(r=>r.id===w.current_revision_id)))unsafe();
 const wanted=new Map(),foldedKeys=new Set();
 const put=(rel,value)=>{
  if(wanted.has(rel)){if(wanted.get(rel).kind!=='dir'||value.kind!=='dir')unsafe();return;}
  if(!nameOk(rel)||foldedKeys.has(folded(rel))||wanted.size>=MAX_FILES)unsafe();foldedKeys.add(folded(rel));wanted.set(rel,value);
 };
 for(const rev of revs){
  if(!positive(rev.number)||rev.storage_dir!=='works/'+w.id+'/r'+rev.number||typeof rev.manifest_json!=='string'||rev.manifest_json.length>200000)unsafe();
  const dir='r'+rev.number;if(wanted.has(dir))unsafe();put(dir,{kind:'dir'});
  let manifest;try{manifest=JSON.parse(rev.manifest_json);}catch{unsafe();}
  if(!Array.isArray(manifest)||!manifest.length||manifest.length>80)unsafe();
  let bytes=0;
  for(const m of manifest){
   if(!m||typeof m!=='object'||!nameOk(m.path)||!Number.isSafeInteger(m.size)||m.size<0||m.size>MAX_FILE||typeof m.sha256!=='string'||!/^[a-f0-9]{64}$/.test(m.sha256))unsafe();
   const rel=dir+'/'+m.path,parts=rel.split('/');for(let i=1;i<parts.length;i++)put(parts.slice(0,i).join('/'),{kind:'dir'});
   put(rel,{kind:'file',size:m.size,sha256:m.sha256});bytes+=m.size;
  }
  if(bytes!==rev.size_bytes||bytes>24*1024*1024)unsafe();
 }
 return wanted;
}
export function draftHistoryReason(db,w,{proof=true}={}){
 if(w.status!=='draft'||w.published_revision_id!=null||w.published_at!=null||w.takedown_reason)return 'published_history';
 if(w.class_id!=null||w.meeting_id!=null)return 'classroom_history';
 if(row(db,"SELECT 1 ok FROM permission_audit_logs WHERE target_type='work' AND target_id=? AND action IN ('work.publish','work.unpublish','work.takedown','work.restore','work.classroom.create') LIMIT 1",[w.id]))return 'published_history';
 if(row(db,'SELECT 1 ok FROM assignment_submissions WHERE work_id=? OR work_revision_id IN (SELECT id FROM work_revisions WHERE work_id=?) LIMIT 1',[w.id,w.id]))return 'assignment_history';
 if(row(db,'SELECT 1 ok FROM public_work_shares WHERE work_id=? OR revision_id IN (SELECT id FROM work_revisions WHERE work_id=?) LIMIT 1',[w.id,w.id]))return 'public_share_history';
 if(row(db,'SELECT 1 ok FROM hackathon_submissions WHERE work_id=? LIMIT 1',[w.id]))return 'hackathon_history';
 if(row(db,'SELECT 1 ok FROM lesson_examples WHERE work_id=? LIMIT 1',[w.id]))return 'lesson_example_history';
 if(proof&&w.privacy_draft_proof!==1)return 'legacy_unverified';
 return null;
}
export function draftFingerprint(db,w){
 const revisions=rows(db,'SELECT id,number,manifest_json,storage_dir,size_bytes FROM work_revisions WHERE work_id=? ORDER BY id LIMIT ?',[w.id,MAX_REVS+1]);
 const kvc=row(db,'SELECT COUNT(*) n,COALESCE(SUM(length(CAST(value_json AS BLOB))),0) bytes FROM cloud_kv WHERE work_id=?',[w.id]);
 if(revisions.length>MAX_REVS||kvc.n>1000||kvc.bytes>8*1024*1024)return null;
 const kv=rows(db,'SELECT key,updated_at,value_json FROM cloud_kv WHERE work_id=? ORDER BY key LIMIT 1001',[w.id]);
 // Bounded transient bytes; only a domain-separated digest is retained.
 if(revisions.some(r=>typeof r.manifest_json!=='string'||r.manifest_json.length>200000)||kv.reduce((n,v)=>n+String(v.value_json||'').length,0)>8*1024*1024)return null;
 return authRateDigest('privacy-draft-state',[w,revisions,kv]);
}
function rootAndWork(cloud,id){
 if(!positive(id))unsafe();const root=baseRoot(cloud),parent=path.join(root.p,'works'),p=path.join(parent,String(id));
 if(stat(parent))safeDir(parent,root.device);else if(stat(p))unsafe();
 return {...root,parent,source:p};
}
export function preflightDraft(db,cloud,w){
 const tree=expectedTree(db,w);let base;
 try{base=rootAndWork(cloud,w.id);
  if(!stat(base.source)){if(tree.size)unsafe();return {root:null,proofs:[]};}
  const result=inventory(base.source,base.device,tree);
  return {root:result.root,proofs:result.found.map(x=>x.proof).sort()};
 }catch(e){throw e instanceof UnsafeStorage?e:new UnsafeStorage('storage_unverified');}
}
function cleanupState(db,job,state,reason=null){
 updateRow(db,'privacy_work_cleanups',job.id,{state,retained_reason:reason,updated_at:stamp()});return row(db,'SELECT * FROM privacy_work_cleanups WHERE id=?',[job.id]);
}
// DB commit has already removed the proven draft metadata and created this
// immutable, private, retryable inventory receipt. Never traverse supplied
// paths or remove unverified bytes.
export function prepareDraftCleanup(db,cloud,request,w){
 const proof=preflightDraft(db,cloud,w),id=insertRow(db,'privacy_work_cleanups',{request_id:request.id,org_id:w.org_id,student_id:w.user_id,work_id:w.id,root_dev:proof.root?.dev??null,root_ino:proof.root?.ino??null,
  proof_json:JSON.stringify(proof.proofs),state:proof.root?'pending':'done',created_at:stamp(),updated_at:stamp()});
 // Every known evidence reference was rechecked by our caller, inside this
 // same write transaction, before deleting just this draft's owned metadata.
 run(db,'DELETE FROM cloud_kv WHERE work_id=?',[w.id]);run(db,'DELETE FROM work_revisions WHERE work_id=?',[w.id]);run(db,'DELETE FROM works WHERE id=?',[w.id]);
 return id;
}
function assertNoReappearedEvidence(db,job){
 if(row(db,'SELECT 1 ok FROM works WHERE id=?',[job.work_id])||row(db,'SELECT 1 ok FROM work_revisions WHERE work_id=?',[job.work_id])||
 row(db,'SELECT 1 ok FROM assignment_submissions WHERE work_id=?',[job.work_id])||row(db,'SELECT 1 ok FROM public_work_shares WHERE work_id=?',[job.work_id])||
 row(db,'SELECT 1 ok FROM hackathon_submissions WHERE work_id=?',[job.work_id])||row(db,'SELECT 1 ok FROM lesson_examples WHERE work_id=?',[job.work_id])||
 row(db,"SELECT 1 ok FROM permission_audit_logs WHERE target_type='work' AND target_id=? AND action IN('work.publish','work.unpublish','work.takedown','work.restore') LIMIT 1",[job.work_id]))unsafe();
}
function quarantineRoot(base){
 const dir=path.join(base.p,'.privacy-quarantine');
 try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const st=safeDir(dir,base.device);
 if(process.platform!=='win32'&&(st.mode&0o077n||typeof process.getuid==='function'&&st.uid!==BigInt(process.getuid())))unsafe();
 return dir;
}
function verifyInventory(p,base,job,{subset=false}={}){
 const expected=JSON.parse(job.proof_json);
 if(!Array.isArray(expected)||expected.length>MAX_FILES||expected.some(x=>typeof x!=='string'||!/^[a-f0-9]{64}$/.test(x))||new Set(expected).size!==expected.length)unsafe();
 const actual=inventory(p,base.device),known=new Set(expected);
 if(!sameIdentity(stat(p),{dev:job.root_dev,ino:job.root_ino})||actual.found.some(f=>!known.has(f.proof))||(!subset&&actual.found.length!==known.size))unsafe();
 return actual;
}
function safeRemove(quarantine,base,job){
 // Entries are removed individually. No recursive rm(), no symlink or hardlink
 // following, and every remaining entry is checked against the committed
 // hashed inventory before retry. Private same-UID directory + SQLite lock.
 const plan=verifyInventory(quarantine,base,job,{subset:true});
 const ordered=plan.found.sort((a,b)=>b.rel.split('/').length-a.rel.split('/').length||(a.kind==='file'?-1:1));
 for(const entry of ordered){
  safeDir(quarantine,base.device);
  if(!sameIdentity(stat(quarantine),{dev:job.root_dev,ino:job.root_ino}))unsafe();
  const p=steps(quarantine,entry.rel),st=stat(p);if(!sameIdentity(st,entry.identity)||st.isSymbolicLink()||String(st.dev)!==base.device)unsafe();
  if(entry.kind==='file'){
   if(!st.isFile()||st.nlink!==1n||Number(st.size)!==entry.size||st.mtimeNs!==entry.mtime||st.ctimeNs!==entry.ctime)unsafe();fs.unlinkSync(p);
  }else{if(!st.isDirectory())unsafe();fs.rmdirSync(p);}
 }
 if(!sameIdentity(stat(quarantine),{dev:job.root_dev,ino:job.root_ino}))unsafe();
 fs.rmdirSync(quarantine);
}
export function runDraftCleanup(db,cloud,jobId){
 const load=()=>row(db,'SELECT * FROM privacy_work_cleanups WHERE id=?',[jobId]);
 let job=load();if(!job||['done','retained'].includes(job.state))return job;
 // POSIX private same-filesystem quarantine only. Unsafe Windows or network
 // path semantics are retained/manual rather than pretending physical cleanup.
 if(process.platform==='win32')return tx(db,()=>cleanupState(db,load(),'retained','storage_unverified'));
 job=tx(db,()=>{
  const j=load();if(j.state!=='pending')return j;
  try{
   assertNoReappearedEvidence(db,j);
   const base=rootAndWork(cloud,j.work_id),q=path.join(quarantineRoot(base),'work-'+j.id);
   const source=stat(base.source),dest=stat(q);
   if(source&&dest||!source&&!dest)unsafe();
   if(source){verifyInventory(base.source,base,j);fs.renameSync(base.source,q);}
   verifyInventory(q,base,j);
   return cleanupState(db,j,'quarantined');
  }catch(e){return cleanupState(db,j,e instanceof UnsafeStorage||e instanceof SyntaxError?'retained':'pending',e instanceof UnsafeStorage||e instanceof SyntaxError?'storage_unverified':'storage_cleanup_retry');}
 });
 if(job.state!=='quarantined')return job;
 return tx(db,()=>{
  const j=load();if(j.state!=='quarantined')return j;
  try{
   assertNoReappearedEvidence(db,j);const base=rootAndWork(cloud,j.work_id),q=path.join(quarantineRoot(base),'work-'+j.id);
   if(stat(base.source))unsafe();
   // On crash after removing the quarantined root but before marking done,
   // neither known managed location exists and the original metadata is gone.
   if(stat(q))safeRemove(q,base,j);
   return cleanupState(db,j,'done');
  }catch(e){return cleanupState(db,j,e instanceof UnsafeStorage||e instanceof SyntaxError?'retained':'quarantined',e instanceof UnsafeStorage||e instanceof SyntaxError?'storage_unverified':'storage_cleanup_retry');}
 });
}
