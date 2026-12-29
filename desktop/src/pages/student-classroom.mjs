// Student classroom presentation and request lifecycle. Server and Electron IPC
// still authorize membership, model calls and classroom work creation.
import {courseFileFlags} from './course-assets.mjs';
const id=value=>{const n=Number(value);return ['number','string'].includes(typeof value)&&Number.isSafeInteger(n)&&n>0?n:null;};
const count=value=>{const n=Number(value);return value!==null&&value!==''&&['number','string'].includes(typeof value)&&Number.isSafeInteger(n)&&n>=0?n:null;};
const text=(value,max=240)=>typeof value==='string'?value.slice(0,max):'';
const list=value=>Array.isArray(value)?value:[];
const CURRENT='/api/org/meetings/current';
const JOIN='/api/org/meetings/join';
const SESSION_ERRORS=new Set(['token_expired','session_revoked','unauthorized','account_disabled','org_disabled','invalid_identity','no_org','invalid_handoff']);

export function studentClassroomAccess(session){
 const user=session?.user,org=session?.org;
 const valid=user?.role==='student'&&user.status==='active'&&org?.status==='active'&&id(user.id)&&id(org.id)&&id(org.id)===id(user.org_id);
 const top=Array.isArray(session?.capabilities)?session.capabilities:null;
 const nested=Array.isArray(user?.capabilities)?user.capabilities:null;
 const caps=new Set(top&&nested?top.filter(c=>nested.includes(c)):top||nested||[]);
 const read=Boolean(valid&&caps.has('meeting.read'));
 // Handoff sessions have meeting.read but no class.read and the API already
 // signs them into the one permitted classroom. They cannot POST /join.
 return {read,join:read&&caps.has('class.read'),create:read&&caps.has('work.manage')};
}
export function studentClassroomSessionKey(session){
 const a=studentClassroomAccess(session);
 return [session?.epoch??'',session?.user?.id??'',session?.org?.id??'',a.read,a.join,a.create].join('|');
}

export function normalizeCurrentClassroom(reply,session){
 if(!studentClassroomAccess(session).read)throw new Error('没有课堂查看权限');
 if(reply?.data===null)return null;
 const d=reply?.data,m=d?.meeting,cls=d?.class,l=d?.lesson,c=d?.course,org=id(session.org.id);
 if(m?.state==='ended')return null;
 if(!id(m?.id)||m.state!=='live'||id(m.org_id)!==org||!id(m.class_id)||id(m.class_id)!==id(cls?.id)||id(cls.org_id)!==org||
   !id(m.lesson_id)||id(m.lesson_id)!==id(l?.id)||l.status!=='published'||!id(l.series_id)||id(l.series_id)!==id(c?.id)||c.status!=='published'||
   !(c.source==='official'||(c.source==='school'&&id(c.org_id)===org)||(['school','plaza'].includes(c.source)&&c.plaza_status==='approved'))){
   throw Object.assign(new Error('当前课堂资料校验未通过'),{code:'invalid_classroom'});
 }
 const seenAssets=new Set(),seenPrompts=new Set();
 const assets=list(d.assets).flatMap(a=>{
   const assetId=id(a?.id);if(!assetId||seenAssets.has(assetId))return [];seenAssets.add(assetId);
   const content=text(a.content,100000);
   // Never retain a URL as a link or load remote media. Text is rendered
   // escaped, even when the material happens to contain HTML or code.
   return [{id:assetId,title:text(a.title)||'未命名素材',group:text(a.group_name||a.group,60),kind:text(a.kind,40),content,...courseFileFlags(a),hasExternalMaterial:Boolean(typeof a.url==='string'&&a.url.trim())}];
 });
 const prompts=list(d.prompts).flatMap(p=>{
   if(!p||!['builtin','personal'].includes(p.source))return [];
   const promptId=p.source==='personal'&&p.id==='personal'?'personal':id(p.id);
   const body=text(p.body,12000),key=p.source+':'+promptId;
   if(!promptId||!body.trim()||seenPrompts.has(key))return [];seenPrompts.add(key);
   // 'personal' here is only the teacher override deliberately shared by
   // meetingContext. Teacher-private lesson notes are never read.
   return [{key,title:text(p.title)||'课堂提示词',body,summary:text(p.summary,1000),source:p.source}];
 });
 const raw=d.my_usage,used=count(raw?.used),cap=count(raw?.cap),remaining=count(raw?.remaining);
 const usage=used!==null&&cap!==null&&remaining!==null&&cap===count(m.cap_per_student)&&remaining===Math.max(0,cap-used)?{used,cap,remaining}:null;
 return {meetingId:id(m.id),title:text(m.title)||text(l.title)||'当前课堂',className:text(cls.name)||'当前班级',teacherName:text(d.teacher_name)||'任课老师',
   lessonTitle:text(l.title)||'当前课时',lessonSummary:text(l.summary,30000),minutes:count(l.minutes),courseTitle:text(c.title)||'课程',
   assets,prompts,usage};
}

export function initialStudentClassroomState(){
 return {phase:'loading',current:null,selected:null,busy:'',refreshing:false,error:'',actionError:'',seenLive:false};
}
const samePrompt=(a,b)=>Boolean(a&&b&&a.key===b.key&&a.title===b.title&&a.body===b.body);
const noLongerAuthorized=e=>e?.status===401||SESSION_ERRORS.has(e?.code);
function loadError(e){
 if(noLongerAuthorized(e))return '课堂会话已失效，请重新登录或联系老师。';
 if(['course_unavailable','invalid_classroom','meeting_scope'].includes(e?.code)||e?.status===403||e?.status===404)return '当前课堂已不可访问，请联系老师。';
 return '暂时无法确认课堂状态，请检查网络后刷新。';
}
function joinError(e){
 if(noLongerAuthorized(e))return loadError(e);
 if(e?.code==='invalid_join_code'||e?.status===404)return '课堂码无效或课堂已经结束，请向老师确认。';
 if(e?.code==='not_in_class')return '你不在该班级，无法加入课堂。';
 if(e?.code==='class_archived')return '该班级当前未启用，请联系老师。';
 if(e?.code==='course_unavailable')return '该课堂课时当前不可访问，请联系老师。';
 if(e?.status===403)return '当前账号没有加入此课堂的权限。';
 return '未能加入课堂，请检查网络后重试。';
}

export function createStudentClassroomFlow({session,request,onChange=()=>{},createWork}){
 const access=studentClassroomAccess(session);
 let state=initialStudentClassroomState(),disposed=false,sequence=0,operation=null;
 const update=patch=>{if(!disposed){state={...state,...patch};onChange(state);}};
 const active=ticket=>!disposed&&operation===ticket;
 const start=kind=>{
   if(disposed||operation||!access.read)return null;
   const ticket={id:++sequence,kind};operation=ticket;
   if(kind==='refresh')update({refreshing:true});
   else update({busy:kind,actionError:''});
   return ticket;
 };
 const finish=ticket=>{if(active(ticket)){operation=null;update({busy:'',refreshing:false});}};
 const readCurrent=async()=>normalizeCurrentClassroom(await request(CURRENT),session);
 const publish=current=>{
   const sameMeeting=current&&current.meetingId===state.current?.meetingId;
   const selected=sameMeeting?current.prompts.find(p=>samePrompt(p,state.selected))||null:null;
   update({phase:current?'live':'empty',current,selected,error:'',seenLive:state.seenLive||Boolean(current)});
 };
 const clear=error=>update({phase:'error',current:null,selected:null,error});
 async function refresh(){
   const ticket=start('refresh');if(!ticket)return false;
   try {const current=await readCurrent();if(!active(ticket))return false;publish(current);return true;}
   catch(e){if(active(ticket))clear(loadError(e));return false;}
   finally{finish(ticket);}
 }
 async function join(code){
   if(!access.join||disposed||operation)return false;
   const cleaned=String(code??'').trim();
   if(!/^\d{6}$/.test(cleaned)){update({actionError:'请输入老师提供的 6 位课堂码。'});return false;}
   const ticket=start('join');if(!ticket)return false;
   const oldSeen=state.seenLive;update({phase:'loading',current:null,selected:null,error:'',seenLive:oldSeen});
   let accepted=false;
   try {
     try {
       // POST is acknowledgement only: its context is not published or kept.
       await request(JOIN,{method:'POST',body:{join_code:cleaned}});
       accepted=true;
     }catch(e){
       if(!active(ticket))return false;
       update({actionError:joinError(e)});
       if(noLongerAuthorized(e)){clear(loadError(e));return false;}
     }
     if(!active(ticket))return false;
     const current=await readCurrent();if(!active(ticket))return false;
     publish(current);
     if(accepted&&!current)update({actionError:'没有找到进行中的课堂，可能老师已经下课。'});
     return accepted&&Boolean(current);
   }catch(e){if(active(ticket))clear(loadError(e));return false;}
   finally{finish(ticket);}
 }
 function selectPrompt(prompt){
   if(disposed||operation||!access.create||!state.current||state.phase!=='live')return;
   if(prompt===null){update({selected:null,actionError:''});return;}
   const known=state.current.prompts.find(p=>samePrompt(p,prompt));
   if(known)update({selected:samePrompt(known,state.selected)?null:known,actionError:''});
 }
 async function create(){
   if(disposed||operation||!access.create||typeof createWork!=='function'||state.phase!=='live'||!state.current)return false;
   const meetingId=state.current.meetingId,selected=state.selected;
   const ticket=start('create');if(!ticket)return false;
   try {
     // The lesson and optional prompt must still belong to the *current*
     // classroom immediately before the privileged project creation callback.
     const current=await readCurrent();if(!active(ticket))return false;
     publish(current);
     if(!current||current.meetingId!==meetingId){update({actionError:'当前课堂已变化，请确认新的课堂后再创作。'});return false;}
     if(selected&&!current.prompts.some(p=>samePrompt(p,selected))){update({actionError:'课堂提示词已更新，请重新选择后再创作。'});return false;}
     const payload={meetingId,draft:selected?.body||'',title:(current.lessonTitle+' · 课堂创作').slice(0,100)};
     const result=await createWork(payload);
     if(!active(ticket))return false;
     if(result?.ok===false)throw Object.assign(new Error('创建失败'),{status:result.status,code:result.error?.code||result.code});
     return true;
   }catch(e){
     if(active(ticket)){
       // Fail closed if project creation or revalidation is rejected; a later
       // poll/refresh may restore a verified classroom. No old draft survives.
       if(noLongerAuthorized(e)||e?.status===403||e?.status===404||e?.status===409||!state.current)clear(loadError(e));
       else {clear('暂时无法确认当前课堂，请刷新后重试。');}
       update({actionError:'未能创建课堂作品，请确认课堂仍在进行后重试。'});
     }
     return false;
   }finally{finish(ticket);}
 }
 function dispose(){disposed=true;operation=null;state=initialStudentClassroomState();}
 return {refresh,join,selectPrompt,create,dispose};
}
