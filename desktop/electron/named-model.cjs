// Model identifiers are not filesystem paths. Namespaced API IDs are safe
// only as validated identifiers in JSON/YAML; never construct a path from them.
const CODE_MODEL_ID='kaka-code';
const CODE_GATEWAY='/api/org/ai/hermes/models/kaka-code/v1';
const CODE_MEETING_TEMPLATE='/api/org/ai/hermes/models/kaka-code/meetings/:meetingId/v1';
function validUpstreamModelId(v){
  return typeof v==='string'&&v.length<=128&&/^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/.test(v);
}
function namedGatewayPath(id,meetingId=null){
  if(id!==CODE_MODEL_ID)throw Error('未知命名模型');
  if(meetingId===null)return CODE_GATEWAY;
  if(!Number.isSafeInteger(meetingId)||meetingId<1)throw Error('课堂编号不正确');
  return CODE_MEETING_TEMPLATE.replace(':meetingId',String(meetingId));
}
function validNamedGateway(url){
  if(typeof url!=='string'||/[\s"'\\]/.test(url))return false;
  try{
    const u=new URL(url);
    return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&!u.search&&!u.hash&&
      /^\/api\/org\/ai\/hermes\/models\/kaka-code(?:\/meetings\/[1-9][0-9]*)?\/v1$/.test(u.pathname);
  }catch{return false;}
}
const isCustomProvider=value=>typeof value==='string'&&/^custom-[a-z0-9][a-z0-9-]{0,31}$/.test(value);
module.exports={isCustomProvider,CODE_MODEL_ID,CODE_GATEWAY,CODE_MEETING_TEMPLATE,validUpstreamModelId,namedGatewayPath,validNamedGateway};
