import React,{useEffect,useRef,useState} from 'react';
import {Icon} from '../components/Icons.jsx';
import {k} from '../cloud.js';
import './PasswordRecovery.css';

const PHONE=/^1\d{10}$/,CODE=/^\d{6}$/,CHALLENGE=/^[a-f0-9]{32}$/;
const errorText=(r,fallback)=>typeof r?.error?.message==='string'?r.error.message:fallback;
const seconds=(n,fallback,max=600)=>Number.isInteger(n)&&n>0&&n<=max?n:fallback;
const now=()=>Date.now();
const left=deadline=>Math.max(0,Math.ceil((deadline-now())/1000));
function statusFrom(reply){
  const d=reply?.data;
  return reply?.ok&&d&&['disabled','dev','tencent'].includes(d.mode)&&typeof d.reset_available==='boolean'&&typeof d.development==='boolean'?d:null;
}
export default function PasswordRecovery({initialPhone='',onBack}){
  const [phone,setPhone]=useState(PHONE.test(initialPhone)?initialPhone:'');
  const [status,setStatus]=useState(null),[checking,setChecking]=useState(true);
  const [challenge,setChallenge]=useState(null),[code,setCode]=useState(''),[password,setPassword]=useState(''),[confirmPassword,setConfirmPassword]=useState('');
  const [retryAt,setRetryAt]=useState(0),[,setTick]=useState(0);
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[errorCode,setErrorCode]=useState(''),[receipt,setReceipt]=useState(''),[success,setSuccess]=useState(false);
  const alive=useRef(true),version=useRef(0),mutation=useRef(false);
  const retrySeconds=left(retryAt),expiresSeconds=left(challenge?.expiresAt||0);
  const ready=Boolean(status?.reset_available&&(status.mode==='tencent'&&status.configured===true||status.mode==='dev'&&status.development===true&&status.dev_code_visible===true));
  const minimum=status?.development?6:10;
  const validReset=ready&&challenge?.phone===phone&&expiresSeconds>0&&CODE.test(code)&&password.length>=minimum&&password.length<=128&&password===confirmPassword;
  const current=seq=>alive.current&&version.current===seq;
  function report(r,fallback){setError(errorText(r,fallback));setErrorCode(r?.error?.code||'');}
  function clearSensitive(){setChallenge(null);setCode('');setPassword('');setConfirmPassword('');setReceipt('');}
  async function refresh(){
    const seq=++version.current;
    setChecking(true);setError('');setErrorCode('');setStatus(null);
    try{
      const reply=await k?.auth?.recoveryStatus?.();
      if(!current(seq))return;
      const next=statusFrom(reply);
      if(next)setStatus(next);else report(reply,'暂时无法确认短信服务，请联系机构管理员。');
    }catch{if(current(seq))report(null,'暂时无法确认短信服务，请检查云端连接后重试。');}
    finally{if(current(seq))setChecking(false);}
  }
  useEffect(()=>{
    alive.current=true;refresh();
    const timer=setInterval(()=>setTick(x=>x+1),500);
    return()=>{alive.current=false;version.current++;clearInterval(timer);};
  },[]);
  useEffect(()=>{
    if(challenge&&expiresSeconds===0){
      setChallenge(null);setCode('');setReceipt('');setError('验证码已过期，请重新获取。');setErrorCode('invalid_code');
    }
  },[challenge,expiresSeconds]);
  function changePhone(value){
    if(mutation.current)return;
    setPhone(value);clearSensitive();setError('');setErrorCode('');
  }
  async function send(){
    if(mutation.current||checking||!ready||retrySeconds||!PHONE.test(phone)||success)return;
    const seq=++version.current,target=phone;
    mutation.current=true;setBusy('send');setError('');setErrorCode('');setReceipt('');
    try{
      const reply=await k.auth.sendResetCode({phone:target});
      if(!current(seq))return;
      const d=reply?.data;
      if(!reply?.ok){
        report(reply,'验证码请求未完成，请稍后重试。');
        if(reply?.status===429||reply?.error?.code==='sms_rate_limit')setRetryAt(now()+seconds(reply?.error?.retry_after,status?.retry_after||60,86400)*1000);
        if(reply?.error?.code==='sms_unavailable')setStatus(s=>s?{...s,reset_available:false}:null);
        return;
      }
      if(!d||d.mode!==status.mode||typeof d.challenge_id!=='string'||!CHALLENGE.test(d.challenge_id)||d.delivery!==(status.mode==='dev'?'dev':'accepted')){
        clearSensitive();setError('短信状态或挑战信息已变化，请重新检查服务；不要连续重复发送。');return;
      }
      const demoCode=status.mode==='dev'&&status.development===true&&status.dev_code_visible===true&&typeof d.dev_code==='string'&&CODE.test(d.dev_code)?d.dev_code:null;
      setChallenge({id:d.challenge_id,phone:target,expiresAt:now()+seconds(d.expires_in,300)*1000,devCode:demoCode});
      setCode('');setRetryAt(now()+seconds(d.retry_after,60)*1000);
      setReceipt(status.mode==='dev'?'开发演示验证码已生成，没有发送真实短信。请手动填写。':'验证码请求已受理。若该号码符合找回条件且通道正常，将收到短信；受理不代表已送达。');
    }catch{if(current(seq))report(null,'无法确认验证码请求结果。请稍候，不要立即重复发送。');}
    finally{if(current(seq)){mutation.current=false;setBusy('');}}
  }
  async function reset(e){
    e?.preventDefault();
    if(mutation.current||checking||!validReset||success)return;
    const seq=++version.current,target=phone;
    mutation.current=true;setBusy('reset');setError('');setErrorCode('');
    try{
      const reply=await k.auth.resetPassword({phone:target,code,new_password:password,challenge_id:challenge.id});
      if(!current(seq))return;
      if(!reply?.ok){
        report(reply,'密码重置未完成，请核对验证码后再试。');
        if(reply?.error?.code==='sms_unavailable')setStatus(s=>s?{...s,reset_available:false}:null);
        return;
      }
      if(reply.data?.ok!==true||reply.data?.requires_relogin!==true){report(null,'重置结果未获确认，请联系管理员。不要重复提交。');return;}
      clearSensitive();setSuccess(true);
    }catch{if(current(seq))report(null,'无法确认重置结果。请返回登录核对，避免重复提交。');}
    finally{if(current(seq)){mutation.current=false;setBusy('');}}
  }
  async function signOutOld(){
    if(mutation.current||busy||!window.confirm('退出可能存在的旧登录会话后，再找回密码。确定继续吗？'))return;
    mutation.current=true;setBusy('logout');setError('');setErrorCode('');
    const seq=++version.current;
    try{const r=await k.auth.logout();if(!current(seq))return;if(!r?.ok){report(r,'无法确认旧会话已退出，请稍后重试。');return;}clearSensitive();mutation.current=false;setBusy('');await refresh();}
    catch{if(current(seq))report(null,'退出旧会话失败，请稍后重试。');}
    finally{if(current(seq)){mutation.current=false;setBusy('');}}
  }
  const backDisabled=busy==='send'||busy==='reset'||busy==='logout';
  return <section className="password-recovery" data-testid="password-recovery" aria-label="找回密码">
    {success?<div className="recovery-success" role="status"><Icon name="check" size={24}/><h3>密码已重置</h3><p>请返回登录，使用新密码重新登录。原有登录会话将失效；不会自动进入任何账号。</p></div>:<>
      <div className="recovery-status" aria-live="polite">
        {checking?<><span className="spinner"/> 正在检查短信服务…</>:status?.mode==='tencent'&&ready?<><b>真实短信通道已配置</b><span>验证码通过腾讯云短信服务受理。</span></>:status?.mode==='dev'?<><b>开发演示模式（不发送真实短信）</b><span>{ready?'只供本机开发测试，验证码需手动填写。':'此环境不允许显示演示验证码，请联系机构管理员。'}</span></>:status?<><b>短信服务未启用</b><span>请联系机构管理员安全重置密码。</span></>:<span>暂未确认短信服务状态。</span>}
        {!checking&&!ready&&errorCode!=='recovery_active_session'&&<button type="button" className="link-btn" disabled={Boolean(busy)} onClick={refresh}>重新检查</button>}
      </div>
      <p className="recovery-hint">请使用你本人可接收短信的注册手机号。学生若没有本人可用的手机号，请联系老师或机构管理员，不要使用他人的号码或验证码。</p>
      <form className="login-form" onSubmit={reset} autoComplete="off">
        <label className="field-label" htmlFor="recovery-phone">注册手机号</label>
        <div className="input-shell"><Icon name="users" size={17}/><input id="recovery-phone" inputMode="numeric" autoComplete="tel" maxLength={11} value={phone} onChange={e=>changePhone(e.target.value)} disabled={Boolean(busy)} placeholder="请输入11位手机号"/></div>
        <button className="recovery-send" type="button" disabled={!ready||checking||Boolean(busy)||!PHONE.test(phone)||retrySeconds>0} onClick={send}>{busy==='send'?'正在受理…':retrySeconds>0?retrySeconds+' 秒后可重发':'发送验证码'}</button>
        {receipt&&<p className="recovery-receipt" role="status">{receipt}{expiresSeconds>0&&'（'+expiresSeconds+' 秒内有效）'}</p>}
        {status?.mode==='dev'&&status.dev_code_visible===true&&challenge?.devCode&&<p className="recovery-demo">仅本机开发演示验证码：<b>{challenge.devCode}</b>。不会自动填入。</p>}
        <label className="field-label" htmlFor="recovery-code">短信验证码</label>
        <div className="input-shell"><Icon name="lock" size={17}/><input id="recovery-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e=>setCode(e.target.value)} disabled={!challenge||Boolean(busy)} placeholder="手动填写六位验证码"/></div>
        <label className="field-label" htmlFor="recovery-password">新密码</label>
        <div className="input-shell"><Icon name="lock" size={17}/><input id="recovery-password" type="password" autoComplete="new-password" maxLength={128} value={password} onChange={e=>setPassword(e.target.value)} disabled={!challenge||Boolean(busy)} placeholder={`至少 ${minimum} 位，勿用演示口令`}/></div>
        <label className="field-label" htmlFor="recovery-confirm">确认新密码</label>
        <div className="input-shell"><Icon name="lock" size={17}/><input id="recovery-confirm" type="password" autoComplete="new-password" maxLength={128} value={confirmPassword} onChange={e=>setConfirmPassword(e.target.value)} disabled={!challenge||Boolean(busy)} placeholder="再次输入新密码"/></div>
        {confirmPassword&&password!==confirmPassword&&<p className="recovery-password-mismatch">两次输入的密码不一致。</p>}
        {error&&<div className="form-error" role="alert"><Icon name="alert" size={15}/><span>{error}</span></div>}
        {errorCode==='recovery_active_session'&&<button type="button" className="recovery-send" disabled={Boolean(busy)} onClick={signOutOld}>退出旧登录会话</button>}
        <button type="submit" className="primary-btn login-submit" disabled={!validReset||checking||Boolean(busy)}>{busy==='reset'?'正在重置…':'重置密码'}</button>
      </form>
    </>}
    <button type="button" className="link-btn recovery-back" disabled={backDisabled} onClick={()=>{clearSensitive();onBack(success?phone:undefined);}}>返回登录</button>
  </section>;
}
