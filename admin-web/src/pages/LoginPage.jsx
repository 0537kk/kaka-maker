import React, { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Sparkles, ShieldCheck, Layers, Wand2, ArrowRight, KeyRound, UserRound } from 'lucide-react';
import { useAuth } from '../api.js';
import { Button, Input, Field, Loading } from '../components.jsx';

const DEMOS = [
  { label: '平台管理员', name: '平台管理端', account: '13800000000', password: 'kaka123456' },
  { label: '机构管理员', name: '咔咔创客演示机构', account: '13800000001', password: 'org123456' },
  { label: '机构管理员', name: '滨江少年创客中心', account: '13800000010', password: 'org123456' },
];

export default function LoginPage() {
  const { user, ready, login } = useAuth();
  const nav = useNavigate();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  if (!ready) return <div className="center-screen"><Loading text="正在加载…" /></div>;
  if (user) {
    if (user.role === 'platform_admin') return <Navigate to="/admin" replace />;
    if (user.role === 'org_admin') return <Navigate to="/org" replace />;
    return <div className="center-screen"><h2>请使用桌面端</h2><p className="muted">管理后台面向机构管理员与平台管理员。</p></div>;
  }

  const submit = async (e) => {
    e?.preventDefault();
    setErr('');
    if (!account.trim() || !password) { setErr('请输入账号和密码'); return; }
    setBusy(true);
    try {
      const u = await login(account.trim(), password);
      if (u.role === 'platform_admin') nav('/admin', { replace: true });
      else if (u.role === 'org_admin') nav('/org', { replace: true });
      else setErr('老师与学员请使用咔咔创客桌面端登录');
    } catch (ex) { setErr(ex.message || '登录失败'); } finally { setBusy(false); }
  };

  return (
    <div className="login-page">
      <div className="login-art">
        <div>
          <div className="login-brand">
            <div className="brand-logo">K<i /></div>
            <div>
              <div className="brand-name" style={{ fontSize: 18 }}>咔咔创客</div>
              <div className="brand-sub" style={{ color: '#9aa3d6' }}>KAKA MAKER CLOUD</div>
            </div>
          </div>
          <h1>让每一个创意<br />都有机会<em>发光</em></h1>
          <p className="lead">咔咔创客是为青少年与创意课堂打造的 AI 创作与教学平台。老师们带着孩子用代码和 AI 做作品，机构在这里把课堂、课程与成长管得明明白白。</p>
          <div className="login-feats">
            <div className="login-feat"><Layers size={18} />课程 · 课堂 · 作品一体管理</div>
            <div className="login-feat"><Sparkles size={18} />AI 创意助手全程陪伴</div>
            <div className="login-feat"><ShieldCheck size={18} />多机构隔离与精细风控</div>
            <div className="login-feat"><Wand2 size={18} />积分计费透明可控</div>
          </div>
        </div>
        <div className="login-foot">咔咔创客 · 云端控制台（本地演示版） · 所有数据均为本地演示示例</div>
      </div>
      <div className="login-form-wrap">
        <form className="login-card" onSubmit={submit}>
          <h2>欢迎回来</h2>
          <p className="sub">登录机构工作台或平台管理端</p>
          {err ? <div className="login-err">{err}</div> : null}
          <Field label="手机号 / 账号">
            <div className="searchbox" style={{ display: 'block' }}>
              <UserRound size={16} style={{ top: 13, left: 12, position: 'absolute' }} />
              <Input style={{ paddingLeft: 34, width: '100%' }} value={account} onChange={(e) => setAccount(e.target.value)} placeholder="请输入手机号" autoComplete="username" />
            </div>
          </Field>
          <Field label="密码">
            <div className="searchbox" style={{ display: 'block' }}>
              <KeyRound size={16} style={{ top: 13, left: 12, position: 'absolute' }} />
              <Input type="password" style={{ paddingLeft: 34, width: '100%' }} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="请输入密码" autoComplete="current-password" />
            </div>
          </Field>
          <Button type="submit" size="lg" className="block" loading={busy} style={{ marginTop: 8 }}>登录控制台 <ArrowRight size={16} /></Button>
          <div className="demo-accounts">
            <div className="ttl"><Sparkles size={13} />演示账号（点击自动填入）</div>
            <div className="demo-grid">
              {DEMOS.map((d) => (
                <button type="button" key={d.account} className="demo-acc" onClick={() => { setAccount(d.account); setPassword(d.password); setErr(''); }}>
                  <b>{d.label}</b>
                  <span>{d.name} · {d.account}</span>
                </button>
              ))}
            </div>
            <div className="small muted" style={{ marginTop: 10 }}>老师与学员账号请在咔咔创客桌面端登录。</div>
          </div>
        </form>
      </div>
    </div>
  );
}
