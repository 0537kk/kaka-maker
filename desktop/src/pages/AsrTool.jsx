import { brand } from '../brand.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import {prepareLocalSpeech} from '../local-speech.mjs';
import LocalSpeechRecorder from './LocalSpeechRecorder.jsx';
import './AsrTool.css';
import {useStudentInputMediaReview,StudentInputMediaReview} from './StudentInputMediaReview.jsx';

const PROVIDER='openai-compatible-asr',PATH='/api/org/ai/asr-transcribe',HASH=/^[a-f0-9]{64}$/;
const plain=v=>typeof v==='string'&&v.trim()&&v.length<=120&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v);
const upstream=v=>typeof v==='string'&&v.length<=128&&/^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/.test(v);
function bindingOf(v){
 if(!v||v.id!=='kaka-asr'||v.modality!=='asr'||v.provider!==PROVIDER||v.demo===true||!plain(v.provider_label)||
    typeof v.provider_host!=='string'||v.provider_host.length>255||!/^(?:\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.test(v.provider_host)||
    !upstream(v.upstream_model)||typeof v.binding_version!=='string'||!HASH.test(v.binding_version)||!Number.isSafeInteger(v.price_per_minute)||v.price_per_minute<1||v.price_per_minute>1_000_000||
    v.transcribe_path!==PATH||v.meeting_transcribe_path!==PATH+'/meetings/{meetingId}')return null;
 return {provider:v.provider,provider_label:v.provider_label,provider_host:v.provider_host,upstream_model:v.upstream_model,binding_version:v.binding_version,price_per_minute:v.price_per_minute};
}
const pointsFor=(binding,audio)=>Math.max(1,Math.ceil(binding.price_per_minute*audio.sampleCount/960000));
function unwrap(r){
 if(!r?.ok)throw Object.assign(Error(typeof r?.error==='string'?r.error:r?.error?.message||'语音转写请求未能完成。'),{code:r?.error?.code||r?.code,status:r?.status});
 return r.data;
}
function verifiedResult(data,model,clip,id){
 if(!data||data.model!=='kaka-asr'||data.provider!==model.provider||data.upstream_model!==model.upstream_model||data.request_id!==id||
    typeof data.text!=='string'||!data.text.trim()||data.text.length>20000||data.usage?.duration_ms!==clip.durationMs||data.usage?.points!==pointsFor(model,clip))
   throw Error('服务器没有返回可核对的实际语音结果或用量，请检查机构记录。');
 return {text:data.text,provider:model.provider_label,host:model.provider_host,model:model.upstream_model,points:data.usage.points,durationMs:data.usage.duration_ms};
}
function requestId(){
 const c=globalThis.crypto;
 if(!c?.getRandomValues)throw Error('当前环境无法创建安全请求编号。');
 return 'asr-'+Array.from(c.getRandomValues(new Uint8Array(20)),b=>b.toString(16).padStart(2,'0')).join('');
}
const msg=e=>e?.message||'语音转写未完成。';

export default function AsrTool({session,projectId,expectedGeneration,projectTitle,canInsert,notify,onInsertDraft,onClose}){
 const env={projectId,expectedEpoch:session?.epoch,expectedGeneration};
 const [binding,setBinding]=useState(null),[loading,setLoading]=useState(true),[bindingError,setBindingError]=useState('');
 const [recording,setRecording]=useState(false);
 const [audio,setAudio]=useState(null),[preparing,setPreparing]=useState(false),[audioError,setAudioError]=useState('');
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[result,setResult]=useState(null),[error,setError]=useState('');
 const alive=useRef(true),selectionSeq=useRef(0),bindingSeq=useRef(0),requestLock=useRef(false);
 const student=session?.user?.role==='student';
 const review=useStudentInputMediaReview({student,env,operation:'asr_input',mediaKey:audio?.audioHash??null,expectedAudioHash:audio?.audioHash,
  buildInput:()=>({confirmed:true,audio_data_uri:audio.audioDataUri,request_id:requestId(),expected_provider:binding.provider,expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version})});
 useEffect(()=>{setConfirmed(false);},[review.record?.id,review.record?.status]);
 async function loadBinding(){
   const seq=++bindingSeq.current;
   setLoading(true);setBinding(null);setConfirmed(false);setBindingError('');setResult(null);
   try{
     const r=unwrap(await k.asr.config(env));
     if(!alive.current||seq!==bindingSeq.current)return;
     const actual=bindingOf(r?.asr_model);setBinding(actual);
     if(!actual)setBindingError('当前机构尚未开通可用的语音转写服务，请联系老师或管理员。不会回退到其他服务。');
   }catch(e){if(alive.current&&seq===bindingSeq.current)setBindingError('无法确认语音转写服务：'+msg(e));}
   finally{if(alive.current&&seq===bindingSeq.current)setLoading(false);}
 }
 useEffect(()=>{alive.current=true;void loadBinding();return()=>{alive.current=false;selectionSeq.current++;bindingSeq.current++;};},[]);
 async function selectAudio(e){
   if(requestLock.current||recording||review.active||review.busy)return;
   const file=e.currentTarget.files?.length===1?e.currentTarget.files[0]:null,seq=++selectionSeq.current;
   e.currentTarget.value='';setAudio(null);setConfirmed(false);setResult(null);setError('');setAudioError('');
   if(!file){setPreparing(false);return;}
   setPreparing(true);const active=()=>alive.current&&seq===selectionSeq.current&&!requestLock.current;
   try{const prepared=await prepareLocalSpeech(file,{active});if(active())setAudio(prepared);}
   catch(error){if(active())setAudioError(msg(error));}
   finally{if(active())setPreparing(false);}
 }
 function removeAudio(){if(requestLock.current||review.active||review.busy)return;selectionSeq.current++;setAudio(null);setPreparing(false);setAudioError('');setConfirmed(false);setResult(null);setError('');}
 function close(){
   if(requestLock.current&&!window.confirm('语音请求正在处理。关闭只会丢弃本机结果；如果已发送，无法撤回音频或保证退还积分。仍要关闭吗？'))return;
   alive.current=false;selectionSeq.current++;bindingSeq.current++;setAudio(null);setResult(null);onClose?.();
 }
 async function submit(e){
   e.preventDefault();
   if(!alive.current||requestLock.current||!confirmed||!binding||!audio||loading||preparing||recording||!Number.isSafeInteger(env.expectedEpoch)||!Number.isSafeInteger(expectedGeneration)||student&&(!review.approved||!(Date.parse(review.record?.expires_at)>Date.now())))return;
   const model=binding,clip=audio;
   requestLock.current=true;setBusy(true);setConfirmed(false);setResult(null);setError('');
   try{
     const id=requestId();
     const data=unwrap(await k.asr.transcribe({...env,expectedAudioHash:clip.audioHash,
       expectedQuote:{provider_host:model.provider_host,provider_label:model.provider_label,price_per_minute:model.price_per_minute,estimated_points:pointsFor(model,clip)},
       input:{confirmed:true,audio_data_uri:clip.audioDataUri,request_id:id,expected_provider:model.provider,expected_upstream_model:model.upstream_model,expected_binding_version:model.binding_version,...(student?{review_id:review.record.id}:{})}}));
     if(!alive.current)return;
     if(student)review.markConsumed();setResult(verifiedResult(data,model,clip,id));
     notify?.('语音转写完成，可以复制或手动追加到草稿。','success');
   }catch(e){
     if(!alive.current)return;
     const uncertain=['network_error','asr_in_progress','asr_already_processed','asr_request_finished','invalid_asr_response'].includes(e?.code);
     setError(msg(e)+(uncertain?'。请先检查实际请求和积分明细，不会自动重试。再次明确确认会产生新请求编号，可能产生新的费用。':''));
     if(student)void review.refresh();if(['asr_model_changed','asr_quote_changed','model_not_configured'].includes(e?.code))await loadBinding();
   }finally{requestLock.current=false;if(alive.current)setBusy(false);}
 }
 async function copy(){
   if(!alive.current||!result)return;
   try{await navigator.clipboard.writeText(result.text);if(alive.current)notify?.(`已复制转写文字，没有发送给${brand.persona}。`,'success');}
   catch{if(alive.current)setError('剪贴板不可用，请手动选择并复制转写结果。');}
 }
 const ready=Boolean(binding&&!loading&&!bindingError);
 const duration=audio?audio.durationMs/1000:0;
 return <div className="km-modal-overlay asr-overlay" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)close();}}>
 <section className="km-media-modal asr-modal" role="dialog" aria-modal="true" aria-label="语音转文字" data-testid="asr-tool">
  <header className="asr-head"><span className="asr-icon"><Icon name="audio" size={22}/></span><div><h3>语音转文字</h3><p>独立语音转写 · {projectTitle||'当前作品'} · 不会调用{brand.persona}或自动写入项目。</p></div><button type="button" className="km-icon-btn" aria-label="关闭语音转文字" onClick={close}>×</button></header>
  <section className="asr-binding" aria-label="语音转写服务">
   <div><small>实际语音服务</small>{ready?<><b>{binding.provider_label}</b><span>{binding.provider_host}</span><span>模型：{binding.upstream_model}</span><small>计费：{binding.price_per_minute} 积分/分钟（按音频采样时长进位，最低 1 积分）</small></>:<b>{loading?'正在核对服务…':'当前不可用'}</b>}</div>
   <button type="button" className="asr-secondary" disabled={loading||busy} onClick={()=>void loadBinding()}><Icon name="refresh" size={14}/>刷新服务</button>
  </section>
  {bindingError&&<p className="asr-error" role="alert">{bindingError}</p>}
  <div className="asr-privacy"><Icon name="shield" size={20}/><div><b>只有你明确选择的语音才会被发送</b><p>不会自动开启麦克风、扫描项目或上传其他文件。可以主动录制本机麦克风，或选择本地 WAV/MP3。请仅选择你有权使用并获必要外发授权的语音。不要上传未经授权的未成年人或他人声音、姓名、地址、身份、私密谈话等内容。</p><p>语音仅在本机重编码为 16 kHz 单声道 PCM16 WAV，移除原始文件名与元数据；语音说出的隐私内容不会自动消除。下面的可播放预览就是将要发送的音频。</p></div></div>
  <form className="asr-form" onSubmit={submit}>
   <label>选择本地 WAV 或 MP3 语音<input type="file" accept=".wav,.mp3,audio/wav,audio/x-wav,audio/mpeg" aria-label="选择本地 WAV 语音" disabled={!ready||busy||recording||review.active||review.busy} onChange={selectAudio}/><small>PCM16 WAV（单/双声道，8–48 kHz）或标准 MP3；1–60 秒，原文件 ≤16 MiB。其他格式请先在本机另存为 PCM WAV。</small></label>
   <LocalSpeechRecorder env={env} disabled={!ready||busy||preparing||review.active||review.busy} onStart={removeAudio} onActiveChange={setRecording} onPrepared={clip=>{setAudio(clip);setConfirmed(false);setAudioError('');}} onError={setAudioError}/>
   {preparing&&<p className="asr-loading" role="status">正在本机核对并重编码音频…（未上传）</p>}
   {audioError&&<p className="asr-error" role="alert">{audioError}</p>}
   {audio?<div className="asr-preview" data-testid="asr-local-preview"><div className="asr-preview-title"><b>实际发包语音（本地预览）</b><button type="button" className="asr-secondary" disabled={busy||recording||review.active||review.busy} onClick={removeAudio}>移除音频</button></div><audio aria-label="本地重编码语音预览" controls preload="metadata" src={audio.audioDataUri}/><small>{duration.toFixed(2)} 秒 · {(duration/60).toFixed(4)} 分钟 · {(audio.bytes/1024).toFixed(1)} KiB · PCM16 mono 16 kHz</small>{ready&&<div className="asr-quote"><span>服务商：{binding.provider_label}</span><b>预计 {pointsFor(binding,audio)} 积分</b></div>}</div>:<div className="asr-empty"><Icon name="audio" size={30}/><span>尚未选择语音，不会上传任何文件。</span></div>}
   {student&&<StudentInputMediaReview review={review} ready={Boolean(ready&&audio&&!busy&&!preparing&&!recording)} noun="语音"/>}
   <label className="asr-confirm"><input type="checkbox" aria-label="确认仅共享选中的语音" checked={confirmed} disabled={!ready||!audio||preparing||recording||busy||student&&!review.approved} onChange={e=>setConfirmed(e.target.checked)}/><span>我确认已获所选语音及其中说话人的使用与外发授权，不包含未经授权的未成年人或他人语音及个人隐私；仅将上面的重编码语音发送给已核对的 {ready?binding.provider_label:'服务商'}（{ready?binding.provider_host:'待确认'}），并同意上面显示的预计机构积分。</span></label>
   {error&&<p className="asr-error" role="alert">{error}</p>}
   <div className="asr-actions"><button type="button" className="asr-secondary" onClick={close}>{busy?'关闭并丢弃等待结果':result?'关闭并丢弃':'取消'}</button><button type="submit" className="km-btn asr-submit" aria-label="确认转写" disabled={!ready||!audio||preparing||recording||!confirmed||busy||student&&!review.approved}>{busy?'正在转写…':'确认转写'}</button></div>
  </form>
  {busy&&<p className="asr-muted" role="status">正在核对并处理已确认的语音；不会自动重试。若已发送，关闭不能撤回音频或保证退还积分。</p>}
  {result&&<section className="asr-result" aria-label="语音转写结果" data-testid="asr-transcript"><div className="asr-result-head"><div><small>实际转写 · {result.provider}</small><b>{result.model}</b></div><span>本次 {result.points} 积分</span></div><p className="asr-muted">实际时长 {(result.durationMs/1000).toFixed(2)} 秒 · {result.host}</p><pre>{result.text}</pre><p className="asr-muted">转写可能存在错字，请核对。内容只显示为文字，不会执行、打开链接、自动发送给{brand.persona}或写入作品文件。</p><div className="asr-actions"><button type="button" className="asr-secondary" onClick={copy}><Icon name="copy" size={14}/>复制转写文字</button>{canInsert&&<button type="button" className="asr-secondary" onClick={()=>{if(alive.current)onInsertDraft?.(result.text);}}>追加到草稿（不发送）</button>}</div></section>}
 </section>
 </div>;
}
