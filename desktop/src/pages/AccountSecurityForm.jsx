import React,{useEffect,useRef,useState} from 'react';
import {securityFactor} from '../account-security.mjs';
import {k} from '../cloud.js';

export default function AccountSecurityForm({challenge,session,onCancel,onResult}){
 const [action,setAction]=useState('password'),[old,setOld]=useState(''),[next,setNext]=useState(''),[confirm,setConfirm]=useState(''),[type,setType]=useState('totp'),[code,setCode]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const mfa=challenge?.challenge==='mfa',revoke=!challenge&&action==='revoke',factorRequired=mfa||(!challenge&&session?.user?.mfa_enabled===true);
 const label=challenge?(mfa?'验证身份':'确认修改密码'):(revoke?'撤销所有设备会话':'确认修改密码');
 const active=useRef(true),locked=useRef(false);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 async function submit(e){
  e.preventDefault();if(locked.current)return;setError('');
  let factor;try{
   if(!mfa&&(!old||(!revoke&&(next.length<6||next.length>128||next===old||confirm!==next))))throw Error('请输入当前密码及不同、两次一致的新密码。');
   factor=factorRequired?securityFactor(type,code):null;
  }catch(err){setError(err.message);return;}
  locked.current=true;setBusy(true);
  try{
   const res=challenge?await k.auth.continueChallenge({challenge_id:challenge.challenge_id,...(mfa?factor:{old_password:old,new_password:next})}):revoke?await k.auth.revokeSessions({current_password:old,expectedEpoch:session.epoch,...(factor?{factor}:{})}):await k.auth.changePassword({old_password:old,new_password:next,expectedEpoch:session.epoch,...(factor?{factor}:{})});
   if(!active.current)return;
   if(!res?.ok){setCode('');setError((res?.error?.message||'安全操作未完成')+(Number.isInteger(res?.retry_after)&&res.retry_after>0&&res.retry_after<=86400?`（${res.retry_after} 秒后可重试）`:''));return;}
   setOld('');setNext('');setConfirm('');setCode('');onResult(res);
  }catch(err){if(active.current)setError(err.message||'安全操作未完成');}
  finally{locked.current=false;if(active.current)setBusy(false);}
 }
 return <form className="login-form" data-testid="desktop-account-security" onSubmit={submit}>
  <p className="small muted">{challenge?(mfa?'使用已绑定身份验证器或恢复码完成验证。':'首次登录或管理员重置密码后，需要设置自己的密码。'):'修改密码或撤销所有设备会话后，请重新登录。管理员可在安全的管理后台设置双重验证。'}</p>
  {!challenge&&<><label className="field-label" htmlFor="security-action">安全操作</label><select id="security-action" className="input-shell" value={action} disabled={busy} onChange={e=>{setAction(e.target.value);setOld('');setNext('');setConfirm('');setCode('');setError('');}}><option value="password">修改本人的密码</option><option value="revoke">撤销所有设备会话</option></select></>}
  {!mfa&&<><label className="field-label" htmlFor="security-old">当前密码</label><div className="input-shell"><input id="security-old" type="password" value={old} onChange={e=>setOld(e.target.value)} maxLength={128} autoComplete="current-password"/></div>{!revoke&&<><label className="field-label" htmlFor="security-new">新密码</label><div className="input-shell"><input id="security-new" type="password" value={next} onChange={e=>setNext(e.target.value)} maxLength={128} autoComplete="new-password"/></div><label className="field-label" htmlFor="security-repeat">再次输入新密码</label><div className="input-shell"><input id="security-repeat" type="password" value={confirm} onChange={e=>setConfirm(e.target.value)} maxLength={128} autoComplete="new-password"/></div></>}</>}
  {factorRequired&&<><label className="field-label" htmlFor="security-type">验证方式</label><select id="security-type" className="input-shell" value={type} onChange={e=>{setType(e.target.value);setCode('');}}><option value="totp">身份验证器动态验证码</option><option value="recovery">一次性恢复码</option></select><label className="field-label" htmlFor="security-code">动态验证码或恢复码</label><div className="input-shell"><input id="security-code" value={code} onChange={e=>setCode(e.target.value)} maxLength={80} autoComplete="one-time-code"/></div></>}
  {error&&<div className="form-error" role="alert">{error}</div>}
  <button type="submit" className="primary-btn login-submit" disabled={busy}>{busy?'正在验证…':label}</button><button type="button" className="ghost-btn" disabled={busy&&!challenge} onClick={()=>{active.current=false;setOld('');setNext('');setConfirm('');setCode('');onCancel();}}>{challenge?'返回登录':'返回工作台'}</button>
 </form>;
}
