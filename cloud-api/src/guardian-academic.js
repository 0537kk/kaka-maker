// Private, independent teaching summary; no legacy guardian scope expansion,
// no raw student projects, teacher details, classroom labels or fee history.
import {row,rows,run,tx,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {identityError} from './permissions.js';
import {guardianConfig} from './guardian-security.js';
import {requireGuardianSession,verifyGuardianOrgAdmin,guardianAccountProof} from './guardian-accounts.js';
const SCOPE='academic_summary',DAY=86400000,PERIOD=90;
const iso=n=>new Date(n).toISOString(),positive=n=>Number.isSafeInteger(n)&&n>0;
const fail=(statusCode,message,code)=>{throw new HttpError(statusCode,message,code);};
const must=(x,...args)=>{if(!x)fail(...args);};
const bad=()=>fail(400,'请求仅支持明确的授权字段','invalid_request');
const missing=()=>fail(404,'学生或家长授权不存在','not_found');
const conflict=()=>fail(409,'授权状态变化，请刷新并重新确认','guardian_academic_revision_conflict');
const unavailable=()=>fail(403,'该独立教务摘要尚未获得双方有效授权','guardian_academic_unavailable');
const invalid=()=>fail(409,'教务记录未能核对，请联系机构','academic_summary_invalid');
function id(x){if(typeof x==='boolean'||typeof x==='object'||!/^\d{1,15}$/.test(String(x))||!positive(Number(x)))bad();return Number(x);}
function onlyKeys(query,keys=[]){if(!Object.keys(query||{}).every(k=>keys.includes(k)))bad();}
function readTx(db,fn){db.exec('BEGIN');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
function exactBody(b,org=false){
 if(!b||typeof b!=='object'||Array.isArray(b)||typeof b.enabled!=='boolean'||!Number.isSafeInteger(b.revision)||b.revision<0||b.confirm!==true)bad();
 const fields=['enabled','revision','confirm',...(org&&b.enabled?['guardian_permission_verified']:[])];
 if(Object.keys(b).sort().join(',')!==fields.sort().join(',')||org&&b.enabled&&b.guardian_permission_verified!==true)bad();
 return b;
}
function ownStudent(db,org,uid){const child=row(db,"SELECT * FROM users WHERE id=? AND org_id=? AND role='student' AND status='active'",[uid,org]);if(!child||identityError(db,child))missing();return child;}
function activeLink(db,org,linkId){
 const l=row(db,"SELECT * FROM guardian_links WHERE id=? AND org_id=? AND status='active' AND revoked_ms IS NULL",[linkId,org]);
 if(!l)missing();const a=row(db,'SELECT id,link_id,created_ms,consent_scope FROM guardian_accounts WHERE link_id=?',[l.id]),p=guardianAccountProof(db,a);
 if(!p||p.link.id!==l.id||p.link.org_id!==org)missing();return {link:l,child:p.child,account_id:a.id};
}
const readPermission=(db,p)=>{
 const r=row(db,'SELECT * FROM guardian_academic_permissions WHERE link_id=?',[p.link.id]);
 if(!r)return null;
 if(r.org_id!==p.link.org_id||r.student_id!==p.link.student_id||r.account_id!==p.account_id||!positive(r.revision)||![0,1].includes(r.org_authorized)||![0,1].includes(r.guardian_authorized)||r.guardian_authorized&&!r.org_authorized)invalid();
 const event=row(db,'SELECT revision,org_id,actor_role,action FROM guardian_academic_events WHERE link_id=? ORDER BY revision DESC LIMIT 1',[r.link_id]);
 const proof={org_enable:[1,0,'org_admin'],org_revoke:[0,0,'org_admin'],guardian_enable:[1,1,'guardian'],guardian_revoke:[1,0,'guardian'],link_revoked:[0,0,'system']}[event?.action];
 if(!event||event.revision!==r.revision||event.org_id!==r.org_id||!proof||proof[0]!==r.org_authorized||proof[1]!==r.guardian_authorized||proof[2]!==event.actor_role)invalid();return r;
};
function dto(r,base=true){
 const org=base&&r?.org_authorized===1,parent=base&&r?.guardian_authorized===1;
 return {scope:SCOPE,org_authorized:Boolean(org),guardian_authorized:Boolean(parent),available:Boolean(org&&parent&&guardianConfig().available),revision:r?.revision??0};
}
function parentProof(db,req){const p=requireGuardianSession(db,req);return {...p,account_id:p.session.account_id};}
function change(db,p,b,role,actor){
 const prior=readPermission(db,p);if((prior?.revision??0)!==b.revision)conflict();
 const oldOrg=prior?.org_authorized??0,oldParent=prior?.guardian_authorized??0;
 let org=oldOrg,guardian=oldParent;
 if(role==='org_admin'){
  if(b.enabled&&!guardianConfig().available)fail(503,'家长服务暂未可用','guardian_unavailable');
  org=Number(b.enabled);if(org!==oldOrg)guardian=0;
 }else{if(b.enabled&&!org)fail(409,'机构尚未确认该独立教务授权','guardian_academic_org_required');guardian=Number(b.enabled);}
 if(org===oldOrg&&guardian===oldParent)return dto(prior);
 const revision=(prior?.revision??0)+1,at=Math.max(Date.now(),prior?.updated_ms??0);
 if(prior)must(run(db,'UPDATE guardian_academic_permissions SET org_authorized=?,guardian_authorized=?,revision=?,updated_ms=? WHERE link_id=? AND revision=?',[org,guardian,revision,at,p.link.id,prior.revision]).changes===1,409,'授权状态变化，请刷新','guardian_academic_revision_conflict');
 else insertRow(db,'guardian_academic_permissions',{link_id:p.link.id,org_id:p.link.org_id,student_id:p.link.student_id,account_id:p.account_id,org_authorized:org,guardian_authorized:guardian,revision,updated_ms:at});
 insertRow(db,'guardian_academic_events',{link_id:p.link.id,org_id:p.link.org_id,revision,actor_role:role,actor_id:actor,action:(role==='org_admin'?'org_':'guardian_')+(b.enabled?'enable':'revoke'),created_ms:at});
 return dto(readPermission(db,p));
}
function count(n){if(!Number.isSafeInteger(n)||n<0)invalid();return n;}
export function academicSummary(db,org,student){
 const at=Date.now(),end=iso(at),start=iso(at-PERIOD*DAY);
 const a=row(db,`SELECT COUNT(*) total,COALESCE(SUM(r.status='present'),0) present,COALESCE(SUM(r.status='late'),0) late,
 COALESCE(SUM(r.status='absent'),0) absent,COALESCE(SUM(r.status='excused'),0) excused,COALESCE(SUM(s.kind='makeup' AND r.status IN ('present','late')),0) makeup_attended
 FROM academic_roster r JOIN academic_sessions s ON s.id=r.session_id AND s.org_id=r.org_id
 WHERE r.org_id=? AND r.student_id=? AND s.status IN('attendance_confirmed','settled') AND s.start_at>=? AND s.end_at<=?`,[org,student,start,end]);
 const attendance=Object.fromEntries(Object.entries(a).map(([k,v])=>[k,count(v)]));
 if(attendance.total!==attendance.present+attendance.late+attendance.absent+attendance.excused||attendance.makeup_attended>attendance.present+attendance.late)invalid();
 // Verify the existing immutable lesson ledger, never derive credits from
 // meetings, AI points, tuition/price or unconfirmed attendance.
 const ledger=row(db,`WITH own AS (SELECT l.*,SUM(units_signed) OVER(ORDER BY id ROWS UNBOUNDED PRECEDING) running FROM academic_lesson_ledger l WHERE org_id=? AND student_id=?)
 SELECT COUNT(*) n,COALESCE(SUM(units_signed),0) balance,COALESCE(SUM(CASE WHEN kind='consume' AND created_at>=? AND created_at<=? THEN -units_signed ELSE 0 END),0) consumed,
 COALESCE(SUM(CASE WHEN running<>balance_after OR running<0 OR running>1000000000 OR julianday(created_at) IS NULL OR created_at>? OR
  (kind='consume' AND NOT EXISTS(SELECT 1 FROM academic_sessions s JOIN academic_roster r ON r.session_id=s.id AND r.org_id=s.org_id WHERE s.id=own.session_id AND s.org_id=own.org_id AND r.student_id=own.student_id
  AND s.status='settled' AND r.status IN('present','late') AND s.lesson_units=-own.units_signed AND s.source_session_id IS own.source_session_id)) THEN 1 ELSE 0 END),0) inconsistent FROM own`,[org,student,start,end,end]);
 if(ledger.inconsistent||count(ledger.balance)>1000000000)invalid();
 return {scope:SCOPE,period_days:PERIOD,period_start:start,period_end:end,attendance,lesson_credits:{has_records:count(ledger.n)>0,consumed_units:count(ledger.consumed),remaining_units:ledger.n?ledger.balance:null}};
}
export function guardianAcademicManager(db){
 return {
  orgList(req){onlyKeys(req.query,['student_id']);return readTx(db,()=>{const actor=verifyGuardianOrgAdmin(db,req);const uid=id(req.query.student_id);ownStudent(db,actor.org_id,uid);
   const links=rows(db,"SELECT id,relationship FROM guardian_links WHERE org_id=? AND student_id=? AND status='active' AND revoked_ms IS NULL ORDER BY id LIMIT 100",[actor.org_id,uid]);
   return {data:links.map(l=>{const p=activeLink(db,actor.org_id,l.id);return {link_id:l.id,relationship:l.relationship,...dto(readPermission(db,p))};})};
  });},
  orgChange(req){onlyKeys(req.query);const b=exactBody(req.body,true);return tx(db,()=>{const actor=verifyGuardianOrgAdmin(db,req),p=activeLink(db,actor.org_id,id(req.params.id));return {data:change(db,p,b,'org_admin',actor.id)};});},
  orgReport(req){onlyKeys(req.query,['student_id']);return readTx(db,()=>{const actor=verifyGuardianOrgAdmin(db,req),uid=id(req.query.student_id);ownStudent(db,actor.org_id,uid);return {data:academicSummary(db,actor.org_id,uid)};});},
  guardianStatus(req){return readTx(db,()=>{const p=parentProof(db,req);return {data:dto(readPermission(db,p))};});},
  guardianChange(req){onlyKeys(req.query);const b=exactBody(req.body);return tx(db,()=>{const p=parentProof(db,req);return {data:change(db,p,b,'guardian',p.account_id)};});},
  guardianSummary(req){return readTx(db,()=>{const p=parentProof(db,req);if(!dto(readPermission(db,p)).available)unavailable();return {data:academicSummary(db,p.link.org_id,p.link.student_id)};});},
 };
}
