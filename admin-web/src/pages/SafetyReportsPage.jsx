import React,{useEffect,useRef,useState} from 'react';
import {AlertTriangle,Info,RefreshCw,ShieldCheck,MessageSquare,Clock} from 'lucide-react';
import {institutionSecureTransport} from './institution-secure-transport.js';
import {api,fmtTime,useAuth} from '../api.js';
import {Badge,Button,DataTable,Field,Loading,Modal,PageHeader,Select,StatCard,Textarea} from '../components.jsx';
import {SAFETY_CATEGORIES,SAFETY_AUDIENCES,SAFETY_STATUSES,SAFETY_ACTIONS,SAFETY_ROLES,safetyOrgAccess,safetyAggregateAccess,parseSafetyReportPage,verifySafetyDetail,safetyReportActions,safetyActionBody,verifySafetyUpdate,parseSafetySummary,safetyReportFailure} from './safety-report-policy.js';

const PAGE_SIZE=20;
const SAFETY_NOTICE='安全反馈是学生主动提交的内部问题记录，不是紧急报警或外部求助服务；不能保证即时响应、危险解除或实际问题解决。遇现实中的即时危险，请及时联系可信成年人或当地紧急求助渠道。';
const PRIVACY_NOTICE='只查看学生主动提交的简短文本及本反馈的处理记录。不读取私人作品、聊天、项目文件、整段日志、截图或个人证件，不自动联系外部人员。';
const ownerKey=u=>safetyOrgAccess(u)?u.org_id+':'+u.id:null;
const secureTransport=()=>institutionSecureTransport(window.location,window.isSecureContext);
function safetyApi(path,options){if(!secureTransport())throw Error('安全反馈需 HTTPS。');return api(path,options);}
export function SafetyReportSecureRequired(){return <main className="center-screen" data-testid="safety-report-https-required"><ShieldCheck size={40}/><h2>安全反馈需 HTTPS 安全连接</h2><p className="muted" style={{maxWidth:480}}>为了保护学生反馈正文及登录身份，本页面不会在远程明文 HTTP 连接发送凭据或读取、提交反馈。请使用机构提供的可信 HTTPS 入口；仅本机 localhost / 127.0.0.1 / ::1 安全上下文允许开发测试。</p></main>;}

const CONFIRM_LABELS={acknowledge:'确认标记已受理（不表示已响应现实紧急情况）',reply:'确认回复将由该学生本人查看（不是外部消息）',close:'确认结束本条内部处理（不代表危险已解除或问题已解决）'};
const SUBMIT_LABELS={acknowledge:'确认标记受理',reply:'确认记录学生回复',close:'确认结束处理'};
function Notice({children,error=false}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'10px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Status({status,id}){return <span data-testid={'safety-report-status-'+id}><Badge dot tone={status==='replied'?'blue':status==='closed'?'gray':'amber'}>{SAFETY_STATUSES[status]}</Badge></span>;}
function RowActions({row,user,disabled,onSelect}){
 const actions=safetyReportActions(row,user);
 return <div className="actions wrap"><Button data-testid={'safety-report-detail-'+row.id} type="button" size="sm" variant="outline" disabled={disabled} onClick={()=>onSelect(row,null)}>查看反馈</Button>
 {Object.entries(actions).filter(([,ok])=>ok).map(([action])=><Button key={action} data-testid={'safety-report-'+action+'-'+row.id} type="button" size="sm" variant="outline" disabled={disabled} onClick={()=>onSelect(row,action)}>{SAFETY_ACTIONS[action]}</Button>)}</div>;
}
function FeedbackDetail({selected,user,onClose,onChanged}){
 const owner=ownerKey(user),id=selected.row.id,path='/org/safety-reports/'+id;
 const [record,setRecord]=useState(null),[action,setAction]=useState(selected.action),[response,setResponse]=useState(''),[confirmed,setConfirmed]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const alive=useRef(false),lock=useRef(false),ownerRef=useRef(owner),seq=useRef(0),ctrl=useRef(null),latest=useRef(selected.row);ownerRef.current=owner;
 const current=n=>alive.current&&ownerRef.current===owner&&(n===undefined||seq.current===n);
 useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;seq.current++;ctrl.current?.abort();latest.current=null;};},[]);
 async function load(){
  const n=++seq.current;ctrl.current?.abort();const c=new AbortController();ctrl.current=c;setLoading(true);setRecord(null);setResponse('');setConfirmed(false);setError('');
  try{const r=verifySafetyDetail((await safetyApi(path,{signal:c.signal}))?.data,latest.current);if(!current(n))return;latest.current=r;setRecord(r);}
  catch(e){if(current(n)&&e?.name!=='AbortError'){setRecord(null);setError(e?.status===403||e?.status===404?safetyReportFailure(e):'安全反馈详情未能核对，未展示原正文。请重新读取。');}}
  finally{if(current(n))setLoading(false);}
 }
 const actions=record?safetyReportActions(record,user):{},allowed=Boolean(action&&actions[action]&&record&&!loading&&!busy);
 function payload(){try{return allowed?safetyActionBody(record,action,response,confirmed):null;}catch{return null;}}
 function switchAction(next){if(lock.current||!actions[next])return;setAction(next);setResponse('');setConfirmed(false);setError('');}
 function close(){if(!lock.current)onClose();}
 async function submit(){
  const body=payload(),before=record;if(!body||lock.current||!allowed)return;lock.current=true;setBusy(true);setConfirmed(false);setError('');
  try{const reply=await safetyApi(path+'/actions',{method:'POST',body});if(!current())return;const r=verifySafetyUpdate(reply?.data,before,action,body);
   void Promise.resolve(onChanged(r)).catch(()=>{});onClose();
  }catch(e){if(current()){
    const message=safetyReportFailure(e);
    if([403,404].includes(e?.status)){setRecord(null);setResponse('');setConfirmed(false);setError(message);}
    else{await load();if(current())setError(message);}
  }}finally{lock.current=false;if(current())setBusy(false);}
 }
 const title=action==='acknowledge'?'标记安全反馈已受理':action==='reply'?'记录面向学生的回复':action==='close'?'结束安全反馈内部处理':'安全反馈详情';
 return <Modal open width={650} title={title} onClose={close} footer={<><Button type="button" variant="outline" disabled={busy} onClick={close}>关闭</Button>{action&&<Button type="button" variant={action==='close'?'danger':'primary'} loading={busy} disabled={!payload()} onClick={submit}>{SUBMIT_LABELS[action]}</Button>}</>}>
 <Notice>{PRIVACY_NOTICE}</Notice>{error&&<Notice error>{error}</Notice>}
 {loading?<Loading text="正在核对本条反馈的授权详情…"/>:!record?<Button type="button" size="sm" variant="outline" onClick={()=>void load()}>重新读取授权详情</Button>:<>
 <div className="pay-order-box" style={{margin:'12px 0'}}><div><div className="po-k">反馈类别</div><b>{SAFETY_CATEGORIES[record.category]}</b></div><div><div className="po-k">当前处理状态</div><Status status={record.status} id={'detail-'+record.id}/></div>
 <div><div className="po-k">学生提交时的身份快照</div><b style={{overflowWrap:'anywhere'}}>{record.student_name}</b></div><div><div className="po-k">学生明确的可见范围</div><span>{SAFETY_AUDIENCES[record.audience]}</span></div>
 {record.class_name&&<div><div className="po-k">学生选择的班级背景</div><span>{record.class_name}</span></div>}<div><div className="po-k">提交时间 · 修订 {record.revision}</div><span>{fmtTime(record.created_at)}</span></div></div>
 {record.audience==='org_only'&&<Notice>本反馈仅允许机构管理员处理，不因学生任课关系自动向老师开放。</Notice>}
 <div className="card" style={{padding:12,margin:'12px 0'}}><h4>学生主动填写的简短描述（纯文本）</h4><pre data-testid="safety-report-description" style={{fontFamily:'inherit',whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:'8px 0 0',lineHeight:1.6}}>{record.description||'学生未填写进一步说明。'}</pre></div>
 <div className="card" data-testid="safety-report-actions" style={{padding:12,margin:'12px 0'}}><h4>内部处理历史（面向该学生本人）</h4>{record.actions.map(a=><div key={a.id} style={{borderBottom:'1px solid #e9eef6',padding:'9px 0'}}><div className="row between wrap"><b className="small">{SAFETY_ROLES[a.actor_role]} · {SAFETY_ACTIONS[a.action]}</b><span className="small muted">{fmtTime(a.created_at)}</span></div>{a.message&&<div style={{marginTop:4,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{a.message}</div>}</div>)}</div>
 {!action?<><Notice>{SAFETY_NOTICE}</Notice><div className="row wrap">{Object.entries(actions).filter(([,ok])=>ok).map(([next])=><Button data-testid={'safety-detail-'+next} variant="outline" type="button" key={next} onClick={()=>switchAction(next)}>{SAFETY_ACTIONS[next]}</Button>)}</div></>:!actions[action]?<Notice error>此动作当前不再可用；请根据最新反馈状态重新选择。</Notice>:<>
 <Notice>{action==='acknowledge'?'受理仅标记本机构开始内部处理；不会自动报警、发消息或保证即时响应。':action==='reply'?'仅记录面向提交该反馈的学生本人的简短回复，不发送短信、微信、邮件或其他外部消息。请勿写入其他学员身份、联系方式、证件或私人日志。':'结束仅变更本条反馈的内部办理状态，保留原反馈及处理历史。不能保证现实危险已经解除或实际问题得到解决。'} {SAFETY_NOTICE}</Notice>
 <Field label={action==='reply'?'面向学生的简短回复（必填）':'面向学生的内部处理说明（选填）'} required={action==='reply'} hint="最多500字符，纯文本；不要填写私人资料或粘贴其他日志。"><Textarea aria-label="面向学生的反馈回复" data-testid="safety-report-response" rows={4} maxLength={500} value={response} disabled={busy} onChange={e=>{setResponse(e.target.value);setConfirmed(false);setError('');}}/></Field>
 <label className="row" style={{fontWeight:600,alignItems:'flex-start',gap:8,margin:'12px 0'}}><input type="checkbox" aria-label={CONFIRM_LABELS[action]} data-testid="safety-report-confirm" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/><span>{CONFIRM_LABELS[action]}</span></label>
 {Object.entries(actions).some(([k,v])=>k!==action&&v)&&<div className="row wrap"><span className="small muted">改为其他处理动作：</span>{Object.entries(actions).filter(([k,v])=>k!==action&&v).map(([k])=><Button type="button" variant="outline" size="sm" key={k} data-testid={'safety-detail-'+k} disabled={busy} onClick={()=>switchAction(k)}>{SAFETY_ACTIONS[k]}</Button>)}</div>}
 </>}
 </>}
 </Modal>;
}
export function SafetyReportsOrgPage({user}){
 const secure=secureTransport(),owner=secure?ownerKey(user):null,ownerRef=useRef(owner);ownerRef.current=owner;
 const [state,setState]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[page,setPage]=useState(1),[filter,setFilter]=useState(''),[selected,setSelected]=useState(null);
 const alive=useRef(false),seq=useRef(0),requestKey=owner?owner+':'+filter+':'+page:null,keyRef=useRef(requestKey);keyRef.current=requestKey;
 async function load(){const n=++seq.current,captured=requestKey;if(!captured)return;setLoading(true);setError('');
  try{const params=new URLSearchParams({page:String(page),page_size:String(PAGE_SIZE),...(filter?{status:filter}:{})});const r=parseSafetyReportPage(await safetyApi('/org/safety-reports?'+params),page,filter);if(alive.current&&keyRef.current===captured&&seq.current===n)setState({key:captured,...r});}
  catch{if(alive.current&&keyRef.current===captured&&seq.current===n){setState(null);setError('本机构安全反馈列表未能核对，请刷新。');}}
  finally{if(alive.current&&keyRef.current===captured&&seq.current===n)setLoading(false);}
 }
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;};},[]);useEffect(()=>{setSelected(null);setNotice('');setFilter('');setPage(1);},[owner]);useEffect(()=>{if(requestKey)void load();},[requestKey]);
 if(!secure)return <SafetyReportSecureRequired/>;if(!owner)return null;
 const visible=state?.key===requestKey?state:null,rows=visible?.rows||[],total=visible?.total||0;
 function select(row,action){if(loading||!visible||!rows.some(r=>r.id===row.id))return;setSelected({owner,row,action});setNotice('');}
 function changed(r){if(!alive.current||ownerRef.current!==owner)return;setNotice('服务器已更新该条反馈的内部处理状态：'+SAFETY_STATUSES[r.status]+'。未自动外发或保证现实问题已解决。');void load();}
 return <><PageHeader title="学生安全反馈处理" icon={ShieldCheck} sub="仅本机构授权范围内的学生主动安全反馈；列表只展示必要元数据，点击记录才读取对应文本。" actions={<Button variant="outline" type="button" icon={RefreshCw} loading={loading} onClick={()=>{setNotice('');void load();}}>刷新安全反馈</Button>}/>
 <Notice error>{SAFETY_NOTICE}</Notice><Notice>{PRIVACY_NOTICE} 敏感类反馈仅机构管理员可处理，普通课堂和技术类只有学生明确共享且符合当前任课范围的老师可处理。</Notice>
 {error&&<Notice error>{error}</Notice>}{notice&&<Notice>{notice}</Notice>}
 <section className="card pad-0" data-testid="safety-report-list">
 <div className="row between wrap" style={{padding:'14px 16px'}}><Select aria-label="安全反馈状态筛选" data-testid="safety-report-status-filter" style={{width:'auto'}} value={filter} options={[['','全部处理状态'],...Object.entries(SAFETY_STATUSES)]} onChange={e=>{setFilter(e.target.value);setPage(1);setNotice('');}}/><span className="small muted">本机构共 {total} 条反馈记录</span></div>
 <DataTable rows={rows} loading={loading} emptyText="暂无安全反馈记录" columns={[
 {key:'category',title:'反馈类别',render:r=><b>{SAFETY_CATEGORIES[r.category]}</b>},
 {key:'student',title:'学生提交时的身份',render:r=><div><b style={{overflowWrap:'anywhere'}}>{r.student_name}</b><div className="small muted">学员 #{r.student_id}{r.class_name?' · '+r.class_name:''}</div></div>},
 {key:'audience',title:'学生明确的可见范围',render:r=><div className="small">{SAFETY_AUDIENCES[r.audience]}</div>},
 {key:'status',title:'内部处理状态',render:r=><Status status={r.status} id={r.id}/>},
 {key:'date',title:'提交 / 最近更新',render:r=><div className="small muted">{fmtTime(r.created_at)}<br/>{fmtTime(r.updated_at)}</div>},
 {key:'ops',title:'操作',render:r=><RowActions row={r} user={user} disabled={loading} onSelect={select}/>}
 ]}/>
 {total>PAGE_SIZE&&<div className="row between" style={{padding:12}}><Button type="button" size="sm" variant="outline" disabled={loading||page<=1} onClick={()=>setPage(p=>p-1)}>上一页</Button><span className="small muted">第 {page} / {Math.ceil(total/PAGE_SIZE)} 页</span><Button type="button" size="sm" variant="outline" disabled={loading||page*PAGE_SIZE>=total} onClick={()=>setPage(p=>p+1)}>下一页</Button></div>}</section>
 {selected?.owner===owner&&<FeedbackDetail key={owner+':'+selected.row.id+':'+(selected.action||'detail')} selected={selected} user={user} onClose={()=>setSelected(old=>old?.owner===owner&&old.row.id===selected.row.id?null:old)} onChanged={changed}/>}
 </>;
}
export function OrgSafetyReports(){const {user}=useAuth();return <SafetyReportsOrgPage user={user}/>;}

export function SafetyReportsGlobalPage({user}){
 const secure=secureTransport(),owner=secure&&safetyAggregateAccess(user)?String(user.id):null,ownerRef=useRef(owner);ownerRef.current=owner;
 const [period,setPeriod]=useState(30),[state,setState]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const alive=useRef(false),seq=useRef(0),key=owner?owner+':'+period:null,keyRef=useRef(key);keyRef.current=key;
 async function load(){const captured=key,n=++seq.current;if(!captured)return;setLoading(true);setError('');setState(null);
  try{const r=parseSafetySummary(await safetyApi('/admin/safety-reports/summary?period_days='+period),period);if(alive.current&&keyRef.current===captured&&seq.current===n)setState({key:captured,data:r});}
  catch{if(alive.current&&keyRef.current===captured&&seq.current===n){setState(null);setError('全局匿名计数未能核对，请刷新。');}}
  finally{if(alive.current&&keyRef.current===captured&&seq.current===n)setLoading(false);}
 }
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;};},[]);useEffect(()=>{if(key)void load();},[key]);
 if(!secure)return <SafetyReportSecureRequired/>;if(!owner)return null;const data=state?.key===key?state.data:null;
 return <><PageHeader title="学生安全反馈全局汇总" icon={ShieldCheck} sub="平台仅查看最近30或90天全局匿名计数，不读取任何个案内容、学员身份、机构分组或详细日志。" actions={<Button type="button" variant="outline" icon={RefreshCw} loading={loading} onClick={()=>void load()}>刷新匿名统计</Button>}/>
 <Notice>这些计数仅用于内部治理与流程监督，不代表现实危险发生数量，也不保证已响应或解决问题。无机构或个人下钻、个案访问或外部通知权限。</Notice>
 <section className="card" data-testid="safety-report-summary" style={{padding:16}}><div className="row between wrap"><b>统计周期</b><Select data-testid="safety-report-period" aria-label="选择全局统计周期" style={{width:'auto'}} value={String(period)} options={[['30','最近30天'],['90','最近90天']]} onChange={e=>setPeriod(Number(e.target.value))}/></div>
 {error&&<Notice error>{error}</Notice>}{loading?<Loading text="正在读取全局匿名计数…"/>:data?<><p className="small muted">{fmtTime(data.period_start)} 至 {fmtTime(data.period_end)}；按期间提交记录在服务器的当前内部办理状态计数。</p><div className="grid g2" style={{gap:10,marginTop:12}}><StatCard label="提交反馈总数" value={data.total} icon={ShieldCheck} tone="blue"/><StatCard label={SAFETY_STATUSES.submitted} value={data.counts.submitted} icon={Clock} tone="amber"/><StatCard label={SAFETY_STATUSES.handling} value={data.counts.handling} icon={Clock} tone="amber"/><StatCard label={SAFETY_STATUSES.replied} value={data.counts.replied} icon={MessageSquare} tone="blue"/><StatCard label={SAFETY_STATUSES.closed} value={data.counts.closed} icon={ShieldCheck} tone="gray"/></div></>:<Notice error>未核对真实服务器计数，不显示猜测或模拟数据。</Notice>}</section></>;
}
export function AdminSafetyReports(){const {user}=useAuth();return <SafetyReportsGlobalPage user={user}/>;}
