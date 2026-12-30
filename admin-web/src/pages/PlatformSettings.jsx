import React, { useEffect, useState } from 'react';
import { AlertTriangle, ClipboardCheck, RefreshCw, Save, Settings2 } from 'lucide-react';
import { brand } from '../brand.js';
import { api } from '../api.js';
import { Button, EmptyState, Field, Input, Loading, PageHeader, Textarea, useToast } from '../components.jsx';
import { useAsync } from './OrgPages.jsx';
import { changedDefaultRate, RATE_PRECEDENCE, parseRateLimit } from './rate-limit-policy.js';
import SmsStatusPanel from './SmsStatusPanel.jsx';
import CommercialChannelsPanel from './CommercialChannelsPanel.jsx';
import StudentMediaPolicyPanel from './StudentMediaReviewPanel.jsx';

export function SuperStudentMediaPolicy() {
  return <>
    <PageHeader title="学生媒体审核" icon={ClipboardCheck} sub="学生使用图片生成或配音前，需单独核实交付方式。修改模型、连接或价格后请在此重新确认。" />
    <StudentMediaPolicyPanel />
  </>;
}

function percent(value) {
  if (String(value).trim() === '' || !Number.isFinite(Number(value)) || value < 0 || value > 100) {
    throw Error('预警阈值须在 0% 到 100% 之间。');
  }
  return Number(value) / 100;
}

export function SuperSettings() {
  const toast = useToast();
  const settings = useAsync(() => api('/admin/settings'), []);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const s = settings.data;
  const rate = s && Object.hasOwn(s,'access.rate_limit_default') ? s['access.rate_limit_default'] : 60;
  let invalidRate = false;
  try { parseRateLimit(rate); } catch { invalidRate = true; }
  useEffect(() => {
    if (s) setForm({
      name: s['platform.name'] ?? brand.product_name, notice: s['platform.notice'] ?? '', rate,
      region: Number(s['region.warning_ratio'] ?? 0.8) * 100,
      seat: Number(s['seat.warning_ratio'] ?? 0.9) * 100,
    });
  }, [s, rate]);
  function refresh() {
    setRefreshNonce(n => n + 1);
    settings.reload().catch(() => {});
  }
  function field(key) {
    return { value: form[key] ?? '', disabled: saving, onChange: e => {
      setSaved(false);
      setForm({ ...form, [key]: e.target.value });
    } };
  }
  async function save() {
    if (!form.name.trim()) return toast.error('平台名称不能为空');
    try {
      const changed = changedDefaultRate(form.rate, rate);
      const body = { settings: {
        'platform.name': form.name.trim(), 'platform.notice': form.notice,
        'region.warning_ratio': percent(form.region), 'seat.warning_ratio': percent(form.seat),
        ...(changed === null ? {} : { 'access.rate_limit_default': changed }),
      } };
      setSaving(true);
      await api('/admin/settings', { method: 'PUT', body });
      await settings.reload(true);
      setSaved(true);
      toast.success('平台设置已保存');
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  }
  return <>
    <PageHeader title="平台运营设置" icon={Settings2} sub="管理平台名称、公告、预警阈值与访问限流，核对短信和支付通道。"
      actions={<Button variant="outline" icon={RefreshCw} onClick={refresh} disabled={settings.loading || saving}>刷新</Button>} />
    <section className="card stack">
      {settings.error ? <EmptyState icon={AlertTriangle} title="平台设置读取失败" desc={settings.error.message} action={<Button onClick={refresh}>重试</Button>} /> :
        !form || settings.loading ? <Loading /> : <>
          <div className="form-grid">
            <Field label="平台名称" required><Input aria-label="平台名称" {...field('name')} /></Field>
            <Field label="平台默认访问限流（次/分钟）" hint={'适用于课程访问、AI 请求、作品发布，填写 1–10000 的整数。'+RATE_PRECEDENCE}>
              <Input aria-label="平台默认限流" inputMode="numeric" {...field('rate')} />
            </Field>
            {invalidRate && <div className="notice warn span2">原限流配置异常，服务端采用默认值 60 次/分钟。保存其他设置会保留原值。</div>}
            <Field label="区域席位预警阈值（%）" hint="用于区域预警页的席位使用率统计"><Input aria-label="区域席位预警阈值" type="number" min={0} max={100} {...field('region')} /></Field>
            <Field label="席位使用率预警阈值（%）" hint="教师或学员账号接近席位上限时提示"><Input aria-label="席位使用率预警阈值" type="number" min={0} max={100} {...field('seat')} /></Field>
            <Field label="平台公告 / 登录页提示" className="span2"><Textarea aria-label="平台公告" rows={3} {...field('notice')} /></Field>
          </div>
          <div><Button icon={Save} onClick={save} loading={saving}>{saved ? '已保存 ✓' : '保存平台设置'}</Button></div>
        </>}
    </section>
    <SmsStatusPanel refreshNonce={refreshNonce} />
    <CommercialChannelsPanel />
  </>;
}
