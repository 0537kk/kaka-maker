import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,Info,KeyRound} from 'lucide-react';
import {api} from '../api.js';
import {Button,Field,Input} from '../components.jsx';
import {SEND_SMS,RESET_PASSWORD,explicitlyDev,resetAvailable,validResetPhone,validResetCode,parseResetDelivery,passwordProblem,smsError,secondsRemaining} from './sms-reset.js';

export default function PasswordResetForm({status,statusLoading=false,statusError='',refreshStatus,initialPhone='',tracker,onBack,onSuccess}){
 const [phone,setPhone]=useState(validResetPhone(initialPhone)?initialPhone.trim():''),[code,setCode]=useState(''),[password,setPassword]=useState(''),[confirmation,setConfirmation]=useState(''),[challenge,setChallenge]=useState(null),[error,setError]=useState(''),[sending,setSending]=useState(false),[submitting,setSubmitting]=useState(false),[now,setNow]=useState(Date.now());
 const alive=useRef(true),seq=useRef(0),phoneRef=useRef(phone),sendLock=useRef(false),submitLock=useRef(false);
 const phoneKey=phone.trim(),state=tracker.get(phoneKey),remaining=secondsRemaining(state?.retryUntil,now),anyPending=[...tracker.values()].some(x=>x.pending);
 const available=resetAvailable(status)&&!statusLoading;
 const currentChallenge=challenge&&challenge.phone===phoneKey&&challenge.mode===status?.mode&&challenge.development===status?.development?challenge:null;
 const expires=secondsRemaining(currentChallenge?.expiresAt,now),passwordError=passwordProblem(password,confirmation,status),maySubmit=Boolean(available&&currentChallenge&&expires&&validResetCode(code)&&!passwordError&&!sending&&!submitting);
 useEffect(()=>{alive.current=true;const t=setInterval(()=>setNow(Date.now()),500);return()=>{alive.current=false;seq.current++;clearInterval(t);};},[]);
 useEffect(()=>{if(challenge&&!currentChallenge){setChallenge(null);setCode('');setPassword('');setConfirmation('');}},[status?.mode,status?.development]);
 function changePhone(value){if(submitLock.current)return;phoneRef.current=value;seq.current++;setPhone(value);setChallenge(null);setCode('');setPassword('');setConfirmation('');setError('');setSending(false);}
 async function send(){
   const target=phoneRef.current.trim();if(sendLock.current||submitLock.current||!available||!validResetPhone(target)||[...tracker.values()].some(r=>r.pending)||secondsRemaining(tracker.get(target)?.retryUntil))return;
   sendLock.current=true;const serial=++seq.current,record={pending:true,retryUntil:0};tracker.set(target,record);setSending(true);setError('');setChallenge(null);setCode('');
   const current=()=>alive.current&&seq.current===serial&&phoneRef.current.trim()===target;
   try{
     const result=await api(SEND_SMS,{method:'POST',body:{phone:target,purpose:'reset'}}),info=parseResetDelivery(result,status);
     record.retryUntil=Date.now()+info.retryAfter*1000;
     if(current()){setChallenge({...info,phone:target,expiresAt:Date.now()+info.expiresIn*1000});setNow(Date.now());}
   }catch(e){
     if(e?.status===429||e?.status===0||e?.status===503||e?.status===undefined){record.retryUntil=Date.now()+(e?.retryAfter||status?.retry_after||60)*1000;}
     if(current())setError(e?.status===undefined?'发送结果未能核对，请刷新短信状态后再试。':smsError(e));
   }finally{record.pending=false;sendLock.current=false;if(alive.current){setNow(Date.now());setSending(false);}}
 }
 async function submit(e){
   e.preventDefault();if(submitLock.current||sendLock.current||!maySubmit||!currentChallenge||secondsRemaining(currentChallenge.expiresAt)<=0)return;
   const target=phoneKey,serial=++seq.current,pinned=currentChallenge;submitLock.current=true;setSubmitting(true);setError('');
   const current=()=>alive.current&&seq.current===serial&&phoneRef.current.trim()===target;
   try{
     const result=await api(RESET_PASSWORD,{method:'POST',body:{phone:target,code,new_password:password,challenge_id:pinned.challengeId}});
     if(!current())return;
     if(result?.ok!==true||result.requires_relogin!==true)throw Error('密码重置结果未确认，请稍后核对。');
     setChallenge(null);setCode('');setPassword('');setConfirmation('');onSuccess(target);
   }catch(e){if(current()){
     setError(e?.status===undefined?'未能确认密码重置结果，请返回登录尝试或稍后核对。':smsError(e,'reset'));
     if(e?.code==='invalid_code')setCode('');
     if(e?.status===429||e?.code==='too_many_attempts'){const record=tracker.get(target)||{pending:false,retryUntil:0};record.retryUntil=Math.max(record.retryUntil,Date.now()+(e?.retryAfter||status?.retry_after||60)*1000);tracker.set(target,record);setChallenge(null);setCode('');setNow(Date.now());}
   }}finally{submitLock.current=false;if(current())setSubmitting(false);}
 }
 function back(){if(submitLock.current)return;seq.current++;setChallenge(null);setCode('');setPassword('');setConfirmation('');onBack();}
 return <form className="login-card" data-testid="password-reset-form" onSubmit={submit}>
   <h2>重置密码</h2><p className="sub">使用已注册的手机号验证身份。密码重置后请用新密码重新登录。</p>
   <div className="notice info" style={{alignItems:'flex-start',marginBottom:12}}><Info size={15}/><span>真实短信可能产生服务商费用。只有你主动点击「发送验证码」才会提交发送请求，不会自动发送。</span></div>
   {statusLoading?<p className="small muted" role="status">正在核对短信服务状态…</p>:!available?<div className="login-err" role="alert">{statusError?'短信状态未确认。':'短信服务未配置或暂不可用。'} 请联系管理员或刷新状态。</div>:explicitlyDev(status)?<div className="notice warn" role="status">本地开发演示模式，不会发送真实短信。</div>:null}
   <div className="row" style={{justifyContent:'flex-end',marginBottom:6}}><Button type="button" variant="ghost" size="sm" disabled={statusLoading||sending||submitting} onClick={refreshStatus}>刷新短信状态</Button></div>
   {error&&<div className="login-err" role="alert">{error}</div>}
   <Field label="手机号" required hint="输入11位中国大陆手机号"><Input aria-label="手机号" type="tel" inputMode="numeric" autoComplete="tel" value={phone} disabled={submitting} onChange={e=>changePhone(e.target.value)} placeholder="请输入手机号" maxLength={15}/></Field>
   <div className="field"><label>短信验证码</label><div className="row" style={{gap:8,alignItems:'stretch'}}><Input aria-label="短信验证码" type="text" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={6} value={code} disabled={submitting||!currentChallenge||!expires} onChange={e=>setCode(e.target.value)} placeholder="手动输入6位验证码" style={{flex:1,minWidth:0}}/><Button type="button" variant="outline" disabled={!available||!validResetPhone(phone)||remaining>0||anyPending||submitting} loading={sending} onClick={send}>{remaining?`重新发送（${remaining} 秒）`:'发送验证码'}</Button></div>
    {currentChallenge?<div className="hint" role="status">{currentChallenge.delivery==='dev'?'开发演示请求已受理，不会发送真实短信。':'发送请求已受理。若该手机号可重置且通道可用，请留意短信；受理不代表已送达。'} {expires?`验证码剩余有效期 ${expires} 秒。`:'验证码已过期，请重新发送。'}</div>:anyPending&&!sending?<span className="hint">上一条发送请求尚未确认，请稍候。</span>:null}
    {!statusLoading&&currentChallenge?.devCode&&explicitlyDev(status)&&currentChallenge.delivery==='dev'&&expires>0?<div className="notice warn" role="status" style={{marginTop:6}}>仅本地开发演示验证码：{currentChallenge.devCode}（不会真实发送，请手动输入）</div>:null}
   </div>
   <Field label="新密码" required hint={`${explicitlyDev(status)?6:10}–128 个字符；请勿使用演示密码或常见弱密码。`}><Input type="password" aria-label="新密码" autoComplete="new-password" value={password} disabled={submitting} maxLength={128} onChange={e=>setPassword(e.target.value)} placeholder="设置新密码"/></Field>
   <Field label="再次输入新密码" required><Input type="password" aria-label="再次输入新密码" autoComplete="new-password" value={confirmation} disabled={submitting} maxLength={128} onChange={e=>setConfirmation(e.target.value)} placeholder="确认新密码"/>{confirmation&&passwordError?<span className="hint" style={{color:'#b42c31'}}>{passwordError}</span>:null}</Field>
   <Button type="submit" size="lg" className="block" icon={KeyRound} disabled={!maySubmit} loading={submitting}>确认重置密码</Button>
   <Button type="button" className="block" style={{marginTop:10}} variant="ghost" icon={ArrowLeft} onClick={back} disabled={submitting}>返回登录</Button>
 </form>;
}
