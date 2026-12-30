import React,{useEffect,useRef,useState} from 'react';
import {k} from '../cloud.js';
import {PRIVACY_ROOT,PRIVACY_CANDIDATES,PRIVACY_STATES,PRIVACY_REASONS,privacyAccess,privacyId,safePrivacy,safeCandidates,safeJsonExport,safeCsvExport} from '../privacy-requests.mjs';
import './StudentPrivacy.css';
const PAGE=20;
const when=t=>t&&Number.isFinite(Date.parse(t))?new Date(t).toLocaleString('zh-CN'):'时间待核对';
async function api(session,path,method='GET',body){
 const r=await k.cloud.request({path,method,expectedEpoch:session.epoch,...(body===undefined?{}:{body})});
 if(!r?.ok)throw Object.assign(new Error(r?.error?.message||'服务器尚未确认，请稍后重试。'),{code:r?.error?.code});
 return r.data;
}
function Results({r}){
 return <div className="privacy-result">{r.results.media&&<p>已确认清除过期临时媒体 {r.results.media.cleared} 条；原本无载荷 {r.results.media.already_absent} 条。审核历史保留。</p>}{r.results.works.map(w=><p key={w.work_id}>云作品 #{w.work_id} · <b>{w.status==='deleted'?'已确认清理':w.status==='cleanup_pending'?'等待机构重试':'保留'}</b>{w.retained_reason?' · '+(w.metadata_removed?'云端入口已撤销，':'')+PRIVACY_REASONS[w.retained_reason]:''}</p>)}</div>;
}
export default function StudentPrivacy({session,notify}){
 const allowed=privacyAccess(session),scope=allowed?session.epoch+':'+session.user.id+':'+session.org.id:null,scopeRef=useRef(scope);scopeRef.current=scope;
 const [kind,setKind]=useState('export'),[media,setMedia]=useState(false),[workIds,setWorkIds]=useState([]),[confirm,setConfirm]=useState(false),[candidates,setCandidates]=useState(null),[list,setList]=useState(null),[filter,setFilter]=useState('all'),[page,setPage]=useState(1),[busy,setBusy]=useState(false),[acting,setActing]=useState(false),[error,setError]=useState(''),[msg,setMsg]=useState(''),[detail,setDetail]=useState(null),[withdraw,setWithdraw]=useState(null);
 const alive=useRef(true),seq=useRef(0),candidateSeq=useRef(0),detailSeq=useRef(0),lock=useRef(false),receipt=useRef(null);
 const same=s=>alive.current&&scopeRef.current===s;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;candidateSeq.current++;detailSeq.current++;receipt.current=null;};},[]);
 async function reload(next=page,status=filter){
  if(!allowed)return;const n=++seq.current,key=scope;setBusy(true);setError('');setList(null);
  try{
   const r=await api(session,PRIVACY_ROOT+'?page='+next+'&page_size='+PAGE+'&status='+status);if(!same(key)||n!==seq.current)return;
   const list=Array.isArray(r?.data)?r.data.map(safePrivacy):null;
   if(!list||list.some(x=>!x)||!Number.isSafeInteger(r.total)||r.total<0||r.page!==next||r.page_size!==PAGE)throw Error('隐私请求状态尚未核对。');
   setList({scope,list,total:r.total,page:next,filter:status});
  }catch(e){if(same(key)&&n===seq.current)setError(e.message);}
  finally{if(same(key)&&n===seq.current)setBusy(false);}
 }
 async function loadCandidates(){
  if(!allowed)return;const key=scope,n=++candidateSeq.current;setCandidates(null);setError('');
  try{const r=safeCandidates(await api(session,PRIVACY_CANDIDATES));if(!same(key)||n!==candidateSeq.current)return;if(!r)throw Error('云作品候选状态尚未核对。');setCandidates(r);}
  catch(e){if(same(key)&&n===candidateSeq.current)setError(e.message);}
 }
 useEffect(()=>{setList(null);setCandidates(null);setDetail(null);setWithdraw(null);setConfirm(false);setWorkIds([]);setMedia(false);receipt.current=null;},[scope]);
 useEffect(()=>{if(allowed)void reload(page,filter);},[scope,page,filter]);
 useEffect(()=>{if(kind==='delete'&&allowed)void loadCandidates();else candidateSeq.current++;},[scope,kind]);
 function changeKind(value){if(lock.current)return;setKind(value);setWorkIds([]);setMedia(false);setConfirm(false);receipt.current=null;setError('');setMsg('');}
 function change(fn){if(lock.current)return;fn();setConfirm(false);receipt.current=null;setError('');}
 async function submit(e){
  e.preventDefault();if(!allowed||!confirm||lock.current||kind==='delete'&&!media&&!workIds.length)return;
  if(kind==='delete'&&workIds.length&&(!candidates||workIds.some(id=>!candidates.data.some(x=>x.work_id===id&&x.eligible))))return;
  const key=scope,body={kind,confirm:true,...(kind==='delete'?{targets:{expired_media:media,work_ids:[...workIds].sort((a,b)=>a-b)}}:{})},signature=JSON.stringify(body);
  if(receipt.current?.signature!==signature)receipt.current={signature,id:privacyId()};
  lock.current=true;setActing(true);setError('');setMsg('');
  try{
   const r=safePrivacy((await api(session,PRIVACY_ROOT,'POST',{...body,request_id:receipt.current.id})).data);
   if(!same(key))return;if(!r||r.kind!==kind)throw Error('服务器尚未核对本次申请。');
   receipt.current=null;setConfirm(false);setWorkIds([]);setMedia(false);setDetail(r);setMsg('机构已收到你的请求；未自动删除或导出数据。');notify?.('隐私申请已提交','success');setPage(1);setFilter('all');void reload(1,'all');
  }catch(e){if(same(key))setError(e.message+'。保持相同选择可以安全重试。');}
  finally{lock.current=false;if(same(key))setActing(false);}
 }
 async function open(row){
  if(!allowed||lock.current)return;const key=scope,n=++detailSeq.current;setDetail(null);setError('');setWithdraw(null);
  try{const r=safePrivacy((await api(session,PRIVACY_ROOT+'/'+row.id)).data);if(same(key)&&n===detailSeq.current){if(!r||r.id!==row.id)throw Error('无法核对申请详情。');setDetail(r);}}
  catch(e){if(same(key)&&n===detailSeq.current)setError(e.message);}
 }
 async function withdrawNow(){
  if(!allowed||!withdraw?.can_withdraw||lock.current)return;const key=scope,record=withdraw;lock.current=true;setActing(true);setError('');
  try{const r=safePrivacy((await api(session,PRIVACY_ROOT+'/'+record.id+'/withdraw','POST',{revision:record.revision,confirm:true})).data);
   if(!same(key))return;if(!r||r.id!==record.id||r.status!=='withdrawn')throw Error('撤回状态尚未确认。');
   setDetail(r);setWithdraw(null);setMsg('已确认撤回待处理请求。');void reload();
  }catch(e){if(same(key))setError(e.message);}
  finally{lock.current=false;if(same(key))setActing(false);}
 }
 async function download(record,format){
  if(!allowed||!record.can_download||lock.current)return;const key=scope;lock.current=true;setActing(true);setError('');setMsg('');
  try{
   const payload=await api(session,PRIVACY_ROOT+'/'+record.id+'/export?format='+format);
   if(!same(key))return;
   const text=format==='json'?safeJsonExport(payload,session.user.id):safeCsvExport(payload);
   if(text===null)throw Error('导出内容未通过固定本人数据格式检查，未保存文件。');
   const blob=new Blob([text],{type:format==='json'?'application/json':'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');
   a.href=url;a.download='student-privacy.'+format;document.body.appendChild(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
   setMsg('已发起本机下载，请妥善保管该文件。没有自动发送给他人。');
  }catch(e){if(same(key))setError(e.message);}
  finally{lock.current=false;if(same(key))setActing(false);}
 }
 if(!allowed)return null;
 const visible=list?.scope===scope&&list?.page===page&&list?.filter===filter?list:null;
 return <section className="privacy-page" data-testid="student-privacy-page">
 <header><span className="privacy-chip">安心学习</span><h2>个人隐私与数据</h2><p>你可以向机构申请下载本人最小学习数据，或申请清理明确选择的本人私有云端草稿和已经过期的临时媒体。机构处理前不会执行清理。</p></header>
 <aside className="privacy-notice"><b>保留重要学习记录</b><p>已有关联课堂、作业、公开、竞赛及教学示例等历史的作品不会删除。旧作品无法确认从未公开、存储异常时将保留人工核对。账号、学籍、机构使用授权记录、账本、安全反馈及已受理任务不在清理范围。你的本机作品、备份和外部服务数据不会自动删除，也不代表物理擦除。</p></aside>
 {error&&<p role="alert" className="privacy-error">{error}</p>}{msg&&<p role="status">{msg}</p>}
 <form className="privacy-card" onSubmit={submit}>
  <h3>新建本人隐私申请</h3>
  <label><input type="radio" name="privacy-kind" data-testid="privacy-kind-export" checked={kind==='export'} disabled={acting} onChange={()=>changeKind('export')}/> 申请导出本人最小数据</label>
  <label><input type="radio" name="privacy-kind" data-testid="privacy-kind-delete" checked={kind==='delete'} disabled={acting} onChange={()=>changeKind('delete')}/> 申请清理指定云端数据</label>
  {kind==='export'?<p>机构批准后，可手动下载 JSON 或 CSV 文件。文件仅包含本人账号必要字段、学习/作业状态、许可状态、本人用量汇总及安全和隐私请求状态，不包含原对话、私密反馈、手机号、密码或其他账号资料。</p>:<>
   <label><input type="checkbox" data-testid="privacy-expired-media" checked={media} disabled={acting} onChange={e=>change(()=>setMedia(e.target.checked))}/> 清理本人已过期的媒体临时载荷（保留审核记录）</label>
   <div className="privacy-between"><b>选择本人云端草稿（至多20个）</b><button type="button" disabled={acting} onClick={()=>{setWorkIds([]);setConfirm(false);void loadCandidates()}}>刷新候选</button></div>
   {!candidates?<p>等待服务器核对作品候选…</p>:<>{candidates.truncated&&<p>仅展示最近100项；其余记录需联系机构核对。</p>}{!candidates.data.length&&<p>暂无云端作品</p>}{candidates.data.map(w=><label className="privacy-work" key={w.work_id}><input type="checkbox" data-testid={'privacy-work-'+w.work_id} checked={workIds.includes(w.work_id)} disabled={acting||!w.eligible||!workIds.includes(w.work_id)&&workIds.length>=20} onChange={e=>change(()=>setWorkIds(prev=>e.target.checked?[...prev,w.work_id]:prev.filter(id=>id!==w.work_id)))}/><span>{w.title||'未命名作品'} #{w.work_id}<small>{w.eligible?'候选草稿，最终由机构核对':PRIVACY_REASONS[w.retained_reason]||'保留'}</small></span></label>)}</>}
  </>}
  <label className="privacy-confirm"><input type="checkbox" data-testid="privacy-request-confirm" checked={confirm} disabled={acting} onChange={e=>setConfirm(e.target.checked)}/> 我明确确认提交此本人请求，理解必须经机构核对；清理经确认可能不可恢复，不会自动删除本机作品。</label>
  <button className="privacy-primary" data-testid="privacy-request-submit" type="submit" disabled={acting||!confirm||kind==='delete'&&!media&&!workIds.length}>明确提交申请</button>
 </form>
 <section className="privacy-card"><div className="privacy-between"><h3>我的隐私申请</h3><button type="button" disabled={busy||acting} onClick={()=>reload()}>刷新状态</button></div>
 <label>处理状态 <select aria-label="我的隐私申请状态" value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);setDetail(null);setWithdraw(null);}}><option value="all">全部</option>{Object.entries(PRIVACY_STATES).map(([id,label])=><option value={id} key={id}>{label}</option>)}</select></label>
 {busy&&!visible?<p>正在读取本人申请…</p>:!visible?.list.length?<p>暂无确认记录。</p>:visible.list.map(r=><div className="privacy-row" key={r.id}><button type="button" data-testid={'privacy-detail-'+r.id} onClick={()=>open(r)} disabled={acting}>{r.kind==='export'?'数据导出':'指定数据清理'} #{r.id} · {when(r.requested_at)}</button><b data-testid={'privacy-status-'+r.id}>{PRIVACY_STATES[r.status]}</b></div>)}
 <div className="privacy-between"><button type="button" disabled={page<=1||busy} onClick={()=>setPage(page-1)}>上一页</button><span>第 {page} 页</span><button type="button" disabled={!visible||visible.total<=page*PAGE||busy} onClick={()=>setPage(page+1)}>下一页</button></div>
 {detail&&<div className="privacy-detail" data-testid="privacy-own-detail"><h4>本人请求 #{detail.id} · {PRIVACY_STATES[detail.status]}</h4><Results r={detail}/>
   {detail.can_download&&<div className="privacy-between"><button type="button" data-testid={'privacy-download-json-'+detail.id} disabled={acting} onClick={()=>download(detail,'json')}>下载 JSON</button><button type="button" data-testid={'privacy-download-csv-'+detail.id} disabled={acting} onClick={()=>download(detail,'csv')}>下载 CSV</button></div>}
   {detail.can_withdraw&&!withdraw&&<button type="button" data-testid={'privacy-withdraw-'+detail.id} disabled={acting} onClick={()=>setWithdraw(detail)}>撤回未处理申请</button>}
   {withdraw&&<div className="privacy-between"><p>确定撤回此待处理申请？</p><button type="button" disabled={acting} onClick={()=>setWithdraw(null)}>取消</button><button type="button" className="privacy-primary" data-testid="privacy-withdraw-confirm" disabled={acting} onClick={withdrawNow}>确认撤回</button></div>}
   <p>清理状态不代表备份、WAL 或外部服务中数据已物理擦除。下载文件请自己妥善保管。</p>
 </div>}</section>
 </section>;
}
