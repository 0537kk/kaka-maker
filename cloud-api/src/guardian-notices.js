import {accountExpiryError} from './account-expiry.js';
// Internal, explicitly consented one-to-one learning-summary reminders.
// No external provider client, openid, free-text, URL, schedule or automatic delivery.
import crypto from 'node:crypto';
import {row,rows,run,tx,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {auditAction} from './permissions.js';
import {guardianConfig} from './guardian-security.js';
import {requireGuardianSession,verifyGuardianOrgAdmin,guardianAccountProof,guardianStudentLabel} from './guardian-accounts.js';

const MESSAGE='学习摘要可查看，请登录家长摘要核对。',TEMPLATE='learning_summary_available',SCOPE='learning_summary';
const DAY=86400000,REQUEST_ID=/^[A-Za-z0-9_-]{16,128}$/;
const err=(s,m,c)=>new HttpError(s,m,c);
const iso=v=>v==null?null:new Date(v).toISOString(),validId=v=>Number.isSafeInteger(v)&&v>0;
function check(ok,s,m,c){if(!ok)throw err(s,m,c);}
const missing=()=>err(404,'该家长授权或提醒不存在','not_found');
const unavailable=()=>err(503,'家长学习报告服务暂未启用','guardian_unavailable');
function state(ok){check(ok,409,'机构尚未启用站内提醒、家长未同意或授权已失效','guardian_notice_unavailable');}
function body(b,fields){
 check(b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(k=>fields.includes(k))&&fields.every(k=>Object.hasOwn(b,k)),400,'家长提醒请求仅支持固定字段','invalid_request');
}
function confirm(v){check(v===true,400,'须明确确认本次站内提醒或设置','guardian_notice_confirmation_required');}
function noQuery(req){check(!Object.keys(req.query||{}).length,400,'提醒接口不接受额外查询参数','invalid_request');}
function idValue(v){const n=Number(v);if(typeof v==='object'||typeof v==='boolean'||!/^[1-9]\d*$/.test(String(v))||!validId(n))throw missing();return n;}
function pagination(req){
 const q=req.query||{};check(Object.keys(q).every(k=>['page','page_size'].includes(k)),400,'仅支持提醒分页参数','invalid_request');
 const n=(value,fallback,max)=>{
  if(value===undefined)return fallback;
  const v=Number(value);check(typeof value==='string'&&/^[1-9]\d*$/.test(value)&&validId(v),400,'提醒分页参数不合法','invalid_request');return Math.min(v,max);
 };
 const page=n(q.page,1,1000000),size=n(q.page_size,20,100);
 return {page,page_size:size,offset:(page-1)*size};
}
function readTx(db,fn){db.exec('BEGIN');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}
function assertEnabled(){if(!guardianConfig().available)throw unavailable();}
function orgEnabled(db,id){return row(db,'SELECT internal_enabled FROM guardian_notice_org_settings WHERE org_id=?',[id])?.internal_enabled===1;}
function settingsDto(db,id){return {internal_enabled:orgEnabled(db,id),scope:SCOPE,wechat_available:false,guardian_available:guardianConfig().available};}
function account(db,id){return row(db,'SELECT id,link_id,created_ms,consent_scope FROM guardian_accounts WHERE id=?',[id]);}
function preference(db,p){
 const a=p.session?.account_id??p.account.id,l=p.link;
 const pref=row(db,'SELECT * FROM guardian_notice_preferences WHERE account_id=?',[a]);
 if(pref)check(pref.link_id===l.id&&pref.org_id===l.org_id&&[0,1].includes(pref.internal_enabled)&&(!pref.internal_enabled||validId(pref.opted_in_ms)&&pref.opted_in_ms>=l.claimed_ms),409,'家长提醒授权记录不一致，请人工核对','guardian_notice_integrity_failed');
 return pref;
}
function prefDto(db,p){return {internal_enabled:preference(db,p)?.internal_enabled===1,org_enabled:orgEnabled(db,p.link.org_id),wechat_available:false};}
function recipient(db,l,now=Date.now()){
 const a=row(db,'SELECT id,link_id,created_ms,consent_scope FROM guardian_accounts WHERE link_id=?',[l.id]);
 const proof=guardianAccountProof(db,a,now);
 return proof&&proof.link.id===l.id&&proof.link.org_id===l.org_id?{...proof,account:a}:null;
}
function audit(db,req,orgId,action,targetId,detail={}){
 auditAction(db,req,{action:'guardian_notice.'+action,target_type:'guardian_notice',target_id:targetId,org_id:orgId,detail});
}
function dto(n,org=false){
 check(n.template===TEMPLATE&&['unread','read','cancelled'].includes(n.status),409,'提醒档案内容不一致，请人工核对','guardian_notice_integrity_failed');
 const common={id:n.id,status:n.status,message:MESSAGE,created_at:iso(n.created_ms),read_at:iso(n.read_ms)};
 return org?{...common,link_id:n.link_id,student_id:n.student_id,relationship:n.relationship,cancelled_at:iso(n.cancelled_ms)}:common;
}
function quota(db,l,now){
 const start=now-DAY;
 const perLink=row(db,'SELECT COUNT(*) n,MIN(created_ms) oldest FROM guardian_notices WHERE org_id=? AND link_id=? AND created_ms>?',[l.org_id,l.id,start]);
 const institution=row(db,'SELECT COUNT(*) n,MIN(created_ms) oldest FROM guardian_notices WHERE org_id=? AND created_ms>?',[l.org_id,start]);
 const wait=Math.max(perLink.n>=1?perLink.oldest+DAY-now:0,institution.n>=100?institution.oldest+DAY-now:0);
 if(wait>0){const e=err(429,'今日提醒额度已达上限，请稍后再试','guardian_notice_rate_limited');e.retryAfter=Math.max(1,Math.ceil(wait/1000));throw e;}
}
function cancelUnread(db,p,now){
 return run(db,"UPDATE guardian_notices SET status='cancelled',cancelled_ms=MAX(created_ms,?) WHERE org_id=? AND account_id=? AND link_id=? AND status='unread'",[now,p.link.org_id,p.session.account_id,p.link.id]).changes;
}
function ownNotice(db,p,n){
 return n&&n.org_id===p.link.org_id&&n.link_id===p.link.id&&n.account_id===p.session.account_id&&n.student_id===p.link.student_id&&n.relationship===p.link.relationship&&n.template===TEMPLATE&&n.status!=='cancelled';
}
// Explicitly permanent negative readiness until a separately verified provider
// contract and real consent flow are developed. No env flag can enable it.
export function guardianWechatStatus(){return {mode:'not_connected',available:false,reason:'provider_contract_not_verified'};}
export function createGuardianNoticeManager(db){
 return {
  orgSettings(req){return readTx(db,()=>{noQuery(req);const u=verifyGuardianOrgAdmin(db,req);return {data:settingsDto(db,u.org_id)};});},
  setOrgSettings(req){
   noQuery(req);const b=req.body;body(b,['internal_enabled','confirm']);confirm(b.confirm);
   check(typeof b.internal_enabled==='boolean',400,'提醒启用状态必须为布尔值','invalid_request');
   return tx(db,()=>{
    const u=verifyGuardianOrgAdmin(db,req);if(b.internal_enabled)assertEnabled();
    const prev=row(db,'SELECT internal_enabled FROM guardian_notice_org_settings WHERE org_id=?',[u.org_id]),enabled=b.internal_enabled?1:0,now=Date.now();
    if(!prev){insertRow(db,'guardian_notice_org_settings',{org_id:u.org_id,internal_enabled:enabled,updated_by:u.id,updated_ms:now});audit(db,req,u.org_id,'org_setting',u.org_id,{internal_enabled:b.internal_enabled});}
    else if(prev.internal_enabled!==enabled){run(db,'UPDATE guardian_notice_org_settings SET internal_enabled=?,updated_by=?,updated_ms=? WHERE org_id=?',[enabled,u.id,now,u.org_id]);audit(db,req,u.org_id,'org_setting',u.org_id,{internal_enabled:b.internal_enabled});}
    return {data:settingsDto(db,u.org_id)};
   });
  },
  recipients(req){
   return readTx(db,()=>{
    const u=verifyGuardianOrgAdmin(db,req),pg=pagination(req),now=Date.now();
    if(!guardianConfig().available)return {data:[],total:0,page:pg.page,page_size:pg.page_size};
    // Only exact, currently eligible accounts with an affirmative preference;
    // never enumerate login IDs, raw invitations, passwords, sessions or OpenIDs.
    const from=` FROM guardian_notice_preferences p JOIN guardian_accounts a ON a.id=p.account_id AND a.link_id=p.link_id AND a.consent_scope='learning_summary'
      JOIN guardian_links l ON l.id=p.link_id AND l.org_id=p.org_id AND l.status='active' AND l.scope='learning_summary' AND l.consent_verified=1 AND l.claimed_ms=a.created_ms AND l.invite_digest IS NULL AND l.revoked_ms IS NULL
      JOIN users s ON s.id=l.student_id AND s.org_id=l.org_id AND s.role='student' AND s.status='active'
      JOIN orgs o ON o.id=l.org_id AND o.status='active'
      WHERE p.org_id=? AND p.internal_enabled=1 AND p.opted_in_ms>=l.claimed_ms AND l.claimed_ms>0 AND l.claimed_ms<=? AND p.opted_in_ms<=?`;
    const args=[u.org_id,now,now],data=[];
    // Exact eligibility precedes pagination and counts. The persisted deadline
    // is validated by the same canonical JS proof as the send transaction.
    // Bounded keyset batches avoid materializing every recipient in memory.
    let before=null,total=0;
    for(;;){
      const batch=rows(db,'SELECT l.id link_id,l.student_id,s.name,s.account_expires_at,l.relationship'+from+
        (before===null?'':' AND l.id<?')+' ORDER BY l.id DESC LIMIT 500',before===null?args:[...args,before]);
      for(const x of batch){
        if(accountExpiryError(x,now))continue;
        if(total>=pg.offset&&data.length<pg.page_size)data.push({link_id:x.link_id,student_id:x.student_id,student_name:guardianStudentLabel(x),relationship:x.relationship});
        total++;
      }
      if(batch.length<500)break;
      before=batch[batch.length-1].link_id;
    }
    return {data,total,page:pg.page,page_size:pg.page_size};
   });
  },
  orgHistory(req){
   return readTx(db,()=>{
    const u=verifyGuardianOrgAdmin(db,req),pg=pagination(req);
    const from=' FROM guardian_notices n JOIN guardian_links l ON l.id=n.link_id AND l.org_id=n.org_id AND l.student_id=n.student_id AND l.relationship=n.relationship JOIN guardian_accounts a ON a.id=n.account_id AND a.link_id=n.link_id WHERE n.org_id=?';
    return {data:rows(db,'SELECT n.*'+from+' ORDER BY n.id DESC LIMIT ? OFFSET ?',[u.org_id,pg.page_size,pg.offset]).map(n=>dto(n,true)),total:row(db,'SELECT COUNT(*) n'+from,[u.org_id]).n,page:pg.page,page_size:pg.page_size};
   });
  },
  send(req,reply){
   noQuery(req);const b=req.body;body(b,['link_id','request_id','confirm']);confirm(b.confirm);
   check(validId(b.link_id)&&typeof b.request_id==='string'&&REQUEST_ID.test(b.request_id),400,'家长提醒对象或请求编号不合法','invalid_request');
   const digest=crypto.createHash('sha256').update(b.request_id).digest('hex');
   const result=tx(db,()=>{
    const u=verifyGuardianOrgAdmin(db,req);
    const l=row(db,'SELECT * FROM guardian_links WHERE id=? AND org_id=?',[b.link_id,u.org_id]);if(!l)throw missing();
    const prior=row(db,'SELECT * FROM guardian_notices WHERE org_id=? AND request_digest=?',[u.org_id,digest]);
    if(prior){
     check(prior.link_id===l.id,409,'同一提醒请求编号已用于不同对象','guardian_notice_request_conflict');
     check(prior.student_id===l.student_id&&prior.relationship===l.relationship&&!!row(db,'SELECT id FROM guardian_accounts WHERE id=? AND link_id=?',[prior.account_id,l.id]),409,'家长提醒档案不一致','guardian_notice_integrity_failed');
     return {fresh:false,data:dto(prior,true)};
    }
    assertEnabled();state(orgEnabled(db,u.org_id));
    const now=Date.now(),p=recipient(db,l,now);state(!!p);
    const pref=preference(db,p);state(pref?.internal_enabled===1&&pref.opted_in_ms<=now);
    quota(db,l,now);
    const id=insertRow(db,'guardian_notices',{org_id:u.org_id,link_id:l.id,account_id:p.account.id,student_id:l.student_id,relationship:l.relationship,request_digest:digest,sender_id:u.id,template:TEMPLATE,status:'unread',created_ms:now});
    audit(db,req,u.org_id,'send',id,{link_id:l.id});
    return {fresh:true,data:dto(row(db,'SELECT * FROM guardian_notices WHERE id=?',[id]),true)};
   });
   return reply.code(result.fresh?201:200).send({data:result.data});
  },
  preferences(req){return readTx(db,()=>{const p=requireGuardianSession(db,req);return {data:prefDto(db,p)};});},
  setPreferences(req){
   const b=req.body;body(b,['internal_enabled','confirm']);confirm(b.confirm);
   check(typeof b.internal_enabled==='boolean',400,'提醒偏好必须为布尔值','invalid_request');
   return tx(db,()=>{
    const p=requireGuardianSession(db,req),old=preference(db,p),now=Date.now(),enabled=b.internal_enabled?1:0;
    if(!old){insertRow(db,'guardian_notice_preferences',{account_id:p.session.account_id,link_id:p.link.id,org_id:p.link.org_id,internal_enabled:enabled,opted_in_ms:enabled?now:null,opted_out_ms:enabled?null:now,updated_ms:now});}
    else if(old.internal_enabled!==enabled){run(db,'UPDATE guardian_notice_preferences SET internal_enabled=?,opted_in_ms=?,opted_out_ms=?,updated_ms=? WHERE account_id=? AND link_id=? AND org_id=?',[enabled,enabled?now:old.opted_in_ms,enabled?old.opted_out_ms:now,now,p.session.account_id,p.link.id,p.link.org_id]);}
    const cancelled=enabled?0:cancelUnread(db,p,now);
    if(!old||old.internal_enabled!==enabled||cancelled) audit(db,{},p.link.org_id,enabled?'opt_in':'opt_out',p.link.id,{cancelled_count:cancelled});
    return {data:prefDto(db,p)};
   });
  },
  notices(req){
   return readTx(db,()=>{
    const pg=pagination(req),p=requireGuardianSession(db,req,{allowQuery:true});
    if(preference(db,p)?.internal_enabled!==1)return {data:[],total:0,page:pg.page,page_size:pg.page_size};
    const a=[p.link.org_id,p.link.id,p.session.account_id,p.link.student_id,p.link.relationship,TEMPLATE],w=" FROM guardian_notices WHERE org_id=? AND link_id=? AND account_id=? AND student_id=? AND relationship=? AND template=? AND status IN ('unread','read')";
    return {data:rows(db,'SELECT *'+w+' ORDER BY id DESC LIMIT ? OFFSET ?',[...a,pg.page_size,pg.offset]).map(n=>dto(n)),total:row(db,'SELECT COUNT(*) n'+w,a).n,page:pg.page,page_size:pg.page_size};
   });
  },
  read(req){
   const b=req.body;body(b,['confirm']);confirm(b.confirm);
   return tx(db,()=>{
    const p=requireGuardianSession(db,req);if(preference(db,p)?.internal_enabled!==1)throw missing();
    const id=idValue(req.params.id),n=row(db,'SELECT * FROM guardian_notices WHERE id=? AND org_id=? AND link_id=? AND account_id=?',[id,p.link.org_id,p.link.id,p.session.account_id]);
    if(!ownNotice(db,p,n))throw missing();
    if(n.status==='unread'){
     const now=Date.now();run(db,"UPDATE guardian_notices SET status='read',read_ms=MAX(created_ms,?) WHERE id=? AND org_id=? AND account_id=? AND link_id=? AND status='unread'",[now,n.id,p.link.org_id,p.session.account_id,p.link.id]);
     audit(db,{},p.link.org_id,'read',n.id,{link_id:p.link.id});
    }
    return {data:dto(row(db,'SELECT * FROM guardian_notices WHERE id=?',[n.id]))};
   });
  },
  wechatStatus(req){return readTx(db,()=>{requireGuardianSession(db,req);return {data:guardianWechatStatus()};});}
 };
}
