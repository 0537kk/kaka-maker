import React,{useEffect,useRef,useState} from 'react';
import {api,auth,fmtTime,useAuth} from '../api.js';
import {can} from '../permissions.js';
import {secureAuthOrigin} from './account-security-policy.js';
import {Badge,Button} from '../components.jsx';
const ROOT='/org/media-reviews',POLICY='/admin/student-media-policy',HASH=/^[a-f0-9]{64}$/;
const states={generating:'生成处理中',pending:'待审核',approved:'已通过',rejected:'已拒绝',consumed:'已使用',expired:'已过期',retired:'已撤回或失效',failed:'未成功'};
const operations={vision_input:'图片理解输入',asr_input:'语音转写输入',image_output:'生成图片',audio_output:'生成音频'};
const positive=id=>Number.isSafeInteger(id)&&id>0;
const isDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v));
export function parseMediaReview(v){
 if(!v||!positive(v.id)||!positive(v.student_id)||!Object.hasOwn(operations,v.operation)||!Object.hasOwn(states,v.status)||!positive(v.revision)||
 !Number.isSafeInteger(v.size_bytes)||v.size_bytes<0||v.size_bytes>5*1024*1024||v.format!==(v.operation==='vision_input'||v.operation==='image_output'?'png':'wav')||
 !isDate(v.created_at)||!isDate(v.expires_at)||Date.parse(v.expires_at)<=Date.parse(v.created_at)||v.sha256!==null&&(typeof v.sha256!=='string'||!HASH.test(v.sha256))||
 ['pending','approved'].includes(v.status)&&(!positive(v.size_bytes)||!v.sha256)||v.meeting_id!==null&&!positive(v.meeting_id))throw Error('未能核对媒体审核记录。');
 return {id:v.id,student_id:v.student_id,operation:v.operation,status:v.status,revision:v.revision,size_bytes:v.size_bytes,format:v.format,sha256:v.sha256,created_at:v.created_at,expires_at:v.expires_at,meeting_id:v.meeting_id,points:Number.isSafeInteger(v.points)&&v.points>=0?v.points:null};
}
async function previewExact(row,token,signal){
 if(!secureAuthOrigin()||!token||auth.token!==token||!globalThis.crypto?.subtle)throw Error('媒体原件必须通过安全的已登录连接核对。');
 const mime=row.format==='png'?'image/png':'audio/wav';
 const res=await fetch('/api'+ROOT+'/'+row.id+'/content',{method:'GET',headers:{Authorization:'Bearer '+token,Accept:mime},redirect:'error',credentials:'omit',cache:'no-store',signal});
 if(!res.ok||res.headers.get('content-type')!==mime||res.headers.get('x-content-sha256')!==row.sha256||auth.token!==token)throw Error('媒体原件已失效或没有预览权限，请刷新。');
 const reader=res.body?.getReader();if(!reader)throw Error('无法核对媒体原件。');let n=0,parts=[];
 try{while(true){const {value,done}=await reader.read();if(done)break;n+=value.length;if(n>row.size_bytes)throw Error('媒体大小与审核记录不一致。');parts.push(value);}}finally{await reader.cancel().catch(()=>{});}
 if(n!==row.size_bytes||auth.token!==token)throw Error('媒体大小或会话已变化。');
 const all=new Uint8Array(n);let at=0;for(const p of parts){all.set(p,at);at+=p.length;}
 const sum=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',all)),x=>x.toString(16).padStart(2,'0')).join('');
 if(sum!==row.sha256||auth.token!==token)throw Error('媒体原件 SHA-256 核对失败。');
 return URL.createObjectURL(new Blob([all],{type:mime}));
}
export function StudentMediaReviewPanel({user}){
 const permitted=user?.role==='org_admin'&&can(user,'student_protection.manage'),owner=permitted?user.org_id+':'+user.id:null,ownerRef=useRef(owner);ownerRef.current=owner;
 const [state,setState]=useState(null),[status,setStatus]=useState('pending'),[page,setPage]=useState(1),[selected,setSelected]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[preview,setPreview]=useState(null),[confirmed,setConfirmed]=useState(false);
 const alive=useRef(true),seq=useRef(0),lock=useRef(false),objectUrl=useRef(null),controller=useRef(null);
 const current=(o,n,t)=>alive.current&&ownerRef.current===o&&seq.current===n&&auth.token===t;
 function clearPreview(){controller.current?.abort();controller.current=null;if(objectUrl.current)URL.revokeObjectURL(objectUrl.current);objectUrl.current=null;setPreview(null);setConfirmed(false);}
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;controller.current?.abort();if(objectUrl.current)URL.revokeObjectURL(objectUrl.current);};},[]);
 async function load(p=page){
  const o=owner,n=++seq.current,t=auth.token;if(!o||!t)return;clearPreview();setSelected(null);setLoading(true);setError('');
  try{if(!secureAuthOrigin())throw Error('媒体审核仅支持安全云端连接。');const params=new URLSearchParams({page:String(p),page_size:'20',...(status?{status}:{})});const r=await api(ROOT+'?'+params,{privateRequest:true,expectedToken:t});
   if(!current(o,n,t))return;if(!Array.isArray(r?.data)||!Number.isSafeInteger(r.total)||r.total<0)throw Error('未能核对机构媒体审核列表。');
   setState({owner:o,rows:r.data.map(parseMediaReview),total:r.total});setPage(p);
  }catch(e){if(current(o,n,t)){setState(null);setError(e.message||'无法读取媒体审核。');}}
  finally{if(current(o,n,t))setLoading(false);}
 }
 useEffect(()=>{setPage(1);setState(null);setNotice('');if(owner)void load(1);},[owner,status]);
 useEffect(()=>{if(!selected)return;const timeout=setTimeout(()=>{clearPreview();setSelected(null);},Math.max(0,Date.parse(selected.expires_at)-Date.now()));return()=>clearTimeout(timeout);},[selected]);
 async function view(r){
  if(lock.current||!['pending','approved'].includes(r.status)||Date.parse(r.expires_at)<=Date.now())return;
  clearPreview();const o=owner,n=++seq.current,t=auth.token,c=new AbortController();controller.current=c;setSelected(r);setBusy(true);lock.current=true;setError('');
  try{const url=await previewExact(r,t,c.signal);if(!current(o,n,t)||c.signal.aborted){URL.revokeObjectURL(url);return;}objectUrl.current=url;setPreview({id:r.id,sha:r.sha256,url,format:r.format});}
  catch(e){if(current(o,n,t)&&e.name!=='AbortError')setError(e.message||'审核原件不可用。');}
  finally{lock.current=false;if(current(o,n,t))setBusy(false);}
 }
 async function decide(r,decision){
  if(lock.current||!confirmed||r.status!=='pending'||Date.parse(r.expires_at)<=Date.now()||decision==='approved'&&(preview?.id!==r.id||preview?.sha!==r.sha256))return;
  const o=owner,t=auth.token,n=seq.current;lock.current=true;setBusy(true);setConfirmed(false);setError('');
  try{const v=parseMediaReview((await api(ROOT+'/'+r.id+'/decision',{method:'POST',body:{revision:r.revision,decision,confirm:true},privateRequest:true,expectedToken:t})).data);
   if(!current(o,n,t)||v.id!==r.id||v.status!==decision)return;setNotice(decision==='approved'?'已登记人工审核通过。学生仍需再次确认外部发送，或明确保存生成原件。':'已记录拒绝审核，短期原件不再可访问。已发生的真实生成费用不自动退款。');await load(page);
  }catch(e){if(current(o,n,t)){await load(page);setError(e.message||'审核状态可能变化；刷新后重新核对，不自动提交。');}}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 if(!owner)return null;const list=state?.owner===owner?state.rows:[],total=state?.owner===owner?state.total:0;
 return <section className="card" style={{marginTop:18,padding:16}} data-testid="student-media-review-admin"><div className="row between wrap"><div><h3>学生媒体人工审核</h3><p className="small muted">仅当前机构的逐份媒体，请在明确同意范围内人工核对。审核不等于自动内容分类或法律证明。</p></div><Button variant="outline" size="sm" loading={loading} disabled={busy} onClick={()=>load(page)}>刷新媒体审核</Button></div>
 <label className="small">审核状态 <select aria-label="媒体审核状态" value={status} disabled={busy} onChange={e=>setStatus(e.target.value)}><option value="">全部</option>{Object.entries(states).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 {notice&&<p className="notice info" role="status">{notice}</p>}{error&&<p className="notice warn" role="alert">{error}</p>}{!list.length&&!loading&&<p className="small muted">此筛选暂无记录。</p>}
 <div className="stack" style={{marginTop:10}}>{list.map(r=><div className="row between wrap" key={r.id} style={{borderTop:'1px solid #dfe5ed',paddingTop:9}} data-testid={'admin-media-review-'+r.id}><div><b>#{r.id} · 学员编号 {r.student_id} · {operations[r.operation]}</b> <Badge>{states[r.status]}</Badge><div className="small muted">{r.format.toUpperCase()} · {Math.ceil(r.size_bytes/1024)} KiB · 截止 {fmtTime(r.expires_at)}{r.points!==null?' · 已记录 '+r.points+' 积分':''}</div></div>{['pending','approved'].includes(r.status)&&<Button variant="outline" size="sm" disabled={busy} onClick={()=>view(r)}>明确查看审核原件</Button>}</div>)}</div>
 {total>20&&<div className="row between"><Button variant="outline" disabled={busy||loading||page<=1} onClick={()=>load(page-1)}>上一页</Button>第 {page} 页<Button variant="outline" disabled={busy||loading||page*20>=total} onClick={()=>load(page+1)}>下一页</Button></div>}
 {selected&&<div className="notice info" style={{display:'block',marginTop:12}} data-testid="admin-media-review-detail"><div className="row between"><b>确切原件 #{selected.id} · {operations[selected.operation]}</b><Button variant="outline" size="sm" disabled={busy} onClick={()=>{clearPreview();setSelected(null);}}>关闭原件</Button></div><p className="small" style={{overflowWrap:'anywhere'}}>SHA-256：{selected.sha256}</p>{preview&&preview.id===selected.id&&preview.format==='png'?<img src={preview.url} alt="核验通过的确切审核图片" style={{maxWidth:'100%',maxHeight:360}}/>:preview&&preview.id===selected.id?<audio controls preload="metadata" src={preview.url}/>:<p>未获取已核对的原件。</p>}
 {selected.status==='pending'&&<><label className="row small"><input type="checkbox" aria-label="确认本次媒体人工审核决定" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>我已明确核对当前记录及审核决定；不批准任何其他媒体。</label><div className="row wrap"><Button disabled={!confirmed||busy||preview?.id!==selected.id||Date.parse(selected.expires_at)<=Date.now()} onClick={()=>decide(selected,'approved')}>确认审核通过</Button><Button variant="danger" disabled={!confirmed||busy} onClick={()=>decide(selected,'rejected')}>确认拒绝并清理</Button></div></>}
 </div>}
 </section>;
}
const configurations={image:['图片','png','kaka-image'],audio:['音频','wav','kaka-voice'],video:['视频',null,'kaka-video']};
export function parseMediaPolicy(v){if(!v||typeof v!=='object')throw Error('未能核对学生媒体交付配置。');const answer={};for(const [kind,[label,format,model]] of Object.entries(configurations)){const r=v[kind];if(!r||r.model!==model||r.format!==format||typeof r.ready!=='boolean'||typeof r.enabled!=='boolean'||kind==='video'&&(r.ready||r.enabled)||r.binding_version!==null&&(typeof r.binding_version!=='string'||!HASH.test(r.binding_version))||r.binding_version!==null&&(typeof r.provider!=='string'||typeof r.upstream_model!=='string'||r.upstream_model.length>128)||r.ready&&(!r.enabled||!r.binding_version))throw Error('未能核对学生媒体交付配置。');answer[kind]={kind,label,format,model,ready:r.ready,enabled:r.enabled,provider:r.provider??null,upstream_model:r.upstream_model??null,binding_version:r.binding_version,reason:r.reason};}return answer;}
export default function StudentMediaPolicyPanel({refreshKey}){
 const {user}=useAuth()||{},allowed=user?.role==='platform_admin'&&can(user,'ai.manage');
 const [data,setData]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[decision,setDecision]=useState(null),[confirm,setConfirm]=useState(false),[error,setError]=useState('');
 const active=useRef(true),lock=useRef(false),seq=useRef(0);
 async function load(){const n=++seq.current,t=auth.token;setLoading(true);setDecision(null);setConfirm(false);setError('');try{if(!secureAuthOrigin())throw Error('媒体配置仅支持安全连接。');const result=parseMediaPolicy((await api(POLICY,{privateRequest:true,expectedToken:t})).data);if(active.current&&seq.current===n&&t===auth.token)setData(result);}catch(e){if(active.current&&seq.current===n){setData(null);setError(e.message);}}finally{if(active.current&&seq.current===n)setLoading(false);}}
 useEffect(()=>{active.current=true;if(allowed)void load();return()=>{active.current=false;seq.current++;};},[allowed,refreshKey]);
 async function save(){if(!confirm||!decision||lock.current||!data)return;const d=decision,t=auth.token;lock.current=true;setBusy(true);setConfirm(false);setError('');
  try{const result=parseMediaPolicy((await api(POLICY+'/'+d.kind,{method:'PUT',privateRequest:true,expectedToken:t,body:{enabled:d.enabled,confirm_inline_output:true,expected_binding_version:d.pin}})).data);if(active.current&&t===auth.token){setData(result);setDecision(null);}}
  catch(e){if(active.current){await load();setError(e.message||'绑定已变化，请刷新后重新确认。');}}
  finally{lock.current=false;if(active.current)setBusy(false);}
 }
 if(!allowed)return null;
 return <section className="card" style={{marginTop:12,padding:15}} data-testid="student-media-policy"><div className="row between"><div><h3>学生生成媒体 · 独立审核交付</h3><p className="small muted">只有明确核实当前真实模型能返回规范内联字节，才能启用学生生成并送机构人工审核。此处不探测、不调用模型、不自动开启任何原模型。</p></div><Button variant="outline" size="sm" loading={loading} disabled={busy} onClick={load}>刷新审核交付配置</Button></div>
 {error&&<p className="notice warn" role="alert">{error}</p>}{data&&Object.values(data).map(r=><div key={r.kind} className="row between wrap" style={{borderTop:'1px solid #dfe5ed',padding:'10px 0'}}><div><b>{r.label} · {r.model}</b> <Badge tone={r.ready?'green':'gray'}>{r.ready?'已核实交付':'未开通'}</Badge><div className="small muted">{r.kind==='video'?'暂未有可核实的视频审核交付协议，不开放学生新生成。':r.binding_version?r.provider+' · '+r.upstream_model+' · '+r.format.toUpperCase()+' 内联原件':'尚未绑定可核对的真实模型'}</div></div>{r.kind!=='video'&&<Button variant="outline" disabled={busy||loading||!r.enabled&&!r.binding_version} onClick={()=>{setDecision({kind:r.kind,enabled:!r.enabled,pin:r.binding_version});setConfirm(false);}}>{r.enabled?'停用学生审核交付':'明确启用学生审核交付'}</Button>}</div>)}
 {decision&&<div className="notice info" style={{display:'block'}}><b>{data[decision.kind].label} · {decision.enabled?'启用确切绑定':'停用当前交付'}</b><p className="small">{decision.enabled?'我已独立核实当前真实供应商及模型实际返回规范 '+data[decision.kind].format.toUpperCase()+' 内联原件，不依赖任意外部下载URL。学生生成结果必须先人工审核。模型、价格、连接或密钥变化后需要重新确认。':'停用后不再接受新学生生成，不变更原成人模型，也不撤销已实际发生的用量。'}</p><label><input type="checkbox" aria-label="确认学生媒体审核交付设置" checked={confirm} disabled={busy} onChange={e=>setConfirm(e.target.checked)}/> 明确确认此配置</label><div className="row" style={{marginTop:8}}><Button variant="outline" disabled={busy} onClick={()=>setDecision(null)}>取消</Button><Button disabled={!confirm||busy} onClick={save}>保存审核交付配置</Button></div></div>}
 </section>;
}
