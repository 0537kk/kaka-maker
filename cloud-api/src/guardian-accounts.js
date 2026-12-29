// Independent, consent-scoped guardian accounts. No access to regular
// users/JWTs, project files, AI, student credentials or classroom rosters.
import crypto from 'node:crypto';
import {row,rows,run,tx,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {auditAction,identityError} from './permissions.js';
import {orgServiceError} from './org-service-window.js';
import {accountExpiryError} from './account-expiry.js';
import {guardianConfig,generateGuardianToken,guardianTokenDigest,generateGuardianLoginId,normalizeGuardianLoginId,validGuardianPassword,hashGuardianPassword,verifyGuardianPassword,parseGuardianAuthorization,guardianRateKey} from './guardian-security.js';

const SCOPE='learning_summary',INVITE_MS=24*60*60*1000,SESSION_MS=8*60*60*1000,DAY_MS=86400000,WINDOW_MS=15*60*1000,PERIOD_DAYS=90,MAX_LINKS=5,MAX_SESSIONS=5;
const err=(s,m,c)=>new HttpError(s,m,c);
function check(ok,s,m,c){if(!ok)throw err(s,m,c);}
const validId=v=>Number.isSafeInteger(v)&&v>0;
const iso=v=>v==null?null:new Date(v).toISOString();
const notFound=()=>err(404,'学生或授权记录不存在','not_found');
const authFailed=()=>err(401,'登录信息或授权无效，请重新确认','guardian_auth_failed');
const disabled=()=>err(503,'家长学习报告服务暂未启用','guardian_unavailable');
function rateError(ms){const e=err(429,'请求过于频繁，请稍后重试','guardian_rate_limited');e.retryAfter=Math.max(1,Math.ceil(ms/1000));return e;}
function body(b,fields,required=fields){
 check(b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(k=>fields.includes(k))&&required.every(k=>Object.hasOwn(b,k)),400,'家长授权请求字段不合法','invalid_request');
}
function noQuery(req){check(!Object.keys(req.query||{}).length,400,'家长报告接口不接受查询参数','invalid_request');}
function parseId(v){const n=Number(v);if(typeof v==='boolean'||typeof v==='object'||!/^[1-9]\d*$/.test(String(v))||!validId(n))throw err(400,'请选择有效学生或授权编号','invalid_request');return n;}
function readTx(db,fn){db.exec('BEGIN');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}
function config(){const c=guardianConfig();if(!c.available)throw disabled();return c;}
export function guardianPublicStatus(){const c=guardianConfig();return {mode:c.available?'enabled':'disabled',available:c.available};}
export function guardianOrgStatus(){const c=guardianConfig();return {mode:c.available?'enabled':'disabled',available:c.available,configured:c.configured,reason:c.reason,scope:SCOPE,invite_expires_in:INVITE_MS/1000,max_links_per_student:MAX_LINKS};}
function verifyOrgAdmin(db,req){
 const u=req.user,a=u&&row(db,'SELECT id,role,org_id,status,token_version FROM users WHERE id=?',[u.id]);
 check(a&&a.role==='org_admin'&&a.org_id===u.org_id&&Number(a.token_version||0)===Number(u.token_version||0)&&!req.auth?.scope&&!identityError(db,a),403,'无权访问机构家长授权','forbidden');
 return a;
}
function studentRecord(db,orgId,id){
 return row(db,"SELECT u.id,u.name,u.org_id,u.account_expires_at,o.contract_start,o.contract_end FROM users u JOIN orgs o ON o.id=u.org_id WHERE u.id=? AND u.org_id=? AND u.role='student' AND u.status='active' AND o.status='active'",[id,orgId]);
}
function student(db,orgId,id,now=Date.now()){
 const child=studentRecord(db,orgId,id);
 // Independent guardian invitation/session proof re-checks both effective
 // service windows without introducing an account-enumerating error.
 return child&&!orgServiceError(child,now)&&!accountExpiryError(child,now)?{id:child.id,name:child.name,org_id:child.org_id}:null;
}
function label(s){return String(s?.name||'学生').replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,'').trim().slice(0,120)||'学生';}
const link=(db,id)=>row(db,'SELECT * FROM guardian_links WHERE id=?',[id]);
function linkDto(db,l){
 const now=Date.now(),ok=!!student(db,l.org_id,l.student_id,now);
 const status=l.status==='revoked'?'revoked':!ok?'ineligible':l.status==='pending'&&l.invite_expires_ms<=now?'expired':l.status;
 return {id:l.id,student_id:l.student_id,relationship:l.relationship,scope:l.scope,status,created_at:iso(l.created_ms),expires_at:l.claimed_ms===null?iso(l.invite_expires_ms):null,claimed_at:iso(l.claimed_ms),revoked_at:iso(l.revoked_ms),can_revoke:status==='pending'||status==='active'||status==='ineligible'};
}
function audit(db,req,l,event,detail={}){
 // Guardian-specific credentials never belong in generic user audit records.
 // Parent actors are intentionally not regular user IDs.
 auditAction(db,req,{action:'guardian.'+event,target_type:'guardian_link',target_id:l.id,org_id:l.org_id,detail});
}
function loginDigest(loginId){return crypto.createHash('sha256').update('kaka-guardian-login-id-v1\0'+loginId).digest('hex');}
function reserveAttempt(db,c,action,identity,req){
 const now=Date.now(),kind=action==='claim'?'invite':'login',id=guardianRateKey(c,kind,identity||'invalid'),ip=guardianRateKey(c,'ip',String(req.ip||'unknown'));
 if(!id||!ip)throw disabled();
 tx(db,()=>{
  // Retain only the period needed for abuse protection; the permanent link,
  // consent and session revocation history is stored separately.
  run(db,'DELETE FROM guardian_rate_events WHERE created_ms<?',[now-DAY_MS]);
  const limit=(where,params,window,max)=>{
   const n=row(db,'SELECT COUNT(*) n FROM guardian_rate_events WHERE '+where+' AND created_ms>?',[...params,now-window]).n;
   if(n>=max)throw rateError(window);
  };
  limit('action=? AND identity_digest=?',[action,id],WINDOW_MS,5);
  limit('action=? AND identity_digest=?',[action,id],DAY_MS,20);
  limit('ip_digest=?',[ip],WINDOW_MS,30);
  limit('ip_digest=?',[ip],DAY_MS,200);
  limit('1=1',[],WINDOW_MS,300);
  limit('1=1',[],DAY_MS,5000);
  insertRow(db,'guardian_rate_events',{action,identity_digest:id,ip_digest:ip,created_ms:now});
 });
}
function issuanceQuota(db,actor,child,now){
 const n=(where,args,window)=>row(db,'SELECT COUNT(*) n FROM guardian_links WHERE '+where+' AND created_ms>?',[...args,now-window]).n;
 if(n('issued_by=?',[actor.id],60*60*1000)>=20)throw rateError(60*60*1000);
 if(n('org_id=?',[actor.org_id],DAY_MS)>=100||n('org_id=? AND student_id=?',[actor.org_id,child.id],DAY_MS)>=10||n('1=1',[],DAY_MS)>=1000)throw rateError(DAY_MS);
 const live=row(db,"SELECT COUNT(*) n FROM guardian_links WHERE org_id=? AND student_id=? AND (status='active' OR (status='pending' AND invite_expires_ms>?))",[actor.org_id,child.id,now]).n;
 check(live<MAX_LINKS,409,'该学生有效家长授权已达上限，请先撤销不再需要的授权','guardian_link_limit');
}
function exactLink(db,l,now=Date.now()){
 if(!l||l.scope!==SCOPE||l.consent_verified!==1||l.status!=='active'||l.invite_digest!==null||l.revoked_ms!==null||!validId(l.claimed_ms)||l.claimed_ms>now||!validId(l.student_id)||!validId(l.org_id))return null;
 return student(db,l.org_id,l.student_id,now)||null;
}
function accountProof(db,a,now=Date.now()){
 if(!a||a.consent_scope!==SCOPE||!validId(a.link_id))return null;
 const l=link(db,a.link_id),child=exactLink(db,l,now);
 if(!child||a.created_ms!==l.claimed_ms)return null;
 return {link:l,child};
}
function sessionIssue(db,a,l,child,loginId){
 const now=Date.now(),token=generateGuardianToken(),digest=guardianTokenDigest(token,'session');
 if(!digest)throw new Error('Guardian session generation failed');
 // At most five concurrent sessions, with transparent expiry/revocation.
 // A new login may retire the oldest session; no other accounts are affected.
 const active=rows(db,'SELECT id FROM guardian_sessions WHERE account_id=? AND link_id=? AND revoked_ms IS NULL AND expires_ms>? ORDER BY issued_ms DESC,id DESC',[a.id,l.id,now]);
 for(const old of active.slice(MAX_SESSIONS-1))run(db,'UPDATE guardian_sessions SET revoked_ms=? WHERE id=? AND revoked_ms IS NULL',[now,old.id]);
 insertRow(db,'guardian_sessions',{account_id:a.id,link_id:l.id,token_digest:digest,issued_ms:now,expires_ms:now+SESSION_MS});
 return {login_id:loginId,session_token:token,expires_at:iso(now+SESSION_MS),relationship:l.relationship,scope:SCOPE,student_name:label(child)};
}
function sessionDigest(req,{allowQuery=false}={}){
 if(!allowQuery)noQuery(req);
 const raw=req.raw?.rawHeaders,duplicates=Array.isArray(raw)?raw.filter((v,index)=>index%2===0&&String(v).toLowerCase()==='authorization').length!==1:false;
 const token=duplicates?null:parseGuardianAuthorization(req.headers),digest=guardianTokenDigest(token,'session');
 if(!digest)throw authFailed();
 return digest;
}
function sessionProof(db,req,{allowQuery=false}={}){
 config();const digest=sessionDigest(req,{allowQuery});
 const s=row(db,'SELECT * FROM guardian_sessions WHERE token_digest=?',[digest]),now=Date.now();
 if(!s||s.revoked_ms!==null||!validId(s.issued_ms)||!validId(s.expires_ms)||s.issued_ms>now||s.expires_ms<=now||s.expires_ms>s.issued_ms+SESSION_MS)throw authFailed();
 const a=row(db,'SELECT id,link_id,created_ms,consent_scope FROM guardian_accounts WHERE id=?',[s.account_id]),p=accountProof(db,a,now);
 if(!p||p.link.id!==s.link_id)throw authFailed();
 return {...p,session:s};
}
function onlyPublic(req){
 // Claim and login are independent anonymous flows; no user JWT, cookie or
 // guardian-session credential is consulted to obtain a new account/session.
 noQuery(req);
 check(req.headers.authorization===undefined,400,'请使用独立家长登录入口','invalid_request');
}
function summary(db,p){
 const {link:l,child}=p,now=Date.now(),end=iso(now),start=iso(now-PERIOD_DAYS*DAY_MS);
 const attendance=row(db,`SELECT COUNT(*) n FROM meeting_members mm JOIN meetings m ON m.id=mm.meeting_id AND m.org_id=?
   JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id
   WHERE mm.user_id=? AND m.state IN ('live','ended') AND julianday(mm.joined_at) BETWEEN julianday(?) AND julianday(?)`,[l.org_id,l.student_id,start,end]).n;
 const counts=row(db,`WITH own AS (
   SELECT r.id,(SELECT s.status FROM assignment_submissions s WHERE s.recipient_id=r.id AND s.assignment_id=r.assignment_id AND s.org_id=r.org_id AND s.student_id=r.student_id AND julianday(s.submitted_at)<=julianday(?) ORDER BY s.attempt_no DESC,s.id DESC LIMIT 1) latest
   FROM assignment_recipients r JOIN assignments a ON a.id=r.assignment_id AND a.org_id=r.org_id
   JOIN classes c ON c.id=a.class_id AND c.org_id=a.org_id
   WHERE r.org_id=? AND r.student_id=? AND a.status IN ('published','closed') AND a.published_at IS NOT NULL AND julianday(a.published_at)<=julianday(?) AND julianday(r.assigned_at) BETWEEN julianday(?) AND julianday(?)
 ) SELECT COUNT(*) received_count,COALESCE(SUM(latest='submitted'),0) submitted_count,COALESCE(SUM(latest='reviewed'),0) reviewed_count,
   COALESCE(SUM(latest='returned'),0) returned_count,COALESCE(SUM(latest IS NULL),0) not_submitted_count FROM own`,[end,l.org_id,l.student_id,end,start,end]);
 return {student_name:label(child),scope:SCOPE,period_days:PERIOD_DAYS,period_start:start,period_end:end,attendance:{attended_count:attendance},assignments:{...counts}};
}
export function createGuardianManager(db){
 return {
  list(req){
   return readTx(db,()=>{
    const actor=verifyOrgAdmin(db,req),id=parseId(req.query?.student_id);
    check(Object.keys(req.query||{}).every(k=>k==='student_id'),400,'查询条件不合法','invalid_request');
    // An administrator may list/revoke existing records for an expired (still
    // active) student; invitation, claim and receipt use strict eligibility.
    if(!studentRecord(db,actor.org_id,id))throw notFound();
    // History is bounded in response; no invitations or credentials selected.
    const params=[actor.org_id,id],data=rows(db,"SELECT id,org_id,student_id,relationship,scope,status,created_ms,invite_expires_ms,claimed_ms,revoked_ms FROM guardian_links WHERE org_id=? AND student_id=? ORDER BY CASE WHEN status='active' OR (status='pending' AND invite_expires_ms>?) THEN 0 ELSE 1 END,id DESC LIMIT 200",[...params,Date.now()]).map(l=>linkDto(db,l));
    return {data,total:row(db,'SELECT COUNT(*) n FROM guardian_links WHERE org_id=? AND student_id=?',params).n};
   });
  },
  invite(req,reply){
   config();noQuery(req);const b=req.body;body(b,['student_id','relationship','consent_verified','scope']);
   check(validId(b.student_id)&&['parent','guardian'].includes(b.relationship)&&b.consent_verified===true&&b.scope===SCOPE,400,'须确认已线下核实监护授权，并仅开放学习汇总','invalid_guardian_consent');
   const data=tx(db,()=>{
    config();const actor=verifyOrgAdmin(db,req),child=student(db,actor.org_id,b.student_id);if(!child)throw notFound();
    const now=Date.now();issuanceQuota(db,actor,child,now);
    const code=generateGuardianToken(),digest=guardianTokenDigest(code,'invite');if(!digest)throw new Error('Guardian invitation generation failed');
    const id=insertRow(db,'guardian_links',{org_id:actor.org_id,student_id:child.id,issued_by:actor.id,relationship:b.relationship,scope:SCOPE,consent_verified:1,status:'pending',invite_digest:digest,created_ms:now,invite_expires_ms:now+INVITE_MS});
    const l=link(db,id);audit(db,req,l,'invite',{student_id:child.id,scope:SCOPE});
    return {...linkDto(db,l),invite_code:code};
   });
   return reply.code(201).send({data});
  },
  revoke(req){
   noQuery(req);const b=req.body;body(b,['confirm']);check(b.confirm===true,400,'请明确确认撤销家长授权','invalid_guardian_consent');
   return tx(db,()=>{
    const actor=verifyOrgAdmin(db,req),l=link(db,parseId(req.params.id));if(!l||l.org_id!==actor.org_id)throw notFound();
    if(l.status==='revoked')return {data:linkDto(db,l)};
    const now=Date.now();run(db,"UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=?,revoked_by=? WHERE id=? AND org_id=? AND status IN ('pending','active')",[now,actor.id,l.id,actor.org_id]);
    run(db,'UPDATE guardian_sessions SET revoked_ms=? WHERE link_id=? AND revoked_ms IS NULL',[now,l.id]);
    audit(db,req,l,'revoke',{student_id:l.student_id});return {data:linkDto(db,link(db,l.id))};
   });
  },
  claim(req,reply){
   const c=config();onlyPublic(req);const b=req.body;body(b,['invite_code','password','confirm_scope']);
   check(b.confirm_scope===true,400,'请确认仅查看该学生学习汇总','invalid_guardian_consent');
   check(validGuardianPassword(b.password),400,'家长密码须为 10 至 128 个字符，不含控制字符','invalid_guardian_password');
   const digest=guardianTokenDigest(b.invite_code,'invite');reserveAttempt(db,c,'claim',digest,req);
   // Do the same bounded credential work for all admitted claim attempts,
   // without holding a global SQLite write lock during the expensive KDF.
   const pw=hashGuardianPassword(b.password);
   const data=tx(db,()=>{
    config();const now=Date.now(),l=digest&&row(db,'SELECT * FROM guardian_links WHERE invite_digest=?',[digest]),child=l&&student(db,l.org_id,l.student_id,now);
    if(!l||!child||l.status!=='pending'||l.scope!==SCOPE||l.consent_verified!==1||l.invite_expires_ms<=now||l.invite_expires_ms!==l.created_ms+INVITE_MS||l.created_ms>now||l.claimed_ms!==null||l.revoked_ms!==null)throw authFailed();
    const loginId=generateGuardianLoginId(),stored=loginDigest(loginId);
    check(run(db,"UPDATE guardian_links SET status='active',invite_digest=NULL,claimed_ms=? WHERE id=? AND status='pending' AND invite_digest=? AND invite_expires_ms>?",[now,l.id,digest,now]).changes===1,401,'登录信息或授权无效，请重新确认','guardian_auth_failed');
    const aid=insertRow(db,'guardian_accounts',{link_id:l.id,login_digest:stored,password_hash:pw,created_ms:now,consent_scope:SCOPE});
    const a=row(db,'SELECT id,link_id,created_ms,consent_scope FROM guardian_accounts WHERE id=?',[aid]),next=link(db,l.id);
    audit(db,{},next,'claim',{scope:SCOPE});return sessionIssue(db,a,next,child,loginId);
   });
   return reply.code(201).send({data});
  },
  login(req){
   const c=config();onlyPublic(req);const b=req.body;body(b,['login_id','password']);
   const loginId=normalizeGuardianLoginId(b.login_id),digest=loginId?loginDigest(loginId):null;
   reserveAttempt(db,c,'login',digest,req);
   const a=digest&&row(db,'SELECT * FROM guardian_accounts WHERE login_digest=?',[digest]);
   // Unknown/inactive accounts and invalid passwords use the same one-scrypt
   // path and outward failure. Admission is persistent and precedes the KDF.
   const verified=verifyGuardianPassword(b.password,a?.password_hash);
   if(!verified||!a)throw authFailed();
   return tx(db,()=>{
    config();const fresh=row(db,'SELECT * FROM guardian_accounts WHERE id=? AND login_digest=?',[a.id,digest]),p=accountProof(db,fresh);
    if(!p||fresh.password_hash!==a.password_hash)throw authFailed();
    audit(db,{},p.link,'login',{scope:SCOPE});return {data:sessionIssue(db,fresh,p.link,p.child,loginId)};
   });
  },
  me(req){return readTx(db,()=>{const p=sessionProof(db,req);return {data:{student_name:label(p.child),relationship:p.link.relationship,scope:SCOPE,expires_at:iso(p.session.expires_ms)}};});},
  summary(req){return readTx(db,()=>({data:summary(db,sessionProof(db,req))}));},
  logout(req){
   if(req.body!==undefined)body(req.body,[],[]);
   return tx(db,()=>{
    // Revocation is safe even while the optional service is disabled.
    // Only the exact independent bearer can revoke its own session; no
    // student report, account data, or other session is read or returned.
    const digest=sessionDigest(req),s=row(db,'SELECT id,link_id,revoked_ms FROM guardian_sessions WHERE token_digest=?',[digest]);
    if(!s)throw authFailed();
    if(s.revoked_ms===null){
     run(db,'UPDATE guardian_sessions SET revoked_ms=? WHERE id=? AND token_digest=? AND revoked_ms IS NULL',[Date.now(),s.id,digest]);
     const l=link(db,s.link_id);if(l)audit(db,{},l,'logout');
    }
    return {ok:true};
   });
  },
  platformSummary(req){
   return readTx(db,()=>{
    const u=req.user,a=u&&row(db,'SELECT id,role,org_id,status,token_version FROM users WHERE id=?',[u.id]);
    check(a&&a.role==='platform_admin'&&Number(a.token_version||0)===Number(u.token_version||0)&&!req.auth?.scope&&!identityError(db,a),403,'无权访问家长授权监督','forbidden');
    const q=req.query||{},filter=q.org_id!==undefined?' WHERE g.org_id=?':'',args=q.org_id!==undefined?[parseId(q.org_id)]:[],now=Date.now();
    check(Object.keys(q).every(k=>['org_id','page','page_size'].includes(k)),400,'查询条件不合法','invalid_request');
    const page=Math.max(1,Math.min(1000000,Math.trunc(Number(q.page)||1))),size=Math.max(1,Math.min(100,Math.trunc(Number(q.page_size)||50)));
    const from=' FROM guardian_links g LEFT JOIN users u ON u.id=g.student_id AND u.org_id=g.org_id AND u.role=\'student\' AND u.status=\'active\' LEFT JOIN orgs o ON o.id=g.org_id AND o.status=\'active\''+filter;
    const data=rows(db,`SELECT g.org_id,COUNT(*) total_count,
     SUM(g.status='pending' AND g.invite_expires_ms>? AND u.id IS NOT NULL AND o.id IS NOT NULL) pending_count,
     SUM(g.status='active' AND u.id IS NOT NULL AND o.id IS NOT NULL) active_count,
     SUM(g.status='pending' AND g.invite_expires_ms<=?) expired_count,
     SUM(g.status='revoked') revoked_count `+from+' GROUP BY g.org_id ORDER BY g.org_id LIMIT ? OFFSET ?',[now,now,...args,size,(page-1)*size])
     .map(item=>{
      const org=row(db,'SELECT status,contract_start,contract_end FROM orgs WHERE id=?',[item.org_id]);
      if(!org||org.status!=='active'||orgServiceError(org,now))return {...item,pending_count:0,active_count:0};
      // Group by persisted expiry, reuse the same strict canonical check, and
      // expose only aggregate counts (never individual expiry or link details).
      const grouped=rows(db,`SELECT u.account_expires_at,
       SUM(g.status='pending' AND g.invite_expires_ms>?) pending_count,SUM(g.status='active') active_count
       FROM guardian_links g JOIN users u ON u.id=g.student_id AND u.org_id=g.org_id
         AND u.role='student' AND u.status='active' WHERE g.org_id=?
       GROUP BY u.account_expires_at`,[now,item.org_id]);
      let pending_count=0,active_count=0;
      for(const sample of grouped)if(!accountExpiryError(sample,now)){
        pending_count+=Number(sample.pending_count||0);active_count+=Number(sample.active_count||0);
      }
      return {...item,pending_count,active_count};
     });
    return {data,total:row(db,'SELECT COUNT(DISTINCT g.org_id) n'+from,args).n,page,page_size:size};
   });
  }
 };
}

// Shared internal authorization proof for strictly scoped guardian notices.
export { sessionProof as requireGuardianSession, verifyOrgAdmin as verifyGuardianOrgAdmin, accountProof as guardianAccountProof, label as guardianStudentLabel };
