// Internal contract version review and externally completed evidence archive.
// This is NOT signing, payment, tax issuance, or an entitlement change.
import crypto from 'node:crypto';
import {row,rows,run,tx,now,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {auditAction,identityError} from './permissions.js';
import {parseContractVersion,verifyContractVersion} from './contract-version.js';
import {parseEvidencePdf,sendEvidencePdf} from './invoice-evidence.js';

const CONTENT=['title','party_a','party_b','start_date','end_date','amount_fen','terms'];
const REQUIRED=CONTENT.filter(k=>k!=='amount_fen');
const STATES=new Set(['draft','awaiting_org_review','review_confirmed','changes_requested','offline_recorded','archived']);
const HASH=/^[a-f0-9]{64}$/,REQUEST_ID=/^[A-Za-z0-9_-]{16,128}$/;
const err=(s,m,c)=>new HttpError(s,m,c);
function check(ok,s,m,c){if(!ok)throw err(s,m,c);}
function integral(v){return Number.isSafeInteger(v)&&v>0;}
function idValue(v){const n=Number(v);check(typeof v!=='boolean'&&/^[1-9]\d*$/.test(String(v))&&integral(n),404,'合同或版本不存在','not_found');return n;}
function missing(){throw err(404,'合同或版本不存在','not_found');}
function proof(ok){check(ok,409,'合同档案完整性无法确认，请人工核对','contract_integrity_failed');}
function body(b,allowed,required=allowed){
 check(b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(k=>allowed.includes(k))&&required.every(k=>Object.hasOwn(b,k)),400,'合同请求字段不合法','invalid_request');
}
function revision(b){check(integral(b.revision),400,'合同版本修订号不合法','invalid_contract_revision');}
function assertRevision(c,b){check(c.revision===b.revision,409,'合同已变更，请刷新后核对','stale_revision');}
function state(ok){check(ok,409,'当前合同状态不允许此操作','invalid_contract_state');}
function confirm(ok){check(ok===true,400,'须明确确认该项内部流程（不代表法律签署）','contract_confirmation_required');}
function reason(value,{required=false}={}){
 if(value===undefined&&!required)return '';
 check(typeof value==='string',400,'合同备注或理由不合法','invalid_contract_field');
 const s=value.replace(/\r\n/g,'\n').trim();
 check(s.length<501&&(!required||s.length>0)&&!/[\p{Cf}\p{Cs}]/u.test(s)&&!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(s.replace(/[\t\n]/g,'')),400,'合同备注或理由不合法','invalid_contract_field');
 return s;
}
function actualNo(v){
 check(typeof v==='string',400,'请输入实际线下合同号','invalid_contract_field');
 const s=v.trim();
 check(s.length>=4&&s.length<=100&&/^[\p{L}\p{N}][\p{L}\p{N} ._()（）/\-〔〕【】]{3,99}$/u.test(s),400,'实际线下合同号格式不合法','invalid_contract_field');
 return s;
}
const cnDay=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
function realDate(v){
 return typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&v>='0001-01-01'&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v&&v<=cnDay();
}
function signedDate(v){check(realDate(v),400,'实际线下签署日期不合法或尚未发生','invalid_contract_date');return v;}
function parsed(b,orgId){return parseContractVersion(Object.fromEntries(CONTENT.filter(k=>Object.hasOwn(b,k)).map(k=>[k,b[k]])),{orgId});}
function verifyActor(db,req,admin){
 const u=req.user,active=u&&row(db,'SELECT id,role,org_id,status,token_version FROM users WHERE id=?',[u.id]);
 check(active&&active.role===(admin?'platform_admin':'org_admin')&&active.role===u.role&&active.org_id===u.org_id&&Number(active.token_version||0)===Number(u.token_version||0)&&!req.auth?.scope&&!identityError(db,active),403,'登录身份已变更或无权访问合同档案','forbidden');
}
function readTx(db,fn){
 db.exec('BEGIN');
 try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}
}
const contract=(db,id)=>row(db,'SELECT * FROM org_contracts WHERE id=?',[id]);
const vr=(db,id)=>id==null?null:row(db,'SELECT * FROM org_contract_versions WHERE id=?',[id]);
const review=(db,id)=>id==null?null:row(db,'SELECT * FROM org_contract_reviews WHERE version_id=?',[id]);
const recordMeta=(db,id)=>row(db,'SELECT id,contract_id,org_id,version_id,review_id,content_hash,actual_contract_no,signed_at,recorded_by,recorded_at,sha256,size_bytes FROM org_contract_offline_records WHERE contract_id=?',[id]);
function scoped(db,req,id,admin){
 const c=contract(db,idValue(id));
 if(!c||!row(db,'SELECT id FROM orgs WHERE id=?',[c.org_id])||(!admin&&(c.org_id!==req.user.org_id||c.shared_version_id==null)))missing();
 return c;
}
function versionProof(c,v){
 proof(v&&v.contract_id===c.id&&v.org_id===c.org_id&&integral(v.number)&&integral(v.id)&&integral(v.created_by)&&typeof v.created_at==='string'&&v.created_at.length>0);
 verifyContractVersion(v,c.org_id);
 proof(v.shared_at===null?(v.shared_by===null&&v.share_revision===null):(typeof v.shared_at==='string'&&v.shared_at.length>0&&integral(v.shared_by)&&integral(v.share_revision)&&v.share_revision<=c.revision));
 return v;
}
function reviewProof(c,v,r){
 proof(r&&r.contract_id===c.id&&r.org_id===c.org_id&&r.version_id===v.id&&r.content_hash===v.content_hash&&v.shared_at!==null&&integral(r.reviewed_by)&&typeof r.reviewed_at==='string'&&integral(r.review_revision)&&r.review_revision>v.share_revision&&r.review_revision<=c.revision&&['confirm_for_offline_review','request_changes'].includes(r.decision)&&typeof r.reason==='string'&&(r.decision!=='request_changes'||r.reason.trim().length>0));
 return r;
}
function pin(c,v,b){
 assertRevision(c,b);
 check(integral(b.version_id)&&typeof b.content_hash==='string'&&HASH.test(b.content_hash),400,'合同版本和内容摘要不合法','invalid_contract_revision');
 check(v.id===b.version_id&&v.content_hash===b.content_hash,409,'所核对的合同版本或正文摘要已变化','stale_contract_version');
}
function recordProof(c,v,r,e){
 proof(e&&e.contract_id===c.id&&e.org_id===c.org_id&&e.version_id===v.id&&e.review_id===r.id&&e.content_hash===v.content_hash&&r.decision==='confirm_for_offline_review'&&c.confirmed_version_id===v.id&&c.shared_version_id===v.id&&typeof e.actual_contract_no==='string'&&e.actual_contract_no.length>=4&&e.actual_contract_no.length<=100&&realDate(e.signed_at)&&integral(e.recorded_by)&&typeof e.recorded_at==='string'&&HASH.test(e.sha256)&&integral(e.size_bytes)&&e.size_bytes<=5242880);
 return e;
}
function contractProof(db,c){
 proof(integral(c.org_id)&&integral(c.revision)&&STATES.has(c.status)&&integral(c.current_version_id));
 const current=versionProof(c,vr(db,c.current_version_id));
 const latest=row(db,'SELECT id FROM org_contract_versions WHERE contract_id=? AND org_id=? ORDER BY number DESC LIMIT 1',[c.id,c.org_id]);
 proof(latest?.id===current.id);
 const latestShared=row(db,'SELECT id FROM org_contract_versions WHERE contract_id=? AND org_id=? AND shared_at IS NOT NULL ORDER BY number DESC LIMIT 1',[c.id,c.org_id]);
 let shared=null,sharedReview=null;
 if(c.shared_version_id!==null){
  shared=versionProof(c,vr(db,c.shared_version_id));
  proof(latestShared?.id===shared.id&&shared.shared_at!==null&&shared.number<=current.number&&integral(c.shared_revision)&&c.shared_revision>=shared.share_revision&&c.shared_revision<=c.revision&&typeof c.shared_updated_at==='string');
  const r=review(db,shared.id);if(r)sharedReview=reviewProof(c,shared,r);
 }else proof(!latestShared&&c.shared_revision===null&&c.shared_updated_at===null);
 const st=c.status==='archived'?c.archived_from:c.status;
 if(c.status==='archived')proof(STATES.has(st)&&st!=='archived'&&integral(c.archived_by)&&typeof c.archived_at==='string'&&typeof c.archive_reason==='string'&&c.archive_reason.length>0);
 else proof(c.archived_from===null&&c.archived_at===null&&c.archived_by===null&&c.archive_reason===null);
 const record=recordMeta(db,c.id)||null;
 if(st==='draft')proof(current.shared_at===null&&(!shared||shared.id!==current.id)&&c.confirmed_version_id===null&&!review(db,current.id)&&!record);
 else{
  proof(shared?.id===current.id);
  if(st==='awaiting_org_review')proof(!sharedReview&&c.confirmed_version_id===null&&!record);
  else if(st==='changes_requested')proof(sharedReview?.decision==='request_changes'&&c.confirmed_version_id===null&&!record);
  else if(st==='review_confirmed')proof(sharedReview?.decision==='confirm_for_offline_review'&&c.confirmed_version_id===current.id&&!record);
  else if(st==='offline_recorded'){proof(c.confirmed_version_id===current.id&&sharedReview?.decision==='confirm_for_offline_review');recordProof(c,current,sharedReview,record);}
  else proof(false);
 }
 return {current,shared,sharedReview,record};
}
function versionDto(v,full=false){
 return {id:v.id,version_id:v.id,number:v.number,org_id:v.org_id,title:v.title,party_a:v.party_a,party_b:v.party_b,start_date:v.start_date,end_date:v.end_date,amount_fen:v.amount_fen,content_hash:v.content_hash,created_at:v.created_at,shared_at:v.shared_at,...(full?{terms:v.terms}:{})};
}
function reviewDto(r){return {id:r.id,version_id:r.version_id,content_hash:r.content_hash,decision:r.decision,reason:r.reason,reviewed_at:r.reviewed_at,reviewed_by:r.reviewed_by};}
function offlineDto(e){return e?{version_id:e.version_id,content_hash:e.content_hash,actual_contract_no:e.actual_contract_no,signed_at:e.signed_at,recorded_at:e.recorded_at,sha256:e.sha256,size_bytes:e.size_bytes}:null;}
function visibleStatus(c,admin){return admin||c.status==='archived'||c.current_version_id===c.shared_version_id?c.status:'shared_history';}
function dto(db,c,admin,detail=false){
 const p=contractProof(db,c),v=admin?p.current:p.shared;
 if(!v)missing();
 const status=visibleStatus(c,admin),terminal=['offline_recorded','archived'].includes(c.status);
 const confirmed=admin?c.confirmed_version_id:(p.sharedReview?.decision==='confirm_for_offline_review'?v.id:null);
 const out={id:c.id,org_id:c.org_id,org_name:row(db,'SELECT name FROM orgs WHERE id=?',[c.org_id]).name,title:v.title,status,revision:admin?c.revision:c.shared_revision,current_version_id:v.id,shared_version_id:c.shared_version_id,confirmed_version_id:confirmed,
  current_version:versionDto(v,detail),created_at:admin?c.created_at:v.created_at,updated_at:admin?c.updated_at:c.shared_updated_at,
  offline_record:offlineDto(p.record),archived_at:c.archived_at,
  can_create_version:admin&&!terminal,can_share:admin&&status==='draft',can_review:!admin&&status==='awaiting_org_review',can_record_offline:admin&&status==='review_confirmed',
  can_archive:admin&&c.status!=='archived',can_download:!!p.record};
 if(detail){
  const vs=rows(db,'SELECT * FROM org_contract_versions WHERE contract_id=? AND org_id=?'+(admin?'':' AND shared_at IS NOT NULL')+' ORDER BY number DESC',[c.id,c.org_id]);
  out.versions=vs.map(x=>versionDto(versionProof(c,x)));
  const byId=new Map(vs.map(x=>[x.id,x]));
  out.reviews=rows(db,'SELECT r.* FROM org_contract_reviews r JOIN org_contract_versions v ON v.id=r.version_id AND v.contract_id=r.contract_id AND v.org_id=r.org_id WHERE r.contract_id=? AND r.org_id=?'+(admin?'':' AND v.shared_at IS NOT NULL')+' ORDER BY r.id DESC',[c.id,c.org_id]).map(r=>reviewDto(reviewProof(c,byId.get(r.version_id),r)));
  out.archive_reason=admin?c.archive_reason:null;
 }
 return out;
}
function addVersion(db,c,fields,actor,number){
 return insertRow(db,'org_contract_versions',{contract_id:c.id,org_id:c.org_id,number,...fields,created_by:actor,created_at:now()});
}
function change(db,c,status,fields){
 const keys=Object.keys(fields),values=keys.map(k=>fields[k]);
 check(run(db,'UPDATE org_contracts SET status=?,revision=revision+1,updated_at=?'+keys.map(k=>','+k+'=?').join('')+' WHERE id=? AND org_id=? AND revision=? AND status=?',[status,now(),...values,c.id,c.org_id,c.revision,c.status]).changes===1,409,'合同已变更，请刷新后核对','stale_revision');
 return contract(db,c.id);
}
function audit(db,req,c,action,v,extra={}){
 auditAction(db,req,{action:'contract.'+action,target_type:'org_contract',target_id:c.id,org_id:c.org_id,detail:{status:c.status,revision:c.revision,version_id:v.id,content_hash:v.content_hash,...extra}});
}
function paging(v,d,max){const n=Number(v);return Number.isFinite(n)?Math.max(1,Math.min(max,Math.trunc(n)||d)):d;}
export function createContractManager(db){
 return {
  list(req,admin){
   return readTx(db,()=>{
    verifyActor(db,req,admin);
    const q=req.query||{},where=[],args=[],statusExpr=admin?'c.status':"CASE WHEN c.status='archived' THEN 'archived' WHEN c.current_version_id=c.shared_version_id THEN c.status ELSE 'shared_history' END";
    const visible=admin?'c.current_version_id':'c.shared_version_id';
    if(!admin){where.push('c.org_id=?','v.shared_at IS NOT NULL');args.push(req.user.org_id);}
    if(admin&&q.org_id!==undefined&&q.org_id!==''){where.push('c.org_id=?');args.push(idValue(q.org_id));}
    if(q.status!==undefined&&q.status!==''&&q.status!=='all'){where.push(statusExpr+'=?');args.push(String(q.status).slice(0,40));}
    if(q.q!==undefined&&String(q.q).trim()){where.push('instr(v.title,?)>0');args.push(String(q.q).trim().slice(0,120));}
    const from=' FROM org_contracts c JOIN orgs o ON o.id=c.org_id JOIN org_contract_versions v ON v.id='+visible+' AND v.contract_id=c.id AND v.org_id=c.org_id'+(where.length?' WHERE '+where.join(' AND '):'');
    const page=paging(q.page,1,1000000),size=paging(q.page_size,50,100);
    const data=rows(db,'SELECT c.*'+from+' ORDER BY c.id DESC LIMIT ? OFFSET ?',[...args,size,(page-1)*size]).map(c=>dto(db,c,admin));
    return {data,total:row(db,'SELECT COUNT(*) n'+from,args).n,page,page_size:size};
   });
  },
  get(req,id,admin){return readTx(db,()=>{verifyActor(db,req,admin);return dto(db,scoped(db,req,id,admin),admin,true);});},
  getVersion(req,id,vid,admin){
   return readTx(db,()=>{verifyActor(db,req,admin);const c=scoped(db,req,id,admin);contractProof(db,c);
    const v=vr(db,idValue(vid));if(!v||v.contract_id!==c.id||v.org_id!==c.org_id||(!admin&&v.shared_at===null))missing();
    return versionDto(versionProof(c,v),true);
   });
  },
  create(req,b){
   body(b,['org_id','request_id',...CONTENT],['org_id','request_id',...REQUIRED]);
   check(integral(b.org_id)&&typeof b.request_id==='string'&&REQUEST_ID.test(b.request_id),400,'机构或合同申请编号不合法','invalid_request');
   const fields=parsed(b,b.org_id),digest=crypto.createHash('sha256').update(b.request_id).digest('hex');
   return tx(db,()=>{
    verifyActor(db,req,true);
    if(!row(db,'SELECT id FROM orgs WHERE id=?',[b.org_id]))missing();
    const prior=row(db,'SELECT * FROM org_contracts WHERE org_id=? AND request_digest=?',[b.org_id,digest]);
    if(prior){
     const first=versionProof(prior,row(db,'SELECT * FROM org_contract_versions WHERE contract_id=? AND org_id=? AND number=1',[prior.id,prior.org_id]));
     check(first.content_hash===fields.content_hash,409,'同一合同创建编号已用于不同内容','contract_request_conflict');
     return {fresh:false,data:dto(db,prior,true,true)};
    }
    const at=now(),id=insertRow(db,'org_contracts',{org_id:b.org_id,request_digest:digest,created_by:req.user.id,status:'draft',revision:1,created_at:at,updated_at:at});
    let c=contract(db,id);const vid=addVersion(db,c,fields,req.user.id,1);
    run(db,'UPDATE org_contracts SET current_version_id=? WHERE id=?',[vid,id]);c=contract(db,id);
    audit(db,req,c,'create',vr(db,vid));return {fresh:true,data:dto(db,c,true,true)};
   });
  },
  version(req,id,b){
   body(b,['revision',...CONTENT],['revision',...REQUIRED]);revision(b);
   return tx(db,()=>{
    verifyActor(db,req,true);const c=scoped(db,req,id,true),p=contractProof(db,c);assertRevision(c,b);state(!['offline_recorded','archived'].includes(c.status));
    const fields=parsed(b,c.org_id),vid=addVersion(db,c,fields,req.user.id,p.current.number+1);
    const next=change(db,c,'draft',{current_version_id:vid,confirmed_version_id:null});audit(db,req,next,'new_version',vr(db,vid));
    return dto(db,next,true,true);
   });
  },
  share(req,id,b){
   body(b,['revision','version_id','content_hash','confirm']);revision(b);confirm(b.confirm);
   return tx(db,()=>{
    verifyActor(db,req,true);const c=scoped(db,req,id,true),p=contractProof(db,c);pin(c,p.current,b);state(c.status==='draft'&&p.current.shared_at===null);
    const at=now(),v=p.current;
    check(run(db,'UPDATE org_contract_versions SET shared_at=?,shared_by=?,share_revision=? WHERE id=? AND contract_id=? AND org_id=? AND shared_at IS NULL',[at,req.user.id,c.revision+1,v.id,c.id,c.org_id]).changes===1,409,'合同版本已分享，请刷新','stale_revision');
    const next=change(db,c,'awaiting_org_review',{shared_version_id:v.id,confirmed_version_id:null,shared_revision:c.revision+1,shared_updated_at:at});
    audit(db,req,next,'share_review',v);return dto(db,next,true,true);
   });
  },
  review(req,id,b){
   body(b,['revision','version_id','content_hash','decision','confirmed_read','reason'],['revision','version_id','content_hash','decision','confirmed_read']);revision(b);confirm(b.confirmed_read);
   check(['confirm_for_offline_review','request_changes'].includes(b.decision),400,'机构审核决定不合法','invalid_request');
   const why=reason(b.reason,{required:b.decision==='request_changes'});
   return tx(db,()=>{
    verifyActor(db,req,false);const c=scoped(db,req,id,false),p=contractProof(db,c);
    // Never reveal a hidden platform draft's actual revision to the institution.
    state(c.status==='awaiting_org_review'&&p.shared?.id===p.current.id);
    pin(c,p.current,b);
    const v=p.current,at=now(),confirmed=b.decision==='confirm_for_offline_review';
    insertRow(db,'org_contract_reviews',{contract_id:c.id,org_id:c.org_id,version_id:v.id,content_hash:v.content_hash,reviewed_by:req.user.id,decision:b.decision,reason:why,reviewed_at:at,review_revision:c.revision+1});
    const next=change(db,c,confirmed?'review_confirmed':'changes_requested',{confirmed_version_id:confirmed?v.id:null,shared_revision:c.revision+1,shared_updated_at:at});
    audit(db,req,next,b.decision,v);return dto(db,next,false,true);
   });
  },
  offline(req,id,b){
   body(b,['revision','version_id','content_hash','actual_contract_no','signed_at','evidence_base64','confirmed_already_signed_offline']);revision(b);confirm(b.confirmed_already_signed_offline);
   const no=actualNo(b.actual_contract_no),signed_at=signedDate(b.signed_at),pdf=parseEvidencePdf(b.evidence_base64);
   return tx(db,()=>{
    verifyActor(db,req,true);const c=scoped(db,req,id,true),p=contractProof(db,c);pin(c,p.current,b);state(c.status==='review_confirmed'&&p.shared?.id===p.current.id&&c.confirmed_version_id===p.current.id);
    const v=p.current,r=p.sharedReview;
    check(!row(db,'SELECT id FROM org_contract_offline_records WHERE actual_contract_no=? COLLATE NOCASE OR sha256=?',[no,pdf.sha256]),409,'该实际合同号或 PDF 已被登记，请人工核对','contract_evidence_conflict');
    const at=now();
    run(db,'INSERT INTO org_contract_offline_records(contract_id,org_id,version_id,review_id,content_hash,actual_contract_no,signed_at,recorded_by,recorded_at,sha256,size_bytes,pdf_blob) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[c.id,c.org_id,v.id,r.id,v.content_hash,no,signed_at,req.user.id,at,pdf.sha256,pdf.size_bytes,pdf.bytes]);
    const next=change(db,c,'offline_recorded',{shared_revision:c.revision+1,shared_updated_at:at});
    audit(db,req,next,'offline_record',v,{evidence_hash:pdf.sha256});return dto(db,next,true,true);
   });
  },
  archive(req,id,b){
   body(b,['revision','reason','confirm']);revision(b);confirm(b.confirm);const why=reason(b.reason,{required:true});
   return tx(db,()=>{
    verifyActor(db,req,true);const c=scoped(db,req,id,true),p=contractProof(db,c);assertRevision(c,b);state(c.status!=='archived');
    const next=change(db,c,'archived',{archived_from:c.status,archived_by:req.user.id,archived_at:now(),archive_reason:why});
    audit(db,req,next,'archive',p.current);return dto(db,next,true,true);
   });
  },
  evidence(req,id,admin,reply){
   return readTx(db,()=>{
    verifyActor(db,req,admin);const c=scoped(db,req,id,admin),p=contractProof(db,c);
    if(!p.record||(!admin&&p.record.version_id!==p.shared?.id))missing();
    const blob=row(db,'SELECT pdf_blob FROM org_contract_offline_records WHERE id=? AND contract_id=? AND org_id=? AND version_id=? AND content_hash=?',[p.record.id,c.id,c.org_id,p.record.version_id,p.record.content_hash]);
    proof(blob);return sendEvidencePdf(reply,'contract',blob.pdf_blob,p.record.sha256,p.record.size_bytes);
   });
  }
 };
}
