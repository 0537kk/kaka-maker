import {verifiedCredit} from './recharge-policy.js';
const FLAGS=['can_approve','can_reject','can_reconcile','can_retry'];
const STATE_POINTS={requested:'none',rejected:'none',processing:'held',unknown:'held',not_found:'held',abnormal:'held',completed:'deducted',closed:'released'};
const positive=n=>Number.isSafeInteger(Number(n))&&Number(n)>0;
const optionalText=(v,max=500)=>v==null?'':typeof v==='string'&&v.length<=max?v:(()=>{throw Error('退款说明格式异常。');})();
const validDate=v=>typeof v==='string'&&v.length>0&&Number.isFinite(Date.parse(v));
export const refundMoney=fen=>`¥${(fen/100).toFixed(2)}`;
export function refundAccess(user,scope){
 const cap=!Array.isArray(user?.capabilities)||user.capabilities.includes('billing.manage');
 return Boolean(cap&&positive(user?.id)&&((scope==='org'&&user.role==='org_admin'&&positive(user.org_id))||(scope==='admin'&&user.role==='platform_admin'&&user.org_id==null)));
}
export const refundGate=s=>Boolean(s?.mode==='wechat'&&s.available===true&&s.refunds_enabled===true);
export function canRequestRefund(order,payment,user){
 return Boolean(refundAccess(user,'org')&&refundGate(payment)&&order?.org_id===Number(user.org_id)&&verifiedCredit(order)&&order.channel==='wechat'&&order.can_request_refund===true&&!order.refund_id&&!order.refund_status&&positive(order.amount_fen)&&positive(order.points));
}
export function parseRefund(d){
 if(!d||![d.id,d.order_id,d.org_id,d.amount_fen,d.points].every(positive)||typeof d.out_trade_no!=='string'||!d.out_trade_no||d.out_trade_no.length>160||!Object.hasOwn(STATE_POINTS,d.status)||d.points_state!==STATE_POINTS[d.status]||!Number.isSafeInteger(d.frozen_points)||d.frozen_points!==(d.points_state==='held'?Number(d.points):0)||!validDate(d.requested_at)||!FLAGS.every(k=>typeof d[k]==='boolean')||(d.manual_review!==undefined&&typeof d.manual_review!=='boolean')||(d.invoice_followup_required!==undefined&&typeof d.invoice_followup_required!=='boolean'))throw Error('退款记录与积分状态未能核对，请刷新。');
 if(d.status==='completed'&&(d.provider_status!=='SUCCESS'||!validDate(d.completed_at))||d.status==='closed'&&d.provider_status!=='CLOSED')throw Error('退款终态未能核对，请重新查询。');
 const approved=d.points_state!=='none';if(approved&&(!validDate(d.approved_at)||typeof d.out_refund_no!=='string'||!d.out_refund_no||d.out_refund_no.length>128))throw Error('已审批退款记录缺少对应退款单号。');
 return {id:Number(d.id),order_id:Number(d.order_id),org_id:Number(d.org_id),out_trade_no:d.out_trade_no,amount_fen:Number(d.amount_fen),points:Number(d.points),out_refund_no:optionalText(d.out_refund_no,128)||null,provider_refund_id:optionalText(d.provider_refund_id,128)||null,status:d.status,requested_at:d.requested_at,approved_at:d.approved_at||null,completed_at:d.completed_at||null,reason:optionalText(d.reason),reject_reason:optionalText(d.reject_reason),provider_status:optionalText(d.provider_status,64)||null,points_state:d.points_state,frozen_points:d.frozen_points,manual_review:d.manual_review===true,invoice_followup_required:d.invoice_followup_required===true,...Object.fromEntries(FLAGS.map(k=>[k,d[k]===true]))};
}
export function verifyRefundForOrder(raw,order){const r=parseRefund(raw);if(r.order_id!==Number(order.id)||r.org_id!==Number(order.org_id)||r.amount_fen!==Number(order.amount_fen)||r.points!==Number(order.points)||order.out_trade_no&&r.out_trade_no!==order.out_trade_no)throw Error('返回退款申请与原充值订单不一致。');return r;}
export function verifyRefundUpdate(raw,before){const r=parseRefund(raw);if(r.id!==before.id||r.order_id!==before.order_id||r.org_id!==before.org_id||r.out_trade_no!==before.out_trade_no||r.amount_fen!==before.amount_fen||r.points!==before.points||(before.out_refund_no&&r.out_refund_no!==before.out_refund_no))throw Error('服务端返回的退款记录与原申请不一致。');return r;}
export function refundActions(row,payment,user,scope){
 const permitted=refundAccess(user,scope)&&(scope==='admin'||Number(user.org_id)===row.org_id);
 if(!permitted)return {approve:false,reject:false,reconcile:false,retry:false};
 const admin=scope==='admin',requested=row.status==='requested'&&row.points_state==='none',approved=row.points_state!=='none';
 return {approve:Boolean(admin&&refundGate(payment)&&requested&&row.can_approve),reject:Boolean(admin&&requested&&row.can_reject),reconcile:Boolean(approved&&row.can_reconcile),retry:Boolean(admin&&refundGate(payment)&&approved&&!row.manual_review&&row.points_state==='held'&&['unknown','not_found'].includes(row.status)&&row.can_retry)};
}
export function refundStatusLabel(r){if(r?.manual_review===true)return r.points_state==='held'?'微信退款证据冲突，冻结积分待人工核对':'微信退款证据冲突，待人工核对';return ({requested:'待平台审批',rejected:'已驳回',processing:'退款处理中 · 待核验',unknown:'退款状态未知 · 待核验',not_found:'暂未查到退款单 · 待核验',abnormal:'退款异常 · 人工核对',completed:'退款已核验完成',closed:'退款已确认关闭'})[r?.status]||'退款状态未确认';}
export function refundPointsLabel(r){const points=Number(r.points).toLocaleString('zh-CN');if(r.manual_review===true&&r.points_state==='deducted')return `账本已扣除 ${points} 积分 · 待人工核对`;if(r.manual_review===true&&r.points_state==='released')return `账本已释放 ${points} 积分 · 待人工核对`;return ({none:'未冻结积分',held:`冻结 ${points} 积分 · 不可使用`,deducted:`已核验扣除 ${points} 积分`,released:`已释放 ${points} 积分`})[r.points_state]||'积分状态未确认';}
export function refundFailure(e){
 if(e?.status===402||e?.code==='insufficient_points')return '机构可用积分不足，未审批、未冻结或扣除积分。请先核对机构余额。';
 if(e?.status===403)return '当前账号没有此退款操作权限。';
 if(e?.code==='refund_state_conflict')return '微信退款证据冲突，冻结积分待人工核对。请以服务端最新积分账本为准，不要重复退款。';
 if(e?.status===409)return '退款记录状态已变化，或原退款尚待核验。请刷新服务端状态并重新确认。';
 if(e?.status===400)return '退款请求未确认，请核对申请、理由和审批条件。';
 return '退款操作结果尚未确认，请刷新退款记录或查询原退款单，不要重复申请新的退款。';
}
