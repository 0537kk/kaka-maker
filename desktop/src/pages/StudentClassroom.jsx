import {brand} from '../brand.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {cloudRequest} from '../cloud.js';
import {createStudentClassroomFlow,initialStudentClassroomState,studentClassroomAccess,studentClassroomSessionKey} from './student-classroom.mjs';
import './StudentClassroom.css';
import CourseAssetFiles from './CourseAssetFiles.jsx';
import {hasCourseFile} from './course-assets.mjs';

const POLL_MS=8000;
function Heading({icon,title,description}){
 return <header className="sc-section-heading"><span className="sc-heading-icon"><Icon name={icon} size={21}/></span><div><h3>{title}</h3>{description?<p>{description}</p>:null}</div></header>;
}
function ClassroomUsage({usage}){
 return <section className="sc-card" data-testid="student-classroom-usage">
  <Heading icon="sparkles" title="我的 AI 次数" description="只显示服务器统计的本人本课堂用量。"/>
  {usage?<><div className="sc-usage-grid">
   <div><span>已用次数</span><b data-testid="student-ai-used">{usage.used}</b></div>
   <div><span>课堂限额</span><b data-testid="student-ai-cap">{usage.cap}</b></div>
   <div className={usage.remaining===0?'sc-usage-empty':'sc-usage-remaining'}><span>剩余次数</span><b data-testid="student-ai-remaining">{usage.remaining}</b></div>
  </div><div className="sc-progress" role="progressbar" aria-label="课堂 AI 已用次数" aria-valuemin={0} aria-valuemax={Math.max(1,usage.cap)} aria-valuenow={Math.min(usage.used,Math.max(1,usage.cap))}><div style={{width:Math.min(100,usage.cap?usage.used/usage.cap*100:100)+'%'}}/></div>
   <p className="sc-muted">{usage.remaining===0?'本节课 AI 次数已用完。仍可查看课件、记录创意；是否增加次数请询问老师。':'老师调整限额或你使用 AI 后，次数会自动更新。'}</p></>:<p className="sc-muted">暂时无法读取本人 AI 次数，请刷新课堂。</p>}
 </section>;
}
function LessonMaterials({current,session}){
 return <section className="sc-card" data-testid="student-lesson-materials">
  <Heading icon="book" title="今天学什么" description={current.courseTitle}/>
  <h4 className="sc-lesson-title">{current.lessonTitle}</h4>
  {current.minutes!==null?<span className="sc-muted">建议课时：{current.minutes} 分钟</span>:null}
  {current.lessonSummary?<p className="sc-lesson-summary">{current.lessonSummary}</p>:null}
  <div className="sc-section-divider"/>
  <h4 className="sc-small-title">课堂材料</h4>
  {current.assets.length?<div className="sc-materials">{current.assets.map(a=><article className="sc-material" key={a.id}>
    <div className="sc-material-head"><Icon name="file" size={16}/><b>{a.title}</b>{a.group?<span>{a.group}</span>:null}</div>
    {hasCourseFile(a)?<CourseAssetFiles asset={a} session={session} meetingId={current.meetingId}/>:<>{a.content?<pre>{a.content}</pre>:null}
    {a.hasExternalMaterial?<p className="sc-muted"><Icon name="shield" size={13}/>此素材含外部资源，请在老师指导下查看；这里不会自动打开链接。</p>:null}
    {!a.content&&!a.hasExternalMaterial?<p className="sc-muted">这份素材暂无文字内容。</p>:null}</>}
  </article>)}</div>:<p className="sc-muted">老师还没有为本课时添加材料。</p>}
 </section>;
}
function SharedPrompts({current,selected,canCreate,disabled,onSelect}){
 return <section className="sc-card" data-testid="student-shared-prompts">
  <Heading icon="message" title="课堂共享提示词" description="老师提供的灵感起点。可以先自己读一读，再选择是否用作新作品的草稿。"/>
  {current.prompts.length?<div className="sc-prompt-list">{current.prompts.map(p=>{
   const active=selected?.key===p.key;
   return <article key={p.key} className={'sc-prompt'+(active?' sc-prompt-selected':'')}>
    <div className="sc-prompt-head"><div><span className="sc-label">{p.source==='personal'?'老师共享':'课程模板'}</span><h4>{p.title}</h4></div>
    {canCreate?<button className="sc-outline" type="button" aria-label={'选择提示词 '+p.title} aria-pressed={active} disabled={disabled} onClick={()=>onSelect(p)}><Icon name={active?'check':'plus'} size={15}/>{active?'已选择':'选择提示词'}</button>:null}</div>
    {p.summary?<p className="sc-muted">{p.summary}</p>:null}<pre>{p.body}</pre>
   </article>;
  })}</div>:<div className="sc-empty-inline"><Icon name="message" size={22}/><p>本节课暂无共享提示词，你也可以从自己的点子开始。</p></div>}
 </section>;
}
function StudentClassroomInner({session,access,onCreateClassroomWork}){
 const [state,setState]=useState(initialStudentClassroomState);
 const [joinCode,setJoinCode]=useState('');
 const flowRef=useRef(null),createRef=useRef(onCreateClassroomWork);createRef.current=onCreateClassroomWork;
 useEffect(()=>{
   const flow=createStudentClassroomFlow({session,request:cloudRequest,onChange:setState,createWork:payload=>{
     if(typeof createRef.current!=='function')throw new Error('当前无法创建课堂作品');
     return createRef.current(payload);
   }});
   flowRef.current=flow;void flow.refresh();
   const refresh=()=>{void flow.refresh();};
   const onVisible=()=>{if(document.visibilityState==='visible')refresh();};
   const timer=window.setInterval(refresh,POLL_MS);
   window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',onVisible);
   return()=>{window.clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',onVisible);flow.dispose();if(flowRef.current===flow)flowRef.current=null;};
   // This component is keyed by verified session identity and capabilities.
 },[]);
 const awaiting=state.refreshing||Boolean(state.busy);
 const current=state.phase==='live'?state.current:null;
 const canCreate=access.create&&typeof onCreateClassroomWork==='function';
 const submit=async event=>{
   event.preventDefault();const flow=flowRef.current;
   if(flow&&await flow.join(joinCode)&&flowRef.current===flow)setJoinCode('');
 };
 return <div className="page-scroll student-classroom" data-testid="student-classroom">
  <header className="sc-hero"><div><div className="sc-kicker"><Icon name="rocket" size={15}/> {brand.name_en} · 我的课堂</div><h2>{session.user.name||'小创客'}，准备好上课了吗？</h2><p>加入老师的课堂，看看今天的任务，用自己的创意完成新作品。</p></div><button className="sc-hero-btn" type="button" aria-label="刷新课堂" disabled={awaiting} onClick={()=>void flowRef.current?.refresh()}><Icon name="refresh" size={16}/>{state.refreshing?'正在刷新…':'刷新课堂'}</button></header>
  {access.join?<section className="sc-card sc-join-card" data-testid="student-classroom-join">
    <Heading icon="users" title={current?'加入另一课堂':'加入课堂'} description="请向任课老师获取 6 位课堂码。课堂由服务器确认，分享课堂码不会自动授予其他同学权限。"/>
    <form className="sc-join-form" noValidate onSubmit={submit}><label htmlFor="student-classroom-code">课堂码</label><input id="student-classroom-code" aria-label="课堂码" type="text" inputMode="numeric" autoComplete="off" maxLength={6} placeholder="例如 123456" disabled={awaiting} value={joinCode} onChange={e=>setJoinCode(e.target.value)}/><button className="km-btn" type="submit" disabled={awaiting||!flowRef.current}><Icon name="arrowRight" size={15}/>{state.busy==='join'?'正在加入…':'加入课堂'}</button></form>
  </section>:<div className="sc-notice"><Icon name="shield" size={19}/><div><b>课堂专用会话</b><p>系统已按老师交接的权限读取对应课堂，不能使用课堂码切换到其他课堂。</p></div></div>}
  {state.actionError?<div className="sc-notice sc-notice-error" role="alert"><Icon name="alert" size={18}/><span>{state.actionError}</span></div>:null}
  {current?<section className="sc-live" data-testid="student-current-classroom">
    <section className="sc-current-card"><div className="sc-current-top"><span className="sc-pill-live"><span/> 课堂进行中</span><span className="sc-current-sync"><Icon name="cloud" size={15}/>{state.refreshing?'正在同步':'自动同步'}</span></div><h3>{current.title}</h3>
      <div className="sc-current-meta"><span><Icon name="users" size={16}/>班级：{current.className}</span><span><Icon name="book" size={16}/>老师：{current.teacherName}</span></div>
    </section>
    <div className="sc-columns"><div className="sc-main-column"><LessonMaterials key={current.meetingId} current={current} session={session}/><SharedPrompts current={current} selected={state.selected} canCreate={canCreate} disabled={awaiting} onSelect={p=>flowRef.current?.selectPrompt(p)}/></div>
     <aside className="sc-side-column"><ClassroomUsage usage={current.usage}/>
      <section className="sc-card sc-create-card">
        <Heading icon="wand" title="动手创作" description="新建作品，只在这节课内创作。"/>
        {canCreate?<><div className="sc-draft-preview">{state.selected?<><div className="sc-card-row"><b>草稿：{state.selected.title}</b><button type="button" className="sc-text-btn" disabled={awaiting} onClick={()=>flowRef.current?.selectPrompt(null)}>取消选择</button></div><p>{state.selected.body}</p></>:<p>你还没有选择提示词。可以从空白开始，也可以使用老师提供的灵感。</p>}</div>
         <button type="button" className="km-btn sc-create-btn" aria-label="开始课堂创作" disabled={awaiting} onClick={()=>void flowRef.current?.create()}><Icon name="plus" size={17}/>{state.busy==='create'?'正在创建…':'开始课堂创作'}</button>
         <p className="sc-muted">创建的是一份新的课堂作品；提示词仅进入编辑草稿，不会自动发送给 AI，也不会将已有作品关联到课堂。</p></>:<div className="sc-notice"><Icon name="lock" size={15}/><span>当前账号只能查看课堂，暂不能创建课堂作品。</span></div>}
      </section>
     </aside></div>
   </section>:state.phase==='loading'?<div className="sc-card sc-state" role="status"><span className="spinner"/><h3>正在读取课堂…</h3><p>正在向服务器确认你的课堂状态。</p></div>:state.phase==='error'?<div className="sc-card sc-state sc-error-state" role="alert"><Icon name="alert" size={30}/><h3>暂时无法读取课堂</h3><p>{state.error}</p><button type="button" className="sc-outline" disabled={awaiting} onClick={()=>void flowRef.current?.refresh()}><Icon name="refresh" size={15}/>重试</button></div>:<div className="sc-card sc-state"><Icon name="book" size={35}/><h3>{state.seenLive?'课堂已结束或当前已无法进入':'当前没有进行中的课堂'}</h3><p>{access.join?'等待老师开课后输入课堂码，或刷新查看已加入的课堂。':'请联系老师，或正常登录后加入新的课堂。'}</p></div>}
 </div>;
}
export default function StudentClassroom({session,notify,onCreateClassroomWork}){
 const access=studentClassroomAccess(session);
 if(!access.read)return <div className="page-scroll student-classroom" data-testid="student-classroom"><div className="sc-card sc-state" role="alert"><Icon name="lock" size={30}/><h3>当前账号没有学生课堂权限</h3><p>请使用启用的学生账号登录或联系机构管理员。</p></div></div>;
 return <StudentClassroomInner key={studentClassroomSessionKey(session)} session={session} access={access} notify={notify} onCreateClassroomWork={onCreateClassroomWork}/>;
}
