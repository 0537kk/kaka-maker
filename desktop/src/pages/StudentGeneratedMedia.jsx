import React,{useEffect,useRef,useState} from 'react';
import {k} from '../cloud.js';
import {requestProjectMedia} from '../classroom-work.mjs';
import {MEDIA_REVIEW_STATE,mediaRequestId,unwrapMediaReply} from './StudentInputMediaReview.jsx';
import AudioOptions,{mediaInstruction} from './AudioOptions.jsx';
import {Icon} from '../components/Icons.jsx';
const kindLabels={image:'图片',audio:'WAV 语音',video:'视频'};
const opNames={vision_input:'图片理解输入',asr_input:'语音转写输入',image_output:'生成图片',audio_output:'生成音频'};
export default function StudentGeneratedMedia({tool,session,projectId,generation,notify,onSaved,onClose}){
 const env={projectId,expectedEpoch:session?.epoch,expectedGeneration:generation},kind=tool.kind;
 const [policy,setPolicy]=useState(null),[rows,setRows]=useState([]),[page,setPage]=useState(1),[total,setTotal]=useState(0),[loading,setLoading]=useState(true);
 const [prompt,setPrompt]=useState(''),[accepted,setAccepted]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[saved,setSaved]=useState(null);
 const [options,setOptions]=useState({}),text=mediaInstruction(tool.slot,prompt,options);
 const alive=useRef(true),lock=useRef(false),seq=useRef(0),retry=useRef(null);
 const request=(action,extra={})=>{if(!k.mediaReview?.request)throw Error('当前桌面未安装安全媒体审核入口，请联系管理员更新。');return k.mediaReview.request({action,...env,...extra}).then(unwrapMediaReply);};
 async function refresh(p=page){
  const n=++seq.current;setLoading(true);setAccepted(false);setError('');
  try{const [cfg,list]=await Promise.all([request('status'),request('list',{page:p})]);if(!alive.current||seq.current!==n)return;
   setPolicy(cfg?.[kind]??null);setRows(list?.rows??[]);setTotal(list?.total??0);setPage(p);
  }catch(e){if(alive.current&&seq.current===n){setPolicy(null);setRows([]);setError(e.message||'无法核对审核状态。');}}
  finally{if(alive.current&&seq.current===n)setLoading(false);}
 }
 useEffect(()=>{alive.current=true;void refresh(1);return()=>{alive.current=false;seq.current++;};},[]);
 const ready=kind!=='video'&&policy?.ready===true&&!loading&&policy?.model===tool.slot;
 async function generate(){
  if(!ready||!accepted||!text||text.length>2000||busy||lock.current)return;
  const pin=policy.binding_version,signature=JSON.stringify([kind,text,pin]);
  if(!retry.current||retry.current.signature!==signature)retry.current={signature,id:mediaRequestId()};
  const id=retry.current.id;setBusy(true);lock.current=true;setAccepted(false);setError('');setNotice('');
  try{
   const endpoint=kind==='image'?'/api/org/ai/image-generate':'/api/org/ai/audio-generate';
   const res=await requestProjectMedia(k,endpoint,projectId,{prompt:text,model:tool.slot,request_id:id,confirmed_org_review:true,expected_binding_version:pin},session?.epoch,generation),v=res?.data;
   if(!alive.current)return;
   if(!v?.review||!['pending_review','approved_review','review_unavailable'].includes(v.status)||!Number.isSafeInteger(v.points)||Object.hasOwn(v,'url'))throw Error('没有收到可核对的机构审核回执；请先核对用量，不要新建重复请求。');
   setNotice(`真实生成用量：${v.points} 积分。当前${MEDIA_REVIEW_STATE[v.review.status]||'状态待核对'}；仅审核通过后可明确保存原件。若审核未通过，不能视为供应商退款。`);
   setRows(old=>[v.review,...old.filter(x=>x.id!==v.review.id)]);
   await refresh(1);
  }catch(e){if(alive.current)setError((e.message||'生成未确认。')+' 请求不会自动重发；如状态未明，先刷新审核队列与积分，同一提示词/绑定重试沿用原请求编号。');}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 async function mutate(r,action){
  if(lock.current||busy)return;
  if(action==='withdraw'&&!window.confirm('确认撤回这份审核并清除短期审核原件？这不会退还已发生的生成积分。'))return;
  if(action==='save'&&!window.confirm('确认读取已审核的确切原件并保存到当前作品？'))return;
  lock.current=true;setBusy(true);setError('');
  try{
   const result=await request(action,{reviewId:r.id,revision:r.revision,confirm:true,...(action==='save'?{expectedHash:r.sha256}:{})});
   if(!alive.current)return;
   if(action==='save'){if(typeof result?.path!=='string'||!result.path)throw Error('未确认本机文件保存结果。');setSaved({path:result.path,kind:r.format==='png'?'image':'audio'});setNotice('已将审核通过的确切原件保存至当前作品。');await onSaved?.(result);notify?.('已保存已审核的媒体原件。','success');}
   else setRows(old=>old.map(x=>x.id===r.id?result:x));
  }catch(e){if(alive.current){setError(e.message||'未能完成已确认操作，请刷新。');}}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 return <div className="km-modal-overlay" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)onClose?.();}}><section className="km-media-modal" role="dialog" aria-label={tool.label+' · 学生人工审核'} data-testid="student-generated-media">
 <div className="km-modal-head"><div><span className="km-modal-ico"><Icon name="shield" size={18}/></span><div><h3>{tool.label} · 学生媒体审核</h3><p>真实生成先进入本机构人工审核，批准后才可保存到本人当前作品。</p></div></div><button className="km-icon-btn" aria-label="关闭媒体生成" disabled={busy} onClick={onClose}>×</button></div>
 <div className="km-media-model-line"><b>{loading?'正在核对独立交付配置…':ready?policy.provider+' · '+policy.upstream_model:'未开通可验证的学生媒体交付'}</b><button className="km-ghost-btn" disabled={busy||loading} onClick={()=>void refresh(1)}>刷新配置及审核</button></div>
 {!ready&&!loading&&<p className="km-media-notice" role="status">{kind==='video'?'学生视频暂未具备经核实的人工审核交付协议，不会发送新付费请求。':'请平台管理员明确绑定支持'+kindLabels[kind]+'内联原件的真实模型，并启用独立学生人工审核交付；当前不会发送付费生成。'}</p>}
 {kind!=='video'&&<><label className="km-media-label">生成提示词<textarea className="km-media-prompt" aria-label="学生媒体生成提示词" rows={3} maxLength={2000} value={prompt} disabled={busy||!ready} onChange={e=>{setPrompt(e.target.value);setAccepted(false);}}/></label>
 {kind==='audio'&&<AudioOptions slot={tool.slot} options={options} disabled={!ready||busy} onChange={next=>{setOptions(next);setAccepted(false);}}/>}
 {text.length>2000&&<p className="km-media-notice" role="alert">生成内容含声音设置不能超过 2000 字。</p>}
 <label className="vision-confirm"><input type="checkbox" aria-label="确认生成结果先交机构人工审核" checked={accepted} disabled={busy||!ready||!text||text.length>2000} onChange={e=>setAccepted(e.target.checked)}/><span>我确认向已核对的模型发送这段无私密信息的提示词{kind==='audio'&&'和声音设置'}，并允许本机构有权审核员查看本次生成原件。实际生成按模型扣机构积分，审核通过之前不会显示或保存原始结果。</span></label>
 <button className="km-btn" disabled={!ready||busy||!accepted||!text||text.length>2000} onClick={generate}>{busy?'处理中…':'确认生成并送人工审核'}</button></>}
 {error&&<p className="km-media-notice is-error" role="alert">{error}</p>}{notice&&<p className="km-media-status" role="status">{notice}</p>}
 <div style={{marginTop:18}}><b>本人当前课堂/个人范围的审核记录</b><p className="km-media-footnote">审核及原件最长保留 24 小时。待审或拒绝的输出不可读取；撤回或过期不自动退还已发生费用。</p>
 {!rows.length&&!loading&&<p>暂无此范围审核记录。</p>}
 {rows.map(r=><div key={r.id} className="km-media-result-meta" data-testid={'student-media-review-'+r.id} style={{padding:'8px 0',borderTop:'1px solid var(--line,#ddd)'}}><b>#{r.id} · {opNames[r.operation]||'媒体'} · {MEDIA_REVIEW_STATE[r.status]}</b><span>{r.points!==null?'已记录 '+r.points+' 积分 · ':''}有效截止 {new Date(r.expires_at).toLocaleString()}</span><div className="km-media-actions">
 {r.direction==='output'&&r.status==='approved'&&Date.parse(r.expires_at)>Date.now()&&<button className="km-btn" disabled={busy||loading} onClick={()=>mutate(r,'save')}>保存已审核原件至当前作品</button>}
 {['pending','approved'].includes(r.status)&&<button className="km-ghost-btn" disabled={busy||loading} onClick={()=>mutate(r,'withdraw')}>撤回审核</button>}</div></div>)}
 {total>100&&<div className="km-media-actions"><button className="km-ghost-btn" disabled={busy||loading||page<=1} onClick={()=>refresh(page-1)}>上一页</button><span>第 {page} 页</span><button className="km-ghost-btn" disabled={busy||loading||page*100>=total} onClick={()=>refresh(page+1)}>下一页</button></div>}</div>
 {saved&&<div className="km-media-result"><b>已保存 {saved.path}</b>{saved.kind==='image'?<img className="km-media-image" src={'kaka://'+projectId+'/'+saved.path} alt="已审核并保存的图片"/>:<audio controls preload="metadata" src={'kaka://'+projectId+'/'+saved.path}/>}</div>}
 <div className="km-media-actions"><button className="km-ghost-btn" disabled={busy} onClick={onClose}>关闭</button></div>
 </section></div>;
}
