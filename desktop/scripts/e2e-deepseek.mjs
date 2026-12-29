#!/usr/bin/env node
// 咔咔创客 · DeepSeek 真实模型链路验收（本地 OpenAI-compatible 模拟上游，不消耗真实额度）
// 管理后台填写 API Key → 加密入库并启用 kaka-chat → 打包桌面端经云端代理调用真实 DeepSeek 协议
// → Hermes 执行 write_file 工具 → 作品可预览 → 扣积分有台账 → Key 不下发桌面/不落 config/log。
// 用法：node desktop/scripts/e2e-deepseek.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { chromium, _electron: electron } = require('../../admin-web/node_modules/playwright-core');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');
const REPLICA = path.resolve(DESKTOP, '..');
const CLOUD_DIR = path.join(REPLICA, 'cloud-api');
const API_PORT = Number(process.env.KAKA_DEEPSEEK_E2E_API_PORT || 8805);
const UPSTREAM_PORT = Number(process.env.KAKA_DEEPSEEK_E2E_UPSTREAM_PORT || 8815);
const API = `http://127.0.0.1:${API_PORT}`;
const UPSTREAM = `http://127.0.0.1:${UPSTREAM_PORT}`;
const SHOTS = process.env.KAKA_E2E_SHOTS || '/tmp/kaka-e2e-deepseek';
const CHROME = process.env.KAKA_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PACKAGED_EXE = path.join(REPLICA, 'releases', 'mac-arm64', '咔咔创客.app', 'Contents', 'MacOS', '咔咔创客');
const TEST_KEY = 'sk-kaka-e2e-deepseek-only-test-2c1d';
const studentAccount = '13800000003';
fs.mkdirSync(SHOTS, { recursive: true });
const dataDir = fs.mkdtempSync('/tmp/kaka-deepseek-user-');
const cloudData = fs.mkdtempSync('/tmp/kaka-deepseek-cloud-');
const dbPath = path.join(cloudData, 'kaka.sqlite');
const results = [];
let passed = 0; let failed = 0;
const test = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (ok) passed += 1; else failed += 1;
};
const readDb = (fn) => { const db = new DatabaseSync(dbPath); try { return fn(db); } finally { db.close(); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE = [
  '<!doctype html>', '<html lang="zh-CN"><head><meta charset="utf-8"><title>DeepSeek 真实模型验收</title>',
  '<style>html,body{margin:0;min-height:100%}body{background:linear-gradient(135deg,#e8f2ff,#fbf1ff);font-family:-apple-system,"PingFang SC",sans-serif;display:grid;place-items:center}main{width:560px;padding:34px;border-radius:24px;background:#fff;box-shadow:0 18px 50px #284d7a22;text-align:center}h1{margin:0 0 8px;color:#15356b;font-size:25px}p{margin:0 0 18px;color:#667da3}canvas{border-radius:16px;width:100%;height:220px}</style></head>',
  '<body><main><h1>DeepSeek 真实模型验收</h1><p>经咔咔云端网关 · Hermes Agent 工具创建</p><canvas id="stage" width="560" height="220"></canvas></main>',
  '<script>const c=document.getElementById("stage"),g=c.getContext("2d");const h=g.createLinearGradient(0,0,560,220);h.addColorStop(0,"#2852d9");h.addColorStop(1,"#9b57e8");g.fillStyle=h;g.fillRect(0,0,560,220);g.fillStyle="#fff";g.font="bold 34px system-ui";g.fillText("DeepSeek × Hermes",58,105);g.font="18px system-ui";g.fillText("真实模型链路验收",58,145);g.beginPath();g.arc(455,78,30,0,Math.PI*2);g.fillStyle="#ffffff33";g.fill();</script></body></html>',
].join('');
const toolArgs = JSON.stringify({ path: 'index.html', content: PAGE });
const chatRequests = []; let modelRequests = 0; let seq = 0;
const usage = { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 };
const upstream = http.createServer(async (req, res) => {
  const sendJson = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET' && req.url === '/models') {
    modelRequests += 1;
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) return sendJson(401, { error: { message: 'bad key' } });
    return sendJson(200, { object: 'list', data: [{ id: 'deepseek-chat', object: 'model' }, { id: 'deepseek-reasoner', object: 'model' }] });
  }
  if (req.method !== 'POST' || req.url !== '/chat/completions') return sendJson(404, { error: { message: 'not found' } });
  let raw = ''; for await (const c of req) raw += c;
  let body = {}; try { body = JSON.parse(raw); } catch { return sendJson(400, { error: { message: 'bad json' } }); }
  const id = `chatcmpl-kaka-${++seq}`; const model = body.model;
  const rec = { id, model, stream: !!body.stream, auth: req.headers.authorization, hasTools: Array.isArray(body.tools) && body.tools.length > 0, roles: Array.isArray(body.messages) ? body.messages.map((m) => m.role) : [] };
  chatRequests.push(rec);
  if (rec.auth !== `Bearer ${TEST_KEY}`) return sendJson(401, { error: { message: 'bad upstream key' } });
  if (model !== 'deepseek-chat') return sendJson(400, { error: { message: 'kaka-chat must map to deepseek-chat' } });
  const hasToolResult = rec.roles.includes('tool');
  const finalText = 'DeepSeek 真实模型已完成创作：已经通过 Hermes 的 write_file 工具写入 index.html，并完成预览。';
  if (!body.stream) {
    return sendJson(200, {
      id, object: 'chat.completion', created: 1, model,
      choices: [{ index: 0, message: hasToolResult ? { role: 'assistant', content: finalText } : { role: 'assistant', content: null, tool_calls: [{ id: `call_kaka_${seq}`, type: 'function', function: { name: 'write_file', arguments: toolArgs } }] }, finish_reason: hasToolResult ? 'stop' : 'tool_calls' }], usage,
    });
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const chunk = (delta, finish_reason = null, extra = {}) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`);
  chunk({ role: 'assistant', content: '' });
  if (hasToolResult) {
    for (const part of [finalText.slice(0, 25), finalText.slice(25)]) chunk({ content: part });
    chunk({}, 'stop');
  } else {
    const callId = `call_kaka_${seq}`;
    chunk({ tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: 'write_file', arguments: '' } }] });
    const cut = Math.floor(toolArgs.length / 2);
    chunk({ tool_calls: [{ index: 0, function: { arguments: toolArgs.slice(0, cut) } }] });
    chunk({ tool_calls: [{ index: 0, function: { arguments: toolArgs.slice(cut) } }] });
    chunk({}, 'tool_calls');
  }
  res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [], usage })}\n\n`);
  res.write('data: [DONE]\n\n'); res.end();
});
await new Promise((r) => upstream.listen(UPSTREAM_PORT, '127.0.0.1', r));

const apiProc = spawn(process.execPath, ['src/server.js'], {
  cwd: CLOUD_DIR,
  env: { ...process.env, PORT: String(API_PORT), HOST: '127.0.0.1', KAKA_DATA_DIR: cloudData, KAKA_DB: dbPath },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = ''; apiProc.stdout.on('data', (d) => { apiLog += String(d); }); apiProc.stderr.on('data', (d) => { apiLog += String(d); });
let browser; let app;
try {
  console.log(`[deepseek-e2e] api=${API} upstream=${UPSTREAM} shots=${SHOTS}`);
  let apiUp = false;
  for (let i = 0; i < 80 && !apiUp; i += 1) { await sleep(250); try { apiUp = (await fetch(`${API}/api/health`)).ok; } catch { /* starting */ } }
  if (!apiUp) throw new Error('临时云端 API 启动失败：' + apiLog);

  // 1) 管理后台真实填 Key、设地址、启用并测试连接
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, locale: 'zh-CN' });
  const page = await context.newPage();
  const adminErrors = [];
  page.on('pageerror', (e) => adminErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') adminErrors.push(m.text()); });
  await page.goto(`${API}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.demo-acc', { timeout: 15000 });
  await page.locator('.demo-acc').nth(0).click();
  await page.locator('button[type=submit]').click();
  await page.waitForURL(/\/admin$/, { timeout: 15000 });
  await page.goto(`${API}/admin/billing`, { waitUntil: 'domcontentloaded' });
  const kakaRow = page.locator('tbody tr', { hasText: 'kaka-chat' }).first();
  await kakaRow.waitFor({ timeout: 15000 });
  test('DeepSeek 并入原 kaka-chat 模型配置，顶部无独立接入卡片', (await page.getByText('DeepSeek 真实模型接入', { exact: true }).count()) === 0 && (await kakaRow.innerText()).includes('deepseek') && (await kakaRow.innerText()).includes('待填写 API Key'), (await kakaRow.innerText()).replace(/\n/g, ' '));
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, '01-admin-deepseek-empty.png'), fullPage: true });
  await kakaRow.locator('button', { hasText: '编辑' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ timeout: 10000 });
  const keyInput = dialog.locator('input[type=password]');
  const upstreamInput = dialog.locator('input[list="kaka-deepseek-models"]');
  const baseInput = dialog.locator('.field').filter({ hasText: '上游地址 / Base URL' }).locator('input');
  test('原 kaka-chat 编辑弹窗显示固定标识、供应商 deepseek 与真实模型字段', (await dialog.locator('input').nth(0).inputValue()) === 'kaka-chat' && (await dialog.locator('input').nth(0).isDisabled()) && (await dialog.locator('input').nth(1).inputValue()) === 'deepseek' && (await dialog.getByText('kaka-chat 的真实模型配置', { exact: false }).count()) >= 1, 'kaka-chat → deepseek');
  await keyInput.fill(TEST_KEY);
  await baseInput.fill(UPSTREAM);
  await upstreamInput.fill('deepseek-chat');
  const modelEnabledSwitch = dialog.locator('button.switch').nth(1);
  test('填写 Key 后可沿用原 kaka-chat 的启用状态开启 DeepSeek', (await modelEnabledSwitch.getAttribute('aria-pressed')) === 'true');
  const savePromise = page.waitForResponse((r) => r.url() === `${API}/api/admin/ai-provider` && r.request().method() === 'PUT');
  await dialog.locator('.modal-foot button', { hasText: '保存配置' }).click();
  const saveRes = await savePromise; const saveJson = await saveRes.json();
  test('控制台保存 DeepSeek 配置并启用成功', saveRes.status() === 200 && saveJson?.data?.active === true && saveJson?.data?.enabled === true, `active=${saveJson?.data?.active} key_hint=${saveJson?.data?.key_hint}`);
  await page.waitForFunction(() => [...document.querySelectorAll('.toast.success')].some((t) => t.innerText.includes('DeepSeek 真实模型已保存并启用')), null, { timeout: 10000 });
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  await page.waitForFunction(() => { const row = [...document.querySelectorAll('tbody tr')].find((r) => r.innerText.includes('kaka-chat')); return Boolean(row && row.innerText.includes('已启用')); }, null, { timeout: 10000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(3100);
  await page.screenshot({ path: path.join(SHOTS, '02-admin-deepseek-enabled.png'), fullPage: true });
  await kakaRow.locator('button', { hasText: '编辑' }).click();
  await dialog.waitFor({ timeout: 10000 });
  const testPromise = page.waitForResponse((r) => r.url() === `${API}/api/admin/ai-provider/test` && r.request().method() === 'POST');
  await dialog.locator('.modal-foot button', { hasText: '测试已保存的连接' }).click();
  const testRes = await testPromise; const testJson = await testRes.json();
  await page.waitForFunction(() => [...document.querySelectorAll('.toast.success')].some((t) => t.innerText.includes('连接成功')) && document.querySelectorAll('.toast.error').length === 0, null, { timeout: 10000 });
  const successToast = await page.locator('.toast.success').last().innerText();
  test('管理后台测试连接经真实 HTTPS 客户端访问供应商 /models 并显示成功提示', testRes.status() === 200 && testJson?.data?.ok === true && modelRequests >= 1 && successToast.includes('连接成功'), `ok=${testJson?.data?.ok} models=${(testJson?.data?.models || []).join(',')} toast=${successToast}`);
  await dialog.getByText('连接测试成功：', { exact: false }).waitFor({ timeout: 10000 });
  const adminBody = await page.locator('body').innerText();
  test('管理后台回显只含末四位掩码，不含完整 Key', !adminBody.includes(TEST_KEY) && adminBody.includes('2c1d'));
  await page.waitForTimeout(450);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(SHOTS, '02b-admin-kaka-chat-deepseek-modal.png'), fullPage: false });
  await dialog.locator('.modal-foot button', { hasText: '取消' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  const adminToken = await page.evaluate(() => localStorage.getItem('kaka_admin_token'));
  const providerRaw = await (await fetch(`${API}/api/admin/ai-provider`, { headers: { Authorization: `Bearer ${adminToken}` } })).text();
  test('管理 API 响应不泄露 Key 或密文', !providerRaw.includes(TEST_KEY) && !providerRaw.includes('api_key_enc') && !providerRaw.includes(providerRaw.match(/"key_enc[^"]*"/)?.[0] || 'v1:'));
  const dbState = readDb((db) => ({ p: db.prepare("SELECT * FROM ai_providers WHERE provider='deepseek'").get(), m: db.prepare("SELECT provider,base_url,enabled FROM ai_models WHERE name='kaka-chat'").get() }));
  test('Key 以 AES-GCM 密文入库且 kaka-chat 已改为 deepseek', !!dbState.p?.api_key_enc?.startsWith('v1:') && !dbState.p.api_key_enc.includes(TEST_KEY) && dbState.p.enabled === 1 && dbState.m?.provider === 'deepseek' && dbState.m?.base_url === UPSTREAM && dbState.m?.enabled === 1);
  test('管理后台配置过程无页面错误', adminErrors.length === 0, adminErrors.slice(0, 1).join('; '));
  await browser.close(); browser = null;
  const orgBefore = readDb((db) => db.prepare('SELECT o.id, o.balance_points AS balance FROM orgs o JOIN users u ON u.org_id=o.id WHERE u.phone=?').get(studentAccount));

  // 2) 打包桌面端：登录后自动从云端发现 DeepSeek 并重启 Hermes 网关
  app = await electron.launch({
    executablePath: PACKAGED_EXE, args: [], cwd: path.dirname(PACKAGED_EXE),
    env: { ...process.env, KAKA_USER_DATA: dataDir, KAKA_NO_KEYCHAIN: '1', KAKA_CLOUD_API: API, KAKA_DEVTOOLS: '' }, timeout: 30000,
  });
  const win = await app.firstWindow({ timeout: 30000 });
  const errors = [];
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  win.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  const shot = (name) => win.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const statusNow = () => win.evaluate(() => window.kaka.engine.status());
  // 首次启动自动补全依赖的初始网关（无会话时为 kaka-local）。
  let bootReady = false;
  for (let i = 0; i < 200; i += 1) { try { const s = await statusNow(); if (s?.ready && s?.state === 'ready') { bootReady = true; break; } } catch { /* 页面切换中 */ } await sleep(400); }
  if (!bootReady) throw new Error('桌面端初始运行环境未就绪');
  await win.waitForSelector('.login-page', { timeout: 15000 });
  await win.locator('.demo-account', { hasText: '小满' }).click();
  await win.locator('.login-submit').click();
  await win.waitForSelector('.km-workspace', { timeout: 30000 });
  let deepStatus = null;
  for (let i = 0; i < 180; i += 1) {
    try { const s = await statusNow(); if (s?.ready && s?.state === 'ready' && s?.mode === 'deepseek') { deepStatus = s; break; } } catch { /* 模型切换重启中 */ }
    await sleep(500);
  }
  test('打包桌面端自动选用 kaka-chat → DeepSeek 路由并启动 Hermes', Boolean(deepStatus) && deepStatus.engine === 'hermes-agent' && deepStatus.model === 'kaka-chat' && deepStatus.upstreamModel === 'deepseek-chat' && deepStatus.provider === 'deepseek', deepStatus ? `model=${deepStatus.model} mode=${deepStatus.mode} label=${deepStatus.modelLabel}` : '未就绪');
  await win.waitForTimeout(800);
  const modelBtn = await win.locator('.km-model-btn').innerText();
  const footer = await win.locator('.km-composer-foot').innerText();
  test('客户端模型按钮只显示模型名 deepseek-chat，Footer 仍明确标注云端计费', modelBtn.trim() === 'deepseek-chat' && footer.includes('deepseek-chat') && footer.includes('经咔咔云端网关调用') && !footer.includes('不联网'), modelBtn.trim());
  await shot('03-workspace-deepseek');
  await win.locator('.km-model-btn').click();
  await win.waitForTimeout(350);
  const options = await win.locator('.km-model-pop button').allInnerTexts();
  test('默认不开放本地演示候选，模型菜单仅有真实 kaka-chat', options.length === 1 && options[0].includes('DeepSeek · deepseek-chat') && !options.join(' ').includes('kaka-local'), options.join(' | ').replace(/\n/g, ' '));
  await shot('03b-model-menu-deepseek');
  await win.locator('.km-model-btn').click();
  const configText = fs.readFileSync(path.join(dataDir, 'hermes-home', 'config.yaml'), 'utf8');
  test('Hermes 配置指向云端代理且 Key 不下发、不落盘', configText.includes('${KAKA_GATEWAY_TOKEN}') && configText.includes(`${API}/api/org/ai/hermes/v1`) && configText.includes('kaka-chat') && !configText.includes(TEST_KEY), 'config.yaml 使用环境变量占位');

  // 3) 真实上游兼容协议：工具调用流式分片 → Hermes write_file → 第二次请求携带工具结果 → 最终回复
  await win.locator('.km-inline-suggest', { hasText: '帮我做一个贪吃蛇' }).click();
  await win.waitForFunction(() => !document.querySelector('.km-working') && !document.querySelector('.km-send-btn.stop') && document.querySelector('.km-preview-frame'), null, { timeout: 90000 });
  await win.waitForTimeout(700); await shot('04-deepseek-tool-result');
  const reply = await win.evaluate(async () => {
    const ps = await window.kaka.projects.list(); const p = await window.kaka.projects.read({ id: ps[0].id, path: 'index.html' });
    return { title: ps[0].title, content: p.content };
  });
  test('DeepSeek 协议工具调用经 Hermes 真实写入磁盘', reply.content.includes('DeepSeek 真实模型验收') && reply.content.includes("getElementById(\"stage\")") && reply.title.length > 0, `title=${reply.title} bytes=${Buffer.byteLength(reply.content)}`);
  const frame = win.frames().find((f) => f.url().startsWith('kaka://'));
  test('工具写入的作品在 kaka:// 预览中真实运行 canvas', Boolean(frame) && (await frame.locator('canvas').count()) === 1, frame?.url() || 'no frame');
  await win.locator('.km-stage-tabs button').filter({ hasText: '对话' }).click();
  await win.waitForTimeout(300);
  const bubbles = await win.locator('.km-msg.assistant .km-bubble').allInnerTexts();
  test('最终助手回复来自上游响应并标注 DeepSeek', bubbles.some((t) => t.includes('DeepSeek 真实模型已完成创作')) && (await win.locator('.km-ai-name').innerText()).includes('DeepSeek'), `bubbles=${bubbles.length}`);
  await shot('05-deepseek-chat-reply');
  const calls = chatRequests.filter((r) => r.id && r.id.startsWith('chatcmpl-kaka-'));
  test('上游收到真实 DeepSeek 模型请求且经过云端网关隐藏密钥', calls.length >= 2 && calls.every((r) => r.model === 'deepseek-chat' && r.auth === `Bearer ${TEST_KEY}` && r.stream === true), `requests=${calls.length} models=${[...new Set(calls.map((r) => r.model))].join(',')} stream=${calls.map((r) => r.stream).join('/')}`);
  test('Hermes 请求携带工具 schema，第二轮携带 tool 结果', calls.some((r) => r.hasTools && !r.roles.includes('tool')) && calls.some((r) => r.roles.includes('tool')), calls.map((r) => `tools=${r.hasTools} roles=${r.roles.join('/')}`).join(' || ').slice(0, 220));
  let usageRows = []; let orgAfter = null;
  for (let i = 0; i < 20; i += 1) {
    usageRows = readDb((db) => db.prepare('SELECT * FROM usage_records ORDER BY id').all());
    orgAfter = readDb((db) => db.prepare('SELECT balance_points AS balance FROM orgs WHERE id=?').get(orgBefore.id));
    if (usageRows.length >= 2 && orgAfter.balance < orgBefore.balance) break;
    await sleep(250);
  }
  const points = usageRows.reduce((n, r) => n + Number(r.points || 0), 0);
  test('每轮真实调用写入 deepseek 用量台账并扣减机构积分', usageRows.length === calls.length && usageRows.every((r) => r.source === 'deepseek' && r.model === 'kaka-chat' && r.input_tokens === 1200 && r.output_tokens === 300 && r.points === 2 && String(r.detail).includes('deepseek-chat')) && orgBefore.balance - orgAfter.balance === points && points === calls.length * 2, `calls=${calls.length} records=${usageRows.length} points=${points} balance ${orgBefore.balance}→${orgAfter.balance}`);
  const filesToScan = [];
  const walk = (dir) => { for (const ent of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, ent.name); if (ent.isDirectory()) walk(p); else if (/\.(json|yaml|yml|log|txt)$/.test(ent.name) && fs.statSync(p).size < 2e6) filesToScan.push(p); } };
  walk(path.join(dataDir, 'hermes-home'));
  const userPref = path.join(dataDir, 'model-preference.json'); if (fs.existsSync(userPref)) filesToScan.push(userPref);
  const leaked = filesToScan.filter((f) => fs.readFileSync(f, 'utf8').includes(TEST_KEY));
  const bodyText = await win.locator('body').innerText();
  test('桌面配置、日志、偏好与页面均不泄露供应商 API Key', leaked.length === 0 && !bodyText.includes(TEST_KEY), `scanned=${filesToScan.length}`);
  test('真实 DeepSeek 链路全程无渲染进程错误', errors.length === 0, errors.slice(0, 1).join('; '));
} catch (e) {
  console.error('E2E_ERROR', e?.stack || e);
  failed += 1;
} finally {
  try { if (app) await app.close(); } catch { /* ignore */ }
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  try { apiProc.kill('SIGTERM'); } catch { /* ignore */ }
  await new Promise((r) => upstream.close(r));
}
console.log(`\n=== DeepSeek 打包链路：${passed}/${passed + failed} 通过 ===`);
if (failed) console.log('临时 API 日志：\n' + apiLog.slice(-1500));
process.exit(failed ? 1 : 0);
