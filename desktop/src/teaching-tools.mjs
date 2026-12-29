// UI is a read-only fixed official catalog, never a dynamic interpreter of
// schemas, commands, URLs or tool result text.
const ROLES=new Set(['student','teacher','org_admin']),TOOLS=new Set(['course_lesson_outline','classroom_timer']),SKILLS=new Set(['storyboard_plan','debug_reflection','lesson_reflection']);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const str=(v,n)=>typeof v==='string'?v.slice(0,n):'';
export function teachingAccess(session){
 const u=session?.user,o=session?.org,a=Array.isArray(session?.capabilities)?session.capabilities:null,b=Array.isArray(u?.capabilities)?u.capabilities:null;
 const c=new Set(a&&b?a.filter(x=>b.includes(x)):a||b||[]);
 return Boolean(ROLES.has(u?.role)&&u.status==='active'&&o?.status==='active'&&positive(Number(u.id))&&positive(Number(o.id))&&Number(u.org_id)===Number(o.id)&&c.has('teaching_tools.use'));
}
export function classroomDisplay(meta){
 if(!meta||!Object.hasOwn(meta,'classroom'))return {kind:'personal'};
 const c=meta.classroom;
 if(!c||![c.meetingId,c.classId,c.lessonId].every(positive))return {kind:'invalid'};
 return {kind:'bound',meetingId:c.meetingId,classId:c.classId,lessonId:c.lessonId,title:str(c.title,120)||'课堂作品',className:str(c.className,120)||'当前班级'};
}
export function normalizeTeachingCatalog(data){
 if(!data||data.protocol_version!=='2025-06-18'||data.mcp_path!=='/api/org/mcp'||!Array.isArray(data.tools)||!Array.isArray(data.skills))throw Error('教学工具目录无法确认。');
 const seen=new Set(),tools=[],skills=[];
 for(const t of data.tools){
   if(!t||t.type!=='tool'||!TOOLS.has(t.key)||seen.has(t.key)||t.input_schema?.type!=='object')continue;
   seen.add(t.key);tools.push({key:t.key,name:str(t.name,120)||t.key,description:str(t.description,1000),inputSchema:t.input_schema});
 }
 for(const s of data.skills){if(!s||s.type!=='skill'||!SKILLS.has(s.key)||seen.has(s.key))continue;seen.add(s.key);skills.push({key:s.key,name:str(s.name,120)||s.key,description:str(s.description,1000)});}
 return {tools,skills,toolsError:str(data.toolsError,1000)};
}
export function normalizeTeachingSkill(data,key){
 if(!data||data.key!==key||!SKILLS.has(key)||data.type!=='skill'||typeof data.template!=='string'||!data.template.trim()||data.template.length>12000)throw Error('文本技能当前不可用。');
 return {key,name:str(data.name,120)||key,description:str(data.description,1000),template:data.template};
}
export function authorizedCurrent(reply,session){
 const d=reply?.data,m=d?.meeting,c=d?.class,l=d?.lesson,org=Number(session?.org?.id);
 if(!m||m.state!=='live'||!positive(m.id)||Number(m.org_id)!==org||Number(c?.org_id)!==org||!positive(m.class_id)||m.class_id!==c.id||!positive(m.lesson_id)||m.lesson_id!==l?.id||l.status!=='published')return null;
 return {id:m.id,title:str(m.title,250)||'当前课堂',className:str(c.name,250),lessonId:l.id,lessonTitle:str(l.title,250)||'当前课时'};
}
export function authorizedMeetings(reply,session){
 if(!Array.isArray(reply?.data))throw Error('课堂列表无法确认。');
 const org=Number(session.org.id),seen=new Set();
 return reply.data.flatMap(m=>{
   if(!m||!positive(m.id)||m.state!=='live'||Number(m.org_id)!==org||!positive(m.class_id)||!positive(m.lesson_id)||seen.has(m.id))return [];
   seen.add(m.id);return [{id:m.id,title:str(m.title,250)||'课堂',className:str(m.class_name,250),lessonId:m.lesson_id,lessonTitle:str(m.lesson_title,250)}];
 });
}
export function elapsedLabel(seconds){
 if(!Number.isSafeInteger(seconds)||seconds<0)return '—';
 const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60),ss=String(seconds%60).padStart(2,'0');
 return (hours?String(hours).padStart(2,'0')+':':'')+String(minutes).padStart(2,'0')+':'+ss;
}
