// Teacher assignment presentation and exact submitted-work preview policy.
import {publishedCourses,publishedLessons} from './teacher-classroom.mjs';
const id=value=>{const n=Number(value);return ['number','string'].includes(typeof value)&&Number.isSafeInteger(n)&&n>0?n:null;};
const count=value=>{const n=Number(value);return ['number','string'].includes(typeof value)&&value!==''&&Number.isSafeInteger(n)&&n>=0?n:null;};
const str=(value,max=240)=>typeof value==='string'?value.slice(0,max):'';
const list=value=>Array.isArray(value)?value:[];
const STATUS=['draft','published','closed'];
const RECIPIENT_STATUS=['pending','submitted','returned','reviewed'];
export const ASSIGNMENTS='/api/org/assignments';
export const assignmentStatusLabel=s=>({draft:'草稿',published:'已下发',closed:'已关闭',pending:'待交',submitted:'已交',returned:'退回',reviewed:'已点评'}[s]||'未知状态');
export function teacherAssignmentAccess(session){
 const u=session?.user,o=session?.org;
 const valid=u?.role==='teacher'&&u.status==='active'&&o?.status==='active'&&id(u.id)&&id(o.id)&&id(o.id)===id(u.org_id);
 const top=Array.isArray(session?.capabilities)?session.capabilities:null,nested=Array.isArray(u?.capabilities)?u.capabilities:null;
 const caps=new Set(top&&nested?top.filter(c=>nested.includes(c)):top||nested||[]);
 const read=Boolean(valid&&caps.has('assignment.read')&&caps.has('class.read'));
 return {read,manage:read&&caps.has('assignment.manage'),review:read&&caps.has('assignment.review'),classes:read,courses:read&&caps.has('course.read'),meetings:read&&caps.has('meeting.read')};
}
export function teacherAssignmentSessionKey(session){
 return [session?.epoch??'',session?.user?.id??'',session?.org?.id??'',...Object.values(teacherAssignmentAccess(session))].join('|');
}
export function assignmentClasses(session,data){
 if(!teacherAssignmentAccess(session).classes)return [];
 return list(data).filter(c=>id(c?.id)&&id(c.org_id)===id(session.org.id)&&id(c.teacher_id)===id(session.user.id)&&['active','archived'].includes(c.status))
  .map(c=>({id:id(c.id),org_id:id(c.org_id),teacher_id:id(c.teacher_id),status:c.status,name:str(c.name),student_count:count(c.student_count)}));
}
export function assignmentMeetings(session,cls,data){
 if(!teacherAssignmentAccess(session).meetings||!assignmentClasses(session,[cls]).length)return [];
 return list(data).filter(m=>id(m?.id)&&id(m.class_id)===id(cls.id)&&(m.org_id==null||id(m.org_id)===id(session.org.id))&&id(m.lesson_id)&&['live','ended'].includes(m.state))
  .map(m=>({id:id(m.id),class_id:id(m.class_id),lesson_id:id(m.lesson_id),title:str(m.title),lesson_title:str(m.lesson_title),state:m.state}));
}
export function normalizeAssignment(session,classes,a){
 if(!teacherAssignmentAccess(session).read||!id(a?.id)||id(a.org_id)!==id(session.org.id)||!id(a.class_id)||!STATUS.includes(a.status)||!id(a.revision))return null;
 const cls=assignmentClasses(session,classes).find(c=>c.id===id(a.class_id));if(!cls)return null;
 const classStatus=a.class_status==='active'&&cls.status==='active'?'active':'archived';
 const counts=Object.fromEntries(['assigned','submitted','returned','reviewed','pending'].map(k=>[k,count(a.counts?.[k])]));
 return {id:id(a.id),orgId:id(a.org_id),classId:cls.id,className:str(a.class_name)||cls.name,classStatus,meetingId:id(a.meeting_id),lessonId:id(a.lesson_id),lessonTitle:str(a.lesson_title),
  title:str(a.title),instructions:str(a.instructions,12000),status:a.status,revision:id(a.revision),dueAt:str(a.due_at,60),createdAt:str(a.created_at,60),publishedAt:str(a.published_at,60),closedAt:str(a.closed_at,60),updatedAt:str(a.updated_at,60),counts};
}
function normalizeAttempt(assignment,recipientId,studentId,a){
 if(!id(a?.id)||id(a.assignment_id)!==assignment.id||id(a.recipient_id)!==recipientId||id(a.student_id)!==studentId||!id(a.work_id)||!id(a.work_revision_id)||!id(a.attempt_no)||!id(a.revision)||!['submitted','returned','reviewed'].includes(a.status))return null;
 return {id:id(a.id),assignmentId:id(a.assignment_id),recipientId,studentId,attemptNo:id(a.attempt_no),workId:id(a.work_id),workRevisionId:id(a.work_revision_id),
  workTitle:str(a.work_title)||'未命名作品',note:str(a.note,2000),status:a.status,submittedAt:str(a.submitted_at,60),late:a.late===true||a.late===1,
  feedback:str(a.feedback,4000),reviewedAt:str(a.reviewed_at,60),revision:id(a.revision)};
}
export function normalizeRecipient(assignment,r){
 if(!assignment||!id(r?.recipient_id)||!id(r.student_id)||!RECIPIENT_STATUS.includes(r.status))return null;
 const recipientId=id(r.recipient_id),studentId=id(r.student_id);
 const latest=normalizeAttempt(assignment,recipientId,studentId,r.latest_submission);
 const entries=list(r.submissions).map(a=>normalizeAttempt(assignment,recipientId,studentId,a)).filter(Boolean);
 if(latest)entries.push(latest);
 const submissions=[...new Map(entries.map(a=>[a.id,a])).values()].sort((a,b)=>b.attemptNo-a.attemptNo||b.id-a.id);
 return {id:recipientId,studentId,studentName:str(r.student_name)||'学员',assignedAt:str(r.assigned_at,60),status:r.status,canReview:r.can_review===true||r.can_review===1,latest,submissions};
}
function page(v){return Math.max(1,Math.trunc(Number(v)||1));}
export function assignmentListPath({classId,status='all',page:current=1}={}){
 const params=new URLSearchParams();if(id(classId))params.set('class_id',String(id(classId)));
 params.set('status',['all',...STATUS].includes(status)?status:'all');params.set('page',String(page(current)));params.set('page_size','50');
 return ASSIGNMENTS+'?'+params;
}
export function assignmentDetailPath(assignmentId){if(!id(assignmentId))throw new Error('无效作业编号');return ASSIGNMENTS+'/'+id(assignmentId);}
export function submissionsPath(assignmentId,current=1){return assignmentDetailPath(assignmentId)+'/submissions?page='+page(current)+'&page_size=50';}
export function submissionPath(assignmentId,submissionId){if(!id(submissionId))throw new Error('无效提交编号');return assignmentDetailPath(assignmentId)+'/submissions/'+id(submissionId);}
export function utcToLocalDue(value){
 if(!value)return '';
 const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
 const pad=n=>String(n).padStart(2,'0');
 return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
}
export function localDueToUtc(value){
 if(value===''||value==null)return null;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))throw new Error('截止时间格式不正确');
 const d=new Date(value);if(!Number.isFinite(d.getTime())||utcToLocalDue(d)!==value)throw new Error('截止时间不正确');
 return d.toISOString();
}
function input(value,max,label){
 const v=typeof value==='string'?value.trim():'';
 if(!v||v.length>max)throw new Error(label+'应填写 1–'+max+' 字');
 return v;
}
export function buildDraftPayload({session,cls,assignment,form,course,lesson,meeting}){
 const a=teacherAssignmentAccess(session);
 if(!a.manage)throw new Error('当前没有管理作业权限');
 if(!assignmentClasses(session,[cls]).some(c=>c.status==='active'))throw new Error('请选择本人任教的启用班级');
 const title=input(form?.title,120,'作业标题'),instructions=input(form?.instructions,12000,'任务说明');
 const due_at=assignment&&form?.due===utcToLocalDue(assignment.dueAt)?assignment.dueAt||null:localDueToUtc(form?.due);
 if(assignment){
  if(assignment.status!=='draft'||assignment.classStatus!=='active'||assignment.classId!==id(cls.id)||!id(assignment.revision))throw new Error('只有启用班级的草稿作业可以编辑');
  return {revision:assignment.revision,title,instructions,due_at};
 }
 const payload={class_id:id(cls.id),title,instructions,due_at};
 if(form.context==='meeting'){
  if(!assignmentMeetings(session,cls,[meeting]).length)throw new Error('请选择本人班级的课堂');
  payload.meeting_id=id(meeting.id);
 }else if(form.context==='lesson'){
  if(!a.courses||!publishedCourses([course].filter(Boolean),session).length||!publishedLessons([lesson].filter(Boolean),course?.id).length)throw new Error('请选择已发布可见课时');
  payload.lesson_id=id(lesson.id);
 }else if(form.context!=='none')throw new Error('关联内容无效');
 return payload;
}
export function buildAssignmentTransition(session,assignment,action){
 if(!teacherAssignmentAccess(session).manage||!id(assignment?.revision)||assignment.classStatus!=='active'||
   !(action==='publish'&&assignment.status==='draft'||action==='close'&&assignment.status==='published'))throw new Error('作业当前状态不允许此操作，请刷新');
 return {revision:assignment.revision};
}
export function buildReviewPayload(session,assignment,recipient,attempt,status,feedback){
 if(!teacherAssignmentAccess(session).review||assignment?.classStatus!=='active'||!recipient?.canReview||!attempt||recipient.latest?.id!==attempt.id||
   attempt.assignmentId!==assignment.id||attempt.recipientId!==recipient.id||attempt.status!=='submitted'||!id(attempt.revision)||
   !(status==='reviewed'&&['published','closed'].includes(assignment.status)||status==='returned'&&assignment.status==='published'))throw new Error('这次提交当前不可点评或退回，请刷新');
 return {revision:attempt.revision,status,feedback:input(feedback,4000,'点评内容')};
}

const TEXT_EXT=new Set(['txt','md','markdown','json','jsonl','csv','tsv','html','htm','css','js','jsx','mjs','cjs','ts','tsx','xml','svg','yaml','yml','py','cpp','c','h','hpp','ino','java','go','rs','sh','sql','toml','ini','log','r','lua','rb','php','swift','kt']);
const TEXT_LIMIT=128*1024;
function safePath(value){
 if(typeof value!=='string'||!value||value.length>1024||value.startsWith('/')||value.includes('\\')||/[\x00-\x1f\x7f]/.test(value)||/^[a-z]:/i.test(value))return null;
 if(value.split('/').some(v=>!v||v==='.'||v==='..'))return null;
 return value;
}
function decodeText(file,path,size){
 const ext=path.split('.').pop().toLowerCase();
 if(!TEXT_EXT.has(ext)||size===null||size>TEXT_LIMIT||file.encoding!=='base64'||typeof file.content!=='string'||file.content.length>Math.ceil(TEXT_LIMIT/3)*4||
   !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.content))return null;
 try{
  const bytes=Uint8Array.from(atob(file.content),c=>c.charCodeAt(0));if(bytes.length!==size)return null;
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)?null:text;
 }catch{return null;}
}
export function normalizeSubmissionFiles(response,attempt){
 const d=response?.data,r=d?.revision;
 if(!attempt||!id(r?.id)||id(r.id)!==attempt.workRevisionId||id(r.work_id)!==attempt.workId||!Array.isArray(d.files))throw new Error('提交快照与指定版本不一致');
 const seen=new Set(),files=[];
 for(const f of d.files){
  const path=safePath(f?.path);if(!path||seen.has(path))continue;seen.add(path);
  const size=count(f.size);files.push({path,size,text:decodeText(f,path,size)});
 }
 return {revision:{id:id(r.id),number:count(r.number),workId:id(r.work_id),note:str(r.note,2000),createdAt:str(r.created_at,60),sizeBytes:count(r.size_bytes)},files};
}
export function newOperationLock(){
 let active=null,closed=false;
 return {begin(){if(active||closed)return null;active={};return active;},isCurrent:ticket=>!closed&&Boolean(ticket)&&active===ticket,
 finish(ticket){if(active===ticket)active=null;},dispose(){active=null;closed=true;}};
}
