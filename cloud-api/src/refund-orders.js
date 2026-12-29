// Full original-route refunds for proven v9 real WeChat recharges only.
// Approval debits the original points as a hold, not a claim of money back.
// Only independently authenticated query results may complete/release it.
import crypto from 'node:crypto';
import {row,rows,run,tx,now,insertRow,addPoints} from './db.js';
import {HttpError} from './crud.js';
import {auditAction} from './permissions.js';
import {getPaymentConfig,paymentStatus,createWechatPayClient} from './wechat-pay-service.js';
import {assertRefundInvoiceAllowed,refundInvoiceFollowup,canRequestRefundWithInvoice} from './invoice-orders.js';

const LEASE=120000,TERMINAL=new Set(['completed','closed']),ACTIVE=new Set(['processing','unknown','not_found','abnormal']);
const err=(status,message,code)=>new HttpError(status,message,code);
function check(ok,status,message,code){if(!ok)throw err(status,message,code);}
const plain=o=>o&&typeof o==='object'&&!Array.isArray(o);
const get=(db,id)=>row(db,'SELECT * FROM recharge_refunds WHERE id=?',[id]);
const getOrder=(db,id)=>row(db,'SELECT * FROM recharge_orders WHERE id=?',[id]);
const idValue=id=>{const n=Number(id);check(typeof id!=='boolean'&&Number.isSafeInteger(n)&&n>0,404,'退款记录不存在','not_found');return n;};
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
function configMatches(r,c){
 const s=paymentStatus(c);return s.mode==='wechat'&&s.available&&r.app_id===c.appid&&r.merchant_id===c.mchid;
}
function enabled(c){return paymentStatus(c).refunds_enabled===true;}
function requireConfig(r,c,creating=false){
 check(configMatches(r,c),503,'当前微信商户与原订单不一致或不可用，请联系管理员','payment_unavailable');
 if(creating)check(enabled(c),503,'微信退款申请或重试未开启','wechat_refunds_disabled');
}
function reasonValue(v,required=false){
 if(v===undefined&&!required)return '';
 check(typeof v==='string'&&v.trim().length<501&&(!required||v.trim().length>0)&&!/[^\t\n\r\x20-\uFFFF]/.test(v),400,'退款原因须为不超过500字符的文本','invalid_refund_reason');
 return v.trim();
}
function paidProof(db,o,c,{newRequest=false}={}){
 check(o&&o.checkout_version===1&&o.channel==='wechat'&&o.pay_method==='wechat'&&o.status==='paid'&&o.payment_state==='paid'&&
   (newRequest?o.provider_trade_state==='SUCCESS':['SUCCESS','REFUND'].includes(o.provider_trade_state))&&typeof o.out_trade_no==='string'&&/^KK[a-f0-9]{30}$/.test(o.out_trade_no)&&typeof o.transaction_id==='string'&&/^[A-Za-z0-9_-]{1,32}$/.test(o.transaction_id)&&
   Number.isSafeInteger(o.amount_fen)&&o.amount_fen>0&&o.amount_fen<=10000000&&o.amount===o.amount_fen/100&&Number.isSafeInteger(o.points_per_yuan)&&o.points_per_yuan>0&&o.points_per_yuan<=1000000&&
   Number.isSafeInteger(o.points)&&o.points>0&&o.points===Number((BigInt(o.amount_fen)*BigInt(o.points_per_yuan)+50n)/100n)&&o.org_id>0&&o.user_id>0&&typeof o.paid_at==='string'&&Number.isFinite(Date.parse(o.paid_at)),
   409,'仅真实已入账、已核验的微信充值订单支持全额退款','refund_order_invalid');
 requireConfig(o,c,newRequest);
 if(newRequest){const paidAt=Date.parse(o.paid_at),age=Date.now()-paidAt;check(age>=-300000&&age<365*86400000,409,'原微信支付已超过365天原路退款申请期限，请人工处理','refund_window_expired');}
 const receipt=row(db,'SELECT * FROM recharge_payment_receipts WHERE order_id=?',[o.id]);
 const ledger=rows(db,"SELECT * FROM point_ledger WHERE ref_type='recharge_order' AND ref_id=?",[o.id]);
 check(receipt?.channel==='wechat'&&receipt.transaction_id===o.transaction_id&&receipt.points===o.points&&ledger.length===1&&ledger[0].org_id===o.org_id&&ledger[0].user_id===o.user_id&&ledger[0].kind==='recharge'&&ledger[0].points===o.points,
   409,'原订单积分或支付收据不匹配，须人工核对','refund_order_invalid');
 const org=row(db,'SELECT * FROM orgs WHERE id=?',[o.org_id]);
 check(org&&(!newRequest||row(db,'SELECT id FROM users WHERE id=? AND org_id=?',[o.user_id,o.org_id])),409,'原订单机构/账号归属不匹配','refund_order_invalid');
 return org;
}
function refundProof(db,r,c,creating=false){
 const o=getOrder(db,r.order_id),org=paidProof(db,o,c,{newRequest:creating});
 check(r.org_id===o.org_id&&r.amount_fen===o.amount_fen&&r.points===o.points&&r.out_trade_no===o.out_trade_no&&r.transaction_id===o.transaction_id&&r.app_id===o.app_id&&r.merchant_id===o.merchant_id,
   409,'退款快照与原已支付订单不符','refund_mismatch');
 return {o,org};
}
function heldReceipt(db,r){
 check((ACTIVE.has(r.status)&&r.points_state==='held')||(r.status==='completed'&&r.points_state==='deducted')||(r.status==='closed'&&r.points_state==='released'),409,'退款状态与积分冻结/释放状态不符','refund_hold_invalid');
 const h=row(db,'SELECT * FROM refund_hold_receipts WHERE refund_id=?',[r.id]);
 const holds=rows(db,"SELECT * FROM point_ledger WHERE ref_type='refund' AND ref_id=? AND kind='refund_hold'",[r.id]);
 const releases=rows(db,"SELECT * FROM point_ledger WHERE ref_type='refund' AND ref_id=? AND kind='refund_release'",[r.id]);
 check(h&&h.org_id===r.org_id&&h.points===r.points&&holds.length===1&&holds[0].id===h.hold_ledger_id&&holds[0].org_id===r.org_id&&holds[0].points===-r.points,409,'退款冻结积分凭据不匹配','refund_hold_invalid');
 if(r.points_state==='released'){
   check(releases.length===1&&releases[0].id===h.release_ledger_id&&releases[0].org_id===r.org_id&&releases[0].points===r.points,409,'退款释放积分凭据不匹配','refund_hold_invalid');
 }else check(!h.release_ledger_id&&releases.length===0&&['held','deducted'].includes(r.points_state),409,'退款冻结或释放状态不一致','refund_hold_invalid');
 return h;
}
function busy(r){return Number(r.operation_until_ms||0)>Date.now();}
function retryEligible(r){return ACTIVE.has(r.status)&&r.points_state==='held'&&validId(r.out_refund_no)&&!r.provider_refund_id&&!r.provider_status&&!r.retry_blocked;}
function dto(r,c=getPaymentConfig(),admin=false,db=null){
 if(!r)return null;
 const real=configMatches(r,c),allowed=real&&enabled(c),active=ACTIVE.has(r.status)&&r.points_state==='held',free=!busy(r);
 return {id:r.id,order_id:r.order_id,org_id:r.org_id,invoice_followup_required:refundInvoiceFollowup(db,r),out_trade_no:r.out_trade_no,amount_fen:r.amount_fen,points:r.points,out_refund_no:r.out_refund_no??null,
  provider_refund_id:r.provider_refund_id??null,status:r.status,points_state:r.points_state,frozen_points:r.points_state==='held'?r.points:0,
  provider_status:r.provider_status??null,abnormal_seen:!!r.abnormal_seen,manual_review:!!(r.closed_seen&&(r.abnormal_seen||r.success_seen)),requested_at:r.requested_at,approved_at:r.approved_at??null,completed_at:r.completed_at??null,closed_at:r.closed_at??null,rejected_at:r.rejected_at??null,updated_at:r.updated_at,
  reason:r.reason||'',reject_reason:r.reject_reason??null,can_approve:admin&&allowed&&r.status==='requested',can_reject:admin&&r.status==='requested',
  can_reconcile:real&&active&&free,can_retry:admin&&allowed&&free&&retryEligible(r)};
}
export function refundOrderSummary(db,o,c,admin=false){
 const r=db&&row(db,'SELECT id,status FROM recharge_refunds WHERE order_id=?',[o.id]);
 let can=false;
 if(db&&!admin&&!r&&enabled(c)&&canRequestRefundWithInvoice(db,o.id)){try{paidProof(db,o,c,{newRequest:true});can=true;}catch{/* no guessed eligibility */}}
 return {can_request_refund:can,refund_id:r?.id??null,refund_status:r?.status??null};
}
function scoped(db,req,id,admin=false){
 const r=get(db,idValue(id));check(r&&(admin||Number(req.user.org_id)===r.org_id),404,'退款记录不存在','not_found');return r;
}
function leaseCurrent(db,id,token){
 const r=get(db,id);return r&&r.operation_token===token&&Number(r.operation_until_ms)>Date.now()?r:null;
}
function acquire(db,id){
 return tx(db,()=>{
   const token=crypto.randomBytes(16).toString('hex'),at=Date.now();
   const changed=run(db,"UPDATE recharge_refunds SET operation_token=?,operation_until_ms=? WHERE id=? AND points_state='held' AND (operation_until_ms IS NULL OR operation_until_ms<=?)",[token,at+LEASE,id,at]);
   return changed.changes?token:null;
 });
}
function release(db,id,token){run(db,'UPDATE recharge_refunds SET operation_token=NULL,operation_until_ms=NULL WHERE id=? AND operation_token=?',[id,token]);}
function state(db,id,token,status,providerStatus=null,providerId=null,retryBlocked=false){
 run(db,"UPDATE recharge_refunds SET status=?,provider_status=COALESCE(?,provider_status),provider_refund_id=COALESCE(?,provider_refund_id),retry_blocked=MAX(retry_blocked,?),updated_at=? WHERE id=? AND points_state='held' AND operation_token=? AND operation_until_ms>?",
   [status,providerStatus,providerId,Number(retryBlocked),now(),id,token,Date.now()]);
 return get(db,id);
}
function verifyResult(db,r,t,{callback=false}={}){
 check(t&&t.out_trade_no===r.out_trade_no&&t.transaction_id===r.transaction_id&&t.out_refund_no===r.out_refund_no&&validId(t.refund_id)&&(!r.provider_refund_id||r.provider_refund_id===t.refund_id)&&
   t.amount?.total===r.amount_fen&&t.amount?.refund===r.amount_fen&&(callback?t.mchid===r.merchant_id:t.channel==='ORIGINAL'&&t.amount.currency==='CNY'),
   409,'微信退款订单、交易号、原金额或渠道与本地快照不符','refund_mismatch');
 const collision=row(db,'SELECT id FROM recharge_refunds WHERE provider_refund_id=? AND id<>?',[t.refund_id,r.id]);
 check(!collision,409,'微信退款号已关联其他本地退款','refund_mismatch');
 if(t.status==='SUCCESS')check(typeof t.success_time==='string'&&Number.isFinite(Date.parse(t.success_time)),409,'微信成功退款时间不合法','refund_mismatch');
 check(['SUCCESS','CLOSED','PROCESSING','ABNORMAL'].includes(t.status),409,'微信退款状态不支持','refund_mismatch');
}
function eventCheck(db,r,event){
 if(!event)return null;
 check(typeof event.id==='string'&&event.id.length>0&&event.id.length<=128&&event.event_type==='REFUND.'+event.refund.status,409,'微信退款通知编号或类型不符','refund_mismatch');
 verifyResult(db,r,event.refund,{callback:true});
 const e=row(db,'SELECT * FROM wechat_refund_notifications WHERE event_id=?',[event.id]);
 if(e)check(e.refund_id===r.id&&e.provider_refund_id===event.refund.refund_id&&e.event_type===event.event_type,409,'重复退款通知编号对应其他退款','refund_mismatch');
 return e;
}
// A valid signed acceptance signal proves the remote refund number exists
// even when its operation lease expired or a callback races a running query.
// Pin this evidence monotonically, never mutate status/lease/points here.
function pinEvidence(db,r,t,c,event=null){
 return tx(db,()=>{
  const current=get(db,r.id);refundProof(db,current,c);heldReceipt(db,current);
  if(event)eventCheck(db,current,event);
  verifyResult(db,current,t,{callback:!!event});
  if(current.points_state==='held'){
   run(db,'UPDATE recharge_refunds SET provider_refund_id=COALESCE(provider_refund_id,?),retry_blocked=1,abnormal_seen=MAX(abnormal_seen,?),success_seen=MAX(success_seen,?),closed_seen=MAX(closed_seen,?) WHERE id=? AND points_state=? AND (provider_refund_id IS NULL OR provider_refund_id=?)',
     [t.refund_id,Number(t.status==='ABNORMAL'),Number(t.status==='SUCCESS'),Number(t.status==='CLOSED'),current.id,'held',t.refund_id]);
  }
  return get(db,current.id);
 });
}
function saveEvent(db,r,event){
 if(event)run(db,'INSERT OR IGNORE INTO wechat_refund_notifications(event_id,refund_id,provider_refund_id,event_type,received_at) VALUES(?,?,?,?,?)',[event.id,r.id,event.refund.refund_id,event.event_type,now()]);
}
function matchesTerminal(r,providerStatus){return r.status==='completed'&&providerStatus==='SUCCESS'||r.status==='closed'&&providerStatus==='CLOSED';}
function terminalEvent(db,r,event,c){
 return tx(db,()=>{
  const current=get(db,r.id);refundProof(db,current,c);heldReceipt(db,current);
  const duplicate=eventCheck(db,current,event);if(duplicate)return current;
  check(TERMINAL.has(current.status)&&current.provider_refund_id===event.refund.refund_id&&
    (matchesTerminal(current,event.refund.status)||(event.refund.status==='ABNORMAL'&&current.status==='completed')),
    409,'微信退款通知与已核验终态不一致，请人工核对','refund_mismatch');
  saveEvent(db,current,event);return current;
 });
}
function applyQuery(db,r,t,c,token,req,event=null){
 return tx(db,()=>{
  const current=get(db,r.id);refundProof(db,current,c);const hold=heldReceipt(db,current);verifyResult(db,current,t);
  if(event){
   const duplicate=eventCheck(db,current,event);if(duplicate)return current;
   check(event.refund.refund_id===t.refund_id,409,'退款通知与独立查单退款号不一致','refund_mismatch');
   // A terminal callback that disagrees with the independent current query
   // is not itself evidence to release/debit. Request a provider retry.
   check(event.refund.status==='ABNORMAL'?['ABNORMAL','SUCCESS'].includes(t.status):event.refund.status===t.status,
     502,'退款通知与当前微信查单状态尚未一致，请重试','refund_query_unconfirmed');
  }
  if(TERMINAL.has(current.status)){
   check(matchesTerminal(current,t.status)&&current.provider_refund_id===t.refund_id,409,'微信查询与本地已核验终态冲突','refund_mismatch');
   saveEvent(db,current,event);return current;
  }
  check(current.points_state==='held'&&ACTIVE.has(current.status)&&leaseCurrent(db,current.id,token),503,'退款核对操作已更新，请重新查询','refund_operation_changed');
  const stamp=now();
  if(t.status==='SUCCESS'){
   check(!current.closed_seen,409,'微信退款成功与此前已验签的关闭信号冲突，继续冻结并人工核对','refund_state_conflict');
   run(db,"UPDATE recharge_refunds SET status='completed',points_state='deducted',provider_refund_id=?,provider_status='SUCCESS',retry_blocked=1,completed_at=?,updated_at=? WHERE id=? AND points_state='held'",
     [t.refund_id,new Date(t.success_time).toISOString(),stamp,current.id]);
   auditAction(db,req||{},{action:'billing.refund.completed',target_type:'refund',target_id:current.id,org_id:current.org_id,detail:{amount_fen:current.amount_fen,points:current.points}});
  }else if(t.status==='CLOSED'){
   check(!current.abnormal_seen&&!current.success_seen&&current.provider_status!=='ABNORMAL'&&current.status!=='abnormal',409,'已确认异常或成功信号与关闭状态不一致，继续冻结并人工核对','refund_state_conflict');
   const org=row(db,'SELECT balance_points FROM orgs WHERE id=?',[current.org_id]);
   check(org&&Number.isSafeInteger(org.balance_points)&&org.balance_points>=0&&Number.isSafeInteger(org.balance_points+current.points)&&hold.release_ledger_id==null,409,'退款积分无法安全释放，请人工核对','refund_hold_invalid');
   addPoints(db,current.org_id,{kind:'refund_release',points:current.points,note:'微信退款已确认关闭，释放冻结积分',refType:'refund',refId:current.id});
   const l=row(db,"SELECT id FROM point_ledger WHERE ref_type='refund' AND ref_id=? AND kind='refund_release'",[current.id]);
   run(db,'UPDATE refund_hold_receipts SET release_ledger_id=? WHERE refund_id=? AND release_ledger_id IS NULL',[l.id,current.id]);
   run(db,"UPDATE recharge_refunds SET status='closed',points_state='released',provider_refund_id=?,provider_status='CLOSED',retry_blocked=1,closed_at=?,updated_at=? WHERE id=? AND points_state='held'",[t.refund_id,stamp,stamp,current.id]);
   auditAction(db,req||{},{action:'billing.refund.closed',target_type:'refund',target_id:current.id,org_id:current.org_id,detail:{amount_fen:current.amount_fen,released_points:current.points}});
  }else{
   check(!current.success_seen&&!current.closed_seen&&!(t.status==='PROCESSING'&&current.abnormal_seen),409,'当前微信查单与此前已验签状态冲突，继续冻结并人工核对','refund_state_conflict');
   const next=t.status==='ABNORMAL'?'abnormal':'processing';
   const changed=state(db,current.id,token,next,t.status,t.refund_id,true);
   check(changed.status===next&&changed.provider_status===t.status&&changed.provider_refund_id===t.refund_id&&leaseCurrent(db,current.id,token),503,'退款核对操作已更新，通知未确认','refund_operation_changed');
  }
  const latest=get(db,current.id);saveEvent(db,latest,event);return latest;
 });
}
export function listRefunds(db,req,admin=false){
 const q=req.query||{},where=[],params=[];
 if(!admin){where.push('org_id=?');params.push(Number(req.user.org_id));}
 else if(q.org_id!==undefined){where.push('org_id=?');params.push(idValue(q.org_id));}
 if(q.order_id!==undefined){where.push('order_id=?');params.push(idValue(q.order_id));}
 if(q.status!==undefined){where.push('status=?');params.push(String(q.status).slice(0,30));}
 const w=where.length?'WHERE '+where.join(' AND '):'',page=Math.max(1,Math.min(1000000,Math.trunc(Number(q.page)||1))),size=Math.max(1,Math.min(200,Math.trunc(Number(q.page_size)||50))),config=getPaymentConfig();
 return {data:rows(db,'SELECT * FROM recharge_refunds '+w+' ORDER BY id DESC LIMIT ? OFFSET ?',[...params,size,(page-1)*size]).map(r=>dto(r,config,admin,db)),total:row(db,'SELECT COUNT(*) n FROM recharge_refunds '+w,params).n,page,page_size:size};
}
export function createRefundManager(db,{fetchImpl}={}){
 const client=c=>createWechatPayClient({config:c,...(fetchImpl?{fetchImpl}:{})});
 async function submit(r,token){
  let verified=null;
  try{
   const current=leaseCurrent(db,r.id,token),c=getPaymentConfig();
   if(!current||!retryEligible(current))return get(db,r.id);
   // Only submit/retry with currently enabled matching merchant. Hold remains
   // on any uncertainty; the same persisted out_refund_no is always used.
   refundProof(db,current,c,true);requireConfig(current,c,true);heldReceipt(db,current);
   if(!retryEligible(leaseCurrent(db,r.id,token)||{}))return get(db,r.id);
   verified=await client(c).refundCreate({out_trade_no:current.out_trade_no,transaction_id:current.transaction_id,out_refund_no:current.out_refund_no,amount_fen:current.amount_fen});
   pinEvidence(db,r,verified,c);
   return tx(db,()=>{
    const fresh=leaseCurrent(db,r.id,token);if(!fresh||fresh.points_state!=='held')return get(db,r.id);
    verifyResult(db,fresh,verified);
    // Never overwrite a stronger signed signal with an older application response.
    if(fresh.closed_seen&&(fresh.success_seen||fresh.abnormal_seen)||verified.status==='PROCESSING'&&(fresh.closed_seen||fresh.success_seen||fresh.abnormal_seen)||verified.status==='ABNORMAL'&&(fresh.success_seen||fresh.closed_seen))return fresh;
    // Even a signed SUCCESS/CLOSED application is not a terminal query.
    return state(db,r.id,token,verified.status==='ABNORMAL'?'abnormal':'processing',verified.status,verified.refund_id,true);
   });
  }catch{
   return state(db,r.id,token,'unknown',null,null,!!verified);
  }
 }
 async function reconcileRemote(r,token,req,{retryCreate=false,event=null}={}){
  const c=getPaymentConfig();requireConfig(r,c,retryCreate);refundProof(db,r,c);heldReceipt(db,r);
  if(!leaseCurrent(db,r.id,token))throw err(503,'退款核对正在其他请求中进行，请稍后重试','refund_operation_changed');
  let t;
  try{t=await client(c).queryRefund(r.out_refund_no);}
  catch(e){
   if(!leaseCurrent(db,r.id,token))throw err(503,'退款核对操作已更新','refund_operation_changed');
   if(e?.code==='wechat_refund_not_found'){
    if(event)throw err(502,'微信退款通知暂无法独立核对，请重试','refund_query_unconfirmed');
    const fresh=get(db,r.id),eligible=retryEligible(fresh);
    state(db,r.id,token,eligible?'not_found':'unknown');
    if(retryCreate&&eligible&&leaseCurrent(db,r.id,token))return submit(get(db,r.id),token);
    return get(db,r.id);
   }
   throw err(502,'暂无法确认微信退款状态，冻结积分不变','refund_reconcile_failed');
  }
  pinEvidence(db,r,t,c);
  return applyQuery(db,r,t,c,token,req,event);
 }
 return {
  request(req,orderId,b={}){
   check(plain(b)&&Object.keys(b).every(k=>k==='reason'),400,'退款申请参数不合法','invalid_request');
   const reason=reasonValue(b.reason),config=getPaymentConfig();
   return tx(db,()=>{
    const o=getOrder(db,idValue(orderId));check(o&&o.org_id===Number(req.user.org_id),404,'充值订单不存在','not_found');
    const previous=row(db,'SELECT * FROM recharge_refunds WHERE order_id=?',[o.id]);if(previous)return {fresh:false,data:dto(previous,config,false,db)};
    paidProof(db,o,config,{newRequest:true});assertRefundInvoiceAllowed(db,o.id);
    const id=insertRow(db,'recharge_refunds',{order_id:o.id,org_id:o.org_id,amount_fen:o.amount_fen,points:o.points,out_trade_no:o.out_trade_no,transaction_id:o.transaction_id,app_id:o.app_id,merchant_id:o.merchant_id,requested_by:req.user.id,status:'requested',points_state:'none',reason,requested_at:now(),updated_at:now()});
    auditAction(db,req,{action:'billing.refund.request',target_type:'refund',target_id:id,org_id:o.org_id,detail:{amount_fen:o.amount_fen,points:o.points}});
    return {fresh:true,data:dto(get(db,id),config,false,db)};
   });
  },
  async approve(req,id,b){
   check(plain(b)&&Object.keys(b).every(k=>['confirm','confirm_invoice_followup'].includes(k))&&b.confirm===true&&(!Object.hasOwn(b,'confirm_invoice_followup')||typeof b.confirm_invoice_followup==='boolean'),400,'审批须明确确认全额原路退款及对应积分冻结','refund_confirmation_required');
   const config=getPaymentConfig();
   const result=tx(db,()=>{
    const r=scoped(db,req,id,true);
    if(r.status!=='requested'){check(r.approved_by!=null,409,'该退款不是待审批状态','invalid_state');return {r,token:null};}
    const {org}=refundProof(db,r,config,true);
    const followup=assertRefundInvoiceAllowed(db,r.order_id);
    check(!followup||b.confirm_invoice_followup===true,409,'原订单已实际开具发票，须确认后续人工税务跟进','invoice_followup_confirmation_required');
    check(r.points_state==='none'&&!r.out_refund_no&&!row(db,'SELECT refund_id FROM refund_hold_receipts WHERE refund_id=?',[r.id])&&!row(db,"SELECT id FROM point_ledger WHERE ref_type='refund' AND ref_id=?",[r.id]),409,'退款冻结凭据已存在，请人工核对','refund_hold_invalid');
    check(Number.isSafeInteger(org.balance_points)&&org.balance_points>=r.points,402,'机构可用积分不足，未审批或冻结，请补足积分后再审批','insufficient_points');
    let no;do{no='KR'+crypto.randomBytes(15).toString('hex');}while(row(db,'SELECT id FROM recharge_refunds WHERE out_refund_no=?',[no]));
    const token=crypto.randomBytes(16).toString('hex'),stamp=now();
    addPoints(db,r.org_id,{kind:'refund_hold',points:-r.points,note:'微信全额退款审批冻结积分',refType:'refund',refId:r.id});
    const l=row(db,"SELECT id FROM point_ledger WHERE ref_type='refund' AND ref_id=? AND kind='refund_hold'",[r.id]);
    insertRow(db,'refund_hold_receipts',{refund_id:r.id,org_id:r.org_id,points:r.points,hold_ledger_id:l.id,created_at:stamp});
    run(db,"UPDATE recharge_refunds SET status='processing',points_state='held',approved_by=?,approved_at=?,updated_at=?,out_refund_no=?,operation_token=?,operation_until_ms=? WHERE id=? AND status='requested'",[req.user.id,stamp,stamp,no,token,Date.now()+LEASE,r.id]);
    auditAction(db,req,{action:'billing.refund.approve',target_type:'refund',target_id:r.id,org_id:r.org_id,detail:{amount_fen:r.amount_fen,held_points:r.points,invoice_followup_confirmed:followup}});
    return {r:get(db,r.id),token};
   });
   if(result.token)try{await submit(result.r,result.token);}finally{release(db,result.r.id,result.token);}
   return dto(get(db,result.r.id),getPaymentConfig(),true,db);
  },
  reject(req,id,b){
   check(plain(b)&&Object.keys(b).length===1,400,'拒绝退款须说明原因','invalid_request');const reason=reasonValue(b.reason,true);
   return tx(db,()=>{
    const r=scoped(db,req,id,true);
    check(r.status==='requested'&&r.points_state==='none',409,'仅未审批退款申请可以拒绝','invalid_state');
    run(db,"UPDATE recharge_refunds SET status='rejected',rejected_by=?,rejected_at=?,updated_at=?,reject_reason=? WHERE id=? AND status='requested'",[req.user.id,now(),now(),reason,r.id]);
    auditAction(db,req,{action:'billing.refund.reject',target_type:'refund',target_id:r.id,org_id:r.org_id});
    return dto(get(db,r.id),getPaymentConfig(),true,db);
   });
  },
  async reconcile(req,id,b={},admin=false){
   check(plain(b)&&Object.keys(b).every(k=>k==='retry_create')&&(!Object.hasOwn(b,'retry_create')||typeof b.retry_create==='boolean'),400,'退款核对参数不合法','invalid_request');
   check(admin||!b.retry_create,403,'机构只能查单，只有平台管理员可以明确重试原退款号','forbidden');
   const r=scoped(db,req,id,admin);
   if(TERMINAL.has(r.status)){heldReceipt(db,r);return dto(r,getPaymentConfig(),admin,db);}
   check(ACTIVE.has(r.status)&&r.points_state==='held'&&r.out_refund_no,409,'仅已审批冻结积分的退款可向微信核对','invalid_state');
   const c=getPaymentConfig();requireConfig(r,c,b.retry_create===true);
   const token=acquire(db,r.id);check(token,409,'退款正在核对中，请稍后再试','refund_operation_in_progress');
   try{await reconcileRemote(r,token,req,{retryCreate:b.retry_create===true});}finally{release(db,r.id,token);}
   return dto(get(db,r.id),getPaymentConfig(),admin,db);
  },
  get(req,id,admin=false){return dto(scoped(db,req,id,admin),getPaymentConfig(),admin,db);},
  async notify(headers,raw){
   const c=getPaymentConfig();check(paymentStatus(c).mode==='wechat'&&paymentStatus(c).available,503,'微信支付配置不可用','payment_unavailable');
   const event=await client(c).verifyRefundNotification(headers,raw);
   const r=row(db,'SELECT * FROM recharge_refunds WHERE out_refund_no=?',[event?.refund?.out_refund_no||'']);
   check(r&&r.approved_by!=null&&r.out_refund_no&&(ACTIVE.has(r.status)||TERMINAL.has(r.status)),409,'无对应的已审批退款记录','refund_mismatch');
   refundProof(db,r,c);heldReceipt(db,r);
   const duplicate=eventCheck(db,r,event);if(duplicate)return r;
   pinEvidence(db,r,event.refund,c,event);
   if(TERMINAL.has(r.status))return terminalEvent(db,r,event,c);
   const token=acquire(db,r.id);check(token,503,'退款正在核对，请稍后通知重试','refund_operation_in_progress');
   try{return await reconcileRemote(r,token,null,{event});}finally{release(db,r.id,token);}
  }
 };
}
