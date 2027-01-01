#!/usr/bin/env node
// 咔咔创客 macOS(arm64) 打包与更新源生成：
// 1) 暂存「真实上游 hermes-agent 源码 + 咔咔 overlay + Python 依赖 + CPython 3.12 运行时」，
//    生成可独立部署的 runtime tar.gz + .sha256 + runtime-manifest.json（放 releases/runtime-mirror/）
// 2) 写入 releases/update.json（随 app 打包进 Resources/update.json）
// 3) KAKA_BUNDLE_RUNTIME=1 将校验过的归档包含在 .app 中，支持离线首次启动。
// 4) ad-hoc 重签、ditto 打 zip、生成 latest-mac.yml（sha512 base64 + size）
import { packager } from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {prepareExclusiveMacRelease} from './mac-release-output.mjs';
import { publishRuntimeArchive } from './pack-win-policy.mjs';
import {readPackUpdateTrust,stagePackUpdateTrust,verifyPackUpdateTrust} from './update-trust-pack.mjs';
import {readPackBrand,brandPackPlan,packRuntimeVersion,assertEngineBrand,readPackIcon,stagePackIcon,macEngineSourceEntry,auditMacEngineTree} from './brand-pack.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(__dirname, '..');
const REPLICA = path.resolve(DESKTOP, '..');
const gitOutput = (args) => {
  const r = spawnSync('git', ['-C', REPLICA, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};
const gitHead = gitOutput(['rev-parse', 'HEAD']);
const buildCommit = /^[a-f0-9]{40}$/i.test(gitHead || '') ? gitHead : null;
// Generated release archives/checksums are intentionally ignored by Git and
// rewritten by this script; they do not make the source provenance dirty.
const sourceStatus = spawnSync('git', ['-C', REPLICA, 'status', '--porcelain=v1', '--untracked-files=all', '--', '.', ':(exclude)releases'], { encoding: 'utf8' });
const sourceClean = sourceStatus.status === 0 && sourceStatus.stdout.length === 0;
if (process.env.KAKA_REQUIRE_CLEAN_SOURCE === '1' && (!buildCommit || !sourceClean)) {
  throw new Error('正式打包要求确定的 Git commit 与干净源码树（仅排除 releases 生成目录）');
}
const requestedRelease=process.env.KAKA_RELEASE_OUTPUT||'';
let RELEASES=path.join(REPLICA,'releases');
const macTarget={platform:'darwin',arch:'arm64'};
// Verify all public identity inputs before touching prior release or staging directories.
const desktopBrand=readPackBrand(DESKTOP);
const pkg=JSON.parse(fs.readFileSync(path.join(DESKTOP,'package.json'),'utf8'));
for (const rel of ['package.json', 'cloud-api/package.json', 'admin-web/package.json', 'desktop/package.json']) {
  const version = JSON.parse(fs.readFileSync(path.join(REPLICA, rel), 'utf8')).version;
  if (version !== pkg.version) throw Error(`版本不一致：${rel}=${version}，desktop=${pkg.version}`);
}
const schemaMatch = /CURRENT_SCHEMA_VERSION\s*=\s*(\d+)/.exec(fs.readFileSync(path.join(REPLICA, 'cloud-api/src/db.js'), 'utf8'));
if (!schemaMatch) throw Error('无法确定云端数据库 schema 版本');
const apiSchemaVersion = Number(schemaMatch[1]);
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
const bundleRuntime = process.env.KAKA_BUNDLE_RUNTIME === '1';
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
  filter: (src) => path.basename(src) !== 'direct_url.json' && !src.includes(`${path.sep}__pycache__${path.sep}`) && !src.endsWith('.pyc'),
});
for (const name of fs.readdirSync(stageSite)) {
  if (name.startsWith('__editable__') && name.includes('hermes_agent')) fs.rmSync(path.join(stageSite, name), { recursive: true, force: true });
}
// 随包 CPython 3.12（uv 管理的 python-build-standalone），位于 Resources/runtime/python
fs.cpSync(RUNTIME_PY_HOME, path.join(stage, 'runtime', 'python'), {
  recursive: true, dereference: true,
  filter: (src) => !src.includes(`${path.sep}__pycache__${path.sep}`) && !src.endsWith('.pyc'),
});
// uv rewrites the dylib ID and sysconfig paths to the build machine's home.
// Relocate the staged copies only, before archiving and computing checksums.
const pythonLib = path.join(stage, 'runtime', 'python', 'lib');
const libName = 'libpython3.12.dylib';
const dylib = path.join(pythonLib, libName);
if (fs.existsSync(dylib)) {
  run('install_name_tool', ['-id', '@rpath/' + libName, dylib]);
  run('codesign', ['--force', '--sign', '-', dylib]);
  run('codesign', ['--verify', '--strict', dylib]);
}
const sysconfig = path.join(pythonLib, 'python3.12', '_sysconfigdata__darwin_darwin.py');
if (fs.existsSync(sysconfig)) {
  const config = fs.readFileSync(sysconfig, 'utf8');
  if (config.includes(RUNTIME_PY_HOME)) {
    const relocated = config.replaceAll(RUNTIME_PY_HOME, '@KAKA_PYTHON_PREFIX@');
    fs.writeFileSync(sysconfig, relocated + `
import os as _os
_prefix = _os.path.dirname(_os.path.dirname(_os.path.dirname(_os.path.realpath(__file__))))
for _key, _value in build_time_vars.items():
    if isinstance(_value, str):
        build_time_vars[_key] = _value.replace('@KAKA_PYTHON_PREFIX@', _prefix)
`);
  }
}
console.log(`[pack] 引擎运行时：Hermes source + overlay + site-packages + CPython ${RUNTIME_VERSION}`);
const engineFiles = walk(ENGINE_SRC).map(({ full, rel }) => ({ path: rel, bytes: fs.statSync(full).size, sha256: sha256(full) }));
const stagedArchive=path.join(stage,'runtime-build.tar.gz');
run('tar', ['-czf', stagedArchive, '-C', stage, 'engine', 'runtime']);
const {file:engineTarName,sha256:engineSha,bytes:engineBytes}=publishRuntimeArchive(stagedArchive,MIRROR,macTarget);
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
const stagedManifest=path.join(stage,'runtime-manifest.json');
fs.writeFileSync(stagedManifest,JSON.stringify(runtimeManifest,null,2)+'\n',{flag:'wx'});
fs.renameSync(stagedManifest,runtimeManifestPath);
const engineManifest = {
  name: 'kaka-hermes-engine',
  app_version: pkg.version,
  build: { commit: buildCommit, source_clean: sourceClean },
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
  build: { commit: buildCommit, source_clean: sourceClean },
  api: { version: pkg.version, schema_version: apiSchemaVersion },
  notes: [
    '聊天署名、输入提示、历史会话与内置助手自我介绍统一使用「'+desktopBrand.persona+'」。',
    '桌面图标、登录页、工作台和助手头像统一换成魔法犬。支持对话、生成图片、生成视频、生成播客、生成配音、语音听写和语音对话。',
    '创作工作台保留四个生成按钮。编程创作与可选的图片输入共用对话模型。播客音频节目与配音可分别配置和计费。',
    '使用麦克风听写可将转写结果追加到草稿。输入框为空时，点击波形按钮开启逐轮语音对话，录音确认后才发送。',
    '可用能力取决于平台配置、套餐和账号权限。学生媒体审核限制继续生效。',
    bundleRuntime ? 'Apple 芯片 Mac 版内置 Hermes 运行时，首次启动会自动校验并安装。登录和云端功能仍需机构服务。' : 'Apple 芯片 Mac 版首次启动时会从服务端下载并校验 Hermes 运行时。',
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
  extendInfo:{NSMicrophoneUsageDescription:'在你主动录音时使用麦克风，供语音听写和逐轮语音对话使用。上传前需要你再次确认。'},
  extraResource: [runtimeManifestPath, ...(bundleRuntime ? [path.join(MIRROR,engineTarName)] : []), path.join(RELEASES, 'update.json'), ...(updateTrustResource?[updateTrustResource]:[])],
  ignore: [/^\/test(\/|$)/, /^\/node_modules\/(?!ws(\/|$))/, /^\/scripts(\/|$)/, /^\/build(\/|$)/, /^\/vite\.config\.mjs$/, /^\/index\.html$/, /^\/src(\/|$)/],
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
  `${sha256(path.join(MIRROR, `${engineTarName}.sha256`))}  runtime-mirror/${engineTarName}.sha256`,
  `${sha256(runtimeManifestPath)}  runtime-mirror/runtime-manifest.json`,
  `${sha256(path.join(RELEASES, 'engine-manifest.json'))}  engine-manifest.json`,
  `${sha256(path.join(RELEASES, 'update.json'))}  update.json`,
  `${sha256(path.join(RELEASES, 'latest-mac.yml'))}  latest-mac.yml`,
  '',
].join('\n'));
console.log(`[pack] OK → ${finalApp}`);
console.log(`[pack] zip: ${ZIP_NAME} · ${(zipBuf.length / 1024 / 1024).toFixed(1)} MB`);
console.log(`[pack] sha512(base64): ${zipSha512.slice(0, 28)}…`);
console.log(`[pack] runtime: runtime-mirror/${engineTarName} · ${(engineBytes / 1024 / 1024).toFixed(1)} MB · ${engineSha.slice(0, 16)}…`);
if (bundleRuntime) console.log('[pack] 内置 Hermes 运行时归档');
else console.log(`[pack] app 只带 bootstrap + runtime-manifest；运行环境由自营镜像自动下载补全（${PUBLIC_BASES.join(', ')}）`);
