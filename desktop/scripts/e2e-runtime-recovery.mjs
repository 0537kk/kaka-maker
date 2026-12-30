#!/usr/bin/env node
// 咔咔创客 · 本机运行环境自动补全专项验收（真实打包 .app + 真实下载/校验/解包/启动）
// A. 全新目录：安装包不自带运行时 → 自动从咔咔镜像下载 → SHA-256 校验 → 解压安装 → 启动 Hermes
// B. 二次启动：运行时镜像不可达也不影响，命中本机缓存且不重装（离线可用）
// C. 删除关键文件：下次启动自动发现缺失，重新下载补全后再启动 Hermes
// D. 缓存损坏 + 镜像不可达：显示可理解的错误与「重新检测并修复」；镜像恢复后点按钮原地修复并启动
// 运行：node scripts/e2e-runtime-recovery.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('../../admin-web/node_modules/playwright-core');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');
const REPLICA = path.resolve(DESKTOP, '..');
const CLOUD_DIR = path.join(REPLICA, 'cloud-api');
const RELEASE_DIR=path.resolve(process.env.KAKA_RUNTIME_E2E_RELEASE || path.join(REPLICA,'releases'));
const MIRROR_DIR = path.join(RELEASE_DIR, 'runtime-mirror');
const RUNTIME_MANIFEST = JSON.parse(fs.readFileSync(path.join(MIRROR_DIR, 'runtime-manifest.json'), 'utf8'));
const PACKAGED_EXE = path.join(RELEASE_DIR, 'mac-arm64', '咔咔创客.app', 'Contents', 'MacOS', '咔咔创客');
const SHOTS = process.env.KAKA_RUNTIME_SHOTS || '/tmp/kaka-runtime-recovery';
const PORT = Number(process.env.KAKA_RUNTIME_E2E_PORT || 8803);
const API = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(SHOTS, { recursive: true });
if (!fs.existsSync(PACKAGED_EXE)) { console.error('找不到打包版 .app，请先运行 node desktop/scripts/pack.mjs'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const OFFLINE_PORT = await freePort();
const OFFLINE_MIRROR = `http://127.0.0.1:${OFFLINE_PORT}/runtime`;

const dataDir = fs.mkdtempSync('/tmp/kaka-runtime-recovery-user-');
const cloudData = fs.mkdtempSync('/tmp/kaka-runtime-recovery-cloud-');
let apiProc = spawn(process.execPath, ['src/server.js'], {
  cwd: CLOUD_DIR,
  env: { ...process.env, NODE_ENV:'test', KAKA_DEMO_ACCOUNTS_ENABLED:'false', PORT: String(PORT), HOST: '127.0.0.1', KAKA_RUNTIME_DIR:MIRROR_DIR, KAKA_DATA_DIR: cloudData, KAKA_DB: path.join(cloudData, 'kaka.sqlite') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = '';
apiProc.stdout.on('data', (d) => { apiLog += String(d); });
apiProc.stderr.on('data', (d) => { apiLog += String(d); });
let apiUp = false;
for (let i = 0; i < 80 && !apiUp; i += 1) {
  await sleep(250);
  try { const r = await fetch(`${API}/api/health`); apiUp = r.ok; } catch { /* starting */ }
}
if (!apiUp) { console.error('临时云端 API 启动失败：\n' + apiLog); apiProc.kill(); process.exit(1); }

const results = [];
let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  if (ok) passed += 1; else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};
let app = null;
let mirrorServer = null;

const launch = async (extraEnv = {}) => {
  const a = await electron.launch({
    executablePath: PACKAGED_EXE,
    args: [],
    cwd: path.dirname(PACKAGED_EXE),
    env: { ...process.env, KAKA_USER_DATA: dataDir, KAKA_NO_KEYCHAIN: '1', KAKA_CLOUD_API: API, KAKA_DEVTOOLS: '', ...extraEnv },
    timeout: 30000,
  });
  const p = await a.firstWindow({ timeout: 30000 });
  const errors = [];
  p.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  p.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  return { a, p, errors };
};
const close = async (a) => { try { if (a) await a.close(); } catch { /* ignore */ } await sleep(700); };
const statusOf = (p) => p.evaluate(() => window.kaka.engine.status());
const pollStatus = async (p, predicate, timeoutMs = 180000, onProgress = null) => {
  const started = Date.now();
  const history = [];
  let lastKey = '';
  while (Date.now() - started < timeoutMs) {
    try {
      const s = await statusOf(p);
      if (onProgress) await onProgress(s);
      const b = s.bootstrap || {};
      const key = `${s.state}|${s.ready}|${b.state}|${b.progress}|${b.source}|${b.stage}|${b.error || s.error || ''}`;
      if (key !== lastKey) {
        lastKey = key;
        history.push({ t: Date.now() - started, state: s.state, ready: Boolean(s.ready), bstate: b.state || null, progress: b.progress ?? null, source: b.source || null, stage: b.stage || null, installedAt: b.installedAt || null, error: b.error || s.error || null });
      }
      if (predicate(s)) return { s, history };
    } catch { /* renderer may be reloading */ }
    await sleep(80);
  }
  let last = null;
  try { last = await statusOf(p); } catch { /* ignore */ }
  return { s: last, history, timeout: true };
};
const fmtHistory = (h) => h.map((x) => `${x.bstate || x.state}${x.progress != null ? ':' + x.progress : ''}`).join(' → ');
const markerPath = path.join(dataDir, 'runtime-env', '.kaka-runtime-installed.json');
const modelPath = path.join(dataDir, 'runtime-env', 'engine', 'kaka', 'hermes_local_model.py');
const pythonPath = path.join(dataDir, 'runtime-env', 'runtime', 'python', 'bin', 'python3.12');
let installedAt = null;

try {
  console.log(`[runtime-e2e] data=${dataDir} · shots=${SHOTS} · api=${API} · offlineMirror=${OFFLINE_MIRROR}`);

  // ── A. 全新启动：自动下载、校验、安装、再启动 ───────────────────────────
  console.log('\n[A] 全新安装目录：首次启动自动补全');
  let cur = await launch();
  app = cur.a;
  let shotDone = false;
  let res = await pollStatus(cur.p, (s) => s.ready && s.state === 'ready', 150000, async (st) => {
    const b = st.bootstrap || {};
    if (!shotDone && ['downloading', 'extracting', 'verifying', 'installing'].includes(b.state) && Number(b.progress) > 0 && Number(b.progress) < 100) {
      shotDone = true;
      await cur.p.screenshot({ path: path.join(SHOTS, '01-fresh-auto-progress.png') }).catch(() => {});
    }
  });
  let s = res.s || {};
  let b = s.bootstrap || {};
  installedAt = b.installedAt;
  check('A1 首次启动自动下载并安装运行时（source=download）', !res.timeout && b.source === 'download' && b.state === 'ready' && b.runtimeVersion === '0.18.21-kaka.2', `source=${b.source} runtime=${b.runtimeVersion} history=${fmtHistory(res.history)}`);
  check('A2 安装过程有真实进度阶段（下载/校验/解压/安装）', res.history.some((x) => x.progress != null && x.progress > 0 && x.progress < 100) && fs.existsSync(path.join(SHOTS, '01-fresh-auto-progress.png')), `截图=${fs.existsSync(path.join(SHOTS, '01-fresh-auto-progress.png'))}`);
  check('A3 运行时安装到用户数据目录且归档校验摘要正确', b.rootDir === path.join(dataDir, 'runtime-env') && fs.existsSync(markerPath) && fs.existsSync(modelPath) && fs.existsSync(pythonPath) && b.archiveSha256 === RUNTIME_MANIFEST.archive.sha256, `root=${b.rootDir}`);
  check('A4 安装完成后真正启动 Hermes 网关与本地模型', s.ready === true && s.engine === 'hermes-agent' && s.version === '0.18.21' && s.model === 'kaka-local' && s.tools?.includes('write_file'), `engine=${s.engine} ${s.version} ready=${s.ready}`);
  check('A5 首启过程渲染进程无错误', cur.errors.length === 0, cur.errors.join(' | ').slice(0, 200));
  await close(app); app = null;

  // ── B. 二次启动：缓存复用，即使镜像离线也能工作 ─────────────────────────
  console.log('\n[B] 二次启动：检查本机缓存并复用（镜像离线）');
  const markerStatBefore = fs.statSync(markerPath).mtimeMs;
  cur = await launch({ KAKA_RUNTIME_MIRROR: OFFLINE_MIRROR });
  app = cur.a;
  res = await pollStatus(cur.p, (st) => st.ready && st.state === 'ready', 45000);
  s = res.s || {}; b = s.bootstrap || {};
  check('B1 二次启动命中缓存（source=cache）且不重新安装', !res.timeout && b.source === 'cache' && b.installedAt === installedAt && fs.statSync(markerPath).mtimeMs === markerStatBefore, `installedAt=${b.installedAt} history=${fmtHistory(res.history)}`);
  check('B2 镜像离线时缓存仍可启动 Hermes 网关', s.ready === true && s.engine === 'hermes-agent' && s.version === '0.18.21', `state=${s.state} error=${s.error || b.error || ''}`);
  await close(app); app = null;

  // ── C. 文件缺失：下次启动自动检测并重新下载修复 ─────────────────────────
  console.log('\n[C] 本机运行时缺失关键文件：下次启动自动补全');
  const oldInstalledAt = installedAt;
  fs.rmSync(modelPath);
  check('C0 测试前确已删除关键运行时文件', !fs.existsSync(modelPath));
  cur = await launch();
  app = cur.a;
  res = await pollStatus(cur.p, (st) => st.ready && st.state === 'ready', 150000);
  s = res.s || {}; b = s.bootstrap || {};
  check('C1 启动检查发现不完整并自动重新下载安装', !res.timeout && b.source === 'download' && b.installedAt && b.installedAt !== oldInstalledAt, `old=${oldInstalledAt} new=${b.installedAt} history=${fmtHistory(res.history)}`);
  check('C2 缺失的运行时文件被自动补回，网关重新就绪', fs.existsSync(modelPath) && fs.statSync(modelPath).size > 1000 && s.ready === true && s.engine === 'hermes-agent', `bytes=${fs.existsSync(modelPath) ? fs.statSync(modelPath).size : 0}`);
  await close(app); app = null;

  // ── D. 缓存损坏 + 镜像不可达：错误提示 + 一键重试原地修复 ─────────────────
  console.log('\n[D] 缓存缺失且镜像不可达：显示错误，镜像恢复后点重试原地修复');
  fs.writeFileSync(modelPath, 'corrupted-by-test'); // 大小不符 → 视为损坏
  cur = await launch({ KAKA_RUNTIME_MIRROR: OFFLINE_MIRROR });
  app = cur.a;
  res = await pollStatus(cur.p, (st) => st.state === 'error' || st.bootstrap?.state === 'error', 45000);
  s = res.s || {}; b = s.bootstrap || {};
  await sleep(500);
  const errorText = await cur.p.locator('.km-runtime-splash').innerText().catch(() => '');
  const hasRetry = await cur.p.locator('.km-runtime-retry').count();
  check('D1 缺失文件且镜像不可达时进入错误态并阻止启动', !res.timeout && (s.state === 'error' || b.state === 'error') && s.ready !== true, `state=${s.state} bootstrap=${b.state} error=${(b.error || s.error || '').slice(0, 140)}`);
  check('D2 错误页给出清晰原因和「重新检测并修复」按钮', /本机运行环境没有准备好/.test(errorText) && hasRetry === 1 && /重新检测并修复/.test(errorText), `chars=${errorText.length} retry=${hasRetry}`);
  await cur.p.screenshot({ path: path.join(SHOTS, '04-offline-missing-error.png') });

  // 在刚才不可达的同一端口上启动本地咔咔运行时镜像（模拟网络/镜像恢复）
  mirrorServer = http.createServer((req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (!u.pathname.startsWith('/runtime/')) { res.writeHead(404); res.end('not found'); return; }
      const name = decodeURIComponent(u.pathname.slice('/runtime/'.length));
      if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) { res.writeHead(400); res.end('bad path'); return; }
      const fp = path.join(MIRROR_DIR, name);
      if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) { res.writeHead(404); res.end('missing'); return; }
      const stat = fs.statSync(fp);
      res.writeHead(200, { 'Content-Type': name.endsWith('.json') ? 'application/json' : 'application/gzip', 'Content-Length': stat.size, 'Cache-Control': 'no-store' });
      fs.createReadStream(fp).pipe(res);
    } catch (e) { res.writeHead(500); res.end(String(e.message)); }
  });
  await new Promise((resolve) => mirrorServer.listen(OFFLINE_PORT, '127.0.0.1', resolve));
  console.log(`[runtime-e2e] 镜像已在 ${OFFLINE_MIRROR} 恢复，点击页面「重新检测并修复」`);
  await cur.p.locator('.km-runtime-retry').click();
  res = await pollStatus(cur.p, (st) => st.ready && st.state === 'ready', 150000);
  s = res.s || {}; b = s.bootstrap || {};
  await sleep(400);
  const splashGone = await cur.p.locator('.km-runtime-splash').count();
  check('D3 点击重试后无需重启应用，自动重新下载并修复损坏文件', !res.timeout && b.source === 'download' && fs.readFileSync(modelPath, 'utf8').includes('kaka-local') && fs.statSync(modelPath).size > 1000 && splashGone === 0, `source=${b.source} bytes=${fs.statSync(modelPath).size} history=${fmtHistory(res.history)} splash=${splashGone}`);
  check('D4 修复后 Hermes 网关就绪且页面回到登录', s.ready === true && s.engine === 'hermes-agent' && s.version === '0.18.21' && await cur.p.locator('.login-page').count() === 1, `state=${s.state} engine=${s.engine}`);
  await cur.p.screenshot({ path: path.join(SHOTS, '05-recovered-login.png') });
  await close(app); app = null;
} catch (e) {
  failed += 1;
  console.error('FATAL', e && e.stack ? e.stack : e);
  try { if (app && app.windows().length) await app.firstWindow().screenshot({ path: path.join(SHOTS, 'failure.png') }); } catch { /* ignore */ }
} finally {
  await close(app);
  try { mirrorServer?.close(); } catch { /* ignore */ }
  try { apiProc.kill('SIGTERM'); } catch { /* ignore */ }
  fs.writeFileSync(path.join(SHOTS, 'runtime-recovery-result.json'), JSON.stringify({ passed, failed, results, dataDir }, null, 2));
  console.log(`\n[runtime-e2e] data=${dataDir} · shots=${SHOTS}`);
  console.log(`=== ${passed}/${passed + failed} 通过 (runtime recovery) ===`);
  process.exit(failed ? 1 : 0);
}
