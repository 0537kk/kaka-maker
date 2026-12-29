import {brand,brandText,isDefaultBrand} from '../brand.mjs';
import React, { useState } from 'react';
import { BrandMark, Icon } from '../components/Icons.jsx';
import { k } from '../cloud.js';
import PasswordRecovery from './PasswordRecovery.jsx';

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

  async function submit(e) {
    if (e) e.preventDefault();
    if (busy||recover) return;
    if (!account.trim() || !password) { setError('先输入账号和密码哦'); return; }
    setBusy(true); setError('');
    try {
      const res = await k.auth.login({ account: account.trim(), password });
      if (!res.ok) { setError(res.error?.message || '登录失败，请稍后再试'); return; }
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
            <div className="art-bubble"><div className="art-avatar">{Array.from(brand.persona).at(-1)}</div><div><b>{brand.persona}</b><br />「先画一个圆，再让它跑起来？」</div></div>
          </div>
        </div>

        <div className="login-points">
          <div><span className="pt-icon">💬</span><b>{brand.persona}陪你想</b><small>把大想法拆成一小步</small></div>
          <div><span className="pt-icon">⚡</span><b>本机就能跑</b><small>断网也能继续创作</small></div>
          <div><span className="pt-icon">🚀</span><b>作品上云、进社区</b><small>和同学分享你的灵感</small></div>
        </div>
        <div className="login-foot">© 2026 {brand.product_name} · {brand.name_en}{isDefaultBrand?' · 本地演示环境':''} · 不提供站外分享</div>
      </section>

      <section className="login-side">
        <div className="login-card">
          <div className="login-welcome">
            <div className="mini-mark"><BrandMark size={30} /></div>
            <div>
              <h2>{recover?'找回密码':'欢迎回来，小小创客 👋'}</h2>
              <p>{recover?'通过注册手机号验证码安全重置。':brandText('登录你的咔咔创客账号，继续上一个好点子。')}</p>
            </div>
          </div>

          {recover?<PasswordRecovery initialPhone={account.trim()} onBack={target=>{if(target)setAccount(target);setPassword('');setShow(false);setError('');setRecover(false);}}/>:<>
          <form onSubmit={submit} className="login-form" autoComplete="off">
            <label className="field-label" htmlFor="login-account">账号（手机号）</label>
            <div className="input-shell">
              <Icon name="users" size={17} />
              <input id="login-account" name="account" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="请输入机构或老师给你的账号" inputMode="numeric" autoFocus />
            </div>
            <label className="field-label" htmlFor="login-password">密码</label>
            <div className="input-shell">
              <Icon name="lock" size={17} />
              <input id="login-password" name="password" type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="请输入密码" />
              <button type="button" className="link-btn" onClick={() => setShow((v) => !v)}>{show ? '隐藏' : '显示'}</button>
            </div>
            <div className="login-forgot-row"><button type="button" className="link-btn" disabled={busy} onClick={()=>{setPassword('');setShow(false);setError('');setRecover(true);}}>忘记密码？</button></div>
            {(error||notice) && <div className="form-error" role="alert"><Icon name="alert" size={15} /> {error||notice}</div>}
            <button type="submit" className="primary-btn login-submit" disabled={busy}>
              {busy ? <><span className="spinner" /> 正在登录…</> : <>进入我的创意工作台 <Icon name="arrowRight" size={17} /></>}
            </button>
          </form>

          {isDefaultBrand&&<div className="demo-box">
            <div className="demo-box-title"><span>演示账号</span><small>点一下就能填入 · 首次体验推荐「小满」</small></div>
            <div className="demo-list">
              {DEMO_ACCOUNTS.map((d) => (
                <button key={d.account} type="button" className={`demo-account ${d.tint}`} onClick={() => { setAccount(d.account); setPassword(d.password); setError(''); }}>
                  <span className="demo-avatar">{d.label.slice(0, 1)}</span>
                  <span><b>{d.label}</b><small>{d.account}</small></span>
                </button>
              ))}
            </div>
            <p className="demo-hint"><Icon name="info" size={13} /> 这是离线演示环境的测试账号，数据只保存在本机云端服务里。</p>
          </div>}
          </>}
        </div>
        <div className="login-side-foot">
          <span><i className="status-dot" /> 云端服务：{info?.apiBase || brand.api_base}</span>
          <span>v{info?.version || '1.0.0'} · 本机引擎 {info?.engineVersion || '0.18.21-kaka.1'}</span>
        </div>
      </section>
    </div>
  );
}
