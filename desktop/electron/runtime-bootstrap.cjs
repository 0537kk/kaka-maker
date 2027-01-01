// 咔咔创客 · 启动时自动检查 / 下载 / 校验 / 补全本机 Hermes 运行环境
//
// Mac 和 Windows 优先使用随包的运行时，缺少归档时仍能通过服务端补全。
// 每次启动都会检查 <userData>/runtime-env：缺失、过期、损坏或残缺时，从咔咔自己的
// 运行时镜像流式下载归档，校验 SHA-256 后解压到同目录临时区，再原子切换为正式环境。
//
// 这里只安装我们自有的运行时归档；不调用原版 AI魔法学院的服务器或安装脚本。
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MARKER_NAME = '.kaka-runtime-installed.json';
const {validateRuntimeManifest,preflightRuntimeArchive,assertPe64,systemTarPath,activateRuntimeDirectory}=require('./runtime-platform.cjs');
const {isDefaultBrand}=require('./brand-identity.cjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(file);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

function safeRel(rel) {
  const raw = String(rel || '').replace(/\\/g, '/');
  const norm = path.posix.normalize(raw);
  if (!raw || norm === '.' || norm === '..' || norm.startsWith('/') || norm.startsWith('../') || norm.includes('\0')) throw new Error('运行环境清单包含非法路径');
  return norm;
}

function safeUrl(base, file, {windows=false}={}) {
  let u;
  try {
    u=new URL(base);
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||/[?#]/.test(String(base)))throw Error('invalid');
    if(windows&&u.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw Error('insecure');
    // URL normalization cannot change the fixed manifest filename or origin.
    u.pathname=u.pathname.replace(/\/+$/,'')+'/'+encodeURIComponent(file);return u.toString();
  } catch {throw Error(windows?'Windows 运行时镜像须为 HTTPS 或本机回环 HTTP，且不得包含凭据或查询参数':'运行时镜像地址无效');}
}

function friendlyError(err) {
  const msg = String((err && err.message) || err || '未知错误');
  // _download 已整理过的错误在 _fail 再经过这里时保持不变，避免“连接不上…（运行时下载失败：连接不上…）”套娃。
  if (/^(运行时下载失败：|连接不上运行时镜像（|下载超时（)/.test(msg)) return msg.slice(0, 300);
  if (/aborted|timeout|timed out|abort/i.test(msg)) return `下载超时（${msg.slice(0, 120)}）`;
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|network|socket/i.test(msg)) return `连接不上运行时镜像（${msg.slice(0, 120)}）`;
  return msg.slice(0, 300);
}

class RuntimeBootstrap {
  constructor({ app, userData, manifestPath, manifest = null, rootDir, expectedBrand=null, mirrorBases = [], onEvent, log = () => {}, downloadTimeoutMs }) {
    this.app = app;
    this.userData = userData;
    this.manifestPath = manifestPath;
    this._manifestOverride = manifest;
    this.expectedBrand=expectedBrand;
    this.rootDir = (!app?.isPackaged && (rootDir || process.env.KAKA_RUNTIME_DIR)) || path.join(userData, 'runtime-env');
    this.mirrorBases = (Array.isArray(mirrorBases) ? mirrorBases : []).map((s) => String(s || '').trim()).filter(Boolean);
    this.onEvent = onEvent || (() => {});
    this.log = log;
    this.downloadTimeoutMs = Math.min(180000,Math.max(1000,Number(downloadTimeoutMs || (!app?.isPackaged && process.env.KAKA_RUNTIME_DOWNLOAD_TIMEOUT_MS)) || 60000));
    this.state = 'idle';
    this.stage = '尚未检查';
    this.progress = 0;
    this.error = null;
    this.received = 0;
    this.total = 0;
    this.source = null;
    this.attempt = 0;
    this.mirror = null;
    this.manifest = null;
    this.env = null;
    this.installedAt = null;
    this.archiveSha256 = null;
    this.cancelled = false;
    this.abort = null;
    this.child = null;
    this.staging = null;
    this.downloadDir = null;
    this.ensurePromise = null;
  }

  status() {
    const m = this.manifest || this._manifestOverride || {};
    return {
      state: this.state, stage: this.stage, progress: this.progress, error: this.error,
      received: this.received, total: this.total, source: this.source, attempt: this.attempt,
      mirror: this.mirror, runtimeVersion: m.runtimeVersion || null, engineVersion: m.engineVersion || null,
      archiveSha256: this.archiveSha256 || (m.archive && m.archive.sha256) || null,
      installedAt: this.installedAt || null, rootDir: this.rootDir,
      manifestName: m.name || null, model: (m.model && m.model.id) || m.model || null,
    };
  }

  _emit(patch = {}) {
    Object.assign(this, patch);
    const evt = { type: 'bootstrap', ...this.status() };
    try { this.onEvent(evt); } catch { /* renderer may not exist yet */ }
  }

  _log(line) {
    try { this.log(`[runtime-bootstrap] ${line}`); } catch { /* ignore */ }
  }

  _loadManifest() {
    let m = this._manifestOverride;
    if (!m) {
      if (!this.manifestPath) throw new Error('缺少运行时清单（runtime-manifest.json）');
      try { const st=fs.statSync(this.manifestPath); if(!st.isFile()||st.size>1024*1024)throw Error('invalid manifest');m = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8')); } catch { throw new Error('读取运行时清单失败'); }
    }
    validateRuntimeManifest(m,{platform:process.platform,arch:process.arch});
    if(this.expectedBrand){
      const b=m.brand||{},expected=this.expectedBrand;
      const legacy=isDefaultBrand(expected)&&b.slug===undefined&&b.product_id===undefined;
      if(!legacy&&(b.slug!==expected.slug||b.product_id!==expected.product_id))throw Error('运行环境清单品牌与当前应用身份不匹配，未访问镜像。');
    }
    return m;
  }

  _checkRoot(root, manifest, { requireMarker = true } = {}) {
    const win=manifest.schema===2;
    let rootStat;
    try{rootStat=fs.lstatSync(root);}catch(e){return {ok:false,reason:e.code==='ENOENT'?'missing':'corrupt',detail:'本机运行环境目录不可用'};}
    if(!rootStat.isDirectory()||rootStat.isSymbolicLink())return {ok:false,reason:'corrupt',detail:'本机运行环境目录不是普通目录'};
    const markerPath = path.join(root, MARKER_NAME);
    let marker = null;
    if (requireMarker) {
      try {const st=fs.lstatSync(markerPath);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16384)throw Error('invalid marker');marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')); } catch { return { ok: false, reason: 'incomplete', detail: '运行环境安装记录缺失' }; }
      if (marker.schema !== manifest.schema || marker.archiveSha256 !== manifest.archive.sha256 || marker.runtimeVersion !== manifest.runtimeVersion ||
          (win && (marker.platform!==manifest.platform||marker.arch!==manifest.arch||marker.pythonVersion!==manifest.pythonVersion))) return { ok: false, reason: 'outdated', detail: '运行环境平台或版本需要更新' };
      if (marker.bytes !== manifest.archive.bytes) return { ok: false, reason: 'incomplete', detail: '运行环境安装记录不完整' };
    }
    // Critical paths must walk regular directories and files; no links or
    // reparse aliases may point outside the verified runtime root.
    const locate=(rel,dir=false)=>{
      const parts=rel.split('/');let at=root;const realRoot=win?fs.realpathSync.native(root):null;
      for(let i=0;i<parts.length;i++){
        const parent=at;at=path.join(at,parts[i]);
        if(win&&!fs.readdirSync(parent).includes(parts[i]))throw Error('alias');
        const st=fs.lstatSync(at),isDir=dir||i<parts.length-1;
        if(st.isSymbolicLink()||!(isDir?st.isDirectory():st.isFile()&&st.nlink===1))throw Error('invalid runtime path');
        if(win&&fs.realpathSync.native(at)!==path.join(realRoot,...parts.slice(0,i+1)))throw Error('reparse alias');
      }
      return {file:at,stat:fs.lstatSync(at)};
    };
    try{locate(manifest.engineRoot,true);locate(manifest.sitePackages,true);}
    catch{return {ok:false,reason:'corrupt',detail:'运行环境启动目录缺失或存在链接'};}
    for (const item of manifest.checks) {
      let abs,st;
      try { const located=locate(item.path);abs=located.file;st=located.stat; } catch { return {ok:false,reason:'incomplete',detail:`缺少或无法安全访问 ${item.path}`}; }
      if (st.size !== item.bytes) return { ok: false, reason: 'corrupt', detail: `${item.path} 大小不符` };
      try{
        if(win&&(item.path===manifest.python||item.path==='runtime/python/python312.dll'))assertPe64(abs);
        else if(item.path===manifest.python)fs.accessSync(abs,fs.constants.X_OK);
      }catch{return {ok:false,reason:'corrupt',detail:'Python 解释器架构无效或不可执行'};}
    }
    return { ok: true, marker: marker || null, detail: requireMarker ? '运行环境完整' : '解压内容检查通过' };
  }

  async _verifyChecksums(root, manifest) {
    for (const item of manifest.checks) {
      const rel = safeRel(item.path);
      const abs = path.join(root, ...rel.split('/'));
      let actual;
      try { actual = await sha256File(abs); } catch { return { ok: false, reason: 'incomplete', detail: `无法读取 ${rel}` }; }
      if (actual !== String(item.sha256).toLowerCase()) return { ok: false, reason: 'corrupt', detail: `${rel} 校验失败` };
    }
    return { ok: true };
  }

  _envAt(root, manifest) {
    return {
      root, engineRoot: path.join(root, ...safeRel(manifest.engineRoot).split('/')),
      python: path.join(root, ...safeRel(manifest.python).split('/')),
      sitePackages: path.join(root, ...safeRel(manifest.sitePackages).split('/')),
    };
  }

  async _inspect(manifest) {
    const quick = this._checkRoot(this.rootDir, manifest);
    if (!quick.ok) return quick;
    const sum = await this._verifyChecksums(this.rootDir, manifest);
    if (!sum.ok) return sum;
    if(manifest.schema===2){try{await this._probePython(this.rootDir,manifest);}catch{return {ok:false,reason:'corrupt',detail:'Windows Python 平台或依赖自检失败'};}}
    return quick;
  }

  async ensure() {
    if (this.ensurePromise) return this.ensurePromise;
    this.cancelled = false;
    this.ensurePromise = this._ensure().finally(() => { this.ensurePromise = null; });
    return this.ensurePromise;
  }

  cancel() {
    this.cancelled = true;
    try { this.abort?.abort(new Error('cancelled')); } catch { /* ignore */ }
    try { if (this.child && this.child.exitCode === null) this.child.kill('SIGTERM'); } catch { /* ignore */ }
  }

  async _copyPortableArchive(manifest, destination) {
    if (!this.app?.isPackaged || !this.manifestPath) return false;
    // The manifest is platform-validated. Mac stores the archive inside the
    // signed .app, while Windows ships the mirror next to the app folder.
    const resources = path.dirname(this.manifestPath);
    const dir = manifest.schema === 2 ? path.resolve(resources, '..', '..', 'runtime-mirror') : resources;
    const { file, bytes, sha256 } = manifest.archive;
    const source = path.join(dir, file);
    try {
      const directory = await fsp.lstat(dir);
      if (!directory.isDirectory() || directory.isSymbolicLink()) return false;
      const st = await fsp.lstat(source);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) return false;
      if (st.size !== bytes) throw new Error('随包运行时大小不符，请重新解压完整的应用包');
    } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
    this._emit({state:'verifying',progress:12,stage:'正在校验随包的 Hermes 运行时',total:bytes});
    await fsp.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
    if ((await fsp.stat(destination)).size !== bytes || await sha256File(destination) !== sha256) {
      throw new Error('随包运行时 SHA-256 校验失败，请重新解压完整的应用包');
    }
    this.archiveSha256 = sha256;
    return true;
  }

  async _ensure() {
    this.error = null; this.received = 0; this.total = 0; this.source = null; this.attempt = 0; this.mirror = null;
    this.archiveSha256 = null; this.installedAt = null; this.env = null;
    this._emit({ state: 'checking', progress: 1, stage: '检查本机运行环境' });
    let manifest;
    try { manifest = this._loadManifest(); this.manifest = manifest; } catch (e) { return this._fail(e); }
    this._emit({ state: 'checking', progress: 3, stage: '检查本机运行环境', runtimeVersion: manifest.runtimeVersion, engineVersion: manifest.engineVersion });

    // 1) 每次启动都检查：安装记录、版本、关键文件、可执行权限与关键文件 SHA-256。
    const checked = await this._inspect(manifest);
    if (this.cancelled) throw this._cancelled();
    if (checked.ok) {
      const env = this._envAt(this.rootDir, manifest);
      this.env = env;
      this.installedAt = checked.marker?.installedAt || null;
      this.archiveSha256 = checked.marker?.archiveSha256 || manifest.archive.sha256;
      this._emit({ state: 'ready', progress: 100, stage: '本机运行环境已就绪', source: 'cache', error: null });
      this._log(`cached runtime ok · ${manifest.runtimeVersion} · ${this.rootDir}`);
      return { ok: true, source: 'cache', env, manifest, status: this.status() };
    }
    this._emit({ state: 'checking', progress: 5, stage: checked.reason === 'missing' ? '首次启动：本机还没有运行环境，将自动补全' : `运行环境${checked.detail || '需要修复'}，将自动补全`, error: null });
    this._log(`runtime check -> ${checked.reason}: ${checked.detail}`);

    const parent = path.dirname(this.rootDir);
    fs.mkdirSync(parent, { recursive: true });
    const stamp = `${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    this.downloadDir = path.join(parent, `.kaka-runtime-download-${stamp}`);
    fs.mkdirSync(this.downloadDir, { mode:0o700 });
    const archivePath = path.join(this.downloadDir, path.basename(manifest.archive.file));

    try {
      // 2) 流式下载，多镜像地址依次回退，边下边算 SHA-256。
      let lastError = null;
      const portable = await this._copyPortableArchive(manifest, archivePath);
      if (!portable && !this.mirrorBases.length) throw new Error('没有配置运行时镜像地址');
      let downloaded = portable;
      const file = manifest.archive.file;
      const expectedBytes = Number(manifest.archive.bytes);
      const expectedSha = String(manifest.archive.sha256).toLowerCase();
      for (let index = 0; index < this.mirrorBases.length && !downloaded; index += 1) {
        const base = this.mirrorBases[index];
        if (this.cancelled) throw this._cancelled();
        let url;
        try { url = safeUrl(base,file,{windows:manifest.schema===2}); } catch (e) { lastError = e; continue; }
        this.attempt = index + 1;
        this.received = 0; this.total = expectedBytes; this.source = null; this.mirror = base;
        this._emit({ state: 'downloading', progress: 6, stage: this.attempt > 1 ? `正在从备用镜像重试（${this.attempt}/${this.mirrorBases.length}）` : '正在下载 Hermes 运行时', error: null });
        this._log(`GET ${url}`);
        const ctrl = new AbortController();
        this.abort = ctrl;
        let timedOut = false;
        let timer = null;
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; try { ctrl.abort(new Error('timeout')); } catch { /* ignore */ } }, this.downloadTimeoutMs); };
        try {
          arm();
          const res = await fetch(url, { signal: ctrl.signal, redirect:'error', headers: { 'User-Agent': 'KakaMaker-Bootstrap/1.0', Accept: 'application/octet-stream' } });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          const contentLength = Number(res.headers.get('content-length') || 0);
          this.total = contentLength > 0 ? contentLength : expectedBytes;
          if (contentLength > 0 && contentLength !== expectedBytes) throw new Error(`归档大小不符（期望 ${expectedBytes}，镜像返回 ${contentLength}）`);
          const hash = crypto.createHash('sha256');
          let lastEmitAt = 0;
          const meter = new Transform({
            transform(chunk, _enc, cb) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              received += buf.length;
              if (received > expectedBytes) { cb(new Error('下载内容超出清单大小')); return; }
              hash.update(buf);
              const now = Date.now();
              if (now - lastEmitAt >= 120 || received === expectedBytes) {
                lastEmitAt = now;
                self.received = received;
                const pct = Math.min(80, Math.max(7, Math.floor((received / expectedBytes) * 72) + 6));
                self._emit({ state: 'downloading', progress: pct, received, total: self.total, stage: `正在下载 Hermes 运行时（${Math.floor((received / expectedBytes) * 100)}%）` });
              }
              cb(null, buf);
            },
          });
          const self = this;
          let received = 0;
          // 重新绑定闭包：Transform 的 transform 是普通函数，上面用 self 引用实例。
          // received 必须在 meter 外可读，放到 this._downloadReceived 便于结束校验。
          const out = fs.createWriteStream(archivePath, { flags: 'wx' });
          await pipeline(Readable.fromWeb(res.body), meter, out, { signal: ctrl.signal });
          clearTimeout(timer); timer = null;
          if (this.cancelled) throw this._cancelled();
          if (received !== expectedBytes) throw new Error(`下载不完整（收到 ${received} / ${expectedBytes} 字节）`);
          this._emit({ state: 'verifying', progress: 82, received: expectedBytes, total: expectedBytes, stage: '校验运行环境安装包（SHA-256）' });
          const digest = hash.digest('hex');
          if (digest !== expectedSha) throw new Error('运行时归档 SHA-256 校验失败');
          downloaded = true;
          this.archiveSha256 = digest;
          this._log(`downloaded ${received} bytes · sha256 ${digest.slice(0, 16)}…`);
        } catch (e) {
          lastError = e;
          this._log(`mirror ${index + 1} failed: ${friendlyError(e)}`);
          try { fs.rmSync(archivePath, { force: true }); } catch { /* ignore */ }
          try { if (this.child && this.child.exitCode === null) this.child.kill('SIGTERM'); } catch { /* ignore */ }
          if (this.cancelled) throw this._cancelled();
          if (index < this.mirrorBases.length - 1) { await sleep(180); }
        } finally {
          clearTimeout(timer);
          this.abort = null;
        }
      }
      if (!downloaded) throw new Error(`运行时下载失败：${friendlyError(lastError)}`);

      // 3) 解压到同一父目录下的临时区，绝不直接覆盖正在使用的环境。
      if (this.cancelled) throw this._cancelled();
      this.staging = path.join(parent, `.kaka-runtime-stage-${stamp}`);
      fs.mkdirSync(this.staging, { mode:0o700 });
      this._emit({ state: 'extracting', progress: 88, stage: '解压 Hermes 运行时文件' });
      await this._extract(archivePath, this.staging);

      // 4) 校验解压后的关键文件，并试跑随包 Python 解释器与依赖导入。
      this._emit({ state: 'verifying', progress: 93, stage: '检查解压后的运行环境' });
      const marker = {
        schema: manifest.schema, ...(manifest.schema===2?{platform:manifest.platform,arch:manifest.arch,pythonVersion:manifest.pythonVersion}:{}), installedAt: new Date().toISOString(), runtimeVersion: manifest.runtimeVersion,
        engineVersion: manifest.engineVersion, archiveSha256: expectedSha, bytes: expectedBytes,
        model: manifest.model || null, python: manifest.python,
      };
      fs.writeFileSync(path.join(this.staging, MARKER_NAME), JSON.stringify(marker, null, 2) + '\n',{flag:'wx',mode:0o600});
      const check = this._checkRoot(this.staging, manifest);
      if (!check.ok) throw new Error(`解压结果不完整：${check.detail}`);
      const sums = await this._verifyChecksums(this.staging, manifest);
      if (!sums.ok) throw new Error(`解压结果校验失败：${sums.detail}`);
      await this._probePython(this.staging, manifest);

      // 5) 原子切换（同一文件系统 rename），旧环境只在成功解压后才替换。
      if (this.cancelled) throw this._cancelled();
      this._emit({ state: 'installing', progress: 97, stage: '激活本机运行环境' });
      activateRuntimeDirectory(this.staging,this.rootDir);
      this.staging = null;
      const env = this._envAt(this.rootDir, manifest);
      this.env = env;
      this.installedAt = marker.installedAt;
      this.source = portable ? 'portable' : 'download';
      fs.rmSync(this.downloadDir, { recursive: true, force: true });
      this.downloadDir = null;
      this._emit({ state: 'ready', progress: 100, stage: '本机运行环境已自动补全', source: this.source, received: expectedBytes, total: expectedBytes, installedAt: marker.installedAt, archiveSha256: expectedSha, error: null });
      this._log(`installed runtime ${manifest.runtimeVersion} -> ${this.rootDir}`);
      return { ok: true, source: this.source, env, manifest, status: this.status() };
    } catch (e) {
      this._cleanupTemp(archivePath);
      if (this.cancelled || e.code === 'KAKA_BOOTSTRAP_CANCELED') throw this._cancelled();
      return this._fail(e);
    }
  }

  async _extract(archivePath, staging) {
    if(this.manifest?.schema===2){
      const ctrl=new AbortController();this.abort=ctrl;const timer=setTimeout(()=>ctrl.abort(),600000);
      try{await preflightRuntimeArchive(archivePath,{platform:process.platform,arch:process.arch,signal:ctrl.signal});}
      finally{clearTimeout(timer);this.abort=null;}
      if(this.cancelled)throw this._cancelled();
    }
    const tar=systemTarPath({platform:process.platform,systemRoot:process.env.SystemRoot||process.env.SYSTEMROOT,override:process.env.KAKA_TAR,isPackaged:this.app?.isPackaged});
    const env=process.platform==='win32'?{SystemRoot:process.env.SystemRoot||process.env.SYSTEMROOT,WINDIR:process.env.SystemRoot||process.env.SYSTEMROOT,COPYFILE_DISABLE:'1'}:{PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1'};
    // Some Windows system tar builds convert command-line paths through an
    // ANSI code page. Pass the profile path through the Unicode cwd instead.
    if (process.platform === 'win32') {
      const cwd = path.dirname(staging);
      if (path.dirname(path.dirname(archivePath)) !== cwd) throw new Error('运行时临时目录不匹配');
      await this._runChild(tar, ['-xzf', path.relative(cwd, archivePath), '-C', path.basename(staging)],
        {env, cwd}, 600000, '运行环境解压');
    } else {
      await this._runChild(tar,['-xzf',archivePath,'-C',staging],{env},600000,'运行环境解压');
    }
  }

  _runChild(cmd,args,opts,timeoutMs,label){
    return new Promise((resolve,reject)=>{
      if(this.cancelled){reject(this._cancelled());return;}
      let child;
      try{child=spawn(cmd,args,{...opts,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});}
      catch{reject(new Error(label+'无法启动'));return;}
      this.child=child;
      let out='',err='',settled=false,timedOut=false,timer,forceTimer;
      const finish=(fn,v)=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(forceTimer);if(this.child===child)this.child=null;fn(v);};
      timer=setTimeout(()=>{
        timedOut=true;
        try{child.kill('SIGTERM');}catch{}
        forceTimer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},900);
      },timeoutMs);
      child.stdout.on('data',d=>{out=(out+d).slice(-4000);});
      child.stderr.on('data',d=>{err=(err+d).slice(-1500);});
      child.on('error',()=>finish(reject,Error(label+'无法启动')));
      child.on('close',(code,signal)=>{
        if(this.cancelled)finish(reject,this._cancelled());
        else if(timedOut)finish(reject,Error(label+'超时'));
        else if(code===0)finish(resolve,out);
        else finish(reject,Error(`${label}失败（${signal||`退出码 ${code}`}）${err?'：'+err.trim().split('\n').pop():''}`));
      });
    });
  }

  async _probePython(root, manifest) {
    const env=this._envAt(root,manifest),win=manifest.schema===2;
    const code='import sys, platform, struct, json, fastapi, uvicorn, pydantic, yaml; print("KAKA_RUNTIME_OK "+json.dumps(dict(platform=sys.platform,machine=platform.machine(),bits=struct.calcsize("P")*8,version=sys.version.split()[0])))';
    // Ignore ambient Python home/path and user-site; only the installed
    // interpreter plus its verified bundled dependency paths are used.
    const childEnv={};
    for(const [k,v] of Object.entries(process.env))if(!/^(?:PYTHON|DYLD_|LD_)/i.test(k))childEnv[k]=v;
    Object.assign(childEnv,{PYTHONPATH:`${env.sitePackages}${path.delimiter}${env.engineRoot}`,PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',PYTHONUTF8:'1'});
    const out=await this._runChild(env.python,['-c',code],{cwd:env.engineRoot,env:childEnv},win?45000:20000,'Python 运行环境自检');
    let info;
    try{const lines=out.trim().split(/\r?\n/).filter(line=>line.startsWith('KAKA_RUNTIME_OK '));if(lines.length!==1)throw Error('bad probe');info=JSON.parse(lines[0].slice('KAKA_RUNTIME_OK '.length));}catch{throw Error('Python 运行环境自检返回无效');}
    const expectedPlatform=win?'win32':'darwin',machine=String(info.machine||'').toLowerCase();
    if(info.platform!==expectedPlatform||info.bits!==64||!(win?['amd64','x86_64']:['arm64','aarch64']).includes(machine)||
       typeof info.version!=='string'||!(win?info.version===manifest.pythonVersion:/^3\.12\.\d+$/.test(info.version)))throw Error('Python 自检的平台、架构或版本不匹配');
    return info;
  }

  _cleanupTemp(archivePath) {
    try { if (archivePath) fs.rmSync(path.dirname(archivePath), { recursive: true, force: true }); } catch { /* ignore */ }
    try { if (this.downloadDir) fs.rmSync(this.downloadDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { if (this.staging) fs.rmSync(this.staging, { recursive: true, force: true }); } catch { /* ignore */ }
    this.downloadDir = null; this.staging = null; this.abort = null; this.child = null;
  }

  _cancelled() {
    const e = new Error('已取消本机运行环境准备'); e.code = 'KAKA_BOOTSTRAP_CANCELED'; return e;
  }

  _fail(e) {
    const message = e && e.code === 'KAKA_BOOTSTRAP_CANCELED' ? e.message : friendlyError(e);
    this.error = message;
    this._emit({ state: 'error', stage: '本机运行环境准备失败', error: message, source: null });
    this._log(`error: ${message}`);
    return { ok: false, state: 'error', error: message, env: null, manifest: this.manifest, status: this.status() };
  }
}

module.exports = { RuntimeBootstrap, MARKER_NAME };
