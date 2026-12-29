// Dated academic operations. Legacy weekly class schedule and live meetings
// remain separate; joining a meeting is evidence only, never attendance/charge.
import {row,rows,run,insertRow,updateRow} from './db.js';
import {HttpError} from './crud.js';
import {identityError,auditAction} from './permissions.js';
import {authRateDigest} from './auth.js';
import {normalizeAccountExpiry,accountExpiryError} from './account-expiry.js';
import {orgServiceError} from './org-service-window.js';

export const MAX_ROSTER=500;
const MAX_DAY=90*86400000,MAX_FUTURE=366*86400000;
export const ACADEMIC_STATUSES=['scheduled','cancelled','attendance_confirmed','settled'];
export const ATTENDANCE=['present','late','absent','excused'];
const ACTIVE_LEAVE=['pending','approved','needs_review'];
export const stamp=()=>new Date(Date.now()).toISOString();
export const positive=n=>Number.isSafeInteger(n)&&n>0;
export const bad=()=>new HttpError(400,'教务请求参数无效','invalid_academic_request');
export const forbidden=()=>new HttpError(403,'无权操作该教务记录','forbidden');
export const conflict=(code,message)=>new HttpError(409,message,code);
const missing=()=>new HttpError(404,'教务记录不存在','not_found');
const isAdmin=req=>req.user.role==='org_admin';
const isStudent=req=>req.user.role==='student';
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export function bodyShape(b,allowed,required=allowed){
 if(!plain(b)||Object.keys(b).some(k=>!allowed.includes(k))||required.some(k=>!Object.hasOwn(b,k)))throw bad();
}
export function confirmed(b){if(b.confirm!==true)throw bad();}
export function plainText(value,{required=false,max=200}={}){
 if(value===undefined||value===null){if(required)throw bad();return '';}
 if(typeof value!=='string'||value.length>max||Buffer.byteLength(value,'utf8')>max*4||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value))throw bad();
 const text=value.trim();if(required&&!text)throw bad();return text;
}
export function queryInt(value,def,min,max){
 if(value===undefined)return def;
 if(typeof value!=='string'||!/^\d{1,12}$/.test(value))throw bad();
 const n=Number(value);if(!Number.isSafeInteger(n)||n<min||n>max)throw bad();return n;
}
export function pageArgs(q={}){
 const page=queryInt(q.page,1,1,1000000),page_size=queryInt(q.page_size,20,1,100);
 return {page,page_size,offset:(page-1)*page_size};
}
export function queryFields(q,keys){if(!plain(q)||Object.keys(q).some(k=>!keys.includes(k)))throw bad();}
export function instant(value){
 try{const normalized=normalizeAccountExpiry(value);if(!normalized)throw bad();return normalized;}catch{throw bad();}
}
export function range(q){
 const from=instant(q.from),to=instant(q.to),diff=Date.parse(to)-Date.parse(from);
 if(diff<=0||diff>MAX_DAY)throw bad();return {from,to};
}
export function actorCurrent(db,req){
 const u=row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);
 if(!u||u.role!==req.user.role||u.org_id!==req.user.org_id||u.token_version!==req.auth.tv||u.must_change_password!==0||identityError(db,u)||req.auth.exp<=Math.floor(Date.now()/1000))throw new HttpError(401,'账号登录状态已变更','session_revoked');
 return u;
}
function snapshotOrg(db,orgId){
 const org=row(db,'SELECT * FROM orgs WHERE id=?',[orgId]);if(!org||org.status!=='active')throw forbidden();return org;
}
function interval(db,orgId,startRaw,endRaw){
 const start_at=instant(startRaw),end_at=instant(endRaw),a=Date.parse(start_at),b=Date.parse(end_at),now=Date.now();
 if(a%60000||b%60000||b-a<15*60000||b-a>480*60000||a<now||b>now+MAX_FUTURE)throw new HttpError(400,'排课须在未来一年内，起止整分钟、15至480分钟','invalid_schedule_interval');
 const org=snapshotOrg(db,orgId),issue=orgServiceError(org,a)||orgServiceError(org,b-1);
 if(issue)throw conflict(issue.code,issue.message);
 return {start_at,end_at};
}
function room(value){
 const text=plainText(value,{max:80});
 const room_label=text.normalize('NFKC').replace(/\s+/gu,' ').trim();
 if(room_label.length>80)throw bad();
 return {room_label,room_key:room_label.toLowerCase()};
}
function sessionClass(db,orgId,id,active=true){
 if(!positive(id))throw bad();
 const c=row(db,'SELECT * FROM classes WHERE id=? AND org_id=?',[id,orgId]);if(!c)throw missing();
 if(active&&c.status!=='active')throw conflict('class_archived','班级已归档，不能安排新课');return c;
}
function instructor(db,c,id){
 if(!positive(id)||c.teacher_id!==id)throw new HttpError(400,'授课老师须为当前班级老师','invalid_teacher');
 const t=row(db,"SELECT * FROM users WHERE id=? AND org_id=? AND role IN ('teacher','org_admin') AND status='active'",[id,c.org_id]);
 if(!t||identityError(db,t))throw new HttpError(400,'授课老师不可用','invalid_teacher');
 return t;
}
function visibleLesson(db,orgId,id){
 if(id===undefined||id===null)return null;
 if(!positive(id))throw bad();
 const lesson=row(db,`SELECT l.id,l.title FROM lessons l JOIN course_series c ON c.id=l.series_id
  WHERE l.id=? AND l.status='published' AND c.status='published' AND
  (c.source='official' OR (c.source='school' AND c.org_id=?) OR (c.source IN ('school','plaza') AND c.plaza_status='approved'))`,[id,orgId]);
 if(!lesson)throw new HttpError(403,'课时不可用或不属于本机构','course_unavailable');return lesson;
}
function activeClassRoster(db,c,ids=null){
 let list=rows(db,`SELECT u.id AS student_id,u.name AS student_name FROM class_members cm JOIN users u
 ON u.id=cm.user_id AND u.org_id=? AND u.role='student' AND u.status='active'
 WHERE cm.class_id=? ORDER BY u.id LIMIT ${MAX_ROSTER+1}`,[c.org_id,c.id]);
 if(list.length>MAX_ROSTER)throw conflict('academic_roster_limit','班级学员过多，超出一次排课上限');
 if(ids!==null){
  if(!Array.isArray(ids)||ids.length<1||ids.length>MAX_ROSTER||ids.some(x=>!positive(x))||new Set(ids).size!==ids.length)throw bad();
  const all=new Map(list.map(s=>[s.student_id,s]));list=ids.map(x=>all.get(x));
  if(list.some(x=>!x))throw new HttpError(400,'所选学员非本机构本班有效学员','invalid_student');
  list.sort((a,b)=>a.student_id-b.student_id);
 }
 if(!list.length)throw conflict('empty_roster','班级暂无有效学员，请先添加人员');
 return list;
}
export function rosterRows(db,s){
 return rows(db,'SELECT student_id,student_name,status,note,joined_at FROM academic_roster WHERE session_id=? AND org_id=? ORDER BY student_id',[s.id,s.org_id]);
}
function assertNoOverlap(db,orgId,s,roster,ignore=0){
 const params=[orgId,ignore,s.end_at,s.start_at],over=rows(db,`SELECT id,class_id,teacher_id,room_key
 FROM academic_sessions WHERE org_id=? AND id<>? AND status<>'cancelled' AND start_at<? AND end_at>? ORDER BY id LIMIT 501`,params);
 if(over.length>500)throw conflict('schedule_conflict','该时段排课过多，请缩小范围');
 const conflictRow=over.find(x=>x.class_id===s.class_id||x.teacher_id===s.teacher_id||(s.room_key&&x.room_key===s.room_key));
 if(conflictRow)throw conflict('schedule_conflict','该时段存在班级、教师或教室冲突');
 const studentIds=new Set(roster.map(x=>x.student_id));
 if(over.length){
  const matches=rows(db,`SELECT ar.student_id FROM academic_roster ar JOIN academic_sessions ap ON ap.id=ar.session_id AND ap.org_id=ar.org_id
   WHERE ap.org_id=? AND ap.id<>? AND ap.status<>'cancelled' AND ap.start_at<? AND ap.end_at>? AND ar.student_id IN (${roster.map(()=>'?').join(',')}) LIMIT 1`,[...params,...studentIds]);
  if(matches.length)throw conflict('schedule_conflict','该时段存在学员排课冲突');
 }
}
export function sessionFor(db,req,id){
 if(!positive(id))throw bad();const s=row(db,'SELECT * FROM academic_sessions WHERE id=? AND org_id=?',[id,req.user.org_id]);if(!s)throw missing();
 if(isAdmin(req))return s;
 if(req.user.role==='teacher'){
  const c=row(db,'SELECT teacher_id FROM classes WHERE id=? AND org_id=?',[s.class_id,s.org_id]);
  if(s.teacher_id!==req.user.id||c?.teacher_id!==req.user.id)throw forbidden();return s;
 }
 if(isStudent(req)&&row(db,'SELECT 1 ok FROM academic_roster WHERE session_id=? AND org_id=? AND student_id=?',[s.id,s.org_id,req.user.id]))return s;
 throw forbidden();
}
function revision(s,value){
 if(!positive(value))throw bad();if(value!==s.revision)throw conflict('stale_revision','教务记录已变更，请刷新后重试');
}
function scheduled(s){if(s.status!=='scheduled')throw conflict('invalid_state','当前排课状态不允许修改');}
function unlinked(s){if(s.meeting_id!=null)throw conflict('meeting_linked','已关联实际课堂，不允许改动排课计划');}
function currentLeave(db,sid,uid){
 return row(db,'SELECT * FROM academic_leaves WHERE session_id=? AND student_id=? ORDER BY id DESC LIMIT 1',[sid,uid])||null;
}
function makeupEligible(db,s,r){
 if(s.kind!=='regular'||!['attendance_confirmed','settled'].includes(s.status)||!['absent','excused'].includes(r.status))return false;
 const c=row(db,"SELECT * FROM classes WHERE id=? AND org_id=? AND status='active'",[s.class_id,s.org_id]);
 if(!c||!row(db,"SELECT 1 ok FROM class_members cm JOIN users u ON u.id=cm.user_id AND u.org_id=? AND u.role='student' AND u.status='active' WHERE cm.class_id=? AND cm.user_id=?",[s.org_id,s.class_id,r.student_id]))return false;
 try{instructor(db,c,c.teacher_id);visibleLesson(db,s.org_id,s.lesson_id);}catch{return false;}
 return !row(db,"SELECT 1 ok FROM academic_lesson_ledger WHERE org_id=? AND student_id=? AND (session_id=? OR source_session_id=?) AND kind='consume'",[s.org_id,r.student_id,s.id,s.id])&&
  !row(db,"SELECT 1 ok FROM academic_sessions WHERE org_id=? AND source_session_id=? AND makeup_student_id=? AND status IN ('scheduled','attendance_confirmed')",[s.org_id,s.id,r.student_id]);
}
function makeupState(db,s,r){
 if(s.kind==='makeup'){if(s.status==='settled'&&['present','late'].includes(r.status))return 'fulfilled';return ['cancelled','settled'].includes(s.status)?'none':'scheduled';}
 if(row(db,"SELECT 1 ok FROM academic_lesson_ledger WHERE org_id=? AND source_session_id=? AND student_id=? AND kind='consume'",[s.org_id,s.id,r.student_id]))return 'fulfilled';
 if(row(db,"SELECT 1 ok FROM academic_sessions WHERE org_id=? AND source_session_id=? AND makeup_student_id=? AND status IN ('scheduled','attendance_confirmed')",[s.org_id,s.id,r.student_id]))return 'scheduled';
 return 'none';
}
function joinedSignal(db,s,r){
 if(s.status==='attendance_confirmed'||s.status==='settled')return r.joined_at;
 if(s.meeting_id===null)return null;
 return row(db,'SELECT joined_at FROM meeting_members WHERE meeting_id=? AND user_id=?',[s.meeting_id,r.student_id])?.joined_at??null;
}
function meetingEnded(db,s){
 if(s.meeting_id===null)return true;
 return row(db,'SELECT state FROM meetings WHERE id=? AND org_id=? AND class_id=?',[s.meeting_id,s.org_id,s.class_id])?.state==='ended';
}
export function sessionDto(db,req,s,{detail=false}={}){
 let roster=rosterRows(db,s);if(isStudent(req))roster=roster.filter(x=>x.student_id===req.user.id);
 const counts={assigned:roster.length,pending:0,present:0,late:0,absent:0,excused:0};for(const r of roster)counts[r.status]++;
 const current=s.status==='scheduled',admin=isAdmin(req),staff=!isStudent(req),future=Date.parse(s.start_at)>Date.now();
 const canLeave=isStudent(req)&&current&&future&&roster.length===1&&!ACTIVE_LEAVE.includes(currentLeave(db,s.id,req.user.id)?.status);
 const canConfirm=staff&&current&&Date.parse(s.end_at)<=Date.now()&&meetingEnded(db,s)&&!row(db,"SELECT 1 ok FROM academic_leaves WHERE session_id=? AND status IN ('pending','needs_review') LIMIT 1",[s.id]);
 const dto={id:s.id,class_id:s.class_id,class_name:s.class_name,teacher_id:s.teacher_id,teacher_name:s.teacher_name,lesson_id:s.lesson_id,lesson_title:s.lesson_title,
  start_at:s.start_at,end_at:s.end_at,room_label:s.room_label,lesson_units:s.lesson_units,kind:s.kind,source_session_id:s.source_session_id,status:s.status,revision:s.revision,
  meeting_id:s.meeting_id,created_at:s.created_at,updated_at:s.updated_at,confirmed_at:s.confirmed_at,settled_at:s.settled_at,counts,
  can_reschedule:admin&&current&&s.meeting_id===null,can_cancel:admin&&current&&s.meeting_id===null,
  can_update_roster:admin&&current&&future&&s.kind==='regular'&&s.meeting_id===null&&!row(db,'SELECT 1 ok FROM academic_leaves WHERE session_id=? LIMIT 1',[s.id]),
  can_link_meeting:staff&&current&&s.meeting_id===null&&s.lesson_id!==null,can_confirm_attendance:canConfirm,
  can_settle:admin&&s.status==='attendance_confirmed',can_request_leave:canLeave};
 if(detail){
  dto.roster=roster.map(r=>{
   const l=currentLeave(db,s.id,r.student_id);
   return {...r,joined_at:joinedSignal(db,s,r),leave_status:l?.status??null,makeup_state:makeupState(db,s,r),can_makeup:admin&&makeupEligible(db,s,r)};
  });
  const onlySafe=isStudent(req)?" AND action IN ('schedule','reschedule','cancel','link_meeting','attendance_confirm','settle','makeup_schedule')":'';
  dto.history_total=row(db,'SELECT COUNT(*) n FROM academic_session_events WHERE session_id=? AND org_id=?'+onlySafe,[s.id,s.org_id]).n;
  dto.history=rows(db,'SELECT id,actor_role,action,reason,detail_json,created_at FROM academic_session_events WHERE session_id=? AND org_id=?'+onlySafe+' ORDER BY id DESC LIMIT 1000',[s.id,s.org_id]).map(e=>{
   if(isStudent(req))return {id:e.id,action:e.action,created_at:e.created_at};
   const detail=JSON.parse(e.detail_json);
   // Leave reasons/previous review remarks are private to the applicant and
   // organization manager, not visible in an instructor's shared history.
   if(!isAdmin(req)&&e.action.startsWith('leave_'))delete detail.previous_review_reason;
   return {id:e.id,actor_role:e.actor_role,action:e.action,reason:e.reason,detail,created_at:e.created_at};
  });
 }
 return dto;
}
export function scopeClause(req,alias='s'){
 const where=[alias+'.org_id=?'],params=[req.user.org_id];
 if(req.user.role==='teacher'){
  where.push(alias+'.teacher_id=? AND EXISTS(SELECT 1 FROM classes c WHERE c.id='+alias+'.class_id AND c.org_id='+alias+'.org_id AND c.teacher_id=?)');params.push(req.user.id,req.user.id);
 }else if(isStudent(req)){
  where.push('EXISTS(SELECT 1 FROM academic_roster ar WHERE ar.session_id='+alias+'.id AND ar.org_id='+alias+'.org_id AND ar.student_id=?)');params.push(req.user.id);
 }
 return {where,params};
}
export function listSessions(db,req){
 const q=req.query;queryFields(q,['from','to','class_id','status','page','page_size']);
 const {from,to}=range(q),{page,page_size,offset}=pageArgs(q),{where,params}=scopeClause(req);
 where.push('s.start_at<? AND s.end_at>?');params.push(to,from);
 if(q.class_id!==undefined){where.push('s.class_id=?');params.push(queryInt(q.class_id,null,1,Number.MAX_SAFE_INTEGER));}
 if(q.status!==undefined&&q.status!=='all'){if(!ACADEMIC_STATUSES.includes(q.status))throw bad();where.push('s.status=?');params.push(q.status);}
 const sql=' FROM academic_sessions s WHERE '+where.join(' AND ');
 return {data:rows(db,'SELECT s.*'+sql+' ORDER BY s.start_at,s.id LIMIT ? OFFSET ?',[...params,page_size,offset]).map(s=>sessionDto(db,req,s)),total:row(db,'SELECT COUNT(*) n'+sql,params).n,page,page_size};
}
function requestId(r){if(typeof r!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(r))throw bad();return r;}
export function replayRequest(db,req,operation,id,intent){
 const rid=requestId(id),hash=authRateDigest('academic-request',[operation,intent]);
 const existing=row(db,'SELECT ref_id,request_digest FROM academic_requests WHERE org_id=? AND actor_id=? AND operation=? AND request_id=?',[req.user.org_id,req.user.id,operation,rid]);
 if(existing&&existing.request_digest!==hash)throw conflict('idempotency_conflict','该请求编号已用于其他教务操作');
 return {rid,hash,ref:existing?.ref_id??null};
}
export function saveRequest(db,req,operation,receipt,ref){
 insertRow(db,'academic_requests',{org_id:req.user.org_id,actor_id:req.user.id,operation,request_id:receipt.rid,request_digest:receipt.hash,ref_id:ref,created_at:stamp()});
}
export function event(db,req,s,action,reason=null,detail={}){
 insertRow(db,'academic_session_events',{org_id:s.org_id,session_id:s.id,actor_id:req.user.id,actor_role:req.user.role,action,reason,detail_json:JSON.stringify(detail),created_at:stamp()});
 auditAction(db,req,{action:'academic.'+action,target_type:'academic_session',target_id:s.id,org_id:s.org_id,detail:{session_id:s.id}});
}
function getSession(db,id){return row(db,'SELECT * FROM academic_sessions WHERE id=?',[id]);}
function bump(db,s,changes={}){
 updateRow(db,'academic_sessions',s.id,{...changes,revision:s.revision+1,updated_at:stamp()});return getSession(db,s.id);
}
function scheduleSnapshot(s){return {start_at:s.start_at,end_at:s.end_at,teacher_id:s.teacher_id,teacher_name:s.teacher_name,room_label:s.room_label,revision:s.revision};}
function insertSession(db,req,c,t,l,when,r,units,roster,{source=null,makeupStudent=null,lessonTitle=null}={}){
 const id=insertRow(db,'academic_sessions',{org_id:c.org_id,class_id:c.id,class_name:c.name,teacher_id:t.id,teacher_name:t.name,lesson_id:l?.id??null,lesson_title:lessonTitle??l?.title??null,
  ...when,...r,lesson_units:units,kind:source===null?'regular':'makeup',source_session_id:source,makeup_student_id:makeupStudent,status:'scheduled',revision:1,created_by:req.user.id,created_at:stamp(),updated_at:stamp()});
 for(const u of roster)insertRow(db,'academic_roster',{session_id:id,org_id:c.org_id,student_id:u.student_id,student_name:u.student_name});
 return getSession(db,id);
}
export function createSession(db,req,b){
 bodyShape(b,['request_id','class_id','lesson_id','teacher_id','start_at','end_at','room_label','lesson_units','confirm'],['request_id','class_id','teacher_id','start_at','end_at','lesson_units','confirm']);confirmed(b);
 if(!positive(b.class_id)||!positive(b.teacher_id)||!positive(b.lesson_units)||b.lesson_units>100)throw bad();
 const intent={class_id:b.class_id,teacher_id:b.teacher_id,lesson_id:b.lesson_id??null,start_at:instant(b.start_at),end_at:instant(b.end_at),...room(b.room_label),lesson_units:b.lesson_units};
 const receipt=replayRequest(db,req,'session.create',b.request_id,intent);
 if(receipt.ref)return {replay:true,data:sessionDto(db,req,sessionFor(db,req,receipt.ref),{detail:true})};
 const c=sessionClass(db,req.user.org_id,b.class_id),t=instructor(db,c,b.teacher_id),l=visibleLesson(db,c.org_id,b.lesson_id),when=interval(db,c.org_id,b.start_at,b.end_at),r=room(b.room_label),roster=activeClassRoster(db,c);
 assertNoOverlap(db,c.org_id,{class_id:c.id,teacher_id:t.id,...when,...r},roster);
 const s=insertSession(db,req,c,t,l,when,r,b.lesson_units,roster);event(db,req,s,'schedule',null,{...scheduleSnapshot(s),assigned:roster.length});saveRequest(db,req,'session.create',receipt,s.id);
 return {replay:false,data:sessionDto(db,req,s,{detail:true})};
}
export function reschedule(db,req,s,b){
 bodyShape(b,['revision','start_at','end_at','teacher_id','room_label','reason','confirm'],['revision','start_at','end_at','reason','confirm']);confirmed(b);revision(s,b.revision);scheduled(s);unlinked(s);
 const reason=plainText(b.reason,{required:true}),c=sessionClass(db,s.org_id,s.class_id),t=instructor(db,c,b.teacher_id??s.teacher_id),when=interval(db,s.org_id,b.start_at,b.end_at),r=Object.hasOwn(b,'room_label')?room(b.room_label):{room_label:s.room_label,room_key:s.room_key},roster=rosterRows(db,s);
 assertNoOverlap(db,s.org_id,{class_id:s.class_id,teacher_id:t.id,...when,...r},roster,s.id);
 const dateChanged=s.start_at!==when.start_at||s.end_at!==when.end_at;
 const next=bump(db,s,{...when,...r,teacher_id:t.id,teacher_name:t.name});
 if(dateChanged){
  // Old requests/decisions refer to an earlier scheduled date. Keep the old
  // status in immutable events, require a new independent review.
  for(const l of rows(db,"SELECT * FROM academic_leaves WHERE session_id=? AND status IN ('pending','approved')",[s.id])){
   updateRow(db,'academic_leaves',l.id,{status:'needs_review',revision:l.revision+1});
   event(db,req,next,'leave_needs_review',null,{leave_id:l.id,previous_status:l.status,previous_reviewed_at:l.reviewed_at});
  }
 }
 event(db,req,next,'reschedule',reason,{previous:scheduleSnapshot(s),current:scheduleSnapshot(next)});
 return sessionDto(db,req,next,{detail:true});
}
export function cancelSession(db,req,s,b){
 bodyShape(b,['revision','reason','confirm']);confirmed(b);revision(s,b.revision);scheduled(s);unlinked(s);
 const reason=plainText(b.reason,{required:true}),next=bump(db,s,{status:'cancelled'});event(db,req,next,'cancel',reason,{previous:scheduleSnapshot(s)});
 return sessionDto(db,req,next,{detail:true});
}
export function changeRoster(db,req,s,b){
 bodyShape(b,['revision','student_ids','confirm']);confirmed(b);revision(s,b.revision);scheduled(s);unlinked(s);
 if(s.kind!=='regular'||Date.parse(s.start_at)<=Date.now()||row(db,'SELECT 1 ok FROM academic_leaves WHERE session_id=? LIMIT 1',[s.id]))throw conflict('invalid_state','当前名单已冻结，不能修改');
 const roster=activeClassRoster(db,sessionClass(db,s.org_id,s.class_id),b.student_ids),old=rosterRows(db,s);
 assertNoOverlap(db,s.org_id,s,roster,s.id);
 run(db,'DELETE FROM academic_roster WHERE session_id=? AND org_id=?',[s.id,s.org_id]);
 for(const r of roster)insertRow(db,'academic_roster',{session_id:s.id,org_id:s.org_id,...r});
 const next=bump(db,s);event(db,req,next,'roster',null,{previous_students:old.map(x=>({student_id:x.student_id,student_name:x.student_name})),students:roster});
 return sessionDto(db,req,next,{detail:true});
}
function oldMeetingMs(value){
 try{const v=typeof value==='string'&&/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)?value.replace(' ','T')+'Z':value;return Date.parse(instant(v));}catch{return NaN;}
}
export function linkMeeting(db,req,s,b){
 bodyShape(b,['revision','meeting_id','confirm']);confirmed(b);revision(s,b.revision);scheduled(s);unlinked(s);
 if(!positive(b.meeting_id)||s.lesson_id===null)throw bad();
 const m=row(db,'SELECT * FROM meetings WHERE id=? AND org_id=? AND class_id=? AND lesson_id=?',[b.meeting_id,s.org_id,s.class_id,s.lesson_id]);
 const opener=m&&row(db,"SELECT id,role FROM users WHERE id=? AND org_id=?",[m.opened_by,s.org_id]);
 const actualStart=oldMeetingMs(m?.started_at);
 if(!m||!opener||!['live','ended'].includes(m.state)||(!isAdmin(req)&&m.opened_by!==req.user.id)||(m.opened_by!==s.teacher_id&&opener.role!=='org_admin')||
   !Number.isFinite(actualStart)||actualStart<Date.parse(s.start_at)-30*60000||actualStart>=Date.parse(s.end_at)||
   m.state==='ended'&&(!Number.isFinite(oldMeetingMs(m.ended_at))||oldMeetingMs(m.ended_at)<=Date.parse(s.start_at)))
  throw conflict('invalid_meeting','实际课堂与该排课的班级、课时、老师或时间不匹配');
 if(row(db,'SELECT id FROM academic_sessions WHERE meeting_id=?',[m.id]))throw conflict('meeting_linked','该实际课堂已关联其他排课');
 const next=bump(db,s,{meeting_id:m.id});event(db,req,next,'link_meeting',null,{meeting_id:m.id});
 return sessionDto(db,req,next,{detail:true});
}
function leaveFor(db,req,id){
 if(!positive(id))throw bad();const l=row(db,'SELECT * FROM academic_leaves WHERE id=? AND org_id=?',[id,req.user.org_id]);if(!l)throw missing();
 if(!isAdmin(req)&&!(isStudent(req)&&l.student_id===req.user.id))throw forbidden();return l;
}
function leaveDto(db,req,l){
 const s=row(db,'SELECT status,start_at,end_at FROM academic_sessions WHERE id=? AND org_id=?',[l.session_id,l.org_id]),pending=ACTIVE_LEAVE.includes(l.status);
 return {id:l.id,session_id:l.session_id,student_id:l.student_id,student_name:l.student_name,reason:l.reason,status:l.status,revision:l.revision,
  requested_at:l.requested_at,reviewed_at:l.reviewed_at,review_reason:l.review_reason,session_status:s?.status??null,
  can_review:isAdmin(req)&&s?.status==='scheduled'&&['pending','needs_review','approved'].includes(l.status),
  can_withdraw:isStudent(req)&&s?.status==='scheduled'&&Date.parse(s.start_at)>Date.now()&&['pending','needs_review'].includes(l.status)};
}
export function listLeaves(db,req){
 const q=req.query;queryFields(q,['session_id','status','page','page_size']);
 const {page,page_size,offset}=pageArgs(q),where=['org_id=?'],params=[req.user.org_id];
 if(isStudent(req)){where.push('student_id=?');params.push(req.user.id);}
 if(q.session_id!==undefined){where.push('session_id=?');params.push(queryInt(q.session_id,null,1,Number.MAX_SAFE_INTEGER));}
 if(q.status!==undefined&&q.status!=='all'){if(!['pending','approved','rejected','withdrawn','needs_review'].includes(q.status))throw bad();where.push('status=?');params.push(q.status);}
 const sql=' FROM academic_leaves WHERE '+where.join(' AND ');
 return {data:rows(db,'SELECT *'+sql+' ORDER BY id DESC LIMIT ? OFFSET ?',[...params,page_size,offset]).map(l=>leaveDto(db,req,l)),total:row(db,'SELECT COUNT(*) n'+sql,params).n,page,page_size};
}
export function createLeave(db,req,s,b){
 bodyShape(b,['request_id','reason','confirm'],['request_id','confirm']);confirmed(b);
 const reason=plainText(b.reason),receipt=replayRequest(db,req,'leave.create',b.request_id,{session_id:s.id,reason});
 if(receipt.ref)return {replay:true,data:leaveDto(db,req,leaveFor(db,req,receipt.ref))};
 scheduled(s);if(Date.parse(s.start_at)<=Date.now())throw conflict('invalid_state','课程已开始，不能在线提交请假');
 const r=rosterRows(db,s).find(r=>r.student_id===req.user.id);if(!r)throw forbidden();
 if(ACTIVE_LEAVE.includes(currentLeave(db,s.id,r.student_id)?.status))throw conflict('leave_already_exists','已有请假申请，请等待复核');
 if(row(db,'SELECT COUNT(*) n FROM academic_leaves WHERE session_id=? AND student_id=?',[s.id,r.student_id]).n>=10)throw conflict('leave_request_limit','该课请假记录已达十次上限，请联系机构管理员');
 const id=insertRow(db,'academic_leaves',{org_id:s.org_id,session_id:s.id,student_id:r.student_id,student_name:r.student_name,reason,status:'pending',revision:1,requested_at:stamp()});
 const next=bump(db,s);event(db,req,next,'leave_request',null,{leave_id:id});saveRequest(db,req,'leave.create',receipt,id);
 return {replay:false,data:leaveDto(db,req,leaveFor(db,req,id))};
}
export function reviewLeave(db,req,id,b){
 bodyShape(b,['revision','decision','reason','confirm'],['revision','decision','confirm']);confirmed(b);
 if(!['approved','rejected'].includes(b.decision))throw bad();const l=leaveFor(db,req,id);revision(l,b.revision);
 const s=sessionFor(db,req,l.session_id);scheduled(s);
 if(!['pending','needs_review','approved'].includes(l.status)||l.status===b.decision)throw conflict('invalid_state','请假已处理或不可复核');
 const reason=plainText(b.reason,{required:l.status==='approved'&&b.decision==='rejected'});
 updateRow(db,'academic_leaves',l.id,{status:b.decision,revision:l.revision+1,reviewed_at:stamp(),reviewed_by:req.user.id,review_reason:reason||null});
 const next=bump(db,s);event(db,req,next,'leave_review',null,{leave_id:l.id,previous_status:l.status,status:b.decision,previous_review_reason:l.review_reason,previous_reviewed_at:l.reviewed_at});
 return leaveDto(db,req,leaveFor(db,req,l.id));
}
export function withdrawLeave(db,req,id,b){
 bodyShape(b,['revision','confirm']);confirmed(b);const l=leaveFor(db,req,id);revision(l,b.revision);
 const s=sessionFor(db,req,l.session_id);scheduled(s);
 if(!['pending','needs_review'].includes(l.status)||Date.parse(s.start_at)<=Date.now())throw conflict('invalid_state','请假当前不能撤回');
 updateRow(db,'academic_leaves',l.id,{status:'withdrawn',revision:l.revision+1});
 const next=bump(db,s);event(db,req,next,'leave_withdraw',null,{leave_id:l.id,previous_status:l.status});
 return leaveDto(db,req,leaveFor(db,req,l.id));
}
export function confirmAttendance(db,req,s,b){
 bodyShape(b,['revision','rows','confirm']);confirmed(b);revision(s,b.revision);scheduled(s);
 if(Date.parse(s.end_at)>Date.now())throw conflict('session_not_ended','排课尚未结束，不能确认考勤');
 if(!meetingEnded(db,s))throw conflict('meeting_not_ended','关联实际课堂尚未结束');
 const roster=rosterRows(db,s);
 if(!Array.isArray(b.rows)||b.rows.length!==roster.length||b.rows.length<1||b.rows.length>MAX_ROSTER)throw new HttpError(400,'请完整确认冻结名单的每位学员','invalid_attendance_roster');
 const wanted=new Map(roster.map(r=>[r.student_id,r])),prepared=[];
 for(const v of b.rows){
  try{bodyShape(v,['student_id','status','note'],['student_id','status']);}catch{throw new HttpError(400,'考勤行无效','invalid_attendance_roster');}
  const r=wanted.get(v.student_id);if(!r||!ATTENDANCE.includes(v.status))throw new HttpError(400,'学员重复或不属于冻结名单','invalid_attendance_roster');
  wanted.delete(v.student_id);
  const leave=currentLeave(db,s.id,r.student_id);
  if(['pending','needs_review'].includes(leave?.status))throw conflict('leave_pending','仍有待复核请假，不能确认考勤');
  if((leave?.status==='approved')!==(v.status==='excused'))throw conflict('leave_attendance_conflict','已批准请假应记为请假，其他学员不能直接记请假');
  prepared.push({r,status:v.status,note:plainText(v.note),joined_at:joinedSignal(db,s,r)});
 }
 for(const p of prepared)run(db,'UPDATE academic_roster SET status=?,note=?,joined_at=? WHERE session_id=? AND org_id=? AND student_id=?',[p.status,p.note,p.joined_at,s.id,s.org_id,p.r.student_id]);
 const next=bump(db,s,{status:'attendance_confirmed',confirmed_by:req.user.id,confirmed_at:stamp()});
 event(db,req,next,'attendance_confirm',null,{count:prepared.length});
 return sessionDto(db,req,next,{detail:true});
}
export function createMakeup(db,req,source,b){
 bodyShape(b,['student_id','start_at','end_at','teacher_id','room_label','request_id','confirm'],['student_id','start_at','end_at','request_id','confirm']);confirmed(b);
 if(!positive(b.student_id)||b.teacher_id!==undefined&&!positive(b.teacher_id))throw bad();
 const intent={source:source.id,student_id:b.student_id,teacher_id:b.teacher_id??null,start_at:instant(b.start_at),end_at:instant(b.end_at),room_label:Object.hasOwn(b,'room_label')?room(b.room_label).room_label:null};
 const receipt=replayRequest(db,req,'session.makeup',b.request_id,intent);
 if(receipt.ref)return {replay:true,data:sessionDto(db,req,sessionFor(db,req,receipt.ref),{detail:true})};
 const r=rosterRows(db,source).find(x=>x.student_id===b.student_id);
 if(!r||!makeupEligible(db,source,r))throw conflict('makeup_unavailable','该学员没有可补的未收费缺席课时，或已有安排/完成记录');
 const c=sessionClass(db,source.org_id,source.class_id),t=instructor(db,c,b.teacher_id??c.teacher_id),roster=activeClassRoster(db,c,[r.student_id]);
 const when=interval(db,source.org_id,b.start_at,b.end_at),roomInfo=Object.hasOwn(b,'room_label')?room(b.room_label):{room_label:source.room_label,room_key:source.room_key};
 const l=visibleLesson(db,source.org_id,source.lesson_id);
 assertNoOverlap(db,source.org_id,{class_id:c.id,teacher_id:t.id,...when,...roomInfo},roster);
 const next=insertSession(db,req,c,t,l,when,roomInfo,source.lesson_units,roster,{source:source.id,makeupStudent:r.student_id,lessonTitle:source.lesson_title});
 event(db,req,next,'makeup_schedule',null,{source_session_id:source.id,student_id:r.student_id});saveRequest(db,req,'session.makeup',receipt,next.id);
 return {replay:false,data:sessionDto(db,req,next,{detail:true})};
}
