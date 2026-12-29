import React,{useEffect,useState} from 'react';
import {ClipboardCheck,RefreshCw,AlertTriangle,ChevronLeft,ChevronRight} from 'lucide-react';
import {api,useAuth,toQuery,fmtTime,fmtNum} from '../api.js';
import {can} from '../permissions.js';
import {PageHeader,DataTable,Button,EmptyState,StatusBadge,Select} from '../components.jsx';
const STATUS={draft:'草稿',published:'已下发',closed:'已关闭'};
const PAGE=30;
const count=(r,key)=>fmtNum(r?.counts?.[key]??0);
const metadata=r=>({id:r.id,class_name:r.class_name,title:r.title,lesson_title:r.lesson_title,status:r.status,due_at:r.due_at,counts:{...Object.fromEntries(['assigned','pending','submitted','returned','reviewed'].map(k=>[k,Number(r.counts?.[k])||0]))}});
export default function OrgAssignmentOverview(){
 const {user}=useAuth();const allowed=user?.role==='org_admin'&&can(user,'assignment.read');
 const [classes,setClasses]=useState([]),[classId,setClassId]=useState('all'),[status,setStatus]=useState('all'),[page,setPage]=useState(1),[revision,setRevision]=useState(0);
 const [result,setResult]=useState({key:null,data:[],total:0,loading:true,error:null});
 const key=[user?.id,user?.org_id,classId,status,page,revision].join(':');
 useEffect(()=>{let live=true;const controller=new AbortController();setClasses([]);if(!allowed||!can(user,'class.read'))return()=>controller.abort();api('/org/classes?status=all',{signal:controller.signal}).then(r=>{if(live)setClasses((r?.data||[]).map(c=>({id:c.id,name:c.name})));}).catch(()=>{});return()=>{live=false;controller.abort();};},[allowed,user?.id,user?.org_id,can(user,'class.read')]);
 useEffect(()=>{if(!allowed)return undefined;let live=true;const controller=new AbortController();setResult({key,data:[],total:0,loading:true,error:null});api('/org/assignments'+toQuery({class_id:classId,status,page,page_size:PAGE}),{signal:controller.signal}).then(r=>{if(live)setResult({key,data:Array.isArray(r.data)?r.data.map(metadata):[],total:Number(r.total)||0,loading:false,error:null});}).catch(error=>{if(live)setResult({key,data:[],total:0,loading:false,error});});return()=>{live=false;controller.abort();};},[allowed,key]);
 if(!allowed)return <EmptyState icon={AlertTriangle} title="无权访问作业监督" desc="此页面仅向当前机构管理员开放。"/>;
 const r=result.key===key?result:{data:[],total:0,loading:true,error:null},pages=Math.max(1,Math.ceil(r.total/PAGE));
 const columns=[{key:'title',title:'作业名称',render:x=><div><b>{x.title}</b><div className="small muted">{x.lesson_title||'未指定课时'}</div></div>},{key:'class_name',title:'班级'},{key:'status',title:'状态',render:x=><StatusBadge status={x.status} label={STATUS[x.status]||x.status}/>},{key:'due_at',title:'截止时间',render:x=>x.due_at?fmtTime(x.due_at):'不限'},...Object.entries({assigned:'已派发',pending:'待交',submitted:'已交待评',returned:'退回待重交',reviewed:'已点评'}).map(([k,title])=>({key:k,title,align:'right',render:x=>count(x,k)}))];
 return <section className="page" data-testid="org-assignment-overview">
   <PageHeader title="作业监督" sub="查看本机构各班作业任务和下发、提交、点评的汇总进度。" icon={ClipboardCheck} actions={<Button variant="outline" icon={RefreshCw} onClick={()=>setRevision(n=>n+1)}>刷新</Button>}/>
   <div className="notice info mb16">机构管理员仅可查看汇总数据，不查看学生作品文件、任务内容和私人点评，也不能代替教师下发或修改作业。</div>
   <div className="card pad-0"><div className="row wrap" style={{padding:16,gap:12}}>
     <Select value={classId} onChange={e=>{setClassId(e.target.value);setPage(1);}} aria-label="作业班级" options={[{value:'all',label:'全部班级'},...classes.map(c=>({value:String(c.id),label:c.name}))]}/>
     <Select value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}} aria-label="作业状态" options={[{value:'all',label:'全部状态'},...Object.entries(STATUS).map(([value,label])=>({value,label}))]}/>
   </div>{r.error?<EmptyState icon={AlertTriangle} title="作业列表加载失败" desc={r.error.message} action={<Button onClick={()=>setRevision(n=>n+1)}>重试</Button>}/>:<DataTable columns={columns} rows={r.data} loading={r.loading} emptyText="当前暂无符合条件的作业" emptyDesc="教师发布任务后，统计数据会按实际记录展示。"/>}
   {!r.loading&&!r.error&&<div className="row between wrap" style={{padding:16}}><span className="small muted">共 {fmtNum(r.total)} 项任务 · {page}/{pages} 页</span><div className="row"><Button variant="outline" icon={ChevronLeft} disabled={page<=1} onClick={()=>setPage(p=>p-1)}>上一页</Button><Button variant="outline" icon={ChevronRight} disabled={page>=pages} onClick={()=>setPage(p=>p+1)}>下一页</Button></div></div>}</div>
 </section>;
}
