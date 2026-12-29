import React,{useEffect,useRef,useState} from 'react';
import {Wrench,BookOpen,Clock,FileText,ShieldCheck,Lock,Plug,RefreshCw,AlertTriangle,Info,CheckCircle2,Settings2,Eye} from 'lucide-react';
import {api,fmtTime,fmtNum} from '../api.js';
import {PageHeader,StatCard,Badge,Button,Modal,Loading,EmptyState,DataTable,Tabs} from '../components.jsx';
import {FIXED_TEACHING_FEATURES,teachingFeatureAccess,teachingFeatureSessionKey,normalizeTeachingFeature,normalizeLegacyConnector,buildPlatformFeatureUpdate,buildOrgFeatureUpdate,featureStatus,teachingFeaturesPath,teachingFeaturePath,historyPath,teachingFeatureError} from './teaching-features.js';
const list=value=>Array.isArray(value)?value:[];
const count=value=>Number.isSafeInteger(Number(value))&&value!==null&&value!==''&&value!==undefined&&Number(value)>=0?Number(value):null;
const ICONS={course_lesson_outline:BookOpen,classroom_timer:Clock,storyboard_plan:FileText,debug_reflection:Wrench,lesson_reflection:BookOpen};
function Notice({children,error=false}){return <div className={'notice '+(error?'warn':'info')} style={{margin:'8px 0',alignItems:'flex-start'}} role={error?'alert':'status'}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function useResource(path){
 const [tick,setTick]=useState(0),[state,setState]=useState({key:null,data:null,error:null,loading:false});
 const key=path?path+'|'+tick:null;
 useEffect(()=>{
  if(!path)return undefined;
  let current=true;const controller=new AbortController();
  setState({key,data:null,error:null,loading:true});
  api(path,{signal:controller.signal}).then(data=>{if(current)setState({key,data,error:null,loading:false});}).catch(error=>{if(current)setState({key,data:null,error,loading:false});});
  return()=>{current=false;controller.abort();};
 },[path,key]);
 const resource=!path?{data:null,error:null,loading:false}:state.key===key?state:{data:null,error:null,loading:true};
 return {...resource,reload:()=>setTick(t=>t+1)};
}
function Check({label,checked,disabled,onChange,hint}){
 return <div className="field"><label className="row" style={{gap:8,alignItems:'flex-start'}}><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>{hint?<span className="hint">{hint}</span>:null}</div>;
}
function FeatureCard({feature,scope,disabled,onConfigure,onTemplate}){
 const status=featureStatus(feature,scope),Icon=ICONS[feature.key]||Wrench,prefix=feature.type==='skill'?'文本 Skill':'内置教学工具';
 const label=scope==='admin'?(feature.enabled?'停用':'开放'):'配置';
 return <article className="card" data-testid={'teaching-feature-'+feature.key} style={{padding:16,display:'flex',flexDirection:'column',gap:9,minWidth:0,border:'1px solid #e2e9f6'}}>
  <div className="row between wrap" style={{gap:8,alignItems:'flex-start'}}>
   <div className="row" style={{gap:10,minWidth:0}}><div style={{width:40,height:40,display:'grid',placeItems:'center',borderRadius:12,flexShrink:0,background:'#edf3ff',color:'#5274d9'}}><Icon size={20}/></div>
    <div style={{minWidth:0}}><b style={{fontSize:15,overflowWrap:'anywhere'}}>{feature.name}</b><div className="small muted" style={{marginTop:3}}>{prefix} · 固定标识 <span className="mono">{feature.key}</span></div></div>
   </div>
   <Badge tone={status.tone} dot>{status.label}</Badge>
  </div>
  <p className="small" style={{lineHeight:1.75,margin:'3px 0',overflowWrap:'anywhere'}}>{feature.description||'服务端固定教学功能。'}</p>
  {scope==='org'?<div className="row wrap" style={{gap:6}}>
   <Badge tone={feature.platformEnabled?'blue':'gray'}>{feature.platformEnabled?'平台允许':'平台禁止'}</Badge>
   <Badge tone={feature.effectiveStudentEnabled?'green':'gray'}>{feature.effectiveStudentEnabled?'学生可使用':'学生不可使用'}</Badge>
   {!feature.platformEnabled?<span className="small muted"><Lock size={12}/> 需平台先开放</span>:null}
  </div>:<div className="small muted">{feature.enabled?'机构管理员可以选择是否启用及是否允许学生使用；当前未自动授权任何机构。':'未向机构开放，平台关闭时全部机构授权失效且撤回。'}</div>}
  {feature.type==='skill'?<div className="small muted">固定纯文本指导模板 · 不执行代码、脚本、命令或第三方连接器。</div>:<div className="small muted">固定内置只读教学功能，不接受外部服务地址或启动命令。</div>}
  <div className="row between wrap" style={{gap:8,marginTop:'auto'}}>
   <span className="small muted">{feature.updatedAt?'最近更新 '+fmtTime(feature.updatedAt):'暂无修改记录'}</span>
   <div className="row wrap" style={{gap:6}}>
    {feature.type==='skill'?<Button size="sm" variant="outline" icon={Eye} disabled={disabled} aria-label={'查看技能模板 '+feature.name} onClick={()=>onTemplate(feature)}>查看技能模板</Button>:null}
    <Button size="sm" variant={scope==='admin'&&feature.enabled?'outline':'primary'} icon={Settings2}
      aria-label={label+' '+feature.name} disabled={disabled||scope==='org'&&!feature.platformEnabled}
      title={scope==='org'&&!feature.platformEnabled?'平台尚未开放此教学功能':undefined} onClick={()=>onConfigure(feature)}>{label}</Button>
   </div>
  </div>
 </article>;
}
function PlatformConfirm({feature,desired,busy,error,onClose,onConfirm}){
 return <div data-testid="teaching-platform-confirm"><Modal open title={(desired?'开放':'停用')+' · '+feature.name} width={530} onClose={onClose}
 footer={<><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button><Button variant={desired?'primary':'danger'} loading={busy} onClick={onConfirm}>{desired?'确认开放':'确认停用'}</Button></>}>
  {error?<Notice error>{error}</Notice>:null}
  <Notice error={!desired}>{desired?'开放后，机构管理员可以自主启用此项并明确决定学生使用权限。已撤销的机构授权不会自动恢复；不会自动运行任何工具或技能。':'停用后，平台将撤回该项已有的全部机构授权及学生权限，此项不再生效。以后重新开放时，各机构必须重新主动授权，不会自动恢复。'}</Notice>
 </Modal></div>;
}
function OrgSettings({feature,busy,error,onClose,onSave,user}){
 const [enabled,setEnabled]=useState(feature.platformEnabled&&feature.enabled),[studentEnabled,setStudentEnabled]=useState(feature.platformEnabled&&feature.enabled&&feature.studentEnabled),[confirmStudent,setConfirmStudent]=useState(false),[localError,setLocalError]=useState('');
 const save=()=>{
  setLocalError('');
  try{onSave(buildOrgFeatureUpdate(user,feature,{enabled,studentEnabled,confirmStudent}));}
  catch(e){setLocalError(e.message);}
 };
 return <div data-testid="teaching-org-settings"><Modal open title={'机构教学功能授权 · '+feature.name} width={540} onClose={onClose}
 footer={<><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button><Button loading={busy} onClick={save}>保存授权</Button></>}>
  {error?<Notice error>{error}</Notice>:null}{localError?<Notice error>{localError}</Notice>:null}
  <Notice>授权仅作用于当前机构。平台必须保持开放才生效；学生权限单独决定，不会因机构启用而自动开启。</Notice>
  <Check label="机构启用" checked={enabled} disabled={busy||!feature.platformEnabled} onChange={v=>{setEnabled(v);setLocalError('');if(!v){setStudentEnabled(false);setConfirmStudent(false);}}} hint="启用此固定教学功能供本机构具备使用权限的老师或管理员使用。"/>
  <Check label="学生可使用" checked={studentEnabled} disabled={busy||!feature.platformEnabled||!enabled} onChange={v=>{setStudentEnabled(v);setConfirmStudent(false);setLocalError('');}} hint="只有平台开放、机构启用且明确批准学生使用，学生才可使用；关闭机构授权同时撤回学生权限。"/>
  {studentEnabled&&!feature.effectiveStudentEnabled?<Check label="确认允许学生使用" checked={confirmStudent} disabled={busy} onChange={v=>{setConfirmStudent(v);setLocalError('');}} hint="我已核实该固定教学工具或文本技能适合本机构学生使用，并明确同意授权。无需执行任何外部服务。"/>:null}
 </Modal></div>;
}
function TemplateModal({feature,onClose}){
 return <div data-testid="teaching-skill-template"><Modal open title={'固定文本技能 · '+feature.name} width={620} onClose={onClose} footer={<Button variant="outline" onClick={onClose}>关闭</Button>}>
  <Notice>这是服务端预置的只读教学指导文本，不是可安装或可执行的外部 Skills；不会打开链接、运行代码、调用工具或自动发送给 AI。实际使用还取决于平台及机构授权。</Notice>
  {feature.template?<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',lineHeight:1.7,maxHeight:420,overflow:'auto',padding:13,border:'1px solid #e3eaf7',borderRadius:10,background:'#f8faff'}}>{feature.template}</pre>:<EmptyState icon={FileText} title="服务端未提供模板正文" desc="不会猜测或自动生成技能内容。"/>}
 </Modal></div>;
}
function LegacyHistory({user,resource,page,onPage}){
 const rows=list(resource.data?.data).map(r=>normalizeLegacyConnector(user,r)).filter(Boolean);
 const total=count(resource.data?.total),size=count(resource.data?.page_size)||50,pages=Math.max(1,Math.ceil((total||0)/size));
 return <section data-testid="legacy-connectors" style={{padding:'8px 14px 14px'}}>
  <Notice>此处只保留历史连接器登记。服务地址及启动命令由服务端脱敏，未接入、不会激活或执行；历史启用标记不代表实际已连接。不能添加、修改或删除任意 HTTP/STDIO MCP 连接器。</Notice>
  {resource.loading?<Loading text="正在读取历史连接登记…"/>:resource.error?<EmptyState icon={AlertTriangle} title="加载历史登记失败" desc={teachingFeatureError(resource.error)} action={<Button onClick={resource.reload}>重试</Button>}/>:<DataTable rows={rows} emptyText="暂无历史连接登记" columns={[
   {key:'name',title:'历史登记名称',render:r=><div><b>{r.name}</b><div className="small muted" style={{maxWidth:350,overflowWrap:'anywhere'}}>{r.description}</div></div>},
   {key:'transport',title:'历史方式',render:r=><Badge tone="gray">{r.transport||'未登记'}</Badge>},
   {key:'hint',title:'已脱敏的地址 / 命令记录',render:r=><code className="small mono" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{r.endpointHint}</code>},
   {key:'status',title:'当前状态',render:()=> <Badge tone="gray" dot>历史登记 · 未接入</Badge>},
   {key:'created',title:'登记时间',render:r=><span className="small muted">{fmtTime(r.createdAt)}</span>},
  ]}/>}
  {pages>1?<div className="row between" style={{marginTop:12}}><Button variant="outline" size="sm" disabled={resource.loading||page<=1} onClick={()=>onPage(page-1)}>上一页</Button><span className="small muted">第 {page} / {pages} 页 · 共 {fmtNum(total)} 条</span><Button variant="outline" size="sm" disabled={resource.loading||page>=pages} onClick={()=>onPage(page+1)}>下一页</Button></div>:null}
 </section>;
}

function FeaturesInner({user,scope}){
 const [tab,setTab]=useState('tool'),[historyPage,setHistoryPage]=useState(1),[dialog,setDialog]=useState(null),[notice,setNotice]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef(true),lock=useRef(false);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 const resource=useResource(teachingFeaturesPath(scope));
 const history=useResource(scope==='admin'&&tab==='legacy'?historyPath(historyPage):null);
 const entries=list(resource.data?.data).map(r=>normalizeTeachingFeature(user,scope,r)).filter(Boolean);
 const cards=[...new Map(entries.map(r=>[r.key,r])).values()];
 const tools=cards.filter(x=>x.type==='tool'),skills=cards.filter(x=>x.type==='skill'),visible=tab==='tool'?tools:skills;
 const effective=scope==='admin'?cards.filter(x=>x.enabled).length:cards.filter(x=>x.effectiveEnabled).length;
 const student=cards.filter(x=>x.effectiveStudentEnabled).length;
 const incomplete=!resource.loading&&!resource.error&&resource.data&&cards.length!==Object.keys(FIXED_TEACHING_FEATURES).length;
 const close=()=>{if(!lock.current){setDialog(null);setError('');}};
 const open=(type,feature)=>{setError('');setNotice(null);setDialog({type,feature});};
 async function mutate(feature,body){
  if(lock.current||!active.current)return;
  lock.current=true;setBusy(true);setError('');setNotice(null);
  try{
   const result=await api(teachingFeaturePath(scope,feature.key),{method:'PUT',body});
   if(!active.current)return;
   const actual=normalizeTeachingFeature(user,scope,result?.data);
   if(!actual||actual.key!==feature.key||actual.enabled!==body.enabled||scope==='org'&&actual.studentEnabled!==body.student_enabled){
    setDialog(null);setNotice({error:true,text:'未能确认服务器保存结果，正在重新读取实际授权状态。'});resource.reload();return;
   }
   setDialog(null);
   setNotice({text:scope==='admin'?(actual.enabled?'平台已开放此项，等待机构主动授权。':'平台已停用此项，机构授权已撤回。'):'机构授权已保存；实际状态以服务器重新读取的授权为准。'});
   resource.reload();
  }catch(e){
   if(!active.current)return;
   if(e?.status===409||e?.status===403||e?.status===404||e?.status===401||e?.status===0||e?.status>=500){
    setDialog(null);setNotice({error:true,text:teachingFeatureError(e)});resource.reload();
   }else setError(teachingFeatureError(e));
  }finally{lock.current=false;if(active.current)setBusy(false);}
 }
 const platformConfirm=()=>{
  if(dialog?.type!=='platform')return;
  const feature=dialog.feature;
  try{void mutate(feature,buildPlatformFeatureUpdate(user,feature,!feature.enabled));}catch(e){setError(e.message);}
 };
 const refresh=()=>{if(lock.current)return;setNotice(null);setError('');resource.reload();if(tab==='legacy')history.reload();};
 return <div data-testid={scope+'-teaching-features'}>
  <PageHeader title={scope==='admin'?'官方市场 · 教学工具与 Skills':'机构教学工具与 Skills'} icon={Wrench}
    sub={scope==='admin'?'管理平台固定内置教学功能与安全文本 Skills。开放后仍由各机构主动授权，不接入任意外部连接。':'仅管理本机构授权。平台先开放，机构再启用；学生使用必须单独明确确认。'} actions={<Button variant="outline" icon={RefreshCw} disabled={busy||resource.loading||history.loading} onClick={refresh}>刷新</Button>}/>
  {notice?<Notice error={notice.error}>{notice.text}</Notice>:null}
  <div className="grid g3 mb16">
   <StatCard label="固定内置教学工具" value={resource.loading||resource.error?'—':fmtNum(tools.length)} icon={Wrench} tone="purple" hint="服务端登记的可管理固定项"/>
   <StatCard label="固定文本 Skills" value={resource.loading||resource.error?'—':fmtNum(skills.length)} icon={FileText} tone="blue" hint="只读教学指导模板，不执行"/>
   <StatCard label={scope==='admin'?'平台已开放':'本机构实际生效'} value={resource.loading||resource.error?'—':fmtNum(effective)} icon={CheckCircle2} tone="green" hint={scope==='admin'?'机构仍需主动授权':'学生可使用 '+student+' 项'}/>
  </div>
  <div className="card pad-0">
   <div style={{padding:'8px 14px 0'}}><Tabs value={tab} onChange={value=>{if(!lock.current)setTab(value);}} tabs={[{key:'tool',label:'内置教学工具',icon:Wrench},{key:'skill',label:'文本 Skills',icon:FileText},...(scope==='admin'?[{key:'legacy',label:'历史连接登记',icon:Plug}]:[])]}/></div>
   {tab==='legacy'&&scope==='admin'?<LegacyHistory user={user} resource={history} page={historyPage} onPage={setHistoryPage}/>:<div style={{padding:'8px 14px 14px'}}>
    <Notice>{scope==='admin'?'平台停用会撤回全部机构授权，后续重新开放不自动恢复机构或学生使用。':'平台关闭的项目不生效；机构必须在平台允许范围内开启。关闭本机构项目同时撤回学生授权。'}</Notice>
    {incomplete?<Notice error>固定功能目录不完整或包含未知条目，未显示未确认的配置；请刷新核实服务端。</Notice>:null}
    {resource.loading?<Loading text="正在读取真实授权状态…"/>:resource.error?<EmptyState icon={AlertTriangle} title="加载教学功能失败" desc={teachingFeatureError(resource.error)} action={<Button onClick={resource.reload}>重试</Button>}/>:visible.length?<div className="grid g2" style={{gap:13}}>{visible.map(feature=><FeatureCard key={feature.key} feature={feature} scope={scope} disabled={busy} onConfigure={f=>open(scope==='admin'?'platform':'org',f)} onTemplate={f=>open('template',f)}/>)}</div>:<EmptyState icon={ShieldCheck} title="暂无可确认的固定教学功能" desc="请刷新服务端配置；不会创建、接入或执行外部工具。"/>}
   </div>}
  </div>
  {dialog?.type==='platform'?<PlatformConfirm key={'platform:'+dialog.feature.key+':'+dialog.feature.revision} feature={dialog.feature} desired={!dialog.feature.enabled} busy={busy} error={error} onClose={close} onConfirm={platformConfirm}/>:null}
  {dialog?.type==='org'?<OrgSettings key={'org:'+dialog.feature.key+':'+dialog.feature.revision} user={user} feature={dialog.feature} busy={busy} error={error} onClose={close} onSave={body=>void mutate(dialog.feature,body)}/>:null}
  {dialog?.type==='template'?<TemplateModal key={'template:'+dialog.feature.key} feature={dialog.feature} onClose={close}/>:null}
 </div>;
}
export default function TeachingFeaturesManager({scope,user}){
 if(!teachingFeatureAccess(user,scope))return <EmptyState icon={ShieldCheck} title="当前账号没有教学工具管理权限" desc="请使用有权限的机构或平台管理员账号。"/>;
 return <FeaturesInner key={teachingFeatureSessionKey(user,scope)} scope={scope} user={user}/>;
}
