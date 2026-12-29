// 平台管理端 · 计费与模型 / 用量记录 / 在线充值（原创本地实现）
import React, { useEffect, useMemo, useState } from 'react';
import {
  CircleDollarSign, Settings2, Cpu, Save, Plus, Pencil, Trash2, RefreshCw, Activity, Coins, Receipt, Wallet,
  CreditCard, CheckCircle2, Clock, XCircle, TrendingUp, Users, Zap, Globe2, AlertTriangle, ChevronRight, BadgeCheck,
  Timer, RotateCcw, Info,
} from 'lucide-react';
import {
  api, fmtTime, fmtDate, fmtNum, fmtMoney, useOrgs, OrgName, OrgSelectOptions, MeterBar, modalityLabel, MODALITY_TONE,
  PAY_STATUS_LABEL, MODALITY_LABEL, roleLabel,
} from './platformCommon.jsx';
import { useAsync } from './OrgPages.jsx';
import {
  PageHeader, StatCard, Badge, Button, Modal, Field, Input, Textarea, Select, SearchBox, EmptyState, Loading,
  DataTable, useToast, useConfirm, StatusBadge, Switch, Tabs,
} from '../components.jsx';

/* ============================================================
   计费与模型
============================================================ */
export function SuperBilling() {
  const toast = useToast(); const confirm = useConfirm();
  const settingsQ = useAsync(() => api('/admin/settings'), []);
  const modelsQ = useAsync(() => api('/admin/ai-models?page_size=100'), []);
  const providerQ = useAsync(() => api('/admin/ai-provider'), []);
  const { orgMap } = useOrgs();
  const [tab, setTab] = useState('models');
  const [form, setForm] = useState({ name: '', points_per_yuan: 100, region: 80, seat: 90, rate: 60, sms: 'dev', ai: 'demo', notice: '', platformName: '咔咔创客' });
  const [saved, setSaved] = useState(false); const [saving, setSaving] = useState(false);
  useEffect(() => {
    const s = settingsQ.data; if (!s) return;
    setForm({
      platformName: s['platform.name'] ?? '咔咔创客', points_per_yuan: s['billing.points_per_yuan'] ?? 100,
      region: Math.round(Number(s['region.warning_ratio'] ?? 0.8) * 100), seat: Math.round(Number(s['seat.warning_ratio'] ?? 0.9) * 100),
      rate: s['access.rate_limit_default'] ?? 60, sms: s['sms.mode'] ?? 'dev', ai: s['ai.mode'] ?? 'demo', notice: s['platform.notice'] ?? '',
    });
  }, [settingsQ.data]);
  const models = modelsQ.data || [];
  const [mModal, setMModal] = useState(null); const [mf, setMf] = useState({}); const [mErr, setMErr] = useState(''); const [mBusy, setMBusy] = useState(false); const [mTesting, setMTesting] = useState(false);
  const [toggling, setToggling] = useState(null);
  const provider = providerQ.data || null;
  const reloadModels = async () => { await Promise.all([providerQ.reload(true), modelsQ.reload(true)]); };
  const isKakaRow = (m) => m?.name === 'kaka-chat' && m?.provider === 'deepseek';
  const isKakaModal = mModal?.mode === 'edit' && mModal.model?.name === 'kaka-chat';
  const deepSeekStatus = (m) => {
    if (provider?.active && m.enabled) return { label: '已启用', tone: 'green' };
    if (!provider?.key_configured) return { label: '待填写 API Key', tone: 'amber' };
    if (!provider?.enabled) return { label: '已保存 Key · 未启用', tone: 'amber' };
    return { label: '已停用', tone: 'gray' };
  };

  const saveSettings = async () => {
    if (!form.platformName.trim()) { toast.error('平台名称不能为空'); return; }
    if (!(Number(form.points_per_yuan) > 0)) { toast.error('每元兑换积分必须大于 0'); return; }
    setSaving(true);
    try {
      await api('/admin/settings', { method: 'PUT', body: { settings: {
        'platform.name': form.platformName.trim(), 'platform.notice': form.notice || '', 'billing.points_per_yuan': Number(form.points_per_yuan),
        'region.warning_ratio': Number(form.region) / 100, 'seat.warning_ratio': Number(form.seat) / 100, 'access.rate_limit_default': Number(form.rate) || 60,
        'sms.mode': form.sms,
      } } });
      toast.success('平台设置已保存'); setSaved(true); await settingsQ.reload(true); setTimeout(() => setSaved(false), 2500);
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };

  const openModel = (m) => {
    setMErr(''); setMTesting(false);
    if (m?.name === 'kaka-chat') {
      setMf({
        name: m.name, provider: 'deepseek', base_url: provider?.base_url || m.base_url || 'https://api.deepseek.com',
        modality: 'chat', input_price: m.input_price ?? 1, output_price: m.output_price ?? 2, price_per_call: 0, currency: m.currency || 'CNY',
        enabled: !!m.enabled, is_default: !!m.is_default,
        upstream_model: provider?.upstream_model || 'deepseek-chat', api_key: '', allow_demo_fallback: !!provider?.allow_demo_fallback, clear_key: false,
      });
    } else {
      setMf(m ? { name: m.name || '', provider: m.provider || '', base_url: m.base_url || '', modality: m.modality || 'chat', input_price: m.input_price ?? 0, output_price: m.output_price ?? 0, price_per_call: m.price_per_call ?? 0, currency: m.currency || 'CNY', enabled: !!m.enabled, is_default: !!m.is_default, api_key: '', clear_key: false } : { name: '', provider: 'kaka', base_url: 'mock://kaka-demo', modality: 'chat', input_price: 1, output_price: 2, price_per_call: 0, currency: 'CNY', enabled: true, is_default: false, api_key: '', clear_key: false });
    }
    setMModal({ mode: m ? 'edit' : 'create', model: m });
  };
  const testSavedProvider = async () => {
    if (mf.api_key?.trim() || mf.clear_key) { setMErr('请先点击“保存配置”保存 Key 的更改，再测试已保存的连接。'); return; }
    setMErr(''); setMTesting(true);
    try {
      const payload = await api('/admin/ai-provider/test', { method: 'POST', body: {} });
      const res = payload?.data || payload;
      if (res.ok) toast.success(res.message || 'DeepSeek 连接成功'); else toast.error(res.message || 'DeepSeek 连接失败');
      await providerQ.reload(true);
    } catch (e) { setMErr(e.message || String(e)); } finally { setMTesting(false); }
  };
  const saveModel = async () => {
    setMErr('');
    if (!mf.name.trim()) { setMErr('请填写模型名称'); return; }
    if (isKakaModal) {
      const key = (mf.api_key || '').trim();
      if (mf.clear_key && key) { setMErr('不能同时填写新 Key 和清除已存 Key，请二选一。'); return; }
      if (mf.enabled && !provider?.key_configured && !key) { setMErr('启用 DeepSeek 真实模型前，请先填写 API Key。'); return; }
      if (mf.clear_key && !key) {
        const ok = await confirm({ title: '清除 DeepSeek API Key', danger: true, okText: '确认清除', message: '清除后真实模型会立即停用，桌面端将回到 kaka-local 本地演示模型。确定继续吗？' });
        if (!ok) return;
      }
      setMBusy(true);
      try {
        const providerBody = {
          base_url: (mf.base_url || '').trim(), default_model: 'kaka-chat', upstream_model: (mf.upstream_model || '').trim() || 'deepseek-chat',
          enabled: !!mf.enabled, allow_demo_fallback: !!mf.allow_demo_fallback, clear_key: !!mf.clear_key && !key,
        };
        if (key) providerBody.api_key = key;
        const payload = await api('/admin/ai-provider', { method: 'PUT', body: providerBody });
        const res = payload?.data || payload;
        await api(`/admin/ai-models/${mModal.model.id}`, { method: 'PUT', body: {
          provider: 'deepseek', base_url: res?.base_url || providerBody.base_url, modality: 'chat',
          input_price: Number(mf.input_price) || 0, output_price: Number(mf.output_price) || 0, price_per_call: 0,
          currency: mf.currency || 'CNY', is_default: mf.is_default ? 1 : 0,
        } });
        toast.success(res?.active ? 'DeepSeek 真实模型已保存并启用' : 'DeepSeek 配置已保存');
        setMModal(null); await reloadModels();
      } catch (e) { setMErr(e.message || String(e)); } finally { setMBusy(false); }
      return;
    }
    setMBusy(true);
    const body = { name: mf.name.trim(), provider: mf.provider || '', base_url: mf.base_url || '', modality: mf.modality, input_price: Number(mf.input_price) || 0, output_price: Number(mf.output_price) || 0, price_per_call: Number(mf.price_per_call) || 0, currency: mf.currency || 'CNY', enabled: mf.enabled ? 1 : 0, is_default: mf.is_default ? 1 : 0 };
    try {
      if (mModal.mode === 'create') await api('/admin/ai-models', { method: 'POST', body }); else await api(`/admin/ai-models/${mModal.model.id}`, { method: 'PUT', body });
      toast.success(mModal.mode === 'create' ? '模型已添加' : '模型配置已保存'); setMModal(null); await modelsQ.reload(true);
    } catch (e) { setMErr(e.message); } finally { setMBusy(false); }
  };
  const toggleModel = async (m) => {
    if (isKakaRow(m)) {
      if (!provider?.active) { openModel(m); return; }
      setToggling(m.id);
      try {
        await api('/admin/ai-provider', { method: 'PUT', body: { enabled: false } });
        toast.success('已停用 kaka-chat 的真实模型，桌面端回到 kaka-local 本地演示');
        await reloadModels();
      } catch (e) { toast.error(e); } finally { setToggling(null); }
      return;
    }
    setToggling(m.id);
    try { await api(`/admin/ai-models/${m.id}`, { method: 'PUT', body: { enabled: m.enabled ? 0 : 1 } }); toast.success(m.enabled ? `已停用「${m.name}」` : `已启用「${m.name}」`); await modelsQ.reload(true); } catch (e) { toast.error(e); } finally { setToggling(null); }
  };
  const setDefault = async (m) => { try { await api(`/admin/ai-models/${m.id}`, { method: 'PUT', body: { is_default: 1 } }); toast.success(`已将「${m.name}」设为 ${modalityLabel(m.modality)} 默认模型`); await modelsQ.reload(true); } catch (e) { toast.error(e); } };
  const removeModel = async (m) => {
    const ok = await confirm({ title: '删除模型', danger: true, okText: '确认删除', message: `确定删除模型「${m.name}」吗？删除后对应类型若没有其他可用模型，AI 调用将会失败。你可以改为“停用”来保留配置。` }); if (!ok) return;
    try { await api(`/admin/ai-models/${m.id}`, { method: 'DELETE' }); toast.success('模型已删除'); await modelsQ.reload(true); } catch (e) { toast.error(e); }
  };

  return (
    <>
      <PageHeader title="计费与模型" icon={CircleDollarSign} sub="管理 AI 模型与计费单价；在 kaka-chat 的模型配置中填写 DeepSeek API Key，以及设置平台运营参数。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => { settingsQ.reload().catch(() => {}); modelsQ.reload().catch(() => {}); providerQ.reload().catch(() => {}); }}>刷新</Button>} />
      <div className="card pad-0 mb16">
        <div style={{ padding: '8px 14px 0' }}><Tabs value={tab} onChange={setTab} tabs={[{ key: 'models', label: 'AI 模型与计费单价', icon: Cpu, count: models.length }, { key: 'settings', label: '平台运营设置', icon: Settings2 }]} /></div>
        {tab === 'models' ? (
          <div style={{ padding: '0 12px 14px' }}>
            {providerQ.error ? <div className="login-err" style={{ margin: '8px 4px' }}>{providerQ.error.message || String(providerQ.error)}</div> : null}
            <div className="notice info" style={{ margin: '6px 4px 12px' }}><Info size={15} /><span>{provider?.active ? <><b className="mono">kaka-chat</b> 当前为 DeepSeek 真实模型，实际调用 <b className="mono">{provider.upstream_model}</b>；如需修改 API Key 或实际模型，请点下方 kaka-chat 的“编辑”。</> : provider?.key_configured ? <>已为 <b className="mono">kaka-chat</b> 保存 DeepSeek API Key（{provider.key_hint || '已加密'}），真实模型尚未启用；桌面端当前使用 <b className="mono">kaka-local</b> 演示。点下方 kaka-chat 的“编辑”可启用。</> : <><b className="mono">kaka-chat</b> 尚未填写 DeepSeek API Key；点下方 kaka-chat 的“编辑”填写并启用。未启用时桌面端使用 <b className="mono">kaka-local</b> 离线演示。</>}{!provider?.active && provider?.allow_demo_fallback ? ' 本地演示作为回退候选项保留。' : ''}</span></div>
            <DataTable loading={modelsQ.loading} rows={models} emptyText="还没有配置 AI 模型" emptyDesc="点击下方按钮添加模型。" columns={[
              { key: 'name', title: '模型', render: (m) => <div><div className="row" style={{ gap: 6 }}><b className="mono">{m.name}</b>{m.is_default ? <Badge tone="purple"><BadgeCheck size={11} />默认</Badge> : null}</div><div className="small muted" style={{ marginTop: 3 }}>{m.provider || '—'} · <span className="mono">{m.base_url || '未设置地址'}</span>{isKakaRow(m) ? <> · 实际调用 <span className="mono">{provider?.upstream_model || 'deepseek-chat'}</span></> : null}</div></div> },
              { key: 'modality', title: '能力类型', render: (m) => <Badge tone={MODALITY_TONE[m.modality] || 'gray'}>{modalityLabel(m.modality)}</Badge> },
              { key: 'price', title: '计费方式', render: (m) => ['image', 'video', 'audio'].includes(m.modality) ? <div className="small"><b>{fmtNum(m.price_per_call)}</b> 积分 / 次</div> : <div className="small">输入 <b>{fmtNum(m.input_price)}</b> / 千 tokens<br />输出 <b>{fmtNum(m.output_price)}</b> / 千 tokens</div> },
              { key: 'currency', title: '结算币种', render: (m) => <span className="small muted">{m.currency || 'CNY'}</span> },
              { key: 'enabled', title: '状态', render: (m) => { if (isKakaRow(m)) { const st = deepSeekStatus(m); return <Badge tone={st.tone} dot>{st.label}</Badge>; } return <StatusBadge status={m.enabled ? 'active' : 'disabled'} label={m.enabled ? '已启用' : '已停用'} />; } },
              { key: '__ops', title: '操作', width: 1, render: (m) => <div className="actions">
                <Switch checked={isKakaRow(m) ? !!provider?.active : !!m.enabled} disabled={toggling === m.id} onChange={() => toggleModel(m)} />
                {!m.is_default ? <Button size="sm" variant="ghost" icon={BadgeCheck} onClick={() => setDefault(m)}>设为默认</Button> : null}
                <Button size="sm" variant="ghost" icon={Pencil} onClick={() => openModel(m)}>编辑</Button>
                <Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => removeModel(m)}>删除</Button>
              </div> },
            ]} />
            <div className="row wrap" style={{ gap: 8, marginTop: 12 }}><Button icon={Plus} onClick={() => openModel(null)}>添加模型</Button><span className="small muted">对话 / 代码 / 视觉模型按 Token 用量计费；生图 / 视频 / 音频模型按次计费。</span></div>
          </div>
        ) : (
          <div style={{ padding: '16px 18px 18px' }}>
            <h3 style={{ fontSize: 15, marginBottom: 12 }}><Settings2 size={16} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> 基础设置</h3>
            <div className="form-grid">
              <Field label="平台名称" hint="显示在登录页、浏览器标题与平台各处"><Input value={form.platformName} onChange={(e) => setForm((f) => ({ ...f, platformName: e.target.value }))} /></Field>
              <Field label="积分兑换比例" hint="1 元人民币可兑换多少积分（影响机构在线充值到账积分）"><Input type="number" value={form.points_per_yuan} onChange={(e) => setForm((f) => ({ ...f, points_per_yuan: e.target.value }))} /></Field>
              <Field label="区域积分预警阈值（%）" hint="区域用量达到额度的一定比例时在“区域预警”中提示"><Input type="number" value={form.region} onChange={(e) => setForm((f) => ({ ...f, region: e.target.value }))} /></Field>
              <Field label="席位使用率预警阈值（%）" hint="教师 / 学员账号接近席位上限时提示"><Input type="number" value={form.seat} onChange={(e) => setForm((f) => ({ ...f, seat: e.target.value }))} /></Field>
              <Field label="默认课程访问限流（次/分钟）" hint="新建机构的默认限流参考值"><Input type="number" value={form.rate} onChange={(e) => setForm((f) => ({ ...f, rate: e.target.value }))} /></Field>
              <Field label="当前通道状态" hint="AI 通道由“AI 模型与计费单价”里的 DeepSeek 配置控制"><Input value={`短信通道：${form.sms} · AI 通道：${provider?.active ? `DeepSeek（${provider.upstream_model}）` : 'kaka-local 本地演示'}`} disabled /></Field>
              <Field label="平台公告 / 登录页提示" className="span2"><Textarea rows={3} value={form.notice} onChange={(e) => setForm((f) => ({ ...f, notice: e.target.value }))} placeholder="展示给所有登录用户的平台提示" /></Field>
            </div>
            <div className="row wrap" style={{ gap: 10, marginTop: 16 }}>
              <Button icon={Save} onClick={saveSettings} loading={saving}>{saved ? '已保存 ✓' : '保存平台设置'}</Button>
              <span className="small muted">修改会立即写入平台设置表，对之后的新增计费与预警生效。</span>
            </div>
          </div>
        )}
      </div>

      <Modal open={!!mModal} title={mModal?.mode === 'create' ? '添加 AI 模型' : `编辑模型 · ${mModal?.model?.name || ''}`} onClose={() => setMModal(null)} width={620}
        footer={<><Button variant="outline" onClick={() => setMModal(null)}>取消</Button>{isKakaModal ? <Button variant="outline" icon={Activity} onClick={testSavedProvider} loading={mTesting} disabled={!provider?.key_configured || mBusy || !!(mf.api_key || '').trim() || !!mf.clear_key}>测试已保存的连接</Button> : null}<Button icon={Save} onClick={saveModel} loading={mBusy} disabled={mTesting}>{mModal?.mode === 'create' ? '添加模型' : '保存配置'}</Button></>}>
        {mErr ? <div className="login-err">{mErr}</div> : null}
        <div className="stack" style={{ gap: 12 }}>
          <div className="form-grid">
            <Field label="模型名称（调用标识）" required><Input value={mf.name || ''} disabled={isKakaModal} onChange={(e) => setMf((f) => ({ ...f, name: e.target.value }))} placeholder="例如：kaka-chat-pro" /></Field>
            <Field label="能力类型" required><Select value={mf.modality || 'chat'} disabled={isKakaModal} onChange={(e) => setMf((f) => ({ ...f, modality: e.target.value }))} options={Object.entries(MODALITY_LABEL).map(([value, label]) => ({ value, label }))} /></Field>
            <Field label="供应商"><Input value={mf.provider || ''} disabled={isKakaModal} onChange={(e) => setMf((f) => ({ ...f, provider: e.target.value }))} placeholder="例如：kaka / 自定义" /></Field>
            <Field label="结算币种"><Input value={mf.currency || 'CNY'} onChange={(e) => setMf((f) => ({ ...f, currency: e.target.value }))} placeholder="CNY" /></Field>
            <Field label="上游地址 / Base URL" className="span2" hint={isKakaModal ? 'DeepSeek OpenAI-compatible 地址，默认 https://api.deepseek.com；保存后真实调用会发往该地址。' : '仅作引擎适配器路由说明，本地演示环境不会发起真实网络请求'}><Input value={mf.base_url || ''} onChange={(e) => setMf((f) => ({ ...f, base_url: e.target.value }))} placeholder={isKakaModal ? 'https://api.deepseek.com' : 'mock://kaka-demo'} /></Field>
          </div>
          {isKakaModal ? (
            <div className="card" style={{ background: '#f8fbff', border: '1px solid #dbe7ff', padding: 14, borderRadius: 14 }}>
              <div className="row between wrap" style={{ gap: 8, marginBottom: 4 }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}><Zap size={14} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> DeepSeek 接入 <span className="small muted" style={{ fontWeight: 400 }}>· kaka-chat 的真实模型配置</span></div>
                <Badge tone={provider?.active ? 'green' : provider?.key_configured ? 'amber' : 'gray'} dot>{provider?.active ? '已启用' : provider?.key_configured ? '已保存 Key · 未启用' : '尚未填写 Key'}</Badge>
              </div>
              <div className="small muted" style={{ marginBottom: 10 }}>桌面端模型按钮只显示模型名；控制台标识保留 <span className="mono">kaka-chat</span>，已有单价、积分台账与用量记录继续沿用。</div>
              <div className="form-grid">
                <Field label="DeepSeek API Key" hint={provider?.key_configured ? `已加密保存 ${provider.key_hint || ''}；留空保持原 Key，输入新 Key 会替换。` : '由你自行填写 DeepSeek API Key，保存后只显示末四位。'}>
                  <Input type="password" autoComplete="new-password" spellCheck={false} value={mf.api_key || ''} onChange={(e) => setMf((f) => ({ ...f, api_key: e.target.value, clear_key: false }))} placeholder={provider?.key_configured ? `${provider.key_hint || '已保存'}（留空不修改）` : 'sk-...（仅写入，不回显）'} disabled={!!mf.clear_key} />
                </Field>
                <Field label="DeepSeek 模型名" hint="发给 DeepSeek 的实际模型标识；客户端模型按钮将只显示此模型名。">
                  <Input list="kaka-deepseek-models" value={mf.upstream_model || ''} onChange={(e) => setMf((f) => ({ ...f, upstream_model: e.target.value }))} placeholder="deepseek-chat" />
                  <datalist id="kaka-deepseek-models">{(provider?.available_models || ['deepseek-chat', 'deepseek-reasoner']).map((id) => <option key={id} value={id} />)}</datalist>
                </Field>
              </div>
              <div className="row wrap" style={{ gap: 22, marginTop: 10 }}>
                <label className="row" style={{ gap: 8 }}><Switch checked={!!mf.allow_demo_fallback} onChange={(v) => setMf((f) => ({ ...f, allow_demo_fallback: v }))} /><span className="small">允许桌面端手动切回 kaka-local 离线演示</span></label>
                {provider?.key_configured ? <label className="row" style={{ gap: 8 }}><Switch checked={!!mf.clear_key} disabled={!!(mf.api_key || '').trim()} onChange={(v) => setMf((f) => ({ ...f, clear_key: v, enabled: v ? false : f.enabled }))} /><span className="small" style={{ color: 'var(--red, #d64545)' }}>保存时清除已存 Key</span></label> : null}
              </div>
              <div className="small muted" style={{ marginTop: 10 }}>API Key 只在服务端加密保存（<span className="mono">{provider?.secret_storage || 'AES-256-GCM'}</span>）；桌面端通过登录令牌经云端代理调用，不会拿到供应商密钥。保存后再测试已保存的连接。</div>
              {provider?.last_test_status && provider.last_test_status !== 'untested' ? <div className="notice" style={{ marginTop: 10, marginBottom: 0, background: provider.last_test_status === 'ok' ? '#effbf4' : '#fff5f5', border: 'none' }}>{provider.last_test_status === 'ok' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}<span>{provider.last_test_status === 'ok' ? '连接测试成功：' : '连接测试失败：'}{provider.last_test_message || provider.last_test_status}{provider.last_tested_at ? `（${fmtTime(provider.last_tested_at)}）` : ''}</span></div> : null}
            </div>
          ) : null}
          <div className="card" style={{ background: '#fafbff', padding: 14, borderRadius: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 10 }}><Coins size={14} style={{ verticalAlign: -2, color: 'var(--orange)' }} /> 积分计费单价</div>
            {['image', 'video', 'audio'].includes(mf.modality) ? (
              <Field label="每次调用消耗积分" hint="按次计费，例如生图 8 积分 / 次、视频 50 积分 / 次"><Input type="number" value={mf.price_per_call ?? 0} onChange={(e) => setMf((f) => ({ ...f, price_per_call: e.target.value }))} /></Field>
            ) : (
              <div className="form-grid">
                <Field label="输入单价（积分 / 千 tokens）"><Input type="number" value={mf.input_price ?? 0} onChange={(e) => setMf((f) => ({ ...f, input_price: e.target.value }))} /></Field>
                <Field label="输出单价（积分 / 千 tokens）"><Input type="number" value={mf.output_price ?? 0} onChange={(e) => setMf((f) => ({ ...f, output_price: e.target.value }))} /></Field>
              </div>
            )}
          </div>
          <div className="row wrap" style={{ gap: 22 }}>
            <label className="row" style={{ gap: 8 }}><Switch checked={!!mf.enabled} onChange={(v) => setMf((f) => ({ ...f, enabled: v, ...(isKakaModal && v ? { clear_key: false } : {}) }))} /><span className="small">{isKakaModal ? '启用该模型（开启 DeepSeek 真实调用）' : '启用该模型'}</span></label>
            <label className="row" style={{ gap: 8 }}><Switch checked={!!mf.is_default} onChange={(v) => setMf((f) => ({ ...f, is_default: v }))} /><span className="small">设为该能力类型的默认模型</span></label>
          </div>
          <div className="notice info" style={{ marginBottom: 0 }}><Info size={15} /><span>{isKakaModal ? '保存后 kaka-chat 的 DeepSeek 配置、API Key、启用状态与计费单价一并生效；关闭“启用该模型”或清除 Key 时，桌面端回到 kaka-local 本地演示。' : '保存后，机构端 AI 调用将按此处的启用状态、默认设置与单价计费并写入用量记录。'}</span></div>
        </div>
      </Modal>
    </>
  );
}

/* ============================================================
   积分用量
============================================================ */
export function SuperUsage() {
  const q = useAsync(async () => {
    const [ov, rec, users] = await Promise.all([api('/admin/usage/overview'), api('/admin/usage-records?page_size=200'), api('/admin/users?page_size=200')]);
    return { ov: ov.data, records: rec.data || [], users: users.data || [] };
  }, []);
  const { orgs, orgMap } = useOrgs();
  const [org, setOrg] = useState(''); const [modality, setModality] = useState(''); const [search, setSearch] = useState('');
  const ov = q.data?.ov || { totals: {}, by_modality: [], by_org: [] };
  const records = q.data?.records || [];
  const userMap = useMemo(() => Object.fromEntries((q.data?.users || []).map((u) => [Number(u.id), u])), [q.data]);
  const t = ov.totals || {};
  const rows = useMemo(() => records.filter((r) => {
    if (org && String(r.org_id) !== String(org)) return false;
    if (modality && r.modality !== modality) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); const u = userMap[Number(r.user_id)]; return `${r.model || ''}${r.detail || ''}${u?.name || ''}${u?.phone || ''}`.toLowerCase().includes(k); }
    return true;
  }), [records, org, modality, search, userMap]);
  const modalityRows = ov.by_modality || []; const orgRows = ov.by_org || [];
  const maxModality = Math.max(1, ...modalityRows.map((m) => Number(m.points || 0)));
  const maxOrg = Math.max(1, ...orgRows.map((o) => Number(o.points || 0)));
  const MOD_COLORS = { chat: '#6c5ce7', code: '#2f7cf6', vision: '#16a36a', image: '#e8508f', video: '#ff8a4c', audio: '#d97706' };
  return (
    <>
      <PageHeader title="积分用量" icon={Activity} sub="查看全平台 AI 调用的次数、Token 与积分消耗：按能力类型与机构汇总，并逐条追溯每一笔用量记录。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新数据</Button>} />
      {q.loading && !q.data ? <Loading text="正在汇总用量数据…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载用量数据失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
        <>
          <div className="grid g4 mb16">
            <StatCard label="AI 调用总次数" value={fmtNum(t.calls)} icon={Zap} tone="purple" hint="对话 / 代码 / 生图 / 视频 / 音频合计" />
            <StatCard label="累计消耗积分" value={fmtNum(t.points)} icon={Coins} tone="orange" hint="机构与学生实际扣减的积分" />
            <StatCard label="Token 用量" value={fmtNum(Number(t.input_tokens || 0) + Number(t.output_tokens || 0))} icon={Activity} tone="blue" hint={`输入 ${fmtNum(t.input_tokens)} · 输出 ${fmtNum(t.output_tokens)}`} />
            <StatCard label="估算上游成本" value={fmtMoney(t.upstream_cost)} icon={CircleDollarSign} tone="green" hint="仅演示统计，用于测算毛利参考" />
          </div>
          <div className="split-2 mb16" style={{ alignItems: 'start' }}>
            <div className="card">
              <div className="row between" style={{ marginBottom: 12 }}><h3 style={{ fontSize: 15 }}><Globe2 size={15} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> 各能力类型消耗</h3><span className="small muted">按积分占比</span></div>
              {modalityRows.length === 0 ? <EmptyState icon={Activity} title="还没有用量记录" desc="机构端发起 AI 对话 / 生成后，这里会出现统计。" /> : (
                <div className="stack" style={{ gap: 14 }}>
                  {[...modalityRows].sort((a, b) => Number(b.points) - Number(a.points)).map((m) => (
                    <div key={m.modality}>
                      <div className="row between small" style={{ marginBottom: 5 }}><span><Badge tone={MODALITY_TONE[m.modality] || 'gray'}>{modalityLabel(m.modality)}</Badge></span><span className="mono" style={{ fontWeight: 700 }}>{fmtNum(m.points)} 积分 <span className="muted" style={{ fontWeight: 400 }}>· {fmtNum(m.calls)} 次</span></span></div>
                      <MeterBar value={Number(m.points)} max={maxModality} color={MOD_COLORS[m.modality] || '#6c5ce7'} height={8} />
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="card">
              <div className="row between" style={{ marginBottom: 10 }}><h3 style={{ fontSize: 15 }}><TrendingUp size={15} style={{ verticalAlign: -2, color: 'var(--green)' }} /> 机构消耗排行</h3><span className="small muted">按积分降序</span></div>
              {orgRows.length === 0 ? <EmptyState icon={Building2Fallback} title="暂无机构消耗" desc="还没有任何机构产生 AI 用量。" /> : (
                <div className="stack" style={{ gap: 9 }}>
                  {orgRows.map((o, i) => (
                    <div key={o.org_id ?? i} className="row" style={{ gap: 10 }}>
                      <span className="small mono" style={{ width: 22, color: i < 3 ? 'var(--primary)' : 'var(--muted)', fontWeight: 700 }}>{i + 1}</span>
                      <span className="small" style={{ width: 150, flex: '0 0 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.org_name || orgMap?.[Number(o.org_id)]?.name || '未知机构'}</span>
                      <div style={{ flex: 1 }}><MeterBar value={Number(o.points)} max={maxOrg} color={i === 0 ? '#6c5ce7' : '#9aa7f5'} height={8} /></div>
                      <span className="small mono" style={{ width: 112, textAlign: 'right', fontWeight: 700 }}>{fmtNum(o.points)} 积分</span>
                      <span className="small muted" style={{ width: 54, textAlign: 'right' }}>{fmtNum(o.calls)} 次</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="card pad-0">
            <div className="row between" style={{ padding: '16px 16px 6px', flexWrap: 'wrap', gap: 8 }}><h3 style={{ fontSize: 15 }}><Receipt size={16} style={{ verticalAlign: -2, color: 'var(--blue)' }} /> 用量明细</h3><span className="small muted">筛选结果 {rows.length} / 全部 {records.length} 条（最近 200 条）</span></div>
            <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '8px 16px 12px' }}>
              <SearchBox value={search} onChange={setSearch} placeholder="搜索模型名、调用人、说明…" width={230} />
              <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部机构" options={OrgSelectOptions(orgs)} style={{ width: 'auto', minWidth: 150 }} />
              <Select value={modality} onChange={(e) => setModality(e.target.value)} placeholder="全部能力类型" options={Object.entries(MODALITY_LABEL).map(([value, label]) => ({ value, label }))} style={{ width: 'auto', minWidth: 130 }} />
            </div>
            <div style={{ padding: '0 12px 12px' }}>
              <DataTable loading={q.loading} rows={rows} emptyText={records.length === 0 ? '还没有 AI 用量记录' : '没有符合条件的记录'} emptyDesc={records.length === 0 ? '登录机构端账号（老师或学员），在课堂或课后向阿飞发起一次 AI 对话后，这里就会生成真实的扣费与用量记录。' : '调整筛选条件后再试。'} columns={[
                { key: 'created_at', title: '时间', render: (r) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(r.created_at)}</span> },
                { key: 'org', title: '机构', render: (r) => <span className="small">{orgMap?.[Number(r.org_id)]?.name || `机构 #${r.org_id}`}</span> },
                { key: 'user', title: '调用人', render: (r) => { const u = userMap[Number(r.user_id)]; return u ? <div><div className="small">{u.name}</div><div className="small muted">{roleLabel(u.role)}</div></div> : <span className="small muted">用户 #{r.user_id}</span>; } },
                { key: 'model', title: '模型 / 类型', render: (r) => <div><b className="mono small">{r.model || '—'}</b><div style={{ marginTop: 4 }}><Badge tone={MODALITY_TONE[r.modality] || 'gray'}>{modalityLabel(r.modality)}</Badge></div></div> },
                { key: 'tokens', title: 'Token（入 / 出）', render: (r) => <span className="small mono">{fmtNum(r.input_tokens)} / {fmtNum(r.output_tokens)}</span> },
                { key: 'points', title: '消耗积分', align: 'right', render: (r) => <b className="mono" style={{ color: 'var(--primary)' }}>{fmtNum(r.points)}</b> },
                { key: 'upstream_cost', title: '上游成本', align: 'right', render: (r) => <span className="small mono muted">{fmtMoney(r.upstream_cost || 0)}</span> },
                { key: 'detail', title: '说明', render: (r) => <span className="small muted" style={{ display: 'inline-block', maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.detail || ''}>{r.detail || '—'}</span> },
              ]} />
            </div>
          </div>
        </>
      )}
    </>
  );
}
// 仅用于用量页空态的本地小图标包装（避免额外 import 命名占用业务语义）
function Building2Fallback(props) { return <Globe2 {...props} />; }

/* ============================================================
   在线充值
============================================================ */
export function SuperRecharge() {
  const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(async () => { const [o, u] = await Promise.all([api('/admin/recharge-orders?page_size=200'), api('/admin/users?page_size=200')]); return { orders: o.data || [], users: u.data || [] }; }, []);
  const { orgs, orgMap } = useOrgs();
  const [status, setStatus] = useState(''); const [org, setOrg] = useState(''); const [search, setSearch] = useState(''); const [busyId, setBusyId] = useState(null);
  const orders = q.data?.orders || [];
  const userMap = useMemo(() => Object.fromEntries((q.data?.users || []).map((u) => [Number(u.id), u])), [q.data]);
  const stats = useMemo(() => orders.reduce((m, o) => {
    m.total += 1;
    if (o.status === 'paid') { m.paid += 1; m.amount += Number(o.amount || 0); m.points += Number(o.points || 0); }
    if (o.status === 'pending') m.pending += 1;
    return m;
  }, { total: 0, paid: 0, pending: 0, amount: 0, points: 0 }), [orders]);
  const rows = useMemo(() => orders.filter((o) => {
    if (status && o.status !== status) return false;
    if (org && String(o.org_id) !== String(org)) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${o.out_trade_no || ''}${o.pay_method || ''}${userMap[Number(o.user_id)]?.name || ''}`.toLowerCase().includes(k); }
    return true;
  }), [orders, status, org, search, userMap]);
  const simulatePay = async (o) => {
    const ok = await confirm({ title: '模拟支付成功', okText: '确认模拟支付', message: `本地演示环境不接入真实支付通道。确认将订单「${o.out_trade_no || '#' + o.id}」模拟为支付成功，并为「${orgMap?.[Number(o.org_id)]?.name || '机构 #' + o.org_id}」入账 ${fmtNum(o.points)} 积分（¥${Number(o.amount || 0).toFixed(2)}）吗？` });
    if (!ok) return;
    setBusyId(o.id);
    try { await api(`/admin/recharge-orders/${o.id}/pay-simulate`, { method: 'POST', body: {} }); toast.success(`模拟支付成功，已为机构入账 ${fmtNum(o.points)} 积分`); await q.reload(true); }
    catch (e) { toast.error(e); } finally { setBusyId(null); }
  };
  const statusTone = (s) => s === 'paid' ? 'green' : s === 'pending' ? 'amber' : s === 'closed' ? 'gray' : 'red';
  return (
    <>
      <PageHeader title="在线充值" icon={Receipt} sub="查看各机构通过在线充值创建的订单与到账情况。本地演示版本采用模拟支付通道：对「待支付」订单执行模拟支付后，积分会即时记入机构余额与台账。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g4 mb16">
        <StatCard label="充值订单总数" value={fmtNum(stats.total)} icon={Receipt} tone="purple" hint={`待支付 ${stats.pending} 笔 · 已支付 ${stats.paid} 笔`} />
        <StatCard label="累计充值金额" value={fmtMoney(stats.amount)} icon={CreditCard} tone="green" hint="已支付订单金额合计" />
        <StatCard label="累计到账积分" value={fmtNum(stats.points)} icon={Coins} tone="orange" hint="已支付订单发放的积分合计" />
        <StatCard label="待支付金额" value={fmtMoney(orders.filter((o) => o.status === 'pending').reduce((s, o) => s + Number(o.amount || 0), 0))} icon={Clock} tone="amber" hint="可对订单执行“模拟支付”完成入账" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索订单号、下单人…" width={230} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="全部状态" options={Object.entries(PAY_STATUS_LABEL).map(([value, label]) => ({ value, label }))} style={{ width: 'auto', minWidth: 120 }} />
          <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部机构" options={OrgSelectOptions(orgs)} style={{ width: 'auto', minWidth: 160 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} 笔订单</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在加载充值订单…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载订单失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={orders.length === 0 ? '还没有在线充值订单' : '没有符合条件的订单'} emptyDesc={orders.length === 0 ? '机构管理员在机构端「积分充值」中创建充值订单后会显示在这里；本地演示环境不会产生真实扣款。' : '调整筛选条件后再试。'} columns={[
              { key: 'order', title: '订单号', render: (o) => <div><b className="mono small">{o.out_trade_no || `#{o.id}`}</b><div className="small muted" style={{ marginTop: 3 }}>订单 ID #{o.id}</div></div> },
              { key: 'org', title: '机构', render: (o) => <span className="small">{orgMap?.[Number(o.org_id)]?.name || `机构 #${o.org_id}`}</span> },
              { key: 'user', title: '下单人', render: (o) => { const u = userMap[Number(o.user_id)]; return <div><div className="small">{u?.name || `用户 #${o.user_id}`}</div><div className="small muted">{u?.phone || ''}</div></div>; } },
              { key: 'amount', title: '充值金额', align: 'right', render: (o) => <b className="mono">{fmtMoney(o.amount || 0)}</b> },
              { key: 'points', title: '到账积分', align: 'right', render: (o) => <span className="mono" style={{ color: 'var(--primary)', fontWeight: 700 }}>{fmtNum(o.points || 0)}</span> },
              { key: 'pay_method', title: '支付方式', render: (o) => <div><div className="small">{o.pay_method === 'wechat' ? '微信支付（模拟）' : o.pay_method === 'alipay' ? '支付宝（模拟）' : o.pay_method || '模拟支付'}</div><div className="small muted">通道：{o.channel || 'mock'}</div></div> },
              { key: 'status', title: '支付状态', render: (o) => <Badge tone={statusTone(o.status)} dot>{PAY_STATUS_LABEL[o.status] || o.status}</Badge> },
              { key: 'created_at', title: '创建 / 支付时间', render: (o) => <div className="small muted">{fmtTime(o.created_at)}<br />{o.paid_at ? `支付：${fmtTime(o.paid_at)}` : '尚未支付'}</div> },
              { key: '__ops', title: '操作', width: 1, render: (o) => o.status === 'pending' ? <Button size="sm" icon={CreditCard} loading={busyId === o.id} onClick={() => simulatePay(o)}>模拟支付</Button> : <span className="small muted">—</span> },
            ]} />
          </div>
        )}
      </div>
      <div className="notice info mt16"><Info size={15} /><span>说明：在线充值仅作为本地完整业务闭环演示，支付动作由管理员手动确认完成，不接入任何真实商户号、二维码或支付 SDK；生产环境需替换为合规支付通道并完成对账与退款流程。</span></div>
    </>
  );
}
