import {parseServiceDate} from './institution-entitlements.js';

// Package service dates use Beijing civil dates inclusive, independent of
// account_expires_at and the institution's operating period.
const days=(y,m)=>[31,y%4===0&&(y%100!==0||y%400===0)?29:28,31,30,31,30,31,31,30,31,30,31][m-1];
export const PACKAGE_DATE_HINT='北京时间（UTC+08:00），包含到期日当天；套餐过期只限制付费 AI，不影响正常登录、查看历史或本机离线演示。';
export const PACKAGE_GRANT_HINT='按月积分 × 月数一次性发入机构共享积分余额（增加余额），不拨入个人钱包；金额仅作订单记录。';
export const PACKAGE_RENEW_HINT='正常续期以当前北京时间日期和原未过期套餐到期日中较晚一天为起点，按整月顺延，目标月不足原日期时取月末。组合订单沿用一次积分发放，不额外重复。';
export const PACKAGE_BOOSTER_HINT='加油包只增加机构共享积分，不改变个人套餐关联、套餐到期日或账号状态，不能用作续期。';
export function beijingToday(now=new Date()) {const date=new Date(new Date(now).getTime()+8*3600000);return date.toISOString().slice(0,10);}
function strictDay(value){if(typeof value!=='string'||!value||parseServiceDate(value)!==value)throw Error('套餐到期日配置异常，请管理员核对 YYYY-MM-DD 北京日期。');return value;}
export function previewPackageRenewal(previous,months,today=beijingToday()){
 strictDay(today);
 if(!Number.isInteger(months)||months<1||months>36)throw Error('月数须为 1–36 的整数。');
 const start=previous===null||previous===''?today:[strictDay(previous),today].sort().at(-1);
 const [year,month,day]=start.split('-').map(Number),index=(year-1)*12+month-1+months,y=Math.floor(index/12)+1,m=index%12+1;
 if(y>9999)throw Error('套餐续期日期超出支持范围。');
 return [String(y).padStart(4,'0'),String(m).padStart(2,'0'),String(Math.min(day,days(y,m))).padStart(2,'0')].join('-');
}
export function packageDateState(value,today=beijingToday()){
 if(value===null||value==='')return {state:'not_set',label:'未设套餐到期日',tone:'gray',date:''};
 if(value===undefined)return {state:'unknown',label:'套餐期限未核对',tone:'gray',date:''};
 try{strictDay(value);strictDay(today);return {state:value<today?'expired':'active',label:value<today?'套餐已到期':'期限内',tone:value<today?'red':'green',date:value};}
 catch{return {state:'invalid',label:'套餐到期日配置异常',tone:'red',date:''};}
}
export function packageAccountState(account,pkg){
 const v=packageDateState(account?.package_expire_at);
 if(account?.package_id===null)return {...v,state:'shared',label:'机构共享默认',tone:'gray',date:''};
 if(account?.package_id===undefined)return {...v,state:'unknown',label:'套餐关联未核对',tone:'gray'};
 if(v.state==='expired')return v;
 if(!pkg)return {...v,state:'unknown',label:'套餐关联待核对',tone:'gray'};
 if(pkg?.allowed_models_valid===false)return {...v,state:'invalid',label:'套餐模型权限配置异常',tone:'red'};
 if(v.state==='not_set'){
  if(pkg?.allowed_models===null)return {...v,state:'shared',label:'共享默认（历史未设期限）',tone:'gray'};
  if(Array.isArray(pkg?.allowed_models))return {...v,state:'invalid',label:'套餐缺少有效期',tone:'red'};
 }
 return v;
}
const MODEL=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export function normalizePackageModelOptions(value){
 if(!Array.isArray(value))throw Error('模型选项尚未核对，请刷新。');
 const seen=new Set();
 return value.map(x=>{
  if(!x||typeof x.id!=='string'||!MODEL.test(x.id)||x.id==='kaka-local'||seen.has(x.id)||!['chat','code','vision','image','video','audio','asr','realtime'].includes(x.modality)||typeof x.enabled!=='boolean')throw Error('模型选项配置异常，请刷新。');
  seen.add(x.id);return {id:x.id,modality:x.modality,enabled:x.enabled};
 });
}
function allowedIds(catalog){return new Set((catalog||[]).map(x=>typeof x==='string'?x:x.id));}
export function allowedModelsValue(value,catalog){
 if(value===null)return null;
 if(!Array.isArray(value)||value.length>100)throw Error('请选择明确的允许模型列表，或共享默认。');
 const options=allowedIds(catalog),seen=new Set();
 for(const id of value){if(typeof id!=='string'||!MODEL.test(id)||id==='kaka-local'||!options.has(id)||seen.has(id))throw Error('套餐允许的模型必须来自平台模型选项且不能重复。');seen.add(id);}
 return [...value];
}
const samePolicy=(a,b)=>a===null&&b===null||Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&[...a].sort().every((x,i)=>x===[...b].sort()[i]);
export function allowedModelsPatch(value,existing,catalog){
 if(existing&&existing.allowed_models_valid!==false&&samePolicy(value,existing.allowed_models))return {};
 return {allowed_models:allowedModelsValue(value,catalog)};
}
export function initialModelPolicy(existing){
 return JSON.stringify(!existing?{mode:'shared',ids:[]}:existing.allowed_models_valid===false||existing.allowed_models===undefined?{mode:'preserve',ids:[]}:
  existing.allowed_models===null?{mode:'shared',ids:[]}:
  Array.isArray(existing.allowed_models)?{mode:'limited',ids:existing.allowed_models}:{mode:'preserve',ids:[]});
}
export function modelPolicyDraft(value){try{const x=JSON.parse(value);if(x&&['shared','limited','preserve'].includes(x.mode)&&Array.isArray(x.ids))return x;}catch{}return {mode:'preserve',ids:[]};}
export function modelPolicyPayload(raw,existing,catalog){
 const p=modelPolicyDraft(raw);
 if(p.mode==='preserve'){if(!existing)throw Error('请明确选择套餐模型权限。');return {};}
 return allowedModelsPatch(p.mode==='shared'?null:p.ids,existing,catalog);
}
function formPackageId(value){if(value===null||value==='')return null;const v=typeof value==='number'?value:typeof value==='string'&&/^[1-9]\d*$/.test(value)?Number(value):NaN;if(!Number.isSafeInteger(v)||v<=0)throw Error('请选择本机构真实套餐。');return v;}
export function packageAccountPatch(form,existing=null){
 const out={},id=form.package_id,expiry=form.package_expire_at;
 if(!existing||String(id??'')!==String(existing.package_id??''))out.package_id=formPackageId(id??'');
 if(!existing||String(expiry??'')!==String(existing.package_expire_at??''))out.package_expire_at=expiry===null||expiry===''||expiry===undefined?null:strictDay(expiry);
 return out;
}
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
export function orderRequestId(){const random=new Uint8Array(18);globalThis.crypto.getRandomValues(random);return Array.from(random,x=>x.toString(16).padStart(2,'0')).join('');}
export function stableOrderAttempt(previous,body,randomId=orderRequestId){
 const fingerprint=JSON.stringify(stable(body));if(previous?.fingerprint===fingerprint)return previous;
 const request_id=randomId();if(typeof request_id!=='string'||!/^[-_A-Za-z0-9]{16,128}$/.test(request_id))throw Error('无法生成安全订单请求标识，请重试。');
 return {fingerprint,request_id};
}
export function validateOrderForm(months,amount){
 const n=Number(months),a=Number(amount);
 if(!Number.isInteger(n)||n<1||n>36)throw Error('月数须为 1–36 的整数。');
 if(amount===''||!Number.isFinite(a)||a<0||!Number.isSafeInteger(Math.round(a*100))||Math.abs(a*100-Math.round(a*100))>1e-7)throw Error('订单金额须为非负、精确到分的人民币金额。');
 return {months:n,amount:a};
}
export const activePackage=p=>p?.active===1||p?.active===true;
export function orderReceipt(order){
 const points=Number.isSafeInteger(order?.granted_points)&&order.granted_points>=0?order.granted_points:null;
 const result=order?.kind==='booster'?'加油包（未改套餐/到期日）':order?.kind==='combo'?'套餐组合（一次发放）':'套餐开通 / 续期';
 return {points,result,before:packageDateState(order?.package_expire_before),after:packageDateState(order?.package_expire_after)};
}
