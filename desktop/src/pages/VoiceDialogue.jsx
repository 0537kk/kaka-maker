import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import LocalSpeechRecorder from './LocalSpeechRecorder.jsx';
import './AsrTool.css';

function unwrap(result){
  if(!result?.ok)throw Error(result?.error?.message||'语音对话未完成。');
  return result.data;
}

export default function VoiceDialogue({session,projectId,expectedGeneration,projectTitle,onClose}){
  const [binding,setBinding]=useState(null),[loading,setLoading]=useState(true);
  const [recording,setRecording]=useState(false),[clip,setClip]=useState(null),[confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[playing,setPlaying]=useState(false);
  const [history,setHistory]=useState([]),[reply,setReply]=useState(null);
  const active=useRef(null),lock=useRef(false),player=useRef(null),preview=useRef(null);
  const points=binding&&clip?Math.max(1,Math.ceil(binding.price_per_minute*clip.sampleCount/960000)):0;
  const total=history.reduce((sum,row)=>sum+row.points,0);
  const limit=history.length>=20;

  function stopAudio(){
    player.current?.pause();
    preview.current?.pause();
  }
  function end(){
    const env=active.current;
    active.current=null;
    stopAudio();
    if(env)void k.voiceDialogue.end(env).catch(()=>{});
  }
  function close(){
    end();
    onClose();
  }
  async function start(){
    end();
    const env={projectId,expectedEpoch:session.epoch,expectedGeneration,dialogId:crypto.randomUUID()};
    active.current=env;
    setLoading(true);setBinding(null);setConfirmed(false);setClip(null);setError('');
    setHistory([]);setReply(null);setPlaying(false);
    try{
      const b=unwrap(await k.voiceDialogue.config(env));
      if(active.current!==env)return;
      if(b?.id!=='kaka-realtime'||!Number.isSafeInteger(b.price_per_minute)||b.price_per_minute<1)
        throw Error('当前机构尚未开通语音对话。');
      setBinding(b);
    }catch(e){if(active.current===env)setError(e.message);}
    finally{if(active.current===env)setLoading(false);}
  }
  useEffect(()=>{
    void start();
    const key=e=>{if(e.key==='Escape')close();};
    window.addEventListener('keydown',key);
    return ()=>{window.removeEventListener('keydown',key);end();};
  },[]);
  useEffect(()=>{
    const audio=player.current;
    if(!reply||!audio)return;
    audio.scrollIntoView({block:'nearest'});
    // A browser may require a new gesture after the server round trip. The
    // native controls remain available for manual playback in that case.
    void audio.play().catch(()=>{});
    return ()=>audio.pause();
  },[reply]);

  function discard(){
    stopAudio();setClip(null);setConfirmed(false);setError('');
  }
  async function sendTurn(){
    const env=active.current;
    if(!env||!binding||!clip||!confirmed||recording||limit||lock.current)return;
    lock.current=true;
    stopAudio();setBusy(true);setConfirmed(false);setError('');
    try{
      const requestId=crypto.randomUUID();
      const result=unwrap(await k.voiceDialogue.turn({...env,requestId,expectedTurn:history.length,confirmed:true,
        audioDataUri:clip.audioDataUri,expectedAudioHash:clip.audioHash,binding,estimatedPoints:points}));
      if(active.current!==env)return;
      if(result?.requestId!==requestId||result.turn!==history.length+1||result.points!==points||result.durationMs!==clip.durationMs||
         typeof result.transcript!=='string'||!result.transcript.trim()||typeof result.audioDataUri!=='string'||!result.audioDataUri.startsWith('data:audio/wav;base64,'))
        throw Error('返回的语音或积分与本次请求不匹配。');
      const {audioDataUri,...row}=result;
      setClip(null);setHistory(old=>[...old,row]);setReply(audioDataUri);
    }catch(e){
      if(active.current===env)setError(e.message+' 未自动重试。再次发送前请先核对积分明细。');
    }finally{lock.current=false;if(active.current===env)setBusy(false);}
  }

  return <div className="km-modal-overlay">
    <section className="km-media-modal asr-modal" role="dialog" aria-modal="true" aria-label="语音对话">
      <header className="asr-head">
        <span className="asr-icon"><Icon name="audio" size={24}/></span>
        <div><h3>语音对话</h3><p>{projectTitle} · 已完成 {history.length} 轮，共 {total} 积分</p></div>
        <button type="button" className="km-icon-btn" aria-label="结束语音对话" onClick={close}>×</button>
      </header>
      {loading?<p role="status" className="asr-loading">正在核对语音服务…</p>:binding&&<>
        <div className="asr-binding">
          <div><b>{binding.provider_label} · {binding.upstream_model}</b>
            <span>{binding.provider_host} · AI 合成音色 {binding.voice}</span>
            <small>按输入时长每分钟 {binding.price_per_minute} 积分，向上取整。</small>
          </div>
          <button className="asr-secondary" disabled={busy||recording} onClick={start}>新对话</button>
        </div>
        {history.length>1&&<details className="voice-earlier">
          <summary>查看前 {history.length-1} 轮回复</summary>
          {history.slice(0,-1).map(row=><p key={row.requestId}>第 {row.turn} 轮 · {row.points} 积分<br/>{row.transcript}</p>)}
        </details>}
        {reply&&<section className="asr-result" aria-label="语音回复">
          <div className="asr-result-head"><b>第 {history.length} 轮 · AI 回复</b>
            <span>本轮 {history.at(-1).points} 积分 · 余额 {history.at(-1).balancePoints}</span>
          </div>
          <pre>{history.at(-1).transcript}</pre>
          <audio key={history.length} controls ref={player} aria-label="播放语音回复" src={reply}
            onPlay={()=>{if(recording||busy){player.current?.pause();return;}preview.current?.pause();setPlaying(true);}}
            onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)}/>
          {playing&&<button className="asr-secondary" onClick={stopAudio}>打断播放</button>}
        </section>}
        <div className="asr-form">
          <p className="asr-muted">每轮先录音，再确认发送。为接续话题，服务端会在内存中暂存最近 4 轮的录音（共最多 120 秒）和回复文字，每轮发给同一服务商。闲置 10 分钟后失效，最多对话 20 轮。请勿录入他人声音或个人隐私。</p>
          {limit?<p role="status">本次已完成 20 轮，请点击「新对话」继续。</p>:
            <LocalSpeechRecorder env={{projectId,expectedEpoch:session.epoch,expectedGeneration}} disabled={busy}
              onStart={discard} onActiveChange={setRecording} onPrepared={setClip} onError={setError}/>}
          {clip&&<>
            <div className="asr-preview">
              <div className="asr-preview-title"><b>本轮录音 · {(clip.durationMs/1000).toFixed(2)} 秒</b>
                <button className="asr-secondary" disabled={busy} onClick={discard}>丢弃录音</button>
              </div>
              <audio controls ref={preview} aria-label="本轮录音预览" src={clip.audioDataUri} onPlay={()=>player.current?.pause()}/>
            </div>
            <label className="asr-confirm">
              <input type="checkbox" aria-label="确认本轮语音和费用" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>
              <span>我已获授权，同意将本轮录音和上述对话内容发送给 {binding.provider_label}，预计 {points} 积分。收到回复后自动播放 AI 合成语音。</span>
            </label>
          </>}
          {busy&&<p className="asr-muted" role="status">等待语音回复… 中止等待后，已发出的录音无法撤回，仍可能计费。</p>}
        </div>
      </>}
      {error&&<p className="asr-error" role="alert">{error}</p>}
      <div className="asr-actions">
        <button className="asr-secondary" onClick={close}>{busy?'中止等待并结束对话':'结束对话'}</button>
        {!loading&&!binding&&<button className="asr-secondary" onClick={start}>刷新服务</button>}
        {binding&&!limit&&<button className="km-btn" disabled={!clip||!confirmed||busy||recording} onClick={sendTurn}>发送本轮语音</button>}
      </div>
    </section>
  </div>;
}
