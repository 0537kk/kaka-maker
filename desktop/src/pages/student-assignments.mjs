// Server-owned assignment recipients, version snapshots and learning records.
// Rendering never grants permissions or executes submitted code.
const id=v=>['string','number'].includes(typeof v)&&Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
const count=v=>['string','number'].includes(typeof v)&&v!==''&&Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):null;
const text=(v,max=300)=>typeof v==='string'?v.slice(0,max):'';
const nullableId=v=>v==null?null:id(v);
const bad=()=>new Error('服务器返回的作业资料无法确认，请刷新。');
const STATUS=new Set(['pending','submitted','returned','reviewed']);
const ATTEMPT_STATUS=new Set(['submitted','returned','reviewed']);
const bool=v=>v===true||v===1;
export const statusLabel={pending:'待提交',submitted:'等待老师点评',returned:'已退回 · 待修改',reviewed:'已点评'};
export function studentAssignmentAccess(session){
 const u=session?.user,o=session?.org,a=Array.isArray(session?.capabilities)?session.capabilities:null,b=Array.isArray(u?.capabilities)?u.capabilities:null;
 const cap=new Set(a&&b?a.filter(x=>b.includes(x)):a||b||[]);
 const valid=u?.role==='student'&&u.status==='active'&&o?.status==='active'&&id(u.id)&&id(o.id)&&id(o.id)===id(u.org_id)&&cap.has('class.read');
 const read=Boolean(valid&&cap.has('assignment.read'));
 return {read,submit:read&&cap.has('assignment.submit')&&cap.has('work.read'),learning:Boolean(valid&&cap.has('learning.read'))};
}
export function assignmentSessionKey(session){
 const a=studentAssignmentAccess(session);return [session?.epoch,session?.user?.id,session?.org?.id,a.read,a.submit,a.learning].join('|');
}
export function normalizeAttempt(raw,session,assignmentId,recipientId){
 const a=raw;
 if(!id(a?.id)||id(a.assignment_id)!==assignmentId||id(a.recipient_id)!==recipientId||id(a.student_id)!==id(session?.user?.id)||!id(a.attempt_no)||!id(a.work_id)||!id(a.work_revision_id)||!ATTEMPT_STATUS.has(a.status)||!id(a.revision)||![0,1,false,true].includes(a.late))throw bad();
 return {id:id(a.id),assignmentId,recipientId,attemptNo:id(a.attempt_no),workId:id(a.work_id),workRevisionId:id(a.work_revision_id),workTitle:text(a.work_title)||'提交作品',note:text(a.note,6000),status:a.status,late:bool(a.late),feedback:text(a.feedback,20000),reviewedAt:text(a.reviewed_at,80),submittedAt:text(a.submitted_at,80),revision:id(a.revision)};
}
export function normalizeAssignment(a,session){
 const access=studentAssignmentAccess(session);
 if(!access.read&&!access.learning)throw bad();
 const r=a?.my_recipient,aid=id(a?.id),rid=id(r?.recipient_id);
 if(!aid||id(a.org_id)!==id(session.org.id)||!id(a.class_id)||!id(a.revision)||!['published','closed'].includes(a.status)||!rid||id(r.student_id)!==id(session.user.id)||!STATUS.has(r.status)||!Array.isArray(r.submissions))throw bad();
 if(a.meeting_id!=null&&!id(a.meeting_id)||a.lesson_id!=null&&!id(a.lesson_id))throw bad();
 const latest=r.latest_submission==null?null:normalizeAttempt(r.latest_submission,session,aid,rid);
 if((r.status==='pending'&&latest)||(r.status!=='pending'&&(!latest||latest.status!==r.status)))throw bad();
 const attempts=r.submissions.map(x=>normalizeAttempt(x,session,aid,rid));
 if(new Set(attempts.map(x=>x.id)).size!==attempts.length)throw bad();
 if(latest){const found=attempts.find(x=>x.id===latest.id);if(found&&(found.revision!==latest.revision||found.status!==latest.status||found.workRevisionId!==latest.workRevisionId))throw bad();if(!found)attempts.push(latest);}
 attempts.sort((x,y)=>y.attemptNo-x.attemptNo||y.id-x.id);
 const canSubmit=access.submit&&a.status==='published'&&a.class_status==='active'&&r.can_submit===true&&['pending','returned'].includes(r.status);
 return {id:aid,classId:id(a.class_id),className:text(a.class_name)||'班级',classStatus:text(a.class_status),meetingId:nullableId(a.meeting_id),lessonId:nullableId(a.lesson_id),lessonTitle:text(a.lesson_title),title:text(a.title)||'未命名作业',instructions:text(a.instructions,50000),status:a.status,dueAt:text(a.due_at,80),publishedAt:text(a.published_at,80),closedAt:text(a.closed_at,80),revision:id(a.revision),recipient:{id:rid,assignedAt:text(r.assigned_at,80),status:r.status,canSubmit,latest,attempts}};
}
function pageInfo(reply){
 const total=count(reply?.total),page=id(reply?.page),pageSize=id(reply?.page_size);
 if(total===null||!page||!pageSize)throw bad();return {total,page,pageSize};
}
export function normalizeAssignments(reply,session){
 if(!Array.isArray(reply?.data))throw bad();
 const rows=reply.data.map(a=>normalizeAssignment(a,session));if(new Set(rows.map(a=>a.id)).size!==rows.length)throw bad();
 return {rows,...pageInfo(reply)};
}
export function canChooseWork(a,w){
 return Boolean(a&&w&&(['draft','published'].includes(w.status))&&(w.meetingId===null?w.classId===null||w.classId===a.classId:w.classId===a.classId&&(a.meetingId===null||w.meetingId===a.meetingId)));
}
export function eligibleWorks(reply,session,a){
 if(!Array.isArray(reply?.data))throw bad();
 const seen=new Set();
 return reply.data.flatMap(w=>{
   const wid=id(w?.id);
   if(!wid||seen.has(wid)||id(w.user_id)!==id(session.user.id)||id(w.org_id)!==id(session.org.id)||w.can_edit===false||!id(w.current_revision?.id)||!id(w.current_revision?.number)||(w.class_id!=null&&!id(w.class_id))||(w.meeting_id!=null&&!id(w.meeting_id)))return [];
   const work={id:wid,title:text(w.title)||'云端作品',status:w.status,classId:nullableId(w.class_id),meetingId:nullableId(w.meeting_id),className:text(w.class_name),latestRevision:id(w.current_revision.number),currentRevisionId:id(w.current_revision.id)};
   if(!canChooseWork(a,work))return [];seen.add(wid);return [work];
 });
}
export function normalizeRevisions(reply,workId){
 if(!Array.isArray(reply?.data))throw bad();
 const seen=new Set();
 return reply.data.flatMap(r=>{
   const rid=id(r?.id),number=id(r?.number);
   if(!rid||!number||id(r.work_id)!==workId||seen.has(rid))return [];seen.add(rid);
   return [{id:rid,number,workId,createdAt:text(r.created_at,80),note:text(r.note,1000)}];
 }).sort((x,y)=>y.number-x.number);
}
export const submissionKey=(a,w,r,note)=>JSON.stringify([a.id,a.recipient.latest?.id??null,w?.id,r?.id,String(note||'').trim()]);
export function submissionPayload(a,w,r,note,requestId){
 if(!a?.recipient?.canSubmit||!canChooseWork(a,w)||!id(w?.id)||!id(r?.id)||r.workId!==w.id||typeof requestId!=='string'||!/^[A-Za-z0-9._:-]{1,120}$/.test(requestId))throw new Error('请明确选择符合要求的本人云端作品和版本。');
 const cleaned=String(note||'').trim();if(cleaned.length>2000)throw new Error('作品说明请控制在 2000 字以内。');
 return {work_id:w.id,work_revision_id:r.id,note:cleaned,request_id:requestId};
}
const TEXT_FILE=/\.(?:html?|css|js|mjs|cjs|json|txt|md|py|c|cc|cpp|h|hpp|java|xml|svg|csv|yaml|yml|ini|ts|tsx|jsx|sql|ino)$/i;
function isSafeRel(p){return typeof p==='string'&&p.length<=300&&!p.includes('\\')&&!p.startsWith('/')&&!p.split('/').some(x=>!x||x==='.'||x==='..')&&!/[\0\r\n]/.test(p);}
function previewText(f,budget){
 if(!TEXT_FILE.test(f.path)||budget<=0||typeof f.content!=='string')return {text:null,truncated:false};
 const max=Math.min(64000,budget);
 try{
   if(f.encoding==='base64'){
     const maxChars=Math.floor(max/3)*4;
     const encoded=f.content.slice(0,maxChars),truncated=f.content.length>encoded.length;
     const raw=atob(encoded),bytes=Uint8Array.from(raw,x=>x.charCodeAt(0));
     return {text:new TextDecoder('utf-8',{fatal:!truncated}).decode(bytes),truncated};
   }
   if(['utf8','utf-8','text'].includes(f.encoding))return {text:f.content.slice(0,max),truncated:f.content.length>max};
 }catch{/* malformed/binary data is not decoded as text */}
 return {text:null,truncated:false};
}
export function normalizeSnapshot(reply,expected){
 const d=reply?.data,r=d?.revision;
 if(!id(r?.id)||!id(r.number)||id(r.id)!==expected.id||id(r.work_id)!==expected.workId||!Array.isArray(d.files))throw new Error('服务器返回的快照与所选版本不一致。');
 const files=[],seen=new Set();let budget=200000;
 for(const f of d.files){
   if(!isSafeRel(f?.path)||seen.has(f.path))continue;seen.add(f.path);
   if(files.length>=120)break;
   const p=previewText(f,budget);budget-=p.text?.length||0;
   files.push({path:f.path,size:count(f.size),...p});
 }
 return {id:id(r.id),workId:id(r.work_id),number:id(r.number),createdAt:text(r.created_at,80),files,omitted:d.files.length-files.length};
}
const METRICS=['attended_meetings','ai_calls','assigned','submitted','reviewed','returned','pending'];
export function normalizeLearning(reply,session){
 const d=reply?.data;
 if(!studentAssignmentAccess(session).learning||!d?.summary||!Array.isArray(d.attendance)||!Array.isArray(d.assignments))throw bad();
 const summary=Object.fromEntries(METRICS.map(k=>[k,count(d.summary[k])]));
 if(Object.values(summary).some(v=>v===null))throw bad();
 const attendance=d.attendance.map(m=>{
   if(!id(m?.meeting_id)||!id(m.class_id)||!['live','ended'].includes(m.state)||!text(m.joined_at)||count(m.ai_calls)===null)throw bad();
   return {id:id(m.meeting_id),className:text(m.class_name)||'班级',lessonTitle:text(m.lesson_title),title:text(m.title)||'课堂',state:m.state,joinedAt:text(m.joined_at,80),startedAt:text(m.started_at,80),endedAt:text(m.ended_at,80),aiCalls:count(m.ai_calls)};
 });
 return {summary,attendance,assignments:d.assignments.map(a=>normalizeAssignment(a,session)),...pageInfo(d)};
}
export function formatServerTime(v){
 if(!v)return '—';
 const raw=String(v),utc=/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(raw)?raw.replace(' ','T')+'Z':raw;
 const t=new Date(utc);if(!Number.isFinite(t.valueOf()))return '—';
 return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(t);
}
