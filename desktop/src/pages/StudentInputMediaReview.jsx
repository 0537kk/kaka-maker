import React,{useEffect,useRef,useState} from 'react';
import {k} from '../cloud.js';
export const MEDIA_REVIEW_STATE={generating:'生成处理中',pending:'待机构人工审核',approved:'已审核通过',rejected:'审核未通过',consumed:'已用于一次发送',expired:'已过期',retired:'已撤回或权限失效',failed:'未成功'};
export function mediaRequestId(){const c=globalThis.crypto;if(!c?.getRandomValues)throw Error('无法生成安全请求编号。');return 'media-'+Array.from(c.getRandomValues(new Uint8Array(20)),x=>x.toString(16).padStart(2,'0')).join('');}
export function unwrapMediaReply(r){if(!r?.ok)throw Object.assign(Error(r?.error?.message||'学生媒体审核未完成，请刷新核对。'),{code:r?.error?.code,status:r?.status});return r.data;}
export function useStudentInputMediaReview({student,env,operation,mediaKey,buildInput,expectedAudioHash}){
 const [record,setRecord]=useState(null),[consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const keyRef=useRef(mediaKey),request=useRef(null),alive=useRef(true),seq=useRef(0),lock=useRef(false);keyRef.current=mediaKey;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;};},[]);
 useEffect(()=>{seq.current++;request.current=null;setRecord(null);setConsent(false);setError('');},[mediaKey]);
 const pinned=()=>alive.current&&Boolean(mediaKey);
 async function operationCall(action,params={}){
  if(!student||lock.current||!pinned())return;
  const key=mediaKey,current=++seq.current;lock.current=true;setBusy(true);setError('');
  try{
   if(!k.mediaReview?.request)throw Error('当前桌面版本没有安全媒体审核入口，请联系管理员更新。');
   const result=unwrapMediaReply(await k.mediaReview.request({action,...env,...params}));
   if(!alive.current||keyRef.current!==key||seq.current!==current)return;
   if(result?.operation!==operation||!Number.isSafeInteger(result?.id)||result.id<1||!Object.hasOwn(MEDIA_REVIEW_STATE,result.status)||record&&result.id!==record.id&&action!=='create')throw Error('未能核对当前媒体审核记录。');
   setRecord(result);setConsent(false);
  }catch(e){if(alive.current&&keyRef.current===key&&seq.current===current)setError(e.message||'媒体审核请求未完成，请刷新。');}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 async function submitReview(){
  if(!consent||!mediaKey||busy||record&&['pending','approved'].includes(record.status))return;
  if(record){request.current=null;setRecord(null);}
  request.current??=mediaRequestId();
  return operationCall('create',{operation,requestId:request.current,confirm:true,input:buildInput(),...(expectedAudioHash?{expectedAudioHash}:{})});
 }
 function refresh(){if(record)return operationCall('get',{reviewId:record.id});}
 function withdraw(){if(record&&['pending','approved'].includes(record.status)&&window.confirm('确认撤回这份媒体审核并移除短期审核原件？'))return operationCall('withdraw',{reviewId:record.id,revision:record.revision,confirm:true});}
 const active=student&&['pending','approved'].includes(record?.status),approved=student&&record?.status==='approved'&&Date.parse(record.expires_at)>Date.now();
 return {record,busy,error,consent,setConsent,active,approved,submitReview,refresh,withdraw,reset(){setRecord(null);setConsent(false);request.current=null;},markConsumed(){setRecord(old=>old?{...old,status:'consumed'}:null);setConsent(false);}};
}
export function StudentInputMediaReview({review,ready,noun}){
 const r=review.record;return <section className="vision-privacy" data-testid="student-input-media-review" style={{display:'block'}}>
 <b>学生媒体先由本机构人工审核</b><p>审核是独立步骤，仅向本机构审核员提交当前确切{noun}，不向外部 AI 发送，不消耗 AI 积分。审核通过后仍需重新确认外部发送；24 小时后、撤回或许可失效时审核原件不再可用。</p>
 {r?<div role="status"><b data-testid="student-media-input-status">{MEDIA_REVIEW_STATE[r.status]}</b> · #{r.id} · 有效截止 {new Date(r.expires_at).toLocaleString()}<div className="vision-actions"><button type="button" className="vision-outline" disabled={review.busy} onClick={review.refresh}>刷新审核状态</button>{review.active&&<button type="button" className="vision-outline" disabled={review.busy} onClick={review.withdraw}>撤回本次审核</button>}</div></div>:null}
 {!review.active&&<><label className="vision-confirm"><input type="checkbox" aria-label="确认提交本机构人工媒体审核" checked={review.consent} disabled={!ready||review.busy} onChange={e=>review.setConsent(e.target.checked)}/><span>确认允许本机构具备保护权限的管理员查看此具体{noun}，不含不必要的私人信息。</span></label>
 <button type="button" className="vision-outline" disabled={!ready||!review.consent||review.busy} onClick={review.submitReview}>{review.busy?'正在提交审核…':'提交本机构人工审核'}</button></>}
 {review.error&&<p role="alert" className="vision-notice error">{review.error}</p>}
 </section>;
}
