// Durable retries scoped to institution, operator and exact operation.
import crypto from 'node:crypto';
import {row,rows,insertRow,now} from './db.js';
import {HttpError} from './crud.js';
import {normalizeAmount,normalizeMonths,presentPackage} from './package-rules.js';
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const ID=/^[A-Za-z0-9_-]{16,128}$/;
const validId=v=>Number.isSafeInteger(v)&&v>0;
const invalid=()=>new HttpError(400,'开通订单参数无效','invalid_order_request');
const conflict=()=>new HttpError(409,'该请求标识已用于不同开通订单，请核对历史后另建','student_order_request_conflict');
const unavailable=()=>new HttpError(409,'该请求已执行且历史订单不再完整，请核对原订单，不会重复创建','student_order_receipt_unavailable');
function sortedIds(values){if(!Array.isArray(values)||values.length<1||values.length>500||values.some(x=>!validId(x)))throw invalid();return [...new Set(values)].sort((a,b)=>a-b);}
function scopeFor(value){
 if(value===undefined)return {};
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['class_id','class_ids'].includes(k)))throw new HttpError(400,'订单范围不合法','invalid_scope');
 const out={};if(value.class_id!=null){if(!validId(value.class_id))throw invalid();out.class_id=value.class_id;}
 if(value.class_ids!==undefined){if(!Array.isArray(value.class_ids)||value.class_ids.length>500||value.class_ids.some(v=>!validId(v)))throw invalid();out.class_ids=[...new Set([...(out.class_id?[out.class_id]:[]),...value.class_ids])].sort((a,b)=>a-b);}
 return out;
}
export function normalizeOrderIntent(body,{operation,directId}={}){
 const b=body??{};if(!b||typeof b!=='object'||Array.isArray(b))throw invalid();
 const allowed=new Set(['package_id','kind','months','amount','note','scope','request_id',...(operation==='batch'?['student_id','student_ids']:[])]);
 if(Object.keys(b).some(k=>!allowed.has(k)))throw invalid();
 const key=b.request_id;if(key!==undefined&&(typeof key!=='string'||!ID.test(key)||/[^A-Za-z0-9_-]/.test(key)))throw new HttpError(400,'请求标识必须为16–128位ASCII字母、数字、下划线或短横线','invalid_request_id');
 let targets;
 if(operation==='direct'){if(!validId(directId))throw invalid();targets=[directId];}
 else{
  if(Object.hasOwn(b,'student_ids')&&(!Array.isArray(b.student_ids)||!b.student_ids.length))throw invalid();
  targets=Object.hasOwn(b,'student_ids')?sortedIds(b.student_ids):sortedIds([b.student_id]);
  if(b.student_id!==undefined&&(!validId(b.student_id)||!targets.includes(b.student_id)))throw invalid();
 }
 const package_id=b.package_id??null;
 if((package_id!==null&&!validId(package_id))||(operation==='batch'&&package_id===null))throw new HttpError(400,'请选择本机构的积分套餐','invalid_package');
 const kind=b.kind===undefined?'package':b.kind;if(!['package','booster','combo'].includes(kind))throw new HttpError(400,'订单类型不合法','invalid_order_kind');
 const months=normalizeMonths(b.months),amount=b.amount===undefined?null:normalizeAmount(b.amount);
 const note=b.note===undefined?'':b.note;if(typeof note!=='string'||note.length>1000)throw invalid();
 const scope=scopeFor(b.scope),value={targets,package_id,kind,months,amount,note,scope};
 return {...value,digest:key===undefined?null:sha('student-order-v1\0'+key),intent_hash:sha(JSON.stringify(value))};
}
export function loadOrderRequest(db,orgId,actorId,operation,intent){
 if(!intent.digest)return null;
 const found=row(db,'SELECT * FROM student_order_requests WHERE org_id=? AND actor_id=? AND operation=? AND request_digest=?',[orgId,actorId,operation,intent.digest]);
 if(!found)return null;if(found.intent_hash!==intent.intent_hash)throw conflict();
 let ids;try{ids=JSON.parse(found.order_ids_json);}catch{throw unavailable();}
 if(!Array.isArray(ids)||ids.length!==intent.targets.length||ids.some(x=>!validId(x))||new Set(ids).size!==ids.length)throw unavailable();
 const orders=ids.map(id=>row(db,'SELECT * FROM student_orders WHERE id=? AND org_id=?',[id,orgId]));
 if(orders.some(o=>!o)||orders.some((o,i)=>o.student_id!==intent.targets[i]))throw unavailable();
 return {orders,unified_activation:found.unified_activation===1};
}
export function saveOrderRequest(db,orgId,actorId,operation,intent,orderIds,unified){
 if(!intent.digest)return;
 insertRow(db,'student_order_requests',{org_id:orgId,actor_id:actorId,operation,request_digest:intent.digest,intent_hash:intent.intent_hash,order_ids_json:JSON.stringify(orderIds),unified_activation:unified?1:0,created_at:now()});
}
export function loadSalePackage(db,orgId,pkgId){
 if(pkgId===null)return null;
 const pkg=row(db,'SELECT * FROM billing_packages WHERE id=? AND org_id=?',[pkgId,orgId]);
 if(!pkg)throw new HttpError(400,'积分套餐不存在或不属于本机构','invalid_package');
 if(pkg.active!==1)throw new HttpError(409,'该套餐已停售，不能新开通或续期','package_unavailable');
 if(!presentPackage(db,pkg).allowed_models_valid)throw new HttpError(409,'套餐模型名单异常，请先校正','package_models_invalid');
 if(!Number.isSafeInteger(pkg.monthly_points)||pkg.monthly_points<0)throw new HttpError(409,'套餐积分配置无效，请先校正','invalid_points');
 normalizeAmount(pkg.monthly_price,'invalid_price',409);return pkg;
}
export function orderAmount(pkg,intent){
 if(intent.amount!==null)return intent.amount;
 const fen=Math.round((pkg?.monthly_price??0)*100)*intent.months;
 if(!Number.isSafeInteger(fen)||fen<0)throw new HttpError(409,'订单金额超出范围','invalid_amount');return fen/100;
}
export function decorateStudentOrders(db,orgId,ids){
 if(!ids.length)return [];
 const result=rows(db,`SELECT o.*,u.name AS student_name,p.name AS package_name FROM student_orders o
 LEFT JOIN users u ON u.id=o.student_id AND u.org_id=o.org_id
 LEFT JOIN billing_packages p ON p.id=o.package_id AND p.org_id=o.org_id
 WHERE o.org_id=? AND o.id IN (${ids.map(()=>'?').join(',')})`,[orgId,...ids]);
 const map=new Map(result.map(o=>[o.id,o]));
 return ids.map(id=>{const v=map.get(id);if(!v)throw unavailable();return v;});
}
