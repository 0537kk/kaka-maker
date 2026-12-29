import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';
// DeepSeek 真实模型接入验收：本地 OpenAI-compatible 上游只验证协议、密钥保护、代理与积分台账，
// 不使用任何真实供应商 Key，也不把测试密钥写入项目数据目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openDb, row, rows, run } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { seedDatabase } from '../src/seed.js';
import {
  encryptSecret, decryptSecret, publicProviderConfig, saveProviderConfig,
  runtimeConfigForClient, getActiveRuntime, ensureProvider, normalizeThinkingOptions,
} from '../src/ai-provider.js';

const SECRET = 'sk-test-only-NEVER-A-REAL-KEY-8f3a2c1d';
process.env.KAKA_AI_ENC_KEY = 'kaka-deepseek-unit-test-master-key-only';

async function startMockUpstream() {
  const state = { requests: [], mode: 'ok' };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
    state.requests.push({ method: req.method, path: req.url, auth: req.headers.authorization || '', body });
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const authOk = req.headers.authorization === `Bearer ${SECRET}`;
    if (req.url === '/models') {
      if (!authOk) return send(401, { error: { message: `bad key ${SECRET}` } });
      return send(200, { object: 'list', data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] });
    }
    if (req.method !== 'POST' || req.url !== '/chat/completions') return send(404, { error: { message: 'not found' } });
    if (state.mode === 'error401' || !authOk) return send(401, { error: { message: `Authentication Fails, Your api key: ${SECRET} is invalid` } });
    if (state.mode === 'error429') return send(429, { error: { message: `rate limit ${SECRET}` } });
    if (!['deepseek-chat', 'deepseek-flash'].includes(body?.model)) return send(400, { error: { message: 'unexpected upstream model' } });
    if (body?.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const emit = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      const base = { id: 'chatcmpl-mock-stream', object: 'chat.completion.chunk', created: 1767000000, model: body.model };
      emit({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '你好，' }, finish_reason: null }] });
      emit({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_mock_1', type: 'function', function: { name: 'write_file', arguments: '{"path":"index.html",' } }] }, finish_reason: null }] });
      await new Promise(r => setTimeout(r, 12));
      emit({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"<h1>ok</h1>"}' } }] }, finish_reason: null }] });
      emit({ ...base, choices: [{ index: 0, delta: { content: '完成' }, finish_reason: 'stop' }] });
      emit({ ...base, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 } });
      res.write('data: [DONE]\n\n'); res.end();
      return;
    }
    return send(200, {
      id: 'chatcmpl-mock-real', object: 'chat.completion', created: 1767000000, model: body.model,
      choices: [{ index: 0, message: { role: 'assistant', content: '来自模拟 DeepSeek 的真实协议响应' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { server, state, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test('DeepSeek 配置、密钥保护、真实协议代理与计费', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-deepseek-test-'));
  const upstream = await startMockUpstream();
  const db = openDb(path.join(dir, 'unit.sqlite'));
  const cloudDir = path.join(dir, 'cloud');
  seedDatabase(db, cloudDir); grantSyntheticStudentConsents(db,null,['external_ai']);
  const app = await buildApp({ db, cloudDir });
  const base = await app.listen({ port: 0, host: '127.0.0.1' });
  t.after(async () => {
    await app.close(); db.close(); upstream.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.KAKA_AI_ENC_KEY;
  });

  async function call(route, { method = 'GET', token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* streaming */ }
    return { status: res.status, text, json, headers: res.headers };
  }
  async function login(account, password) {
    const r = await call('/api/auth/login', { method: 'POST', body: { account, password } });
    assert.equal(r.status, 200, `login ${account}`);
    return r.json;
  }
  async function usageCount() { return Number(row(db, 'SELECT COUNT(*) AS n FROM usage_records').n); }
  async function balance(orgId) { return Number(row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]).balance_points); }

  const admin = await login('13800000099', 'KakaDevOnlyFixture!2026');
  const orgAdmin = await login('13800000001', 'org123456');
  const student = await login('13800000003', 'student123');
  const orgId = Number(orgAdmin.user.org_id);
  assert.equal(orgAdmin.user.role, 'org_admin');

  await t.test('默认未配置：仍是本地/演示模式，敏感接口要求平台管理员', async () => {
    const health = await call('/api/health');
    assert.equal(health.status, 200); assert.equal(health.json.ai_mode, 'demo');
    const legacyChat = row(db, "SELECT name, provider, base_url, input_price, output_price, enabled FROM ai_models WHERE name = 'kaka-chat'");
    assert.equal(legacyChat.provider, 'deepseek'); assert.equal(legacyChat.base_url, 'https://api.deepseek.com');
    assert.equal(legacyChat.input_price, 1); assert.equal(legacyChat.output_price, 2); assert.equal(legacyChat.enabled, 1);
    const initial = publicProviderConfig(db);
    assert.equal(initial.mode, 'demo'); assert.equal(initial.configured, false);
    assert.equal(initial.api_key, undefined); assert.equal(initial.api_key_enc, undefined);
    const noAuth = await call('/api/admin/ai-provider');
    assert.equal(noAuth.status, 401);
    const wrongRole = await call('/api/admin/ai-provider', { token: orgAdmin.token });
    assert.equal(wrongRole.status, 403);
    const runtime = await call('/api/org/ai/runtime-config', { token: student.token });
    assert.equal(runtime.status, 200); assert.equal(runtime.json.data.mode, 'demo');
    assert.deepEqual(runtime.json.data.models.map(m => m.id), ['kaka-local']);
  });

  await t.test('AES-256-GCM 每次随机 IV，篡改密文无法解密', () => {
    const a = encryptSecret(SECRET); const b = encryptSecret(SECRET);
    assert.notEqual(a, b); assert.match(a, /^v1:/); assert.equal(decryptSecret(a), SECRET);
    const parts = a.split(':'); parts[3] = (parts[3][0] === 'A' ? 'B' : 'A') + parts[3].slice(1);
    assert.throws(() => decryptSecret(parts.join(':')));
  });

  await t.test('管理员保存 Key：服务端加密、只回掩码、kaka-chat 迁到 DeepSeek', async () => {
    const bad = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { api_key: 'bad key', enabled: true } });
    assert.equal(bad.status, 400); assert.equal(bad.json.error.code, 'invalid_api_key');
    const saved = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: {
      api_key: SECRET, base_url: upstream.baseUrl, upstream_model: 'deepseek-chat', default_model: 'kaka-chat', enabled: true, allow_demo_fallback: false,
    } });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.json.data.active, true); assert.equal(saved.json.data.mode, 'deepseek');
    assert.equal(saved.json.data.key_hint, '••••••••2c1d');
    assert.equal(saved.text.includes(SECRET), false);
    assert.equal(JSON.stringify(saved.json).includes('api_key_enc'), false);
    assert.equal(JSON.stringify(saved.json).includes('2c1d'), true); // 仅末四位提示
    const stored = row(db, 'SELECT * FROM ai_providers WHERE provider = ?', ['deepseek']);
    assert.ok(stored.api_key_enc.startsWith('v1:'));
    assert.equal(stored.api_key_enc.includes(SECRET), false);
    assert.equal(getActiveRuntime(db).apiKey, SECRET);
    const genericGet = await call('/api/admin/ai-models?page_size=100', { token: admin.token });
    assert.equal(genericGet.status, 200); assert.equal(genericGet.text.includes(SECRET), false);
    const genericProvider = await call('/api/admin/ai-provider', { token: admin.token });
    assert.equal(genericProvider.status, 200); assert.equal(genericProvider.text.includes(SECRET), false);
    const chat = row(db, "SELECT * FROM ai_models WHERE name = 'kaka-chat'");
    assert.equal(chat.provider, 'deepseek'); assert.equal(chat.base_url, upstream.baseUrl);
    assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key = 'ai.mode'").value_json, '"deepseek"');
    const health = await call('/api/health'); assert.equal(health.json.ai_mode, 'deepseek');
  });

  await t.test('再次保存不填 Key 不覆盖；通用 settings 不能改写 ai.mode 或存明文密钥', async () => {
    const encBefore = row(db, 'SELECT api_key_enc FROM ai_providers WHERE provider = ?', ['deepseek']).api_key_enc;
    const again = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { api_key: '', enabled: true, allow_demo_fallback: true, upstream_model: 'deepseek-chat' } });
    assert.equal(again.status, 200); assert.equal(again.json.data.key_configured, true); assert.equal(again.json.data.allow_demo_fallback, true);
    assert.equal(row(db, 'SELECT api_key_enc FROM ai_providers WHERE provider = ?', ['deepseek']).api_key_enc, encBefore);
    const generic = await call('/api/admin/settings', { method: 'PUT', token: admin.token, body: { settings: { 'ai.mode': 'demo', 'ai.api_key': SECRET, 'platform.name': '单测平台' } } });
    assert.equal(generic.status, 200);
    assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key = 'ai.mode'").value_json, '"deepseek"');
    assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key = 'ai.api_key'"), undefined);
    assert.equal(JSON.stringify(rows(db, 'SELECT * FROM platform_settings')).includes(SECRET), false);
  });

  await t.test('连通性测试打到 {base_url}/models 并记录结果，不暴露 Key', async () => {
    const tested = await call('/api/admin/ai-provider/test', { method: 'POST', token: admin.token, body: {} });
    assert.equal(tested.status, 200); assert.equal(tested.json.data.ok, true); assert.equal(tested.json.data.models.includes('deepseek-reasoner'), true);
    assert.equal(tested.text.includes(SECRET), false);
    const modelsReq = upstream.state.requests.filter(x => x.path === '/models').at(-1);
    assert.equal(modelsReq.auth, `Bearer ${SECRET}`);
    assert.equal(row(db, 'SELECT last_test_status FROM ai_providers WHERE provider = ?', ['deepseek']).last_test_status, 'ok');
  });

  await t.test('运行时目录只下发代理路径/模型名，不下发 Key 或供应商 Base URL', async () => {
    const r = await call('/api/org/ai/runtime-config', { token: student.token });
    assert.equal(r.status, 200); assert.equal(r.json.data.mode, 'deepseek'); assert.equal(r.json.data.default_model, 'kaka-chat');
    assert.deepEqual(r.json.data.models.map(m => m.id), ['kaka-chat', 'kaka-local']);
    assert.equal(r.text.includes(SECRET), false); assert.equal(r.text.includes(upstream.baseUrl), false);
    const rt = getActiveRuntime(db); assert.equal(rt.baseUrl, upstream.baseUrl); assert.equal(rt.apiKey, SECRET);
    const direct = runtimeConfigForClient(db);
    const chatInfo = direct.models.find(m => m.id === 'kaka-chat');
    assert.equal(chatInfo.upstream_model, 'deepseek-chat'); assert.equal(chatInfo.supports_thinking, false); assert.deepEqual(chatInfo.reasoning_efforts, []);
    assert.equal(direct.models.find(m => m.id === 'kaka-local').supports_thinking, false);
  });

  await t.test('思考协议：DeepSeek Flash 下发开关与映射后的推理强度，Chat 不透传思考字段', async () => {
    const base = { model: 'kaka-chat', messages: [{ role: 'user', content: '思考协议' }], stream: false };
    assert.deepEqual(normalizeThinkingOptions(base, 'deepseek-chat'), { ...base, model: 'deepseek-chat' });
    const flashBase = 'deepseek-flash';
    assert.deepEqual(normalizeThinkingOptions({ ...base, thinking: { type: 'enabled' }, reasoning_effort: 'minimal' }, flashBase), { ...base, model: flashBase, thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    assert.equal(normalizeThinkingOptions({ ...base, thinking: { type: 'enabled' }, reasoning_effort: 'medium' }, flashBase).reasoning_effort, 'high');
    assert.equal(normalizeThinkingOptions({ ...base, thinking: { type: 'enabled' }, reasoning_effort: 'xhigh' }, flashBase).reasoning_effort, 'max');
    assert.deepEqual(normalizeThinkingOptions({ ...base, thinking: { type: 'disabled' }, reasoning_effort: 'high' }, flashBase), { ...base, model: flashBase, thinking: { type: 'disabled' } });
    assert.deepEqual(normalizeThinkingOptions({ ...base, thinking: { type: 'enabled' }, reasoning_effort: 'bogus' }, flashBase), { ...base, model: flashBase, thinking: { type: 'enabled' } });
    assert.equal(normalizeThinkingOptions({ ...base, reasoning_effort: 'max' }, flashBase).reasoning_effort, 'max');
    const switched = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { upstream_model: 'deepseek-flash' } });
    assert.equal(switched.status, 200, switched.text);
    try {
      const cfg = await call('/api/org/ai/runtime-config', { token: student.token });
      const info = cfg.json.data.models.find(m => m.id === 'kaka-chat');
      assert.equal(info.upstream_model, 'deepseek-flash'); assert.equal(info.supports_thinking, true); assert.deepEqual(info.reasoning_efforts, ['minimal', 'low', 'medium', 'high', 'xhigh']);
      assert.equal(cfg.text.includes(SECRET), false);
      const b0 = await balance(orgId); const n0 = await usageCount();
      // Hermes 的配置模型为实际上游名 deepseek-flash，网关必须映射回计费别名 kaka-chat。
      const reply = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { ...base, model: 'deepseek-flash', thinking: { type: 'enabled' }, reasoning_effort: 'medium' } });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.json.model, 'deepseek-flash');
      const sent = upstream.state.requests.filter(x => x.path === '/chat/completions').at(-1);
      assert.equal(sent.body.model, 'deepseek-flash'); assert.deepEqual(sent.body.thinking, { type: 'enabled' }); assert.equal(sent.body.reasoning_effort, 'high');
      assert.equal(await balance(orgId), b0 - 2); assert.equal(await usageCount(), n0 + 1);
      assert.equal(JSON.parse(row(db, 'SELECT detail FROM usage_records ORDER BY id DESC LIMIT 1').detail).upstream_model, 'deepseek-flash');
      const off = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { ...base, model: 'kaka-chat', thinking: { type: 'disabled' }, reasoning_effort: 'high' } });
      assert.equal(off.status, 200, off.text);
      const sentOff = upstream.state.requests.filter(x => x.path === '/chat/completions').at(-1);
      assert.deepEqual(sentOff.body.thinking, { type: 'disabled' }); assert.equal('reasoning_effort' in sentOff.body, false);
    } finally {
      const restored = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { upstream_model: 'deepseek-chat' } });
      assert.equal(restored.status, 200, restored.text);
    }
  });

  await t.test('真实非流式 /org/ai/chat：返回真实协议内容、按 usage 扣积分并记账', async () => {
    const before = await balance(orgId); const n0 = await usageCount();
    const r = await call('/api/org/ai/chat', { method: 'POST', token: orgAdmin.token, body: { model: 'kaka-chat', messages: [{ role: 'user', content: '用一句话介绍太阳系' }] } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data.real_provider, 'deepseek'); assert.equal(r.json.data.demo_notice, null);
    assert.equal(r.json.data.reply.content, '来自模拟 DeepSeek 的真实协议响应');
    assert.equal(r.json.data.usage.input_tokens, 1000); assert.equal(r.json.data.usage.output_tokens, 500);
    assert.equal(r.json.data.usage.points, 2); // kaka-chat: 输入 1 / 千 tokens，输出 2 / 千 tokens
    assert.equal(await balance(orgId), before - 2); assert.equal(await usageCount(), n0 + 1);
    const u = row(db, 'SELECT * FROM usage_records ORDER BY id DESC LIMIT 1');
    assert.equal(u.source, 'deepseek'); assert.equal(u.model, 'kaka-chat'); assert.equal(u.points, 2);
    assert.equal(JSON.parse(u.detail).upstream_model, 'deepseek-chat');
    const sent = upstream.state.requests.filter(x => x.path === '/chat/completions').at(-1);
    assert.equal(sent.auth, `Bearer ${SECRET}`); assert.equal(sent.body.model, 'deepseek-chat'); assert.equal(sent.body.stream, false);
    assert.equal(r.text.includes(SECRET), false);
  });

  await t.test('真实模式默认不开放离线演示；管理员允许后可明确选择 kaka-local 且不联网', async () => {
    const denied = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { allow_demo_fallback: false } });
    assert.equal(denied.json.data.active, true);
    const reqCount = () => upstream.state.requests.length;
    const c0 = reqCount(); const b0 = await balance(orgId);
    const blocked = await call('/api/org/ai/chat', { method: 'POST', token: orgAdmin.token, body: { model: 'kaka-local', messages: [{ role: 'user', content: '你好' }] } });
    assert.equal(blocked.status, 400); assert.equal(blocked.json.error.code, 'invalid_model'); assert.equal(reqCount(), c0); assert.equal(await balance(orgId), b0);
    const allowed = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { allow_demo_fallback: true } });
    assert.equal(allowed.json.data.active, true);
    const demo = await call('/api/org/ai/chat', { method: 'POST', token: orgAdmin.token, body: { model: 'kaka-local', messages: [{ role: 'user', content: '你好' }] } });
    assert.equal(demo.status, 200); assert.match(demo.json.data.reply.content, /咔咔演示模型|离线模拟/);
    assert.equal(demo.json.data.demo_notice.includes('未调用外部大模型'), true); assert.equal(reqCount(), c0);
    const u = row(db, 'SELECT * FROM usage_records ORDER BY id DESC LIMIT 1'); assert.equal(u.source, 'demo');
  });

  await t.test('上游错误安全处理：文案脱敏、失败不扣积分、不写用量', async () => {
    upstream.state.mode = 'error401';
    try {
      const b0 = await balance(orgId); const n0 = await usageCount();
      const r = await call('/api/org/ai/chat', { method: 'POST', token: orgAdmin.token, body: { model: 'kaka-chat', messages: [{ role: 'user', content: '触发上游错误' }] } });
      assert.equal(r.status, 502, r.text); assert.equal(r.text.includes(SECRET), false);
      assert.match(r.json.error.message, /DeepSeek 拒绝了当前 API Key/);
      assert.equal(await balance(orgId), b0); assert.equal(await usageCount(), n0);
    } finally { upstream.state.mode = 'ok'; }
  });

  await t.test('OpenAI 兼容代理：非流式 / 工具调用透传 / usage 扣费', async () => {
    const b0 = await balance(orgId); const n0 = await usageCount();
    const messages = [{ role: 'system', content: '你是 Hermes Agent' }, { role: 'user', content: '写一个文件' }];
    const tools = [{ type: 'function', function: { name: 'write_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }];
    const r = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { model: 'kaka-chat', messages, tools, stream: false } });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.choices[0].message.content, '来自模拟 DeepSeek 的真实协议响应');
    assert.equal(r.json.kaka_usage.input_tokens, 1000); assert.equal(r.json.kaka_usage.output_tokens, 500); assert.equal(r.json.kaka_usage.points, 2);
    assert.equal(r.text.includes(SECRET), false);
    const sent = upstream.state.requests.filter(x => x.path === '/chat/completions').at(-1);
    assert.equal(sent.body.model, 'deepseek-chat'); assert.deepEqual(sent.body.messages, messages); assert.deepEqual(sent.body.tools, tools);
    assert.equal(await balance(orgId), b0 - 2); assert.equal(await usageCount(), n0 + 1);
    const u = row(db, 'SELECT * FROM usage_records ORDER BY id DESC LIMIT 1');
    assert.equal(u.source, 'deepseek'); assert.equal(JSON.parse(u.detail).mode, 'hermes-proxy');
  });

  await t.test('OpenAI 兼容代理：流式 SSE（含 tool_calls 增量）完整转发且只记一次账', async () => {
    const b0 = await balance(orgId); const n0 = await usageCount();
    const messages = [{ role: 'user', content: '做一个网页' }];
    const r = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { model: 'kaka-chat', messages, stream: true, tools: [{ type: 'function', function: { name: 'write_file' } }] } });
    assert.equal(r.status, 200, r.text); assert.match(r.headers.get('content-type'), /text\/event-stream/);
    assert.match(r.text, /"content":"你好，"/); assert.match(r.text, /write_file/); assert.match(r.text, /"content":"完成"/);
    assert.match(r.text, /\[DONE\]/); assert.equal(r.text.includes(SECRET), false);
    let u;
    for (let i = 0; i < 30; i++) {
      u = row(db, 'SELECT * FROM usage_records ORDER BY id DESC LIMIT 1');
      if (await usageCount() === n0 + 1) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(await usageCount(), n0 + 1); assert.equal(u.source, 'deepseek'); assert.equal(u.input_tokens, 1000); assert.equal(u.output_tokens, 500); assert.equal(u.points, 2);
    const d = JSON.parse(u.detail); assert.equal(d.mode, 'hermes-proxy'); assert.equal(d.stream, true);
    assert.ok(d.tool_call_chars > 20);
    assert.equal(await balance(orgId), b0 - 2);
    const sent = upstream.state.requests.filter(x => x.path === '/chat/completions').at(-1);
    assert.equal(sent.body.stream, true); assert.equal(sent.body.stream_options.include_usage, true);
  });

  await t.test('代理校验鉴权/模型：匿名 401、仅接受已启用别名或已配置上游名、未启用模型 Model Not Found', async () => {
    const body = { model: 'kaka-chat', messages: [{ role: 'user', content: 'hi' }], stream: true };
    const anon = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', body });
    assert.equal(anon.status, 401);
    const unknownModel = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { ...body, model: 'deepseek-unconfigured' } });
    assert.equal(unknownModel.status, 400); assert.equal(unknownModel.json.error.code, 'model_not_found');
    const res = await call('/api/admin/ai-models/1', { method: 'PUT', token: admin.token, body: { enabled: 0 } });
    assert.equal(res.status, 200);
    const disabled = await call('/api/admin/ai-provider', { token: admin.token });
    assert.equal(disabled.json.data.active, false);
    const cfg = await call('/api/org/ai/runtime-config', { token: student.token }); assert.equal(cfg.json.data.mode, 'demo');
    const proxy = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body });
    assert.equal(proxy.status, 503); assert.equal(proxy.json.error.code, 'provider_not_configured');
  });

  await t.test('余额不足预检：402、不请求上游、不扣余额不写台账', async () => {
    // 恢复启用并锁定一个很低余额（预检需要至少约 2 积分）
    assert.equal((await call('/api/admin/ai-models/1', { method: 'PUT', token: admin.token, body: { enabled: 1 } })).status, 200);
    const savedBalance = Number(row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]).balance_points);
    run(db, 'UPDATE orgs SET balance_points = 0 WHERE id = ?', [orgId]);
    try {
      const nReq = upstream.state.requests.length; const nUse = await usageCount();
      const r = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: orgAdmin.token, body: { model: 'kaka-chat', messages: [{ role: 'user', content: '余额不足' }], stream: false } });
      assert.equal(r.status, 402); assert.equal(r.json.error.code, 'insufficient_points');
      assert.equal(upstream.state.requests.length, nReq); assert.equal(await usageCount(), nUse); assert.equal(await balance(orgId), 0);
    } finally { run(db, 'UPDATE orgs SET balance_points = ? WHERE id = ?', [savedBalance, orgId]); }
  });

  await t.test('代理上游错误同样脱敏且不记账', async () => {
    upstream.state.mode = 'error401';
    try {
      const b0 = await balance(orgId); const n0 = await usageCount();
      const r = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { model: 'kaka-chat', messages: [{ role: 'user', content: '错误' }], stream: false } });
      assert.equal(r.status, 502); assert.equal(r.text.includes(SECRET), false); assert.equal(r.json.error.code, 'upstream_error');
      assert.equal(await balance(orgId), b0); assert.equal(await usageCount(), n0);
    } finally { upstream.state.mode = 'ok'; }
  });

  await t.test('清除 Key：真实模式立即停用，保留配置但不保留密钥', async () => {
    const paused = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { enabled: false } });
    assert.equal(paused.status, 200); assert.equal(paused.json.data.active, false); assert.equal(paused.json.data.enabled, false);
    assert.equal(row(db, "SELECT enabled FROM ai_models WHERE name = 'kaka-chat'").enabled, 0);
    assert.equal(runtimeConfigForClient(db).mode, 'demo');
    const resumed = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { enabled: true } });
    assert.equal(resumed.status, 200); assert.equal(resumed.json.data.active, true);
    assert.equal(row(db, "SELECT enabled FROM ai_models WHERE name = 'kaka-chat'").enabled, 1);
    const cleared = await call('/api/admin/ai-provider', { method: 'PUT', token: admin.token, body: { clear_key: true } });
    assert.equal(cleared.status, 200); assert.equal(cleared.json.data.configured, false); assert.equal(cleared.json.data.enabled, false); assert.equal(cleared.json.data.mode, 'demo');
    const stored = row(db, 'SELECT * FROM ai_providers WHERE provider = ?', ['deepseek']);
    assert.equal(stored.api_key_enc, null); assert.equal(stored.key_last4, null);
    assert.equal(publicProviderConfig(db).mode, 'demo'); assert.equal(runtimeConfigForClient(db).mode, 'demo');
    assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key = 'ai.mode'").value_json, '"demo"');
    assert.equal(row(db, "SELECT enabled FROM ai_models WHERE name = 'kaka-chat'").enabled, 0);
    // 默认 fixture 保持干净，确保后续的旧演示路径测试仍走 demo。
    ensureProvider(db);
  });
});
