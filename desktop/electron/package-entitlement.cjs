// Projected, current server authorization; not a login credential. A missing
// or malformed contract (including older unupgraded servers) cannot authorize
// a paid request. Explicit local work remains offline.
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const ERRORS=Object.freeze({
 package_expired:'当前积分套餐已到期，请联系机构管理员续期；本机作品及历史仍可使用，也可以明确选择本地离线演示。',
 package_invalid:'当前积分套餐权益配置异常，请联系机构管理员核对；本机离线演示仍可使用。',
 package_model_not_allowed:'当前积分套餐不包含所选付费模型，请联系机构管理员或明确选择允许的模型；不自动切换。',
 package_entitlement_unverified:'尚未核对服务端套餐权限（服务端版本或连接可能需要更新）。不能发起真实计费请求，本机离线演示仍可明确选择。',
});
function problem(code){return {code,message:ERRORS[code]};}
function unknown(){return {status:'unknown',package_id:null,package_expires_at:null,allowed_models:[],code:'package_entitlement_unverified',message:ERRORS.package_entitlement_unverified,blocked_models:[],local_demo_allowed:true,server_demo_allowed:false};}
function date(value){
 if(value===null)return true;
 if(typeof value!=='string'||value.length!==10||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value.startsWith('0000-'))return false;
 const n=Date.parse(value+'T00:00:00.000Z');return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===value;
}
function normalizePackageEntitlement(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||!['shared','active','expired','invalid'].includes(raw.status)||
   !(raw.package_id===null||Number.isSafeInteger(raw.package_id)&&raw.package_id>0)||!date(raw.package_expires_at)||raw.local_demo_allowed!==true||
   typeof raw.server_demo_allowed!=='boolean'||!(raw.allowed_models===null||Array.isArray(raw.allowed_models)&&raw.allowed_models.length<=100&&new Set(raw.allowed_models).size===raw.allowed_models.length&&raw.allowed_models.every(x=>typeof x==='string'&&ID.test(x)&&x!=='kaka-local'))||
   !Array.isArray(raw.blocked_models)||raw.blocked_models.length>1024)return unknown();
 const code=raw.status==='expired'?'package_expired':raw.status==='invalid'?'package_invalid':null;
 if(raw.code!==code||raw.server_demo_allowed!==(!code&&raw.allowed_models===null)||
    (raw.status==='shared'&&(raw.allowed_models!==null||raw.package_expires_at!==null))||
    (['active','expired'].includes(raw.status)&&(raw.package_id===null||raw.package_expires_at===null)))return unknown();
 const allowed=raw.allowed_models===null?null:[...raw.allowed_models],seen=new Set(),blocked=[];
 for(const m of raw.blocked_models){
   if(!m||typeof m.id!=='string'||!ID.test(m.id)||m.id==='kaka-local'||seen.has(m.id))return unknown();
   const expected=code||allowed!==null&&!allowed.includes(m.id)&&'package_model_not_allowed';
   if(!expected||m.code!==expected)return unknown();
   seen.add(m.id);blocked.push({id:m.id,...problem(expected)});
 }
 return {status:raw.status,package_id:raw.package_id,package_expires_at:raw.package_expires_at,allowed_models:allowed,code,message:code?ERRORS[code]:null,blocked_models:blocked,local_demo_allowed:true,server_demo_allowed:raw.server_demo_allowed};
}
function packageModelProblem(entitlement,modelId){
 if(!entitlement||entitlement.status==='unknown')return problem('package_entitlement_unverified');
 if(entitlement.code)return problem(entitlement.code);
 if(typeof modelId!=='string'||!ID.test(modelId)||modelId==='kaka-local')return problem('package_model_not_allowed');
 if(entitlement.allowed_models!==null&&!entitlement.allowed_models.includes(modelId))return problem('package_model_not_allowed');
 return null;
}
function assertPackagePaid(entitlement,modelId){
 const e=packageModelProblem(entitlement,modelId);
 if(e)throw Object.assign(new Error(e.message),{code:e.code,status:403});
}
module.exports={normalizePackageEntitlement,packageModelProblem,assertPackagePaid,PACKAGE_ERROR_MESSAGES:ERRORS};
