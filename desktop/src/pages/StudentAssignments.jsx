import {brand} from '../brand.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import {requestWorkspaceCloud} from '../classroom-work.mjs';
import {studentAssignmentAccess,assignmentSessionKey,normalizeAssignment,normalizeAssignments,normalizeAttempt,eligibleWorks,normalizeRevisions,normalizeSnapshot,normalizeLearning,submissionKey,submissionPayload,formatServerTime,statusLabel} from './student-assignments.mjs';
import './StudentAssignments.css';

const ROOT='/api/org/assignments',WORKS='/api/org/cloud/works';
const EMPTY={phase:'loading',data:null,error:''};
const errorText=e=>e?.message||'请求未能完成，请稍后重试。';
const newRequestId=()=>globalThis.crypto?.randomUUID?.()||'submit-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2);
function requestFor(session,path,options={}){return requestWorkspaceCloud(k,path,{...options,expectedEpoch:session?.epoch});}

// Every request is scoped to an already-keyed account page and a single input
// selection. The pending render never reads a DTO before it has arrived.
function useLoad(enabled,key,read){
 const [result,setResult]=useState(null),[tick,setTick]=useState(0);
 const identity=String(key)+':'+String(tick);
 useEffect(()=>{
   let live=true;
   if(!enabled){setResult(null);return()=>{live=false;};}
   setResult({identity,...EMPTY});
   Promise.resolve().then(()=>{if(live)return read();}).then(data=>{if(live)setResult({identity,phase:'ready',data,error:''});})
   .catch(e=>{if(live)setResult({identity,phase:'error',data:null,error:errorText(e)});});
   return()=>{live=false;};
 },[enabled,identity]);
 // Changing a selector or refreshing immediately hides stale data, before the effect runs.
 const shown=!enabled?{phase:'idle',data:null,error:''}:result?.identity===identity?result:EMPTY;
 return {...shown,reload:()=>setTick(x=>x+1)};
}
function SectionHeading({icon,title,desc,children}){
 return <div className="sa-section-head"><span className="sa-heading-icon"><Icon name={icon} size={19}/></span><div><h3>{title}</h3>{desc?<p>{desc}</p>:null}</div>{children}</div>;
}
function Notice({error=false,children}){
 return <div className={'sa-notice'+(error?' error':'')} role={error?'alert':'status'}><Icon name={error?'alert':'info'} size={16}/><span>{children}</span></div>;
}
function State({phase,error,reload,loading='正在读取…',empty='暂无记录'}){
 if(phase==='loading'||phase==='idle')return <div className="sa-state" role="status"><span className="spinner"/><b>{loading}</b></div>;
 if(phase==='error')return <div className="sa-state error" role="alert"><Icon name="alert" size={24}/><b>暂时无法读取</b><p>{error}</p>{reload?<button className="sa-outline" type="button" onClick={reload}>重试</button>:null}</div>;
 return <div className="sa-state"><Icon name="book" size={27}/><b>{empty}</b></div>;
}
function Badge({status,closed}){
 return <span className={'sa-badge '+status}>{statusLabel[status]||'状态待确认'}{closed?' · 已关闭':''}</span>;
}
function Pager({data,onPage,label}){
 if(!data||data.total<=data.pageSize&&data.page===1)return null;
 return <div className="sa-pager" aria-label={label}><button type="button" className="sa-outline" disabled={data.page<=1} onClick={()=>onPage(data.page-1)}>上一页</button><span>第 {data.page} 页 · 共 {data.total} 条</span><button type="button" className="sa-outline" disabled={data.page*data.pageSize>=data.total} onClick={()=>onPage(data.page+1)}>下一页</button></div>;
}

function SnapshotPanel({session,preview,onClose}){
 const data=useLoad(true,preview.path,async()=>normalizeSnapshot(await requestFor(session,preview.path),preview.expected));
 const panelRef=useRef(null);
 useEffect(()=>{panelRef.current?.scrollIntoView?.({block:'nearest'});},[]);
 return <section ref={panelRef} className="sa-card sa-snapshot" data-testid="student-assignment-snapshot" aria-label="精确版本快照">
   <SectionHeading icon="fileCode" title={preview.title} desc="只读检查所选择的固定版本，不会执行代码。"><button type="button" className="sa-outline" onClick={onClose}>关闭快照</button></SectionHeading>
   {data.phase==='ready'&&data.data?<><div className="sa-snapshot-meta"><b>版本 r{data.data.number}</b><span>快照 #{data.data.id} · {formatServerTime(data.data.createdAt)}</span></div>
    {data.data.files.length?<div className="sa-files">{data.data.files.map(file=><details key={file.path}><summary><Icon name="file" size={15}/><span>{file.path}</span><small>{file.size!==null?file.size+' B':'文件'}</small></summary>{file.text!==null?<><pre>{file.text}</pre>{file.truncated?<p className="sa-muted">文字较长，仅显示安全预览片段；提交仍以完整服务器快照为准。</p>:null}</>:<p className="sa-muted">此文件只列出名称，不执行或加载媒体、二进制内容。</p>}</details>)}</div>:<p className="sa-muted">该版本没有可显示的文件。</p>}
    {data.data.omitted>0?<p className="sa-muted">另有 {data.data.omitted} 个文件未展开预览。</p>:null}
   </>:<State {...data} loading="正在读取选定快照…"/>}
 </section>;
}

function SubmissionForm({assignment,session,onGoWorkspace,onPreview,onAccepted,onConflict,notify}){
 const [workId,setWorkId]=useState(''),[revisionId,setRevisionId]=useState(''),[note,setNote]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const mounted=useRef(true),locked=useRef(false),requests=useRef(new Map());
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const works=useLoad(true,assignment.id,async()=>eligibleWorks(await requestFor(session,WORKS+'?scope=mine'),session,assignment));
 const work=works.phase==='ready'&&works.data?.find(w=>String(w.id)===workId);
 const revisions=useLoad(Boolean(work),work?.id??'',async()=>normalizeRevisions(await requestFor(session,WORKS+'/'+encodeURIComponent(work.id)+'/revisions'),work.id));
 const rev=work&&revisions.phase==='ready'&&revisions.data?.find(r=>String(r.id)===revisionId&&r.workId===work.id);
 const changeWork=e=>{setWorkId(e.target.value);setRevisionId('');setConfirmed(false);setError('');onPreview(null);};
 const changeRev=e=>{setRevisionId(e.target.value);setConfirmed(false);setError('');onPreview(null);};
 const label=assignment.recipient.status==='returned'?'重新提交作业':'提交作业';
 async function submit(e){
   e.preventDefault();
   if(locked.current||!confirmed||!work||!rev||!assignment.recipient.canSubmit)return;
   let key,payload;
   try{
     key=submissionKey(assignment,work,rev,note);
     let requestId=requests.current.get(key);if(!requestId){requestId=newRequestId();requests.current.set(key,requestId);}
     payload=submissionPayload(assignment,work,rev,note,requestId);
   }catch(e){setError(errorText(e));return;}
   locked.current=true;setBusy(true);setError('');
   try{
     const response=await requestFor(session,ROOT+'/'+assignment.id+'/submissions',{method:'POST',body:payload});
     if(!mounted.current)return;
     const result=normalizeAttempt(response?.data,session,assignment.id,assignment.recipient.id);
     if(result.workId!==work.id||result.workRevisionId!==rev.id)throw new Error('服务器未确认所选版本的提交结果，请使用相同选择重试。');
     notify?.('服务器已确认本次作业提交记录。','success');
     onAccepted(result);
   }catch(e){
     if(!mounted.current)return;
     setError(errorText(e)+'。提交状态可能已变化；网络异常时可保持同一作品和版本重试，不会重复提交。');
     if([403,404,409].includes(e?.status))onConflict(e);
   }finally{if(mounted.current){locked.current=false;setBusy(false);}}
 }
 return <section className="sa-card sa-submit" aria-label="提交作业版本" data-testid="student-assignment-submit">
   <SectionHeading icon="cloudUp" title={assignment.recipient.status==='returned'?'修改后重新提交':'选择一个作品版本'} desc="仅提交已同步到云端的本人作品。老师看到的是你明确选择的那次快照。"/>
   {works.phase!=='ready'?<State {...works} loading="正在读取我的云端作品…"/>:!works.data?.length?<div className="sa-state"><Icon name="cloud" size={28}/><b>还没有符合本作业条件的云端作品</b><p>先在创意工坊完成并同步作品，再回来选择版本。无需把个人作品改成课堂作品。</p>{onGoWorkspace?<button className="km-btn" type="button" onClick={onGoWorkspace}><Icon name="arrowRight" size={15}/>前往创意工坊</button>:null}</div>:<form className="sa-form" onSubmit={submit}>
    <label>选择云端作品<select aria-label="选择云端作品" value={workId} disabled={busy} onChange={changeWork}><option value="">请选择本人云端作品</option>{works.data.map(w=><option value={w.id} key={w.id}>{w.title} · {w.meetingId?'课堂作品':w.classId?'班级作品':'个人作品'}</option>)}</select></label>
    <label>选择提交版本<select aria-label="选择提交版本" value={revisionId} disabled={busy||!work||revisions.phase!=='ready'} onChange={changeRev}><option value="">{work&&revisions.phase==='loading'?'正在读取版本…':'请选择精确版本'}</option>{work&&revisions.phase==='ready'&&revisions.data?.map(r=><option value={r.id} key={r.id}>r{r.number} · {formatServerTime(r.createdAt)} · #{r.id}</option>)}</select></label>
    {work&&revisions.phase==='error'?<Notice error>{revisions.error}<button type="button" className="sa-text-btn" onClick={revisions.reload}>重试</button></Notice>:null}
    {work&&revisions.phase==='ready'&&!revisions.data?.length?<Notice>该作品尚没有可提交的云端快照，请前往工坊同步。</Notice>:null}
    {rev?<div className="sa-choice"><div><b>{work.title} · r{rev.number}</b><small>{work.meetingId?'课堂作品':work.classId?'班级作品':'个人作品'} · 精确快照 #{rev.id}</small></div><button className="sa-outline" type="button" disabled={busy} onClick={()=>onPreview({path:WORKS+'/'+work.id+'/revisions/'+rev.id+'/files',expected:{id:rev.id,workId:work.id},title:'选定作品版本'})}><Icon name="eye" size={14}/>查看选定版本</button></div>:null}
    <label>作品说明（选填）<textarea aria-label="作品说明" rows={3} maxLength={2000} value={note} disabled={busy} placeholder="告诉老师你完成了什么，或这次修改了哪些地方。" onChange={e=>setNote(e.target.value)}/></label>
    <label className="sa-confirm"><input type="checkbox" aria-label="确认仅共享此选定版本" disabled={!rev||busy} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/><span>我确认仅向本作业的授权教师共享所选快照，不会改变原作品归属、自动发布到社区或共享其他版本。</span></label>
    {error?<Notice error>{error}</Notice>:null}
    <button className="km-btn sa-submit-button" type="submit" disabled={!rev||!confirmed||busy}><Icon name="send" size={16}/>{busy?'正在提交…':label}</button>
    <p className="sa-muted">截止时间之后若作业仍可提交，系统会真实记录迟交；退回后重新提交将产生新记录，原版本继续保留。</p>
   </form>}
 </section>;
}

function AttemptHistory({assignment,onPreview}){
 const attempts=assignment.recipient.attempts;
 return <section className="sa-card" data-testid="student-assignment-history">
  <SectionHeading icon="clock" title="我的提交记录" desc="每次提交及老师点评独立保留，不会覆盖旧快照。"/>
  {attempts.length?<div className="sa-attempts">{attempts.map(a=><article key={a.id} className="sa-attempt" data-testid={'student-assignment-attempt-'+a.attemptNo}>
    <div className="sa-attempt-head"><div><b>第 {a.attemptNo} 次提交 · {a.workTitle}</b><p className="sa-muted">快照 #{a.workRevisionId} · {formatServerTime(a.submittedAt)}</p></div><div className="sa-badges"><Badge status={a.status}/>{a.late?<span className="sa-badge late">迟交</span>:null}</div></div>
    {a.note?<div className="sa-note"><span>我的说明</span><p>{a.note}</p></div>:null}
    {a.feedback||a.status==='reviewed'||a.status==='returned'?<div className="sa-feedback"><b>老师点评</b><p>{a.feedback||'老师未填写文字点评。'}</p>{a.reviewedAt?<small>{formatServerTime(a.reviewedAt)}</small>:null}</div>:null}
    <button type="button" className="sa-outline" aria-label={'查看提交快照 '+a.attemptNo} onClick={()=>onPreview({path:ROOT+'/'+assignment.id+'/submissions/'+a.id+'/files',expected:{id:a.workRevisionId,workId:a.workId},title:'第 '+a.attemptNo+' 次提交快照'})}><Icon name="eye" size={14}/>查看提交快照</button>
  </article>)}</div>:<p className="sa-muted">你还没有提交过本作业。</p>}
 </section>;
}

function AssignmentDetail({assignmentId,session,access,notify,onGoWorkspace,onChanged,refreshToken}){
 const detail=useLoad(true,assignmentId+':'+refreshToken,async()=>{
   const a=normalizeAssignment((await requestFor(session,ROOT+'/'+assignmentId))?.data,session);
   if(a.id!==assignmentId)throw new Error('作业详情与所选作业不一致。');return a;
 });
 const [preview,setPreview]=useState(null),[resultMessage,setResultMessage]=useState('');
 const a=detail.phase==='ready'?detail.data:null;
 function accepted(){
   setResultMessage('已确认提交。正在读取最新作业状态和历史记录。');
   setPreview(null);onChanged();detail.reload();
 }
 function conflict(){
   setResultMessage('作业状态或权限已变化，请以重新读取的服务器结果为准。');
   setPreview(null);onChanged();detail.reload();
 }
 return <div className="sa-detail" data-testid="student-assignment-detail">
  {resultMessage?<Notice>{resultMessage}</Notice>:null}
  {a?<><section className="sa-card sa-detail-main"><div className="sa-detail-heading"><div><Badge status={a.recipient.status} closed={a.status==='closed'}/><h3>{a.title}</h3><p>{a.className}{a.lessonTitle?' · '+a.lessonTitle:''}</p></div><button className="sa-outline" type="button" onClick={()=>{setPreview(null);setResultMessage('');detail.reload();onChanged();}}><Icon name="refresh" size={14}/>刷新作业</button></div>
   <div className="sa-meta"><div><small>截止时间（本地时间）</small><b>{a.dueAt?formatServerTime(a.dueAt):'未设截止时间'}</b></div><div><small>作业状态</small><b>{a.status==='closed'?'已关闭':'已下发'}</b></div></div>
   <h4>作业要求</h4><p className="sa-instructions">{a.instructions||'老师没有补充文字要求。'}</p>
  </section>
  {access.submit&&a.recipient.canSubmit?<SubmissionForm key={a.id+':'+(a.recipient.latest?.id||0)} assignment={a} session={session} onGoWorkspace={onGoWorkspace} onPreview={setPreview} onAccepted={accepted} onConflict={conflict} notify={notify}/>:<section className="sa-card"><Notice>{a.recipient.status==='submitted'?'已经提交，等待老师点评；此版本不能被覆盖。':a.recipient.status==='reviewed'?'老师已点评，本作业保留历史记录。':a.status==='closed'?'作业已关闭，不再接受新提交。':'当前不能提交这份作业，请联系老师确认班级或账号权限。'}</Notice></section>}
  <AttemptHistory assignment={a} onPreview={setPreview}/></>:<State {...detail} loading="正在读取作业详情…"/>}
  {preview&&a?<SnapshotPanel key={preview.path} preview={preview} session={session} onClose={()=>setPreview(null)}/>:null}
 </div>;
}
const METRICS=[['attended_meetings','已签到课堂'],['ai_calls','AI 调用次数'],['assigned','已下发作业'],['submitted','已提交'],['reviewed','已点评'],['returned','已退回'],['pending','待提交']];
function LearningRecords({session,onOpenAssignment,access,refreshToken}){
 const [page,setPage]=useState(1);
 const record=useLoad(true,page+':'+refreshToken,async()=>normalizeLearning(await requestFor(session,'/api/org/learning/me?page='+page+'&page_size=30'),session));
 const data=record.phase==='ready'?record.data:null;
 return <div className="sa-learning" data-testid="student-learning-records">
  {!data?<State {...record} loading="正在读取我的学习记录…"/>:<>
   <section className="sa-card"><SectionHeading icon="star" title="我的学习记录" desc="以下为服务器统计的真实本人记录，不估算成绩或完成率。"/>
    <div className="sa-metrics">{METRICS.map(([key,label])=><div key={key}><small>{label}</small><b data-testid={'student-learning-'+key}>{data.summary[key]}</b></div>)}</div>
   </section>
   <div className="sa-learning-grid"><section className="sa-card"><SectionHeading icon="users" title="我的课堂签到" desc="仅显示实际加入并记录签到的课堂。"/>
    {data.attendance.length?<div className="sa-records">{data.attendance.map(m=><article key={m.id}><b>{m.title}</b><p>{m.className}{m.lessonTitle?' · '+m.lessonTitle:''}</p><small>签到 {formatServerTime(m.joinedAt)} · AI {m.aiCalls} 次 · {m.state==='ended'?'已结束':'进行中'}</small></article>)}</div>:<p className="sa-muted">本页没有真实签到记录。</p>}
   </section><section className="sa-card"><SectionHeading icon="book" title="我的作业记录" desc="真实下发、提交及点评状态。"/>
    {data.assignments.length?<div className="sa-records">{data.assignments.map(a=><article key={a.id}><div className="sa-record-head"><b>{a.title}</b><Badge status={a.recipient.status} closed={a.status==='closed'}/></div><p>{a.className} · 下发 {formatServerTime(a.recipient.assignedAt)}</p>{a.recipient.latest?<small>最近提交第 {a.recipient.latest.attemptNo} 次{a.recipient.latest.late?' · 迟交':''} · {formatServerTime(a.recipient.latest.submittedAt)}</small>:null}{access.read?<button type="button" className="sa-text-btn" onClick={()=>onOpenAssignment(a.id)}>查看作业 {a.title}</button>:null}</article>)}</div>:<p className="sa-muted">本页没有作业记录。</p>}
   </section></div>
   <Pager data={data} onPage={setPage} label="学习记录分页"/>
  </>}
 </div>;
}
function StudentAssignmentsInner({session,access,notify,onGoWorkspace}){
 const [tab,setTab]=useState(access.read?'assignments':'learning'),[selected,setSelected]=useState(null),[page,setPage]=useState(1),[refreshToken,setRefreshToken]=useState(0);
 const list=useLoad(access.read&&tab==='assignments',page+':'+refreshToken,async()=>normalizeAssignments(await requestFor(session,ROOT+'?status=all&page='+page+'&page_size=50'),session));
 function openAssignment(id){setSelected(id);setTab('assignments');}
 function changed(){list.reload();}
 const data=list.phase==='ready'?list.data:null;
 return <div className="page-scroll student-assignments" data-testid="student-assignments">
  <header className="sa-hero"><div><span className="sa-kicker"><Icon name="book" size={15}/> {brand.name_en} · 我的作业</span><h2>{session.user.name||'小创客'}，记录你的每一步进步</h2><p>查看老师下发的任务、选择作品版本、阅读老师的点评和自己的学习记录。</p></div><button className="sa-hero-refresh" type="button" onClick={()=>setRefreshToken(n=>n+1)}><Icon name="refresh" size={15}/>刷新页面</button></header>
  <div className="sa-tabs" role="group" aria-label="作业与学习记录">{access.read?<button type="button" aria-pressed={tab==='assignments'} onClick={()=>setTab('assignments')}><Icon name="book" size={16}/>我的作业</button>:null}{access.learning?<button type="button" aria-pressed={tab==='learning'} onClick={()=>setTab('learning')}><Icon name="clock" size={16}/>学习记录</button>:null}</div>
  {tab==='assignments'&&access.read?<div className="sa-grid"><section className="sa-card sa-list" aria-label="已下发作业列表">
    <SectionHeading icon="file" title="我的作业" desc="仅显示已下发给你的任务。"/>
    {data?data.rows.length?<div className="sa-list-items">{data.rows.map(a=><button key={a.id} type="button" aria-pressed={selected===a.id} aria-label={'查看作业 '+a.title} className={'sa-list-item'+(selected===a.id?' active':'')} onClick={()=>openAssignment(a.id)}>
     <Badge status={a.recipient.status} closed={a.status==='closed'}/><b>{a.title}</b><small>{a.className}</small><span className="sa-due">截止：{a.dueAt?formatServerTime(a.dueAt):'未设置'}</span>
    </button>)}</div>:<State phase="ready" empty="老师暂未下发作业"/>:<State {...list} loading="正在读取已下发作业…"/>}
    {data?<Pager data={data} onPage={setPage} label="作业分页"/>:null}
   </section>{selected?<AssignmentDetail key={selected} assignmentId={selected} session={session} access={access} notify={notify} onGoWorkspace={onGoWorkspace} onChanged={changed} refreshToken={refreshToken}/>:<section className="sa-card"><State phase="ready" empty="选择左侧作业，查看任务和提交记录。"/></section>}</div>:<LearningRecords session={session} access={access} onOpenAssignment={openAssignment} refreshToken={refreshToken}/>}
 </div>;
}
export default function StudentAssignments({session,notify,onGoWorkspace}){
 const access=studentAssignmentAccess(session);
 if(!access.read&&!access.learning)return <div className="page-scroll student-assignments" data-testid="student-assignments"><div className="sa-card"><Notice error>当前账号未开通学生作业或学习记录权限，请联系机构管理员。</Notice></div></div>;
 return <StudentAssignmentsInner key={assignmentSessionKey(session)} session={session} access={access} notify={notify} onGoWorkspace={onGoWorkspace}/>;
}
