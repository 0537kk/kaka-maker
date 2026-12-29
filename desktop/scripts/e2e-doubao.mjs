#!/usr/bin/env node
// 咔咔创客 · 豆包（火山方舟 OpenAI 兼容接口）真实链路验收。
// 临时模拟上游仅用于离线自动化：逐行配置仓库原有的 kaka-chat/image/video/voice，
// 验证真实豆包模型发现、图片/异步视频/音频生成、桌面落盘和逐笔积分台账；不替换模型槽或返回占位文件。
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
const DESKTOP = path.resolve(HERE, '..'); const REPLICA = path.resolve(DESKTOP, '..');
const CLOUD_DIR = path.join(REPLICA, 'cloud-api');
const API_PORT = Number(process.env.KAKA_DOUBAO_E2E_API_PORT || 8806);
const UPSTREAM_PORT = Number(process.env.KAKA_DOUBAO_E2E_UPSTREAM_PORT || 8816);
const API = `http://127.0.0.1:${API_PORT}`;
const UPSTREAM = `http://127.0.0.1:${UPSTREAM_PORT}`;
const BASE_URL = `${UPSTREAM}/api/v3`;
const SHOTS = process.env.KAKA_E2E_SHOTS || '/tmp/kaka-e2e-doubao';
const CHROME = process.env.KAKA_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PACKAGED_EXE = path.join(REPLICA, 'releases', 'mac-arm64', '咔咔创客.app', 'Contents', 'MacOS', '咔咔创客');
const TEST_KEY = 'ark-kaka-e2e-doubao-test-only-9f31';
const studentAccount = '13800000003';
const CHAT_MODEL = 'doubao-seed-1-6-250615';
const IMAGE_MODEL = 'doubao-seedream-4-0-250828';
const VIDEO_MODEL = 'doubao-seedance-1-0-pro-250528';
const AUDIO_MODEL = 'doubao-tts-2-0';
const EXPECTED_MAPPING = { 'kaka-chat': CHAT_MODEL, 'kaka-image': IMAGE_MODEL, 'kaka-video': VIDEO_MODEL, 'kaka-voice': AUDIO_MODEL };
const FIXTURES = path.join(DESKTOP, 'test', 'fixtures', 'media');
const SAMPLE = { png: fs.readFileSync(path.join(FIXTURES, 'sample.png')), mp3: fs.readFileSync(path.join(FIXTURES, 'sample.mp3')), mp4: fs.readFileSync(path.join(FIXTURES, 'sample.mp4')) };
fs.mkdirSync(SHOTS, { recursive: true });
const dataDir = fs.mkdtempSync('/tmp/kaka-doubao-user-');
const cloudData = fs.mkdtempSync('/tmp/kaka-doubao-cloud-');
const dbPath = path.join(cloudData, 'kaka.sqlite');
let passed = 0; let failed = 0;
const test = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (ok) passed += 1; else failed += 1;
};
const readDb = (fn) => { const db = new DatabaseSync(dbPath); try { return fn(db); } finally { db.close(); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE = [
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>豆包真实链路验收</title>',
  '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:linear-gradient(145deg,#e9f5ff,#fff0e8);font-family:-apple-system,"PingFang SC",sans-serif}main{width:520px;padding:40px;border-radius:28px;background:#fff;text-align:center;box-shadow:0 20px 55px #315d8f26}h1{margin:0 0 10px;color:#1e3d6b}p{color:#607693;margin:0}</style></head>',
  '<body><main><h1>豆包大模型</h1><p>咔咔创客 · 真实云端代理链路验收</p></main></body></html>',
].join('');
const toolArgs = JSON.stringify({ path: 'index.html', content: PAGE });
const FINAL_TEXT = '豆包真实模型已完成创作：已经通过 Hermes 的 write_file 工具写入 index.html。';
const MODEL_LIST = [
  'doubao-pro-32k-250115', 'doubao-seedream-4-0-250828', 'doubao-seedance-1-0-pro-250528',
  'doubao-embedding-large', 'doubao-seed-1-6-flash-250615', 'doubao-tts-2-0', CHAT_MODEL, 'deepseek-chat',
];
const chatRequests = []; const mediaRequests = []; let modelRequests = 0; let videoPolls = 0; let seq = 0;
const usage = { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 };
const upstream = http.createServer(async (req, res) => {
  const sendJson = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET' && req.url === '/api/v3/models') {
    modelRequests += 1;
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) return sendJson(401, { error: { message: 'bad Ark key' } });
    return sendJson(200, { object: 'list', data: MODEL_LIST.map((id) => ({ id, object: 'model', owned_by: 'volcengine' })) });
  }
  if (req.method === 'GET' && ['/files/sample.mp3', '/files/sample.mp4'].includes(req.url)) {
    const video = req.url.endsWith('.mp4');
    res.writeHead(200, { 'Content-Type': video ? 'video/mp4' : 'audio/mpeg', 'Content-Length': String(video ? SAMPLE.mp4.length : SAMPLE.mp3.length) });
    return res.end(video ? SAMPLE.mp4 : SAMPLE.mp3);
  }
  if (req.method === 'GET' && req.url === '/api/v3/contents/generations/tasks/task-kaka-e2e') {
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) return sendJson(401, { error: { message: 'bad Ark key' } });
    videoPolls += 1;
    return sendJson(200, videoPolls === 1 ? { id: 'task-kaka-e2e', status: 'running' } : { id: 'task-kaka-e2e', status: 'succeeded', content: { video_url: `${UPSTREAM}/files/sample.mp4` }, usage: { completion_tokens: 123 } });
  }
  if (req.method === 'POST' && ['/api/v3/images/generations', '/api/v3/contents/generations/tasks', '/api/v3/contents/generations'].includes(req.url)) {
    let raw = ''; for await (const c of req) raw += c;
    let parsed = {}; try { parsed = JSON.parse(raw); } catch { return sendJson(400, { error: { message: 'bad json' } }); }
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) return sendJson(401, { error: { message: `bad Ark key ${req.headers.authorization}` } });
    if (req.url === '/api/v3/images/generations') {
      mediaRequests.push({ kind: 'image', model: parsed.model, prompt: parsed.prompt, auth: req.headers.authorization });
      if (parsed.model !== IMAGE_MODEL || parsed.response_format !== 'b64_json' || parsed.sequential_image_generation !== 'disabled') return sendJson(400, { error: { message: 'unexpected image request' } });
      return sendJson(200, { data: [{ b64_json: SAMPLE.png.toString('base64') }], usage: { generated_images: 1 } });
    }
    if (req.url === '/api/v3/contents/generations/tasks') {
      const prompt = parsed?.content?.[0]?.text || '';
      mediaRequests.push({ kind: 'video', model: parsed.model, prompt, auth: req.headers.authorization });
      if (parsed.model !== VIDEO_MODEL || parsed?.content?.[0]?.type !== 'text') return sendJson(400, { error: { message: 'unexpected video request' } });
      return sendJson(200, { id: 'task-kaka-e2e' });
    }
    if (req.url === '/api/v3/contents/generations') {
      const prompt = parsed?.content?.[0]?.text || '';
      mediaRequests.push({ kind: 'audio', model: parsed.model, prompt, auth: req.headers.authorization });
      if (parsed.model !== AUDIO_MODEL || parsed?.content?.[0]?.type !== 'text') return sendJson(400, { error: { message: 'unexpected audio request' } });
      return sendJson(200, { content: { audios: [{ url: `${UPSTREAM}/files/sample.mp3` }] }, usage: { duration_ms: 350 } });
    }
  }
  if (req.method !== 'POST' || req.url !== '/api/v3/chat/completions') return sendJson(404, { error: { message: 'not found' } });
  let raw = ''; for await (const c of req) raw += c;
  let body = {}; try { body = JSON.parse(raw); } catch { return sendJson(400, { error: { message: 'bad json' } }); }
  const id = `chatcmpl-kaka-ark-${++seq}`; const model = body.model;
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const rec = {
    id, model, stream: !!body.stream, auth: req.headers.authorization,
    hasTools: Array.isArray(body.tools) && body.tools.length > 0, roles: messages.map((m) => m.role),
    thinking: body.thinking ?? null, reasoningEffort: body.reasoning_effort ?? null,
    hasReasoningField: messages.some((m) => Object.prototype.hasOwnProperty.call(m, 'reasoning_content')),
  };
  chatRequests.push(rec);
  if (rec.auth !== `Bearer ${TEST_KEY}`) return sendJson(401, { error: { message: 'bad Ark key' } });
  if (model !== CHAT_MODEL) return sendJson(404, { error: { message: `configured model ${model} does not exist on Ark` } });
  if (!body.stream) {
    return sendJson(200, {
      id, object: 'chat.completion', created: 1, model,
      choices: [{ index: 0, message: { role: 'assistant', content: FINAL_TEXT }, finish_reason: 'stop' }], usage,
    });
  }
  const hasToolResult = messages.some((m) => m.role === 'tool');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const chunk = (delta, finish_reason = null, extra = {}) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`);
  chunk({ role: 'assistant', content: '' });
  if (hasToolResult) {
    for (const part of [FINAL_TEXT.slice(0, 22), FINAL_TEXT.slice(22)]) chunk({ content: part });
    chunk({}, 'stop');
  } else {
    chunk({ tool_calls: [{ index: 0, id: `call_kaka_ark_${seq}`, type: 'function', function: { name: 'write_file', arguments: '' } }] });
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
  env: { ...process.env, NODE_ENV:'test', KAKA_DEMO_ACCOUNTS_ENABLED:'false', PORT: String(API_PORT), HOST: '127.0.0.1', KAKA_DATA_DIR: cloudData, KAKA_DB: dbPath },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = ''; apiProc.stdout.on('data', (d) => { apiLog += String(d); }); apiProc.stderr.on('data', (d) => { apiLog += String(d); });
let browser; let app;
try {
  console.log(`[doubao-e2e] api=${API} upstream=${UPSTREAM} shots=${SHOTS}`);
  let apiUp = false;
  for (let i = 0; i < 80 && !apiUp; i += 1) { await sleep(250); try { apiUp = (await fetch(`${API}/api/health`)).ok; } catch { /* starting */ } }
  if (!apiUp) throw new Error('临时云端 API 启动失败：' + apiLog);
  // Explicit synthetic consent, only in this temporary mock-provider SQLite.
  const {grantSyntheticStudentConsents}=await import('../../cloud-api/test/support/student-consent-fixtures.js');
  const consentFixtureDb=new DatabaseSync(dbPath);try{grantSyntheticStudentConsents(consentFixtureDb,null,['external_ai']);}finally{consentFixtureDb.close();}

  // 1) 逐行配置控制台原有的 kaka-image/video/voice，再切 kaka-chat。先证明 Media 行本身接到真实豆包模型，而不是 chat 的附属映射。
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1180 }, locale: 'zh-CN' });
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
  const row = (name) => page.locator('tbody tr', { hasText: name }).first();
  const names = ['kaka-chat', 'kaka-image', 'kaka-video', 'kaka-voice'];
  for (const name of names) await row(name).waitFor({ timeout: 15000 });
  const initial = Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await row(n).innerText()).replace(/\n/g, ' ')])));
  test('升级后的初始列表保留 kaka-chat 的 DeepSeek 真实配置；三个媒体行不再显示 mock，明确待配置', initial['kaka-chat'].includes('DeepSeek') && initial['kaka-chat'].includes('实际调用 deepseek-') && names.slice(1).every((n) => initial[n].includes('实际调用 未设置') && initial[n].includes('待配置真实模型') && !initial[n].includes('已启用真实调用') && !Object.values(initial).join(' ').includes('mock://kaka-demo')), JSON.stringify(initial));

  // 1a. 直接编辑 kaka-image：这一个模型行自己选豆包、填 Key、识别并绑定 Seedream。
  await row('kaka-image').locator('button', { hasText: '编辑' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ timeout: 10000 });
  const providerSelect = dialog.getByRole('combobox', { name: '选择供应商' });
  const baseInput = dialog.locator('.field').filter({ hasText: '上游地址 / Base URL' }).locator('input');
  const enabledSwitch = dialog.locator('button.switch').nth(0);
  const providerChoices = await providerSelect.locator('option').allTextContents();
  test('点击 kaka-image 自己的编辑按钮：弹窗标题、能力与供应商都是这一行的真实配置', (await dialog.getAttribute('aria-label')) === '编辑模型 · kaka-image' && (await providerSelect.inputValue()) === 'doubao' && providerChoices.join('|') === '豆包' && (await baseInput.inputValue()) === 'https://ark.cn-beijing.volces.com/api/v3' && (await enabledSwitch.getAttribute('aria-pressed')) === 'false', `${providerChoices.join('/')} · ${await baseInput.inputValue()}`);
  await baseInput.fill(BASE_URL);
  await dialog.locator('input[type=password]').fill(TEST_KEY);
  const imageMapping = dialog.locator('select[aria-label="kaka-image 模型映射"]');
  await page.waitForFunction((model) => [...document.querySelectorAll('select[aria-label="kaka-image 模型映射"] option')].some((o) => o.value === model), IMAGE_MODEL, { timeout: 10000 });
  const discoverNotice = await dialog.locator('.notice[role=status]').innerText();
  const imagePreferred = await imageMapping.inputValue();
  test('kaka-image 行输入 Key 后自动读取 /models；8 个真实候选里选中豆包 Seedream 图片模型并启用本行', modelRequests >= 1 && discoverNotice.includes('已识别 8 个模型') && discoverNotice.includes('发现 1 个生图候选') && discoverNotice.includes(`已为 kaka-image 填入 ${IMAGE_MODEL}`) && imagePreferred === IMAGE_MODEL && (await enabledSwitch.getAttribute('aria-pressed')) === 'true', discoverNotice);
  const imageSavePromise = page.waitForResponse((r) => r.url().includes('/api/admin/ai-models/') && r.url().endsWith('/integration') && r.request().method() === 'PUT');
  await dialog.locator('.modal-foot button', { hasText: '保存配置' }).click();
  const imageSaveRes = await imageSavePromise; const imageSaveJson = await imageSaveRes.json();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  test('保存的是 kaka-image 本行的真正 Seedream 绑定；首次保存同厂 Key 一并补齐 video/voice，但不覆盖已有 chat', imageSaveRes.status() === 200 && imageSaveJson?.data?.model?.name === 'kaka-image' && imageSaveJson.data.model.upstream_model === IMAGE_MODEL && imageSaveJson.data.auto_filled.map((x) => x.name).sort().join(',') === 'kaka-video,kaka-voice', `auto_filled=${imageSaveJson?.data?.auto_filled?.map((x) => `${x.name}:${x.upstream_model}`)}`);
  await page.waitForFunction(() => { const t = document.querySelector('tbody')?.innerText || ''; return ['kaka-image', 'kaka-video', 'kaka-voice'].every((n) => { const line = t.split('\n').find((x) => x.includes(n)) || t; return true; }) && t.includes('doubao-seedream-4-0-250828') && t.includes('doubao-seedance-1-0-pro-250528') && t.includes('doubao-tts-2-0'); }, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  const mediaRows = Object.fromEntries(await Promise.all(names.slice(1).map(async (n) => [n, (await row(n).innerText()).replace(/\n/g, ' ')])));
  test('模型列表三行媒体各自显示豆包、真实 Base URL、实际调用 Seedream/Seedance/Seedream Audio 及已启用真实调用', mediaRows['kaka-image'].includes(IMAGE_MODEL) && mediaRows['kaka-video'].includes(VIDEO_MODEL) && mediaRows['kaka-voice'].includes(AUDIO_MODEL) && Object.values(mediaRows).every((t) => t.includes('豆包') && t.includes(BASE_URL) && t.includes('实际调用') && t.includes('已启用真实调用') && !t.includes('仅映射') && !t.includes('mock://')), JSON.stringify(mediaRows));
  test('补齐媒体行后 kaka-chat 仍保留原 DeepSeek 真实配置，不被误写成豆包', (await row('kaka-chat').innerText()).includes('DeepSeek') && (await row('kaka-chat').innerText()).includes('实际调用 deepseek-'));
  await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, '01-admin-three-media-bound-real.png'), fullPage: true });

  // 1b. 重新打开 kaka-image：只用已保存的 Key 再识别并测试；截图保留真实配置界面。
  await row('kaka-image').locator('button', { hasText: '编辑' }).click();
  await dialog.waitFor({ timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('.notice[role=status]')?.innerText.includes('已识别 8 个模型'), null, { timeout: 10000 });
  test('重新打开 kaka-image 自动复用同一供应商/同一地址的已存 Key 再次识别，回显仍是 Seedream', (await imageMapping.inputValue()) === IMAGE_MODEL && (await dialog.locator('input[type=password]').inputValue()) === '' && (await dialog.locator('input[type=password]').getAttribute('placeholder')).includes('9f31'));
  const beforeTest = modelRequests;
  const testPromise = page.waitForResponse((r) => r.url() === `${API}/api/admin/ai-provider/test` && r.request().method() === 'POST');
  await dialog.locator('.modal-foot button', { hasText: '测试已保存的连接' }).click();
  const testRes = await testPromise; const testJson = await testRes.json();
  await page.waitForFunction(() => [...document.querySelectorAll('.toast.success')].some((t) => t.innerText.includes('连接成功')), null, { timeout: 10000 });
  test('kaka-image 配置页测试豆包连接成功：经 /v3/models 返回 8 个真实候选，Key 来源是已保存的豆包凭据', testRes.status() === 200 && testJson?.data?.ok === true && testJson?.data?.provider === 'doubao' && testJson?.data?.models?.length === 8 && modelRequests > beforeTest, `models=${testJson?.data?.models?.length} key_source=${testJson?.data?.key_source}`);
  await page.waitForTimeout(250);
  await dialog.screenshot({ path: path.join(SHOTS, '02-admin-image-auto-discovery.png') });
  const adminBody = await page.locator('body').innerText();
  test('后台回显只含末四位，不显示完整豆包 Key 或密文', !adminBody.includes(TEST_KEY) && adminBody.includes('9f31') && !adminBody.includes('v1:'));
  await dialog.locator('.modal-foot button', { hasText: '取消' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });

  // 1c. kaka-chat 自己也通过真实配置切换至豆包；不依赖旧弹窗里的四槽建议。
  await row('kaka-chat').locator('button', { hasText: '编辑' }).click();
  await dialog.waitFor({ timeout: 10000 });
  await providerSelect.selectOption('doubao');
  await page.waitForFunction((model) => { const s = document.querySelector('select[aria-label="kaka-chat 模型映射"]'); return s && s.value === model; }, CHAT_MODEL, { timeout: 10000 });
  const chatPreferred = await dialog.locator('select[aria-label="kaka-chat 模型映射"]').inputValue();
  test('kaka-chat 行独立切换豆包后复用已存凭据识别并选中真正对话模型，不填任何模型名', chatPreferred === CHAT_MODEL && (await baseInput.inputValue()) === BASE_URL && (await dialog.locator('input[type=password]').inputValue()) === '', await dialog.locator('.notice[role=status]').innerText());
  const chatSavePromise = page.waitForResponse((r) => r.url().includes('/api/admin/ai-models/') && r.url().endsWith('/integration') && r.request().method() === 'PUT');
  await dialog.locator('.modal-foot button', { hasText: '保存配置' }).click();
  const chatSaveRes = await chatSavePromise; const chatSaveJson = await chatSaveRes.json();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  test('kaka-chat 保存实际豆包对话模型并启用，活动供应商随真实对话行更新', chatSaveRes.status() === 200 && chatSaveJson?.data?.model?.name === 'kaka-chat' && chatSaveJson.data.model.upstream_model === CHAT_MODEL && chatSaveJson.data.model.enabled === true && chatSaveJson.data.config.active === true && chatSaveJson.data.config.provider === 'doubao', `saved=${chatSaveJson?.data?.model?.upstream_model}`);
  await page.waitForFunction((model) => { const t = document.querySelector('tbody')?.innerText || ''; return ['kaka-image', 'kaka-video', 'kaka-voice'].every((n) => t.includes(n)) && t.includes(model) && t.includes('doubao-tts-2-0'); }, CHAT_MODEL, { timeout: 10000 });
  const finalRows = Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await row(n).innerText()).replace(/\n/g, ' ')])));
  const finalExpected = { 'kaka-chat': CHAT_MODEL, 'kaka-image': IMAGE_MODEL, 'kaka-video': VIDEO_MODEL, 'kaka-voice': AUDIO_MODEL };
  test('原有四个模型行全部各自显示豆包真实模型、已启用真实调用；无 mock、无仅映射占位、无假启用', names.every((n) => finalRows[n].includes('豆包') && finalRows[n].includes(BASE_URL) && finalRows[n].includes(`实际调用 ${finalExpected[n]}`) && finalRows[n].includes('已启用真实调用') && !finalRows[n].includes('待配置') && !finalRows[n].includes('仅映射') && !finalRows[n].includes('mock://')), JSON.stringify(finalRows));
  await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOTS, '03-admin-four-models-doubao.png'), fullPage: true });
  const adminToken = await page.evaluate(() => localStorage.getItem('kaka_admin_token'));
  const providerRaw = await (await fetch(`${API}/api/admin/ai-provider`, { headers: { Authorization: `Bearer ${adminToken}` } })).text();
  test('管理 API 不泄露 Key、密文', !providerRaw.includes(TEST_KEY) && !providerRaw.includes('api_key_enc') && !providerRaw.includes('v1:'));
  const dbState = readDb((db) => ({
    p: db.prepare("SELECT * FROM ai_providers WHERE provider='doubao'").get(),
    old: db.prepare("SELECT * FROM ai_providers WHERE provider='deepseek'").get(),
    slots: db.prepare("SELECT name,provider,base_url,upstream_model,modality,enabled FROM ai_models WHERE name IN ('kaka-chat','kaka-image','kaka-video','kaka-voice') ORDER BY name").all(),
    settings: Object.fromEntries(db.prepare("SELECT key,value_json FROM platform_settings WHERE key IN ('ai.provider','ai.mode')").all().map((r) => [r.key, JSON.parse(r.value_json)])),
  }));
  test('豆包 Key 独立 AES-GCM 加密入库，原 DeepSeek 凭据/行配置没有被覆盖', dbState.p?.api_key_enc?.startsWith('v1:') && !dbState.p.api_key_enc.includes(TEST_KEY) && dbState.p.enabled === 1 && dbState.p.base_url === BASE_URL && dbState.old?.api_key_enc == null && dbState.old?.enabled === 0 && dbState.settings['ai.provider'] === 'doubao' && dbState.settings['ai.mode'] === 'doubao');
  test('控制台四行真实模型、供应商和 URL 分别写入 ai_models，全部启用且能力与上游对应', JSON.stringify(JSON.parse(dbState.p.model_mapping_json)) === JSON.stringify(EXPECTED_MAPPING) && dbState.slots.length === 4 && dbState.slots.every((m) => m.provider === 'doubao' && m.base_url === BASE_URL && m.enabled === 1 && m.upstream_model === finalExpected[m.name]));
  const savedCatalog = JSON.parse(dbState.p.available_models_json);
  const idsFor = (capability) => savedCatalog.filter((m) => m.capability === capability).map((m) => m.id).sort();
  const expectedChats = ['deepseek-chat', 'doubao-pro-32k-250115', 'doubao-seed-1-6-flash-250615', CHAT_MODEL].sort();
  test('识别结果保留真实目录与能力分类，未编造模型', savedCatalog.length === 8 && JSON.stringify(idsFor('chat')) === JSON.stringify(expectedChats) && JSON.stringify(idsFor('image')) === JSON.stringify([IMAGE_MODEL]) && JSON.stringify(idsFor('video')) === JSON.stringify([VIDEO_MODEL]) && JSON.stringify(idsFor('audio')) === JSON.stringify([AUDIO_MODEL]) && JSON.stringify(idsFor('other')) === JSON.stringify(['doubao-embedding-large']), savedCatalog.map((m) => `${m.capability}:${m.id}`).join(' · '));
  test('管理后台逐行识别、保存、测试过程无页面错误', adminErrors.length === 0, adminErrors.slice(0, 1).join('; '));
  await browser.close(); browser = null;

  const orgBefore = readDb((db) => db.prepare('SELECT o.id, o.balance_points AS balance FROM orgs o JOIN users u ON u.org_id=o.id WHERE u.phone=?').get(studentAccount));

  // 2) 打包桌面端：学生登录先使用本地演示，确认授权后主动选择豆包，不出现 DeepSeek 思考伪选项。
  app = await electron.launch({
    executablePath: PACKAGED_EXE, args: [], cwd: path.dirname(PACKAGED_EXE), env: { ...process.env, KAKA_USER_DATA: dataDir, KAKA_NO_KEYCHAIN: '1', KAKA_CLOUD_API: API, KAKA_DEVTOOLS: '', KAKA_E2E_LOCAL_MEDIA: '1' }, timeout: 30000,
  });
  const win = await app.firstWindow({ timeout: 30000 });
  const errors = [];
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  win.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  const shot = (name) => win.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const statusNow = () => win.evaluate(() => window.kaka.engine.status());
  let bootReady = false;
  for (let i = 0; i < 200; i += 1) { try { const s = await statusNow(); if (s?.ready && s?.state === 'ready') { bootReady = true; break; } } catch { /* page switching */ } await sleep(400); }
  if (!bootReady) throw new Error('桌面端初始运行环境未就绪');
  await win.waitForSelector('.login-page', { timeout: 15000 });
  await win.locator('#login-account').fill('13800000003');
  await win.locator('#login-password').fill('student123');
  await win.locator('.login-submit').click();
  await win.waitForSelector('.km-workspace', { timeout: 30000 });
  await win.waitForFunction(() => document.querySelector('.km-model-btn')?.innerText.trim() === 'kaka-local', null, { timeout: 15000 });
  const localStatus = await statusNow();
  test('已授权学生首次登录仍默认本地演示，不自动选用收费豆包', localStatus?.model === 'kaka-local' && localStatus?.demo === true && chatRequests.length === 0, `model=${localStatus?.model}`);
  await win.locator('.km-model-btn').click();
  const realOption = win.getByRole('option', { name: CHAT_MODEL, exact: true });
  const localOption = win.getByRole('option', { name: 'kaka-local', exact: true });
  await realOption.waitFor({ timeout: 15000 });
  test('学生已授权时本地演示与真实豆包均可主动选择', (await localOption.count()) === 1 && (await localOption.getAttribute('aria-selected')) === 'true' && (await realOption.count()) === 1 && !(await realOption.isDisabled()));
  await realOption.click();
  let status = null;
  for (let i = 0; i < 180; i += 1) {
    try { const s = await statusNow(); if (s?.ready && s?.state === 'ready' && s?.mode === 'doubao' && s?.upstreamModel === CHAT_MODEL) { status = s; break; } } catch { /* restarting */ }
    await sleep(500);
  }
  test('打包桌面端主动选择豆包与已映射的真实模型，不继承 DeepSeek 思考设置', Boolean(status) && status.engine === 'hermes-agent' && status.model === 'kaka-chat' && status.provider === 'doubao' && status.modelLabel === `豆包 · ${CHAT_MODEL}` && status.supportsReasoning === false && status.reasoning === null, status ? `mode=${status.mode} upstream=${status.upstreamModel} reasoning=${JSON.stringify(status.reasoning)}` : '未就绪');
  await win.waitForTimeout(700);
  const modelBtn = (await win.locator('.km-model-btn').innerText()).trim();
  const footer = await win.locator('.km-composer-foot').innerText();
  test('客户端模型按钮只显示实际模型名，Footer 标明豆包云端代理与按用量计费', modelBtn === CHAT_MODEL && footer.includes(CHAT_MODEL) && footer.includes('经咔咔云端网关调用') && footer.includes('按用量') && !footer.includes('不联网'), `${modelBtn} · ${footer.replace(/\n/g, ' ').slice(0, 130)}`);
  const fixturePaths=await fixtureAccountPaths(win,dataDir);
  const configPath = path.join(fixturePaths.hermesHome, 'config.yaml');
  const configText = fs.readFileSync(configPath, 'utf8');
  test('Hermes 配置实际绑定配置的豆包模型，无思考字段、无 DeepSeek 高预算、无明文 Key', new RegExp(`default: "${CHAT_MODEL}"`).test(configText) && /max_tokens: 2048/.test(configText) && !/agent:|reasoning_effort/.test(configText) && configText.includes('${KAKA_GATEWAY_TOKEN}') && configText.includes(`${API}/api/org/ai/hermes/v1`) && !configText.includes(TEST_KEY));
  await shot('03-workspace-doubao');
  await win.locator('.km-model-btn').click(); await win.waitForTimeout(350);
  const options = await win.locator('.km-model-option').allInnerTexts();
  const levels = await win.locator('.km-reasoning-levels button');
  const reasoningNote = await win.locator('.km-reasoning-col').innerText();
  test('豆包模型菜单包含真实模型及本地演示；思考开关关闭且禁用，不展示无效的强度档位', options.length === 2 && options.some(t => t.trim() === CHAT_MODEL) && options.some(t => t.trim() === 'kaka-local') && (await realOption.getAttribute('aria-selected')) === 'true' && !(await realOption.innerText()).includes('· 低') && (await win.locator('.km-model-search input').getAttribute('placeholder')) === '搜索模型' && (await win.locator('.km-model-provider').allInnerTexts()).map(t => t.trim()).sort().join('/') === 'LOCAL/豆包' && (await win.locator('.km-reasoning-switch').getAttribute('aria-checked')) === 'false' && (await win.locator('.km-reasoning-switch').isDisabled()) && (await levels.count()) === 0 && reasoningNote.includes('当前模型不提供思考设置'), `${options.join(' | ')} · ${reasoningNote.replace(/\n/g, ' ').slice(0, 120)}`);
  await shot('03b-model-menu-doubao');
  await win.locator('.km-model-btn').click();
  await win.locator('#km-prompt').fill('请调用 write_file 工具创建 index.html，介绍豆包大模型。');
  await win.locator('.km-send-btn').click();
  await win.waitForFunction(() => [...document.querySelectorAll('.km-msg.assistant .km-bubble')].some((b) => b.innerText.includes('豆包真实模型已完成创作')), null, { timeout: 90000 });
  await win.waitForFunction(() => [...document.querySelectorAll('.km-file-row')].some((row) => row.innerText.includes('index.html')), null, { timeout: 15000 });
  const projectId = (await win.evaluate(() => window.kaka.projects.list()))[0].id;
  const workspaceRoot=fixturePaths.projects;
  const disk = await win.evaluate(({ id }) => window.kaka.projects.read({ id, path: 'index.html' }), { id: projectId });
  test('云端网关收到真实豆包流式响应后，Hermes 实际调用 write_file 写出作品文件', disk.content === PAGE && disk.content.includes('豆包大模型'), `${projectId}/index.html · ${Buffer.byteLength(disk.content)} bytes`);
  await win.locator('.km-stage-tabs button', { hasText: '对话' }).click();
  await win.locator('.km-chat-scroll').waitFor({ timeout: 10000 });
  const assistantLabel = await win.locator('.km-ai-name').last().innerText();
  test('最终助手回复来自豆包上游并标明实际模型，而非本地演示假回复', assistantLabel.includes('豆包') && assistantLabel.includes(CHAT_MODEL) && assistantLabel.includes('Hermes Agent') && (await win.locator('.km-composer-foot').innerText()).includes(CHAT_MODEL), assistantLabel.replace(/\n/g, ' '));
  await win.waitForTimeout(350); await shot('04-doubao-chat-reply');
  let usageRows = []; let orgAfter = null;
  for (let i = 0; i < 80; i += 1) {
    const callsNow = chatRequests.length;
    usageRows = readDb((db) => db.prepare('SELECT * FROM usage_records ORDER BY id').all());
    orgAfter = readDb((db) => db.prepare('SELECT balance_points AS balance FROM orgs WHERE id=?').get(orgBefore.id));
    if (callsNow >= 2 && usageRows.length >= callsNow && orgAfter.balance < orgBefore.balance) break;
    await sleep(250);
  }
  const calls = chatRequests.filter((r) => r.id && r.id.startsWith('chatcmpl-kaka-ark-'));
  test('豆包兼容上游实际收到已映射模型名的流式真实协议请求，供应商 Key 仅由云端网关携带', calls.length >= 2 && calls.every((r) => r.model === CHAT_MODEL && r.auth === `Bearer ${TEST_KEY}` && r.stream === true), `requests=${calls.length} models=${[...new Set(calls.map((r) => r.model))].join(',')} stream=${calls.map((r) => r.stream).join('/')}`);
  test('豆包请求不携带 DeepSeek thinking / reasoning_effort，续轮回传不混入 reasoning_content', calls.every((r) => r.thinking === null && r.reasoningEffort === null && !r.hasReasoningField));
  test('Hermes 向豆包携带工具 schema，工具结果回来后发送第二次请求并得到最终回复', calls.length === 2 && calls.every((r) => r.hasTools) && !calls[0].roles.includes('tool') && calls[1].roles.includes('tool'), calls.map((r) => r.roles.join('/')).join(' || '));
  const points = usageRows.reduce((n, r) => n + Number(r.points || 0), 0);
  test('每次真实豆包模型调用写入豆包用量台账并按 kaka-chat 积分价扣减机构积分', usageRows.length === calls.length && usageRows.every((r) => r.source === 'doubao' && r.model === 'kaka-chat' && r.input_tokens === 1200 && r.output_tokens === 300 && r.points === 2 && JSON.parse(r.detail).real_provider === 'doubao' && JSON.parse(r.detail).provider_label === '豆包' && JSON.parse(r.detail).upstream_model === CHAT_MODEL) && orgBefore.balance - orgAfter.balance === points && points === calls.length * 2, `calls=${calls.length} records=${usageRows.length} points=${points} balance ${orgBefore.balance}→${orgAfter.balance}`);
  // 3) 原有三个媒体模型行逐条走真实适配协议，成品真正落盘、预览并逐笔计费。
  const mediaBaseUsage = usageRows.length;
  const mediaBaseBalance = readDb((db) => db.prepare('SELECT balance_points AS balance FROM orgs WHERE id=?').get(orgBefore.id)).balance;
  const mediaResults = {};
  async function runMediaTool({ label, model, kind, points, prompt }) {
    const beforeCalls = mediaRequests.length;
    const modal = win.locator('.km-media-modal');
    await win.locator('.km-tool-btn', { hasText: label }).click();
    await modal.waitFor({ timeout: 10000 });
    const modelLine = await modal.locator('.km-media-model-line').innerText();
    await modal.locator('#km-media-prompt').fill(prompt);
    try {
      await win.waitForFunction(({ model }) => {
        const el = document.querySelector('.km-media-model-line');
        return el?.innerText.includes(model) && !document.querySelector('.km-media-submit')?.disabled;
      }, { model }, { timeout: 10000 });
    } catch (e) {
      console.error('MEDIA_MODAL_DEBUG', JSON.stringify({ modelLine, body: (await modal.innerText()).slice(0, 1800), apiModels: await win.evaluate(async () => (await window.kaka.cloud.request({ method: 'GET', path: '/api/org/ai/models' }))) }));
      throw e;
    }
    await modal.locator('.km-media-submit').click();
    const result = modal.locator('.km-media-result');
    await result.waitFor({ timeout: 30000 });
    await win.waitForFunction(() => document.querySelector('.km-media-result-meta')?.innerText.includes('已保存：assets/generated-'), null, { timeout: 10000 });
    const meta = (await modal.locator('.km-media-result-meta').innerText()).replace(/\n/g, ' ');
    const relative = meta.match(/已保存：(assets\/generated-[A-Za-z0-9_.-]+)/)?.[1] || '';
    const diskFile = path.join(workspaceRoot, projectId, relative);
    const bytes = relative && fs.existsSync(diskFile) ? (() => {
      const realFile = fs.realpathSync(diskFile);
      if (!realFile.startsWith(workspaceRoot + path.sep)) throw new Error('已生成媒体文件不在当前账号的隔离工作区内');
      return fs.readFileSync(realFile);
    })() : Buffer.alloc(0);
    const fixture = kind === 'image' ? SAMPLE.png : kind === 'audio' ? SAMPLE.mp3 : SAMPLE.mp4;
    await shot(`05-desktop-${label}-result`);
    const previewSelector = kind === 'image' ? '.km-media-image' : kind === 'video' ? '.km-media-video' : '.km-media-audio';
    const previewReady = await win.waitForFunction(({ selector, kind }) => {
      const el = document.querySelector(selector);
      if (!el) return false;
      return kind === 'image' ? el.complete && el.naturalWidth > 0 : el.readyState >= 1 && !el.error;
    }, { selector: previewSelector, kind }, { timeout: 10000 }).then(() => true).catch(() => false);
    await modal.locator('.km-ghost-btn', { hasText: '完成' }).click();
    await modal.waitFor({ state: 'detached', timeout: 10000 });
    mediaResults[kind === 'image' ? 'image' : kind === 'video' ? 'video' : 'audio'] = { meta, relative };
    return { label, model, kind, points, prompt, meta, relative, bytes, fixture, beforeCalls, modelLine, previewReady };
  }
  const imageResult = await runMediaTool({ label: '生成图片', model: IMAGE_MODEL, kind: 'image', points: 8, prompt: '画一张豆包图片生成验收图：蓝色海岸与灯塔' });
  const videoResult = await runMediaTool({ label: '生成视频', model: VIDEO_MODEL, kind: 'video', points: 50, prompt: '海边灯塔，镜头缓慢推近，真实视频生成验收' });
  const podcastResult = await runMediaTool({ label: '生成播客', model: AUDIO_MODEL, kind: 'audio', points: 4, prompt: '用三分钟讲讲为什么星星会眨眼，真音频生成验收' });
  const voiceResult = await runMediaTool({ label: '生成配音', model: AUDIO_MODEL, kind: 'audio', points: 4, prompt: '欢迎来到咔咔创客，使用豆包文生音频生成配音' });
  const allMedia = [imageResult, videoResult, podcastResult, voiceResult];
  test('桌面工具栏的图片/视频/播客/配音按钮全部可用，弹窗明确显示各自已绑定的真实豆包模型', allMedia.every((r) => r.modelLine.includes(r.model) && r.modelLine.includes('实际模型') && r.modelLine.includes('豆包')) && allMedia.map((r) => `${r.label}:${r.model}`).join(' | ') === `生成图片:${IMAGE_MODEL} | 生成视频:${VIDEO_MODEL} | 生成播客:${AUDIO_MODEL} | 生成配音:${AUDIO_MODEL}`);
  test('图片、异步视频、SeedAudio 三种真实协议收到各自实际模型和原提示词，Bearer Key 只由云端携带', mediaRequests.length === 4 && mediaRequests.map((r) => r.kind).join(',') === 'image,video,audio,audio' && mediaRequests.every((r, i) => r.model === [IMAGE_MODEL, VIDEO_MODEL, AUDIO_MODEL, AUDIO_MODEL][i] && r.auth === `Bearer ${TEST_KEY}` && r.prompt === [imageResult, videoResult, podcastResult, voiceResult][i].prompt) && videoPolls >= 2, mediaRequests.map((r) => `${r.kind}:${r.model}`).join(' · ') + ` · polls=${videoPolls}`);
  test('豆包 PNG/MP4/MP3 经 App 校验后实际保存到当前作品 assets，文件与真实媒体样本逐字节一致，不是 SVG 假图或占位文件', allMedia.every((r, i) => r.relative && new RegExp(`^assets/generated-${r.kind}-.+\\.${['png', 'mp4', 'mp3', 'mp3'][i]}$`).test(r.relative) && r.bytes.length === r.fixture.length && r.bytes.equals(r.fixture)) && allMedia.map((r) => `${r.relative} (${r.bytes.length} B)`).join(' · '), allMedia.map((r) => `${r.relative}`).join(' · '));
  const listedFiles = await win.evaluate(({ id }) => window.kaka.projects.files({ id }), { id: projectId });
  test('当前作品的素材列表刷新并包含四个成品，原 index.html 仍保留', allMedia.every((r) => listedFiles.some((f) => (typeof f === 'string' ? f : f.path) === r.relative)) && listedFiles.some((f) => (typeof f === 'string' ? f : f.path) === 'index.html'), listedFiles.map((f) => typeof f === 'string' ? f : f.path).join(', '));
  test('四个结果卡片显示豆包实际模型、作品内保存路径及本行积分：图片 8 / 视频 50 / 播客 4 / 配音 4', allMedia.every((r) => r.meta.includes('豆包') && r.meta.includes(r.model) && r.meta.includes(r.relative) && r.meta.includes(`本次 ${r.points} 积分`)), allMedia.map((r) => r.meta).join(' || '));
  test('真实图片、视频和音频在桌面沙箱中通过本地 kaka 协议完成预览加载', allMedia.every((r) => r.previewReady), allMedia.map((r) => `${r.label}:${r.previewReady}`).join(' · '));
  let mediaDone = false; let finalMediaUsage = [];
  for (let i = 0; i < 80; i += 1) {
    finalMediaUsage = readDb((db) => db.prepare('SELECT * FROM usage_records ORDER BY id').all());
    if (finalMediaUsage.length >= mediaBaseUsage + 4) { mediaDone = true; break; }
    await sleep(250);
  }
  const finalOrg = readDb((db) => db.prepare('SELECT balance_points AS balance FROM orgs WHERE id=?').get(orgBefore.id));
  const mediaUsage = finalMediaUsage.slice(mediaBaseUsage);
  test('图片、视频、两次音频逐笔写入豆包用量台账，按各自既有单价 8/50/4/4 扣分共 66', mediaDone && mediaUsage.length === 4 && mediaUsage.map((r) => r.modality).join(',') === 'image,video,audio,audio' && mediaUsage.map((r) => r.model).join(',') === 'kaka-image,kaka-video,kaka-voice,kaka-voice' && mediaUsage.map((r) => r.points).join(',') === '8,50,4,4' && mediaUsage.every((r, i) => r.source === 'doubao' && r.input_tokens === 0 && r.output_tokens === 0 && JSON.parse(r.detail).provider_label === '豆包' && JSON.parse(r.detail).upstream_model === [IMAGE_MODEL, VIDEO_MODEL, AUDIO_MODEL, AUDIO_MODEL][i]) && mediaBaseBalance - finalOrg.balance === 66, `usage=${mediaUsage.map((r) => `${r.modality}:${r.points}`).join('/')} balance ${mediaBaseBalance}→${finalOrg.balance}`);
  const mediaJobs = readDb((db) => db.prepare("SELECT provider, model_name, upstream_model, upstream_task_id, status, points, settled, refunded FROM ai_media_jobs ORDER BY id").all());
  test('异步视频任务实际经历 running→succeeded 轮询；云端保存豆包任务号和终态，只预扣一次 50 积分且不重复结算', mediaJobs.length === 1 && videoPolls >= 2 && mediaJobs[0].provider === 'doubao' && mediaJobs[0].model_name === 'kaka-video' && mediaJobs[0].upstream_model === VIDEO_MODEL && mediaJobs[0].upstream_task_id === 'task-kaka-e2e' && mediaJobs[0].status === 'succeeded' && mediaJobs[0].points === 50 && mediaJobs[0].settled === 1 && mediaJobs[0].refunded === 0, JSON.stringify(mediaJobs[0] || {}));

  const filesToScan = [];
  const walk = (dir) => { for (const ent of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, ent.name); if (ent.isDirectory()) walk(p); else if (/\.(json|yaml|yml|log|txt)$/.test(ent.name) && fs.statSync(p).size < 2e6) filesToScan.push(p); } };
  walk(fixturePaths.hermesHome);
  for(const pref of [fixturePaths.modelPreference,fixturePaths.reasoningPreference]) if(fs.existsSync(pref))filesToScan.push(pref);
  const leaked = filesToScan.filter((f) => fs.readFileSync(f, 'utf8').includes(TEST_KEY));
  const bodyText = await win.locator('body').innerText();
  test('豆包 Key 不下发桌面，配置、日志、页面均不泄露', leaked.length === 0 && !bodyText.includes(TEST_KEY), `scanned=${filesToScan.length}`);
  test('真实豆包链路全程无渲染进程错误', errors.length === 0, errors.slice(0, 1).join('; '));
} catch (e) {
  console.error('E2E_ERROR', e?.stack || e);
  try { await shot('99-e2e-error'); } catch { /* diagnostic only */ }
  failed += 1;
} finally {
  try { if (app) await app.close(); } catch { /* ignore */ }
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  try { apiProc.kill('SIGTERM'); } catch { /* ignore */ }
  await new Promise((r) => upstream.close(r));
}
console.log(`\n=== 豆包（火山方舟）自动接入与真实模型链路：${passed}/${passed + failed} 通过 ===`);
process.exitCode = failed ? 1 : 0;
