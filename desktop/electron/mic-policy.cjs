// A short explicit main-frame microphone lease. Never grant camera, display
// capture, other origins or nested project iframes. Renderer owns live tracks
// and receives a stop signal whenever the trusted native scope is revoked.
function createMicPermission({owner,trustedUrl,isCurrent,onStop=()=>{},schedule=setTimeout,cancelSchedule=clearTimeout}){
 let lease=null,timer=null;
 function revoke(){const old=lease;lease=null;if(timer){cancelSchedule(timer);timer=null;}if(old)onStop(old.id);}
 function trusted(wc,details={}){
  if(!wc||wc!==owner()||wc.getURL()!==trustedUrl()||details.isMainFrame!==true)return false;
  if(details.requestingUrl&&details.requestingUrl!==trustedUrl())return false;
  return true;
 }
 function live(wc,details){
  return Boolean(lease&&isCurrent(lease.context)&&trusted(wc,details));
 }
 function begin(event,id,context){
  const wc=owner();if(!wc||event?.sender!==wc||event.senderFrame!==wc.mainFrame||event.senderFrame.url!==trustedUrl()||!isCurrent(context)||lease)
    throw Error('只能在当前本人作品的主工作台明确开启麦克风。');
  if(typeof id!=='string'||!id||id.length>128)throw Error('无效的录音编号。');
  lease={id,context};timer=schedule(()=>revoke(),75000);
 }
 function end(id){if(lease?.id===id)revoke();}
 return {begin,end,revoke,busy:()=>Boolean(lease),check(wc,permission,origin,details={}){
  if(permission!=='media')return ['clipboard-write','clipboard-sanitized-write'].includes(permission)&&trusted(wc,details);
  let correctOrigin=false;try{const u=new URL(trustedUrl());correctOrigin=u.protocol==='file:'?['file://','file:','null',u.origin].includes(origin):new URL(origin).origin===u.origin;}catch{}
  return correctOrigin&&details.mediaType==='audio'&&live(wc,details);
 },request(wc,permission,details={}){
  if(permission!=='media')return ['clipboard-write','clipboard-sanitized-write'].includes(permission)&&trusted(wc,details);
  return Array.isArray(details.mediaTypes)&&details.mediaTypes.length===1&&details.mediaTypes[0]==='audio'&&live(wc,details);
 }};
}
module.exports={createMicPermission};
