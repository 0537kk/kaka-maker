import {row,rows,run,tx,insertRow,updateRow} from './db.js';
import {HttpError} from './crud.js';
import {identityError,auditAction} from './permissions.js';
import {authRateDigest} from './auth.js';
import {draftHistoryReason,draftFingerprint,prepareDraftCleanup,runDraftCleanup,isUnverifiedStorage} from './privacy-storage.js';
export const PRIVACY_STATUSES=['pending','processing','completed','partial','rejected','withdrawn'];
const MAX_TARGETS=20,MAX_REQUESTS_DAY=20;
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const positive=x=>Number.isSafeInteger(x)&&x>0;
const stamp=()=>new Date(Date.now()).toISOString();
const bad=()=>new HttpError(400,'隐私请求参数无效','invalid_privacy_request');
const denied=()=>new HttpError(403,'无权访问该隐私请求','forbidden');
const missing=()=>new HttpError(404,'隐私请求或本人选定作品不存在','not_found');
const stale=()=>new HttpError(409,'隐私请求状态已变化，请刷新','stale_revision');
const inactive=()=>new HttpError(409,'当前隐私请求状态不允许该操作','invalid_state');
const duplicate=()=>new HttpError(409,'该请求编号已用于其他隐私操作','idempotency_conflict');
function exact(b,allowed,required=allowed){if(!plain(b)||Object.keys(b).some(k=>!allowed.includes(k))||required.some(k=>!Object.hasOwn(b,k)))throw bad();}
function rid(value){if(typeof value!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(value))throw bad();return value;}
function id(value){if(typeof value==='string'&&/^[1-9]\d{0,14}$/.test(value))value=Number(value);if(!positive(value))throw bad();return value;}
function qs(q,allowed){if(!plain(q)||Object.keys(q).some(k=>!allowed.includes(k)))throw bad();}
export function assertPrivacyActor(db,req,role){
 const u=row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);
 if(!u||u.role!==role||u.org_id!==req.user.org_id||u.token_version!==req.auth.tv||u.must_change_password!==0||identityError(db,u)||req.auth.exp<=Math.floor(Date.now()/1000)||req.auth.scope)throw denied();
 return u;
}
function scoped(db,req,raw){
 const q=row(db,'SELECT * FROM student_privacy_requests WHERE id=? AND org_id=?',[id(raw),req.user.org_id]);
 if(!q||req.user.role==='student'&&q.student_id!==req.user.id)throw missing();return q;
}
function checkRevision(q,v){if(!positive(v))throw bad();if(v!==q.revision)throw stale();}
function json(value){try{return JSON.parse(value);}catch{throw new HttpError(409,'隐私记录无法核对，请联系机构','privacy_record_invalid');}}
function audit(db,req,q,action,detail={}){auditAction(db,req,{action:'privacy.'+action,target_type:'privacy_request',target_id:q.id,org_id:q.org_id,detail:{kind:q.kind,status:q.status,...detail}});}
const reasons=new Set(['published_history','classroom_history','assignment_history','public_share_history','hackathon_history','lesson_example_history','legacy_unverified','draft_changed','draft_unavailable','storage_unverified','storage_cleanup_retry']);
function safeResults(result){
 const m=result.media,works=result.works??[];
 if(m!==undefined&&m!==null&&(!plain(m)||!Number.isSafeInteger(m.cleared)||m.cleared<0||!Number.isSafeInteger(m.already_absent)||m.already_absent<0)||!Array.isArray(works)||works.length>MAX_TARGETS||works.some(w=>!plain(w)||!positive(w.work_id)||!['deleted','retained','cleanup_pending'].includes(w.status)||w.retained_reason!==null&&!reasons.has(w.retained_reason)))
  throw new HttpError(409,'隐私处理记录无法核对，请联系机构','privacy_record_invalid');
 return {media:m?{cleared:m.cleared,already_absent:m.already_absent}:null,works:works.map(w=>({work_id:w.work_id,status:w.status,metadata_removed:w.metadata_removed===true,retained_reason:w.retained_reason}))};
}
function dto(db,req,q){
 const admin=req.user.role==='org_admin',owner=req.user.role==='student'&&q.student_id===req.user.id,targets=json(q.targets_json),results=json(q.results_json);
 const remaining=admin?!!row(db,"SELECT 1 ok FROM privacy_work_cleanups WHERE request_id=? AND state IN('pending','quarantined')",[q.id]):false;
 return {id:q.id,kind:q.kind,status:q.status,revision:q.revision,requested_at:q.requested_at,updated_at:q.updated_at,reviewed_at:q.reviewed_at,
  ...(admin?{student_id:q.student_id,student_name:q.student_name}:{}),
  targets:{expired_media:targets.expired_media===true,work_ids:(targets.works||[]).map(v=>v.work_id)},
  results:safeResults(results),reject_reason:['not_applicable','identity_unverified','manual_review_required'].includes(q.reject_reason)?q.reject_reason:null,
  can_process:admin&&(q.status==='pending'||q.kind==='delete'&&(q.status==='processing'||q.status==='partial'&&remaining)),
  can_withdraw:owner&&q.status==='pending',can_download:owner&&q.kind==='export'&&q.status==='completed'};
}
export function listPrivacy(db,req){
 qs(req.query,['status','page','page_size']);const status=req.query.status??'all';
 if(status!=='all'&&!PRIVACY_STATUSES.includes(status))throw bad();
 const page=req.query.page===undefined?1:id(req.query.page),page_size=req.query.page_size===undefined?20:id(req.query.page_size);
 if(page>1000000||page_size>100)throw bad();const clauses=['org_id=?'],args=[req.user.org_id];
 if(req.user.role==='student'){clauses.push('student_id=?');args.push(req.user.id);}
 if(status!=='all'){clauses.push('status=?');args.push(status);}
 const sql=' FROM student_privacy_requests WHERE '+clauses.join(' AND ');
 return {data:rows(db,'SELECT *'+sql+' ORDER BY id DESC LIMIT ? OFFSET ?',[...args,page_size,(page-1)*page_size]).map(q=>dto(db,req,q)),total:row(db,'SELECT COUNT(*) n'+sql,args).n,page,page_size};
}
export function getPrivacy(db,req,raw){qs(req.query,[]);return dto(db,req,scoped(db,req,raw));}
export function privacyCandidates(db,req){
 qs(req.query,[]);const all=rows(db,'SELECT * FROM works WHERE org_id=? AND user_id=? ORDER BY id DESC LIMIT 101',[req.user.org_id,req.user.id]);
 const total=row(db,'SELECT COUNT(*) n FROM works WHERE org_id=? AND user_id=?',[req.user.org_id,req.user.id]).n;
 return {data:all.slice(0,100).map(w=>{
  const reason=draftHistoryReason(db,w)||(!draftFingerprint(db,w)?'storage_unverified':null);
  return {work_id:w.id,title:String(w.title||'').slice(0,120),eligible:!reason,retained_reason:reason};
 }),total,truncated:total>100};
}
export function createPrivacy(db,req,b){
 qs(req.query,[]);exact(b,['kind','request_id','confirm','targets'],['kind','request_id','confirm']);
 if(!['export','delete'].includes(b.kind)||b.confirm!==true)throw bad();
 const key=rid(b.request_id);
 let targets={expired_media:false,work_ids:[]};
 if(b.kind==='delete'){
  exact(b.targets,['expired_media','work_ids']);
  if(typeof b.targets.expired_media!=='boolean'||!Array.isArray(b.targets.work_ids)||b.targets.work_ids.length>MAX_TARGETS||b.targets.work_ids.some(x=>!positive(x))||new Set(b.targets.work_ids).size!==b.targets.work_ids.length||
      !b.targets.expired_media&&!b.targets.work_ids.length)throw bad();
  targets={expired_media:b.targets.expired_media,work_ids:[...b.targets.work_ids].sort((a,b)=>a-b)};
 }else if(Object.hasOwn(b,'targets'))throw bad();
 const digest=authRateDigest('privacy-request',[b.kind,targets]);
 return tx(db,()=>{
  const owner=assertPrivacyActor(db,req,'student');
  const prior=row(db,'SELECT * FROM student_privacy_requests WHERE org_id=? AND student_id=? AND request_id=?',[owner.org_id,owner.id,key]);
  if(prior){if(prior.request_digest!==digest)throw duplicate();return {replay:true,data:dto(db,req,prior)};}
  if(row(db,'SELECT COUNT(*) n FROM student_privacy_requests WHERE org_id=? AND student_id=? AND requested_at>=?',[owner.org_id,owner.id,new Date(Date.now()-86400000).toISOString()]).n>=MAX_REQUESTS_DAY)throw new HttpError(429,'隐私请求过多，请稍后重试','privacy_request_limit');
  const works=targets.work_ids.map(work_id=>{
   const w=row(db,'SELECT * FROM works WHERE id=? AND org_id=? AND user_id=?',[work_id,owner.org_id,owner.id]);if(!w)throw missing();
   return {work_id,fingerprint:draftFingerprint(db,w)};
  });
  const time=stamp(),newId=insertRow(db,'student_privacy_requests',{org_id:owner.org_id,student_id:owner.id,student_name:String(owner.name||'').slice(0,120),kind:b.kind,request_id:key,request_digest:digest,
   targets_json:JSON.stringify({expired_media:targets.expired_media,works}),status:'pending',revision:1,requested_at:time,updated_at:time,results_json:'{}'});
  const q=scoped(db,req,newId);audit(db,req,q,'request',{target_count:works.length,expired_media:targets.expired_media});return {replay:false,data:dto(db,req,q)};
 });
}
export function withdrawPrivacy(db,req,raw,b){
 qs(req.query,[]);exact(b,['revision','confirm']);if(b.confirm!==true)throw bad();
 return tx(db,()=>{
  assertPrivacyActor(db,req,'student');const q=scoped(db,req,raw);checkRevision(q,b.revision);if(q.status!=='pending')throw inactive();
  updateRow(db,'student_privacy_requests',q.id,{status:'withdrawn',revision:q.revision+1,updated_at:stamp()});
  const next=scoped(db,req,q.id);audit(db,req,next,'withdraw');return dto(db,req,next);
 });
}
function mediaCleanup(db,q){
 const at=Date.now(),args=[q.org_id,q.student_id];
 const already_absent=row(db,"SELECT COUNT(*) n FROM student_media_reviews WHERE org_id=? AND student_id=? AND status IN('rejected','expired','retired') AND payload IS NULL",args).n;
 // Never modify accepted/generating jobs, consumed media receipts or live
 // approved/pending payloads. Status/expiry proof is enforced by their own table.
 const cleared=run(db,"UPDATE student_media_reviews SET status='expired',payload=NULL,revision=revision+1,updated_ms=? WHERE org_id=? AND student_id=? AND status IN('pending','approved') AND expires_ms<=? AND payload IS NOT NULL",[at,...args,at]).changes;
 return {cleared,already_absent};
}
function startDelete(db,cloud,req,q){
 const t=json(q.targets_json),result={media:t.expired_media?mediaCleanup(db,q):null,works:[]};
 for(const target of t.works){
  const w=row(db,'SELECT * FROM works WHERE org_id=? AND user_id=? AND id=?',[q.org_id,q.student_id,target.work_id]);
  let reason=!w?'draft_unavailable':draftHistoryReason(db,w);
  if(w&&!reason){const hash=draftFingerprint(db,w);if(!hash||hash!==target.fingerprint)reason='draft_changed';}
  if(!reason){
   // If manifest/path proof is invalid, preflight fails before any database
   // or file mutation and the original draft remains available.
   try{
    const jobId=prepareDraftCleanup(db,cloud,q,w),job=row(db,'SELECT state FROM privacy_work_cleanups WHERE id=?',[jobId]);
    result.works.push({work_id:w.id,status:job.state==='done'?'deleted':'cleanup_pending',metadata_removed:true,retained_reason:job.state==='done'?null:'storage_cleanup_retry'});continue;
   }catch(e){
    if(isUnverifiedStorage(e))reason='storage_unverified';
    else throw e;
   }
  }
  result.works.push({work_id:target.work_id,status:'retained',metadata_removed:false,retained_reason:reason});
 }
 updateRow(db,'student_privacy_requests',q.id,{status:'processing',revision:q.revision+1,updated_at:stamp(),reviewed_at:stamp(),reviewed_by:req.user.id,results_json:JSON.stringify(result)});
}
function finishDelete(db,cloud,req,qid){
 const jobs=rows(db,"SELECT id FROM privacy_work_cleanups WHERE request_id=? AND state IN('pending','quarantined')",[qid]);
 for(const job of jobs)runDraftCleanup(db,cloud,job.id);
 return tx(db,()=>{
  assertPrivacyActor(db,req,'org_admin');const q=scoped(db,req,qid);
  if(q.status!=='processing'&&q.status!=='partial')return dto(db,req,q);
  const result=json(q.results_json),byId=new Map(rows(db,'SELECT work_id,state,retained_reason FROM privacy_work_cleanups WHERE request_id=?',[qid]).map(j=>[j.work_id,j]));
  result.works=result.works.map(w=>{
   const j=byId.get(w.work_id);if(!j)return w;
   if(j.state==='done')return {work_id:w.work_id,status:'deleted',metadata_removed:true,retained_reason:null};
   if(j.state==='retained')return {work_id:w.work_id,status:'retained',metadata_removed:true,retained_reason:j.retained_reason||'storage_unverified'};
   return {work_id:w.work_id,status:'cleanup_pending',metadata_removed:true,retained_reason:j.retained_reason||'storage_cleanup_retry'};
  });
  const status=result.works.some(w=>w.status!=='deleted')?'partial':'completed';
  if(q.status!==status||JSON.stringify(result)!==q.results_json){
   updateRow(db,'student_privacy_requests',q.id,{status,revision:q.revision+1,updated_at:stamp(),results_json:JSON.stringify(result)});
   audit(db,req,scoped(db,req,q.id),'cleanup_result',{deleted:result.works.filter(x=>x.status==='deleted').length,retained:result.works.filter(x=>x.status==='retained').length,pending:result.works.filter(x=>x.status==='cleanup_pending').length,media_cleared:result.media?.cleared??0});
  }
  return dto(db,req,scoped(db,req,q.id));
 });
}
export function processPrivacy(db,cloud,req,raw,b){
 qs(req.query,[]);exact(b,['revision','request_id','decision','confirm','reason'],['revision','request_id','decision','confirm']);
 if(b.confirm!==true||!positive(b.revision)||!['approve','reject','retry'].includes(b.decision))throw bad();
 const key=rid(b.request_id),reason=b.reason??null;
 if(reason!==null&&(!['not_applicable','identity_unverified','manual_review_required'].includes(reason)||b.decision!=='reject'))throw bad();
 const qid=id(raw),digest=authRateDigest('privacy-action',[qid,b.revision,b.decision,reason]);
 const action=tx(db,()=>{
  assertPrivacyActor(db,req,'org_admin');const q=scoped(db,req,qid);
  const prior=row(db,'SELECT * FROM privacy_request_actions WHERE privacy_id=? AND actor_id=? AND request_id=?',[qid,req.user.id,key]);
  if(prior){if(prior.request_digest!==digest)throw duplicate();return {cleanup:q.kind==='delete'&&(q.status==='processing'||q.status==='partial'&&!!row(db,"SELECT 1 ok FROM privacy_work_cleanups WHERE request_id=? AND state IN('pending','quarantined')",[qid]))};}
  checkRevision(q,b.revision);
  if(b.decision==='retry'){
   if(q.kind!=='delete'||!['processing','partial'].includes(q.status)||q.status==='partial'&&!row(db,"SELECT 1 ok FROM privacy_work_cleanups WHERE request_id=? AND state IN('pending','quarantined')",[qid]))throw inactive();
   updateRow(db,'student_privacy_requests',q.id,{status:'processing',revision:q.revision+1,updated_at:stamp()});
  }else{
   if(q.status!=='pending')throw inactive();
   if(b.decision==='reject')updateRow(db,'student_privacy_requests',q.id,{status:'rejected',revision:q.revision+1,reviewed_at:stamp(),reviewed_by:req.user.id,updated_at:stamp(),reject_reason:reason});
   else if(q.kind==='export')updateRow(db,'student_privacy_requests',q.id,{status:'completed',revision:q.revision+1,reviewed_at:stamp(),reviewed_by:req.user.id,updated_at:stamp()});
   else startDelete(db,cloud,req,q);
  }
  insertRow(db,'privacy_request_actions',{privacy_id:qid,org_id:q.org_id,actor_id:req.user.id,request_id:key,request_digest:digest,decision:b.decision,created_at:stamp()});
  const next=scoped(db,req,qid);audit(db,req,next,b.decision);
  return {cleanup:b.decision!=='reject'&&q.kind==='delete'};
 });
 if(action.cleanup)return finishDelete(db,cloud,req,qid);
 return dto(db,req,scoped(db,req,qid));
}
export function checkedExportRequest(db,req,raw){
 const q=scoped(db,req,raw);
 if(req.user.role!=='student'||q.student_id!==req.user.id)throw denied();
 if(q.kind!=='export'||q.status!=='completed')throw new HttpError(409,'机构尚未确认此导出申请','privacy_export_not_ready');
 return q;
}
