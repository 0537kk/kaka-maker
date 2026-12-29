import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {cloudRequest} from '../cloud.js';
import {loadPublishedCourses,publishedCourses,publishedLessons} from './teacher-classroom.mjs';
import {ASSIGNMENTS,teacherAssignmentAccess,teacherAssignmentSessionKey,assignmentClasses,assignmentMeetings,normalizeAssignment,normalizeRecipient,normalizeSubmissionFiles,assignmentStatusLabel,assignmentListPath,assignmentDetailPath,submissionsPath,submissionPath,utcToLocalDue,buildDraftPayload,buildAssignmentTransition,buildReviewPayload,newOperationLock} from './teacher-assignments.mjs';
import './TeacherAssignments.css';

const arr=value=>Array.isArray(value)?value:[];
const eq=(a,b)=>a!=null&&b!=null&&Number(a)===Number(b);
const date=value=>{if(!value)return '—';const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'—';};
const shown=value=>value===null||value===undefined?'—':value;
const defaultLoader=path=>cloudRequest(path);
function errorText(e){if(e?.status===409)return '记录已变更或当前状态不允许操作，请刷新后确认。';if(e?.status===403||e?.status===404)return '记录不存在或当前没有访问权限。';if(e?.status===401)return '登录已失效，请重新登录。';return e?.message||'暂时无法完成操作，请稍后重试。';}
function useResource(path,loader=defaultLoader){
 const [tick,setTick]=useState(0),[state,setState]=useState({key:null,data:null,error:null,loading:false});
 const key=path?path+'|'+tick:null;
 useEffect(()=>{
   if(!path)return undefined;
   let current=true;setState({key,data:null,error:null,loading:true});
   Promise.resolve().then(()=>{if(current)return loader(path,()=>current);}).then(data=>{if(current)setState({key,data,error:null,loading:false});}).catch(error=>{if(current)setState({key,data:null,error,loading:false});});
   return()=>{current=false;};
   // The path and refresh generation identify the resource. Account and
   // selected entities key their own component, so old responses cannot render.
 },[path,key]);
 const value=!path?{data:null,error:null,loading:false}:state.key===key?state:{data:null,error:null,loading:true};
 return {...value,reload:()=>setTick(x=>x+1)};
}
function State({resource,empty,emptyText='暂无记录'}){
 if(resource.loading)return <div className="ta-state" role="status"><span className="spinner"/><b>正在加载…</b></div>;
 if(resource.error)return <div className="ta-state ta-error" role="alert"><Icon name="alert" size={20}/><b>{errorText(resource.error)}</b><button type="button" className="ta-outline" onClick={resource.reload}>重试</button></div>;
 if(empty)return <div className="ta-state"><Icon name="folder" size={23}/><b>{emptyText}</b></div>;
 return null;
}
function Status({value}){return <span className={'ta-pill ta-status-'+value}>{assignmentStatusLabel(value)}</span>;}
function Heading({title,subtitle,icon='book'}){return <div className="ta-heading"><span className="ta-heading-icon"><Icon name={icon} size={19}/></span><div><h3>{title}</h3>{subtitle?<p>{subtitle}</p>:null}</div></div>;}
function Pagination({page,total,onPage,disabled}){
 const pages=Math.max(1,Math.ceil((Number(total)||0)/50));
 return pages>1?<div className="ta-pagination"><button type="button" className="ta-outline" disabled={disabled||page<=1} onClick={()=>onPage(page-1)}>上一页</button><span>第 {page} / {pages} 页 · 共 {total} 条</span><button type="button" className="ta-outline" disabled={disabled||page>=pages} onClick={()=>onPage(page+1)}>下一页</button></div>:null;
}
function Notice({children,error=false}){return <div className={'ta-notice'+(error?' ta-notice-error':'')} role={error?'alert':'status'}><Icon name={error?'alert':'info'} size={17}/><div>{children}</div></div>;}

function DraftForm({session,access,classes,assignment,initialClassId,busy,onCancel,onSave}){
 const activeClasses=classes.filter(c=>c.status==='active');
 const editing=Boolean(assignment);
 const [classId,setClassId]=useState(String(assignment?.classId||activeClasses.find(c=>eq(c.id,initialClassId))?.id||activeClasses[0]?.id||''));
 const [context,setContext]=useState('none'),[meetingId,setMeetingId]=useState(''),[courseId,setCourseId]=useState(''),[lessonId,setLessonId]=useState('');
 const [title,setTitle]=useState(assignment?.title||''),[instructions,setInstructions]=useState(assignment?.instructions||''),[due,setDue]=useState(utcToLocalDue(assignment?.dueAt)),[error,setError]=useState('');
 const cls=activeClasses.find(c=>eq(c.id,classId));
 const meetingRes=useResource(!editing&&context==='meeting'&&cls&&access.meetings?'/api/org/meetings?class_id='+cls.id+'&state=all':null);
 const meetings=assignmentMeetings(session,cls,meetingRes.data?.data);
 const meeting=meetings.find(m=>eq(m.id,meetingId));
 const courseRes=useResource(!editing&&context==='lesson'&&access.courses?'published-course-catalog':null,(_path,current)=>loadPublishedCourses(cloudRequest,session,current));
 const courses=arr(courseRes.data),course=courses.find(c=>eq(c.id,courseId));
 const lessonRes=useResource(course?'/api/org/courses/'+course.id:null);
 const detail=lessonRes.data?.data;
 const lessons=detail&&publishedCourses([detail],session).some(c=>eq(c.id,course?.id))?publishedLessons(detail.lessons,course.id):[];
 const lesson=lessons.find(l=>eq(l.id,lessonId));
 const submit=event=>{
   event.preventDefault();if(busy)return;setError('');
   try{
     const payload=buildDraftPayload({session,cls,assignment,form:{title,instructions,due,context},meeting,course,lesson});
     void onSave(payload);
   }catch(e){setError(e.message||'请检查作业内容。');}
 };
 return <section className="ta-card ta-draft" data-testid="teacher-assignment-draft"><div className="ta-card-row"><Heading title={editing?'编辑草稿':'新建作业草稿'} subtitle="保存草稿不会通知学员；确认发布后才冻结名单并派发。" icon="edit"/><button className="ta-outline" type="button" disabled={busy} onClick={onCancel}>取消</button></div>
  <form noValidate onSubmit={submit}>
   <div className="ta-form-grid">
    <label className="ta-field">作业班级<select aria-label="作业班级" value={classId} disabled={editing||busy} onChange={e=>{setClassId(e.target.value);setMeetingId('');}}><option value="">请选择班级</option>{activeClasses.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    {editing?<div className="ta-field">关联内容<span className="ta-readonly-value">{assignment.meetingId?'关联课堂 #'+assignment.meetingId:assignment.lessonTitle||'未关联课时'}{assignment.lessonTitle&&assignment.meetingId?' · '+assignment.lessonTitle:''}</span><small>班级和课时/课堂关联在草稿创建时确定。</small></div>:<label className="ta-field">关联内容<select aria-label="关联内容" value={context} disabled={busy} onChange={e=>{setContext(e.target.value);setCourseId('');setLessonId('');setMeetingId('');}}><option value="none">不关联（可选）</option>{access.courses?<option value="lesson">关联课时</option>:null}{access.meetings?<option value="meeting">关联课堂</option>:null}</select></label>}
    {!editing&&context==='meeting'?<label className="ta-field ta-wide">关联课堂<select aria-label="关联课堂" value={meetingId} disabled={busy||meetingRes.loading||!cls} onChange={e=>setMeetingId(e.target.value)}><option value="">{meetingRes.loading?'正在读取课堂…':'请选择本班课堂'}</option>{meetings.map(m=><option key={m.id} value={m.id}>{m.title||m.lesson_title||'课堂 #'+m.id} · {m.state==='live'?'进行中':'已结束'}</option>)}</select>{meetingRes.error?<small role="alert">{errorText(meetingRes.error)} <button type="button" className="ta-text-btn" onClick={meetingRes.reload}>重试</button></small>:null}</label>:null}
    {!editing&&context==='lesson'?<><label className="ta-field">关联课程<select aria-label="关联课程" value={courseId} disabled={busy||courseRes.loading} onChange={e=>{setCourseId(e.target.value);setLessonId('');}}><option value="">{courseRes.loading?'正在读取课程…':'请选择可见课程'}</option>{courses.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select>{courseRes.error?<small role="alert">{errorText(courseRes.error)} <button type="button" className="ta-text-btn" onClick={courseRes.reload}>重试</button></small>:null}</label><label className="ta-field">关联课时<select aria-label="关联课时" value={lessonId} disabled={busy||!course||lessonRes.loading} onChange={e=>setLessonId(e.target.value)}><option value="">{lessonRes.loading?'正在读取课时…':'请选择已发布课时'}</option>{lessons.map(l=><option key={l.id} value={l.id}>{l.title}</option>)}</select>{lessonRes.error?<small role="alert">{errorText(lessonRes.error)} <button type="button" className="ta-text-btn" onClick={lessonRes.reload}>重试</button></small>:null}</label></>:null}
    <label className="ta-field ta-wide">作业标题<input aria-label="作业标题" value={title} maxLength={120} disabled={busy} onChange={e=>setTitle(e.target.value)} placeholder="例如：创作我的第一部 AI 动画"/></label>
    <label className="ta-field ta-wide">任务说明<textarea aria-label="任务说明" rows={5} value={instructions} maxLength={12000} disabled={busy} onChange={e=>setInstructions(e.target.value)} placeholder="清楚写出任务、完成要求与评价标准。"/></label>
    <label className="ta-field">截止时间（本地时间）<input aria-label="截止时间（本地时间）" type="datetime-local" step="60" value={due} disabled={busy} onChange={e=>setDue(e.target.value)}/><small>可留空；保存时转换为 UTC，超时提交标记为迟交。</small></label>
   </div>
   {error?<Notice error>{error}</Notice>:null}
   <div className="ta-actions"><button className="km-btn" type="submit" disabled={busy||!cls}><Icon name="check" size={15}/>{busy?'正在保存…':'保存草稿'}</button><button type="button" className="ta-outline" disabled={busy} onClick={onCancel}>取消</button></div>
  </form>
 </section>;
}

function Snapshot({assignment,attempt}){
 const path=submissionPath(assignment.id,attempt.id)+'/files';
 const resource=useResource(path,async p=>normalizeSubmissionFiles(await cloudRequest(p),attempt));
 const snapshot=resource.data;
 return <section data-testid="teacher-submission-files" className="ta-section ta-snapshot">
  <div className="ta-card-row"><Heading icon="file" title="提交时的固定作品版本" subtitle="仅读取这次提交的不可变版本，不使用学生当前编辑中的作品。"/><button type="button" className="ta-outline" disabled={resource.loading} onClick={resource.reload}><Icon name="refresh" size={14}/>刷新版本</button></div>
  {resource.loading||resource.error||!snapshot?<State resource={resource} empty={!snapshot} emptyText="暂无提交快照"/>:<><div className="ta-version">作品版本 {shown(snapshot.revision.number)} · 版本 #{snapshot.revision.id}</div>{snapshot.revision.note?<p className="ta-muted">{snapshot.revision.note}</p>:null}
    {snapshot.files.length?<div className="ta-files">{snapshot.files.map(file=><article key={file.path}><header><Icon name="file" size={15}/><b>{file.path}</b><span>{file.size===null?'—':file.size+' B'}</span></header>{file.text!==null?<pre>{file.text||'（空文件）'}</pre>:<p>此文件不是受支持的 UTF-8 文本、编码有误或超过安全预览大小，不会打开、执行或加载其中资源。</p>}</article>)}</div>:<p className="ta-muted">此版本没有可查看的文件。</p>}</>}
 </section>;
}
function FeedbackEditor({session,assignment,recipient,attempt,busy,onReview}){
 const [feedback,setFeedback]=useState(''),[error,setError]=useState('');
 const submit=status=>{
   if(busy)return;setError('');
   try{void onReview(attempt,buildReviewPayload(session,assignment,recipient,attempt,status,feedback));}
   catch(e){setError(e.message||'暂时无法点评此提交。');}
 };
 return <section className="ta-section"><Heading title="我的点评" subtitle="点评绑定这次提交；退回后学生可以重新提交新的版本。" icon="message"/>
  <label className="ta-field">点评内容<textarea aria-label="点评内容" value={feedback} maxLength={4000} rows={4} disabled={busy} onChange={e=>setFeedback(e.target.value)} placeholder="具体指出完成得好的地方和可以修改的内容。"/></label>
  {error?<Notice error>{error}</Notice>:null}
  <div className="ta-actions"><button className="km-btn" type="button" disabled={busy||!feedback.trim()} onClick={()=>submit('reviewed')}>提交点评</button>{assignment.status==='published'?<button className="ta-danger" type="button" disabled={busy||!feedback.trim()} onClick={()=>submit('returned')}>退回重交</button>:null}</div>
 </section>;
}
function RecipientDetail({session,access,assignment,recipient,attemptId,onAttempt,busy,onReview}){
 const attempt=recipient.submissions.find(a=>eq(a.id,attemptId))||recipient.latest;
 const canReview=Boolean(attempt&&access.review&&recipient.canReview&&recipient.latest?.id===attempt.id&&attempt.status==='submitted'&&assignment.classStatus==='active'&&['published','closed'].includes(assignment.status));
 return <section data-testid="teacher-submission-detail" className="ta-recipient-detail">
  <div className="ta-card-row"><Heading icon="users" title={recipient.studentName} subtitle={'派发时间：'+date(recipient.assignedAt)}/><Status value={recipient.status}/></div>
  {!recipient.submissions.length?<div className="ta-state"><Icon name="clock" size={21}/><b>该学员尚未提交作品</b></div>:<>
   <div data-testid="teacher-submission-history" className="ta-history"><h4>提交历史（已保存的每次版本）</h4>{recipient.submissions.map(a=><button className={'ta-attempt'+(eq(a.id,attempt?.id)?' active':'')} type="button" key={a.id} aria-label={'查看第 '+a.attemptNo+' 次提交'} aria-pressed={eq(a.id,attempt?.id)} disabled={busy} onClick={()=>onAttempt(a.id)}><div><b>第 {a.attemptNo} 次提交</b><small>{date(a.submittedAt)} · {a.workTitle}</small></div><Status value={a.status}/>{a.late?<span className="ta-late">迟交</span>:null}</button>)}</div>
   {attempt?<div className="ta-attempt-info" key={attempt.id+':'+attempt.revision}>
    <div className="ta-card-row"><div><div className="ta-muted">第 {attempt.attemptNo} 次提交 · 固定版本 #{attempt.workRevisionId}</div><h3>{attempt.workTitle}</h3></div><Status value={attempt.status}/></div>
    {attempt.note?<p className="ta-plain"><b>学员说明：</b>{attempt.note}</p>:null}
    {attempt.late?<Notice>该次提交时间晚于作业截止时间。</Notice>:null}
    {attempt.feedback?<div className="ta-feedback"><b>历史点评 · {date(attempt.reviewedAt)}</b><p>{attempt.feedback}</p></div>:null}
    <Snapshot key={'snapshot:'+attempt.id+':'+attempt.workRevisionId} assignment={assignment} attempt={attempt}/>
    {canReview?<FeedbackEditor key={'feedback:'+attempt.id+':'+attempt.revision} session={session} assignment={assignment} recipient={recipient} attempt={attempt} busy={busy} onReview={onReview}/>:<p className="ta-muted"><Icon name="lock" size={13}/>此历史提交或当前状态仅可查看。</p>}
   </div>:null}
  </>}
 </section>;
}
function SubmissionsPane({session,access,assignment,page,onPage,selection,onSelection,busy,onReview}){
 const resource=useResource(submissionsPath(assignment.id,page));
 const rows=arr(resource.data?.data).map(r=>normalizeRecipient(assignment,r)).filter(Boolean);
 const recipient=selection?.assignmentId===assignment.id?rows.find(r=>eq(r.id,selection.recipientId)):null;
 const select=r=>onSelection({assignmentId:assignment.id,recipientId:r.id,attemptId:r.latest?.id??null});
 return <section className="ta-card ta-submissions" data-testid="teacher-assignment-submissions">
  <div className="ta-card-row"><Heading title="作业派发与提交情况" subtitle="以发布时冻结的学员名单为准，保留每次提交记录。" icon="users"/><button type="button" className="ta-outline" disabled={busy||resource.loading} onClick={resource.reload}><Icon name="refresh" size={14}/>刷新提交</button></div>
  {resource.loading||resource.error||!rows.length?<State resource={resource} empty={!rows.length} emptyText="暂无派发学员记录"/>:<div className="ta-table-scroll"><table className="ta-table" aria-label="作业提交名单"><thead><tr><th>姓名</th><th>当前状态</th><th>最近提交</th><th>提交次数</th><th>操作</th></tr></thead><tbody>{rows.map(r=><tr key={r.id} className={eq(recipient?.id,r.id)?'ta-row-active':''}><td><b>{r.studentName}</b></td><td><Status value={r.status}/>{r.latest?.late?<span className="ta-late">迟交</span>:null}</td><td>{date(r.latest?.submittedAt)}</td><td>{r.submissions.length}</td><td><button className="ta-outline" type="button" disabled={busy} aria-label={'查看提交 '+r.studentName} onClick={()=>select(r)}><Icon name="eye" size={14}/>查看</button></td></tr>)}</tbody></table></div>}
  <Pagination page={page} total={resource.data?.total} disabled={busy||resource.loading} onPage={p=>{onSelection(null);onPage(p);}}/>
  {recipient?<RecipientDetail key={recipient.id} session={session} access={access} assignment={assignment} recipient={recipient} attemptId={selection?.attemptId} onAttempt={attemptId=>onSelection({...selection,attemptId})} busy={busy} onReview={(attempt,payload)=>onReview(attempt,payload,resource.reload)}/>:null}
 </section>;
}
function AssignmentDetail({session,access,assignment,busy,onEdit,onTransition,subPage,onSubPage,selection,onSelection,onReview}){
 const [confirmation,setConfirmation]=useState(null);
 const actionable=access.manage&&assignment.classStatus==='active';
 const action=assignment.status==='draft'?'publish':assignment.status==='published'?'close':null;
 const confirmed=()=>{
  if(busy||!confirmation||confirmation.id!==assignment.id||confirmation.revision!==assignment.revision||confirmation.action!==action)return;
  setConfirmation(null);void onTransition(action);
 };
 return <><section className="ta-card" data-testid="teacher-assignment-information">
  <div className="ta-card-row"><div><div className="ta-kicker-text">作业详情 · #{assignment.id}</div><h2 className="ta-detail-title">{assignment.title}</h2><p className="ta-muted">{assignment.className}{assignment.lessonTitle?' · '+assignment.lessonTitle:''}{assignment.meetingId?' · 课堂 #'+assignment.meetingId:''}</p></div><Status value={assignment.status}/></div>
  <div className="ta-details-grid"><div><span>截止时间（本地）</span><b>{assignment.dueAt?date(assignment.dueAt):'不限时'}</b></div><div><span>发布于</span><b>{date(assignment.publishedAt)}</b></div><div><span>关闭于</span><b>{date(assignment.closedAt)}</b></div></div>
  <div className="ta-section"><h4>任务说明</h4><p className="ta-plain">{assignment.instructions}</p></div>
  {assignment.classStatus!=='active'?<Notice>班级已归档，作业及提交历史仅供查看，不能修改、发布、关闭或点评。</Notice>:null}
  {actionable&&action?<div className="ta-actions">{assignment.status==='draft'?<button className="ta-outline" type="button" disabled={busy} onClick={onEdit}><Icon name="edit" size={14}/>编辑草稿</button>:null}<button className={action==='publish'?'km-btn':'ta-danger'} type="button" disabled={busy} onClick={()=>setConfirmation({id:assignment.id,revision:assignment.revision,action})}>{action==='publish'?'发布作业':'关闭作业'}</button></div>:null}
  {confirmation&&confirmation.id===assignment.id&&confirmation.revision===assignment.revision?<div className="ta-confirm" role="alertdialog" aria-modal="false" aria-label={confirmation.action==='publish'?'确认发布作业':'确认关闭作业'}>
    <b>{confirmation.action==='publish'?'确认发布并冻结派发名单？':'确认关闭此作业？'}</b><p>{confirmation.action==='publish'?'服务器将按发布这一刻的有效班级学生名单冻结并派发作业。发布后不能再修改草稿内容，后续班级变化不会自动改写这次派发。':'关闭后学员不能再提交或重新提交，已交作品和历史记录会保留，待点评提交仍可评分但不能退回。'}</p><div className="ta-actions"><button type="button" className={confirmation.action==='publish'?'km-btn':'ta-danger'} disabled={busy} onClick={confirmed}>{confirmation.action==='publish'?'确认发布':'确认关闭'}</button><button type="button" className="ta-outline" disabled={busy} onClick={()=>setConfirmation(null)}>取消</button></div>
  </div>:null}
  {assignment.status!=='draft'?<div className="ta-counts">{[['assigned','已下发'],['pending','待交'],['submitted','已交'],['returned','退回'],['reviewed','已点评']].map(([k,label])=><div key={k}><span>{label}</span><b data-testid={'teacher-assignment-count-'+k}>{shown(assignment.counts[k])}</b></div>)}</div>:<p className="ta-muted">草稿尚未向学生派发，不会提前创建待交记录。</p>}
 </section>
 {assignment.status!=='draft'?<SubmissionsPane key={assignment.id} session={session} access={access} assignment={assignment} page={subPage} onPage={onSubPage} selection={selection} onSelection={onSelection} busy={busy} onReview={onReview}/>:null}
 </>;
}

function TeacherAssignmentsInner({session,access}){
 const classesResource=useResource('/api/org/classes?status=all');
 const classes=assignmentClasses(session,classesResource.data?.data);
 const [classFilter,setClassFilter]=useState('all'),[statusFilter,setStatusFilter]=useState('all'),[page,setPage]=useState(1),[selectedId,setSelectedId]=useState(null);
 const [formMode,setFormMode]=useState(''),[busy,setBusy]=useState(''),[notice,setNotice]=useState(null),[subPage,setSubPage]=useState(1),[selection,setSelection]=useState(null);
 const lock=useRef(null);
 useEffect(()=>{const value=newOperationLock();lock.current=value;return()=>{value.dispose();if(lock.current===value)lock.current=null;};},[]);
 const listResource=useResource(!classesResource.loading&&!classesResource.error&&classes.length&&(!classFilter||classFilter==='all'||classes.some(c=>eq(c.id,classFilter)))?assignmentListPath({classId:classFilter,status:statusFilter,page}):null);
 const assignments=arr(listResource.data?.data).map(a=>normalizeAssignment(session,classes,a)).filter(Boolean);
 const selected=assignments.find(a=>eq(a.id,selectedId))||assignments[0]||null;
 const detailResource=useResource(selected?assignmentDetailPath(selected.id):null);
 const detail=normalizeAssignment(session,classes,detailResource.data?.data);
 const current=detail&&eq(detail.id,selected?.id)?detail:null;
 const hasActive=classes.some(c=>c.status==='active');
 const changeFilter=(set,value)=>{set(value);setPage(1);setSelectedId(null);setSelection(null);setSubPage(1);setFormMode('');setNotice(null);};
 const choose=a=>{setSelectedId(a.id);setFormMode('');setSelection(null);setSubPage(1);setNotice(null);};
 const refresh=()=>{classesResource.reload();listResource.reload();detailResource.reload();};
 const refreshRecords=()=>{listResource.reload();detailResource.reload();};
 async function mutate(kind,request,onSuccess){
   const guard=lock.current,ticket=guard?.begin();if(!ticket)return;
   setBusy(kind);setNotice(null);
   try{
     const response=await request();
     if(!guard.isCurrent(ticket))return;
     onSuccess(response);
   }catch(e){
     if(!guard.isCurrent(ticket))return;
     setNotice({error:true,text:errorText(e)});
     if([401,403,404,409].includes(e?.status)){setFormMode('');refresh();}
   }finally{if(guard.isCurrent(ticket)){guard.finish(ticket);setBusy('');}}
 }
 function saveDraft(payload){
  const editing=formMode==='edit',target=current;
  if(!access.manage||editing&&!target)return;
  return mutate('draft',()=>cloudRequest(editing?assignmentDetailPath(target.id):ASSIGNMENTS,{method:editing?'PUT':'POST',body:payload}),reply=>{
    const a=normalizeAssignment(session,classes,reply?.data);
    if(!a)throw new Error('未能确认保存后的作业，请刷新列表。');
    setSelectedId(a.id);setFormMode('');setNotice({text:'草稿已保存。'});
    if(!editing){setClassFilter(String(a.classId));setStatusFilter('all');setPage(1);setSelection(null);setSubPage(1);}
    refreshRecords();
  });
 }
 function transition(action){
  if(!current)return;
  let payload;try{payload=buildAssignmentTransition(session,current,action);}catch(e){setNotice({error:true,text:e.message});return;}
  return mutate(action,()=>cloudRequest(assignmentDetailPath(current.id)+'/'+action,{method:'POST',body:payload}),reply=>{
    if(!normalizeAssignment(session,classes,reply?.data))throw new Error('操作结果未确认，请刷新列表。');
    setStatusFilter('all');setSelectedId(current.id);setPage(1);setNotice({text:action==='publish'?'作业已发布，派发名单已冻结。':'作业已关闭，历史记录已保留。'});refreshRecords();
  });
 }
 function review(attempt,payload,reload){
  if(!current||!access.review)return;
  return mutate('review',()=>cloudRequest(submissionPath(current.id,attempt.id)+'/review',{method:'PUT',body:payload}),reply=>{
    if(!eq(reply?.data?.id,attempt.id))throw new Error('未能确认点评结果，请刷新提交。');
    setNotice({text:payload.status==='returned'?'已退回学员重交。':'点评已保存。'});reload();refreshRecords();
  });
 }
 return <div className="page-scroll teacher-assignments" data-testid="teacher-assignments">
  <header className="ta-hero"><div><div className="ta-kicker"><Icon name="book" size={16}/> KAKA TEACHER · 作业管理</div><h2>布置任务，关注每一份创作</h2><p>从草稿、发布到作品点评，保留每个学员的提交版本与反馈历史。</p></div><button type="button" className="ta-hero-btn" aria-label="刷新作业" disabled={Boolean(busy)||classesResource.loading||listResource.loading} onClick={refresh}><Icon name="refresh" size={16}/>刷新作业</button></header>
  <div className="ta-card ta-toolbar"><div className="ta-filters"><label>班级<select aria-label="作业班级筛选" value={classFilter} disabled={Boolean(busy)||classesResource.loading} onChange={e=>changeFilter(setClassFilter,e.target.value)}><option value="all">全部任教班级</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}{c.status==='archived'?'（已归档）':''}</option>)}</select></label><label>状态<select aria-label="作业状态筛选" value={statusFilter} disabled={Boolean(busy)} onChange={e=>changeFilter(setStatusFilter,e.target.value)}>{[['all','全部'],['draft','草稿'],['published','已下发'],['closed','已关闭']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label></div>
    {access.manage?<button type="button" className="km-btn" disabled={!hasActive||Boolean(busy)} onClick={()=>{setFormMode('create');setNotice(null);}}><Icon name="plus" size={15}/>新建作业</button>:<span className="ta-muted"><Icon name="lock" size={13}/>当前仅有作业查看权限</span>}
  </div>
  {notice?<Notice error={notice.error}>{notice.text}</Notice>:null}
  {classesResource.loading||classesResource.error||!classes.length?<State resource={classesResource} empty={!classes.length} emptyText="暂无本人负责的班级"/>:null}
  {formMode==='create'?<DraftForm key="create" session={session} access={access} classes={classes} initialClassId={classFilter} busy={Boolean(busy)} onCancel={()=>setFormMode('')} onSave={saveDraft}/>:formMode==='edit'&&current?<DraftForm key={'edit:'+current.id+':'+current.revision} session={session} access={access} classes={classes} assignment={current} busy={Boolean(busy)} onCancel={()=>setFormMode('')} onSave={saveDraft}/>:null}
  {classes.length?<div className="ta-split"><aside className="ta-card ta-list" data-testid="teacher-assignment-list"><Heading title="我的作业" subtitle="仅展示本人任教班级作业。" icon="folder"/>
    {listResource.loading||listResource.error||!assignments.length?<State resource={listResource} empty={!assignments.length} emptyText="暂无匹配的作业"/>:<div className="ta-choice-list">{assignments.map(a=><button type="button" className={'ta-choice'+(eq(a.id,selected?.id)?' active':'')} key={a.id} aria-label={'查看作业 '+a.title} aria-pressed={eq(a.id,selected?.id)} disabled={Boolean(busy)} onClick={()=>choose(a)}><div><b>{a.title}</b><span>{a.className}{a.dueAt?' · 截止 '+date(a.dueAt):''}</span></div><Status value={a.status}/></button>)}</div>}
    <Pagination page={page} total={listResource.data?.total} disabled={Boolean(busy)||listResource.loading} onPage={p=>{setPage(p);setSelectedId(null);setSelection(null);setSubPage(1);setFormMode('');}}/>
   </aside><div className="ta-detail-column" data-testid="teacher-assignment-detail">
    {!selected?<div className="ta-card"><State resource={{loading:false,error:null}} empty emptyText="选择作业查看详情"/></div>:detailResource.loading||detailResource.error||!current?<div className="ta-card"><State resource={detailResource} empty={!current} emptyText="当前作业不可查看"/></div>:
     <AssignmentDetail key={current.id+':'+current.revision} session={session} access={access} assignment={current} busy={Boolean(busy)||Boolean(formMode)} onEdit={()=>setFormMode('edit')} onTransition={transition} subPage={subPage} onSubPage={setSubPage} selection={selection} onSelection={setSelection} onReview={review}/>}
   </div></div>:null}
 </div>;
}
export default function TeacherAssignments({session,notify}){
 const access=teacherAssignmentAccess(session);
 if(!access.read)return <div className="page-scroll teacher-assignments" data-testid="teacher-assignments"><div className="ta-card"><Notice error>当前账号没有教师作业管理权限。</Notice></div></div>;
 return <TeacherAssignmentsInner key={teacherAssignmentSessionKey(session)} session={session} access={access} notify={notify}/>;
}
