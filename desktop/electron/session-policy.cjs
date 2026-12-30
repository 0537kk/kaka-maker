
const ORG_ROLES=new Set(['org_admin','teacher','student']);
const IDENTITY_ERRORS=new Set(['session_revoked','token_expired','unauthorized','account_disabled','org_disabled','invalid_identity','no_org','org_service_not_started','org_service_expired','org_service_window_invalid','account_expired','account_expiry_invalid','mfa_required','password_change_required','credential_state_invalid','auth_https_required']);
function capabilitiesFromMe(me){
  const a=Array.isArray(me?.capabilities)?me.capabilities.filter(x=>typeof x==='string'&&!x.startsWith('guardian.')):null;
  const b=Array.isArray(me?.user?.capabilities)?me.user.capabilities.filter(x=>typeof x==='string'&&!x.startsWith('guardian.')):null;
  return [...new Set(a&&b?a.filter(x=>b.includes(x)):a||b||[])];
}
function identityValid(user,org){
  if(!user||user.status!=='active'||!Number.isSafeInteger(Number(user.id))||Number(user.id)<=0)return false;
  if(user.role==='platform_admin')return user.org_id==null&&org==null;
  return ORG_ROLES.has(user.role)&&org?.status==='active'&&Number(user.org_id)>0&&Number(org.id)===Number(user.org_id);
}
function desktopAllowed(user,org,cap){
  return identityValid(user,org)&&ORG_ROLES.has(user.role)&&Array.isArray(user.capabilities)&&(!cap||user.capabilities.includes(cap));
}
function sessionFailure(result,path=''){
  if(path==='/api/auth/login')return false;
  return result?.status===401||(result?.status===403&&(path==='/api/auth/me'||IDENTITY_ERRORS.has(result.error?.code)));
}
module.exports={capabilitiesFromMe,identityValid,desktopAllowed,sessionFailure};
