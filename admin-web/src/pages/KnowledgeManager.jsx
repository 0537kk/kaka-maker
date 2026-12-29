import React,{useEffect,useRef,useState} from 'react';
import KnowledgeFileImport from './KnowledgeFileImport.jsx';
import KnowledgeEmbeddingPanel from './KnowledgeEmbeddingPanel.jsx';
import {Library,Building2,Globe2,FileText,FolderOpen,Plus,Pencil,Trash2,Eye,Save,RefreshCw,Search,AlertTriangle,ShieldCheck,Lock,Info} from 'lucide-react';
import {api,fmtTime,fmtNum} from '../api.js';
import {PageHeader,StatCard,Badge,Button,Modal,Field,Input,Textarea,Select,Loading,EmptyState,DataTable} from '../components.jsx';
import {knowledgeAccess,knowledgeSessionKey,normalizeLibrary,normalizeDocument,initialLibraryForm,buildLibraryPayload,buildDocumentPayload,buildPreviewPayload,normalizePreview,libraryListPath,librariesPath,libraryPath,documentsPath,documentPath,documentsListPath,searchPath,knowledgeError,LIBRARY_LABEL} from './knowledge-manager.js';

const arr=value=>Array.isArray(value)?value:[];
const number=value=>Number.isSafeInteger(Number(value))&&value!==null&&value!==undefined&&value!==''&&Number(value)>=0?Number(value):null;
const fmtCount=value=>value==null?'—':fmtNum(value);
function Notice({error=false,children}){return <div className={'notice '+(error?'warn':'info')} style={{margin:'8px 0',alignItems:'flex-start'}} role={error?'alert':'status'}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Check({label,value,disabled,onChange,hint}){
 return <div className="field"><label className="row" style={{gap:8,alignItems:'flex-start'}}><input type="checkbox" aria-label={label} checked={!!value} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>{hint?<span className="hint">{hint}</span>:null}</div>;
}
function State({resource,empty=false,emptyText='暂无记录',emptyDesc=''}){
 if(resource.loading)return <Loading text="正在加载…"/>;
 if(resource.error)return <EmptyState icon={AlertTriangle} title="加载失败" desc={knowledgeError(resource.error)} action={<Button onClick={resource.reload}>重试</Button>}/>;
 if(empty)return <EmptyState icon={Library} title={emptyText} desc={emptyDesc}/>;
 return null;
}
function useResource(path){
 const [tick,setTick]=useState(0),[state,setState]=useState({key:null,data:null,loading:false,error:null});
 const key=path?path+'|'+tick:null;
 useEffect(()=>{
   if(!path)return undefined;
   let current=true;const controller=new AbortController();
   setState({key,data:null,loading:true,error:null});
   api(path,{signal:controller.signal}).then(data=>{if(current)setState({key,data,loading:false,error:null});}).catch(error=>{if(current)setState({key,data:null,loading:false,error});});
   return()=>{current=false;controller.abort();};
 },[path,key]);
 const value=!path?{data:null,loading:false,error:null}:state.key===key?state:{data:null,loading:true,error:null};
 return {...value,reload:()=>setTick(x=>x+1)};
}
function useOperation(){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),active=useRef(true),lock=useRef(false);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 async function run(fn,onSuccess){
  if(!active.current||lock.current)return false;
  lock.current=true;setBusy(true);setError('');
  try{const result=await fn();if(!active.current)return false;onSuccess?.(result);return true;}
  catch(e){if(active.current)setError(knowledgeError(e));return false;}
  finally{lock.current=false;if(active.current)setBusy(false);}
 }
 return {busy,error,setError,run,locked:()=>lock.current};
}
function ScopeBadge({library,orgs,scope,user}){
 const label=library.orgId===null?'平台公共':scope==='org'?'本机构':orgs.find(o=>Number(o.id)===library.orgId)?.name||('机构 #'+library.orgId);
 return <Badge tone={library.orgId===null?'purple':'blue'}>{library.orgId===null?<Globe2 size={11}/>:<Building2 size={11}/>} {label}</Badge>;
}
function VisibilityBadges({library}){
 return <div className="row wrap" style={{gap:5}}><Badge tone={library.status==='published'?'green':library.status==='archived'?'red':'gray'} dot>{LIBRARY_LABEL[library.status]}</Badge><Badge tone={library.agentEnabled&&library.status==='published'?'blue':'gray'}>{library.agentEnabled&&library.status==='published'?'AI 检索已开放':'AI 检索关闭'}</Badge><Badge tone={library.studentVisible?'green':'gray'}>{library.studentVisible?'学生可见':'学生不可见'}</Badge></div>;
}
function PageNav({resource,page,onPage,disabled=false}){
 const total=number(resource.data?.total),size=number(resource.data?.page_size)||50,pages=Math.max(1,Math.ceil((total||0)/size));
 return pages>1?<div className="row between" style={{marginTop:10,padding:'5px 2px'}}><Button size="sm" variant="outline" disabled={disabled||resource.loading||page<=1} onClick={()=>onPage(page-1)}>上一页</Button><span className="small muted">第 {page} / {pages} 页 · 共 {fmtNum(total)} 条</span><Button size="sm" variant="outline" disabled={disabled||resource.loading||page>=pages} onClick={()=>onPage(page+1)}>下一页</Button></div>:null;
}

function LibraryEditor({scope,user,library,orgs,onClose,onSaved}){
 const [form,setForm]=useState(()=>initialLibraryForm(library,scope)),op=useOperation();
 const edit=Boolean(library);
 const close=()=>{if(!op.locked())onClose();};
 const save=()=>{
  let body;
  try{body=buildLibraryPayload({user,scope,library,form,orgs});}catch(e){op.setError(e.message);return;}
  void op.run(()=>api(edit?libraryPath(scope,library.id):librariesPath(scope),{method:edit?'PUT':'POST',body}),response=>{
    const saved=normalizeLibrary(user,scope,response?.data);
    if(!saved||edit&&saved.id!==library.id)throw new Error('未能确认保存结果，请刷新知识库。');
    onSaved(edit?'知识库已保存。':'知识库已创建。');
  });
 };
 const currentOwner=library?.orgId!==null&&library?.orgId!==undefined?{value:String(library.orgId),label:'机构 #'+library.orgId}:null;
 const choices=[{value:'',label:'平台公共（全平台）'},...orgs.map(o=>({value:String(o.id),label:o.name||'机构 #'+o.id}))];
 if(currentOwner&&!choices.some(o=>o.value===currentOwner.value))choices.push(currentOwner);
 return <div data-testid="knowledge-library-editor"><Modal open title={edit?'编辑知识库':'新建知识库'} onClose={close} width={620} footer={<><Button variant="outline" disabled={op.busy} onClick={close}>取消</Button><Button icon={Save} loading={op.busy} onClick={save}>{edit?'保存修改':'创建知识库'}</Button></>}>
  <div className="stack" style={{gap:12}}>
   {op.error?<Notice error>{op.error}</Notice>:null}
   <Notice>发布、允许 AI 检索与学生可见分别控制。历史知识库不会因已发布而自动进入 AI 或学生知识库；新建默认为草稿。</Notice>
   <Field label="知识库名称" required><Input aria-label="知识库名称" value={form.name} maxLength={120} disabled={op.busy} onChange={e=>setForm(f=>({...f,name:e.target.value,confirmSafe:false}))}/></Field>
   <div className="form-grid">
    {scope==='admin'?<Field label="知识库归属" hint={edit?'创建时确定归属；本次仅修改知识库内容和开放状态。':'平台公共库发布后可供机构读取开放的内容；机构库仅对应机构可用。'}><Select aria-label="知识库归属" value={form.orgId} disabled={op.busy||edit} options={choices} onChange={e=>setForm(f=>({...f,orgId:e.target.value,confirmSafe:false}))}/></Field>:<Field label="知识库归属"><Input aria-label="知识库归属" disabled value={user.org_name||user.org?.name||'本机构'}/></Field>}
    <Field label="发布状态"><Select aria-label="发布状态" value={form.status} disabled={op.busy} options={Object.entries(LIBRARY_LABEL).map(([value,label])=>({value,label}))} onChange={e=>{const status=e.target.value;setForm(f=>({...f,status,agentEnabled:status==='published'?f.agentEnabled:false,studentVisible:status==='published'?f.studentVisible:false,confirmSafe:false}));}}/></Field>
   </div>
   <Field label="知识库简介"><Textarea aria-label="知识库简介" rows={3} maxLength={2000} value={form.description} disabled={op.busy} onChange={e=>setForm(f=>({...f,description:e.target.value,confirmSafe:false}))}/></Field>
   <div className="card" style={{padding:12,border:'1px solid #dbe7ff',background:'#f8fbff'}}>
    <Check label="允许 AI 检索" value={form.agentEnabled} disabled={op.busy||form.status!=='published'} onChange={v=>setForm(f=>({...f,agentEnabled:v,studentVisible:v?f.studentVisible:false,confirmSafe:false}))} hint="只让已发布并明确开启检索的库进入允许范围内的 AI 知识检索。"/>
    <Check label="学生可见" value={form.studentVisible} disabled={op.busy||form.status!=='published'||!form.agentEnabled} onChange={v=>setForm(f=>({...f,studentVisible:v,confirmSafe:false}))} hint="学生只可使用已发布、允许 AI 检索且明确批准的知识内容。关闭后撤回学生访问。"/>
    {form.studentVisible?<Check label="确认适合教学且不含个人隐私" value={form.confirmSafe} disabled={op.busy} onChange={v=>setForm(f=>({...f,confirmSafe:v}))} hint="我已审核库的简介和所有现有文档，不包含学生、家长等个人隐私或不适合教学的内容，并同意向适用范围的学生开放。"/>:null}
   </div>
   {edit?<Field label="文档数量（服务端统计）"><Input aria-label="文档数量" value={fmtCount(library.docCount)} disabled/></Field>:null}
  </div>
 </Modal></div>;
}

function DocumentForm({library,doc,busy,onSave,onBack}){
 const [form,setForm]=useState({title:doc?.title||'',content:doc?.content||'',confirmSafe:false}),[error,setError]=useState('');
 const submit=event=>{
  event.preventDefault();if(busy)return;
  try{setError('');onSave(buildDocumentPayload({library,doc,form}));}catch(e){setError(e.message);}
 };
 return <form noValidate onSubmit={submit} className="stack" style={{gap:12}} data-testid="knowledge-document-editor">
  <Field label="文档标题" required><Input aria-label="文档标题" maxLength={120} value={form.title} disabled={busy} onChange={e=>setForm(f=>({...f,title:e.target.value,confirmSafe:false}))}/></Field>
  <Field label="文档正文（纯文本）" required hint="内容按纯文本保存、预览和检索。不运行代码、不加载外部资源。手动录入与本地文件解析导入分开。"><Textarea aria-label="文档正文" rows={10} maxLength={50000} value={form.content} disabled={busy} onChange={e=>setForm(f=>({...f,content:e.target.value,confirmSafe:false}))}/></Field>
  {library.studentVisible?<><Notice>该库已批准学生可见。此次新增或编辑会默认撤回学生可见批准；若要保持开放，必须再次确认本次正文安全适合教学。</Notice><Check label="保持学生可见，确认本次内容适合教学且不含个人隐私" value={form.confirmSafe} disabled={busy} onChange={v=>setForm(f=>({...f,confirmSafe:v}))}/></>:null}
  {error?<Notice error>{error}</Notice>:null}
  <div className="row wrap" style={{gap:8}}><Button type="submit" icon={Save} loading={busy}>{doc?'保存文档':'添加文档'}</Button><Button type="button" variant="outline" disabled={busy} onClick={onBack}>返回文档列表</Button></div>
 </form>;
}
function DocumentsModal({scope,user,kb,onClose,onChanged}){
 const baseResource=useResource(libraryPath(scope,kb.id)),library=normalizeLibrary(user,scope,baseResource.data?.data);
 const [page,setPage]=useState(1),[mode,setMode]=useState({kind:'list'}),[notice,setNotice]=useState(''),op=useOperation();
 const docsResource=useResource(library?.canReadDocs?documentsListPath(scope,library.id,page):null);
 const docs=arr(docsResource.data?.data).map(d=>normalizeDocument(library,d)).filter(Boolean);
 const doc=docs.find(d=>d.id===mode.id);
 const close=()=>{if(!op.locked())onClose();};
 const back=()=>{op.setError('');setMode({kind:'list'});};
 const select=(kind,id)=>{op.setError('');setNotice('');setMode({kind,id});};
 function save(body){
  if(!library?.canEdit||mode.kind==='edit'&&!doc?.canEdit)return;
  const target=mode.kind==='edit'?doc:null;
  void op.run(()=>api(target?documentPath(scope,target.id):documentsPath(scope),{method:target?'PUT':'POST',body}),response=>{
    if(!normalizeDocument(library,response?.data))throw new Error('未能确认文档保存结果，请刷新。');
    setNotice('文档已保存。权限及文档数量由服务器重新统计。');setMode({kind:'list'});setPage(1);
    baseResource.reload();docsResource.reload();onChanged();
  });
 }
 function remove(){
  if(!doc?.canEdit||!library?.canEdit)return;
  void op.run(()=>api(documentPath(scope,doc.id),{method:'DELETE'}),()=>{
    setNotice('文档已删除，学生可见批准由服务器重新处理。');setMode({kind:'list'});setPage(1);
    docsResource.reload();baseResource.reload();onChanged();
  });
 }
 const countFromServer=number(docsResource.data?.total)??library?.docCount??null;
 return <div data-testid="knowledge-documents"><Modal open title={'知识库文档 · '+kb.name} onClose={close} width={750}
  footer={<><span className="small muted" style={{marginRight:'auto'}}>共 {fmtCount(countFromServer)} 篇文档（服务端统计）</span><Button variant="outline" disabled={op.busy} onClick={close}>关闭</Button>{library?.canEdit&&mode.kind==='list'?<><Button variant="outline" disabled={op.busy||docsResource.loading} onClick={()=>select('import')}>导入文件</Button><Button variant="outline" disabled={op.busy||docsResource.loading} onClick={()=>select('embedding')}>语义向量（可选）</Button><Button icon={Plus} disabled={op.busy||docsResource.loading} onClick={()=>select('create')}>添加文档</Button></>:null}</>}>
  {op.error?<Notice error>{op.error}</Notice>:null}{notice?<Notice>{notice}</Notice>:null}
  {baseResource.loading||baseResource.error||!library?<State resource={baseResource} empty={!library} emptyText="知识库不存在或不可访问"/>:!library.canReadDocs?<Notice error>该平台公共库未开放 AI 检索，当前机构仅可查看库的公开元数据。</Notice>:<>
   {!library.canEdit?<Notice><Lock size={13} style={{verticalAlign:-2}}/> 平台公共知识库只读，机构管理员不可添加、编辑或删除文档，也不能修改归属。</Notice>:<VisibilityBadges library={library}/>}
   {mode.kind==='import'&&library.canEdit?<KnowledgeFileImport scope={scope} library={library} onBack={back} onImported={message=>{setNotice(message);setMode({kind:'list'});setPage(1);baseResource.reload();docsResource.reload();onChanged();}}/>:mode.kind==='embedding'&&library.canEdit?<KnowledgeEmbeddingPanel scope={scope} library={library} onBack={back}/>:mode.kind==='create'&&library.canEdit?<DocumentForm key="new-document" library={library} busy={op.busy} onBack={back} onSave={save}/>:mode.kind==='edit'&&doc?.canEdit?<DocumentForm key={'edit:'+doc.id} library={library} doc={doc} busy={op.busy} onBack={back} onSave={save}/>:mode.kind==='view'&&doc?<div data-testid="knowledge-document-view"><div className="row between" style={{gap:8,margin:'10px 0'}}><h3>{doc.title}{doc.source?<small> · {doc.source.format.toUpperCase()} 真实提取正文</small>:null}</h3><Button variant="outline" size="sm" onClick={back}>返回文档列表</Button></div><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',lineHeight:1.75,maxHeight:430,overflow:'auto',padding:12,borderRadius:10,border:'1px solid #e5eaf4',background:'#f8faff'}}>{doc.content}</pre></div>:mode.kind==='delete'&&doc?.canEdit?<div><Notice error>确定删除文档「{doc.title}」吗？{library.studentVisible?'删除后将撤回学生可见批准，待重新审核。':''}此操作不会删除其他文档。</Notice><div className="row" style={{gap:8}}><Button variant="danger" loading={op.busy} onClick={remove}>确认删除文档</Button><Button variant="outline" disabled={op.busy} onClick={back}>取消</Button></div></div>:
   docsResource.loading||docsResource.error||!docs.length?<State resource={docsResource} empty={!docs.length} emptyText="这个知识库还没有文档" emptyDesc={library.canEdit?'点击添加文档，录入纯文本知识内容。':'暂没有可读取的文档。'}/>:<div className="stack" style={{gap:8,marginTop:10}}>{docs.map(d=><article key={d.id} className="card" style={{padding:'11px 13px',borderRadius:12,boxShadow:'none'}}><div className="row between" style={{gap:10,alignItems:'flex-start'}}><div style={{minWidth:0}}><div className="row" style={{gap:6}}><FileText size={15}/><b>{d.title}</b></div><p className="small muted" style={{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',maxWidth:420,margin:'5px 0'}}>{d.content||'（空文档）'}</p><div className="small muted">{fmtTime(d.createdAt)}</div></div><div className="actions"><Button size="sm" variant="outline" icon={Eye} aria-label={'查看文档 '+d.title} disabled={op.busy} onClick={()=>select('view',d.id)}>查看</Button>{d.canEdit?<><Button size="sm" variant="ghost" icon={Pencil} aria-label={'编辑文档 '+d.title} disabled={op.busy} onClick={()=>select('edit',d.id)}>编辑</Button><Button size="sm" variant="ghost-danger" icon={Trash2} aria-label={'删除文档 '+d.title} disabled={op.busy} onClick={()=>select('delete',d.id)}>删除</Button></>:null}</div></div></article>)}</div>}
   {mode.kind==='list'?<PageNav resource={docsResource} page={page} disabled={op.busy} onPage={setPage}/>:null}
  </>}
 </Modal></div>;
}

function SearchPreview({scope,user,kb,onClose}){
 const resource=useResource(libraryPath(scope,kb.id)),library=normalizeLibrary(user,scope,resource.data?.data);
 const [query,setQuery]=useState(''),[audience,setAudience]=useState('teacher'),[results,setResults]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const seq=useRef(0),alive=useRef(true),inFlight=useRef(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;};},[]);
 function edit(set,value){seq.current++;inFlight.current=false;setBusy(false);setResults(null);setError('');set(value);}
 async function search(event){
  event.preventDefault();if(inFlight.current)return;
  setResults(null);setError('');let body;
  try{body=buildPreviewPayload(library,query,audience);}catch(e){setError(e.message);return;}
  const ticket=++seq.current;inFlight.current=true;setBusy(true);
  try{
   const response=await api(searchPath(scope),{method:'POST',body});
   if(alive.current&&seq.current===ticket)setResults(normalizePreview(library,response,body.query));
  }catch(e){if(alive.current&&seq.current===ticket)setError(knowledgeError(e));}
  finally{if(alive.current&&seq.current===ticket){inFlight.current=false;setBusy(false);}}
 }
 return <div data-testid="knowledge-search-preview"><Modal open title={'检索预览 · '+kb.name} onClose={onClose} width={720} footer={<Button variant="outline" onClick={onClose}>关闭</Button>}>
  <Notice>预览真实服务端的关键词 / 双字匹配（keyword-bigram）结果，不是向量搜索或 AI 回答，也不发送问题到大模型供应商。按所选知识库与检索身份应用实际访问权限。</Notice>
  {resource.loading||resource.error||!library?<State resource={resource} empty={!library} emptyText="当前知识库不可访问"/>:library.status!=='published'||!library.agentEnabled?<Notice error>该库尚未发布或未允许 AI 检索，当前实际检索不会命中。</Notice>:<>
   <VisibilityBadges library={library}/>
   <form noValidate onSubmit={search} className="stack" style={{gap:9,marginTop:12}}>
    <Field label="检索身份"><Select aria-label="检索身份" value={audience} onChange={e=>edit(setAudience,e.target.value)} options={[{value:'teacher',label:'教师检索范围'},...(library.studentVisible?[{value:'student',label:'学生检索范围'}]:[])]}/></Field>
    <Field label="检索问题" hint="输入 1–200 字，最多返回 5 个真实匹配片段。"><Textarea aria-label="检索问题" value={query} rows={2} maxLength={200} onChange={e=>edit(setQuery,e.target.value)}/></Field>
    {!library.studentVisible?<span className="small muted">尚未批准学生可见，不可选择学生检索范围。</span>:null}
    <div><Button type="submit" icon={Search} loading={busy}>执行检索预览</Button></div>
   </form>
   {error?<Notice error>{error}</Notice>:null}
   {results?<section data-testid="knowledge-preview-results" className="stack" style={{gap:9,marginTop:14}}><div className="small muted">实际匹配片段 {results.results.length} 个 · 本地关键词 / 双字匹配{results.truncated?' · 服务端结果已截断':''}</div>
    {results.results.length?results.results.map((r,i)=><article key={r.docId+':'+r.start+':'+r.end+':'+i} className="card" style={{padding:12,border:'1px solid #e1eaf6',boxShadow:'none'}}><div className="row between" style={{gap:8}}><b>{r.docTitle}</b><Badge tone="blue">实际来源 #{r.docId}</Badge></div><p style={{lineHeight:1.75,whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:'8px 0'}}>{r.excerpt}</p><div className="small muted">知识库：{r.kbName} · {r.source?({page:"PDF第"+r.source.index+"页",paragraph:"DOCX第"+r.source.index+"段",line:"TXT第"+r.source.index+"行"})[r.source.unit]+" · ":""}源文档范围 {r.start}–{r.end}{r.score!==null?' · 匹配分 '+r.score:''}</div></article>):<EmptyState icon={Search} title="没有找到匹配片段" desc="请确认查询词、文档内容与当前权限范围后重试。"/>}
   </section>:null}
  </>}
 </Modal></div>;
}
function DeleteLibrary({scope,library,onClose,onDeleted}){
 const op=useOperation(),close=()=>{if(!op.locked())onClose();};
 return <div data-testid="knowledge-delete-library"><Modal open title="删除知识库" onClose={close} width={440} footer={<><Button variant="outline" disabled={op.busy} onClick={close}>取消</Button><Button variant="danger" disabled={!library.canEdit||library.docCount!==0} loading={op.busy} onClick={()=>void op.run(()=>api(libraryPath(scope,library.id),{method:'DELETE'}),()=>onDeleted('空知识库已删除。'))}>确认删除知识库</Button></>}>
  {op.error?<Notice error>{op.error}</Notice>:null}<Notice error>{library.docCount===0?'确定删除空知识库「'+library.name+'」吗？':'此知识库仍有文档，必须先逐篇清理，不会静默删除或留下孤立文档。'}</Notice>
 </Modal></div>;
}

function KnowledgeInner({scope,user,orgs}){
 const [status,setStatus]=useState(''),[owner,setOwner]=useState(''),[search,setSearch]=useState(''),[q,setQ]=useState(''),[page,setPage]=useState(1),[panel,setPanel]=useState(null),[notice,setNotice]=useState('');
 const listResource=useResource(libraryListPath(scope,{page,status,orgId:owner,q}));
 const rows=arr(listResource.data?.data).map(k=>normalizeLibrary(user,scope,k)).filter(Boolean);
 const total=number(listResource.data?.total),countKnown=rows.every(k=>k.docCount!==null),docs=countKnown?rows.reduce((n,k)=>n+k.docCount,0):null;
 const published=rows.filter(k=>k.status==='published').length,global=rows.filter(k=>k.isPublic).length,student=rows.filter(k=>k.studentVisible).length;
 const owners=[{value:'global',label:'平台公共库'},...(scope==='admin'?orgs.map(o=>({value:String(o.id),label:o.name||'机构 #'+o.id})): [{value:String(user.org_id),label:'本机构库'}])];
 const change=(set,value)=>{set(value);setPage(1);};
 const open=(kind,kb=null)=>{setNotice('');setPanel({kind,kb});};
 const closed=()=>setPanel(null);
 const update=message=>{setNotice(message);setPanel(null);listResource.reload();};
 return <div data-testid={scope+'-knowledge-management'}>
  <PageHeader title={scope==='admin'?'知识库':'机构知识库'} icon={Library} sub={scope==='admin'?'管理平台公共与机构知识内容。已发布、允许 AI 检索、学生可见须分别明确批准。':'仅管理本机构知识库；平台已发布公共库只读，其他机构知识不可访问。'} actions={<div className="row wrap" style={{gap:8}}><Button variant="outline" icon={RefreshCw} disabled={listResource.loading} onClick={listResource.reload}>刷新</Button><Button icon={Plus} onClick={()=>open('edit')}>新建知识库</Button></div>}/>
  {notice?<Notice>{notice}</Notice>:null}
  <div className="grid g4 mb16">
   <StatCard label="知识库数量" value={fmtCount(total)} icon={Library} tone="purple" hint="当前查询范围 · 服务端总数"/>
   <StatCard label="文档数量（本页）" value={listResource.loading||listResource.error?'—':fmtCount(docs)} icon={FileText} tone="blue" hint="本页各库服务端真实文档统计合计"/>
   <StatCard label="已发布（本页）" value={listResource.loading||listResource.error?'—':fmtNum(published)} icon={Globe2} tone="green" hint={'平台公共库 '+global+' 个'}/>
   <StatCard label="学生可见（本页）" value={listResource.loading||listResource.error?'—':fmtNum(student)} icon={ShieldCheck} tone="amber" hint="显式审核并允许学生访问"/>
  </div>
  <div className="card pad-0" data-testid="knowledge-library-list">
   <div className="row wrap" style={{padding:'14px 16px',gap:10}}>
    <form className="row" style={{gap:6}} onSubmit={e=>{e.preventDefault();change(setQ,search);}}><Input aria-label="搜索知识库" value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索知识库名称、简介…" style={{width:220}}/><Button variant="outline" icon={Search} type="submit">搜索</Button></form>
    <Select aria-label="知识库归属筛选" value={owner} placeholder="全部归属" options={owners} style={{width:'auto',minWidth:145}} onChange={e=>change(setOwner,e.target.value)}/>
    <Select aria-label="知识库状态筛选" value={status} placeholder="全部状态" options={Object.entries(LIBRARY_LABEL).map(([value,label])=>({value,label}))} style={{width:'auto',minWidth:110}} onChange={e=>change(setStatus,e.target.value)}/>
    <span className="small muted" style={{marginLeft:'auto'}}>当前页 {rows.length} 个 · 共 {fmtCount(total)} 个知识库</span>
   </div>
   <div style={{padding:'0 12px 14px'}}>
    {listResource.loading||listResource.error||!rows.length?<State resource={listResource} empty={!rows.length} emptyText="暂无匹配知识库" emptyDesc="可新建草稿知识库，或调整筛选条件。"/>:<DataTable rows={rows} columns={[
     {key:'name',title:'知识库',render:k=><div className="row" style={{gap:9}}><div style={{width:36,height:36,borderRadius:11,display:'grid',placeItems:'center',background:'var(--primary-soft)',color:'var(--primary)',flexShrink:0}}><Library size={18}/></div><div style={{minWidth:0}}><b>{k.name}</b><div className="small muted" style={{maxWidth:270,whiteSpace:'nowrap',textOverflow:'ellipsis',overflow:'hidden'}}>{k.description||'暂无简介'}</div></div></div>},
     {key:'scope',title:'范围',render:k=><div><ScopeBadge library={k} orgs={orgs} scope={scope} user={user}/>{!k.canEdit?<div className="small muted" style={{marginTop:4}}><Lock size={11}/> 只读</div>:null}</div>},
     {key:'count',title:'文档数',render:k=><b className="mono">{fmtCount(k.docCount)}</b>},
     {key:'visibility',title:'开放状态',render:k=><VisibilityBadges library={k}/>},
     {key:'time',title:'创建时间',render:k=><span className="small muted">{fmtTime(k.createdAt)}</span>},
     {key:'ops',title:'操作',render:k=><div className="actions row wrap"><Button size="sm" icon={FolderOpen} aria-label={'文档 '+k.name} disabled={!k.canReadDocs} title={k.canReadDocs?'查看文档':'平台共享库尚未开放 AI 检索，不能读取全文'} onClick={()=>open('docs',k)}>文档</Button><Button size="sm" variant="outline" icon={Search} aria-label={'检索预览 '+k.name} disabled={k.status!=='published'||!k.agentEnabled} onClick={()=>open('preview',k)}>检索预览</Button>{k.canEdit?<><Button size="sm" variant="ghost" icon={Pencil} aria-label={'编辑知识库 '+k.name} onClick={()=>open('edit',k)}>编辑</Button><Button size="sm" variant="ghost-danger" icon={Trash2} aria-label={'删除知识库 '+k.name} title={k.docCount===0?'删除空知识库':'请先逐篇清理库内文档'} disabled={k.docCount!==0} onClick={()=>open('delete',k)}>删除</Button></>:null}</div>},
    ]}/>}
    <PageNav resource={listResource} page={page} onPage={setPage}/>
   </div>
  </div>
  {panel?.kind==='edit'?<LibraryEditor key={'kb-edit:'+String(panel.kb?.id||'new')} scope={scope} user={user} library={panel.kb} orgs={orgs} onClose={closed} onSaved={update}/>:null}
  {panel?.kind==='docs'?<DocumentsModal key={'docs:'+panel.kb.id} scope={scope} user={user} kb={panel.kb} onClose={closed} onChanged={listResource.reload}/>:null}
  {panel?.kind==='preview'?<SearchPreview key={'preview:'+panel.kb.id} scope={scope} user={user} kb={panel.kb} onClose={closed}/>:null}
  {panel?.kind==='delete'?<DeleteLibrary key={'delete:'+panel.kb.id} scope={scope} library={panel.kb} onClose={closed} onDeleted={update}/>:null}
 </div>;
}
export default function KnowledgeManager({scope,user,orgs=[]}){
 if(!knowledgeAccess(user,scope))return <EmptyState icon={ShieldCheck} title="当前账号没有知识库管理权限" desc="请使用具备知识库管理权限的账号。"/>;
 return <KnowledgeInner key={knowledgeSessionKey(user,scope)} scope={scope} user={user} orgs={arr(orgs)}/>;
}
