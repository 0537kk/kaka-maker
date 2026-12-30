// Fixed minimal own-data export. Never selects raw prompts, feedback, contents,
// URLs, archived visitor identities, secrets, hidden records or institution balances.
import {row,rows} from './db.js';
import {HttpError} from './crud.js';
import {normalizeAccountExpiry} from './account-expiry.js';
import {studentConsentGranted} from './student-protection.js';
const LIMIT=10000;
const invalid=()=>new HttpError(409,'导出记录超出安全范围或状态异常，请联系机构管理员','privacy_export_limit');
function time(v){
 if(v===null||v===undefined)return null;
 try{return normalizeAccountExpiry(typeof v==='string'&&/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v)?v.replace(' ','T')+'Z':v);}catch{return null;}
}
function ms(v){return Number.isSafeInteger(v)&&v>0&&v<=253402300799999?new Date(v).toISOString():null;}
function bounded(db,sql,params){const records=rows(db,sql+' LIMIT '+(LIMIT+1),params);if(records.length>LIMIT)throw invalid();return records;}
function integer(n){if(!Number.isSafeInteger(n))throw invalid();return n;}
export function ownPrivacyExport(db,user){
 const org=user.org_id,id=user.id,p=[org,id],at=Date.now();
 const classroom_joins=bounded(db,`SELECT m.id meeting_id,m.state,mm.joined_at,m.started_at,m.ended_at
 FROM meeting_members mm JOIN meetings m ON m.id=mm.meeting_id AND m.org_id=? WHERE mm.user_id=? ORDER BY m.id`,p).map(m=>({meeting_id:m.meeting_id,state:['live','ended'].includes(m.state)?m.state:'unknown',joined_at:time(m.joined_at),started_at:time(m.started_at),ended_at:time(m.ended_at)}));
 // A later, separately authorized official academic attendance module may be
 // present after migration. Never synthesize it from classroom joins.
 const confirmed_attendance=row(db,"SELECT 1 ok FROM sqlite_master WHERE type='table' AND name='academic_sessions'")?
  bounded(db,`SELECT s.id session_id,s.start_at,r.status FROM academic_sessions s JOIN academic_roster r ON r.session_id=s.id AND r.org_id=s.org_id
   WHERE s.org_id=? AND r.student_id=? AND s.status IN('attendance_confirmed','settled') ORDER BY s.id`,p).map(r=>({session_id:r.session_id,start_at:time(r.start_at),status:['present','late','absent','excused'].includes(r.status)?r.status:'unknown'})):[];
 const assignments=bounded(db,`SELECT a.id assignment_id,a.status assignment_state,a.due_at,r.assigned_at,s.status submission_status,s.submitted_at
 FROM assignment_recipients r JOIN assignments a ON a.id=r.assignment_id AND a.org_id=r.org_id
 LEFT JOIN assignment_submissions s ON s.id=(SELECT x.id FROM assignment_submissions x WHERE x.recipient_id=r.id AND x.org_id=r.org_id AND x.student_id=r.student_id ORDER BY x.attempt_no DESC,x.id DESC LIMIT 1)
 WHERE r.org_id=? AND r.student_id=? ORDER BY a.id`,p).map(x=>({assignment_id:x.assignment_id,assignment_state:['draft','published','closed'].includes(x.assignment_state)?x.assignment_state:'unknown',status:['submitted','returned','reviewed'].includes(x.submission_status)?x.submission_status:'pending',assigned_at:time(x.assigned_at),due_at:time(x.due_at),submitted_at:time(x.submitted_at)}));
 const authorizations=['external_ai','media_upload','public_share'].map(scope=>{
  const r=row(db,'SELECT status,verified_ms,expires_ms,revoked_ms FROM student_safety_consents WHERE org_id=? AND student_id=? AND scope=?',[...p,scope]);
  const granted=studentConsentGranted(db,org,id,scope,at);
  const status=granted?'granted':r?.status==='revoked'?'revoked':r?.status==='expired'||r?.status==='granted'&&r.expires_ms<=at?'expired':'not_granted';
  return {scope,granted,status,verified_at:ms(r?.verified_ms),expires_at:ms(r?.expires_ms),revoked_at:ms(r?.revoked_ms)};
 });
 const usage=row(db,'SELECT COUNT(*) calls,COALESCE(SUM(points),0) points FROM usage_records WHERE org_id=? AND user_id=?',p);
 const safety_requests=bounded(db,'SELECT id,category,status,created_ms,updated_ms FROM safety_reports WHERE org_id=? AND student_id=? ORDER BY id',p).map(x=>({id:x.id,category:x.category,status:x.status,requested_at:ms(x.created_ms),updated_at:ms(x.updated_ms)}));
 const privacy_requests=bounded(db,'SELECT id,kind,status,requested_at,updated_at FROM student_privacy_requests WHERE org_id=? AND student_id=? ORDER BY id',p).map(x=>({id:x.id,kind:x.kind,status:x.status,requested_at:time(x.requested_at),updated_at:time(x.updated_at)}));
 const result={schema_version:1,generated_at:new Date(at).toISOString(),account:{id:user.id,name:String(user.name||'').slice(0,120),role:'student',status:user.status,account_expires_at:time(user.account_expires_at),created_at:time(user.created_at)},attendance:{classroom_joins,confirmed_attendance},assignments,authorizations,usage:{calls:integer(usage.calls),points:integer(usage.points)},safety_requests,privacy_requests};
 if(Buffer.byteLength(JSON.stringify(result),'utf8')>8*1024*1024)throw invalid();return result;
}
export const CSV_HEADER=['section','record_id','status','created_at','updated_at','metric','value'];
function csvCell(value){
 let s=String(value??'');if(/^[\s\p{Cf}]*[=+\-@\u2212]/u.test(s)||/^[\t\r\n]/.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
}
export function privacyExportCsv(doc){
 const result=[CSV_HEADER];
 result.push(['account',doc.account.id,doc.account.status,doc.account.created_at,'','name',doc.account.name],
 ['account',doc.account.id,doc.account.status,doc.account.created_at,'','role',doc.account.role],
 ['account',doc.account.id,doc.account.status,doc.account.created_at,'','account_expires_at',doc.account.account_expires_at]);
 for(const r of doc.attendance.classroom_joins)result.push(['classroom_join',r.meeting_id,r.state,r.joined_at,r.ended_at,'started_at',r.started_at]);
 for(const r of doc.attendance.confirmed_attendance)result.push(['confirmed_attendance',r.session_id,r.status,r.start_at,'','','']);
 for(const r of doc.assignments)result.push(['assignment',r.assignment_id,r.status,r.assigned_at,r.submitted_at,'due_at',r.due_at],['assignment',r.assignment_id,r.assignment_state,r.assigned_at,'','assignment_state',r.assignment_state]);
 for(const r of doc.authorizations)result.push(['authorization',r.scope,r.status,r.verified_at,r.revoked_at,'expires_at',r.expires_at],['authorization',r.scope,r.status,r.verified_at,r.revoked_at,'granted',r.granted]);
 result.push(['usage','','','','','calls',doc.usage.calls],['usage','','','','','points',doc.usage.points]);
 for(const r of doc.safety_requests)result.push(['safety_request',r.id,r.status,r.requested_at,r.updated_at,'category',r.category]);
 for(const r of doc.privacy_requests)result.push(['privacy_request',r.id,r.status,r.requested_at,r.updated_at,'kind',r.kind]);
 const output='\ufeff'+result.map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n';
 if(Buffer.byteLength(output,'utf8')>8*1024*1024)throw invalid();return Buffer.from(output);
}
