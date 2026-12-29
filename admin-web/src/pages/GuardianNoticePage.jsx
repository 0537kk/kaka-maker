import React,{useEffect,useRef,useState} from 'react';
import {AlertTriangle,BellRing,Info,RefreshCw,ShieldCheck,Smartphone} from 'lucide-react';
import {api,fmtTime,useAuth} from '../api.js';
import {Badge,Button,DataTable,Field,Loading,Modal,PageHeader,Select} from '../components.jsx';
import {guardianAdminAccess,guardianApi,guardianFailure} from './guardian-policy.js';
import {NOTICE_MESSAGE,NOTICE_LABELS,NOTICE_RELATIONS,noticeOrgAccess,parseOrgNoticeSettings,parseNoticePreference,parseWechatNoticeStatus,parseNoticeRecipient,parseGuardianNotice,parseNoticePage,noticePreferenceBody,noticeSendBody,newNoticeRequestId,noticeFailure} from './guardian-notice-policy.js';

const PAGE_SIZE=20;
const STATION='仅在家长独立摘要网页内展示固定文本。不发送微信、短信、邮件或其他外部消息；不传学员姓名、成绩、作品、聊天或任何自定义内容。';
function Notice({children,error=false}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'10px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Check({label,value,onChange,disabled,testid}){return <label className="row" style={{gap:8,alignItems:'flex-start',margin:'12px 0',fontWeight:600}}><input type="checkbox" aria-label={label} data-testid={testid} checked={value} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>;}
function MessageCard(){return <div className="pay-order-box" style={{display:'block',margin:'12px 0',padding:14}}><div className="small muted">唯一固定站内提醒文本（不可编辑）</div><b style={{display:'block',marginTop:6}}>{NOTICE_MESSAGE}</b></div>;}
function NoticeBadge({status,id}){return <span data-testid={'guardian-notice-status-'+id}><Badge dot tone={status==='unread'?'amber':status==='read'?'green':'gray'}>{NOTICE_LABELS[status]}</Badge></span>;}
function Pager({page,total,onChange,disabled=false}){return total>PAGE_SIZE?<div className="row between" style={{padding:12}}><Button type="button" size="sm" variant="outline" disabled={disabled||page<=1} onClick={()=>onChange(page-1)}>上一页</Button><span className="small muted">第 {page} / {Math.ceil(total/PAGE_SIZE)} 页</span><Button type="button" size="sm" variant="outline" disabled={disabled||page*PAGE_SIZE>=total} onClick={()=>onChange(page+1)}>下一页</Button></div>:null;}
function useOwnedResource(key,fetchData){
 const keyRef=useRef(key),alive=useRef(false),seq=useRef(0);keyRef.current=key;
 const [state,setState]=useState(null);
 async function reload(){if(!key)return null;const n=++seq.current,pinned=key;
  setState(s=>({key:pinned,data:s?.key===pinned?s.data:null,loading:true,error:''}));
  try{const data=await fetchData();if(alive.current&&keyRef.current===pinned&&seq.current===n){setState({key:pinned,data,loading:false,error:''});return data;}}
  catch{if(alive.current&&keyRef.current===pinned&&seq.current===n)setState({key:pinned,data:null,loading:false,error:'服务端记录未能核对，请刷新。'});}
  return null;
 }
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;};},[]);useEffect(()=>{if(key)void reload();},[key]);
 const visible=state?.key===key?state:null;
 return {data:visible?.data??null,loading:!!key&&(!visible||visible.loading),error:visible?.error||'',reload};
}
function WechatState({configured,loading,error,refresh,testid='wechat-notify-status'}){
 return <div className="card" data-testid={testid} style={{padding:14,margin:'12px 0'}}><div className="row between wrap"><div className="row"><Smartphone size={18}/><b>微信通道</b><Badge dot tone="gray">{loading?'正在核对通道…':configured?'微信通道未连接':'微信通道未连接 · 状态未核验'}</Badge></div>{refresh&&<Button variant="outline" type="button" size="sm" icon={RefreshCw} loading={loading} onClick={refresh}>刷新通道状态</Button>}</div>
 <p className="small muted" style={{margin:'8px 0 0'}}>官方上游协议、真实授权及发送能力尚未完成验证。当前没有可用的绑定、订阅授权、二维码、定时或实际外发能力；站内提醒不是微信消息。</p>{error&&<Notice error>{error}</Notice>}</div>;
}

export function OrgGuardianNoticePage({user}){
 const owner=noticeOrgAccess(user)?user.org_id+':'+user.id:null,ownerRef=useRef(owner);ownerRef.current=owner;
 const manage=noticeOrgAccess(user,'manage');
 const [recipientPage,setRecipientPage]=useState(1),[historyPage,setHistoryPage]=useState(1),[selected,setSelected]=useState(null),[dialog,setDialog]=useState(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef(false),lock=useRef(false),attempts=useRef(new Map());
 const settings=useOwnedResource(owner?owner+':settings':null,async()=>parseOrgNoticeSettings(await api('/org/guardian-notices/settings')));
 const recipients=useOwnedResource(owner?owner+':recipients:'+recipientPage:null,async()=>parseNoticePage(await api('/org/guardian-notices/recipients?page='+recipientPage+'&page_size='+PAGE_SIZE),parseNoticeRecipient,recipientPage,'link_id'));
 const history=useOwnedResource(owner?owner+':history:'+historyPage:null,async()=>parseNoticePage(await api('/org/guardian-notices?page='+historyPage+'&page_size='+PAGE_SIZE),r=>parseGuardianNotice(r,{org:true}),historyPage));
 const selectedRecipient=selected?.owner===owner?recipients.data?.rows.find(x=>x.link_id===selected.linkId):null;
 const settingsReady=Boolean(settings.data&&!settings.loading&&!settings.error),recipientsReady=Boolean(recipients.data&&!recipients.loading&&!recipients.error);
 const canSend=Boolean(manage&&settingsReady&&settings.data.internal_enabled&&settings.data.guardian_available&&recipientsReady&&selectedRecipient&&!busy);
 useEffect(()=>{active.current=true;return()=>{active.current=false;attempts.current.clear();};},[]);
 useEffect(()=>{setSelected(null);setDialog(null);setConfirmed(false);setNotice('');setError('');setRecipientPage(1);setHistoryPage(1);attempts.current.clear();},[owner]);
 function pick(value){if(lock.current)return;const id=Number(value);setSelected(recipients.data?.rows.some(r=>r.link_id===id)?{owner,linkId:id}:null);setNotice('');setError('');}
 function refresh(){if(lock.current)return;setNotice('');setError('');void settings.reload();void recipients.reload();void history.reload();}
 function beginSetting(){if(!manage||!settingsReady||lock.current)return;const enabled=!settings.data.internal_enabled;if(enabled&&!settings.data.guardian_available)return;setDialog({owner,kind:'settings',enabled});setConfirmed(false);setError('');setNotice('');}
 function beginSend(){if(!canSend||lock.current)return;setDialog({owner,kind:'send',linkId:selectedRecipient.link_id});setConfirmed(false);setError('');setNotice('');}
 function close(){if(!lock.current){setDialog(null);setConfirmed(false);setError('');}}
 const dialogCurrent=dialog?.owner===owner,sendDialog=dialog?.kind==='send',desired=dialog?.enabled;
 const canConfirm=Boolean(dialogCurrent&&manage&&confirmed&&!busy&&(sendDialog?canSend&&selectedRecipient.link_id===dialog.linkId:settingsReady&&settings.data.internal_enabled!==desired&&(!desired||settings.data.guardian_available)));
 async function submit(){
  if(!canConfirm||lock.current)return;const pinned=owner,kind=dialog.kind,enabled=dialog.enabled,recipient=selectedRecipient;
  const current=()=>active.current&&ownerRef.current===pinned;
  lock.current=true;setBusy(true);setConfirmed(false);setError('');setNotice('');
  try{
   if(kind==='settings'){
    const next=parseOrgNoticeSettings(await api('/org/guardian-notices/settings',{method:'PUT',body:noticePreferenceBody(enabled,true)}));if(!current())return;
    if(next.internal_enabled!==enabled)throw Error('设置未确认。');setNotice(next.internal_enabled?'机构站内提醒已开启；仍需家长主动订阅并由你单人手动确认。':'已停用机构新的站内提醒。原已同意接收的历史站内记录仍由家长控制。');
   }else{
    let key=attempts.current.get(recipient.link_id);if(!key){key=newNoticeRequestId();attempts.current.set(recipient.link_id,key);}
    const reply=await api('/org/guardian-notices',{method:'POST',body:noticeSendBody(recipient.link_id,key,true)});if(!current())return;
    const r=parseGuardianNotice(reply?.data,{org:true});if(r.link_id!==recipient.link_id||r.student_id!==recipient.student_id||r.relationship!==recipient.relationship)throw Error('返回提醒与原关联不一致。');
    attempts.current.delete(recipient.link_id);setNotice('服务端已核对站内提醒记录：'+NOTICE_LABELS[r.status]+'。未发出任何微信、短信或其他外部消息。');
   }
   setDialog(null);setConfirmed(false);await Promise.all([settings.reload(),recipients.reload(),history.reload()]);
  }catch(e){if(current()){setError(noticeFailure(e));await Promise.all([settings.reload(),recipients.reload(),history.reload()]);}}
  finally{lock.current=false;if(current())setBusy(false);}
 }
 if(!owner)return null;
 return <><PageHeader title="家长站内学习提醒" icon={BellRing} sub="仅向已线下核验监护授权且家长主动订阅的有效关联，手动记录一条固定文本站内提醒。" actions={<Button type="button" variant="outline" icon={RefreshCw} disabled={busy} loading={settings.loading||recipients.loading||history.loading} onClick={refresh}>刷新提醒和授权资格</Button>}/>
 <Notice>{STATION} 家长不订阅或撤回订阅，不影响学习摘要授权；本机构不会自动定时或群发。</Notice>
 <WechatState configured={settingsReady&&settings.data.wechat_available===false} loading={settings.loading} error={settings.error} testid="org-wechat-notify-status"/>
 <section className="card" data-testid="guardian-notice-org-status" style={{marginBottom:14}}><div className="row between wrap"><div><b>机构站内提醒总开关</b><div className="small muted">实际状态由服务端确认。仅能允许手动单人记录，不能开启任何外发渠道。</div></div><div className="row wrap"><Badge dot tone={settingsReady&&settings.data.internal_enabled&&settings.data.guardian_available?'green':'gray'}>{!settingsReady?'状态待核对':!settings.data.guardian_available?'家长摘要服务未开放':settings.data.internal_enabled?'站内提醒已开启':'站内提醒已停用'}</Badge>{manage&&<Button type="button" size="sm" variant="outline" data-testid="guardian-notice-org-toggle" disabled={!settingsReady||busy||!settings.data.internal_enabled&&!settings.data.guardian_available} onClick={beginSetting}>{settings.data?.internal_enabled?'停用机构站内提醒':'开启机构站内提醒'}</Button>}</div></div>{settings.error&&<Notice error>{settings.error}</Notice>}</section>
 <section className="card" style={{marginBottom:14}} data-testid="guardian-notice-recipients"><h3 style={{fontSize:15}}>选择一个已主动订阅的有效家长关联</h3><p className="small muted">仅显示服务器确认的监护授权和订阅资格。不显示家长身份资料或联系方式。每个关联24小时最多1条，本机构每天最多100条。</p>
 <MessageCard/><Field label="选择单个收件关联" required><Select aria-label="选择单个收件关联" data-testid="guardian-notice-recipient" placeholder={recipients.loading?'正在核对资格…':'请选择已订阅家长关联'} options={(recipients.data?.rows||[]).map(r=>[String(r.link_id),r.student_name+' · '+NOTICE_RELATIONS[r.relationship]+' · 关联 #'+r.link_id])} value={selectedRecipient?String(selectedRecipient.link_id):''} disabled={!recipientsReady||busy} onChange={e=>pick(e.target.value)}/></Field>
 {recipients.error&&<Notice error>{recipients.error}</Notice>}{recipientsReady&&!recipients.data.rows.length&&<Notice>目前没有符合资格且主动订阅的有效家长关联。</Notice>}
 <Pager page={recipientPage} total={recipients.data?.total||0} disabled={busy||recipients.loading} onChange={p=>{setSelected(null);setRecipientPage(p);}}/>
 {manage&&<Button data-testid="guardian-notice-send" type="button" icon={BellRing} disabled={!canSend} onClick={beginSend}>记录一条站内提醒</Button>}
 </section>
 {notice&&<Notice>{notice}</Notice>}{error&&!dialogCurrent&&<Notice error>{error}</Notice>}
 <section className="card pad-0" data-testid="guardian-notice-history"><div style={{padding:'14px 16px'}}><h3 style={{fontSize:15}}>本机构站内提醒历史</h3><p className="small muted">已记录不等于家长已阅读，也不代表外部送达。</p>{history.error&&<Notice error>{history.error}</Notice>}</div>
 <DataTable rows={history.data?.rows||[]} loading={history.loading} emptyText="暂无站内提醒记录" columns={[
 {key:'link',title:'授权关联',render:r=><div className="small">关联 #{r.link_id}<br/><span className="muted">学员 #{r.student_id} · {NOTICE_RELATIONS[r.relationship]}</span></div>},
 {key:'message',title:'固定站内文本',render:r=>r.message},
 {key:'status',title:'实际记录状态',render:r=><NoticeBadge status={r.status} id={r.id}/>},
 {key:'date',title:'记录 / 阅读 / 取消时间',render:r=><div className="small muted">记录 {fmtTime(r.created_at)}{r.read_at&&<div>阅读 {fmtTime(r.read_at)}</div>}{r.cancelled_at&&<div>取消 {fmtTime(r.cancelled_at)}</div>}</div>}
 ]}/><Pager page={historyPage} total={history.data?.total||0} disabled={busy||history.loading} onChange={setHistoryPage}/></section>
 {dialogCurrent&&<Modal title={sendDialog?'确认单人站内学习提醒':desired?'开启机构站内提醒':'停用机构站内提醒'} open width={520} onClose={close} footer={<><Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button><Button type="button" loading={busy} disabled={!canConfirm} onClick={submit}>{sendDialog?'确认记录站内提醒':desired?'确认开启站内提醒':'确认停用站内提醒'}</Button></>}>
 {error&&<Notice error>{error}</Notice>}
 {sendDialog?<><div><b>当前对象：{selectedRecipient?.student_name||'资格已变化'} · {NOTICE_RELATIONS[selectedRecipient?.relationship]||'待核对'}</b></div><MessageCard/><Notice>{STATION} 只记录给这个已主动订阅关联。重复请求使用同一标识，实际频率和权限由服务端核验。</Notice><Check testid="guardian-notice-send-confirm" label="确认仅向所选已授权家长记录一条固定站内提醒" value={confirmed} disabled={busy||!selectedRecipient} onChange={setConfirmed}/></>:<><Notice>{desired?'开启后仍需家长主动同意订阅，并由机构逐个明确选择记录。不会自动推送或外发。':'停用后不能新建站内提醒；并不撤销家长的学习摘要授权或自动删除历史记录。'} {STATION}</Notice><Check testid="guardian-notice-org-confirm" label={desired?'确认仅启用经家长同意的站内提醒（不发送微信）':'确认停用机构新站内提醒'} value={confirmed} disabled={busy} onChange={setConfirmed}/></>}
 </Modal>}
 </>;
}
export function OrgGuardianNotices(){const {user}=useAuth();return <OrgGuardianNoticePage user={user}/>;}

export function GuardianNoticePanel({session,onInvalid}){
 const [pref,setPref]=useState(null),[wechat,setWechat]=useState(null),[wechatLoading,setWechatLoading]=useState(true),[wechatError,setWechatError]=useState(''),[records,setRecords]=useState(null),[page,setPage]=useState(1),[loading,setLoading]=useState(true),[dialog,setDialog]=useState(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef(false),sessionRef=useRef(session),invalidRef=useRef(onInvalid),seq=useRef(0),wechatSeq=useRef(0),lock=useRef(false),ctrl=useRef(null),wechatCtrl=useRef(null);sessionRef.current=session;invalidRef.current=onInvalid;
 const pageRef=useRef(page);pageRef.current=page;
 const valid=(p,n)=>active.current&&sessionRef.current===p&&Date.parse(p.expires_at)>Date.now()&&(n===undefined||seq.current===n);
 const invalid=(p,e)=>{if(valid(p)&&e?.status===401){setPref(null);setRecords(null);setWechat(null);invalidRef.current?.(p,guardianFailure(e));return true;}return false;};
 async function loadWechat(){const pinned=session,n=++wechatSeq.current;wechatCtrl.current?.abort();const c=new AbortController();wechatCtrl.current=c;setWechatLoading(true);setWechatError('');
  try{const data=parseWechatNoticeStatus(await guardianApi('wechatStatus',{token:pinned.session_token,signal:c.signal}));if(valid(pinned)&&wechatSeq.current===n)setWechat(data);}
  catch(e){if(valid(pinned)&&wechatSeq.current===n&&e?.name!=='AbortError'&&!invalid(pinned,e)){setWechat(null);setWechatError('微信通道尚未核验；不提供绑定或外发。');}}
  finally{if(valid(pinned)&&wechatSeq.current===n)setWechatLoading(false);}
 }
 async function load(target=page,force=false){if(lock.current&&!force)return;const pinned=session,n=++seq.current;ctrl.current?.abort();const c=new AbortController();ctrl.current=c;setLoading(true);setError('');setRecords(null);
  try{const p=parseNoticePreference(await guardianApi('noticePreferences',{token:pinned.session_token,signal:c.signal}));if(!valid(pinned,n))return;setPref(p);
   if(p.internal_enabled){const r=parseNoticePage(await guardianApi('notices',{token:pinned.session_token,page:target,pageSize:PAGE_SIZE,signal:c.signal}),parseGuardianNotice,target);if(valid(pinned,n))setRecords(r);}
  }catch(e){if(valid(pinned,n)&&e?.name!=='AbortError'&&!invalid(pinned,e)){setPref(null);setRecords(null);setError('站内提醒偏好或记录未能核对；学习摘要授权不受影响。');}}
  finally{if(valid(pinned,n))setLoading(false);}
 }
 useEffect(()=>{active.current=true;void loadWechat();void load(1);
  const refreshVisible=()=>{if(document.visibilityState!=='hidden'&&!lock.current)void load(pageRef.current);};
  const timer=setInterval(refreshVisible,30000);window.addEventListener('focus',refreshVisible);document.addEventListener('visibilitychange',refreshVisible);
  return()=>{active.current=false;seq.current++;wechatSeq.current++;ctrl.current?.abort();wechatCtrl.current?.abort();clearInterval(timer);window.removeEventListener('focus',refreshVisible);document.removeEventListener('visibilitychange',refreshVisible);};},[]);
 function navigatePage(p){if(lock.current||!pref?.internal_enabled)return;setPage(p);setNotice('');void load(p);}
 function refresh(){if(lock.current)return;setNotice('');void load(page);void loadWechat();}
 function begin(enabled){if(!pref||loading||lock.current||pref.internal_enabled===enabled)return;setDialog({enabled,owner:session});setConfirmed(false);setError('');setNotice('');}
 function close(){if(!lock.current){setDialog(null);setConfirmed(false);setError('');}}
 async function save(){if(!dialog||dialog.owner!==session||!confirmed||!pref||loading||lock.current||pref.internal_enabled===dialog.enabled)return;
  const pinned=session,wanted=dialog.enabled;lock.current=true;seq.current++;ctrl.current?.abort();setBusy('preferences');setConfirmed(false);setError('');setRecords(null);
  try{const p=parseNoticePreference(await guardianApi('noticePreferencesUpdate',{token:pinned.session_token,body:noticePreferenceBody(wanted,true)}));if(!valid(pinned))return;
   if(p.internal_enabled!==wanted)throw Error('偏好未确认。');setPref(p);setPage(1);setDialog(null);setNotice(wanted?'已明确订阅站内固定学习提醒；任何时候可撤回，不会接收微信或短信。':'已退订站内提醒；待阅读提醒已取消，学习摘要访问授权不变。');await load(1,true);
  }catch(e){if(valid(pinned)&&!invalid(pinned,e)){const message=noticeFailure(e);await load(page,true);if(valid(pinned))setError(message);}}
  finally{lock.current=false;if(valid(pinned))setBusy('');}
 }
 async function read(row){if(lock.current||loading||!pref?.internal_enabled||row.status!=='unread'||!records?.rows.some(r=>r.id===row.id&&r.status==='unread'))return;
  const pinned=session;lock.current=true;seq.current++;ctrl.current?.abort();setBusy('read:'+row.id);setError('');setNotice('');
  try{const r=parseGuardianNotice((await guardianApi('noticeRead',{token:pinned.session_token,noticeId:row.id,body:{confirm:true}}))?.data);if(!valid(pinned))return;
   if(r.id!==row.id||r.status!=='read'||r.created_at!==row.created_at)throw Error('已读状态未核对。');setRecords(old=>old?{...old,rows:old.rows.map(x=>x.id===r.id?r:x)}:old);setNotice('服务端已确认标记已读。');await load(page,true);
  }catch(e){if(valid(pinned)&&!invalid(pinned,e)){const message=noticeFailure(e);await load(page,true);if(valid(pinned))setError(message);}}
  finally{lock.current=false;if(valid(pinned))setBusy('');}
 }
 const dialogCurrent=dialog?.owner===session;
 return <section className="card" data-testid="guardian-notice-panel" style={{padding:16,marginTop:15}}><div className="row between wrap"><div><h3 style={{fontSize:16}}>家长站内学习提醒</h3><p className="small muted">自愿订阅，可随时退订；不影响学习摘要。</p></div><Button data-testid="guardian-notice-refresh" type="button" size="sm" variant="outline" icon={RefreshCw} disabled={Boolean(busy)} loading={loading} onClick={refresh}>刷新站内提醒</Button></div>
 <Notice>{STATION} 只有你主动同意的站内提醒才会展示，机构总开关关闭后不再新增。</Notice>
 <div className="row between wrap" data-testid="guardian-notice-preference-status"><div><Badge dot tone={pref?.internal_enabled?'green':'gray'}>{loading?'正在核对提醒偏好…':pref?.internal_enabled?'已自愿订阅站内提醒':pref?'未订阅站内提醒':'提醒偏好待核对'}</Badge>{pref&&<div className="small muted">{pref.org_enabled?'机构站内提醒已开启':'机构新站内提醒暂未开启'}</div>}</div>{pref&&<Button type="button" size="sm" variant="outline" data-testid={pref.internal_enabled?'guardian-notice-opt-out':'guardian-notice-opt-in'} disabled={loading||Boolean(busy)} onClick={()=>begin(!pref.internal_enabled)}>{pref.internal_enabled?'退订站内提醒':'订阅站内提醒'}</Button>}</div>
 <WechatState configured={!!wechat} loading={wechatLoading} error={wechatError} testid="guardian-wechat-notify-status" refresh={()=>void loadWechat()}/>
 {notice&&<Notice>{notice}</Notice>}{error&&!dialogCurrent&&<Notice error>{error}</Notice>}
 {pref?.internal_enabled?<div data-testid="guardian-notices">{loading?<Loading text="正在读取本人站内提醒…"/>:<>{(records?.rows||[]).length?(records?.rows||[]).map(r=><div key={r.id} className="card" style={{padding:12,margin:'8px 0',background:'#f8fafc'}}><div className="row between wrap"><NoticeBadge status={r.status} id={r.id}/>{r.status==='unread'&&<Button type="button" size="sm" variant="outline" data-testid={'guardian-notice-read-'+r.id} loading={busy==='read:'+r.id} disabled={Boolean(busy)} onClick={()=>read(r)}>标记已读</Button>}</div><div style={{margin:'8px 0'}}>{r.message}</div><div className="small muted">{fmtTime(r.created_at)}{r.read_at?' · 阅读 '+fmtTime(r.read_at):''}</div></div>):<p className="small muted">暂无可查看的站内提醒。</p>}<Pager page={page} total={records?.total||0} disabled={Boolean(busy)} onChange={navigatePage}/></>}</div>:<p className="small muted">尚未订阅或已退订时，不显示提醒历史；学习摘要继续独立可用。</p>}
 {dialogCurrent&&<Modal open width={500} title={dialog.enabled?'自愿订阅站内学习提醒':'退订站内学习提醒'} onClose={close} footer={<><Button type="button" variant="outline" disabled={Boolean(busy)} onClick={close}>取消</Button><Button type="button" loading={busy==='preferences'} disabled={!confirmed||loading||Boolean(busy)||!pref} onClick={save}>{dialog.enabled?'确认开启站内提醒':'确认退订站内提醒'}</Button></>}>
 {error&&<Notice error>{error}</Notice>}{dialog.enabled?<><MessageCard/><Notice>{STATION} 由机构管理员确认记录，最多每24小时一条。你可以随时撤回订阅，不影响自己的学习摘要。</Notice></>:<Notice>退订后不再接收新站内提醒，未阅读站内记录取消；不影响当前学习摘要和家长关联授权。</Notice>}
 <Check testid="guardian-notice-pref-confirm" label={dialog.enabled?'确认自愿接收站内固定学习提醒（不接收微信或短信）':'确认退订站内学习提醒（不影响学习摘要）'} value={confirmed} disabled={Boolean(busy)} onChange={setConfirmed}/>
 </Modal>}
 </section>;
}

export function WechatNotifyAdminPage({user}){
 const owner=guardianAdminAccess(user)?String(user.id):null;
 const status=useOwnedResource(owner?owner+':wechat':null,async()=>parseWechatNoticeStatus(await api('/admin/wechat-notify/status')));
 if(!owner)return null;
 return <><PageHeader title="微信通知通道状态" icon={Smartphone} sub="只读接入准备状态，未通过真实微信官方接口、授权或发送能力验证。"/>
 <WechatState configured={!!status.data} loading={status.loading} error={status.error} refresh={()=>void status.reload()}/>
 <Notice error>当前不得手工标记已绑定、已授权或已送达；历史演示绑定和定时字段不是授权证明，不能用于发送。正式接入前需要确认官方协议、隐私合规和真正授权流程。本页面不会生成小程序码或访问外部微信服务。</Notice>
 <div className="card"><b>已实际可用的提醒方式</b><p className="small muted">机构仅可向主动同意的有效家长关联，手动记录固定站内文本；家长在独立摘要网页中查看或退订。没有外部发送。</p></div></>;
}
export function AdminWechatNotify(){const {user}=useAuth();return <WechatNotifyAdminPage user={user}/>;}
