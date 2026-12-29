
import React, {useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {cloudRequest} from '../cloud.js';
import {classroomAccess,activeClasses,publishedCourses,publishedLessons,lessonSelection,buildStartPayload,buildCapPayload,normalizeMeeting,normalizeAttendance,openClassroom,loadPublishedCourses} from './teacher-classroom.mjs';
import './TeacherClassroom.css';

const asList=x=>Array.isArray(x)?x:[];
const fmt=x=>x?String(x).replace('T',' ').replace(/Z$/,'').slice(0,16):'—';
const num=x=>x==null?'—':x;
const message=e=>e?.message||'请求没有成功，请稍后重试';
const ordered=rows=>[...rows].sort((a,b)=>(a.state==='live'?0:1)-(b.state==='live'?0:1)||b.id-a.id);

function Field({label,children,hint}) {
  return <label className="tc-field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;
}
function Notice({children,error=false}) {
  return <div className={`tc-notice ${error?'error':''}`} role={error?'alert':'status'}><Icon name={error?'alert':'info'} size={16}/><span>{children}</span></div>;
}

export default function TeacherClassroom({session,notify,initialSelection}) {
  const access=classroomAccess(session);
  const identity=`${session?.epoch??''}:${session?.org?.id??''}:${session?.user?.id??''}:${access.read}:${access.manage}`;
  const initial=lessonSelection(initialSelection);
  const identityRef=useRef(identity);identityRef.current=identity;
  const mounted=useRef(true),catalogSeq=useRef(0),lessonSeq=useRef(0),meetingSeq=useRef(0),attendanceSeq=useRef(0);
  const busyRef=useRef(null),selectedRef=useRef(initial.meetingId),capDirtyRef=useRef(false),capRevisionRef=useRef(null);
  const attendancePending=useRef(false);
  const [classes,setClasses]=useState([]),[courses,setCourses]=useState([]),[lessons,setLessons]=useState([]);
  const [classId,setClassId]=useState(initial.classId),[courseId,setCourseId]=useState(initial.courseId),[lessonId,setLessonId]=useState(initial.lessonId);
  const [titleDraft,setTitleDraft]=useState(null),[cap,setCap]=useState('5');
  const [catalogLoading,setCatalogLoading]=useState(true),[catalogError,setCatalogError]=useState(''),[catalogTick,setCatalogTick]=useState(0);
  const [lessonLoading,setLessonLoading]=useState(false),[lessonError,setLessonError]=useState('');
  const [meetings,setMeetings]=useState([]),[meetingLoading,setMeetingLoading]=useState(true),[meetingError,setMeetingError]=useState('');
  const [selectedId,setSelectedId]=useState(initial.meetingId),[historyFilter,setHistoryFilter]=useState('all');
  const [attendance,setAttendance]=useState(null),[attendanceLoading,setAttendanceLoading]=useState(false),[attendanceError,setAttendanceError]=useState('');
  const [capDraft,setCapDraft]=useState(''),[busy,setBusy]=useState(''),[actionError,setActionError]=useState('');
  const selectedClass=classes.find(x=>String(x.id)===classId);
  const selectedCourse=courses.find(x=>String(x.id)===courseId);
  const selectedLesson=lessons.find(x=>String(x.id)===lessonId&&String(x.series_id)===courseId);
  const defaultTitle=selectedClass&&selectedLesson?`${selectedClass.name} · ${selectedLesson.title}`:'';
  const title=titleDraft??defaultTitle;
  const existingLive=meetings.find(x=>x.state==='live'&&String(x.class_id)===classId);
  const selectedMeeting=meetings.find(x=>String(x.id)===selectedId);
  const actualAttendance=attendance&&String(attendance.meeting_id)===selectedId?attendance:null;
  const live=selectedMeeting?.state==='live'&&(!actualAttendance||actualAttendance.state==='live');
  const identityCurrent=key=>mounted.current&&identityRef.current===key;

  useEffect(()=>{
    mounted.current=true;
    return()=>{mounted.current=false;catalogSeq.current++;lessonSeq.current++;meetingSeq.current++;attendanceSeq.current++;busyRef.current=null;};
  },[]);
  useEffect(()=>{
    // 切换到新账号时，任何旧课堂、错误和请求结果均不可重新进入页面。
    setClasses([]);setCourses([]);setLessons([]);setMeetings([]);setAttendance(null);
    setCatalogError('');setLessonError('');setMeetingError('');setAttendanceError('');setActionError('');
    setBusy('');busyRef.current=null;capDirtyRef.current=false;capRevisionRef.current=null;
    setClassId(initial.classId);setCourseId(initial.courseId);setLessonId(initial.lessonId);
    selectedRef.current=initial.meetingId;setSelectedId(initial.meetingId);setTitleDraft(null);setCap('5');setCapDraft('');
  },[identity]);
  useEffect(()=>{
    if(initial.classId){setClassId(initial.classId);setTitleDraft(null);}
    if(initial.courseId){setCourseId(initial.courseId);setTitleDraft(null);}
    if(initial.lessonId){setLessonId(initial.lessonId);setTitleDraft(null);}
    if(initial.meetingId)chooseMeeting(initial.meetingId);
    // 只有外部选择实际变化才覆盖老师当前选择
  },[initial.classId,initial.courseId,initial.lessonId,initial.meetingId]);

  useEffect(()=>{
    const seq=++catalogSeq.current,key=identity;
    if(!access.read){setCatalogLoading(false);return undefined;}
    const current=()=>identityCurrent(key)&&catalogSeq.current===seq;
    setCatalogLoading(true);setCatalogError('');
    Promise.allSettled([
      cloudRequest('/api/org/classes?status=active'),
      loadPublishedCourses(cloudRequest,session,current),
    ]).then(([c,r])=>{
      if(!current())return;
      let errors=[];
      if(c.status==='fulfilled'&&Array.isArray(c.value?.data)){
        const next=activeClasses(c.value.data,session);
        setClasses(next);
        setClassId(prev=>next.some(x=>String(x.id)===prev)?prev:String(next[0]?.id||''));
      }else{setClasses([]);setClassId('');errors.push('班级：'+(c.status==='rejected'?message(c.reason):'列表返回格式不正确'));}
      if(r.status==='fulfilled'){
        setCourses(r.value);setCourseId(prev=>r.value.some(x=>String(x.id)===prev)?prev:String(r.value[0]?.id||''));
      }else{setCourses([]);setCourseId('');errors.push('课程：'+message(r.reason));}
      setCatalogError(errors.join('；'));
    }).finally(()=>{if(current())setCatalogLoading(false);});
    return()=>{catalogSeq.current++;};
  },[identity,access.read,catalogTick]);

  useEffect(()=>{
    const seq=++lessonSeq.current,key=identity;
    setLessons([]);setLessonError('');
    if(!access.read||!selectedCourse){setLessonLoading(false);return undefined;}
    const current=()=>identityCurrent(key)&&lessonSeq.current===seq;
    setLessonLoading(true);
    cloudRequest('/api/org/courses/'+encodeURIComponent(courseId)).then(r=>{
      if(!current())return;
      if(!publishedCourses([r?.data].filter(Boolean),session).length||String(r.data.id)!==courseId)throw new Error('当前课程已不可见或未发布，请刷新课程目录');
      const next=publishedLessons(r.data.lessons,selectedCourse.id);
      setLessons(next);setLessonId(prev=>next.some(x=>String(x.id)===prev)?prev:String(next[0]?.id||''));
    }).catch(e=>{if(current()){setLessons([]);setLessonId('');setLessonError(message(e));}})
      .finally(()=>{if(current())setLessonLoading(false);});
    return()=>{lessonSeq.current++;};
  },[identity,access.read,courseId,selectedCourse?.id,catalogTick]);

  function chooseMeeting(id) {
    const next=String(id||'');
    if(selectedRef.current===next)return;
    selectedRef.current=next;attendanceSeq.current++;attendancePending.current=false;capDirtyRef.current=false;capRevisionRef.current=null;
    setSelectedId(next);setAttendance(null);setAttendanceError('');setCapDraft('');setActionError('');
  }
  function mergeMeeting(meeting) {
    if(!meeting)return;
    setMeetings(old=>ordered([meeting,...old.filter(x=>x.id!==meeting.id)]));
  }
  async function refreshMeetings(preferred=null) {
    if(!access.read)return;
    const seq=++meetingSeq.current,key=identity;
    const current=()=>identityCurrent(key)&&meetingSeq.current===seq;
    setMeetingLoading(true);setMeetingError('');
    try{
      const r=await cloudRequest('/api/org/meetings?state=all');
      if(!current())return;
      if(!Array.isArray(r?.data))throw new Error('课堂列表返回格式不正确');
      const rows=ordered(r.data.map(normalizeMeeting).filter(Boolean));
      setMeetings(rows);
      const desired=String(preferred||selectedRef.current||initial.meetingId||'');
      const next=rows.find(x=>String(x.id)===desired)||rows[0];
      if(!next)chooseMeeting('');
      else chooseMeeting(next.id);
    }catch(e){
      if(current()){setMeetingError(message(e));}
    }finally{if(current())setMeetingLoading(false);}
  }
  useEffect(()=>{
    if(access.read)refreshMeetings(initial.meetingId);
    else setMeetingLoading(false);
    return()=>{meetingSeq.current++;};
  },[identity,access.read]);

  async function refreshAttendance(id,resetDraft=false,auto=false) {
    if(!access.read||!id||String(id)!==selectedRef.current||(auto&&attendancePending.current))return;
    const key=identity,seq=++attendanceSeq.current;
    const current=()=>identityCurrent(key)&&seq===attendanceSeq.current&&selectedRef.current===String(id);
    attendancePending.current=true;setAttendanceLoading(true);setAttendanceError('');
    try{
      const r=await cloudRequest('/api/org/meetings/'+encodeURIComponent(id)+'/attendance');
      if(!current())return;
      const a=normalizeAttendance(r?.data);
      if(!a||String(a.meeting_id)!==String(id))throw new Error('签到信息格式不正确，请刷新课堂');
      setAttendance(a);
      setMeetings(old=>old.map(m=>m.id===a.meeting_id?{...m,state:a.state,revision:a.revision,cap_per_student:a.cap_per_student,join_code:a.state==='live'?m.join_code:''}:m));
      if(resetDraft||!capDirtyRef.current){capDirtyRef.current=false;capRevisionRef.current=null;setCapDraft(a.cap_per_student==null?'':String(a.cap_per_student));}
    }catch(e){
      if(current()){setAttendance(null);setAttendanceError(message(e));}
    }finally{if(current()){attendancePending.current=false;setAttendanceLoading(false);}}
  }
  useEffect(()=>{
    setAttendance(null);setAttendanceError('');setCapDraft('');capDirtyRef.current=false;capRevisionRef.current=null;
    if(access.read&&selectedId)refreshAttendance(selectedId,true);
    else setAttendanceLoading(false);
    return()=>{attendanceSeq.current++;attendancePending.current=false;};
  },[identity,access.read,selectedId]);
  useEffect(()=>{
    if(!access.read||!selectedId||!live)return undefined;
    const timer=setInterval(()=>{if(!busyRef.current)refreshAttendance(selectedId,false,true);},12000);
    return()=>clearInterval(timer);
  },[identity,access.read,selectedId,live]);

  function begin(kind) {
    if(!access.manage||busyRef.current)return null;
    const op={kind,key:identity};busyRef.current=op;setBusy(kind);setActionError('');
    meetingSeq.current++;attendanceSeq.current++;attendancePending.current=false;
    setMeetingLoading(false);setAttendanceLoading(false);
    return op;
  }
  const isCurrent=op=>identityCurrent(op.key)&&busyRef.current===op;
  function endOperation(op) {if(isCurrent(op)){busyRef.current=null;setBusy('');}}
  async function startMeeting(e) {
    e?.preventDefault();
    if(!access.manage||busyRef.current)return;
    let payload;
    try{payload=buildStartPayload({session,cls:selectedClass,course:selectedCourse,lesson:selectedLesson,title,cap});}
    catch(e){setActionError(message(e));return;}
    const op=begin('start');if(!op)return;
    try{
      const result=await openClassroom(cloudRequest,payload,()=>isCurrent(op));
      if(!isCurrent(op))return;
      mergeMeeting(result.meeting);chooseMeeting(result.meeting.id);
      if(result.kind==='existing')notify?.('该班已有进行中的课堂，已打开原课堂，不会自动结束。','info');
      else notify?.('开课成功，请将课堂码告诉本班学员。','success');
      await refreshMeetings(result.meeting.id);
    }catch(e){
      if(isCurrent(op)){setActionError('开课未确认：'+message(e)+'。请先刷新课堂列表确认状态，再重试。');await refreshMeetings();}
    }finally{endOperation(op);}
  }
  async function adjustCap(e) {
    e?.preventDefault();if(!access.manage||!live||busyRef.current||!actualAttendance||attendanceLoading||attendanceError)return;
    let payload;
    try{payload=buildCapPayload({...actualAttendance,revision:capRevisionRef.current??actualAttendance.revision},capDraft);}
    catch(e){setActionError(message(e));return;}
    const id=selectedId,op=begin('cap');if(!op)return;
    try{
      const r=await cloudRequest('/api/org/meetings/'+encodeURIComponent(id)+'/cap',{method:'PUT',body:payload});
      if(!isCurrent(op))return;
      const m=normalizeMeeting(r?.data);
      if(!m||String(m.id)!==id)throw new Error('未确认额度调整结果，请刷新课堂');
      mergeMeeting(m);capDirtyRef.current=false;capRevisionRef.current=null;setCapDraft(String(m.cap_per_student??''));
      notify?.('课堂 AI 次数已更新。','success');
      await refreshAttendance(id,true);
    }catch(e){
      if(isCurrent(op)){
        setActionError(e?.status===409?'课堂状态或版本已变化，已重新读取当前数据，请确认后再提交。':'调整未确认：'+message(e));
        await refreshAttendance(id,true);
      }
    }finally{endOperation(op);}
  }
  async function endMeeting() {
    if(!access.manage||!live||busyRef.current||!selectedMeeting)return;
    if(!window.confirm(`确认结束《${selectedMeeting.title}》？学生将不能继续使用本堂课堂码或课堂 AI 额度。`))return;
    const id=selectedId,op=begin('end');if(!op)return;
    try{
      const r=await cloudRequest('/api/org/meetings/'+encodeURIComponent(id)+'/end',{method:'POST',body:{}});
      if(!isCurrent(op))return;
      const m=normalizeMeeting(r?.data);
      if(!m||String(m.id)!==id||m.state!=='ended')throw new Error('未确认下课结果，请刷新课堂状态');
      mergeMeeting(m);notify?.('课堂已结束，可查看历史签到。','success');
      await refreshAttendance(id,true);await refreshMeetings(id);
    }catch(e){
      if(isCurrent(op)){setActionError('结束未确认：'+message(e)+'。请先刷新状态。');await refreshAttendance(id,true);await refreshMeetings(id);}
    }finally{endOperation(op);}
  }
  async function copyCode() {
    if(!live||!selectedMeeting?.join_code)return;
    const key=identity,id=selectedId;
    try{
      await navigator.clipboard.writeText(selectedMeeting.join_code);
      if(identityCurrent(key)&&selectedRef.current===id)notify?.('课堂码已复制。','success');
    }catch{if(identityCurrent(key))notify?.('无法访问剪贴板，请手动选择并复制课堂码。','error');}
  }
  function refreshAll() {
    if(busyRef.current)return;
    setCatalogTick(v=>v+1);refreshMeetings();
    if(selectedRef.current)refreshAttendance(selectedRef.current,false);
  }

  if(!access.read)return <div className="km-simple-page teacher-classroom"><Notice error>当前账号未开通教师课堂权限，请联系机构管理员。</Notice></div>;
  const visibleMeetings=meetings.filter(m=>historyFilter==='all'||m.state===historyFilter);
  const startReady=access.manage&&!catalogLoading&&!lessonLoading&&!busy&&selectedClass&&selectedCourse&&selectedLesson&&title.trim();
  return <div className="km-simple-page teacher-classroom" data-testid="teacher-classroom">
    <header className="tc-hero">
      <div><div className="tc-kicker"><Icon name="book" size={16}/> KAKA CLASS · 教师工作台</div><h1>课堂管理</h1><p>选择任教班级和已发布课时，开课后发放课堂码，实时关注签到与 AI 次数。</p></div>
      <button type="button" className="tc-hero-refresh" onClick={refreshAll} disabled={Boolean(busy)}><Icon name="refresh" size={16}/> 刷新工作台</button>
    </header>
    {actionError&&<Notice error>{actionError}</Notice>}
    <section className="tc-card" aria-label="开课设置">
      <div className="tc-heading"><div className="tc-icon"><Icon name="play" size={19}/></div><div><h2>开启一节课堂</h2><p>只可给自己负责的启用班级开课，不会覆盖其他正在进行的课堂。</p></div></div>
      {!access.manage?<Notice>当前账号只能查看课堂记录。</Notice>:<>
        {catalogLoading&&<div className="tc-muted" role="status">正在读取班级与课程…</div>}
        {catalogError&&<Notice error>{catalogError}。<button className="tc-text-btn" type="button" onClick={()=>setCatalogTick(v=>v+1)}>重试</button></Notice>}
        {!catalogLoading&&!catalogError&&!classes.length&&<Notice>尚无本人负责的启用班级，请在班级管理中先准备班级。</Notice>}
        {!catalogLoading&&!courses.length&&<Notice>目前没有已发布且可见的课程。</Notice>}
        <form className="tc-start-form" onSubmit={startMeeting}>
          <Field label="任教班级"><select aria-label="任教班级" value={classId} disabled={catalogLoading||Boolean(busy)} onChange={e=>{setClassId(e.target.value);setTitleDraft(null);}}><option value="">请选择</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}{c.student_count!=null?`（${c.student_count} 人）`:''}</option>)}</select></Field>
          <Field label="已发布课程"><select aria-label="已发布课程" value={courseId} disabled={catalogLoading||Boolean(busy)} onChange={e=>{setCourseId(e.target.value);setLessonId('');setTitleDraft(null);}}><option value="">请选择</option>{courses.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></Field>
          <Field label="课堂课时"><select aria-label="课堂课时" value={lessonId} disabled={!courseId||lessonLoading||Boolean(busy)} onChange={e=>{setLessonId(e.target.value);setTitleDraft(null);}}><option value="">{lessonLoading?'正在读取课时…':'请选择'}</option>{lessons.map(l=><option key={l.id} value={l.id}>{l.position?`${l.position}. `:''}{l.title}</option>)}</select></Field>
          <Field label="课堂标题"><input aria-label="课堂标题" value={title} maxLength={120} placeholder="输入本次课堂标题" disabled={Boolean(busy)} onChange={e=>setTitleDraft(e.target.value)}/></Field>
          <Field label="每名学员 AI 次数" hint="1–100 次，本课堂生效"><input aria-label="每名学员 AI 次数" type="number" min="1" max="100" step="1" value={cap} disabled={Boolean(busy)} onChange={e=>setCap(e.target.value)}/></Field>
          <div className="tc-start-button">{existingLive?<button type="button" className="km-btn" onClick={()=>chooseMeeting(existingLive.id)} disabled={Boolean(busy)}><Icon name="eye" size={16}/>查看进行中的课堂</button>:<button type="submit" className="km-btn" disabled={!startReady}><Icon name="play" size={16}/>{busy==='start'?'正在开课…':'确认开课'}</button>}</div>
        </form>
        {lessonError&&<Notice error>{lessonError}<button type="button" className="tc-text-btn" onClick={()=>setCatalogTick(v=>v+1)}>重试</button></Notice>}
        {!!selectedCourse&&!lessonLoading&&!lessonError&&!lessons.length&&<Notice>该课程没有可开课的已发布课时。</Notice>}
        {existingLive&&<Notice>该班已有课堂《{existingLive.title}》正在进行。请先结束原课堂，再开设新课堂。</Notice>}
      </>}
    </section>
    <div className="tc-grid">
      <section className="tc-card tc-history" aria-label="课堂记录">
        <div className="tc-heading"><div className="tc-icon mint"><Icon name="clock" size={19}/></div><div><h2>我的课堂</h2><p>服务器返回的本人任教班级最近课堂记录</p></div></div>
        <div className="tc-filter" role="group" aria-label="课堂记录筛选">{[['all','全部'],['live','进行中'],['ended','已结束']].map(([id,label])=><button type="button" key={id} className={historyFilter===id?'selected':''} aria-pressed={historyFilter===id} onClick={()=>setHistoryFilter(id)}>{label}</button>)}</div>
        {meetingLoading&&<p className="tc-muted" role="status">正在刷新课堂…</p>}
        {meetingError&&<Notice error>{meetingError}<button type="button" className="tc-text-btn" onClick={()=>refreshMeetings()}>重试</button></Notice>}
        {!meetingLoading&&!meetingError&&!visibleMeetings.length&&<p className="tc-empty">暂无{historyFilter==='live'?'进行中的':historyFilter==='ended'?'已结束的':''}课堂。</p>}
        <div className="tc-meeting-list">{visibleMeetings.map(m=><button key={m.id} type="button" className={`tc-meeting ${String(m.id)===selectedId?'active':''}`} disabled={Boolean(busy)} aria-pressed={String(m.id)===selectedId} onClick={()=>chooseMeeting(m.id)}><span className={`tc-status ${m.state}`}>{m.state==='live'?'进行中':'已结束'}</span><strong>{m.title||m.lesson_title||'课堂'}</strong><small>{m.class_name||'班级'} · {fmt(m.started_at)}</small><Icon name="chevronRight" size={16}/></button>)}</div>
      </section>
      <section className="tc-card tc-detail" aria-label="课堂签到与 AI 次数">
        {!selectedMeeting?<p className="tc-empty">选择左侧课堂，即可查看真实签到记录和剩余次数。</p>:<>
          <div className="tc-detail-head"><div><span className={`tc-status ${live?'live':'ended'}`}>{live?'进行中':'历史课堂'}</span><h2>{selectedMeeting.title||selectedMeeting.lesson_title}</h2><p>{selectedMeeting.class_name} · {selectedMeeting.lesson_title} · 开课 {fmt(selectedMeeting.started_at)}{!live&&selectedMeeting.ended_at?` · 下课 ${fmt(selectedMeeting.ended_at)}`:''}</p></div><button type="button" className="tc-outline" onClick={()=>{refreshAttendance(selectedId,false);refreshMeetings(selectedId);}} disabled={Boolean(busy)}><Icon name="refresh" size={15}/>刷新课堂</button></div>
          {live?<div className="tc-live-actions">
            <div className="tc-code"><small>课堂码 · 仅告诉本班学员</small><strong aria-label="课堂码">{selectedMeeting.join_code||'—'}</strong><button type="button" className="tc-outline" disabled={!selectedMeeting.join_code} onClick={copyCode}><Icon name="copy" size={15}/>复制课堂码</button></div>
            {access.manage&&<div className="tc-cap"><form onSubmit={adjustCap}><Field label="调整每名学员 AI 次数"><input type="number" min="1" max="100" step="1" aria-label="调整 AI 次数" value={capDraft} disabled={!actualAttendance||Boolean(busy)||attendanceLoading||Boolean(attendanceError)} onChange={e=>{if(!capDirtyRef.current)capRevisionRef.current=actualAttendance?.revision;capDirtyRef.current=true;setCapDraft(e.target.value);}}/></Field><button type="submit" className="km-btn" disabled={!actualAttendance||Boolean(busy)||attendanceLoading||Boolean(attendanceError)||String(actualAttendance.cap_per_student)===capDraft}>{busy==='cap'?'保存中…':'保存次数'}</button></form><button type="button" className="tc-danger" onClick={endMeeting} disabled={Boolean(busy)}><Icon name="stop" size={15}/>{busy==='end'?'正在结束…':'结束课堂'}</button></div>}
          </div>:<Notice>历史课堂仅供查看，不能修改 AI 次数、再次开放课堂码或结束课堂。</Notice>}
          {meetingError&&<Notice error>课堂列表未能刷新，请核对最新状态后操作。</Notice>}
          <div className="tc-attendance-head"><div><h3>学员签到与 AI 次数</h3><p>名单来自当前班级；已签到但已离班的学员单独保留为历史记录。</p></div>{attendanceLoading&&<span className="tc-muted" role="status">正在刷新…</span>}</div>
          {attendanceError&&<Notice error>{attendanceError}。<button type="button" className="tc-text-btn" onClick={()=>refreshAttendance(selectedId,true)}>重试</button></Notice>}
          {actualAttendance&&<>
            <div className="tc-stats"><div><small>当前有效名单</small><b>{num(actualAttendance.active_roster_count??actualAttendance.current_roster_count)}</b></div><div><small>当前已签到</small><b>{num(actualAttendance.current_joined_count)}</b></div><div><small>离班历史签到</small><b>{num(actualAttendance.historical_joined_count)}</b></div><div><small>每人次数上限</small><b>{num(actualAttendance.cap_per_student)}</b></div></div>
            {actualAttendance.members.length?<div className="tc-table-scroll"><table className="tc-table"><caption className="tc-sr-only">课堂签到与 AI 使用次数</caption><thead><tr><th>学员</th><th>签到状态</th><th>签到时间</th><th>已用次数</th><th>剩余次数</th></tr></thead><tbody>{actualAttendance.members.map(m=><tr key={m.user_id}><th scope="row">{m.name||'学员'}</th><td><span className={`tc-pill ${m.in_current_roster&&m.joined&&m.status==='active'?'ok':''}`}>{!m.in_current_roster?'历史离班':m.status!=='active'?'账号不可用':m.joined?'已签到':'未签到'}</span></td><td>{m.joined?fmt(m.joined_at):'—'}</td><td>{num(m.used)}</td><td>{num(m.remaining)} / {num(m.cap)}</td></tr>)}</tbody></table></div>:<p className="tc-empty">该课堂没有学员签到记录或当前名单为空。</p>}
          </>}
          {!actualAttendance&&!attendanceLoading&&!attendanceError&&<p className="tc-empty">刷新课堂以读取最新签到。</p>}
        </>}
      </section>
    </div>
  </div>;
}
