import { brand } from '../brand.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import './ConversationTool.css';

const HASH=/^[a-f0-9]{64}$/;
const ARCHIVE_ID=/^chat-[a-f0-9]{32}$/;
const num=n=>Number.isSafeInteger(n)&&n>=0&&n<=200;
const validLabel=v=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=80&&!/[\u0000-\u001f\u007f]/.test(v);
export function persistedMessages(messages){
  if(!Array.isArray(messages)||messages.length>200)throw new Error('对话已达到本机保存上限（200条）。请先保存并归档，不会截断内容。');
  const clean=messages.map(m=>{
    if(!['user','assistant'].includes(m?.role)||typeof m.content!=='string'||m.content.length>80000||typeof m.at!=='string'||!m.at||m.at.length>1024)throw new Error('有消息超过保存限制或格式异常（单条最多80,000字符），未截断或归档。');
    return {role:m.role,content:m.content,at:m.at};
  });
  if(new TextEncoder().encode(JSON.stringify(clean,null,2)).length>32*1024*1024)throw new Error('对话文件超过32MiB，未截断或归档。');
  return clean;
}
export function samePersistedMessages(a,b){return JSON.stringify(persistedMessages(a))===JSON.stringify(persistedMessages(b));}
export function parseChatState(s){
  if(!s||!HASH.test(s.currentHash)||!num(s.messageCount)||s.hasMessages!==(s.messageCount>0))throw new Error('当前聊天保存状态无法核对，请重新读取。');
  return {currentHash:s.currentHash,messageCount:s.messageCount,hasMessages:s.hasMessages};
}
export function parseArchive(a){
  if(!a||!ARCHIVE_ID.test(a.id)||!validLabel(a.label)||!Number.isFinite(Date.parse(a.createdAt))||!num(a.messageCount)||a.messageCount===0||!HASH.test(a.contentHash))throw new Error('历史对话记录无法核对。');
  return {id:a.id,label:a.label,createdAt:a.createdAt,messageCount:a.messageCount,contentHash:a.contentHash};
}
export function chatUnwrap(r){if(!r?.ok)throw Object.assign(new Error(typeof r?.error==='string'?r.error:r?.error?.message||'本机对话请求未成功。'),{code:r?.code||r?.error?.code,status:r?.status});return r.data;}
const formatTime=s=>new Date(s).toLocaleString();

export default function ConversationTool({mode,context,projectTitle,draftPresent,isCurrent,prepareNew,onStart,onClose,notify}){
  const env={projectId:context.projectId,expectedEpoch:context.epoch,expectedGeneration:context.generation};
  const [current,setCurrent]=useState(null),[items,setItems]=useState(null),[detail,setDetail]=useState(null),[busy,setBusy]=useState(true),[error,setError]=useState('');
  const [label,setLabel]=useState(()=>`对话 ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}`),[draftChoice,setDraftChoice]=useState(''),[confirmed,setConfirmed]=useState(false);
  const alive=useRef(true),lock=useRef(false);
  const active=()=>alive.current&&isCurrent();
  async function perform(fn){
    if(lock.current||!active())return;
    lock.current=true;setBusy(true);setError('');
    try{await fn();}catch(e){if(active()){setError(e?.message||'操作未确认，请重新核对。');setConfirmed(false);}}
    finally{lock.current=false;if(active())setBusy(false);}
  }
  function loadNew(retry=false){return perform(async()=>{setCurrent(null);setConfirmed(false);const state=parseChatState(await prepareNew(retry));if(active())setCurrent(state);});}
  function loadHistory(){return perform(async()=>{setItems(null);setDetail(null);const r=chatUnwrap(await k.chats.list(env));if(!active())return;if(!Array.isArray(r))throw new Error('历史对话列表无法核对。');const list=r.map(parseArchive);if(new Set(list.map(a=>a.id)).size!==list.length)throw new Error('检测到重复的历史记录。');setItems(list);});}
  useEffect(()=>{alive.current=true;void (mode==='new'?loadNew():loadHistory());return()=>{alive.current=false;};},[]);
  function read(item){void perform(async()=>{setDetail(null);const r=chatUnwrap(await k.chats.read({...env,archiveId:item.id}));if(!active())return;const a=parseArchive(r?.archive),messages=persistedMessages(r?.messages);if(a.id!==item.id||a.contentHash!==item.contentHash||a.messageCount!==messages.length||a.messageCount!==item.messageCount)throw new Error('历史记录已变化或核对失败，请刷新。');setDetail({archive:a,messages});});}
  async function copy(text){if(!active()||lock.current)return;try{await navigator.clipboard.writeText(text);if(active())notify?.(`已复制历史文字，未发送给${brand.persona}。`,'success');}catch(e){if(active())setError('无法复制，请手动选择文字复制。');}}
  const valid=Boolean(current&&validLabel(label)&&confirmed&&(!draftPresent||draftChoice)&&!busy);
  function submit(e){e.preventDefault();if(!valid||!active())return;const request={state:current,label:label.trim(),draftChoice:draftPresent?draftChoice:'keep'};setConfirmed(false);void perform(async()=>{try{await onStart(request);}catch(e){if(active())setCurrent(null);throw e;}});}
  return <div className="km-modal-overlay conversation-overlay">
    <section className="conversation-modal" role="dialog" aria-modal="true" aria-label={mode==='new'?'新建当前作品对话':'历史对话'} data-testid="conversation-tool">
      <header className="conversation-head"><span className="conversation-symbol"><Icon name={mode==='new'?'message':'clock'} size={20}/></span><div><h3>{mode==='new'?'新建对话':'历史对话'}</h3><p>{projectTitle||'当前作品'} · 本机</p></div><button type="button" className="km-icon-btn" aria-label="关闭对话管理" disabled={busy} onClick={onClose}>×</button></header>
      <div className="conversation-body">
        {mode==='new'?<>
          <p className="conversation-info">只在当前作品内开启新的创作对话。当前已保存的消息会归档在本机，旧运行上下文将关闭，新模型不会自动使用旧历史。作品文件、云端作品和检查点保持不变。</p>
          {busy&&<p className="conversation-progress" role="status"><span className="km-spin"/>正在核对本机对话或开启新会话…</p>}
          {error&&<div className="conversation-error" role="alert">{error}。未确认归档，请重新核对，不要重复创建。</div>}
          {error&&<button type="button" className="km-ghost-btn" disabled={busy} onClick={()=>loadNew(true)}>重新保存并核对</button>}
          {current&&<div className="conversation-saved" role="status">{current.hasMessages?`当前 ${current.messageCount} 条消息已在本机核对，将保存到历史对话。`:'当前 0 条消息，开启新对话不会创建空的历史记录。'}</div>}
          <form className="conversation-form" onSubmit={submit}>
            <label htmlFor="conversation-name">历史对话名称</label><input id="conversation-name" maxLength={80} value={label} disabled={busy} onChange={e=>{setLabel(e.target.value);setConfirmed(false);}}/>
            {draftPresent&&<fieldset disabled={busy}><legend>未发送草稿（不会自动发送）</legend><label><input type="radio" name="draft-choice" value="keep" checked={draftChoice==='keep'} onChange={()=>{setDraftChoice('keep');setConfirmed(false);}}/>保留未发送草稿</label><label><input type="radio" name="draft-choice" value="clear" checked={draftChoice==='clear'} onChange={()=>{setDraftChoice('clear');setConfirmed(false);}}/>清空未发送草稿</label></fieldset>}
            <label className="conversation-confirm"><input type="checkbox" aria-label="确认新建对话影响" checked={confirmed} disabled={busy||!current} onChange={e=>setConfirmed(e.target.checked)}/><span>我确认开始新的本机对话；历史不会自动回填或重新发送。</span></label>
            <div className="conversation-actions"><button type="button" className="km-ghost-btn" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="km-btn" disabled={!valid}>确认新建对话</button></div>
          </form>
        </>:<>
          <p className="conversation-info">这里仅显示当前作品已保存的本机历史。历史内容只读，可以明确复制文字；不能恢复、重放或自动发送给模型。</p>
          <div className="conversation-list-head"><b>历史记录</b><button type="button" className="km-ghost-btn" disabled={busy} onClick={loadHistory}><Icon name="refresh" size={14}/>刷新历史对话</button></div>
          {busy&&<p className="conversation-progress" role="status"><span className="km-spin"/>正在读取本机历史…</p>}
          {error&&<div className="conversation-error" role="alert">{error}</div>}
          {items?.length===0&&<p className="conversation-empty">还没有历史对话</p>}
          {items?.map(item=><article className="conversation-row" key={item.id}><div><b>{item.label}</b><small>{formatTime(item.createdAt)} · {item.messageCount} 条消息</small></div><button type="button" className="km-ghost-btn" aria-label={`查看历史对话 ${item.label}`} disabled={busy} onClick={()=>read(item)}>查看</button></article>)}
          {detail&&<section className="conversation-detail" data-testid="chat-history-detail"><div className="conversation-list-head"><b>{detail.archive.label}</b><button className="km-ghost-btn" type="button" disabled={busy} onClick={()=>copy(detail.messages.map(m=>`${m.role==='user'?'你':brand.persona}：${m.content}`).join('\n\n'))}>复制整段历史</button></div>{detail.messages.map((m,i)=><article className={`conversation-message ${m.role}`} key={i}><header><b>{m.role==='user'?'你':brand.persona}</b><button type="button" className="km-ghost-btn" onClick={()=>copy(m.content)}>复制文字</button></header><p>{m.content}</p></article>)}</section>}
        </>}
      </div>
    </section>
  </div>;
}
