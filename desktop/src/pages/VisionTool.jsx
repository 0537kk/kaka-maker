import { brand } from '../brand.mjs';
import {isCustomProvider} from '../model-provider.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import {requestWorkspaceCloud} from '../classroom-work.mjs';
import {prepareVisionImage} from '../vision-image.mjs';
import './VisionTool.css';
import {useStudentInputMediaReview,StudentInputMediaReview} from './StudentInputMediaReview.jsx';

const API='/api/org/ai/vision-analyze',CONFIG='/api/org/ai/runtime-config';
const LABELS={doubao:'豆包',deepseek:'DeepSeek'};
const validUpstream=v=>typeof v==='string'&&v.length<=128&&/^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/.test(v);
function bindingOf(raw){
 if(!raw||!['kaka-chat','kaka-vision'].includes(raw.id)||raw.modality!=='vision'||raw.demo!==false||!(Object.hasOwn(LABELS,raw.provider)||isCustomProvider(raw.provider))||!validUpstream(raw.upstream_model)||
 raw.analyze_path!==API||raw.meeting_analyze_path!==API+'/meetings/:meetingId'||typeof raw.binding_version!=='string'||!(/^[a-f0-9]{64}$/).test(raw.binding_version))return null;
 return {id:raw.id,provider:raw.provider,providerLabel:LABELS[raw.provider]||raw.provider,upstreamModel:raw.upstream_model,bindingVersion:raw.binding_version};
}
function normalizeResult(reply,binding){
 const d=reply?.data;
 if(!d||d.model!==binding.id||d.provider!==binding.provider||d.upstream_model!==binding.upstreamModel||typeof d.text!=='string'||!d.text.trim()||
 !d.usage||typeof d.usage.points!=='number'||!Number.isFinite(d.usage.points)||d.usage.points<0)throw Error('服务器未返回可核对的图片理解结果，请检查服务记录。');
 const tokens=v=>Number.isSafeInteger(v)&&v>=0?v:null;
 return {text:d.text.slice(0,40000),truncated:d.text.length>40000,providerLabel:binding.providerLabel,upstreamModel:binding.upstreamModel,points:d.usage.points,inputTokens:tokens(d.usage.input_tokens),outputTokens:tokens(d.usage.output_tokens)};
}
const message=e=>e?.message||'请求暂未完成，请稍后确认。';

export default function VisionTool({session,projectId,expectedGeneration,projectTitle,initialQuestion,notify,onClose}){
 const [binding,setBinding]=useState(null),[loading,setLoading]=useState(true),[bindingError,setBindingError]=useState('');
 const [image,setImage]=useState(null),[preparing,setPreparing]=useState(false),[imageError,setImageError]=useState('');
 const [question,setQuestion]=useState(initialQuestion||''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[result,setResult]=useState(null),[error,setError]=useState('');
 const alive=useRef(true),selectionSeq=useRef(0),bindingSeq=useRef(0),requestLock=useRef(false);
 const epoch=session?.epoch;
 const student=session?.user?.role==='student';
 const env={projectId,expectedEpoch:epoch,expectedGeneration};
 const review=useStudentInputMediaReview({student,env,operation:'vision_input',mediaKey:image&&question.trim()?image.dataUri+'|'+question.trim():null,
  buildInput:()=>({confirmed:true,question:question.trim(),image_data_uri:image.dataUri,expected_provider:binding.provider,expected_upstream_model:binding.upstreamModel,expected_binding_version:binding.bindingVersion})});
 useEffect(()=>{setConfirmed(false);},[review.record?.status,review.record?.id]);
 const request=(path,opts={})=>requestWorkspaceCloud(k,path,{...opts,expectedEpoch:epoch,...(opts.projectId?{expectedGeneration}:{})});
 async function loadBinding(){
   const seq=++bindingSeq.current;
   setLoading(true);setBinding(null);setConfirmed(false);setBindingError('');
   try{
     const r=await request(CONFIG);
     if(!alive.current||seq!==bindingSeq.current)return;
     const b=bindingOf(r?.data?.vision_model);
     setBinding(b);
     if(!b)setBindingError('机构暂未启用可用的图片理解模型，请联系老师或管理员。');
   }catch(e){if(alive.current&&seq===bindingSeq.current)setBindingError('无法确认图片理解服务：'+message(e));}
   finally{if(alive.current&&seq===bindingSeq.current)setLoading(false);}
 }
 useEffect(()=>{
   alive.current=true;void loadBinding();
   return()=>{alive.current=false;selectionSeq.current++;bindingSeq.current++;};
 },[]);
 async function selectImage(event){
   if(requestLock.current)return;
   const seq=++selectionSeq.current,files=event.currentTarget.files;
   const file=files?.length===1?files[0]:null;
   setConfirmed(false);setResult(null);setError('');setImage(null);setImageError('');
   event.currentTarget.value=''; // selecting the same local file again is allowed
   if(!file){setPreparing(false);setImageError('请明确选择一张本地图片。');return;}
   setPreparing(true);
   const active=()=>alive.current&&seq===selectionSeq.current&&!requestLock.current;
   try{const prepared=await prepareVisionImage(file,{active});if(active())setImage(prepared);}
   catch(e){if(active())setImageError(message(e));}
   finally{if(active())setPreparing(false);}
 }
 function removeImage(){
   if(requestLock.current)return;
   selectionSeq.current++;setImage(null);setPreparing(false);setImageError('');setConfirmed(false);setResult(null);setError('');
 }
 function close(){
   if(requestLock.current&&!window.confirm('分析请求已发送。现在关闭只会丢弃本机结果，不能撤回该请求或保证退还积分。仍要关闭吗？'))return;
   alive.current=false;selectionSeq.current++;bindingSeq.current++;onClose?.();
 }
 async function submit(e){
   e.preventDefault();
   if(!alive.current||requestLock.current||!confirmed||!binding||!image||preparing||!question.trim()||question.length>2000||!Number.isSafeInteger(epoch)||!projectId||student&&(!review.approved||!(Date.parse(review.record?.expires_at)>Date.now())))return;
   const approved=binding,chosen=image,prompt=question.trim();
   requestLock.current=true;setBusy(true);setConfirmed(false);setResult(null);setError('');
   try{
     const response=await request(API,{method:'POST',projectId,body:{
       confirmed:true,question:prompt,image_data_uri:chosen.dataUri,
       expected_provider:approved.provider,expected_upstream_model:approved.upstreamModel,expected_binding_version:approved.bindingVersion,...(student?{review_id:review.record.id}:{})
     }});
     if(!alive.current)return;
     const parsed=normalizeResult(response,approved);
     if(student)review.markConsumed();setResult(parsed);notify?.('图片理解完成，可以手动复制文字结果。','success');
   }catch(e){
     if(!alive.current)return;
     setError(message(e)+(e?.code==='network_error'?'。请求状态可能未知，请核对积分记录，不要盲目重复提交。':''));
     if(student)void review.refresh();if(['vision_model_changed','model_not_configured'].includes(e?.code))await loadBinding();
   }finally{if(alive.current){requestLock.current=false;setBusy(false);}}
 }
 async function copyResult(){
   if(!result)return;
   try{await navigator.clipboard.writeText(result.text);if(alive.current)notify?.(`已复制文字结果，不会发送给${brand.persona}。`,'success');}
   catch{if(alive.current)setError('无法访问剪贴板，请手动选择并复制结果。');}
 }
 const ready=Boolean(!loading&&binding&&!bindingError);
 return <div className="km-modal-overlay vision-overlay" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)close();}}>
  <section className="km-media-modal vision-modal" role="dialog" aria-modal="true" aria-label="图片理解" data-testid="vision-tool">
   <header className="vision-head"><span className="vision-icon"><Icon name="image" size={22}/></span><div><h3>看看这张图片</h3><p>图片附件 · {projectTitle||'当前作品'} · 只发送你确认的这张图和问题。</p></div><button type="button" className="km-icon-btn" aria-label="关闭图片理解" onClick={close}><Icon name="stop" size={14}/></button></header>
   <div className="vision-model" aria-label="图片理解服务商">
    <div><small>图片理解服务</small>{ready?<strong>{binding.providerLabel} · {binding.upstreamModel}</strong>:<strong>{loading?'正在确认服务…':'当前不可用'}</strong>}</div>
    <button className="vision-outline" type="button" disabled={loading||busy} onClick={()=>void loadBinding()}><Icon name="refresh" size={14}/>刷新服务</button>
   </div>
   {bindingError?<p className="vision-notice error" role="alert">{bindingError}</p>:null}
   <div className="vision-privacy"><Icon name="shield" size={20}/><div><b>先保护自己的隐私</b><p>不能上传人脸、姓名、住址、证件、账号、聊天截图等隐私资料；也不要在问题中填写这些信息。仅选择一张你有权使用、没有隐私内容的图片。</p><p>图片先在本机缩放并重新编码成 PNG，移除原始元数据。只有点「确认发送」才会共享下方预览和问题，不会上传原文件或目录。</p></div></div>
   <form className="vision-form" onSubmit={submit}>
    <label className="vision-file-label">选择一张本地图片<input type="file" aria-label="选择一张本地图片" accept="image/png,image/jpeg,image/webp" disabled={!ready||busy||review.active||review.busy} onChange={selectImage}/><small>静态 PNG / JPEG / WebP，原图 ≤ 12 MiB、≤ 1600 万像素。</small></label>
    {preparing?<div className="vision-loading" role="status">正在本地准备安全预览…（未上传）</div>:null}
    {imageError?<p className="vision-notice error" role="alert">{imageError}</p>:null}
    {image?<div className="vision-preview" data-testid="vision-local-preview"><img draggable={false} alt="本地 PNG 发送预览" src={image.dataUri}/><div className="vision-preview-meta"><span>仅发送此预览 · {image.width} × {image.height} · {(image.bytes/1024).toFixed(1)} KiB PNG</span><button type="button" className="vision-outline" disabled={busy||review.active||review.busy} onClick={removeImage}>移除图片</button></div></div>:<div className="vision-preview-empty"><Icon name="image" size={30}/><span>还没有选择图片。预览只在本机生成。</span></div>}
    <label>你想了解什么？<textarea aria-label="图片理解问题" maxLength={2000} rows={4} disabled={busy||review.active||review.busy} value={question} onChange={e=>{setQuestion(e.target.value);setConfirmed(false);setError('');}} placeholder="例如：请解释图里的几何图形，或帮我观察这个作品的配色。"/></label>
    {student&&<StudentInputMediaReview review={review} ready={Boolean(ready&&image&&question.trim()&&!busy&&!preparing)} noun="图片"/>}
    <label className="vision-confirm"><input type="checkbox" aria-label="确认仅共享选中图片" checked={confirmed} disabled={!ready||!image||preparing||!question.trim()||busy||student&&!review.approved} onChange={e=>setConfirmed(e.target.checked)}/><span>我确认仅共享选中的 PNG 预览及问题给{ready?binding.providerLabel:'所选服务商'}，不含人脸或个人隐私资料，并知悉本次会消耗机构 AI 积分{ready?'（按实际用量计费）':''}。</span></label>
    {error?<p className="vision-notice error" role="alert">{error}</p>:null}
    <div className="vision-actions"><button className="vision-outline" type="button" onClick={close}>{busy?'关闭并丢弃等待结果':result?'丢弃并关闭':'取消'}</button><button type="submit" className="km-btn" aria-label="确认发送图片理解" disabled={!ready||!image||preparing||!confirmed||!question.trim()||busy||student&&!review.approved}>{busy?'正在分析…':'确认发送'}</button></div>
   </form>
   {busy?<p className="vision-muted" role="status">已经提交请求；关闭不会撤回已发送的图片或保证退还积分。</p>:null}
   {result?<section className="vision-result" data-testid="vision-result" aria-label="图片理解结果">
     <div className="vision-result-head"><div><small>图片理解结果 · {result.providerLabel}</small><b>{result.upstreamModel}</b></div><span>本次 {result.points} 积分</span></div>
     {result.inputTokens!==null&&result.outputTokens!==null?<p className="vision-muted">输入 {result.inputTokens} / 输出 {result.outputTokens} token</p>:null}
     <pre>{result.text}</pre>{result.truncated?<p className="vision-muted">结果较长，仅显示安全文字预览片段。</p>:null}
     <p className="vision-muted">模型生成的文字可能有误，请独立核对。这里不会执行内容、打开链接、发送给{brand.persona}或写入作品。</p>
     <button type="button" className="vision-outline" onClick={copyResult}><Icon name="copy" size={14}/>复制文字结果</button>
   </section>:null}
  </section>
 </div>;
}
