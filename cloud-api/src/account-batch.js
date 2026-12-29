import crypto from 'node:crypto';
import {row,rows,run,tx,insertRow,updateRow,now} from './db.js';
import {HttpError} from './crud.js';
import {authRateDigest,hashPassword,validNewPassword} from './auth.js';
import {identityError,auditAction} from './permissions.js';
import {normalizeAccountExpiry} from './account-expiry.js';
import {retireAccountExpiryCredentials} from './account-expiry-records.js';
import {retireAuthTickets} from './auth-mfa.js';
import {assertAccountSeatChange,orgEntitlements} from './seat-entitlements.js';
import {orgServiceError} from './org-service-window.js';
import {ACCOUNT_SHEET_HEADERS,BATCH_MAX_ROWS,decodeAccountSheetBase64,parseAccountSheet} from './account-sheet.js';

const OP=Object.keys(ACCOUNT_SHEET_HEADERS),TTL=10*60*1000,MAX_RECEIPTS=50000;
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const error=(code,message,field)=>({code,message,field});
const bad=()=>new HttpError(400,'批量操作参数无效','invalid_batch_request');
const stale=()=>new HttpError(409,'预览已失效或数据已变更，请重新预览','preview_stale');
const conflict=()=>new HttpError(409,'该请求编号已用于其他批量操作','idempotency_conflict');
const weak=()=>new HttpError(400,'每个新账号必须明确提供不同且符合安全要求的临时密码','invalid_temporary_passwords');
function exact(obj,allowed,required){if(!plain(obj)||Object.keys(obj).some(k=>!allowed.includes(k))||required.some(k=>!Object.hasOwn(obj,k)))throw bad();}
const digest=(purpose,value)=>authRateDigest('account-batch-'+purpose,[value]);
function equal(a,b){return typeof a==='string'&&typeof b==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));}
function formula(s){return /^[\s\p{Cf}]*[=+\-@\u2212]/u.test(s)||/[\p{Cc}\p{Cs}\p{Cf}]/u.test(s);}
function safeName(s){return typeof s==='string'&&s.trim().length>=1&&s.trim().length<=120&&!formula(s)&&Buffer.byteLength(s,'utf8')<=480;}
export function checkOrg(db,req,raw,platform,{forQuery=false}={}){
 let id;
 if(platform){
  id=forQuery&&typeof raw==='string'&&/^[1-9][0-9]*$/.test(raw)?Number(raw):raw;
  if(!positive(id))throw bad();
 }else{
  if(raw!==undefined)throw bad();
  id=req.user.org_id;if(!positive(id))throw bad();
 }
 const org=row(db,'SELECT id,status,contract_start,contract_end,seats_teacher,seats_student FROM orgs WHERE id=?',[id]);
 if(!org)throw new HttpError(404,'机构不存在','not_found');
 return org;
}
export async function parseBatchRequest(body,{commit=false}={}){
 const allowed=['operation','org_id','format','file_base64','rows',...(commit?['preview_token','request_id','confirm','temporary_passwords']:[])];
 exact(body,allowed,['operation',...(commit?['preview_token','request_id','confirm']:[])]);
 const operation=body.operation;if(!OP.includes(operation))throw bad();const headers=ACCOUNT_SHEET_HEADERS[operation];
 const file=Object.hasOwn(body,'file_base64')||Object.hasOwn(body,'format'),json=Object.hasOwn(body,'rows');
 if(file===json)throw bad();
 let entries;
 if(file){
  if(!['csv','xlsx'].includes(body.format)||!Object.hasOwn(body,'file_base64'))throw bad();
  entries=await parseAccountSheet(decodeAccountSheetBase64(body.file_base64),body.format,operation);
 }else{
  if(!Array.isArray(body.rows)||!body.rows.length||body.rows.length>BATCH_MAX_ROWS)throw bad();
  entries=body.rows.map((v,i)=>{
   if(!plain(v))return {row:i+2,data:null};
   // Canonical field order. Unknown keys remain a row-level failure.
   return {row:i+2,data:Object.keys(v).some(k=>!headers.includes(k))?null:Object.fromEntries(headers.filter(k=>Object.hasOwn(v,k)).map(k=>[k,v[k]]))};
  });
 }
 if(!entries.length||entries.length>BATCH_MAX_ROWS)throw bad();
 return {operation,entries};
}
function basic(entry,op){
 const fields=ACCOUNT_SHEET_HEADERS[op],v=entry.data,errors=[],data={},summary={row:entry.row};
 if(!plain(v)||fields.some(k=>!Object.hasOwn(v,k)))return {row:entry.row,data,summary,errors:[error('invalid_row','行字段缺失或包含未支持字段','row')]};
 const issue=(c,m,f)=>errors.push(error(c,m,f));
 if(op==='create'){
  if(typeof v.phone!=='string'||!/^1[0-9]{10}$/.test(v.phone))issue('invalid_phone','手机号须为11位数字','phone');else summary.phone=data.phone=v.phone;
  if(!safeName(v.name))issue('invalid_name','姓名为空、过长或含不安全字符','name');else summary.name=data.name=v.name.trim();
  if(!['teacher','student'].includes(v.role))issue('invalid_role','仅支持教师或学员','role');else summary.role=data.role=v.role;
 }else{
  if(!positive(v.user_id))issue('invalid_account','账号编号不合法','user_id');else summary.account_id=data.user_id=v.user_id;
  if(op==='assign_class'){if(!positive(v.class_id))issue('invalid_class','班级编号不合法','class_id');else summary.class_id=data.class_id=v.class_id;}
 }
 if(op==='create'||op==='renew_account_expiry'){
  try{summary.account_expires_at=data.account_expires_at=normalizeAccountExpiry(v.account_expires_at);}
  catch{issue('account_expiry_invalid','有效期须为空或明确时区的有效 ISO 日期时间','account_expires_at');}
 }
 return {row:entry.row,data,summary,errors};
}
function statePart(user){
 return user?{id:user.id,org_id:user.org_id,name:user.name,phone:user.phone,role:user.role,status:user.status,account_expires_at:user.account_expires_at,token_version:user.token_version,must_change_password:user.must_change_password}:null;
}
export function planBatch(db,org,parsed){
 const op=parsed.operation,normalized=parsed.entries.map(e=>basic(e,op));
 const counts=orgEntitlements(db,org);
 const byKey=new Map(),state=[];
 for(const n of normalized){
  const v=n.data,key=op==='create'?v.phone:op==='assign_class'&&v.user_id&&v.class_id?v.user_id+':'+v.class_id:v.user_id;
  if(key!==undefined&&key!==null){
   if(!byKey.has(key))byKey.set(key,[]);byKey.get(key).push(n);
  }
 }
 for(const [key,group] of byKey)if(group.length>1)for(const n of group)n.errors.push(error(op==='create'?'duplicate_phone':'duplicate_row','表格中存在重复目标',op==='create'?'phone':'user_id'));
 // Platform may still remediate an inactive/expired institution (renew or
 // disable). Creation/assignment in a closed service window is fail-closed.
 const service=org.status!=='active'?{code:'org_disabled',message:'机构当前不可用'}:orgServiceError(org);
 for(const n of normalized){
  const v=n.data;
  if(op==='create'){
   const exists=v.phone?!!row(db,'SELECT 1 AS found FROM users WHERE phone=?',[v.phone]):false;
   state.push({row:n.row,exists});
   if(exists)n.errors.push(error('phone_taken','该手机号已存在','phone'));
   if(service)n.errors.push(error(service.code,service.message,'org_id'));
   n.status='ready';
  }else{
   // Never return another tenant or administrator's private identity.
   const user=positive(v.user_id)?row(db,"SELECT * FROM users WHERE id=? AND org_id=? AND role IN ('teacher','student')",[v.user_id,org.id]):null;
   n.user=user;const proof={row:n.row,user:statePart(user)};
   if(!user)n.errors.push(error('account_not_found','本机构教师或学员账号不存在','user_id'));
   else{
    n.summary.name=user.name;n.summary.role=user.role;
    if(!['active','disabled'].includes(user.status))n.errors.push(error('invalid_account_status','该账号状态不支持此操作','user_id'));
   }
   n.status='ready';
   if(op==='assign_class'){
    const c=positive(v.class_id)?row(db,'SELECT id,org_id,status,revision FROM classes WHERE id=? AND org_id=?',[v.class_id,org.id]):null;
    const member=c&&user?!!row(db,'SELECT 1 found FROM class_members WHERE class_id=? AND user_id=?',[c.id,user.id]):false;
    proof.class=c;proof.member=member;n.class=c;
    if(!c||c.status!=='active')n.errors.push(error('invalid_class','班级不存在或已归档','class_id'));
    if(user&&(user.role!=='student'||user.status!=='active'))n.errors.push(error('invalid_student','只能分配启用的学员账号','user_id'));
    if(service)n.errors.push(error(service.code,service.message,'org_id'));
    if(member)n.status='unchanged';
   }else if(op==='renew_account_expiry'&&user&&v.account_expires_at===user.account_expires_at)n.status='unchanged';
   else if(op==='disable'&&user?.status==='disabled')n.status='unchanged';
   state.push(proof);
  }
 }
 if(op==='create')for(const role of ['teacher','student']){
  const pending=normalized.filter(n=>n.data.role===role&&!n.errors.length);
  if(pending.length>counts[role].remaining)for(const n of pending)n.errors.push(error('seat_limit_reached','该角色整批所需席位不足，请调整后重新预览','role'));
 }
 for(const n of normalized)if(n.errors.length)n.status='error';
 const totals={ready:0,unchanged:0,error:0};for(const n of normalized)totals[n.status]++;
 // HMAC binds input, state, scope and authoritative result, but no raw private
 // data ever enters a persisted preview token.
 const fingerprint=digest('plan',{org,occupancy:{teacher:counts.teacher,student:counts.student},op,input:normalized.map(n=>({row:n.row,data:n.data,status:n.status,errors:n.errors})),state});
 return {normalized,fingerprint,valid:totals.error===0,total:normalized.length,counts:totals,rows:normalized.map(n=>({...n.summary,status:n.status,errors:n.errors}))};
}
function actor(db,req){
 const u=row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);
 if(!u||u.status!=='active'||u.role!==req.user.role||u.org_id!==req.user.org_id||u.token_version!==req.auth.tv||u.must_change_password!==0||identityError(db,u)||req.auth.exp<=Math.floor(Date.now()/1000))
  throw new HttpError(401,'登录状态已失效','session_revoked');
 return u;
}
function previewToken(user,org,parsed,plan,at){
 const body=Buffer.from(JSON.stringify({schema:1,uid:user.id,tv:user.token_version,org:org.id,operation:parsed.operation,fingerprint:plan.fingerprint,expires:at+TTL})).toString('base64url');
 return body+'.'+digest('preview',body);
}
function verifyPreview(raw,user,org,parsed,plan,at){
 if(typeof raw!=='string'||raw.length>1500)throw stale();
 const [body,sig,...rest]=raw.split('.');
 if(rest.length||!body||!sig||!equal(sig,digest('preview',body)))throw stale();
 let payload;try{payload=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));}catch{throw stale();}
 if(!payload||payload.schema!==1||payload.uid!==user.id||payload.tv!==user.token_version||payload.org!==org.id||payload.operation!==parsed.operation||
  payload.fingerprint!==plan.fingerprint||!Number.isSafeInteger(payload.expires)||payload.expires<=at||payload.expires>at+TTL||!plan.valid)throw stale();
}
export function previewBatch(db,req,parsed,platform){
 return tx(db,()=>{
  const u=actor(db,req),org=checkOrg(db,req,req.body.org_id,platform),plan=planBatch(db,org,parsed),at=Date.now();
  return {operation:parsed.operation,org_id:org.id,valid:plan.valid,total:plan.total,counts:plan.counts,rows:plan.rows,preview_token:plan.valid?previewToken(u,org,parsed,plan,at):null,expires_at:plan.valid?new Date(at+TTL).toISOString():null};
 });
}
function passwordsFor(body,parsed){
 if(parsed.operation!=='create'){if(Object.hasOwn(body,'temporary_passwords'))throw bad();return [];}
 const input=body.temporary_passwords;
 if(!Array.isArray(input)||input.length!==parsed.entries.length)throw weak();
 const passwords=new Map(),seen=new Set(),ids=new Set(parsed.entries.map(e=>e.row));
 for(const e of input){
  if(!plain(e)||Object.keys(e).length!==2||!ids.has(e.row)||passwords.has(e.row)||typeof e.password!=='string'||e.password.length<12||!validNewPassword(e.password)||seen.has(e.password))throw weak();
  seen.add(e.password);passwords.set(e.row,e.password);
 }
 return [...passwords].sort((a,b)=>a[0]-b[0]);
}
function receipt(db,actorId,requestId){return row(db,'SELECT * FROM account_batch_receipts WHERE actor_id=? AND request_id=?',[actorId,requestId]);}
export function commitBatch(db,req,parsed,platform){
 const body=req.body;
 if(body.confirm!==true||typeof body.request_id!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(body.request_id))throw bad();
 const passwords=passwordsFor(body,parsed);
 // All request bytes used to compute the keyed digest are discarded; the
 // receipt contains only immutable IDs/operation/counts and a keyed digest.
 return tx(db,()=>{
  const u=actor(db,req),org=checkOrg(db,req,body.org_id,platform);
  const requestDigest=digest('request',{operation:parsed.operation,org:org.id,entries:parsed.entries,passwords});
  const existing=receipt(db,u.id,body.request_id);
  if(existing){if(existing.org_id!==org.id||existing.request_digest!==requestDigest)throw conflict();return {replay:true,data:JSON.parse(existing.result_json)};}
  const plan=planBatch(db,org,parsed);verifyPreview(body.preview_token,u,org,parsed,plan,Date.now());
  if(row(db,'SELECT COUNT(*) n FROM account_batch_receipts').n>=MAX_RECEIPTS)throw new HttpError(503,'批量请求记录已达安全上限，请联系维护人员','batch_receipt_limit');
  const pw=new Map(passwords);
  const counts={created:0,updated:0,unchanged:0},results=[];
  const affectedClasses=new Set();
  const batch=insertRow(db,'account_batch_receipts',{actor_id:u.id,org_id:org.id,request_id:body.request_id,request_digest:requestDigest,operation:parsed.operation,result_json:'{}',created_at:now()});
  for(const n of plan.normalized){
   const v=n.data;let id=n.user?.id,status='unchanged';
   if(n.status==='ready'){
    if(parsed.operation==='create'){
     const candidate={phone:v.phone,name:v.name,role:v.role,org_id:org.id,status:'active',account_expires_at:v.account_expires_at,password_hash:hashPassword(pw.get(n.row)),must_change_password:1,created_at:now()};
     assertAccountSeatChange(db,null,candidate);
     id=insertRow(db,'users',candidate);status='created';
     auditAction(db,req,{action:'account.create',target_type:'user',target_id:id,org_id:org.id,detail:{role:v.role,status:'active',batch_id:batch}});
    }else if(parsed.operation==='assign_class'){
     if(run(db,'INSERT OR IGNORE INTO class_members(class_id,user_id,joined_at) VALUES(?,?,?)',[n.class.id,id,now()]).changes!==1)throw stale();
     affectedClasses.add(n.class.id);status='updated';
     auditAction(db,req,{action:'class.member.add',target_type:'class',target_id:n.class.id,org_id:org.id,detail:{student_id:id,batch_id:batch}});
    }else{
     const after={...n.user,...(parsed.operation==='disable'?{status:'disabled'}:{account_expires_at:v.account_expires_at})};
     const changes=parsed.operation==='disable'?{status:'disabled'}:{account_expires_at:v.account_expires_at};
     updateRow(db,'users',id,{...changes,token_version:n.user.token_version+1});
     retireAuthTickets(db,id);
     // Existing schema triggers permanently retire public shares and guardian
     // authorization on a status mutation, exactly as for single-account CRUD.
     const retired=retireAccountExpiryCredentials(db,n.user,after,u.id);
     status='updated';auditAction(db,req,{action:'account.update',target_type:'user',target_id:id,org_id:org.id,detail:{batch_id:batch,status:after.status,role:after.role,...retired}});
    }
   }
   counts[status]++;results.push({row:n.row,account_id:id,status});
  }
  for(const id of affectedClasses)run(db,'UPDATE classes SET revision=revision+1,updated_at=? WHERE id=?',[now(),id]);
  const result={batch_id:batch,operation:parsed.operation,org_id:org.id,total:plan.total,counts,rows:results};
  updateRow(db,'account_batch_receipts',batch,{result_json:JSON.stringify(result)});
  auditAction(db,req,{action:'account.batch.'+parsed.operation,target_type:'account_batch',target_id:batch,org_id:org.id,detail:{...counts,total:plan.total}});
  return {replay:false,data:result};
 });
}
