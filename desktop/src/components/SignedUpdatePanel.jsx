import React,{useEffect,useRef,useState} from 'react';
import {Icon} from './Icons.jsx';
import {k} from '../cloud.js';

const failed={status:'error',signed:false,message:'无法完成可信签名更新检查，请稍后手动重试。'};
function safeArtifact(artifact){
  if(!artifact||typeof artifact.url!=='string'||!Number.isSafeInteger(artifact.bytes)||artifact.bytes<1||
     typeof artifact.sha256!=='string'||!(/^[a-f0-9]{64}$/).test(artifact.sha256))return null;
  try{const u=new URL(artifact.url);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)return null;return artifact;}
  catch{return null;}
}
function isVerified(info){return info?.signed===true&&['current','update_available'].includes(info.status);}
function notExpired(info){const end=Date.parse(info?.expires_at);return Number.isFinite(end)&&Date.now()<end;}
function notes(info){return Array.isArray(info?.notes)?info.notes.filter(n=>typeof n==='string').slice(0,20):[];}

// Mounting the About dialog only reads the bundled, unauthenticated history.
// A single explicit button dispatches the dedicated native signed check.
export default function SignedUpdatePanel(){
  const [info,setInfo]=useState(null),[busy,setBusy]=useState(false),[copyStatus,setCopyStatus]=useState(''),[expired,setExpired]=useState(false);
  const live=useRef(false),operation=useRef(0),pending=useRef(false);
  useEffect(()=>{
    live.current=true;const op=++operation.current;
    Promise.resolve().then(()=>k?.app?.updateInfo?.()).then(r=>{if(live.current&&op===operation.current)setInfo(r||{status:'offline',signed:false,notes:[]});})
      .catch(()=>{if(live.current&&op===operation.current)setInfo({status:'offline',signed:false,notes:[]});});
    return()=>{live.current=false;++operation.current;pending.current=false;};
  },[]);
  useEffect(()=>{
    if(!isVerified(info))return;
    const remaining=Date.parse(info.expires_at)-Date.now();
    if(!Number.isFinite(remaining)||remaining<=0){setExpired(true);return;}
    let timer;
    const schedule=()=>{const left=Date.parse(info.expires_at)-Date.now();if(left<=0){setExpired(true);return;}timer=setTimeout(schedule,Math.min(left+5,2147483647));};
    schedule();return()=>clearTimeout(timer);
  },[info]);
  async function checkUpdate(){
    if(!live.current||pending.current)return;
    pending.current=true;const op=++operation.current;
    setBusy(true);setCopyStatus('');setExpired(false);setInfo(null);
    try{
      const result=typeof k?.app?.checkUpdate==='function'?await k.app.checkUpdate():{status:'not_configured',signed:false,message:'当前桌面版本未提供可信签名更新检查。'};
      if(live.current&&op===operation.current)setInfo(result||failed);
    }catch{if(live.current&&op===operation.current)setInfo(failed);}
    finally{if(live.current&&op===operation.current){pending.current=false;setBusy(false);}}
  }
  const verified=isVerified(info),artifact=verified&&info.status==='update_available'&&!expired&&notExpired(info)?safeArtifact(info.artifact):null;
  async function copy(){
    const op=operation.current;
    if(!live.current||pending.current||!artifact||!notExpired(info)){setExpired(true);return;}
    try{await navigator.clipboard.writeText(artifact.url);if(live.current&&op===operation.current)setCopyStatus('已复制链接，没有自动打开或下载。');}
    catch{if(live.current&&op===operation.current)setCopyStatus('无法复制，请手动选择链接文字复制。');}
  }
  const lines=notes(info);
  return <div className="about-update" data-testid="signed-update-panel">
    <div className="about-update-head"><b><Icon name="cloud" size={15}/> 可信签名更新</b><button type="button" className="ghost-btn" onClick={checkUpdate} disabled={busy}>{busy?'检查中…':'检查更新'}</button></div>
    {!info?<p className="about-muted" role="status">{busy?'正在核对更新源签名和版本…':'正在读取随包离线历史…'}</p>:
      verified?<div className="update-body" aria-live="polite">
        <p><Icon name="check" size={14}/><b>签名元数据已核验，实际下载文件尚未核对</b></p>
        {expired||!notExpired(info)?<p role="alert">该签名元数据已过期，请重新手动检查。不会提供下载链接。</p>:<>
          <p>{info.status==='update_available'?<>发现已核验的新版本 <b>v{info.version}</b></>:<>已核验版本 <b>v{info.version}</b> 与当前版本一致。</>}（{info.channel||'stable'} 通道，序号 {info.sequence}）</p>
          {lines.length>0&&<ul>{lines.map((n,i)=><li key={i}>{n}</li>)}</ul>}
          {artifact&&<div className="update-artifact">
            <p>预计文件大小：<b>{artifact.bytes.toLocaleString('zh-CN')} 字节</b></p>
            <p>预期 SHA-256：</p><code className="update-metadata">{artifact.sha256}</code>
            <p>可信发布链接（只读）：</p><code className="update-metadata">{artifact.url}</code>
            <div className="update-actions"><button type="button" className="ghost-btn" onClick={copy}>复制下载链接</button>{copyStatus&&<small role="status">{copyStatus}</small>}</div>
            <p className="about-muted">仅复制文字，不自动打开、下载或安装。请手动取得发布文件并核对 SHA-256，另行确认安装包的系统签名及是否安装。</p>
          </div>}
        </>}
      </div>:info.status==='error'||info.status==='not_configured'?<p className="about-muted" role="status">{typeof info.message==='string'?info.message:failed.message} 不会自动下载或安装。</p>:
      <div className="update-body">
        <p><b>离线历史记录（未核验签名）</b>。当前应用版本 v{info.current_version||'—'}。</p>
        {info.has_update===true&&<p>随包记录提及版本 v{info.version}，并不代表它是可信在线更新。</p>}
        {lines.length>0&&<ul>{lines.map((n,i)=><li key={i}>{n}</li>)}</ul>}
        <p className="about-muted">仅在主动点击“检查更新”后访问安装包预置的可信签名更新源。未配置时不会出网。</p>
      </div>}
  </div>;
}
