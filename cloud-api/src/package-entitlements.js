// Purchased model rights are a separate, current DB authorization from account
// identity, classroom membership, provider readiness and the organization ledger.
import {row} from './db.js';
import {HttpError} from './crud.js';
import {normalizePackageDate,packageDateToday,parseStoredAllowedModels,packageModelOptions} from './package-rules.js';

const LOCAL='kaka-local';
const INVALID=Object.freeze({code:'package_invalid',message:'当前积分套餐权益配置无效或尚未开通，请联系机构管理员'});
const EXPIRED=Object.freeze({code:'package_expired',message:'当前积分套餐已到期，请联系机构管理员续期'});
const DENIED=Object.freeze({code:'package_model_not_allowed',message:'当前积分套餐不包含所选模型，请联系机构管理员'});
function problem(entitlement,modelId){
 if(entitlement.code)return entitlement.code===EXPIRED.code?EXPIRED:INVALID;
 if(entitlement.allowed_models!==null&&!entitlement.allowed_models.includes(modelId))return DENIED;
 return null;
}
export function getPackageEntitlement(db,userId,at=Date.now()){
 const modelIds=[...new Set(packageModelOptions(db).map(x=>x.id))];
 const user=row(db,'SELECT id,role,org_id,package_id,package_expire_at FROM users WHERE id=?',[userId]);
 const state=(status,package_id=null,package_expires_at=null,allowed_models=null,error=null)=>{
  const x={status,package_id,package_expires_at,allowed_models,code:error?.code??null,message:error?.message??null,
   local_demo_allowed:true,server_demo_allowed:!error&&allowed_models===null};
  return {...x,blocked_models:modelIds.flatMap(id=>{
   const d=problem(x,id);return d?[{id,code:d.code,message:d.message}]:[];
  })};
 };
 if(!user||!['org_admin','teacher','student'].includes(user.role))return state('invalid',null,null,null,INVALID);
 if(user.role==='org_admin'||user.package_id===null)return state('shared');
 const id=user.package_id;
 if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(user.org_id)||user.org_id<1)return state('invalid',null,null,null,INVALID);
 const pkg=row(db,'SELECT id,org_id,allowed_models FROM billing_packages WHERE id=? AND org_id=?',[id,user.org_id]);
 if(!pkg)return state('invalid',id,null,null,INVALID);
 let date,ids,today;
 try{
  date=normalizePackageDate(user.package_expire_at);
  ids=parseStoredAllowedModels(pkg.allowed_models);
  if(ids!==null&&ids.some(x=>!modelIds.includes(x)))return state('invalid',id,date,null,INVALID);
  today=packageDateToday(at);
 }catch{return state('invalid',id,null,null,INVALID);}
 // Null old list + no date means the explicitly preserved historical
 // organization-sharing arrangement. An explicit list requires a valid date.
 if(date===null)return ids===null?state('shared',id,null,null):state('invalid',id,null,ids,INVALID);
 if(today>date)return state('expired',id,date,ids,EXPIRED);
 // A package's selling/active flag does not terminate previously assigned rights.
 return state('active',id,date,ids);
}
export function packageModelError(entitlement,logicalId){
 if(typeof logicalId!=='string'||!logicalId)return INVALID;
 return problem(entitlement,logicalId);
}
export function assertPackageModel(db,userId,logicalId){
 const entitlement=getPackageEntitlement(db,userId),error=packageModelError(entitlement,logicalId);
 if(error)throw new HttpError(403,error.message,error.code);
 return entitlement;
}
export function assertPackageState(db,userId){
 const entitlement=getPackageEntitlement(db,userId);
 if(entitlement.code){const error=problem(entitlement,LOCAL);throw new HttpError(403,error.message,error.code);}
 return entitlement;
}
// The global provider configuration is deliberately not modified or used to
// pick a different default. Entitlements only remove unavailable paid slots;
// the explicit, non-billed desktop local rule model is independently allowed.
export function entitledCatalog(global,entitlement,asrModel){
 const allowed=id=>!packageModelError(entitlement,id);
 const originalDefault=global.default_model;
 const defaultAllowed=originalDefault===LOCAL||allowed(originalDefault);
 return {...global,configured_default_model:originalDefault,default_model:defaultAllowed?originalDefault:null,
  upstream_model:defaultAllowed?(global.upstream_model??null):null,
  models:(global.models||[]).filter(x=>x.id===LOCAL&&x.demo===true||allowed(x.id)),
  named_models:(global.named_models||[]).filter(x=>allowed(x.id)),
  vision_model:global.vision_model&&allowed(global.vision_model.id)?global.vision_model:null,
  knowledge_models:(global.knowledge_models||[]).filter(x=>allowed(x.id)),
  asr_model:asrModel&&allowed(asrModel.id)?asrModel:null,
  package_entitlement:entitlement};
}
