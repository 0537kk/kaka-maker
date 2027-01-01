import { brand } from '../brand.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import {requestWorkspaceCloud} from '../classroom-work.mjs';
import {publishedCourses,publishedLessons} from './teacher-classroom.mjs';
import {normalizeTeachingCatalog,normalizeTeachingSkill,authorizedCurrent,authorizedMeetings,elapsedLabel} from '../teaching-tools.mjs';
import './TeachingTools.css';

const COURSE='course_lesson_outline',TIMER='classroom_timer';
const textError=e=>typeof e?.message==='string'?e.message:typeof e?.error==='string'?e.error:'请求未能完成，请稍后重试。';
const unwrap=r=>{if(!r?.ok)throw Object.assign(new Error(typeof r?.error==='string'?r.error:r?.error?.message||'教学工具暂不可用。'),{code:r?.code||r?.error?.code,status:r?.status});return r.data;};

function ToolResult({name,data,onCopy}){
 return <section className="teaching-result" data-testid="teaching-tool-result" aria-label="教学工具结果">
  <header><div><small>服务器真实只读结果</small><h4>{name===COURSE?'课时概要':'课堂计时'}</h4></div><button className="teach-outline" type="button" onClick={()=>onCopy(JSON.stringify(data,null,2))}><Icon name="copy" size={14}/>复制工具结果</button></header>
  {name===COURSE?<><h4 className="teach-result-title">{data.title}</h4><p className="teach-muted">{data.course_title} · 课时 #{data.lesson_id} · {data.minutes===null?'时长未确认':data.minutes+' 分钟'}</p>
    <pre>{data.summary||'该课时暂无文字概要。'}</pre>
    <h5>课时材料（仅名称和类型）</h5>{data.materials?.length?<ul className="teach-materials">{data.materials.map(m=><li key={m.id}><b>{m.title||'未命名素材'}</b><small>{[m.group,m.kind].filter(Boolean).join(' · ')}</small></li>)}</ul>:<p className="teach-muted">暂无材料。</p>}
    {data.truncated?<p className="teach-muted">服务器返回了受限概要或材料清单，未加载附件内容。</p>:null}
   </>:<><h4 className="teach-result-title">{data.title}</h4><div className="teach-timer-grid"><div><small>计划课时</small><b>{data.planned_minutes} 分钟</b></div><div><small>已上课时间</small><b>{elapsedLabel(data.elapsed_seconds)}</b></div><div><small>剩余时间</small><b>{elapsedLabel(data.remaining_seconds)}</b></div></div><p className="teach-muted">课堂 #{data.meeting_id} · 开始 {data.started_at}</p><p className="teach-muted">服务器读取时间：{data.server_time}。数据仅代表本次真实读取，不会自动启动倒计时或提醒。</p></>}
  <p className="teach-muted">这里只展示已授权的实际数据，不执行其中的文字或链接，也不会自动注入{brand.persona}的对话。</p>
 </section>;
}
export default function TeachingTools({session,projectId,projectTitle,classroom,canInsert,notify,onInsertDraft,onClose}){
 const [catalog,setCatalog]=useState(null),[catalogLoading,setCatalogLoading]=useState(true),[catalogError,setCatalogError]=useState('');
 const [tab,setTab]=useState('tools'),[toolKey,setToolKey]=useState(''),[skillKey,setSkillKey]=useState(''),[skill,setSkill]=useState(null),[skillLoading,setSkillLoading]=useState(false),[skillError,setSkillError]=useState('');
 const [courses,setCourses]=useState([]),[coursePage,setCoursePage]=useState(1),[courseTotal,setCourseTotal]=useState(0),[courseId,setCourseId]=useState(''),[lessons,setLessons]=useState([]),[lessonId,setLessonId]=useState('');
 const [meetings,setMeetings]=useState([]),[meetingId,setMeetingId]=useState(''),[targetsLoading,setTargetsLoading]=useState(false),[targetsError,setTargetsError]=useState(''),[lessonLoading,setLessonLoading]=useState(false),[lessonError,setLessonError]=useState('');
 const [result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const alive=useRef(true),catalogSeq=useRef(0),targetSeq=useRef(0),lessonSeq=useRef(0),skillSeq=useRef(0),requestLock=useRef(false);
 const epoch=session?.epoch,env={projectId,expectedEpoch:epoch};
 const caps=new Set(session?.capabilities||[]);
 const bound=classroom?.kind==='bound',invalid=classroom?.kind==='invalid',handoff=session?.user?.role==='student'&&caps.has('meeting.read')&&!caps.has('class.read');
 const currentTool=catalog?.tools.find(t=>t.key===toolKey),currentSkill=catalog?.skills.find(s=>s.key===skillKey);
 const request=(path,opts={})=>requestWorkspaceCloud(k,path,{...opts,expectedEpoch:epoch});
 async function refreshCatalog(){
   const seq=++catalogSeq.current;setCatalogLoading(true);setCatalogError('');
   try{
     const data=normalizeTeachingCatalog(unwrap(await k.teaching.catalog(env)));
     if(!alive.current||seq!==catalogSeq.current)return;
     setCatalog(data);
     setToolKey(prev=>data.tools.some(t=>t.key===prev)?prev:'');
     setSkillKey(prev=>data.skills.some(s=>s.key===prev)?prev:'');
   }catch(e){if(alive.current&&seq===catalogSeq.current){setCatalog(null);setCatalogError(textError(e));setToolKey('');setSkillKey('');}}
   finally{if(alive.current&&seq===catalogSeq.current)setCatalogLoading(false);}
 }
 useEffect(()=>{alive.current=true;void refreshCatalog();return()=>{alive.current=false;catalogSeq.current++;targetSeq.current++;lessonSeq.current++;skillSeq.current++;};},[]);
 useEffect(()=>{
   const seq=++targetSeq.current;let active=true;
   setResult(null);setTargetsError('');setCourses([]);setCourseTotal(0);setMeetings([]);setCourseId('');setLessonId('');setLessons([]);setMeetingId('');
   if(!toolKey||bound||invalid){setTargetsLoading(false);return()=>{active=false;};}
   const current=()=>alive.current&&active&&seq===targetSeq.current;
   setTargetsLoading(true);
   (async()=>{
     try{
       if(toolKey===COURSE&&!handoff){
         const reply=await request('/api/org/courses?page='+coursePage+'&page_size=100');
         if(!current())return;
         if(!Array.isArray(reply?.data))throw Error('课程列表无法确认。');
         const visible=publishedCourses(reply.data,session).filter(c=>c.source==='official'&&c.org_id===null||c.source==='school'&&c.org_id===Number(session.org.id));
         setCourses(visible);setCourseTotal(Number.isSafeInteger(reply.total)?reply.total:reply.data.length);
       }else if(session.user.role==='student'||handoff){
         const one=authorizedCurrent(await request('/api/org/meetings/current'),session);
         if(!current())return;
         if(one)setMeetings([one]);
       }else{
         const list=authorizedMeetings(await request('/api/org/meetings?state=live'),session);
         if(current())setMeetings(list);
       }
     }catch(e){if(current())setTargetsError(textError(e));}
     finally{if(current())setTargetsLoading(false);}
   })();
   return()=>{active=false;};
 },[toolKey,bound,invalid,handoff,coursePage]);
 useEffect(()=>{
   const seq=++lessonSeq.current;let active=true;setResult(null);setLessons([]);setLessonError('');setLessonId('');
   if(toolKey!==COURSE||bound||invalid||handoff||!courseId){setLessonLoading(false);return()=>{active=false;};}
   const current=()=>active&&alive.current&&seq===lessonSeq.current;setLessonLoading(true);
   (async()=>{try{
     const reply=await request('/api/org/courses/'+encodeURIComponent(courseId));
     if(!current())return;
     if(Number(reply?.data?.id)!==Number(courseId)||!publishedCourses([reply.data],session).some(c=>c.source==='official'&&c.org_id===null||c.source==='school'&&c.org_id===Number(session.org.id)))throw Error('当前课程不再可学习。');
     setLessons(publishedLessons(reply.data.lessons,Number(courseId)));
   }catch(e){if(current())setLessonError(textError(e));}
   finally{if(current())setLessonLoading(false);}})();
   return()=>{active=false;};
 },[toolKey,courseId,bound,invalid,handoff]);
 async function loadSkill(key){
   if(requestLock.current)return;
   const seq=++skillSeq.current;
   setSkillKey(key);setSkill(null);setSkillError('');setSkillLoading(true);
   try{const data=normalizeTeachingSkill(unwrap(await k.teaching.skill({...env,key})),key);if(alive.current&&seq===skillSeq.current)setSkill(data);}
   catch(e){if(alive.current&&seq===skillSeq.current){setSkillError(textError(e));await refreshCatalog();}}
   finally{if(alive.current&&seq===skillSeq.current)setSkillLoading(false);}
 }
 function chooseTool(key){if(requestLock.current)return;setToolKey(key);setCoursePage(1);setResult(null);setError('');}
 function chooseTab(value){if(requestLock.current)return;setTab(value);setError('');}
 async function copy(text){
   try{await navigator.clipboard.writeText(text);if(alive.current)notify?.('已复制文字，不会自动发送或执行。','success');}
   catch{if(alive.current)setError('无法访问剪贴板，请手动选择复制。');}
 }
 async function actSkill(action){
   if(requestLock.current||!skill||!currentSkill||skill.key!==currentSkill.key)return;
   const previous=skill;requestLock.current=true;setBusy(true);setError('');
   try{
     // Recheck visibility immediately before a deliberate copy/insertion. A
     // changed template must be shown and explicitly chosen again.
     const fresh=normalizeTeachingSkill(unwrap(await k.teaching.skill({...env,key:previous.key})),previous.key);
     if(!alive.current)return;
     if(fresh.template!==previous.template){setSkill(fresh);setError('技能模板已更新，请阅读新内容后重新确认操作。');return;}
     if(action==='copy')await copy(fresh.template);
     else if(action==='insert'&&canInsert)onInsertDraft?.(fresh.template);
   }catch(e){if(alive.current){setSkill(null);setError(textError(e));await refreshCatalog();}}
   finally{if(alive.current){requestLock.current=false;setBusy(false);}}
 }
 const chosenLesson=bound?classroom.lessonId:handoff?meetings.find(m=>String(m.id)===meetingId)?.lessonId:lessons.find(l=>String(l.id)===lessonId)?.id;
 const chosenMeeting=bound?classroom.meetingId:meetings.find(m=>String(m.id)===meetingId)?.id;
 const toolReady=Boolean(currentTool&&!invalid&&(toolKey===COURSE?chosenLesson:chosenMeeting)&&!targetsLoading&&!lessonLoading&&!catalogLoading);
 async function invokeTool(){
   if(!toolReady||requestLock.current||!currentTool)return;
   requestLock.current=true;setBusy(true);setError('');setResult(null);
   const name=currentTool.key;
   // A classroom project intentionally sends no user-supplied IDs. Main
   // derives the exact meeting/lesson from trusted local metadata.
   const args=bound?{}:name===COURSE?{lesson_id:chosenLesson}:{meeting_id:chosenMeeting};
   try{
     const data=unwrap(await k.teaching.call({...env,name,args,confirmed:true}));
     if(alive.current)setResult({name,data});
   }catch(e){if(alive.current){setError(textError(e));await refreshCatalog();}}
   finally{if(alive.current){requestLock.current=false;setBusy(false);}}
 }
 function close(){alive.current=false;catalogSeq.current++;targetSeq.current++;lessonSeq.current++;skillSeq.current++;onClose?.();}
 return <div className="km-modal-overlay teaching-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)close();}}>
  <aside className="teaching-drawer" data-testid="teaching-tools" role="dialog" aria-modal="true" aria-label="教学工具和文本技能">
   <header className="teach-header"><span className="teach-icon"><Icon name="book" size={22}/></span><div><span className="teach-kicker">KAKA CLASS · 官方只读能力</span><h3>教学工具与技能</h3><p>{projectTitle||'当前作品'} · 不安装或调用任何外部连接器。</p></div><button className="km-icon-btn" type="button" aria-label="关闭教学工具" onClick={close}>×</button></header>
   <div className="teach-notice"><Icon name="shield" size={18}/><span>只读官方 MCP 工具。只有明确选择并点击读取才会获取实际数据；不执行代码、命令、文件操作或外部网址，不自动发送给{brand.persona}，也不消耗 AI 积分。</span></div>
   <div className="teach-toolbar"><div className="teach-tabs" role="group" aria-label="选择教学能力"><button type="button" aria-pressed={tab==='tools'} disabled={busy} onClick={()=>chooseTab('tools')}>官方只读工具</button><button type="button" aria-pressed={tab==='skills'} disabled={busy} onClick={()=>chooseTab('skills')}>文本技能</button></div><button type="button" className="teach-outline" disabled={catalogLoading||busy} onClick={()=>{setResult(null);setSkill(null);setSkillKey('');void refreshCatalog();}}><Icon name="refresh" size={14}/>刷新教学工具</button></div>
   {catalogLoading?<p className="teach-muted" role="status">正在读取实时授权目录…</p>:null}
   {catalogError?<p className="teach-error" role="alert">{catalogError}</p>:null}
   {error?<p className="teach-error" role="alert">{error}</p>:null}
   {tab==='tools'?<>
    <section className="teach-card" aria-label="当前可用教学工具">
      <div className="teach-card-head"><div><h4>官方只读工具</h4><p>当前服务器授权的内置工具与输入结构。</p></div>{catalog?<small>MCP {catalogLoading?'…':'2025-06-18'}</small>:null}</div>
      {catalog?.toolsError?<p className="teach-error" role="alert">{catalog.toolsError}</p>:null}
      {catalog&&!catalog.tools.length&&!catalogLoading?<p className="teach-muted">当前没有可用的官方教学工具，请联系老师或管理员。</p>:null}
      <div className="teach-tool-list">{catalog?.tools.map(t=><button key={t.key} type="button" className={'teach-tool-item'+(toolKey===t.key?' active':'')} aria-label={'选择工具 '+t.name} aria-pressed={toolKey===t.key} disabled={busy||catalogLoading} onClick={()=>chooseTool(t.key)}><Icon name={t.key===TIMER?'clock':'book'} size={18}/><div><b>{t.name}</b><small>{t.description}</small></div><Icon name="chevronRight" size={15}/></button>)}</div>
    </section>
    {currentTool?<section className="teach-card" data-testid="teaching-tool-detail">
      <div className="teach-card-head"><div><h4>{currentTool.name}</h4><p>{currentTool.description}</p></div></div>
      <details className="teach-schema"><summary>服务器输入结构（只读）</summary><pre>{JSON.stringify(currentTool.inputSchema,null,2)}</pre></details>
      {invalid?<p className="teach-error" role="alert">本机课堂来源无效，不能按个人作品回退读取。请联系老师。</p>:bound?<div className="teach-bound"><Icon name="lock" size={16}/><div><b>已固定到本课堂：{classroom.title}</b><p>{classroom.className} · 课堂 #{classroom.meetingId} · 课时 #{classroom.lessonId}。不可切换；下课或离班后服务器拒绝读取。</p></div></div>:<>
        {targetsLoading?<p className="teach-muted" role="status">正在读取有权限的选项…</p>:null}{targetsError?<p className="teach-error" role="alert">{targetsError}</p>:null}
        {toolKey===COURSE&&!handoff?<div className="teach-fields">
          <label>选择已发布课程<select aria-label="选择课程" value={courseId} disabled={targetsLoading||busy} onChange={e=>{setCourseId(e.target.value);setLessonId('');setResult(null);}}><option value="">请选择课程</option>{courses.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
          {(coursePage>1||coursePage*100<courseTotal)?<div className="teach-pager"><button className="teach-outline" type="button" disabled={coursePage<=1||targetsLoading||busy} onClick={()=>setCoursePage(p=>p-1)}>上一页课程</button><small>第 {coursePage} 页</small><button className="teach-outline" type="button" disabled={coursePage*100>=courseTotal||targetsLoading||busy} onClick={()=>setCoursePage(p=>p+1)}>下一页课程</button></div>:null}
          <label>选择课时<select aria-label="选择课时" value={lessonId} disabled={!courseId||lessonLoading||busy} onChange={e=>{setLessonId(e.target.value);setResult(null);}}><option value="">{lessonLoading?'正在读取课时…':'请选择课时'}</option>{lessons.map(l=><option value={l.id} key={l.id}>{l.position?l.position+'. ':''}{l.title}</option>)}</select></label>
          {lessonError?<p className="teach-error" role="alert">{lessonError}</p>:null}
          {!lessonLoading&&courseId&&!lessons.length&&!lessonError?<p className="teach-muted">该课程没有可读取的已发布课时。</p>:null}
        </div>:<div className="teach-fields"><label>{toolKey===COURSE?'选择当前课堂课时':'选择当前进行中的课堂'}<select aria-label={toolKey===COURSE?'选择课时':'选择课堂'} value={meetingId} disabled={targetsLoading||busy} onChange={e=>{setMeetingId(e.target.value);setResult(null);}}><option value="">请选择</option>{meetings.map(m=><option value={m.id} key={m.id}>{m.className} · {toolKey===COURSE?m.lessonTitle:m.title}</option>)}</select></label>{!targetsLoading&&!meetings.length&&!targetsError?<p className="teach-muted">当前没有可读取的进行中课堂，请联系老师。</p>:null}</div>}
      </>}
      <button type="button" className="km-btn teach-primary" aria-label={toolKey===COURSE?'读取课时概要':'读取课堂计时'} disabled={!toolReady||busy} onClick={()=>void invokeTool()}><Icon name={toolKey===COURSE?'book':'clock'} size={15}/>{busy?'正在读取…':toolKey===COURSE?'读取课时概要':'读取课堂计时'}</button>
    </section>:null}
    {result&&currentTool&&result.name===currentTool.key?<ToolResult name={result.name} data={result.data} onCopy={copy}/>:null}
   </>:<>
    <section className="teach-card"><div className="teach-card-head"><div><h4>官方文本技能</h4><p>安全文字模板，只供查看、复制或明确追加到草稿。</p></div></div>
     {catalog&&!catalog.skills.length&&!catalogLoading?<p className="teach-muted">暂无已授权的文本技能。</p>:null}
     <div className="teach-tool-list">{catalog?.skills.map(s=><button key={s.key} type="button" className={'teach-tool-item'+(skillKey===s.key?' active':'')} aria-pressed={skillKey===s.key} aria-label={'查看技能 '+s.name} disabled={busy||catalogLoading||skillLoading} onClick={()=>void loadSkill(s.key)}><Icon name="file" size={18}/><div><b>{s.name}</b><small>{s.description}</small></div><Icon name="chevronRight" size={15}/></button>)}</div>
    </section>
    {skillLoading?<p className="teach-muted" role="status">正在读取文本模板…</p>:null}
    {skillError?<p className="teach-error" role="alert">{skillError}</p>:null}
    {skill&&currentSkill?<section className="teach-card" data-testid="teaching-skill-preview"><div className="teach-card-head"><div><h4>{skill.name}</h4><p>{skill.description}</p></div></div><pre className="teach-template">{skill.template}</pre><p className="teach-muted">这里只读取文字模板，不安装、执行技能或自动调用{brand.persona}。</p><div className="teach-actions"><button type="button" className="teach-outline" disabled={busy} onClick={()=>void actSkill('copy')}><Icon name="copy" size={14}/>复制技能模板</button>{canInsert?<button type="button" className="km-btn" disabled={busy} onClick={()=>void actSkill('insert')}><Icon name="edit" size={14}/>追加到草稿（不发送）</button>:null}</div></section>:null}
   </>}
  </aside>
 </div>;
}
