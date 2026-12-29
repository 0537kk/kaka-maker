// Separate explicit dual-consent extension; existing guardian summary remains unchanged.
import React,{useEffect,useRef,useState} from 'react';
import {api,auth,fmtTime,fmtNum} from '../api.js';
import {Button,Badge} from '../components.jsx';
import {can} from '../permissions.js';
import {guardianApi,guardianAccess,guardianSecureTransport} from './guardian-policy.js';
const positive=v=>Number.isSafeInteger(v)&&v>0,count=v=>Number.isSafeInteger(v)&&v>=0;
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const fields=['total','present','late','absent','excused','makeup_attended'];
export function parseAcademicPermission(x){
 if(!x||x.scope!=='academic_summary'||typeof x.org_authorized!=='boolean'||typeof x.guardian_authorized!=='boolean'||typeof x.available!=='boolean'||!count(x.revision)||x.guardian_authorized&&!x.org_authorized||x.available&&!(x.org_authorized&&x.guardian_authorized)||x.revision===0&&(x.org_authorized||x.guardian_authorized||x.available))throw Error('独立教务授权无法核对。');
 return {scope:x.scope,org_authorized:x.org_authorized,guardian_authorized:x.guardian_authorized,available:x.available,revision:x.revision};
}
export function parseAcademicSummary(x){
 const a=x?.attendance,c=x?.lesson_credits;if(!x||x.scope!=='academic_summary'||x.period_days!==90||!iso(x.period_start)||!iso(x.period_end)||Date.parse(x.period_end)-Date.parse(x.period_start)!==90*86400000||!a||!fields.every(k=>count(a[k]))||a.total!==a.present+a.late+a.absent+a.excused||a.makeup_attended>a.present+a.late||!c||typeof c.has_records!=='boolean'||!count(c.consumed_units)||(c.has_records?(!count(c.remaining_units)||c.remaining_units>1000000000):(c.remaining_units!==null||c.consumed_units!==0)))throw Error('教务摘要无法核对。');
 return {scope:x.scope,period_days:90,period_start:x.period_start,period_end:x.period_end,attendance:Object.fromEntries(fields.map(k=>[k,a[k]])),lesson_credits:{has_records:c.has_records,consumed_units:c.consumed_units,remaining_units:c.remaining_units}};
}
function Report({report}){
 const a=report.attendance,c=report.lesson_credits;
 return <div className="card" style={{padding:14,marginTop:10}} data-testid="guardian-academic-report">
  <div className="small muted">最近 90 天正式教务事实 · {fmtTime(report.period_start)} 至 {fmtTime(report.period_end)}</div>
  <div className="grid g2" style={{gap:9,marginTop:10}}>{[['正式考勤次数',a.total],['到课',a.present],['迟到',a.late],['缺席',a.absent],['已批准请假',a.excused],['已到课的补课',a.makeup_attended],['实际已记账课时消耗',c.consumed_units],['当前剩余课时额度',c.remaining_units]].map(([label,value])=><div key={label}><div className="small muted">{label}</div><b style={{fontSize:19}}>{value===null?'暂无账本记录':fmtNum(value)}</b></div>)}</div>
  <p className="small muted">仅已经正式确认的考勤（含补课）；未确认、取消的排课不计入。课时额度来自实际账本，不是 AI 积分、学费、成绩排名或预测。</p>
 </div>;
}
export function GuardianAcademicParentPanel({session,onInvalid}){
 const [p,setP]=useState(null),[report,setReport]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[confirm,setConfirm]=useState(false);
 const live=useRef(session),active=useRef(false),lock=useRef(false);live.current=session;
 const valid=()=>active.current&&live.current===session&&Date.parse(session?.expires_at)>Date.now()&&guardianSecureTransport(window.location,window.isSecureContext);
 useEffect(()=>{active.current=true;setP(null);setReport(null);setError('');setConfirm(false);return()=>{active.current=false;};},[session]);
 async function operation(action,body){
  if(lock.current||!valid())return;lock.current=true;setBusy(true);setError('');setReport(null);
  try{
   const result=await guardianApi(action,{token:session.session_token,...(body?{body}:{})});if(!valid())return;
   if(action==='academicSummary')setReport(parseAcademicSummary(result.data));else setP(parseAcademicPermission(result.data));setConfirm(false);
  }catch(e){if(valid()){if(e.status===401||e.status===503||e.code==='guardian_https_required')onInvalid?.(session,'家长授权未能核对，请重新登录。');else{setP(null);setConfirm(false);setError('独立教务授权或报告未通过核对，请刷新。不显示旧摘要。');}}}
  finally{lock.current=false;if(active.current)setBusy(false);}
 }
 if(!session)return null;
 return <section className="card" style={{padding:16,marginTop:15}} data-testid="guardian-academic-parent"><div className="row between wrap"><b>独立教务学习摘要（可选）</b><Button variant="outline" size="sm" loading={busy} onClick={()=>operation('academicPermission')}>核对教务扩展授权</Button></div>
 <p className="small muted">原有课堂登录、作业摘要的授权不会自动扩大。只有机构明确线下核验且本人独立同意，才可查看该学员最近90天正式考勤和课时账本。可随时撤回，不影响原学习摘要；不自动发微信、邮件或短信。</p>
 {error&&<p className="small muted">{error}</p>}
 {p&&<><div><Badge tone={p.available?'green':'gray'}>{p.available?'双方授权有效':p.org_authorized?'等待家长明确同意':'机构尚未授权'}</Badge></div>
 {p.org_authorized&&<><label className="row small" style={{marginTop:10}}><input aria-label="确认本次独立教务授权" type="checkbox" checked={confirm} disabled={busy} onChange={e=>setConfirm(e.target.checked)}/>{p.guardian_authorized?'明确撤回本人扩展授权':'我明确同意仅本人查看所关联学员的正式考勤及课时汇总'}</label><Button type="button" variant="outline" disabled={!confirm||busy} onClick={()=>operation('academicPermissionUpdate',{enabled:!p.guardian_authorized,revision:p.revision,confirm:true})}>{p.guardian_authorized?'撤回教务扩展授权':'确认独立教务授权'}</Button></>}
 {p.available&&<Button type="button" style={{marginLeft:8}} disabled={busy} onClick={()=>operation('academicSummary')}>读取正式教务摘要</Button>}</>}
 {p?.available&&report&&<Report report={report}/>}
 </section>;
}
export function GuardianAcademicOrgPanel({user,studentId}){
 const permitted=guardianAccess(user)&&positive(studentId);const [records,setRecords]=useState(null),[report,setReport]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[choice,setChoice]=useState(null),[confirm,setConfirm]=useState(false);
 const captured=useRef(null),active=useRef(false),lock=useRef(false);
 const key=permitted?user.id+':'+user.org_id+':'+studentId:null,token=auth.token;captured.current={key,token};
 useEffect(()=>{active.current=true;setRecords(null);setChoice(null);setConfirm(false);setReport(null);setError('');return()=>{active.current=false;};},[key,token]);
 const valid=()=>active.current&&key&&captured.current.key===key&&captured.current.token===token&&auth.token===token;
 async function operation(kind,record){
  if(lock.current||!valid())return;lock.current=true;setBusy(true);setError('');setChoice(null);setConfirm(false);
  try{
   if(kind==='report'){setReport(null);const r=await api('/org/guardian-academic-summary?student_id='+studentId,{privateRequest:true,expectedToken:token});if(valid())setReport({key,data:parseAcademicSummary(r.data)});}
   else {
    if(kind==='change'){
     const enabled=!record.org_authorized;await api('/org/guardian-academic-permissions/'+record.link_id,{method:'PUT',privateRequest:true,expectedToken:token,body:{enabled,revision:record.revision,confirm:true,...(enabled?{guardian_permission_verified:true}:{})}});
    }
    const r=await api('/org/guardian-academic-permissions?student_id='+studentId,{privateRequest:true,expectedToken:token});
    if(!valid())return;if(!Array.isArray(r.data))throw Error();
    setRecords({key,rows:r.data.map(x=>{if(!positive(x.link_id)||!['parent','guardian'].includes(x.relationship))throw Error();return {link_id:x.link_id,relationship:x.relationship,...parseAcademicPermission(x)};})});
   }
  }catch{if(valid()){setRecords(null);setReport(null);setError('未能核对当前学员教务扩展或授权已变化，请手动刷新。');}}
  finally{lock.current=false;if(active.current)setBusy(false);}
 }
 if(!permitted)return null;
 return <section className="card" style={{padding:15,marginTop:15}} data-testid="guardian-academic-org"><div className="row between wrap"><b>单独授权正式教务摘要</b><Button variant="outline" size="sm" loading={busy} onClick={()=>operation('list')}>核对教务授权记录</Button></div>
 <p className="small muted">只允许当前学员及已认领的独立家长关联。需线下确认扩展用途并由家长再次同意，原授权不自动扩大；撤销本项不会改变学员账号、课时或旧学习摘要。</p>
 <Button variant="outline" size="sm" disabled={busy||!can(user,'academic.read')} onClick={()=>operation('report')}>预览该学员正式教务摘要（仅内部）</Button>
 {error&&<p className="small muted">{error}</p>}{report?.key===key&&<Report report={report.data}/>}
 {records?.key===key&&(!records.rows.length?<p className="small muted">暂无已认领且有效关联。</p>:records.rows.map(r=><div key={r.link_id} className="row between wrap" style={{marginTop:10}} data-testid={'guardian-academic-link-'+r.link_id}><div>关联 #{r.link_id} · {r.relationship==='parent'?'家长':'监护人'} <Badge tone={r.available?'green':'gray'}>{r.available?'双方授权有效':r.org_authorized?'等待家长同意':'未授权扩展'}</Badge></div>{guardianAccess(user,'manage')&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>{setChoice({...r,key});setConfirm(false);}}>{r.org_authorized?'撤销机构教务授权':'明确核验并授权教务摘要'}</Button>}</div>))}
 {choice?.key===key&&<div className="notice info" style={{display:'block'}}><p>关联 #{choice.link_id} · {choice.org_authorized?'撤销机构扩展授权（家长需重新确认）':'仅允许该已核验监护人查看本学员正式考勤和课时汇总，需本人独立再次同意，不外发'}</p><label><input type="checkbox" aria-label="确认机构教务扩展决定" checked={confirm} disabled={busy} onChange={e=>setConfirm(e.target.checked)}/> {choice.org_authorized?'确认撤销该扩展':'已线下核验该监护人身份及独立教务摘要用途许可'}</label><div className="row" style={{marginTop:8}}><Button variant="outline" onClick={()=>{setChoice(null);setConfirm(false);}}>取消</Button><Button disabled={!confirm||busy} onClick={()=>operation('change',choice)}>确认机构教务授权决定</Button></div></div>}
 </section>;
}
