// 供应商模型发现与能力归类：只处理 /models 的公开元数据，不保存或记录 API Key。
// 火山方舟 / DeepSeek 的 /models 都可能缺少完整模态字段，因此同时使用官方元数据与常见命名约定。

export const PROVIDER_DEFAULTS = Object.freeze({
  deepseek: Object.freeze({ id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', defaultUpstream: 'deepseek-chat' }),
  doubao: Object.freeze({ id: 'doubao', label: '豆包', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', defaultUpstream: '' }),
});
export const PROVIDER_IDS = Object.freeze(Object.keys(PROVIDER_DEFAULTS));
export const KNOWN_DEEPSEEK_MODELS = Object.freeze(['deepseek-chat', 'deepseek-reasoner', 'deepseek-flash']);
export const MODEL_CAPABILITIES = Object.freeze(['chat', 'image', 'video', 'audio']);
export const PROVIDER_MODEL_SLOTS = Object.freeze([
  Object.freeze({ name: 'kaka-chat', label: 'kaka-chat · 对话', capability: 'chat' }),
  Object.freeze({ name: 'kaka-image', label: 'kaka-image · 生图', capability: 'image' }),
  Object.freeze({ name: 'kaka-video', label: 'kaka-video · 视频', capability: 'video' }),
  Object.freeze({ name: 'kaka-voice', label: 'kaka-voice · 配音', capability: 'audio' }),
]);

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const list = (value) => Array.isArray(value) ? value.map(v => String(v ?? '').toLowerCase()).filter(Boolean) : [];
const text = (value, max = 100) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

export function providerDefaults(provider) {
  return PROVIDER_DEFAULTS[provider] || null;
}

export function isValidProvider(provider) {
  return typeof provider === 'string' && PROVIDER_IDS.includes(provider);
}

export function isValidCatalogModelId(id) {
  return typeof id === 'string' && id.length <= 128 && MODEL_ID.test(id);
}

function outModalities(raw) {
  return [...new Set([
    ...list(raw?.output_modalities),
    ...list(raw?.modalities?.output_modalities),
    ...list(raw?.OutputModalities),
  ])];
}

/**
 * 归类的是“控制台能力槽”而不是宣称模型只能做一件事：
 * 生成图片/视频/音频的模型归入对应槽；只输出文本（含 VLM 输入）的模型可做对话。
 */
export function classifyModel(raw = {}) {
  const id = String(raw.id || raw.name || '').toLowerCase();
  const domain = [raw.domain, raw.Domain, raw.task_type, raw.taskType, raw.type].map(v => String(v || '').toLowerCase()).join(' ');
  const outputs = outModalities(raw);
  const hasOut = (...patterns) => outputs.some(v => patterns.some(p => v.includes(p)));
  const task = domain.replace(/[_-]+/g, ' ');

  if (hasOut('video') || /(^|\W)(t2v|i2v|video generation|text to video|image to video)(\W|$)/.test(task)) return 'video';
  if (hasOut('image', 'mask') || /(^|\W)(image generation|text to image|image editing)(\W|$)/.test(task)) return 'image';
  // 实时语音/omni 可能同时输出文本与音频；kaka-voice 需要音频输出，因此优先归入语音槽。
  if (hasOut('audio', 'speech') || /(^|\W)(tts|text to speech|speech synthesis|audio generation)(\W|$)/.test(task)) return 'audio';
  if (/(embedding|embed|rerank|moderation)/.test(id) || /(embedding|rerank|moderation)/.test(task)) return 'other';
  // Image input paired with a text response belongs in the chat selector.
  if (visionModelCompatibility(raw)==='compatible' || /(^|[-_/])image[-_](?:to[-_])?text($|[-_/])/.test(id)) return 'chat';
  if (/(seedream|seededit|image[-_]?gen|text[-_]?to[-_]?image|(^|[-_/])image(s)?($|[-_/])|dall.?e|flux|stable.?diffusion|kolors|imagen)/.test(id)) return 'image';
  if (/(seedance|video[-_]?gen|text[-_]?to[-_]?video|(^|[-_/])video(s)?($|[-_/])|sora|veo|kling|pixverse|runway)/.test(id)) return 'video';
  if (/(^|[-_/])(tts|voice|speech|audio|realtime)([-_/]|$)|doubao.*(audio|voice|tts)|cosyvoice|seed[-_]?audio/.test(id)) return 'audio';
  if (/(^|[-_/])(asr|embedding|embed|rerank|moderation)([-_/]|$)/.test(id)) return 'other';
  if (outputs.length && !hasOut('text', 'string') && !/(chat|reasoner|instruct|deepseek|doubao|glm|qwen)/.test(task)) return 'other';
  if (hasOut('text', 'string') || /(llm|vlm|chat|language|reasoning)/.test(task) || /(chat|reasoner|instruct|deepseek|doubao|seed|qwen|glm|moonshot|kimi|minimax|gpt|claude)/.test(id)) return 'chat';
  return 'other';
}

function normalizeModalities(raw) {
  const outputs = outModalities(raw);
  const inputs = [...new Set([
    ...list(raw?.input_modalities),
    ...list(raw?.modalities?.input_modalities),
    ...list(raw?.InputModalities),
  ])];
  return { inputs, outputs };
}

export function normalizeCatalogEntry(raw) {
  if (typeof raw === 'string') raw = { id: raw };
  if (!raw || typeof raw !== 'object') return null;
  const id = text(raw.id ?? raw.name, 128);
  if (!isValidCatalogModelId(id)) return null;
  const { inputs, outputs } = normalizeModalities(raw);
  const features = raw.features && typeof raw.features === 'object' ? raw.features : {};
  const created = Number(raw.created || raw.created_at || raw.CreatedAt || 0);
  return {
    id,
    name: text(raw.name || id, 128) || id,
    domain: text(raw.domain || raw.Domain || raw.task_type || '', 60),
    task_type: text(raw.task_type || raw.taskType || '', 60),
    input_modalities: inputs,
    output_modalities: outputs,
    capabilities: Array.isArray(raw.capabilities) ? raw.capabilities.slice(0, 12).map(v => list(v)[0]).filter(Boolean) : [],
    created: Number.isFinite(created) && created > 0 ? Math.round(created) : 0,
    feature_tags: Object.keys(features).filter(k => /^[A-Za-z0-9_.-]{1,40}$/.test(k) && features[k] !== null && features[k] !== undefined).slice(0, 16),
    capability: MODEL_CAPABILITIES.includes(raw.capability) ? raw.capability : classifyModel(raw),
    vision_compatibility: visionModelCompatibility(raw),
  };
}

/** 接受旧版字符串数组和新版对象数组，输出统一、去重后的白名单结构。 */
export function normalizeCatalog(value) {
  const source = Array.isArray(value) ? value : [];
  const out = []; const seen = new Set();
  for (const item of source.slice(0, 160)) {
    const normalized = normalizeCatalogEntry(item);
    if (!normalized || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    out.push(normalized);
  }
  return out;
}

export function catalogFromUpstreamResponse(payload) {
  const raw = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload?.models) ? payload.models : []);
  return normalizeCatalog(raw);
}

function preferred(model, provider) {
  const id = model.id.toLowerCase();
  if (provider === 'deepseek') return id.startsWith('deepseek');
  if (provider === 'doubao') return id.startsWith('doubao') || id.startsWith('seed');
  return true;
}

function pick(candidates, provider, scorer) {
  if (!candidates.length) return '';
  const owner = candidates.filter(m => preferred(m, provider));
  const pool = owner.length ? owner : candidates;
  return [...pool].sort((a, b) => scorer(b) - scorer(a) || b.created - a.created)[0].id;
}

/**
 * 为四个控制台能力槽建议上游模型。只给建议，最终由管理员保存；未返回对应能力的模型时保持空值，
 * 不把对话模型误填到生图/视频/语音，更不伪称这些调用已接通。
 */
export function suggestModelMapping(catalog, provider) {
  const entries = normalizeCatalog(catalog);
  const of = (capability) => entries.filter(m => m.capability === capability);
  const score = (m, bonuses) => {
    const id = m.id.toLowerCase();
    let n = preferred(m, provider) ? 1000 : 0;
    if (m.domain || m.output_modalities.length) n += 300;
    for (const [pattern, bonus] of bonuses) if (pattern.test(id)) n += bonus;
    return n;
  };
  const chat = pick(of('chat'), provider, m => score(m, [[/seed[-_.]?1|seed[-_.]?2/, 90], [/(pro|chat)/, 50], [/(lite|mini|flash|small)/, -25]]));
  const image = pick(of('image'), provider, m => score(m, [[/seedream/, 100], [/seededit/, 40], [/(pro|4[._-]?5|4[._-]?0|3[._-]?0)/, 30], [/(lite|mini)/, -15]]));
  const video = pick(of('video'), provider, m => score(m, [[/seedance/, 100], [/(pro|lite)/, 40], [/(fast|flash)/, 5]]));
  const audio = pick(of('audio'), provider, m => score(m, [[/(^|[-_/])tts([-_/]|$)/, 100], [/audio|voice/, 70], [/realtime/, 20], [/asr/, -150]]));
  return { 'kaka-chat': chat, 'kaka-image': image, 'kaka-video': video, 'kaka-voice': audio };
}

export function normalizeModelMapping(value) {
  const out = {};
  const obj = value && typeof value === 'object' ? value : {};
  for (const slot of PROVIDER_MODEL_SLOTS) {
    const raw = obj[slot.name];
    if (raw === undefined || raw === null || String(raw).trim() === '') { out[slot.name] = ''; continue; }
    const id = String(raw).trim();
    if (!isValidCatalogModelId(id)) throw new Error(`invalid_model_mapping:${slot.name}`);
    out[slot.name] = id;
  }
  return out;
}

/** Code is an application slot using Chat Completions, not an inferred coding-specialist capability. */
export function chatModelCompatibility(raw) {
  if(typeof raw==='string')raw={id:raw};
  const id=String(raw?.id||'').toLowerCase();
  const task=[raw?.domain,raw?.task_type,raw?.type].map(x=>String(x||'').toLowerCase()).join(' ');
  const out=outModalities(raw);
  const classified=classifyModel(raw||{});
  if(['image','video','audio'].includes(classified)||['image','video','audio'].includes(raw?.capability)
      ||/(embedding|embed|rerank|moderation|(^|[-_ /])asr([-_ /]|$))/i.test(id+' '+task)
      ||(out.length&&!out.some(x=>x==='text'||x==='string')))return 'incompatible';
  if(classified==='chat'||raw?.capability==='chat'||out.includes('text')||out.includes('string'))return 'compatible';
  return 'unknown';
}

/** Image-input/text-output evidence only. A model name is never evidence of vision support. */
export function visionModelCompatibility(raw){
  if(typeof raw==='string')raw={id:raw};
  const {inputs,outputs}=normalizeModalities(raw||{});
  const task=[raw?.domain,raw?.Domain,raw?.task_type,raw?.taskType,raw?.type].map(x=>String(x||'').toLowerCase().replace(/[_-]+/g,' ')).join(' ');
  const imageInputs=new Set(['image','images','image_url','image-url','image/png','image/jpeg','image/webp']);
  const textOutputs=new Set(['text','string','text/plain']);
  if(/(embedding|embed|rerank|moderation|speech synthesis|text to speech|(^|\W)asr(\W|$)|image generation|image editing|text to image|video generation|text to video|image to video|audio generation)/.test(task))return 'incompatible';
  if(inputs.length&&!inputs.some(x=>imageInputs.has(x)))return 'incompatible';
  if(outputs.length&&!outputs.every(x=>textOutputs.has(x)))return 'incompatible';
  return inputs.some(x=>imageInputs.has(x))&&outputs.length?'compatible':'unknown';
}
