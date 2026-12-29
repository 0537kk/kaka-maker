import React,{useEffect,useRef,useState} from 'react';
import {api,auth} from '../api.js';
import {Button,Field,Input} from '../components.jsx';
const MAX=8*1024*1024,HASH=/^[a-f0-9]{64}$/;
const labels={pdf:'PDF页',docx:'DOCX正文段落',txt:'TXT行'};
function b64(bytes){let s='';for(let i=0;i<bytes.length;i+=32768)s+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(s);}
function transport(){return location.protocol==='https:'||location.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname);}
export default function KnowledgeFileImport({scope,library,onBack,onImported}){
 const [file,setFile]=useState(null),[format,setFormat]=useState(''),[title,setTitle]=useState(''),[confirmed,setConfirmed]=useState(false),[commit,setCommit]=useState(false),[preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const alive=useRef(true),lock=useRef(false),token=useRef(auth.token);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const base='/'+scope+'/knowledge-docs';
 function select(e){
  if(lock.current)return;const f=e.target.files?.length===1?e.target.files[0]:null;e.target.value='';setFile(null);setFormat('');setPreview(null);setCommit(false);setConfirmed(false);setError('');
  if(!f)return;
  const ext=f.name.split('.').at(-1).toLowerCase();
  if(!Object.hasOwn(labels,ext)||f.size<1||f.size>MAX){setError('请选择单个8 MiB以内的 TXT、DOCX 或带文字层的 PDF。');return;}
  setFile(f);setFormat(ext);setTitle(f.name.replace(/\.[^.]+$/,'').slice(0,120));
 }
 async function action(kind){
  if(lock.current||!alive.current||!library?.canEdit)return;
  if(!transport()){setError('文件导入需要 HTTPS 安全通道（本机开发例外）。');return;}
  if(kind==='preview'&&(!file||!confirmed||!title.trim())||kind==='commit'&&(!preview||!commit))return;
  lock.current=true;setBusy(true);setError('');
  try{
   if(kind==='preview'){
    const bytes=new Uint8Array(await file.arrayBuffer());if(!alive.current||bytes.length!==file.size)return;
    if(token.current!==auth.token)throw Error('登录会话已变化，请重新操作。');
    const payload=await api(base+'/import-preview',{method:'POST',body:{kb_id:library.id,title:title.trim(),format,content_base64:b64(bytes),confirmed:true},...(token.current?{expectedToken:token.current}:{})});
    if(!alive.current)return;const d=payload?.data;
    if(!d||d.format!==format||d.title!==title.trim()||typeof d.preview_id!=='string'||!/^[a-f0-9]{48}$/.test(d.preview_id)||!HASH.test(d.digest||'')||!HASH.test(d.sha256||'')||d.size_bytes!==file.size||typeof d.content!=='string'||!d.content.trim()||d.content.length>50000||!Array.isArray(d.segments)||!Number.isSafeInteger(d.total_units)||!Number.isSafeInteger(d.empty_units))throw Error('服务器未返回可核对的真实解析预览。');
    setPreview(d);setFile(null);setConfirmed(false);setCommit(false);
   }else{
    const d=(await api(base+'/import',{method:'POST',body:{kb_id:library.id,preview_id:preview.preview_id,expected_digest:preview.digest,confirm_import:true},...(token.current?{expectedToken:token.current}:{})}))?.data;
    if(!alive.current)return;if(!d||d.kb_id!==library.id||d.content!==preview.content||d.source?.sha256!==preview.sha256)throw Error('服务器未确认导入精确预览，请先核对文档列表，不要盲目重复。');
    onImported?.('已导入核对的真实正文。原文件未留存；学生可见已按服务器规则撤回，需重新审核。');
   }
  }catch(e){if(alive.current)setError(e.message||'文件导入未完成，请重新核对。');}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 if(!library?.canEdit)return null;
 return <div className="stack" style={{gap:12}} data-testid="knowledge-file-import">
  <h3>导入本地文件正文</h3><div className="notice info">仅上传明确选择的一个本地文件到本机构服务端解析，不发送到模型或第三方；原文件不保存。DOCX仅正文（包括表格正文），PDF仅实际文字层、最多64页，不进行OCR或转换图片。失败不会制造正文。</div>
  <Field label="选择本地知识文件"><input type="file" accept=".txt,.docx,.pdf,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" disabled={busy} onChange={select}/></Field>
  {file?<div className="small muted">已选择：{file.name} · {(file.size/1024).toFixed(1)} KiB（未上传）</div>:null}
  {!preview?<><Field label="文档标题"><Input aria-label="导入文档标题" maxLength={120} value={title} disabled={busy} onChange={e=>{setTitle(e.target.value);setConfirmed(false);}}/></Field>
   <label className="row"><input type="checkbox" checked={confirmed} disabled={!file||busy} onChange={e=>setConfirmed(e.target.checked)}/> 我有权使用所选文件，明确同意将其发送给本机构服务器进行文字解析，不含不应共享的敏感或未授权资料。</label>
   <Button disabled={!file||!title.trim()||!confirmed||busy} loading={busy} onClick={()=>action('preview')}>解析并预览正文</Button>
  </>:<section className="card stack" data-testid="knowledge-file-preview" style={{padding:12,gap:8}}>
   <b>{preview.title} · {labels[preview.format]}</b><div className="small muted">实际 {preview.segments.length} 个有文字来源 · {preview.total_units} 个单元 · {preview.empty_units} 个无可提取文字 · SHA256 {preview.sha256.slice(0,16)}…</div>
   {preview.empty_units>0&&<div className="notice warn">存在无可提取正文的页/段/行，不会假装识别图片内容或进行OCR。</div>}
   <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:360,overflow:'auto',padding:10,background:'#f8fbff'}}>{preview.content}</pre>
   <label className="row"><input type="checkbox" checked={commit} disabled={busy} onChange={e=>setCommit(e.target.checked)}/> 我已核对真实解析正文及来源，明确保存到当前知识库。新增文档不会自动向学生开放，也不会自动建立外部向量。</label>
   <Button disabled={!commit||busy} loading={busy} onClick={()=>action('commit')}>确认导入所示正文</Button>
  </section>}
  {error&&<div role="alert" className="notice warn">{error}</div>}<Button variant="outline" disabled={busy} onClick={onBack}>返回文档列表</Button>
 </div>;
}
