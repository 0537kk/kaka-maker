import React,{useEffect,useRef,useState} from 'react';
import {courseFileProof,courseFileFlags,canUseCourseFile,courseAssetIdentity} from './course-assets.mjs';
import './CourseAssetFiles.css';
const assetIdOf=a=>Number.isSafeInteger(a?.id)&&a.id>0?a.id:null;
const amount=n=>(n/1024/1024).toFixed(2)+' MiB';
const requestId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
const cancelled=op=>({expectedEpoch:op.input.expectedEpoch,requestId:op.input.requestId});
const cancelNative=op=>{try{void Promise.resolve(window.kaka?.courseAssets?.cancel(cancelled(op))).catch(()=>{});}catch{}};
const safeError=r=>r?.error?.code==='org_rate_limited'&&Number.isSafeInteger(r.retry_after)&&r.retry_after>=1&&r.retry_after<=86400?
 '本机构该类操作过于频繁，请等待 '+r.retry_after+' 秒后再手动重试。':({
 asset_binding_changed:'课件内容已变化，未读取或保存，请刷新课程后重新选择。',
 asset_destination_exists:'选择的文件已存在，不会覆盖，请选择新文件名。',
 asset_save_path_invalid:'请选择与课件格式一致的本地文件名。',
 asset_save_failed:'无法安全保存，请选择支持独占保存的本地目录。',
 asset_https_required:'私有课件需要 HTTPS 安全连接，请联系机构管理员。',
 asset_preview_unavailable:'当前没有可用预览，请下载课件原件。',
 asset_busy:'上一项附件操作尚未完成，请稍候。',
 asset_unavailable:'当前附件已不可访问或课堂已结束，请刷新课程。',
 forbidden:'当前账号没有该附件的查看权限。',
 session_changed:'登录会话已变更，旧附件请求已丢弃。',
 asset_cancelled:'附件操作已取消。',
})[r?.error?.code]||'课件操作未完成，请检查网络、刷新课程后重试。';
function ManagedFile({attachment,asset,session,meetingId}){
 const [busy,setBusy]=useState(''),[preview,setPreview]=useState(null),[error,setError]=useState(''),[message,setMessage]=useState(''),[retryAt,setRetryAt]=useState(0),[clock,setClock]=useState(Date.now());
 const url=useRef(null),operation=useRef(null),alive=useRef(true);
 const ready=Boolean(assetIdOf(asset)&&canUseCourseFile(session,meetingId)&&window.kaka?.courseAssets?.download&&window.kaka?.courseAssets?.preview);
 const cooling=retryAt>clock;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;if(operation.current){operation.current.cancelled=true;cancelNative(operation.current);operation.current=null;}if(url.current){URL.revokeObjectURL(url.current);url.current=null;}};},[]);
 useEffect(()=>{if(!cooling)return;const t=setInterval(()=>setClock(Date.now()),250);return()=>clearInterval(t);},[cooling]);
 function closePreview(){if(url.current){URL.revokeObjectURL(url.current);url.current=null;}setPreview(null);}
 function cancel(){const op=operation.current;if(!op)return;op.cancelled=true;setMessage('已请求取消；若系统保存对话框仍在，请关闭它。');cancelNative(op);}
 async function act(action){
  if(!ready||operation.current||retryAt>Date.now())return;
  const spec=action==='preview'?attachment.preview:attachment,proof=courseFileProof(spec);
  if(!proof)return;
  closePreview();setError('');setMessage('');
  const input={assetId:asset.id,meetingId,expectedEpoch:session.epoch,requestId:requestId(),proof};
  const op={input,cancelled:false};operation.current=op;setBusy(action);
  const current=()=>alive.current&&operation.current===op&&!op.cancelled;
  try{
   const r=await window.kaka.courseAssets[action](input);
   if(!current())return;
   if(!r?.ok){setError(safeError(r));if(r?.status===429&&Number.isSafeInteger(r.retry_after)&&r.retry_after>=1&&r.retry_after<=86400){const now=Date.now();setClock(now);setRetryAt(now+r.retry_after*1000);}return;}
   if(action==='download'){
    if(r.data?.cancelled===true)setMessage('已取消保存。');
    else if(r.data?.saved===true)setMessage('已保存原件，内容摘要核对通过。');
    else setError('未能确认是否已保存，请核对本地目录。');
    return;
   }
   const d=r.data,bytes=d?.bytes;
   if(d?.mime!==proof.mime||d?.sha256!==proof.sha256||d?.size_bytes!==proof.size_bytes||!(bytes instanceof Uint8Array)||bytes.byteLength!==proof.size_bytes){
    setError('课件预览数据校验失败，请刷新课程后重新选择。');return;
   }
   const next=URL.createObjectURL(new Blob([bytes],{type:proof.mime}));
   if(!current()){URL.revokeObjectURL(next);return;}
   url.current=next;setPreview({url:next,format:proof.format,source:spec.source});
  }catch{if(current())setError('课件操作未完成，请检查网络后重试。');}
  finally{if(alive.current&&operation.current===op){operation.current=null;setBusy('');}}
 }
 return <div className="course-file-box" data-testid="course-attachment" data-asset-id={asset.id}>
   <div className="course-file-meta"><span className="course-file-chip">{attachment.format.toUpperCase()}</span><strong>{attachment.filename}</strong><span>{amount(attachment.size_bytes)} · 已托管</span></div>
   {!ready?<p className="course-file-note">当前会话无法读取私有课件，请重新登录或联系老师。</p>:<div className="course-file-actions">
    <button className="ghost-btn" type="button" disabled={!!busy||cooling} onClick={()=>void act('download')}>下载原件</button>
    {attachment.preview_available?<button className="primary-btn compact" type="button" disabled={!!busy||cooling} onClick={()=>void act('preview')}>预览附件</button>:<span className="course-file-note">{attachment.format==='pptx'?'PPTX 暂未提供作者配套预览，仅提供原件下载。':attachment.format==='mp4'?'视频超过 64 MiB 预览上限，仅提供原件下载。':'此附件仅提供原件下载。'}</span>}
    {busy?<><span role="status">{busy==='preview'?'正在核对并读取预览…':'等待保存选择或正在核对原件…'}</span><button className="ghost-btn" type="button" onClick={cancel}>取消操作</button></>:null}
   </div>}
   {attachment.preview?.source==='author_provided'&&!preview?<p className="course-file-note">作者提供的配套预览，不是 PPTX 自动转换。</p>:null}
   {error?<p className="course-file-error" role="alert">{error}</p>:null}{message?<p className="course-file-note" role="status">{message}</p>:null}
   {preview?<section className="course-file-preview" aria-label="附件预览">
    <div className="course-file-actions"><b>{preview.source==='author_provided'?'作者提供的配套预览':'实际附件预览'}</b><button className="ghost-btn" type="button" onClick={closePreview}>关闭预览</button></div>
    {preview.format==='pdf'?<><p className="course-file-note">实际 PDF 字节已核对。下方尝试使用受限浏览器查看器；如果无法显示，请下载原件（PPTX 配套 PDF 不是原 PPTX）。不代表已进行恶意内容检测。</p><iframe title="实际 PDF 课件预览" sandbox="" referrerPolicy="no-referrer" src={preview.url} className="course-file-pdf" onError={()=>setError('内置 PDF 查看器无法显示，请下载原件。')}/></>:
    preview.format==='mp4'?<video src={preview.url} aria-label="课件视频预览" controls preload="metadata" playsInline disablePictureInPicture disableRemotePlayback controlsList="nodownload noremoteplayback" onError={()=>setError('设备无法播放此视频，请下载原件。')}/>:
    <img src={preview.url} alt={asset.title||'课件预览图片'} onError={()=>setError('设备无法显示此图片，请下载原件。')}/>}
   </section>:null}
 </div>;
}
export default function CourseAssetFiles({asset,session,meetingId=null}){
 const flags=courseFileFlags(asset);
 if(flags.managed_unavailable)return <div className="course-file-box" data-testid="course-attachment" data-asset-id={asset?.id}><p className="course-file-note">附件暂不可用，请联系课程管理员检查资源。</p></div>;
 if(!flags.attachment)return flags.legacy_path_present?<div className="course-file-box" data-testid="course-attachment" data-asset-id={asset?.id}><p className="course-file-note">历史文件尚未迁移，不能预览或下载。请联系课程管理员上传实际文件。</p></div>:null;
 return <ManagedFile key={courseAssetIdentity(asset,session,meetingId)} attachment={flags.attachment} asset={asset} session={session} meetingId={meetingId}/>;
}
