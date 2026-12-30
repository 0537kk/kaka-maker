import React,{useEffect,useState} from 'react';
import {SCOPE_LABELS,protectionScopeStatus} from '../student-protection.mjs';
import './StudentProtectionStatus.css';
const LABEL={granted:'有效',not_granted:'未授权',revoked:'已撤销',expired:'已过期',unknown:'未能核实'};
export default function StudentProtectionStatus({session,onRefresh}){
 const [now,setNow]=useState(Date.now),[busy,setBusy]=useState(false);
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 if(session?.user?.role!=='student')return null;
 async function refresh(){if(busy)return;setBusy(true);try{await onRefresh?.();}finally{setNow(Date.now());setBusy(false);}}
 return <section className="km-protection" data-testid="student-protection-status" aria-label="学生机构使用授权状态">
  <div className="km-protection-head"><b>机构使用授权</b><button type="button" disabled={busy} onClick={refresh} aria-label="刷新机构使用授权">{busy?'刷新中…':'刷新'}</button></div>
  {Object.entries(SCOPE_LABELS).map(([key,label])=>{const status=protectionScopeStatus(session,key,now),expires=session.studentProtection?.scopes?.[key]?.expires_at;return <div className="km-protection-row" key={key}><span>{label}</span><b className={status==='granted'?'is-granted':''}>{LABEL[status]}</b>{status==='granted'&&expires&&<small>有效至 {new Date(expires).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})}</small>}</div>;})}
  <p>未获有效授权请联系本机构管理员核对使用许可。本地演示、教学 Python 和本机作品仍可使用；图像与语音外发还需逐次确认。</p>
 </section>;
}
