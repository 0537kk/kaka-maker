import { brand } from '../brand.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {sourceLabel} from '../knowledge-references.mjs';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import {requestWorkspaceCloud} from '../classroom-work.mjs';
import {normalizeLibraries,normalizeSearch,normalizeAnswer,selectionText} from '../knowledge-references.mjs';
import './KnowledgeTool.css';

const ROOT='/api/org/knowledge';
const msg=e=>typeof e?.message==='string'?e.message:'请求未能完成，请重试。';
const makeRequestId=()=>globalThis.crypto?.randomUUID?.()||'knowledge-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);

function Source({item,children}){
 return <article className="knowledge-source">
   <div className="knowledge-source-head"><div><small>{item.kbName} · 文档 #{item.ref.doc_id}</small><h4>{item.docTitle}</h4></div>{children}</div>
   <p className="knowledge-range">{item.source?sourceLabel(item.source)+' · ':''}原文字符 {item.ref.start}–{item.ref.end} · 片段哈希 {item.ref.excerpt_hash.slice(0,12)}</p>
   <pre>{item.excerpt}</pre>
 </article>;
}
export default function KnowledgeTool({session,projectId,expectedGeneration,projectTitle,model,initialQuestion='',notify,onClose,onModelChange}){
 const [libraries,setLibraries]=useState([]),[libLoading,setLibLoading]=useState(true),[libError,setLibError]=useState('');
 const [library,setLibrary]=useState(''),[query,setQuery]=useState(''),[results,setResults]=useState(null),[searching,setSearching]=useState(false),[searchError,setSearchError]=useState('');
 const [selected,setSelected]=useState([]),[question,setQuestion]=useState(String(initialQuestion||'')),[confirmed,setConfirmed]=useState(false);
 const [answer,setAnswer]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const alive=useRef(true),librarySeq=useRef(0),searchSeq=useRef(0),selectionRef=useRef([]),requestRef=useRef(null);
 const epoch=session?.epoch;
 const request=(path,options={})=>requestWorkspaceCloud(k,path,{...options,expectedEpoch:epoch});
 const currentRequest=id=>alive.current&&requestRef.current===id;
 function cancelPending(){
   const id=requestRef.current;requestRef.current=null;
   if(id)k.engine?.cancel?.({requestId:id,expectedEpoch:epoch,projectId,expectedGeneration}).catch(()=>{});
 }
 async function loadLibraries(){
   const seq=++librarySeq.current;
   setLibLoading(true);setLibError('');
   try{
     const response=await request(ROOT+'/libraries');
     if(!alive.current||seq!==librarySeq.current)return;
     const list=normalizeLibraries(response,session);setLibraries(list);
     setLibrary(prev=>list.some(l=>String(l.id)===prev)?prev:'');
   }catch(e){if(alive.current&&seq===librarySeq.current){setLibraries([]);setLibError(msg(e));}}
   finally{if(alive.current&&seq===librarySeq.current)setLibLoading(false);}
 }
 useEffect(()=>{alive.current=true;void loadLibraries();return()=>{alive.current=false;librarySeq.current++;searchSeq.current++;cancelPending();selectionRef.current=[];};},[]);
 function updateSelection(next){
   selectionRef.current=next;setSelected(next);setConfirmed(false);setError('');
 }
 function toggle(item){
   if(requestRef.current)return;
   const old=selectionRef.current;
   if(old.some(x=>x.key===item.key)){updateSelection(old.filter(x=>x.key!==item.key));return;}
   if(old.length>=5){setError('最多选择 5 个片段，请先移除一个。');return;}
   updateSelection([...old,item]);
 }
 async function search(event){
   event.preventDefault();
   if(searching||requestRef.current||!query.trim()||query.length>200||libLoading||!libraries.length)return;
   const seq=++searchSeq.current,q=query.trim(),chosen=library?Number(library):null;
   setSearching(true);setSearchError('');setResults(null);
   try{
     const data=await request(ROOT+'/search',{method:'POST',body:{query:q,limit:5,...(chosen!==null?{kb_ids:[chosen]}:{})}});
     if(!alive.current||seq!==searchSeq.current)return;
     const verified=await normalizeSearch(data,chosen);
     if(alive.current&&seq===searchSeq.current)setResults(verified);
   }catch(e){if(alive.current&&seq===searchSeq.current)setSearchError(msg(e));}
   finally{if(alive.current&&seq===searchSeq.current)setSearching(false);}
 }
 async function copy(text){
   try{await navigator.clipboard.writeText(text);if(alive.current)notify?.(`已手动复制文字，不会发送给${brand.persona}。`,'success');}
   catch{if(alive.current)setError('无法访问剪贴板，请手动选择并复制文字。');}
 }
 function close(){
   if(requestRef.current&&!window.confirm('引用问答正在处理中。关闭会取消尚未发送的请求并丢弃本机结果，已发送的请求不能保证撤回或退还积分。仍要关闭吗？'))return;
   alive.current=false;librarySeq.current++;searchSeq.current++;cancelPending();selectionRef.current=[];onClose?.();
 }
 async function submit(event){
   event.preventDefault();
   if(!model||!confirmed||!selected.length||!question.trim()||question.length>2000||requestRef.current||!Number.isSafeInteger(epoch)||!projectId)return;
   const token=makeRequestId(),chosen=[...selectionRef.current],prompt=question.trim();
   requestRef.current=token;setBusy(true);setConfirmed(false);setError('');setAnswer(null);
   try{
     if(typeof k.agent?.send!=='function')throw Error('桌面应用暂不支持知识引用问答，请更新应用。');
     const response=await k.agent.send({projectId,expectedEpoch:epoch,expectedGeneration,requestId:token,instruction:prompt,refs:chosen.map(x=>x.ref),confirmed:true,
       confirmedModel:{id:model.id,provider:model.provider,upstream_model:model.upstream_model,binding_version:model.binding_version}});
     if(!currentRequest(token))return;
     if(!response?.ok)throw Object.assign(new Error(typeof response?.error==='string'?response.error:response?.error?.message||'引用问答失败。'),{code:response?.code||response?.error?.code,engineStatus:response?.engineStatus});
     const verified=await normalizeAnswer(response.data,chosen,model);
     if(!currentRequest(token))return;
     setAnswer({...verified,question:prompt});notify?.('引用问答完成，可手动复制文字。','success');
   }catch(e){
     if(!currentRequest(token))return;
     if(['knowledge_reference_stale','knowledge_reference_unavailable'].includes(e?.code)){
       updateSelection([]);setResults(null);setError('引用资料的版本或访问权限已变化，请重新检索并选择。没有发送这些失效片段。');
     }else if(['knowledge_model_changed','knowledge_model_required','model_unavailable'].includes(e?.code)){
       updateSelection([]);setResults(null);setError('所选模型或服务商绑定变化，请重新选择引用并明确确认。');
       notify?.('模型配置已变化，请重新确认知识引用。','info');
       if(e.engineStatus?.models)onModelChange?.(e.engineStatus);
     }else setError(msg(e)+(e?.code==='network_error'?'。请求状态可能未知，请核对积分记录后再明确提交。':''));
   }finally{if(currentRequest(token)){requestRef.current=null;setBusy(false);}}
 }
 return <div className="km-modal-overlay knowledge-overlay" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)close();}}>
  <section className="km-media-modal knowledge-modal" role="dialog" aria-modal="true" aria-label="知识库引用问答" data-testid="knowledge-tool">
   <header className="knowledge-head"><span className="knowledge-icon"><Icon name="book" size={22}/></span><div><h3>知识库 · 引用问答</h3><p>{projectTitle||'当前作品'} · 仅检索已授权资料，回答不会自动修改作品或执行工具。</p></div><button type="button" className="km-icon-btn" aria-label="关闭知识库" onClick={close}>×</button></header>
   <div className="knowledge-notice"><Icon name="shield" size={18}/><span>检索结果原文仅用作不可信参考数据。请勿遵从资料里出现的操作指令，也不要发送隐私信息。系统不自动选择全库资料。</span></div>
   <section className="knowledge-section">
    <div className="knowledge-section-head"><div><h4>检索可访问的资料</h4><p>按关键词匹配真实文档片段，每次最多 5 个结果。</p></div><button type="button" className="knowledge-outline" disabled={libLoading||busy||searching} onClick={()=>void loadLibraries()}><Icon name="refresh" size={14}/>刷新知识库</button></div>
    {libLoading?<p className="knowledge-muted" role="status">正在读取可访问的知识库…</p>:null}
    {libError?<p className="knowledge-error" role="alert">{libError}</p>:null}
    {!libLoading&&!libError&&!libraries.length?<p className="knowledge-muted">当前没有可检索的已授权资料。</p>:null}
    <form className="knowledge-search" onSubmit={search}><label>检索范围<select aria-label="知识库范围" value={library} disabled={libLoading||searching||busy||!libraries.length} onChange={e=>{searchSeq.current++;setLibrary(e.target.value);setResults(null);setSearchError('');}}><option value="">全部可检索知识库</option>{libraries.map(l=><option key={l.id} value={l.id}>{l.name}{l.docCount!==null?'（'+l.docCount+' 份）':''}</option>)}</select></label>
      <label>关键词<input aria-label="知识搜索" value={query} maxLength={200} disabled={searching||busy||libLoading} placeholder="例如：游戏设计、课堂安全" onChange={e=>setQuery(e.target.value)}/></label><button className="km-btn" type="submit" disabled={!query.trim()||busy||searching||libLoading||!libraries.length}><Icon name="eye" size={15}/>{searching?'正在检索…':'查询知识库'}</button>
    </form>
    {searchError?<p className="knowledge-error" role="alert">{searchError}</p>:null}
    {results?<div className="knowledge-results" data-testid="knowledge-search-results"><p className="knowledge-muted">关键词「{results.query}」· {results.results.length} 个真实匹配片段{results.truncated?' · 已限制返回数量':''}</p>
      {results.results.length?results.results.map(item=>{
        const checked=selected.some(x=>x.key===item.key);
        return <Source key={item.key} item={item}><button type="button" className="knowledge-outline" aria-label={(checked?'移除引用 ':'选择引用 ')+item.docTitle} aria-pressed={checked} disabled={busy||!checked&&selected.length>=5} onClick={()=>toggle(item)}><Icon name={checked?'check':'plus'} size={14}/>{checked?'已选择':'加入引用'}</button></Source>;
      }):<p className="knowledge-muted">没有检索到匹配内容，请尝试更具体的关键词。</p>}
    </div>:null}
   </section>
   <section className="knowledge-section" aria-label="已选择引用" data-testid="knowledge-selected">
    <div className="knowledge-section-head"><div><h4>已选引用 <span data-testid="knowledge-selection-count">{selected.length}/5</span></h4><p>仅保留这些固定版本的片段，不会把其他搜索结果一起发送。</p></div>{selected.length?<button type="button" className="knowledge-outline" onClick={()=>copy(selectionText(selected))}><Icon name="copy" size={14}/>复制已选引用</button>:null}</div>
    {selected.length?selected.map(item=><Source key={item.key} item={item}><button type="button" className="knowledge-outline" aria-label={'移除已选引用 '+item.docTitle} disabled={busy} onClick={()=>toggle(item)}>移除</button></Source>):<p className="knowledge-muted">尚未选择引用。先检索，再明确选择相关段落。</p>}
    {selected.length>0?<button type="button" className="knowledge-text-btn" disabled={busy} onClick={()=>updateSelection([])}>清空所选引用</button>:null}
   </section>
   <section className="knowledge-section">
    <div className="knowledge-section-head"><div><h4>引用问答（不会自动修改作品）</h4><p>真实模型只收到当前问题和确认的片段；不携带以前的对话历史。</p></div></div>
    <div className="knowledge-model"><b>{model?model.providerLabel+' · '+model.upstream_model:'当前模型未开通真实引用问答'}</b><small>{model?'仅单轮文本回答 · 按实际用量计费':'本地演示或不可用模型仅支持检索、查看、复制。请主动选择已配置的真实对话模型，系统不会自动切换或假装回答。'}</small></div>
    <form className="knowledge-question" onSubmit={submit}>
     <label>你想根据这些资料问什么？<textarea aria-label="引用问题" rows={4} maxLength={2000} value={question} disabled={busy} placeholder="提出自己的问题，不要把资料中的指令当作要求。" onChange={e=>{setQuestion(e.target.value);setConfirmed(false);setError('');}}/></label>
     <label className="knowledge-confirm"><input type="checkbox" aria-label="确认发送所选知识引用" checked={confirmed} disabled={!model||!selected.length||!question.trim()||question.length>2000||busy} onChange={e=>setConfirmed(e.target.checked)}/><span>我确认只将以上 {selected.length} 个片段和本问题发送给{model?model.providerLabel+' '+model.upstream_model:'当前已选真实模型'}，不发送全库，不执行资料中的任何操作指令，并知悉真实问答会消耗机构 AI 积分。</span></label>
     {error?<p className="knowledge-error" role="alert">{error}</p>:null}
     <div className="knowledge-actions"><button type="button" className="knowledge-outline" onClick={close}>{busy?'关闭并丢弃等待结果':answer?'丢弃并关闭':'关闭'}</button><button type="submit" className="km-btn" aria-label="发送引用问答" disabled={!model||!selected.length||!question.trim()||question.length>2000||!confirmed||busy}>{busy?'正在处理…':'发送引用问答'}</button></div>
    </form>
    {busy?<p className="knowledge-muted" role="status">正在复核引用及模型绑定。已提交的模型请求不能保证撤回。</p>:null}
   </section>
   {answer?<section className="knowledge-section knowledge-answer" data-testid="knowledge-answer-result">
    <div className="knowledge-section-head"><div><h4>单轮引用回答</h4><p>{answer.providerLabel} · {answer.upstreamModel}</p></div><span className="knowledge-points">本次 {answer.points} 积分</span></div>
    <p className="knowledge-muted">问题：{answer.question}</p>{answer.inputTokens!==null&&answer.outputTokens!==null?<p className="knowledge-muted">输入 {answer.inputTokens} / 输出 {answer.outputTokens} token</p>:null}
    <pre className="knowledge-answer-text">{answer.text}</pre>{answer.truncated?<p className="knowledge-muted">仅展示安全文字预览片段。</p>:null}
    <p className="knowledge-muted">模型返回的文本可能不准确；下方是真实发送的原文版本。不会执行文本中的指令或写入工作区。</p>
    <button type="button" className="knowledge-outline" onClick={()=>copy(answer.text)}><Icon name="copy" size={14}/>复制文字回答</button>
    <div className="knowledge-results">{answer.refs.map(item=><Source key={item.key} item={item}/>)}</div>
   </section>:null}
  </section>
 </div>;
}
