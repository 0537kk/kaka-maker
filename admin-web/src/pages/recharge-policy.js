import {brandStorageKey} from '../brand.js';
const CHANNELS=new Set(['wechat','mock']);
const STATES=new Set(['creating','unknown','awaiting_payment','not_found','user_paying','paid','closed','review_required','legacy_unverified']);
const METHODS=new Set(['wechat','alipay']);
const INVOICE_STATES=new Set(['pending','approved','rejected','withdrawn','cancelled','issued','corrected']);
const REFUND_STATES=new Set(['requested','rejected','processing','unknown','not_found','abnormal','completed','closed']);
const ATTEMPT_KEY=/^[A-Za-z0-9_-]{16,128}$/;
const amountRange={min_amount_fen:1,max_amount_fen:10000000};
const integer=(n,min,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const str=v=>typeof v==='string'?v:'';
export function parsePaymentStatus(reply){
 const d=reply?.data??reply;
 if(!d||!['disabled','dev','wechat'].includes(d.mode)||typeof d.available!=='boolean'||typeof d.simulation_allowed!=='boolean'||!Array.isArray(d.methods)||d.methods.some(x=>!METHODS.has(x))||new Set(d.methods).size!==d.methods.length||!integer(d.min_amount_fen,1,10000000)||!integer(d.max_amount_fen,d.min_amount_fen,10000000)||(d.points_per_yuan!==null&&!integer(d.points_per_yuan,1,1000000)))throw Error('支付通道状态未确认。');
 if(d.mode==='disabled'&&(d.available||d.methods.length||d.simulation_allowed)||d.mode==='wechat'&&(d.simulation_allowed||d.methods.some(x=>x!=='wechat')||d.available&&!d.methods.includes('wechat'))||d.mode==='dev'&&d.available&&!d.simulation_allowed)throw Error('支付通道状态不一致，已禁止新建订单。');
 return {mode:d.mode,available:d.available,methods:[...d.methods],simulation_allowed:d.simulation_allowed,refunds_enabled:d.refunds_enabled===true,reason:typeof d.reason==='string'?d.reason.slice(0,100):null,points_per_yuan:d.points_per_yuan,min_amount_fen:d.min_amount_fen,max_amount_fen:d.max_amount_fen};
}
export function amountFen(value,status=amountRange){
 const v=String(value??'').trim();if(!/^\d+(?:\.\d{1,2})?$/.test(v)||v.length>12)throw Error('请输入有效金额，最多两位小数。');
 const [whole,fraction='']=v.split('.'),fen=Number(whole)*100+Number(fraction.padEnd(2,'0'));
 const min=status?.min_amount_fen??1,max=status?.max_amount_fen??10000000;
 if(!integer(fen,min,max))throw Error(`充值金额必须在 ¥${(min/100).toFixed(2)} 至 ¥${(max/100).toFixed(2)} 之间。`);
 return fen;
}
export function pointsEstimate(fen,status){return integer(fen,1)&&integer(status?.points_per_yuan,1,1000000)?Math.round(fen*status.points_per_yuan/100):null;}
export function safeWechatPayUrl(value){
 if(typeof value!=='string'||value.length>256||!/^weixin:\/\/wxpay\/bizpayurl(?:\/up)?\?[A-Za-z0-9_.~%+&=\/-]+$/.test(value))return null;
 try{const url=new URL(value);if(url.protocol!=='weixin:'||url.hostname!=='wxpay'||!['/bizpayurl','/bizpayurl/up'].includes(url.pathname)||url.port||url.username||url.password||url.hash)return null;const params=[...url.searchParams.entries()],keys=new Set();for(const [k,v] of params){if(!/^[A-Za-z0-9_]{1,32}$/.test(k)||!/^[A-Za-z0-9._~+\/=\-]{1,128}$/.test(v)||keys.has(k))return null;keys.add(k);}return url.searchParams.get('pr')?value:null;}catch{return null;}
}
export function parseRechargeOrder(d){
 if(!d||!integer(Number(d.id),1)||!integer(Number(d.points),0)||!integer(Number(d.org_id),1)||!integer(Number(d.user_id),1)||!str(d.out_trade_no)||!METHODS.has(d.pay_method))throw Error('服务器返回的订单数据未能核对。');
 const fen=amountFen(d.amount),channel=CHANNELS.has(d.channel)?d.channel:'unknown';let state=STATES.has(d.payment_state)?d.payment_state:'legacy_unverified';
 if(d.amount_fen!=null&&d.amount_fen!==fen)throw Error('本地订单金额与服务端分值不相符。');
 const status=['pending','paid','closed','failed','expired','refunded','void'].includes(d.status)?d.status:'unknown';
 const providerState=str(d.provider_trade_state).slice(0,64)||null;
 const historical=channel==='unknown'||state==='legacy_unverified';
 if(!historical&&(state==='paid'&&status!=='paid'||status==='paid'&&state!=='paid'||state==='closed'&&status!=='closed'||status==='closed'&&state!=='closed'||channel==='wechat'&&state==='paid'&&!['SUCCESS','REFUND'].includes(providerState)))state='review_required';
 const url=!historical&&channel==='wechat'&&status==='pending'&&state==='awaiting_payment'?safeWechatPayUrl(d.code_url):null;
 return {id:Number(d.id),org_id:Number(d.org_id),user_id:Number(d.user_id),amount:fen/100,amount_fen:fen,points:Number(d.points),points_per_yuan:integer(d.points_per_yuan,1,1000000)?d.points_per_yuan:null,status,pay_method:d.pay_method,channel,out_trade_no:str(d.out_trade_no).slice(0,160),created_at:d.created_at,paid_at:d.paid_at,updated_at:d.updated_at,payment_state:state,provider_trade_state:providerState,code_url:url,can_simulate:!historical&&state!=='review_required'&&status==='pending'&&d.can_simulate===true,can_reconcile:!historical&&channel==='wechat'&&d.can_reconcile===true,can_close:!historical&&state!=='review_required'&&status==='pending'&&d.can_close===true,can_retry:!historical&&channel==='wechat'&&status==='pending'&&['creating','unknown','not_found'].includes(state)&&!url&&d.can_retry===true,idempotency_key:ATTEMPT_KEY.test(d.idempotency_key||'')?d.idempotency_key:null,can_request_refund:!historical&&channel==='wechat'&&status==='paid'&&state==='paid'&&providerState==='SUCCESS'&&d.can_request_refund===true,refund_id:integer(Number(d.refund_id),1)?Number(d.refund_id):null,refund_status:REFUND_STATES.has(d.refund_status)?d.refund_status:null,can_request_invoice:!historical&&channel==='wechat'&&status==='paid'&&state==='paid'&&providerState==='SUCCESS'&&d.can_request_invoice===true,invoice_id:integer(Number(d.invoice_id),1)?Number(d.invoice_id):null,invoice_status:INVOICE_STATES.has(d.invoice_status)?d.invoice_status:null};
}
export const canMockSimulate=(o,s)=>Boolean(s?.mode==='dev'&&s.available===true&&s.simulation_allowed===true&&o?.channel==='mock'&&o.status==='pending'&&o.payment_state!=='legacy_unverified'&&o.can_simulate===true);
export const verifiedCredit=o=>Boolean(o?.status==='paid'&&o.payment_state==='paid'&&(o.channel==='mock'||o.channel==='wechat'&&o.provider_trade_state==='SUCCESS'));
export function orderStateLabel(o){if(o.channel==='wechat'&&o.status==='paid'&&o.provider_trade_state==='REFUND')return o.refund_status==='completed'?'原充值已关联核验退款':'退款状态需人工核对';if(o.payment_state==='legacy_unverified')return '历史未核验';if(o.channel==='mock'&&o.payment_state==='paid')return '模拟已入账';if(o.channel==='mock'&&o.payment_state==='awaiting_payment')return '等待模拟支付';return ({creating:'正在创建',unknown:'支付结果待核验',awaiting_payment:'等待支付',not_found:'暂未查到原支付订单',user_paying:'用户支付处理中',paid:'已核验支付成功',closed:'已确认关闭',review_required:'需人工复核'})[o.payment_state]||'待核验';}
export function channelLabel(o){return o.channel==='wechat'?'微信 Native（真实支付）':o.channel==='mock'?'本地模拟（非真实支付）':'未知历史通道';}
export function listRechargeOrders(rows){const result=[],invalid=[];for(const row of Array.isArray(rows)?rows:[])try{result.push(parseRechargeOrder(row));}catch{invalid.push(row?.id);}return {orders:result,invalidCount:invalid.length};}
function randomId(){if(typeof globalThis.crypto?.randomUUID==='function')return globalThis.crypto.randomUUID();if(typeof globalThis.crypto?.getRandomValues!=='function')throw Error('当前环境无法生成安全的订单请求标识，请重新打开控制台。');const b=crypto.getRandomValues(new Uint8Array(24));return [...b].map(x=>x.toString(16).padStart(2,'0')).join('');}
export function requestForAttempt(fen,method,mode){if(!integer(fen,1,10000000)||!METHODS.has(method))throw Error('充值请求参数不合法。');return {amount:(fen/100).toFixed(2),pay_method:method,idempotency_key:randomId(),...(mode?{mode}:{})};}
const storageKey=key=>brandStorageKey(`kaka-recharge-pending:${key}`);
function normalizeAttempt(a){if(!a||!METHODS.has(a.pay_method)||!ATTEMPT_KEY.test(a.idempotency_key||'')||typeof a.amount!=='string')return null;try{const fen=amountFen(a.amount);return {amount:(fen/100).toFixed(2),pay_method:a.pay_method,idempotency_key:a.idempotency_key,...(['dev','wechat'].includes(a.mode)?{mode:a.mode}:{})};}catch{return null;}}
export function loadAttempt(key,storage){if(!key)return null;try{const s=storage??globalThis.localStorage;return normalizeAttempt(JSON.parse(s.getItem(storageKey(key))||'null'));}catch{return null;}}
export function saveAttempt(key,a,storage){if(!key)return false;try{const s=storage??globalThis.localStorage,p=normalizeAttempt(a);if(!p)return false;s.setItem(storageKey(key),JSON.stringify(p));return true;}catch{return false;}}
export function clearAttempt(key,storage,expectedKey){if(!key)return;try{const s=storage??globalThis.localStorage;if(expectedKey&&loadAttempt(key,s)?.idempotency_key!==expectedKey)return;s.removeItem(storageKey(key));}catch{}}
export function requestPayload(attempt){return {amount:attempt.amount,pay_method:attempt.pay_method,idempotency_key:attempt.idempotency_key};}
export const noOrderCreated=e=>['invalid_amount','invalid_pay_method','invalid_idempotency_key','invalid_request','invalid_exchange_rate','payment_unavailable'].includes(e?.code);
export function paymentError(e,creating=false){if(e?.code==='idempotency_conflict')return '原请求标识与已有订单内容冲突，请核对历史订单或联系平台，不会自动创建新订单。';if(e?.status===403)return '当前账号无权执行此订单操作。';if(noOrderCreated(e))return creating?'本次请求未创建订单，请检查金额、积分兑换比例及支付通道配置。':'支付通道暂不可用或请求无效；已有订单状态仍以服务端核验为准。';return '服务器支付结果尚未确认，请查看订单状态或重试原请求。';}
