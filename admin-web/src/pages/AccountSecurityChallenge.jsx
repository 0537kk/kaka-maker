import React,{useEffect,useRef,useState} from 'react';
import {factorPayload} from './account-security-policy.js';
import {Button,Field,Input} from '../components.jsx';
export default function AccountSecurityChallenge({challenge,onCancel,onSubmit,onResult}){
  const [old,setOld]=useState(''),[next,setNext]=useState(''),[confirm,setConfirm]=useState(''),[code,setCode]=useState(''),[factorType,setFactorType]=useState('totp'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const mfa=challenge.challenge==='mfa';
  const alive=useRef(true),locked=useRef(false);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  async function submit(e){
    e.preventDefault();if(locked.current)return;setError('');
    let body;try{
      if(mfa)body=factorPayload(factorType,code);
      else{if(!old||next.length<6||next.length>128||next===old||next!==confirm)throw Error('请输入当前密码，并设置不同且两次一致的新密码。');body={old_password:old,new_password:next};}
    }catch(err){setError(err.message);return;}
    locked.current=true;setBusy(true);
    try{const result=await onSubmit(body);if(!alive.current)return;setOld('');setNext('');setConfirm('');setCode('');onResult(result);}
    catch(err){if(alive.current){setError(err.message||'验证失败，请重试。');setCode('');}}
    finally{locked.current=false;if(alive.current)setBusy(false);}
  }
  return <form className="login-card" data-testid="account-security-challenge" onSubmit={submit}>
    <h2>{mfa?'验证管理员身份':'首次登录：修改临时密码'}</h2>
    <p className="sub">{mfa?'请输入身份验证器显示的动态验证码，或一枚未使用的恢复码。':'管理员分配或重置了临时密码，在设置自己的密码之前不能进入工作台。'}</p>
    {error&&<div className="login-err" role="alert">{error}</div>}
    {mfa?<><Field label="验证方式"><select aria-label="验证方式" className="input" value={factorType} onChange={e=>{setFactorType(e.target.value);setCode('');}}><option value="totp">身份验证器动态验证码</option><option value="recovery">一次性恢复码</option></select></Field><Field label="动态验证码或恢复码"><Input aria-label="动态验证码或恢复码" value={code} onChange={e=>setCode(e.target.value)} autoComplete="one-time-code" maxLength={80} /></Field></>:<>
      <Field label="当前密码"><Input aria-label="当前密码" type="password" autoComplete="current-password" value={old} onChange={e=>setOld(e.target.value)} maxLength={128}/></Field>
      <Field label="新密码" hint="建议使用至少 10 位的独立强密码"><Input aria-label="新密码" type="password" autoComplete="new-password" value={next} onChange={e=>setNext(e.target.value)} maxLength={128}/></Field>
      <Field label="再次输入新密码"><Input aria-label="再次输入新密码" type="password" autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} maxLength={128}/></Field>
    </>}
    <Button type="submit" className="block" loading={busy}>{mfa?'验证身份':'确认修改密码'}</Button>
    <Button type="button" className="block" variant="ghost" onClick={()=>{alive.current=false;onCancel();}}>返回登录</Button>
  </form>;
}
