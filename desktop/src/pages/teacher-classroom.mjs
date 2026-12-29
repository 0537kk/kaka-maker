
const id=value=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0?n:null;};
const text=(value,max=240)=>typeof value==='string'?value.slice(0,max):'';
const count=value=>value===null||value===undefined||value===''?null:(Number.isFinite(Number(value))&&Number(value)>=0?Math.floor(Number(value)):null);
const list=value=>Array.isArray(value)?value:[];
export function classroomAccess(session){
  const user=session?.user,caps=new Set(session?.capabilities||[]);
  const read=Boolean(user?.role==='teacher'&&user.status==='active'&&id(user.id)&&id(user.org_id)&&id(user.org_id)===id(session?.org?.id)&&session.org.status==='active'&&['class.read','course.read','meeting.read'].every(x=>caps.has(x)));
  return {read,manage:read&&caps.has('meeting.manage')};
}
export function activeClasses(data,session){
  return list(data).filter(c=>id(c.id)&&id(c.org_id)===id(session?.org?.id)&&id(c.teacher_id)===id(session?.user?.id)&&c.status==='active').map(c=>({id:id(c.id),org_id:id(c.org_id),teacher_id:id(c.teacher_id),name:text(c.name),status:c.status,student_count:count(c.student_count)}));
}
export function publishedCourses(data,session){
  const org=id(session?.org?.id);
  return list(data).filter(c=>id(c.id)&&c.status==='published'&&(c.source==='official'||(c.source==='school'&&id(c.org_id)===org)||(['school','plaza'].includes(c.source)&&c.plaza_status==='approved')))
    .map(c=>({id:id(c.id),org_id:id(c.org_id),source:c.source,plaza_status:c.plaza_status,status:c.status,title:text(c.title),lesson_count:count(c.lesson_count)}));
}
export function publishedLessons(data,courseId){
  return list(data).filter(l=>id(l.id)&&id(l.series_id)===id(courseId)&&l.status==='published')
    .map(l=>({id:id(l.id),series_id:id(l.series_id),title:text(l.title),status:l.status,position:count(l.position),minutes:count(l.minutes)}));
}
export function lessonSelection(value={}){
  return Object.fromEntries(['class','course','lesson','meeting'].map(key=>[key+'Id',String(id(value?.[key+'Id']??value?.[key+'_id'])||'')]));
}
function validCap(value){
  const raw=typeof value==='string'?value.trim():String(value??'');
  const n=/^\d{1,3}$/.test(raw)?Number(raw):NaN;
  if(!Number.isInteger(n)||n<1||n>100)throw new Error('AI 次数必须是 1 到 100 的整数');
  return n;
}
export function buildStartPayload({session,cls,course,lesson,title,cap}){
  if(!classroomAccess(session).manage)throw new Error('当前账号没有开课权限');
  if(!activeClasses([cls].filter(Boolean),session).length)throw new Error('请选择本人任教的启用班级');
  if(!publishedCourses([course].filter(Boolean),session).length)throw new Error('请选择已发布的可见课程');
  if(!publishedLessons([lesson].filter(Boolean),course?.id).length)throw new Error('请选择已发布的课时');
  const cleaned=String(title??'').trim();
  if(!cleaned||cleaned.length>120)throw new Error('请填写 1–120 字的课堂标题');
  return {class_id:id(cls.id),lesson_id:id(lesson.id),title:cleaned,cap_per_student:validCap(cap)};
}
export function buildCapPayload(attendance,cap){
  if(!attendance||attendance.state!=='live')throw new Error('只有进行中的课堂可以调整次数');
  const revision=id(attendance.revision);
  if(!revision)throw new Error('请刷新课堂状态与最新版本后重试');
  return {cap_per_student:validCap(cap),revision};
}
export function normalizeMeeting(m){
  if(!m||!id(m.id)||!id(m.class_id)||!['live','ended'].includes(m.state))return null;
  return {id:id(m.id),class_id:id(m.class_id),class_name:text(m.class_name),lesson_id:id(m.lesson_id),lesson_title:text(m.lesson_title),title:text(m.title),state:m.state,
    revision:id(m.revision),cap_per_student:count(m.cap_per_student),join_code:m.state==='live'?text(m.join_code,20):'',started_at:text(m.started_at,40),ended_at:text(m.ended_at,40)};
}
export function normalizeAttendance(a){
  if(!a||!id(a.meeting_id)||!id(a.class_id)||!['live','ended'].includes(a.state))return null;
  return {meeting_id:id(a.meeting_id),class_id:id(a.class_id),state:a.state,revision:id(a.revision),cap_per_student:count(a.cap_per_student),
    active_roster_count:count(a.active_roster_count),current_roster_count:count(a.current_roster_count),joined_count:count(a.joined_count),historical_joined_count:count(a.historical_joined_count),current_joined_count:count(a.current_joined_count),
    expected_scope:a.expected_scope==='current_roster'?'current_roster':'',
    members:list(a.members).filter(x=>id(x.user_id)).map(x=>({user_id:id(x.user_id),name:text(x.name,80),status:text(x.status,30),in_current_roster:x.in_current_roster===true||x.in_current_roster===1,
      joined:typeof x.joined==='boolean'?x.joined:Boolean(x.joined_at),joined_at:text(x.joined_at,40),used:count(x.used),cap:count(x.cap),remaining:count(x.remaining)}))
  };
}
export async function openClassroom(request,payload,isCurrent=()=>true){
  const fresh=await request('/api/org/meetings?class_id='+encodeURIComponent(payload.class_id)+'&state=live');
  if(!isCurrent())throw new Error('课堂操作已取消');
  if(!Array.isArray(fresh?.data))throw new Error('未能确认当前班级课堂状态，请刷新后重试');
  const existing=fresh.data.map(normalizeMeeting).find(x=>x?.state==='live'&&x.class_id===payload.class_id);
  if(existing)return {kind:'existing',meeting:existing};
  try{
    const created=await request('/api/org/meetings',{method:'POST',body:payload});
    const m=normalizeMeeting(created?.data);
    if(!m||m.class_id!==payload.class_id||m.state!=='live')throw new Error('未能确认开课结果，请刷新课堂列表后再试');
    return {kind:'created',meeting:m};
  }catch(e){
    if(e?.status===409&&e.code==='class_in_meeting'&&isCurrent()){
      try{
        const live=await request('/api/org/meetings?class_id='+encodeURIComponent(payload.class_id)+'&state=live');
        const m=list(live?.data).map(normalizeMeeting).find(x=>x?.state==='live'&&x.class_id===payload.class_id);
        if(m)return {kind:'existing',meeting:m};
      }catch{/* 保留真实开课错误 */}
    }
    throw e;
  }
}
export async function loadPublishedCourses(request,session,isCurrent=()=>true){
  const collected=[];const seen=new Set();
  for(let page=1;page<=1000;page++){
    if(!isCurrent())throw new Error('课程请求已取消');
    const r=await request('/api/org/courses?page='+page+'&page_size=100');
    if(!isCurrent())throw new Error('课程请求已取消');
    if(!Array.isArray(r?.data))throw new Error('课程列表返回格式不正确');
    let newCount=0;for(const c of r.data){if(id(c?.id)&&!seen.has(id(c.id))){seen.add(id(c.id));collected.push(c);newCount++;}}
    if(!r.data.length||newCount===0||r.data.length<100||(Number.isFinite(Number(r.total))&&Number(r.total)>0&&collected.length>=Number(r.total)))return publishedCourses(collected,session);
  }
  throw new Error('课程列表过多，请联系机构管理员');
}
