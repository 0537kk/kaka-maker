import React,{useEffect,useRef,useState} from 'react';
import {Activity,AlertTriangle,Clock,Database,Info,RefreshCw,Server,ShieldCheck} from 'lucide-react';
import {auth,fmtNum,useAuth} from '../api.js';
import {Badge,Button,EmptyState,Loading,PageHeader,StatCard} from '../components.jsx';
import {institutionSecureTransport} from './institution-secure-transport.js';
import {operationsAccess,readOperationsStatus} from './operations-policy.js';
import OperationsMaintenancePanel from './OperationsMaintenancePanel.jsx';

const CHECK_NAMES={database:'数据库',schema:'数据库架构',cloud_storage:'云端私有存储',admin_web:'管理端资源'};
const CHECK_STATES={ok:'正常',mismatch:'版本不匹配',unavailable:'不可用'};
const REQUEST_NAMES={total:'已完成响应总数',success:'成功响应 · 2xx',redirect:'重定向 · 3xx',client_error:'客户端错误 · 4xx',server_error:'服务端错误 · 5xx',other:'其他状态'};
const REQUEST_TONES={total:'blue',success:'green',redirect:'gray',client_error:'amber',server_error:'red',other:'gray'};
const transport=()=>institutionSecureTransport(window.location,window.isSecureContext);

export function OperationsSecureRequired(){
 return <main className="center-screen" data-testid="operations-https-required"><ShieldCheck size={40}/><h2>系统运行监控需 HTTPS 安全连接</h2><p className="muted" style={{maxWidth:480}}>远程明文 HTTP 不发送管理端凭据或运行状态请求。请使用可信 HTTPS 入口；仅本机 localhost / 127.0.0.1 / ::1 安全上下文允许开发测试。</p></main>;
}

function Notice({children,error=false}){
 return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'12px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={16}/>:<Info size={16}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;
}
function uptimeLabel(seconds){
 const days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);
 return (days?fmtNum(days)+' 天 ':'')+hours+' 时 '+minutes+' 分 '+seconds%60+' 秒';
}
function Snapshot({data}){
 return <>
  <section className="card" style={{padding:16,marginBottom:16}}>
   <div className="row between wrap"><div><b>服务状态</b><div className="small muted">{data.service}</div></div>
    <span data-testid="operations-ready"><Badge dot tone={data.ready?'green':'red'}>{data.ready?'已就绪':'未就绪'}</Badge></span>
   </div>
   <div className="grid g2" style={{gap:12,marginTop:14}}>
    <div data-testid="operations-version"><span className="small muted">服务版本</span><div style={{fontWeight:600}}>{data.version}</div></div>
    <div data-testid="operations-schema-version"><span className="small muted">数据库架构版本</span><div style={{fontWeight:600}}>{data.schema_version===null?'未能读取':data.schema_version}</div></div>
    <div data-testid="operations-uptime"><span className="small muted">本次进程已运行</span><div style={{fontWeight:600}}>{uptimeLabel(data.uptime_seconds)}</div></div>
    <div data-testid="operations-checked-at"><span className="small muted">服务器检查时间（UTC）</span><div style={{fontWeight:600}}><time dateTime={data.checked_at}>{data.checked_at.replace('T',' ').replace(/\.\d{3}Z$/,' UTC')}</time></div></div>
   </div>
  </section>
  <section className="card" style={{padding:16,marginBottom:16}}>
   <div className="row between"><b>基础就绪检查</b><span className="small muted">当前服务返回的有限状态</span></div>
   {Object.entries(CHECK_NAMES).map(([key,label],index)=><div key={key} data-testid={'operations-check-'+key} className="row between" style={{padding:'12px 0',borderTop:index?'1px solid var(--border, #e5e7eb)':'none'}}><span className="row">{key==='database'||key==='schema'?<Database size={16}/>:<Server size={16}/>} {label}</span><Badge dot tone={data.checks[key]==='ok'?'green':data.checks[key]==='mismatch'?'amber':'red'}>{CHECK_STATES[data.checks[key]]}</Badge></div>)}
  </section>
  <section>
   <div className="row between wrap" style={{margin:'0 0 10px'}}><b>HTTP 响应累计次数</b><span className="small muted">截至本次检查前已完成的响应</span></div>
   <div className="grid g2" style={{gap:12}}>{Object.entries(REQUEST_NAMES).map(([key,label])=><div data-testid={'operations-requests-'+key} key={key}><StatCard label={label} value={fmtNum(data.requests[key])} icon={key==='total'?Activity:key==='server_error'||key==='client_error'?AlertTriangle:Clock} tone={REQUEST_TONES[key]}/></div>)}</div>
   <p className="small muted" style={{marginTop:12}}>计数属于当前服务进程，重启会重新累计；本次读取在响应完成后才计入。4xx / 5xx 为 HTTP 状态类别，不是已确认的故障原因或受影响用户数。</p>
  </section>
 </>;
}
function OperationsDashboard({user}){
 // This component is keyed by the authorized user ID. Lock the credential
 // to this mounted session; cross-tab token changes require re-opening it.
 const [token]=useState(()=>auth.token);
 const [state,setState]=useState({phase:'loading',data:null,error:''});
 const current=useRef(null),mounted=useRef(false);
 const valid=()=>mounted.current&&Boolean(token)&&auth.token===token&&transport();
 const invalidate=()=>{
  current.current?.abort();current.current=null;
  if(mounted.current)setState({phase:'error',data:null,error:'登录状态已变化，请重新登录并打开运行监控。',sessionChanged:true});
 };
 async function load(){
  if(current.current)return;
  if(!valid()){invalidate();return;}
  const controller=new AbortController();current.current=controller;
  setState({phase:'loading',data:null,error:''});
  try{
   const data=await readOperationsStatus({user,token,signal:controller.signal});
   if(current.current!==controller)return;
   if(!valid()){invalidate();return;}
   setState({phase:'success',data,error:''});
  }catch(e){
   if(current.current!==controller)return;
   if(!valid()){invalidate();return;}
   if(e?.invalidSession===true){
    // Only invalidate the session from which this exact request was sent.
    auth.clear();auth.notice='登录状态已失效，请重新登录。';
    window.dispatchEvent(new CustomEvent('kaka:unauthorized'));
    invalidate();return;
   }
   setState({phase:'error',data:null,error:e?.status===403||e?.status===404?'当前账号无权读取运行状态，请联系平台管理员确认权限。':'运行状态未能核对，请稍后手动刷新。'});
  }finally{if(current.current===controller)current.current=null;}
 }
 useEffect(()=>{
  mounted.current=true;
  const changed=()=>{if(auth.token!==token)invalidate();};
  window.addEventListener('storage',changed);
  window.addEventListener('kaka:unauthorized',changed);
  void load();
  return()=>{mounted.current=false;current.current?.abort();current.current=null;window.removeEventListener('storage',changed);window.removeEventListener('kaka:unauthorized',changed);};
 },[]);
 const changed=auth.token!==token||state.sessionChanged===true;
 const data=changed?null:state.data,loading=!changed&&state.phase==='loading';
 return <>
  <PageHeader title="系统运行监控" icon={Activity} sub="仅查看当前云端服务的基础就绪状态与有限匿名 HTTP 计数。" actions={<Button data-testid="operations-refresh" type="button" icon={RefreshCw} variant="outline" loading={loading} disabled={changed} onClick={()=>void load()}>刷新运行状态</Button>}/>
  <Notice>以下数据来自当前服务的进程累计统计及手动读取的检查快照，不是外部实时监控，也不代表 AI 模型、微信、短信、付款等外部服务已实测成功。本页不展示请求地址、用户、机构、密钥或错误详情，不自动告警外发。</Notice>
  <main data-testid="operations-status" aria-busy={loading}>
   {changed?<Notice error>登录状态已变化，请重新登录并打开运行监控。</Notice>:loading?<Loading text="正在读取实际运行状态…"/>:data?<Snapshot data={data}/>:<Notice error>{state.error||'运行状态未能核对，请稍后手动刷新。'}</Notice>}
  </main>
  <OperationsMaintenancePanel user={user} token={token} sessionChanged={changed}/>
 </>;
}
export function OperationsStatusPage({user}){
 if(!transport())return <OperationsSecureRequired/>;
 if(!operationsAccess(user))return <EmptyState icon={ShieldCheck} title="无权读取运行状态" desc="此页仅供具有运行监控权限的平台管理员读取。"/>;
 return <OperationsDashboard key={user.id} user={user}/>;
}
export default function AdminOperations(){const {user}=useAuth();return <OperationsStatusPage user={user}/>;}
