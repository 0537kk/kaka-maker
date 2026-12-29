import React,{useEffect,useRef,useState} from 'react';
import {k} from '../cloud.js';
import {Icon} from '../components/Icons.jsx';
import {SAFETY_ROOT,CATEGORIES,STATUSES,AUDIENCES,SHAREABLE,validId,safetyAccess,validPlain,newSafetyRequestId,safeReport} from '../safety-reports.mjs';
import './SafetyReports.css';

const PAGE_SIZE=20,ROLES={student:'学生',teacher:'任课老师',org_admin:'机构管理员'},ACTIONS={submit:'提交反馈',acknowledge:'受理',reply:'回复',close:'关闭'};
const when=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString('zh-CN'):'时间待核对';
const failure=e=>String(e?.message||'暂时不能确认服务器反馈，请稍后重试。');
async function api(session,path,method='GET',body){
 const r=await k.cloud.request({method,path,expectedEpoch:session.epoch,...(body===undefined?{}:{body})});
 if(!r?.ok)throw Object.assign(new Error(r?.error?.message||'无法连接服务器，反馈状态尚未确认。'),{code:r?.error?.code,status:r?.status});
 return r.data;
}
function ListBadge({status}){return <span className={'safety-badge '+status}>{STATUSES[status]}</span>;}

export default function SafetyReports({session,visible=true,notify}){
 const access=safetyAccess(session),read=access.own||access.teacher;
 const [category,setCategory]=useState(''),[audience,setAudience]=useState('org_only'),[classId,setClassId]=useState(''),[description,setDescription]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [classes,setClasses]=useState([]),[classPhase,setClassPhase]=useState('idle'),[classError,setClassError]=useState('');
 const [submitting,setSubmitting]=useState(false),[submitError,setSubmitError]=useState(''),[receipt,setReceipt]=useState(null);
 const [rows,setRows]=useState([]),[total,setTotal]=useState(0),[page,setPage]=useState(1),[status,setStatus]=useState('all'),[listPhase,setListPhase]=useState('idle'),[listError,setListError]=useState('');
 const [detail,setDetail]=useState(null),[detailPhase,setDetailPhase]=useState('idle'),[detailError,setDetailError]=useState('');
 const [action,setAction]=useState(null),[response,setResponse]=useState(''),[confirmedAction,setConfirmedAction]=useState(false),[acting,setActing]=useState(false),[actionError,setActionError]=useState('');
 const alive=useRef(true),listSeq=useRef(0),detailSeq=useRef(0),classSeq=useRef(0),submitLock=useRef(false),actionLock=useRef(false),requestRef=useRef(null),scopeRef=useRef('');
 const detailRef=useRef(detail);detailRef.current=detail;
 const scope=session?.epoch+':'+session?.user?.id+':'+session?.user?.role+':'+access.handoff;scopeRef.current=scope;
 const same=id=>alive.current&&scopeRef.current===id;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;listSeq.current++;detailSeq.current++;classSeq.current++;requestRef.current=null;};},[]);
 async function loadClasses(){
  if(access.handoff||!access.create)return;
  const seq=++classSeq.current,id=scope;setClassPhase('loading');setClassError('');setClasses([]);
  try{
   const r=await api(session,'/api/org/classes?status=active');if(!same(id)||seq!==classSeq.current)return;
   if(!Array.isArray(r?.data))throw Error('没有获得可核对的班级。');
   setClasses(r.data.filter(c=>validId(c?.id)&&c.status==='active'&&validId(c.teacher_id)&&typeof c.name==='string').map(c=>({id:c.id,name:c.name.slice(0,120)})));setClassPhase('ready');
  }catch(e){if(same(id)&&seq===classSeq.current){setClassError(failure(e));setClassPhase('error');}}
 }
 async function loadList(next=page,filter=status){
  if(!read)return;const seq=++listSeq.current,id=scope;setListPhase('loading');setListError('');setRows([]);
  try{
   const r=await api(session,SAFETY_ROOT+'?page='+next+'&page_size='+PAGE_SIZE+'&status='+filter);
   if(!same(id)||seq!==listSeq.current)return;
   if(!Array.isArray(r?.data)||!Number.isSafeInteger(r.total)||r.total<0||r.page!==next||r.page_size!==PAGE_SIZE)throw Error('反馈列表状态尚未核对。');
   const checked=r.data.map(v=>safeReport(v,false,access.teacher));
   if(checked.some(v=>!v))throw Error('反馈列表包含无法确认权限或状态的记录，请刷新。');
   if(access.teacher&&detailRef.current&&!checked.some(v=>v.id===detailRef.current.id)){detailSeq.current++;setDetail(null);setDetailPhase('idle');resetAction();}
   setRows(checked);setTotal(r.total);setPage(next);setListPhase('ready');
  }catch(e){if(same(id)&&seq===listSeq.current){setListError(failure(e));setListPhase('error');if(access.teacher){detailSeq.current++;setDetail(null);setDetailPhase('idle');resetAction();}}}
 }
 useEffect(()=>{
  if(!visible&&access.teacher){detailSeq.current++;setDetail(null);setDetailPhase('idle');resetAction();return;}
  if(visible&&read)void loadList(page,status);
 },[visible,read,scope]);
 useEffect(()=>{
  if(!visible||!access.teacher)return;
  const refresh=()=>{if(!actionLock.current)void loadList(page,status);};
  window.addEventListener('focus',refresh);const t=setInterval(refresh,15000);
  return()=>{window.removeEventListener('focus',refresh);clearInterval(t);};
 },[visible,access.teacher,page,status,scope]);
 function resetAction(){setAction(null);setResponse('');setConfirmedAction(false);setActionError('');}
 async function openDetail(id){
  if(!read||!validId(id)||actionLock.current)return;
  const seq=++detailSeq.current,captured=scope;setDetail(null);setDetailPhase('loading');setDetailError('');resetAction();
  try{
   const r=await api(session,SAFETY_ROOT+'/'+id);
   if(!same(captured)||seq!==detailSeq.current)return;
   const v=safeReport(r?.data,true,access.teacher);
   if(!v||v.id!==id)throw Error('服务器未确认这条反馈记录。');
   setDetail(v);setDetailPhase('ready');
  }catch(e){if(same(captured)&&seq===detailSeq.current){setDetailError(failure(e));setDetailPhase('error');}}
 }
 function change(fn,value){
  if(submitLock.current)return;fn(value);requestRef.current=null;setConfirmed(false);setSubmitError('');setReceipt(null);
 }
 function changeCategory(e){
  const value=e.target.value;change(setCategory,value);
  setAudience('org_only');setClassId('');classSeq.current++;setClassPhase('idle');setClasses([]);
 }
 function changeAudience(value){
  if(value==='org_and_class_teacher'&&!SHAREABLE.has(category))return;
  change(setAudience,value);setClassId('');
  if(value==='org_and_class_teacher'&&!access.handoff)void loadClasses();
  else{classSeq.current++;setClasses([]);setClassPhase('idle');}
 }
 const classReady=audience==='org_only'||access.handoff||classPhase==='ready'&&classes.some(c=>String(c.id)===classId);
 const formReady=access.create&&Object.hasOwn(CATEGORIES,category)&&validPlain(description)&&confirmed&&classReady&&!submitting;
 async function submit(e){
  e.preventDefault();if(!formReady||submitLock.current)return;
  const id=scope,payload={category,audience,confirm_share:true,...(description.trim()?{description:description.trim()}:{}),...(audience==='org_and_class_teacher'&&!access.handoff?{class_id:Number(classId)}:{})};
  const text=JSON.stringify(payload);
  if(requestRef.current?.text!==text)requestRef.current={text,id:newSafetyRequestId()};
  const body={...payload,request_id:requestRef.current.id};
  submitLock.current=true;setSubmitting(true);setSubmitError('');setReceipt(null);
  try{
   const r=await api(session,SAFETY_ROOT,'POST',body);if(!same(id))return;
   const result=safeReport(r?.data,false,false);
   if(!result||result.category!==category||result.audience!==audience||body.class_id!==undefined&&body.class_id!==result.class_id)throw Error('尚未核对本次提交结果，请保持同一内容重试。');
   setReceipt(result);setConfirmed(false);setCategory('');setAudience('org_only');setClassId('');setDescription('');requestRef.current=null;setClasses([]);setClassPhase('idle');
   notify?.('服务器已确认提交安全反馈。','success');if(read)void loadList(1,'all');setStatus('all');
  }catch(e){if(same(id))setSubmitError(failure(e)+'。结果未确认时，保持相同内容可安全重试；修改内容将作为新反馈。');}
  finally{if(same(id)){submitLock.current=false;setSubmitting(false);}}
 }
 function beginAction(next){
  if(actionLock.current||!detail||!access.teacher)return;
  if(next==='acknowledge'&&!detail.can_acknowledge||next==='reply'&&!detail.can_reply)return;
  setAction(next);setResponse('');setConfirmedAction(false);setActionError('');
 }
 async function submitAction(e){
  e.preventDefault();if(!access.teacher||!detail||!confirmedAction||actionError||actionLock.current||!['acknowledge','reply'].includes(action)||action==='reply'&&(!validPlain(response)||!response.trim()))return;
  if(action==='acknowledge'&&!detail.can_acknowledge||action==='reply'&&!detail.can_reply)return;
  const id=scope,report=detail,kind=action;
  const body={revision:report.revision,action:kind,confirm:true,...(kind==='reply'?{response:response.trim()}:{})};
  actionLock.current=true;setActing(true);setActionError('');
  try{
   const r=await api(session,SAFETY_ROOT+'/'+report.id+'/actions','POST',body);
   if(!same(id))return;
   const result=safeReport(r?.data,true,true);if(!result||result.id!==report.id||result.revision<=report.revision)throw Error('处理状态尚未核对，请刷新详情。');
   setDetail(result);resetAction();void loadList(page,status);notify?.('服务器已确认反馈处理。','success');
  }catch(e){if(same(id)){setActionError(failure(e)+'。请刷新详情后再确认，避免重复处理。');setConfirmedAction(false);}}
  finally{if(same(id)){actionLock.current=false;setActing(false);}}
 }
 if(!access.allowed)return null;
 return <section className="safety-page" data-testid="safety-report-page" aria-label="安全反馈">
  <header className="safety-heading"><span className="safety-emblem"><Icon name="lock" size={24}/></span><div><small>安心学习</small><h2>{access.teacher?'教学反馈处理':'安全反馈'}</h2><p>{access.teacher?'仅处理学生明确授权共享、当前仍属于本人任教班的课堂和技术反馈。':'如果遇到不舒服的事情、隐私风险、异常内容或技术问题，可以主动告诉机构管理员。'}</p></div></header>
  <aside className="safety-notice"><b>这里不是紧急救助渠道</b><p>如果你或身边的人可能有危险，请先找可信任的成年人，紧急情况请联系当地应急服务。安全反馈不承诺实时查看或全天候看护。不要填写真实姓名、电话、住址、证件、密钥或其他人的私密信息。</p></aside>
  {access.create&&<form className="safety-card safety-form" onSubmit={submit} data-testid="safety-report-form">
   <h3>提交一条安全反馈</h3>{access.handoff&&<p className="safety-muted">短时课堂仅能提交反馈，不提供历史列表或详情；机构将核对当前课堂。</p>}
   <label>反馈类别<select aria-label="反馈类别" value={category} onChange={changeCategory} disabled={submitting}><option value="">请选择</option>{Object.entries(CATEGORIES).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
   <fieldset disabled={submitting}><legend>谁可以查看这条反馈</legend><label className="safety-choice"><input type="radio" name="safety-audience" aria-label="仅机构管理员" checked={audience==='org_only'} onChange={()=>changeAudience('org_only')}/>仅机构管理员（默认）</label>
    {SHAREABLE.has(category)&&<label className="safety-choice"><input type="radio" name="safety-audience" aria-label="机构管理员和任课老师" checked={audience==='org_and_class_teacher'} onChange={()=>changeAudience('org_and_class_teacher')}/>机构管理员和任课老师（仅课堂学习、技术问题）</label>}
   </fieldset>
   {audience==='org_and_class_teacher'&&SHAREABLE.has(category)&&(access.handoff?<p className="safety-muted">服务端核对当前有效课堂及任课老师，不会选择其他班级。</p>:<label>选择本人班级<select aria-label="选择本人班级" value={classId} disabled={submitting||classPhase!=='ready'} onChange={e=>change(setClassId,e.target.value)}><option value="">{classPhase==='loading'?'正在读取本人有效班级…':'请选择有效任教班'}</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>{classError&&<span className="safety-error">{classError}<button type="button" onClick={loadClasses}>重试读取班级</button></span>}{classPhase==='ready'&&!classes.length&&<small>没有可确认的有效班级，请改为仅机构管理员。</small>}</label>)}
   <label>反馈说明（选填）<textarea aria-label="反馈说明" rows={4} maxLength={500} disabled={submitting} value={description} onChange={e=>change(setDescription,e.target.value)} placeholder="用自己的话描述问题，不要填写个人或他人的私密信息。"/><small>{description.length}/500 字</small></label>
   <p className="safety-muted">只提交你主动填写的类别、范围和文字；不会自动附上对话、作品、文件、截图、路径或日志。身份由服务器核对，这不是匿名投诉。</p>
   <label className="safety-choice"><input type="checkbox" aria-label="确认共享反馈" checked={confirmed} disabled={submitting||!category||!classReady||!validPlain(description)} onChange={e=>setConfirmed(e.target.checked)}/>我确认将这条反馈发送给{AUDIENCES[audience]}，没有附带未经授权的隐私资料。</label>
   {submitError&&<p className="safety-error" role="alert">{submitError}</p>}
   {receipt&&<p className="safety-success" role="status">已提交安全反馈（编号 #{receipt.id}）。服务器已确认接收，不代表已有人即时查看或回复。</p>}
   <button className="km-btn safety-primary" type="submit" disabled={!formReady}>{submitting?'正在核对提交结果…':'提交安全反馈'}</button>
  </form>}
  {read&&<section className="safety-card" data-testid="safety-report-list"><div className="safety-section-head"><h3>{access.teacher?'共享给我的反馈':'我的反馈记录'}</h3><button type="button" className="km-btn" disabled={listPhase==='loading'||acting} onClick={()=>loadList(page,status)}>刷新反馈记录</button></div>
   <label className="safety-filter">状态<select aria-label="反馈状态筛选" value={status} disabled={acting} onChange={e=>{const f=e.target.value;setStatus(f);setDetail(null);setDetailPhase('idle');detailSeq.current++;resetAction();void loadList(1,f);}}><option value="all">全部</option>{Object.entries(STATUSES).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
   {listPhase==='loading'?<p role="status">正在核对反馈记录…</p>:listPhase==='error'?<p role="alert" className="safety-error">{listError}</p>:listPhase==='ready'&&!rows.length?<p className="safety-muted">当前没有符合范围的反馈记录。</p>:<div className="safety-records">{rows.map(r=><article key={r.id} className="safety-record"><div><b>{CATEGORIES[r.category]} · #{r.id}</b><p>{AUDIENCES[r.audience]}{r.class_name?' · '+r.class_name:''}{access.teacher&&r.student_name?' · '+r.student_name:''} · {when(r.created_at)}</p></div><ListBadge status={r.status}/><button type="button" className="km-btn" disabled={acting} onClick={()=>openDetail(r.id)}>查看反馈</button></article>)}</div>}
   {total>PAGE_SIZE&&<div className="safety-section-head"><button type="button" className="km-btn" disabled={page<=1||listPhase==='loading'||acting} onClick={()=>loadList(page-1,status)}>上一页</button><span>第 {page} 页 · 共 {total} 条</span><button type="button" className="km-btn" disabled={page*PAGE_SIZE>=total||listPhase==='loading'||acting} onClick={()=>loadList(page+1,status)}>下一页</button></div>}
  </section>}
  {read&&detailPhase!=='idle'&&<section className="safety-card" data-testid="safety-report-detail"><div className="safety-section-head"><h3>反馈详情</h3><button type="button" className="km-btn" disabled={acting} onClick={()=>{detailSeq.current++;setDetail(null);setDetailPhase('idle');resetAction();}}>关闭详情</button></div>
   {detailPhase==='loading'?<p role="status">正在核对详情…</p>:detailPhase==='error'?<p className="safety-error" role="alert">{detailError}</p>:detail&&<>
    <div className="safety-section-head"><b>{CATEGORIES[detail.category]} · #{detail.id}</b><ListBadge status={detail.status}/></div><p className="safety-muted">{AUDIENCES[detail.audience]}{detail.class_name?' · '+detail.class_name:''}{access.teacher&&detail.student_name?' · '+detail.student_name:''}</p>
    <p className="safety-text">{detail.description||'未填写反馈说明'}</p>
    <h4>处理记录</h4>{detail.actions.length?detail.actions.map(a=><article className="safety-action" key={a.id}><b>{ROLES[a.actor_role]} · {ACTIONS[a.action]}</b><small>{when(a.created_at)}</small>{a.message&&<p className="safety-text">{a.message}</p>}</article>):<p className="safety-muted">暂无处理记录。</p>}
    {access.teacher&&<div className="safety-actions">{detail.can_acknowledge&&<button type="button" className="km-btn" disabled={acting} onClick={()=>beginAction('acknowledge')}>确认已受理</button>}{detail.can_reply&&<button type="button" className="km-btn" disabled={acting} onClick={()=>beginAction('reply')}>回复学生</button>}<button type="button" className="km-btn" disabled={acting} onClick={()=>openDetail(detail.id)}>刷新详情</button></div>}
    {access.teacher&&action&&<form className="safety-treatment" onSubmit={submitAction}><h4>{action==='reply'?'回复学生':'确认受理反馈'}</h4>{action==='reply'&&<label>回复说明<textarea aria-label="回复说明" rows={3} maxLength={500} disabled={acting} value={response} onChange={e=>{setResponse(e.target.value);setConfirmedAction(false);}}/></label>}
     <label className="safety-choice"><input aria-label="确认处理反馈" type="checkbox" checked={confirmedAction} disabled={acting||Boolean(actionError)||action==='reply'&&(!validPlain(response)||!response.trim())} onChange={e=>setConfirmedAction(e.target.checked)}/>确认以本人任课老师身份提交此处理，说明会对反馈学生和机构管理员可见。</label>{actionError&&<p className="safety-error" role="alert">{actionError}</p>}
     <div className="safety-actions"><button type="button" className="km-btn" disabled={acting} onClick={resetAction}>取消处理</button><button type="submit" className="km-btn safety-primary" disabled={!confirmedAction||acting||Boolean(actionError)||action==='reply'&&(!validPlain(response)||!response.trim())}>确认提交处理</button></div></form>}
   </>}
  </section>}
 </section>;
}
