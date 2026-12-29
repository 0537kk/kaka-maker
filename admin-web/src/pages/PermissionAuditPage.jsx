import React,{useEffect,useMemo,useState} from 'react';
import { ShieldCheck,RefreshCw,AlertTriangle,ChevronLeft,ChevronRight,Eye } from 'lucide-react';
import { api,toQuery,fmtTime,fmtNum,ROLE_LABEL,parseJsonField } from '../api.js';
import { PageHeader,DataTable,Button,Input,Select,Badge,EmptyState,Modal } from '../components.jsx';

const ACTIONS={
 'account.create':'创建账号','account.update':'更新账号','account.delete':'删除账号','account.restore':'恢复账号','account.activate':'开通账号',
 'org.create':'创建机构','org.update':'更新机构','org.close':'关闭机构',
 'auth.logout':'注销会话','auth.password.change':'修改密码','auth.password.reset':'重置密码','auth.phone.bind':'绑定手机号','auth.handoff.redeem':'兑换课堂交接',
 'class.create':'创建班级','class.update':'更新班级','class.delete':'删除班级','class.archive':'归档班级','class.restore':'恢复班级','meeting.handoff':'课堂交接',
 'work.publish':'发布作品','work.unpublish':'撤回作品','work.takedown':'下架作品','work.restore':'恢复作品',
 'course.submit_plaza':'提交课程广场审核','course.review_plaza':'课程广场审核','hackathon.review':'黑客松审核',
 'ai.provider.update':'更新模型供应商','ai.model.create':'创建模型','ai.model.update':'更新模型','ai.model.delete':'删除模型',
 'platform.settings.update':'更新平台设置',
};
const OBJECTS={user:'账号',org:'机构',class:'班级',meeting:'课堂',course:'课程',work:'作品',submission:'提交记录',model:'模型',provider:'供应商',settings:'平台设置'};
const PAGE_SIZE=30;
const initFilters={action:'',user_id:'',org_id:'',result:''};
function rowTarget(item){return [OBJECTS[item.target_type]||item.target_type,item.target_id==null?null:'#'+item.target_id].filter(Boolean).join(' ' )||'—';}

export default function PermissionAuditPage({scope}) {
 const platform=scope==='admin';
 const [draft,setDraft]=useState(initFilters), [filters,setFilters]=useState(initFilters),[page,setPage]=useState(1),[revision,setRevision]=useState(0);
 const [data,setData]=useState({data:[],total:0}),[loading,setLoading]=useState(true),[error,setError]=useState(null),[detail,setDetail]=useState(null);
 const query=useMemo(()=>toQuery({page,page_size:PAGE_SIZE,action:filters.action.trim(),user_id:filters.user_id,...(platform?{org_id:filters.org_id,result:filters.result}:{})}),[platform,filters,page]);
 useEffect(()=>{
   const ctrl=new AbortController();setLoading(true);setError(null);setData({data:[],total:0});setDetail(null);
   api(`/${scope}/permission-audit-logs${query}`,{signal:ctrl.signal}).then(res=>{
     if(!ctrl.signal.aborted) setData({data:Array.isArray(res?.data)?res.data:[],total:Number(res?.total)||0});
   }).catch(e=>{if(!ctrl.signal.aborted)setError(e);}).finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});
   return ()=>ctrl.abort();
 },[scope,query,revision]);
 const pages=Math.max(1,Math.ceil(data.total/PAGE_SIZE));
 const input=(k,val)=>setDraft(d=>({...d,[k]:val}));
 const submit=(e)=>{e.preventDefault();setPage(1);setFilters({...draft});setRevision(n=>n+1);};
 const reset=()=>{setDraft(initFilters);setFilters(initFilters);setPage(1);setRevision(n=>n+1);};
 const columns=[
   {key:'created_at',title:'时间',width:160,render:r=>fmtTime(r.created_at)},
   {key:'user_id',title:'操作人',render:r=><div><b>{r.user_id==null?'系统':`账号 #${r.user_id}`}</b><div className="small muted">{ROLE_LABEL[r.actor_role]||r.actor_role||'—'}</div></div>},
   ...(platform?[{key:'org_id',title:'机构',render:r=>r.org_id==null?'平台':`#${r.org_id}`}]:[]),
   {key:'action',title:'操作',render:r=><div><b>{ACTIONS[r.action]||r.action||'—'}</b><div className="small muted mono">{r.action}</div></div>},
   {key:'target',title:'对象',render:rowTarget},
   {key:'result',title:'结果',render:r=><Badge tone={r.result==='success'?'green':r.result==='failed'||r.result==='denied'?'red':'gray'} dot>{r.result==='success'?'成功':r.result==='failed'?'失败':r.result==='denied'?'拒绝':r.result||'—'}</Badge>},
   {key:'detail',title:'详情',render:r=><Button variant="outline" size="sm" icon={Eye} onClick={()=>setDetail(r)}>查看</Button>},
 ];
 return <section data-testid="permission-audit-page">
  <PageHeader title="权限审计日志" icon={ShieldCheck} sub={platform?'查看平台及各机构的权限变更、账号操作、审核与配置审计记录。':'仅查看当前机构的权限变更、账号、教学及审核操作记录。'} actions={<Button variant="outline" icon={RefreshCw} onClick={()=>setRevision(n=>n+1)} aria-label="刷新审计日志">刷新</Button>} />
  <div className="notice info mb16"><ShieldCheck size={15}/><span>审计记录由服务器生成，只读且不能在此修改或删除。不显示口令、令牌或供应商密钥。</span></div>
  <div className="card pad-0">
   <form className="row wrap" style={{padding:'14px 16px',gap:10}} onSubmit={submit}>
    <Input aria-label="操作类型" list="audit-action-types" value={draft.action} onChange={e=>input('action',e.target.value)} placeholder="操作代码，如 account.update" style={{width:240}}/>
    <datalist id="audit-action-types">{Object.entries(ACTIONS).map(([value,label])=><option key={value} value={value}>{label}</option>)}</datalist>
    <Input aria-label="操作人 ID" value={draft.user_id} onChange={e=>input('user_id',e.target.value)} type="number" min="1" step="1" placeholder="操作人 ID" style={{width:140}}/>
    {platform?<><Input aria-label="机构 ID" value={draft.org_id} onChange={e=>input('org_id',e.target.value)} type="number" min="1" step="1" placeholder="机构 ID" style={{width:130}}/><Select aria-label="操作结果" placeholder="全部结果" value={draft.result} onChange={e=>input('result',e.target.value)} options={[['success','成功'],['failed','失败'],['denied','拒绝']]} style={{width:110}}/></>:null}
    <Button type="submit" loading={loading}>查询</Button><Button type="button" variant="outline" onClick={reset}>重置</Button>
   </form>
   {error?<EmptyState icon={AlertTriangle} title={error.status===403?'无权查看权限审计日志':'审计日志加载失败'} desc={error.message} action={<Button onClick={()=>setRevision(n=>n+1)}>重试</Button>}/>:<DataTable rows={data.data} columns={columns} loading={loading} emptyText="暂无审计记录" emptyDesc="有符合筛选条件的服务器操作后，会展示在这里。"/>}
   {!loading&&!error?<div className="row between wrap" style={{padding:'14px 16px'}}><span className="small muted">共 {fmtNum(data.total)} 条 · 第 {page} / {pages} 页</span><div className="row"><Button variant="outline" size="sm" icon={ChevronLeft} disabled={page<=1} onClick={()=>setPage(p=>p-1)}>上一页</Button><Button variant="outline" size="sm" icon={ChevronRight} disabled={page>=pages} onClick={()=>setPage(p=>p+1)}>下一页</Button></div></div>:null}
  </div>
  <Modal open={!!detail} title="审计记录详情" onClose={()=>setDetail(null)} width={540} footer={<Button variant="outline" onClick={()=>setDetail(null)}>关闭</Button>}>
    {detail?<div className="stack"><p><b>{ACTIONS[detail.action]||detail.action}</b> · {fmtTime(detail.created_at)}</p><p className="small muted">{rowTarget(detail)} · 记录 #{detail.id}</p><pre className="small mono" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'45vh',overflow:'auto',background:'#f3f5fa',padding:14,borderRadius:10}}>{JSON.stringify(parseJsonField(detail.detail_json,{}),null,2)}</pre></div>:null}
  </Modal>
 </section>;
}
