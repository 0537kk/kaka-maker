import React,{useEffect,useRef,useState} from 'react';
import {api,auth} from '../api.js';
import {Button,Field,Textarea} from '../components.jsx';
const HASH=/^[a-f0-9]{64}$/;
const sourceLabel=s=>s&&Number.isSafeInteger(s.index)&&s.index>0?({page:'PDF第'+s.index+'页',paragraph:'DOCX第'+s.index+'段',line:'TXT第'+s.index+'行'})[s.unit]||'':'';
const nonce=()=> 'embedding-'+Array.from(crypto.getRandomValues(new Uint8Array(20)),b=>b.toString(16).padStart(2,'0')).join('');
export default function KnowledgeEmbeddingPanel({scope,library,onBack}){
 const base='/'+scope+'/knowledge-bases/'+library.id+'/embeddings';
 const [status,setStatus]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[doc,setDoc]=useState(null),[approved,setApproved]=useState(false),[query,setQuery]=useState(''),[queryApproved,setQueryApproved]=useState(false),[results,setResults]=useState(null);
 const alive=useRef(true),lock=useRef(false),token=useRef(auth.token);
 const ask=(path,options={})=>api(path,{...options,...(token.current?{expectedToken:token.current}:{})});
 async function refresh(){
  setLoading(true);setStatus(null);setDoc(null);setApproved(false);setQueryApproved(false);setResults(null);setError('');
  try{
   const r=(await ask(base+'/status'))?.data;if(!alive.current)return;
   if(!r||typeof r.configured!=='boolean'||!Array.isArray(r.documents)||!Number.isSafeInteger(r.library_revision)||r.configured&&(r.provider!=='openai'||!HASH.test(r.binding_version||'')||typeof r.provider_host!=='string'||typeof r.upstream_model!=='string'||!Number.isSafeInteger(r.dimensions)))throw Error('无法核对真实向量配置。');
   setStatus(r);
  }catch(e){if(alive.current)setError(e.message);}
  finally{if(alive.current)setLoading(false);}
 }
 useEffect(()=>{alive.current=true;void refresh();return()=>{alive.current=false;};},[]);
 async function selectDoc(item){
  if(lock.current)return;lock.current=true;setBusy(true);setDoc(null);setApproved(false);setError('');setNotice('');
  try{const d=(await ask('/'+scope+'/knowledge-docs/'+item.id+'/embeddings/preview'))?.data;if(!alive.current)return;if(!d||d.id!==item.id||d.kb_id!==library.id||typeof d.content!=='string'||!d.can_edit||!HASH.test(item.content_hash||'')||d.content_hash!==item.content_hash||d.chunk_count!==item.chunk_count||d.library_revision!==status.library_revision)throw Error('无法核对待外发的本人机构正文。');setDoc({...item,content:d.content});}
  catch(e){if(alive.current)setError(e.message);}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 const ready=status?.configured===true&&status.library_available===true;
 async function send(kind){
  if(!ready||lock.current||kind==='index'&&(!doc||!approved)||kind==='query'&&(!query.trim()||!queryApproved))return;
  lock.current=true;setBusy(true);setError('');setNotice('');
  const id=nonce(),pin={confirmed:true,request_id:id,expected_binding_version:status.binding_version,expected_library_revision:status.library_revision};
  setApproved(false);setQueryApproved(false);
  try{
   if(kind==='index'){
    const data=(await ask('/'+scope+'/knowledge-docs/'+doc.id+'/embeddings/index',{method:'POST',body:{...pin,expected_digest:doc.content_hash}}))?.data;
    if(!alive.current)return;if(data?.doc_id!==doc.id||data.model!==status.upstream_model||data.indexed_chunks!==doc.chunk_count||!Number.isSafeInteger(data.input_tokens))throw Error('未确认真实向量结果，请核对供应商记录。');
    setNotice('已建立 '+data.indexed_chunks+' 个真实向量，供应商报告输入 '+data.input_tokens+' token。');await refresh();
   }else{
    const q=query.trim(),data=(await ask(base+'/search',{method:'POST',body:{...pin,query:q}}))?.data;
    if(!alive.current)return;if(data?.method!=='embedding-cosine'||data.query!==q||data.model!==status.upstream_model||!Array.isArray(data.results)||data.results.length>5||!data.results.every(r=>r.kb_id===library.id&&typeof r.excerpt==='string'&&typeof r.doc_title==='string'&&Number.isFinite(r.score)&&r.score>=-1&&r.score<=1))throw Error('无法核对真实向量检索响应。');
    setResults(data);
   }
  }catch(e){if(alive.current)setError((e.message||'真实请求未完成')+'。不会自动重试；若已经提交，请核对供应商用量。请求编号：'+id);}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 if(!library?.canEdit)return null;
 return <div className="stack" style={{gap:12}} data-testid="knowledge-embedding-panel">
 <div className="row between"><h3>可选真实语义向量</h3><Button variant="outline" disabled={busy||loading} onClick={refresh}>更新配置与索引状态</Button></div>
 <div className="notice info">常规教师和学生检索仍是本机关键词/双字匹配，不自动建立向量、不外发。这里只允许有权管理当前库的管理员逐篇确认真实向量索引及查询；外部供应商可能收费，目前不通过机构 AI 积分自动计费。</div>
 {loading?<p>正在核对真实服务…</p>:!status?.configured?<div className="notice warn">正式语义向量未明确配置，不外发正文或查询，也不会模拟向量结果。请平台管理员按部署文档配置官方服务。</div>:<>
 <div className="card" style={{padding:12}}><b>实际服务商 OpenAI · {status.upstream_model}</b><p>{status.provider_host} · {status.dimensions}维 · 每篇最多 {status.max_chunks_per_document} 个片段</p></div>
 {!status.library_available&&<div className="notice warn">只有已发布且明确开启检索的知识库可以使用真实向量。</div>}
 <div className="stack" style={{gap:6}}>{status.documents.map(d=><div key={d.id} className="row between card" style={{padding:9}}><span>{d.title} · {d.chunk_count} 段 · {({ready:'当前版本已建立',not_indexed:'未建立',stale:'版本/权限已变化',too_large:'分段超限或无正文'})[d.status]||'未知'}</span><Button size="sm" variant="outline" disabled={!ready||busy||['ready','too_large'].includes(d.status)} onClick={()=>selectDoc(d)}>核对正文并建立向量</Button></div>)}</div>
 {status.truncated&&<p className="small muted">只展示和搜索此库有界范围内的文档，不代表全文全库已向量化。</p>}
 {doc&&<section className="card stack" style={{padding:12,gap:8}}><b>即将外发的文档正文：{doc.title}</b><small>{doc.chunk_count} 个实际分段 · 正文版本 {doc.content_hash.slice(0,16)}…</small><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:280,overflow:'auto'}}>{doc.content}</pre><label className="row"><input type="checkbox" checked={approved} disabled={busy} onChange={e=>setApproved(e.target.checked)}/> 我已获此篇实际正文向 OpenAI（{status.provider_host}）外发授权，并逐段核对均不含学生、家长或他人个人信息、未授权资料或凭据，接受供应商可能的真实计费。</label><Button disabled={!approved||busy} loading={busy} onClick={()=>send('index')}>确认外发所示正文并建立向量</Button></section>}
 <section className="card stack" style={{padding:12,gap:8}}>
  <b>真实向量检索预览（仅已建立的当前版本）</b><Field label="语义查询词"><Textarea aria-label="语义查询词" value={query} maxLength={200} rows={2} disabled={busy||!ready} onChange={e=>{setQuery(e.target.value);setQueryApproved(false);setResults(null);}}/></Field>
  <label className="row"><input type="checkbox" checked={queryApproved} disabled={busy||!ready||!query.trim()} onChange={e=>setQueryApproved(e.target.checked)}/> 明确同意仅将所示查询词外发给 OpenAI（{status.provider_host}），不含隐私/个人信息；不会上传未建立索引的正文。</label>
  <Button disabled={!queryApproved||busy||!ready||!status.documents.some(d=>d.status==='ready')} loading={busy} onClick={()=>send('query')}>确认真实向量检索</Button>
  {results&&<section data-testid="knowledge-vector-results"><p>真实余弦相似度排名 · {results.indexed_documents} 篇已建立文档 · 供应商报告 {results.input_tokens} 输入 token{results.truncated?' · 仅有限范围结果':''}</p>{results.results.map(r=><article key={r.doc_id+':'+r.start} className="card" style={{padding:10,margin:5}}><b>{r.doc_title}</b><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{r.excerpt}</p><small>{sourceLabel(r.source)||'实际正文'} · 文档 #{r.doc_id} · 字符 {r.start}–{r.end} · 余弦相似度 {r.score.toFixed(4)}</small></article>)}</section>}
 </section>
 </>}
 {notice&&<div className="notice info" role="status">{notice}</div>}{error&&<div className="notice warn" role="alert">{error}</div>}
 <Button variant="outline" disabled={busy} onClick={onBack}>返回文档列表</Button>
 </div>;
}
