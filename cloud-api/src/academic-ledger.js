// Separate integer lesson-credit accounting, not money or AI points. All
// mutation functions are called inside the route's single SQLite transaction.
import {row,rows,insertRow,updateRow} from './db.js';
import {HttpError} from './crud.js';
import {auditAction} from './permissions.js';
import {stamp,positive,bad,forbidden,conflict,bodyShape,confirmed,plainText,queryFields,queryInt,pageArgs,range,scopeClause,
 rosterRows,sessionFor,sessionDto,replayRequest,saveRequest,event,ATTENDANCE} from './academic-scheduling.js';
const MAX_BALANCE=1000000000;
function currentBalance(db,orgId,studentId){
 const total=row(db,'SELECT COALESCE(SUM(units_signed),0) balance FROM academic_lesson_ledger WHERE org_id=? AND student_id=?',[orgId,studentId]).balance;
 const latest=row(db,'SELECT balance_after FROM academic_lesson_ledger WHERE org_id=? AND student_id=? ORDER BY id DESC LIMIT 1',[orgId,studentId]);
 if(!Number.isSafeInteger(total)||total<0||total>MAX_BALANCE||latest&&latest.balance_after!==total)throw conflict('lesson_ledger_invalid','课时额度账本状态异常，请联系维护人员');
 return total;
}
function entryDto(r){
 return {id:r.id,student_id:r.student_id,student_name:r.student_name,kind:r.kind,units_signed:r.units_signed,balance_after:r.balance_after,session_id:r.session_id,reason:r.reason,created_at:r.created_at};
}
export function grantLessonCredits(db,req,b){
 bodyShape(b,['student_id','units','reason','request_id','confirm']);confirmed(b);
 if(!positive(b.student_id)||!positive(b.units)||b.units>1000000)throw bad();
 const reason=plainText(b.reason,{required:true}),receipt=replayRequest(db,req,'ledger.grant',b.request_id,{student_id:b.student_id,units:b.units,reason});
 if(receipt.ref){
  const l=row(db,'SELECT * FROM academic_lesson_ledger WHERE org_id=? AND id=? AND kind=?',[req.user.org_id,receipt.ref,'grant']);
  if(!l)throw conflict('lesson_ledger_invalid','历史课时额度记录不可核对');return {replay:true,data:entryDto(l)};
 }
 const student=row(db,"SELECT id,name FROM users WHERE id=? AND org_id=? AND role='student' AND status='active'",[b.student_id,req.user.org_id]);
 if(!student)throw new HttpError(404,'本机构有效学员不存在','not_found');
 const balance=currentBalance(db,req.user.org_id,student.id)+b.units;
 if(!Number.isSafeInteger(balance)||balance>MAX_BALANCE)throw conflict('lesson_credit_limit','学员课时额度超过安全上限');
 const id=insertRow(db,'academic_lesson_ledger',{org_id:req.user.org_id,student_id:student.id,student_name:student.name,actor_id:req.user.id,kind:'grant',units_signed:b.units,balance_after:balance,reason,created_at:stamp()});
 auditAction(db,req,{action:'academic.credit.grant',target_type:'academic_lesson_ledger',target_id:id,detail:{student_id:student.id,units:b.units}});
 saveRequest(db,req,'ledger.grant',receipt,id);
 return {replay:false,data:entryDto(row(db,'SELECT * FROM academic_lesson_ledger WHERE id=?',[id]))};
}
export function listLedger(db,req){
 const q=req.query;queryFields(q,['student_id','page','page_size']);const {page,page_size,offset}=pageArgs(q);
 const orgId=req.user.org_id;let uid;
 if(req.user.role==='student'){
  uid=req.user.id;if(q.student_id!==undefined&&queryInt(q.student_id,null,1,Number.MAX_SAFE_INTEGER)!==uid)throw forbidden();
 }else if(req.user.role==='org_admin'){
  uid=queryInt(q.student_id,null,1,Number.MAX_SAFE_INTEGER);if(!uid)throw bad();
  if(!row(db,"SELECT 1 ok FROM users WHERE id=? AND org_id=? AND role='student'",[uid,orgId])&&
    !row(db,'SELECT 1 ok FROM academic_lesson_ledger WHERE org_id=? AND student_id=?',[orgId,uid])&&
    !row(db,'SELECT 1 ok FROM academic_roster WHERE org_id=? AND student_id=?',[orgId,uid]))
   throw new HttpError(404,'本机构不存在该学员课时记录','not_found');
 }else throw forbidden();
 const params=[orgId,uid],sql=' FROM academic_lesson_ledger WHERE org_id=? AND student_id=?';
 return {data:rows(db,'SELECT *'+sql+' ORDER BY id DESC LIMIT ? OFFSET ?',[...params,page_size,offset]).map(entryDto),balance:currentBalance(db,orgId,uid),total:row(db,'SELECT COUNT(*) n'+sql,params).n,page,page_size};
}
export function settleSession(db,req,s,b){
 bodyShape(b,['revision','request_id','confirm']);confirmed(b);
 if(!positive(b.revision))throw bad();
 const receipt=replayRequest(db,req,'session.settle',b.request_id,{session_id:s.id,revision:b.revision});
 if(receipt.ref){if(receipt.ref!==s.id||s.status!=='settled')throw conflict('lesson_ledger_invalid','历史结算记录不可核对');return sessionDto(db,req,s,{detail:true});}
 if(s.revision!==b.revision)throw conflict('stale_revision','教务记录已变更，请刷新后重试');
 if(s.status!=='attendance_confirmed'||!positive(s.lesson_units)||s.lesson_units>100)throw conflict('invalid_state','须先完整人工确认考勤，且不可重复结算');
 const roster=rosterRows(db,s);
 if(!roster.length||roster.some(r=>!ATTENDANCE.includes(r.status)))throw conflict('invalid_attendance_roster','冻结考勤记录不完整');
 if(row(db,'SELECT 1 ok FROM academic_lesson_ledger WHERE org_id=? AND session_id=? AND kind=\'consume\' LIMIT 1',[s.org_id,s.id]))throw conflict('lesson_ledger_invalid','当前排课已有课消记录');
 if(s.kind==='makeup'){
  const origin=row(db,`SELECT a.kind,a.status,r.status attendance FROM academic_sessions a
  JOIN academic_roster r ON r.session_id=a.id AND r.org_id=a.org_id WHERE a.id=? AND a.org_id=? AND r.student_id=?`,[s.source_session_id,s.org_id,s.makeup_student_id]);
  if(roster.length!==1||roster[0].student_id!==s.makeup_student_id||!origin||origin.kind!=='regular'||!['attendance_confirmed','settled'].includes(origin.status)||!['absent','excused'].includes(origin.attendance)||
   row(db,"SELECT 1 ok FROM academic_lesson_ledger WHERE org_id=? AND student_id=? AND kind='consume' AND (session_id=? OR source_session_id=?)",[s.org_id,s.makeup_student_id,s.source_session_id,s.source_session_id]))
    throw conflict('makeup_unavailable','原缺席课时不可补或已兑现');
 }
 // Compute every affected balance before making any ledger/state change;
 // any insufficient student blocks the whole settlement, including retries.
 const charges=[];
 for(const r of roster){
  if(!['present','late'].includes(r.status))continue;
  const balance=currentBalance(db,s.org_id,r.student_id);
  if(balance<s.lesson_units)throw new HttpError(402,'至少一位学员课时额度不足，整批未结算','insufficient_lesson_credits');
  charges.push({r,balance:balance-s.lesson_units});
 }
 for(const {r,balance} of charges){
  insertRow(db,'academic_lesson_ledger',{org_id:s.org_id,student_id:r.student_id,student_name:r.student_name,actor_id:req.user.id,kind:'consume',
   units_signed:-s.lesson_units,balance_after:balance,session_id:s.id,source_session_id:s.source_session_id,reason:'已确认考勤的课时消费',created_at:stamp()});
 }
 updateRow(db,'academic_sessions',s.id,{status:'settled',settled_by:req.user.id,settled_at:stamp(),updated_at:stamp(),revision:s.revision+1});
 const next=sessionFor(db,req,s.id);event(db,req,next,'settle',null,{charged_students:charges.length,units:charges.length*s.lesson_units});
 saveRequest(db,req,'session.settle',receipt,s.id);
 return sessionDto(db,req,next,{detail:true});
}
export function listReports(db,req){
 const q=req.query;queryFields(q,['from','to','class_id','student_id','page','page_size']);
 const {from,to}=range(q),{page,page_size,offset}=pageArgs(q),{where,params}=scopeClause(req,'s');
 where.push("s.status IN ('attendance_confirmed','settled')");where.push('s.start_at>=? AND s.start_at<?');params.push(from,to);
 if(q.class_id!==undefined){where.push('s.class_id=?');params.push(queryInt(q.class_id,null,1,Number.MAX_SAFE_INTEGER));}
 if(req.user.role==='student'){if(q.student_id!==undefined&&queryInt(q.student_id,null,1,Number.MAX_SAFE_INTEGER)!==req.user.id)throw forbidden();where.push('r.student_id=?');params.push(req.user.id);}
 else if(q.student_id!==undefined){where.push('r.student_id=?');params.push(queryInt(q.student_id,null,1,Number.MAX_SAFE_INTEGER));}
 const sql=` FROM academic_sessions s JOIN academic_roster r ON r.session_id=s.id AND r.org_id=s.org_id
 LEFT JOIN academic_lesson_ledger l ON l.org_id=s.org_id AND l.session_id=s.id AND l.student_id=r.student_id AND l.kind='consume'
 WHERE ${where.join(' AND ')}`;
 const found=rows(db,`SELECT s.id session_id,s.class_id,s.class_name,r.student_id,r.student_name,s.start_at,r.status,COALESCE(-l.units_signed,0) consumed_units,s.source_session_id
 ${sql} ORDER BY s.start_at DESC,s.id DESC,r.student_id LIMIT ? OFFSET ?`,[...params,page_size,offset]);
 const aggregate=row(db,`SELECT COUNT(*) total,COALESCE(SUM(CASE WHEN r.status='present' THEN 1 ELSE 0 END),0) present,
 COALESCE(SUM(CASE WHEN r.status='late' THEN 1 ELSE 0 END),0) late,
 COALESCE(SUM(CASE WHEN r.status='absent' THEN 1 ELSE 0 END),0) absent,
 COALESCE(SUM(CASE WHEN r.status='excused' THEN 1 ELSE 0 END),0) excused,
 COALESCE(SUM(-l.units_signed),0) consumed_units ${sql}`,params);
 const {total,...summary}=aggregate;return {data:found,total,page,page_size,summary};
}
