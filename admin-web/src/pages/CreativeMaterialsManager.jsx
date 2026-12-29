import React,{useEffect,useRef,useState} from 'react';
import {PackageOpen,Plus,Search,RefreshCw,Layers,AlertTriangle} from 'lucide-react';
import {PageHeader,Button,Field,Input,Modal,EmptyState,Loading,Badge,useToast,useConfirm} from '../components.jsx';
import {api,auth} from '../api.js';
import {creativeFileIntent,canImportCreative,materialToken,listCreativeMaterials,listCreativeCategories,uploadCreativeMaterial,modifyCreative,readCreativeFile} from './creative-material-client.js';
import {digest} from './course-asset-client.js';
const types={image:'图片',video:'视频',audio:'音频',doc:'文档',template:'历史模板',other:'其他'};
const statusLabels={draft:'草稿',published:'已发布',archived:'已归档'};
const fileSize=n=>(n/1024/1024).toFixed(2)+' MiB';
const readTags=x=>Array.isArray(x)?x:[];
function UploadForm({scope,categories,orgs,onClose,onDone}){
 const [file,setFile]=useState(null),[spec,setSpec]=useState(null),[title,setTitle]=useState(''),[category,setCategory]=useState(''),[org,setOrg]=useState(''),[tagText,setTags]=useState(''),[note,setNote]=useState(''),[rights,setRights]=useState(false),[allow,setAllow]=useState(false),[busy,setBusy]=useState(false),[err,setErr]=useState('');
 const alive=useRef(true),job=useRef(null),control=useRef(null),lock=useRef(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;control.current?.abort();};},[]);
 function pick(f){setErr('');setFile(null);setSpec(null);setAllow(false);setRights(false);if(!f)return;try{const s=creativeFileIntent(f);setSpec(s);setFile(f);setTitle(f.name.replace(/\.[^.]+$/,''));}catch(e){setErr(e.message);}}
 async function send(){if(lock.current||!file||!rights||!title.trim()||!note.trim())return;lock.current=true;setBusy(true);setErr('');const ctl=new AbortController();control.current=ctl;
  try{const token=materialToken(),hash=await digest(file);if(!alive.current)return;const fields={title,category_id:category?Number(category):null,tags:tagText.split(/[,，]/).map(x=>x.trim()).filter(Boolean),org_id:org?Number(org):null,confirm_distribution_rights:true,allow_project_use:allow,license_note:note};const signature=JSON.stringify([spec,hash,fields]);if(!job.current||job.current.signature!==signature)job.current={signature,id:crypto.randomUUID()};const m=await uploadCreativeMaterial({scope,file,fields,token,requestId:job.current.id,sha256:hash,signal:ctl.signal});if(alive.current)onDone(m);
  }catch(e){if(alive.current)setErr(e.message||'上传未完成。');}finally{lock.current=false;if(alive.current)setBusy(false);}}
 return <Modal open title="上传真实创意素材" onClose={busy?()=>{}:onClose} width={640} footer={<><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button><Button loading={busy} disabled={!file||!rights||!title.trim()||!note.trim()} onClick={send}>确认上传素材</Button></>}>
 <div className="stack" data-testid="creative-upload">{err&&<div className="login-err" role="alert">{err}</div>}
 <Field label="素材文件" hint="PNG/JPEG ≤8 MiB；MP4 ≤100 MiB；PCM16 WAV/PDF/PPTX ≤32 MiB。仅上传明确选定的实际文件。"><input aria-label="素材文件" type="file" accept=".png,.jpg,.jpeg,.mp4,.wav,.pdf,.pptx" disabled={busy} onChange={e=>pick(e.target.files?.[0])}/></Field>
 {spec?<p className="small muted">{spec.filename} · {fileSize(spec.size_bytes)}</p>:null}
 <Field label="素材标题"><Input aria-label="素材标题" value={title} maxLength={120} disabled={busy} onChange={e=>setTitle(e.target.value)}/></Field>
 <Field label="素材分类"><select aria-label="素材分类" className="input" value={category} disabled={busy} onChange={e=>setCategory(e.target.value)}><option value="">未分类</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
 {scope==='admin'?<Field label="素材归属"><select aria-label="素材归属" className="input" value={org} disabled={busy} onChange={e=>{setOrg(e.target.value);setRights(false);setAllow(false);}}><option value="">平台公共（所有机构）</option>{orgs.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>:<p className="small muted">仅发布给本机构授权账号。</p>}
 <Field label="标签"><Input aria-label="素材标签" placeholder="标签以逗号分隔" value={tagText} maxLength={400} disabled={busy} onChange={e=>setTags(e.target.value)}/></Field>
 <Field label="授权说明（含署名要求）"><Input aria-label="授权说明（含署名要求）" value={note} maxLength={240} disabled={busy} onChange={e=>setNote(e.target.value)}/></Field>
 <label className="row"><input type="checkbox" checked={rights} disabled={busy} onChange={e=>setRights(e.target.checked)}/>我确认拥有所选受众的分发权，已核对版权、个人信息及肖像授权。</label>
 <label className="row"><input type="checkbox" checked={allow} disabled={busy||!canImportCreative(spec)} onChange={e=>setAllow(e.target.checked)}/>允许嵌入作品并随其同步、提交和可能的社区分享（默认禁止导入）。</label>
 <p className="small muted">未勾选只提供受权限保护的查看/下载；项目导入仅安全媒体且单文件≤8 MiB。上传后是草稿，还需单独发布。授权声明不代表平台代为核实版权。</p>
 </div></Modal>;
}
function FileActions({scope,item}){
 const a=item.attachment,[busy,setBusy]=useState(false),[error,setError]=useState(''),[preview,setPreview]=useState(null),[download,setDownload]=useState(null);
 const op=useRef(null),previewUrl=useRef(null),downloadUrl=useRef(null),alive=useRef(true);
 const release=(ref)=>{if(ref.current){URL.revokeObjectURL(ref.current);ref.current=null;}};
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;op.current?.abort();release(previewUrl);release(downloadUrl);};},[]);
 function close(){release(previewUrl);setPreview(null);}
 async function get(p){if(op.current)return;const ctl=new AbortController();op.current=ctl;setBusy(true);setError('');release(downloadUrl);setDownload(null);
  try{const token=materialToken(),r=await readCreativeFile(scope,item,p,token,ctl.signal);materialToken(token);if(!alive.current||op.current!==ctl)return;const url=URL.createObjectURL(r.blob);if(p){release(previewUrl);previewUrl.current=url;setPreview({url,spec:r.spec});}else{downloadUrl.current=url;setDownload({url,filename:r.spec.filename});}}
  catch(e){if(alive.current&&!ctl.signal.aborted)setError(e.message||'素材读取失败。');}finally{if(op.current===ctl){op.current=null;if(alive.current)setBusy(false);}}
 }
 if(!a)return <span className="small muted">{item.legacy_unmanaged?'历史素材未托管，须重新上传原件':'素材暂不可用，请管理员核查'}</span>;
 return <div className="stack" style={{gap:6}}><div className="small muted">{a.filename} · {fileSize(a.size_bytes)}</div><div className="small">{a.allow_project_use?'已明确授予项目使用权':'仅授权查看/下载'}</div><p className="small muted" style={{margin:0,overflowWrap:'anywhere'}}>{a.license_note}</p>
 <div className="row wrap">{a.download_available?<Button size="sm" variant="outline" disabled={busy} onClick={()=>get(false)}>核对下载原件</Button>:null}{a.preview_available?<Button size="sm" variant="soft" disabled={busy} onClick={()=>get(true)}>预览素材</Button>:null}{download?<a className="btn btn-ghost" href={download.url} download={download.filename} rel="noopener">保存已验证原件</a>:null}</div>
 {error?<p className="small login-err" role="alert">{error}</p>:null}
 {preview&&<Modal open title="实际素材预览" width={740} onClose={close} footer={<Button onClick={close}>关闭预览</Button>}>{preview.spec.format==='pdf'?<><p className="small muted">尝试受限浏览器 PDF 查看器；无法显示请下载原件，不代表恶意内容扫描。</p><iframe title="实际 PDF 素材" src={preview.url} sandbox="" style={{width:'100%',height:420,border:0}}/></>:preview.spec.format==='wav'?<audio src={preview.url} controls preload="metadata"/>:preview.spec.format==='mp4'?<video src={preview.url} controls preload="metadata" style={{maxWidth:'100%',maxHeight:460}}/>:<img src={preview.url} alt={item.title} style={{maxWidth:'100%',maxHeight:460}}/>}</Modal>}
 </div>;
}
function EditForm({item,categories,onSave,onClose,busy,error}){
 const [title,setTitle]=useState(item.title||''),[category,setCategory]=useState(item.category_id?String(item.category_id):''),[tags,setTags]=useState(readTags(item.tags).join(', '));
 return <Modal open title="编辑素材信息" onClose={busy?()=>{}:onClose} footer={<><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button><Button loading={busy} disabled={!title.trim()} onClick={()=>onSave({title:title.trim(),category_id:category?Number(category):null,tags:tags.split(/[,，]/).map(x=>x.trim()).filter(Boolean)})}>保存</Button></>}><div className="stack">{error&&<p className="login-err" role="alert">{error}</p>}<Field label="素材标题"><Input value={title} maxLength={120} disabled={busy} onChange={e=>setTitle(e.target.value)}/></Field><Field label="素材分类"><select value={category} disabled={busy} onChange={e=>setCategory(e.target.value)}><option value="">未分类</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Field><Field label="标签"><Input value={tags} disabled={busy} onChange={e=>setTags(e.target.value)}/></Field><p className="small muted">归属、原件和上传时许可不可暗改。若授权内容改变，请归档并重新上传。</p></div></Modal>;
}
function Inner({scope,user,orgs=[]}){
 const platform=scope==='admin',manager=user?.capabilities?.includes('creative_material.manage'),toast=useToast(),confirm=useConfirm();
 const [mode,setMode]=useState('managed'),[qInput,setQInput]=useState(''),[q,setQ]=useState(''),[type,setType]=useState(''),[category,setCategory]=useState(''),[org,setOrg]=useState(''),[status,setStatus]=useState(''),[page,setPage]=useState(1),[tick,setTick]=useState(0);
 const [records,setRecords]=useState([]),[cats,setCats]=useState([]),[total,setTotal]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState(''),[upload,setUpload]=useState(false),[edit,setEdit]=useState(null),[busy,setBusy]=useState(false),[editError,setEditError]=useState(''),[categoryModal,setCategoryModal]=useState(false),[categoryName,setCategoryName]=useState('');
 const alive=useRef(true),write=useRef(false),listSequence=useRef(0);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const reload=()=>setTick(n=>n+1);
 useEffect(()=>{const ctl=new AbortController(),seq=++listSequence.current;setLoading(true);setError('');setRecords([]);setTotal(0);
  const filters={scope:platform?'managed':mode,q,type,category_id:category,page,page_size:30,...(platform?{org_id:org}:{}),...((platform||mode==='managed')?{status}:{})};
  try{const token=materialToken();Promise.all([listCreativeMaterials(scope,filters,token,ctl.signal),listCreativeCategories(scope,token,ctl.signal)]).then(([r,c])=>{if(!ctl.signal.aborted&&seq===listSequence.current){setRecords(Array.isArray(r.data)?r.data:[]);setTotal(Number(r.total)||0);setCats(Array.isArray(c.data)?c.data:[]);}}).catch(e=>{if(!ctl.signal.aborted&&seq===listSequence.current)setError(e.message);}).finally(()=>{if(!ctl.signal.aborted&&seq===listSequence.current)setLoading(false);});}
  catch(e){setError(e.message);setLoading(false);}return()=>ctl.abort();
 },[scope,mode,q,type,category,org,status,page,tick]);
 async function change(item,changes,archive=false){
  if(write.current||!manager||!item)return;
  let token;try{token=materialToken();}catch(e){setError(e.message);return;}
  if(archive||changes.status==='published'){const yes=await confirm({title:archive?'归档素材':'发布真实素材',danger:archive,okText:archive?'确认归档':'确认发布',message:archive?'将停止成员后续访问；私有原件保留用于历史核对，不追回已经下载的副本。':'将按当前文件授权与归属开放给成员。请再次确认版权及分发权限。'});if(!yes||!alive.current||auth.token!==token||write.current)return;}
  write.current=true;setBusy(true);setEditError('');
  try{await modifyCreative(scope,item,changes,token,archive);if(alive.current){setEdit(null);toast.success(archive?'素材已归档':'素材信息已保存');reload();}}
  catch(e){if(alive.current){setEditError(e.message);toast.error(e.message);}}finally{write.current=false;if(alive.current)setBusy(false);}
 }
 async function addCategory(){if(!platform||!categoryName.trim()||busy)return;setBusy(true);try{const token=materialToken();await api('/admin/material-categories',{method:'POST',body:{name:categoryName.trim(),sort:cats.length+1},expectedToken:token});if(alive.current){setCategoryName('');reload();}}catch(e){if(alive.current)toast.error(e.message);}finally{if(alive.current)setBusy(false);}}
 async function deleteCategory(c){if(!platform||busy)return;let token;try{token=materialToken();}catch(e){toast.error(e.message);return;}const yes=await confirm({title:'删除素材分类',danger:true,okText:'确认删除',message:'只有未被任何素材引用的分类才可删除；请先调整已有素材的分类。'});if(!yes||!alive.current||auth.token!==token)return;setBusy(true);try{await api('/admin/material-categories/'+c.id,{method:'DELETE',expectedToken:token});if(alive.current)reload();}catch(e){if(alive.current)toast.error(e.message);}finally{if(alive.current)setBusy(false);}}
 const orgName=id=>id==null?'平台公共':orgs.find(o=>Number(o.id)===Number(id))?.name||(platform?'机构 #'+id:'本机构');
 const update=(setter,value)=>{setter(value);setPage(1);};
 return <><PageHeader title="创意素材库" icon={PackageOpen} sub="真实托管、按归属授权分发的图片、音频、视频及文档。与课程附件相互独立。" actions={<div className="row wrap">{platform&&manager?<Button variant="outline" icon={Layers} onClick={()=>setCategoryModal(true)}>分类管理</Button>:null}<Button variant="outline" icon={RefreshCw} onClick={reload}>刷新</Button>{manager?<Button icon={Plus} onClick={()=>setUpload(true)}>上传真实素材</Button>:null}</div>}/>
 {!platform?<div className="row mb16"><Button variant={mode==='managed'?'primary':'outline'} onClick={()=>update(setMode,'managed')}>管理本机构</Button><Button variant={mode==='available'?'primary':'outline'} onClick={()=>{setStatus('');update(setMode,'available');}}>已发布可用素材</Button></div>:null}
 <div className="card" style={{marginBottom:12}}><form className="row wrap" onSubmit={e=>{e.preventDefault();update(setQ,qInput.trim());}}><Input aria-label="搜索素材" value={qInput} placeholder="搜索标题或标签" onChange={e=>setQInput(e.target.value)}/><Button icon={Search} type="submit">搜索</Button><select aria-label="素材类型筛选" value={type} onChange={e=>update(setType,e.target.value)}><option value="">全部类型</option>{Object.entries(types).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select><select aria-label="素材分类筛选" value={category} onChange={e=>update(setCategory,e.target.value)}><option value="">全部分类</option>{cats.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>{platform?<select aria-label="素材机构筛选" value={org} onChange={e=>update(setOrg,e.target.value)}><option value="">全部归属</option><option value="global">平台公共</option>{orgs.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select>:null}{platform||mode==='managed'?<select aria-label="素材状态筛选" value={status} onChange={e=>update(setStatus,e.target.value)}><option value="">全部状态</option>{Object.entries(statusLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>:null}</form></div>
 {loading?<Loading text="正在读取真实素材…"/>:error?<EmptyState icon={AlertTriangle} title="无法读取素材" desc={error} action={<Button onClick={reload}>重试</Button>}/>:!records.length?<EmptyState icon={PackageOpen} title="没有匹配的素材" desc="仅实际托管且获授权的素材可供下载。"/>:<div className="grid g2" data-testid="creative-material-list">{records.map(item=>{const canManage=manager&&(platform||item.org_id===user.org_id)&&mode==='managed';return <article className="card stack" key={item.id} style={{gap:12}}><div className="row between"><strong>{item.title}</strong><Badge tone={item.status==='published'?'green':'gray'}>{statusLabels[item.status]||'历史状态'}</Badge></div><div className="row wrap"><Badge tone="blue">{types[item.type]||'历史类型'}</Badge><span className="small muted">{orgName(item.org_id)} · {cats.find(c=>c.id===item.category_id)?.name||'未分类'}</span></div><p className="small muted" style={{margin:0}}>{readTags(item.tags).join(' · ')}</p><FileActions key={item.id+':'+item.revision+':'+(item.attachment?.sha256||'legacy')} scope={scope} item={item}/><div className="small muted">最近刷新时，经授权并核对原件的取件请求 {item.delivery_requests||0} 次（不等于最终保存次数）</div>{canManage?<div className="row wrap"><Button size="sm" variant="outline" disabled={busy} onClick={()=>{setEditError('');setEdit(item);}}>编辑</Button>{item.status==='published'?<Button size="sm" disabled={busy} onClick={()=>change(item,{status:'draft'})}>下线至草稿</Button>:item.attachment&&item.status==='draft'?<Button size="sm" disabled={busy} onClick={()=>change(item,{status:'published'})}>发布</Button>:item.status==='archived'?<Button size="sm" variant="outline" disabled={busy} onClick={()=>change(item,{status:'draft'})}>恢复草稿</Button>:null}{item.status!=='archived'?<Button size="sm" variant="ghost-danger" disabled={busy} onClick={()=>change(item,{},true)}>归档</Button>:null}</div>:null}</article>;})}</div>}
 <div className="row mt16"><Button variant="outline" disabled={loading||page<=1} onClick={()=>setPage(n=>n-1)}>上一页</Button><span className="small muted">第 {page} 页 · 共 {total} 项</span><Button variant="outline" disabled={loading||page*30>=total} onClick={()=>setPage(n=>n+1)}>下一页</Button></div>
 {upload&&<UploadForm scope={scope} categories={cats} orgs={orgs} onClose={()=>setUpload(false)} onDone={()=>{setUpload(false);toast.success('已上传为草稿，请核对后发布。');setMode('managed');setStatus('');setPage(1);reload();}}/>}
 {edit&&<EditForm item={edit} categories={cats} busy={busy} error={editError} onClose={()=>setEdit(null)} onSave={fields=>change(edit,fields)}/>}
 {categoryModal&&<Modal open title="素材分类管理" onClose={()=>setCategoryModal(false)} footer={<Button onClick={()=>setCategoryModal(false)}>关闭</Button>}><div className="stack"><div className="row"><Input value={categoryName} onChange={e=>setCategoryName(e.target.value)} placeholder="新分类名称"/><Button loading={busy} onClick={addCategory}>添加分类</Button></div>{cats.map(c=><div key={c.id} className="row between"><span>{c.name}</span><Button size="sm" variant="ghost-danger" disabled={busy} onClick={()=>deleteCategory(c)}>删除分类</Button></div>)}</div></Modal>}
 </>;
}
export default function CreativeMaterialsManager({scope,user,orgs}){
 if(!user||!user.capabilities?.includes('creative_material.read')||!user.capabilities?.includes('creative_material.manage')||scope==='admin'&&user.role!=='platform_admin'||scope==='org'&&user.role!=='org_admin')return <EmptyState icon={PackageOpen} title="当前账号没有素材库管理权限"/>;
 return <Inner key={scope+':'+user.id+':'+user.org_id} scope={scope} user={user} orgs={orgs}/>;
}
