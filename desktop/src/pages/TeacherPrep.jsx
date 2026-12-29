import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {cloudRequest,formatDate,KIND_LABEL} from '../cloud.js';
import {teacherPrepAccess,teacherPrepSessionKey,visibleTeacherClasses,teachingWorks,teacherCourseQuery,teacherClassQuery,teacherWorkQuery,lessonPrepPaths,newRequestGate} from './teacher-prep.mjs';
import './TeacherPrep.css';
import CourseAssetFiles from './CourseAssetFiles.jsx';
import {hasCourseFile} from './course-assets.mjs';

const TAB_CONFIG=[{key:'classes',label:'我的班级',icon:'users'},{key:'courses',label:'备课中心',icon:'book'},{key:'works',label:'教学作品',icon:'folder'}];
const SOURCE_OPTIONS=[['all','全部可见课程'],['official','官方精选'],['school','本校课包'],['plaza','课程广场']];
const SOURCE_LABEL={official:'官方精选',school:'本校课包',plaza:'课程广场'};
const courseSource=(course,session)=>course?.source==='school'&&!eq(course.org_id,session?.org?.id)?'课程广场':(SOURCE_LABEL[course?.source]||'共享课程');
const STATUS_LABEL={active:'进行中',archived:'已归档',disabled:'已停用',deleted:'已删除',published:'已发布',draft:'草稿',taken_down:'已下架'};
const WEEK=['','周一','周二','周三','周四','周五','周六','周日'];
const list=value=>Array.isArray(value)?value:[];
const text=(value,fallback='—')=>value===null||value===undefined||value===''?fallback:String(value);
const eq=(a,b)=>Number(a)===Number(b);
const date=value=>value?formatDate(value):'—';
const statusLabel=s=>STATUS_LABEL[s]||text(s);
const statusTone=s=>['active','published'].includes(s)?'good':['disabled','deleted','taken_down','archived'].includes(s)?'muted':'warn';

function useResource(path){
 const [tick,setTick]=useState(0);
 const [state,setState]=useState({key:null,loading:false,data:null,error:null});
 const gate=useRef(null);if(!gate.current)gate.current=newRequestGate();
 const key=path?path+'|'+tick:null;
 useEffect(()=>{
   if(!path)return undefined;
   const seq=gate.current.begin();setState({key,loading:true,data:null,error:null});
   cloudRequest(path).then(data=>{if(gate.current.isCurrent(seq))setState({key,loading:false,data,error:null});})
    .catch(error=>{if(gate.current.isCurrent(seq))setState({key,loading:false,data:null,error});});
   return()=>gate.current.invalidate();
 },[path,key]);
 const exposed=!path?{loading:false,data:null,error:null}:state.key===key?state:{loading:true,data:null,error:null};
 return {...exposed,reload:()=>setTick(v=>v+1)};
}
function State({resource,empty,title='暂无记录',description='请调整筛选条件或稍后刷新。',children}){
 if(resource.loading)return <div className="tp-state" role="status"><span className="spinner"/><b>正在加载…</b></div>;
 if(resource.error)return <div className="tp-state tp-state--error" role="alert"><Icon name="alert" size={22}/><b>{resource.error.status===403||resource.error.status===404?'记录不存在或当前没有访问权限':'暂时无法加载'}</b><p>{resource.error.message||'请检查网络连接后重试。'}</p><button className="ghost-btn" type="button" onClick={resource.reload}><Icon name="refresh" size={13}/>重试</button></div>;
 if(empty)return <div className="tp-state"><Icon name="folder" size={24}/><b>{title}</b><p>{description}</p></div>;
 return typeof children==='function'?children():children;
}
function Pill({status,children}){return <span className={'tp-pill tp-pill--'+statusTone(status)}>{children||statusLabel(status)}</span>;}
function Search({value,onSearch,label='搜索',placeholder='请输入关键词'}){
 const [input,setInput]=useState(value||'');
 useEffect(()=>setInput(value||''),[value]);
 return <form className="tp-search" onSubmit={e=>{e.preventDefault();onSearch(input.trim());}}><Icon name="eye" size={14}/><input aria-label={label} value={input} onChange={e=>setInput(e.target.value)} placeholder={placeholder}/><button type="submit" className="ghost-btn">搜索</button></form>;
}
function Refresh({onClick,label='刷新'}){return <button className="ghost-btn" type="button" onClick={onClick} aria-label={label}><Icon name="refresh" size={15}/>{label}</button>;}
function ChoiceList({rows,selected,onSelect,render,label}){
 return <div className="tp-choice-list" aria-label={label}>{rows.map(item=><button className={'tp-choice'+(eq(item.id,selected?.id)?' active':'')} key={item.id} type="button" aria-pressed={eq(item.id,selected?.id)} onClick={()=>onSelect(item.id)}>{render(item)}<Icon name="arrowRight" size={14}/></button>)}</div>;
}
function useClasses(session,{status='active',q=''}={}){
 const {classes:enabled}=teacherPrepAccess(session);
 const r=useResource(enabled?teacherClassQuery({status,q}):null);
 return {...r,rows:visibleTeacherClasses(session,r.data?.data)};
}
function ClassPane({session,access,onOpenClassroom}){
 const [status,setStatus]=useState('active'),[q,setQ]=useState(''),[selectedId,setSelectedId]=useState(null);
 const classes=useClasses(session,{status,q});
 const selected=classes.rows.find(c=>eq(c.id,selectedId))||classes.rows[0]||null;
 const detail=useResource(selected?'/api/org/classes/'+Number(selected.id):null);
 const c=visibleTeacherClasses(session,[detail.data?.data])[0];
 const members=list(c?.members);
 const schedule=list(c?.schedule);
 return <section className="tp-panel" data-testid="teacher-classes-pane">
  <div className="tp-toolbar"><div className="tp-segments" aria-label="班级状态">{[['active','进行中'],['archived','已归档'],['all','全部']].map(([v,l])=><button key={v} type="button" aria-pressed={status===v} className={status===v?'active':''} onClick={()=>{setStatus(v);setSelectedId(null);}}>{l}</button>)}</div><Search value={q} onSearch={setQ} label="搜索本人负责班级" placeholder="搜索班级名称"/><Refresh onClick={classes.reload} label="刷新班级"/></div>
  <div className="tp-split"><aside className="tp-card tp-sidebar-card"><div className="tp-card-head"><div><h3>负责班级</h3><p>只展示您当前负责的班级</p></div><span className="tp-count">{classes.rows.length}</span></div>
    <State resource={classes} empty={!classes.rows.length} title="没有匹配的班级" description="新分配的班级会由服务器同步显示。"><ChoiceList rows={classes.rows} selected={selected} onSelect={setSelectedId} label="班级列表" render={item=><><div className="tp-choice-icon"><Icon name="users" size={17}/></div><div className="tp-choice-info"><b>{item.name}</b><small>{item.student_count||0} 名学员 · {item.mode==='online'?'线上':'线下'}</small></div><Pill status={item.status}/></>}/></State>
  </aside>
  <div className="tp-card tp-detail-card">
    {!selected?<div className="tp-state"><Icon name="users" size={26}/><b>选择一个班级查看详情</b></div>:<State resource={detail} empty={!c} title="没有可访问的班级详情">{()=> <>
    <div className="tp-card-head"><div><div className="tp-eyebrow">班级详情</div><h3 className="tp-detail-title">{c.name}</h3><p>任课老师：{text(c.teacher_name,session.user.name||'本人')} · 班级 #{c.id}</p></div><Pill status={c.status}/></div>
    <div className="tp-summary-grid"><div><small>学生人数</small><b>{members.length}</b></div><div><small>上课方式</small><b>{c.mode==='online'?'线上课堂':'线下课堂'}</b></div><div><small>每周课表</small><b>{schedule.length} 项</b></div></div>
    {access.classroom&&onOpenClassroom&&c.status==='active'?<div className="tp-callout"><Icon name="play" size={18}/><div><b>准备开始课堂？</b><p>进入课堂管理，选择课时后开课。</p></div><button className="primary-btn compact" type="button" onClick={()=>onOpenClassroom({classId:c.id})}>进入课堂</button></div>:null}
    <section className="tp-subsection"><h4><Icon name="clock" size={15}/>班级课表</h4>{schedule.length?<ul className="tp-schedule">{schedule.map((entry,i)=><li key={i}><span>{WEEK[Number(entry.weekday)]||text(entry.day,'未指定')}</span><b>{text(entry.time||entry.start_time||entry.start)}</b><span>{text(entry.title||entry.lesson_title,'课时待安排')}</span></li>)}</ul>:<p className="tp-muted">暂未安排课表。</p>}</section>
    <section className="tp-subsection"><div className="tp-card-head"><h4><Icon name="users" size={15}/>学生名单</h4><span className="tp-readonly"><Icon name="lock" size={12}/>教学查看</span></div>
      {members.length?<div className="tp-table-wrap"><table className="tp-table"><thead><tr><th>学生</th><th>状态</th><th>加入班级</th></tr></thead><tbody>{members.map(m=><tr key={m.id}><td><span className="tp-avatar">{String(m.name||'学').slice(0,1)}</span>{text(m.name,'学员')}</td><td><Pill status={m.status}/></td><td>{date(m.joined_at)}</td></tr>)}</tbody></table></div>:<p className="tp-muted">该班级尚无学生。</p>}
    </section>
    <p className="tp-readonly"><Icon name="shield" size={13}/>名单仅作本人教学使用，不显示学生手机号、套餐或账号控制操作。</p>
    </>}</State>}
  </div></div>
 </section>;
}

function PrepAsset({asset:a,session}){
 const [open,setOpen]=useState(false);
 return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>{text(a.title,'未命名素材')}<span>{text(a.group||a.kind,'素材')}</span></summary>
  {hasCourseFile(a)?open?<CourseAssetFiles asset={a} session={session}/>:null:<>{a.content?<pre>{String(a.content)}</pre>:null}{a.url?<p className="tp-muted">此素材含外部资源，客户端不会自动打开链接。</p>:null}{!a.content&&!a.url?<p className="tp-muted">此素材没有正文或链接。</p>:null}</>}
 </details>;
}
function LessonEditor({session,access,lesson}){
 const paths=lessonPrepPaths(lesson.id);
 const board=useResource(access.prepare?paths.board:null);
 const [form,setForm]=useState({title:'我的提示词',body:'',summary:''}),[note,setNote]=useState(''),[hasOverride,setHasOverride]=useState(false),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[messageError,setMessageError]=useState(false);
 const gate=useRef(null);if(!gate.current)gate.current=newRequestGate();
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;gate.current.invalidate();};},[]);
 useEffect(()=>{
   if(!access.prepare||board.loading||board.error||!board.data)return;
   const own=list(board.data.prompts).find(p=>p.source==='personal')||null;
   setHasOverride(!!own);setForm({title:own?.title||'我的提示词',body:own?.body||'',summary:own?.summary||''});setNote(String(board.data.note||''));
 },[board.data,board.loading,board.error,access.prepare]);
 const templates=access.prepare&&board.data&&!board.error?list(board.data.prompts).filter(p=>p.source==='builtin'):list(lesson.prompts);
 async function save(kind){
   if(!access.prepare||busy||board.loading||board.error||!board.data)return;
   if(kind==='override'&&!form.body.trim()){setMessage('请填写个人提示词内容。');setMessageError(true);return;}
   if(kind==='remove'&&!hasOverride)return;
   const seq=gate.current.begin();setBusy(kind);setMessage('');setMessageError(false);
   try{
     if(kind==='note'){
       const r=await cloudRequest(paths.note,{method:'PUT',body:{body:note}});
       if(!mounted.current||!gate.current.isCurrent(seq))return;
       setNote(String(r.data?.body??note));setMessage('个人备课备注已保存。');
     }else if(kind==='remove'){
       await cloudRequest(paths.override,{method:'DELETE'});
       if(!mounted.current||!gate.current.isCurrent(seq))return;
       setForm({title:'我的提示词',body:'',summary:''});setHasOverride(false);setMessage('个人提示词已移除，课堂默认提示词保留。');
     }else{
       const r=await cloudRequest(paths.override,{method:'PUT',body:{title:form.title.trim()||'我的提示词',body:form.body.trim(),summary:form.summary.trim()}});
       if(!mounted.current||!gate.current.isCurrent(seq))return;
       setForm({title:r.data?.title||form.title||'我的提示词',body:r.data?.body??form.body,summary:r.data?.summary??form.summary});setHasOverride(true);setMessage('个人提示词已保存。');
     }
   }catch(e){if(mounted.current&&gate.current.isCurrent(seq)){setMessage(e.message||'保存失败，请重试。');setMessageError(true);}}
   finally{if(mounted.current&&gate.current.isCurrent(seq))setBusy('');}
 }
 const assets=list(lesson.assets);
 return <div className="tp-lesson" data-testid="teacher-lesson-prep">
  <div className="tp-card-head"><div><div className="tp-eyebrow">第 {text(lesson.position,'—')} 课时</div><h3 className="tp-detail-title">{lesson.title}</h3><p>{lesson.minutes||0} 分钟 · {statusLabel(lesson.status)}</p></div><Icon name="book" size={24}/></div>
  {lesson.summary?<p className="tp-lesson-summary">{lesson.summary}</p>:null}
  <section className="tp-subsection"><h4><Icon name="book" size={15}/>课件与素材</h4>{assets.length?<div className="tp-material-list">{assets.map(a=><PrepAsset key={a.id} asset={a} session={session}/>)}</div>:<p className="tp-muted">本节课还没有课程素材。</p>}</section>
  <section className="tp-subsection"><div className="tp-card-head"><h4><Icon name="message" size={15}/>课程默认提示词</h4><span className="tp-readonly"><Icon name="lock" size={12}/>公共模板只读</span></div>{templates.length?<div className="tp-prompts">{templates.map(p=><details key={p.id}><summary>{text(p.title,'提示词')}{p.category?<span>{p.category}</span>:null}</summary>{p.summary?<p>{p.summary}</p>:null}<pre>{p.body||''}</pre></details>)}</div>:<p className="tp-muted">暂未设置默认提示词。</p>}</section>
  {access.prepare?<section className="tp-subsection tp-private-prep"><div className="tp-card-head"><div><h4><Icon name="edit" size={15}/>我的备课</h4><p>仅保存到当前教师账号，不改写课程公共内容。</p></div><span className="tp-readonly"><Icon name="shield" size={13}/>个人资料</span></div>
    <State resource={board} empty={!board.data} title="暂无备课资料" description="刷新课时后再试。">
      <div className="tp-form-grid">
        <div className="tp-form-card"><h5>个人提示词</h5><label>标题<input aria-label="个人提示词标题" value={form.title} onChange={e=>setForm(f=>({...f,title:e.target.value}))} disabled={!!busy} maxLength={100}/></label><label>引导内容<textarea aria-label="个人提示词内容" rows={5} value={form.body} onChange={e=>setForm(f=>({...f,body:e.target.value}))} disabled={!!busy} maxLength={12000} placeholder="填写适合这一班学生的 AI 引导词"/></label><label>简短说明（选填）<input aria-label="个人提示词说明" value={form.summary} onChange={e=>setForm(f=>({...f,summary:e.target.value}))} disabled={!!busy} maxLength={300}/></label><div className="tp-actions"><button className="primary-btn compact" type="button" onClick={()=>save('override')} disabled={!!busy||!form.body.trim()}>{busy==='override'?'保存中…':'保存个人提示词'}</button>{hasOverride?<button className="ghost-btn tp-danger" type="button" onClick={()=>save('remove')} disabled={!!busy}>{busy==='remove'?'移除中…':'移除个人提示词'}</button>:null}</div></div>
        <div className="tp-form-card"><h5>个人备课备注</h5><label>备课记录<textarea aria-label="个人备课备注" rows={11} value={note} onChange={e=>setNote(e.target.value)} disabled={!!busy} maxLength={20000} placeholder="记下课堂提问、重点、易错点与改进想法。"/></label><div className="tp-actions"><button className="primary-btn compact" type="button" onClick={()=>save('note')} disabled={!!busy}>{busy==='note'?'保存中…':'保存备课备注'}</button></div></div>
      </div>
      {message?<div className={'tp-status'+(messageError?' tp-status--error':'')} role={messageError?'alert':'status'}>{message}</div>:null}
    </State>
  </section>:<div className="tp-callout"><Icon name="lock" size={17}/><div><b>当前仅有课程查看权限</b><p>不能创建或修改个人备课资料。</p></div></div>}
 </div>;
}
function CoursePane({session,access,onOpenClassroom}){
 const [source,setSource]=useState('all'),[q,setQ]=useState(''),[page,setPage]=useState(1),[selectedId,setSelectedId]=useState(null),[lessonId,setLessonId]=useState(null);
 const courses=useResource(teacherCourseQuery({source,q,page}));
 const rows=list(courses.data?.data);
 const selected=rows.find(c=>eq(c.id,selectedId))||rows[0]||null;
 const detail=useResource(selected?'/api/org/courses/'+Number(selected.id):null);
 const course=detail.data?.data;
 const lessons=list(course?.lessons);
 const lesson=lessons.find(l=>eq(l.id,lessonId))||lessons[0]||null;
 const total=Number(courses.data?.total)||0, pages=Math.max(1,Math.ceil(total/30));
 const filter=(fn,val)=>{fn(val);setPage(1);setSelectedId(null);setLessonId(null);};
 return <section className="tp-panel" data-testid="teacher-courses-pane">
   <div className="tp-toolbar"><div className="tp-segments" aria-label="课程来源">{SOURCE_OPTIONS.map(([v,label])=><button key={v} type="button" className={source===v?'active':''} aria-pressed={source===v} onClick={()=>filter(setSource,v)}>{label}</button>)}</div><Search value={q} onSearch={val=>filter(setQ,val)} label="搜索可见课程" placeholder="课程名称或简介"/><Refresh label="刷新课程" onClick={courses.reload}/></div>
   <div className="tp-split"><aside className="tp-card tp-sidebar-card"><div className="tp-card-head"><div><h3>可见课包</h3><p>根据账号权限读取课程库</p></div><span className="tp-count">{total}</span></div>
     <State resource={courses} empty={!rows.length} title="没有匹配课程"><ChoiceList rows={rows} selected={selected} label="可见课程" onSelect={id=>{setSelectedId(id);setLessonId(null);}} render={c=><><div className="tp-choice-icon"><Icon name="book" size={17}/></div><div className="tp-choice-info"><b>{c.title}</b><small>{courseSource(c,session)} · {c.lesson_count||0} 课时</small></div><Pill status={c.status}/></>}/></State>
     {pages>1?<div className="tp-pagination"><button type="button" className="ghost-btn" disabled={page<=1||courses.loading} onClick={()=>{setPage(p=>p-1);setSelectedId(null);}}>上一页</button><span>{page}/{pages}</span><button type="button" className="ghost-btn" disabled={page>=pages||courses.loading} onClick={()=>{setPage(p=>p+1);setSelectedId(null);}}>下一页</button></div>:null}
   </aside>
   <div className="tp-card tp-detail-card">
     {!selected?<div className="tp-state"><Icon name="book" size={26}/><b>选择课包开始备课</b></div>:<State resource={detail} empty={!course} title="课程内容不可访问">{()=> <><div className="tp-course-header"><div><div className="tp-eyebrow">{courseSource(course,session)} · {statusLabel(course.status)}</div><h3>{course.title}</h3><p>{text(course.description,'暂无课程简介')}</p></div><span className="tp-readonly"><Icon name="lock" size={13}/>公共内容只读</span></div>
       <div className="tp-lesson-nav" aria-label="选择课时">{lessons.map((l,i)=><button type="button" key={l.id} aria-pressed={eq(l.id,lesson?.id)} className={eq(l.id,lesson?.id)?'active':''} onClick={()=>setLessonId(l.id)}><span>{String(i+1).padStart(2,'0')}</span>{l.title}</button>)}</div>
       {lesson?<><LessonEditor key={String(course.id)+':'+String(lesson.id)} session={session} access={access} lesson={lesson}/>{access.classroom&&onOpenClassroom&&course.status==='published'&&lesson.status==='published'?<div className="tp-actions"><button className="primary-btn compact" type="button" onClick={()=>onOpenClassroom({courseId:course.id,lessonId:lesson.id})}><Icon name="play" size={14}/>选择此课时开课</button></div>:null}</>:<div className="tp-state"><Icon name="book" size={22}/><b>这个课包暂无可见课时</b></div>}
     </>}</State>}
   </div></div>
 </section>;
}
function WorksPane({session}){
 const classes=useClasses(session,{status:'all'});
 const [selectedId,setSelectedId]=useState(null),[q,setQ]=useState(''),[status,setStatus]=useState('all'),[workId,setWorkId]=useState(null);
 const selected=classes.rows.find(c=>eq(c.id,selectedId))||classes.rows[0]||null;
 const works=useResource(selected?teacherWorkQuery(selected.id,{q,status}):null);
 const rows=teachingWorks(session,selected,works.data?.data);
 const work=rows.find(w=>eq(w.id,workId))||null;
 const detail=useResource(work?'/api/org/cloud/works/'+Number(work.id):null);
 const detailRows=teachingWorks(session,selected,[detail.data?.data]);
 const d=detailRows[0];
 return <section data-testid="teacher-works-pane" className="tp-panel">
  <div className="tp-card tp-works-top"><div className="tp-card-head"><div><h3>关联教学作品</h3><p>仅本人所授班级内的作品；不能替学员修改、发布或删除。</p></div><span className="tp-readonly"><Icon name="lock" size={13}/>只读</span></div>
    <State resource={classes} empty={!classes.rows.length} title="暂无任教班级"><div className="tp-toolbar"><label className="tp-field-inline">班级<select aria-label="教学作品班级" value={selected?.id||''} onChange={e=>{setSelectedId(e.target.value);setWorkId(null);}}>{classes.rows.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label className="tp-field-inline">作品状态<select aria-label="教学作品状态" value={status} onChange={e=>{setStatus(e.target.value);setWorkId(null);}}>{[['all','全部'],['published','已发布'],['draft','草稿'],['taken_down','已下架']].map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></label><Search value={q} onSearch={v=>{setQ(v);setWorkId(null);}} label="搜索教学作品" placeholder="搜索作品名称"/><Refresh onClick={works.reload} label="刷新作品"/></div></State>
  </div>
  {selected?<div className="tp-card"><div className="tp-card-head"><h3>{selected.name} · 作品列表</h3><span className="tp-count">{rows.length}</span></div>
    <State resource={works} empty={!rows.length} title="没有符合条件的教学作品"><div className="tp-table-wrap"><table className="tp-table"><thead><tr><th>作品名称</th><th>作者</th><th>类型</th><th>状态</th><th>最近更新</th><th>操作</th></tr></thead><tbody>{rows.map(w=><tr key={w.id}><td><b>{w.title||'未命名作品'}</b></td><td>{text(w.user_name,'学员')}</td><td>{KIND_LABEL[w.kind]||text(w.kind,'其他')}</td><td><Pill status={w.status}/></td><td>{date(w.updated_at||w.created_at)}</td><td><button className="ghost-btn" type="button" aria-label={'查看作品 '+w.title} onClick={()=>setWorkId(w.id)}><Icon name="eye" size={14}/>查看</button></td></tr>)}</tbody></table></div></State>
  </div>:null}
  {work?<div className="tp-card" data-testid="teaching-work-detail"><div className="tp-card-head"><div><div className="tp-eyebrow">教学作品详情 · 只读</div><h3>{work.title}</h3><p>作者：{text(work.user_name,'学员')}</p></div><button className="ghost-btn" type="button" onClick={()=>setWorkId(null)}>关闭详情</button></div><State resource={detail} empty={!d} title="无权查看该教学作品">{()=> <>
    <div className="tp-summary-grid"><div><small>作品状态</small><b>{statusLabel(d.status)}</b></div><div><small>浏览次数</small><b>{Number(d.views)||0}</b></div><div><small>版本数量</small><b>{list(d.revisions).length}</b></div></div>
    <div className="tp-subsection"><h4>作品简介</h4><p className="tp-lesson-summary">{text(d.description,'暂无作品简介。')}</p></div>
    <div className="tp-subsection"><h4>版本记录</h4>{list(d.revisions).length?<ul className="tp-schedule">{list(d.revisions).map(r=><li key={r.id}><b>版本 {r.number}</b><span>{date(r.created_at)}</span><span>{text(r.note,'无版本说明')}</span></li>)}</ul>:<p className="tp-muted">暂无可查看的版本记录。</p>}</div>
  </>}</State></div>:null}
 </section>;
}
function TeacherPrepInner({session,access,initialTab,onOpenClassroom}){
 const tabs=TAB_CONFIG.filter(t=>access[t.key]);
 const [tab,setTab]=useState(tabs.some(t=>t.key===initialTab)?initialTab:tabs[0]?.key);
 const active=tabs.some(t=>t.key===tab)?tab:tabs[0]?.key;
 return <div className="page-scroll tp-root" data-testid="teacher-prep">
  <header className="page-hero tp-hero"><div><div className="eyebrow"><Icon name="book" size={14}/> KAKA TEACHER · 教师工作台</div><h2>{text(session?.user?.name,'老师')}，今天备一节好课</h2><p>掌握本人班级进展，浏览公开和本校课程，沉淀自己的备课思路，关注学生创作。</p></div><div className="tp-hero-tag"><Icon name="shield" size={20}/><div><b>教师专属</b><small>{text(session?.org?.name,'当前机构')}</small></div></div></header>
  <div className="tp-nav" role="tablist" aria-label="教师工作台功能">{tabs.map(t=><button type="button" role="tab" aria-selected={t.key===active} className={t.key===active?'active':''} key={t.key} onClick={()=>setTab(t.key)}><Icon name={t.icon} size={16}/>{t.label}</button>)}</div>
  {active==='classes'?<ClassPane session={session} access={access} onOpenClassroom={onOpenClassroom}/>:active==='courses'?<CoursePane session={session} access={access} onOpenClassroom={onOpenClassroom}/>:active==='works'?<WorksPane session={session}/>:<div className="tp-state" role="alert"><Icon name="lock" size={22}/><b>当前账号没有教师工作台权限</b><p>请联系机构管理员确认权限。</p></div>}
 </div>;
}
export default function TeacherPrep({session,initialTab='classes',onOpenClassroom}){
 const access=teacherPrepAccess(session);
 return <TeacherPrepInner key={teacherPrepSessionKey(session)} session={session} access={access} initialTab={initialTab} onOpenClassroom={onOpenClassroom}/>;
}
