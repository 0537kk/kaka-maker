// 咔咔创客 · 真正运行上游 hermes-agent 的本机运行时
// 进程拓扑：
//   Electron 主进程 ──(WS JSON-RPC)──> hermes-agent (FastAPI + tui_gateway)
//                                           │
//                                           └─(OpenAI Chat Completions)─> 本地测试模型
//
// 本地测试模型只返回文本 / tool_calls，不直接操作文件；write_file 等工具
// 全部由 hermes-agent 的 Agent 循环与 tools/file_tools.py 执行。

const {gatewayRateError}=require('./org-rate-limit.cjs');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const {isCustomProvider,CODE_MODEL_ID,validUpstreamModelId,validNamedGateway}=require('./named-model.cjs');
const {assertPe64}=require('./runtime-platform.cjs');

const MODEL_ID = 'kaka-local';
const REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'];
const DEFAULT_REASONING = Object.freeze({ thinking: true, effort: 'low' });
const REAL_PROVIDER_LABELS = Object.freeze({ deepseek: 'DeepSeek', doubao: '豆包' });
const nowIso = () => new Date().toISOString();

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

class HermesRuntime {
  constructor({ app, persona = '创作助手', engineRoot, overlayDir, pythonPath = null, sitePackages = null, runtimeRoot = null, userData, modelConfig = null, onEvent, log = () => {} }) {
    this.app = app;
    this.persona = persona;
    this.engineRoot = engineRoot;
    this.overlayDir = overlayDir;
    // packaged 时由 RuntimeBootstrap 安装好的自包含环境提供；dev 仍从 engine/.venv 启动。
    this.pythonPath = pythonPath;
    this.sitePackages = sitePackages;
    this.runtimeRoot = runtimeRoot;
    // 主进程根据云端 runtime-config 选择模型：本地演示（kaka-local）或云端代理的 DeepSeek。
    // 这里只保存“选择结果 + 登录令牌”，供应商 API Key 永远不进入桌面端。
    this.modelConfig = modelConfig;
    this.userData = userData;
    this.hermesHome = path.join(userData, 'hermes-home');
    this.onEvent = onEvent || (() => {});
    this.log = log;
    this.state = 'idle'; // idle | starting | ready | error | stopping
    this.error = null;
    this.stage = '尚未启动';
    this.version = '0.18.21';
    this.modelProcess = null;
    this.hermesProcess = null;
    this.retiringChildren=new Map(); // keep actual handles until OS reports exit
    this.modelPort = null;
    this.hermesPort = null;
    this.token = null;
    this.ws = null;
    this.wsOpen = false;
    this.startPromise = null;
    this.rpcId = 0;
    this.pending = new Map();
    this.sessions = new Map(); // projectId -> { sessionId, cwd }
    this.sessionProjects = new Map(); // sessionId -> projectId
    this.active = null;
    this.logs = [];
    this.stopping = false;
    this.needsRestart = false;
  }

  _record(tag, line) {
    let text = String(line || '').trim();
    if (!text) return;
    if (this.token) text = text.split(this.token).join('[redacted]');
    if (this.modelConfig?.token) text = text.split(this.modelConfig.token).join('[redacted]');
    for (const part of text.split('\n').slice(-8)) {
      const entry = `[${tag}] ${part}`.slice(0, 500);
      this.logs.push(entry);
      if (this.logs.length > 120) this.logs.shift();
      try { this.log(entry); } catch { /* ignore */ }
    }
  }

  _emit(event) {
    try { this.onEvent(event); } catch { /* renderer may be gone */ }
  }

  _gatewayEvent(extra = {}) {
    this._emit({ type: 'gateway', state: this.state, stage: this.stage, error: this.error, version: this.version, ...this._modelMeta(), ...extra });
  }

  _modelProfile() {
    const c = this.modelConfig && typeof this.modelConfig === 'object' ? this.modelConfig : {};
    const id = typeof c.id === 'string' ? c.id : '';
    const gateway = typeof c.gatewayBaseUrl === 'string' ? c.gatewayBaseUrl.replace(/\/+$/, '') : '';
    let gatewayOk = false;
    try { const u = new URL(gateway); gatewayOk = ['http:', 'https:'].includes(u.protocol); } catch { /* 非 URL 配置拒绝启用 */ }
    const provider = typeof c.provider === 'string' && (Object.hasOwn(REAL_PROVIDER_LABELS,c.provider)||isCustomProvider(c.provider)) ? c.provider : null;
    const upstreamModel=validUpstreamModelId(c.upstreamModel)?c.upstreamModel:null;
    const named=id===CODE_MODEL_ID||c.named===true;
    if(named)gatewayOk=gatewayOk&&id===CODE_MODEL_ID&&validNamedGateway(gateway);
    if (!c.unavailable&&provider && c.mode === provider && upstreamModel && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(id) && gatewayOk && typeof c.token === 'string' && c.token.length > 20) {
      // 目前只有 DeepSeek 提供思考档位；即使旧配置误标，豆包也不得向引擎下发思考参数。
      const supportsReasoning = provider === 'deepseek' && c.supportsReasoning === true;
      const wanted = c.reasoning && typeof c.reasoning === 'object' ? c.reasoning : {};
      const wantedEffort = String(wanted.effort || '').trim().toLowerCase();
      const reasoning = supportsReasoning
        ? { thinking: wanted.thinking !== false, effort: REASONING_EFFORTS.includes(wantedEffort) ? wantedEffort : DEFAULT_REASONING.effort }
        : null;
      const providerLabel = REAL_PROVIDER_LABELS[provider]||provider;
      return {
        model: id, modelLabel: `${providerLabel} · ${upstreamModel || id}`, upstreamModel,
        mode: provider, modeLabel: `Hermes Agent · ${c.label || `${providerLabel} ${upstreamModel || id}`}`, provider, demo: false,
        supportsReasoning, reasoning, gatewayBaseUrl: gateway, token: c.token,
      };
    }
    // A malformed named selection is never an authorization to start the
    // legacy local model or another paid provider.
    if(named||c.unavailable)return {model:CODE_MODEL_ID,modelLabel:'kaka-code · 编程模型（不可用）',upstreamModel:null,mode:'model-unavailable',modeLabel:'编程模型暂不可用',provider:null,demo:false,unavailable:true,supportsReasoning:false,reasoning:null,gatewayBaseUrl:null,token:null};
    return {
      model: MODEL_ID, modelLabel: 'kaka-local 本地演示模型', upstreamModel: null, mode: 'hermes-local-demo',
      modeLabel: 'Hermes Agent · kaka-local 本地演示模型', provider: 'local', demo: true,
      supportsReasoning: false, reasoning: null, gatewayBaseUrl: null, token: null,
    };
  }

  _modelMeta() {
    const { model, modelLabel, upstreamModel, mode, modeLabel, provider, demo, supportsReasoning, reasoning,unavailable } = this._modelProfile();
    return { model, modelLabel, upstreamModel, mode, modeLabel, provider, demo, supportsReasoning, reasoning: reasoning ? { ...reasoning } : null,modelUnavailable:unavailable===true };
  }

  // 仅由进程内的已验证模型配置生成，不接收渲染层传入的 YAML。
  _renderConfig(model) {
    if(model.unavailable)throw Error('编程模型不可用，请主动重新选择。');
    const modelYaml = model.demo ? [
      `  default: "${MODEL_ID}"`,
      '  provider: "custom"',
      `  base_url: "http://127.0.0.1:${this.modelPort}/v1"`,
      '  api_key: "kaka-local-key"',
    ] : [
      `  default: "${model.upstreamModel || model.model}"`,
      '  provider: "custom"',
      `  base_url: "${model.gatewayBaseUrl}"`,
      // 只写变量引用：真实值仅存在 Hermes 进程环境中，config.yaml 不落明文令牌。
      '  api_key: "${KAKA_GATEWAY_TOKEN}"',
    ];
    const reasoningYaml = model.supportsReasoning ? [
      'agent:',
      `  reasoning_effort: "${model.reasoning.thinking ? model.reasoning.effort : 'none'}"`,
    ] : [];
    return [
      'model:',
      ...modelYaml,
      '  context_length: 131072',
      // 思考过程与工具参数共享输出预算；Flash 开启思考时需要留足空间，避免工具调用被截断。
      `  max_tokens: ${model.supportsReasoning ? 8192 : 2048}`,
      ...reasoningYaml,
      'terminal:',
      '  backend: local',
      'memory:',
      '  memory_enabled: false',
      '  user_profile_enabled: false',
      'display:',
      '  personality: kawaii',
      '',
    ].join('\n');
  }

  status() {
    return {
      state: this.state, stage: this.stage, error: this.error, ready: this.state === 'ready' && this.wsOpen,
      version: this.version, ...this._modelMeta(), engine: 'hermes-agent', tools: ['read_file', 'write_file', 'patch', 'search_files'],
      active: this.active ? { taskId: this.active.taskId, projectId: this.active.projectId } : null,
    };
  }

  _python() {
    const override = !this.app?.isPackaged&&process.env.KAKA_PYTHON;
    if (override) return { cmd: override, env: {}, bundled: false };
    if (this.pythonPath) {
      if (!fs.existsSync(this.pythonPath)) throw new Error('本机运行环境缺少 Python 解释器');
      if(this.app?.isPackaged&&process.platform==='win32')assertPe64(this.pythonPath);
      const site = this.sitePackages || path.join(this.engineRoot,'.venv',...(process.platform==='win32'?['Lib','site-packages']:['lib','python3.12','site-packages']));
      if (!fs.existsSync(site)) throw new Error(`本机运行环境缺少 Python 依赖：${site}`);
      // 不使用开发机 venv / site-packages 的绝对路径；只加载本次启动时被校验过的已安装环境。
      return { cmd: this.pythonPath, env: { PYTHONPATH: `${site}${path.delimiter}${this.engineRoot}`, PYTHONNOUSERSITE: '1', PYTHONUTF8: '1' }, bundled: false, installed: true };
    }
    if (this.app?.isPackaged) {
      throw new Error('本机 Hermes 运行环境尚未准备完成，请稍候或重新检查下载。');
    }
    const venvPython = path.join(this.engineRoot,'.venv',...(process.platform==='win32'?['Scripts','python.exe']:['bin','python']));
    if (fs.existsSync(venvPython)) return { cmd: venvPython, env: {}, bundled: false };
    throw new Error(`没有找到 Hermes 的 Python 运行环境（${venvPython}）。`);
  }

  // 供工作区内置终端复用同一份已校验的 Python；不启动 Hermes，也不接触模型凭证。
  pythonCommand() {
    return this._python();
  }

  async start() {
    if (this.stopping) return this.status();
    if (this.state === 'ready' && this.wsOpen) return this.status();
    if (this.startPromise) return this.startPromise;
    this.startPromise = this._start().finally(() => { this.startPromise = null; });
    return this.startPromise;
  }

  async _start() {
    this.state = 'starting';
    this.error = null;
    this.needsRestart = true;
    this.stopping = false;
    try {
      if (this.ws) { try { this.ws.terminate(); } catch { /* ignore */ } this.ws = null; }
      this.wsOpen = false;
      const py = this._python();
      const inheritedEnv={...process.env};
      if(py.installed)for(const k of Object.keys(inheritedEnv))if(/^(?:PYTHON|DYLD_|LD_)/i.test(k))delete inheritedEnv[k];
      const model = this._modelProfile();
      if(model.unavailable)throw Error('编程模型不可用，请主动重新选择。');
      const modelScript = path.join(this.overlayDir, 'hermes_local_model.py');
      const engineEntry = path.join(this.engineRoot, 'hermes_cli', 'web_server.py');
      if (model.demo && !fs.existsSync(modelScript)) throw new Error(`缺少 Hermes 本地模型入口：${modelScript}`);
      if (!fs.existsSync(engineEntry)) throw new Error(`缺少上游 hermes-agent 源码：${engineEntry}`);

      this.modelPort = model.demo ? (Number(process.env.KAKA_MODEL_PORT) || await freePort()) : null;
      if (this.stopping) return this.status();
      this.hermesPort = Number(process.env.KAKA_HERMES_PORT) || await freePort();
      if (this.stopping) return this.status();
      this.token = crypto.randomBytes(24).toString('hex');

      fs.mkdirSync(this.hermesHome, { recursive: true });
      fs.writeFileSync(path.join(this.hermesHome, 'config.yaml'), this._renderConfig(model));
      const soul = path.join(this.overlayDir, 'home', 'SOUL.md');
      if (fs.existsSync(soul)) fs.copyFileSync(soul, path.join(this.hermesHome, 'SOUL.md'));

      if (model.demo) {
        // 1) 本地 OpenAI-compatible 测试模型（只负责推理/工具调用决策）
        this.stage = '启动本地测试模型';
        this._gatewayEvent();
        if (this.stopping) return this.status();
        this.modelProcess = spawn(py.cmd, ['-u', modelScript, '--port', String(this.modelPort)], {
          cwd: this.overlayDir,
          env: { ...inheritedEnv, ...py.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', KAKA_MODEL_ID: MODEL_ID },
          stdio: ['ignore', 'pipe', 'pipe'],windowsHide:true,shell:false,
        });
        this._wireChild(this.modelProcess, 'local-model', '本地测试模型');
        await this._waitFor(async () => {
          if (this.modelProcess.exitCode !== null) throw new Error(`本地测试模型提前退出（退出码 ${this.modelProcess.exitCode}）`);
          const r = await fetch(`http://127.0.0.1:${this.modelPort}/health`, { signal: AbortSignal.timeout(1000) });
          return r.ok;
        }, process.platform==='win32'?45000:20000, '本地测试模型启动超时');
        if (this.stopping) return this.status();
      } else {
        this.modelProcess = null;
        this.stage = `连接云端 ${REAL_PROVIDER_LABELS[model.provider]} 网关（${model.upstreamModel || model.model}）`;
        this._gatewayEvent();
        this._record('model', `using cloud ${model.provider} proxy for ${model.model} -> ${model.upstreamModel}`);
      }

      // 2) 上游真正的 hermes-agent 网关（FastAPI + tui_gateway）
      this.stage = '启动 Hermes Agent 网关';
      this._gatewayEvent();
      const serverCode = `from hermes_cli.web_server import start_server; start_server(host='127.0.0.1', port=${this.hermesPort}, open_browser=False)`;
      const hermesEnv = {
        ...inheritedEnv, ...py.env,
        HERMES_HOME: this.hermesHome,
        HERMES_TUI_TOOLSETS: 'file',
        HERMES_DASHBOARD_SESSION_TOKEN: this.token,
        PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1',
      };
      delete hermesEnv.OPENAI_API_KEY;
      delete hermesEnv.KAKA_GATEWAY_TOKEN;
      if (!model.demo) hermesEnv.KAKA_GATEWAY_TOKEN = model.token;
      if (this.stopping) return this.status();
      this.hermesProcess = spawn(py.cmd, ['-u', '-c', serverCode], {
        cwd: this.engineRoot, env: hermesEnv, stdio: ['ignore', 'pipe', 'pipe'],windowsHide:true,shell:false,
      });
      this._wireChild(this.hermesProcess, 'hermes', 'Hermes 网关');
      let statusJson = null;
      await this._waitFor(async () => {
        if (this.hermesProcess.exitCode !== null) throw new Error(`Hermes 网关提前退出（退出码 ${this.hermesProcess.exitCode}）`);
        const r = await fetch(`http://127.0.0.1:${this.hermesPort}/api/status`, { signal: AbortSignal.timeout(1000) });
        if (!r.ok) return false;
        statusJson = await r.json().catch(() => null);
        return Boolean(statusJson);
      }, process.platform==='win32'?120000:45000, 'Hermes 网关启动超时');
      if (this.stopping) return this.status();
      this.version = String(statusJson?.version || '0.18.21');
      this._record('hermes', `upstream hermes-agent ${this.version} ready at 127.0.0.1:${this.hermesPort}`);

      // 3) 主进程作为 JSON-RPC 客户端接入真实 WS 网关
      this.stage = '连接 Hermes WebSocket 网关';
      this._gatewayEvent();
      if (this.stopping) return this.status();
      await this._connect();
      if (this.stopping) return this.status();
      this.state = 'ready';
      this.stage = '网关就绪';
      this._gatewayEvent();
      return this.status();
    } catch (e) {
      if (this.stopping) return this.status();
      this.state = 'error';
      this.error = String(e.message || e);
      this.stage = '启动失败';
      this._record('error', this.error);
      this._stopChildren();
      this._gatewayEvent();
      return this.status();
    } finally {
      // shutdown 可能在任意 await 期间发生；即使某个取消分支后来创建了子进程，也必须回收。
      if (this.stopping) this._stopChildren();
    }
  }

  _wireChild(child, tag, label) {
    let buf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (line.trim()) this._record(tag, line);
      }
    });
    let errbuf = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
      errbuf += chunk;
      let i;
      while ((i = errbuf.indexOf('\n')) >= 0) {
        const line = errbuf.slice(0, i); errbuf = errbuf.slice(i + 1);
        if (line.trim()) this._record(tag + ':err', line);
      }
    });
    child.on('error', (e) => {
      this._record(tag + ':err', `${label}进程错误：${e.message}`);
    });
    child.on('exit', (code, signal) => {
      if (this.stopping) return;
      if (this.state === 'ready' || this.state === 'starting') {
        const detail = `${label}进程意外退出（${signal || `退出码 ${code}`}）`;
        this._record('error', detail);
        this.state = 'error';
        this.error = detail;
        this.stage = '引擎异常退出';
        this._failActive(detail);
        this._gatewayEvent();
      }
    });
  }

  async _waitFor(predicate, timeoutMs, message) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.stopping) { const err = new Error('Hermes 运行时已停止'); err.code = 'KAKA_RUNTIME_STOPPED'; throw err; }
      try { if (await predicate()) return true; } catch { /* keep polling */ }
      await sleep(180);
    }
    throw new Error(message);
  }

  _connect() {
    return new Promise((resolve, reject) => {
      const url = `ws://127.0.0.1:${this.hermesPort}/api/ws?token=${encodeURIComponent(this.token)}`;
      const ws = new WebSocket(url, { perMessageDeflate: false, handshakeTimeout: 8000 });
      this.ws = ws;
      let opened = false;
      ws.on('open', () => {
        if (this.stopping || this.ws !== ws) { try { ws.terminate(); } catch { /* ignore */ } reject(new Error('Hermes 运行时已停止')); return; }
        opened = true; this.wsOpen = true; resolve();
      });
      ws.on('message', (data) => this._onGatewayMessage(data));
      ws.on('error', (e) => {
        this._record('ws:err', e.message || String(e));
        if (!opened) reject(new Error(`无法连接 Hermes WebSocket 网关：${e.message}`));
      });
      ws.on('close', () => {
        this.wsOpen = false;
        for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('Hermes 网关连接已关闭')); }
        this.pending.clear();
        if (!this.stopping && this.state === 'ready') {
          this.state = 'error'; this.error = 'Hermes 网关连接已断开'; this.stage = '引擎连接断开';
          this._failActive(this.error); this._gatewayEvent();
        }
      });
    });
  }

  _rpc(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || !this.wsOpen) { reject(new Error('Hermes 网关尚未就绪')); return; }
      const id = ++this.rpcId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Hermes 调用 ${method} 超时`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), (err) => {
        if (err) { clearTimeout(timer); this.pending.delete(id); reject(err); }
      });
    });
  }

  _onGatewayMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id); this.pending.delete(msg.id); clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error))); else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'event' && msg.params) this._onGatewayEvent(msg.params);
  }

  _onGatewayEvent(params) {
    const type = params.type;
    const payload = params.payload && typeof params.payload === 'object' ? params.payload : {};
    const sid = params.session_id || payload.session_id || null;
    const active = this.active;
    if (!active || !sid || sid !== active.sessionId) {
      // session.title 是 Hermes 自己维护的标题，不参与当前对话流
      return;
    }
    const base = { task: active.taskId, projectId: active.projectId, sessionId: sid, ...active.context };
    switch (type) {
      case 'message.start':
        this._emit({ ...base, type: 'status', text: `${this.persona}正在思考…` });
        break;
      case 'thinking.delta':
      case 'reasoning.delta':
        if (!active.thinkingNoticeShown) {
          active.thinkingNoticeShown = true;
          this._emit({ ...base, type: 'status', text: `${this.persona}正在思考…` });
        }
        break;
      case 'message.delta': {
        const delta = typeof payload.text === 'string' ? payload.text : '';
        if (delta) { active.liveText += delta; this._emit({ ...base, type: 'chunk', text: delta }); }
        break;
      }
      case 'tool.generating':
        this._emit({ ...base, type: 'tool', phase: 'preparing', name: payload.name || 'tool' });
        break;
      case 'tool.start':
        this._emit({ ...base, type: 'tool', phase: 'start', name: payload.name || 'tool', context: String(payload.context || '').slice(0, 160), toolId: payload.tool_id || payload.toolId || '' });
        break;
      case 'tool.progress':
        this._emit({ ...base, type: 'tool', phase: 'progress', name: payload.name || payload.tool || '', context: String(payload.context || payload.message || '').slice(0, 160) });
        break;
      case 'tool.complete': {
        const args = payload.args && typeof payload.args === 'object' ? payload.args : {};
        const name = payload.name || 'tool';
        // 注意：args.content 可能包含整份作品源码；不把它经 IPC 发给渲染层。
        this._emit({ ...base, type: 'tool', phase: 'complete', name, path: typeof args.path === 'string' ? args.path : null, toolId: payload.tool_id || '' });
        if (name === 'write_file' || name === 'patch') {
          this._emit({ ...base, type: 'file', path: typeof args.path === 'string' ? args.path : null, action: 'updated' });
        }
        break;
      }
      case 'message.complete': {
        const reply = typeof payload.text === 'string' && payload.text ? payload.text : active.liveText.trim();
        const status = payload.status || 'complete';
        const out = { ...base, type: 'done', reply, status, usage: this._safeUsage(payload.usage) };
        if (status === 'interrupted' || active.interrupted) out.type = 'cancelled';
        this.active = null;
        this._emit(out);
        break;
      }
      case 'error': {
        const rate=gatewayRateError(payload);
        this._failActive(rate?.message||String(payload.message||'Hermes Agent 运行出错').slice(0,600),rate);
        break;
      }
      default:
        break;
    }
  }

  _safeUsage(u) {
    if (!u || typeof u !== 'object') return null;
    const pick = ['input', 'output', 'reasoning', 'prompt', 'completion', 'total', 'calls', 'context_used', 'context_max', 'context_percent'];
    const out = {};
    for (const k of pick) if (typeof u[k] === 'number') out[k] = u[k];
    return out;
  }

  _failActive(message,rate=null) {
    if(!this.active)return;
    const a=this.active;this.active=null;
    this._emit({type:'error',task:a.taskId,projectId:a.projectId,sessionId:a.sessionId,...a.context,message,...(rate?{code:rate.code,...(rate.retry_after!==undefined?{retry_after:rate.retry_after}:{})}:{})});
  }

  async submit({ projectId, projectPath, title, text, epoch, generation, requestId, shouldContinue = () => true }) {
    // Context is supplied by native main, not by the remote model or current
    // renderer. Every event belongs to the exact submitted local turn.
    const context={epoch,generation,requestId};
    const canceled=()=>!shouldContinue()||this.stopping;
    const canceledResult=()=>({ok:false,code:"cancelled",error:"本次创作已取消。"});
    if(canceled())return canceledResult();
    if (this.state !== 'ready' || !this.wsOpen) {
      if (this.startPromise) {
        const st = await this.startPromise;
        if (!st.ready) return { ok: false, error: st.error || 'Hermes 引擎尚未就绪，请稍后再试。' };
      } else
      if (this.state === 'idle' || this.state === 'error') {
        const st = await this.start();
        if (!st.ready) return { ok: false, error: st.error || 'Hermes 引擎尚未就绪，请稍后再试。' };
      } else {
        return { ok: false, error: 'Hermes 引擎正在启动，请稍候…' };
      }
    }
    if(canceled())return canceledResult();
    if (this.active) return { ok: false, error: `${this.persona}正在完成上一个作品，请等它做完或先点停止。`, code: 'engine_busy' };
    const instruction = String(text || '').trim();
    if (!instruction) return { ok: false, error: `先告诉${this.persona}你想做什么吧。` };
    if (instruction.length > 4000) return { ok: false, error: '一次说得太多啦，请精简到 4000 字以内。' };

    let sess = this.sessions.get(projectId);
    let created = false;
    try {
      if (!sess) {
        // 过期的工作目录（项目被删）需要清理映射
        const r = await this._rpc('session.create', { title: String(title || '我的新创意').slice(0, 40), cwd: projectPath }, 30000);
        if (!r || !r.session_id) throw new Error('Hermes 未返回会话 ID');
        if(canceled())return canceledResult();
        sess = { sessionId: r.session_id, cwd: projectPath };
        this.sessions.set(projectId, sess);
        this.sessionProjects.set(sess.sessionId, projectId);
        created = true;
      }
      if(canceled())return canceledResult();
      const taskId = `${projectId}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      this.active = { taskId, projectId, sessionId: sess.sessionId, text: instruction, liveText: '', startedAt: nowIso(), interrupted: false, thinkingNoticeShown: false,context };
      const modelMeta = this._modelMeta();
      this._emit({ type: 'started', task: taskId, projectId, sessionId: sess.sessionId, mode: 'hermes-agent', ...modelMeta,...context });
      if(canceled()){this.active=null;return canceledResult();}
      const r = await this._rpc('prompt.submit', { session_id: sess.sessionId, text: instruction }, 30000);
      if (!r || !['streaming', 'ok', 'queued'].includes(r.status)) {
        // 有些版本返回 queued/ok，若没有明确错误则继续等事件
      }
      return { ok: true, taskId, sessionId: sess.sessionId, mode: 'hermes-agent', ...this._modelMeta(), engineVersion: this.version, createdSession: created };
    } catch (e) {
      const message = `无法提交给 Hermes Agent：${e.message}`;
      if (this.active && this.active.projectId === projectId) this._failActive(message);
      else this._emit({ type: 'error',projectId,...context,message });
      return { ok: false, error: message };
    }
  }

  async interrupt(taskId) {
    const a = this.active;
    if (!a || (taskId && a.taskId !== taskId)) return { ok: true };
    a.interrupted = true;
    try { await this._rpc('session.interrupt', { session_id: a.sessionId }, 8000); } catch (e) { this._record('interrupt', e.message); }
    // 让 Hermes 完成中断收尾并发出 message.complete；短暂等待，若事件已到会走 cancelled。
    for (let i = 0; i < 12 && this.active === a; i++) await sleep(80);
    if (this.active === a) {
      this.active = null;
      this._emit({ type: 'cancelled',task:a.taskId,projectId:a.projectId,sessionId:a.sessionId,...a.context });
    }
    return { ok: true };
  }

  forgetProject(projectId) {
    const s = this.sessions.get(projectId);
    if (!s) return;
    this.sessions.delete(projectId);
    this.sessionProjects.delete(s.sessionId);
    if (this.wsOpen) this._rpc('session.close', { session_id: s.sessionId }, 5000).catch(() => {});
  }

  _stopChildren() {
    for (const child of [this.modelProcess, this.hermesProcess]) {
      if (!child || child.exitCode!=null || child.signalCode!=null || this.retiringChildren.has(child)) continue;
      const rec={timer:null};
      const done=()=>{
        if(rec.timer)clearTimeout(rec.timer);
        child.removeListener('exit',done);child.removeListener('close',done);
        this.retiringChildren.delete(child);
      };
      this.retiringChildren.set(child,rec);child.once('exit',done);child.once('close',done);
      // Signal only the ChildProcess handle we launched. A successful kill
      // call is not evidence that the process has stopped writing files.
      try { child.kill('SIGTERM'); } catch { /* wait for actual exit */ }
      if(this.retiringChildren.has(child)){
        rec.timer=setTimeout(()=>{try{if(child.exitCode==null&&child.signalCode==null)child.kill('SIGKILL');}catch{/* wait for actual exit */}},1200);
        rec.timer.unref?.();
      }
    }
    this.modelProcess = null;
    this.hermesProcess = null;
  }

  async _waitForChildExit(timeoutMs){
    const end=Date.now()+timeoutMs;
    while(this.retiringChildren.size){
      for(const child of this.retiringChildren.keys()){
        if(child.exitCode!=null||child.signalCode!=null){
          const rec=this.retiringChildren.get(child);if(rec?.timer)clearTimeout(rec.timer);
          this.retiringChildren.delete(child);
        }
      }
      if(!this.retiringChildren.size)return;
      if(Date.now()>=end)throw Object.assign(new Error('无法确认 Hermes 子进程已经退出；为保护作品，不能继续文件恢复。'),{code:'runtime_exit_unconfirmed'});
      await sleep(Math.min(40,Math.max(1,end-Date.now())));
    }
  }

  async shutdown({exitTimeoutMs=5000}={}) {
    this.stopping = true;
    this.state = 'stopping';
    if (this.active) {
      const a = this.active; this.active = null;
      this._emit({ type: 'cancelled',task:a.taskId,projectId:a.projectId,sessionId:a.sessionId,...a.context });
    }
    try { if (this.ws && this.wsOpen) this.ws.close(); } catch { /* ignore */ }
    try { this.ws?.terminate(); } catch { /* ignore */ }
    this.ws = null; this.wsOpen = false;
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('应用正在退出')); }
    this.pending.clear();
    this.sessions.clear();this.sessionProjects.clear();
    this._stopChildren();
    // Startup checks stopping before every spawn; any already launched child
    // remains tracked even if an earlier startup error initiated termination.
    // Do not return while a real child can still write into a restored tree.
    for(const [child,rec] of this.retiringChildren){if(!rec.timer)try{child.kill('SIGKILL');}catch{/* still unconfirmed */}}
    await this._waitForChildExit(Math.max(40,Math.min(15000,Number(exitTimeoutMs)||5000)));
  }
}

module.exports = { HermesRuntime, MODEL_ID };
