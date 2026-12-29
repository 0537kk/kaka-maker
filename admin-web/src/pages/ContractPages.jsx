import React,{useEffect,useRef,useState} from 'react';
import {AlertTriangle,Download,FileText,Info,Plus,RefreshCw} from 'lucide-react';
import {api,fmtTime,useAuth} from '../api.js';
import {Badge,Button,DataTable,Field,Input,Loading,Modal,PageHeader,Select,Textarea} from '../components.jsx';
import {readInvoiceEvidence,verifiedEvidenceBytes} from './invoice-policy.js';
import {CONTRACT_LABELS,contractAccess,contractAmountFen,contractMoney,contractVersionFields,contractCreatePayload,contractForm,parseContract,verifyContractVersion,verifyContractUpdate,contractActions,newContractRequestId,contractMutation,contractFailure} from './contract-policy.js';

const ownerKey=(user,scope)=>contractAccess(user,scope)?scope+':'+(user.org_id??'platform')+':'+user.id:null;
const PAGE_SIZE=20;
const ACTIONS={version:'创建新版本',share:'共享内容核对',review:'提交内容核对',offline:'登记线下签署凭证',archive:'归档合同'};
const ACTION_TEST={version:'add-version',share:'share',review:'review',offline:'offline',archive:'archive'};
const POST={version:'versions',share:'share-review',review:'review',offline:'offline-record',archive:'archive'};
const statement='合同记录和内容核对不构成电子签名、盖章或生效确认。系统不代为签署、不外发，也不会自动修改机构运营服务期限、席位、积分或权限。';
function Notice({children,error=false}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'10px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={16}/>:<Info size={16}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Check({label,checked,disabled,onChange}){return <label className="row" style={{alignItems:'flex-start',gap:8,margin:'12px 0',fontWeight:600}}><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>;}
function Status({status}){return <Badge dot tone={status==='offline_recorded'?'blue':status==='review_confirmed'?'green':['archived','draft','shared_history'].includes(status)?'gray':'amber'}>{CONTRACT_LABELS[status]||'状态未确认'}</Badge>;}
function ContractFields({form,change,disabled}){
 const input=(label,key,maxLength=160,type='text',hint)=> <Field label={label} required hint={hint}><Input type={type} aria-label={label} data-testid={'contract-'+key.replaceAll('_','-')} value={form[key]??''} maxLength={type==='text'?maxLength:undefined} disabled={disabled} onChange={e=>change(key,e.target.value)}/></Field>;
 return <>
 {input('合同标题','title',120)}<div className="grid g2" style={{gap:10}}>{input('甲方名称','party_a')}{input('乙方名称','party_b')}</div>
 <div className="grid g2" style={{gap:10}}>{input('拟约定开始日期','start_date',10,'date')}{input('拟约定结束日期','end_date',10,'date')}</div>
 <Field label="拟约定人民币金额（选填）" hint="最多两位小数；留空表示未约定。仅合同内容，不会扣款、充积分或自动修改机构运营账本。"><Input aria-label="拟约定人民币金额" data-testid="contract-amount" type="text" inputMode="decimal" maxLength={18} placeholder="例如 123.45" value={form.amount} disabled={disabled} onChange={e=>change('amount',e.target.value)}/></Field>
 <Field label="合同条款（纯文本）" required hint="最多 20,000 字符；原样阅读，不解析HTML、不执行外部链接。"><Textarea aria-label="合同条款" data-testid="contract-terms" rows={8} maxLength={20000} value={form.terms} disabled={disabled} onChange={e=>change('terms',e.target.value)}/><span className="hint">{form.terms.length} / 20000</span></Field>
 </>;
}
function OrganizationPicker({form,change,disabled}){
 const [state,setState]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[page,setPage]=useState(1),[query,setQuery]=useState('');
 const seq=useRef(0),live=useRef(false);
 async function load(){const n=++seq.current;setLoading(true);setError('');
  try{const q=new URLSearchParams({page:String(page),page_size:'100',...(query.trim()?{q:query.trim()}:{})}),r=await api('/admin/orgs?'+q);if(!live.current||seq.current!==n)return;
   const raw=Array.isArray(r?.data)?r.data:Array.isArray(r)?r:null;if(!raw)throw Error();
   const rows=raw.filter(o=>Number.isSafeInteger(o.id)&&o.id>0&&typeof o.name==='string'&&o.name).map(o=>({id:o.id,name:o.name.slice(0,120)}));setState({rows,total:Number.isSafeInteger(r.total)?r.total:rows.length});
  }catch{if(live.current&&seq.current===n){setState(null);setError('无法读取机构列表，请重新加载。');}}finally{if(live.current&&seq.current===n)setLoading(false);}
 }
 useEffect(()=>{live.current=true;return()=>{live.current=false;seq.current++;};},[]);useEffect(()=>{void load();},[page,query]);
 return <Field label="归属机构（创建后不可更改）" required>
 <Input aria-label="搜索机构" value={query} placeholder="按名称搜索" maxLength={100} disabled={disabled} onChange={e=>{setQuery(e.target.value);setPage(1);change('org_id','');}}/>
 <Select aria-label="归属机构" data-testid="contract-org-id" placeholder={loading?'正在读取机构…':'请选择机构'} options={(state?.rows||[]).map(o=>[String(o.id),o.name+' (#'+o.id+')'])} value={form.org_id||''} disabled={disabled||loading||Boolean(error)} onChange={e=>change('org_id',e.target.value)}/>
 {error&&<div className="row"><span className="small muted">{error}</span><Button type="button" size="sm" variant="outline" onClick={load}>重试</Button></div>}
 {state?.total>100&&<div className="row between"><Button type="button" variant="outline" size="sm" disabled={loading||disabled||page<=1} onClick={()=>{change('org_id','');setPage(v=>v-1);}}>上一页</Button><span className="small muted">第 {page} 页</span><Button type="button" variant="outline" size="sm" disabled={loading||disabled||page*100>=state.total} onClick={()=>{change('org_id','');setPage(v=>v+1);}}>下一页</Button></div>}
 </Field>;
}
function CreateContract({user,onClose,onChanged}){
 const [form,setForm]=useState(()=>({...contractForm(),org_id:''})),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
 const live=useRef(false),lock=useRef(false),attempt=useRef(null),ownerRef=useRef(ownerKey(user,'admin'));ownerRef.current=ownerKey(user,'admin');const owner=ownerKey(user,'admin');
 useEffect(()=>{live.current=true;return()=>{live.current=false;attempt.current=null;};},[]);
 function change(k,v){if(lock.current||uncertain)return;setForm(f=>({...f,[k]:v}));setConfirmed(false);setError('');}
 function close(){if(!lock.current)onClose();}
 function valid(){try{contractCreatePayload(form,'fixture_contract_id_01');return true;}catch{return false;}}
 async function submit(){if(!confirmed||!valid()||lock.current||!contractAccess(user,'admin','manage'))return;lock.current=true;setBusy(true);setError('');setConfirmed(false);
  const current=()=>live.current&&ownerRef.current===owner;
  try{if(!attempt.current)attempt.current=contractCreatePayload(form,newContractRequestId());const request=attempt.current,reply=await api('/admin/contracts',{method:'POST',body:request});if(!current())return;
   const r=parseContract(reply?.data,{scope:'admin',detail:true});if(r.org_id!==request.org_id||!Object.keys(contractVersionFields(form)).every(k=>r.current_version[k]===request[k]))throw Error();
   attempt.current=null;setUncertain(false);void Promise.resolve(onChanged(r)).catch(()=>{});onClose();
  }catch(e){if(current()){setError(contractFailure(e));if([400,403,413].includes(e?.status)){attempt.current=null;setUncertain(false);}else setUncertain(true);}}
  finally{lock.current=false;if(current())setBusy(false);}
 }
 return <Modal open title="新建合同草稿" width={680} onClose={close} footer={<><Button type="button" variant="outline" disabled={busy} onClick={close}>关闭</Button><Button type="button" loading={busy} disabled={!confirmed||!valid()||!contractAccess(user,'admin','manage')} onClick={submit}>{uncertain?'确认核对原草稿请求':'确认创建草稿'}</Button></>}>
 <Notice>仅在平台创建内部草稿；机构在明确共享前无法读取。{statement}</Notice>{uncertain&&<Notice error>原草稿创建尚未确认，保留同一请求标识和原资料以安全核对。</Notice>}{error&&<Notice error>{error}</Notice>}
 <OrganizationPicker form={form} change={change} disabled={busy||uncertain}/><ContractFields form={form} change={change} disabled={busy||uncertain}/>
 <Check label="确认创建平台内部合同草稿（不签署、不共享）" checked={confirmed} disabled={busy} onChange={setConfirmed}/>
 </Modal>;
}
function VersionView({version,row}){
 return <div className="card" data-testid="contract-version-snapshot" style={{padding:13,margin:'10px 0'}}>
 <div className="row between wrap"><b>版本 {version.number} · #{version.id}</b><Badge tone={version.id===row.current_version_id?'blue':'gray'}>{version.id===row.current_version_id?'当前可见版本':'历史只读'}</Badge></div>
 <div className="small mono muted" style={{overflowWrap:'anywhere',margin:'7px 0'}}>SHA-256 内容哈希：<span data-testid="contract-content-hash">{version.content_hash}</span></div>
 <div className="grid g2" style={{gap:10,margin:'11px 0'}}><div><div className="small muted">合同标题</div><b style={{overflowWrap:'anywhere'}}>{version.title}</b></div><div><div className="small muted">拟约定全额金额</div><b>{contractMoney(version.amount_fen)}</b></div><div><div className="small muted">甲方</div><span style={{overflowWrap:'anywhere'}}>{version.party_a}</span></div><div><div className="small muted">乙方</div><span style={{overflowWrap:'anywhere'}}>{version.party_b}</span></div><div><div className="small muted">拟约定日期</div>{version.start_date} 至 {version.end_date}</div><div><div className="small muted">共享时间</div>{version.shared_at?fmtTime(version.shared_at):'未共享'}</div></div>
 <div className="small muted mb8">合同条款（精确版本，纯文本）</div><pre data-testid="contract-version-terms" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:300,overflow:'auto',lineHeight:1.65,background:'#f8fafc',borderRadius:8,padding:12,margin:0,fontFamily:'inherit'}}>{version.terms}</pre>
 </div>;
}
function OfflineEvidenceUpload({change,disabled}){
 const [fileLabel,setFileLabel]=useState(''),[reading,setReading]=useState(false),[error,setError]=useState('');const live=useRef(false),seq=useRef(0);
 useEffect(()=>{live.current=true;return()=>{live.current=false;seq.current++;};},[]);
 async function select(file){if(disabled)return;const n=++seq.current;change('evidence_base64','');setFileLabel('');setError('');setReading(Boolean(file));if(!file)return;
  try{const record=await readInvoiceEvidence(file);if(live.current&&seq.current===n){change('evidence_base64',record.evidence_base64);setFileLabel(file.name+' · '+Math.ceil(record.size_bytes/1024)+' KiB');}}
  catch(e){if(live.current&&seq.current===n)setError(e.message);}
  finally{if(live.current&&seq.current===n)setReading(false);}
 }
 return <Field label="原始线下双方签署 PDF" required hint="最多5 MiB。仅基本 PDF 容器和哈希检查并原样存档，不验证文件内签名、法律效力或无脚本；不会内嵌打开。"><Input aria-label="原始线下签署PDF" type="file" accept=".pdf,application/pdf" data-testid="contract-evidence-file" disabled={disabled} onChange={e=>select(e.target.files?.[0])}/>{reading&&<span className="small muted">读取本地 PDF…</span>}{fileLabel&&<span className="small" style={{overflowWrap:'anywhere'}}>{fileLabel}</span>}{error&&<Notice error>{error}</Notice>}</Field>;
}
function emptyAction(v){return {...contractForm(v),confirmed:false,decision:'',reason:'',actual_contract_no:'',signed_at:'',evidence_base64:''};}
function ActionForm({action,version,form,change,disabled}){
 const label=action==='version'?'确认创建独立新版本；旧版本和核对记录保留，需重新共享核对':action==='share'?'确认仅共享此版本供机构内容核对':action==='review'?'确认已阅读并核对此版本内容（不是电子签名）':action==='offline'?'确认双方已在线下实际签署并核对原始PDF':'确认归档合同并保留全部历史，不删除、不撤销实际签署';
 return <>
 {action==='version'&&<><Notice>创建新的不可变版本，原有版本及核对记录保留。新版本不会自动共享，之前的机构确认不适用于新版本。</Notice><ContractFields form={form} change={change} disabled={disabled}/></>}
 {action==='share'&&<Notice>将上方精确版本及内容哈希共享给本机构管理员，仅供内容核对。非签署、非外发邮件，不自动激活服务。</Notice>}
 {action==='review'&&<><Notice>请选择本机构对上方精确合同版本的内容意见。确认内容是为后续线下审查作准备，不提供电子签名或盖章，不声明合同成立、生效或完成实际签署。</Notice><Field label="内容核对结果" required><Select aria-label="内容核对结果" data-testid="contract-review-decision" placeholder="请选择" options={[['confirm_for_offline_review','确认内容，供后续线下审查'],['request_changes','提出修改']]} value={form.decision} disabled={disabled} onChange={e=>change('decision',e.target.value)}/></Field></>}
 {action==='offline'&&<><Notice error>仅在双方已在线下实际签署后登记真实合同编号、实际签署日期和对应原始 PDF。请人工确认实际文件与此精确版本一致；不生成合同编号、签名或电子印章，不验证法律效力。</Notice><div className="grid g2" style={{gap:10}}><Field label="实际线下合同编号" required><Input aria-label="实际线下合同编号" data-testid="contract-actual-no" value={form.actual_contract_no} maxLength={100} disabled={disabled} onChange={e=>change('actual_contract_no',e.target.value)}/></Field><Field label="实际线下签署日期" required><Input aria-label="实际线下签署日期" type="date" data-testid="contract-signed-at" value={form.signed_at} disabled={disabled} onChange={e=>change('signed_at',e.target.value)}/></Field></div><OfflineEvidenceUpload change={change} disabled={disabled}/></>}
 {action==='archive'&&<Notice error>归档只结束内部办理流程、保留版本和证据；不等于作废、解除实际合同或删除任何数据，也不会自动调整运营服务期限。</Notice>}
 {['review','archive'].includes(action)&&<Field label={action==='archive'?'归档理由':form.decision==='request_changes'?'修改意见（必填）':'内容核对备注（选填）'} required={action==='archive'||form.decision==='request_changes'}><Textarea aria-label={action==='archive'?'归档理由':'内容核对备注'} data-testid={action==='archive'?'contract-archive-reason':'contract-review-reason'} rows={3} maxLength={500} value={form.reason} disabled={disabled} onChange={e=>change('reason',e.target.value)}/></Field>}
 <Check label={label} checked={form.confirmed} disabled={disabled} onChange={v=>change('confirmed',v)}/>
 </>;
}
function ContractDetail({scope,user,selected,onClose,onChanged}){
 const {id,action}=selected,owner=ownerKey(user,scope),path='/'+scope+'/contracts/'+id;
 const [row,setRow]=useState(null),[version,setVersion]=useState(null),[picked,setPicked]=useState(null),[loading,setLoading]=useState(true),[versionLoading,setVersionLoading]=useState(false),[error,setError]=useState(''),[form,setForm]=useState(()=>emptyAction()),[busy,setBusy]=useState(false),[downloading,setDownloading]=useState(false);
 const active=useRef(false),lock=useRef(false),seq=useRef(0),controller=useRef(null),ownerRef=useRef(owner);ownerRef.current=owner;
 const current=n=>active.current&&ownerRef.current===owner&&(n===undefined||seq.current===n);
 useEffect(()=>{active.current=true;void load();return()=>{active.current=false;seq.current++;controller.current?.abort();};},[]);
 async function load(){
  const n=++seq.current;controller.current?.abort();let ctrl=new AbortController();controller.current=ctrl;setLoading(true);setVersionLoading(false);setRow(null);setVersion(null);setPicked(null);setForm(emptyAction());
  try{const r=parseContract((await api(path,{signal:ctrl.signal}))?.data,{detail:true,scope});if(!current(n))return;if(r.id!==id||scope==='org'&&r.org_id!==user.org_id)throw Error();setRow(r);
    const meta=r.versions.find(v=>v.id===r.current_version_id);setPicked(meta.id);const v=await verifyContractVersion((await api(path+'/versions/'+meta.id,{signal:ctrl.signal}))?.data,r,meta,scope);if(!current(n))return;setVersion(v);setForm(emptyAction(v));
  }catch(e){if(current(n)&&e?.name!=='AbortError')setError('合同详情或精确版本未能核对，请重新读取。');}
  finally{if(current(n))setLoading(false);}
 }
 async function pick(meta){
  if(lock.current||loading||!row)return;const n=++seq.current;controller.current?.abort();const ctrl=new AbortController();controller.current=ctrl;setPicked(meta.id);setVersion(null);setForm(emptyAction());setVersionLoading(true);setError('');
  try{const v=await verifyContractVersion((await api(path+'/versions/'+meta.id,{signal:ctrl.signal}))?.data,row,meta,scope);if(current(n)){setVersion(v);setForm(emptyAction(v));}}
  catch(e){if(current(n)&&e?.name!=='AbortError')setError('所选历史版本未能核对，请重试。');}finally{if(current(n))setVersionLoading(false);}
 }
 function change(k,v){if(lock.current||loading||versionLoading)return;setForm(f=>({...f,[k]:v,...(k!=='confirmed'?{confirmed:false}:{})}));setError('');}
 const exact=Boolean(row&&version&&version.id===row.current_version_id&&version.content_hash===row.current_version.content_hash);
 const allowed=Boolean(row&&action&&exact&&contractActions(row,user,scope)[action]);
 const payload=()=>{try{return allowed?contractMutation(row,version,action,form):null;}catch{return null;}};
 async function mutate(){const body=payload();if(!body||lock.current||!allowed)return;lock.current=true;setBusy(true);setError('');setForm(f=>({...f,confirmed:false}));
  try{const reply=await api(path+'/'+POST[action],{method:'POST',body});if(!current())return;const r=verifyContractUpdate(reply?.data,row,scope),status=action==='review'?(body.decision==='request_changes'?'changes_requested':'review_confirmed'):({version:'draft',share:'awaiting_org_review',offline:'offline_recorded',archive:'archived'})[action];
   if(r.status!==status||r.revision<=row.revision||action==='version'&&r.current_version_id===version.id||action!=='version'&&(r.current_version_id!==version.id||r.current_version.content_hash!==version.content_hash))throw Error('合同操作尚未核对。');
   if(action==='version'&&!Object.keys(contractVersionFields(form)).every(k=>r.current_version[k]===body[k]))throw Error('新版本与提交资料不一致。');
   if(action==='share'&&r.shared_version_id!==version.id||action==='review'&&body.decision==='confirm_for_offline_review'&&r.confirmed_version_id!==version.id||action==='offline'&&(r.offline_record?.version_id!==version.id||r.offline_record?.content_hash!==version.content_hash||r.offline_record?.actual_contract_no!==body.actual_contract_no||r.offline_record?.signed_at!==body.signed_at))throw Error('服务端未确认所选精确版本。');
   void Promise.resolve(onChanged(r)).catch(()=>{});onClose();
  }catch(e){if(current()){setError(contractFailure(e));await load();}}
  finally{lock.current=false;if(current())setBusy(false);}
 }
 const evidence=row?.offline_record,canDownload=Boolean(row?.can_download&&evidence&&version&&version.id===evidence.version_id&&version.content_hash===evidence.content_hash);
 async function download(){if(lock.current||!canDownload||!contractAccess(user,scope))return;lock.current=true;setDownloading(true);setError('');
  try{const bytes=await verifiedEvidenceBytes(await api(path+'/evidence'),evidence);if(!current())return;
   const url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'})),a=document.createElement('a');a.href=url;a.download='contract-'+row.id+'-offline.pdf';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch{if(current())setError('未能核对私有 PDF 附件完整性，请刷新合同记录。');}finally{lock.current=false;if(current())setDownloading(false);}
 }
 const confirmText=({version:'确认创建新版本',share:'确认共享内容核对',review:'确认提交内容核对',offline:'确认登记线下签署凭证',archive:'确认归档合同'})[action];
 return <Modal open width={730} title={ACTIONS[action]||'合同及版本记录'} onClose={()=>{if(!lock.current)onClose();}} footer={<><Button type="button" variant="outline" disabled={busy||downloading} onClick={onClose}>关闭</Button>{action&&<Button type="button" variant={action==='archive'?'danger':'primary'} loading={busy} disabled={!payload()||loading||versionLoading||downloading} onClick={mutate}>{confirmText}</Button>}</>}>
 <Notice>{statement}</Notice>{error&&<Notice error>{error}</Notice>}
 {loading?<Loading text="正在读取合同及精确版本…"/>:!row?<Button variant="outline" onClick={load}>重新读取合同详情</Button>:<>
 <div className="row between wrap"><div><b>合同 #{row.id} · {row.org_name||'机构 #'+row.org_id}</b><div className="small muted">记录修订 {row.revision}</div></div><Status status={row.status}/></div>
 {row.archive_reason&&<div className="small" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>归档说明：{row.archive_reason}</div>}
 <div style={{margin:'12px 0'}}><div className="small muted mb8">不可变版本历史 · 点击读取对应精确内容</div><div className="row wrap">{row.versions.map(v=><Button type="button" variant={picked===v.id?'primary':'outline'} size="sm" data-testid={'contract-version-'+v.id} key={v.id} disabled={busy||downloading} onClick={()=>pick(v)}>V{v.number} · {v.shared_at?'已共享':'未共享'}{v.id===row.current_version_id?' · 当前':''}</Button>)}</div></div>
 {versionLoading?<Loading text="正在读取所选版本…"/>:version?<VersionView row={row} version={version}/>:<Notice error>未确认所选版本内容，禁止操作。请重新选择版本。</Notice>}
 {row.reviews.length>0&&<div className="card" style={{padding:12,margin:'12px 0'}}><h4>内容核对历史（非签署）</h4>{row.reviews.map(r=><div key={r.id} className="small" style={{padding:'9px 0',borderBottom:'1px solid #e4e8f0',overflowWrap:'anywhere'}}><b>版本 #{r.version_id} · {r.decision==='request_changes'?'提出修改':'确认内容供线下审查'}</b><div className="muted">{fmtTime(r.reviewed_at)} · <span className="mono">{r.content_hash}</span></div>{r.reason&&<div style={{whiteSpace:'pre-wrap'}}>{r.reason}</div>}</div>)}</div>}
 {evidence&&<div className="card" style={{padding:12,margin:'12px 0'}}><h4>已登记线下实际签署凭证（不表示系统验真或生效）</h4><div className="small" style={{overflowWrap:'anywhere'}}>合同编号 {evidence.actual_contract_no} · 实际签署日期 {evidence.signed_at}<br/>绑定版本 #{evidence.version_id} · 内容哈希 {evidence.content_hash}<br/>原始 PDF SHA-256：{evidence.sha256}</div>
 {canDownload?<Button data-testid={'contract-evidence-'+row.id} size="sm" type="button" variant="outline" icon={Download} loading={downloading} disabled={busy} onClick={download}>下载原始签署 PDF 附件</Button>:<span className="small muted">请选择对应登记版本，且仅具备附件读取权限时可以下载。</span>}</div>}
 {action&&version&&!allowed&&<Notice error>仅当前精确版本和当前业务状态允许此操作。历史版本只读；请刷新后重新选择。</Notice>}
 {action&&allowed&&<ActionForm key={action+':'+version.id+':'+row.revision} action={action} version={version} form={form} change={change} disabled={busy||downloading}/>}
 </>}
 </Modal>;
}
export function ContractList({scope,user}){
 const owner=ownerKey(user,scope),ownerRef=useRef(owner);ownerRef.current=owner;
 const [state,setState]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[page,setPage]=useState(1),[filter,setFilter]=useState(''),[create,setCreate]=useState(null),[selected,setSelected]=useState(null);
 const live=useRef(false),seq=useRef(0),path='/'+scope+'/contracts';
 async function load(){const n=++seq.current,captured=owner;if(!captured)return;setLoading(true);setError('');
  try{const q=new URLSearchParams({page:String(page),page_size:String(PAGE_SIZE),...(filter?{status:filter}:{})}),r=await api(path+'?'+q);if(!live.current||ownerRef.current!==captured||seq.current!==n)return;
   if(!Array.isArray(r?.data)||!Number.isSafeInteger(r.total)||r.total<0||r.page!==page||!Number.isSafeInteger(r.page_size)||r.page_size<1)throw Error();
   const rows=[],seen=new Set();let invalid=false;for(const raw of r.data)try{const c=parseContract(raw,{scope});if(seen.has(c.id)||scope==='org'&&c.org_id!==user.org_id)throw Error();seen.add(c.id);rows.push(c);}catch{invalid=true;}
   setState({owner:captured,rows,total:scope==='org'&&invalid?rows.length:r.total,invalid});
  }catch{if(live.current&&ownerRef.current===captured&&seq.current===n){setState(null);setError('合同列表未能核对，请刷新重试。');}}
  finally{if(live.current&&ownerRef.current===captured&&seq.current===n)setLoading(false);}
 }
 useEffect(()=>{live.current=true;return()=>{live.current=false;seq.current++;};},[]);useEffect(()=>{setSelected(null);setCreate(null);setNotice('');setFilter('');setPage(1);},[owner]);useEffect(()=>{if(owner)void load();},[owner,page,filter]);
 if(!owner)return null;
 const visible=state?.owner===owner?state:null,rows=visible?.rows||[],total=visible?.total||0;
 function changed(){setNotice('服务端合同内部记录已更新。实际签署与合同效力须以线下文件及人工核对为准。');void load();}
 return <><PageHeader title={scope==='org'?'合同内容核对':'合同与线下签署凭证管理'} icon={FileText} sub="内部草稿、精确版本共享、内容核对、已完成线下签署的凭证登记及归档。" actions={<div className="row wrap"><Button size="sm" variant="outline" icon={RefreshCw} loading={loading} onClick={()=>{setNotice('');void load();}}>刷新合同记录</Button>{scope==='admin'&&contractAccess(user,scope,'manage')&&<Button type="button" icon={Plus} data-testid="contract-create" onClick={()=>setCreate(owner)}>新建合同草稿</Button>}</div>}/>
 <Notice>{statement}{scope==='org'?' 仅可读取本机构管理员已获共享的版本；未共享草稿不可见。':' 新版本不会自动共享或沿用旧版本确认。'}</Notice>
 {error&&<Notice error>{error}</Notice>}{visible?.invalid&&<Notice error>存在无法核对的记录，已隐藏内容及操作。</Notice>}{notice&&<Notice>{notice}</Notice>}
 <section className="card pad-0" data-testid="contract-list"><div className="row between wrap" style={{padding:'14px 16px'}}><Select aria-label="合同状态筛选" style={{width:'auto'}} value={filter} options={[['','全部状态'],...Object.entries(CONTRACT_LABELS).filter(([k])=>scope==='org'?k!=='draft':k!=='shared_history')]} onChange={e=>{setFilter(e.target.value);setPage(1);setNotice('');}}/><span className="small muted">共 {total} 条合同记录</span></div>
 <DataTable rows={rows} loading={loading} emptyText={scope==='org'?'暂无已共享合同版本':'暂无合同记录'} columns={[
 {key:'title',title:'合同 / 当前可见版本',render:r=><div><b style={{overflowWrap:'anywhere'}}>{r.title}</b><div className="small muted">V{r.current_version.number} · #{r.id}{scope==='admin'?' · '+(r.org_name||'机构 #'+r.org_id):''}</div></div>},
 {key:'parties',title:'双方单位',render:r=><div className="small" style={{overflowWrap:'anywhere'}}>甲方：{r.current_version.party_a}<br/>乙方：{r.current_version.party_b}</div>},
 {key:'amount',title:'拟约定金额 / 日期',render:r=><div><b>{contractMoney(r.current_version.amount_fen)}</b><div className="small muted">{r.current_version.start_date} 至 {r.current_version.end_date}</div></div>},
 {key:'status',title:'内部办理状态',render:r=><div data-testid={'contract-status-'+r.id}><Status status={r.status}/></div>},
 {key:'ops',title:'操作',render:r=><div className="actions wrap"><Button size="sm" variant="outline" type="button" data-testid={'contract-detail-'+r.id} disabled={loading} onClick={()=>setSelected({id:r.id,owner})}>合同及版本</Button>{Object.entries(contractActions(r,user,scope)).filter(([,ok])=>ok).map(([action])=><Button key={action} type="button" size="sm" variant="outline" data-testid={'contract-'+ACTION_TEST[action]+'-'+r.id} disabled={loading} onClick={()=>setSelected({id:r.id,action,owner})}>{ACTIONS[action]}</Button>)}</div>}
 ]}/>
 {total>PAGE_SIZE&&<div className="row between" style={{padding:12}}><Button variant="outline" size="sm" disabled={loading||page<=1} onClick={()=>setPage(v=>v-1)}>上一页</Button><span className="small muted">第 {page} / {Math.ceil(total/PAGE_SIZE)} 页</span><Button variant="outline" size="sm" disabled={loading||page*PAGE_SIZE>=total} onClick={()=>setPage(v=>v+1)}>下一页</Button></div>}</section>
 {create===owner&&<CreateContract key={owner} user={user} onClose={()=>setCreate(null)} onChanged={changed}/>}
 {selected?.owner===owner&&<ContractDetail key={owner+':'+selected.id+':'+(selected.action||'view')} scope={scope} user={user} selected={selected} onClose={()=>setSelected(null)} onChanged={changed}/>}
 </>;
}
export function OrgContracts(){const {user}=useAuth();return <ContractList scope="org" user={user}/>;}
export function AdminContracts(){const {user}=useAuth();return <ContractList scope="admin" user={user}/>;}
