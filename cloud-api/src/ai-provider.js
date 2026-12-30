// 真实大模型供应商配置：DeepSeek 与豆包（火山方舟），统一 OpenAI 兼容接口。
//
// 安全约定：
// - 每个供应商的 API Key 独立加密保存（AES-256-GCM），仅在实际调用或使用已保存 Key 测试时解密。
// - 公开接口只返回状态、掩码、模型目录与建议映射，绝不返回密文或明文 Key。
// - 桌面端不拿供应商 Key：Hermes 请求经登录令牌保护的本机云端代理。
// - 模型发现使用“当前输入或同地址已保存的 Key”，不写入供应商配置或日志。
import crypto from 'node:crypto';
import {customProvider,approvedConnection} from './ai-connection-policy.js';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, rows, row, run, now, insertRow, parseJson, addPoints, tx } from './db.js';
import { HttpError } from './crud.js';
import {
  PROVIDER_DEFAULTS, PROVIDER_IDS, KNOWN_DEEPSEEK_MODELS, PROVIDER_MODEL_SLOTS,
  isValidProvider, isValidCatalogModelId, providerDefaults, normalizeCatalog, normalizeModelMapping,
  catalogFromUpstreamResponse, suggestModelMapping, chatModelCompatibility, visionModelCompatibility,
} from './ai-provider-catalog.js';

export const DEEPSEEK = 'deepseek';
export const DOUBAO = 'doubao';
export const LOCAL_MODEL_ID = 'kaka-local';
export const PROVIDER_LABEL = 'DeepSeek';
export const DEFAULT_BASE_URL = PROVIDER_DEFAULTS.deepseek.baseUrl;
const DEFAULT_MODEL = 'kaka-chat';
const DEFAULT_UPSTREAM_MODEL = 'deepseek-chat';
const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

export function providerLabel(provider) {
  return PROVIDER_DEFAULTS[provider]?.label || '供应商';
}

function bool(value) { return value === true || value === 1 || value === '1'; }
function storedCatalog(value) { return normalizeCatalog(parseJson(value, [])); }

/** 幂等迁移旧库并确保两个供应商各有独立配置行；不碰任何已保存的 Key。 */
export function ensureProvider(db,{createCode=true}={}) {
  const providerCols = rows(db, 'PRAGMA table_info(ai_providers)').map(c => c.name);
  if (providerCols.length && !providerCols.includes('upstream_model')) run(db, "ALTER TABLE ai_providers ADD COLUMN upstream_model TEXT DEFAULT 'deepseek-chat'");
  if (providerCols.length && !providerCols.includes('model_mapping_json')) run(db, "ALTER TABLE ai_providers ADD COLUMN model_mapping_json TEXT DEFAULT '{}'");
  const modelCols = rows(db, 'PRAGMA table_info(ai_models)').map(c => c.name);
  if (modelCols.length && !modelCols.includes('upstream_model')) run(db, 'ALTER TABLE ai_models ADD COLUMN upstream_model TEXT DEFAULT NULL');
  if(modelCols.length&&!modelCols.includes('code_compatibility_confirmed'))run(db,'ALTER TABLE ai_models ADD COLUMN code_compatibility_confirmed INTEGER DEFAULT 0');
  if(modelCols.length&&!modelCols.includes('vision_compatibility_confirmed'))run(db,'ALTER TABLE ai_models ADD COLUMN vision_compatibility_confirmed INTEGER DEFAULT 0');
  // 媒体接口是异步的：只记录上游任务与结算状态，不保存任何凭据或生成结果 URL。
  run(db, `CREATE TABLE IF NOT EXISTS ai_media_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER, provider TEXT, model_name TEXT, upstream_model TEXT,
    upstream_task_id TEXT UNIQUE, status TEXT DEFAULT 'submitted', points INTEGER DEFAULT 0, balance_points INTEGER, usage_id INTEGER,
    settled INTEGER DEFAULT 0, refunded INTEGER DEFAULT 0, result_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT
  )`);
  for (const id of PROVIDER_IDS) {
    const d = PROVIDER_DEFAULTS[id];
    run(db, `INSERT OR IGNORE INTO ai_providers
      (provider, api_key_enc, key_last4, base_url, default_model, upstream_model, enabled, allow_demo_fallback, available_models_json, model_mapping_json, updated_at)
      VALUES (?, NULL, NULL, ?, ?, ?, 0, 0, '[]', ?, ?)`, [id, d.baseUrl, DEFAULT_MODEL, d.defaultUpstream, id === DEEPSEEK ? '{}' : '{}', now()]);
  }
  // 编程创作入口独立于四个旧模型。仅禁用明确的旧出厂假模型，保留已绑定模型及价格。
  if(createCode)run(db,`INSERT OR IGNORE INTO ai_models(name,provider,base_url,modality,upstream_model,input_price,output_price,price_per_call,currency,enabled,is_default,created_at)
    VALUES ('kaka-code','deepseek',?,'code',NULL,2,3,0,'CNY',0,0,?)`,[DEFAULT_BASE_URL,now()]);
  run(db,`UPDATE ai_models SET provider='deepseek',base_url=?,enabled=0
    WHERE name='kaka-code' AND modality='code' AND provider='kaka' AND base_url='mock://kaka-demo' AND (upstream_model IS NULL OR upstream_model='')`,[DEFAULT_BASE_URL]);
  // 视觉理解是另一独立入口。仅迁移明确的旧出厂占位行，不猜真实模型。
  if(createCode)run(db,`INSERT OR IGNORE INTO ai_models(name,provider,base_url,modality,upstream_model,input_price,output_price,price_per_call,currency,enabled,is_default,created_at)
    VALUES ('kaka-vision','doubao',?,'vision',NULL,2,3,0,'CNY',0,0,?)`,[PROVIDER_DEFAULTS.doubao.baseUrl,now()]);
  run(db,`UPDATE ai_models SET provider='doubao',base_url=?,enabled=0
    WHERE name='kaka-vision' AND modality='vision' AND provider='kaka' AND base_url='mock://kaka-demo' AND (upstream_model IS NULL OR upstream_model='')`,[PROVIDER_DEFAULTS.doubao.baseUrl]);
  // 老种子里 kaka-chat 指向本地演示；只迁移仍为出厂默认的记录。
  run(db, "UPDATE ai_models SET provider = ?, base_url = ?, modality = 'chat' WHERE name = 'kaka-chat' AND provider = 'kaka' AND base_url = 'mock://kaka-demo'", [DEEPSEEK, DEFAULT_BASE_URL]);
  // 图片/视频/配音不再挂在本地 SVG/占位实现下。只把出厂 mock 记录迁到豆包待配置；
  // 不猜测真实模型名、不启用、不改 Key；由管理员在对应模型行识别并保存。
  run(db, `UPDATE ai_models SET provider = 'doubao', base_url = ?, upstream_model = NULL, enabled = 0
    WHERE name IN ('kaka-image','kaka-video','kaka-voice') AND provider = 'kaka' AND base_url = 'mock://kaka-demo'`,
  [PROVIDER_DEFAULTS.doubao.baseUrl]);
  // 首次增加 ai_models.upstream_model 时，从原 DeepSeek 配置回填对话槽的现有实际模型（含用户此前选的 flash）。
  run(db, `UPDATE ai_models SET upstream_model = (SELECT p.upstream_model FROM ai_providers p WHERE p.provider = ai_models.provider)
    WHERE name = 'kaka-chat' AND provider = 'deepseek' AND (upstream_model IS NULL OR upstream_model = '')`);
  return row(db, 'SELECT * FROM ai_providers WHERE provider = ?', [DEEPSEEK]);
}

function selectedProviderId(db) {
  ensureProvider(db);
  const picked = parseJson(row(db, "SELECT value_json FROM platform_settings WHERE key = 'ai.provider'")?.value_json, null);
  if (isValidProvider(picked) || customProvider(picked) && row(db,'SELECT 1 FROM ai_providers WHERE provider=?',[picked])) return picked;
  const legacyMode = parseJson(row(db, "SELECT value_json FROM platform_settings WHERE key = 'ai.mode'")?.value_json, null);
  return isValidProvider(legacyMode) ? legacyMode : DEEPSEEK;
}

function encryptionKey() {
  const fromEnv = process.env.KAKA_AI_ENC_KEY;
  if (fromEnv) return crypto.createHash('sha256').update(String(fromEnv), 'utf8').digest();
  const file = process.env.KAKA_AI_ENC_KEY_FILE || path.join(DATA_DIR, '.ai-secret.key');
  if (fs.existsSync(file)) {
    const buf = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    if (buf.length !== 32) throw new Error('密钥加密主密钥损坏，请恢复 .ai-secret.key 或重新填写供应商 API Key');
    return buf;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const buf = crypto.randomBytes(32);
  try { fs.writeFileSync(file, buf.toString('hex'), { mode: 0o600, flag: 'wx' }); return buf; } catch (e) {
    if (e && e.code === 'EEXIST') { const again = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex'); if (again.length === 32) return again; }
    throw e;
  }
}

export function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptSecret(encoded) {
  const parts = String(encoded || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('密钥密文格式不受支持');
  const iv = Buffer.from(parts[1], 'base64'); const tag = Buffer.from(parts[2], 'base64'); const ciphertext = Buffer.from(parts[3], 'base64');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('密钥密文损坏');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv); decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function normalizeBaseUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 300) throw new HttpError(400, '请填写有效的供应商 Base URL（例如 https://api.deepseek.com）', 'invalid_base_url');
  let u; try { u = new URL(raw); } catch { throw new HttpError(400, '供应商 Base URL 不是合法的网址', 'invalid_base_url'); }
  if (!['https:', 'http:'].includes(u.protocol)) throw new HttpError(400, '供应商 Base URL 只支持 http:// 或 https://', 'invalid_base_url');
  if (u.username || u.password) throw new HttpError(400, 'Base URL 不能包含账号或密码', 'invalid_base_url');
  if (u.search || u.hash) throw new HttpError(400, 'Base URL 不能包含查询参数或锚点', 'invalid_base_url');
  const normalized = raw.replace(/\/+$/, '');
  if (normalized.length > 280) throw new HttpError(400, '供应商 Base URL 过长', 'invalid_base_url');
  return normalized;
}

export function normalizeModelName(value) {
  const name = String(value ?? '').trim();
  if (!KEY_NAME.test(name)) throw new HttpError(400, '模型标识格式不正确（字母、数字、点、短横线、下划线或冒号）', 'invalid_model_name');
  return name;
}

export function validateApiKey(value) {
  const key = String(value ?? '').trim();
  if (key.length < 8 || key.length > 256 || !/^[\x21-\x7e]+$/.test(key)) throw new HttpError(400, 'API Key 格式不正确（应为 8–256 位可见字符，不能包含空格）', 'invalid_api_key');
  return key;
}

function safeKeyHint(last4) { return last4 ? `••••••••${last4}` : null; }

/** 服务端内部状态，含解密后的 API Key；绝不能直接序列化给客户端。 */
export function getProviderState(db, provider = selectedProviderId(db)) {
  ensureProvider(db);
  if (!isValidProvider(provider)&&!customProvider(provider)) throw new HttpError(400, '不支持的模型供应商', 'invalid_provider');
  const p = row(db, 'SELECT * FROM ai_providers WHERE provider = ?', [provider]);
  if (!p) throw new HttpError(400, '请先添加供应商连接', 'invalid_provider');
  const protocol=p.protocol || (provider===DOUBAO?'ark':'openai');
  let apiKey = null; let keyError = null;
  if (customProvider(provider)) {
    try { approvedConnection(normalizeBaseUrl(p.base_url),provider); }
    catch { return {...p,protocol,label:p.label,apiKey:null,keyError:'供应商地址不在允许名单中'}; }
  }
  if (p.api_key_enc) { try { apiKey = decryptSecret(p.api_key_enc); } catch (e) { keyError = e.message || '无法解密 API Key'; } }
  return { ...p, protocol, apiKey, keyError, label: p.label || providerLabel(provider) };
}

function mappingForProvider(p) {
  let mapping;
  try { mapping = normalizeModelMapping(parseJson(p.model_mapping_json, {})); } catch { mapping = normalizeModelMapping({}); }
  if (p.provider === DEEPSEEK && !mapping['kaka-chat']) mapping['kaka-chat'] = p.upstream_model || DEFAULT_UPSTREAM_MODEL;
  if (!mapping['kaka-chat'] && p.upstream_model) mapping['kaka-chat'] = p.upstream_model;
  return mapping;
}

function catalogForProvider(p) {
  const catalog = storedCatalog(p.available_models_json);
  const ids = new Set(catalog.map(m => m.id));
  if (p.provider === DEEPSEEK) {
    for (const id of KNOWN_DEEPSEEK_MODELS) if (!ids.has(id)) { catalog.push(normalizeCatalog([id])[0]); ids.add(id); }
  }
  const current = p.upstream_model;
  if (current && !ids.has(current) && isValidCatalogModelId(current)) catalog.push(normalizeCatalog([current])[0]);
  return catalog.filter(Boolean);
}

function chatModels(db, provider) {
  // 仅对话类模型参与桌面模型目录/真实聊天；生图、视频、语音槽即使已映射到同一供应商也不混入。
  return rows(db, "SELECT * FROM ai_models WHERE provider = ? AND modality = 'chat' AND name NOT IN ('kaka-code','kaka-vision','kaka-asr') ORDER BY is_default DESC, id ASC", [provider]);
}

function publicProfile(db, p) {
  const def = providerDefaults(p.provider); const models = chatModels(db, p.provider);
  const catalog = catalogForProvider(p); const mapping = mappingForProvider(p);
  const fetched = parseJson(p.available_models_json, []);
  const strings = Array.isArray(fetched) ? fetched.map(x => typeof x === 'string' ? x : x?.id).filter(Boolean) : [];
  const upstreamModel = mapping['kaka-chat'] || p.upstream_model || '';
  const hasUsableKey = Boolean(p.apiKey);
  const active = Boolean(p.enabled && hasUsableKey && upstreamModel && models.some(m => m.enabled && m.name === p.default_model));
  const available = [...new Set([
    ...(p.provider === DEEPSEEK ? KNOWN_DEEPSEEK_MODELS : []),
    ...(upstreamModel ? [upstreamModel] : []), ...models.map(m => m.name), ...strings, ...catalog.map(m => m.id),
  ])].filter(isValidCatalogModelId);
  return {
    provider: p.provider, label: p.label, configured: hasUsableKey,
    related_models: rows(db,"SELECT name FROM ai_models WHERE provider=? AND (enabled=1 OR COALESCE(upstream_model,'')<>'') ORDER BY id",[p.provider]).map(m=>m.name), enabled: Boolean(p.enabled), active,
    key_configured: hasUsableKey, key_hint: safeKeyHint(p.key_last4), key_error: p.keyError ? '已保存的 API Key 无法解密，请重新填写' : null,
    base_url: p.base_url || def.baseUrl, default_model: p.default_model || DEFAULT_MODEL, upstream_model: upstreamModel,
    allow_demo_fallback: Boolean(p.allow_demo_fallback), last_test_status: p.last_test_status || 'untested', last_test_message: p.last_test_message || null,
    last_tested_at: p.last_tested_at || null, updated_at: p.updated_at || null,
    models: models.map(m => ({ id: m.id, name: m.name, label: m.name, enabled: Boolean(m.enabled), is_default: Boolean(m.is_default), input_price: m.input_price, output_price: m.output_price, currency: m.currency })),
    available_models: available, model_catalog: catalog, model_mapping: mapping,
    mode: active ? p.provider : 'demo', secret_storage: 'AES-256-GCM（服务端加密）', protocol: p.protocol,
  };
}

/** 管理后台状态：当前供应商字段保留在顶层兼容旧客户端，同时给出每个供应商的独立公开配置。 */
export function publicProviderConfig(db) {
  ensureProvider(db);
  const selected = selectedProviderId(db);
  const ids = [...PROVIDER_IDS,...rows(db,"SELECT provider FROM ai_providers WHERE provider LIKE 'custom-%' ORDER BY provider").map(p=>p.provider).filter(customProvider)];
  const providers = ids.map(id => publicProfile(db, getProviderState(db, id)));
  const current = providers.find(p => p.provider === selected) || providers[0];
  return { ...current, selected_provider: selected, providers, provider_options: providers.map(p => ({ value: p.provider, label: p.label })), independent_models:publicIndependentModels(db) };
}

/** 保存一个供应商的配置，并把它设为当前选择；四个模型槽同步 provider/base_url 与各自映射。 */
export function saveProviderConfig(db, body = {}) {
  ensureProvider(db);
  const targetId = body.provider !== undefined ? String(body.provider).trim() : selectedProviderId(db);
  if (!isValidProvider(targetId)) throw new HttpError(400, '不支持的模型供应商，请选择 DeepSeek 或豆包', 'invalid_provider');
  const p = getProviderState(db, targetId); const def = providerDefaults(targetId);
  const baseUrl = body.base_url !== undefined ? normalizeBaseUrl(body.base_url) : normalizeBaseUrl(p.base_url || def.baseUrl);
  const defaultModel = body.default_model !== undefined ? normalizeModelName(body.default_model) : (p.default_model || DEFAULT_MODEL);

  if(['kaka-code','kaka-vision'].includes(defaultModel))throw new HttpError(400,'独立模型入口须单独配置，不能设为旧对话默认槽','invalid_model_name');
  let catalog = body.model_catalog !== undefined ? normalizeCatalog(body.model_catalog) : storedCatalog(p.available_models_json);
  let mapping;
  try { mapping = body.model_mapping !== undefined ? normalizeModelMapping(body.model_mapping) : mappingForProvider(p); }
  catch { throw new HttpError(400, '模型映射中包含不合法的模型标识', 'invalid_model_mapping'); }
  if (body.upstream_model !== undefined && String(body.upstream_model).trim() !== '') mapping['kaka-chat'] = normalizeModelName(body.upstream_model);
  const upstreamModel = mapping['kaka-chat'] || '';
  if (upstreamModel && isValidCatalogModelId(upstreamModel) && !catalog.some(m => m.id === upstreamModel)) catalog.push(normalizeCatalog([upstreamModel])[0]);
  catalog = catalog.filter(Boolean);

  let nextEnabled = p.enabled ? 1 : 0;
  if (body.enabled !== undefined) nextEnabled = bool(body.enabled) ? 1 : 0;
  let fallback = p.allow_demo_fallback ? 1 : 0;
  if (body.allow_demo_fallback !== undefined) fallback = bool(body.allow_demo_fallback) ? 1 : 0;

  let enc = p.api_key_enc || null; let last4 = p.key_last4 || null; let keyChanged = false;
  const baseChanged = baseUrl !== (p.base_url || def.baseUrl); const modelChanged = defaultModel !== p.default_model || upstreamModel !== (mappingForProvider(p)['kaka-chat'] || p.upstream_model || '');
  const newKeySupplied = body.api_key !== undefined && body.api_key !== null && String(body.api_key).trim() !== '';
  if (body.clear_key === true && newKeySupplied) throw new HttpError(400, '不能同时填写新 API Key 并清除已保存的 Key', 'conflicting_key_action');
  if (body.clear_key === true) { enc = null; last4 = null; keyChanged = true; nextEnabled = 0; }
  if (newKeySupplied) { const key = validateApiKey(body.api_key); enc = encryptSecret(key); last4 = key.slice(-4); keyChanged = true; }
  if (body.clear_key !== true && body.enabled === undefined && keyChanged) nextEnabled = 1;
  if (nextEnabled && !enc) throw new HttpError(400, `启用 ${p.label} 真实模型前，请先填写 API Key`, 'api_key_required');
  if (nextEnabled && !upstreamModel) throw new HttpError(400, `启用 ${p.label} 前，请先填写 API Key 获取模型并选择 kaka-chat 的对话模型`, 'model_required');

  if(hasBoundIndependent(db,targetId)){
    if(baseChanged&&p.api_key_enc&&!newKeySupplied&&body.clear_key!==true)throw new HttpError(400,'更换共享供应商地址必须重新填写 API Key','api_key_required');
    if(baseChanged||(keyChanged&&(body.clear_key===true?Boolean(p.api_key_enc):String(body.api_key).trim()!==p.apiKey))||Boolean(nextEnabled)!==Boolean(p.enabled))requireSharedConfirmation(body);
  }
  const resetTest = keyChanged || baseChanged || modelChanged;
  const stamp = now();
  tx(db, () => {
    let target = row(db, 'SELECT * FROM ai_models WHERE name = ?', [defaultModel]);
    if (!target) {
      const basePrice = row(db, "SELECT * FROM ai_models WHERE name = 'kaka-chat'") || { input_price: 2, output_price: 6 };
      insertRow(db, 'ai_models', { name: defaultModel, provider: targetId, base_url: baseUrl, modality: 'chat', upstream_model: upstreamModel || null, input_price: Number(basePrice.input_price) || 2, output_price: Number(basePrice.output_price) || 6, price_per_call: 0, currency: 'CNY', enabled: 1, is_default: 0, created_at: stamp });
      target = row(db, 'SELECT * FROM ai_models WHERE name = ?', [defaultModel]);
    }
    run(db, "UPDATE ai_models SET provider = ?, base_url = ?, modality = 'chat', upstream_model = ?, enabled = ? WHERE id = ?", [targetId, baseUrl, upstreamModel || null, nextEnabled, target.id]);
    if(baseChanged&&hasBoundIndependent(db,targetId))run(db,"UPDATE ai_models SET base_url=? WHERE name IN ('kaka-code','kaka-vision') AND provider=?",[baseUrl,targetId]);
    for (const slot of PROVIDER_MODEL_SLOTS) {
      const modelId = mapping[slot.name] || null;
      run(db, 'UPDATE ai_models SET provider = ?, base_url = ?, upstream_model = ? WHERE name = ?', [targetId, baseUrl, modelId, slot.name]);
    }
    if (defaultModel !== 'kaka-chat') run(db, 'UPDATE ai_models SET enabled = ? WHERE id = ?', [nextEnabled, target.id]);
    run(db, `UPDATE ai_providers SET api_key_enc = ?, key_last4 = ?, base_url = ?, default_model = ?, upstream_model = ?, enabled = ?, allow_demo_fallback = ?,
      available_models_json = ?, model_mapping_json = ?, last_test_status = ?, last_test_message = ?, last_tested_at = ?, updated_at = ? WHERE provider = ?`, [
      enc, last4, baseUrl, defaultModel, upstreamModel || null, nextEnabled, fallback, JSON.stringify(catalog), JSON.stringify(mapping),
      resetTest ? 'untested' : (p.last_test_status || 'untested'), resetTest ? null : (p.last_test_message || null), resetTest ? null : (p.last_tested_at || null), stamp, targetId,
    ]);
    const active = Boolean(nextEnabled && enc && upstreamModel);
    run(db, `INSERT INTO platform_settings (key, value_json, updated_at) VALUES ('ai.mode', ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`, [JSON.stringify(active ? targetId : 'demo'), stamp]);
    run(db, `INSERT INTO platform_settings (key, value_json, updated_at) VALUES ('ai.provider', ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`, [JSON.stringify(targetId), stamp]);
  });
  return publicProviderConfig(db);
}

/** 每个控制台模型行各自可配置供应商、真实上游模型与启用状态；共享供应商凭据独立加密保存。 */
export function saveModelBinding(db, body = {}) {
  ensureProvider(db);
  const id = Number(body.id); const name = String(body.name || '').trim();
  const target = Number.isFinite(id) && id > 0 ? row(db, 'SELECT * FROM ai_models WHERE id = ?', [id]) : (name ? row(db, 'SELECT * FROM ai_models WHERE name = ?', [name]) : null);
  if (!target) throw new HttpError(404, '要配置的模型不存在', 'model_not_found');
  if(['kaka-code','kaka-vision'].includes(target.name))return saveIndependentBinding(db,target,body);
  if (!['chat', 'image', 'video', 'audio'].includes(target.modality)) throw new HttpError(400, '不支持的模型类型', 'invalid_modality');
  const targetId = String(body.provider ?? target.provider ?? '').trim();
  if (!isValidProvider(targetId)) throw new HttpError(400, '请选择 DeepSeek 或豆包', 'invalid_provider');
  if (targetId === DEEPSEEK && target.modality !== 'chat') throw new HttpError(400, 'DeepSeek 当前仅支持对话模型；图片、视频、配音请选择豆包', 'unsupported_provider_modality');

  const p = getProviderState(db, targetId); const def = providerDefaults(targetId);
  const baseUrl = body.base_url !== undefined && String(body.base_url).trim() !== '' ? normalizeBaseUrl(body.base_url) : normalizeBaseUrl(p.base_url || def.baseUrl);
  const upstreamModel = body.upstream_model !== undefined ? String(body.upstream_model).trim() : String(target.upstream_model || '').trim();
  if (!isValidCatalogModelId(upstreamModel)) throw new HttpError(400, '请填写 API Key 并识别/选择真实模型，或手动选择该行对应的模型', 'model_required');
  const nextEnabled = body.enabled === undefined ? 1 : (bool(body.enabled) ? 1 : 0);
  if (nextEnabled && !p.apiKey && !(body.api_key && String(body.api_key).trim())) throw new HttpError(400, `启用 ${p.label} 真实模型前，请先填写该供应商的 API Key`, 'api_key_required');

  const suppliedKey = body.api_key !== undefined && body.api_key !== null && String(body.api_key).trim() !== '';
  const clearKey = body.clear_key === true;
  if (suppliedKey && clearKey) throw new HttpError(400, '不能同时填写新 API Key 并清除已保存的 Key', 'conflicting_key_action');
  if (suppliedKey) validateApiKey(body.api_key);
  if(hasBoundIndependent(db,targetId)){
    const changedBase=baseUrl!==normalizeBaseUrl(p.base_url||def.baseUrl);
    if(changedBase&&p.api_key_enc&&!suppliedKey&&!clearKey)throw new HttpError(400,'更换共享供应商地址必须重新填写 API Key','api_key_required');
    if(changedBase||(suppliedKey&&String(body.api_key).trim()!==p.apiKey)||(clearKey&&Boolean(p.api_key_enc))||Boolean(p.enabled)!==!clearKey)requireSharedConfirmation(body);
  }
  let catalog = body.model_catalog !== undefined ? normalizeCatalog(body.model_catalog) : storedCatalog(p.available_models_json);
  if (!catalog.some(m => m.id === upstreamModel)) catalog.push(normalizeCatalog([upstreamModel])[0]);
  catalog = catalog.filter(Boolean);
  const suggestions = suggestModelMapping(catalog, targetId);
  const stamp = now(); const enc = clearKey ? null : (suppliedKey ? encryptSecret(validateApiKey(body.api_key)) : p.api_key_enc);
  const last4 = clearKey ? null : (suppliedKey ? validateApiKey(body.api_key).slice(-4) : p.key_last4);
  let mapping = mappingForProvider(p); mapping[target.name] = upstreamModel;
  const autoFilled = [];
  tx(db, () => {
    // Base URL 属于供应商连接（与 Key 一样按供应商共用）；修改后所有引用该供应商的行
    // 都指向同一个真实入口，避免界面展示旧地址而运行时使用新地址。
    run(db, 'UPDATE ai_models SET base_url = ? WHERE provider = ?', [baseUrl, targetId]);
    run(db, 'UPDATE ai_models SET provider = ?, base_url = ?, upstream_model = ?, enabled = ? WHERE id = ?', [targetId, baseUrl, upstreamModel, nextEnabled, target.id]);
    // 一次识别后，只补齐尚未绑定真实模型的同能力出厂行，不覆盖管理员已选定的其他模型。
    if (bool(body.auto_fill)) {
      for (const slot of PROVIDER_MODEL_SLOTS) {
        const candidate = suggestions[slot.name];
        if (!candidate || (targetId === DEEPSEEK && slot.capability !== 'chat')) continue;
        const other = row(db, 'SELECT * FROM ai_models WHERE name = ?', [slot.name]);
        if (!other || other.id === target.id) continue;
        const pending = (!other.upstream_model && (other.provider === 'doubao' || other.provider === 'kaka'))
          || (other.provider === 'kaka' && other.base_url === 'mock://kaka-demo');
        if (!pending) continue;
        run(db, 'UPDATE ai_models SET provider = ?, base_url = ?, upstream_model = ?, enabled = 1 WHERE id = ?', [targetId, baseUrl, candidate, other.id]);
        mapping[slot.name] = candidate; autoFilled.push({ name: other.name, upstream_model: candidate });
      }
    }
    // 旧版供应商摘要只作兼容展示，真实调用读取各自 ai_models 行的 provider/upstream_model。
    if (target.modality === 'chat') mapping['kaka-chat'] = upstreamModel;
    run(db, `UPDATE ai_providers SET api_key_enc = ?, key_last4 = ?, base_url = ?, enabled = ?, available_models_json = ?, model_mapping_json = ?, updated_at = ? WHERE provider = ?`,
      [enc, last4, baseUrl, clearKey ? 0 : 1, JSON.stringify(catalog), JSON.stringify(mapping), stamp, targetId]);
    if (clearKey) {
      run(db, 'UPDATE ai_models SET enabled = 0 WHERE provider = ?', [targetId]);
      if (selectedProviderId(db) === targetId) {
        run(db, "UPDATE platform_settings SET value_json = ?, updated_at = ? WHERE key = 'ai.mode'", [JSON.stringify('demo'), stamp]);
      }
    }
    const chat = row(db, "SELECT * FROM ai_models WHERE name = 'kaka-chat'");
    const chatReady = chat && Number(chat.enabled) === 1 && isValidProvider(chat.provider) && chat.upstream_model;
    if (chatReady && !clearKey && (target.modality === 'chat' || autoFilled.some(x => x.name === 'kaka-chat'))) {
      run(db, "UPDATE ai_providers SET upstream_model = ?, default_model = 'kaka-chat' WHERE provider = ?", [chat.upstream_model, chat.provider]);
      for (const [key, value] of [['ai.provider', chat.provider], ['ai.mode', chat.provider]]) {
        run(db, 'INSERT INTO platform_settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at', [key, JSON.stringify(value), stamp]);
      }
    }
  });
  const updated = row(db, 'SELECT * FROM ai_models WHERE id = ?', [target.id]);
  // Never return ciphertext or keys; this response is safe for the admin UI.
  return { model: { ...updated, enabled: Boolean(updated.enabled) }, auto_filled: autoFilled, config: publicProviderConfig(db) };
}


const CODE_SLOT='kaka-code';
const VISION_SLOT='kaka-vision';
const CODE_GATEWAY='/api/org/ai/hermes/models/kaka-code';
const codePrice=(value)=>{
  if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>1000000)throw new HttpError(400,'Token积分价格必须是0到1000000的有限数字','invalid_price');
  return value;
};
export function validateCodePrice(value){return codePrice(value);}
function hasBoundIndependent(db,provider){
  return Boolean(row(db,"SELECT id FROM ai_models WHERE ((name='kaka-code' AND modality='code') OR (name='kaka-vision' AND modality='vision')) AND provider=? AND upstream_model IS NOT NULL AND upstream_model<>''",[provider]));
}
function requireSharedConfirmation(body){
  if(body.confirm_shared_provider_change!==true)throw new HttpError(409,'修改此供应商的共享凭据、地址或启用状态将影响其他已绑定模型，请明确确认','shared_provider_change_requires_confirmation');
}
function publicIndependentModels(db){
  return [CODE_SLOT,VISION_SLOT].flatMap(name=>{
    const m=row(db,'SELECT * FROM ai_models WHERE name=?',[name]);
    if(!m)return [];
    const expected=name===VISION_SLOT?'vision':'code';
    const p=isValidProvider(m.provider)?getProviderState(db,m.provider):null;
    const ready=Boolean(p?.apiKey&&m.enabled&&m.modality===expected&&isValidCatalogModelId(m.upstream_model)&&validCodePrices(m)&&independentCompatibilityOK(m,p,expected));
    return [{id:m.id,name:m.name,modality:m.modality,provider:m.provider,base_url:p?.base_url||m.base_url,upstream_model:m.upstream_model||null,input_price:m.input_price,output_price:m.output_price,currency:m.currency,
      enabled:Boolean(m.enabled),ready,code_compatibility_confirmed:Boolean(m.code_compatibility_confirmed),vision_compatibility_confirmed:Boolean(m.vision_compatibility_confirmed),
      key_configured:Boolean(p?.apiKey),provider_enabled:Boolean(p?.enabled),key_error:p?.keyError?'已保存的 API Key 无法解密，请重新填写':null,key_hint:safeKeyHint(p?.key_last4)}];
  });
}
function independentCompatibilityOK(m,p,kind){
  const candidate=storedCatalog(p?.available_models_json).find(x=>x.id===m.upstream_model)||{id:m.upstream_model};
  const compat=kind==='vision'?visionModelCompatibility(candidate):chatModelCompatibility(candidate);
  return compat==='compatible'||compat==='unknown'&&Number(m[kind+'_compatibility_confirmed'])===1;
}
function validCodePrices(m){
  return [m.input_price,m.output_price].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1000000);
}
function independentRuntime(db,name,kind){
  ensureProvider(db);
  const m=row(db,"SELECT * FROM ai_models WHERE name=? AND modality=?",[name,kind]);
  if(!m||!m.enabled||!isValidProvider(m.provider)||!isValidCatalogModelId(m.upstream_model)||!validCodePrices(m))return {active:false,reason:'model_not_configured'};
  const p=getProviderState(db,m.provider);
  // Provider enabled historically controls the old chat/media paths. A separately
  // enabled code row may use the shared Key while those legacy paths remain off.
  if(!p.apiKey||p.keyError||!independentCompatibilityOK(m,p,kind))return {active:false,reason:'provider_not_configured'};
  const baseUrl=normalizeBaseUrl(p.base_url||providerDefaults(p.provider).baseUrl);
  // Consent pin: do not expose the Key or address. It changes even when an admin
  // changes the endpoint, credentials, model or price without changing the slot name.
  const bindingVersion=crypto.createHash('sha256').update(JSON.stringify([m.id,m.name,p.provider,baseUrl,p.api_key_enc,m.upstream_model,m.input_price,m.output_price])).digest('hex');
  return {active:true,provider:p.provider,label:p.label,apiKey:p.apiKey,baseUrl,upstreamModel:m.upstream_model,defaultModel:m.name,modelRow:m,models:[m],allowDemoFallback:false,bindingVersion};
}
export function getNamedRuntime(db,name){
  return name===CODE_SLOT?independentRuntime(db,name,'code'):{active:false,reason:'unknown_model'};
}
export function getVisionRuntime(db){
  // Legacy accounts can still use their old binding until the administrator
  // explicitly configures the image-input policy of the chat capability.
  const opts=parseJson(row(db,"SELECT options_json FROM ai_models WHERE name='kaka-chat'")?.options_json,{});
  if(!Object.hasOwn(opts,'vision'))return independentRuntime(db,VISION_SLOT,'vision');
  return opts.vision===true?getKnowledgeAnswerRuntime(db,DEFAULT_MODEL):{active:false};
}
/** RAG answers are one-shot and only use the explicitly available real chat/code slots. */
export function getKnowledgeAnswerRuntime(db,slot){
  if(slot===CODE_SLOT)return getNamedRuntime(db,slot);
  if(slot!=='kaka-chat')return {active:false};
  const rt=getActiveRuntime(db);
  if(!rt.active)return {active:false};
  const m=rt.models.find(x=>x.name===slot);
  if(!m||m.modality!=='chat'||!validCodePrices(m))return {active:false};
  const p=getProviderState(db,rt.provider),actual=m.upstream_model||p.upstream_model||providerDefaults(rt.provider)?.defaultUpstream;
  if(!isValidCatalogModelId(actual))return {active:false};
  const baseUrl=normalizeBaseUrl(rt.baseUrl);
  const bindingVersion=crypto.createHash('sha256').update(JSON.stringify([m.id,m.name,p.provider,baseUrl,p.api_key_enc,actual,m.input_price,m.output_price])).digest('hex');
  return {...rt,upstreamModel:actual,modelRow:m,bindingVersion};
}
function knowledgeModelsForClient(db){
  return ['kaka-chat','kaka-code'].flatMap(id=>{
    const rt=getKnowledgeAnswerRuntime(db,id);
    return rt.active?[{id,provider:rt.provider,provider_label:rt.label,upstream_model:rt.upstreamModel,binding_version:rt.bindingVersion,
      answer_path:'/api/org/knowledge/answer',meeting_answer_path:'/api/org/knowledge/answer/meetings/:meetingId'}]:[];
  });
}

function visionModelForClient(db){
  const rt=getVisionRuntime(db);if(!rt.active)return null;
  return {id:rt.modelRow.name,modality:'vision',label:`${rt.modelRow.name} · ${rt.label} · ${rt.upstreamModel}`,provider:rt.provider,provider_label:rt.label,upstream_model:rt.upstreamModel,demo:false,binding_version:rt.bindingVersion,
    analyze_path:'/api/org/ai/vision-analyze',meeting_analyze_path:'/api/org/ai/vision-analyze/meetings/:meetingId',description:'图像理解入口 · 真实图像输入/文本输出兼容模型 · 仅提交明确确认的图片'};
}
function namedCodeModels(db){
  const rt=getNamedRuntime(db,CODE_SLOT);
  if(!rt.active)return [];
  const supportsThinking=rt.provider===DEEPSEEK&&modelSupportsThinking(rt.upstreamModel);
  return [{id:CODE_SLOT,modality:'code',label:`kaka-code · ${rt.label} · ${rt.upstreamModel}`,provider:rt.provider,provider_label:rt.label,upstream_model:rt.upstreamModel,demo:false,
    gateway_path:CODE_GATEWAY+'/v1',meeting_gateway_path:CODE_GATEWAY+'/meetings/:meetingId/v1',
    supports_thinking:supportsThinking,reasoning_efforts:supportsThinking?['minimal','low','medium','high','xhigh']:[],
    description:'编程创作入口 · 真实对话兼容模型 · 具体代码能力以实际验证为准'}];
}
/** Independent code row: explicit binding and activation only; never rewrites the legacy slots or global default. */
function saveIndependentBinding(db,target,body){
  const kind=target.name===VISION_SLOT?'vision':'code';
  const confirmField=kind==='vision'?'confirm_vision_compatible':'confirm_chat_compatible';
  const confirmedColumn=kind+'_compatibility_confirmed';
  if(body.clear_key===true)throw new HttpError(400,'供应商API Key为共享凭据，请在供应商配置中明确清除','shared_key_management_required');
  const targetId=String(body.provider??target.provider??'').trim();
  if(!isValidProvider(targetId))throw new HttpError(400,'请选择 DeepSeek 或豆包','invalid_provider');
  if(body.enabled!==undefined&&typeof body.enabled!=='boolean')throw new HttpError(400,'启用状态不合法','invalid_enabled');
  const p=getProviderState(db,targetId),def=providerDefaults(targetId);
  const oldUrl=normalizeBaseUrl(p.base_url||def.baseUrl);
  const baseUrl=body.base_url!==undefined&&String(body.base_url).trim()!==''?normalizeBaseUrl(body.base_url):oldUrl;
  const input=body.input_price===undefined?target.input_price:codePrice(body.input_price);
  const output=body.output_price===undefined?target.output_price:codePrice(body.output_price);
  if(!validCodePrices({input_price:input,output_price:output}))throw new HttpError(400,'请先设置有效的Token积分价格','invalid_price');
  const sameProvider=target.provider===targetId;
  const suppliedModel=body.upstream_model===undefined?'':String(body.upstream_model??'').trim();
  const upstreamModel=suppliedModel||(sameProvider?String(target.upstream_model||''):'');
  const sameBoundModel=sameProvider&&target.modality===kind&&Boolean(target.upstream_model)&&target.upstream_model===upstreamModel;
  const nextEnabled=body.enabled===undefined?sameBoundModel&&Number(target.enabled)===1:body.enabled;
  if(nextEnabled&&!upstreamModel||upstreamModel&&!isValidCatalogModelId(upstreamModel))throw new HttpError(400,kind==='vision'?'请选择真实图像输入/文本输出兼容模型':'请选择真实对话兼容模型','model_required');
  if(!upstreamModel&&target.upstream_model&&!sameProvider)throw new HttpError(400,'更换供应商须明确选择对应的真实模型','model_required');
  const suppliedKey=body.api_key!==undefined&&body.api_key!==null&&String(body.api_key).trim()!=='';
  const plain=suppliedKey?validateApiKey(body.api_key):null;
  if(nextEnabled&&!plain&&!p.apiKey)throw new HttpError(400,'启用独立模型入口前请配置供应商 API Key','api_key_required');
  const previousCatalog=storedCatalog(p.available_models_json);
  const candidateCatalog=body.model_catalog!==undefined?normalizeCatalog(body.model_catalog):[];
  const catalog=normalizeCatalog([...new Map([...previousCatalog,...candidateCatalog].map(x=>[x.id,x])).values()]);
  let confirmed=0;
  if(upstreamModel){
    const entry=catalog.find(x=>x.id===upstreamModel)||{id:upstreamModel};
    const compat=kind==='vision'?visionModelCompatibility(entry):chatModelCompatibility(entry);
    const existingChoice=sameProvider&&target.upstream_model===upstreamModel&&target.modality===kind;
    const previousConfirmation=existingChoice&&Number(target[confirmedColumn])===1;
    if(compat==='incompatible'&&(nextEnabled||!existingChoice))throw new HttpError(400,kind==='vision'?'该模型明确不支持图像输入、文本输出':'该模型不是可用的 Chat Completions 对话兼容模型','unsupported_model_capability');
    if(compat==='unknown'&&!previousConfirmation&&body[confirmField]!==true&&(nextEnabled||!existingChoice))throw new HttpError(400,kind==='vision'?'视觉能力未知，请确认支持 Chat Completions 图像输入和文本输出后再绑定':'该模型对话兼容能力未知，请确认支持 OpenAI Chat Completions 后再绑定',kind==='vision'?'vision_compatibility_confirmation_required':'chat_compatibility_confirmation_required');
    confirmed=compat==='compatible'||compat==='unknown'&&(previousConfirmation||body[confirmField]===true)?1:0;
    if(!catalog.some(x=>x.id===upstreamModel))catalog.push(normalizeCatalog([upstreamModel])[0]);
  }
  const keyChanged=Boolean(plain&&plain!==p.apiKey);
  const baseChanged=baseUrl!==oldUrl;
  if(baseChanged&&p.api_key_enc&&!suppliedKey)throw new HttpError(400,'更换供应商地址必须重新填写 API Key','api_key_required');
  // Do not turn on legacy chat/media merely to activate code. Also normalize an
  // inconsistent enabled-but-unusable provider before installing its first usable Key.
  const providerEnabled=Boolean(p.enabled)&&!(keyChanged&&!p.apiKey);
  const otherBound=Boolean(row(db,"SELECT id FROM ai_models WHERE id<>? AND provider=? AND upstream_model IS NOT NULL AND upstream_model<>'' LIMIT 1",[target.id,targetId]));
  if(otherBound&&(keyChanged||baseChanged||providerEnabled!==Boolean(p.enabled)))requireSharedConfirmation(body);
  const stamp=now(),enc=keyChanged?encryptSecret(plain):p.api_key_enc,last4=keyChanged?plain.slice(-4):p.key_last4;
  tx(db,()=>{
    // The shared provider is changed only after explicit confirmation; never change
    // the four original model bindings, prices or enabled bits as a side effect.
    if(baseChanged)run(db,'UPDATE ai_models SET base_url=? WHERE provider=?',[baseUrl,targetId]);
    run(db,`UPDATE ai_providers SET api_key_enc=?,key_last4=?,base_url=?,enabled=?,available_models_json=?,
      last_test_status=?,last_test_message=?,last_tested_at=?,updated_at=? WHERE provider=?`,
      [enc||null,last4||null,baseUrl,providerEnabled?1:0,JSON.stringify(catalog.filter(Boolean)),
       keyChanged||baseChanged?'untested':p.last_test_status||'untested',keyChanged||baseChanged?null:p.last_test_message||null,keyChanged||baseChanged?null:p.last_tested_at||null,stamp,targetId]);
    run(db,`UPDATE ai_models SET provider=?,base_url=?,upstream_model=?,modality=?,enabled=?,${confirmedColumn}=?,input_price=?,output_price=?,price_per_call=0,is_default=0 WHERE id=?`,
      [targetId,baseUrl,upstreamModel||null,kind,nextEnabled?1:0,confirmed,input,output,target.id]);
  });
  const updated=row(db,'SELECT * FROM ai_models WHERE id=?',[target.id]);
  return {model:{...updated,enabled:Boolean(updated.enabled)},auto_filled:[],config:publicProviderConfig(db)};
}

/** 内部媒体调用配置：按行取真实模型；Key 永不出云端。 */
export function getMediaRuntime(db, modelRow) {
  ensureProvider(db);
  if (!modelRow || !['image', 'video', 'audio'].includes(modelRow.modality)) throw new HttpError(503, '平台未配置真实媒体模型', 'model_not_configured');
  if ((!isValidProvider(modelRow.provider) && !customProvider(modelRow.provider)) || !modelRow.enabled || !modelRow.upstream_model) throw new HttpError(503, `${modelRow.name} 尚未绑定可用模型，请平台管理员检查供应商连接和模型 ID`, 'model_not_configured');
  const p = getProviderState(db, modelRow.provider); const def = providerDefaults(modelRow.provider);
  if (p.protocol !== 'ark') throw new HttpError(503, '此媒体生成功能需要方舟兼容连接', 'model_not_configured');
  if (!p.enabled || !p.apiKey || p.keyError) throw new HttpError(503, `${p.label} 凭据尚未就绪，请平台管理员检查 ${modelRow.name} 所在供应商的 API Key`, 'provider_not_configured');
  return { provider: p.provider, label: p.label, apiKey: p.apiKey, baseUrl: normalizeBaseUrl(p.base_url || def.baseUrl), upstreamModel: modelRow.upstream_model, modelRow };
}

export function upstreamUrl(baseUrl, suffix = '/chat/completions') { return `${String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')}${suffix}`; }

/** 短错误消息：先去除请求密钥与常见 Key 样式，再按供应商脱敏。 */
export function upstreamErrorMessage(status, rawText = '', secret = '', provider = DEEPSEEK) {
  let detail = '';
  try { const parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText; detail = parsed?.error?.message || parsed?.message || parsed?.error || ''; }
  catch { detail = typeof rawText === 'string' ? rawText : ''; }
  detail = String(detail || '').replace(/[\u0000-\u001f\u007f]/g, ' ');
  if (secret) detail = detail.split(String(secret)).join('[redacted]');
  detail = detail.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').trim().slice(0, 180);
  const label = providerLabel(provider);
  if (status === 401 || status === 403) return `${label} 拒绝了当前 API Key，请平台管理员在管理后台检查密钥。`;
  if (status === 402) return `${label} 供应商账户余额不足，请平台管理员检查供应商账户。`;
  if (status === 429) return `${label} 请求过于频繁或额度受限，请稍后再试。`;
  if (status >= 500) return `${label} 服务暂时不可用，请稍后再试。`;
  return `${label} 拒绝了本次请求（HTTP ${status}）${detail ? `：${detail}` : ''}`;
}

function cleanError(error, secret, provider) {
  let msg = error?.name === 'TimeoutError' ? `连接 ${providerLabel(provider)} 超时，请检查服务器网络或 Base URL。` : String(error?.message || '连接失败');
  if (secret) msg = msg.split(secret).join('[redacted]');
  return msg.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 240);
}

async function fetchModels(baseUrl, apiKey, provider) {
  const res = await fetch(upstreamUrl(baseUrl, '/models'), { redirect:'error', headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  if (!res.ok) throw new Error(upstreamErrorMessage(res.status, text, apiKey, provider));
  let json; try { json = JSON.parse(text); } catch { throw new Error(`${providerLabel(provider)} 返回的模型列表不是合法 JSON`); }
  const catalog = catalogFromUpstreamResponse(json);
  return { catalog, models: catalog.map(m => m.id) };
}

/** 获取可选择的模型名单但不保存任何设置。空 Key 仅可复用“同供应商且同一 Base URL”的已存 Key。 */
export async function discoverProviderModels(db, body = {}) {
  ensureProvider(db);
  const targetId = body.provider !== undefined ? String(body.provider).trim() : selectedProviderId(db);
  const p = getProviderState(db, targetId); const def = providerDefaults(targetId);
  const baseUrl = body.base_url !== undefined && String(body.base_url).trim() !== '' ? normalizeBaseUrl(body.base_url) : normalizeBaseUrl(p.base_url || def.baseUrl);
  if(customProvider(targetId))approvedConnection(baseUrl,targetId);
  let apiKey; let keySource = 'request';
  if (body.api_key !== undefined && body.api_key !== null && String(body.api_key).trim() !== '') apiKey = validateApiKey(body.api_key);
  else {
    if (!p.apiKey) throw new HttpError(400, `请先填写 ${p.label} API Key`, 'api_key_required');
    if (baseUrl !== normalizeBaseUrl(p.base_url || def.baseUrl)) throw new HttpError(400, '修改 Base URL 后需要重新填写 API Key 才能获取模型', 'api_key_required');
    apiKey = p.apiKey; keySource = 'saved';
  }
  const started = Date.now();
  try {
    const fetched = await fetchModels(baseUrl, apiKey, targetId);
    return { ok: true, provider: targetId, label: p.label, models: fetched.models, model_catalog: fetched.catalog, model_mapping: suggestModelMapping(fetched.catalog, targetId), key_source: keySource, latency_ms: Date.now() - started, message: fetched.models.length ? `已获取 ${fetched.models.length} 个模型，请确认映射后保存配置` : '连接成功，但供应商未返回可用模型' };
  } catch (e) {
    return { ok: false, provider: targetId, label: p.label, models: [], model_catalog: [], model_mapping: {}, latency_ms: Date.now() - started, message: cleanError(e, apiKey, targetId) };
  }
}

/** 管理端连通性测试：使用已保存配置 GET {base_url}/models，并更新该供应商的模型目录和测试状态。 */
export async function testProviderConnection(db, provider = selectedProviderId(db)) {
  ensureProvider(db);
  if (!isValidProvider(provider)&&!customProvider(provider)) throw new HttpError(400, '不支持的模型供应商', 'invalid_provider');
  const p = getProviderState(db, provider); const def = providerDefaults(provider);
  if (!p.apiKey) throw new HttpError(400, '请先填写并保存 API Key', 'api_key_required');
  const baseUrl = normalizeBaseUrl(p.base_url || def.baseUrl); const started = Date.now(); let result;
  try {
    const fetched = await fetchModels(baseUrl, p.apiKey, provider);
    const pNow = getProviderState(db, provider);
    const previous = storedCatalog(pNow.available_models_json); const byId = new Map(previous.map(m => [m.id, m]));
    for (const m of fetched.catalog) byId.set(m.id, m);
    const catalog = [...byId.values()];
    const merged = [...new Set([...(pNow.upstream_model ? [pNow.upstream_model] : []), ...catalog.map(m => m.id)])];
    run(db, "UPDATE ai_providers SET available_models_json = ?, last_test_status = 'ok', last_test_message = ?, last_tested_at = ?, updated_at = ? WHERE provider = ?", [JSON.stringify(catalog), `连接成功，发现 ${fetched.catalog.length} 个模型`, now(), now(), provider]);
    result = { ok: true, provider, latency_ms: Date.now() - started, models: merged, model_catalog: catalog, message: `连接成功，发现 ${fetched.catalog.length} 个可用模型` };
  } catch (e) {
    const msg = cleanError(e, p.apiKey, provider);
    run(db, "UPDATE ai_providers SET last_test_status = 'error', last_test_message = ?, last_tested_at = ?, updated_at = ? WHERE provider = ?", [msg, now(), now(), provider]);
    result = { ok: false, provider, latency_ms: Date.now() - started, models: [], message: msg };
  }
  return { ...result, config: publicProviderConfig(db) };
}

/** 给桌面端的安全运行时配置：仅模型选项与代理路径，不下发 Key 或供应商 Base URL。 */
export function runtimeConfigForClient(db) {
  ensureProvider(db);
  const provider = selectedProviderId(db); const p = getProviderState(db, provider); const def = providerDefaults(provider);
  const models = rows(db, "SELECT * FROM ai_models WHERE provider = ? AND modality = 'chat' AND name NOT IN ('kaka-code','kaka-vision','kaka-asr') AND enabled = 1 ORDER BY is_default DESC, id ASC", [provider]);
  const upstreamModelOf = (m) => m.upstream_model || p.upstream_model || def?.defaultUpstream || '';
  const active = Boolean(p.enabled && p.apiKey && models.some(m => upstreamModelOf(m)));
  const local = { id: LOCAL_MODEL_ID, label: 'kaka-local', provider: 'local', description: '本地离线演示模型（不联网、不消耗外部 API）', demo: true, supports_thinking: false, reasoning_efforts: [] };
  const namedModels=namedCodeModels(db),visionModel=visionModelForClient(db),knowledgeModels=knowledgeModelsForClient(db);
  if (!active) return { mode: 'demo', provider: 'local', default_model: LOCAL_MODEL_ID, models: [local], allow_demo_fallback: true, gateway_path: '/api/org/ai/hermes/v1', provider_configured: Boolean(p.apiKey), named_models:namedModels,vision_model:visionModel,knowledge_models:knowledgeModels };
  const chosen = models.find(m => m.name === p.default_model && upstreamModelOf(m)) ? p.default_model : models.find(m => upstreamModelOf(m)).name;
  const realModels = models.filter(m => upstreamModelOf(m)).map(m => {
    const um = upstreamModelOf(m); const supportsThinking = provider === DEEPSEEK && modelSupportsThinking(um);
    return { id: m.name, label: m.name === 'kaka-chat' ? `${p.label} · ${um}` : m.name, provider, provider_label: p.label, upstream_model: um,
      supports_thinking: supportsThinking, reasoning_efforts: supportsThinking ? ['minimal', 'low', 'medium', 'high', 'xhigh'] : [],
      description: `${p.label} 真实模型（${um}）· 云端代理转发`, demo: false };
  });
  const options = p.allow_demo_fallback ? [...realModels, local] : realModels;
  return { mode: provider, provider, provider_label: p.label, default_model: chosen, upstream_model: upstreamModelOf(models.find(m => m.name === chosen)), models: options, allow_demo_fallback: Boolean(p.allow_demo_fallback), gateway_path: '/api/org/ai/hermes/v1', provider_configured: true, named_models:namedModels,vision_model:visionModel,knowledge_models:knowledgeModels };
}

/** 真实对话代理内部使用：仅返回当前选择且可用的供应商及解密 Key，绝不交给客户端。 */
export function getActiveRuntime(db) {
  ensureProvider(db);
  const provider = selectedProviderId(db); const p = getProviderState(db, provider); const def = providerDefaults(provider);
  const models = rows(db, "SELECT * FROM ai_models WHERE provider = ? AND modality = 'chat' AND name NOT IN ('kaka-code','kaka-vision','kaka-asr') AND enabled = 1 ORDER BY is_default DESC, id ASC", [provider]);
  const usable = models.filter(m => m.upstream_model || p.upstream_model || def?.defaultUpstream);
  const active = Boolean(p.enabled && p.apiKey && usable.length);
  if (!active) return { active: false, reason: p.keyError || (!p.apiKey ? 'not_configured' : (!p.enabled ? 'disabled' : 'no_model')) };
  const target = usable.find(m => m.name === p.default_model) || usable[0];
  const upstreamModel = target.upstream_model || p.upstream_model || def?.defaultUpstream;
  return { active: true, provider, label: p.label, apiKey: p.apiKey, baseUrl: p.base_url || def.baseUrl, upstreamModel, defaultModel: target.name, models: usable, allowDemoFallback: Boolean(p.allow_demo_fallback) };
}

// 只有支持思考开关的 DeepSeek 模型收到这些字段；普通对话模型及其他供应商保持原请求。
export function modelSupportsThinking(model) {
  const name = String(model || '').trim().toLowerCase();
  return name === 'deepseek-flash' || name === 'deepseek-reasoner' || (name.startsWith('deepseek-v') && !name.startsWith('deepseek-v3'));
}

/** 把桌面端的思考/强度选项收敛到 DeepSeek 官方线协议；豆包及其他供应商剥离不走此协议。 */
export function normalizeThinkingOptions(body, upstreamModel, provider = DEEPSEEK) {
  const out = { ...body, model: upstreamModel };
  if (provider !== DEEPSEEK || !modelSupportsThinking(upstreamModel)) { delete out.thinking; delete out.reasoning_effort; return out; }
  const type = String(body?.thinking?.type || '').trim().toLowerCase(); const effort = String(body?.reasoning_effort || '').trim().toLowerCase();
  if (type === 'disabled' || effort === 'none') { out.thinking = { type: 'disabled' }; delete out.reasoning_effort; return out; }
  if (type === 'enabled' || effort) {
    out.thinking = { type: 'enabled' };
    const mapped = { minimal: 'low', min: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'max', max: 'max' }[effort];
    if (mapped) out.reasoning_effort = mapped; else delete out.reasoning_effort;
  }
  return out;
}

export function estimateTokens(text) { return Math.max(1, Math.ceil([...String(text ?? '')].length / 2)); }

export function calculatePoints(modelRow, inputTokens, outputTokens) {
  const ip = Number(modelRow?.input_price) || 0; const op = Number(modelRow?.output_price) || 0;
  return Math.max(1, Math.ceil((Math.max(0, Number(inputTokens) || 0) / 1000) * ip + (Math.max(0, Number(outputTokens) || 0) / 1000) * op));
}

/** 记录用量并扣减机构积分（单事务），与演示通道共用真实积分台账。 */
export function chargeChatUsage(db, { orgId, userId, meetingId = null, modelRow, inputTokens, outputTokens, source = 'deepseek', detail = {} }) {
  const input = Math.max(1, Math.round(Number(inputTokens) || 0)); const output = Math.max(0, Math.round(Number(outputTokens) || 0));
  const points = calculatePoints(modelRow, input, output); const supplier = detail.provider_label || providerLabel(source);
  return tx(db, () => {
    const balance = addPoints(db, orgId, { userId, kind: 'ai_usage', points: -points, note: `${supplier} · ${modelRow.name}（输入 ${input} / 输出 ${output} tokens）`, refType: 'ai_chat', refId: null });
    const id = insertRow(db, 'usage_records', { org_id: orgId, user_id: userId, meeting_id: meetingId ?? null, model: modelRow.name, modality: modelRow.name==='kaka-code'&&modelRow.modality==='code'?'code':modelRow.name==='kaka-vision'&&modelRow.modality==='vision'?'vision':'chat', input_tokens: input, output_tokens: output, points, upstream_cost: 0, source,
      detail: JSON.stringify({ ...detail, cost_basis: `平台积分；供应商账单以 ${supplier} 为准` }), created_at: now() });
    return { points, balance_points: balance, usage_id: id };
  });
}
