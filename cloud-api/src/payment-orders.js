// Immutable local recharge snapshot, provider-authenticated settlement, and
// exactly-once point ledger. The protocol adapter owns all crypto/transport.
import crypto from 'node:crypto';
import {row,rows,run,tx,now,insertRow,parseJson,addPoints} from './db.js';
import {HttpError} from './crud.js';
import {auditAction} from './permissions.js';
import {getPaymentConfig,paymentStatus,createWechatPayClient} from './wechat-pay-service.js';
import {refundOrderSummary} from './refund-orders.js';
import {invoiceOrderSummary} from './invoice-orders.js';
const MAX_FEN=10000000,MIN_FEN=1,LEASE_MS=120000;
const KEY=/^[A-Za-z0-9_-]{16,128}$/,TRADE_NO=/^[A-Za-z0-9_-]{6,32}$/,TRANSACTION=/^[A-Za-z0-9_-]{1,64}$/;
const REQUEST_FIELDS=['amount','pay_method','idempotency_key'];
const err=(status,message,code)=>new HttpError(status,message,code);
function check(ok,status,message,code){if(!ok)throw err(status,message,code);}
const plain=o=>o&&typeof o==='object'&&!Array.isArray(o);
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
const getOrder=(db,id)=>row(db,'SELECT * FROM recharge_orders WHERE id=?',[id]);
const retryStates=new Set(['creating','unknown','not_found']);
function allowedId(id){const n=Number(id);check(typeof id!=='boolean'&&Number.isSafeInteger(n)&&n>0,404,'充值订单不存在','not_found');return n;}
export function paymentExchangeRate(db){
 const setting=row(db,"SELECT value_json FROM platform_settings WHERE key='billing.points_per_yuan'");
 const rate=setting?parseJson(setting.value_json,null):100;
 return Number.isSafeInteger(rate)&&rate>=1&&rate<=1000000?rate:null;
}
export function amountFen(amount){
 check((typeof amount==='number'&&Number.isFinite(amount))||typeof amount==='string',400,'充值金额格式不合法','invalid_amount');
 const raw=String(amount);
 check(/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(raw),400,'充值金额须精确到分，不允许超过两位小数','invalid_amount');
 const [yuan,decimal='']=raw.split('.'),fen=Number(yuan)*100+Number(decimal.padEnd(2,'0'));
 check(Number.isSafeInteger(fen)&&fen>=MIN_FEN&&fen<=MAX_FEN,400,'充值金额须为0.01–100000元','invalid_amount');return fen;
}
function pointsFor(fen,rate){
 check(Number.isSafeInteger(fen)&&fen>=MIN_FEN&&fen<=MAX_FEN&&Number.isSafeInteger(rate)&&rate>=1&&rate<=1000000,409,'充值快照不合法','payment_mismatch');
 return Number((BigInt(fen)*BigInt(rate)+50n)/100n);
}
export function paymentStatusDto(db,config=getPaymentConfig()){
 const status=paymentStatus(config),rate=paymentExchangeRate(db);
 return {...status,available:status.available&&rate!==null,reason:rate===null?'invalid_exchange_rate':status.reason,points_per_yuan:rate,min_amount_fen:MIN_FEN,max_amount_fen:MAX_FEN};
}
function merchantMatches(order,c){
 const s=paymentStatus(c);
 return order.checkout_version===1&&order.channel==='wechat'&&s.mode==='wechat'&&s.available&&order.app_id===c.appid&&order.merchant_id===c.mchid;
}
function validCodeUrl(value){
 if(typeof value!=='string'||value.length>2048||/[\s\x00-\x1f]/.test(value))return false;
 try{const u=new URL(value);return u.protocol==='weixin:'&&u.host==='wxpay'&&!u.username&&!u.password&&!u.hash&&['/bizpayurl','/bizpayurl/up'].includes(u.pathname)&&!!u.searchParams.get('pr');}catch{return false;}
}
function isBusy(o){return Number(o.operation_until_ms||0)>Date.now();}
function retryEligible(o){return o.status==='pending'&&retryStates.has(o.payment_state)&&!o.code_url&&!o.provider_trade_state;}
export function rechargeDto(o,c=getPaymentConfig(),admin=false,db=null){
 if(!o)return null;
 const s=paymentStatus(c),real=merchantMatches(o,c),mock=o.checkout_version===1&&o.channel==='mock'&&s.mode==='dev'&&s.simulation_allowed&&process.env.NODE_ENV!=='production';
 const pending=o.status==='pending',busy=isBusy(o);
 const canRetry=real&&retryEligible(o)&&!busy;
 return {id:o.id,org_id:o.org_id,user_id:o.user_id,amount:o.amount,amount_fen:o.amount_fen??null,points:o.points,points_per_yuan:o.points_per_yuan??null,status:o.status,pay_method:o.pay_method,channel:o.channel,out_trade_no:o.out_trade_no,created_at:o.created_at,paid_at:o.paid_at,closed_at:o.closed_at??null,updated_at:o.updated_at??null,payment_state:o.checkout_version===1?o.payment_state:'legacy_unverified',provider_trade_state:o.provider_trade_state??null,transaction_id:o.checkout_version===1?o.transaction_id??null:null,
  code_url:!admin&&real&&pending&&o.payment_state==='awaiting_payment'&&validCodeUrl(o.code_url)?o.code_url:null,
  can_simulate:mock&&pending&&!busy,can_reconcile:real&&['pending','paid'].includes(o.status)&&!busy,can_close:pending&&(real||mock)&&!busy&&o.payment_state!=='review_required',can_retry:canRetry&&!admin,...refundOrderSummary(db,o,c,admin),...invoiceOrderSummary(db,o,admin)};
}
function loadScoped(db,req,id,admin=false){
 const o=getOrder(db,allowedId(id));
 check(o&&(admin||Number(o.org_id)===Number(req.user.org_id)),404,'充值订单不存在','not_found');return o;
}
export function listRechargeOrders(db,req,admin=false){
 const q=req.query||{},where=[],args=[];
 if(!admin){where.push('org_id=?');args.push(Number(req.user.org_id));}
 else if(q.org_id!==undefined){const n=Number(q.org_id);check(Number.isSafeInteger(n)&&n>0,400,'机构编号无效','invalid_filter');where.push('org_id=?');args.push(n);}
 for(const field of ['status','pay_method','channel'])if(q[field]!==undefined){where.push(field+'=?');args.push(String(q[field]).slice(0,40));}
 if(q.q||q.search){where.push('out_trade_no LIKE ?');args.push('%'+String(q.q||q.search).slice(0,100)+'%');}
 const w=where.length?'WHERE '+where.join(' AND '):'';
 const page=Math.max(1,Math.min(1000000,Math.trunc(Number(q.page)||1))),size=Math.max(1,Math.min(200,Math.trunc(Number(q.page_size)|| (admin?50:200))));
 const list=rows(db,'SELECT * FROM recharge_orders '+w+' ORDER BY id DESC LIMIT ? OFFSET ?',[...args,size,(page-1)*size]),total=row(db,'SELECT COUNT(*) n FROM recharge_orders '+w,args).n,c=getPaymentConfig();
 return {data:list.map(o=>rechargeDto(o,c,admin,db)),total,page,page_size:size};
}
function snapshot(db,o){
 check(o?.checkout_version===1&&o.org_id>0&&o.user_id>0&&TRADE_NO.test(o.out_trade_no||'')&&['wechat','mock'].includes(o.channel)&&o.points>0&&o.points===pointsFor(o.amount_fen,o.points_per_yuan)&&amountFen(o.amount)===o.amount_fen,409,'订单充值快照不匹配，请人工核对','payment_mismatch');
 const org=row(db,'SELECT id,balance_points FROM orgs WHERE id=?',[o.org_id]);
 check(org&&row(db,'SELECT id FROM users WHERE id=? AND org_id=?',[o.user_id,o.org_id]),409,'充值订单原机构或账号归属不符，请人工核对','payment_account_mismatch');return org;
}
function credit(db,o,channel,transactionId,req,source,successTime=null){
 const org=snapshot(db,o),receipt=row(db,'SELECT * FROM recharge_payment_receipts WHERE order_id=?',[o.id]);
 if(o.status==='paid'){
  check(receipt&&receipt.channel===channel&&receipt.points===o.points&&(receipt.transaction_id??null)===(transactionId??null)&&(o.transaction_id??null)===(transactionId??null),409,'已支付订单凭据不匹配，请人工核对','payment_mismatch');
  return {order:o,idempotent:true};
 }
 check(o.status==='pending'&&!receipt,409,'订单不是待支付状态','invalid_state');
 check(Number.isSafeInteger(org.balance_points)&&org.balance_points>=0&&Number.isSafeInteger(org.balance_points+o.points),409,'机构余额无法安全入账，请人工核对','payment_balance_invalid');
 if(transactionId)check(!row(db,'SELECT order_id FROM recharge_payment_receipts WHERE transaction_id=?',[transactionId])&&!row(db,'SELECT id FROM recharge_orders WHERE checkout_version=1 AND transaction_id=?',[transactionId]),409,'微信交易号已关联其他订单','payment_transaction_conflict');
 check(!row(db,"SELECT id FROM point_ledger WHERE ref_type='recharge_order' AND ref_id=?",[o.id]),409,'订单已有积分凭据，请人工核对','payment_mismatch');
 insertRow(db,'recharge_payment_receipts',{order_id:o.id,channel,transaction_id:transactionId??null,points:o.points,created_at:now()});
 run(db,"UPDATE recharge_orders SET status='paid',payment_state='paid',provider_trade_state=?,transaction_id=?,paid_at=?,updated_at=?,code_url=NULL WHERE id=? AND status='pending'",[channel==='wechat'?'SUCCESS':null,transactionId??null,successTime??now(),now(),o.id]);
 addPoints(db,o.org_id,{userId:o.user_id,kind:'recharge',points:o.points,note:channel==='wechat'?'微信支付充值':'本地演示充值',refType:'recharge_order',refId:o.id});
 auditAction(db,req||{},{action:'billing.recharge.confirmed',target_type:'recharge_order',target_id:o.id,org_id:o.org_id,detail:{channel,source,amount_fen:o.amount_fen,points:o.points}});
 return {order:getOrder(db,o.id),idempotent:false};
}
// Old helper remains only for a new explicitly enabled development mock.
export function payRechargeOrder(db,id,req){
 const s=paymentStatus(getPaymentConfig());
 check(process.env.NODE_ENV!=='production'&&s.mode==='dev'&&s.simulation_allowed,409,'仅显式非生产演示模式允许模拟支付','simulation_unavailable');
 return tx(db,()=>{
  const o=getOrder(db,allowedId(id));check(o,404,'充值订单不存在','not_found');
  check(o.checkout_version===1&&o.channel==='mock'&&['wechat','alipay'].includes(o.pay_method),409,'真实或历史未核验订单不允许模拟入账','simulation_unavailable');
  return credit(db,o,'mock',null,req,'simulation');
 });
}
function verifyTrade(o,t,success=false){
 check(t&&t.appid===o.app_id&&t.mchid===o.merchant_id&&t.out_trade_no===o.out_trade_no&&(!t.trade_type||t.trade_type==='NATIVE')&&(!t.amount||((t.amount.total===undefined||t.amount.total===o.amount_fen)&&(t.amount.currency===undefined||t.amount.currency==='CNY'))),409,'微信订单、商户或金额与本地快照不符','payment_mismatch');
 if(t.amount?.payer_total!==undefined)check(Number.isSafeInteger(t.amount.payer_total)&&t.amount.payer_total>=0&&t.amount.payer_total<=o.amount_fen,409,'微信付款金额不匹配','payment_mismatch');
 if(t.amount?.payer_currency!==undefined)check(t.amount.payer_currency==='CNY',409,'微信付款币种不匹配','payment_mismatch');
 if(success)check(t.trade_state==='SUCCESS'&&t.trade_type==='NATIVE'&&TRANSACTION.test(t.transaction_id||'')&&t.amount?.total===o.amount_fen&&t.amount?.currency==='CNY'&&typeof t.success_time==='string'&&Number.isFinite(Date.parse(t.success_time)),409,'微信支付成功凭据不完整或与订单不符','payment_mismatch');
}
export function settleWechatTransaction(db,t,{req,source='query',eventId=null,config=getPaymentConfig()}={}){
 return tx(db,()=>{
  const o=row(db,'SELECT * FROM recharge_orders WHERE out_trade_no=? AND checkout_version=1 AND channel=?',[t?.out_trade_no||'','wechat']);
  check(o&&merchantMatches(o,config),409,'微信通知无对应且可信的本地订单','payment_mismatch');snapshot(db,o);verifyTrade(o,t,true);
  if(eventId!==null){
   check(typeof eventId==='string'&&eventId.length>0&&eventId.length<=128,400,'微信通知编号无效','payment_mismatch');
   const e=row(db,'SELECT * FROM wechat_payment_notifications WHERE event_id=?',[eventId]);
   if(e)check(e.order_id===o.id&&e.transaction_id===t.transaction_id,409,'微信通知编号与已处理交易冲突','payment_mismatch');
  }
  const result=credit(db,o,'wechat',t.transaction_id,req,source,new Date(t.success_time).toISOString());
  if(eventId!==null)run(db,'INSERT OR IGNORE INTO wechat_payment_notifications(event_id,order_id,transaction_id,received_at) VALUES(?,?,?,?)',[eventId,o.id,t.transaction_id,now()]);
  return result;
 });
}
function leaseCurrent(db,id,token){
 const o=getOrder(db,id);return o&&o.operation_token===token&&Number(o.operation_until_ms)>Date.now()?o:null;
}
function state(db,id,next,trade=null,code=undefined,token){
 const values=[next,trade,now()];let sql="UPDATE recharge_orders SET payment_state=?,provider_trade_state=COALESCE(?,provider_trade_state),updated_at=?";
 if(code!==undefined){sql+=',code_url=?';values.push(code);}
 run(db,sql+" WHERE id=? AND status='pending' AND operation_token=? AND operation_until_ms>?",[...values,id,token,Date.now()]);return getOrder(db,id);
}
function markClosed(db,o,req,source,trade='CLOSED',token=null){
 return tx(db,()=>{
  const current=getOrder(db,o.id);snapshot(db,current);
  check(current.status!=='paid',409,'订单已支付，不能关闭','payment_already_paid');
  if(current.status==='closed')return current;
  check(current.status==='pending',409,'订单状态不能关闭','invalid_state');
  if(current.channel==='wechat')check(leaseCurrent(db,o.id,token),409,'订单核对操作已更新，请重新查询微信关单状态','payment_operation_changed');
  run(db,"UPDATE recharge_orders SET status='closed',payment_state='closed',provider_trade_state=?,code_url=NULL,closed_at=?,updated_at=? WHERE id=? AND status='pending'",[trade,now(),now(),o.id]);
  auditAction(db,req,{action:'billing.recharge.close',target_type:'recharge_order',target_id:o.id,org_id:o.org_id,detail:{channel:o.channel,source}});
  return getOrder(db,o.id);
 });
}
function acquire(db,id){
 return tx(db,()=>{
  const token=crypto.randomBytes(16).toString('hex'),at=Date.now();
  const change=run(db,'UPDATE recharge_orders SET operation_token=?,operation_until_ms=? WHERE id=? AND checkout_version=1 AND (operation_until_ms IS NULL OR operation_until_ms<=?)',[token,at+LEASE_MS,id,at]);
  return change.changes?token:null;
 });
}
function release(db,id,token){run(db,'UPDATE recharge_orders SET operation_token=NULL,operation_until_ms=NULL WHERE id=? AND operation_token=?',[id,token]);}
function validateRequest(b){
 check(plain(b)&&Object.keys(b).every(k=>REQUEST_FIELDS.includes(k)),400,'充值请求参数无效','invalid_request');
 const fen=amountFen(b.amount);
 check(typeof b.pay_method==='string'&&['wechat','alipay'].includes(b.pay_method),400,'不支持的支付方式','invalid_pay_method');
 check(typeof b.idempotency_key==='string'&&KEY.test(b.idempotency_key),400,'充值请求编号无效','invalid_idempotency_key');
 return {fen,method:b.pay_method,idempotencyDigest:digest(b.idempotency_key)};
}
export function createPaymentManager(db,{fetchImpl}={}){
 const client=config=>createWechatPayClient({config,...(fetchImpl?{fetchImpl}:{})});
 const clientFor=o=>{
  const c=getPaymentConfig();
  check(merchantMatches(o,c),503,'当前微信配置与原订单不一致或不可用，请联系管理员核对','payment_unavailable');
  return {c,provider:client(c)};
 };
 async function native(o,provider,token){
  // A suspended/expired owner cannot send another request or overwrite a
  // newer owner's QR/state. A signed callback always wins over pending state.
  if(!leaseCurrent(db,o.id,token)||getOrder(db,o.id).status!=='pending')return getOrder(db,o.id);
  try{
   const response=await provider.nativeCreate({out_trade_no:o.out_trade_no,amount_fen:o.amount_fen,description:'咔咔创客机构积分充值'});
   check(validCodeUrl(response?.code_url),502,'微信付款码无效','wechat_upstream_error');
   return state(db,o.id,'awaiting_payment',null,response.code_url,token);
  }catch{
   return state(db,o.id,'unknown',null,undefined,token);
  }
 }
 async function queryOrder(o,req,{retryCreate=false,closing=false,token}={}){
  const {c,provider}=clientFor(o);
  const latest=()=>getOrder(db,o.id);
  const lease=()=>leaseCurrent(db,o.id,token);
  const stale=()=>{
   if(closing)throw err(409,'订单核对操作已更新，请重新查询后再关闭','payment_operation_changed');
   return {order:latest(),idempotent:true};
  };
  if(!lease())return stale();
  let t;
  try{t=await provider.query(o.out_trade_no);}
  catch(e){
   if(!lease())return stale();
   const current=latest();
   if(current.status!=='pending'){
    if(closing)throw err(409,'订单已完成处理，不能关闭','payment_already_paid');
    if(o.status==='pending')return {order:current,idempotent:true};
   }
   if(e?.code==='wechat_order_not_found'){
    if(current.status!=='pending')throw err(409,'已结算订单在微信查询中不存在，请人工核对','payment_mismatch');
    const eligible=retryEligible(current);
    state(db,o.id,eligible?'not_found':'review_required',null,eligible?undefined:null,token);
    if(closing)throw err(409,'微信未确认关单，原订单保留待核对','payment_close_unconfirmed');
    const fresh=lease();
    if(retryCreate&&eligible&&fresh&&retryEligible(fresh))return {order:await native(fresh,provider,token),idempotent:true};
    return {order:latest(),idempotent:true};
   }
   if(closing)throw err(502,'无法确认微信订单状态，未关闭订单','payment_close_unconfirmed');
   if(current.status==='pending'&&retryEligible(current))state(db,o.id,'unknown',null,undefined,token);
   throw err(502,'无法确认微信订单状态，请稍后核对原订单','payment_reconcile_failed');
  }
  verifyTrade(o,t);
  // Authentic SUCCESS is financial evidence independently of an operation
  // lease. Durable receipt/status CAS still forbids closed/mismatched credit.
  if(t.trade_state==='SUCCESS'){
   const paid=settleWechatTransaction(db,t,{req,source:'query',config:c});
   if(closing)throw err(409,'订单已完成真实支付，不能关闭','payment_already_paid');
   return paid;
  }
  const current=lease();if(!current)return stale();
  if(current.status==='paid'){
   if(closing)throw err(409,'订单已支付，不能关闭','payment_already_paid');
   if(t.trade_state==='REFUND'){
    const receipt=row(db,'SELECT * FROM recharge_payment_receipts WHERE order_id=?',[o.id]);
    check(t.trade_type==='NATIVE'&&t.amount?.total===current.amount_fen&&t.amount?.currency==='CNY'&&
      t.transaction_id===current.transaction_id&&receipt?.channel==='wechat'&&receipt.transaction_id===current.transaction_id&&receipt.points===current.points,
      409,'微信退款状态交易号与已支付凭据不符，请人工核对','payment_mismatch');
    run(db,"UPDATE recharge_orders SET provider_trade_state='REFUND',updated_at=? WHERE id=? AND status='paid' AND operation_token=? AND operation_until_ms>?",[now(),o.id,token,Date.now()]);
   }else if(o.status==='paid')throw err(409,'已入账订单与微信当前状态不一致，请人工核对','payment_mismatch');
   return {order:latest(),idempotent:true};
  }
  if(current.status==='closed')return {order:current,idempotent:true};
  if(t.trade_state==='CLOSED')return {order:markClosed(db,current,req,'query','CLOSED',token),idempotent:true};
  if(t.trade_state==='NOTPAY'){
   state(db,o.id,'awaiting_payment','NOTPAY',undefined,token);
   if(closing){
    const fresh=lease();
    check(fresh&&fresh.status==='pending',409,'订单核对操作已结束，不能关闭','payment_operation_changed');
    try{const closed=await provider.close(o.out_trade_no);check(closed?.closed===true,502,'未收到微信关单确认','payment_close_unconfirmed');}
    catch{throw err(502,'微信未确认关单，原订单仍待核对','payment_close_unconfirmed');}
    return {order:markClosed(db,o,req,'close','CLOSED',token),idempotent:true};
   }
  }else{
   state(db,o.id,t.trade_state==='USERPAYING'?'user_paying':'review_required',t.trade_state,t.trade_state==='USERPAYING'?undefined:null,token);
   if(closing)throw err(409,'微信状态未允许安全关单，请先核对','payment_close_unconfirmed');
  }
  return {order:latest(),idempotent:true};
 }
 return {
  async create(req,b){
   const p=validateRequest(b),orgId=Number(req.user.org_id),userId=req.user.id;
   const found=tx(db,()=>{
    const existing=row(db,'SELECT * FROM recharge_orders WHERE org_id=? AND user_id=? AND idempotency_digest=? AND checkout_version=1',[orgId,userId,p.idempotencyDigest]);
    if(existing){
     check(existing.amount_fen===p.fen&&existing.pay_method===p.method,409,'同一请求编号已用于另一充值金额或支付方式','idempotency_conflict');return {o:existing,fresh:false};
    }
    const config=getPaymentConfig(),status=paymentStatus(config),rate=paymentExchangeRate(db);
    check(status.available,503,'支付服务尚未配置，请联系平台管理员','payment_unavailable');
    check(status.methods.includes(p.method),400,'当前通道不支持该支付方式','invalid_pay_method');
    check(rate!==null,400,'平台积分兑换比例不合法','invalid_exchange_rate');
    const points=pointsFor(p.fen,rate);check(points>=1,400,'当前金额不足以兑换1积分','invalid_amount');
    let out;do{out='KK'+crypto.randomBytes(15).toString('hex');}while(row(db,'SELECT id FROM recharge_orders WHERE out_trade_no=?',[out]));
    const channel=status.mode==='wechat'?'wechat':'mock';
    const id=insertRow(db,'recharge_orders',{org_id:orgId,user_id:userId,amount:p.fen/100,amount_fen:p.fen,points,points_per_yuan:rate,status:'pending',pay_method:p.method,channel,out_trade_no:out,checkout_version:1,idempotency_digest:p.idempotencyDigest,app_id:channel==='wechat'?config.appid:null,merchant_id:channel==='wechat'?config.mchid:null,payment_state:channel==='wechat'?'creating':'awaiting_payment',created_at:now(),updated_at:now()});
    auditAction(db,req,{action:'billing.recharge.create',target_type:'recharge_order',target_id:id,org_id:orgId,detail:{amount_fen:p.fen,points,channel}});
    return {o:getOrder(db,id),fresh:true};
   });
   let o=found.o;
   if(o.channel==='wechat'&&o.status==='pending'&&merchantMatches(o,getPaymentConfig())&&(found.fresh||retryEligible(o))){
    const token=acquire(db,o.id);
    if(token)try{
     if(found.fresh){const {provider}=clientFor(o);o=await native(o,provider,token);}
     else try{o=(await queryOrder(o,req,{retryCreate:true,token})).order;}catch{/* existing idempotent request remains recoverable */}
    }finally{release(db,o.id,token);}
   }
   return {order:rechargeDto(getOrder(db,o.id),getPaymentConfig(),false,db),fresh:found.fresh};
  },
  async reconcile(req,id,b={},admin=false){
   check(plain(b)&&Object.keys(b).every(k=>k==='retry_create')&&(!Object.hasOwn(b,'retry_create')||typeof b.retry_create==='boolean'),400,'核对请求参数不合法','invalid_request');
   check(!admin||!b.retry_create,403,'平台管理员只能核对，不代机构创建付款码','forbidden');
   const o=loadScoped(db,req,id,admin);check(o.checkout_version===1&&o.channel==='wechat'&&o.status!=='closed',409,'仅真实待核对/已支付订单支持微信查单','invalid_state');
   clientFor(o);const token=acquire(db,o.id);check(token,409,'订单正在处理，请稍后核对','payment_operation_in_progress');
   let result;try{result=await queryOrder(o,req,{retryCreate:b.retry_create===true,token});}finally{release(db,o.id,token);}
   return {order:rechargeDto(getOrder(db,o.id),getPaymentConfig(),admin,db),idempotent:result.idempotent};
  },
  async close(req,id,admin=false){
   const o=loadScoped(db,req,id,admin);check(o.checkout_version===1,409,'历史未核验订单需人工处理','invalid_state');
   check(o.status!=='paid',409,'订单已支付，不能关闭','payment_already_paid');
   if(o.status==='closed')return rechargeDto(o,getPaymentConfig(),admin,db);
   if(o.channel==='mock'){
    const s=paymentStatus(getPaymentConfig());check(s.mode==='dev'&&s.simulation_allowed&&process.env.NODE_ENV!=='production',409,'当前未开启本地演示订单操作','simulation_unavailable');
    return rechargeDto(markClosed(db,o,req,'simulation',null),getPaymentConfig(),admin,db);
   }
   clientFor(o);const token=acquire(db,o.id);check(token,409,'订单正在处理，请稍后再试','payment_operation_in_progress');
   try{await queryOrder(o,req,{closing:true,token});}finally{release(db,o.id,token);}
   return rechargeDto(getOrder(db,o.id),getPaymentConfig(),admin,db);
  },
  simulate(req,id,admin=false){const o=loadScoped(db,req,id,admin),r=payRechargeOrder(db,o.id,req);return {order:rechargeDto(r.order,getPaymentConfig(),admin,db),idempotent:r.idempotent};},
  get(req,id,admin=false){return rechargeDto(loadScoped(db,req,id,admin),getPaymentConfig(),admin,db);},
  async notify(headers,raw){
   const c=getPaymentConfig(),s=paymentStatus(c);
   check(s.mode==='wechat'&&s.available,503,'微信支付未配置','payment_unavailable');
   const event=await client(c).verifyNotification(headers,raw);
   check(event?.event_type==='TRANSACTION.SUCCESS'&&event.id&&event.transaction,400,'非支付成功通知','payment_mismatch');
   return settleWechatTransaction(db,event.transaction,{source:'notify',eventId:event.id,config:c});
  },
 };
}
