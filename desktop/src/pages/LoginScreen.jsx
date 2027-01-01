import {brand,brandText,isDefaultBrand} from '../brand.mjs';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {localDemoEligible,verifiedDemoStatus} from '../demo-visibility.mjs';
import {accountSessionMessage} from '../session-access.mjs';
import {safeDesktopAuthBase,projectedLoginChallenge} from '../account-security.mjs';
import { BrandMark, Icon } from '../components/Icons.jsx';
import { k } from '../cloud.js';
import PasswordRecovery from './PasswordRecovery.jsx';
import AccountSecurityForm from './AccountSecurityForm.jsx';
import ServerConnectionPanel from './ServerConnectionPanel.jsx';

const DEMO_ACCOUNTS = [
  { label: '学员 · 小满', account: '13800000003', password: 'student123', tint: 'mint' },
  { label: '老师 · 阿哲', account: '13800000002', password: 'teacher123', tint: 'sky' },
  { label: '机构管理员 · 林晓', account: '13800000001', password: 'org123456', tint: 'peach' },
];

export default function LoginScreen({ info, onLogged, notice }) {
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const [recover,setRecover]=useState(false);
  const [challenge,setChallenge]=useState(null);
  const [profileOpen,setProfileOpen]=useState(false);
  const secure=safeDesktopAuthBase(info?.apiBase)&&!info?.serverProfile?.invalid;
  const [demoEnabled,setDemoEnabled]=useState(false);
  const demoSeq=useRef(0),mounted=useRef(false),inputRevision=useRef(0),demoFill=useRef(null);
  const demoEligible=localDemoEligible(info,isDefaultBrand)&&!recover&&!challenge&&!profileOpen&&!info?.serverProfile?.invalid;
  function clearAutoFill(){
    if(demoFill.current){demoFill.current=null;++inputRevision.current;setAccount('');setPassword('');}
  }
  const refreshDemo=useCallback(async()=>{
    const n=++demoSeq.current;setDemoEnabled(false);
    if(!demoEligible){clearAutoFill();return false;}
    let enabled=false;
    try{enabled=verifiedDemoStatus(await k?.auth?.demoStatus?.());}catch{}
    if(!mounted.current||n!==demoSeq.current)return false;
    setDemoEnabled(enabled);if(!enabled)clearAutoFill();return enabled;
  },[demoEligible]);
  useEffect(()=>{
    mounted.current=true;
    const refresh=()=>void refreshDemo();refresh();
    window.addEventListener('focus',refresh);
    return()=>{mounted.current=false;++demoSeq.current;window.removeEventListener('focus',refresh);};
  },[refreshDemo]);
  function manualEdit(set,value){++inputRevision.current;demoFill.current=null;set(value);}
  async function pickDemo(d){
    if(!demoEnabled||busy||recover||challenge)return;
    const edit=++inputRevision.current;
    if(!await refreshDemo()||!mounted.current||edit!==inputRevision.current)return;
    demoFill.current={account:d.account,password:d.password};
    setAccount(d.account);setPassword(d.password);setError('');
  }


  async function submit(e) {
    if (e) e.preventDefault();
    if(busy||recover||challenge)return;
    if(!secure){setError('账号安全操作需要 HTTPS 机构服务（本机开发地址除外）。');return;}
    if (!account.trim() || !password) { setError('先输入账号和密码哦'); return; }
    const submittedRevision=++inputRevision.current;setBusy(true); setError('');
    try {
      if(demoFill.current?.account===account&&demoFill.current?.password===password){
        if(!await refreshDemo()||!mounted.current||submittedRevision!==inputRevision.current){setError('演示账号当前未启用，请输入已分配的账号。');return;}
      }
      const res=await k.auth.login({account:account.trim(),password});
      if(!mounted.current||submittedRevision!==inputRevision.current)return;
      if(!res?.ok){setError(accountSessionMessage(res?.error)+(Number.isInteger(res?.retry_after)&&res.retry_after>0&&res.retry_after<=86400?' 请等待 '+res.retry_after+' 秒后手动重试。':''));return;}
      if(res.challenge){const next=projectedLoginChallenge(res);if(!next){setError('服务器未确认有效验证阶段，请重新登录。');return;}demoFill.current=null;setPassword('');setShow(false);setChallenge(next);return;}
      onLogged(res);
    } catch (err) {
      setError(err.message || '登录失败，请稍后再试');
    } finally { setBusy(false); }
  }

  return (
    <div className="login-page">
      <div className="drag-strip" />
      <section className="login-art">
        <div className="login-brand-row">
          <BrandMark size={44} />
          <div>
            <div className="brand-name light">{brand.product_name}</div>
            <div className="brand-en light">{brand.name_en}</div>
          </div>
        </div>

        <div className="login-hero">
          <div className="hero-eyebrow"><span className="dot" /> 孩子们的 AI 创意工作台</div>
          <h1>把每一个奇思妙想，<br />变成<span>会跑的作品</span> ✨</h1>
          <p className="hero-desc">和{brand.persona}一起，从一句话开始，写出自己的小游戏、小画笔、小烟花。<br />不用怕写错，每一步都能马上看到变化。</p>

          <div className="hero-art" aria-hidden="true">
            <div className="art-glow g1" /><div className="art-glow g2" />
            <div className="art-window">
              <div className="art-window-bar"><i /><i /><i /><span>我的第一个小游戏</span></div>
              <div className="art-lines">
                <div><em /><em /><em /></div>
                <div><em /><em /></div>
                <div><em /><em /><em /><em /></div>
                <div><em /><em /></div>
              </div>
              <div className="art-preview">
                <div className="art-planet">★</div>
                <div className="art-title">星星收集小游戏</div>
                <div className="art-sub">用 12 行代码，接住今晚第一颗星</div>
                <div className="art-play"><Icon name="play" size={12} fill="currentColor" /> 运行一下</div>
              </div>
            </div>
            <div className="art-chip c1"><span>🐍</span> 贪吃蛇大冒险</div>
            <div className="art-chip c2"><span>🎆</span> 烟花许愿夜</div>
            <div className="art-chip c3"><span>🎨</span> 像素画板</div>
            <div className="art-bubble">
              {isDefaultBrand ? <BrandMark size={28} /> : <div className="art-avatar">{Array.from(brand.persona).at(-1)}</div>}
              <div><b>{brand.persona}</b><br />「先画一个圆，再让它跑起来？」</div>
            </div>
          </div>
        </div>

        <div className="login-points">
          <div><span className="pt-icon">💬</span><b>{brand.persona}陪你想</b><small>把大想法拆成一小步</small></div>
          <div><span className="pt-icon">⚡</span><b>本机就能跑</b><small>断网也能继续创作</small></div>
          <div><span className="pt-icon">🚀</span><b>作品上云、进社区</b><small>和同学分享你的灵感</small></div>
        </div>
        <div className="login-foot">© 2026 {brand.product_name} · {brand.name_en}{demoEnabled?' · 本地开发演示环境':''} · 不提供站外分享</div>
      </section>

      <section className="login-side">
        <div className="login-card">
          <div className="login-welcome">
            <div className="mini-mark"><BrandMark size={30} /></div>
            <div>
              <h2>{profileOpen?'选择机构服务':challenge?'验证账户身份':recover?'找回密码':'欢迎回来，小小创客 👋'}</h2>
              <p>{challenge?'完成验证后才能进入工作台。':recover?'通过注册手机号验证码安全重置。':brandText('登录你的咔咔创客账号，继续上一个好点子。')}</p>
            </div>
          </div>

          {profileOpen?<ServerConnectionPanel info={info} onClose={()=>{setProfileOpen(false);setPassword('');}}/>:challenge?<AccountSecurityForm key={challenge.challenge_id+':'+challenge.challenge} challenge={challenge} onCancel={async()=>{const id=challenge.challenge_id;setChallenge(null);setPassword('');setError('');try{await k.auth.cancelChallenge({challenge_id:id});}catch{if(mounted.current)setError('无法确认验证取消，请重新登录。');}}} onResult={res=>{if(res.challenge){const next=projectedLoginChallenge(res);if(next)setChallenge(next);else{setChallenge(null);setError('未确认后续验证阶段，请重新登录。');}return;}if(res.requires_relogin){setChallenge(null);setPassword('');setError('密码已修改，请使用新密码重新登录。');return;}onLogged(res);}}/>:recover?<PasswordRecovery initialPhone={account.trim()} onBack={target=>{if(target)setAccount(target);setPassword('');setShow(false);setError('');setRecover(false);}}/>:<>
          <form onSubmit={submit} className="login-form" autoComplete="off">
            <label className="field-label" htmlFor="login-account">账号（手机号）</label>
            <div className="input-shell">
              <Icon name="users" size={17} />
              <input id="login-account" name="account" disabled={busy||!secure} value={account} onChange={(e) => manualEdit(setAccount,e.target.value)} placeholder="请输入机构或老师给你的账号" inputMode="numeric" autoFocus />
            </div>
            <label className="field-label" htmlFor="login-password">密码</label>
            <div className="input-shell">
              <Icon name="lock" size={17} />
              <input id="login-password" name="password" disabled={busy||!secure} type={show ? 'text' : 'password'} value={password} onChange={(e) => manualEdit(setPassword,e.target.value)} placeholder="请输入密码" />
              <button type="button" className="link-btn" onClick={() => setShow((v) => !v)}>{show ? '隐藏' : '显示'}</button>
            </div>
            <div className="login-forgot-row">{k?.app?.serverProfileStatus&&<button type="button" className="link-btn" disabled={busy} onClick={()=>{setPassword('');setAccount('');setProfileOpen(true);}}>机构服务设置</button>}<button type="button" className="link-btn" disabled={busy} onClick={()=>{++inputRevision.current;demoFill.current=null;setPassword('');setShow(false);setError('');setRecover(true);}}>忘记密码？</button></div>
            {(error||notice||!secure) && <div className="form-error" role="alert"><Icon name="alert" size={15} /> {error||notice||'账号安全操作需要 HTTPS 机构服务（本机开发地址除外）。'}</div>}
            <button type="submit" className="primary-btn login-submit" disabled={busy||!secure}>
              {busy ? <><span className="spinner" /> 正在登录…</> : <>进入我的创意工作台 <Icon name="arrowRight" size={17} /></>}
            </button>
          </form>

          {demoEnabled&&<div className="demo-box">
            <div className="demo-box-title"><span>演示账号</span><small>点一下就能填入 · 首次体验推荐「小满」</small></div>
            <div className="demo-list">
              {DEMO_ACCOUNTS.map((d) => (
                <button key={d.account} type="button" className={`demo-account ${d.tint}`} disabled={busy} onClick={()=>void pickDemo(d)}>
                  <span className="demo-avatar">{d.label.slice(0, 1)}</span>
                  <span><b>{d.label}</b><small>{d.account}</small></span>
                </button>
              ))}
            </div>
            <p className="demo-hint"><Icon name="info" size={13} /> 本地开发服务明确启用了合成测试账号；禁止用于生产或真实资料。</p>
          </div>}
          </>}
        </div>
        <div className="login-side-foot">
          <span><i className="status-dot" /> 云端服务：{info?.apiBase || brand.api_base}</span>
          <span>v{info?.version || '1.4.0'} · 本机引擎 {info?.engineVersion || '0.18.21-kaka.2'}</span>
        </div>
      </section>
    </div>
  );
}
