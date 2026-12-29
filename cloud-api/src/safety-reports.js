// Private in-app safety reporting, separate from the ordinary global audit
// stream. The immutable scoped action history is the only individual record.
// No external delivery, attachments, agent calls or automatic escalation.
import crypto from 'node:crypto';
import {row,rows,run,tx,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {identityError,hasPermission} from './permissions.js';

const categories=new Set(['ai_safety','privacy','community','bullying','staff_behavior','classroom','technical','other']);
const states=new Set(['submitted','handling','replied','closed']);
const classCategories=new Set(['classroom','technical']),requestPattern=/^[A-Za-z0-9_-]{16,128}$/,DAY=86400000;
const err=(s,m,c)=>new HttpError(s,m,c),validId=v=>Number.isSafeInteger(v)&&v>0;
function check(ok,s,m,c){if(!ok)throw err(s,m,c);}
function missing(){throw err(404,'安全报告不存在或你无权访问','not_found');}
function invalidState(){throw err(409,'当前报告状态不允许此操作，请刷新','invalid_safety_report_state');}
function idValue(v){const n=Number(v);if(typeof v==='object'||typeof v==='boolean'||!/^[1-9]\d*$/.test(String(v))||!validId(n))missing();return n;}
function noQuery(req){check(!Object.keys(req.query||{}).length,400,'安全报告不接受额外参数','invalid_request');}
const iso=v=>new Date(v).toISOString();
function text(v,{required=false}={}){
 if(v===undefined&&!required)return '';
 check(typeof v==='string'&&v.length<=1000,400,'仅允许不超过500字的纯文本说明','invalid_safety_report_text');
 const s=v.replace(/\r\n/g,'\n').trim();
 check(s.length<=500&&(!required||s.length>0)&&!/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\p{Cs}]/u.test(s),400,'仅允许不超过500字的纯文本说明','invalid_safety_report_text');
 return s;
}
function label(s,fallback){return String(s??'').replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,'').trim().slice(0,120)||fallback;}
function body(b,allowed,required=allowed){
 check(b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(k=>allowed.includes(k))&&required.every(k=>Object.hasOwn(b,k)),400,'安全报告仅支持明确的固定字段','invalid_request');
}
function confirm(b){check(b.confirm===true,400,'须明确确认该处理操作对学生可见','safety_report_confirmation_required');}
function actor(db,req,kind){
 const previous=req.user,now=previous&&row(db,'SELECT id,role,org_id,status,name,token_version FROM users WHERE id=?',[previous.id]);
 check(now&&now.role===previous.role&&now.org_id===previous.org_id&&Number(now.token_version||0)===Number(previous.token_version||0)&&(!req.auth||req.auth.tv===Number(now.token_version||0)&&req.auth.exp>Math.floor(Date.now()/1000))&&!identityError(db,now),401,'登录状态已失效','session_revoked');
 const required=kind==='submit'&&now.role==='student'?'safety_report.create':kind==='summary'&&now.role==='platform_admin'?'safety_report.aggregate':
  kind==='read'&&now.role==='student'?'safety_report.read_own':['read','act'].includes(kind)&&now.role==='teacher'?'safety_report.review_class':
  ['read','act'].includes(kind)&&now.role==='org_admin'?'safety_report.review_org':null;
 check(required&&hasPermission(now,required)&&(!req.auth?.scope||kind==='submit'&&req.auth.scope==='meeting'&&now.role==='student'),403,'无权访问安全报告','forbidden');
 return now;
}
function readTx(db,fn){db.exec('BEGIN');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
function teacherCurrent(db,r){
 return r.audience==='org_and_class_teacher'&&r.teacher_access_revoked_ms===null&&!!row(db,`SELECT 1 ok FROM classes c JOIN class_members m ON m.class_id=c.id AND m.user_id=?
   JOIN users s ON s.id=m.user_id AND s.org_id=c.org_id AND s.role='student' AND s.status='active'
   JOIN users t ON t.id=c.teacher_id AND t.org_id=c.org_id AND t.role='teacher' AND t.status='active'
   JOIN orgs o ON o.id=c.org_id AND o.status='active'
   WHERE c.id=? AND c.org_id=? AND c.status='active' AND c.teacher_id=?`,[r.student_id,r.class_id,r.org_id,r.teacher_id]);
}
function scopeSql(a){
 if(a.role==='student')return {where:'r.org_id=? AND r.student_id=?',args:[a.org_id,a.id]};
 if(a.role==='org_admin')return {where:'r.org_id=?',args:[a.org_id]};
 if(a.role==='teacher')return {where:`r.org_id=? AND r.audience='org_and_class_teacher' AND r.category IN ('classroom','technical') AND r.teacher_id=? AND r.teacher_access_revoked_ms IS NULL
  AND EXISTS(SELECT 1 FROM classes c JOIN class_members cm ON cm.class_id=c.id AND cm.user_id=r.student_id
   JOIN users s ON s.id=cm.user_id AND s.org_id=c.org_id AND s.role='student' AND s.status='active'
   WHERE c.id=r.class_id AND c.org_id=r.org_id AND c.status='active' AND c.teacher_id=r.teacher_id)`,args:[a.org_id,a.id]};
 missing();
}
function load(db,a,id){
 const s=scopeSql(a),r=row(db,'SELECT r.* FROM safety_reports r WHERE r.id=? AND '+s.where,[idValue(id),...s.args]);
 if(!r||a.role==='teacher'&&!teacherCurrent(db,r))missing();return r;
}
function dto(db,a,r,{receipt=false}={}){
 const staff=['teacher','org_admin'].includes(a.role),open=r.status!=='closed';
 return {id:r.id,category:r.category,audience:r.audience,status:receipt?'submitted':r.status,revision:receipt?1:r.revision,
  created_at:iso(r.created_ms),updated_at:iso(receipt?r.created_ms:r.updated_ms),class_id:r.class_id,class_name:r.class_name,
  teacher_access_active:receipt?false:teacherCurrent(db,r),...(staff?{student_name:r.student_name,student_id:r.student_id}:{}),
  can_acknowledge:staff&&r.status==='submitted',can_reply:staff&&open,can_close:a.role==='org_admin'&&open};
}
function history(db,r){
 const actions=rows(db,'SELECT * FROM safety_report_actions WHERE report_id=? ORDER BY report_revision',[r.id]);
 // No guessed history after a malformed import or out-of-band corruption.
 check(actions.length===r.revision&&actions[0]?.action==='submit'&&actions[0].actor_role==='student'&&actions[0].actor_id===r.student_id,409,'安全报告处理记录不完整，请由机构人工核对','safety_report_integrity_failed');
 let previous=r.created_ms,state='submitted';
 for(let j=0;j<actions.length;j++){
  const a=actions[j];
  check(a.org_id===r.org_id&&a.report_revision===j+1&&a.created_ms>=previous&&validId(a.actor_id)&&
   (j===0?a.created_ms===r.created_ms&&a.message===null:
   (a.actor_role==='org_admin'||a.actor_role==='teacher'&&r.audience==='org_and_class_teacher'&&a.actor_id===r.teacher_id)&&state!=='closed'),409,'安全报告处理记录不一致，请由机构人工核对','safety_report_integrity_failed');
  if(j>0){
   if(a.action==='acknowledge'&&state==='submitted')state='handling';
   else if(a.action==='reply'&&typeof a.message==='string'&&a.message.trim())state='replied';
   else if(a.action==='close'&&a.actor_role==='org_admin')state='closed';
   else throw err(409,'安全报告处理记录不一致，请由机构人工核对','safety_report_integrity_failed');
  }
  previous=a.created_ms;
 }
 check(state===r.status&&previous===r.updated_ms,409,'安全报告当前状态与历史不一致，请由机构人工核对','safety_report_integrity_failed');
 return actions;
}
function detail(db,a,r){return {...dto(db,a,r),description:r.description,actions:history(db,r).map(x=>({id:x.id,actor_role:x.actor_role,action:x.action,message:x.message,created_at:iso(x.created_ms)}))};}
function receipt(db,a,r,req){
 // Classroom tokens may submit/retry, never obtain the later service history
 // or infer follow-up status via a repeated POST.
 return req.auth?.scope==='meeting'?dto(db,a,r,{receipt:true}):detail(db,a,r);
}
function classFor(db,a,id){
 if(id==null)return null;
 const c=row(db,`SELECT c.id,c.name,c.teacher_id,t.id AS eligible_teacher FROM classes c
   JOIN class_members cm ON cm.class_id=c.id AND cm.user_id=?
   LEFT JOIN users t ON t.id=c.teacher_id AND t.org_id=c.org_id AND t.role='teacher' AND t.status='active'
   WHERE c.id=? AND c.org_id=? AND c.status='active'`,[a.id,id,a.org_id]);
 check(c,403,'只能选择本人当前有效班级','report_class_forbidden');return c;
}
function submissionClass(db,a,b,req){
 if(req.auth?.scope==='meeting'){
  const m=row(db,`SELECT m.class_id FROM meetings m JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id AND c.status='active'
    JOIN meeting_members mm ON mm.meeting_id=m.id AND mm.user_id=?
    JOIN class_members cm ON cm.class_id=c.id AND cm.user_id=mm.user_id
    WHERE m.id=? AND m.org_id=? AND m.state='live'`,[a.id,req.auth.meeting_id,a.org_id]);
  check(m&&Number(m.class_id)===Number(req.auth.class_id),401,'课堂会话已结束或失效','session_revoked');
  if(b.class_id!=null)check(b.class_id===m.class_id,403,'只能提交当前已加入的课堂安全报告','report_class_forbidden');
  return m.class_id;
 }
 return b.class_id??null;
}
function paging(req){
 const q=req.query||{};check(Object.keys(q).every(k=>['page','page_size','status'].includes(k)),400,'仅允许分页和报告状态筛选','invalid_request');
 const num=(v,d,max)=>{if(v===undefined)return d;const n=Number(v);check(typeof v==='string'&&/^[1-9]\d*$/.test(v)&&validId(n),400,'分页参数不合法','invalid_request');return Math.min(n,max);};
 const page=num(q.page,1,1000000),size=num(q.page_size,20,100),status=q.status===undefined||q.status==='all'||q.status===''?null:q.status;
 check(status===null||states.has(status),400,'报告状态筛选不合法','invalid_request');
 return {page,page_size:size,offset:(page-1)*size,status};
}
export function createSafetyReportManager(db){
 return {
  submit(req,b){
   noQuery(req);body(b,['request_id','category','audience','class_id','description','confirm_share'],['request_id','category','audience','confirm_share']);
   check(typeof b.request_id==='string'&&requestPattern.test(b.request_id)&&categories.has(b.category)&&['org_only','org_and_class_teacher'].includes(b.audience)&&b.confirm_share===true&&
     (b.class_id===undefined||b.class_id===null||validId(b.class_id)),400,'请明确确认报告分类、共享范围及提交','invalid_safety_report_request');
   check(b.audience==='org_only'||classCategories.has(b.category),400,'此类敏感报告仅允许提交给机构管理员','invalid_safety_report_audience');
   const description=text(b.description),digest=crypto.createHash('sha256').update(b.request_id).digest('hex');
   return tx(db,()=>{
    const a=actor(db,req,'submit'),classId=submissionClass(db,a,b,req);
    const old=row(db,'SELECT * FROM safety_reports WHERE org_id=? AND student_id=? AND request_digest=?',[a.org_id,a.id,digest]);
    if(old){
     check(old.category===b.category&&old.audience===b.audience&&old.class_id===classId&&old.description===description,409,'同一提交编号已用于不同的安全报告','safety_report_request_conflict');
     return {fresh:false,data:receipt(db,a,old,req)};
    }
    const c=classFor(db,a,classId),teacherId=b.audience==='org_and_class_teacher'?c?.eligible_teacher:null;
    if(b.audience==='org_and_class_teacher')check(c&&validId(teacherId),400,'共享给任课教师需要当前有效的任教班级','invalid_safety_report_audience');
    const now=Date.now(),id=insertRow(db,'safety_reports',{org_id:a.org_id,student_id:a.id,student_name:label(a.name,'学生'),request_digest:digest,category:b.category,audience:b.audience,class_id:classId,class_name:c?label(c.name,'班级'):null,teacher_id:teacherId,description,status:'submitted',revision:1,created_ms:now,updated_ms:now});
    insertRow(db,'safety_report_actions',{report_id:id,org_id:a.org_id,actor_id:a.id,actor_role:'student',action:'submit',message:null,report_revision:1,created_ms:now});
    const r=row(db,'SELECT * FROM safety_reports WHERE id=?',[id]);return {fresh:true,data:receipt(db,a,r,req)};
   });
  },
  list(req){
   return readTx(db,()=>{
    const a=actor(db,req,'read'),p=paging(req),s=scopeSql(a),where=s.where+(p.status?' AND r.status=?':''),args=p.status?[...s.args,p.status]:s.args;
    // Lists deliberately avoid selecting descriptions or response bodies.
    const cols='r.id,r.org_id,r.student_id,r.student_name,r.category,r.audience,r.class_id,r.class_name,r.teacher_id,r.teacher_access_revoked_ms,r.status,r.revision,r.created_ms,r.updated_ms';
    const data=rows(db,'SELECT '+cols+' FROM safety_reports r WHERE '+where+' ORDER BY r.id DESC LIMIT ? OFFSET ?',[...args,p.page_size,p.offset]).map(r=>dto(db,a,r));
    return {data,total:row(db,'SELECT COUNT(*) n FROM safety_reports r WHERE '+where,args).n,page:p.page,page_size:p.page_size};
   });
  },
  get(req,id){return readTx(db,()=>{noQuery(req);const a=actor(db,req,'read'),r=load(db,a,id);return detail(db,a,r);});},
  act(req,id,b){
   noQuery(req);body(b,['revision','action','confirm','response'],['revision','action','confirm']);confirm(b);
   check(validId(b.revision)&&['acknowledge','reply','close'].includes(b.action),400,'报告处理动作或修订号不合法','invalid_request');
   const response=text(b.response,{required:b.action==='reply'});
   return tx(db,()=>{
    const a=actor(db,req,'act'),r=load(db,a,id);history(db,r);
    if(b.action==='close'&&a.role!=='org_admin')throw err(403,'仅机构管理员可以关闭安全报告','forbidden');
    check(b.revision===r.revision,409,'安全报告已更新，请刷新后重新确认','stale_revision');
    if(r.status==='closed'||(b.action==='acknowledge'&&r.status!=='submitted'))invalidState();
    const status=b.action==='acknowledge'?'handling':b.action==='reply'?'replied':'closed',next=r.revision+1,at=Math.max(Date.now(),r.updated_ms);
    check(run(db,'UPDATE safety_reports SET status=?,revision=?,updated_ms=? WHERE id=? AND org_id=? AND revision=? AND status=?',[status,next,at,r.id,r.org_id,r.revision,r.status]).changes===1,409,'安全报告已更新，请刷新后重新确认','stale_revision');
    insertRow(db,'safety_report_actions',{report_id:r.id,org_id:r.org_id,actor_id:a.id,actor_role:a.role,action:b.action,message:response||null,report_revision:next,created_ms:at});
    return detail(db,a,row(db,'SELECT * FROM safety_reports WHERE id=?',[r.id]));
   });
  },
  summary(req){
   return readTx(db,()=>{
    actor(db,req,'summary');const q=req.query||{};
    check(Object.keys(q).every(k=>k==='period_days')&&(q.period_days===undefined||['30','90'].includes(q.period_days)),400,'仅支持最近30或90天全平台匿名汇总','invalid_request');
    const days=Number(q.period_days)||30,end=Date.now(),start=end-days*DAY;
    const result=row(db,`SELECT COUNT(*) total,COALESCE(SUM(status='submitted'),0) submitted,COALESCE(SUM(status='handling'),0) handling,COALESCE(SUM(status='replied'),0) replied,COALESCE(SUM(status='closed'),0) closed FROM safety_reports WHERE created_ms BETWEEN ? AND ?`,[start,end]);
    return {period_days:days,period_start:iso(start),period_end:iso(end),total:result.total,counts:{submitted:result.submitted,handling:result.handling,replied:result.replied,closed:result.closed}};
   });
  }
 };
}
