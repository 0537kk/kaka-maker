#!/usr/bin/env node
// 咔咔创客 · DeepSeek 真实模型链路验收（本地 OpenAI-compatible 模拟上游，不消耗真实额度）
// 管理后台填写 API Key、把 kaka-chat 的上游设为 deepseek-flash → 加密入库并启用 → 打包桌面端自选思考与推理强度
// → 经云端代理调用真实 DeepSeek 协议
// → Hermes 执行 write_file 工具 → 作品可预览 → 扣积分有台账 → Key 不下发桌面/不落 config/log。
// 用法：node desktop/scripts/e2e-deepseek.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fixtureAccountPaths} from './e2e-fixture-paths.mjs';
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
const PYTHON_FILE = '快速排序/快速排序.py';
const PYTHON_CODE = [
  '"""咔咔创客 · 可直接运行的快速排序示例"""',
  'import sys',
  '',
  'def quick_sort(values):',
  '    if len(values) <= 1:',
  '        return values[:]',
  '    pivot = values[len(values) // 2]',
  '    left = [item for item in values if item < pivot]',
  '    middle = [item for item in values if item == pivot]',
  '    right = [item for item in values if item > pivot]',
  '    return quick_sort(left) + middle + quick_sort(right)',
  '',
  'if __name__ == "__main__":',
  '    raw = sys.stdin.readline().strip()',
  '    if not raw:',
  '        print("请输入一串数字，用空格或逗号分隔。")',
  '        sys.exit(2)',
  '    numbers = [int(part) for part in raw.replace(",", " ").split()]',
  '    print("排序前:", numbers)',
  '    sorted_numbers = quick_sort(numbers)',
  '    print("排序后:", sorted_numbers)',
  '    assert sorted_numbers == sorted(numbers)',
].join('\n');
const pythonToolArgs = JSON.stringify({ path: PYTHON_FILE, content: PYTHON_CODE });
const pythonFinalText = '快速排序代码已写好，带交互输入和排序结果校验。点击右侧「快速排序/快速排序.py」，再点「运行」，输入一串数字试试。';
const chatRequests = []; let modelRequests = 0; let seq = 0;
const usage = { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 };
const upstream = http.createServer(async (req, res) => {
  const sendJson = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET' && req.url === '/models') {
    modelRequests += 1;
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) return sendJson(401, { error: { message: 'bad key' } });
    return sendJson(200, { object: 'list', data: [{ id: 'deepseek-chat', object: 'model' }, { id: 'deepseek-flash', object: 'model' }, { id: 'deepseek-reasoner', object: 'model' }] });
  }
  if (req.method !== 'POST' || req.url !== '/chat/completions') return sendJson(404, { error: { message: 'not found' } });
  let raw = ''; for await (const c of req) raw += c;
  let body = {}; try { body = JSON.parse(raw); } catch { return sendJson(400, { error: { message: 'bad json' } }); }
  const id = `chatcmpl-kaka-${++seq}`; const model = body.model;
  const rec = { id, model, stream: !!body.stream, auth: req.headers.authorization, hasTools: Array.isArray(body.tools) && body.tools.length > 0, roles: Array.isArray(body.messages) ? body.messages.map((m) => m.role) : [], thinking: body.thinking?.type || null, reasoningEffort: body.reasoning_effort || null, echoedReasoning: Array.isArray(body.messages) && body.messages.some((m) => m.role === 'assistant' && m.tool_calls && typeof m.reasoning_content === 'string' && m.reasoning_content.trim().length > 0) };
  chatRequests.push(rec);
  if (rec.auth !== `Bearer ${TEST_KEY}`) return sendJson(401, { error: { message: 'bad upstream key' } });
  if (!['deepseek-chat', 'deepseek-flash'].includes(model)) return sendJson(400, { error: { message: 'kaka-chat must map to a configured DeepSeek upstream model' } });
  const messages = Array.isArray(body.messages) ? body.messages : [];
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) { if (messages[i]?.role === 'user') { lastUser = i; break; } }
  const latestUserText = lastUser >= 0 ? (typeof messages[lastUser].content === 'string' ? messages[lastUser].content : JSON.stringify(messages[lastUser].content)) : '';
  const wantsPython = /快速排序|Python/.test(latestUserText);
  const hasToolResult = lastUser >= 0 && messages.slice(lastUser + 1).some((m) => m.role === 'tool');
  const activeToolArgs = wantsPython ? pythonToolArgs : toolArgs;
  const finalText = wantsPython ? pythonFinalText : 'DeepSeek 真实模型已完成创作：已经通过 Hermes 的 write_file 工具写入 index.html，并完成预览。';
  rec.kind = wantsPython ? 'python' : 'html';
  if (!body.stream) {
    return sendJson(200, {
      id, object: 'chat.completion', created: 1, model,
      choices: [{ index: 0, message: hasToolResult ? { role: 'assistant', content: finalText } : { role: 'assistant', content: null, tool_calls: [{ id: `call_kaka_${seq}`, type: 'function', function: { name: 'write_file', arguments: activeToolArgs } }] }, finish_reason: hasToolResult ? 'stop' : 'tool_calls' }], usage,
    });
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const chunk = (delta, finish_reason = null, extra = {}) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`);
  chunk({ role: 'assistant', content: '' });
  if (hasToolResult) {
    if (body.thinking?.type === 'enabled') chunk({ reasoning_content: '工具结果已拿到，可以整理最终回复。' });
    for (const part of [finalText.slice(0, 25), finalText.slice(25)]) chunk({ content: part });
    chunk({}, 'stop');
  } else {
    if (body.thinking?.type === 'enabled') chunk({ reasoning_content: '先分析任务，再调用文件工具写入作品。' });
    const callId = `call_kaka_${seq}`;
    chunk({ tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: 'write_file', arguments: '' } }] });
    const cut = Math.floor(activeToolArgs.length / 2);
    chunk({ tool_calls: [{ index: 0, function: { arguments: activeToolArgs.slice(0, cut) } }] });
    chunk({ tool_calls: [{ index: 0, function: { arguments: activeToolArgs.slice(cut) } }] });
    chunk({}, 'tool_calls');
  }
  res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [], usage })}\n\n`);
  res.write('data: [DONE]\n\n'); res.end();
});
await new Promise((r) => upstream.listen(UPSTREAM_PORT, '127.0.0.1', r));

const apiProc = spawn(process.execPath, ['src/server.js'], {
  cwd: CLOUD_DIR,
  env: { ...process.env, NODE_ENV:'test', KAKA_DEMO_ACCOUNTS_ENABLED:'false', PORT: String(API_PORT), HOST: '127.0.0.1', KAKA_DATA_DIR: cloudData, KAKA_DB: dbPath },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = ''; apiProc.stdout.on('data', (d) => { apiLog += String(d); }); apiProc.stderr.on('data', (d) => { apiLog += String(d); });
let browser; let app;
try {
  console.log(`[deepseek-e2e] api=${API} upstream=${UPSTREAM} shots=${SHOTS}`);
  let apiUp = false;
  for (let i = 0; i < 80 && !apiUp; i += 1) { await sleep(250); try { apiUp = (await fetch(`${API}/api/health`)).ok; } catch { /* starting */ } }
  if (!apiUp) throw new Error('临时云端 API 启动失败：' + apiLog);
  // Explicit synthetic consent, only in this temporary mock-provider SQLite.
  const {grantSyntheticStudentConsents}=await import('../../cloud-api/test/support/student-consent-fixtures.js');
  const consentFixtureDb=new DatabaseSync(dbPath);try{grantSyntheticStudentConsents(consentFixtureDb,null,['external_ai']);}finally{consentFixtureDb.close();}

  // 1) 管理后台真实填 Key、设地址、启用并测试连接
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, locale: 'zh-CN' });
  const page = await context.newPage();
  const adminErrors = [];
  page.on('pageerror', (e) => adminErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') adminErrors.push(m.text()); });
  await page.goto(`${API}/login`, { waitUntil: 'domcontentloaded' });
  // This isolated loopback server owns the synthetic test fixtures. Do not
  // rely on a production-hidden demonstration shortcut.
  await page.locator('input[placeholder="请输入手机号"]').fill('13800000000',{timeout:15000});
  await page.locator('input[type=password]').fill('kaka123456');
  await page.locator('button[type=submit]').click();
  await page.waitForURL(/\/admin$/, { timeout: 15000 });
  await page.goto(`${API}/admin/billing`, { waitUntil: 'domcontentloaded' });
  const kakaRow = page.locator('tbody tr', { hasText: 'kaka-chat' }).first();
  await kakaRow.waitFor({ timeout: 15000 });
  test('DeepSeek 并入原 kaka-chat 模型配置，顶部无独立接入卡片；没有 Key 时不得标为真实调用已启用', (await page.getByText('DeepSeek 真实模型接入', { exact: true }).count()) === 0 && (await kakaRow.innerText()).includes('DeepSeek') && (await kakaRow.innerText()).includes('deepseek-chat') && (await kakaRow.innerText()).includes('待填写 API Key') && !(await kakaRow.innerText()).includes('已启用真实调用'), (await kakaRow.innerText()).replace(/\n/g, ' '));
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOTS, '01-admin-deepseek-empty.png'), fullPage: true });
  await kakaRow.locator('button', { hasText: '编辑' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ timeout: 10000 });
  const keyInput = dialog.locator('input[type=password]');
  const providerSelect = dialog.getByRole('combobox', { name: '选择供应商' });
  const upstreamInput = dialog.getByRole('combobox', { name: 'kaka-chat 模型映射' });
  const baseInput = dialog.locator('.field').filter({ hasText: '上游地址 / Base URL' }).locator('input');
  test('原 kaka-chat 编辑弹窗显示固定标识、供应商 deepseek 与本行真实模型字段', (await dialog.locator('input').nth(0).inputValue()) === 'kaka-chat' && (await dialog.locator('input').nth(0).isDisabled()) && (await providerSelect.inputValue()) === 'deepseek' && (await dialog.getByText('kaka-chat 这一个模型的真实配置', { exact: false }).count()) >= 1, 'kaka-chat → deepseek');
  await keyInput.fill(TEST_KEY);
  await baseInput.fill(UPSTREAM);
  await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="kaka-chat 模型映射"] option')].some((o) => o.value === 'deepseek-flash'), null, { timeout: 10000 });
  await upstreamInput.selectOption('deepseek-flash');
  const modelEnabledSwitch = dialog.locator('button.switch').nth(1);
  test('填写 Key 后可沿用原 kaka-chat 的启用状态开启 DeepSeek', (await modelEnabledSwitch.getAttribute('aria-pressed')) === 'true');
  const savePromise = page.waitForResponse((r) => /\/api\/admin\/ai-models\/\d+\/integration$/.test(r.url()) && r.request().method() === 'PUT');
  await dialog.locator('.modal-foot button', { hasText: '保存配置' }).click();
  const saveRes = await savePromise; const saveJson = await saveRes.json();
  test('控制台保存 kaka-chat 的 DeepSeek 绑定并启用成功', saveRes.status() === 200 && saveJson?.data?.config?.active === true && saveJson?.data?.config?.enabled === true && saveJson?.data?.model?.provider === 'deepseek' && saveJson?.data?.model?.upstream_model === 'deepseek-flash' && saveJson?.data?.model?.enabled === true, `active=${saveJson?.data?.config?.active} model=${saveJson?.data?.model?.upstream_model}`);
  await page.waitForFunction(() => [...document.querySelectorAll('.toast.success')].some((t) => t.innerText.includes('DeepSeek · kaka-chat 真实模型已保存并启用')), null, { timeout: 10000 });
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

  // 2) 打包桌面端：学生登录先使用本地演示，确认授权后主动选择 DeepSeek 并重启 Hermes 网关
  app = await electron.launch({
    executablePath: PACKAGED_EXE, args: [], cwd: path.dirname(PACKAGED_EXE),
    env: { ...process.env, KAKA_USER_DATA: dataDir, KAKA_NO_KEYCHAIN: '1', KAKA_CLOUD_API: API, KAKA_DEVTOOLS: '' }, timeout: 30000,
  });
  const win = await app.firstWindow({ timeout: 30000 });
  const errors = [];
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  win.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  const confirmMessages = [];
  win.on('dialog', async (d) => { confirmMessages.push(d.message()); await d.accept(); });
  const shot = (name) => win.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const statusNow = () => win.evaluate(() => window.kaka.engine.status());
  // 首次启动自动补全依赖的初始网关（无会话时为 kaka-local）。
  let bootReady = false;
  for (let i = 0; i < 200; i += 1) { try { const s = await statusNow(); if (s?.ready && s?.state === 'ready') { bootReady = true; break; } } catch { /* 页面切换中 */ } await sleep(400); }
  if (!bootReady) throw new Error('桌面端初始运行环境未就绪');
  await win.waitForSelector('.login-page', { timeout: 15000 });
  await win.locator('#login-account').fill('13800000003');
  await win.locator('#login-password').fill('student123');
  await win.locator('.login-submit').click();
  await win.waitForSelector('.km-workspace', { timeout: 30000 });
  await win.waitForFunction(() => document.querySelector('.km-model-btn')?.innerText.trim() === 'kaka-local', null, { timeout: 15000 });
  const localStatus = await statusNow();
  test('已授权学生首次登录仍默认本地演示，不自动选用收费 DeepSeek', localStatus?.model === 'kaka-local' && localStatus?.demo === true && chatRequests.length === 0, `model=${localStatus?.model}`);
  await win.locator('.km-model-btn').click();
  const realOption = win.locator('.km-model-option').filter({ hasText: 'deepseek-flash' });
  const localOption = win.getByRole('option', { name: 'kaka-local', exact: true });
  await realOption.waitFor({ timeout: 15000 });
  test('学生已授权时本地演示与真实 DeepSeek 均可主动选择', (await localOption.count()) === 1 && (await localOption.getAttribute('aria-selected')) === 'true' && (await realOption.count()) === 1 && !(await realOption.isDisabled()));
  await realOption.click();
  let deepStatus = null;
  for (let i = 0; i < 180; i += 1) {
    try { const s = await statusNow(); if (s?.ready && s?.state === 'ready' && s?.mode === 'deepseek' && s?.upstreamModel === 'deepseek-flash') { deepStatus = s; break; } } catch { /* 模型切换重启中 */ }
    await sleep(500);
  }
  test('打包桌面端主动选择 kaka-chat 的实际模型 deepseek-flash，识别其思考能力并加载默认思考强度', Boolean(deepStatus) && deepStatus.engine === 'hermes-agent' && deepStatus.model === 'kaka-chat' && deepStatus.upstreamModel === 'deepseek-flash' && deepStatus.provider === 'deepseek' && deepStatus.supportsReasoning === true && deepStatus.reasoning?.thinking === true && deepStatus.reasoning?.effort === 'low', deepStatus ? `model=${deepStatus.model} upstream=${deepStatus.upstreamModel} reasoning=${JSON.stringify(deepStatus.reasoning)}` : '未就绪');
  await win.waitForTimeout(800);
  const modelBtn = await win.locator('.km-model-btn').innerText();
  const footer = await win.locator('.km-composer-foot').innerText();
  test('客户端模型按钮仍只显示模型名 deepseek-flash，Footer 标注云端计费', modelBtn.trim() === 'deepseek-flash' && footer.includes('deepseek-flash') && footer.includes('经咔咔云端网关调用') && !footer.includes('不联网'), modelBtn.trim());
  await shot('03-workspace-deepseek');
  await win.locator('.km-model-btn').click();
  await win.waitForTimeout(350);
  const options = await win.locator('.km-model-option').allInnerTexts();
  const levelTexts = await win.locator('.km-reasoning-levels button').allInnerTexts();
  test('模型路由面板左侧可搜索真实模型，右侧可独立选择思考开关与五档推理强度', options.length === 2 && options.some(t => t.includes('deepseek-flash') && t.includes('低')) && options.some(t => t.trim() === 'kaka-local') && (await realOption.getAttribute('aria-selected')) === 'true' && (await win.locator('.km-model-search input').getAttribute('placeholder')) === '搜索模型' && (await win.locator('.km-reasoning-switch').getAttribute('aria-checked')) === 'true' && levelTexts.join('/') === '最小/低/中/高/最高' && (await win.locator('.km-reasoning-levels button[aria-checked="true"]').innerText()).trim() === '低', `${options.join(' | ').replace(/\n/g, ' ')} · ${levelTexts.join('/')}`);
  await shot('03b-model-menu-deepseek');
  // 自选“高”：保存偏好 → 重启 Hermes → 新进程拿到 agent.reasoning_effort: high。
  await win.locator('.km-reasoning-levels button').filter({ hasText: /^高$/ }).click();
  let highStatus = null;
  for (let i = 0; i < 80; i += 1) {
    try { const s = await statusNow(); if (s?.ready && s?.state === 'ready' && s?.reasoning?.effort === 'high' && s?.reasoning?.thinking === true) { highStatus = s; break; } } catch { /* 重启中 */ }
    await sleep(350);
  }
  await win.waitForTimeout(350);
  test('桌面端选择「高」后偏好与运行状态生效，提示明确且按钮仍只显示模型名', Boolean(highStatus) && (await win.locator('.km-reasoning-levels button[aria-checked="true"]').innerText()).trim() === '高' && (await realOption.innerText()).includes('· 高') && (await win.locator('.km-model-btn').innerText()).trim() === 'deepseek-flash' && [...await win.locator('.toast.success').allInnerTexts()].some((t) => t.includes('思考已开启') && t.includes('推理强度：高')), `reasoning=${JSON.stringify(highStatus?.reasoning || null)}`);
  await shot('03c-model-reasoning-high');
  const fixturePaths=await fixtureAccountPaths(win,dataDir);
  const configText = fs.readFileSync(path.join(fixturePaths.hermesHome, 'config.yaml'), 'utf8');
  test('Hermes 配置实际使用 deepseek-flash、agent.reasoning_effort=high 与充足输出预算', configText.includes('${KAKA_GATEWAY_TOKEN}') && configText.includes(`${API}/api/org/ai/hermes/v1`) && /default: "deepseek-flash"/.test(configText) && /reasoning_effort: "high"/.test(configText) && /max_tokens: 8192/.test(configText) && !configText.includes(TEST_KEY), 'config.yaml 使用变量占位并写入所选推理强度');
  // 关闭思考 → Hermes 明确收到 none；重新开启后仍保留用户选的高档。
  await win.locator('.km-reasoning-switch').click();
  let offStatus = null;
  for (let i = 0; i < 80; i += 1) {
    try { const s = await statusNow(); if (s?.ready && s?.state === 'ready' && s?.reasoning?.thinking === false) { offStatus = s; break; } } catch { /* 重启中 */ }
    await sleep(350);
  }
  const offConfig = fs.readFileSync(path.join(fixturePaths.hermesHome, 'config.yaml'), 'utf8');
  test('关闭思考后状态与 Hermes 配置同步为 none，五档强度禁用且模型按钮保持纯名称', Boolean(offStatus) && /reasoning_effort: "none"/.test(offConfig) && (await win.locator('.km-reasoning-switch').getAttribute('aria-checked')) === 'false' && (await win.locator('.km-reasoning-levels button').evaluateAll((els) => els.every((el) => el.disabled && el.getAttribute('aria-checked') === 'false'))) && (await realOption.innerText()).trim().replace(/\s+/g, ' ').startsWith('deepseek-flash') && !(await realOption.innerText()).includes('· 高') && (await win.locator('.km-model-btn').innerText()).trim() === 'deepseek-flash', '关闭思考 → reasoning_effort none；界面不再显示强度后缀');
  await shot('03d-model-reasoning-off');
  await win.locator('.km-reasoning-switch').click();
  let reenabled = null;
  for (let i = 0; i < 80; i += 1) {
    try { const s = await statusNow(); if (s?.ready && s?.state === 'ready' && s?.reasoning?.thinking === true && s?.reasoning?.effort === 'high') { reenabled = s; break; } } catch { /* 重启中 */ }
    await sleep(350);
  }
  test('重新开启思考保留用户选择的高档，真实调用配置恢复 high', Boolean(reenabled) && /reasoning_effort: "high"/.test(fs.readFileSync(path.join(fixturePaths.hermesHome, 'config.yaml'), 'utf8')), `reasoning=${JSON.stringify(reenabled?.reasoning || null)}`);
  await win.locator('.km-model-btn').click();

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

  // 4) 让模型继续生成一个 Python 文件：落在工作区 → 右侧点击打开 → 软件内运行 → 输入数字 → 看到真实排序输出。
  await win.locator('#km-prompt').fill('帮我用 Python 写一个快速排序');
  await win.locator('.km-send-btn').click();
  await win.waitForFunction(() => [...document.querySelectorAll('.km-msg.assistant .km-bubble')].some((b) => b.innerText.includes('快速排序代码已写好')), null, { timeout: 90000 });
  await win.waitForFunction((filename) => [...document.querySelectorAll('.km-file-row')].some((row) => row.innerText.includes(filename)), '快速排序.py', { timeout: 15000 });
  const projectId = (await win.evaluate(() => window.kaka.projects.list()))[0].id;
  const pyDisk = await win.evaluate(({ id, file }) => window.kaka.projects.read({ id, path: file }), { id: projectId, file: PYTHON_FILE });
  test('DeepSeek 工具调用写出真实 Python 文件并出现在右侧工作区', pyDisk.content === PYTHON_CODE && pyDisk.content.includes('def quick_sort') && pyDisk.content.includes('sys.stdin.readline'), `${PYTHON_FILE} · ${Buffer.byteLength(pyDisk.content)} bytes`);
  await win.locator('.km-file-row').filter({ hasText: '快速排序.py' }).click();
  await win.waitForFunction(() => document.querySelector('.km-stage-tabs button[aria-selected="true"]')?.innerText.includes('代码'), null, { timeout: 10000 });
  await win.waitForFunction(() => document.querySelector('.km-code-editor textarea')?.value.includes('def quick_sort'), null, { timeout: 10000 });
  const editorText = await win.locator('.km-code-editor textarea').inputValue();
  const runBtn = win.locator('.km-runner .km-run-btn');
  test('点击右侧生成文件即可在原软件打开代码，并出现可用的「运行」按钮', editorText === PYTHON_CODE && (await win.locator('.km-code-head').innerText()).includes('快速排序.py') && (await runBtn.isVisible()) && (await runBtn.isEnabled()) && (await win.locator('.km-runner-state').innerText()).includes('就绪'), (await win.locator('.km-code-head').innerText()).replace(/\n/g, ' ').slice(0, 100));
  await win.waitForTimeout(350);
  await shot('06-python-opened-in-software');
  await runBtn.click();
  const stdin = win.locator('.km-runner-input input');
  await stdin.waitFor({ state: 'visible', timeout: 15000 });
  await win.waitForFunction(() => { const el = document.querySelector('.km-runner-input input'); return el && !el.disabled; }, null, { timeout: 15000 });
  await stdin.fill('5, 3, 8, 1, 9, 2, 3, 7');
  await win.locator('.km-runner-input button[type="submit"]').click();
  await win.waitForFunction(() => document.querySelector('.km-runner-output')?.textContent.includes('排序后: [1, 2, 3, 3, 5, 7, 8, 9]') && document.querySelector('.km-runner-state')?.innerText.includes('已完成'), null, { timeout: 30000 });
  const pythonRunText = await win.locator('.km-runner-output').innerText();
  test('软件内直接运行生成的 .py，支持键盘输入并显示真实退出状态', pythonRunText.includes('排序前: [5, 3, 8, 1, 9, 2, 3, 7]') && pythonRunText.includes('排序后: [1, 2, 3, 3, 5, 7, 8, 9]') && pythonRunText.includes('退出码 0') && pythonRunText.includes('5, 3, 8, 1, 9, 2, 3, 7') && (await runBtn.isEnabled()), pythonRunText.replace(/\n/g, ' ').slice(-190));
  await win.waitForTimeout(250);
  await shot('07-python-real-output-in-software');

  // 5) 右侧每个文件独立删除：删除刚生成的 Python，只移走它一个；原有网页保留，删除前可确认，副本留回收目录。
  const deleteBtn = win.locator('button.km-file-delete[aria-label="删除文件 快速排序/快速排序.py"]');
  test('右侧生成文件有独立的删除按钮，运行结束后可点击', (await deleteBtn.isVisible()) && (await deleteBtn.isEnabled()) && (await win.locator('button.km-file-delete').count()) === 2, `delete buttons=${await win.locator('button.km-file-delete').count()}`);
  await deleteBtn.click();
  await win.waitForFunction(() => document.querySelectorAll('.km-file-row').length === 1 && [...document.querySelectorAll('.toast.success')].some((t) => t.innerText.includes('已删除文件 快速排序/快速排序.py')), null, { timeout: 15000 });
  const afterDelete = await win.evaluate(async ({ id, file }) => {
    const files = await window.kaka.projects.files({ id });
    let missing = false;
    try { await window.kaka.projects.read({ id, path: file }); } catch { missing = true; }
    const html = await window.kaka.projects.read({ id, path: 'index.html' });
    return { files: files.map((f) => f.path), missing, html: html.content };
  }, { id: projectId, file: PYTHON_FILE });
  const trashFiles = fixturePaths.trashFiles;
  const backupNames = fs.existsSync(trashFiles) ? fs.readdirSync(trashFiles).filter((name) => name.endsWith('快速排序.py')) : [];
  const backupContent = backupNames.length === 1 ? fs.readFileSync(path.join(trashFiles, backupNames[0]), 'utf8') : '';
  test('右侧删除只删除所选文件：Python 已移走，index.html 完整保留并可继续预览', afterDelete.missing && afterDelete.files.length === 1 && afterDelete.files[0] === 'index.html' && afterDelete.html === PAGE && confirmMessages.some((m) => m.includes('只会删除这一个文件') && m.includes('快速排序/快速排序.py')) && backupNames.length === 1 && backupContent === PYTHON_CODE, `remaining=${afterDelete.files.join(',')} backup=${backupNames.length}`);
  await win.locator('.km-preview-frame').waitFor({ state: 'visible', timeout: 10000 });
  test('删除后界面自动切回仍保留的网页预览，文件列表仅剩原文件', (await win.locator('.km-file-row').count()) === 1 && (await win.locator('.km-file-row').innerText()).includes('index.html') && (await win.locator('.km-preview-frame').isVisible()), (await win.locator('.km-file-row').innerText()).replace(/\n/g, ' '));
  await win.waitForTimeout(350);
  await shot('08-after-single-file-delete');
  const calls = chatRequests.filter((r) => r.id && r.id.startsWith('chatcmpl-kaka-'));
  test('上游收到 deepseek-flash 请求并经过云端网关隐藏密钥', calls.length >= 2 && calls.every((r) => r.model === 'deepseek-flash' && r.auth === `Bearer ${TEST_KEY}` && r.stream === true), `requests=${calls.length} models=${[...new Set(calls.map((r) => r.model))].join(',')} stream=${calls.map((r) => r.stream).join('/')}`);
  test('桌面端所选的思考开关与「高」强度真实到达 DeepSeek 上游', calls.every((r) => r.thinking === 'enabled' && r.reasoningEffort === 'high'), `thinking=${[...new Set(calls.map((r) => r.thinking))].join(',')} effort=${[...new Set(calls.map((r) => r.reasoningEffort))].join(',')}`);
  test('Hermes 请求携带工具 schema，第二轮携带 tool 结果', calls.some((r) => r.hasTools && !r.roles.includes('tool')) && calls.some((r) => r.roles.includes('tool')), calls.map((r) => `tools=${r.hasTools} roles=${r.roles.join('/')}`).join(' || ').slice(0, 220));
  const toolContinuations = calls.filter((r) => r.roles.includes('tool'));
  test('思考模式下的工具调用保留并回传 reasoning_content，满足 DeepSeek thinking + tools 协议', toolContinuations.length >= 2 && toolContinuations.every((r) => r.echoedReasoning), `continuations=${toolContinuations.length} echoed=${toolContinuations.map((r) => r.echoedReasoning).join('/')}`);
  test('网页与 Python 都是同一条 DeepSeek + Hermes 工具链生成', calls.some((r) => r.kind === 'html') && calls.filter((r) => r.kind === 'python').length === 2, calls.map((r) => r.kind).join(' → '));
  let usageRows = []; let orgAfter = null;
  for (let i = 0; i < 20; i += 1) {
    usageRows = readDb((db) => db.prepare('SELECT * FROM usage_records ORDER BY id').all());
    orgAfter = readDb((db) => db.prepare('SELECT balance_points AS balance FROM orgs WHERE id=?').get(orgBefore.id));
    if (usageRows.length >= 2 && orgAfter.balance < orgBefore.balance) break;
    await sleep(250);
  }
  const points = usageRows.reduce((n, r) => n + Number(r.points || 0), 0);
  test('每轮思考模式真实调用写入 deepseek 用量台账并扣减机构积分', usageRows.length === calls.length && usageRows.every((r) => r.source === 'deepseek' && r.model === 'kaka-chat' && r.input_tokens === 1200 && r.output_tokens === 300 && r.points === 2 && String(r.detail).includes('deepseek-flash')) && orgBefore.balance - orgAfter.balance === points && points === calls.length * 2, `calls=${calls.length} records=${usageRows.length} points=${points} balance ${orgBefore.balance}→${orgAfter.balance}`);
  const filesToScan = [];
  const walk = (dir) => { for (const ent of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, ent.name); if (ent.isDirectory()) walk(p); else if (/\.(json|yaml|yml|log|txt)$/.test(ent.name) && fs.statSync(p).size < 2e6) filesToScan.push(p); } };
  walk(fixturePaths.hermesHome);
  for (const pref of [fixturePaths.modelPreference,fixturePaths.reasoningPreference]) if(fs.existsSync(pref)) filesToScan.push(pref);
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
console.log(`\n=== DeepSeek 打包链路与工作区运行：${passed}/${passed + failed} 通过 ===`);
if (failed) console.log('临时 API 日志：\n' + apiLog.slice(-1500));
process.exit(failed ? 1 : 0);
