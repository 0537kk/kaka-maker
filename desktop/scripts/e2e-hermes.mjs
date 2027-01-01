#!/usr/bin/env node
// 咔咔创客桌面端验收：真实 hermes-agent 进程 + 本地离线演示模型（kaka-local）
// 覆盖：登录 → 网关就绪 → 咔咔生成贪吃蛇（write_file 工具）→ 预览运行 → 助手回复
//      → 继续对话改背景（真实修改磁盘）→ 手工编辑代码并保存 → 云同步 r1 → 发布
//      → 社区试玩/无分享入口 → 撤回发布 → 再次发布 → 课程中心 → 黑客松。
// 运行：node scripts/e2e-hermes.mjs                 （默认优先测打包版 .app）
//      KAKA_E2E_TARGET=dev node scripts/e2e-hermes.mjs（测 Electron 开发版 dist）
// 测试自带临时云端 API 与临时用户数据，不接触正式数据库。临时目录必须在 /tmp：
// upstream Hermes 会把 /private/var/folders 下的相对写入视为系统敏感路径。
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('../../admin-web/node_modules/playwright-core');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');
const REPLICA = path.resolve(DESKTOP, '..');
const CLOUD_DIR = path.join(REPLICA, 'cloud-api');
const PORT = Number(process.env.KAKA_E2E_PORT || 8802);
const API = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.KAKA_E2E_SHOTS || '/tmp/kaka-e2e-hermes';
const PACKAGED_EXE = path.join(REPLICA, 'releases', 'mac-arm64', '咔咔创客.app', 'Contents', 'MacOS', '咔咔创客');
const target = process.env.KAKA_E2E_TARGET || (fs.existsSync(PACKAGED_EXE) ? 'packaged' : 'dev');
const packaged = target === 'packaged';
fs.mkdirSync(SHOTS, { recursive: true });
const dataDir = fs.mkdtempSync('/tmp/kaka-e2e-user-');
const cloudData = fs.mkdtempSync('/tmp/kaka-e2e-cloud-');
const apiProc = spawn(process.execPath, ['src/server.js'], {
  cwd: CLOUD_DIR,
  env: { ...process.env, NODE_ENV:'test', KAKA_DEMO_ACCOUNTS_ENABLED:'false', PORT: String(PORT), HOST: '127.0.0.1', KAKA_DATA_DIR: cloudData, KAKA_DB: path.join(cloudData, 'kaka.sqlite') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = '';
apiProc.stdout.on('data', (d) => { apiLog += String(d); });
apiProc.stderr.on('data', (d) => { apiLog += String(d); });
let apiUp = false;
for (let i = 0; i < 80 && !apiUp; i += 1) {
  await new Promise((r) => setTimeout(r, 250));
  try { const r = await fetch(`${API}/api/health`); apiUp = r.ok; } catch { /* starting */ }
}
if (!apiUp) { console.error('临时云端 API 启动失败：\n' + apiLog); apiProc.kill(); process.exit(1); }

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};
let passed = 0;
let failed = 0;
let app;
const finish = async (code) => {
  try { if (app) await app.close(); } catch { /* ignore */ }
  try { apiProc.kill('SIGTERM'); } catch { /* ignore */ }
  console.log(`\n=== ${passed}/${passed + failed} 通过 (${target}) ===`);
  process.exit(code);
};

try {
  console.log(`[e2e] target=${target} · api=${API} · shots=${SHOTS}`);
  app = await electron.launch({
    executablePath: packaged ? PACKAGED_EXE : path.join(DESKTOP, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: packaged ? [] : [DESKTOP],
    cwd: packaged ? path.dirname(PACKAGED_EXE) : DESKTOP,
    env: { ...process.env, KAKA_USER_DATA: dataDir, KAKA_NO_KEYCHAIN: '1', KAKA_CLOUD_API: API, KAKA_DEVTOOLS: '' },
    timeout: 30000,
  });
  const errors = [];
  const page = await app.firstWindow({ timeout: 30000 });
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('dialog', (d) => d.accept().catch(() => {}));
  const shot = async (name) => { await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  const test = (name, ok, detail = '') => { check(name, ok, detail); if (ok) passed += 1; else failed += 1; };
  const waitIdle = async () => { await page.waitForFunction(() => !document.querySelector('.km-working') && !document.querySelector('.km-send-btn.stop'), null, { timeout: 90000 }); };
  const readIndex = async () => page.evaluate(async () => { const ps = await window.kaka.projects.list(); const p = await window.kaka.projects.read({ id: ps[0].id, path: 'index.html' }); return p.content; });
  const pill = () => page.locator('.km-docbar .km-cloud-pill').innerText();

  // 0) 首次启动：安装包不自带运行时，先检查 → 自动下载 → 校验 → 安装 → 再启动 Hermes
  let sawSplash = false;
  if (packaged) {
    try {
      await page.waitForSelector('.km-runtime-splash', { timeout: 8000 });
      sawSplash = true;
      await page.waitForTimeout(350);
      await shot('00-runtime-bootstrap');
    } catch { /* 若本机已经极快完成，仍由下方严格状态断言校验 */ }
  }
  let runtimeReady = false;
  // 注意：waitForFunction 会把 async 函数的 Promise 当 truthy，必须在这里用宿主侧轮询 await IPC 结果。
  for (let i = 0; i < 300; i += 1) {
    try {
      const s = await page.evaluate(() => window.kaka.engine.status());
      if (s && s.ready && s.state === 'ready') { runtimeReady = true; break; }
    } catch { /* 页面/主进程尚在切换 */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  const runtimeBoot = await page.evaluate(async () => ({ status: await window.kaka.engine.status(), info: await window.kaka.app.info() }));
  if (packaged) {
    test('首次启动显示自动补全进度并真正下载安装运行时', runtimeReady && sawSplash && runtimeBoot.status.bootstrap?.source === 'download' && runtimeBoot.status.runtimeSource === 'download' && runtimeBoot.info.engineOnline === true, `source=${runtimeBoot.status.bootstrap?.source} runtimeSource=${runtimeBoot.status.runtimeSource} root=${runtimeBoot.status.bootstrap?.rootDir}`);
    test('运行环境安装到本机应用数据目录且不再内嵌于 .app', runtimeBoot.status.bootstrap?.rootDir === path.join(dataDir, 'runtime-env') && fs.existsSync(path.join(runtimeBoot.status.bootstrap.rootDir, '.kaka-runtime-installed.json')) && !fs.existsSync(path.join(path.dirname(PACKAGED_EXE), '..', 'Resources', 'engine')), `root=${runtimeBoot.status.bootstrap?.rootDir}`);
    await page.waitForSelector('.km-runtime-splash', { state: 'detached', timeout: 15000 });
    await page.waitForSelector('.login-page', { timeout: 15000 });
  } else {
    test('开发版 Hermes 网关已就绪', runtimeReady);
  }

  // 1) 启动与登录
  const envInfo = await app.evaluate(({ app: a }) => ({ version: a.getVersion(), packaged: a.isPackaged, resources: process.resourcesPath }));
  test('Electron 启动并显示登录页', await page.locator('.login-page').count() === 1, `version=${envInfo.version} packaged=${envInfo.packaged}`);
  test('运行目标与预期一致', envInfo.packaged === packaged);
  await page.waitForTimeout(500); await shot('01-login');
  await page.locator('#login-account').fill('13800000003');
  await page.locator('#login-password').fill('student123');
  test('显式填写隔离环境合成学员账号', (await page.inputValue('#login-account')) === '13800000003');
  await page.locator('.login-submit').click();
  await page.waitForSelector('.km-workspace', { timeout: 25000 });

  // 2) 真正的上游 Hermes 网关
  let ready = false;
  try { await page.waitForFunction(() => document.querySelector('.km-gateway')?.innerText.includes('网关就绪'), null, { timeout: 90000 }); ready = true; } catch { /* fail below */ }
  const status = await page.evaluate(() => window.kaka.engine.status());
  test('自动补全后 Hermes 网关就绪', ready && status.ready && status.engine === 'hermes-agent' && status.version === '0.18.21', `engine=${status.engine} version=${status.version} model=${status.model} tools=${status.tools.join(',')}`);
  const info = await page.evaluate(() => window.kaka.app.info());
  test('应用信息标明 Hermes 与完整 fork commit', info.engineCommit === '73ebbb3ff1c1ec22ca1d8951a09d2d93c092b541', `engineCommit=${info.engineCommit} engineVersion=${info.engineVersion}`);
  await page.waitForTimeout(600); await shot('02-workspace-hermes');

  // 3) 对话生成（Hermes 执行真正的 write_file 工具）
  await page.locator('.km-inline-suggest', { hasText: '帮我做一个贪吃蛇' }).click();
  await page.waitForFunction(() => document.querySelector('.km-preview-frame') || document.querySelectorAll('.km-msg.assistant').length >= 2, null, { timeout: 60000 });
  await waitIdle();
  await page.waitForSelector('.km-preview-frame', { timeout: 15000 });
  await page.waitForTimeout(700); await shot('03-snake-preview');
  const title = await page.locator('.km-doc-name').innerText();
  test('Hermes 写入作品并按「」自动命名', title.includes('贪吃蛇大冒险'), title);
  const frame = page.frames().find((f) => f.url().startsWith('kaka://'));
  test('kaka:// 预览真实运行 canvas', Boolean(frame) && (await frame.locator('canvas').count()) === 1, frame?.url() || 'no frame');
  let html = await readIndex();
  test('磁盘 index.html 由 Hermes 工具写入', html.includes('贪吃蛇大冒险') && html.includes('--bg:'), `bytes=${Buffer.byteLength(html)}`);

  // 4) 助手回复 + 继续对话改背景 + 保存代码
  await page.locator('.km-stage-tabs button').filter({ hasText: '对话' }).click();
  await page.waitForTimeout(300); await shot('04-chat-reply');
  const replies = await page.locator('.km-msg.assistant .km-bubble').allInnerTexts();
  test('上游 Hermes 返回咔咔助手回复', replies.length >= 1 && replies[replies.length - 1].includes('小蛇'), `replyChars=${replies.at(-1)?.length || 0}`);
  await page.locator('#km-prompt').fill('把背景换成蓝色，想要清新的感觉'); await page.locator('#km-prompt').press('Enter');
  await page.waitForSelector('.km-working', { timeout: 15000 }).catch(() => {});
  await waitIdle(); await page.waitForTimeout(500); await shot('05-blue-background');
  html = await readIndex();
  test('继续对话后真实工具修改磁盘 CSS 变量', html.includes('--bg: #0f2350'), html.match(/--bg:[^;]+;/)?.[0] || 'no --bg');
  const frame2 = page.frames().find((f) => f.url().startsWith('kaka://'));
  test('改色后预览仍能运行 canvas', Boolean(frame2) && (await frame2.locator('canvas').count()) === 1);
  await page.locator('.km-stage-tabs button').filter({ hasText: '代码' }).click();
  await page.waitForSelector('.km-code-editor textarea', { timeout: 10000 });
  const ed = page.locator('.km-code-editor textarea');
  await ed.fill(html + '\n<!-- kaka-hermes-e2e -->');
  await page.locator('.km-code-head button').filter({ hasText: '保存代码' }).click();
  await page.waitForTimeout(500); html = await readIndex();
  test('手工编辑源码并保存写入磁盘', html.includes('kaka-hermes-e2e'));
  await shot('06-code-editor');

  // 5) 同步 / 发布 / 社区（无站外分享）
  await page.locator('.km-sync-btn').click();
  await page.waitForFunction(() => document.querySelector('.km-docbar .km-cloud-pill')?.innerText.includes('已同步云端'), null, { timeout: 20000 });
  await page.waitForTimeout(300); await shot('07-synced');
  test('同步到云端生成修订 r1（未发布）', (await pill()).includes('r1') && (await pill()).includes('未发布'), await pill());
  test('同步后出现「发布到社区」按钮', await page.locator('.km-publish-btn').count() === 1);
  await page.locator('.km-publish-btn').click();
  await page.waitForFunction(() => document.querySelector('.km-docbar .km-cloud-pill')?.innerText.includes('已发布到社区'), null, { timeout: 20000 });
  await page.waitForTimeout(400); await shot('08-published');
  test('发布到机构作品社区 r1', (await pill()).includes('r1'), await pill());
  await page.locator('.km-cloud-foot .km-link-btn').first().click();
  await page.waitForSelector('.work-card', { timeout: 15000 });
  await page.waitForTimeout(500); await shot('09-community');
  const cards = await page.locator('.work-card').allInnerTexts();
  test('社区卡片出现已发布作品', cards.some((t) => t.includes('贪吃蛇大冒险')), `cards=${cards.length}`);
  const myCard = page.locator('.work-card', { hasText: '贪吃蛇大冒险' }).first();
  await myCard.click();
  await page.waitForSelector('.modal-frame', { timeout: 15000 });
  await page.waitForFunction(() => { const f = document.querySelector('.modal-frame'); return f && f.contentDocument && f.contentDocument.querySelector('canvas'); }, null, { timeout: 15000 }).catch(() => {});
  const modalFrame = await page.locator('.modal-frame').elementHandle().then((h) => h?.contentFrame());
  test('社区详情弹层 iframe(srcDoc sandbox) 可试玩 canvas', Boolean(modalFrame) && (await modalFrame.locator('canvas').count()) === 1);
  const shareControls = await page.locator('button,a').evaluateAll((els) => els.filter((el) => /复制.*链接|分享到|生成.*海报|分享作品/.test(el.innerText || '')).length);
  const externalLinks = await page.locator('a[href^="http"]').count();
  test('页面无分享按钮/外链（仅站内社区）', shareControls === 0 && externalLinks === 0, `shareControls=${shareControls} externalLinks=${externalLinks}`);
  await shot('10-community-modal');
  await page.locator('.work-modal .icon-btn.round').click();

  // 6) 撤回后再次发布
  await page.locator('.km-recent-item').filter({ hasText: '贪吃蛇大冒险' }).first().click();
  await page.waitForSelector('.km-workspace', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('.km-docbar .km-cloud-pill')?.innerText.includes('已发布到社区'), null, { timeout: 10000 });
  await page.locator('.km-cloud-actions button').filter({ hasText: '撤回发布' }).click();
  await page.waitForFunction(() => document.querySelector('.km-docbar .km-cloud-pill')?.innerText.includes('未发布'), null, { timeout: 15000 });
  test('撤回发布回到未发布状态', (await pill()).includes('未发布'), await pill());
  await page.locator('.km-publish-btn').click();
  await page.waitForFunction(() => document.querySelector('.km-docbar .km-cloud-pill')?.innerText.includes('已发布到社区'), null, { timeout: 15000 });
  test('再次发布成功', (await pill()).includes('已发布到社区'), await pill());

  // 7) 课程中心 & 黑客松（云端真实数据）
  await page.locator('.km-side-link').filter({ hasText: '课程中心' }).click();
  await page.waitForSelector('.course-card', { timeout: 15000 });
  await page.waitForTimeout(400); await shot('11-courses');
  const courseCount = await page.locator('.course-card').count();
  test('课程中心从云端加载课程', courseCount >= 4, `courses=${courseCount}`);
  await page.locator('.course-card').first().click();
  await page.waitForSelector('.course-modal', { timeout: 15000 });
  await page.waitForTimeout(400); await shot('12-course-detail');
  test('课程详情展示课时与课堂素材', await page.locator('.lesson-head').count() >= 1, `lessons=${await page.locator('.lesson-head').count()}`);
  await page.locator('.course-modal .icon-btn.round').first().click().catch(() => {});
  await page.keyboard.press('Escape');
  await page.locator('.km-side-link').filter({ hasText: '黑客松' }).click();
  await page.waitForSelector('.km-hack-hero', { timeout: 15000 });
  await page.waitForTimeout(500); await shot('13-hackathon');
  const hackText = await page.locator('.km-simple-page').innerText();
  test('黑客松页面展示赛季/提交（真实接口）', hackText.includes('黑客松') && hackText.length > 80, `chars=${hackText.length}`);

  test('全程渲染进程无 console/page/CSP 错误', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (err) {
  failed += 1;
  console.log('FAIL  测试流程异常 — ' + err.message.split('\n').slice(0, 3).join(' | '));
  try { const p = await app?.firstWindow(); if (p) await p.screenshot({ path: path.join(SHOTS, '99-failure.png') }); } catch { /* ignore */ }
}
console.log(`RESULT ${failed === 0 ? 'ALL PASS' : `FAILED ${failed}`} · data=${dataDir}`);
await finish(failed === 0 ? 0 : 1);
