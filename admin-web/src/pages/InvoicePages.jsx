import React,{useEffect,useRef,useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {AlertTriangle,Download,FileText,Info,RefreshCw} from 'lucide-react';
import {api,fmtTime,useAuth} from '../api.js';
import {Badge,Button,DataTable,Field,Input,Loading,Modal,PageHeader,Select,Textarea} from '../components.jsx';
import {MAX_PDF_BYTES,INVOICE_LABELS,EVIDENCE_LABELS,invoiceMoney,invoiceAccess,canRequestInvoice,newInvoiceRequestId,invoiceRequestBody,parseInvoice,validateInvoiceForOrder,validateInvoiceUpdate,invoiceActions,invoiceMutation,readInvoiceEvidence,verifiedEvidenceBytes,invoiceFailure} from './invoice-policy.js';

const PAGE_SIZE=20;
const ownerKey=(u,scope)=>invoiceAccess(u,scope)?scope+':'+(u.org_id??'platform')+':'+u.id:null;
const emptyRequest=()=>({buyer_title:'',taxpayer_id:'',remark:''});
const ACTIONS={withdraw:'撤回申请',review:'审核申请',cancel:'取消未开票申请',issue:'登记实际开具',correct:'登记实际更正'};
const POSTS={withdraw:'withdraw',review:'review',cancel:'cancel',issue:'issue-record',correct:'correction-record'};
const initialForm=row=>({decision:'',reason:'',actual_invoice_no:'',invoice_code:'',medium:'',issued_at:'',issuer_title:'',method:'',actual_reference:'',corrected_at:'',evidence_base64:'',confirmed:false});
function Notice({error=false,children}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{alignItems:'flex-start',margin:'10px 0'}}>{error?<AlertTriangle size={16}/>:<Info size={16}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Check({label,value,onChange,disabled}){return <label className="row" style={{alignItems:'flex-start',gap:8,margin:'12px 0',fontWeight:600}}><input type="checkbox" aria-label={label} checked={value} onChange={e=>onChange(e.target.checked)} disabled={disabled}/><span>{label}</span></label>;}
function Facts({item}){return <div className="pay-order-box" style={{margin:'12px 0'}}><div><div className="po-k">原充值订单</div><b className="mono" style={{overflowWrap:'anywhere'}}>{item.out_trade_no}</b></div><div><div className="po-k">订单锁定金额（全额）</div><b>{invoiceMoney(item.amount_fen)}</b></div><div><div className="po-k">发票类型</div><b>单位普通发票</b></div>{item.status&&INVOICE_LABELS[item.status]&&<div><div className="po-k">当前发票状态</div><b>{INVOICE_LABELS[item.status]}</b></div>}</div>;}
export function InvoiceStatusBadge({status}){return <Badge tone={status==='issued'||status==='corrected'?'green':['rejected','withdrawn','cancelled'].includes(status)?'gray':'amber'} dot>{INVOICE_LABELS[status]||'状态未确认'}</Badge>;}

export function InvoiceRequestAction({order,user,disabled=false,onChanged}){
 const [open,setOpen]=useState(false),[form,setForm]=useState(emptyRequest),[confirmed,setConfirmed]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[openedFor,setOpenedFor]=useState(null);
 const live=useRef(false),lock=useRef(false),attempt=useRef(null),owner=ownerKey(user,'org'),ownerRef=useRef(owner);ownerRef.current=owner;
 const eligible=canRequestInvoice(order,user);
 useEffect(()=>{live.current=true;return()=>{live.current=false;attempt.current=null;};},[]);
 useEffect(()=>{attempt.current=null;setOpen(false);setOpenedFor(null);setForm(emptyRequest());setConfirmed(false);setError('');setUncertain(false);},[owner,order.id]);
 function show(){if(!eligible||disabled||lock.current)return;setConfirmed(false);setError('');if(!attempt.current)setForm(emptyRequest());setOpenedFor(owner+':'+order.id);setOpen(true);}
 function close(){if(lock.current)return;setOpen(false);setConfirmed(false);setError('');if(!attempt.current)setForm(emptyRequest());}
 function change(k,v){if(uncertain||lock.current)return;setForm(f=>({...f,[k]:v}));setConfirmed(false);setError('');}
 function valid(){try{invoiceRequestBody(form,'fixture_request_id_01');return true;}catch{return false;}}
 async function submit(){
  if(!eligible||disabled||!confirmed||!valid()||lock.current)return;
  const captured=owner,pinned=order;const current=()=>live.current&&ownerRef.current===captured;
  lock.current=true;setBusy(true);setError('');setConfirmed(false);
  try{
   if(!attempt.current)attempt.current=invoiceRequestBody(form,newInvoiceRequestId());
   const reply=await api('/org/recharge-orders/'+pinned.id+'/invoice-request',{method:'POST',body:attempt.current});
   if(!current())return;
   const row=validateInvoiceForOrder(reply?.data,pinned,attempt.current);attempt.current=null;setUncertain(false);setOpen(false);setForm(emptyRequest());void Promise.resolve(onChanged?.(row)).catch(()=>{});
  }catch(e){
   if(!current())return;setError(invoiceFailure(e));
   if(e?.status===400||e?.status===403||e?.status===413){attempt.current=null;setUncertain(false);}
   else{setUncertain(true);}
  }finally{lock.current=false;if(current())setBusy(false);}
 }
 return <>{eligible&&<Button type="button" size="sm" variant="outline" data-testid={'invoice-request-'+order.id} disabled={disabled||busy} onClick={show}>申请发票</Button>}
 {open&&openedFor===owner+':'+order.id&&<Modal open title="申请单位普通发票" width={550} onClose={close} footer={<><Button type="button" variant="outline" disabled={busy} onClick={close}>关闭</Button><Button type="button" loading={busy} disabled={!eligible||disabled||!confirmed||!valid()} onClick={submit}>{uncertain?'确认核对原申请':'确认提交发票申请'}</Button></>}>
  <Facts item={order}/><Notice>这里只提交单位普通发票的内部办理申请，不直接开票、不验证税号或票据，也不会改变充值积分。由平台线下实际办理后登记凭证。</Notice>
  {uncertain&&<Notice error>原申请结果尚未确认，保留同一请求编号与资料以便核对。不要重复创建新的申请。</Notice>}{error&&<Notice error>{error}</Notice>}
  <Field label="单位发票抬头" required><Input aria-label="单位发票抬头" data-testid="invoice-buyer-title" value={form.buyer_title} maxLength={120} disabled={busy||uncertain} onChange={e=>change('buyer_title',e.target.value)}/></Field>
  <Field label="单位纳税人识别号" required hint="15、18 或 20 位大写字母与数字；仅做格式检查，请人工核对真实税号。"><Input autoComplete="off" aria-label="单位纳税人识别号" data-testid="invoice-taxpayer-id" value={form.taxpayer_id} maxLength={20} disabled={busy||uncertain} onChange={e=>change('taxpayer_id',e.target.value.toUpperCase())}/></Field>
  <Field label="内部备注（选填）" hint="不填写个人身份证、支付账号、银行卡等私人信息。"><Textarea aria-label="申请备注" data-testid="invoice-request-remark" value={form.remark} maxLength={500} rows={3} disabled={busy||uncertain} onChange={e=>change('remark',e.target.value)}/></Field>
  <Check label="确认申请资料及原订单全额金额" value={confirmed} disabled={busy||!eligible} onChange={setConfirmed}/>
 </Modal>}</>;
}

function MemberInfo({row}){return <><div className="grid g2" style={{gap:12,marginBottom:10}}><div><span className="small muted">单位发票抬头</span><div style={{overflowWrap:'anywhere'}}><b>{row.buyer_title}</b></div></div><div><span className="small muted">单位纳税人识别号（未验真）</span><div className="mono" style={{overflowWrap:'anywhere'}}>{row.taxpayer_id}</div></div></div>
 {row.remark&&<div className="small" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>申请备注：{row.remark}</div>}
 {row.review_reason&&<div className="small">审核说明：{row.review_reason}</div>}{row.withdraw_reason&&<div className="small">撤回说明：{row.withdraw_reason}</div>}{row.cancel_reason&&<div className="small">取消说明：{row.cancel_reason}</div>}
 {row.tax_followup_required&&<Notice error>此订单涉及退款，已登记发票需人工跟进外部税务办理。系统不会自动红冲或作废，也不判断实际税务结果。</Notice>}
 {row.actual_invoice_no&&<div className="pay-order-box" style={{margin:'12px 0'}}><div><div className="po-k">已登记实际票号{row.invoice_code?' / 代码':''}</div><b className="mono" style={{overflowWrap:'anywhere'}}>{row.actual_invoice_no}{row.invoice_code?' / '+row.invoice_code:''}</b></div><div><div className="po-k">实际票据形式</div>{row.medium==='digital'?'电子票':row.medium==='paper'?'纸质票':'未确认'}</div><div><div className="po-k">开票单位</div>{row.issuer_title}</div><div><div className="po-k">实际日期</div>{row.issued_at}</div></div>}
 {row.correction_method&&<div className="small" style={{overflowWrap:'anywhere'}}>已登记外部{row.correction_method==='void'?'纸票作废':'红字更正'}：{row.actual_reference} · {row.corrected_at} · {row.correction_reason}</div>}
 </>;}
function EvidenceUpload({form,change,disabled}){
 const [filename,setFilename]=useState(''),[reading,setReading]=useState(false),[error,setError]=useState(''),seq=useRef(0),active=useRef(false);
 useEffect(()=>{active.current=true;return()=>{active.current=false;seq.current++;};},[]);
 async function select(file){if(disabled)return;const n=++seq.current;setError('');setFilename('');change('evidence_base64','');if(!file){setReading(false);return;}setReading(true);try{const data=await readInvoiceEvidence(file);if(active.current&&seq.current===n){change('evidence_base64',data.evidence_base64);setFilename(file.name+' · '+Math.ceil(data.size_bytes/1024)+' KiB');}}catch(e){if(active.current&&seq.current===n)setError(e.message);}finally{if(active.current&&seq.current===n)setReading(false);}}
 return <Field label="实际外部办理 PDF 凭证" required hint="最多 5 MiB。仅原样归档，基本格式与哈希核对不代表 PDF 无脚本或税务验真；不会在网页内打开。"><Input type="file" accept=".pdf,application/pdf" data-testid="invoice-evidence-upload" aria-label="实际PDF凭证" disabled={disabled} onChange={e=>select(e.target.files?.[0])}/>{reading&&<span className="small muted">读取本地文件…</span>}{filename&&<div className="small" style={{overflowWrap:'anywhere'}}>{filename}</div>}{error&&<Notice error>{error}</Notice>}</Field>;
}
function ActionForm({action,row,form,change,busy}){
 const field=(label,k,{type='text',maxLength=128}={})=><Field label={label} required><Input type={type} aria-label={label} data-testid={'invoice-'+k.replaceAll('_','-')} value={form[k]} maxLength={type==='text'?maxLength:undefined} disabled={busy} onChange={e=>change(k,e.target.value)}/></Field>;
 const reasonRequired=action==='cancel'||action==='correct'||action==='review'&&form.decision==='rejected';
 const confirmation=action==='issue'?'确认已实际在外部开具，并核对票号、金额和凭证':action==='correct'?'确认已实际在外部办理全额更正，并核对真实凭证':action==='cancel'?'确认尚未实际开具发票':action==='review'?'确认本次内部审核结果':'确认撤回本次发票申请';
 return <>
 {action==='review'&&<><Notice>审核仅决定内部是否安排线下实际开票；不会向税务服务提交或生成发票。</Notice><Field label="审核结果" required><Select aria-label="审核结果" data-testid="invoice-review-decision" placeholder="请选择" value={form.decision} options={[['approved','审核通过'],['rejected','驳回申请']]} disabled={busy} onChange={e=>change('decision',e.target.value)}/></Field></>}
 {action==='cancel'&&<Notice error>只能取消已经审核通过但确实尚未实际开具的申请。若已开具，应登记真实开具并按外部规则办理更正。</Notice>}
 {action==='issue'&&<><Notice>只登记已经在外部实际开具的发票。请输入真实号码、开票日期、开票单位及原始 PDF；不自动开具、验真或生成票号，实际金额须与原充值订单锁定金额一致。</Notice>
 <Field label="实际发票形式" required><Select aria-label="实际发票形式" data-testid="invoice-medium" placeholder="请选择实际类型" options={[['digital','电子票'],['paper','纸质票']]} value={form.medium} disabled={busy} onChange={e=>change('medium',e.target.value)}/></Field>
 {field('实际发票号码','actual_invoice_no',{maxLength:32})}<Field label="实际发票代码（如有）"><Input aria-label="实际发票代码" data-testid="invoice-invoice-code" value={form.invoice_code} maxLength={20} disabled={busy} onChange={e=>change('invoice_code',e.target.value)}/></Field>
 {field('实际开票日期','issued_at',{type:'date'})}{field('实际开票单位','issuer_title',{maxLength:120})}<EvidenceUpload form={form} change={change} disabled={busy}/></>}
 {action==='correct'&&<><Notice error>先在线下／实际税务渠道完成更正，再登记真实引用与 PDF。电子票仅支持红字更正方式，纸票作废须有实际外部凭证。这里不会执行红冲或作废，也不会自动退款。</Notice>
 <Field label="实际更正方式" required><Select aria-label="实际更正方式" data-testid="invoice-correction-method" placeholder="请选择实际方式" options={[['red','红字更正'],...(row.medium==='paper'?[['void','纸质票作废']]:[])]} value={form.method} disabled={busy} onChange={e=>change('method',e.target.value)}/></Field>
 {field('实际外部更正引用','actual_reference',{maxLength:64})}{field('实际更正日期','corrected_at',{type:'date'})}<EvidenceUpload form={form} change={change} disabled={busy}/></>}
 {action!=='issue'&&<Field label={'内部说明'+(reasonRequired?'':'（选填）')} required={reasonRequired} hint="最多500字符，仅供内部核对。"><Textarea aria-label="操作理由" data-testid="invoice-action-reason" maxLength={500} rows={3} value={form.reason} disabled={busy} onChange={e=>change('reason',e.target.value)}/></Field>}
 <Check label={confirmation} value={form.confirmed} disabled={busy} onChange={v=>change('confirmed',v)}/>
 </>;
}
function InvoiceDetail({scope,user,selected,onClose,onChanged}){
 const {id,action}=selected,owner=ownerKey(user,scope);
 const [row,setRow]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[form,setForm]=useState(initialForm),[busy,setBusy]=useState(false),[download,setDownload]=useState('');
 const live=useRef(false),lock=useRef(false),queries=useRef(0),controller=useRef(null),ownerRef=useRef(owner);ownerRef.current=owner;
 const path='/'+scope+'/invoices/'+id;
 useEffect(()=>{live.current=true;void load();return()=>{live.current=false;queries.current++;controller.current?.abort();};},[]);
 const current=(n)=>live.current&&ownerRef.current===owner&&(n===undefined||n===queries.current);
 function change(k,v){if(lock.current)return;setForm(f=>({...f,[k]:v,...(k!=='confirmed'?{confirmed:false}:{})}));setError('');}
 async function load(){const n=++queries.current;controller.current?.abort();const ctrl=new AbortController();controller.current=ctrl;setLoading(true);setRow(null);setForm(initialForm());
  try{const r=parseInvoice((await api(path,{signal:ctrl.signal}))?.data,{detail:true});if(!current(n))return;if(r.id!==id||scope==='org'&&r.org_id!==user.org_id)throw Error('不属于当前机构。');setRow(r);}
  catch(e){if(current(n)&&e?.name!=='AbortError')setError('发票详情未能核对，请刷新记录。');}finally{if(current(n))setLoading(false);}
 }
 const allowed=Boolean(row&&action&&invoiceActions(row,user,scope)[action]);
 const payload=()=>{try{return row&&allowed?invoiceMutation(row,action,form):null;}catch{return null;}};
 async function mutate(){const body=payload();if(!body||!allowed||lock.current)return;lock.current=true;setBusy(true);setError('');setForm(f=>({...f,confirmed:false}));
  try{const res=await api(path+'/'+POSTS[action],{method:'POST',body});if(!current())return;const actual=validateInvoiceUpdate(res?.data,row);const expected=action==='review'?body.decision:({withdraw:'withdrawn',cancel:'cancelled',issue:'issued',correct:'corrected'})[action];if(actual.status!==expected||actual.revision<=row.revision)throw Error('操作结果未确认。');void Promise.resolve(onChanged(actual)).catch(()=>{});onClose(true);}
  catch(e){if(current()){setError(invoiceFailure(e));await load();}}finally{lock.current=false;if(current())setBusy(false);}
 }
 async function downloadEvidence(e){if(lock.current||download||!row||!invoiceAccess(user,scope)||!row.evidence.some(x=>x.kind===e.kind&&x.sha256===e.sha256))return;lock.current=true;setDownload(e.kind);setError('');
  try{const response=await api(path+'/evidence/'+e.kind),bytes=await verifiedEvidenceBytes(response,e);if(!current())return;
   const url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));const a=document.createElement('a');a.href=url;a.download='invoice-'+row.id+'-'+e.kind+'.pdf';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){if(current())setError('凭证下载未能核对，请刷新详情或联系平台管理员。');}finally{lock.current=false;if(current())setDownload('');}
 }
 const title=action?ACTIONS[action]:'发票申请详情';
 const submitText=action==='issue'?'确认登记实际开具':action==='correct'?'确认登记实际更正':action==='review'?'确认提交审核':action==='cancel'?'确认取消未开票申请':'确认撤回申请';
 return <Modal open title={title} width={620} onClose={()=>{if(!lock.current)onClose(false);}} footer={<><Button variant="outline" type="button" disabled={busy||Boolean(download)} onClick={()=>onClose(false)}>关闭</Button>{action&&<Button type="button" variant={['cancel','correct'].includes(action)?'danger':'primary'} loading={busy} disabled={!allowed||loading||Boolean(download)||!payload()} onClick={mutate}>{submitText}</Button>}</>}>
 {error&&<Notice error>{error}</Notice>}{loading?<Loading text="正在读取鉴权发票详情…"/>:!row?<Button variant="outline" onClick={load}>重新读取详情</Button>:<>
 <Facts item={row}/><MemberInfo row={row}/>
 <div className="small muted" style={{margin:'12px 0'}}>登记信息与附件不代表税务机构验真，不构成系统自动开具。</div>
 {row.evidence.length>0&&<div className="card" style={{padding:12,margin:'12px 0'}}><h4>原始已登记凭证（仅私有附件下载）</h4>{row.evidence.map(e=><div key={e.kind} style={{marginTop:10}}><div className="row between wrap"><b>{EVIDENCE_LABELS[e.kind]} · {Math.ceil(e.size_bytes/1024)} KiB</b><Button data-testid={'invoice-evidence-'+row.id+'-'+e.kind} icon={Download} type="button" size="sm" variant="outline" loading={download===e.kind} disabled={busy||Boolean(download)} onClick={()=>downloadEvidence(e)}>下载 PDF 附件</Button></div><div className="small mono muted" style={{overflowWrap:'anywhere'}}>SHA-256：{e.sha256}</div></div>)}</div>}
 {action&&!allowed?<Notice error>当前状态、退款或权限已变化，不能继续此操作。</Notice>:action&&<ActionForm key={action+':'+row.revision} action={action} row={row} form={form} change={change} busy={busy||Boolean(download)}/>}
 </>}
 </Modal>;
}
export function InvoiceList({scope,user}){
 const navigate=useNavigate(),owner=ownerKey(user,scope),ownerRef=useRef(owner);ownerRef.current=owner;
 const [state,setState]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[page,setPage]=useState(1),[filter,setFilter]=useState(''),[selected,setSelected]=useState(null),[notice,setNotice]=useState('');
 const live=useRef(false),seq=useRef(0),path='/'+scope+'/invoices';
 async function load(){const n=++seq.current,captured=owner;if(!captured)return;setLoading(true);setError('');
  try{const params=new URLSearchParams({page:String(page),page_size:String(PAGE_SIZE),...(filter?{status:filter}:{})}),res=await api(path+'?'+params);if(!live.current||ownerRef.current!==captured||seq.current!==n)return;
   if(!Array.isArray(res?.data)||!Number.isSafeInteger(res.total)||res.total<0||res.page!==page||!Number.isSafeInteger(res.page_size)||res.page_size<1)throw Error('列表未确认。');
   const seen=new Set(),rows=[];let invalid=0;for(const raw of res.data)try{const r=parseInvoice(raw);if(seen.has(r.id)||scope==='org'&&r.org_id!==user.org_id)throw Error();seen.add(r.id);rows.push(r);}catch{invalid++;}
   setState({owner:captured,rows,total:invalid&&scope==='org'?rows.length:res.total,invalid});
  }catch(e){if(live.current&&ownerRef.current===captured&&seq.current===n){setState(null);setError('发票列表无法核对，请刷新重试。');}}
  finally{if(live.current&&ownerRef.current===captured&&seq.current===n)setLoading(false);}
 }
 useEffect(()=>{live.current=true;return()=>{live.current=false;seq.current++;};},[]);useEffect(()=>{setSelected(null);setNotice('');setPage(1);setFilter('');},[owner]);useEffect(()=>{if(owner)void load();},[owner,page,filter]);
 if(!owner)return null;
 const visible=state?.owner===owner?state:null,rows=visible?.rows||[],total=visible?.total||0;
 return <><PageHeader title={scope==='org'?'发票申请与记录':'发票内部审核与办理登记'} icon={FileText} sub="单位普通发票，仅管理内部申请、审核和已实际在外部完成的开具／更正记录。不是在线税务开票服务。" actions={<div className="row wrap">{scope==='org'&&invoiceAccess(user,scope,'request')&&<Button variant="outline" type="button" onClick={()=>navigate('/org/recharge')}>前往充值订单申请</Button>}<Button variant="outline" loading={loading} icon={RefreshCw} onClick={()=>{setNotice('');void load();}}>刷新发票记录</Button></div>}/>
 <Notice>仅真实支付且服务端核验符合条件的充值订单可申请全额普通发票。开发模拟、历史未核验订单不支持。申请或审核不代表实际开票，退款相关发票由人工跟进外部办理。</Notice>
 {error&&<Notice error>{error}</Notice>}{visible?.invalid>0&&<Notice error>{visible.invalid} 条记录无法核对，已隐藏其内容和操作。</Notice>}{notice&&<Notice>{notice}</Notice>}
 <section className="card pad-0" data-testid="invoice-list"><div className="row between wrap" style={{padding:'14px 16px'}}><Select aria-label="发票状态筛选" value={filter} options={[['','全部状态'],...Object.entries(INVOICE_LABELS)]} style={{width:'auto'}} onChange={e=>{setFilter(e.target.value);setPage(1);setNotice('');}}/><span className="small muted">共 {total} 条记录</span></div>
 <DataTable rows={rows} loading={loading} emptyText="暂时没有发票记录" columns={[
 {key:'order',title:'原充值订单',render:r=><div className="small mono" style={{overflowWrap:'anywhere'}}>{r.out_trade_no}{scope==='admin'&&<div className="muted">机构 #{r.org_id}</div>}</div>},
 {key:'title',title:'单位抬头',render:r=><b style={{overflowWrap:'anywhere'}}>{r.buyer_title}</b>},
 {key:'amount',title:'锁定全额金额',render:r=><b className="mono">{invoiceMoney(r.amount_fen)}</b>},
 {key:'status',title:'办理状态',render:r=><div data-testid={'invoice-status-'+r.id}><InvoiceStatusBadge status={r.status}/>{r.tax_followup_required&&<div className="small" style={{color:'#93610b'}}>退款涉及已开票据 · 人工税务跟进</div>}</div>},
 {key:'date',title:'申请时间',render:r=><span className="small muted">{fmtTime(r.requested_at)}</span>},
 {key:'ops',title:'操作',render:r=><div className="actions wrap"><Button type="button" size="sm" variant="outline" data-testid={'invoice-detail-'+r.id} disabled={loading} onClick={()=>setSelected({id:r.id,owner})}>详情</Button>{Object.entries(invoiceActions(r,user,scope)).filter(([,ok])=>ok).map(([kind])=><Button key={kind} data-testid={'invoice-'+kind+'-'+r.id} type="button" size="sm" variant="outline" disabled={loading} onClick={()=>setSelected({id:r.id,action:kind,owner})}>{ACTIONS[kind]}</Button>)}</div>}
 ]}/>
 {total>PAGE_SIZE&&<div className="row between" style={{padding:12}}><Button variant="outline" size="sm" disabled={loading||page<=1} onClick={()=>setPage(v=>v-1)}>上一页</Button><span className="small muted">第 {page} / {Math.ceil(total/PAGE_SIZE)} 页</span><Button variant="outline" size="sm" disabled={loading||page*PAGE_SIZE>=total} onClick={()=>setPage(v=>v+1)}>下一页</Button></div>}</section>
 {selected?.owner===owner&&<InvoiceDetail key={owner+':'+selected.id+':'+(selected.action||'detail')} scope={scope} user={user} selected={selected} onClose={()=>setSelected(null)} onChanged={()=>{setNotice('服务端已更新内部发票记录。实际外部办理结果需以原始凭证及人工核对为准。');void load();}}/>}
 </>;
}
export function OrgInvoices(){const {user}=useAuth();return <InvoiceList scope="org" user={user}/>;}
export function AdminInvoices(){const {user}=useAuth();return <InvoiceList scope="admin" user={user}/>;}
