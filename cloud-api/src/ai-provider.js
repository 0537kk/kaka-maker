// 真实大模型供应商配置与通用工具（DeepSeek，OpenAI Chat Completions 兼容）。
//
// 安全约定：
// - API Key 仅在服务端加密保存（AES-256-GCM），解密只发生在发起上游请求的那一刻。
// - 任何公开接口只返回“是否已配置 / 末四位提示 / 状态”，绝不返回密文或明文 Key。
// - 桌面端不直接拿到供应商 Key：Hermes 的模型请求经过受登录令牌保护的本机云端代理。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, rows, row, run, now, insertRow, parseJson, addPoints, tx } from './db.js';
import { HttpError } from './crud.js';

export const DEEPSEEK = 'deepseek';
export const LOCAL_MODEL_ID = 'kaka-local';
export const PROVIDER_LABEL = 'DeepSeek';
export const DEFAULT_BASE_URL = 'https://api.deepseek.com';
// 控制台里的对外计费模型仍叫 kaka-chat；它现在由 DeepSeek 真实模型提供能力。
// 真正发给 DeepSeek 的模型名保存在 upstream_model（默认 deepseek-chat），二者刻意分离。
const DEFAULT_MODEL = 'kaka-chat';
const DEFAULT_UPSTREAM_MODEL = 'deepseek-chat';
const KNOWN_UPSTREAM_MODELS = ['deepseek-chat', 'deepseek-reasoner'];
const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

export function ensureProvider(db) {
  // 兼容在 upstream_model 字段加入前已经打开过的数据库（幂等，不碰已有 Key）。
  const cols = rows(db, 'PRAGMA table_info(ai_providers)').map(c => c.name);
  if (cols.length && !cols.includes('upstream_model')) run(db, "ALTER TABLE ai_providers ADD COLUMN upstream_model TEXT DEFAULT 'deepseek-chat'");
  run(db, `INSERT OR IGNORE INTO ai_providers
    (provider, api_key_enc, key_last4, base_url, default_model, upstream_model, enabled, allow_demo_fallback, available_models_json, updated_at)
    VALUES (?, NULL, NULL, ?, ?, ?, 0, 0, '[]', ?)`, [DEEPSEEK, DEFAULT_BASE_URL, DEFAULT_MODEL, DEFAULT_UPSTREAM_MODEL, now()]);
  // 老版本种子里的 kaka-chat 是离线演示模型；升级后统一归到 DeepSeek 通道。
  // 只迁移仍是出厂演示配置的记录，不覆盖管理员自定义的供应商或地址。
  run(db, "UPDATE ai_models SET provider = ?, base_url = ?, modality = 'chat' WHERE name = 'kaka-chat' AND provider = 'kaka' AND base_url = 'mock://kaka-demo'", [DEEPSEEK, DEFAULT_BASE_URL]);
  return row(db, 'SELECT * FROM ai_providers WHERE provider = ?', [DEEPSEEK]);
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
  try {
    fs.writeFileSync(file, buf.toString('hex'), { mode: 0o600, flag: 'wx' });
    return buf;
  } catch (e) {
    if (e && e.code === 'EEXIST') {
      const again = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
      if (again.length === 32) return again;
    }
    throw e;
  }
}

export function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptSecret(encoded) {
  const parts = String(encoded || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('密钥密文格式不受支持');
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('密钥密文损坏');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function normalizeBaseUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 300) throw new HttpError(400, '请填写有效的供应商 Base URL（例如 https://api.deepseek.com）', 'invalid_base_url');
  let u;
  try { u = new URL(raw); } catch { throw new HttpError(400, '供应商 Base URL 不是合法的网址', 'invalid_base_url'); }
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
  if (key.length < 8 || key.length > 256 || !/^[\x21-\x7e]+$/.test(key)) {
    throw new HttpError(400, 'API Key 格式不正确（应为 8–256 位可见字符，不能包含空格）', 'invalid_api_key');
  }
  return key;
}

function safeKeyHint(last4) { return last4 ? `••••••••${last4}` : null; }

/** 供服务端内部使用，包含解密后的 API Key；绝不能直接序列化给客户端。 */
export function getProviderState(db) {
  const p = ensureProvider(db);
  let apiKey = null; let keyError = null;
  if (p.api_key_enc) {
    try { apiKey = decryptSecret(p.api_key_enc); } catch (e) { keyError = e.message || '无法解密 API Key'; }
  }
  return { ...p, apiKey, keyError };
}

function deepseekModels(db) {
  return rows(db, "SELECT * FROM ai_models WHERE provider = ? ORDER BY is_default DESC, id ASC", [DEEPSEEK]);
}

/** 管理后台可见的供应商状态：仅元数据与末四位提示，不含 Key/密文。 */
export function publicProviderConfig(db) {
  const p = getProviderState(db);
  const models = deepseekModels(db);
  const fetched = parseJson(p.available_models_json, []);
  const available = [...new Set([...models.map(m => m.name), ...(Array.isArray(fetched) ? fetched : [])])];
  const hasUsableKey = Boolean(p.apiKey);
  const active = Boolean(p.enabled && hasUsableKey && models.some(m => m.enabled && m.name === p.default_model));
  const upstreamModel = p.upstream_model || DEFAULT_UPSTREAM_MODEL;
  return {
    provider: DEEPSEEK, label: PROVIDER_LABEL,
    configured: hasUsableKey, enabled: Boolean(p.enabled), active,
    key_configured: hasUsableKey, key_hint: safeKeyHint(p.key_last4),
    key_error: p.keyError ? '已保存的 API Key 无法解密，请重新填写' : null,
    base_url: p.base_url || DEFAULT_BASE_URL,
    default_model: p.default_model || DEFAULT_MODEL,
    upstream_model: upstreamModel,
    allow_demo_fallback: Boolean(p.allow_demo_fallback),
    last_test_status: p.last_test_status || 'untested',
    last_test_message: p.last_test_message || null,
    last_tested_at: p.last_tested_at || null,
    updated_at: p.updated_at || null,
    models: models.map(m => ({ id: m.id, name: m.name, label: m.name, enabled: Boolean(m.enabled), is_default: Boolean(m.is_default), input_price: m.input_price, output_price: m.output_price, currency: m.currency })),
    available_models: [...new Set([...KNOWN_UPSTREAM_MODELS, ...available.filter(id => !models.some(m => m.name === id))])],
    mode: active ? 'deepseek' : 'demo',
    secret_storage: 'AES-256-GCM（服务端加密）',
    protocol: 'OpenAI Chat Completions 兼容',
  };
}

/** 保存管理后台的 DeepSeek 配置。api_key 留空表示不修改；clear_key=true 显式清除。 */
export function saveProviderConfig(db, body = {}) {
  const p = ensureProvider(db);
  const baseUrl = body.base_url !== undefined ? normalizeBaseUrl(body.base_url) : p.base_url;
  const defaultModel = body.default_model !== undefined ? normalizeModelName(body.default_model) : (p.default_model || DEFAULT_MODEL);
  const upstreamModel = body.upstream_model !== undefined ? normalizeModelName(body.upstream_model) : (p.upstream_model || DEFAULT_UPSTREAM_MODEL);
  let nextEnabled = p.enabled ? 1 : 0;
  if (body.enabled !== undefined) nextEnabled = (body.enabled === true || body.enabled === 1 || body.enabled === '1') ? 1 : 0;
  let fallback = p.allow_demo_fallback ? 1 : 0;
  if (body.allow_demo_fallback !== undefined) fallback = (body.allow_demo_fallback === true || body.allow_demo_fallback === 1 || body.allow_demo_fallback === '1') ? 1 : 0;

  let enc = p.api_key_enc || null; let last4 = p.key_last4 || null;
  let keyChanged = false; let baseChanged = baseUrl !== p.base_url; let modelChanged = defaultModel !== p.default_model || upstreamModel !== (p.upstream_model || DEFAULT_UPSTREAM_MODEL);
  if (body.clear_key === true) { enc = null; last4 = null; keyChanged = true; nextEnabled = 0; }
  if (body.api_key !== undefined && body.api_key !== null && String(body.api_key).trim() !== '') {
    const key = validateApiKey(body.api_key);
    enc = encryptSecret(key); last4 = key.slice(-4); keyChanged = true;
  }
  if (body.clear_key !== true && body.enabled === undefined && keyChanged) nextEnabled = 1;
  if (nextEnabled && !enc) throw new HttpError(400, '启用 DeepSeek 真实模型前，请先填写 API Key', 'api_key_required');

  // 把 kaka-chat 这个控制台模型从旧 kaka 模拟供应商迁移为 DeepSeek；也允许管理员新增其他别名。
  let target = row(db, 'SELECT * FROM ai_models WHERE provider = ? AND name = ?', [DEEPSEEK, defaultModel]);
  if (!target) {
    const existing = row(db, 'SELECT * FROM ai_models WHERE name = ?', [defaultModel]);
    if (existing) {
      run(db, "UPDATE ai_models SET provider = ?, base_url = ?, modality = 'chat' WHERE id = ?", [DEEPSEEK, baseUrl, existing.id]);
      target = row(db, 'SELECT * FROM ai_models WHERE id = ?', [existing.id]);
    } else {
      const basePrice = row(db, "SELECT * FROM ai_models WHERE name = 'kaka-chat'") || { input_price: 2, output_price: 6 };
      insertRow(db, 'ai_models', { name: defaultModel, provider: DEEPSEEK, base_url: baseUrl, modality: 'chat', input_price: Number(basePrice.input_price) || 2, output_price: Number(basePrice.output_price) || 6, price_per_call: 0, currency: 'CNY', enabled: 1, is_default: 0, created_at: now() });
      target = row(db, 'SELECT * FROM ai_models WHERE provider = ? AND name = ?', [DEEPSEEK, defaultModel]);
    }
  }
  // kaka-chat 的启停与 DeepSeek 配置保持一致，避免后台显示停用但模型目录仍标记可用。
  run(db, 'UPDATE ai_models SET enabled = ? WHERE id = ?', [nextEnabled, target.id]);
  run(db, "UPDATE ai_models SET base_url = ? WHERE provider = 'deepseek'", [baseUrl]);

  const resetTest = keyChanged || baseChanged || modelChanged;
  run(db, `UPDATE ai_providers SET api_key_enc = ?, key_last4 = ?, base_url = ?, default_model = ?, upstream_model = ?,
    enabled = ?, allow_demo_fallback = ?, last_test_status = ?, last_test_message = ?, last_tested_at = ?, updated_at = ?
    WHERE provider = ?`, [
    enc, last4, baseUrl, defaultModel, upstreamModel, nextEnabled, fallback,
    resetTest ? 'untested' : (p.last_test_status || 'untested'), resetTest ? null : (p.last_test_message || null), resetTest ? null : (p.last_tested_at || null), now(), DEEPSEEK,
  ]);
  const active = Boolean(nextEnabled && enc);
  run(db, `INSERT INTO platform_settings (key, value_json, updated_at) VALUES ('ai.mode', ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`, [JSON.stringify(active ? 'deepseek' : 'demo'), now()]);
  return publicProviderConfig(db);
}

export function upstreamUrl(baseUrl, suffix = '/chat/completions') {
  return `${String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')}${suffix}`;
}

/** 把上游错误转为可展示的短消息，绝不包含请求头或 API Key。 */
export function upstreamErrorMessage(status, rawText = '', secret = '') {
  let detail = '';
  try {
    const parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
    detail = parsed?.error?.message || parsed?.message || parsed?.error || '';
  } catch { detail = typeof rawText === 'string' ? rawText : ''; }
  detail = String(detail || '').replace(/[\u0000-\u001f\u007f]/g, ' ');
  if (secret) detail = detail.split(String(secret)).join('[redacted]');
  detail = detail.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').trim().slice(0, 180);
  if (status === 401 || status === 403) return 'DeepSeek 拒绝了当前 API Key，请平台管理员在管理后台检查密钥。';
  if (status === 402) return 'DeepSeek 供应商账户余额不足，请平台管理员检查供应商账户。';
  if (status === 429) return 'DeepSeek 请求过于频繁或额度受限，请稍后再试。';
  if (status >= 500) return 'DeepSeek 服务暂时不可用，请稍后再试。';
  return `DeepSeek 拒绝了本次请求（HTTP ${status}）${detail ? `：${detail}` : ''}`;
}

/** 管理端连通性测试：GET {base_url}/models。返回结果并记录测试状态（不保存 Key）。 */
export async function testProviderConnection(db) {
  const p = getProviderState(db);
  if (!p.apiKey) throw new HttpError(400, '请先填写并保存 API Key', 'api_key_required');
  const started = Date.now();
  let result;
  try {
    const res = await fetch(upstreamUrl(p.base_url, '/models'), { headers: { Authorization: `Bearer ${p.apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    if (!res.ok) throw new Error(upstreamErrorMessage(res.status, text, p.apiKey));
    const json = JSON.parse(text);
    const fetched = (json?.data || []).map(m => String(m?.id || '')).filter(Boolean).filter(id => KEY_NAME.test(id)).slice(0, 60);
    // 保留本地已配置的模型，同时记录供应商返回的模型列表供下拉选择。
    const pNow = getProviderState(db);
    const merged = [...new Set([...(pNow.upstream_model ? [pNow.upstream_model] : []), ...KNOWN_UPSTREAM_MODELS, ...fetched])];
    run(db, "UPDATE ai_providers SET available_models_json = ?, last_test_status = 'ok', last_test_message = ?, last_tested_at = ?, updated_at = ? WHERE provider = ?", [JSON.stringify(merged), `连接成功，发现 ${fetched.length} 个模型`, now(), now(), DEEPSEEK]);
    result = { ok: true, latency_ms: Date.now() - started, models: merged, message: `连接成功，发现 ${fetched.length} 个可用模型` };
  } catch (e) {
    let msg = e?.name === 'TimeoutError' ? '连接 DeepSeek 超时，请检查服务器网络或 Base URL。' : String(e?.message || '连接失败');
    if (p.apiKey) msg = msg.split(p.apiKey).join('[redacted]');
    msg = msg.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 240);
    run(db, "UPDATE ai_providers SET last_test_status = 'error', last_test_message = ?, last_tested_at = ?, updated_at = ? WHERE provider = ?", [msg, now(), now(), DEEPSEEK]);
    result = { ok: false, latency_ms: Date.now() - started, models: [], message: msg };
  }
  return { ...result, config: publicProviderConfig(db) };
}

/** 给桌面端的安全运行时配置：只给模型选项与代理地址，不下发 Key 或上游地址。 */
export function runtimeConfigForClient(db) {
  const p = getProviderState(db);
  const models = rows(db, "SELECT * FROM ai_models WHERE provider = 'deepseek' AND enabled = 1 ORDER BY is_default DESC, id ASC");
  const active = Boolean(p.enabled && p.apiKey && models.length);
  const local = { id: LOCAL_MODEL_ID, label: 'kaka-local', provider: 'local', description: '本地离线演示模型（不联网、不消耗外部 API）', demo: true };
  if (!active) return { mode: 'demo', provider: 'local', default_model: LOCAL_MODEL_ID, models: [local], allow_demo_fallback: true, gateway_path: '/api/org/ai/hermes/v1', provider_configured: Boolean(p.apiKey) };
  const chosen = models.find(m => m.name === p.default_model) ? p.default_model : models[0].name;
  const upstreamModel = p.upstream_model || DEFAULT_UPSTREAM_MODEL;
  const realModels = models.map(m => ({ id: m.name, label: m.name === 'kaka-chat' ? `DeepSeek · ${upstreamModel}` : m.name, provider: DEEPSEEK, upstream_model: upstreamModel, description: `DeepSeek 真实模型（${upstreamModel}）· 云端代理转发`, demo: false }));
  const options = p.allow_demo_fallback ? [...realModels, local] : realModels;
  return { mode: 'deepseek', provider: DEEPSEEK, default_model: chosen, upstream_model: upstreamModel, models: options, allow_demo_fallback: Boolean(p.allow_demo_fallback), gateway_path: '/api/org/ai/hermes/v1', provider_configured: true };
}

/** 代理 / 真实对话接口内部使用：返回解密后的 Key 与可用模型。 */
export function getActiveRuntime(db) {
  const p = getProviderState(db);
  const models = rows(db, "SELECT * FROM ai_models WHERE provider = 'deepseek' AND enabled = 1 ORDER BY is_default DESC, id ASC");
  const active = Boolean(p.enabled && p.apiKey && models.length);
  if (!active) return { active: false, reason: p.keyError || (!p.apiKey ? 'not_configured' : (!p.enabled ? 'disabled' : 'no_model')) };
  const target = models.find(m => m.name === p.default_model) || models[0];
  return { active: true, provider: DEEPSEEK, apiKey: p.apiKey, baseUrl: p.base_url || DEFAULT_BASE_URL, upstreamModel: p.upstream_model || DEFAULT_UPSTREAM_MODEL, defaultModel: target.name, models, allowDemoFallback: Boolean(p.allow_demo_fallback) };
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil([...String(text ?? '')].length / 2));
}

export function calculatePoints(modelRow, inputTokens, outputTokens) {
  const ip = Number(modelRow?.input_price) || 0; const op = Number(modelRow?.output_price) || 0;
  return Math.max(1, Math.ceil((Math.max(0, Number(inputTokens) || 0) / 1000) * ip + (Math.max(0, Number(outputTokens) || 0) / 1000) * op));
}

/** 记录用量并扣减机构积分（单事务），与演示通道共用真实积分台账。 */
export function chargeChatUsage(db, { orgId, userId, meetingId = null, modelRow, inputTokens, outputTokens, source = 'deepseek', detail = {} }) {
  const input = Math.max(1, Math.round(Number(inputTokens) || 0)); const output = Math.max(0, Math.round(Number(outputTokens) || 0));
  const points = calculatePoints(modelRow, input, output);
  return tx(db, () => {
    const balance = addPoints(db, orgId, { userId, kind: 'ai_usage', points: -points, note: `${source} · ${modelRow.name}（输入 ${input} / 输出 ${output} tokens）`, refType: 'ai_chat', refId: null });
    const id = insertRow(db, 'usage_records', {
      org_id: orgId, user_id: userId, meeting_id: meetingId ?? null, model: modelRow.name, modality: 'chat',
      input_tokens: input, output_tokens: output, points, upstream_cost: 0, source,
      detail: JSON.stringify({ ...detail, cost_basis: '平台积分；供应商账单以 DeepSeek 为准' }), created_at: now(),
    });
    return { points, balance_points: balance, usage_id: id };
  });
}
