import React,{useEffect,useRef,useState} from 'react';
import {k} from '../cloud.js';
import {createLocalRecorder} from '../local-recorder.mjs';
const workletUrl=()=>new URL('./local-speech-processor.js',document.baseURI).href;
export default function LocalSpeechRecorder({env,disabled,onStart,onActiveChange,onPrepared,onError}){
 const current=useRef(null),alive=useRef(true);
 const [state,setState]=useState('idle'),[seconds,setSeconds]=useState(0);
 function update(next){if(alive.current){setState(next);onActiveChange?.(next!=='idle');}}
 function cancel(){
  const r=current.current;current.current=null;
  if(r){r.cancelled=true;r.controller?.cancel();if(r.issued)void k.mic?.end({recordId:r.id});}
  update('idle');
 }
 useEffect(()=>{
  alive.current=true;
  const off=k?.mic?.onStopped?.(({recordId})=>{
   const r=current.current;if(r?.id===recordId&&!r.released)cancel();
  });
  return()=>{alive.current=false;const r=current.current;current.current=null;if(r){r.cancelled=true;r.controller?.cancel();if(r.issued)void k.mic?.end({recordId:r.id});}off?.();};
 },[]);
 function start(){
  if(disabled||current.current||!k?.mic?.begin||!k?.mic?.end)return;
  if(!navigator.mediaDevices?.getUserMedia){onError?.('本机无法使用麦克风，请选择 WAV 或 MP3 文件。');return;}
  const id='mic-'+Array.from(crypto.getRandomValues(new Uint8Array(20)),x=>x.toString(16).padStart(2,'0')).join('');
  const r={id,issued:false,released:false,cancelled:false};current.current=r;
  const isCurrent=()=>alive.current&&current.current===r&&!r.cancelled;
  onStart?.();setSeconds(0);update('starting');
  try{
   r.controller=createLocalRecorder({moduleUrl:workletUrl(),
    acquire:async()=>{
     const grant=await k.mic.begin({...env,recordId:id});
     if(!grant?.ok)throw Error(grant?.error?.message||'未获得当前作品的录音授权。');
     r.issued=true;
     if(!isCurrent()){r.released=true;void k.mic.end({recordId:id});throw Error('已取消录音。');}
     return navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true},video:false});
    },
    onReady:()=>{if(isCurrent())update('recording');},
    onProgress:v=>{if(isCurrent())setSeconds(Math.floor(v));},
    onRelease:()=>{r.released=true;if(r.issued)void k.mic.end({recordId:id});if(isCurrent())update('preparing');},
    onEnd:clip=>{if(isCurrent()){current.current=null;update('idle');onPrepared?.(clip);}},
    onError:error=>{if(isCurrent()){current.current=null;update('idle');onError?.(error.message);}}
   });
  }catch(e){current.current=null;update('idle');onError?.(e.message);}
 }
 if(!k?.mic?.begin)return null;
 return <div className="asr-preview" aria-label="本机麦克风录音">
  <div className="asr-preview-title"><b>麦克风录音（仅本机）</b><span>{state==='recording'?seconds+' / 60 秒':state==='starting'?'等待麦克风授权…':state==='preparing'?'正在重编码…':'未录音'}</span></div>
  <small>仅在你点击后开启麦克风，录音最多60秒；停止后先听预览，未明确确认不会外发。</small>
  {state==='idle'?<button type="button" className="asr-secondary" disabled={disabled} onClick={start}>开始录音</button>:<div className="asr-actions"><button type="button" className="asr-secondary" disabled={state!=='recording'} onClick={()=>void current.current?.controller.stop()}>停止录音</button><button type="button" className="asr-secondary" onClick={cancel}>取消录音并丢弃</button></div>}
 </div>;
}
