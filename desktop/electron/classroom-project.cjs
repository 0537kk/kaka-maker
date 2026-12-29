// A teaching project is explicitly created from server-confirmed current classroom context.
// Local labels are informational; every new cloud request is independently authorized.
const positiveId=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const problem=(message,code='meeting_unavailable',status=409)=>Object.assign(new Error(message),{code,status});
const cleanLabel=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';
function classroomSource(meta){
  if(!meta||!Object.prototype.hasOwnProperty.call(meta,'classroom'))return null;
  const c=meta.classroom;
  if(!c||![c.meetingId,c.classId,c.lessonId].every(positiveId))throw problem('本机课堂来源不可识别，请联系老师确认作品来源。','invalid_classroom');
  return {meetingId:c.meetingId,classId:c.classId,lessonId:c.lessonId,title:cleanLabel(c.title,120),className:cleanLabel(c.className,120)};
}
function classroomFromContext(ctx,meetingId,orgId){
  if(!positiveId(meetingId))throw problem('课堂编号不正确。','invalid_meeting',400);
  const m=ctx?.meeting,c=ctx?.class,l=ctx?.lesson;
  if(!m||m.state!=='live'||m.id!==meetingId)throw problem('原课堂已结束、已切换或你不再属于该课堂。请回到「我的课堂」刷新。','meeting_unavailable');
  if(Number(m.org_id)!==Number(orgId)||Number(c?.org_id)!==Number(orgId)||!positiveId(m.class_id)||!positiveId(m.lesson_id)||c?.id!==m.class_id||l?.id!==m.lesson_id)throw problem('服务器未确认当前课堂归属。','invalid_classroom',403);
  return {meetingId:m.id,classId:c.id,lessonId:l.id,title:cleanLabel(m.title,120)||cleanLabel(l.title,120)||'课堂作品',className:cleanLabel(c.name,120)||'课堂班级'};
}
function checkClassroomContext(ctx,source,orgId,{needsQuota=true}={}){
  const actual=classroomFromContext(ctx,source.meetingId,orgId);
  if(actual.classId!==source.classId||actual.lessonId!==source.lessonId)throw problem('课堂来源发生变化，请联系老师。','invalid_classroom',403);
  if(needsQuota){
    const u=ctx?.my_usage;
    if(!u||![u.used,u.cap,u.remaining].every(x=>Number.isSafeInteger(x)&&x>=0)||u.remaining!==Math.max(0,u.cap-u.used))throw problem('服务器未确认课堂 AI 额度，请刷新课堂。','meeting_usage_unknown');
    if(u.remaining===0)throw problem('本堂课 AI 次数已用完，请完成作品或请老师调整次数。','meeting_cap_reached',429);
  }
  return actual;
}
function meetingGatewayPath(id){
  if(!positiveId(id))throw problem('课堂编号不正确。','invalid_meeting',400);
  return '/api/org/ai/hermes/meetings/'+id+'/v1';
}
module.exports={classroomSource,classroomFromContext,checkClassroomContext,meetingGatewayPath};
