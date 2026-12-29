import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import './CheckpointTool.css';

const MEMBER_ROLES=new Set(['org_admin','teacher','student']);
const HEX=/^[a-f0-9]{64}$/;
const ID=/^cp-[a-f0-9]{32}$/;
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const validLabel=label=>typeof label==='string'&&label.trim().length>0&&label.trim().length<=80&&!/[\u0000-\u001f\u007f]/.test(label);
export function checkpointAccess(session){
  const u=session?.user,o=session?.org,a=Array.isArray(session?.capabilities)?session.capabilities:null,b=Array.isArray(u?.capabilities)?u.capabilities:null,c=new Set(a&&b?a.filter(x=>b.includes(x)):a||b||[]);
  return Boolean(MEMBER_ROLES.has(u?.role)&&u.status==='active'&&o?.status==='active'&&Number.isSafeInteger(Number(u.id))&&Number(u.id)>0&&Number.isSafeInteger(Number(o.id))&&Number(o.id)>0&&Number(u.org_id)===Number(o.id)&&Number.isSafeInteger(session?.epoch)&&c.has('work.manage')&&c.has('work.read'));
}
function unwrap(r){if(!r?.ok)throw Object.assign(new Error(r?.error?.message||(typeof r?.error==='string'?r.error:'本机检查点请求未成功，请刷新后再确认。')),{code:r?.error?.code,status:r?.status});return r.data;}
function ensureCheckpoint(s){
  if(!s||!ID.test(s.id)||!validLabel(s.label)||!['manual','pre-restore'].includes(s.reason)||!Number.isFinite(Date.parse(s.createdAt))||!HEX.test(s.treeHash)||![s.fileCount,s.directoryCount,s.totalBytes].every(natural))throw new Error('本机没有返回可核对的检查点信息。');
  return {id:s.id,label:s.label,reason:s.reason,createdAt:s.createdAt,treeHash:s.treeHash,fileCount:s.fileCount,directoryCount:s.directoryCount,totalBytes:s.totalBytes};
}
function ensureDiff(r,selected){
  const checkpoint=ensureCheckpoint(r?.checkpoint);
  if(checkpoint.id!==selected.id||checkpoint.treeHash!==selected.treeHash||checkpoint.treeHash!==r.checkpointTreeHash||!HEX.test(r.currentTreeHash)||!Array.isArray(r.changes)||![r.added,r.removed,r.modified].every(natural))throw new Error('检查点已变化或差异无法核对，请重新刷新。');
  const total={added:0,removed:0,modified:0};const paths=new Set();
  const changes=r.changes.map(c=>{
    if(typeof c?.path!=='string'||!c.path||paths.has(c.path)||!Object.hasOwn(total,c.kind)||!['file','directory'].includes(c.type))throw new Error('恢复影响数据无法完整核对。');
    paths.add(c.path);total[c.kind]++;return {path:c.path,kind:c.kind,type:c.type,currentType:c.currentType,checkpointType:c.checkpointType,currentSize:c.currentSize,checkpointSize:c.checkpointSize};
  });
  if(Object.keys(total).some(k=>r[k]!==total[k]))throw new Error('恢复影响条目数不一致，请重新比较。');
  return {checkpoint,currentTreeHash:r.currentTreeHash,checkpointTreeHash:r.checkpointTreeHash,changes,...total};
}
function formatSize(n){if(!natural(n))return '—';return n<1024?`${n} B`:n<1048576?`${(n/1024).toFixed(1)} KB`:`${(n/1048576).toFixed(1)} MB`;}
const when=s=>new Date(s).toLocaleString();
const CHANGE_NAMES={added:'新增',removed:'删除',modified:'修改'};
const KIND_NAMES={file:'文件',directory:'文件夹'};

export default function CheckpointTool({session,projectId,projectTitle,blockedReason='',isCurrent=()=>true,onRestored,onClose}){
  const env={projectId,expectedEpoch:session?.epoch};
  const [items,setItems]=useState(null),[label,setLabel]=useState(''),[busy,setBusy]=useState('加载中'),[error,setError]=useState(''),[notice,setNotice]=useState(''),[preview,setPreview]=useState(null),[confirmed,setConfirmed]=useState(false);
  const alive=useRef(true),lock=useRef(false),state=useRef(null);
  state.current={blockedReason,isCurrent,allowed:checkpointAccess(session)};
  const current=()=>alive.current&&state.current.allowed&&state.current.isCurrent();
  const canMutate=()=>current()&&!state.current.blockedReason;
  const clearPreview=()=>{setPreview(null);setConfirmed(false);};
  async function load(){
    setItems(null);clearPreview();
    const data=unwrap(await k.checkpoints.list(env));
    if(!current())return;
    if(!Array.isArray(data))throw new Error('本机检查点列表格式异常。');
    const list=data.map(ensureCheckpoint);if(new Set(list.map(i=>i.id)).size!==list.length)throw new Error('本机检查点存在重复记录，请刷新。');
    setItems(list);
  }
  async function perform(action,fn,{mutation=false}={}){
    if(lock.current||!current()||(mutation&&!canMutate()))return;
    lock.current=true;setBusy(action);setError('');setNotice('');
    try{await fn();}catch(e){if(current()){clearPreview();setError(e?.message||'请求未确认，请刷新检查点后再试。');}}
    finally{lock.current=false;if(current())setBusy('');}
  }
  useEffect(()=>{alive.current=true;void perform('加载中',load);return()=>{alive.current=false;};},[]);
  useEffect(()=>{if(blockedReason)clearPreview();},[blockedReason]);
  function create(e){
    e.preventDefault();if(!items||!canMutate()||!validLabel(label))return;
    void perform('正在创建检查点',async()=>{
      const saved=ensureCheckpoint(unwrap(await k.checkpoints.create({...env,label:label.trim()})));
      if(!current())return;
      if(saved.reason!=='manual')throw new Error('检查点创建结果无法核对，请刷新。');
      setLabel('');setNotice(`已创建检查点「${saved.label}」。`);await load();
    },{mutation:true});
  }
  function compare(selected){
    if(!items||!canMutate())return;
    clearPreview();void perform('正在比较本机文件',async()=>{
      const data=ensureDiff(unwrap(await k.checkpoints.preview({...env,checkpointId:selected.id})),selected);
      if(current()&&canMutate()){setPreview(data);setConfirmed(false);}
    },{mutation:true});
  }
  function restore(){
    if(!canMutate()||!confirmed||!preview||!preview.changes.length)return;
    const reviewed=preview;setConfirmed(false);
    void perform('正在备份并恢复',async()=>{
      const result=unwrap(await k.checkpoints.restore({...env,checkpointId:reviewed.checkpoint.id,expectedTreeHash:reviewed.currentTreeHash,expectedCheckpointHash:reviewed.checkpointTreeHash,confirmed:true}));
      if(!current())return;
      clearPreview();
      // A restore may already have written the tree. Always reload the local
      // project on IPC success, even if its metadata cannot be verified.
      await onRestored?.(result);if(!current())return;
      const target=ensureCheckpoint(result?.checkpoint),backup=ensureCheckpoint(result?.backup);
      if(target.id!==reviewed.checkpoint.id||target.treeHash!==reviewed.checkpointTreeHash||backup.reason!=='pre-restore'||backup.treeHash!==reviewed.currentTreeHash||result.restoredTreeHash!==target.treeHash)throw new Error('文件已重新读取，但恢复结果未能完整核对。请刷新检查点，不要直接重复恢复。');
      setNotice(`已恢复「${target.label}」；恢复前备份「${backup.label}」已保留。云端版本和历史聊天不变。`);
      await load();
    },{mutation:true});
  }
  function close(){if(!lock.current&&current())onClose?.();}
  const unavailable=Boolean(blockedReason||busy||!items);
  if(!checkpointAccess(session))return null;
  return <div className="km-modal-overlay cp-overlay">
    <section className="cp-modal" role="dialog" aria-modal="true" aria-label="本机检查点" data-testid="checkpoint-tool">
      <header className="cp-heading"><span className="cp-symbol"><Icon name="clock" size={20}/></span><div><h3>本机检查点</h3><p>{projectTitle||'当前作品'} · 本机文件历史</p></div><button autoFocus type="button" className="km-icon-btn" aria-label="关闭检查点" disabled={Boolean(busy)} onClick={close}>×</button></header>
      <div className="cp-body">
        <div className="cp-info">检查点保存当前作品的本机文件和文件夹，包括隐藏文件及空文件夹。云端版本、作品身份信息和历史聊天不包含在恢复范围内。</div>
        {blockedReason&&<div className="cp-warning" role="alert">{blockedReason}</div>}
        {error&&<div className="cp-error" role="alert">{error} 请刷新或重新比较后再确认。</div>}
        {notice&&<div className="cp-success" role="status">{notice}</div>}
        <form className="cp-create" onSubmit={create}><label htmlFor="checkpoint-label">检查点名称</label><div><input id="checkpoint-label" value={label} maxLength={80} placeholder="例如：动画前" disabled={unavailable} onChange={e=>setLabel(e.target.value)}/><button type="submit" className="km-btn" disabled={unavailable||!validLabel(label)}>创建检查点</button></div></form>
        <div className="cp-list-head"><b>已保存的检查点</b><button type="button" className="km-ghost-btn" disabled={Boolean(busy)} onClick={()=>void perform('正在刷新检查点',load)}><Icon name="refresh" size={14}/>刷新检查点</button></div>
        {busy&&<div className="cp-progress" role="status"><span className="km-spin"/>{busy}…</div>}
        {items?.length===0&&<div className="cp-empty">还没有检查点</div>}
        {items?.map(item=><div className="cp-item" key={item.id}>
          <div><b>{item.label}</b><span>{when(item.createdAt)} · {item.fileCount} 个文件 · {item.directoryCount} 个文件夹 · {formatSize(item.totalBytes)}</span><small>{item.reason==='pre-restore'?'自动保留的恢复前备份':'手动检查点'}</small></div>
          <button type="button" className="km-ghost-btn" aria-label={`比较检查点 ${item.label}`} disabled={unavailable} onClick={()=>compare(item)}>比较</button>
        </div>)}
        {preview&&<section className="cp-diff" data-testid="checkpoint-diff">
          <h4>恢复到「{preview.checkpoint.label}」的影响</h4><p>以下是从当前本机文件到目标检查点的全部变化（文件及文件夹）。</p>
          <div className="cp-counts"><b className="add">新增 {preview.added}</b><b className="modify">修改 {preview.modified}</b><b className="remove">删除 {preview.removed}</b></div>
          {preview.changes.length?<ul className="cp-changes">{preview.changes.map(c=><li key={c.path}><span className={`cp-kind ${c.kind}`}>{CHANGE_NAMES[c.kind]}</span><b>{c.path}</b><small>{c.currentType&&c.checkpointType&&c.currentType!==c.checkpointType?`${KIND_NAMES[c.currentType]||'条目'} → ${KIND_NAMES[c.checkpointType]||'条目'}`:KIND_NAMES[c.type]}{natural(c.currentSize)||natural(c.checkpointSize)?` · ${formatSize(c.currentSize)} → ${formatSize(c.checkpointSize)}`:''}</small></li>)}</ul>:<p className="cp-empty">当前文件与该检查点一致，不需要恢复。</p>}
          <div className="cp-warning">恢复会新增、替换或删除上面列出的本机条目。系统会先保留完整的恢复前备份，成功后再恢复目标检查点，不会自动删除已有检查点。云端版本和历史聊天不变。</div>
          {preview.changes.length>0&&<><label className="cp-confirm"><input type="checkbox" aria-label="确认恢复影响" checked={confirmed} disabled={unavailable} onChange={e=>setConfirmed(e.target.checked)}/><span>我已查看全部变化，并确认将当前本机作品恢复到此检查点。</span></label><div className="cp-actions"><button className="km-ghost-btn" type="button" disabled={Boolean(busy)} onClick={clearPreview}>取消恢复</button><button type="button" className="km-btn cp-restore" disabled={unavailable||!confirmed} onClick={restore}>确认恢复检查点</button></div></>}
        </section>}
      </div>
      <footer className="cp-footer"><span>检查点仅保存在当前账号的本机工作区，不替代云端备份。</span><button type="button" className="km-ghost-btn" disabled={Boolean(busy)} onClick={close}>完成</button></footer>
    </section>
  </div>;
}
