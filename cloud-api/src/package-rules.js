import { row, rows } from './db.js';
import { HttpError } from './crud.js';
const DATE=/^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const MODEL=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const shanghai=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit'});
const days=(y,m)=>[31,(y%4===0&&(y%100!==0||y%400===0))?29:28,31,30,31,30,31,31,30,31,30,31][m-1];
const invalidDate=(status=400)=>new HttpError(status,'套餐有效期必须为真实的北京时间日期，请先明确校正异常日期','package_expiry_invalid');

export function normalizePackageDate(value) {
 if(value===null||value==='')return null;
 const m=typeof value==='string'&&value.length===10&&DATE.exec(value);
 if(!m)throw invalidDate();
 const y=Number(m[1]),month=Number(m[2]),d=Number(m[3]);
 if(y<1||month<1||month>12||d<1||d>days(y,month))throw invalidDate();
 return value;
}
export function packageDateToday(now=Date.now()){
 const parts=Object.fromEntries(shanghai.formatToParts(now).map(p=>[p.type,p.value]));
 return normalizePackageDate(parts.year.padStart(4,'0')+'-'+parts.month+'-'+parts.day);
}
export function normalizeMonths(value=1,status=400){
 if(!Number.isSafeInteger(value)||value<1||value>36)throw new HttpError(status,'套餐月数必须是1–36的整数','invalid_months');
 return value;
}
export function renewPackageDate(previous,months,at=Date.now()){
 let old;try{old=normalizePackageDate(previous);}catch{throw invalidDate(409);}
 const today=packageDateToday(at),base=old&&old>=today?old:today;
 normalizeMonths(months,409);
 const [y,m,d]=base.split('-').map(Number),total=y*12+m-1+months,year=Math.floor(total/12),month=total%12+1;
 if(year>9999)throw invalidDate(409);
 return [String(year).padStart(4,'0'),String(month).padStart(2,'0'),String(Math.min(d,days(year,month))).padStart(2,'0')].join('-');
}
const modelsError=(status=400)=>new HttpError(status,'套餐模型名单必须为有效且不重复的逻辑模型ID数组或null',status===400?'invalid_allowed_models':'package_models_invalid');
function validateModelList(value,status){
 if(value===null)return null;
 if(!Array.isArray(value)||value.length>100||new Set(value).size!==value.length||value.some(id=>typeof id!=='string'||!MODEL.test(id)||/[^A-Za-z0-9_.:-]/.test(id)||id==='kaka-local'))throw modelsError(status);
 return [...value];
}
export function parseStoredAllowedModels(value){
 if(value===null)return null;
 if(typeof value!=='string'||value.length>16384)throw modelsError(409);
 try{const p=JSON.parse(value);if(p===null)throw modelsError(409);return validateModelList(p,409);}catch{throw modelsError(409);}
}
export function packageModelOptions(db){
 const allowed=new Set(['chat','image','video','audio','code','vision','asr','realtime']);
 const list=rows(db,"SELECT name,modality,enabled FROM ai_models ORDER BY id").filter(r=>MODEL.test(r.name)&&r.name!=='kaka-local'&&r.name!=='kaka-asr'&&allowed.has(r.modality)).map(r=>({id:r.name,modality:r.modality,enabled:r.enabled===1}));
 // ASR has its own guarded binding, not a generic ai_models row. This option is
 // a known logical slot even before deployment has provisioned credentials.
 const asr=row(db,'SELECT enabled FROM asr_config WHERE id=1') || null;
 return [...list,{id:'kaka-asr',modality:'asr',enabled:asr?.enabled===1}];
}
export function validateAllowedModels(db,value){
 const ids=validateModelList(value,400);if(ids===null)return null;
 const known=new Set(packageModelOptions(db).map(m=>m.id));
 if(ids.some(id=>!known.has(id)))throw modelsError();
 return JSON.stringify(ids);
}
export function presentPackage(db,p){
 try{
  const ids=parseStoredAllowedModels(p.allowed_models);
  if(ids!==null){const known=new Set(packageModelOptions(db).map(m=>m.id));if(ids.some(id=>!known.has(id)))return {...p,allowed_models:[],allowed_models_valid:false};}
  return {...p,allowed_models:ids,allowed_models_valid:true};
 }catch{return {...p,allowed_models:[],allowed_models_valid:false};}
}
export function normalizeAmount(value,code='invalid_amount',status=400){
 if(typeof value!=='number'||!Number.isFinite(value)||value<0||!Number.isSafeInteger(Math.round(value*100))||Math.round(value*100)/100!==value)throw new HttpError(status,'金额必须为非负且最多两位小数的数字',code);
 return value;
}
export function validatePackageMetadata(db,raw,data,existing,orgId){
 const key='allowed_models';
 if(Object.hasOwn(raw,key))data[key]=validateAllowedModels(db,raw[key]);
 if(Object.hasOwn(raw,'monthly_points')){
  const n=raw.monthly_points;if(!Number.isSafeInteger(n)||n<0)throw new HttpError(400,'月积分必须为非负安全整数','invalid_points');data.monthly_points=n;
 }
 if(Object.hasOwn(raw,'monthly_price'))data.monthly_price=normalizeAmount(raw.monthly_price,'invalid_price');
 if(Object.hasOwn(raw,'active')&&![true,false,0,1].includes(raw.active))throw new HttpError(400,'套餐状态不合法','invalid_status');
 if(!String(data.name??existing?.name??'').trim())throw new HttpError(400,'请填写套餐名称','invalid_name');
 if(!Number.isSafeInteger(orgId)||orgId<=0||!row(db,'SELECT id FROM orgs WHERE id=?',[orgId]))throw new HttpError(400,'套餐必须归属有效机构','invalid_org');
 if(existing&&Number(existing.org_id)!==orgId)throw new HttpError(409,'套餐所属机构不可变更','package_org_immutable');
 data.org_id=orgId;
}
export function assertPackageNotReferenced(db,id){
 if(row(db,'SELECT id FROM users WHERE package_id=? LIMIT 1',[id])||row(db,'SELECT id FROM classes WHERE package_id=? LIMIT 1',[id])||row(db,'SELECT id FROM student_orders WHERE package_id=? LIMIT 1',[id]))throw new HttpError(409,'套餐已有账号、班级或订单关联，请停用而非删除','package_in_use');
}
export function validatePackageAccountFields(db,raw,data,existing,orgId){
 if(Object.hasOwn(raw,'package_expire_at'))data.package_expire_at=normalizePackageDate(raw.package_expire_at);
 if(Object.hasOwn(raw,'package_id')){
  const id=raw.package_id;
  if(id!==null&&(!Number.isSafeInteger(id)||id<1||!row(db,'SELECT id FROM billing_packages WHERE id=? AND org_id=?',[id,orgId])))throw new HttpError(400,'积分套餐不存在或不属于本机构','invalid_package');
  data.package_id=id;
 }
}
