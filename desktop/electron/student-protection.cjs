// Student-only, server-authoritative projection. No private identity evidence
// is accepted from the renderer or persisted with the account session.
const ROOT='/api/org/student-protection';
const STATUS_PATH=ROOT+'/me';
const SCOPES=Object.freeze(['external_ai','media_upload','public_share']);
const iso=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function normalizeStudentProtection(value){
  if(!value||typeof value!=='object'||!value.scopes||typeof value.scopes!=='object')return null;
  const scopes={};
  for(const key of SCOPES){
    const s=value.scopes[key];if(!s||typeof s!=='object'||typeof s.granted!=='boolean')return null;
    const {granted,status,verified_at,expires_at,revoked_at}=s;
    if(!['not_granted','granted','revoked','expired'].includes(status)||granted!==(status==='granted'))return null;
    if([verified_at,expires_at,revoked_at].some(v=>v!==null&&!iso(v)))return null;
    if(status==='not_granted'&&[verified_at,expires_at,revoked_at].some(v=>v!==null))return null;
    if((status==='granted'||status==='expired')&&(!verified_at||!expires_at||revoked_at!==null))return null;
    if(status==='revoked'&&(!revoked_at||Boolean(verified_at)!==Boolean(expires_at)))return null;
    if(verified_at&&expires_at&&Date.parse(expires_at)<=Date.parse(verified_at))return null;
    scopes[key]={granted,status,verified_at,expires_at,revoked_at};
  }
  return {scopes};
}
function studentScopeGranted(value,key,now=Date.now()){
  const s=value?.scopes?.[key];return SCOPES.includes(key)&&s?.granted===true&&s.status==='granted'&&iso(s.verified_at)&&iso(s.expires_at)&&s.revoked_at===null&&Date.parse(s.verified_at)<=now&&Date.parse(s.expires_at)>now;
}
const CONSENT_MESSAGE='此功能尚未获得有效机构使用授权。请联系本机构管理员核对使用许可；仍可使用本地演示和个人作品。';
function consentError(){return Object.assign(new Error(CONSENT_MESSAGE),{code:'student_consent_required',status:403});}
module.exports={ROOT,STATUS_PATH,SCOPES,normalizeStudentProtection,studentScopeGranted,CONSENT_MESSAGE,consentError};
