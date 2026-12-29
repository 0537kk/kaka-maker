const positive=x=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
function source(meta){
  if(!meta||!Object.prototype.hasOwnProperty.call(meta,'classroom'))return null;
  const c=meta.classroom;
  if(!c||![c.meetingId,c.classId,c.lessonId].every(positive))throw Error('本机课堂来源不可识别，请联系老师确认作品来源。');
  return c;
}
export function classroomSyncFields(meta){const c=source(meta);return c?{meeting_id:c.meetingId,class_id:c.classId}:{};}
export function workMatchesClassroom(meta,work){
  try{const c=source(meta);return c?Number(work?.meeting_id)===c.meetingId&&Number(work?.class_id)===c.classId:work?.meeting_id==null;}catch{return false;}
}
export function initialDraftFor(projectId,request){
  return request&&request.id===projectId&&typeof request.draft==='string'?request.draft.slice(0,4000):'';
}

// Keep the project ID in the IPC envelope, not in the paid-provider payload.
// The main process reads its fixed metadata, checks current classroom / quota,
// and installs the authoritative meeting_id on the API request.
export async function requestWorkspaceCloud(bridge,path,{method='GET',body,projectId,expectedEpoch,lockId,expectedGeneration}={}){
  const r=await bridge.cloud.request({method,path,body,projectId,expectedEpoch,...(lockId!==undefined?{lockId}:{}),...(expectedGeneration!==undefined?{expectedGeneration}:{})});
  if(!r?.ok)throw Object.assign(new Error(r?.error?.message||'云端请求没有成功。'),{code:r?.error?.code,status:r?.status});
  return r.data;
}
export async function requestProjectMedia(bridge,path,projectId,body,expectedEpoch,expectedGeneration){
  return requestWorkspaceCloud(bridge,path,{method:'POST',projectId,body,expectedEpoch,expectedGeneration});
}
