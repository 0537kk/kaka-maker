// Internal invoice application and external evidence recording. No authority
// is contacted: numbers, issuer, dates and PDFs must come from actual external
// records explicitly confirmed by an authorized platform administrator.
import crypto from 'node:crypto';
import {row,rows,run,tx,now,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {auditAction} from './permissions.js';
import {parseEvidencePdf,sendEvidencePdf} from './invoice-evidence.js';
const BLOCK_REFUND=new Set(['pending','approved']);
const ACTIVE_REFUND=new Set(['requested','processing','unknown','not_found','abnormal','completed']);
const REQUEST_ID=/^[A-Za-z0-9_-]{16,128}$/;
const err=(s,m,c)=>new HttpError(s,m,c);
function check(ok,s,m,c){if(!ok)throw err(s,m,c);}
const plain=o=>o&&typeof o==='object'&&!Array.isArray(o);
const get=(db,id)=>row(db,'SELECT * FROM invoice_requests WHERE id=?',[id]);
const order=(db,id)=>row(db,'SELECT * FROM recharge_orders WHERE id=?',[id]);
const refund=(db,id)=>row(db,'SELECT status FROM recharge_refunds WHERE order_id=?',[id]);
const liveInvoice=(db,id)=>row(db,"SELECT id,status FROM invoice_requests WHERE order_id=? AND status IN ('pending','approved','issued','corrected')",[id]);
function idValue(v){const n=Number(v);check(typeof v!=='boolean'&&/^[1-9]\d*$/.test(String(v))&&Number.isSafeInteger(n),404,'发票或充值订单不存在','not_found');return n;}
function text(v,min,max,{single=true}={}){
 check(typeof v==='string'&&v.trim().length>=min&&v.trim().length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(v)&&(!single||!/[\t\r\n]/.test(v)),400,'发票字段内容或长度不合法','invalid_invoice_field');
 return v.trim();
}
function optionalText(v,max=500){return v===undefined?'':text(v,0,max,{single:false});}
function body(b,allowed,required=[]){
 check(plain(b)&&Object.keys(b).every(k=>allowed.includes(k))&&required.every(k=>Object.hasOwn(b,k)),400,'发票请求字段不合法','invalid_request');
}
function revision(b){check(Number.isSafeInteger(b.revision)&&b.revision>0,400,'发票版本号不合法','invalid_invoice_revision');}
function assertRevision(i,b){check(i.revision===b.revision,409,'发票记录已变更，请刷新后重试','stale_revision');}
function assertStatus(i,status){check(i.status===status,409,'当前发票状态不允许此操作','invalid_invoice_state');}
const cnDay=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
function date(v,lower){
 check(typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v&&v<=cnDay(Date.now())&&(!lower||v>=lower),400,'发票实际开具或纠正日期不合法','invalid_invoice_date');
 return v;
}
function paidProof(db,o){
 check(o&&o.checkout_version===1&&o.channel==='wechat'&&o.pay_method==='wechat'&&o.status==='paid'&&o.payment_state==='paid'&&['SUCCESS','REFUND'].includes(o.provider_trade_state)&&
   typeof o.out_trade_no==='string'&&/^KK[a-f0-9]{30}$/.test(o.out_trade_no)&&typeof o.transaction_id==='string'&&/^[A-Za-z0-9_-]{1,32}$/.test(o.transaction_id)&&
   typeof o.app_id==='string'&&/^wx[A-Za-z0-9]{16,30}$/.test(o.app_id)&&typeof o.merchant_id==='string'&&/^\d{6,32}$/.test(o.merchant_id)&&
   Number.isSafeInteger(o.amount_fen)&&o.amount_fen>0&&o.amount_fen<=10000000&&o.amount===o.amount_fen/100&&
   Number.isSafeInteger(o.points_per_yuan)&&o.points_per_yuan>0&&o.points_per_yuan<=1000000&&Number.isSafeInteger(o.points)&&o.points>0&&o.points===Number((BigInt(o.amount_fen)*BigInt(o.points_per_yuan)+50n)/100n)&&
   Number.isSafeInteger(o.org_id)&&o.org_id>0&&Number.isSafeInteger(o.user_id)&&o.user_id>0&&typeof o.paid_at==='string'&&Number.isFinite(Date.parse(o.paid_at)),
   409,'仅真实已入账且有微信支付凭据的订单支持发票申请','invoice_order_invalid');
 const receipt=row(db,'SELECT * FROM recharge_payment_receipts WHERE order_id=?',[o.id]),ledger=rows(db,"SELECT * FROM point_ledger WHERE ref_type='recharge_order' AND ref_id=?",[o.id]);
 check(receipt?.channel==='wechat'&&receipt.transaction_id===o.transaction_id&&receipt.points===o.points&&ledger.length===1&&ledger[0].org_id===o.org_id&&ledger[0].user_id===o.user_id&&ledger[0].kind==='recharge'&&ledger[0].points===o.points&&row(db,'SELECT id FROM orgs WHERE id=?',[o.org_id]),
   409,'原订单支付收据、充值账本或机构不符，请人工核对','invoice_order_invalid');
 // No dependency on current merchant credentials. An institution's historic
 // authenticated payment evidence remains valid after a merchant is rotated.
 return o;
}
function noRefund(db,o){
 const r=refund(db,o.id);
 check(o.provider_trade_state==='SUCCESS'&&(!r||!ACTIVE_REFUND.has(r.status)),409,'原订单正在申请退款、已退款或需核对，不能申请或开具新发票','invoice_refund_conflict');
}
function invoiceProof(db,i,allowRefund=false){
 const o=paidProof(db,order(db,i.order_id));
 check(o.org_id===i.org_id&&o.amount_fen===i.amount_fen&&o.out_trade_no===i.out_trade_no&&o.transaction_id===i.transaction_id&&o.app_id===i.app_id&&o.merchant_id===i.merchant_id,
   409,'发票记录与原订单快照不符，请人工核对','invoice_order_invalid');
 if(!allowRefund)noRefund(db,o);
 return o;
}
function scoped(db,req,id,admin){
 const i=get(db,idValue(id));
 const linked=i&&order(db,i.order_id);
 check(i&&linked&&linked.org_id===i.org_id&&(admin||i.org_id===Number(req.user.org_id)),404,'发票记录不存在','not_found');
 return i;
}
function evidenceMeta(db,id){return rows(db,'SELECT kind,sha256,size_bytes,created_at FROM invoice_evidence WHERE invoice_id=? ORDER BY id',[id]);}
function taxFollowup(db,i){
 if(i.status!=='issued')return false;
 const r=refund(db,i.order_id),o=order(db,i.order_id);
 return !!(r&&ACTIVE_REFUND.has(r.status)||o?.provider_trade_state==='REFUND');
}
function dto(db,i,admin,detail=false){
 if(!i)return null;
 let eligible=false,correctable=false;
 if(i.status==='approved')try{invoiceProof(db,i);eligible=true;}catch{/* expose no guessed ability */}
 if(i.status==='issued')try{invoiceProof(db,i,true);correctable=true;}catch{/* manually review */}
 return {id:i.id,order_id:i.order_id,org_id:i.org_id,out_trade_no:i.out_trade_no,amount_fen:i.amount_fen,buyer_title:i.buyer_title,invoice_kind:i.invoice_kind,
  ...(detail?{taxpayer_id:i.taxpayer_id}:{}),remark:i.remark,status:i.status,revision:i.revision,requested_at:i.requested_at,updated_at:i.updated_at,
  reviewed_at:i.reviewed_at??null,review_reason:i.review_reason??null,withdrawn_at:i.withdrawn_at??null,withdraw_reason:i.withdraw_reason??null,cancelled_at:i.cancelled_at??null,cancel_reason:i.cancel_reason??null,
  issued_at:i.issued_at??null,actual_invoice_no:i.actual_invoice_no??null,invoice_code:i.invoice_code??null,medium:i.medium??null,issuer_title:i.issuer_title??null,
  corrected_at:i.corrected_at??null,correction_method:i.correction_method??null,actual_reference:i.actual_reference??null,correction_reason:i.correction_reason??null,
  evidence:evidenceMeta(db,i.id),tax_followup_required:taxFollowup(db,i),can_withdraw:!admin&&i.status==='pending',can_review:admin&&i.status==='pending',
  can_cancel:admin&&i.status==='approved',can_issue:admin&&i.status==='approved'&&eligible,can_correct:admin&&i.status==='issued'&&correctable};
}
export function invoiceOrderSummary(db,o,admin=false){
 if(!db)return {can_request_invoice:false,invoice_id:null,invoice_status:null};
 const latest=row(db,'SELECT id,status FROM invoice_requests WHERE order_id=? ORDER BY id DESC LIMIT 1',[o.id]);
 let can=false;
 if(!admin&&!liveInvoice(db,o.id)){try{paidProof(db,o);noRefund(db,o);can=true;}catch{/* no eligibility from an untrusted order */}}
 return {can_request_invoice:can,invoice_id:latest?.id??null,invoice_status:latest?.status??null};
}
// Called INSIDE the refund request / approval transaction. Reciprocal invoice
// creation, review and issue checks use the same BEGIN IMMEDIATE lock.
export function assertRefundInvoiceAllowed(db,orderId){
 const i=liveInvoice(db,orderId);
 check(!i||!BLOCK_REFUND.has(i.status),409,'当前发票待审核或已审批未开具，请先撤回、拒绝或取消再退款','invoice_refund_conflict');
 return i?.status==='issued';
}
export function refundInvoiceFollowup(db,r){
 if(!db||!ACTIVE_REFUND.has(r.status))return false;
 return liveInvoice(db,r.order_id)?.status==='issued';
}
export function canRequestRefundWithInvoice(db,orderId){
 const i=liveInvoice(db,orderId);return !i||!BLOCK_REFUND.has(i.status);
}
function evidenceInsert(db,i,kind,p,userId){
 check(!row(db,'SELECT id FROM invoice_evidence WHERE sha256=?',[p.sha256]),409,'该实际PDF凭证已被登记，请核对原文件','invoice_evidence_conflict');
 run(db,'INSERT INTO invoice_evidence(invoice_id,kind,sha256,size_bytes,pdf_blob,created_by,created_at) VALUES(?,?,?,?,?,?,?)',[i.id,kind,p.sha256,p.size_bytes,p.bytes,userId,now()]);
}
function verifyStoredIssue(db,i){
 const e=row(db,"SELECT pdf_blob,sha256,size_bytes FROM invoice_evidence WHERE invoice_id=? AND kind='issued'",[i.id]);
 check(e&&e.pdf_blob instanceof Uint8Array&&e.pdf_blob.byteLength===e.size_bytes&&crypto.createHash('sha256').update(e.pdf_blob).digest('hex')===e.sha256,409,'原开具凭证完整性无法确认，请人工核对','evidence_integrity_failed');
 try{parseEvidencePdf(Buffer.from(e.pdf_blob).toString('base64'));}catch{throw err(409,'原开具凭证完整性无法确认，请人工核对','evidence_integrity_failed');}
}
function invoiceIdentity(db,number,code,medium){
 // Paper invoice numbers can legitimately repeat across distinct invoice
 // codes; without a code, or for digital invoices, reserve the entire number.
 const conflicts=rows(db,'SELECT actual_invoice_no,invoice_code,medium FROM invoice_requests WHERE actual_invoice_no=?',[number]);
 check(!conflicts.some(x=>medium==='digital'||!code||x.medium==='digital'||!x.invoice_code||x.invoice_code===code)&&
   !row(db,"SELECT id FROM invoice_requests WHERE correction_method='red' AND actual_reference=?",[number]),
   409,'该实际发票号码或票代码组合已经登记','invoice_number_conflict');
 return medium==='paper'&&code?'paper:'+code+':'+number:'number:'+number;
}
function correctionIdentity(db,i,method,ref){
 check(!row(db,'SELECT id FROM invoice_requests WHERE actual_reference=?',[ref]),409,'实际纠正凭证引用已登记','invoice_number_conflict');
 if(method==='void'&&i.medium==='paper'&&ref===i.actual_invoice_no)return 'void:'+i.actual_identity;
 check(ref!==i.actual_invoice_no&&!row(db,'SELECT id FROM invoice_requests WHERE actual_invoice_no=? OR correction_identity=?',[ref,'ref:'+ref]),409,'实际纠正凭证号码与已登记号码冲突','invoice_number_conflict');
 return 'ref:'+ref;
}
function change(db,i,status,fields,expected){
 const keys=Object.keys(fields),values=keys.map(k=>fields[k]);
 // keys are fixed by individual operations, never renderer-supplied SQL.
 const sql="UPDATE invoice_requests SET status=?,revision=revision+1,updated_at=?"+keys.map(k=>','+k+'=?').join('')+' WHERE id=? AND revision=? AND status=?';
 check(run(db,sql,[status,now(),...values,i.id,i.revision,expected]).changes===1,409,'发票记录已变更，请刷新','stale_revision');
 return get(db,i.id);
}
const audit=(db,req,i,action,detail={})=>auditAction(db,req,{action:'billing.invoice.'+action,target_type:'invoice',target_id:i.id,org_id:i.org_id,detail});
export function listInvoices(db,req,admin=false){
 const q=req.query||{},where=['EXISTS (SELECT 1 FROM recharge_orders o WHERE o.id=invoice_requests.order_id AND o.org_id=invoice_requests.org_id)'],args=[];
 if(!admin){where.push('org_id=?');args.push(Number(req.user.org_id));}
 else if(q.org_id!==undefined){where.push('org_id=?');args.push(idValue(q.org_id));}
 if(q.order_id!==undefined){where.push('order_id=?');args.push(idValue(q.order_id));}
 if(q.status!==undefined){where.push('status=?');args.push(String(q.status).slice(0,30));}
 const w=where.length?'WHERE '+where.join(' AND '):'',page=Math.max(1,Math.min(1000000,Math.trunc(Number(q.page)||1))),size=Math.max(1,Math.min(200,Math.trunc(Number(q.page_size)||50)));
 return {data:rows(db,'SELECT id,order_id,org_id,out_trade_no,transaction_id,app_id,merchant_id,amount_fen,buyer_title,invoice_kind,remark,status,revision,requested_at,updated_at,reviewed_at,review_reason,withdrawn_at,withdraw_reason,cancelled_at,cancel_reason,issued_at,actual_invoice_no,invoice_code,medium,issuer_title,corrected_at,correction_method,actual_reference,correction_reason FROM invoice_requests '+w+' ORDER BY id DESC LIMIT ? OFFSET ?',[...args,size,(page-1)*size]).map(i=>dto(db,i,admin)),total:row(db,'SELECT COUNT(*) n FROM invoice_requests '+w,args).n,page,page_size:size};
}
export function createInvoiceManager(db){
 return {
  request(req,orderId,b){
   body(b,['request_id','buyer_title','taxpayer_id','invoice_kind','remark'],['request_id','buyer_title','taxpayer_id','invoice_kind']);
   check(typeof b.request_id==='string'&&REQUEST_ID.test(b.request_id),400,'发票申请编号不合法','invalid_invoice_request_id');
   const title=text(b.buyer_title,2,120),taxInput=text(b.taxpayer_id,15,20),remark=optionalText(b.remark);
   check(/^(?:[A-Za-z0-9]{15}|[A-Za-z0-9]{18}|[A-Za-z0-9]{20})$/.test(taxInput)&&b.invoice_kind==='ordinary',400,'仅支持普通单位发票及有效格式的单位税号','invalid_invoice_field');
   const tax=taxInput.toUpperCase(),digest=crypto.createHash('sha256').update(b.request_id).digest('hex'),orgId=Number(req.user.org_id);
   return tx(db,()=>{
    const o=order(db,idValue(orderId));check(o&&o.org_id===orgId,404,'充值订单不存在','not_found');
    const prior=row(db,'SELECT * FROM invoice_requests WHERE org_id=? AND request_digest=?',[orgId,digest]);
    if(prior){
     check(prior.order_id===o.id&&prior.buyer_title===title&&prior.taxpayer_id===tax&&prior.invoice_kind==='ordinary'&&prior.remark===remark,409,'同一申请编号已用于不同发票信息','invoice_request_conflict');
     return {fresh:false,data:dto(db,prior,false,true)};
    }
    paidProof(db,o);noRefund(db,o);
    check(!liveInvoice(db,o.id),409,'该订单已有待处理或已登记的发票','invoice_exists');
    const id=insertRow(db,'invoice_requests',{order_id:o.id,org_id:orgId,requested_by:req.user.id,request_digest:digest,out_trade_no:o.out_trade_no,transaction_id:o.transaction_id,app_id:o.app_id,merchant_id:o.merchant_id,amount_fen:o.amount_fen,buyer_title:title,taxpayer_id:tax,invoice_kind:'ordinary',remark,status:'pending',revision:1,requested_at:now(),updated_at:now()});
    const i=get(db,id);audit(db,req,i,'request');return {fresh:true,data:dto(db,i,false,true)};
   });
  },
  get(req,id,admin=false){return dto(db,scoped(db,req,id,admin),admin,true);},
  withdraw(req,id,b){
   body(b,['revision','reason'],['revision']);revision(b);const reason=optionalText(b.reason);
   return tx(db,()=>{const i=scoped(db,req,id,false);assertRevision(i,b);assertStatus(i,'pending');
    const next=change(db,i,'withdrawn',{withdrawn_by:req.user.id,withdrawn_at:now(),withdraw_reason:reason},'pending');audit(db,req,next,'withdraw');return dto(db,next,false,true);
   });
  },
  review(req,id,b){
   body(b,['revision','decision','reason'],['revision','decision']);revision(b);
   check(['approved','rejected'].includes(b.decision),400,'发票审核决定不合法','invalid_request');const reason=optionalText(b.reason);
   return tx(db,()=>{
    const i=scoped(db,req,id,true);assertRevision(i,b);assertStatus(i,'pending');
    if(b.decision==='approved')invoiceProof(db,i);
    const next=change(db,i,b.decision,{reviewed_by:req.user.id,reviewed_at:now(),review_reason:reason},'pending');audit(db,req,next,b.decision==='approved'?'approve':'reject');return dto(db,next,true,true);
   });
  },
  cancel(req,id,b){
   body(b,['revision','reason','confirm_not_issued'],['revision','reason','confirm_not_issued']);revision(b);
   check(b.confirm_not_issued===true,400,'须明确确认尚未实际开具发票','invoice_confirmation_required');const reason=text(b.reason,1,500,{single:false});
   return tx(db,()=>{
    const i=scoped(db,req,id,true);assertRevision(i,b);assertStatus(i,'approved');
    check(!i.actual_invoice_no&&!row(db,'SELECT id FROM invoice_evidence WHERE invoice_id=?',[i.id]),409,'已登记实际开具信息，不能取消','invalid_invoice_state');
    const next=change(db,i,'cancelled',{cancelled_by:req.user.id,cancelled_at:now(),cancel_reason:reason},'approved');audit(db,req,next,'cancel');return dto(db,next,true,true);
   });
  },
  issue(req,id,b){
   body(b,['revision','actual_invoice_no','invoice_code','medium','issued_at','issuer_title','amount_fen','evidence_base64','confirmed_external_issued'],['revision','actual_invoice_no','medium','issued_at','issuer_title','amount_fen','evidence_base64','confirmed_external_issued']);revision(b);
   check(b.confirmed_external_issued===true&&['digital','paper'].includes(b.medium),400,'须明确确认实际外部已开具的发票','invoice_confirmation_required');
   const number=text(b.actual_invoice_no,8,32),code=b.invoice_code===undefined||b.invoice_code===''?null:text(b.invoice_code,8,20),issuer=text(b.issuer_title,2,120);
   check(/^\d{8,32}$/.test(number)&&(code===null||/^\d{8,20}$/.test(code)),400,'实际发票号码或票代码格式不合法','invalid_invoice_number');
   const p=parseEvidencePdf(b.evidence_base64);
   return tx(db,()=>{
    const i=scoped(db,req,id,true);assertRevision(i,b);assertStatus(i,'approved');const o=invoiceProof(db,i);
    check(Number.isSafeInteger(b.amount_fen)&&b.amount_fen===i.amount_fen,400,'实际开具金额必须等于原订单锁定金额','invoice_amount_mismatch');
    const issuedAt=date(b.issued_at,cnDay(Date.parse(o.paid_at))),identity=invoiceIdentity(db,number,code,b.medium);
    check(!i.actual_invoice_no&&!row(db,'SELECT id FROM invoice_evidence WHERE invoice_id=?',[i.id]),409,'发票已有实际开具凭证','invalid_invoice_state');
    evidenceInsert(db,i,'issued',p,req.user.id);
    const next=change(db,i,'issued',{issued_by:req.user.id,issued_at:issuedAt,actual_invoice_no:number,invoice_code:code,medium:b.medium,issuer_title:issuer,actual_identity:identity},'approved');
    audit(db,req,next,'issue_record',{evidence_sha256:p.sha256});return dto(db,next,true,true);
   });
  },
  correct(req,id,b){
   body(b,['revision','method','actual_reference','corrected_at','amount_fen','reason','evidence_base64','confirmed_external_correction'],['revision','method','actual_reference','corrected_at','amount_fen','reason','evidence_base64','confirmed_external_correction']);revision(b);
   check(b.confirmed_external_correction===true&&['red','void'].includes(b.method),400,'须明确确认外部真实红冲或作废已经完成','invoice_confirmation_required');
   const reference=text(b.actual_reference,4,64),reason=text(b.reason,1,500,{single:false});
   check(/^[A-Za-z0-9._-]{4,64}$/.test(reference),400,'实际纠正凭证引用格式不合法','invalid_invoice_number');
   const p=parseEvidencePdf(b.evidence_base64);
   return tx(db,()=>{
    const i=scoped(db,req,id,true);assertRevision(i,b);assertStatus(i,'issued');invoiceProof(db,i,true);
    check(i.medium==='paper'||(i.medium==='digital'&&b.method==='red'),400,'数字发票仅支持登记真实外部红冲','invalid_invoice_correction');
    check(Number.isSafeInteger(b.amount_fen)&&b.amount_fen===i.amount_fen,400,'纠正登记仅支持原发票全额','invoice_amount_mismatch');
    const correctedAt=date(b.corrected_at,i.issued_at),identity=correctionIdentity(db,i,b.method,reference);
    verifyStoredIssue(db,i);evidenceInsert(db,i,b.method,p,req.user.id);
    const next=change(db,i,'corrected',{corrected_by:req.user.id,corrected_at:correctedAt,correction_method:b.method,actual_reference:reference,correction_identity:identity,correction_reason:reason},'issued');
    audit(db,req,next,'correction_record',{evidence_sha256:p.sha256});return dto(db,next,true,true);
   });
  },
  evidence(req,id,kind,admin,reply){
   const i=scoped(db,req,id,admin);
   check(['issued','red','void'].includes(kind),404,'凭证不存在','not_found');
   invoiceProof(db,i,true);
   check((kind==='issued'&&['issued','corrected'].includes(i.status))||(kind!=='issued'&&i.status==='corrected'&&i.correction_method===kind),409,'发票记录状态与凭证类型不符，请人工核对','invalid_invoice_state');
   const e=row(db,'SELECT pdf_blob,sha256,size_bytes FROM invoice_evidence WHERE invoice_id=? AND kind=?',[i.id,kind]);
   check(e,404,'凭证不存在','not_found');
   return sendEvidencePdf(reply,kind,e.pdf_blob,e.sha256,e.size_bytes);
  },
 };
}
