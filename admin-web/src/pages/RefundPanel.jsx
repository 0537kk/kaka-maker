import React,{useEffect,useRef,useState} from 'react';
import {AlertTriangle,Info,RefreshCw,Receipt} from 'lucide-react';
import {api,fmtTime,fmtNum} from '../api.js';
import {Badge,Button,Field,Modal,Textarea,Select,DataTable,Loading} from '../components.jsx';
import {canRequestRefund,refundAccess,refundGate,parseRefund,verifyRefundForOrder,verifyRefundUpdate,refundActions,refundMoney,refundStatusLabel,refundPointsLabel,refundFailure} from './refund-policy.js';

const FILTERS=['requested','rejected','processing','unknown','not_found','abnormal','completed','closed'];
const PAGE_SIZE=20;
const ownerKey=(user,scope)=>refundAccess(user,scope)?`${scope}:${user.org_id??'platform'}:${user.id}`:null;
const validReason=reason=>typeof reason==='string'&&reason.trim().length>0&&reason.trim().length<=500;
function Check({checked,onChange,label,disabled}){return <label className="row" style={{alignItems:'flex-start',gap:8,fontWeight:600,margin:'12px 0'}}><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>;}
function RefundFacts({item}){return <div className="pay-order-box" style={{margin:'12px 0'}}><div><div className="po-k">原充值订单</div><div className="po-v mono" style={{overflowWrap:'anywhere'}}>{item.out_trade_no}</div></div><div><div className="po-k">全额原路退款金额</div><b className="po-v">{refundMoney(item.amount_fen)}</b></div><div><div className="po-k">对应积分</div><b className="po-v">{fmtNum(item.points)} 积分</b></div>{item.out_refund_no?<div><div className="po-k">原退款单号</div><div className="po-v mono" style={{overflowWrap:'anywhere'}}>{item.out_refund_no}</div></div>:null}</div>;}
function RefundNotice({children,error=false}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{alignItems:'flex-start',margin:'8px 0'}}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
export function RefundRequestAction({order,paymentStatus,user,onChanged,disabled=false}){
 const [open,setOpen]=useState(false),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');const alive=useRef(true),lock=useRef(false),scopeRef=useRef(ownerKey(user,'org'));scopeRef.current=ownerKey(user,'org');
 const eligible=canRequestRefund(order,paymentStatus,user);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 function show(){if(!eligible||disabled||lock.current)return;setReason('');setConfirmed(false);setError('');setOpen(true);}
 function close(){if(!lock.current){setOpen(false);setReason('');setConfirmed(false);setError('');}}
 async function submit(){
   if(lock.current||!eligible||!confirmed||reason.trim().length>500||disabled)return;
   const owner=scopeRef.current,pinned=order;lock.current=true;setBusy(true);setError('');setConfirmed(false);
   const current=()=>alive.current&&scopeRef.current===owner;
   try{
     const r=await api(`/org/recharge-orders/${pinned.id}/refund-request`,{method:'POST',body:reason.trim()?{reason:reason.trim()}:{} });
     if(!current())return;const record=verifyRefundForOrder(r?.data,pinned);
     setOpen(false);setReason('');setError('');void Promise.resolve(onChanged?.(record)).catch(()=>{});
   }catch(e){if(current())setError(refundFailure(e));}
   finally{lock.current=false;if(current())setBusy(false);}
 }
 return <>{eligible&&<Button size="sm" type="button" variant="outline" data-testid={`refund-request-${order.id}`} disabled={disabled||busy} onClick={show}>申请退款</Button>}
  {open&&<div data-testid="refund-request-dialog"><Modal open title="申请全额原路退款" width={500} onClose={close} footer={<><Button variant="outline" disabled={busy} onClick={close}>取消</Button><Button loading={busy} disabled={!eligible||!confirmed||reason.trim().length>500||disabled} onClick={submit}>确认提交申请</Button></>}>
    <RefundFacts item={order}/><RefundNotice>仅提交全额原路退款申请，需平台管理员审批。申请阶段不冻结或扣除积分，也不会立即向微信发起退款。</RefundNotice>
    {!eligible&&<RefundNotice error>当前订单或退款通道已变化，暂不能提交新申请。请关闭后刷新记录。</RefundNotice>}
    {error&&<div className="login-err" role="alert">{error}</div>}
    <Field label="申请理由（选填）" hint="仅供机构和平台内部核对；不要输入收款账号、身份证、银行卡等私人信息。最多500字符。"><Textarea data-testid="refund-reason" aria-label="退款申请理由" maxLength={500} rows={3} disabled={busy} value={reason} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></Field>
    <Check label="确认申请全额原路退款" checked={confirmed} disabled={busy||!eligible} onChange={setConfirmed}/>
  </Modal></div>}
 </>;
}

export default function RefundPanel({scope,user,paymentStatus,refreshNonce=0,onChanged}){
 const [state,setState]=useState(null),[loading,setLoading]=useState(true),[loadError,setLoadError]=useState(''),[filter,setFilter]=useState(''),[page,setPage]=useState(1),[dialog,setDialog]=useState(null),[busy,setBusy]=useState(''),[busyId,setBusyId]=useState(null),[confirmed,setConfirmed]=useState(false),[invoiceFollowup,setInvoiceFollowup]=useState(false),[reason,setReason]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const owner=ownerKey(user,scope),active=useRef(true),seq=useRef(0),ownerRef=useRef(owner),lock=useRef(false);ownerRef.current=owner;
 const live=(captured,n)=>active.current&&ownerRef.current===captured&&(n===undefined||seq.current===n);
 const visible=state?.owner===owner?state:null,rows=visible?.rows||[],total=visible?.total||0,invalidCount=visible?.invalidCount||0;
 const readPath=`/${scope}/refunds`;
 async function load(){
   const captured=owner,n=++seq.current;if(!captured){setState(null);setLoading(false);return;}
   setLoading(true);setLoadError('');
   try{
     const query=new URLSearchParams({page:String(page),page_size:String(PAGE_SIZE),...(filter?{status:filter}:{})});const reply=await api(`${readPath}?${query}`);
     if(!live(captured,n))return;
     if(!Array.isArray(reply?.data)||!Number.isSafeInteger(reply.total)||reply.total<0||reply.page!==page||!Number.isSafeInteger(reply.page_size)||reply.page_size<1)throw Error('退款列表无法核对。');
     const parsed=[],seen=new Set();let invalid=0;
     for(const item of reply.data){try{const row=parseRefund(item);if(seen.has(row.id)||scope==='org'&&row.org_id!==Number(user.org_id))throw Error('无权展示该退款。');seen.add(row.id);parsed.push(row);}catch{invalid++;}}
     setState({owner:captured,rows:parsed,total:scope==='org'&&invalid?parsed.length:reply.total,invalidCount:invalid});
   }catch(e){if(live(captured,n)){setState(null);setLoadError('未能读取可核对的退款记录，请刷新后重试。');}}
   finally{if(live(captured,n))setLoading(false);}
 }
 useEffect(()=>{active.current=true;return()=>{active.current=false;seq.current++;};},[]);
 useEffect(()=>{setDialog(null);setConfirmed(false);setInvoiceFollowup(false);setReason('');setNotice('');setError('');},[owner]);
 useEffect(()=>{if(owner)void load();},[owner,filter,page,refreshNonce]);
 function changeFilter(value){if(lock.current)return;setFilter(value);setPage(1);setDialog(null);setError('');setNotice('');}
 const findRow=id=>rows.find(x=>x.id===id);
 const selected=dialog?findRow(dialog.id):null;
 const allowed=(row,kind)=>Boolean(row&&refundActions(row,paymentStatus,user,scope)[kind]);
 function begin(row,kind){if(lock.current||loading||!allowed(row,kind))return;setDialog({id:row.id,kind});setReason('');setConfirmed(false);setInvoiceFollowup(false);setError('');setNotice('');}
 function cancel(){if(lock.current)return;setDialog(null);setReason('');setConfirmed(false);setInvoiceFollowup(false);setError('');}
 async function mutate(row,kind){
   const fresh=findRow(row?.id);if(lock.current||loading||!fresh||!allowed(fresh,kind))return;
   if((kind==='approve'||kind==='retry')&&!confirmed||kind==='approve'&&fresh.invoice_followup_required&&!invoiceFollowup||kind==='reject'&&!validReason(reason))return;
   const captured=owner;lock.current=true;setBusy(kind);setBusyId(fresh.id);setConfirmed(false);setInvoiceFollowup(false);setError('');setNotice('');
   try{
     const action=kind==='retry'?'reconcile':kind;
     const body=kind==='approve'?{confirm:true,...(fresh.invoice_followup_required&&invoiceFollowup?{confirm_invoice_followup:true}:{})}:kind==='reject'?{reason:reason.trim()}:kind==='retry'?{retry_create:true}:{};
     const reply=await api(`${readPath}/${fresh.id}/${action}`,{method:'POST',body});if(!live(captured))return;
     const actual=verifyRefundUpdate(reply?.data,fresh);
     if(kind==='approve'&&actual.status==='requested'||kind==='reject'&&actual.status!=='rejected')throw Error('审批结果尚未确认。');
     setState(old=>old?.owner===captured?{...old,rows:old.rows.map(r=>r.id===actual.id?actual:r)}:old);setDialog(null);setReason('');
     if(actual.manual_review)setNotice(refundStatusLabel(actual)+'，请联系平台核对；不会自动重复扣除或释放积分。');
     else if(actual.status==='completed')setNotice('服务端已核验退款完成；对应冻结积分已扣除一次。');
     else if(actual.status==='closed')setNotice('服务端已核验退款关闭；对应冻结积分已释放。');
     else if(actual.status==='rejected')setNotice('退款申请已驳回，未冻结积分。');
     else if(actual.points_state==='held')setNotice('退款记录已更新；对应积分处于冻结状态，退款结果仍待可信核验。');
     else setNotice('退款记录已由服务端更新。');
     void Promise.resolve(onChanged?.(actual)).catch(()=>{});await load();
   }catch(e){if(live(captured)){setError(refundFailure(e));setConfirmed(false);setInvoiceFollowup(false);await load();}}
   finally{lock.current=false;if(live(captured)){setBusy('');setBusyId(null);}}
 }
 if(!owner)return null;
 const dialogKind=dialog?.kind,title=dialogKind==='approve'?'确认审批全额原路退款':dialogKind==='reject'?'驳回退款申请':'确认恢复原退款单';
 const dialogText=dialogKind==='approve'?'批准后将冻结该充值订单对应的全部积分，并向微信发起真实全额原路退款请求。不能自动判断资金已到账，最终结果须由服务端独立签名查询确认。':dialogKind==='reject'?'驳回仅拒绝当前退款申请，不会发起退款或冻结、扣除积分。原因仅供机构与平台内部核对。':'恢复仅重试原退款单号；只有服务端签名查询确认符合恢复条件才可请求微信，绝不会自动创建另一笔退款或释放积分。';
 const submitEnabled=Boolean(selected&&!loading&&!busy&&allowed(selected,dialogKind)&&(dialogKind==='reject'?validReason(reason):confirmed)&&(!(dialogKind==='approve'&&selected.invoice_followup_required)||invoiceFollowup));
 return <section className="card pad-0" style={{marginTop:18}} data-testid="refund-list">
   <div className="row between wrap" style={{padding:'15px 16px',gap:8}}><div><h3 style={{fontSize:15}}><Receipt size={16} style={{verticalAlign:-2,color:'var(--primary)',marginRight:5}}/>{scope==='org'?'我的机构退款记录':'充值退款审批与核验'}</h3><p className="small muted" style={{margin:'5px 0 0'}}>仅支持真实微信 Native 已核验订单的全额原路退款。开发模拟和历史未核验订单不支持退款。</p></div><div className="row wrap" style={{gap:7}}><Badge dot tone={refundGate(paymentStatus)?'green':'gray'}>{refundGate(paymentStatus)?'真实退款已开放':'暂停新申请 / 审批 / 恢复'}</Badge><Button size="sm" type="button" variant="outline" icon={RefreshCw} disabled={Boolean(busy)} loading={loading} onClick={()=>{setNotice('');setError('');void load();}}>刷新退款记录</Button></div></div>
   <div style={{padding:'0 16px 12px'}}><RefundNotice>待审批、已驳回均不冻结积分；审批受理后的处理中、未知、查无记录或异常仍保持冻结。仅服务端独立签名查询确认退款完成才扣除对应积分；无冲突的确认关单才释放冻结积分。微信证据冲突时联系平台人工核对，不会自动重复扣除或释放。查询不发起新退款。</RefundNotice>
    {loadError&&<RefundNotice error>{loadError}</RefundNotice>}{invalidCount>0&&<RefundNotice error>有 {invalidCount} 条记录未能核对，不展示其内容或操作。</RefundNotice>}{notice&&<RefundNotice>{notice}</RefundNotice>}{error&&!dialog&&<RefundNotice error>{error}</RefundNotice>}
    <div className="row between wrap" style={{gap:9,margin:'8px 0'}}><Select aria-label="退款状态筛选" value={filter} disabled={Boolean(busy)} onChange={e=>changeFilter(e.target.value)} options={[{value:'',label:'全部退款状态'},...FILTERS.map(v=>({value:v,label:refundStatusLabel({status:v})}))]} style={{width:'auto',minWidth:160}}/><span className="small muted">共 {total} 条退款记录</span></div>
    {loading&&!visible?<Loading text="正在读取退款记录…"/>:<DataTable rows={rows} emptyText="暂时没有退款记录" columns={[
      {key:'order',title:'原充值 / 退款单号',render:r=><div className="small mono" style={{overflowWrap:'anywhere'}}><b>{r.out_trade_no}</b><br/>{r.out_refund_no?`退款单：${r.out_refund_no}`:'未生成退款单号'}{scope==='admin'&&<div className="muted">机构 #{r.org_id}</div>}</div>},
      {key:'amount',title:'全额原路退款',render:r=><b className="mono">{refundMoney(r.amount_fen)}</b>},
      {key:'status',title:'退款状态',render:r=><div data-testid={`refund-status-${r.id}`}><Badge dot tone={r.manual_review?'amber':r.status==='completed'?'green':r.status==='closed'||r.status==='rejected'?'gray':'amber'}>{refundStatusLabel(r)}</Badge>{r.provider_status&&<div className="small muted">供应商：{r.provider_status}（不单独作为到账确认）</div>}{r.invoice_followup_required&&<div className="small" style={{color:'#93610b'}}>已登记外部发票 · 退款涉及人工税务跟进</div>}</div>},
      {key:'points',title:'积分状态',render:r=><div data-testid={`refund-points-${r.id}`} className="small" style={{color:r.points_state==='held'?'#93610b':undefined}}><b>{refundPointsLabel(r)}</b><div className="muted">订单对应 {fmtNum(r.points)} 积分</div></div>},
      {key:'reason',title:'内部申请 / 审核说明',render:r=><div className="small" style={{maxWidth:180,overflowWrap:'anywhere',whiteSpace:'pre-wrap'}}>{r.reason||'—'}{r.reject_reason&&<div className="muted">驳回：{r.reject_reason}</div>}</div>},
      {key:'date',title:'申请 / 核验时间',render:r=><div className="small muted">{fmtTime(r.requested_at)}{r.approved_at&&<div>审批 {fmtTime(r.approved_at)}</div>}{r.completed_at&&<div>{r.manual_review?'账本结算':'完成'} {fmtTime(r.completed_at)}</div>}</div>},
      {key:'ops',title:'操作',width:1,render:r=><div className="actions" style={{flexWrap:'wrap'}}>{allowed(r,'approve')&&<Button type="button" size="sm" data-testid={`refund-approve-${r.id}`} disabled={loading||Boolean(busy)} onClick={()=>begin(r,'approve')}>审批退款</Button>}{allowed(r,'reject')&&<Button type="button" size="sm" variant="outline" data-testid={`refund-reject-${r.id}`} disabled={loading||Boolean(busy)} onClick={()=>begin(r,'reject')}>驳回</Button>}{allowed(r,'reconcile')&&<Button type="button" size="sm" variant="outline" icon={RefreshCw} data-testid={`refund-reconcile-${r.id}`} disabled={loading||Boolean(busy)} loading={busy==='reconcile'&&busyId===r.id} onClick={()=>mutate(r,'reconcile')}>查询退款状态</Button>}{allowed(r,'retry')&&<Button type="button" size="sm" variant="outline" data-testid={`refund-retry-${r.id}`} disabled={loading||Boolean(busy)} onClick={()=>begin(r,'retry')}>恢复原退款单</Button>}</div>},
    ]}/>}
    {total>PAGE_SIZE&&<div className="row between" style={{marginTop:12}}><Button variant="outline" size="sm" disabled={loading||Boolean(busy)||page<=1} onClick={()=>setPage(v=>v-1)}>上一页</Button><span className="small muted">第 {page} / {Math.ceil(total/PAGE_SIZE)} 页</span><Button variant="outline" size="sm" disabled={loading||Boolean(busy)||page*PAGE_SIZE>=total} onClick={()=>setPage(v=>v+1)}>下一页</Button></div>}
   </div>
   {dialog&&<div data-testid={`refund-${dialogKind}-dialog`}><Modal open title={title} width={520} onClose={cancel} footer={<><Button variant="outline" disabled={Boolean(busy)} onClick={cancel}>取消</Button><Button variant={dialogKind==='approve'||dialogKind==='retry'?'danger':'primary'} loading={busy===dialogKind} disabled={!submitEnabled} onClick={()=>mutate(selected,dialogKind)}>{dialogKind==='approve'?'确认审批并退款':dialogKind==='reject'?'确认驳回':'确认恢复退款'}</Button></>}>
      {selected?<RefundFacts item={selected}/>:null}<RefundNotice>{dialogText}</RefundNotice>
      {dialogKind==='approve'&&selected?.invoice_followup_required&&<><RefundNotice error>此订单有已登记外部发票。退款不会自动红冲、作废或完成税务更正；请在实际外部渠道办理并登记实际凭证。</RefundNotice><Check checked={invoiceFollowup} disabled={Boolean(busy||loading)} label="确认已知需人工跟进发票税务处理" onChange={setInvoiceFollowup}/></>}
      {selected?.reason&&<div className="small" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>申请说明：{selected.reason}</div>}
      {error&&<div className="login-err" role="alert">{error}</div>}
      {!selected||(!loading&&!busy&&!allowed(selected,dialogKind))?<RefundNotice error>当前记录或退款通道已变化，请刷新并重新选择，不会自动提交。</RefundNotice>:null}
      {dialogKind==='reject'?<Field label="驳回理由" required hint="内部说明，1–500 字符，不含收款账号等隐私"><Textarea aria-label="驳回理由" data-testid="refund-reject-reason" maxLength={500} rows={3} disabled={Boolean(busy)} value={reason} onChange={e=>setReason(e.target.value)}/></Field>:<Check checked={confirmed} disabled={Boolean(busy||loading)||!selected||!allowed(selected,dialogKind)} label={dialogKind==='approve'?'确认真实全额原路退款并冻结积分':'确认恢复同一退款单'} onChange={setConfirmed}/>}
   </Modal></div>}
 </section>;
}
