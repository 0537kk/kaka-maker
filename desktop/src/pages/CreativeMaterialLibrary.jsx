import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import './CreativeMaterialLibrary.css';
const TYPES=[['','全部类型'],['image','图片'],['video','视频'],['audio','音频'],['doc','文档']];
const EXT={png:'png',jpeg:'jpg',mp4:'mp4',wav:'wav',pdf:'pdf',pptx:'pptx'};
const good=n=>Number.isSafeInteger(n)&&n>0,requestId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
const errorText=r=>r?.error?.code==='org_rate_limited'&&good(r.retry_after)&&r.retry_after<=86400?'素材读取过于频繁，请等待 '+r.retry_after+' 秒后手动重试。':({material_import_forbidden:'素材未授予项目使用权或许可状态已变化，请刷新后核对。',material_project_limit:'当前作品超过可携带文件的安全大小或路径限制，请先整理后再导入。',material_path_conflict:'作品中已有同名不同内容的文件，不会覆盖。',material_import_busy:'请先完成当前创作、运行或同步后再导入。',activation_changed:'作品已切换，未导入旧作品。',session_changed:'登录会话已变更，旧请求已丢弃。',asset_destination_exists:'原件文件已存在，不会覆盖，请重新选择新文件名。',asset_https_required:'私有素材需要 HTTPS 安全连接，请联系管理员。',asset_binding_changed:'素材版本或摘要已变化，请刷新后重选。',asset_busy:'上一项素材操作正在进行，请稍候。',asset_cancelled:'素材操作已取消。',material_unavailable:'素材已下线或当前账号不可访问。',forbidden:'当前没有此素材权限。'})[r?.error?.code]||'素材操作未完成，请检查网络、刷新后重试。';
const mapping={png:'image/png',jpeg:'image/jpeg',mp4:'video/mp4',wav:'audio/wav',pdf:'application/pdf',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'};
function proofOf(s){if(!s||!Object.hasOwn(mapping,s.format)||s.mime!==mapping[s.format]||typeof s.filename!=='string'||!s.filename||typeof s.sha256!=='string'||!/^[a-f0-9]{64}$/.test(s.sha256)||!good(s.size_bytes))return null;return {filename:s.filename,format:s.format,mime:s.mime,size_bytes:s.size_bytes,sha256:s.sha256};}
const supportedImport=a=>a?.import_available===true&&a.allow_project_use===true&&['png','jpeg','mp4','wav'].includes(a.format)&&a.size_bytes<=8*1024*1024;
const formatSize=n=>(n/1024/1024).toFixed(2)+' MiB';
const bridge=()=>window.kaka?.creativeMaterials;
export default function CreativeMaterialLibrary({session,context,projectTitle,isCurrent,onImported,onClose}){
 const [input,setInput]=useState(''),[q,setQ]=useState(''),[type,setType]=useState(''),[cat,setCat]=useState(''),[page,setPage]=useState(1),[tick,setTick]=useState(0);
 const [rows,setRows]=useState([]),[categories,setCategories]=useState([]),[total,setTotal]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState(''),[message,setMessage]=useState(''),[preview,setPreview]=useState(null),[selection,setSelection]=useState(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(''),[retryAt,setRetryAt]=useState(0),[clock,setClock]=useState(Date.now());
 const ref=useRef(null),alive=useRef(true),url=useRef(null),currentCheck=useRef(isCurrent);currentCheck.current=isCurrent;
 const epoch=context.epoch,canImport=session.capabilities?.includes('creative_material.import')&&session.capabilities?.includes('work.manage'),cooling=retryAt>clock;
 const current=()=>alive.current&&currentCheck.current();
 const release=()=>{if(url.current){URL.revokeObjectURL(url.current);url.current=null;}};
 const closePreview=()=>{release();setPreview(null);};
 function cancel(op=ref.current){if(!op)return;op.cancelled=true;try{void Promise.resolve(bridge()?.cancel({expectedEpoch:op.input.expectedEpoch,requestId:op.input.requestId})).catch(()=>{});}catch{}}
 const clear=()=>{closePreview();setSelection(null);setConfirmed(false);setMessage('');setError('');};
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;cancel();ref.current=null;release();};},[]);
 useEffect(()=>{if(!cooling)return;const t=setInterval(()=>setClock(Date.now()),250);return()=>clearInterval(t);},[cooling]);
 useEffect(()=>{
  let valid=true;clear();setLoading(true);setRows([]);setTotal(0);
  const run=async()=>{try{const k=bridge();if(!k?.list||!k?.categories)throw Error('当前客户端不支持创意素材库，请联系管理员更新。');
    const [r,c]=await Promise.all([k.list({expectedEpoch:epoch,q,type,categoryId:cat?Number(cat):null,page}),k.categories({expectedEpoch:epoch})]);
    if(!valid||!current())return;if(!r?.ok||!c?.ok){setError(errorText(!r?.ok?r:c));return;}
    if(!Array.isArray(r.data?.data)||!Array.isArray(c.data?.data)||!Number.isSafeInteger(r.data.total))throw Error('素材库响应不可用。');
    setRows(r.data.data);setCategories(c.data.data);setTotal(r.data.total);
   }catch(e){if(valid&&current())setError(e.message||'无法读取素材库。');}finally{if(valid&&current())setLoading(false);}};
  void run();return()=>{valid=false;};
 },[epoch,q,type,cat,page,tick]);
 function choose(item){if(!canImport||!supportedImport(item.attachment)||ref.current||cooling)return;closePreview();setSelection(item);setConfirmed(false);setError('');setMessage('');}
 async function action(kind,item){
  if(ref.current||!current()||retryAt>Date.now())return;
  if(kind==='import'&&(!confirmed||selection?.id!==item.id||selection.revision!==item.revision||!canImport||!supportedImport(item.attachment)))return;
  const proof=proofOf(kind==='preview'?item.attachment?.preview:item.attachment);if(!proof||!good(item.id)||!good(item.revision))return;
  closePreview();setError('');setMessage('');
  const input={materialId:item.id,expectedEpoch:epoch,expectedRevision:item.revision,requestId:requestId(),proof,...(kind==='import'?{projectId:context.projectId,expectedGeneration:context.generation,confirmed:true}:{})};
  const op={input,cancelled:false};ref.current=op;setBusy(kind);
  const live=()=>current()&&ref.current===op&&!op.cancelled;
  try{const r=await bridge()[kind](input);if(!live())return;
   if(!r?.ok){setError(errorText(r));if(r?.status===429&&good(r.retry_after)&&r.retry_after<=86400){const now=Date.now();setClock(now);setRetryAt(now+r.retry_after*1000);}return;}
   if(kind==='download'){setMessage(r.data?.saved?'已保存核对通过的素材原件。':r.data?.cancelled?'已取消保存。':'无法确认保存状态，请核对本机目录。');return;}
   if(kind==='import'){
    const path='assets/materials/material-'+item.id+'-'+proof.sha256.slice(0,16)+'.'+EXT[proof.format];
    if(r.data?.path!==path||r.data.sha256!==proof.sha256||typeof r.data.already_present!=='boolean'){setError('无法确认导入结果，请刷新当前作品文件列表。');return;}
    await onImported?.(r.data,context);if(!live())return;
    setSelection(null);setConfirmed(false);setMessage((r.data.already_present?'当前作品已有同一素材，不重复写入。':'已导入当前作品：')+path+'。未发送给 AI 或自动同步。');return;
   }
   const d=r.data;if(d?.mime!==proof.mime||d.sha256!==proof.sha256||d.size_bytes!==proof.size_bytes||!(d.bytes instanceof Uint8Array)||d.bytes.byteLength!==proof.size_bytes){setError('素材预览数据未通过校验。');return;}
   const next=URL.createObjectURL(new Blob([d.bytes],{type:proof.mime}));if(!live()){URL.revokeObjectURL(next);return;}url.current=next;setPreview({materialId:item.id,url:next,format:proof.format});
  }catch{if(live())setError('素材操作未完成，请重试。');}
  finally{if(ref.current===op){ref.current=null;if(current())setBusy('');}}
 }
 const update=(fn,v)=>{if(!ref.current){fn(v);setPage(1);}};
 return <div className="km-modal-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><div className="km-materials-modal creative-library" role="dialog" aria-modal="true" aria-label="创意素材库">
 <div className="km-modal-head"><div><span className="km-modal-ico"><Icon name="layers" size={19}/></span><div><h3>创意素材库</h3><p>真实已授权素材 · 当前作品：{projectTitle}</p></div></div><button className="km-icon-btn" type="button" aria-label="关闭素材库" onClick={onClose}>×</button></div>
 <div className="creative-body">
 <p className="creative-note">仅显示服务器确认的平台公共或本机构已发布素材。导入只是本机文件复制，不调用 AI、扣积分、发送、同步或发布作品；需遵守上传者的授权说明。</p>
 <form className="creative-filters" onSubmit={e=>{e.preventDefault();update(setQ,input.trim());}}><input aria-label="搜索创意素材" value={input} maxLength={120} disabled={!!busy} onChange={e=>setInput(e.target.value)} placeholder="搜索标题或标签"/><button type="submit" className="km-ghost-btn" disabled={!!busy||cooling}>搜索</button><select aria-label="创意素材类型" disabled={!!busy||cooling} value={type} onChange={e=>update(setType,e.target.value)}>{TYPES.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select><select aria-label="创意素材分类" disabled={!!busy||cooling} value={cat} onChange={e=>update(setCat,e.target.value)}><option value="">全部分类</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select><button type="button" className="km-ghost-btn" disabled={!!busy||cooling} onClick={()=>setTick(v=>v+1)}>刷新</button></form>
 {busy?<div className="creative-banner" role="status">正在核对并{busy==='import'?'导入':busy==='preview'?'读取预览':'下载'}… <button type="button" className="km-ghost-btn" onClick={()=>{cancel();setMessage('已请求取消。');}}>取消操作</button></div>:null}
 {message?<p className="creative-note" role="status">{message}</p>:null}{error?<p className="creative-error" role="alert">{error}</p>:null}
 {loading?<p role="status">正在读取服务器素材库…</p>:!rows.length?<p className="creative-note">没有符合条件的已托管素材。</p>:<div className="creative-grid">{rows.map(item=>{const a=item.attachment;return <article className="creative-card" key={item.id+':'+item.revision} data-material-id={item.id}>
  <div className="creative-title"><strong>{item.title}</strong><span>{item.org_id==null?'平台公共':'本机构'}</span></div>
  {a?<><p className="creative-note">{a.format.toUpperCase()} · {a.filename} · {formatSize(a.size_bytes)}</p><p className="creative-license">{a.license_note}</p><p className="creative-note">{supportedImport(a)?'已授权项目使用':'仅授权查看/下载，不可导入作品'}</p>
  <div className="creative-actions">{a.preview_available?<button type="button" className="km-ghost-btn" disabled={!!busy||cooling} onClick={()=>action('preview',item)}>预览素材</button>:null}{a.download_available?<button type="button" className="km-ghost-btn" disabled={!!busy||cooling} onClick={()=>action('download',item)}>下载原件</button>:null}{canImport&&supportedImport(a)?<button type="button" className="km-btn" disabled={!!busy||cooling} onClick={()=>choose(item)}>导入当前作品</button>:null}</div></>:<p className="creative-note">实际素材暂不可用。</p>}
  {preview?.materialId===item.id?<div className="creative-preview"><button type="button" className="km-ghost-btn" onClick={closePreview}>关闭预览</button>{preview.format==='pdf'?<><p className="creative-note">实际 PDF 已核对，尝试受限查看器；无法显示可下载原件。</p><iframe title="素材 PDF 预览" sandbox="" src={preview.url}/></>:preview.format==='mp4'?<video src={preview.url} controls preload="metadata" disablePictureInPicture disableRemotePlayback/>:preview.format==='wav'?<audio src={preview.url} controls preload="metadata" disableRemotePlayback/>:<img src={preview.url} alt={item.title}/>}</div>:null}
 </article>;})}</div>}
 {selection?<section className="creative-confirm"><strong>导入「{selection.title}」到「{projectTitle}」？</strong><p>将明确选中的原件复制到当前作品素材目录，原有文件不覆盖。此操作不发送 AI 或自动同步、发布。</p><label><input type="checkbox" checked={confirmed} disabled={!!busy} onChange={e=>setConfirmed(e.target.checked)}/>我确认将所选素材导入当前作品，并遵守上述使用与署名授权。</label><div className="creative-actions"><button className="km-ghost-btn" type="button" disabled={!!busy} onClick={()=>{setSelection(null);setConfirmed(false);}}>取消导入</button><button className="km-btn" type="button" disabled={!confirmed||!!busy||cooling} onClick={()=>action('import',selection)}>确认导入原件</button></div></section>:null}
 <div className="creative-actions"><button type="button" className="km-ghost-btn" disabled={!!busy||loading||page<=1} onClick={()=>setPage(v=>v-1)}>上一页</button><small>第 {page} 页 · {total} 项</small><button type="button" className="km-ghost-btn" disabled={!!busy||loading||page*30>=total} onClick={()=>setPage(v=>v+1)}>下一页</button></div>
 </div></div></div>;
}
