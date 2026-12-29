// 咔咔创客 · Electron 主进程
// 负责：窗口与安全边界、项目目录读写、本机引擎（阿飞）子进程生命周期、云端会话代理。
const { app, BrowserWindow, ipcMain, protocol, safeStorage, Menu, shell } = require('electron');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { HermesRuntime } = require('./hermes-runtime.cjs');
const { RuntimeBootstrap } = require('./runtime-bootstrap.cjs');

const APP_ROOT = path.join(__dirname, '..');
const RENDERER_DIST = path.join(APP_ROOT, 'dist');
const API_BASE = String(process.env.KAKA_CLOUD_API || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const BRAND = { name: '咔咔创客', en: 'KAKA MAKER', persona: '阿飞' };

if (process.env.KAKA_USER_DATA) {
  try { fs.mkdirSync(process.env.KAKA_USER_DATA, { recursive: true }); app.setPath('userData', process.env.KAKA_USER_DATA); } catch (e) { /* ignore */ }
}
app.setName(BRAND.name);

const DEV_ENGINE_ROOT = path.join(__dirname, '..', '..', 'engine');
const runtimeManifestPath = () => process.env.KAKA_RUNTIME_MANIFEST || (app.isPackaged
  ? path.join(process.resourcesPath, 'runtime-manifest.json')
  : path.join(__dirname, '..', '..', 'releases', 'runtime-mirror', 'runtime-manifest.json'));
let packagedManifest = null;
if (app.isPackaged) {
  try { packagedManifest = JSON.parse(fs.readFileSync(runtimeManifestPath(), 'utf8')); } catch { /* startup will report a friendly manifest error */ }
}
let brandMeta = { engine_version: '0.18.21-kaka.2', persona: '阿飞', share_site: false };
if (packagedManifest && packagedManifest.brand) brandMeta = { ...brandMeta, ...packagedManifest.brand };
else {
  try { brandMeta = { ...brandMeta, ...JSON.parse(fs.readFileSync(path.join(DEV_ENGINE_ROOT, 'kaka', 'brand.json'), 'utf8')) }; } catch { /* use defaults */ }
}

let activeRuntimeEnv = null;
let bootstrapRuntime = null;
let pipelinePromise = null;
let pipelineGeneration = 0;
let cloudModelCatalog = { mode: 'demo', source: 'local', default_model: 'kaka-local', models: [], allow_demo_fallback: true, provider_configured: false, upstream_model: null, error: null };
let preferredModelId = null;
let appliedModelSignature = null;
const engineDir = () => process.env.KAKA_ENGINE_DIR || (app.isPackaged ? path.join(activeRuntimeEnv?.engineRoot || path.join(userData || '', 'runtime-env', 'engine'), 'kaka') : path.join(DEV_ENGINE_ROOT, 'kaka'));
const engineRootDir = () => process.env.KAKA_ENGINE_ROOT || (app.isPackaged ? (activeRuntimeEnv?.engineRoot || path.join(userData || '', 'runtime-env', 'engine')) : DEV_ENGINE_ROOT);

let mainWindow = null;
let userData = '';
let projectsRoot = '';
let session = { token: null, user: null, org: null };
let hermesRuntime = null;
let shuttingDown = false;

protocol.registerSchemesAsPrivileged([
  { scheme: 'kaka', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// ---------------------------------------------------------------------------
// 安全路径工具
// ---------------------------------------------------------------------------
function safeProjectId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('非法的项目标识');
  return id;
}
function projectDir(id) {
  const dir = path.join(projectsRoot, safeProjectId(id));
  if (!dir.startsWith(projectsRoot + path.sep)) throw new Error('非法的项目路径');
  return dir;
}
function safeRel(rel) {
  const raw = String(rel ?? '').replace(/\\/g, '/').trim();
  if (!raw || raw.length > 200 || raw.includes('\0')) throw new Error('非法的文件名');
  const norm = path.posix.normalize(raw);
  if (norm === '.' || norm === '..' || norm.startsWith('/') || norm.startsWith('../') || norm.includes('/../')) throw new Error('文件不能越出当前项目目录');
  if (['meta.json', 'chats.json'].includes(norm)) throw new Error('这个文件由咔咔创客管理');
  return norm;
}
function resolveIn(base, rel) {
  const abs = path.resolve(base, ...rel.split('/'));
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error('文件不能越出当前项目目录');
  return abs;
}
function atomicWrite(abs, content) {
  const tmp = `${abs}.kaka-tmp-${process.pid}`;
  fs.writeFileSync(tmp, content);
  try { fs.renameSync(tmp, abs); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
}
function mimeOf(file) {
  const ext = path.extname(file).toLowerCase();
  return ({
    '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
    '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
  })[ext] || 'application/octet-stream';
}

// ---------------------------------------------------------------------------
// 项目存储（全部在 userData/projects 下）
// ---------------------------------------------------------------------------
const nowIso = () => new Date().toISOString();
function readMeta(id) {
  const file = path.join(projectDir(id), 'meta.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function writeMeta(id, meta) {
  const dir = projectDir(id);
  fs.mkdirSync(dir, { recursive: true });
  atomicWrite(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  return meta;
}
function listProjectFiles(id) {
  const base = projectDir(id);
  const out = [];
  const walk = (dir, prefix = '', depth = 0) => {
    if (depth > 6) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.kaka-tmp')) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (['meta.json', 'chats.json'].includes(rel)) continue;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel, depth + 1);
      else if (entry.isFile()) {
        let size = 0; try { size = fs.statSync(path.join(dir, entry.name)).size; } catch { /* ignore */ }
        out.push({ path: rel, size });
      }
    }
  };
  walk(base);
  return out.sort((a, b) => (a.path === 'index.html' ? -1 : b.path === 'index.html' ? 1 : a.path.localeCompare(b.path)));
}
function readChats(id) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(projectDir(id), 'chats.json'), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
function moveProjectToTrash(id) {
  const dir = projectDir(id);
  if (!fs.existsSync(dir)) return { ok: true };
  const trash = path.join(userData, '.trash');
  fs.mkdirSync(trash, { recursive: true });
  const dest = path.join(trash, `${id}-${Date.now()}`);
  try { fs.renameSync(dir, dest); } catch { fs.rmSync(dir, { recursive: true, force: true }); return { ok: true }; }
  // 只保留最近 20 个回收站副本
  try {
    const items = fs.readdirSync(trash).map(n => path.join(trash, n)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const old of items.slice(20)) fs.rmSync(old, { recursive: true, force: true });
  } catch { /* ignore */ }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 会话持久化：优先系统钥匙串加密，失败则仅保留本次会话内存态
// ---------------------------------------------------------------------------
function sessionFile() { return path.join(userData, 'session.bin'); }
function persistSession() {
  if (process.env.KAKA_NO_KEYCHAIN) return;
  try {
    if (!session.token || !safeStorage.isEncryptionAvailable()) return;
    const encrypted = safeStorage.encryptString(JSON.stringify(session)).toString('base64');
    fs.writeFileSync(sessionFile(), encrypted, { mode: 0o600 });
  } catch { /* keychain 不可用时不落地任何明文凭证 */ }
}
function restoreSession() {
  if (process.env.KAKA_NO_KEYCHAIN) return;
  try {
    if (!fs.existsSync(sessionFile()) || !safeStorage.isEncryptionAvailable()) return;
    const raw = Buffer.from(fs.readFileSync(sessionFile(), 'utf8'), 'base64');
    const parsed = JSON.parse(safeStorage.decryptString(raw));
    if (parsed && typeof parsed.token === 'string') session = { token: parsed.token, user: parsed.user || null, org: parsed.org || null };
  } catch { try { fs.rmSync(sessionFile(), { force: true }); } catch { /* ignore */ } }
}
function clearSession() {
  session = { token: null, user: null, org: null };
  cloudModelCatalog = localModelCatalog('signed-out');
  preferredModelId = null;
  try { fs.rmSync(sessionFile(), { force: true }); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// 云端代理（渲染层永远拿不到 token；所有请求经主进程带鉴权头）
// ---------------------------------------------------------------------------
async function cloudFetch(method, apiPath, body, timeoutMs = 20000) {
  const m = String(method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(m)) throw new Error('不支持的请求方法');
  const p = String(apiPath || '');
  if (!p.startsWith('/api/') || p.includes('..') || p.includes('://') || /[\r\n]/.test(p)) throw new Error('非法的接口地址');
  const headers = { Accept: 'application/json' };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  let payload;
  if (body !== undefined && m !== 'GET' && m !== 'HEAD') { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(`${API_BASE}${p}`, { method: m, headers, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return { ok: false, status: 0, error: { message: `连接不上云端服务（${API_BASE}）。请确认云服务已启动，或检查网络后重试。`, code: 'network_error' } };
  }
  let parsed = null; const text = await res.text();
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  if (!res.ok) {
    const error = parsed && typeof parsed === 'object' && parsed.error ? parsed.error : { message: (typeof parsed === 'string' && parsed) || `云端请求失败（HTTP ${res.status}）`, code: 'http_error' };
    if (res.status === 401 && !p.startsWith('/api/auth/login')) clearSession();
    return { ok: false, status: res.status, error };
  }
  return { ok: true, status: res.status, data: parsed };
}

// ---------------------------------------------------------------------------
// 本机引擎：上游 hermes-agent 网关 + 本地 OpenAI-compatible 演示模型
// ---------------------------------------------------------------------------
function emitEngine(evt) {
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('engine:event', evt); } catch { /* ignore */ }
}
function runtimeVerbose() { return process.env.KAKA_HERMES_LOG === '1' || process.env.KAKA_HERMES_LOG === 'true'; }

// ---------------------------------------------------------------------------
// 模型选择：云端只下发“可用模型目录 + 代理路径”，供应商 API Key 永远留云端。
// 管理员启用 DeepSeek 后，kaka-chat 的 Hermes 请求经本机云端代理转发；
// 未登录、未配置、云端不可达或配置明确允许时，可明确回退到 kaka-local 本地演示。
// ---------------------------------------------------------------------------
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const LOCAL_MODEL_OPTION = Object.freeze({
  id: 'kaka-local', label: 'kaka-local · 本地离线演示', provider: 'local', demo: true,
  description: '本地离线规则演示模型：不联网、不调用 DeepSeek、不消耗外部 API',
});

function localModelCatalog(source = 'local', error = null) {
  return {
    mode: 'demo', source, default_model: LOCAL_MODEL_OPTION.id, provider_configured: false,
    upstream_model: null, gateway_path: '/api/org/ai/hermes/v1', allow_demo_fallback: true,
    models: [{ ...LOCAL_MODEL_OPTION }], error,
  };
}

function cleanModelText(value, fallback, max = 100) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  return text || fallback;
}

function normalizeCloudModelCatalog(raw, source = 'cloud') {
  if (!raw || typeof raw !== 'object' || raw.mode !== 'deepseek') return localModelCatalog(source);
  const rawModels = Array.isArray(raw.models) ? raw.models.slice(0, 16) : [];
  const real = [];
  for (const item of rawModels) {
    if (!item || typeof item !== 'object' || item.demo === true || item.provider !== 'deepseek') continue;
    const id = String(item.id || '');
    if (!MODEL_ID_RE.test(id) || real.some(m => m.id === id)) continue;
    const upstream = MODEL_ID_RE.test(String(item.upstream_model || raw.upstream_model || '')) ? String(item.upstream_model || raw.upstream_model) : 'deepseek-chat';
    const label = cleanModelText(item.label, `DeepSeek · ${upstream}`, 70);
    real.push({
      id, label, provider: 'deepseek', demo: false, upstream_model: upstream,
      description: cleanModelText(item.description, `DeepSeek 真实模型（${upstream}）· 云端代理转发 · 按 token 结算机构积分`),
    });
  }
  if (!real.length) return localModelCatalog(source);
  const allowDemo = raw.allow_demo_fallback === true;
  const models = allowDemo ? [...real, { ...LOCAL_MODEL_OPTION }] : real;
  const requestedDefault = String(raw.default_model || '');
  const defaultModel = real.some(m => m.id === requestedDefault) ? requestedDefault : real[0].id;
  const gatewayPath = typeof raw.gateway_path === 'string' && /^\/api\/[A-Za-z0-9_\-/]{1,120}$/.test(raw.gateway_path) && !raw.gateway_path.includes('..')
    ? raw.gateway_path : '/api/org/ai/hermes/v1';
  return {
    mode: 'deepseek', source, default_model: defaultModel, upstream_model: real.find(m => m.id === defaultModel)?.upstream_model || 'deepseek-chat',
    gateway_path: gatewayPath, allow_demo_fallback: allowDemo, provider_configured: true, models, error: null,
  };
}

function modelPreferenceFile() { return path.join(userData, 'model-preference.json'); }
function loadPreferredModel() {
  try {
    const obj = JSON.parse(fs.readFileSync(modelPreferenceFile(), 'utf8'));
    const id = obj && obj.byUser && session.user ? obj.byUser[String(session.user.id)] : null;
    return typeof id === 'string' && MODEL_ID_RE.test(id) ? id : null;
  } catch { return null; }
}
function savePreferredModel(id) {
  if (!session.user) return;
  try {
    let obj = {};
    try { obj = JSON.parse(fs.readFileSync(modelPreferenceFile(), 'utf8')) || {}; } catch { /* first write */ }
    const byUser = obj.byUser && typeof obj.byUser === 'object' ? { ...obj.byUser } : {};
    byUser[String(session.user.id)] = id;
    atomicWrite(modelPreferenceFile(), JSON.stringify({ byUser }, null, 2));
  } catch { /* 偏好保存失败不影响当前选择 */ }
}

function demoModelConfig() {
  return {
    mode: 'hermes-local-demo', provider: 'local', id: LOCAL_MODEL_OPTION.id, label: 'kaka-local 本地演示模型',
    upstreamModel: null, gatewayBaseUrl: null, token: null,
  };
}

function effectiveModelConfig() {
  if (cloudModelCatalog.mode !== 'deepseek' || !session.token) return demoModelConfig();
  const wanted = preferredModelId || cloudModelCatalog.default_model;
  let opt = cloudModelCatalog.models.find(m => m.id === wanted);
  if (!opt || (opt.demo && !cloudModelCatalog.allow_demo_fallback)) opt = cloudModelCatalog.models.find(m => !m.demo) || cloudModelCatalog.models[0];
  if (!opt || opt.demo) return demoModelConfig();
  return {
    mode: 'deepseek', provider: 'deepseek', id: opt.id, label: opt.label, upstreamModel: opt.upstream_model || cloudModelCatalog.upstream_model || 'deepseek-chat',
    gatewayBaseUrl: `${API_BASE}${cloudModelCatalog.gateway_path || '/api/org/ai/hermes/v1'}`, token: session.token,
  };
}

function modelDisplayMeta(cfg) {
  if (cfg.mode === 'deepseek') {
    return {
      model: cfg.id, modelLabel: `DeepSeek · ${cfg.upstreamModel}`, upstreamModel: cfg.upstreamModel, mode: 'deepseek',
      modeLabel: `Hermes Agent · DeepSeek ${cfg.upstreamModel}`, provider: 'deepseek', demo: false, routing: 'cloud-proxy',
    };
  }
  return {
    model: 'kaka-local', modelLabel: 'kaka-local 本地演示模型', upstreamModel: null, mode: 'hermes-local-demo',
    modeLabel: 'Hermes Agent · kaka-local 本地演示模型', provider: 'local', demo: true, routing: 'local-builtin',
  };
}

function publicModelCatalog() {
  const c = cloudModelCatalog;
  return {
    models: c.models.map(m => ({ id: m.id, label: m.label, provider: m.provider, demo: !!m.demo, upstream_model: m.upstream_model || null, description: m.description })),
    modelCatalogMode: c.mode, modelCatalogSource: c.source, modelCatalogError: c.error || null,
    allowDemoFallback: c.mode === 'deepseek' ? !!c.allow_demo_fallback : true,
    providerConfigured: !!c.provider_configured,
  };
}

function decorateEngineStatus(s) {
  return { ...s, ...modelDisplayMeta(effectiveModelConfig()), ...publicModelCatalog() };
}

function runtimeSignature(cfg) {
  const tokenFingerprint = cfg.token ? crypto.createHash('sha256').update(String(cfg.token)).digest('hex').slice(0, 16) : null;
  return JSON.stringify({ mode: cfg.mode, provider: cfg.provider, id: cfg.id, upstreamModel: cfg.upstreamModel, gatewayBaseUrl: cfg.gatewayBaseUrl, tokenFingerprint });
}

async function refreshCloudModelCatalog() {
  if (!session.token) { cloudModelCatalog = localModelCatalog('signed-out'); return cloudModelCatalog; }
  const r = await cloudFetch('GET', '/api/org/ai/runtime-config', undefined, 3500);
  if (!session.token) { cloudModelCatalog = localModelCatalog('signed-out'); return cloudModelCatalog; }
  if (r.ok && r.data && r.data.data) {
    cloudModelCatalog = normalizeCloudModelCatalog(r.data.data, 'cloud');
  } else {
    const message = String(r.error?.message || `云端模型配置暂不可用（HTTP ${r.status || 0}）`).slice(0, 180);
    cloudModelCatalog = localModelCatalog('fallback', `${message}；本机已回退到 kaka-local 本地演示模型。`);
  }
  return cloudModelCatalog;
}

async function applyModelRouting({ forceRestart = false } = {}) {
  await refreshCloudModelCatalog();
  const sig = runtimeSignature(effectiveModelConfig());
  const changed = forceRestart || sig !== appliedModelSignature;
  if (changed) await restartRuntimePipeline();
  return { restarted: changed, config: effectiveModelConfig() };
}

// 启动依赖顺序与桌面安装器一致：检查/自动补全本机运行环境 → 启动 Hermes 网关。
// 仅开发工作区保留直接使用 replica/engine/.venv 的快捷路径；KAKA_FORCE_BOOTSTRAP=1 可在源码态演练安装链路。
function runtimeMirrorBases() {
  const explicit = String(process.env.KAKA_RUNTIME_MIRROR || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  if (explicit.length) return [...new Set(explicit)];
  const bases = [`${API_BASE}/runtime`];
  for (const base of packagedManifest?.mirrorBases || []) {
    const b = String(base || '').replace(/\/+$/, '');
    if (b && !bases.includes(b)) bases.push(b);
  }
  return bases;
}

function bootstrapForPackage() {
  if (!bootstrapRuntime) {
    bootstrapRuntime = new RuntimeBootstrap({
      app, userData, manifestPath: runtimeManifestPath(), manifest: packagedManifest || null,
      rootDir: process.env.KAKA_RUNTIME_DIR || undefined,
      mirrorBases: runtimeMirrorBases(),
      onEvent: (evt) => { emitEngine(evt); },
      log: (line) => { if (runtimeVerbose()) console.log(`[kaka-bootstrap] ${line}`); },
    });
  }
  return bootstrapRuntime;
}

function currentEngineStatus() {
  const bootstrap = bootstrapRuntime ? bootstrapRuntime.status() : null;
  if (hermesRuntime) {
    const s = hermesRuntime.status();
    return decorateEngineStatus({ ...s, bootstrap, runtimeSource: bootstrap?.source || (app.isPackaged ? null : 'dev-venv') });
  }
  const meta = modelDisplayMeta(effectiveModelConfig());
  if (bootstrap) {
    const wait = bootstrap.state === 'ready';
    return decorateEngineStatus({
      state: bootstrap.state === 'error' ? 'error' : 'starting',
      stage: wait ? '正在启动 Hermes Agent…' : (bootstrap.stage || '检查本机运行环境'),
      error: bootstrap.error, ready: false, version: '0.18.21', ...meta, engine: 'hermes-agent',
      tools: ['read_file', 'write_file', 'patch', 'search_files'], active: null,
      bootstrap, runtimeSource: bootstrap.source,
    });
  }
  return decorateEngineStatus({
    state: 'starting', stage: '检查本机运行环境', error: null, ready: false, version: '0.18.21', ...meta,
    engine: 'hermes-agent', tools: ['read_file', 'write_file', 'patch', 'search_files'], active: null,
  });
}

function initRuntimePipeline() {
  if (pipelinePromise) return pipelinePromise;
  const generation = ++pipelineGeneration;
  pipelinePromise = (async () => {
    try {
      const devDirect = !app.isPackaged && process.env.KAKA_FORCE_BOOTSTRAP !== '1';
      if (devDirect) {
        activeRuntimeEnv = null;
        const modelConfig = effectiveModelConfig();
        appliedModelSignature = runtimeSignature(modelConfig);
        hermesRuntime = new HermesRuntime({
          app, engineRoot: DEV_ENGINE_ROOT, overlayDir: path.join(DEV_ENGINE_ROOT, 'kaka'), userData,
          modelConfig,
          onEvent: emitEngine, log: (line) => { if (runtimeVerbose()) console.log(`[kaka-engine] ${line}`); },
        });
        await hermesRuntime.start();
        return;
      }
      const bootstrap = bootstrapForPackage();
      const result = await bootstrap.ensure();
      if (generation !== pipelineGeneration || shuttingDown) return;
      if (!result || !result.ok) return;
      activeRuntimeEnv = result.env;
      const modelConfig = effectiveModelConfig();
      appliedModelSignature = runtimeSignature(modelConfig);
      hermesRuntime = new HermesRuntime({
        app, engineRoot: result.env.engineRoot, overlayDir: path.join(result.env.engineRoot, 'kaka'),
        pythonPath: result.env.python, sitePackages: result.env.sitePackages, runtimeRoot: result.env.root,
        userData, modelConfig, onEvent: emitEngine, log: (line) => { if (runtimeVerbose()) console.log(`[kaka-engine] ${line}`); },
      });
      await hermesRuntime.start();
    } catch (e) {
      if (e && e.code === 'KAKA_BOOTSTRAP_CANCELED') return;
      if (generation === pipelineGeneration && !shuttingDown) {
        emitEngine({ type: 'gateway', state: 'error', stage: '启动失败', error: String(e?.message || e), version: '0.18.21', ...modelDisplayMeta(effectiveModelConfig()) });
      }
    } finally {
      if (generation === pipelineGeneration) pipelinePromise = null;
    }
  })();
  return pipelinePromise;
}

async function restartRuntimePipeline() {
  const oldRuntime = hermesRuntime;
  hermesRuntime = null;
  activeRuntimeEnv = null;
  const oldPromise = pipelinePromise;
  pipelinePromise = null;
  appliedModelSignature = null;
  pipelineGeneration += 1;
  try { bootstrapRuntime?.cancel(); } catch { /* ignore */ }
  if (oldRuntime) { try { await oldRuntime.shutdown(); } catch { /* ignore */ } }
  if (oldPromise) { try { await oldPromise; } catch { /* ignore */ } }
  if (shuttingDown) return { ok: false, error: '应用正在退出' };
  initRuntimePipeline();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 更新源信息（离线检查：读取随发布物附带的 update.json）
// ---------------------------------------------------------------------------
function readUpdateInfo() {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'update.json'), path.join(APP_ROOT, 'update.json')]
    : [path.join(APP_ROOT, '..', 'releases', 'update.json'), path.join(APP_ROOT, 'update.json')];
  for (const file of candidates) {
    try {
      const info = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { ...info, current_version: app.getVersion(), has_update: String(info.version || '') !== app.getVersion() && Boolean(info.version) };
    } catch { /* try next */ }
  }
  return { current_version: app.getVersion(), version: app.getVersion(), has_update: false, notes: ['当前已是最新版本'], channel: 'stable', feed_url: '' };
}

// ---------------------------------------------------------------------------
// IPC 注册
// ---------------------------------------------------------------------------
function registerIpc() {
  ipcMain.handle('app:info', () => {
    const engine = currentEngineStatus();
    return {
      name: BRAND.name, en: BRAND.en, persona: brandMeta.persona || BRAND.persona, version: app.getVersion(),
      engineVersion: `Hermes ${engine.version}`, mode: engine.mode, engineModeLabel: engine.modeLabel,
      engineCommit: brandMeta.fork_commit_full || brandMeta.fork_commit || '73ebbb3',
      apiBase: API_BASE, isPackaged: app.isPackaged, platform: process.platform,
      paths: { projects: projectsRoot, engine: activeRuntimeEnv?.root || engineRootDir() }, shareSite: false,
      engineOnline: engine.state === 'ready' && engine.ready, engine,
    };
  });
  ipcMain.handle('app:update-info', () => readUpdateInfo());
  ipcMain.handle('app:open-projects-dir', async () => { try { await shell.openPath(projectsRoot); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } });
  ipcMain.handle('app:show-item', (_e, rel) => {
    try {
      const r = safeRel(rel);
      const abs = path.resolve(projectsRoot, '..');
      if (r !== 'projects') return { ok: false };
      shell.openPath(abs);
      return { ok: true };
    } catch { return { ok: false }; }
  });

  // ---- auth ----
  ipcMain.handle('auth:login', async (_e, payload = {}) => {
    const account = String(payload.account || '').trim(); const password = String(payload.password || '');
    if (!account || !password) return { ok: false, error: { message: '请输入账号和密码' } };
    const r = await cloudFetch('POST', '/api/auth/login', { account, password });
    if (!r.ok) return r;
    session.token = r.data.token; session.user = r.data.user; session.org = null;
    const me = await cloudFetch('GET', '/api/auth/me');
    if (me.ok) { session.user = me.data.user; session.org = me.data.org; }
    persistSession();
    preferredModelId = loadPreferredModel();
    try { await applyModelRouting(); } catch { /* 模型路由失败不阻止登录，状态栏可重试 */ }
    const selected = effectiveModelConfig();
    return { ok: true, user: session.user, org: session.org, mode: selected.mode, model: selected.id, modelLabel: selected.mode === 'deepseek' ? `DeepSeek · ${selected.upstreamModel}` : 'kaka-local 本地演示模型' };
  });
  ipcMain.handle('auth:me', async () => {
    if (!session.token) return { ok: false, user: null };
    const me = await cloudFetch('GET', '/api/auth/me');
    if (!me.ok) { if (me.status === 401) clearSession(); return { ok: false, status: me.status, error: me.error }; }
    session.user = me.data.user; session.org = me.data.org; persistSession();
    if (preferredModelId === null) preferredModelId = loadPreferredModel();
    try { await applyModelRouting(); } catch { /* 稍后由状态栏重试 */ }
    return { ok: true, user: session.user, org: session.org };
  });
  ipcMain.handle('auth:logout', async () => {
    if (hermesRuntime) { try { await hermesRuntime.interrupt(); } catch { /* ignore */ } }
    if (session.token) { try { await cloudFetch('POST', '/api/auth/logout'); } catch { /* ignore */ } }
    clearSession();
    try { await restartRuntimePipeline(); } catch { /* ignore */ }
    return { ok: true };
  });

  // ---- cloud proxy ----
  ipcMain.handle('cloud:request', async (_e, { method, path: apiPath, body } = {}) => {
    if (String(apiPath).startsWith('/api/auth/login')) return { ok: false, error: { message: '请使用登录入口' } };
    return cloudFetch(method, apiPath, body);
  });

  // ---- projects ----
  ipcMain.handle('projects:list', () => {
    const list = [];
    try {
      for (const entry of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.name)) continue;
        const meta = readMeta(entry.name);
        if (!meta) continue;
        list.push({ ...meta, files: listProjectFiles(entry.name).map(f => f.path) });
      }
    } catch { /* empty */ }
    return list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  });
  ipcMain.handle('projects:create', (_e, { title } = {}) => {
    const clean = String(title || '').trim().slice(0, 40) || '我的新创意';
    const id = `p-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const ts = nowIso();
    const meta = { id, title: clean, createdAt: ts, updatedAt: ts, cloudWorkId: null, cloudRevision: 0, cloudStatus: 'local' };
    const dir = projectDir(id); fs.mkdirSync(dir, { recursive: true });
    writeMeta(id, meta);
    fs.writeFileSync(path.join(dir, 'chats.json'), '[]');
    return { meta, messages: [], files: [] };
  });
  ipcMain.handle('projects:get', (_e, { id } = {}) => {
    const meta = readMeta(id);
    if (!meta) throw new Error('项目不存在或已被删除');
    return { meta, messages: readChats(id), files: listProjectFiles(safeProjectId(id)) };
  });
  ipcMain.handle('projects:rename', (_e, { id, title } = {}) => {
    const meta = readMeta(id); if (!meta) throw new Error('项目不存在');
    const clean = String(title || '').trim().slice(0, 40) || meta.title;
    meta.title = clean; meta.updatedAt = nowIso(); writeMeta(id, meta);
    return meta;
  });
  ipcMain.handle('projects:delete', async (_e, { id } = {}) => {
    safeProjectId(id);
    if (hermesRuntime) {
      if (hermesRuntime.active && hermesRuntime.active.projectId === id) await hermesRuntime.interrupt();
      hermesRuntime.forgetProject(id);
    }
    moveProjectToTrash(id);
    return { ok: true };
  });
  ipcMain.handle('projects:files', (_e, { id } = {}) => listProjectFiles(safeProjectId(id)));
  ipcMain.handle('projects:read', (_e, { id, path: rel } = {}) => {
    const rid = safeProjectId(id); const r = safeRel(rel); const abs = resolveIn(projectDir(rid), r);
    const stat = fs.statSync(abs);
    if (stat.size > 2 * 1024 * 1024) throw new Error('文件超过 2MB，编辑器暂不支持打开这么大的文件');
    return { path: r, content: fs.readFileSync(abs, 'utf8'), size: stat.size };
  });
  ipcMain.handle('projects:write', (_e, { id, path: rel, content } = {}) => {
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在');
    const r = safeRel(rel); if (Buffer.byteLength(String(content ?? ''), 'utf8') > 2 * 1024 * 1024) throw new Error('文件太大啦（最多 2MB）');
    const abs = resolveIn(projectDir(rid), r);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    atomicWrite(abs, String(content ?? ''));
    meta.updatedAt = nowIso(); writeMeta(rid, meta);
    return { ok: true, path: r, savedAt: meta.updatedAt };
  });
  ipcMain.handle('projects:mkdir', (_e, { id, path: rel } = {}) => {
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在');
    const r = safeRel(rel); const abs = resolveIn(projectDir(rid), r);
    fs.mkdirSync(abs, { recursive: true });
    meta.updatedAt = nowIso(); writeMeta(rid, meta);
    return { ok: true, path: r };
  });
  ipcMain.handle('projects:saveMessages', (_e, { id, messages } = {}) => {
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在');
    const clean = (Array.isArray(messages) ? messages : []).slice(-200).map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant', content: String(m.content || '').slice(0, 20000), at: typeof m.at === 'string' ? m.at : nowIso(),
    }));
    atomicWrite(path.join(projectDir(rid), 'chats.json'), JSON.stringify(clean, null, 2));
    meta.updatedAt = nowIso(); writeMeta(rid, meta);
    return { ok: true, updatedAt: meta.updatedAt };
  });
  ipcMain.handle('projects:setCloud', (_e, { id, cloudWorkId, cloudRevision, cloudPublishedRevision, cloudStatus } = {}) => {
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在');
    if (cloudWorkId === null || typeof cloudWorkId === 'number') meta.cloudWorkId = cloudWorkId;
    if (typeof cloudRevision === 'number') meta.cloudRevision = cloudRevision;
    if (cloudPublishedRevision === null || typeof cloudPublishedRevision === 'number') meta.cloudPublishedRevision = cloudPublishedRevision;
    if (typeof cloudStatus === 'string' && ['local', 'synced', 'published', 'taken_down', 'unknown_error'].includes(cloudStatus)) meta.cloudStatus = cloudStatus;
    meta.updatedAt = nowIso(); writeMeta(rid, meta);
    return meta;
  });
  ipcMain.handle('projects:read-snapshot', (_e, { id } = {}) => {
    // 读取一个项目里适合上传的文本文件（<=8MB/个，总计<=24MB）
    const rid = safeProjectId(id); const root = projectDir(rid);
    const files = []; let total = 0;
    for (const f of listProjectFiles(rid)) {
      const abs = resolveIn(root, f.path); const stat = fs.statSync(abs);
      if (stat.size > 8 * 1024 * 1024) continue;
      total += stat.size; if (total > 24 * 1024 * 1024) break;
      files.push({ path: f.path, size: stat.size, content: fs.readFileSync(abs, 'utf8') });
    }
    return files;
  });

  // ---- engine ----
  ipcMain.handle('engine:status', () => currentEngineStatus());
  ipcMain.handle('engine:start', async (_e, { projectId, instruction } = {}) => {
    try {
      const rid = safeProjectId(projectId);
      const meta = readMeta(rid);
      if (!meta) return { ok: false, error: '项目不存在或已被删除' };
      if (!hermesRuntime) {
        const s = currentEngineStatus();
        return { ok: false, code: 'runtime_not_ready', error: s.error || '本机 Hermes 运行环境还在准备中，请稍候再试。' };
      }
      return await hermesRuntime.submit({ projectId: rid, projectPath: projectDir(rid), title: meta.title, text: instruction });
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('engine:cancel', async (_e, { taskId } = {}) => hermesRuntime ? hermesRuntime.interrupt(taskId) : { ok: true });
  ipcMain.handle('engine:restart', async () => {
    try { await refreshCloudModelCatalog(); return await restartRuntimePipeline(); } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  });
  ipcMain.handle('engine:set-model', async (_e, { modelId } = {}) => {
    try {
      if (typeof modelId !== 'string' || !MODEL_ID_RE.test(modelId)) return { ok: false, code: 'invalid_model', error: '模型标识不正确。' };
      if (hermesRuntime?.active) return { ok: false, code: 'engine_busy', error: '阿飞正在创作作品，请等它完成或先停止，再切换模型。' };
      await refreshCloudModelCatalog();
      const option = cloudModelCatalog.models.find(m => m.id === modelId);
      if (!option) return { ok: false, code: 'model_unavailable', error: '这个模型当前不可用，请刷新模型列表或检查管理后台配置。' };
      if (option.demo && cloudModelCatalog.mode === 'deepseek' && !cloudModelCatalog.allow_demo_fallback) return { ok: false, code: 'demo_disabled', error: '平台管理员未开放离线演示模型，请选择 DeepSeek 模型。' };
      const previous = preferredModelId;
      preferredModelId = modelId;
      savePreferredModel(modelId);
      try { await applyModelRouting({ forceRestart: true }); }
      catch (e) { preferredModelId = previous; savePreferredModel(previous); return { ok: false, error: String(e?.message || e) }; }
      const cfg = effectiveModelConfig();
      return { ok: true, model: cfg.id, mode: cfg.mode, modelLabel: cfg.mode === 'deepseek' ? `DeepSeek · ${cfg.upstreamModel}` : 'kaka-local 本地演示模型' };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  });
  ipcMain.handle('runtime:status', () => bootstrapRuntime ? bootstrapRuntime.status() : null);
}

// ---------------------------------------------------------------------------
// 自定义协议：只读地把项目目录中的静态文件喂给预览 iframe
// ---------------------------------------------------------------------------
function registerProjectProtocol() {
  protocol.handle('kaka', async (request) => {
    try {
      const u = new URL(request.url);
      const id = safeProjectId(u.hostname);
      let rel; try { rel = decodeURIComponent(u.pathname || '/index.html'); } catch { rel = '/index.html'; }
      rel = rel.replace(/^\/+/, '') || 'index.html';
      const norm = path.posix.normalize(rel);
      if (norm === '..' || norm.startsWith('../') || norm.startsWith('/') || ['meta.json', 'chats.json'].includes(norm)) throw new Error('denied');
      const abs = resolveIn(projectDir(id), norm);
      if (!fs.existsSync(abs)) return new Response('还没有这个文件，先和阿飞一起做一个吧。', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      const data = await fsp.readFile(abs);
      return new Response(data, { status: 200, headers: { 'Content-Type': mimeOf(abs), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    } catch {
      return new Response('作品文件不可用', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  });
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
function createWindow() {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1480, height: 940, minWidth: 1120, minHeight: 700, show: false,
  backgroundColor: '#f2f6ff', title: BRAND.name,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 20, y: 22 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false,
      sandbox: true, webSecurity: true, spellcheck: false, backgroundThrottling: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  const devUrl = process.env.KAKA_DEV_URL;
  if (devUrl) mainWindow.loadURL(devUrl);
  else mainWindow.loadFile(path.join(RENDERER_DIST, 'index.html'));
  const appOrigin = devUrl ? new URL(devUrl).origin : 'file://';
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!allowed) { event.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url).catch(() => {}); }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (process.env.KAKA_DEVTOOLS === '1') mainWindow.webContents.openDevTools({ mode: 'detach' });
  return mainWindow;
}

app.whenReady().then(async () => {
  try { app.setAboutPanelOptions({ applicationName: BRAND.name, applicationVersion: app.getVersion(), copyright: 'KAKA MAKER · 本机创意工作台' }); } catch { /* ignore */ }
  userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  projectsRoot = path.join(userData, 'projects');
  fs.mkdirSync(projectsRoot, { recursive: true });
  restoreSession();
  preferredModelId = loadPreferredModel();
  try { await refreshCloudModelCatalog(); } catch { cloudModelCatalog = localModelCatalog('fallback', '读取云端模型配置失败；本机已回退到 kaka-local 本地演示模型。'); }
  registerProjectProtocol();
  registerIpc();
  initRuntimePipeline();
  try {
    const isMac = process.platform === 'darwin';
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      { label: '创作', submenu: [{ role: 'reload', label: '刷新界面' }, { role: 'togglefullscreen', label: '切换全屏' }] },
      { role: 'windowMenu' },
    ]));
  } catch { /* ignore */ }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => {
  shuttingDown = true;
  pipelineGeneration += 1;
  try { bootstrapRuntime?.cancel(); } catch { /* ignore */ }
  try { hermesRuntime?.shutdown(); } catch { /* ignore */ }
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
