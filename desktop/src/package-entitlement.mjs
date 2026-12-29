// UI uses the verified, projected main-process state. It cannot authorize
// a request and does not simulate any server channel or paid model.
const MESSAGES={
 package_expired:'当前积分套餐已到期，请联系机构管理员续期。本机作品、历史及离线演示不受套餐限制。',
 package_invalid:'当前积分套餐权益配置异常，请联系机构管理员核对；本机离线演示仍可使用。',
 package_model_not_allowed:'当前积分套餐不包含所选付费模型，请联系管理员或明确选择可用模型。',
 package_entitlement_unverified:'尚未核对服务端套餐权限，请刷新或联系管理员升级服务端；本机离线演示仍可明确选择。',
};
export function packageErrorMessage(code){return Object.hasOwn(MESSAGES,code)?MESSAGES[code]:null;}
export function packageBlock(entitlement,id){
 if(id==='kaka-local')return null;
 if(!entitlement||!['shared','active','expired','invalid'].includes(entitlement.status))return packageErrorMessage('package_entitlement_unverified');
 if(entitlement.status==='expired')return packageErrorMessage('package_expired');
 if(entitlement.status==='invalid')return packageErrorMessage('package_invalid');
 if(entitlement.allowed_models===null)return null;
 if(!Array.isArray(entitlement.allowed_models))return packageErrorMessage('package_entitlement_unverified');
 return entitlement.allowed_models.includes(id)?null:packageErrorMessage('package_model_not_allowed');
}
export function packageNotice(entitlement){
 if(!entitlement||entitlement.status==='unknown')return packageErrorMessage('package_entitlement_unverified');
 if(entitlement.status==='expired')return packageErrorMessage('package_expired');
 if(entitlement.status==='invalid')return packageErrorMessage('package_invalid');
 if(entitlement.status==='active'&&typeof entitlement.package_expires_at==='string'){
   const policy=entitlement.allowed_models===null?'共享默认模型':Array.isArray(entitlement.allowed_models)?entitlement.allowed_models.length+' 个授权付费模型':'权限待核对';
   return '积分套餐到期日：'+entitlement.package_expires_at+'（北京时间，含当日）· '+policy+'。实际使用由服务端实时核验。';
 }
 return null;
}
