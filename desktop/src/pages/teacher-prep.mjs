// Teacher workspace presentation policy. Server APIs remain authoritative.
const id=value=>Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):null;
function verifiedTeacher(session){
 const user=session?.user,org=session?.org;
 return user?.role==='teacher'&&user.status==='active'&&org?.status==='active'&&id(user.id)&&id(org.id)&&id(org.id)===id(user.org_id);
}
export function teacherPrepAccess(session){
 const enabled=Boolean(verifiedTeacher(session));
 const top=Array.isArray(session?.capabilities)?session.capabilities:null;
 const nested=Array.isArray(session?.user?.capabilities)?session.user.capabilities:null;
 const caps=new Set(top&&nested?top.filter(c=>nested.includes(c)):top||nested||[]);
 const has=c=>enabled&&caps.has(c);
 return {classes:has('class.read'),courses:has('course.read'),prepare:has('course.read')&&has('course.prepare'),works:has('class.read')&&has('work.read')&&has('work.review'),classroom:has('class.read')&&has('meeting.manage')};
}
export function teacherPrepSessionKey(session){
 const access=teacherPrepAccess(session);
 return [session?.epoch??'',session?.user?.id??'',session?.org?.id??'',Object.values(access).map(Boolean).join(':')].join('|');
}
export function visibleTeacherClasses(session,rows){
 if(!teacherPrepAccess(session).classes)return [];
 return (Array.isArray(rows)?rows:[]).filter(c=>id(c?.id)&&id(c.teacher_id)===id(session.user.id)&&id(c.org_id)===id(session.org.id));
}
export function teachingWorks(session,selectedClass,rows){
 if(!teacherPrepAccess(session).works||visibleTeacherClasses(session,[selectedClass]).length===0)return [];
 return (Array.isArray(rows)?rows:[]).filter(w=>id(w?.id)&&id(w.class_id)===id(selectedClass.id)&&id(w.org_id)===id(session.org.id));
}
function query(path,params){const q=new URLSearchParams();Object.entries(params).forEach(([name,val])=>{if(val!==undefined&&val!==null&&val!=='')q.set(name,String(val));});return path+(q.size?'?'+q:'');}
export function teacherCourseQuery({source='all',q='',page=1}={}){
 return query('/api/org/courses',{source:['all','official','school','plaza'].includes(source)?source:'all',q:String(q).trim(),page:Math.max(1,Math.trunc(Number(page)||1)),page_size:30});
}
export function teacherClassQuery({status='active',q=''}={}){return query('/api/org/classes',{status:['active','archived','all'].includes(status)?status:'active',q:String(q).trim()});}
export function teacherWorkQuery(classId,{status='all',q=''}={}){
 const class_id=id(classId);if(!class_id)throw new Error('无效班级编号');
 return query('/api/org/works',{class_id,status:['all','published','draft','taken_down'].includes(status)?status:'all',q:String(q).trim()});
}
export function lessonPrepPaths(lessonId){
 const n=id(lessonId);if(!n||String(n)!==String(lessonId))throw new Error('无效课时编号');
 const base='/api/org/lessons/'+n;return {board:base+'/prompt-board',override:base+'/override',note:base+'/note'};
}
export function newRequestGate(){let serial=0;return {begin:()=>++serial,isCurrent:value=>value===serial,invalidate:()=>{serial+=1;}};}
