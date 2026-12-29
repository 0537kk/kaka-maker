import {brand} from '../brand.js';
import {GuardianProtectionPanel} from './StudentProtectionPage.jsx';
import {GuardianNoticePanel} from './GuardianNoticePage.jsx';
import {GuardianAcademicOrgPanel,GuardianAcademicParentPanel} from './GuardianAcademicPanel.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {AlertTriangle,Clipboard,Info,LogOut,RefreshCw,ShieldCheck,Users} from 'lucide-react';
import {api,fmtTime,useAuth} from '../api.js';
import {can} from '../permissions.js';
import {Badge,Button,DataTable,Field,Input,Loading,Modal,PageHeader,Select,StatCard} from '../components.jsx';
import {GUARDIAN_SCOPE,GUARDIAN_LINK_LABELS,guardianAdminAccess,parseGuardianAggregate,guardianAccess,parseGuardianStudent,parseGuardianStatus,parseGuardianLink,parseGuardianInvite,guardianClaimBody,guardianLoginBody,guardianApi,guardianSecureTransport,parseGuardianSession,parseGuardianMe,parseGuardianSummary,guardianFailure} from './guardian-policy.js';

const scopeText='仅允许查看本学员最近90天的汇总出勤与作业状态数量；不开放 AI、作品文件、聊天记录、教师私密点评、账号或手机号。';
const relationLabels={parent:'父母',guardian:'其他法定监护人'};
const ownerKey=user=>guardianAccess(user)?user.org_id+':'+user.id:null;
function Notice({children,error=false}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'10px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={16}/>:<Info size={16}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Check({label,value,onChange,disabled,testid}){return <label className="row" style={{alignItems:'flex-start',gap:8,fontWeight:600,margin:'12px 0'}}><input type="checkbox" aria-label={label} data-testid={testid} checked={value} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>;}
export function GuardianLinks({user}){
 const owner=ownerKey(user),ownerRef=useRef(owner);ownerRef.current=owner;
 const [statusState,setStatusState]=useState(null),[statusLoading,setStatusLoading]=useState(true),[statusError,setStatusError]=useState('');
 const [studentState,setStudentState]=useState(null),[studentLoading,setStudentLoading]=useState(true),[studentError,setStudentError]=useState(''),[studentPage,setStudentPage]=useState(1),[query,setQuery]=useState(''),[selected,setSelected]=useState(null);
 const [linksState,setLinksState]=useState(null),[linksLoading,setLinksLoading]=useState(false),[linksError,setLinksError]=useState('');
 const [dialog,setDialog]=useState(null),[relation,setRelation]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[actionError,setActionError]=useState(''),[notice,setNotice]=useState('');
 const [code,setCode]=useState(null),[codeCopy,setCodeCopy]=useState('');
 const alive=useRef(false),lock=useRef(false),statusSeq=useRef(0),studentSeq=useRef(0),linksSeq=useRef(0),selectedRef=useRef(null),codeRef=useRef(null);selectedRef.current=selected;codeRef.current=code;
 const status=statusState?.owner===owner?statusState.data:null,students=studentState?.owner===owner?studentState.rows:[],studentTotal=studentState?.owner===owner?studentState.total:0;
 const student=selected?.owner===owner?students.find(s=>s.id===selected.id):null;
 const links=linksState?.owner===owner&&linksState.studentId===student?.id?linksState.rows:[];
 const canManage=guardianAccess(user,'manage');
 const live=(captured)=>alive.current&&ownerRef.current===captured;
 const selectionLive=(captured,id)=>live(captured)&&selectedRef.current?.owner===captured&&selectedRef.current?.id===id;
 async function loadStatus(){const captured=owner,n=++statusSeq.current;if(!captured)return;setStatusLoading(true);setStatusError('');
  try{const s=parseGuardianStatus(await api('/org/guardian/status'),{org:true});if(live(captured)&&statusSeq.current===n)setStatusState({owner:captured,data:s});}
  catch{if(live(captured)&&statusSeq.current===n){setStatusState(null);setStatusError('家长服务状态未能核对，禁止签发新关联码。');}}
  finally{if(live(captured)&&statusSeq.current===n)setStatusLoading(false);}
 }
 async function loadStudents(){const captured=owner,n=++studentSeq.current;if(!captured)return;setStudentLoading(true);setStudentError('');
  if(!can(user,'account.manage')){setStudentState(null);setStudentError('当前账号不能读取学员名单；请联系有账号管理权限的机构管理员。');setStudentLoading(false);return;}
  try{const params=new URLSearchParams({role:'student',status:'active',page:String(studentPage),page_size:'100',...(query.trim()?{q:query.trim()}:{})});const r=await api('/org/accounts?'+params);if(!live(captured)||studentSeq.current!==n)return;
   if(!Array.isArray(r?.data))throw Error();const rows=[],ids=new Set();for(const item of r.data)try{const s=parseGuardianStudent(item,user);if(!ids.has(s.id)){ids.add(s.id);rows.push(s);}}catch{}
   setStudentState({owner:captured,rows,total:Number.isSafeInteger(r.total)&&r.total>=0?r.total:rows.length});
   if(selectedRef.current?.owner===captured&&!rows.some(s=>s.id===selectedRef.current.id)){setSelected(null);setCode(null);setDialog(null);}
  }catch{if(live(captured)&&studentSeq.current===n){setStudentState(null);setSelected(null);setCode(null);setDialog(null);setStudentError('有效学员名单未能读取，请刷新。');}}
  finally{if(live(captured)&&studentSeq.current===n)setStudentLoading(false);}
 }
 async function loadLinks(id=student?.id){const captured=owner,n=++linksSeq.current;if(!captured||!id)return;setLinksLoading(true);setLinksError('');
  try{const r=await api('/org/guardian-links?student_id='+id);if(!selectionLive(captured,id)||linksSeq.current!==n)return;if(!Array.isArray(r?.data)||!Number.isSafeInteger(r.total)||r.total<0)throw Error();
   const rows=[],ids=new Set();let invalid=false;for(const raw of r.data)try{const x=parseGuardianLink(raw,id);if(ids.has(x.id))throw Error();ids.add(x.id);rows.push(x);}catch{invalid=true;}
   setLinksState({owner:captured,studentId:id,rows,invalid});
  }catch{if(selectionLive(captured,id)&&linksSeq.current===n){setLinksState(null);setLinksError('当前学员授权记录未能核对，请刷新。');}}
  finally{if(selectionLive(captured,id)&&linksSeq.current===n)setLinksLoading(false);}
 }
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;statusSeq.current++;studentSeq.current++;linksSeq.current++;};},[]);
 useEffect(()=>{setSelected(null);setCode(null);setDialog(null);setRelation('');setConfirmed(false);setNotice('');setCodeCopy('');setActionError('');setQuery('');setStudentPage(1);if(owner)void loadStatus();},[owner]);
 useEffect(()=>{if(owner)void loadStudents();},[owner,studentPage,query]);
 useEffect(()=>{if(student){void loadLinks(student.id);}else{linksSeq.current++;setLinksLoading(false);setLinksState(null);}},[owner,student?.id]);
 useEffect(()=>{if(!code)return;const timeout=setTimeout(()=>{setCode(old=>old===code?null:old);setCodeCopy('');setNotice('一次性关联码已到期，不再显示；可在授权列表核对状态。');},Math.max(0,Date.parse(code.expires_at)-Date.now()));return()=>clearTimeout(timeout);},[code]);
 const codeVisible=Boolean(code&&student&&code.owner===owner&&code.studentId===student.id&&Date.parse(code.expires_at)>Date.now());
 const listCurrent=Boolean(student&&linksState?.owner===owner&&linksState.studentId===student.id&&!linksState.invalid&&!linksError&&!linksLoading);
 const canCreate=Boolean(canManage&&student&&!studentLoading&&listCurrent&&!statusLoading&&!statusError&&status?.available&&!busy);
 function clearSelection(){if(lock.current)return;setSelected(null);setDialog(null);setCode(null);setActionError('');setNotice('');setCodeCopy('');}
 function pick(id){if(lock.current)return;const s=students.find(v=>v.id===Number(id));setSelected(s?{owner,id:s.id}:null);setDialog(null);setCode(null);setActionError('');setNotice('');setCodeCopy('');}
 function openCreate(){if(!canCreate||lock.current)return;setDialog({kind:'create',owner,studentId:student.id});setRelation('');setConfirmed(false);setActionError('');setNotice('');}
 function openRevoke(row){if(!canManage||!listCurrent||!row.can_revoke||lock.current)return;setDialog({kind:'revoke',owner,studentId:student.id,id:row.id});setConfirmed(false);setActionError('');setNotice('');}
 const selectedLink=dialog?.kind==='revoke'?links.find(r=>r.id===dialog.id):null;
 const dialogCurrent=Boolean(dialog&&dialog.owner===owner&&student&&dialog.studentId===student.id);
 function closeDialog(){if(!lock.current){setDialog(null);setConfirmed(false);setActionError('');}}
 async function submit(){if(!dialogCurrent||!confirmed||lock.current||!canManage)return;const captured=owner,id=student.id,kind=dialog.kind,linkId=dialog.id,chosenRelation=relation;
  if(kind==='create'&&(!canCreate||!Object.hasOwn(relationLabels,chosenRelation))||kind==='revoke'&&(!listCurrent||!selectedLink?.can_revoke))return;
  lock.current=true;setBusy(true);setConfirmed(false);setActionError('');setNotice('');
  try{
   if(kind==='create'){
    const r=await api('/org/guardian-links',{method:'POST',body:{student_id:id,relationship:chosenRelation,consent_verified:true,scope:GUARDIAN_SCOPE}});if(!selectionLive(captured,id))return;
    const invite=parseGuardianInvite(r?.data,id,chosenRelation);setCode({owner:captured,studentId:id,code:invite.invite_code,expires_at:invite.expires_at});setCodeCopy('');setDialog(null);setRelation('');setNotice('关联码仅在本次窗口显示一次。请当面安全交付，不自动发送。');
   }else{
    const r=parseGuardianLink((await api('/org/guardian-links/'+linkId+'/revoke',{method:'POST',body:{confirm:true}}))?.data,id);if(!selectionLive(captured,id))return;if(r.id!==linkId||r.status!=='revoked')throw Error('撤销结果未确认。');
    setDialog(null);setNotice('服务器已确认撤销该关联授权；对应家长会话将无法再读取学习摘要。');
   }
   await loadLinks(id);
  }catch(e){if(selectionLive(captured,id)){if(kind==='create'&&![400,403,409,503].includes(e?.status)){setDialog(null);setNotice('签发结果未能确认。请先查看授权列表；关联码无法重复读取。如未安全交付，可先撤销相应待认领授权，再明确创建。');}else setActionError(guardianFailure(e));await loadLinks(id);}}
  finally{lock.current=false;if(live(captured))setBusy(false);}
 }
 async function copyCode(){if(!codeVisible||!navigator.clipboard?.writeText){setCodeCopy('复制不可用，请当面手工核对，不要外发。');return;}const pinned=code;try{await navigator.clipboard.writeText(pinned.code);if(alive.current&&ownerRef.current===pinned.owner&&selectedRef.current?.id===pinned.studentId&&codeRef.current===pinned)setCodeCopy('已复制；请仅交给当面核验的监护人，并及时清除剪贴板。');}catch{if(alive.current&&codeRef.current===pinned)setCodeCopy('无法访问剪贴板，请当面手工核对。');}}
 if(!owner)return null;
 return <><PageHeader title="家长学习摘要授权" icon={ShieldCheck} sub="仅为本机构有效学员建立经线下核验的家长／监护人只读关联。不是家长账号代办或消息群发服务。" actions={<Button variant="outline" type="button" icon={RefreshCw} loading={statusLoading||studentLoading||linksLoading} disabled={busy} onClick={()=>{void loadStatus();void loadStudents();if(student)void loadLinks(student.id);}}>刷新授权记录</Button>}/>
 <Notice>{scopeText} 请先在线下核验合法监护关系与明确授权，不收集家长手机号、身份证或支付账户；不自动联系家长。</Notice>
 <div className="card" style={{marginBottom:14}} data-testid="guardian-org-status"><div className="row between wrap"><b>家长摘要服务</b><Badge dot tone={status?.available&&!statusLoading?'green':'gray'}>{statusLoading?'读取服务状态…':status?.available?'已开放 · 只读学习摘要':'未开放或状态未确认'}</Badge></div><p className="small muted" style={{margin:'8px 0'}}>一次性关联码24小时内认领；每位学员最多5个关联。服务暂停时不会签发新码，但仍可核对并撤销已有授权。</p>{statusError&&<Notice error>{statusError}</Notice>}</div>
 <section className="card" style={{marginBottom:14}}><div className="grid g2" style={{gap:12}}><Field label="按学员姓名查找"><Input aria-label="按学员姓名查找" placeholder="姓名搜索（不显示手机号）" value={query} maxLength={100} disabled={busy||codeVisible} onChange={e=>{clearSelection();setQuery(e.target.value);setStudentPage(1);}}/></Field><Field label="选择本机构有效学员" required><Select aria-label="选择本机构有效学员" data-testid="guardian-student-id" placeholder={studentLoading?'正在读取学员…':'请选择学员'} options={students.map(s=>[String(s.id),s.name+' (#'+s.id+')'])} value={student?String(student.id):''} disabled={busy||studentLoading||Boolean(studentError)||codeVisible} onChange={e=>pick(e.target.value)}/></Field></div>
 {studentError&&<Notice error>{studentError}</Notice>}{studentTotal>100&&<div className="row between"><Button variant="outline" size="sm" disabled={busy||studentLoading||studentPage<=1||codeVisible} onClick={()=>{clearSelection();setStudentPage(p=>p-1);}}>上一页</Button><span className="small muted">第 {studentPage} 页</span><Button variant="outline" size="sm" disabled={busy||studentLoading||studentPage*100>=studentTotal||codeVisible} onClick={()=>{clearSelection();setStudentPage(p=>p+1);}}>下一页</Button></div>}
 <div className="row between wrap"><span className="small muted">家长在独立的 <b>/guardian</b> 入口自行使用关联码认领并设置密码，机构不能代替家长登录。</span>{canManage&&<Button type="button" data-testid="guardian-create" disabled={!canCreate||codeVisible} icon={ShieldCheck} onClick={openCreate}>生成一次性关联码</Button>}</div></section>
 {notice&&<Notice>{notice}</Notice>}{linksError&&<Notice error>{linksError}</Notice>}{linksState?.owner===owner&&linksState.studentId===student?.id&&linksState.invalid&&<Notice error>存在无法核对的关联，已隐藏其内容和操作。</Notice>}
 <section className="card pad-0" data-testid="guardian-links"><div style={{padding:'14px 16px'}}><h3 style={{fontSize:15}}>{student?student.name+' 的家长授权':'学员家长授权记录'}</h3></div>
 <DataTable loading={linksLoading} rows={links} emptyText={student?'暂无家长关联记录':'请先选择本机构有效学员'} columns={[
 {key:'relation',title:'关系 / 权限范围',render:r=><div><b>{relationLabels[r.relationship]}</b><div className="small muted">只读学习摘要</div></div>},
 {key:'status',title:'授权状态',render:r=><div data-testid={'guardian-link-status-'+r.id}><Badge dot tone={r.status==='active'?'green':r.status==='pending'?'amber':'gray'}>{GUARDIAN_LINK_LABELS[r.status]}</Badge></div>},
 {key:'date',title:'签发 / 认领 / 撤销',render:r=><div className="small muted">签发 {fmtTime(r.created_at)}{r.expires_at&&<div>待认领期限 {fmtTime(r.expires_at)}</div>}{r.claimed_at&&<div>认领 {fmtTime(r.claimed_at)}</div>}{r.revoked_at&&<div>撤销 {fmtTime(r.revoked_at)}</div>}</div>},
 {key:'ops',title:'操作',render:r=>canManage&&r.can_revoke?<Button type="button" size="sm" variant="outline" data-testid={'guardian-revoke-'+r.id} disabled={!listCurrent||busy||codeVisible} onClick={()=>openRevoke(r)}>撤销授权</Button>:<span className="small muted">只读</span>}
 ]}/></section>
 <GuardianAcademicOrgPanel user={user} studentId={student?.id}/>
 {dialogCurrent&&<Modal open width={510} title={dialog.kind==='create'?'生成一次性家长关联码':'撤销家长摘要授权'} onClose={closeDialog} footer={<><Button variant="outline" type="button" disabled={busy} onClick={closeDialog}>取消</Button><Button type="button" variant={dialog.kind==='revoke'?'danger':'primary'} loading={busy} disabled={!confirmed||dialog.kind==='create'&&(!canCreate||!Object.hasOwn(relationLabels,relation))||dialog.kind==='revoke'&&(!listCurrent||!selectedLink?.can_revoke)} onClick={submit}>{dialog.kind==='create'?'确认生成一次性关联码':'确认撤销授权'}</Button></>}>
 <div><b>当前学员：{student.name}</b><div className="small muted">范围：仅最近90天学习摘要</div></div>{actionError&&<Notice error>{actionError}</Notice>}
 {dialog.kind==='create'?<><Notice>请当面核验监护人及其明确授权后签发。一个关联码只能认领一次，24小时到期，不需要填写家长联系方式，也不会自动短信或微信发送。</Notice><Field label="与学员的合法关系" required><Select aria-label="与学员的合法关系" data-testid="guardian-relationship" placeholder="请选择关系" options={Object.entries(relationLabels)} disabled={busy} value={relation} onChange={e=>{setRelation(e.target.value);setConfirmed(false);}}/></Field><Check testid="guardian-consent" label="确认已线下核验监护关系并获得仅查看学习摘要的授权" value={confirmed} disabled={busy} onChange={setConfirmed}/></>:<><Notice error>撤销后，该关联的认领码和已认领家长会话均无法继续查看学习摘要。不会修改学员账号或学习记录；重新授权需另行线下核验。</Notice><Check label="确认撤销该家长查看授权" value={confirmed} disabled={busy} onChange={setConfirmed}/></>}
 </Modal>}
 {codeVisible&&<Modal open title="一次性关联码（仅此处显示）" width={500} onClose={()=>{setCode(null);setCodeCopy('');}} footer={<><Button variant="outline" type="button" icon={Clipboard} data-testid="guardian-copy-code" onClick={copyCode}>复制关联码</Button><Button type="button" onClick={()=>{setCode(null);setCodeCopy('');}}>关闭并清除关联码</Button></>}>
 <Notice error>请仅向当面核验过的监护人交付；24小时内一次认领。不要发至公开群聊、网址或其他不安全渠道。关闭后系统不再显示原码。</Notice>
 <div className="pay-order-box" style={{display:'block',textAlign:'center',padding:16}}><b className="mono" data-testid="guardian-code-once" style={{fontSize:18,overflowWrap:'anywhere',userSelect:'all'}}>{code.code}</b><div className="small muted" style={{marginTop:10}}>有效截止：{fmtTime(code.expires_at)}</div></div>{codeCopy&&<Notice>{codeCopy}</Notice>}
 </Modal>}
 </>;
}
export function OrgGuardianLinks(){const {user}=useAuth();return <GuardianLinks user={user}/>;}

function GuardianSummary({summary,me}){
 const a=summary.assignments;
 return <section data-testid="guardian-summary" className="card" style={{padding:18,marginTop:15}}>
 <div className="row between wrap"><div><h2 style={{fontSize:19,marginBottom:4}}>{summary.student_name} · 学习摘要</h2><p className="small muted">授权范围：{relationLabels[me.relationship]} · 仅只读汇总</p></div><Badge dot tone="green">已核验关联</Badge></div>
 <p className="small muted">最近90天：{fmtTime(summary.period_start)} 至 {fmtTime(summary.period_end)}（服务器汇总范围）</p>
 <div className="grid g2" style={{gap:10,marginTop:12}}><StatCard label="出勤次数" value={summary.attendance.attended_count} icon={Users} tone="blue"/><StatCard label="收到作业" value={a.received_count} icon={Clipboard} tone="purple"/></div>
 <div className="grid g2" style={{gap:10,marginTop:12}}>
 {[['已提交待点评',a.submitted_count],['已点评',a.reviewed_count],['退回待修改',a.returned_count],['尚未提交',a.not_submitted_count]].map(([label,n])=><div className="card" key={label} style={{padding:12,background:'#f8fafc'}}><span className="small muted">{label}</span><div style={{fontSize:22,fontWeight:800}}>{n}</div></div>)}
 </div><Notice>仅展示最近90日服务器确认的汇总数量，每份作业按最新提交状态统计。没有班级详细名单、聊天、私密点评、作品、文件或账户资料。</Notice>
 </section>;
}

export function GuardianPortal(){
 const [status,setStatus]=useState(null),[statusLoading,setStatusLoading]=useState(true),[mode,setMode]=useState('login'),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [code,setCode]=useState(''),[loginId,setLoginId]=useState(''),[pwd,setPwd]=useState(''),[repeat,setRepeat]=useState(''),[confirmed,setConfirmed]=useState(false);
 const [session,setSession]=useState(null),[me,setMe]=useState(null),[summary,setSummary]=useState(null),[reading,setReading]=useState(false),[newId,setNewId]=useState(''),[copyInfo,setCopyInfo]=useState('');
 const alive=useRef(false),epoch=useRef(0),statusSeq=useRef(0),sessionRef=useRef(null),authLock=useRef(false),readSeq=useRef(0),readCtrl=useRef(null),readLock=useRef(false);
 const current=n=>alive.current&&epoch.current===n;
 function clearInputs(){setCode('');setLoginId('');setPwd('');setRepeat('');setConfirmed(false);}
 function clearSession(message=''){epoch.current++;authLock.current=false;setBusy(false);readSeq.current++;readCtrl.current?.abort();readLock.current=false;sessionRef.current=null;setSession(null);setMe(null);setSummary(null);setReading(false);setNewId('');setCopyInfo('');setMode('login');clearInputs();setError(message);}
 async function loadStatus(){const n=++statusSeq.current;setStatusLoading(true);try{const s=parseGuardianStatus(await guardianApi('status'));if(alive.current&&statusSeq.current===n){setStatus(s);if(!s.available&&(sessionRef.current||authLock.current))clearSession('家长摘要服务暂未开放或不可用。');}}
  catch{if(alive.current&&statusSeq.current===n){setStatus(null);if(sessionRef.current||authLock.current)clearSession('家长摘要服务状态未能确认，请重新登录。');}}
  finally{if(alive.current&&statusSeq.current===n)setStatusLoading(false);}
 }
 useEffect(()=>{alive.current=true;void loadStatus();return()=>{alive.current=false;epoch.current++;statusSeq.current++;readSeq.current++;readCtrl.current?.abort();sessionRef.current=null;};},[]);
 async function refresh(s=sessionRef.current){if(!s||sessionRef.current!==s||readLock.current)return;const n=epoch.current,r=++readSeq.current;
  if(Date.parse(s.expires_at)<=Date.now()){clearSession('家长会话已过期，请重新登录。');return;}
  readLock.current=true;const ctrl=new AbortController();readCtrl.current?.abort();readCtrl.current=ctrl;setReading(true);setMe(null);setSummary(null);setError('');
  const valid=()=>current(n)&&sessionRef.current===s&&readSeq.current===r;
  try{
   const identity=parseGuardianMe((await guardianApi('me',{token:s.session_token,signal:ctrl.signal}))?.data,s);if(!valid())return;
   const report=parseGuardianSummary((await guardianApi('summary',{token:s.session_token,signal:ctrl.signal}))?.data,identity);if(!valid())return;
   if(Date.parse(s.expires_at)<=Date.now()){clearSession('家长会话已过期，请重新登录。');return;}setMe(identity);setSummary(report);
  }catch(e){if(valid()&&e?.name!=='AbortError'){
    if([401,403,503].includes(e?.status)||!(e?.status===0||e?.status===429||e?.status>=500)){clearSession(e?.status?guardianFailure(e):'家长授权或学习摘要无法核对，请重新登录。');if(e?.status===503)void loadStatus();}
    else setError(guardianFailure(e));
  }}finally{if(valid()){readLock.current=false;setReading(false);}}
 }
 useEffect(()=>{if(!session)return;const pinned=session,ttl=Math.max(0,Date.parse(pinned.expires_at)-Date.now()),timer=setTimeout(()=>{if(sessionRef.current===pinned)clearSession('家长会话已过期，请重新登录。');},Math.min(ttl,2147483647));
  const poll=setInterval(()=>{if(document.visibilityState!=='hidden')void refresh(pinned);},30000);
  const focus=()=>{if(document.visibilityState!=='hidden')void refresh(pinned);};
  window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus);
  return()=>{clearTimeout(timer);clearInterval(poll);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus);};
 },[session]);
 function switchMode(next){if(authLock.current)return;epoch.current++;clearInputs();setMode(next);setError('');}
 function body(){try{return mode==='claim'?pwd===repeat?guardianClaimBody(code,pwd,confirmed):null:guardianLoginBody(loginId,pwd);}catch{return null;}}
 async function submit(e){e?.preventDefault();const payload=body();if(!payload||authLock.current||!status?.available||statusLoading||!guardianSecureTransport(window.location,window.isSecureContext))return;
  const chosen=mode,n=++epoch.current;authLock.current=true;setBusy(true);setError('');setPwd('');setRepeat('');setCode('');setConfirmed(false);
  try{const r=await guardianApi(chosen,{body:payload});if(!current(n))return;const next=parseGuardianSession(r?.data);if(chosen==='login'&&next.login_id!==payload.login_id)throw Error('登录ID未能核对。');sessionRef.current=next;setSession(next);setLoginId('');setNewId(chosen==='claim'?next.login_id:'');setCopyInfo('');await refresh(next);}
  catch(e){if(current(n)){setError(guardianFailure(e));if(e?.status===503)void loadStatus();}}
  finally{if(current(n)){authLock.current=false;setBusy(false);}}
 }
 async function logout(){const prior=sessionRef.current;if(!prior)return;clearSession('已退出本机家长摘要界面。');const n=epoch.current;
  if(Date.parse(prior.expires_at)<=Date.now())return;
  try{const r=await guardianApi('logout',{token:prior.session_token});if(current(n)&&r?.ok!==true)setError('已退出本机；服务端退出尚未确认，请联系机构核对授权。');}
  catch(e){if(current(n)&&![401,403].includes(e?.status))setError('已退出本机；服务端退出尚未确认，原会话可能有效至过期。必要时请联系机构撤销授权。');}
 }
 async function copyId(){const s=sessionRef.current,value=newId;if(!s||!value||value!==s.login_id||!navigator.clipboard?.writeText){setCopyInfo('请安全记录自己的登录ID，不要公开分享。');return;}try{await navigator.clipboard.writeText(value);if(alive.current&&sessionRef.current===s)setCopyInfo('已复制本人登录ID，请安全保管。');}catch{if(alive.current&&sessionRef.current===s)setCopyInfo('无法访问剪贴板，请手工安全记录。');}}
 const secure=guardianSecureTransport(window.location,window.isSecureContext);
 const available=Boolean(secure&&status?.available&&!statusLoading);
 return <main data-testid="guardian-portal" style={{minHeight:'100vh',background:'#f5f7fc',padding:'24px 14px'}}><div style={{maxWidth:740,margin:'0 auto'}}>
 <header className="row between wrap" style={{marginBottom:20}}><div className="row"><div className="brand-logo" style={{width:42,height:42,fontSize:22}}>{brand.mark}<i/></div><div><b style={{fontSize:18}}>{brand.product_name} · 家长学习摘要</b><div className="small muted">独立家长只读入口 · 不使用机构/教师/学员账号</div></div></div>{session&&<Button variant="outline" type="button" data-testid="guardian-logout" icon={LogOut} onClick={logout}>退出家长会话</Button>}</header>
 <Notice>{scopeText} 不提供任何通用平台登录权限，不收集联系方式。请使用机构在线下核验后安全交付的关联码。</Notice>
 <div className="row between wrap" data-testid="guardian-status"><Badge dot tone={available?'green':'gray'}>{statusLoading?'读取服务状态…':!secure?'需 HTTPS 安全连接':available?'家长只读摘要已开放':'家长摘要服务暂不可用'}</Badge><Button type="button" size="sm" variant="outline" icon={RefreshCw} disabled={busy||statusLoading} onClick={()=>void loadStatus()}>刷新服务状态</Button></div>
 {!secure&&<Notice error>家长摘要需 HTTPS 安全连接（仅本机 localhost、127.0.0.1 或 ::1 安全上下文可用于测试）。本页面不会在远程 HTTP 上传递密码、关联码或会话凭据。请使用机构提供的可信 HTTPS 入口。</Notice>}{error&&<Notice error>{error}</Notice>}
 {session?<><div className="card" style={{marginTop:16}}><div className="row between wrap"><b>独立授权会话 · 只读</b><Button type="button" variant="outline" data-testid="guardian-refresh-summary" icon={RefreshCw} loading={reading} disabled={!available} onClick={()=>void refresh()}>重新核对学习摘要</Button></div><div className="small muted">会话有效截止：{fmtTime(session.expires_at)}。刷新或关闭页面后需重新登录，授权撤销后无法继续读取。</div>
 {newId&&<Notice>认领成功，请立即安全记录你的独立家长登录ID（不是学员号或手机号），以后用它及自行设置的密码登录。<br/><b data-testid="guardian-login-id-once" className="mono" style={{overflowWrap:'anywhere',userSelect:'all'}}>{newId}</b><br/><Button type="button" size="sm" variant="outline" icon={Clipboard} onClick={copyId}>复制本人登录ID</Button>{copyInfo&&<span className="small muted"> {copyInfo}</span>}</Notice>}
 </div>{reading?<Loading text="正在核验授权与最新汇总…"/>:me&&summary&&available?<GuardianSummary me={me} summary={summary}/>:<Notice error>学习摘要暂未通过核对，不显示旧内容。请刷新服务状态或重新核对授权。</Notice>}{available&&<><GuardianProtectionPanel session={session} onInvalid={(p,message)=>{if(sessionRef.current===p)clearSession(message);}}/><GuardianNoticePanel session={session} onInvalid={(p,message)=>{if(sessionRef.current===p)clearSession(message);}}/><GuardianAcademicParentPanel key={session.login_id} session={session} onInvalid={(p,message)=>{if(sessionRef.current===p)clearSession(message);}}/></>}</>:available?<section className="card" style={{maxWidth:500,margin:'18px auto',padding:20}}>
 <div className="row wrap mb16"><Button type="button" variant={mode==='login'?'primary':'outline'} data-testid="guardian-login-tab" disabled={busy} onClick={()=>switchMode('login')}>家长登录</Button><Button type="button" variant={mode==='claim'?'primary':'outline'} data-testid="guardian-claim-tab" disabled={busy} onClick={()=>switchMode('claim')}>使用关联码认领</Button></div>
 <form onSubmit={submit}>
 {mode==='claim'?<><h3>认领本人监护授权</h3><p className="small muted">关联码仅使用一次、24小时有效。请只使用机构当面核验并交给你的原码，不上传到其它网站或发送给他人。</p>
 <Field label="一次性关联码" required><Input aria-label="一次性关联码" data-testid="guardian-claim-code" type="password" autoComplete="off" value={code} maxLength={43} disabled={busy} onChange={e=>{setCode(e.target.value);setConfirmed(false);}}/></Field>
 <Field label="设置独立家长密码" required hint="10–128字符，不要使用学员账号的密码。"><Input data-testid="guardian-claim-password" aria-label="设置独立家长密码" type="password" autoComplete="new-password" value={pwd} maxLength={128} disabled={busy} onChange={e=>{setPwd(e.target.value);setConfirmed(false);}}/></Field>
 <Field label="再次输入家长密码" required><Input data-testid="guardian-claim-password-confirm" aria-label="再次输入家长密码" type="password" autoComplete="new-password" value={repeat} maxLength={128} disabled={busy} onChange={e=>{setRepeat(e.target.value);setConfirmed(false);}}/></Field>
 {pwd&&repeat&&pwd!==repeat&&<span className="small" role="alert" style={{color:'#a23b3b'}}>两次输入的密码不一致。</span>}
 <Check testid="guardian-scope-confirm" label="确认本人是经线下核验的监护人，同意仅查看该学员学习摘要" value={confirmed} onChange={setConfirmed} disabled={busy}/>
 <Button className="block" type="submit" loading={busy} disabled={!body()}>确认认领并查看学习摘要</Button>
 </>:<><h3>使用独立家长登录ID</h3><p className="small muted">从认领成功时获得的家长登录ID，不是手机号或学生账号。</p>
 <Field label="家长登录ID" required><Input aria-label="家长登录ID" data-testid="guardian-login-id" autoComplete="off" value={loginId} maxLength={24} disabled={busy} onChange={e=>setLoginId(e.target.value)}/></Field>
 <Field label="独立家长密码" required><Input aria-label="独立家长密码" data-testid="guardian-login-password" type="password" autoComplete="current-password" value={pwd} maxLength={128} disabled={busy} onChange={e=>setPwd(e.target.value)}/></Field>
 <Button className="block" type="submit" loading={busy} disabled={!body()}>登录家长摘要</Button></>}
 </form></section>:<Notice error>若家长服务未开启，无法认领、登录或查看摘要。请联系机构管理员当面核对授权。</Notice>}
 <div className="small muted" style={{textAlign:'center',marginTop:20}}>本页仅为家长只读授权摘要，登录信息不与管理后台或桌面创作客户端共享。</div>
 </div></main>;
}

export function GuardianAggregate({user}){
 const owner=guardianAdminAccess(user)?user.id:null,ownerRef=useRef(owner);ownerRef.current=owner;
 const [state,setState]=useState(null),[page,setPage]=useState(1),[loading,setLoading]=useState(true),[error,setError]=useState('');const active=useRef(false),seq=useRef(0);
 async function load(){const n=++seq.current,captured=owner;if(!captured)return;setLoading(true);setError('');
  try{const r=await api('/admin/guardian-links/summary?page='+page+'&page_size=20');if(!active.current||ownerRef.current!==captured||seq.current!==n)return;
   if(!Array.isArray(r?.data)||!Number.isSafeInteger(r.total)||r.total<0||r.page!==page||!Number.isSafeInteger(r.page_size)||r.page_size<1)throw Error();
   const seen=new Set(),rows=[];for(const d of r.data){const item=parseGuardianAggregate(d);if(seen.has(item.org_id))throw Error();seen.add(item.org_id);rows.push(item);}
   setState({owner:captured,rows,total:r.total});
  }catch{if(active.current&&ownerRef.current===captured&&seq.current===n){setState(null);setError('平台机构汇总无法核对，请刷新。');}}finally{if(active.current&&ownerRef.current===captured&&seq.current===n)setLoading(false);}
 }
 useEffect(()=>{active.current=true;return()=>{active.current=false;seq.current++;};},[]);useEffect(()=>{setPage(1);},[owner]);useEffect(()=>{if(owner)void load();},[owner,page]);
 if(!owner)return null;const visible=state?.owner===owner?state:null,total=visible?.total||0;
 return <><PageHeader title="家长授权机构汇总" icon={ShieldCheck} sub="仅平台查看各机构匿名授权数量，不能获取学员名单、家长身份、登录ID、关联码或学习报告。" actions={<Button variant="outline" type="button" icon={RefreshCw} loading={loading} onClick={load}>刷新机构汇总</Button>}/>
 <Notice>仅用于平台监督授权数量。总数含历史和不可用记录，不代表有效家长数；只有本机构经核验的管理员可以签发或撤销授权。</Notice>{error&&<Notice error>{error}</Notice>}
 <section className="card pad-0" data-testid="guardian-admin-summary"><DataTable rows={visible?.rows||[]} loading={loading} rowKey="org_id" emptyText="暂无机构授权计数" columns={[{key:'org_id',title:'机构编号',render:r=>'#'+r.org_id},{key:'total_count',title:'总授权记录'},{key:'pending_count',title:'待认领'},{key:'active_count',title:'当前有效'},{key:'expired_count',title:'已到期'},{key:'revoked_count',title:'已撤销'}]}/>{total>20&&<div className="row between" style={{padding:12}}><Button type="button" variant="outline" size="sm" disabled={loading||page<=1} onClick={()=>setPage(v=>v-1)}>上一页</Button><span className="small muted">第 {page} / {Math.ceil(total/20)} 页</span><Button type="button" variant="outline" size="sm" disabled={loading||page*20>=total} onClick={()=>setPage(v=>v+1)}>下一页</Button></div>}</section></>;
}
export function AdminGuardianSummary(){const {user}=useAuth();return <GuardianAggregate user={user}/>;}
