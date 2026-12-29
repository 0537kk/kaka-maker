import {can} from '../permissions.js';
import {verifiedCredit} from './recharge-policy.js';

export const MAX_PDF_BYTES=5*1024*1024;
export const INVOICE_LABELS=Object.freeze({pending:'待审核',approved:'审核通过 · 尚未登记开具',rejected:'已驳回',withdrawn:'已撤回',cancelled:'已取消（未开具）',issued:'已登记外部实际开具',corrected:'已登记外部实际更正'});
export const EVIDENCE_LABELS=Object.freeze({issued:'原开具凭证',red:'红字更正凭证',void:'纸票作废凭证'});
const FLAGS=['can_withdraw','can_review','can_cancel','can_issue','can_correct'];
const pos=n=>Number.isSafeInteger(n)&&n>0;
const taxId=s=>typeof s==='string'&&/^(?:[A-Z0-9]{15}|[A-Z0-9]{18}|[A-Z0-9]{20})$/.test(s);
const validDate=s=>typeof s==='string'&&s.length<=40&&Number.isFinite(Date.parse(s));
const requestId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(s);
const text=(v,max,min=0)=>{if(typeof v!=='string'||v.length>max||v.trim().length<min||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v))throw Error('字段格式或长度不符。');return v.trim();};
const single=(v,max,min=1)=>{const s=text(v,max,min);if(/[\r\n\t]/.test(s))throw Error('请输入单行信息。');return s;};
const opt=(v,max)=>v==null?'':text(v,max);
const dateOrNull=v=>v==null?null:validDate(v)?v:(()=>{throw Error('记录时间未能核对。');})();
const enumOrNull=(v,choices)=>v==null?null:choices.includes(v)?v:(()=>{throw Error('发票记录类型不符。');})();
export const invoiceMoney=fen=>'¥'+(fen/100).toFixed(2);
export function invoiceAccess(user,scope,action='read'){
 const role=scope==='org'&&user?.role==='org_admin'&&pos(user.org_id)||scope==='admin'&&user?.role==='platform_admin'&&user.org_id==null;
 return Boolean(role&&pos(user?.id)&&can(user,'invoice.read')&&(action==='read'||scope==='org'&&action==='request'&&can(user,'invoice.request')||scope==='admin'&&action==='manage'&&can(user,'invoice.manage')));
}
export function canRequestInvoice(order,user){return Boolean(invoiceAccess(user,'org','request')&&order?.org_id===user.org_id&&pos(order.id)&&pos(order.amount_fen)&&order.channel==='wechat'&&verifiedCredit(order)&&order.can_request_invoice===true&&(!order.refund_status||['rejected','closed'].includes(order.refund_status)));}
export function newInvoiceRequestId(){if(typeof globalThis.crypto?.randomUUID==='function')return crypto.randomUUID();if(!globalThis.crypto?.getRandomValues)throw Error('当前环境不能生成安全的发票申请编号。');return [...crypto.getRandomValues(new Uint8Array(24))].map(v=>v.toString(16).padStart(2,'0')).join('');}
export function invoiceRequestBody(form,id){
 const title=single(form.buyer_title,120,2),taxpayer=single(form.taxpayer_id,20);if(!taxId(taxpayer))throw Error('请输入15、18或20位单位税号（大写字母和数字）。');
 if(!requestId(id))throw Error('申请编号未能核对。');const remark=opt(form.remark,500);
 return {request_id:id,buyer_title:title,taxpayer_id:taxpayer,invoice_kind:'ordinary',...(remark?{remark}:{})};
}
export function parseInvoice(d,{detail=false}={}){
 if(!d||![d.id,d.order_id,d.org_id,d.amount_fen,d.revision].every(pos)||d.invoice_kind!=='ordinary'||!Object.hasOwn(INVOICE_LABELS,d.status)||!validDate(d.requested_at)||!FLAGS.every(k=>typeof d[k]==='boolean')||typeof d.tax_followup_required!=='boolean'||!Array.isArray(d.evidence)||d.evidence.length>3)throw Error('发票记录状态未能核对，请刷新。');
 const seen=new Set(),evidence=d.evidence.map(e=>{if(!e||!Object.hasOwn(EVIDENCE_LABELS,e.kind)||seen.has(e.kind)||typeof e.sha256!=='string'||!/^[a-f0-9]{64}$/.test(e.sha256)||!pos(e.size_bytes)||e.size_bytes>MAX_PDF_BYTES||!validDate(e.created_at))throw Error('已登记凭证信息未能核对。');seen.add(e.kind);return {kind:e.kind,sha256:e.sha256,size_bytes:e.size_bytes,created_at:e.created_at};});
 if(detail&&!taxId(d.taxpayer_id))throw Error('单位发票税号格式未能核对。');
 const result={id:d.id,order_id:d.order_id,org_id:d.org_id,out_trade_no:single(d.out_trade_no,160),amount_fen:d.amount_fen,buyer_title:single(d.buyer_title,120,2),invoice_kind:'ordinary',remark:opt(d.remark,500),status:d.status,revision:d.revision,requested_at:d.requested_at,reviewed_at:dateOrNull(d.reviewed_at),issued_at:dateOrNull(d.issued_at),corrected_at:dateOrNull(d.corrected_at),review_reason:opt(d.review_reason,500),withdraw_reason:opt(d.withdraw_reason,500),cancel_reason:opt(d.cancel_reason,500),actual_invoice_no:opt(d.actual_invoice_no,128),invoice_code:opt(d.invoice_code,128),medium:enumOrNull(d.medium,['digital','paper']),issuer_title:opt(d.issuer_title,120),correction_method:enumOrNull(d.correction_method,['red','void']),actual_reference:opt(d.actual_reference,128),correction_reason:opt(d.correction_reason,500),evidence,tax_followup_required:d.tax_followup_required,...Object.fromEntries(FLAGS.map(k=>[k,d[k]===true]))};
 if(detail)result.taxpayer_id=d.taxpayer_id;
 return result;
}
export function validateInvoiceForOrder(raw,order,expected){const r=parseInvoice(raw,{detail:Boolean(expected)});if(r.order_id!==order.id||r.org_id!==order.org_id||r.amount_fen!==order.amount_fen||r.out_trade_no!==order.out_trade_no||expected&&(r.buyer_title!==expected.buyer_title||r.taxpayer_id!==expected.taxpayer_id||r.remark!==(expected.remark||'')))throw Error('申请与原充值订单或提交资料不一致。');delete r.taxpayer_id;return r;}
export function validateInvoiceUpdate(raw,before){const r=parseInvoice(raw,{detail:true});if(r.taxpayer_id!==before.taxpayer_id||r.id!==before.id||r.order_id!==before.order_id||r.org_id!==before.org_id||r.amount_fen!==before.amount_fen||r.out_trade_no!==before.out_trade_no||r.buyer_title!==before.buyer_title||r.invoice_kind!==before.invoice_kind||r.revision<before.revision)throw Error('发票记录与原申请不一致。');delete r.taxpayer_id;return r;}
export function invoiceActions(row,user,scope){
 const org=scope==='org'&&invoiceAccess(user,'org','request')&&row?.org_id===user.org_id,admin=scope==='admin'&&invoiceAccess(user,'admin','manage');
 return {withdraw:Boolean(org&&row.status==='pending'&&row.can_withdraw),review:Boolean(admin&&row?.status==='pending'&&row.can_review),cancel:Boolean(admin&&row?.status==='approved'&&row.can_cancel),issue:Boolean(admin&&row?.status==='approved'&&row.can_issue),correct:Boolean(admin&&row?.status==='issued'&&row.can_correct)};
}
const actualDate=v=>{const chinaToday=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!validDate(v)||new Date(v).toISOString().slice(0,10)!==v||v>chinaToday)throw Error('请填写真实、合法且不晚于今日的外部办理日期。');return v;};
const numberField=(v,min,max)=>{const s=single(v,max,min);if(!/^\d+$/.test(s))throw Error('请填写真实发票号码或代码（数字）。');return s;};
const referenceField=(v,row,method)=>{const s=single(v,64,4);if(!/^[A-Za-z0-9._-]+$/.test(s)||method==='red'&&s===row.actual_invoice_no)throw Error('请填写真实外部更正凭证引用；红字引用不得与原票号相同。');return s;};
const evidenceField=v=>{if(typeof v!=='string'||!v.length||v.length>4*Math.ceil(MAX_PDF_BYTES/3)||v.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(v))throw Error('请选择实际外部 PDF 凭证。');return v;};
export function invoiceMutation(row,action,form){
 if(!pos(row?.revision)||form.confirmed!==true)throw Error('请明确确认本次操作。');
 const base={revision:row.revision};const optionalReason=()=>opt(form.reason,500);
 if(action==='withdraw')return {...base,...(optionalReason()?{reason:optionalReason()}:{})};
 if(action==='review'){
  if(!['approved','rejected'].includes(form.decision))throw Error('请选择审核结果。');const reason=form.decision==='rejected'?text(form.reason,500,1):optionalReason();
  return {...base,decision:form.decision,...(reason?{reason}:{})};
 }
 if(action==='cancel')return {...base,reason:text(form.reason,500,1),confirm_not_issued:true};
 if(action==='issue'){
  if(!['digital','paper'].includes(form.medium))throw Error('请选择实际发票形式。');
  return {...base,actual_invoice_no:numberField(form.actual_invoice_no,8,32),...(opt(form.invoice_code,20)?{invoice_code:numberField(form.invoice_code,8,20)}:{}),medium:form.medium,issued_at:actualDate(form.issued_at),issuer_title:single(form.issuer_title,120,2),amount_fen:row.amount_fen,evidence_base64:evidenceField(form.evidence_base64),confirmed_external_issued:true};
 }
 if(action==='correct'){
  if(!['red','void'].includes(form.method)||form.method==='void'&&row.medium!=='paper')throw Error('电子票只能登记红字更正。');
  return {...base,method:form.method,actual_reference:referenceField(form.actual_reference,row,form.method),corrected_at:actualDate(form.corrected_at),amount_fen:row.amount_fen,reason:text(form.reason,500,1),evidence_base64:evidenceField(form.evidence_base64),confirmed_external_correction:true};
 }
 throw Error('未知操作。');
}
function pdfContainer(bytes){const decode=v=>new TextDecoder('latin1').decode(v);
 return bytes?.byteLength>=15&&bytes.byteLength<=MAX_PDF_BYTES&&/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\r|\n)/.test(decode(bytes.slice(0,16)))&&/(?:\r\n|\r|\n)%%EOF[ \t\r\n\f]{0,1024}$/.test(decode(bytes.slice(-2048)));
}
export async function readInvoiceEvidence(file){
 if(!file||!pos(file.size)||file.size>MAX_PDF_BYTES)throw Error('请选择不超过 5 MiB 的实际 PDF 凭证。');
 if(typeof file.name!=='string'||!(/\.pdf$/i.test(file.name))||file.type&&file.type!=='application/pdf')throw Error('仅接受 PDF 文件。');
 const bytes=new Uint8Array(await file.arrayBuffer());if(bytes.byteLength!==file.size||!pdfContainer(bytes))throw Error('不是受支持的 PDF 容器。');
 let content='';for(let i=0;i<bytes.length;i+=32768)content+=String.fromCharCode(...bytes.subarray(i,i+32768));
 return {evidence_base64:btoa(content),size_bytes:bytes.length};
}
export async function verifiedEvidenceBytes(response,evidence){
 if(!response||typeof response.arrayBuffer!=='function'||!/^application\/(?:octet-stream|pdf)(?:;|$)/i.test(response.headers.get('content-type')||'')||!/^attachment(?:;|$)/i.test(response.headers.get('content-disposition')||''))throw Error('服务端未返回鉴权附件。');
 if(Number(response.headers.get('content-length'))!==evidence.size_bytes)throw Error('凭证长度未能核对。');
 const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.byteLength!==evidence.size_bytes||!pdfContainer(bytes)||!globalThis.crypto?.subtle)throw Error('凭证内容未能核对。');
 const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
 if(sha!==evidence.sha256)throw Error('凭证完整性未能核对。');return bytes;
}
export function invoiceFailure(e){if(e?.status===403)return '当前账号无权执行发票操作。';if(e?.status===409)return '发票或退款状态已变化，或该订单存在其他有效申请。请刷新并重新确认。';if(e?.status===413)return 'PDF 凭证超过 5 MiB。';if(e?.status===400)return '申请资料或实际办理记录未通过核对，请检查内容。';return '尚未确认服务端操作结果，请刷新原记录，不要重复登记。';}
