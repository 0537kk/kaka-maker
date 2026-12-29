#!/usr/bin/env node
// 咔咔创客 macOS(arm64) 打包与更新源生成：
// 1) 暂存「真实上游 hermes-agent 源码 + 咔咔 overlay + Python 依赖 + CPython 3.12 运行时」，
//    生成可独立部署的 runtime tar.gz + .sha256 + runtime-manifest.json（放 releases/runtime-mirror/）
// 2) 写入 releases/update.json（随 app 打包进 Resources/update.json）
// 3) @electron/packager 生成轻量 .app：只带安装器 + runtime-manifest.json + update.json，
//    **不把 engine / Python 塞进 .app**；首次/每次启动由 electron/runtime-bootstrap.cjs 检查并自动下载补全
// 4) ad-hoc 重签、ditto 打 zip、生成 latest-mac.yml（sha512 base64 + size）
import { packager } from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {prepareExclusiveMacRelease} from './mac-release-output.mjs';
import { prepareMacMirror } from './pack-win-policy.mjs';
import {readPackUpdateTrust,stagePackUpdateTrust,verifyPackUpdateTrust} from './update-trust-pack.mjs';
import {readPackBrand,brandPackPlan,packRuntimeVersion,assertEngineBrand,readPackIcon,stagePackIcon,macEngineSourceEntry,auditMacEngineTree} from './brand-pack.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(__dirname, '..');
const REPLICA = path.resolve(DESKTOP, '..');
const requestedRelease=process.env.KAKA_RELEASE_OUTPUT||'';
let RELEASES=path.join(REPLICA,'releases');
const macTarget={platform:'darwin',arch:'arm64'};
// Verify all public identity inputs before touching prior release or staging directories.
const desktopBrand=readPackBrand(DESKTOP);
const pkg=JSON.parse(fs.readFileSync(path.join(DESKTOP,'package.json'),'utf8'));
const brandPlan=brandPackPlan(desktopBrand,pkg.version,macTarget);
const macUpdateTarget=brandPlan.trustTarget;
const updateTrust=readPackUpdateTrust(process.env.KAKA_UPDATE_TRUST_FILE,macUpdateTarget);
const brandIcon=readPackIcon(DESKTOP,desktopBrand,macTarget);
const ENGINE_SRC = path.join(REPLICA, 'engine', 'kaka');
const ENGINE_HOME = path.join(REPLICA, 'engine');
const SITE_PACKAGES_SRC = path.join(ENGINE_HOME, '.venv', 'lib', 'python3.12', 'site-packages');
const RUNTIME_PY_HOME = fs.realpathSync(process.env.KAKA_PY_RUNTIME_SRC || path.join(os.homedir(), '.local', 'share', 'uv', 'python', 'cpython-3.12-macos-aarch64-none'));
const RUNTIME_VERSION = (path.basename(RUNTIME_PY_HOME).match(/^cpython-([0-9.]+)-/) || [])[1] || '3.12.13';
let MIRROR;
const PUBLIC_BASES = (process.env.KAKA_RUNTIME_MIRROR_PUBLIC || desktopBrand.api_base+'/runtime').split(',').map((s) => s.trim()).filter(Boolean);
const APP_NAME = brandPlan.appName;
const ZIP_NAME = brandPlan.macZip;
const brand = JSON.parse(fs.readFileSync(path.join(ENGINE_SRC, 'brand.json'), 'utf8'));
assertEngineBrand(brand,desktopBrand);
const runtimeVersion=packRuntimeVersion(brand.engine_version,desktopBrand);
const electronVersion = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
// 优先使用本机已下载的 Electron zip（npm install 的镜像缓存），离线也能打包
let electronZipDir = process.env.KAKA_ELECTRON_ZIP_DIR || '';
if (!electronZipDir) {
  const candidates = [path.join(os.homedir(), 'Library', 'Caches', 'electron'), path.join(os.homedir(), '.cache', 'electron'), path.join(os.homedir(), 'AppData', 'Local', 'electron', 'Cache')];
  for (const root of candidates) {
    if (!fs.existsSync(root)) continue;
    const stack = [root];
    while (stack.length) {
      const cur = stack.pop();
      for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, ent.name);
        if (ent.isFile() && ent.name === `electron-v${electronVersion}-darwin-arm64.zip`) { electronZipDir = cur; break; }
        if (ent.isDirectory() && full !== root && cur === root) stack.push(full);
      }
      if (electronZipDir) break;
    }
    if (electronZipDir) break;
  }
}
const packDownload = electronZipDir ? { electronZipDir } : {};
if (electronZipDir) console.log(`[pack] 使用本地 Electron zip：${electronZipDir}`);
if(requestedRelease)RELEASES=prepareExclusiveMacRelease(requestedRelease,REPLICA,[RUNTIME_PY_HOME,SITE_PACKAGES_SRC,electronZipDir]);
else fs.mkdirSync(RELEASES,{recursive:true});
MIRROR=path.join(RELEASES,'runtime-mirror');

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 失败，exit=${r.status}`);
};
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function walk(dir, base = dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '__pycache__' || ent.name.endsWith('.pyc') || ent.name === '.DS_Store') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full, base));
    else out.push({ full, rel: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

// ---------- 1. 引擎发布物 ----------
const stage = path.join(RELEASES, '.stage');
fs.rmSync(stage, { recursive: true, force: true });
const stageEngineRoot = path.join(stage, 'engine');
// 上游 hermes-agent 源码（MIT）：只排除开发/文档/测试等非运行时目录，保留 core、skills、插件与许可文件
fs.cpSync(ENGINE_HOME, stageEngineRoot, {
  recursive: true, dereference: false,
  filter: (src) => macEngineSourceEntry(path.relative(ENGINE_HOME,src),()=>fs.lstatSync(src)),
});
// The archived engine source must still satisfy the filter after copying;
// check before adding the separate trusted Python and dependency trees.
auditMacEngineTree(stageEngineRoot);
const stagedEngineBrand=JSON.parse(fs.readFileSync(path.join(stageEngineRoot,'kaka','brand.json'),'utf8'));
assertEngineBrand(stagedEngineBrand,desktopBrand);
if(stagedEngineBrand.engine_version!==brand.engine_version)throw Error('Runtime brand source changed during staging');
// Python 第三方依赖（FastAPI / Uvicorn / OpenAI SDK / Pydantic 等）进入随包 .venv 布局；
// 打包版由运行时把 site-packages 与 engineRoot 放入 PYTHONPATH，不依赖开发机的绝对路径。
const stageSite = path.join(stageEngineRoot, '.venv', 'lib', 'python3.12', 'site-packages');
fs.cpSync(SITE_PACKAGES_SRC, stageSite, {
  recursive: true, dereference: true,
  filter: (src) => !src.includes(`${path.sep}__pycache__${path.sep}`) && !src.endsWith('.pyc'),
});
for (const name of fs.readdirSync(stageSite)) {
  if (name.startsWith('__editable__') && name.includes('hermes_agent')) fs.rmSync(path.join(stageSite, name), { recursive: true, force: true });
}
// 随包 CPython 3.12（uv 管理的 python-build-standalone），位于 Resources/runtime/python
fs.cpSync(RUNTIME_PY_HOME, path.join(stage, 'runtime', 'python'), {
  recursive: true, dereference: true,
  filter: (src) => !src.includes(`${path.sep}__pycache__${path.sep}`) && !src.endsWith('.pyc'),
});
console.log(`[pack] 引擎运行时：Hermes source + overlay + site-packages + CPython ${RUNTIME_VERSION}`);
const engineFiles = walk(ENGINE_SRC).map(({ full, rel }) => ({ path: rel, bytes: fs.statSync(full).size, sha256: sha256(full) }));
const engineTarName = `kaka-hermes-runtime-${runtimeVersion}.tar.gz`;
if(engineTarName.length+'.sha256'.length>128)throw Error('Runtime archive name is too long');
prepareMacMirror(MIRROR, engineTarName); // preserve other platforms and versions
const engineTar = path.join(MIRROR, engineTarName);
run('tar', ['-czf', engineTar, '-C', stage, 'engine', 'runtime']);
const engineSha = sha256(engineTar);
fs.writeFileSync(engineTar + '.sha256', `${engineSha}  ${engineTarName}\n`);
const engineBytes = fs.statSync(engineTar).size;
// 每次启动时客户端只校验少量关键文件（源码入口、overlay、依赖入口、解释器），既防半残安装也不拖慢启动。
const criticalPaths = [
  'engine/hermes_cli/web_server.py',
  'engine/tui_gateway/server.py',
  'engine/kaka/hermes_local_model.py',
  'engine/kaka/kaka_engine.py',
  'engine/kaka/extra_templates.py',
  'engine/kaka/templates.py',
  'engine/kaka/home/SOUL.md',
  'engine/kaka/brand.json',
  'engine/.venv/lib/python3.12/site-packages/fastapi/__init__.py',
  'engine/.venv/lib/python3.12/site-packages/uvicorn/__init__.py',
  'runtime/python/bin/python3.12',
];
const criticalChecks = criticalPaths.map((rel) => {
  const full = path.join(stage, ...rel.split('/'));
  const st = fs.statSync(full);
  return { path: rel, bytes: st.size, sha256: sha256(full) };
});
const runtimeManifest = {
  schema: 1,
  name: 'kaka-hermes-runtime-manifest',
  appVersion: pkg.version,
  runtimeVersion,
  engineVersion: '0.18.21',
  model: { id: 'kaka-local', mode: 'offline-demo' },
  brand: {
    name: desktopBrand.product_name, en: desktopBrand.name_en, persona: desktopBrand.persona, slug:desktopBrand.slug, product_id:desktopBrand.product_id,
    engine_version: brand.engine_version, fork_commit: brand.fork_commit, fork_commit_full: brand.fork_commit_full,
  },
  archive: { file: engineTarName, bytes: engineBytes, sha256: engineSha },
  mirrorBases: PUBLIC_BASES,
  engineRoot: 'engine',
  python: 'runtime/python/bin/python3.12',
  sitePackages: 'engine/.venv/lib/python3.12/site-packages',
  checks: criticalChecks,
  layout: '安装到 <userData>/runtime-env：engine/（Hermes 源码、kaka overlay、依赖） + runtime/python/（独立 CPython）',
};
const runtimeManifestPath = path.join(MIRROR, 'runtime-manifest.json');
fs.writeFileSync(runtimeManifestPath, JSON.stringify(runtimeManifest, null, 2) + '\n');
const engineManifest = {
  name: 'kaka-hermes-engine',
  brand: brand.brand, brand_en: brand.brand_en, version: brand.engine_version,
  upstream: { package: 'hermes-agent', version: '0.18.21', repo: 'https://gitee.com/shi-nan/vibe-agent', branch: 'vibe/stable', commit: brand.fork_commit },
  fork: { branch: brand.fork_branch, persona: brand.persona },
  runtime: {
    python: `CPython ${RUNTIME_VERSION} (python-build-standalone, darwin-arm64)`,
    dependencies: 'engine/.venv/lib/python3.12/site-packages（uv sync --no-dev 导出的第三方依赖）',
    entry: 'hermes_cli.web_server.start_server → tui_gateway JSON-RPC',
    model_endpoint: 'kaka/hermes_local_model.py（OpenAI-compatible 本地演示模型，仅做工具决策）',
    legacy_stdio_entry: 'kaka/kaka_engine.py --stdio（保留的轻量兼容/回归入口，桌面端不再使用）',
  },
  tarball: { file: engineTarName, bytes: engineBytes, sha256: engineSha, served_at: `runtime/${engineTarName}` },
  included: ['engine/（上游 hermes-agent 源码，MIT）', 'engine/kaka/（咔咔 overlay 与 SOUL）', 'engine/.venv/.../site-packages（依赖）', `runtime/python（CPython ${RUNTIME_VERSION}）`],
  overlay_files: engineFiles,
};
fs.writeFileSync(path.join(RELEASES, 'engine-manifest.json'), JSON.stringify(engineManifest, null, 2) + '\n');
fs.rmSync(stage, { recursive: true, force: true });

// ---------- 2. 更新源描述 ----------
const updateInfo = {
  name: APP_NAME, version: pkg.version, channel: 'development-unsigned', released_at: new Date().toISOString(),
  notes: [
    `${APP_NAME} ${pkg.version}：本机真实 Hermes Agent（hermes-agent 0.18.21，fork commit 73ebbb3）+ 创意工坊 + 机构作品社区 + 课程中心。`,
    `安装包不内置 Python / Hermes：每次启动自动检查本机运行环境，缺失或损坏时从${desktopBrand.short_name}自营运行时镜像下载、SHA-256 校验、原子补全；对话、工具调用、文件写入与流式事件均由上游 Hermes Agent 进程执行。`,
    '控制台原来的四个模型行 kaka-chat / kaka-image / kaka-video / kaka-voice 现在各自直接绑定真实模型：点击对应行的「编辑」，选择 DeepSeek 或豆包并填写 API Key，系统读取该供应商 /models，只按本行能力填入候选（对话 / 生图 / 视频 / 音频）；首次保存同厂媒体行会补全尚缺的同厂映射，不覆盖已选模型。每行分别启用、分别计费；供应商 Key 仅由云端 AES-256-GCM 加密保存，网关与桌面不落明文 Key。',
    'kaka-chat 通过 Hermes 与云端网关真实流式调用（工具调用、积分结算，DeepSeek 保留思考与五档推理强度）；kaka-image 按行调用兼容的图片生成接口并生成图片；kaka-video 提交真实异步视频任务、自动查询终态并保存成片；kaka-voice 调用兼容的 Ark 同步文生音频接口并保存音频。作品媒体经桌面校验后落盘，图片、视频、音频可在结果卡片内预览。所填模型需对应供应商账号实际开通的能力，网关不内置供应商 Key。',
    '支持保存作品、代码编辑、云同步、发布/撤回发布、平台下架与恢复；不提供公开分享站或站外分享链接。',
    '未填 API Key、关闭真实模型或允许回退时使用 kaka-local 本地离线规则演示（不是真实大模型）；测试/种子不带真实 Key，源码与日志不泄露密钥；更新源仅做离线版本检查，不包含自动下载与安装。',
  ],
  feed: 'latest-mac.yml', feed_url: '',
  engine: { version: runtimeVersion, manifest: 'runtime-manifest.json', tarball: `runtime/${engineTarName}`, sha256: engineSha },
  platform: 'darwin-arm64',
};
fs.writeFileSync(path.join(RELEASES, 'update.json'), JSON.stringify(updateInfo, null, 2) + '\n');

// ---------- 3. Electron 打包 ----------
console.log(`[pack] Electron ${electronVersion} · ${APP_NAME} ${pkg.version} · darwin/arm64`);
const packOut = path.join(RELEASES, '.pack');
fs.rmSync(packOut, { recursive: true, force: true });
const packResourceTemp=updateTrust||brandIcon?fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-pack-brand-')):null;
let appPaths;
try {
if(JSON.stringify(readPackBrand(DESKTOP))!==JSON.stringify(desktopBrand))throw Error('Brand source changed before package build');
const updateTrustResource=packResourceTemp?stagePackUpdateTrust(packResourceTemp,updateTrust,macUpdateTarget):null;
const stagedIcon=brandIcon?stagePackIcon(packResourceTemp,brandIcon):null;
appPaths = await packager({
  dir: DESKTOP, out: packOut, name: APP_NAME, platform: 'darwin', arch: 'arm64', electronVersion, ...packDownload,
  appVersion: pkg.version, appBundleId: brandPlan.appBundleId, appCategoryType: 'public.app-category.education', appCopyright: `Copyright © 2026 ${APP_NAME}`, ...(stagedIcon?{icon:stagedIcon}:{}), asar: true, prune: false, overwrite: true,
  extendInfo:{NSMicrophoneUsageDescription:'仅在你主动点击语音录制后，用麦克风准备本机语音转写；上传需要再次确认。'},
  extraResource: [runtimeManifestPath, path.join(RELEASES, 'update.json'), ...(updateTrustResource?[updateTrustResource]:[])],
  ignore: [/^\/node_modules\/(?!ws(\/|$))/, /^\/scripts(\/|$)/, /^\/build(\/|$)/, /^\/vite\.config\.mjs$/, /^\/index\.html$/, /^\/src(\/|$)/],
  quiet: true,
});
} finally {if(packResourceTemp)fs.rmSync(packResourceTemp,{recursive:true,force:true});}
if (!appPaths || !appPaths.length) throw new Error('packager 未返回任何 .app 路径');
// 兼容不同版本返回的路径层级：找到真正含 Contents/Info.plist 的 bundle
const isBundle = (p) => fs.existsSync(path.join(p, 'Contents', 'Info.plist'));
let builtApp = null;
for (const p of appPaths) {
  if (isBundle(p)) { builtApp = p; break; }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
    const nested = fs.readdirSync(p).map((n) => path.join(p, n)).find((c) => c.endsWith('.app') && isBundle(c));
    if (nested) { builtApp = nested; break; }
  }
}
if (!builtApp) throw new Error('未在 packager 输出中找到 .app bundle：' + JSON.stringify(appPaths));
if(JSON.stringify(readPackBrand(DESKTOP))!==JSON.stringify(desktopBrand))throw Error('Brand source changed during package build');
verifyPackUpdateTrust(path.join(builtApp,'Contents','Resources'),updateTrust,macUpdateTarget);
const archDir = path.join(RELEASES, 'mac-arm64');
const finalApp = path.join(archDir, `${APP_NAME}.app`);
fs.rmSync(archDir, { recursive: true, force: true });
fs.mkdirSync(archDir, { recursive: true });
fs.renameSync(builtApp, finalApp);
fs.rmSync(packOut, { recursive: true, force: true });

// 临时重签（ad-hoc）：不改 bundle id / 权限，仅让本机可启动；分发需用开发者证书签名并公证
run('codesign', ['--force', '--deep', '--sign', '-', finalApp], { stdio: ['ignore', 'inherit', 'inherit'] });
run('codesign', ['--verify', '--deep', '--strict', finalApp], { stdio: ['ignore', 'inherit', 'inherit'] });

// ---------- 4. zip + latest-mac.yml ----------
const zipPath = path.join(RELEASES, ZIP_NAME);
fs.rmSync(zipPath, { force: true });
run('ditto', ['-c', '-k', '--keepParent', finalApp, zipPath]);
const zipBuf = fs.readFileSync(zipPath);
const zipSha512 = crypto.createHash('sha512').update(zipBuf).digest('base64');
const zipSha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
const yml = [
  `version: ${pkg.version}`,
  'files:',
  `  - url: ${ZIP_NAME}`,
  `    sha512: ${zipSha512}`,
  `    size: ${zipBuf.length}`,
  `path: ${ZIP_NAME}`,
  `sha512: ${zipSha512}`,
  `releaseDate: '${new Date().toISOString()}'`,
  'releaseNotes: |-',
  ...updateInfo.notes.map((n) => `  ${n}`),
  '',
].join('\n');
fs.writeFileSync(path.join(RELEASES, 'latest-mac.yml'), yml);
fs.writeFileSync(path.join(RELEASES, 'SHA256SUMS.txt'), [
  `${zipSha256}  ${ZIP_NAME}`,
  `${engineSha}  runtime-mirror/${engineTarName}`,
  `${sha256(runtimeManifestPath)}  runtime-mirror/runtime-manifest.json`,
  `${sha256(path.join(RELEASES, 'update.json'))}  update.json`,
  '',
].join('\n'));
console.log(`[pack] OK → ${finalApp}`);
console.log(`[pack] zip: ${ZIP_NAME} · ${(zipBuf.length / 1024 / 1024).toFixed(1)} MB`);
console.log(`[pack] sha512(base64): ${zipSha512.slice(0, 28)}…`);
console.log(`[pack] runtime: runtime-mirror/${engineTarName} · ${(engineBytes / 1024 / 1024).toFixed(1)} MB · ${engineSha.slice(0, 16)}…`);
console.log(`[pack] app 只带 bootstrap + runtime-manifest；运行环境由自营镜像自动下载补全（${PUBLIC_BASES.join(', ')}）`);
