import {can} from '../permissions.js';
import {MAX_PDF_BYTES} from './invoice-policy.js';

export const CONTRACT_LABELS=Object.freeze({draft:'内部草稿 · 未共享',awaiting_org_review:'待机构内容核对',review_confirmed:'机构已确认内容 · 非签署',changes_requested:'机构提出修改',offline_recorded:'已登记线下签署凭证',archived:'已归档 · 保留历史',shared_history:'历史已共享版本 · 只读'});
const FLAGS=['can_create_version','can_share','can_review','can_record_offline','can_archive','can_download'];
const pos=v=>Number.isSafeInteger(v)&&v>0;
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const dateTime=v=>typeof v==='string'&&v.length<=40&&Number.isFinite(Date.parse(v));
const optionalTime=v=>v==null?null:dateTime(v)?v:(()=>{throw Error('合同记录时间未能核对。');})();
const maybeId=v=>v==null?null:pos(v)?v:(()=>{throw Error('合同版本编号未能核对。');})();
const invalidText=/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u;
const text=(v,min,max,single=false)=>{if(typeof v!=='string'||v.trim().length>max||v.trim().length<min||!v.isWellFormed()||invalidText.test(v)||single&&/[\t\n\u2028\u2029]/u.test(v))throw Error('合同字段格式或长度不符合要求。');return v.trim();};
const termsText=v=>{if(typeof v!=='string')throw Error('请输入合同条款。');const s=v.replace(/\r\n/g,'\n');if(!s.isWellFormed()||invalidText.test(s)||!s.trim()||s.length>20000||new TextEncoder().encode(s).length>64*1024)throw Error('条款为空、超过限额或含不受支持字符。');return s;};
const reasonText=(v,required=false)=>{const s=typeof v==='string'?v.replace(/\r\n/g,'\n').trim():(v==null?'':null);if(s==null||s.length>500||required&&!s||/[\p{Cf}\p{Cs}]/u.test(s)||/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(s))throw Error('合同核对理由格式不符合要求。');return s;};
const actualNo=v=>{const s=text(v,4,100,true);if(!/^[\p{L}\p{N}][\p{L}\p{N} ._()（）/\-〔〕【】]{3,99}$/u.test(s))throw Error('实际线下合同编号格式不符合要求。');return s;};
const optional=(v,max)=>v==null?'':text(v,0,max);
const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||v<'0001-01-01'||!dateTime(v)||new Date(v).toISOString().slice(0,10)!==v)throw Error('请填写合法日期。');return v;};
const maxAmount=1000000000000;
function amountValue(v){if(v==null)return null;if(!Number.isSafeInteger(v)||v<0||v>maxAmount)throw Error('合同金额超出范围。');return v;}
export const contractMoney=fen=>fen==null?'未约定金额':'¥'+(fen/100).toFixed(2);
export function contractAmountFen(amount){
 if(amount===null||amount===undefined||String(amount).trim()==='')return null;
 const value=String(amount).trim();if(!/^\d+(?:\.\d{1,2})?$/.test(value)||value.length>18)throw Error('合同金额仅支持非负人民币金额，最多两位小数。');
 const [whole,frac='']=value.split('.');return amountValue(Number(whole)*100+Number(frac.padEnd(2,'0')));
}
export function contractAccess(user,scope,action='read'){
 const role=scope==='org'&&user?.role==='org_admin'&&pos(user.org_id)||scope==='admin'&&user?.role==='platform_admin'&&user.org_id==null;
 return Boolean(role&&pos(user?.id)&&can(user,'contract.read')&&(action==='read'||scope==='org'&&action==='review'&&can(user,'contract.review')||scope==='admin'&&action==='manage'&&can(user,'contract.manage')));
}
export function contractVersionFields(form){
 const start=date(form.start_date),end=date(form.end_date);if(end<start)throw Error('服务起止日期顺序不正确。');
 return {title:text(form.title,1,120,true),party_a:text(form.party_a,1,160,true),party_b:text(form.party_b,1,160,true),start_date:start,end_date:end,amount_fen:contractAmountFen(form.amount),terms:termsText(form.terms)};
}
export function contractForm(v){return {title:v?.title||'',party_a:v?.party_a||'',party_b:v?.party_b||'',start_date:v?.start_date||'',end_date:v?.end_date||'',amount:v?.amount_fen==null?'':(v.amount_fen/100).toFixed(2),terms:v?.terms||''};}
export function parseContractVersion(v,{withTerms=true}={}){
 if(!v||![v.id,v.number,v.org_id].every(pos)||(v.version_id!==undefined&&v.version_id!==v.id)||!hash(v.content_hash)||!dateTime(v.created_at))throw Error('合同版本元数据未能核对。');
 const start=date(v.start_date),end=date(v.end_date);if(end<start)throw Error('合同版本日期未能核对。');
 const out={id:v.id,version_id:v.id,number:v.number,org_id:v.org_id,title:text(v.title,1,120,true),party_a:text(v.party_a,1,160,true),party_b:text(v.party_b,1,160,true),start_date:start,end_date:end,amount_fen:amountValue(v.amount_fen),content_hash:v.content_hash,created_at:v.created_at,shared_at:optionalTime(v.shared_at)};
 if(withTerms){out.terms=termsText(v.terms);if(out.terms!==v.terms)throw Error('合同条款非精确规范文本。');}
 for(const k of ['title','party_a','party_b'])if(out[k]!==v[k])throw Error('合同版本内容未能核对。');
 return out;
}
function parseOffline(o){if(o==null)return null;if(!o||!pos(o.version_id)||!hash(o.content_hash)||!hash(o.sha256)||!pos(o.size_bytes)||o.size_bytes>MAX_PDF_BYTES||!dateTime(o.recorded_at))throw Error('线下签署凭证记录未能核对。');return {version_id:o.version_id,content_hash:o.content_hash,actual_contract_no:actualNo(o.actual_contract_no),signed_at:date(o.signed_at),recorded_at:o.recorded_at,sha256:o.sha256,size_bytes:o.size_bytes};}
export function parseContract(d,{detail=false,scope='admin'}={}){
 if(!d||![d.id,d.org_id,d.revision,d.current_version_id].every(pos)||!Object.hasOwn(CONTRACT_LABELS,d.status)||!dateTime(d.created_at)||!dateTime(d.updated_at)||!FLAGS.every(k=>typeof d[k]==='boolean')||scope==='org'&&d.status==='draft'||scope==='admin'&&d.status==='shared_history')throw Error('合同状态未能核对。');
 const current=parseContractVersion(d.current_version,{withTerms:detail});if(current.id!==d.current_version_id||current.org_id!==d.org_id||current.title!==d.title||scope==='org'&&!current.shared_at)throw Error('合同当前版本未能核对。');
 const shared=maybeId(d.shared_version_id),confirmed=maybeId(d.confirmed_version_id),offline=parseOffline(d.offline_record);
 const out={id:d.id,org_id:d.org_id,org_name:typeof d.org_name==='string'?d.org_name.slice(0,120):'',title:current.title,status:d.status,revision:d.revision,current_version_id:current.id,shared_version_id:shared,confirmed_version_id:confirmed,current_version:current,created_at:d.created_at,updated_at:d.updated_at,offline_record:offline,...Object.fromEntries(FLAGS.map(k=>[k,d[k]===true]))};
 if(scope==='org'&&shared!==current.id)throw Error('机构只能读取已共享版本。');
 if(['review_confirmed','offline_recorded'].includes(d.status)&&confirmed!==current.id||d.status==='offline_recorded'&&!offline||offline&&(!['offline_recorded','archived'].includes(d.status)||offline.version_id!==current.id||offline.content_hash!==current.content_hash||confirmed!==current.id))throw Error('内容核对状态或线下凭证版本未能核对。');
 if(detail){
  if(!Array.isArray(d.versions)||!Array.isArray(d.reviews))throw Error('合同版本历史未能核对。');const seen=new Set();
  out.versions=d.versions.map(v=>{const item=parseContractVersion(v,{withTerms:false});if(item.org_id!==d.org_id||seen.has(item.id)||scope==='org'&&!item.shared_at)throw Error('合同版本归属未能核对。');seen.add(item.id);return item;});
  if(!out.versions.some(v=>v.id===current.id&&v.content_hash===current.content_hash))throw Error('当前合同版本未在历史中。');
  out.reviews=d.reviews.map(r=>{if(!r||!pos(r.id)||!pos(r.version_id)||!hash(r.content_hash)||!['confirm_for_offline_review','request_changes'].includes(r.decision)||!dateTime(r.reviewed_at)||!out.versions.some(v=>v.id===r.version_id&&v.content_hash===r.content_hash))throw Error('内容核对记录未能核对。');return {id:r.id,version_id:r.version_id,content_hash:r.content_hash,decision:r.decision,reason:optional(r.reason,500),reviewed_at:r.reviewed_at};});
  out.archive_reason=optional(d.archive_reason,500);out.archived_at=optionalTime(d.archived_at);
 }
 return out;
}
export async function verifyContractVersion(raw,row,meta,scope){const v=parseContractVersion(raw);if(v.org_id!==row.org_id||v.id!==meta.id||v.number!==meta.number||v.content_hash!==meta.content_hash||['title','party_a','party_b','start_date','end_date','amount_fen','created_at','shared_at'].some(k=>v[k]!==meta[k])||scope==='org'&&!v.shared_at||!globalThis.crypto?.subtle)throw Error('读取版本与所选合同快照不一致。');
 const canonical={org_id:v.org_id,title:v.title,party_a:v.party_a,party_b:v.party_b,start_date:v.start_date,end_date:v.end_date,amount_fen:v.amount_fen,terms:v.terms};
 const calculated=[...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical))))].map(n=>n.toString(16).padStart(2,'0')).join('');
 if(calculated!==v.content_hash)throw Error('合同正文与内容哈希不一致。');return v;
}
export function verifyContractUpdate(raw,before,scope){const r=parseContract(raw,{detail:true,scope});if(r.id!==before.id||r.org_id!==before.org_id||r.revision<before.revision)throw Error('服务端返回的不是原合同记录。');return r;}
export function contractActions(row,user,scope){
 const org=scope==='org'&&contractAccess(user,scope,'review')&&row?.org_id===user.org_id,admin=scope==='admin'&&contractAccess(user,scope,'manage'),status=row?.status;
 return {version:Boolean(admin&&row.can_create_version&&['draft','awaiting_org_review','review_confirmed','changes_requested'].includes(status)),share:Boolean(admin&&row.can_share&&status==='draft'),review:Boolean(org&&row.can_review&&status==='awaiting_org_review'),offline:Boolean(admin&&row.can_record_offline&&status==='review_confirmed'),archive:Boolean(admin&&row.can_archive&&status!=='archived')};
}
export function newContractRequestId(){if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();if(!globalThis.crypto?.getRandomValues)throw Error('当前环境不能生成安全合同记录编号。');return [...globalThis.crypto.getRandomValues(new Uint8Array(24))].map(x=>x.toString(16).padStart(2,'0')).join('');}
export function contractCreatePayload(form,id){const orgId=Number(form.org_id);if(!pos(orgId)||typeof id!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(id))throw Error('请选择有效机构。');return {org_id:orgId,...contractVersionFields(form),request_id:id};}
const actualDate=v=>{const value=date(v),chinaToday=new Date(Date.now()+8*3600000).toISOString().slice(0,10);if(value>chinaToday)throw Error('实际线下签署日期不得晚于今日。');return value;};
export function contractMutation(row,v,action,form){
 if(!row||!pos(row.revision)||form.confirmed!==true)throw Error('请明确确认本次操作。');const rev={revision:row.revision};
 if(action==='archive')return {...rev,reason:reasonText(form.reason,true),confirm:true};
 if(!v||v.id!==row.current_version_id||v.org_id!==row.org_id||!hash(v.content_hash)||row.current_version&&v.content_hash!==row.current_version.content_hash)throw Error('必须核对当前精确版本，历史版本不可提交。');
 if(action==='version')return {...rev,...contractVersionFields(form)};
 const exact={...rev,version_id:v.id,content_hash:v.content_hash};
 if(action==='share')return {...exact,confirm:true};
 if(action==='review'){if(!['confirm_for_offline_review','request_changes'].includes(form.decision))throw Error('请选择内容核对结果。');const reason=reasonText(form.reason,form.decision==='request_changes');return {...exact,decision:form.decision,confirmed_read:true,...(reason?{reason}:{})};}
 if(action==='offline'){const evidence=form.evidence_base64;if(typeof evidence!=='string'||!evidence.length||evidence.length>4*Math.ceil(MAX_PDF_BYTES/3)||evidence.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(evidence))throw Error('请选择实际双方签署的原始 PDF 凭证。');return {...exact,actual_contract_no:actualNo(form.actual_contract_no),signed_at:actualDate(form.signed_at),evidence_base64:evidence,confirmed_already_signed_offline:true};}
 throw Error('未知合同操作。');
}
export function contractFailure(e){if(e?.status===403)return '当前账号无权进行此合同操作。';if(e?.status===409)return '合同记录、版本或核对状态已变化；请重新读取精确版本再确认。';if(e?.status===413)return '原始 PDF 凭证不能超过 5 MiB。';if(e?.status===400)return '合同字段、日期或凭证格式未通过服务端核对。';return '操作结果尚未确认，请刷新服务端合同记录，不要重复登记。';}
