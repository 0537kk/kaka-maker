import React,{useEffect,useRef,useState} from 'react';
import {ShieldCheck,RefreshCw} from 'lucide-react';
import {api,auth,useAuth,fmtTime} from '../api.js';
import {Badge,Button,DataTable,Modal,PageHeader,Select} from '../components.jsx';
import {institutionSecureTransport} from './institution-secure-transport.js';
const ROOT='/org/privacy-requests',PAGE=20;
const STATES={pending:'待机构处理',processing:'清理核对中',completed:'已完成',partial:'部分保留／待核对',rejected:'未批准',withdrawn:'已撤回'};
const REASONS={published_history:'有公开/发布历史，保留',classroom_history:'有班级/课堂历史，保留',assignment_history:'有作业提交，保留',public_share_history:'有公开分享审核历史，保留',hackathon_history:'有竞赛历史，保留',lesson_example_history:'有教学示例历史，保留',legacy_unverified:'旧作品无法证明从未公开，人工核对',draft_changed:'申请后作品变化，需重新申请或人工核对',draft_unavailable:'原作品已不可核对，未执行删除',storage_unverified:'存储无法安全核实，保留并人工核对',storage_cleanup_retry:'存储清理未确认；可重试'};
const safeId=v=>Number.isSafeInteger(v)&&v>0;
function checked(v){
 if(!v||!safeId(v.id)||!safeId(v.student_id)||typeof v.student_name!=='string'||!safeId(v.revision)||!['export','delete'].includes(v.kind)||!Object.hasOwn(STATES,v.status)||
  !v.targets||typeof v.targets.expired_media!=='boolean'||!Array.isArray(v.targets.work_ids)||v.targets.work_ids.length>20||v.targets.work_ids.some(x=>!safeId(x))||!v.results||!Array.isArray(v.results.works)||
  v.results.works.some(w=>!safeId(w.work_id)||!['deleted','retained','cleanup_pending'].includes(w.status)||w.retained_reason!==null&&!Object.hasOwn(REASONS,w.retained_reason)))return null;
 const media=v.results.media;if(media!==null&&(!media||!Number.isSafeInteger(media.cleared)||media.cleared<0||!Number.isSafeInteger(media.already_absent)||media.already_absent<0))return null;
 return {id:v.id,student_id:v.student_id,student_name:v.student_name.slice(0,120),revision:v.revision,kind:v.kind,status:v.status,requested_at:v.requested_at,updated_at:v.updated_at,targets:{expired_media:v.targets.expired_media,work_ids:[...v.targets.work_ids]},results:{media,works:v.results.works.map(w=>({work_id:w.work_id,status:w.status,metadata_removed:w.metadata_removed===true,retained_reason:w.retained_reason}))},can_process:v.can_process===true&&['pending','partial','processing'].includes(v.status)};
}
const newid=()=> 'privacy-'+Array.from(crypto.getRandomValues(new Uint8Array(18)),x=>x.toString(16).padStart(2,'0')).join('');
export function PrivacySecureRequired(){return <main className="card" style={{margin:'6vh auto',maxWidth:560,padding:24}}><h2>隐私处理需要 HTTPS</h2><p>当前地址不是安全连接。请联系机构管理员配置 HTTPS 后再访问，不在此页面发送学生数据或登录凭据。</p></main>;}
function Results({record}){
 const {media,works}=record.results;
 return <div data-testid="privacy-results"><p>已确认的删除结果仅表示当前应用管理的记录及经核验的文件处理结果。不代表备份、WAL、外部供应商或本机文件已物理擦除。</p>{media&&<p>已清理过期临时媒体 {media.cleared} 条，原本已无载荷 {media.already_absent} 条（审核历史保留）。</p>}
 {works.length>0&&<div className="card" style={{padding:12}}>{works.map(w=><div key={w.work_id} className="row between wrap" style={{padding:'5px 0'}}><b>云作品 #{w.work_id}</b><Badge tone={w.status==='deleted'?'green':w.status==='cleanup_pending'?'yellow':'gray'}>{w.status==='deleted'?'已确认清理':w.status==='cleanup_pending'?'待重试确认':'保留／人工核对'}</Badge>{w.retained_reason&&<span className="small muted">{w.metadata_removed?'云端入口已撤销，':' '}{REASONS[w.retained_reason]}</span>}</div>)}</div>}</div>;
}
export function PrivacyOrgPage({user}){
 const secure=institutionSecureTransport(window.location,window.isSecureContext),owner=secure&&user?.role==='org_admin'&&user.capabilities?.includes('privacy.review')?user.id+':'+user.org_id:null;
 const token=auth.token,scope=owner?owner+':'+token:null,scopeRef=useRef(scope);scopeRef.current=scope;
 const [filter,setFilter]=useState('all'),[page,setPage]=useState(1),[listing,setListing]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[detail,setDetail]=useState(null),[detailLoading,setDetailLoading]=useState(false),[decision,setDecision]=useState('approve'),[confirmed,setConfirmed]=useState(false),[reason,setReason]=useState('manual_review_required'),[acting,setActing]=useState(false),[message,setMessage]=useState('');
 const alive=useRef(true),seq=useRef(0),detailSeq=useRef(0),lock=useRef(false),request=useRef(null);
 const same=s=>alive.current&&scopeRef.current===s&&auth.token===token;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;detailSeq.current++;};},[]);
 async function load(){
  if(!scope)return;const key=scope,n=++seq.current;setBusy(true);setError('');setListing(null);
  try{
   const r=await api(ROOT+'?page='+page+'&page_size='+PAGE+'&status='+filter,{expectedToken:token});if(!same(key)||n!==seq.current)return;
   const list=Array.isArray(r?.data)?r.data.map(checked):null;
   if(!list||list.some(x=>!x)||!Number.isSafeInteger(r.total)||r.total<0||r.page!==page||r.page_size!==PAGE)throw Error('隐私申请状态无法核对。');
   setListing({scope,filter,page,list,total:r.total});
  }catch(e){if(same(key)&&n===seq.current)setError(e.message||'无法核对服务器状态');}
  finally{if(same(key)&&n===seq.current)setBusy(false);}
 }
 useEffect(()=>{setDetail(null);setListing(null);setError('');setMessage('');setPage(1);setFilter('all');request.current=null;detailSeq.current++;},[scope]);
 useEffect(()=>{if(scope)void load();},[scope,page,filter]);
 const visible=listing?.scope===scope&&listing?.filter===filter&&listing?.page===page?listing:null;
 function close(){if(lock.current)return;detailSeq.current++;setDetail(null);setDetailLoading(false);setConfirmed(false);request.current=null;}
 async function open(record){
  if(!scope||!visible?.list.some(r=>r.id===record.id)||lock.current)return;
  const key=scope,n=++detailSeq.current;setDetail(null);setDetailLoading(true);setError('');setMessage('');setConfirmed(false);request.current=null;
  try{
   const d=checked((await api(ROOT+'/'+record.id,{expectedToken:token})).data);
   if(!same(key)||n!==detailSeq.current)return;
   if(!d||d.id!==record.id)throw Error('详情无法核对。');
   setDetail({scope,data:d});setDecision(d.status==='pending'?'approve':'retry');
  }catch(e){if(same(key)&&n===detailSeq.current)setError(e.message);}
  finally{if(same(key)&&n===detailSeq.current)setDetailLoading(false);}
 }
 function choose(d){setDecision(d);setConfirmed(false);setMessage('');request.current=null;}
 async function process(){
  const v=detail?.data;if(!v?.can_process||!confirmed||lock.current||detail.scope!==scope)return;
  if(decision==='retry'&&v.status==='pending'||decision!=='retry'&&v.status!=='pending')return;
  const key=scope,n=detailSeq.current,body={revision:v.revision,decision,confirm:true,...(decision==='reject'?{reason}:{})},signature=JSON.stringify(body);
  if(request.current?.signature!==signature)request.current={signature,id:newid()};
  lock.current=true;setActing(true);setMessage('');
  try{
   const r=checked((await api(ROOT+'/'+v.id+'/process',{method:'POST',body:{...body,request_id:request.current.id},expectedToken:token})).data);
   if(!same(key)||n!==detailSeq.current)return;
   if(!r||r.id!==v.id||r.revision<v.revision)throw Error('服务器尚未确认处理结果。');
   setDetail({scope,data:r});setConfirmed(false);setDecision(r.status==='pending'?'approve':'retry');request.current=null;
   setMessage('服务器已确认：'+STATES[r.status]+'。请核对结果，不自动外发。');void load();
  }catch(e){if(same(key)&&n===detailSeq.current){setMessage((e.message||'处理未确认')+'。请保留同一请求重试；若状态冲突，关闭后重新读取。');}}
  finally{lock.current=false;if(same(key)&&n===detailSeq.current)setActing(false);}
 }
 if(!secure)return <PrivacySecureRequired/>;if(!owner)return null;
 const v=detail?.scope===scope?detail.data:null;
 return <><PageHeader title="学生隐私请求管理" icon={ShieldCheck} sub="仅处理本机构正常登录学生主动提出的本人请求；管理端不会读取或下载学生导出文件。" actions={<Button variant="outline" icon={RefreshCw} loading={busy} onClick={load}>刷新申请</Button>}/>
 <div className="card" style={{padding:16,marginBottom:16}}><b>处理边界</b><p>仅确认本人最小数据导出或明确选定的可核验云端私有草稿、已过期媒体临时载荷。保留曾公开、课堂、作业、竞赛、教学示例及机构授权、账本、安全反馈、已受理任务等历史。旧作品不能证明从未公开时转人工核对。无法核验的文件不强删；本机项目、备份和 WAL 不在此流程自动清除。</p></div>
 {error&&<p role="alert" style={{color:'#b45309'}}>{error}</p>}
 <section className="card pad-0" data-testid="privacy-request-admin-page"><div className="row between" style={{padding:14}}><Select aria-label="隐私申请状态筛选" data-testid="privacy-status-filter" style={{width:'auto'}} value={filter} options={[[ 'all','全部'],...Object.entries(STATES)]} onChange={e=>{setFilter(e.target.value);setPage(1);close();}}/><span className="muted">本机构 {visible?.total??0} 条</span></div>
 <DataTable loading={busy} rows={visible?.list||[]} columns={[
 {key:'student',title:'学生',render:r=><><b>{r.student_name}</b><span className="small muted"> #{r.student_id}</span></>},
 {key:'kind',title:'明确请求',render:r=>r.kind==='export'?'本人最小数据导出':'本人指定数据清理'},
 {key:'status',title:'处理状态',render:r=><span data-testid={'privacy-status-'+r.id}><Badge tone={r.status==='completed'?'green':'gray'}>{STATES[r.status]}</Badge></span>},
 {key:'time',title:'申请时间',render:r=>fmtTime(r.requested_at)},
 {key:'action',title:'操作',render:r=><Button variant="soft" size="sm" data-testid={'privacy-review-'+r.id} onClick={()=>open(r)}>{r.can_process?'查看并处理':'查看记录'}</Button>} ]}/>
 <div className="row between" style={{padding:12}}><Button size="sm" variant="outline" disabled={page<=1||busy} onClick={()=>setPage(page-1)}>上一页</Button><span>第 {page} 页</span><Button size="sm" variant="outline" disabled={!visible||page*PAGE>=visible.total||busy} onClick={()=>setPage(page+1)}>下一页</Button></div></section>
 {detailLoading&&!v&&<p>正在核对详情…</p>}
 <Modal open={!!v} title="核对隐私申请" onClose={close} width={620} footer={v?<><Button variant="outline" disabled={acting} onClick={close}>关闭</Button>{v.can_process&&<Button data-testid="privacy-process-submit" disabled={!confirmed||acting} loading={acting} onClick={process}>{decision==='approve'?'确认批准并处理':decision==='retry'?'确认重试清理':'确认不批准'}</Button>}</>:null}>
 {v&&<><p><b>{v.student_name} · #{v.student_id}</b> · 请求 #{v.id} · {v.kind==='export'?'本人数据导出':'清理指定云端数据'} · {STATES[v.status]}</p>
 {v.kind==='delete'?<p>学生明确选择：{v.targets.expired_media?'已过期媒体临时载荷；':''}{v.targets.work_ids.length?'云作品 '+v.targets.work_ids.map(x=>'#'+x).join('、'):'没有指定云作品'}</p>:<p>导出批准后，只有本人正常登录才可主动下载，不向机构展示儿童数据文件。</p>}
 <Results record={v}/>
 {v.can_process&&<><div className="row wrap">{v.status==='pending'?<><Button data-testid="privacy-decision-approve" variant={decision==='approve'?'primary':'outline'} disabled={acting} onClick={()=>choose('approve')}>批准</Button><Button data-testid="privacy-decision-reject" variant={decision==='reject'?'primary':'outline'} disabled={acting} onClick={()=>choose('reject')}>不批准</Button></>:<p>仅重试已经隔离的未确认文件清理，不重新选择或删除其他作品。</p>}</div>
 {decision==='reject'&&<Select value={reason} disabled={acting} options={[['manual_review_required','需人工核对'],['not_applicable','请求不适用于当前记录'],['identity_unverified','身份或授权未核对']]} onChange={e=>{setReason(e.target.value);setConfirmed(false);request.current=null;}}/>}
 <label style={{display:'block',marginTop:14}}><input type="checkbox" data-testid="privacy-process-confirm" checked={confirmed} disabled={acting} onChange={e=>setConfirmed(e.target.checked)}/> 我已明确核对本次学生请求和可处理范围；清楚保留历史证据，不声称全面物理擦除。</label></>}
 {message&&<p role="status">{message}</p>}</>}
 </Modal></>;
}
export function OrgPrivacyRequests(){const {user}=useAuth();return <PrivacyOrgPage user={user}/>;}
