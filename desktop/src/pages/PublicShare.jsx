import {protectionAccess,CONSENT_MESSAGE} from '../student-protection.mjs';
import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import {prepareVisionImage} from '../vision-image.mjs';
import './PublicShare.css';

const ROLE_SET=new Set(['student','teacher','org_admin']);
const positive=x=>Number.isSafeInteger(x)&&x>0;
const CONFIRMATIONS=[
 ['confirm_public_content','我确认仅公开下方匿名标题、说明和选定截图，不包含姓名、学校、联系方式、账号、位置或其他隐私。'],
 ['confirm_authorized_content','我已核对本次拟公开内容具有适用的对外展示授权，并符合本机构公开规则。'],
 ['confirm_image_rights','我确认没有未经许可的肖像、照片、个人资料或第三方图片。'],
 ['confirm_copyright','我确认展示内容为原创或已获得必要版权和展示许可。'],
];
const STATUS={pending:'等待机构审核',approved:'审核通过',rejected:'审核未通过',revoked:'已撤销'};
const LINK_STATUS={not_issued:'尚未生成链接',active:'链接生效',expired:'链接已到期',unavailable:'链接已失效或不可用'};
const freshChecks=()=>Object.fromEntries([...CONFIRMATIONS.map(([key])=>key),'confirm_image_from_work'].map(key=>[key,false]));
function message(e){return e?.message||'请求尚未确认，请刷新分享状态后重试。';}
function unwrap(r){if(!r?.ok)throw Object.assign(Error(r?.error?.message||r?.error||'公开分享请求未成功。'),{code:r?.error?.code||r?.code,status:r?.status});return r.data;}
function when(v){if(!v||!Number.isFinite(Date.parse(v)))return '—';return new Date(v).toLocaleString();}
function safeResultUrl(value){
 try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&!u.search&&!u.hash&&/\/share\/[A-Za-z0-9_-]{43}$/.test(u.pathname)?value:null;}catch{return null;}
}
export function publicShareAccess(session){
 const u=session?.user,o=session?.org,a=Array.isArray(session?.capabilities)?session.capabilities:null,b=Array.isArray(u?.capabilities)?u.capabilities:null,c=new Set(a&&b?a.filter(x=>b.includes(x)):a||b||[]);
 return Boolean(ROLE_SET.has(u?.role)&&u.status==='active'&&o?.status==='active'&&positive(Number(u.id))&&positive(Number(o.id))&&Number(u.org_id)===Number(o.id)&&['work.manage','work.read','class.read','public_share.manage'].every(x=>c.has(x)));
}
export default function PublicShare({session,projectId,notify,onClose}){
 const env={projectId,expectedEpoch:session?.epoch};
 const [data,setData]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[stale,setStale]=useState(false);
 const [title,setTitle]=useState(''),[description,setDescription]=useState(''),[image,setImage]=useState(null),[preparing,setPreparing]=useState(false),[imageError,setImageError]=useState(''),[checks,setChecks]=useState(freshChecks);
 const [selectedId,setSelectedId]=useState(null),[preview,setPreview]=useState(null),[previewLoading,setPreviewLoading]=useState(false),[previewError,setPreviewError]=useState('');
 const [now,setNow]=useState(()=>Date.now());
 const [days,setDays]=useState('7'),[confirmedIssue,setConfirmedIssue]=useState(false),[link,setLink]=useState(null),[revokeOpen,setRevokeOpen]=useState(false),[reason,setReason]=useState('');
 const alive=useRef(true),lock=useRef(false),fileSeq=useRef(0);
 const shareAllowed=protectionAccess(session,now).public_share,shareAllowedRef=useRef(shareAllowed);shareAllowedRef.current=shareAllowed;
 const published=data?.work?.status==='published'?data.work.published_revision:null;
 const selected=data?.shares.find(s=>s.id===selectedId)||null;
 const activeRequest=data?.shares.some(s=>['pending','approved'].includes(s.status));
 const formReady=Boolean(shareAllowed&&data&&published&&positive(published.id)&&!activeRequest&&!loading&&!busy&&!stale&&!preparing&&title.trim()&&title.length<=80&&description.length<=400&&CONFIRMATIONS.every(([key])=>checks[key])&&(!image||checks.confirm_image_from_work));
 const previewReady=Boolean(selected&&(!selected.has_image||preview?.hash===selected.image_hash));
 const validDays=positive(Number(days))&&Number(days)<=30;
 const expiredLocally=s=>s?.link_state==='active'&&Number.isFinite(Date.parse(s.expires_at))&&Date.parse(s.expires_at)<=now;
 const canIssue=Boolean(shareAllowed&&!expiredLocally(selected)&&selected?.can_issue&&selected.status==='approved'&&published?.id===selected.revision_id&&previewReady&&validDays&&confirmedIssue&&!loading&&!busy&&!stale&&!previewLoading);
 const rotating=selected?.link_state==='active';
 const publicShareUrl=shareAllowed&&link?.shareId===selected?.id&&selected?.link_state==='active'&&Number.isFinite(Date.parse(link.expires_at))&&Date.parse(link.expires_at)>now?link.url:null;
 useEffect(()=>{if(!shareAllowed){fileSeq.current++;setImage(null);setPreparing(false);setLink(null);setConfirmedIssue(false);setChecks(freshChecks());}},[shareAllowed]);
 function clearSelection(){
   setSelectedId(null);setPreview(null);setPreviewError('');setPreviewLoading(false);setConfirmedIssue(false);setLink(null);setRevokeOpen(false);setReason('');
 }
 async function load(page=1){
   if(!alive.current||lock.current)return;
   lock.current=true;setLoading(true);setError('');setData(null);setStale(false);setChecks(freshChecks());clearSelection();
   try{
     const r=unwrap(await k.sharing.list({...env,page}));
     if(!alive.current)return;
     if(!r?.work||!Array.isArray(r.shares)||!positive(r.page)||!positive(r.page_size)||!Number.isSafeInteger(r.total))throw Error('服务器未返回可核对的分享记录。');
     setData(r);setNow(Date.now());
   }catch(e){if(alive.current){setError(message(e));setStale(true);}}
   finally{lock.current=false;if(alive.current)setLoading(false);}
 }
 useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;fileSeq.current++;};},[]);
 // Do not present a known expired one-time URL as current even if the drawer
 // sits open for a long time. Server status remains authoritative on refresh.
 useEffect(()=>{
   const dates=(data?.shares||[]).filter(s=>s.link_state==='active').map(s=>Date.parse(s.expires_at)).filter(t=>Number.isFinite(t)&&t>now);
   if(!dates.length)return;
   const delay=Math.min(2_147_000_000,Math.max(1,Math.min(...dates)-Date.now()+5));
   const timer=setTimeout(()=>setNow(Date.now()),delay);
   return()=>clearTimeout(timer);
 },[data,now]);

 function edit(setter,value){setter(value);setChecks(freshChecks());}
 async function chooseImage(e){
   if(lock.current||!shareAllowedRef.current)return;
   const file=e.currentTarget.files?.length===1?e.currentTarget.files[0]:null,seq=++fileSeq.current;e.currentTarget.value='';
   setChecks(freshChecks());setImage(null);setImageError('');
   if(!file){setPreparing(false);return;}
   setPreparing(true);const current=()=>alive.current&&seq===fileSeq.current&&!lock.current;
   try{const prepared=await prepareVisionImage(file,{active:current});if(current())setImage(prepared);}
   catch(error){if(current())setImageError(message(error));}
   finally{if(current())setPreparing(false);}
 }
 function removeImage(){if(lock.current)return;fileSeq.current++;setImage(null);setImageError('');setPreparing(false);setChecks(freshChecks());}
 async function mutate(action,args,onSuccess){
   if(!alive.current||lock.current)return;
   lock.current=true;setBusy(true);setError('');
   try{const r=unwrap(await k.sharing[action](args));if(alive.current){if(action!=='revoke'&&!shareAllowedRef.current){setError(CONSENT_MESSAGE);setStale(true);setLink(null);}else onSuccess(r);}}
   catch(e){if(alive.current){setError(message(e)+'。请刷新分享状态后再确认；不要盲目重复提交。');setStale(true);setLink(null);setChecks(freshChecks());setConfirmedIssue(false);}}
   finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 function submit(e){
   e.preventDefault();if(!formReady||lock.current)return;
   const input={revision_id:published.id,title:title.trim(),description:description.trim()};
   for(const [key] of CONFIRMATIONS)input[key]=true;
   if(image){input.image_data_uri=image.dataUri;input.confirm_image_from_work=true;}
   setChecks(freshChecks());
   void mutate('request',{...env,input},r=>{
     if(r.share?.status!=='pending'||r.share.revision_id!==input.revision_id)throw Error('申请状态尚未核对。');
     setData(old=>({...old,shares:[r.share,...old.shares.filter(s=>s.id!==r.share.id)],total:old.total+(old.shares.some(s=>s.id===r.share.id)?0:1)}));
     setTitle('');setDescription('');setImage(null);setImageError('');clearSelection();notify?.('已提交机构审核，现在还没有公开链接。','success');
   });
 }
 function setRecord(r){setData(old=>({...old,shares:old.shares.map(s=>s.id===r.id?r:s)}));}
 async function chooseRecord(s){
   if(!alive.current||lock.current)return;
   clearSelection();setSelectedId(s.id);setDays('7');
   if(!s.has_image)return;
   lock.current=true;setPreviewLoading(true);
   try{
     const r=unwrap(await k.sharing.preview({...env,shareId:s.id,expectedImageHash:s.image_hash}));
     if(!alive.current)return;
     if(r?.image_hash!==s.image_hash||typeof r.image_data_uri!=='string'||!r.image_data_uri.startsWith('data:image/png;base64,'))throw Error('审核截图无法核对。');
     setPreview({hash:r.image_hash,uri:r.image_data_uri});
   }catch(e){if(alive.current)setPreviewError(message(e));}
   finally{lock.current=false;if(alive.current)setPreviewLoading(false);}
 }
 function issue(){
   if(!canIssue||lock.current)return;
   const s=selected,rotate=rotating;setLink(null);setConfirmedIssue(false);
   const input={days:Number(days),revision:s.revision,confirm_public_share:true,rotate_existing:rotate,expected_snapshot_hash:s.snapshot_hash,expected_image_hash:s.image_hash};
   void mutate('issue',{...env,shareId:s.id,input},r=>{
     const url=safeResultUrl(r?.public_url);
     if(!url||r.share?.id!==s.id||r.share.link_state!=='active'||!r.share.expires_at)throw Error('链接状态无法核对。');
     setNow(Date.now());setRecord(r.share);setLink({shareId:s.id,url,expires_at:r.share.expires_at});
     notify?.(rotate?'已轮换链接，旧链接失效。请按需复制新链接。':'已生成限时链接。尚未打开或发送链接。','success');
   });
 }
 function revoke(){
   if(!revokeOpen||!selected?.can_revoke||stale||lock.current||reason.length>200)return;
   const s=selected;setLink(null);setConfirmedIssue(false);
   void mutate('revoke',{...env,shareId:s.id,input:{confirmed:true,...(reason.trim()?{reason:reason.trim()}:{})}},r=>{
     if(r.share?.id!==s.id||r.share.status!=='revoked')throw Error('撤销状态尚未核对。');
     setRecord(r.share);setRevokeOpen(false);setReason('');notify?.('分享已撤销，已生成的公开链接失效。','success');
   });
 }
 async function copy(){
   if(!publicShareUrl||stale||busy||!alive.current||lock.current)return;
   const original=selected,url=publicShareUrl,expiry=link.expires_at;
   if(Date.parse(expiry)<=Date.now()){setLink(null);setNow(Date.now());setError('链接到期时间已过，请刷新服务器状态。');return;}
   lock.current=true;setBusy(true);setError('');
   try{
     // List never returns raw tokens. Check the current revision and expiry
     // before copying the one-time URL already shown to the owner.
     const fresh=unwrap(await k.sharing.list({...env,page:data.page}));
     if(!alive.current||!shareAllowedRef.current)return;
     if(!fresh?.work||!Array.isArray(fresh.shares))throw Error('无法核对链接状态。');
     const item=fresh.shares.find(s=>s.id===original.id);
     setData(fresh);setNow(Date.now());
     if(!item||item.revision!==original.revision||item.snapshot_hash!==original.snapshot_hash||item.image_hash!==original.image_hash||
       item.status!=='approved'||item.link_state!=='active'||fresh.work.published_revision?.id!==item.revision_id||
       item.expires_at!==expiry||Date.parse(expiry)<=Date.now()){
       setLink(null);setConfirmedIssue(false);
       if(!item||item.image_hash!==original.image_hash)setPreview(null);
       setError('公开链接已经变化、撤销或到期。没有复制旧链接；请查看最新状态。');return;
     }
     await navigator.clipboard.writeText(url);if(alive.current)notify?.('已复制分享链接。没有替你发送。','success');
   }catch(e){if(alive.current){setLink(null);setStale(true);setConfirmedIssue(false);setError(message(e)+'。链接状态未能确认，请刷新后操作。');}}
   finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 function close(){
   if(busy&&!window.confirm('操作可能已经提交到服务端。关闭只会丢弃本机结果，稍后请刷新分享状态确认。仍要关闭吗？'))return;
   alive.current=false;fileSeq.current++;setLink(null);setImage(null);onClose?.();
 }
 return <div className="km-modal-overlay public-share-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)close();}}>
 <section className="public-share-drawer" role="dialog" aria-modal="true" aria-label="公开分享" data-testid="public-share-drawer">
  <header className="share-head"><span className="share-icon"><Icon name="lock" size={21}/></span><div><small>作品安全展示</small><h3>公开分享</h3><p>审核后生成限时静态展示卡</p></div><button type="button" className="km-icon-btn" aria-label="关闭公开分享" onClick={close}>×</button></header>
  <div className="share-notice"><b>对外仅展示匿名卡片</b><p>拥有链接的人可在有效期内看到你明确提交的标题、说明和可选作品截图。不会提供学生姓名、机构班级、源代码、文件、私有数据或可运行的作品页面。机构审核通过不等于自动公开，也不代表系统已自动验证实际内容授权。</p></div>
  {!shareAllowed&&<p className="share-notice" role="status">{CONSENT_MESSAGE} 仍可查看和撤销已有分享记录。</p>}
  <div className="share-toolbar"><p>{loading?'正在核对本人云端作品及分享记录…':published?<><b>社区已发布版本 r{published.number}</b> · 申请仅绑定此版本</>:data?.work?.status==='taken_down'?'作品已下架，不可新增申请或生成链接。':data?'作品未在社区发布，不能申请公开分享。':''}</p><button type="button" className="share-secondary" disabled={loading||busy||previewLoading} onClick={()=>load(data?.page||1)}><Icon name="refresh" size={13}/>刷新分享状态</button></div>
  {error&&<div className="share-error" role="alert">{error}</div>}
  {shareAllowed&&data&&published&&!activeRequest&&<form className="share-card share-form" data-testid="public-share-form" aria-label="申请公开分享" onSubmit={submit}>
    <h4>申请公开分享</h4><p className="share-muted">请手动填写匿名信息。不会自动沿用本机作品名称或上传作品目录。</p>
    <label>匿名展示标题<input aria-label="匿名展示标题" autoComplete="off" maxLength={80} value={title} disabled={busy||stale} onChange={e=>edit(setTitle,e.target.value)} placeholder="例如：太空探索小游戏"/></label>
    <label>公开说明<textarea aria-label="公开说明" maxLength={400} rows={3} value={description} disabled={busy||stale} onChange={e=>edit(setDescription,e.target.value)} placeholder="可选，只介绍创意与玩法，不要填写实名或联系信息。"/></label>
    <div className="share-upload"><label>选择作品截图<input type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择作品截图" disabled={busy||stale} onChange={chooseImage}/></label><small>可选：仅手动选择作品画面。不会截取屏幕或读取项目目录。图片在本机重编码为 PNG，删除元数据；图片中的文字和人脸不会自动隐藏。</small></div>
    {preparing&&<p role="status" className="share-muted">正在本机准备截图…</p>}
    {imageError&&<p className="share-error" role="alert">{imageError}</p>}
    {image&&<div className="share-image" data-testid="public-share-image-preview"><img src={image.dataUri} alt="将提交审核的精确截图"/><div><small>{image.width} × {image.height} · 已本机转 PNG</small><button className="share-secondary" type="button" onClick={removeImage} disabled={busy}>移除截图</button></div></div>}
    <fieldset disabled={busy||stale||preparing}><legend>公开内容与授权确认</legend>{CONFIRMATIONS.map(([key,label])=><label key={key} className="share-check"><input type="checkbox" checked={Boolean(checks[key])} onChange={e=>setChecks(old=>({...old,[key]:e.target.checked}))}/><span>{label}</span></label>)}
    {image&&<label className="share-check"><input type="checkbox" checked={Boolean(checks.confirm_image_from_work)} onChange={e=>setChecks(old=>({...old,confirm_image_from_work:e.target.checked}))}/><span>此截图来自本次申请展示的社区发布作品版本，不是其他页面或个人资料截图。</span></label>}</fieldset>
    <button type="submit" className="share-primary" disabled={!formReady}>{busy?'提交中…':'提交机构审核'}</button>
    <small className="share-muted">此步骤只提交审核，不会生成公开链接或自动发布到外部网站。</small>
  </form>}
  {data&&activeRequest&&<p className="share-muted">此作品已有待审核或批准的申请。若要修改拟展示内容或换版本，请先撤销旧申请再重新提交审核。</p>}
  {data&&<section className="share-card"><h4>分享记录</h4>{data.shares.length===0?<p className="share-muted">当前作品尚无分享申请。</p>:<div className="share-records">{data.shares.map(s=><article key={s.id} className={'share-record'+(selectedId===s.id?' selected':'')}><div className="share-record-top"><b>{s.title}</b><span className={'share-status '+s.status}>{STATUS[s.status]||s.status}</span></div><p>发布版本 r{s.revision_number} · {expiredLocally(s)?'到期时间已过，请刷新确认':(LINK_STATUS[s.link_state]||'状态待确认')}{s.expires_at?' · '+when(s.expires_at):''}</p><button type="button" className="share-secondary" disabled={busy||previewLoading||loading||stale} onClick={()=>chooseRecord(s)}>查看分享详情</button></article>)}</div>}
    {data.total>data.page_size&&<div className="share-pagination"><button type="button" className="share-secondary" disabled={data.page<=1||busy||previewLoading} onClick={()=>load(data.page-1)}>上一页</button><span>第 {data.page} 页 / {Math.ceil(data.total/data.page_size)}</span><button type="button" className="share-secondary" disabled={data.page*data.page_size>=data.total||busy||previewLoading} onClick={()=>load(data.page+1)}>下一页</button></div>}
  </section>}
  {selected&&<section className="share-card share-detail" data-testid="public-share-detail"><h4>精确审核内容 · r{selected.revision_number}</h4><b className="share-anonymous-title">{selected.title}</b><p className="share-description">{selected.description||'未填写说明'}</p><p className="share-muted">快照校验标识：<code>{selected.snapshot_hash?.slice(0,16)}…</code> · 申请时间 {when(selected.requested_at)}</p>
    {selected.has_image?<>{previewLoading?<p role="status">正在读取审核截图…</p>:null}{previewError&&<p className="share-error" role="alert">{previewError}。请刷新或重新查看详情；未核对截图不能生成链接。</p>}{preview&&<div className="share-image" data-testid="public-share-reviewed-image"><img src={preview.uri} alt="经校验的审核作品截图"/><small>经服务端哈希核验的申请截图</small></div>}</>:<p className="share-muted">纯文字展示卡，无截图。</p>}
    {selected.review_reason&&<p className="share-text">审核说明：{selected.review_reason}</p>}
    {selected.revocation_reason&&<p className="share-text">撤销原因：{selected.revocation_reason}</p>}
    {selected.status==='pending'&&<p className="share-notice">请等待机构管理员审核。此申请尚未公开。</p>}
    {selected.status==='rejected'&&<p className="share-notice">未获审核通过，不能生成公开链接。</p>}
    {selected.status==='revoked'&&<p className="share-notice">此展示申请及旧公开链接均不可使用。</p>}
    {expiredLocally(selected)&&<p className="share-notice">到期时间已过，请刷新服务器状态后再生成链接。</p>}
    {selected.status==='approved'&&(!selected.can_issue||published?.id!==selected.revision_id)&&<p className="share-notice">当前发布版本或审核状态已变化，不能生成链接。可刷新状态，必要时撤销后重新申请。</p>}
    {shareAllowed&&selected.can_issue&&selected.status==='approved'&&published?.id===selected.revision_id&&<div className="share-issue">
      <h5>{rotating?'轮换已生成的链接':'生成限时链接'}</h5>
      <p className="share-muted">{rotating?'轮换后旧链接立即失效，新链接只显示一次。':selected.link_state==='expired'?'旧链接已到期，可明确生成新链接。':'生成后，任何拥有链接的人均可查看上面确认的静态展示卡。'}</p>
      <label>链接有效天数<input type="number" min="1" max="30" step="1" aria-label="链接有效天数" value={days} disabled={busy||stale} onChange={e=>{setDays(e.target.value);setConfirmedIssue(false);}}/></label>
      <label className="share-check"><input type="checkbox" aria-label="确认生成限期链接" checked={confirmedIssue} disabled={busy||stale||!previewReady||!validDays} onChange={e=>setConfirmedIssue(e.target.checked)}/><span>{rotating?'我确认公开上述已审核内容，并轮换旧链接。':'我确认公开上述已审核内容并生成限期链接。'}有效期 {validDays?days:'—'} 天，无需登录即可查看。</span></label>
      <button type="button" className="share-primary" disabled={!canIssue} onClick={issue}>{rotating?'轮换限时链接':'生成限时链接'}</button>
    </div>}
    {publicShareUrl&&<div className="share-link" data-testid="public-share-link"><b>限时链接已生成（仅本次显示）</b><p>到期时间：{when(link.expires_at)}。请按需复制；刷新、关闭或切换作品后不能找回原链接，只能重新确认轮换。</p><input aria-label="分享链接原文" readOnly value={publicShareUrl}/><div className="share-actions"><button type="button" className="share-secondary" onClick={()=>setLink(null)}>清除链接原文</button><button type="button" className="share-primary" disabled={stale||busy} onClick={copy}><Icon name="copy" size={13}/>复制分享链接</button></div><small>没有自动打开、发送或发布到其他平台。</small></div>}
    {selected.can_revoke&&<div className="share-revoke"><button type="button" className="share-danger" disabled={busy||previewLoading||stale} onClick={()=>{setReason('');setRevokeOpen(true);}}>撤销分享</button></div>}
    {revokeOpen&&selected.can_revoke&&<div className="share-revoke-confirm" role="alertdialog" aria-label="确认撤销此项分享"><b>撤销此项公开分享？</b><p>申请将被撤销，已生成的链接立即失效；不会改变机构社区的发布状态。</p><label>撤销原因（可选）<input maxLength={200} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label><div className="share-actions"><button className="share-secondary" type="button" disabled={busy} onClick={()=>setRevokeOpen(false)}>取消</button><button className="share-danger" type="button" disabled={busy||stale} onClick={revoke}>确认撤销分享</button></div></div>}
  </section>}
 </section>
 </div>;
}
