import React,{useEffect,useRef,useState} from 'react';
import {k} from '../cloud.js';
import {prepareVisionImage} from '../vision-image.mjs';
import './AsrTool.css';
const MODES={image_to_image:'图生图',first_frame:'图片作首帧生视频',reference_image:'参考图生视频'};
const unwrap=r=>{if(!r?.ok)throw Object.assign(Error(r?.error?.message||'参考生成服务未完成。'),{code:r?.error?.code});return r.data;};
const requestId=()=> 'reference-'+Array.from(crypto.getRandomValues(new Uint8Array(20)),x=>x.toString(16).padStart(2,'0')).join('');
export default function ReferenceMediaTool({session,projectId,expectedGeneration,projectTitle,onClose,onSaved}){
 const env={projectId,expectedEpoch:session?.epoch,expectedGeneration};
 const [models,setModels]=useState([]),[loading,setLoading]=useState(true),[mode,setMode]=useState(''),[prompt,setPrompt]=useState(''),[selected,setSelected]=useState(null),[confirmed,setConfirmed]=useState(false),[preparing,setPreparing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState(null),[saved,setSaved]=useState(null);
 const alive=useRef(true),selection=useRef(0),locked=useRef(false),receiptRef=useRef(null),requestRef=useRef(null);
 const binding=models.find(x=>x.modes.includes(mode)),kind=binding?.id==='kaka-image'?'image':'video';
 const cardReady=!!binding&&!!selected&&!loading&&!preparing&&confirmed&&prompt.trim();
 async function refresh(){
  setLoading(true);setConfirmed(false);setError('');setModels([]);
  try{const data=unwrap(await k.referenceMedia.config(env));if(!alive.current)return;const list=Array.isArray(data)?data:[];setModels(list);setMode(old=>list.some(x=>x.modes.includes(old))?old:list[0]?.modes[0]||'');if(!list.length)setError('机构尚未开通已核实支持参考图的真实模型，不能使用此功能，也不会切换其他模型。');}
  catch(e){if(alive.current)setError(e.message);}
  finally{if(alive.current)setLoading(false);}
 }
 useEffect(()=>{alive.current=true;void refresh();return()=>{alive.current=false;selection.current++;const receipt=receiptRef.current;if(receipt)void k.referenceMedia.discard({...env,receiptId:receipt});};},[]);
 async function pick(e){
  const f=e.target.files?.length===1?e.target.files[0]:null;e.target.value='';const seq=++selection.current;setSelected(null);setConfirmed(false);setError('');setPreparing(!!f);
  if(!f)return;
  try{
   const img=await prepareVisionImage(f,{active:()=>alive.current&&selection.current===seq});
   const raw=Uint8Array.from(atob(img.dataUri.split(',')[1]),c=>c.charCodeAt(0)),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),x=>x.toString(16).padStart(2,'0')).join('');
   if(alive.current&&selection.current===seq)setSelected({...img,digest});
  }catch(e){if(alive.current&&selection.current===seq)setError(e.message);}
  finally{if(alive.current&&selection.current===seq)setPreparing(false);}
 }
 async function invoke(action){
  if(locked.current||!alive.current)return;
  if(action==='generate'&&!cardReady)return;
  if(action!=='generate'&&!receiptRef.current)return;
  locked.current=true;setBusy(true);setError('');
  try{
   let value;
   if(action==='generate'){
    // A new request is always a fresh explicit confirmation; ambiguous
    // failures never submit automatically and show the actual receipt ID.
    const id=requestId();requestRef.current=id;setConfirmed(false);setSaved(null);
    value=unwrap(await k.referenceMedia.generate({...env,kind,expectedImageHash:selected.digest,input:{confirmed:true,request_id:id,mode,prompt:prompt.trim(),image_data_uri:selected.dataUri,expected_provider:binding.provider,expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version,expected_points:binding.price_per_call}}));
   }else value=unwrap(await k.referenceMedia[action]({...env,receiptId:receiptRef.current}));
   if(!alive.current)return;
   if(action==='save'){setSaved(value);onSaved?.(value);return;}
   receiptRef.current=value.receiptId;setResult(value);
  }catch(e){if(alive.current){setError(e.message+(action==='generate'?' 请先核对实际用量记录；不会自动重试。请求编号：'+(requestRef.current||'未提交'):''));if(action==='generate'&&['reference_model_changed','model_not_configured'].includes(e.code))await refresh();}}
  finally{locked.current=false;if(alive.current)setBusy(false);}
 }
 const pending=result?.kind==='video'&&!['succeeded','failed','expired'].includes(result.status);
 return <div className="km-modal-overlay" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy&&!pending)onClose();}}><section className="km-media-modal asr-modal" role="dialog" aria-modal="true" aria-label="参考图创作" data-testid="reference-media-tool">
 <header className="asr-head"><div><h3>参考图创作</h3><p>{projectTitle||'当前作品'} · 仅明确选择的参考图会发送</p></div><button type="button" className="km-icon-btn" disabled={busy} aria-label="关闭参考图创作" onClick={()=>{if(!pending||window.confirm('视频任务已提交。关闭会丢失当前工具的查询入口，不会撤回真实任务或自动退款。确认关闭？'))onClose();}}>×</button></header>
 <div className="asr-binding"><div><small>核对真实供应商与计费</small>{binding?<><b>{binding.provider_label} · {binding.upstream_model}</b><span>{binding.provider_host}</span><span>预计 {binding.price_per_call} 机构积分/次</span></>:<b>{loading?'正在核对…':'暂不可用'}</b>}</div><button className="asr-secondary" type="button" disabled={busy||pending||loading} onClick={refresh}>刷新模型</button></div>
 <div className="asr-privacy"><div><b>参考图使用须知</b><p>仅上传单张本地选择、重编码且预览核对的图像。请勿上传未经授权的肖像、未成年人影像、隐私或受版权限制的素材。真人脸部照片不用于本工具。不同参考方式并不承诺精确复刻。</p><p>当前仅正常教师/机构管理员可用；学生参考图用途尚未接入审核，不发送、不计费。</p></div></div>
 <label>参考生成方式<select aria-label="参考生成方式" value={mode} disabled={busy||pending||loading||!!result} onChange={e=>{setMode(e.target.value);setConfirmed(false);}}>{models.flatMap(m=>m.modes.map(x=><option key={x} value={x}>{MODES[x]}</option>))}</select></label>
 {mode==='first_frame'&&<small>参考图作为指定首帧；模型决定后续运动。</small>}{mode==='reference_image'&&<small>用参考图作为画面内容依据，不要求首帧与原图完全相同。</small>}
 <label>选择一张本地参考图片<input type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" disabled={!binding||busy||pending||!!result} onChange={pick}/></label>
 {preparing&&<p>正在本机重编码图片，未上传…</p>}
 {selected&&<div className="asr-preview"><img className="km-media-image" alt="实际待发送的重编码参考图" src={selected.dataUri}/><small>{selected.width} × {selected.height} · {(selected.bytes/1024).toFixed(1)} KiB · PNG</small></div>}
 <label>生成说明<textarea className="km-media-prompt" aria-label="参考生成说明" rows={3} maxLength={2000} value={prompt} disabled={busy||pending||!!result} onChange={e=>{setPrompt(e.target.value);setConfirmed(false);}}/></label>
 <label className="asr-confirm"><input type="checkbox" checked={confirmed} disabled={!binding||!selected||busy||pending||!!result} onChange={e=>setConfirmed(e.target.checked)}/><span>我有权使用上面图片并明确同意将其与说明发送给所示真实服务商，不含未经授权肖像、未成年人或隐私信息，接受显示的预计积分。</span></label>
 {error&&<p className="asr-error" role="alert">{error}</p>}
 {!result&&<button type="button" className="km-btn" disabled={!cardReady||busy} onClick={()=>invoke('generate')}>{busy?'实际供应商处理中…':'确认生成'}</button>}
 {result&&<section className="asr-result" aria-label="实际参考生成结果">
 <b>{result.status==='succeeded'?'真实生成完成':result.refunded?'任务未成功，平台积分已退回':'真实视频任务已受理'}</b><p>{result.provider_label} · {result.model} · {result.points} 积分{result.taskId?' · 任务 '+result.taskId:''}</p>
 {result.preview&&<img className="km-media-image" src={result.preview} alt="真实模型生成的图片"/>}
 {pending&&<button className="asr-secondary" type="button" disabled={busy} onClick={()=>invoke('poll')}>查询真实视频状态</button>}
 {result.canSave&&!saved&&<button className="km-btn" type="button" disabled={busy} onClick={()=>invoke('save')}>{busy?'保存中…':'确认保存到当前作品'}</button>}
 {saved&&<><p>已保存：{saved.path}；没有自动同步或发布。</p>{result.kind==='video'&&<video className="km-media-video" src={'kaka://'+projectId+'/'+saved.path} controls preload="metadata"/>}</>}
 </section>}
 </section></div>;
}
