export const CONSENT_MESSAGE='此功能尚未获得有效机构使用授权。请联系本机构管理员核对使用许可；仍可使用本地演示和个人作品。';
export const SCOPE_LABELS={external_ai:'真实 AI',media_upload:'上传图像 / 语音',public_share:'匿名公开分享'};
const date=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export function studentProtectionView(value){
  const scopes={};
  for(const key of Object.keys(SCOPE_LABELS)){
    const s=value?.scopes?.[key];
    if(!s||typeof s.granted!=='boolean'||!['granted','not_granted','revoked','expired'].includes(s.status)||s.granted!==(s.status==='granted')||[s.verified_at,s.expires_at,s.revoked_at].some(v=>v!==null&&!date(v)))return null;
    if(s.status==='granted'&&(!s.verified_at||!s.expires_at||s.revoked_at!==null||Date.parse(s.expires_at)<=Date.parse(s.verified_at)))return null;
    scopes[key]={granted:s.granted,status:s.status,verified_at:s.verified_at,expires_at:s.expires_at,revoked_at:s.revoked_at};
  }
  return {scopes};
}
export function protectionScopeStatus(session,key,now=Date.now()){
  if(session?.user?.role!=='student')return 'granted';
  const s=studentProtectionView(session.studentProtection)?.scopes[key];
  if(!s)return 'unknown';
  if(s.status==='granted'){
    if(Date.parse(s.expires_at)<=now)return 'expired';
    if(Date.parse(s.verified_at)>now)return 'unknown';
  }
  return s.status;
}
export function protectionAccess(session,now=Date.now()){
  return Object.fromEntries(Object.keys(SCOPE_LABELS).map(key=>[key,protectionScopeStatus(session,key,now)==='granted']));
}
