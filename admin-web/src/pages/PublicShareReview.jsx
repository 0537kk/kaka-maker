import React,{useEffect,useRef,useState} from 'react';
import {Share2,ShieldCheck,Eye,RefreshCw,Lock,AlertTriangle,Info,CheckCircle2,XCircle,Clock} from 'lucide-react';
import {api,useAuth,fmtTime,fmtNum} from '../api.js';
import {useOrgs} from './platformCommon.jsx';
import {PageHeader,StatCard,Badge,Button,Field,Textarea,Select,Modal,Loading,EmptyState,DataTable} from '../components.jsx';
import {publicShareAccess,publicShareSessionKey,normalizePublicShare,publicShareListPath,publicSharePath,publicShareStatus,publicShareLinkStatus,buildApproval,buildRejection,buildRevocation,safePngResponse,publicShareError,SHARE_STATUS_LABEL} from './public-share-review.js';

const arr=value=>Array.isArray(value)?value:[];
const roleLabel={student:'学生',teacher:'教师',org_admin:'机构管理员'};
const count=value=>Number.isSafeInteger(Number(value))&&value!==null&&value!==undefined&&value!==''&&Number(value)>=0?Number(value):null;
const defaultChecks=()=>({reviewed:false,authorization:false,rights:false,privacy:false});
const checkLabels={reviewed:'已查看精确版本及全部拟公开内容',authorization:'已核验拟公开内容及适用授权',rights:'已核验肖像、版权及公开传播权',privacy:'已检查并移除个人隐私及敏感信息'};
function Notice({children,error=false}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'8px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Check({label,checked,disabled,onChange,hint}){
 return <div className="field" style={{margin:'8px 0'}}><label className="row" style={{gap:8,alignItems:'flex-start'}}><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>{hint?<span className="hint">{hint}</span>:null}</div>;
}
const loadJson=(path,signal)=>api(path,{signal});
function useResource(path,loader=loadJson,identity=''){
 const [tick,setTick]=useState(0),[state,setState]=useState({key:null,data:null,error:null,loading:false});
 const key=path?path+'|'+identity+'|'+tick:null;
 useEffect(()=>{
  if(!path)return undefined;
  let current=true;const controller=new AbortController();
  setState({key,data:null,error:null,loading:true});
  Promise.resolve().then(()=>current?loader(path,controller.signal):null).then(data=>{if(current)setState({key,data,error:null,loading:false});}).catch(error=>{if(current)setState({key,data:null,error,loading:false});});
  return()=>{current=false;controller.abort();};
 },[path,key]);
 const value=!path?{data:null,error:null,loading:false}:state.key===key?state:{data:null,error:null,loading:true};
 return {...value,key,reload:()=>setTick(t=>t+1)};
}
function Badges({row}){
 const status=publicShareStatus(row),link=publicShareLinkStatus(row);
 return <div className="row wrap" style={{gap:6}}><Badge tone={status.tone} dot>{status.label}</Badge><Badge tone={link.tone}>{link.label}</Badge></div>;
}
function State({resource,emptyText='暂时没有可查看记录'}){
 if(resource.loading)return <Loading text="正在读取服务端真实审核状态…"/>;
 if(resource.error)return <EmptyState icon={AlertTriangle} title="加载失败" desc={publicShareError(resource.error)} action={<Button onClick={resource.reload}>重试</Button>}/>;
 return <EmptyState icon={ShieldCheck} title={emptyText} desc="请刷新后重试或调整筛选范围。"/>;
}
function HumanStatements({row}){
 const labels=[['public_content','已明确拟公开内容'],['authorized_content','拟公开内容的适用授权'],['image_rights','肖像及图像使用权'],['copyright','版权及公开传播权'],...(row.hasImage?[['image_from_work','静态图片来自对应作品']]:[])];
 return <section className="card" data-testid="public-share-author-statements" style={{padding:13,border:'1px solid #e2eaf6',boxShadow:'none'}}>
  <b>提交人声明（非已核实证明）</b>
  <p className="small muted" style={{lineHeight:1.65,margin:'7px 0'}}>以下是申请人提交的声明，不表示系统或审核者实际获得或验证了内容授权、肖像权、版权等。需要人工核实；无法核实请驳回。</p>
  <div className="row wrap" style={{gap:7}}>{labels.map(([key,label])=><Badge key={key} tone={row.authorConfirmations[key]?'blue':'red'}>{row.authorConfirmations[key]?<CheckCircle2 size={12}/>:<AlertTriangle size={12}/>} {label}：{row.authorConfirmations[key]?'已声明':'未声明'}</Badge>)}</div>
 </section>;
}
function PreviewBody({scope,row,busy,user,onApprove,onReject,onRevoke}){
 const [checks,setChecks]=useState(defaultChecks),[mode,setMode]=useState(''),[reason,setReason]=useState(''),[localError,setLocalError]=useState(''),[seenImageKey,setSeenImageKey]=useState(null),[imageErrorKey,setImageErrorKey]=useState(null);
 const preview=useResource(row.hasImage?publicSharePath(scope,row.id)+'/preview.png':null,async(p,signal)=>safePngResponse(await api(p,{signal}),row.imageHash),row.revision+':'+row.imageHash);
 const decoded=!row.hasImage||Boolean(preview.data&&!preview.error&&!preview.loading&&seenImageKey===preview.key&&imageErrorKey!==preview.key);
 const approve=()=>{setLocalError('');try{onApprove(buildApproval(user,row,{...checks,previewReady:decoded}));}catch(e){setLocalError(e.message);}};
 let approvalAllowed=false;
 try{buildApproval(user,row,{...checks,previewReady:decoded});approvalAllowed=true;}catch{}
 const action=()=>{
  setLocalError('');
  try{if(mode==='reject')onReject(buildRejection(user,row,reason));else if(mode==='revoke')onRevoke(buildRevocation(user,row,reason));}
  catch(e){setLocalError(e.message);}
 };
 const start=value=>{setLocalError('');setReason('');setMode(value);};
 return <div className="stack" style={{gap:12}}>
  <div className="row between wrap"><Badges row={row}/><span className="small muted">申请 #{row.id} · {fmtTime(row.requestedAt)}</span></div>
  <section className="card" data-testid="public-share-version" style={{padding:13,border:'1px solid #dbe7ff',boxShadow:'none',background:'#f8fbff'}}>
   <b>对应精确已发布作品版本（固定，非实时草稿）</b><div className="form-grid" style={{marginTop:10}}>
    <div><span className="small muted">作品编号</span><div className="mono">#{row.workId}</div></div>
    <div><span className="small muted">发布版本</span><div><b>版本 {row.revisionNumber}</b> · 版本 #{row.revisionId}</div></div>
    <div className="span2" style={{minWidth:0}}><span className="small muted">服务端固定版本哈希（SHA-256）</span><div><code style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.snapshotHash}</code></div></div>
   </div>
   <p className="small muted" style={{margin:'8px 0 0'}}>审核仅读取此固定版本标识和哈希，不读取或执行原始 HTML、JavaScript、源文件或链接。</p>
  </section>
  <section className="card" style={{padding:13,border:'1px solid #e3eaf6',boxShadow:'none'}} data-testid="public-share-proposed-content">
   <b>拟公开内容（实际匿名显示文本）</b><div style={{margin:'10px 0 5px',fontSize:17,fontWeight:750,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.title}</div>
   <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',lineHeight:1.75,margin:'7px 0 12px'}}>{row.description||'（没有拟公开简介）'}</p>
   {row.hasImage?<div>
    <b className="small">拟公开静态 PNG</b>
    {preview.loading?<Loading text="正在验证拟公开 PNG…"/>:preview.error?<Notice error>静态 PNG 未能确认：{publicShareError(preview.error)} <Button size="sm" variant="outline" onClick={()=>{setChecks(defaultChecks());preview.reload();}}>重试图片</Button></Notice>:preview.data?<><div style={{background:'#f7f9fc',border:'1px solid #e5ebf6',borderRadius:10,padding:10,textAlign:'center',marginTop:8}}>
      <img key={preview.key} data-testid="public-share-png" src={preview.data.src} alt="拟公开静态 PNG（仅审核预览）" style={{display:'block',maxWidth:'100%',maxHeight:340,objectFit:'contain',margin:'auto'}} onLoad={()=>setSeenImageKey(preview.key)} onError={()=>{setImageErrorKey(preview.key);setChecks(defaultChecks());}}/>
     </div>{imageErrorKey===preview.key?<Notice error>图片无法正常解码，不能批准公开分享。</Notice>:<p className="small muted" style={{overflowWrap:'anywhere'}}>{preview.data.width} × {preview.data.height} · 静态 PNG · {preview.data.hashVerified?'已核对图片 SHA-256':'图片哈希由服务器固定'}</p>}
     <div className="small muted" style={{overflowWrap:'anywhere'}}>图片 SHA-256：<code>{row.imageHash}</code></div>
    </>:null}
   </div>:<Notice>本申请未附静态 PNG，拟公开内容只有以上匿名标题和简介。</Notice>}
  </section>
  <HumanStatements row={row}/>
  <section className="card" style={{padding:13,border:'1px solid #e2eaf6',boxShadow:'none'}}>
   <b>审核、撤销及有效期</b><div className="form-grid" style={{marginTop:9}}><div><span className="small muted">审核时间</span><div>{row.reviewedAt?fmtTime(row.reviewedAt):'—'}</div></div>
   <div><span className="small muted">作者签发链接的到期时间</span><div>{row.expiresAt?fmtTime(row.expiresAt):'尚未签发链接'}</div></div>{row.reviewReason?<div className="span2"><span className="small muted">审核理由</span><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:'4px 0'}}>{row.reviewReason}</p></div>:null}
   {row.revokedAt||row.revocationReason?<div className="span2"><span className="small muted">撤销 {row.revokedAt?fmtTime(row.revokedAt):''}</span><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:'4px 0'}}>{row.revocationReason||'（无理由记录）'}</p></div>:null}</div>
   <p className="small muted">批准并不等于公开。作者仍须明确生成有效期 1–30 日的分享链接。作品下架、撤回、已发布版本变化或账号/机构状态变化会使已有链接失效。本页不呈现或签发访客链接。</p>
  </section>
  {localError?<Notice error>{localError}</Notice>:null}
  {scope==='org'&&row.canReview&&mode===''?<section className="card" style={{padding:13,border:'1px solid #dce7fb',background:'#fafcff',boxShadow:'none'}} data-testid="public-share-approval">
   <b>人工审核声明</b><p className="small muted" style={{lineHeight:1.65}}>勾选表示你针对本次拟公开内容作出人工核验声明，并不代表系统已经获得或验证内容授权、肖像授权或版权。无法核实、含私人信息或预览不完整时，应驳回。</p>
   <Check label={checkLabels.reviewed} checked={checks.reviewed} disabled={busy||!decoded} onChange={v=>setChecks(c=>({...c,reviewed:v}))} hint="须查看此处固定版本编号、哈希、匿名标题、简介及全部静态图片（如有）。"/>
   <Check label={checkLabels.authorization} checked={checks.authorization} disabled={busy} onChange={v=>setChecks(c=>({...c,authorization:v}))} hint="已核验本次内容符合机构公开规则并具有适用的对外展示授权；无法确认时请勿批准。"/>
   <Check label={checkLabels.rights} checked={checks.rights} disabled={busy} onChange={v=>setChecks(c=>({...c,rights:v}))} hint="已核验涉及人的肖像使用权、作品及素材版权、拟公开传播授权。"/>
   <Check label={checkLabels.privacy} checked={checks.privacy} disabled={busy} onChange={v=>setChecks(c=>({...c,privacy:v}))} hint="已检查拟公开标题、简介及图片，个人身份、联系方式、地址、学生敏感资料等均已移除或依法适当处理。"/>
   <div className="row wrap" style={{gap:8,marginTop:9}}><Button loading={busy} disabled={!approvalAllowed} icon={ShieldCheck} onClick={approve}>批准公开分享</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>start('reject')}>驳回申请</Button></div>
  </section>:null}
  {scope==='admin'?<Notice><Lock size={13} style={{verticalAlign:-2}}/> 平台仅监督及撤销，不替机构进行批准或驳回审核。</Notice>:null}
  {row.canRevoke&&mode===''?<div><Button variant="danger" disabled={busy} onClick={()=>start('revoke')}>撤销分享</Button></div>:null}
  {mode?<section className="card" style={{padding:13,border:'1px solid #f1d7d8',background:'#fffafa',boxShadow:'none'}}>
   <b>{mode==='revoke'?'撤销分享':'驳回公开申请'}</b>
   <Notice error>{mode==='revoke'?'撤销后已有公开链接立即不可用；不删除原作品。':'驳回后此申请不可生成公开链接。请给出明确原因。'}</Notice>
   <Field label={mode==='revoke'?'撤销理由':'驳回理由'} required hint="1–200 字，仅填写必要原因，避免包含学生私人信息。"><Textarea aria-label={mode==='revoke'?'撤销理由':'驳回理由'} rows={3} maxLength={200} disabled={busy} value={reason} onChange={e=>setReason(e.target.value)}/></Field>
   <div className="row wrap" style={{gap:8}}><Button variant="danger" loading={busy} disabled={!reason.trim()} onClick={action}>{mode==='revoke'?'确认撤销':'确认驳回'}</Button><Button variant="outline" disabled={busy} onClick={()=>{setMode('');setLocalError('');}}>取消</Button></div>
  </section>:null}
 </div>;
}

function ReviewDialog({scope,user,shareId,onClose,onChanged,onSaved}){
 const path=publicSharePath(scope,shareId),resource=useResource(path);
 const row=normalizePublicShare(user,scope,resource.data?.data),current=row?.id===shareId?row:null;
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),mounted=useRef(true),lock=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const close=()=>{if(!lock.current)onClose();};
 async function action(kind,body){
  if(lock.current||!current||!mounted.current)return;
  lock.current=true;setBusy(true);setError('');
  try{
   const revoke=kind==='revoked';
   const response=await api(path+(revoke?'/revoke':'/review'),{method:revoke?'POST':'PUT',body});
   if(!mounted.current)return;
   const saved=normalizePublicShare(user,scope,response?.data);
   if(!saved||saved.id!==current.id||saved.status!==kind){
    setError('服务端结果未确认，正在重新读取真实状态。');resource.reload();onChanged();return;
   }
   onSaved(kind==='approved'?'已记录机构人工审批；是否公开取决于作者后续明确签发链接。':kind==='rejected'?'该公开分享申请已驳回。':'该分享已撤销，已有公开链接不可用。');
  }catch(e){
   if(!mounted.current)return;
   setError(publicShareError(e));
   if([0,401,403,404,409].includes(e?.status)||e?.status>=500){resource.reload();onChanged();}
  }finally{lock.current=false;if(mounted.current)setBusy(false);}
 }
 return <div data-testid="public-share-review"><Modal open title={scope==='org'?'公开分享审核':'公开分享监督'} width={790} onClose={close} footer={<Button variant="outline" disabled={busy} onClick={close}>关闭</Button>}>
   {error?<Notice error>{error}</Notice>:null}
   {resource.loading||resource.error||!current?<State resource={resource} emptyText="无法确认此分享申请"/>:<PreviewBody key={current.id+':'+current.revision+':'+current.snapshotHash+':'+current.imageHash} scope={scope} user={user} row={current} busy={busy} onApprove={payload=>void action('approved',payload)} onReject={payload=>void action('rejected',payload)} onRevoke={payload=>void action('revoked',payload)}/>}
 </Modal></div>;
}

function SharesInner({scope,user,orgs}){
 const [status,setStatus]=useState('all'),[orgId,setOrgId]=useState(''),[page,setPage]=useState(1),[selectedId,setSelectedId]=useState(null),[notice,setNotice]=useState('');
 const resource=useResource(publicShareListPath(scope,{status,orgId,page}));
 const rows=arr(resource.data?.data).map(r=>normalizePublicShare(user,scope,r)).filter(Boolean);
 const total=count(resource.data?.total),size=count(resource.data?.page_size)||20,pages=Math.max(1,Math.ceil((total||0)/size));
 const pending=rows.filter(r=>r.status==='pending').length,approved=rows.filter(r=>r.status==='approved').length;
 const fmtTotal=total===null?'—':fmtNum(total);
 const change=(set,value)=>{set(value);setPage(1);setNotice('');};
 return <div data-testid={scope+'-public-shares'}>
  <PageHeader title={scope==='org'?'公开分享审核':'公开分享监督与撤销'} icon={Share2}
   sub={scope==='org'?'仅审核本机构提交的匿名拟公开内容及固定作品版本。机构审核通过后仍须作者明确签发限时链接。':'监督机构分享审核记录，必要时撤销公开链接；平台不会替机构批准或驳回申请。'} actions={<Button variant="outline" icon={RefreshCw} disabled={resource.loading} onClick={()=>{setNotice('');resource.reload();}}>刷新</Button>}/>
  {notice?<Notice>{notice}</Notice>:null}
  <div className="grid g3 mb16"><StatCard label="当前查询申请数" value={fmtTotal} icon={Share2} tone="purple" hint="服务端实际总数"/><StatCard label="待审核（本页）" value={resource.loading||resource.error?'—':fmtNum(pending)} icon={Clock} tone="amber" hint="需人工核实名单及公开内容"/><StatCard label="已批准（本页）" value={resource.loading||resource.error?'—':fmtNum(approved)} icon={ShieldCheck} tone="green" hint="批准不等于已签发公开链接"/></div>
  <div className="card pad-0" data-testid="public-share-list">
   <div className="row wrap" style={{padding:'14px 16px',gap:10}}>
    <Select aria-label="分享审批状态" value={status} onChange={e=>change(setStatus,e.target.value)} options={[{value:'all',label:'全部审批状态'},...Object.entries(SHARE_STATUS_LABEL).map(([value,label])=>({value,label}))]} style={{width:'auto',minWidth:145}}/>
    {scope==='admin'?<Select aria-label="分享所属机构" value={orgId} onChange={e=>change(setOrgId,e.target.value)} placeholder="全部机构" options={orgs.map(o=>({value:String(o.id),label:o.name||'机构 #'+o.id}))} style={{width:'auto',minWidth:150}}/>:null}
    <span className="small muted" style={{marginLeft:'auto'}}>本页 {rows.length} 条 · 共 {fmtTotal} 条记录</span>
   </div>
   <div style={{padding:'0 12px 14px'}}>{resource.loading||resource.error||!rows.length?<State resource={resource} emptyText="暂无匹配公开分享申请"/>:<DataTable rows={rows} columns={[
    {key:'title',title:'拟公开标题',render:r=><div data-testid={'public-share-'+r.id}><b style={{overflowWrap:'anywhere'}}>{r.title}</b><div className="small muted">申请 #{r.id} · {roleLabel[r.ownerRole]||'机构用户'}</div></div>},
    {key:'org',title:'机构',render:r=><span>{scope==='org'?'本机构':orgs.find(o=>Number(o.id)===r.orgId)?.name||'机构 #'+r.orgId}</span>},
    {key:'version',title:'固定作品版本',render:r=><div><b>版本 {r.revisionNumber}</b><div className="small mono muted">作品 #{r.workId} · 版本 #{r.revisionId}</div></div>},
    {key:'status',title:'审批 / 链接状态',render:r=><Badges row={r}/>},
    {key:'requested',title:'申请时间',render:r=><span className="small muted">{fmtTime(r.requestedAt)}</span>},
    {key:'expire',title:'链接到期',render:r=><span className="small muted">{r.expiresAt?fmtTime(r.expiresAt):'尚未签发'}</span>},
    {key:'ops',title:'操作',render:r=><Button size="sm" variant={r.canReview?'primary':'outline'} icon={Eye} aria-label={(r.canReview?'审核分享 ':'查看分享 ')+r.title} onClick={()=>{setNotice('');setSelectedId(r.id);}}>{r.canReview?'审核分享':'查看分享'}</Button>},
   ]}/>}
   {pages>1?<div className="row between" style={{marginTop:12}}><Button size="sm" variant="outline" disabled={resource.loading||page<=1} onClick={()=>setPage(p=>p-1)}>上一页</Button><span className="small muted">第 {page} / {pages} 页</span><Button size="sm" variant="outline" disabled={resource.loading||page>=pages} onClick={()=>setPage(p=>p+1)}>下一页</Button></div>:null}</div>
  </div>
  {selectedId?<ReviewDialog key={selectedId} scope={scope} user={user} shareId={selectedId} onClose={()=>setSelectedId(null)} onChanged={resource.reload} onSaved={message=>{setSelectedId(null);setNotice(message);resource.reload();}}/>:null}
 </div>;
}
export default function PublicShareReview({scope,user,orgs=[]}){
 if(!publicShareAccess(user,scope))return <EmptyState icon={ShieldCheck} title="当前账号没有公开分享审核权限" desc="请使用具备对应审核或监督权限的管理员账号。"/>;
 return <SharesInner key={publicShareSessionKey(user,scope)} scope={scope} user={user} orgs={arr(orgs)}/>;
}
export function OrgPublicShares(){const {user}=useAuth();return <PublicShareReview scope="org" user={user}/>;}
export function AdminPublicShares(){const {user}=useAuth(),{orgs}=useOrgs();return <PublicShareReview scope="admin" user={user} orgs={orgs}/>;}
