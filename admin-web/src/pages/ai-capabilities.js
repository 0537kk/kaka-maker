// Use the logical ID, not the upstream model or modality, as the stable identity.
// Podcast and voice share the audio modality but have distinct grants and prices.
export const CAPABILITIES = [
  { name: 'kaka-chat', label: '对话', modality: 'chat', unit: '千 Token' },
  { name: 'kaka-image', label: '生成图片', modality: 'image', unit: '次', studentMedia: true },
  { name: 'kaka-video', label: '生成视频', modality: 'video', unit: '次' },
  { name: 'kaka-podcast', label: '生成播客', modality: 'audio', unit: '次' },
  { name: 'kaka-voice', label: '生成配音', modality: 'audio', unit: '次', studentMedia: true },
  { name: 'kaka-asr', label: '语音听写', modality: 'asr', unit: '分钟' },
  { name: 'kaka-realtime', label: '语音对话', modality: 'realtime', unit: '分钟' },
];
const slots = new Map(CAPABILITIES.map(c => [c.name, c]));
export const capabilityName = name => slots.get(name)?.label;
export const billingModality = row => row.model === 'kaka-podcast' ? 'podcast' : row.modality;
export const studentWarning = '修改图片或配音的绑定、启停状态、连接或价格会使学生媒体审核授权失效。请到「学生媒体审核」重新核实交付方式。';
export function protocolOf(p) {
  return p.protocol === 'ark' || p.provider === 'doubao' ? 'ark' : 'openai';
}
export function acceptsProvider(name, p) {
  if (!p) return false;
  if (name === 'kaka-chat') return true;
  if (name === 'kaka-realtime') return protocolOf(p) === 'openai' && p.provider !== 'deepseek';
  return name !== 'kaka-asr' && protocolOf(p) === 'ark';
}
export function keyStatus(p) {
  if (p.key_error) return '需更换密钥';
  if (!p.key_configured) return '未配置';
  return /^[•*]{4,12}[A-Za-z0-9._:-]{0,4}$/.test(p.key_hint) ? p.key_hint : '已加密保存';
}
export function impacts(p, models) {
  const bound = models.filter(m => m.provider === p.provider && (m.upstream_model || m.enabled)).map(m => m.name);
  return [...new Set([...bound, ...(p.related_models || [])])];
}
export function impactLabel(names) {
  const labels = names.map(capabilityName).filter(Boolean);
  if (names.length > labels.length) labels.push(`${names.length - labels.length} 个历史绑定`);
  return labels.join('、') || '暂无绑定';
}
export function readOptions(row) {
  try {
    const value = JSON.parse(row.options_json || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Keep malformed legacy settings intact until they can be verified. */ }
  return null;
}
export function fixedRows(models, providers, asr) {
  return CAPABILITIES.map(spec => {
    const isAsr = spec.modality === 'asr';
    const data = isAsr ? asr : models.find(m => m.name === spec.name && m.modality === spec.modality);
    const profile = isAsr ? asr : providers.find(p => p.provider === data?.provider);
    const row = { ...data, ...spec, profile, missing: !data, enabled: data?.enabled === true || data?.enabled === 1 };
    const configured = row.upstream_model && profile?.key_configured && !profile.key_error &&
      (isAsr ? asr.compatible_confirmed : acceptsProvider(row.name,profile) && profile.enabled);
    const priced = spec.modality === 'chat' ? [row.input_price, row.output_price].every(n => Number.isFinite(n) && n >= 0) :
      (isAsr ? row.price_per_minute : row.price_per_call) > 0;
    const ready = Boolean(configured && priced && (!isAsr || !row.enabled || asr.ready));
    const status = !data ? '未读取' : !row.upstream_model ? '待绑定' : !configured ? '检查连接' :
      !priced ? '待定价' : !ready ? '待修复' : row.enabled ? '已启用' : '已停用';
    return { ...row, ready, priced, status, providerName: isAsr ? asr?.provider_label : profile?.label };
  });
}

export function parsePrice(raw, allowFraction = false) {
  const value = typeof raw === 'number' ? raw : /^\d+(\.\d+)?$/.test(String(raw).trim()) ? Number(raw) : NaN;
  if (!((allowFraction ? value >= 0 : value > 0) && value <= 1000000 && (allowFraction || Number.isSafeInteger(value)))) {
    throw Error(allowFraction ? '单价须在 0 到 1,000,000 之间。' : '请填写 1–1,000,000 的整数。');
  }
  return value;
}
export function priceBody(row, draft) {
  if (row.name === 'kaka-chat') return {input_price:parsePrice(draft.input_price,true), output_price:parsePrice(draft.output_price,true)};
  if (row.name === 'kaka-asr') {
    if (!Number.isSafeInteger(row.revision) || row.revision < 1) throw Error('请先刷新语音听写配置。');
    return {price_per_minute:parsePrice(draft.price_per_minute), revision:row.revision};
  }
  return {price_per_call:parsePrice(draft.price_per_call)};
}
export function preview(row, draft) {
  const body = priceBody(row,draft);
  if (row.name === 'kaka-chat') return ['输入 1,000 + 输出 500 Token', Math.max(1, Math.ceil(body.input_price + body.output_price / 2))];
  if (row.unit === '分钟') return ['录音 30 秒', Math.ceil((body.price_per_minute ?? body.price_per_call) / 2)];
  return ['生成 1 次', body.price_per_call];
}
const numeric = (value,min,max,label,integer = true) => {
  const n = Number(value);
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n)) || n < min || n > max) {
    throw Error(`${label}须在 ${min}–${max} 之间${integer ? '，且为整数' : ''}。`);
  }
  return n;
};
export function modelOptions(name, draft) {
  const result = {};
  if (name === 'kaka-chat') {
    result.vision = draft.vision === true;
    if (draft.reasoning_effort) result.reasoning_effort = draft.reasoning_effort;
  }
  if (name === 'kaka-image' && draft.size?.trim()) result.size = draft.size.trim();
  if (name === 'kaka-video' && draft.duration !== '' && draft.duration != null) result.duration = numeric(draft.duration,2,15,'视频时长');
  if (name === 'kaka-podcast') {
    if (draft.speakers !== '' && draft.speakers != null) result.speakers = numeric(draft.speakers,1,2,'主播人数');
    if (draft.duration !== '' && draft.duration != null) result.duration = numeric(draft.duration,1,30,'播客时长');
  }
  if (['kaka-voice','kaka-realtime'].includes(name) && draft.voice?.trim()) result.voice = draft.voice.trim();
  if (name === 'kaka-voice' && draft.speed !== '' && draft.speed != null) result.speed = numeric(draft.speed,0.5,2,'语速',false);
  return result;
}
export function bindingBody(row, draft, provider) {
  if (!acceptsProvider(row.name,provider) || provider.provider !== draft.provider) throw Error('请选择支持该能力的供应商。');
  const upstream_model = draft.upstream_model.trim();
  if (!upstream_model) throw Error('请填写真实模型 ID。');
  if (draft.enabled && !row.priced) throw Error('启用前请先在「积分计费」设置单价。');
  if (draft.enabled && (!provider.key_configured || provider.key_error || !provider.enabled)) throw Error('请先配置并启用供应商连接。');
  return { provider:provider.provider, upstream_model, enabled:draft.enabled === true, options:modelOptions(row.name,draft.options) };
}
export function connectionBody(draft, previous, providers, related) {
  const provider = draft.provider.trim();
  if (!previous && !/^custom-[a-z0-9][a-z0-9-]{0,31}$/.test(provider)) throw Error('标识须以 custom- 开头，后接 1–32 位小写字母、数字或短横线，首位须为字母或数字。');
  if (!previous && providers.some(p => p.provider === provider)) throw Error('该供应商标识已存在。');
  const label = draft.label.trim(), base_url = draft.base_url.trim().replace(/\/+$/, '');
  if (!label) throw Error('请填写供应商名称。');
  let url;
  try { url = new URL(base_url); } catch { throw Error('请填写正确的 Base URL。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw Error('请填写不含账号、密码或查询参数的 HTTPS 基础地址。');
  const api_key = draft.api_key.trim(), clear = draft.clear_key === true;
  if (clear && (api_key || draft.enabled)) throw Error('清除密钥时必须停用连接。');
  if (api_key && !/^[\x21-\x7e]{8,256}$/.test(api_key)) throw Error('API Key 须为 8–256 个可见 ASCII 字符，不含空格。');
  if (!api_key && !clear && previous?.key_configured && previous.base_url.replace(/\/+$/, '') !== base_url) throw Error('更换地址时必须重新填写 API Key。');
  if (draft.enabled && !api_key && (!previous?.key_configured || previous.key_error)) throw Error('启用连接前请填写 API Key。');
  if ((related.length || clear) && !draft.confirmed) throw Error('请确认对已绑定模型和密钥的影响。');
  return { label, protocol:draft.protocol, base_url, enabled:draft.enabled === true, ...(api_key ? {api_key} : {}),
    ...(clear ? {clear_key:true} : {}), ...(draft.confirmed ? {confirm_shared_provider_change:true} : {}) };
}
