import {brand,brandText} from '../brand.js';
import {changedDefaultRate,RATE_PRECEDENCE,parseRateLimit} from './rate-limit-policy.js';
// 平台管理端 · 计费与模型 / 用量记录 / 在线充值（原创本地实现）
import React, { useEffect, useMemo, useRef, useState } from 'react';
import CodeModelPanel from './CodeModelPanel.jsx';
import FleetAiAcceptance from './FleetAiAcceptance.jsx';
import AsrConfigPanel from './AsrConfigPanel.jsx';
import StudentMediaPolicyPanel from './StudentMediaReviewPanel.jsx';
import SmsStatusPanel from './SmsStatusPanel.jsx';
import CommercialChannelsPanel from './CommercialChannelsPanel.jsx';
import {PaymentStatus,OrderStatus} from './RechargeShared.jsx';
import RefundPanel from './RefundPanel.jsx';
import {useAuth} from '../api.js';
import {parsePaymentStatus,parseRechargeOrder,listRechargeOrders,channelLabel,canMockSimulate,verifiedCredit,paymentError} from './recharge-policy.js';
import { INDEPENDENT_MODEL_NAMES, legacySharedIndependentChanges } from './code-model.js';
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
  const [asrRefresh,setAsrRefresh]=useState(0);const [smsRefresh,setSmsRefresh]=useState(0);
  const [form, setForm] = useState({ name: '', points_per_yuan: 100, region: 80, seat: 90, rate: 60, ai: 'demo', notice: '', platformName: brand.product_name });
  const [saved, setSaved] = useState(false); const [saving, setSaving] = useState(false);
  useEffect(() => {
    const s = settingsQ.data; if (!s) return;
    setForm({
      platformName: s['platform.name'] ?? brand.product_name, points_per_yuan: s['billing.points_per_yuan'] ?? 100,
      region: Math.round(Number(s['region.warning_ratio'] ?? 0.8) * 100), seat: Math.round(Number(s['seat.warning_ratio'] ?? 0.9) * 100),
      rate: Object.hasOwn(s,'access.rate_limit_default')?s['access.rate_limit_default']:60, ai: s['ai.mode'] ?? 'demo', notice: s['platform.notice'] ?? '',
    });
  }, [settingsQ.data]);
  const rateDefaultInvalid=Boolean(settingsQ.data&&Object.hasOwn(settingsQ.data,'access.rate_limit_default')&&(()=>{try{parseRateLimit(settingsQ.data['access.rate_limit_default']);return false;}catch{return true;}})());
  const models = modelsQ.data || [];
  const legacyModels = models.filter((m) => !INDEPENDENT_MODEL_NAMES.includes(m?.name));
  const [mModal, setMModal] = useState(null); const [mf, setMf] = useState({}); const [mErr, setMErr] = useState(''); const [mBusy, setMBusy] = useState(false); const [mTesting, setMTesting] = useState(false);
  const [toggling, setToggling] = useState(null);
  const provider = providerQ.data || null;
  const reloadModels = async () => { await Promise.all([providerQ.reload(true), modelsQ.reload(true)]); };
  const KAKA_MODELS = ['kaka-chat', 'kaka-image', 'kaka-video', 'kaka-voice'];
  const isKakaRow = (m) => KAKA_MODELS.includes(m?.name);
  const isKakaModal = mModal?.mode === 'edit' && KAKA_MODELS.includes(mModal.model?.name);
  const activeProvider = provider?.providers?.find((p) => p.provider === mf.provider) || (provider?.provider === mf.provider ? provider : null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverInfo, setDiscoverInfo] = useState(null);
  const discoverySeq = useRef(0);
  const discoverySig = useRef('');
  const providerLabel = activeProvider?.label || (mf.provider === 'doubao' ? '豆包' : 'DeepSeek');
  const profileOf = (id) => provider?.providers?.find((p) => p.provider === id) || (provider?.provider === id ? provider : null);
  const modelStatus = (m) => {
    if (!['deepseek', 'doubao'].includes(m.provider) || !m.upstream_model) return { label: '待配置真实模型', tone: 'amber' };
    const savedProfile = profileOf(m.provider);
    if (!savedProfile?.key_configured) return { label: '待填写 API Key', tone: 'amber' };
    if (savedProfile?.key_error || !savedProfile?.enabled) return { label: '凭据待修复', tone: 'amber' };
    if (m.enabled) return { label: '已启用真实调用', tone: 'green' };
    return { label: '已绑定 · 未启用', tone: 'gray' };
  };
  const boundModels = models.filter((m) => KAKA_MODELS.includes(m.name) && ['deepseek', 'doubao'].includes(m.provider) && m.upstream_model && m.enabled && profileOf(m.provider)?.key_configured && profileOf(m.provider)?.enabled && !profileOf(m.provider)?.key_error);

  const providerProfile = (id, fallback = provider) => fallback?.providers?.find((p) => p.provider === id) || (fallback?.provider === id ? fallback : null);
  const identifyModels = async ({ manual = false } = {}) => {
    const providerId = mf.provider; const baseUrl = (mf.base_url || '').trim(); const key = (mf.api_key || '').trim();
    const saved = providerProfile(providerId);
    if (!['deepseek', 'doubao'].includes(providerId)) return;
    if (mf.clear_key) { setDiscoverInfo({ ok: false, message: '已勾选清除旧 Key，请取消清除或填写新 Key 后再识别。' }); return; }
    if (!key && (!saved?.key_configured || baseUrl !== saved.base_url)) { setDiscoverInfo({ ok: false, message: '请先填写 API Key，保存前只用于本次识别，不会写入数据库。' }); return; }
    if (key && key.length < 8) { setDiscoverInfo({ ok: false, message: 'API Key 太短，请填写完整后再自动识别模型。' }); return; }
    const sig = `${providerId}|${baseUrl}|${key || 'saved'}`;
    discoverySig.current = sig;
    const seq = ++discoverySeq.current;
    setDiscovering(true); setDiscoverInfo({ pending: true, message: `正在读取 ${saved?.label || (providerId === 'doubao' ? '豆包' : 'DeepSeek')} 模型列表…` });
    try {
      const payload = await api('/admin/ai-provider/discover', { method: 'POST', body: { provider: providerId, base_url: baseUrl, ...(key ? { api_key: key } : {}) } });
      if (seq !== discoverySeq.current) return;
      const res = payload?.data || payload;
      if (!res?.ok) { setDiscoverInfo({ ok: false, message: res?.message || '未能读取模型列表，请检查 Key 与 Base URL。' }); return; }
      const nextMapping = res.model_mapping || {};
      const capability = { 'kaka-chat': 'chat', 'kaka-image': 'image', 'kaka-video': 'video', 'kaka-voice': 'audio' }[mModal?.model?.name] || mf.modality;
      const candidates = (res.model_catalog || []).filter((m) => m && m.id && m.capability === capability).map((m) => m.id);
      const preferred = capability === 'chat' ? (nextMapping['kaka-chat'] || candidates[0]) : (candidates.includes(nextMapping[mf.name]) ? nextMapping[mf.name] : candidates[0]);
      // 原 kaka-* 行从未绑定上游到识别出本能力模型，保存时应当直接启用；已绑定但被管理员停用的行保持停用。
      const enableNewBinding = !mf.upstream_model && Boolean(preferred);
      setMf((f) => f.provider !== providerId || (f.base_url || '').trim() !== baseUrl || (f.api_key || '').trim() !== key ? f : ({
        ...f, upstream_model: preferred || '', ...(enableNewBinding ? { enabled: true } : {}),
        model_catalog: res.model_catalog || [], available_models: res.models || [],
      }));
      const names = { chat: '对话', image: '生图', video: '视频', audio: '音频' };
      setDiscoverInfo({ ok: true, message: `已识别 ${res.models?.length || 0} 个模型，发现 ${candidates.length} 个${names[capability] || ''}候选。${preferred ? `已为 ${mf.name} 填入 ${preferred}，保存前可自行调整。` : `本次目录没有${names[capability] || '对应能力'}模型，可手动检查供应商开通的模型。`}` });
    } catch (e) {
      if (seq === discoverySeq.current) setDiscoverInfo({ ok: false, message: e?.message || String(e) });
    } finally {
      if (seq === discoverySeq.current) setDiscovering(false);
    }
  };
  useEffect(() => {
    if (!isKakaModal || mTesting) return undefined;
    const key = (mf.api_key || '').trim(); const saved = providerProfile(mf.provider, provider);
    const canReuse = !key && saved?.key_configured && (mf.base_url || '').trim() === saved.base_url;
    if (mf.clear_key || (!key && !canReuse) || (key && key.length < 12)) return undefined;
    const sig = `${mf.provider}|${(mf.base_url || '').trim()}|${key || 'saved'}`;
    if (discoverySig.current === sig) return undefined;
    const timer = setTimeout(() => { if (discoverySig.current !== sig) identifyModels(); }, 800);
    return () => clearTimeout(timer);
  }, [isKakaModal, mTesting, mf.provider, mf.base_url, mf.api_key, mf.clear_key, provider]);

  const saveSettings = async () => {
    if (!form.platformName.trim()) { toast.error('平台名称不能为空'); return; }
    if (!(Number(form.points_per_yuan) > 0)) { toast.error('每元兑换积分必须大于 0'); return; }
    if(!settingsQ.data){toast.error('请先读取平台设置再保存。');return;}
    const old=Object.hasOwn(settingsQ.data,'access.rate_limit_default')?settingsQ.data['access.rate_limit_default']:60;
    let changed;try{changed=changedDefaultRate(form.rate,old);}catch(e){toast.error(e);return;}
    setSaving(true);
    try {
      await api('/admin/settings', { method: 'PUT', body: { settings: {
        'platform.name': form.platformName.trim(), 'platform.notice': form.notice || '', 'billing.points_per_yuan': Number(form.points_per_yuan),
        'region.warning_ratio': Number(form.region) / 100, 'seat.warning_ratio': Number(form.seat) / 100,...(changed===null?{}:{'access.rate_limit_default':changed}),
      } } });
      toast.success('平台设置已保存'); setSaved(true); await settingsQ.reload(true); setTimeout(() => setSaved(false), 2500);
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };

  const openModel = (m) => {
    setMErr(''); setMTesting(false);
    setDiscoverInfo(null); setDiscovering(false); discoverySeq.current += 1; discoverySig.current = '';
    if (KAKA_MODELS.includes(m?.name)) {
      const isMedia = m.modality !== 'chat';
      const providerId = isMedia ? 'doubao' : (['deepseek', 'doubao'].includes(m.provider) ? m.provider : 'deepseek');
      const saved = providerProfile(providerId);
      setMf({
        name: m.name, provider: providerId, base_url: saved?.base_url || m.base_url || (providerId === 'doubao' ? 'https://ark.cn-beijing.volces.com/api/v3' : 'https://api.deepseek.com'),
        modality: m.modality || 'chat', input_price: m.input_price ?? 1, output_price: m.output_price ?? 2, price_per_call: m.price_per_call ?? 0, currency: m.currency || 'CNY',
        enabled: !!m.enabled, is_default: !!m.is_default,
        upstream_model: m.upstream_model || saved?.model_mapping?.[m.name] || '', api_key: '', allow_demo_fallback: !!saved?.allow_demo_fallback, clear_key: false,
        model_catalog: [...(saved?.model_catalog || [])], available_models: [...(saved?.available_models || [])],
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
      const payload = await api('/admin/ai-provider/test', { method: 'POST', body: { provider: mf.provider } });
      const res = payload?.data || payload;
      if (res.ok) toast.success(res.message || `${providerLabel} 连接成功`); else toast.error(res.message || `${providerLabel} 连接失败`);
      await providerQ.reload(true);
    } catch (e) { setMErr(e.message || String(e)); } finally { setMTesting(false); }
  };
  const saveModel = async () => {
    setMErr('');
    if (!mf.name.trim()) { setMErr('请填写模型名称'); return; }
    if (INDEPENDENT_MODEL_NAMES.includes(mf.name.trim().toLowerCase())) { setMErr('此名称是独立保留模型，请使用对应独立模型配置入口。'); return; }
    if (isKakaModal) {
      const key = (mf.api_key || '').trim();
      if (mf.clear_key && key) { setMErr('不能同时填写新 Key 和清除已存 Key，请二选一。'); return; }
      if (mf.enabled && !activeProvider?.key_configured && !key) { setMErr(`启用 ${providerLabel} 真实模型前，请先填写 API Key。`); return; }
      const affectedIndependent = legacySharedIndependentChanges(mf, provider, models);
      const affectsIndependent = affectedIndependent.length > 0;
      if (mf.clear_key && !key) {
        const ok = await confirm({ title: `清除 ${providerLabel} API Key`, danger: true, okText: '确认清除', message: '清除后共用该供应商 Key 的真实模型将无法使用。'+(affectsIndependent?'独立 '+affectedIndependent.join('、')+' 也使用这组共用凭据，将受到影响。':'')+'确定继续吗？' });
        if (!ok) return;
      } else if (affectsIndependent) {
        const ok = await confirm({ title: '确认修改共用连接', danger: true, okText: '确认修改共用连接', message: `独立 ${affectedIndependent.join('、')} 已绑定 ${providerLabel}，同供应商的共用凭据、地址或旧通道启停状态可能变化；独立模型标识及积分单价仍独立。确认修改？` });
        if (!ok) return;
      }
      if (mf.enabled && !(mf.upstream_model || '').trim()) { setMErr(`启用前请先填写 API Key 识别模型，并确认 ${mf.name} 的实际调用模型。`); return; }
      setMBusy(true);
      try {
        const binding = {
          provider: mf.provider, base_url: (mf.base_url || '').trim(), upstream_model: (mf.upstream_model || '').trim(),
          model_catalog: mf.model_catalog || [], enabled: !!mf.enabled, auto_fill: true, clear_key: !!mf.clear_key && !key,
          ...(affectsIndependent ? { confirm_shared_provider_change: true } : {}),
        };
        if (key) binding.api_key = key;
        const payload = await api(`/admin/ai-models/${mModal.model.id}/integration`, { method: 'PUT', body: binding });
        const res = payload?.data || payload;
        await api(`/admin/ai-models/${mModal.model.id}`, { method: 'PUT', body: {
          modality: mf.modality,
          input_price: Number(mf.input_price) || 0, output_price: Number(mf.output_price) || 0, price_per_call: Number(mf.price_per_call) || 0,
          currency: mf.currency || 'CNY', is_default: mf.is_default ? 1 : 0,
        } });
        const filled = res?.auto_filled || [];
        toast.success(`${providerLabel} · ${mf.name} 真实模型已保存${mf.enabled ? '并启用' : ''}${filled.length ? `；同时补齐 ${filled.map((x) => x.name).join('、')} 的真实模型` : ''}`);
        setDiscoverInfo(null); discoverySig.current = ''; discoverySeq.current += 1; setMModal(null); await reloadModels();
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
    if (isKakaRow(m) && (!m.upstream_model || !['deepseek', 'doubao'].includes(m.provider))) { openModel(m); return; }
    setToggling(m.id);
    try { await api(`/admin/ai-models/${m.id}`, { method: 'PUT', body: { enabled: m.enabled ? 0 : 1 } }); toast.success(m.enabled ? `已停用「${m.name}」` : `已启用「${m.name}」`); await reloadModels(); } catch (e) { toast.error(e); } finally { setToggling(null); }
  };
  const setDefault = async (m) => { try { await api(`/admin/ai-models/${m.id}`, { method: 'PUT', body: { is_default: 1 } }); toast.success(`已将「${m.name}」设为 ${modalityLabel(m.modality)} 默认模型`); await modelsQ.reload(true); } catch (e) { toast.error(e); } };
  const removeModel = async (m) => {
    const ok = await confirm({ title: '删除模型', danger: true, okText: '确认删除', message: `确定删除模型「${m.name}」吗？删除后对应类型若没有其他可用模型，AI 调用将会失败。你可以改为“停用”来保留配置。` }); if (!ok) return;
    try { await api(`/admin/ai-models/${m.id}`, { method: 'DELETE' }); toast.success('模型已删除'); await modelsQ.reload(true); } catch (e) { toast.error(e); }
  };
  const changeProvider = (nextId) => {
    if (nextId === mf.provider) return;
    if (mf.modality !== 'chat' && nextId !== 'doubao') return;
    const saved = providerProfile(nextId);
    const defaults = { deepseek: 'https://api.deepseek.com', doubao: 'https://ark.cn-beijing.volces.com/api/v3' };
    discoverySeq.current += 1; discoverySig.current = ''; setDiscovering(false); setDiscoverInfo(null); setMErr('');
    setMf((f) => ({
      ...f, provider: nextId, base_url: saved?.base_url || defaults[nextId] || '',
      upstream_model: saved?.model_mapping?.[mf.name] || '',
      model_catalog: [...(saved?.model_catalog || [])], available_models: [...(saved?.available_models || [])],
      api_key: '', clear_key: false, allow_demo_fallback: !!saved?.allow_demo_fallback,
    }));
  };
  const modelOptions = () => {
    const current = mf.upstream_model || '';
    const detected = (mf.model_catalog || []).filter((m) => m && m.id && m.capability === mf.modality).map((m) => m.id);
    return [{ value: '', label: '识别后选择实际模型' }, ...[...new Set([current, ...detected].filter(Boolean))].map((id) => ({ value: id, label: id }))];
  };

  return (
    <>
      <PageHeader title="计费与模型" icon={CircleDollarSign} sub="分别管理四个现有真实模型、独立 kaka-code、kaka-vision 和语音转文字 kaka-asr。ASR 独立连接与按分钟积分，不影响其他模型。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => { settingsQ.reload().catch(() => {}); modelsQ.reload().catch(() => {}); providerQ.reload().catch(() => {}); setAsrRefresh(v=>v+1); setSmsRefresh(v=>v+1); }}>刷新</Button>} />
      <div className="card pad-0 mb16">
        <div style={{ padding: '8px 14px 0' }}><Tabs value={tab} onChange={setTab} tabs={[{ key: 'models', label: 'AI 模型与计费单价', icon: Cpu, count: models.length }, { key: 'settings', label: '平台运营设置', icon: Settings2 }]} /></div>
        {tab === 'models' ? (
          <div style={{ padding: '0 12px 14px' }}>
            {providerQ.error ? <div className="login-err" style={{ margin: '8px 4px' }}>{providerQ.error.message || String(providerQ.error)}</div> : null}
            <div className="notice info" style={{ margin: '6px 4px 12px' }}><Info size={15} /><span>{boundModels.length ? <>{boundModels.map((m) => <span key={m.id} style={{ marginRight: 12 }}><b className="mono">{m.name}</b> → <b>{m.provider === 'doubao' ? '豆包' : 'DeepSeek'}</b> <span className="mono">{m.upstream_model}</span></span>)}。四行分别启用、分别计费；点对应行的“编辑”可修改它的供应商与真实模型。</> : <>四个 kaka 模型尚未绑定真实模型。点任意一行的“编辑”选择供应商、填写该供应商 API Key，系统会读取真实 /models、按这一行的能力填入上游模型，并补齐尚未配置的同厂 kaka 行。未启用对话模型时桌面端使用 <b className="mono">kaka-local</b> 离线演示。</>}</span></div>
            <StudentMediaPolicyPanel refreshKey={JSON.stringify([models.filter(m=>['kaka-image','kaka-voice'].includes(m.name)).map(m=>[m.name,m.provider,m.upstream_model,m.enabled,m.price_per_call]),providerQ.data])}/>
            {['code','vision'].map(slot => <CodeModelPanel key={slot} slot={slot} models={models} config={provider} modelLoading={modelsQ.loading} providerLoading={providerQ.loading} modelError={modelsQ.error} providerError={providerQ.error} onReload={reloadModels}
              onSaved={(result) => {
                const next = models.some(m=>String(m.id)===String(result.model.id)) ? models.map(m=>String(m.id)===String(result.model.id)?result.model:m) : [...models,result.model];
                modelsQ.setData(next); providerQ.setData(result.config); void reloadModels().catch(()=>{});
              }} />)}
            <AsrConfigPanel refreshNonce={asrRefresh}/>
            <FleetAiAcceptance/>
            <DataTable loading={modelsQ.loading} rows={legacyModels} emptyText="还没有配置 AI 模型" emptyDesc="点击下方按钮添加模型。" columns={[
              { key: 'name', title: '模型', render: (m) => <div><div className="row" style={{ gap: 6 }}><b className="mono">{m.name}</b>{m.is_default ? <Badge tone="purple"><BadgeCheck size={11} />默认</Badge> : null}</div><div className="small muted" style={{ marginTop: 3 }}>{isKakaRow(m) ? (m.provider === 'doubao' ? '豆包' : ['deepseek', 'doubao'].includes(m.provider) ? 'DeepSeek' : '未绑定供应商') : (m.provider || '—')} · <span className="mono">{m.base_url || '未设置地址'}</span>{isKakaRow(m) ? <> · 实际调用 <span className="mono">{m.upstream_model || '未设置'}</span></> : null}</div></div> },
              { key: 'modality', title: '能力类型', render: (m) => <Badge tone={MODALITY_TONE[m.modality] || 'gray'}>{modalityLabel(m.modality)}</Badge> },
              { key: 'price', title: '计费方式', render: (m) => ['image', 'video', 'audio'].includes(m.modality) ? <div className="small"><b>{fmtNum(m.price_per_call)}</b> 积分 / 次</div> : <div className="small">输入 <b>{fmtNum(m.input_price)}</b> / 千 tokens<br />输出 <b>{fmtNum(m.output_price)}</b> / 千 tokens</div> },
              { key: 'currency', title: '结算币种', render: (m) => <span className="small muted">{m.currency || 'CNY'}</span> },
              { key: 'enabled', title: '状态', render: (m) => { if (isKakaRow(m)) { const st = modelStatus(m); return <Badge tone={st.tone} dot>{st.label}</Badge>; } return <StatusBadge status={m.enabled ? 'active' : 'disabled'} label={m.enabled ? '已启用' : '已停用'} />; } },
              { key: '__ops', title: '操作', width: 1, render: (m) => <div className="actions">
                <Switch checked={!!m.enabled} disabled={toggling === m.id} onChange={() => toggleModel(m)} />
                {!m.is_default ? <Button size="sm" variant="ghost" icon={BadgeCheck} onClick={() => setDefault(m)}>设为默认</Button> : null}
                <Button size="sm" variant="ghost" icon={Pencil} onClick={() => openModel(m)}>编辑</Button>
                <Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => removeModel(m)}>删除</Button>
              </div> },
            ]} />
            <div className="row wrap" style={{ gap: 8, marginTop: 12 }}><Button icon={Plus} onClick={() => openModel(null)}>添加模型</Button><span className="small muted">对话 / 代码 / 视觉模型按 Token 用量计费；生图 / 视频 / 配音模型按次计费；语音转文字按分钟积分独立计费。</span></div>
          </div>
        ) : (
          <div style={{ padding: '16px 18px 18px' }}>
            <h3 style={{ fontSize: 15, marginBottom: 12 }}><Settings2 size={16} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> 基础设置</h3>
            <div className="form-grid">
              <Field label="平台名称" hint="显示在登录页、浏览器标题与平台各处"><Input value={form.platformName} onChange={(e) => setForm((f) => ({ ...f, platformName: e.target.value }))} /></Field>
              <Field label="积分兑换比例" hint="1 元人民币可兑换多少积分（影响机构在线充值到账积分）"><Input type="number" value={form.points_per_yuan} onChange={(e) => setForm((f) => ({ ...f, points_per_yuan: e.target.value }))} /></Field>
              <Field label="区域积分预警阈值（%）" hint="区域用量达到额度的一定比例时在“区域预警”中提示"><Input type="number" value={form.region} onChange={(e) => setForm((f) => ({ ...f, region: e.target.value }))} /></Field>
              <Field label="席位使用率预警阈值（%）" hint="教师 / 学员账号接近席位上限时提示"><Input type="number" value={form.seat} onChange={(e) => setForm((f) => ({ ...f, seat: e.target.value }))} /></Field>
              <Field label="平台默认访问限流（次/分钟）" hint={'适用于课程访问、AI 请求、作品发布，严格 1–10000 整数。'+RATE_PRECEDENCE}><Input aria-label="平台默认限流" inputMode="numeric" disabled={saving||!settingsQ.data} value={form.rate??''} onChange={e=>setForm(f=>({...f,rate:e.target.value}))}/></Field>
              {rateDefaultInvalid?<div className="notice warn span2"><AlertTriangle size={15}/><span>原平台默认值配置异常，服务端采用安全默认 60 次/分钟。保存其它设置不会默默改动原值，请明确填写合规整数进行校正。</span></div>:null}
              <Field label="当前 AI 通道状态" hint="AI 通道由“AI 模型与计费单价”里的供应商配置控制"><Input value={`AI 通道：${provider?.active ? `${provider.label}（${provider.upstream_model}）` : 'kaka-local 本地演示'}`} disabled /></Field>
              <Field label="平台公告 / 登录页提示" className="span2"><Textarea rows={3} value={form.notice} onChange={(e) => setForm((f) => ({ ...f, notice: e.target.value }))} placeholder="展示给所有登录用户的平台提示" /></Field>
            </div>
            <SmsStatusPanel refreshNonce={smsRefresh}/>
            <CommercialChannelsPanel/>
            <div className="row wrap" style={{ gap: 10, marginTop: 16 }}>
              <Button icon={Save} onClick={saveSettings} loading={saving}>{saved ? '已保存 ✓' : '保存平台设置'}</Button>
              <span className="small muted">修改会立即写入平台设置表，对之后的新增计费与预警生效。</span>
            </div>
          </div>
        )}
      </div>

      <Modal open={!!mModal} title={mModal?.mode === 'create' ? '添加 AI 模型' : `编辑模型 · ${mModal?.model?.name || ''}`} onClose={() => setMModal(null)} width={720}
        footer={<><Button variant="outline" onClick={() => setMModal(null)}>取消</Button>{isKakaModal ? <Button variant="outline" icon={Activity} onClick={testSavedProvider} loading={mTesting} disabled={!activeProvider?.key_configured || mBusy || !!(mf.api_key || '').trim() || !!mf.clear_key}>测试已保存的连接</Button> : null}<Button icon={Save} onClick={saveModel} loading={mBusy} disabled={mTesting}>{mModal?.mode === 'create' ? '添加模型' : '保存配置'}</Button></>}>
        {mErr ? <div className="login-err">{mErr}</div> : null}
        <div className="stack" style={{ gap: 12 }}>
          <div className="form-grid">
            <Field label="模型名称（调用标识）" required><Input value={mf.name || ''} disabled={isKakaModal} onChange={(e) => setMf((f) => ({ ...f, name: e.target.value }))} placeholder="例如：kaka-chat-pro" /></Field>
            <Field label="能力类型" required><Select value={mf.modality || 'chat'} disabled={isKakaModal} onChange={(e) => setMf((f) => ({ ...f, modality: e.target.value }))} options={Object.entries(MODALITY_LABEL).map(([value, label]) => ({ value, label }))} /></Field>
            <Field label="供应商" hint={isKakaModal ? '只影响当前这一行；豆包图片、视频、音频分别按本行选择的上游模型调用，DeepSeek 用于对话。' : undefined}>
              {isKakaModal ? <Select aria-label="选择供应商" value={mf.provider || 'deepseek'} onChange={(e) => changeProvider(e.target.value)} options={mf.modality === 'chat' ? (provider?.provider_options || [{ value: 'deepseek', label: 'DeepSeek' }, { value: 'doubao', label: '豆包' }]) : [{ value: 'doubao', label: '豆包' }]} /> : <Input value={mf.provider || ''} onChange={(e) => setMf((f) => ({ ...f, provider: e.target.value }))} placeholder="例如：kaka / 自定义" />}
            </Field>
            <Field label="结算币种"><Input value={mf.currency || 'CNY'} onChange={(e) => setMf((f) => ({ ...f, currency: e.target.value }))} placeholder="CNY" /></Field>
            <Field label="上游地址 / Base URL" className="span2" hint={isKakaModal ? `${providerLabel} OpenAI-compatible 地址；保存后真实调用会发往该地址。` : '仅作引擎适配器路由说明，本地演示环境不会发起真实网络请求'}><Input value={mf.base_url || ''} onChange={(e) => setMf((f) => ({ ...f, base_url: e.target.value }))} placeholder={mf.provider === 'doubao' ? 'https://ark.cn-beijing.volces.com/api/v3' : isKakaModal ? 'https://api.deepseek.com' : 'mock://kaka-demo'} /></Field>
          </div>
          {isKakaModal ? (
            <div className="card kaka-provider-panel" style={{ background: '#f8fbff', border: '1px solid #dbe7ff', padding: 14, borderRadius: 14 }}>
              <div className="row between wrap" style={{ gap: 8, marginBottom: 4 }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}><Zap size={14} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> {providerLabel} 接入 <span className="small muted" style={{ fontWeight: 400 }}>· {mf.name} 这一个模型的真实配置</span></div>
                <Badge tone={mf.enabled && mf.upstream_model ? 'green' : activeProvider?.key_configured ? 'amber' : 'gray'} dot>{mf.enabled && mf.upstream_model ? '本行已启用' : activeProvider?.key_configured ? '已保存凭据 · 本行未启用' : '尚未填写 Key'}</Badge>
              </div>
              <div className="small muted" style={{ marginBottom: 10 }}>当前编辑 <span className="mono">{mf.name}</span>（{modalityLabel(mf.modality)}）。这里只检测并绑定这一行的实际调用模型；首次保存新 Key 时，服务端还会为其它尚未配置的 kaka 行按能力补齐真实模型，不覆盖已选好的模型。豆包图片、视频、音频和 DeepSeek/豆包对话都走真实上游接口；同一供应商的凭据由这些行共用。</div>
              <div className="form-grid">
                <Field label={`${providerLabel} API Key`} hint={activeProvider?.key_configured ? `已加密保存 ${activeProvider.key_hint || ''}；留空保持原 Key，输入新 Key 会替换并自动识别模型。` : `由你自行填写 ${providerLabel} API Key；输入后自动识别模型，保存后只显示末四位。`}>
                  <Input type="password" autoComplete="new-password" spellCheck={false} value={mf.api_key || ''} onChange={(e) => { const value = e.target.value; setDiscoverInfo(null); discoverySig.current = ''; setMf((f) => ({ ...f, api_key: value, clear_key: false })); }} placeholder={activeProvider?.key_configured ? `${activeProvider.key_hint || '已保存'}（留空不修改）` : '粘贴 API Key（仅用于识别，保存前不落库）'} disabled={!!mf.clear_key} />
                </Field>
                <Field label="自动获取模型" hint="输入 Key 后自动读取该供应商的 /models，不调用模型、不消耗推理额度。可随时重新识别。">
                  <Button variant="outline" icon={RefreshCw} loading={discovering} onClick={() => identifyModels({ manual: true })} disabled={mBusy || mTesting || mf.clear_key || (!(mf.api_key || '').trim() && !activeProvider?.key_configured)}>识别并填入模型</Button>
                </Field>
              </div>
              <div style={{ marginTop: 10 }}>
                {discoverInfo ? <div className={`notice ${discoverInfo.ok === false ? 'warn' : ''}`} role="status" style={{ margin: '0 0 10px', alignItems: 'flex-start', background: discoverInfo.ok === false ? '#fff5f5' : discoverInfo.pending ? '#f4f7ff' : '#effbf4', border: 'none' }}>{discoverInfo.ok === false ? <AlertTriangle size={15} /> : discoverInfo.pending ? <RefreshCw size={15} /> : <CheckCircle2 size={15} />}<span>{discoverInfo.message}</span></div> : <div className="small muted" style={{ marginBottom: 10 }}>填写 API Key 后自动读取 {providerLabel} 的 /models，并按当前行的能力筛选真实模型。</div>}
                <div className="row between wrap" style={{ gap: 8, marginBottom: 4 }}><b style={{ fontSize: 13 }}>{mf.name} · 实际调用模型</b><span className="small muted">{discovering ? '正在识别…' : `供应商目录共 ${(mf.model_catalog || []).length} 个模型`}</span></div>
                <div className="small muted" style={{ marginBottom: 4 }}>{mf.modality === 'chat' ? '对话模型用于桌面 Hermes 真实聊天与工具调用；思考/推理强度设置仅 DeepSeek 支持。' : mf.modality === 'image' ? '调用豆包图片生成接口 /images/generations，按本行配置的积分/次结算。' : mf.modality === 'video' ? '调用豆包异步视频任务 /contents/generations/tasks；提交时预扣，失败或过期退回，成功按本行积分/次结算。' : '调用豆包文生音频接口 /contents/generations；需选择账号实际开通的 SeedAudio 类模型，成功后按本行积分/次结算。'}</div>
                <div className="form-grid kaka-model-mapping" style={{ marginTop: 8 }}>
                  <Field label={`${mf.name} · 上游模型`} hint="自动识别后填入建议候选；保存前可手工换成本行同能力的其它真实模型。供应商未返回对应能力模型时不会编造模型名。">
                    <Select aria-label={`${mf.name} 模型映射`} value={mf.upstream_model || ''} onChange={(e) => setMf((f) => ({ ...f, upstream_model: e.target.value }))} options={modelOptions()} />
                  </Field>
                </div>
              </div>
              <div className="row wrap" style={{ gap: 22, marginTop: 10 }}>
                {mf.modality === 'chat' ? <label className="row" style={{ gap: 8 }}><Switch checked={!!mf.allow_demo_fallback} onChange={(v) => setMf((f) => ({ ...f, allow_demo_fallback: v }))} /><span className="small">允许桌面端手动切回 kaka-local 离线演示</span></label> : null}
                {activeProvider?.key_configured ? <label className="row" style={{ gap: 8 }}><Switch checked={!!mf.clear_key} disabled={!!(mf.api_key || '').trim()} onChange={(v) => setMf((f) => ({ ...f, clear_key: v, enabled: v ? false : f.enabled }))} /><span className="small" style={{ color: 'var(--red, #d64545)' }}>保存时清除已存的 {providerLabel} Key（并停用使用它的各行）</span></label> : null}
              </div>
              <div className="small muted" style={{ marginTop: 10 }}>API Key 只在服务端加密保存（<span className="mono">{activeProvider?.secret_storage || 'AES-256-GCM'}</span>）；桌面端通过登录令牌经云端代理调用，不会拿到供应商密钥。保存后再测试已保存的连接。</div>
              {activeProvider?.last_test_status && activeProvider.last_test_status !== 'untested' ? <div className="notice" style={{ marginTop: 10, marginBottom: 0, background: activeProvider.last_test_status === 'ok' ? '#effbf4' : '#fff5f5', border: 'none' }}>{activeProvider.last_test_status === 'ok' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}<span>{activeProvider.last_test_status === 'ok' ? '连接测试成功：' : '连接测试失败：'}{activeProvider.last_test_message || activeProvider.last_test_status}{activeProvider.last_tested_at ? `（${fmtTime(activeProvider.last_tested_at)}）` : ''}</span></div> : null}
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
                <label className="row" style={{ gap: 8 }}><Switch checked={!!mf.enabled} onChange={(v) => setMf((f) => ({ ...f, enabled: v, ...(isKakaModal && v ? { clear_key: false } : {}) }))} /><span className="small">{isKakaModal ? `启用 ${mf.name}（真实调用 ${providerLabel}）` : '启用该模型'}</span></label>
            <label className="row" style={{ gap: 8 }}><Switch checked={!!mf.is_default} onChange={(v) => setMf((f) => ({ ...f, is_default: v }))} /><span className="small">设为该能力类型的默认模型</span></label>
          </div>
          <div className="notice info" style={{ marginBottom: 0 }}><Info size={15} /><span>{isKakaModal ? `保存后 ${mf.name} 这个模型行会绑定 ${providerLabel} 的真实上游模型并立即按 ${modalityLabel(mf.modality)} 通道调用、按本行单价写入用量；API Key 加密保存在云端，桌面端和机构端不会拿到。首次保存某供应商的新 Key 时，其它尚未配置的 kaka 行会按能力自动补齐；你手动选过的模型不会被覆盖。清除供应商 Key 会停用共用它的模型，对话不可用时桌面端回到 kaka-local。` : '保存后，机构端 AI 调用将按此处的启用状态、默认设置与单价计费并写入用量记录。'}</span></div>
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
              <DataTable loading={q.loading} rows={rows} emptyText={records.length === 0 ? '还没有 AI 用量记录' : '没有符合条件的记录'} emptyDesc={records.length === 0 ? brandText('登录机构端账号（老师或学员），在课堂或课后向阿飞发起一次 AI 对话后，这里就会生成真实的扣费与用量记录。') : '调整筛选条件后再试。'} columns={[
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
  const toast=useToast(),confirm=useConfirm(),{user}=useAuth()||{};const [refundRefresh,setRefundRefresh]=useState(0);
  const q=useAsync(async()=>{const [o,u]=await Promise.all([api('/admin/recharge-orders?page_size=200'),api('/admin/users?page_size=200')]);return {orders:o.data||[],users:u.data||[]};},[]);
  const paymentQ=useAsync(async()=>parsePaymentStatus(await api('/admin/payment/status')),[]),payment=!paymentQ.loading&&!paymentQ.error?paymentQ.data:null;
  const {orgs,orgMap}=useOrgs(),[status,setStatus]=useState(''),[org,setOrg]=useState(''),[search,setSearch]=useState(''),[busyId,setBusyId]=useState(null),[busyKind,setBusyKind]=useState('');const active=useRef(true),lock=useRef(false);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const {orders,invalidCount}=listRechargeOrders(q.data?.orders||[]),userMap=useMemo(()=>Object.fromEntries((q.data?.users||[]).map(u=>[Number(u.id),u])),[q.data]);
  const stats=orders.reduce((m,o)=>{m.total++;if(o.status==='paid'){m.paid++;m.amount+=o.amount;m.points+=o.points;}if(o.status==='pending')m.pending++;return m;},{total:0,paid:0,pending:0,amount:0,points:0});
  const rows=orders.filter(o=>{if(status&&o.status!==status)return false;if(org&&String(o.org_id)!==String(org))return false;if(search.trim()){const k=search.trim().toLowerCase();return `${o.out_trade_no}${o.pay_method}${userMap[Number(o.user_id)]?.name||''}`.toLowerCase().includes(k);}return true;});
  async function run(o,kind){
    if(lock.current||(kind==='simulate'?!canMockSimulate(o,payment):o.channel!=='wechat'||!o.can_reconcile))return;lock.current=true;setBusyId(o.id);setBusyKind(kind);
    try{
      if(kind==='simulate'){const ok=await confirm({title:'确认本地模拟支付',okText:'确认模拟支付',message:`仅开发演示：模拟机构订单「${o.out_trade_no}」的积分入账（${fmtMoney(o.amount)}），不会真实收款或模拟任何微信 Native 真实订单。`});if(!ok||!active.current)return;}
      const r=await api(`/admin/recharge-orders/${o.id}/${kind==='simulate'?'pay-simulate':'reconcile'}`,{method:'POST',body:{}});if(!active.current)return;
      const next=parseRechargeOrder(r?.data?.order);if(next.id!==o.id||next.org_id!==o.org_id||next.amount_fen!==o.amount_fen||next.channel!==o.channel||next.out_trade_no!==o.out_trade_no)throw Error('返回订单不一致。');
      q.setData({...q.data,orders:(q.data?.orders||[]).map(row=>Number(row.id)===next.id?next:row)});
      if(verifiedCredit(next))toast.success(next.channel==='mock'?'模拟已入账（非真实支付）。':r.data.idempotent?'服务端已核验此前支付，不重复入账。':'服务端已核验真实支付及到账。');else toast.info('已查询服务端支付状态，未将点击视为支付成功。');
      await q.reload(true).catch(()=>{});
    }catch(e){if(active.current){toast.error(paymentError(e));await q.reload(true).catch(()=>{});}}finally{lock.current=false;if(active.current){setBusyId(null);setBusyKind('');}}
  }
  return <>
    <PageHeader title="在线充值" icon={Receipt} sub="查看各机构充值订单、支付来源及服务端核验状态。平台仅查询真实微信订单，不可模拟真实支付。" actions={<Button variant="outline" icon={RefreshCw} onClick={()=>{void q.reload().catch(()=>{});void paymentQ.reload().catch(()=>{});setRefundRefresh(v=>v+1);}}>刷新</Button>}/>
    <PaymentStatus status={payment} loading={paymentQ.loading} error={paymentQ.error} onRefresh={()=>paymentQ.reload().catch(()=>{})}/>
    <div className="grid g4 mb16"><StatCard label="充值订单总数" value={fmtNum(stats.total)} icon={Receipt} tone="purple" hint={`待支付 ${stats.pending} 笔 · 已支付 ${stats.paid} 笔`}/><StatCard label="累计充值记录" value={fmtMoney(stats.amount)} icon={CreditCard} tone="green" hint="已支付状态订单金额合计（含历史或演示）"/><StatCard label="累计到账积分" value={fmtNum(stats.points)} icon={Coins} tone="orange" hint="订单入账积分合计"/><StatCard label="待支付金额" value={fmtMoney(orders.filter(o=>o.status==='pending').reduce((s,o)=>s+o.amount,0))} icon={Clock} tone="amber" hint="必须由服务端核验订单状态"/></div>
    <div className="card pad-0"><div className="filter-bar" style={{display:'flex',flexWrap:'wrap',gap:10,alignItems:'center',padding:'14px 16px'}}><SearchBox value={search} onChange={setSearch} placeholder="搜索订单号、下单人…" width={230}/><Select value={status} onChange={e=>setStatus(e.target.value)} placeholder="全部状态" options={Object.entries(PAY_STATUS_LABEL).map(([value,label])=>({value,label}))} style={{width:'auto',minWidth:120}}/><Select value={org} onChange={e=>setOrg(e.target.value)} placeholder="全部机构" options={OrgSelectOptions(orgs)} style={{width:'auto',minWidth:160}}/><div className="spacer"/><span className="small muted">共 {rows.length} 笔订单</span></div>
    {q.loading&&!q.data?<Loading text="正在加载充值订单…"/>:q.error&&!q.data?<EmptyState icon={AlertTriangle} title="加载订单失败" desc="无法确认订单状态，请重试。" action={<Button onClick={()=>q.reload().catch(()=>{})}>重试</Button>}/>:<div style={{padding:'0 12px 14px'}}>{q.error&&<div className="notice warn">订单列表未确认最新状态，请刷新。</div>}{invalidCount>0&&<div className="notice warn">{invalidCount} 条订单数据未能核对，请联系部署人员。</div>}
      <DataTable rows={rows} emptyText={orders.length?'没有符合条件的订单':'还没有在线充值订单'} emptyDesc="调整筛选条件或由机构创建充值订单。" columns={[
        {key:'order',title:'订单号',render:o=><div><b className="mono small">{o.out_trade_no}</b><div className="small muted">订单 ID #{o.id}</div></div>},{key:'org',title:'机构',render:o=><span className="small">{orgMap?.[o.org_id]?.name||`机构 #${o.org_id}`}</span>},{key:'user',title:'下单人',render:o=><div className="small">{userMap[o.user_id]?.name||`用户 #${o.user_id}`}</div>},{key:'amount',title:'充值金额',align:'right',render:o=><b className="mono">{fmtMoney(o.amount)}</b>},{key:'points',title:'订单积分',align:'right',render:o=><span className="mono">{fmtNum(o.points)}</span>},{key:'channel',title:'支付来源',render:o=><span className="small">{channelLabel(o)}</span>},{key:'status',title:'核验状态',render:o=><OrderStatus order={o}/>},{key:'created_at',title:'创建 / 支付时间',render:o=><div className="small muted">{fmtTime(o.created_at)}<br/>{o.paid_at?`支付：${fmtTime(o.paid_at)}`:'—'}</div>},{key:'ops',title:'操作',width:1,render:o=>o.channel==='wechat'&&o.can_reconcile?<Button type="button" data-testid={`admin-wechat-reconcile-${o.id}`} size="sm" icon={RefreshCw} disabled={busyId!==null} loading={busyId===o.id&&busyKind==='reconcile'} onClick={()=>run(o,'reconcile')}>查询支付状态</Button>:canMockSimulate(o,payment)?<Button type="button" data-testid={`admin-recharge-simulate-${o.id}`} size="sm" disabled={busyId!==null} loading={busyId===o.id&&busyKind==='simulate'} onClick={()=>run(o,'simulate')}>模拟支付（仅开发）</Button>:<span className="small muted">—</span>},
      ]}/></div>}
    </div>
    <RefundPanel scope="admin" user={user} paymentStatus={payment} refreshNonce={refundRefresh} onChanged={r=>{if(!active.current)return;q.setData({...q.data,orders:(q.data?.orders||[]).map(o=>Number(o.id)===r.order_id?{...o,refund_id:r.id,refund_status:r.status,can_request_refund:false}:o)});void q.reload(true).catch(()=>{});}}/>
    <div className="notice info mt16"><Info size={15}/><span>微信 Native 订单仅依据服务端可信回调或查询核验入账，不以点击按钮判定支付成功。平台不展示机构的微信收款二维码。历史未核验订单不能模拟或强行关闭。</span></div>
  </>;
}
