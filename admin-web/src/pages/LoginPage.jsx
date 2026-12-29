import {brand,isDefaultBrand} from '../brand.js';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Sparkles, ShieldCheck, Layers, Wand2, ArrowRight, KeyRound, UserRound } from 'lucide-react';
import { useAuth, auth, api } from '../api.js';
import PasswordResetForm from './PasswordResetForm.jsx';
import AccountSecurityChallenge from './AccountSecurityChallenge.jsx';
import {secureAuthOrigin,safeAuthError} from './account-security-policy.js';
import { PUBLIC_SMS_STATUS, parseSmsStatus } from './sms-reset.js';
import { firstAllowedRoute, homeForRole } from '../permissions.js';
import { Button, Input, Field, Loading } from '../components.jsx';
import {localDemoOrigin,readDemoStatus} from './demo-status.js';

const DEMOS = [
  { label: '平台管理员', name: '平台管理端', account: '13800000000', password: 'kaka123456' },
  { label: '机构管理员', name: '咔咔创客演示机构', account: '13800000001', password: 'org123456' },
  { label: '机构管理员', name: '滨江少年创客中心', account: '13800000010', password: 'org123456' },
];

export default function LoginPage() {
  const {user,ready,login,continueLogin,cancelChallenge}=useAuth();
  const nav = useNavigate();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState(() => auth.notice || '');
  const [busy, setBusy] = useState(false);
  const [challenge,setChallenge]=useState(null);
  const secure=secureAuthOrigin();
  const [resetOpen,setResetOpen]=useState(false),[resetSuccess,setResetSuccess]=useState(false),[smsStatus,setSmsStatus]=useState(null),[smsLoading,setSmsLoading]=useState(true),[smsError,setSmsError]=useState('');
  const smsSeq=useRef(0),mounted=useRef(true),tracker=useRef(new Map());
  async function refreshSms(){const n=++smsSeq.current;setSmsLoading(true);setSmsError('');try{const s=parseSmsStatus(await api(PUBLIC_SMS_STATUS));if(mounted.current&&n===smsSeq.current)setSmsStatus(s);}catch{if(mounted.current&&n===smsSeq.current){setSmsStatus(null);setSmsError('短信状态未确认');}}finally{if(mounted.current&&n===smsSeq.current)setSmsLoading(false);}}
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;smsSeq.current++;};},[]);
  useEffect(()=>{if(ready&&!user)void refreshSms();},[ready,Boolean(user)]);
  const [demo,setDemo]=useState(false);
  const demoSeq=useRef(0),inputRevision=useRef(0),demoFill=useRef(null),demoMounted=useRef(false);
  const demoEligible=Boolean(ready&&!user&&!resetOpen&&!challenge&&isDefaultBrand&&localDemoOrigin(window.location));
  function clearAutoFill(){
    if(demoFill.current){demoFill.current=null;++inputRevision.current;setAccount('');setPassword('');}
  }
  const refreshDemo=useCallback(async()=>{
    const n=++demoSeq.current;setDemo(false);
    if(!demoEligible){clearAutoFill();return false;}
    const enabled=await readDemoStatus(window.location);
    if(!demoMounted.current||n!==demoSeq.current)return false;
    setDemo(enabled);if(!enabled)clearAutoFill();return enabled;
  },[demoEligible]);
  useEffect(()=>{
    demoMounted.current=true;const refresh=()=>void refreshDemo();refresh();window.addEventListener('focus',refresh);
    return()=>{demoMounted.current=false;++demoSeq.current;window.removeEventListener('focus',refresh);};
  },[refreshDemo]);
  function manualEdit(set,value){++inputRevision.current;demoFill.current=null;set(value);}
  async function pickDemo(d){
    if(!demo||busy||resetOpen||challenge)return;
    const edit=++inputRevision.current;
    if(!await refreshDemo()||!demoMounted.current||edit!==inputRevision.current)return;
    demoFill.current={account:d.account,password:d.password};setAccount(d.account);setPassword(d.password);setErr('');
  }

  if (!ready) return <div className="center-screen"><Loading text="正在加载…" /></div>;
  if (user) {
    return <Navigate to={firstAllowedRoute(user) || homeForRole(user.role)} replace />;
  }

  const submit = async (e) => {
    e?.preventDefault();
    setErr('');setResetSuccess(false);
    if(busy||resetOpen||challenge)return;
    if(!secure){setErr(safeAuthError('auth_https_required'));return;}
    if (!account.trim() || !password) { setErr('请输入账号和密码'); return; }
    const submittedRevision=++inputRevision.current;setBusy(true);
    try {
      if(demoFill.current?.account===account&&demoFill.current?.password===password){
        if(!await refreshDemo()||!demoMounted.current||submittedRevision!==inputRevision.current){setErr('演示账号当前未启用，请输入已分配的账号。');return;}
      }
      const u=await login(account.trim(),password);
      if(!mounted.current)return;
      if(u?.challenge){demoFill.current=null;setPassword('');setChallenge(u);return;}
      nav(firstAllowedRoute(u) || homeForRole(u?.role), { replace: true });
    } catch (ex) { setErr(ex.message || '登录失败'); } finally { setBusy(false); }
  };

  return (
    <div className="login-page">
      <div className="login-art">
        <div>
          <div className="login-brand">
            <div className="brand-logo">{brand.mark}<i /></div>
            <div>
              <div className="brand-name" style={{ fontSize: 18 }}>{brand.product_name}</div>
              <div className="brand-sub" style={{ color: '#9aa3d6' }}>{brand.name_en} CLOUD</div>
            </div>
          </div>
          <h1>让每一个创意<br />都有机会<em>发光</em></h1>
          <p className="lead">{brand.product_name}是为青少年与创意课堂打造的 AI 创作与教学平台。老师们带着孩子用代码和 AI 做作品，机构在这里把课堂、课程与成长管得明明白白。</p>
          <div className="login-feats">
            <div className="login-feat"><Layers size={18} />课程 · 课堂 · 作品一体管理</div>
            <div className="login-feat"><Sparkles size={18} />AI 创意助手全程陪伴</div>
            <div className="login-feat"><ShieldCheck size={18} />多机构隔离与精细风控</div>
            <div className="login-feat"><Wand2 size={18} />积分计费透明可控</div>
          </div>
        </div>
        <div className="login-foot">{brand.product_name} · 云端控制台{demo?' · 本地开发演示环境':''}</div>
      </div>
      <div className="login-form-wrap">
        {challenge?<AccountSecurityChallenge key={challenge.challengeId+':'+challenge.challenge} challenge={challenge} onCancel={()=>{cancelChallenge?.(challenge.challengeId);setChallenge(null);setPassword('');setErr('');}} onSubmit={input=>continueLogin(challenge.challengeId,input)} onResult={u=>{if(u?.challenge){setChallenge(u);return;}setChallenge(null);setPassword('');if(u?.requires_relogin){setErr('密码已修改，请使用新密码重新登录。');return;}nav(firstAllowedRoute(u)||homeForRole(u?.role),{replace:true});}}/>:resetOpen?<PasswordResetForm status={smsStatus} statusLoading={smsLoading} statusError={smsError} refreshStatus={refreshSms} initialPhone={account} tracker={tracker.current} onBack={()=>setResetOpen(false)} onSuccess={phone=>{setAccount(phone);setPassword('');setErr('');setResetSuccess(true);setResetOpen(false);}}/>:<form className="login-card" onSubmit={submit}>
          <h2>欢迎回来</h2>
          <p className="sub">登录机构工作台或平台管理端</p>
          {!secure&&<div className="login-err" role="alert">{safeAuthError('auth_https_required')}</div>}
          {resetSuccess?<div className="notice info" role="status">密码已重置，请使用新密码重新登录。</div>:null}
          {err ? <div className="login-err">{err}</div> : null}
          <Field label="手机号 / 账号">
            <div className="searchbox" style={{ display: 'block' }}>
              <UserRound size={16} style={{ top: 13, left: 12, position: 'absolute' }} />
              <Input style={{ paddingLeft: 34, width: '100%' }} disabled={busy||!secure} value={account} onChange={(e) => manualEdit(setAccount,e.target.value)} placeholder="请输入手机号" autoComplete="username" />
            </div>
          </Field>
          <Field label="密码">
            <div className="searchbox" style={{ display: 'block' }}>
              <KeyRound size={16} style={{ top: 13, left: 12, position: 'absolute' }} />
              <Input type="password" style={{ paddingLeft: 34, width: '100%' }} disabled={busy||!secure} value={password} onChange={(e) => manualEdit(setPassword,e.target.value)} placeholder="请输入密码" autoComplete="current-password" />
            </div>
          </Field>
          <Button type="submit" size="lg" className="block" loading={busy} disabled={!secure} style={{ marginTop: 8 }}>登录控制台 <ArrowRight size={16} /></Button>
          <div className="row" style={{justifyContent:'flex-end',marginTop:9}}><Button type="button" variant="ghost" disabled={busy} onClick={()=>{++inputRevision.current;demoFill.current=null;setErr('');setPassword('');setResetSuccess(false);setResetOpen(true);}}>忘记密码？</Button></div>
          {demo?<div className="demo-accounts">
            <div className="ttl"><Sparkles size={13} />演示账号（点击自动填入）</div>
            <div className="demo-grid">
              {DEMOS.map((d) => (
                <button type="button" key={d.account} className="demo-acc" disabled={busy} onClick={()=>void pickDemo(d)}>
                  <b>{d.label}</b>
                  <span>{d.name} · {d.account}</span>
                </button>
              ))}
            </div>
          </div>:null}
          <div className="small muted" style={{ marginTop: 10 }}>老师与学员账号请在{brand.product_name}桌面端登录。</div>
        </form>}
      </div>
    </div>
  );
}
