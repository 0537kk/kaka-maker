import React,{useEffect,useRef,useState} from 'react';
import {AlertTriangle,Info,RefreshCw,ShieldCheck} from 'lucide-react';
import {api,fmtTime,useAuth} from '../api.js';
import {can} from '../permissions.js';
import StudentContentEvents from './StudentContentEvents.jsx';
import {Badge,Button,Field,Input,Loading,Modal,PageHeader,Select} from '../components.jsx';
import {guardianApi,guardianFailure} from './guardian-policy.js';
import {StudentMediaReviewPanel} from './StudentMediaReviewPanel.jsx';
import {PROTECTION_SCOPES,PROTECTION_LABELS,studentProtectionAccess,parseProtectionStudent,parseProtectionState,protectionConsentBody,protectionActionAllowed,protectionFailure} from './protection-policy.js';

const INTRO='所有学生账号按未成年人保护规则处理，真实外部AI、媒体上传、公开作品分享三项默认为未授予，分别核对。每次有效许可期限365天（可提前撤销），由服务器按实时有效期执行。';
const PRIVACY='仅登记机构已完成的线下监护人核验与明确许可，不提供法律自动验真；不要在这里记录身份证、出生日期、监护证件、手机号或任何私人资料。';
const ownerKey=u=>studentProtectionAccess(u)?u.org_id+':'+u.id:null;
function Notice({error=false,children}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'10px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Status({row,scope,guardian=false}){return <div data-testid={guardian?'guardian-protection-'+scope:'protection-status-'+scope}><Badge dot tone={row?.granted?'green':row?.status==='revoked'||row?.status==='expired'?'amber':'gray'}>{row?PROTECTION_LABELS[row.status]:'状态未核对'}</Badge>{row&&<div className="small muted" style={{marginTop:5}}>{row.verified_at&&<div>线下许可登记时间：{fmtTime(row.verified_at)}</div>}{row.expires_at&&<div>{row.granted?'许可有效截止':'原许可有效截止'}：{fmtTime(row.expires_at)}</div>}{row.revoked_at&&<div>撤销时间：{fmtTime(row.revoked_at)}</div>}</div>}</div>;}
function ScopeCards({state,guardian=false,readonly=false,allowAction,onGrant,onRevoke,busy}){
 return <div className="stack" style={{gap:12}}>{Object.entries(PROTECTION_SCOPES).map(([scope,def])=>{const row=state?.scopes?.[scope];return <div className="card" key={scope} style={{padding:14}} data-testid={guardian?undefined:'protection-scope-'+scope}>
  <div className="row between wrap"><div><b>{def.label}</b></div><Status row={row} scope={scope} guardian={guardian}/></div>
  <p className="small muted" style={{margin:'9px 0'}}>{def.description}</p>
  {scope==='media_upload'&&row?.granted&&state?.scopes?.external_ai?.granted!==true&&<Notice error>此媒体许可当前不能单独用于外部服务；还缺少有效真实外部 AI 许可。</Notice>}
  {!guardian&&!readonly&&row&&<div className="row wrap">{!row.granted&&<Button data-testid={'protection-grant-'+scope} type="button" variant="outline" size="sm" disabled={busy||!allowAction?.(scope,true)} onClick={()=>onGrant(scope)}>授予此项许可</Button>}{row.status!=='revoked'&&<Button data-testid={'protection-revoke-'+scope} type="button" variant="outline" size="sm" disabled={busy||!allowAction?.(scope,false)} onClick={()=>onRevoke(scope)}>{row.granted?'撤销此项许可':'记录撤销此项许可'}</Button>}</div>}
 </div>;})}</div>;
}
function useExpiryRefresh(state,refresh){
 const callback=useRef(refresh);callback.current=refresh;
 useEffect(()=>{const dates=Object.values(state?.scopes||{}).filter(x=>x.granted&&x.expires_at).map(x=>Date.parse(x.expires_at));if(!dates.length)return;
 const earliest=Math.min(...dates),remaining=earliest-Date.now();const timer=setTimeout(()=>void callback.current(),Math.min(2147483000,Math.max(0,remaining+50)));return()=>clearTimeout(timer);},[state]);
}
export function StudentProtectionPage({user}){
 const owner=ownerKey(user),ownerRef=useRef(owner);ownerRef.current=owner;
 const [studentState,setStudentState]=useState(null),[studentLoading,setStudentLoading]=useState(true),[studentError,setStudentError]=useState(''),[studentPage,setStudentPage]=useState(1),[query,setQuery]=useState(''),[selected,setSelected]=useState(null);
 const [state,setState]=useState(null),[loading,setLoading]=useState(false),[loadError,setLoadError]=useState(''),[dialog,setDialog]=useState(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef(false),lock=useRef(false),studentSeq=useRef(0),seq=useRef(0),selectedRef=useRef(selected);selectedRef.current=selected;
 const students=studentState?.owner===owner?studentState.rows:[],total=studentState?.owner===owner?studentState.total:0;
 const student=selected?.owner===owner?students.find(x=>x.id===selected.id):null;
 const currentState=state?.owner===owner&&state.studentId===student?.id?state.data:null;
 const manage=studentProtectionAccess(user,'manage');
 const alive=captured=>active.current&&ownerRef.current===captured;
 const selectedAlive=(captured,id)=>alive(captured)&&selectedRef.current?.owner===captured&&selectedRef.current.id===id;
 async function loadStudents(){
  const captured=owner,n=++studentSeq.current;if(!captured)return;setStudentLoading(true);setStudentError('');
  if(!can(user,'account.manage')){setStudentState(null);setStudentError('当前账号没有读取学员名单的权限，请联系有账号管理权限的机构管理员。');setStudentLoading(false);return;}
  try{const params=new URLSearchParams({role:'student',status:'active',page:String(studentPage),page_size:'100',...(query.trim()?{q:query.trim()}:{})});const r=await api('/org/accounts?'+params);if(!alive(captured)||studentSeq.current!==n)return;
   if(!Array.isArray(r?.data))throw Error();const unique=new Set(),rows=[];for(const raw of r.data)try{const s=parseProtectionStudent(raw,user);if(!unique.has(s.id)){unique.add(s.id);rows.push(s);}}catch{}
   setStudentState({owner:captured,rows,total:Number.isSafeInteger(r.total)&&r.total>=0?r.total:rows.length});
   if(selectedRef.current?.owner===captured&&!rows.some(s=>s.id===selectedRef.current.id)){setSelected(null);setState(null);setDialog(null);}
  }catch{if(alive(captured)&&studentSeq.current===n){setStudentState(null);setSelected(null);setState(null);setDialog(null);setStudentError('有效学员名单未能核对，请刷新。');}}finally{if(alive(captured)&&studentSeq.current===n)setStudentLoading(false);}
 }
 async function load(id=student?.id,force=false){const captured=owner;if(!captured||!id||lock.current&&!force)return;const n=++seq.current;setLoading(true);setLoadError('');setState(null);
  try{const r=parseProtectionState(await api('/org/student-protection?student_id='+id),id);if(selectedAlive(captured,id)&&seq.current===n)setState({owner:captured,studentId:id,data:r});}
  catch(e){if(selectedAlive(captured,id)&&seq.current===n){setState(null);setLoadError('保护许可未能核对；不猜测授权状态，请刷新后再操作。');}}
  finally{if(selectedAlive(captured,id)&&seq.current===n)setLoading(false);}
 }
 useEffect(()=>{active.current=true;return()=>{active.current=false;seq.current++;studentSeq.current++;};},[]);
 useEffect(()=>{setSelected(null);setState(null);setDialog(null);setNotice('');setError('');setQuery('');setStudentPage(1);},[owner]);
 useEffect(()=>{if(owner)void loadStudents();},[owner,studentPage,query]);
 useEffect(()=>{if(student)void load(student.id);else{seq.current++;setState(null);setLoading(false);}},[owner,student?.id]);
 useExpiryRefresh(currentState,()=>{if(student&&!lock.current)void load(student.id);});
 function clearStudent(){if(lock.current)return;setSelected(null);setState(null);setDialog(null);setNotice('');setError('');}
 function pick(value){if(lock.current)return;const row=students.find(x=>x.id===Number(value));setSelected(row?{owner,id:row.id}:null);setState(null);setDialog(null);setNotice('');setError('');}
 const ready=Boolean(student&&currentState&&!loading&&!loadError&&!studentLoading&&!busy);
 const allowed=(scope,granted)=>Boolean(ready&&protectionActionAllowed(currentState,scope,granted,user));
 function begin(scope,granted){if(!allowed(scope,granted)||lock.current)return;setDialog({owner,studentId:student.id,scope,granted});setConfirmed(false);setError('');setNotice('');}
 function close(){if(!lock.current){setDialog(null);setConfirmed(false);setError('');}}
 const dialogCurrent=Boolean(dialog&&student&&dialog.owner===owner&&dialog.studentId===student.id);
 async function submit(){
  if(!dialogCurrent||!confirmed||lock.current||!allowed(dialog.scope,dialog.granted))return;
  const pinned=owner,id=student.id,scope=dialog.scope,granted=dialog.granted;
  lock.current=true;seq.current++;setBusy(true);setConfirmed(false);setError('');setNotice('');
  try{const r=parseProtectionState(await api('/org/student-protection/'+id+'/consent',{method:'POST',body:protectionConsentBody(scope,granted,true)}),id);if(!selectedAlive(pinned,id))return;
   const changed=r.scopes[scope];if(changed.granted!==granted||(!granted&&changed.status!=='revoked'))throw Error('许可操作结果未能确认。');
   setState({owner:pinned,studentId:id,data:r});setDialog(null);setNotice(PROTECTION_SCOPES[scope].label+'：'+(granted?'服务器已登记此单项有效许可。':'服务器已确认撤销此单项许可。')+(!granted&&scope==='public_share'?' 现有匿名分享链接失效，后续重新授权也不会自动复活原链接。':''));
   await load(id,true);
  }catch(e){if(selectedAlive(pinned,id)){const msg=protectionFailure(e);setState(null);await load(id,true);if(selectedAlive(pinned,id))setError(msg);}}
  finally{lock.current=false;if(alive(pinned))setBusy(false);}
 }
 if(!owner)return null;
 return <><PageHeader title="学生保护与监护许可" icon={ShieldCheck} sub="为本机构有效学员分别核对、授予或撤销三项独立的保护许可，保持真实外部服务默认关闭。" actions={<Button type="button" variant="outline" icon={RefreshCw} loading={studentLoading||loading} disabled={busy} onClick={()=>{void loadStudents();if(student)void load(student.id);}}>刷新保护许可</Button>}/>
 <Notice>{INTRO} {PRIVACY}</Notice>
 <section className="card" style={{marginBottom:14}}><div className="grid g2" style={{gap:12}}><Field label="按学员姓名查找"><Input aria-label="按学员姓名查找" value={query} maxLength={100} disabled={busy} onChange={e=>{clearStudent();setQuery(e.target.value);setStudentPage(1);}}/></Field><Field label="选择本机构有效学员" required><Select aria-label="选择本机构有效学员" data-testid="protection-student-id" placeholder={studentLoading?'正在读取学员…':'请选择有效学员'} value={student?String(student.id):''} options={students.map(s=>[String(s.id),s.name+' (#'+s.id+')'])} disabled={busy||studentLoading||Boolean(studentError)} onChange={e=>pick(e.target.value)}/></Field></div>
 {studentError&&<Notice error>{studentError}</Notice>}{total>100&&<div className="row between"><Button type="button" variant="outline" size="sm" disabled={busy||studentLoading||studentPage<=1} onClick={()=>{clearStudent();setStudentPage(p=>p-1);}}>上一页</Button><span className="small muted">第 {studentPage} 页</span><Button type="button" variant="outline" size="sm" disabled={busy||studentLoading||studentPage*100>=total} onClick={()=>{clearStudent();setStudentPage(p=>p+1);}}>下一页</Button></div>}
 {!manage&&<Notice>当前账号仅能查看保护许可，不能授予或撤销。</Notice>}</section>
 {loadError&&<Notice error>{loadError}</Notice>}{notice&&<Notice>{notice}</Notice>}{error&&!dialogCurrent&&<Notice error>{error}</Notice>}
 {!student?<Notice>请先选择本机构的有效学员；不会为未选择学员展示或猜测授权状态。</Notice>:loading?<Loading text="正在读取实时保护许可…"/>:currentState?<section data-testid="student-protection-state"><div className="row between wrap mb12"><h3>{currentState.student_name} · 单项保护许可</h3><span className="small muted">服务器实际记录</span></div><ScopeCards state={currentState} readonly={!manage} allowAction={allowed} busy={busy} onGrant={scope=>begin(scope,true)} onRevoke={scope=>begin(scope,false)}/></section>:<Notice error>尚未核对当前学员的三项许可；禁止授予、撤销或显示猜测结果。</Notice>}
 {manage&&<StudentMediaReviewPanel user={user}/>}
 {dialogCurrent&&<Modal open title={dialog.granted?'授予单项监护许可':'撤销单项监护许可'} width={550} onClose={close} footer={<><Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button><Button type="button" variant={dialog.granted?'primary':'danger'} loading={busy} disabled={!confirmed||!allowed(dialog.scope,dialog.granted)} onClick={submit}>{dialog.granted?'确认授予单项许可':'确认撤销单项许可'}</Button></>}>
 <div className="pay-order-box" style={{display:'block',padding:12}}><div className="small muted">仅当前学员及当前用途</div><b>{student.name} · {PROTECTION_SCOPES[dialog.scope].label}</b><p className="small muted" style={{margin:'8px 0 0'}}>{PROTECTION_SCOPES[dialog.scope].description}</p></div>
 {dialog.granted?<Notice>请先在线下向该学员的监护人核验身份关系，并取得对此单一用途的明确许可。记录有效期365天，不自动授予其他用途。{PRIVACY}</Notice>:<Notice error>撤销后此项真实外部能力即不可用，本机和演示功能不受影响。即使当前未授予或已过期，也可明确记录撤销。{dialog.scope==='public_share'?'现有匿名分享链接立即失效，重新授予也不会让原链接自动恢复。':'不会自动授予或撤销其他单项用途。'}</Notice>}
 {error&&<Notice error>{error}</Notice>}
 <label className="row" style={{alignItems:'flex-start',gap:8,fontWeight:600,margin:'12px 0'}}><input type="checkbox" data-testid="protection-consent" aria-label={dialog.granted?'确认已线下核验该学员监护人明确同意此单项用途':'确认撤销此单项许可'} checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/><span>{dialog.granted?'确认已线下核验该学员监护人明确同意此单项用途':'确认撤销此单项许可'}</span></label>
 </Modal>}
 </>;
}
export function OrgStudentProtection(){const {user}=useAuth();return <><StudentProtectionPage user={user}/><StudentContentEvents user={user}/></>;}

export function GuardianProtectionPanel({session,onInvalid}){
 const [status,setStatus]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState('');const active=useRef(false),sessionRef=useRef(session),invalidRef=useRef(onInvalid),seq=useRef(0),ctrl=useRef(null);sessionRef.current=session;invalidRef.current=onInvalid;
 const current=(p,n)=>active.current&&sessionRef.current===p&&seq.current===n&&Date.parse(p.expires_at)>Date.now();
 async function load(){
  const pinned=session,n=++seq.current;ctrl.current?.abort();const c=new AbortController();ctrl.current=c;setLoading(true);setStatus(null);setError('');
  try{const s=parseProtectionState(await guardianApi('studentProtection',{token:pinned.session_token,signal:c.signal}),null,{guardian:true});if(current(pinned,n))setStatus(s);}
  catch(e){if(current(pinned,n)&&e?.name!=='AbortError'){setStatus(null);if(e?.status===401)invalidRef.current?.(pinned,guardianFailure(e));else setError('保护许可状态未能核对，不显示猜测。请联系机构或刷新。');}}
  finally{if(current(pinned,n))setLoading(false);}
 }
 useEffect(()=>{active.current=true;void load();const refreshVisible=()=>{if(document.visibilityState!=='hidden')void load();};const timer=setInterval(refreshVisible,30000);window.addEventListener('focus',refreshVisible);document.addEventListener('visibilitychange',refreshVisible);
  return()=>{active.current=false;seq.current++;ctrl.current?.abort();clearInterval(timer);window.removeEventListener('focus',refreshVisible);document.removeEventListener('visibilitychange',refreshVisible);};},[]);
 useExpiryRefresh(status,load);
 return <section data-testid="guardian-protection-status" className="card" style={{padding:16,marginTop:15}}><div className="row between wrap"><div><h3 style={{fontSize:16}}>学生保护许可 · 只读</h3><p className="small muted">仅查看当前被授权学员的三项保护许可。</p></div><Button data-testid="guardian-protection-refresh" type="button" variant="outline" size="sm" loading={loading} icon={RefreshCw} onClick={load}>刷新许可状态</Button></div>
 <Notice>{INTRO} 此处只有只读状态，不是授权或撤销入口。如需调整或撤销任何用途，请联系本机构管理员当面核验；不影响现有家长学习摘要授权。</Notice>
 {error&&<Notice error>{error}</Notice>}{loading?<Loading text="正在核对当前学员的保护许可…"/>:status?<ScopeCards state={status} guardian/>:<Notice error>暂不显示未核验许可状态。</Notice>}</section>;
}
