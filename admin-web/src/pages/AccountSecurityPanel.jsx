import React,{useEffect,useRef,useState} from 'react';
import {api,auth} from '../api.js';
import {Button,Field,Input} from '../components.jsx';
import {secureAuthOrigin,factorPayload,mfaStatus,enrollmentData,recoveryCodes,safeAuthError} from './account-security-policy.js';

export default function AccountSecurityPanel({user,onClose,onRelogin}){
 const [status,setStatus]=useState(null),[old,setOld]=useState(''),[next,setNext]=useState(''),[confirm,setConfirm]=useState(''),[factorType,setFactorType]=useState('totp'),[factorCode,setFactorCode]=useState(''),[enroll,setEnroll]=useState(null),[otp,setOtp]=useState(''),[codes,setCodes]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState(''),[action,setAction]=useState('');
 // Only this exact verified user's bearer may perform these actions. An old
 // modal never picks up a newer login token at the time a request is sent.
 const ownerToken=useRef(auth.token),mounted=useRef(false),locked=useRef(false),readSeq=useRef(0);
 const current=()=>mounted.current&&ownerToken.current&&auth.token===ownerToken.current;
 useEffect(()=>{mounted.current=true;void refresh();return()=>{mounted.current=false;++readSeq.current;};},[]);
 useEffect(()=>{
   if(!codes?.length)return undefined;
   const warn=e=>{e.preventDefault();e.returnValue='';};
   window.addEventListener('beforeunload',warn);
   return()=>window.removeEventListener('beforeunload',warn);
 },[codes]);
 async function refresh(){
   if(!current()||locked.current)return;
   const seq=++readSeq.current;setStatus(null);setError('');
   try{
     const r=await api('/auth/mfa/status',{expectedToken:ownerToken.current});
     if(current()&&seq===readSeq.current)setStatus(mfaStatus(r.data));
   }catch(e){if(current()&&seq===readSeq.current)setError(e.message||'暂无法确认多因素验证状态');}
 }
 function currentFactor(){return status?.enabled?factorPayload(factorType,factorCode):undefined;}
 function wipe(){setOld('');setNext('');setConfirm('');setFactorCode('');setOtp('');}
 function relogin(result,message,expectsCodes=false){
   if(result?.ok!==true||result?.requires_relogin!==true)throw Error('尚未确认安全设置更新，请重新登录。');
   if(!current())return;
   // A successful mutation invalidated the old sequence. Keep its one-time
   // recovery codes mounted, never persist them or publish an auth event that
   // would unmount the display before the user confirms saving them.
   let display=null;let note=message;
   if(expectsCodes){try{display=recoveryCodes(result.recovery_codes);}catch{note+=' 恢复码回执无法确认；请使用验证器重新登录后生成新恢复码。';}}
   auth.clear();wipe();setEnroll(null);setCodes(display);setDone(note);
 }
 async function send(path,body){
   if(!current())throw Error('登录会话已变更，请重新打开账号安全。');
   const result=await api(path,{method:'POST',body,expectedToken:ownerToken.current});
   if(!current())throw Error('登录会话已变更，已丢弃旧安全请求。');
   return result;
 }
 async function run(operation){
   if(locked.current||done||!current())return;
   if(!secureAuthOrigin()){setError(safeAuthError('auth_https_required'));return;}
   if(!status){setError('请先核对准确的多因素验证状态。');return;}
   locked.current=true;setBusy(true);setError('');++readSeq.current;
   let reload=false;
   try{
     if(operation==='cancelEnroll'){const r=await send('/auth/mfa/enroll/cancel',{enrollment_id:enroll.enrollment_id});if(r?.ok!==true)throw Error('尚未确认取消，请稍后核对。');if(current()){setEnroll(null);wipe();reload=true;}return;}
     if(operation==='confirmEnroll'){if(!enroll)throw Error('请先开始绑定。');const c=factorPayload('totp',otp).code;relogin(await send('/auth/mfa/enroll/confirm',{enrollment_id:enroll.enrollment_id,code:c}),'多因素验证已启用。',true);return;}
     if(!old||old.length>128)throw Error('请输入当前密码。');
     if(operation==='password'){
       if(next===old||next.length<6||next.length>128||next!==confirm)throw Error('请输入不同且两次一致的新密码。');
       const factor=currentFactor();relogin(await send('/auth/password/change',{old_password:old,new_password:next,...(factor?{factor}:{})}),'密码已修改。');return;
     }
     const factor=currentFactor(),body={current_password:old,...(factor?{factor}:{})};
     if(operation==='enroll'){
       if(!status.available)throw Error('多因素验证服务暂不可用，请联系管理员。');
       const r=await send('/auth/mfa/enroll/start',body);
       if(current()){setEnroll(enrollmentData(r.data));wipe();}return;
     }
     if(operation==='disable'&&status.enabled){relogin(await send('/auth/mfa/disable',body),'多因素验证已停用。');return;}
     if(operation==='regenerate'&&status.enabled){relogin(await send('/auth/mfa/recovery/regenerate',body),'已生成新恢复码，旧恢复码失效。',true);return;}
     if(operation==='revoke'){relogin(await send('/auth/sessions/revoke-all',body),'已撤销全部登录会话。');return;}
     throw Error('请选择受支持的安全操作。');
   }catch(e){if(current()){setError(e.message||'安全设置操作未完成。');setFactorCode('');setOtp('');}}
   finally{locked.current=false;if(mounted.current){setBusy(false);if(reload&&current())void refresh();}}
 }
 const secure=secureAuthOrigin();
 return <main className="center-screen" style={{height:'auto',minHeight:'100vh',padding:'28px'}}><section className="card stack" style={{width:'min(600px,100%)',gap:12,padding:24}} data-testid="account-security-panel">
  <h2>账号安全 · {user?.name||'当前账号'}</h2>
  {done?<><div className="notice info" role="status">{done} 请重新登录。</div>{codes&&<><p>请现在离线保存以下一次性恢复码。关闭页面后不再展示，不能发给他人。</p><div className="card mono" style={{whiteSpace:'pre-wrap',userSelect:'text'}}>{codes.join('\n')}</div></>}<Button onClick={()=>{setCodes(null);onRelogin(ownerToken.current);}}>{codes?'我已妥善保存，重新登录':'重新登录'}</Button></>:<>
   {!secure&&<div className="login-err" role="alert">{safeAuthError('auth_https_required')}</div>}
   {error&&<div className="login-err" role="alert">{error}</div>}
   {!status?<p className="muted">正在确认多因素验证状态。<Button variant="ghost" disabled={!secure} onClick={refresh}>刷新</Button></p>:<p className="notice info">多因素验证：{status.enabled?(status.available?`已启用 · 剩余 ${status.recovery_codes_remaining} 枚恢复码`:'已启用，但当前服务不可用，请联系维护管理员。'):status.available?'可启用（推荐管理员）':'当前服务器未启用或此角色不支持'}</p>}
   {status&&secure&&enroll?<><h3>绑定身份验证器</h3><p>在身份验证器中手动添加账户及以下密钥，使用基于时间的一次性密码（6 位、30 秒）。不要将密钥发给他人。</p><div className="card mono" style={{wordBreak:'break-all',userSelect:'text'}}>{enroll.secret_base32}</div><p className="small muted">有效期：{enroll.expires_at}</p><Field label="动态验证码"><Input aria-label="动态验证码" value={otp} inputMode="numeric" maxLength={6} autoComplete="one-time-code" onChange={e=>setOtp(e.target.value)}/></Field><Button loading={busy} onClick={()=>run('confirmEnroll')}>确认启用并生成恢复码</Button><Button disabled={busy} variant="outline" onClick={()=>run('cancelEnroll')}>取消本次绑定</Button></>:<>
   {status&&secure?<><Field label="安全操作"><select aria-label="安全操作" className="input" value={action} disabled={busy} onChange={e=>{wipe();setError('');setAction(e.target.value);}}><option value="">请选择操作</option><option value="password">修改本人密码</option><option value="revoke">撤销所有设备会话</option>{status.available&&<option value="enroll">{status.enabled?'更换身份验证器':'启用多因素验证'}</option>}{status.enabled&&status.available&&<><option value="regenerate">重新生成恢复码</option><option value="disable">停用多因素验证</option></>}</select></Field>
   {action&&<><Field label="当前密码"><Input aria-label="当前密码" type="password" value={old} maxLength={128} autoComplete="current-password" onChange={e=>setOld(e.target.value)}/></Field>
   {action==='password'?<><Field label="新密码"><Input aria-label="新密码" type="password" value={next} maxLength={128} autoComplete="new-password" onChange={e=>setNext(e.target.value)}/></Field><Field label="再次输入新密码"><Input aria-label="再次输入新密码" type="password" value={confirm} maxLength={128} autoComplete="new-password" onChange={e=>setConfirm(e.target.value)}/></Field></>:null}
   {status.enabled&&<><Field label="验证方式"><select aria-label="验证方式" className="input" value={factorType} onChange={e=>{setFactorType(e.target.value);setFactorCode('');}}><option value="totp">动态验证码</option><option value="recovery">一次性恢复码</option></select></Field><Field label="动态验证码或恢复码"><Input aria-label="动态验证码或恢复码" value={factorCode} maxLength={80} autoComplete="one-time-code" onChange={e=>setFactorCode(e.target.value)}/></Field></>}
    {['revoke','disable','regenerate'].includes(action)&&<div className="notice info">此操作将使所有设备上的会话失效，完成后须重新登录。{action==='disable'?'停用将降低管理员账号的登录保护。':''}</div>}
    <Button loading={busy} disabled={status.enabled&&!status.available} onClick={()=>run(action)}>确认{action==='password'?'修改密码':action==='revoke'?'撤销全部会话':action==='enroll'?'开始绑定':action==='disable'?'停用':'生成恢复码'}</Button></>}
   </>:null}
    <Button variant="outline" disabled={busy} onClick={()=>{wipe();onClose();}}>返回工作台</Button>
   </>}
  </>}
 </section></main>;
}
