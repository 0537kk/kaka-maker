import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';
// 供应商切换：真实模型仅用本机 mock 上游验证协议，不访问任何外部供应商。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openDb, row, rows } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { seedDatabase } from '../src/seed.js';
import { publicProviderConfig, runtimeConfigForClient, getActiveRuntime, discoverProviderModels, normalizeThinkingOptions } from '../src/ai-provider.js';
import { classifyModel, suggestModelMapping, catalogFromUpstreamResponse } from '../src/ai-provider-catalog.js';

const DS_KEY = 'sk-test-only-deepseek-NEVER-REAL-77aa';
const ARK_KEY = 'ark-test-only-doubao-NEVER-REAL-88bb';
process.env.KAKA_AI_ENC_KEY = 'kaka-multiprovider-unit-test-master-key-only';

const doubaoCatalog = [
  { id: 'doubao-embedding-text-240715', domain: 'Embedding', output_modalities: ['embedding'], created: 1730000000 },
  { id: 'doubao-tts-1.0', domain: 'Audio', output_modalities: ['audio'], created: 1730000000 },
  { id: 'doubao-seedream-4-0-250828', domain: 'Image', output_modalities: ['image'], created: 1756382400 },
  { id: 'other-seed-paint', domain: 'Image', output_modalities: ['image'], created: 1765000000 },
  { id: 'doubao-seedance-1-0-pro-250528', domain: 'Video', output_modalities: ['video'], created: 1748428800 },
  { id: 'doubao-seed-1-6-vision-250815', domain: 'VLM', output_modalities: ['text'], created: 1740000000 },
  { id: 'doubao-seed-1-6-250615', domain: 'LLM', output_modalities: ['text'], created: 1750000000 },
  { id: 'unrelated-chat', domain: 'LLM', output_modalities: ['text'], created: 1760000000 },
];

async function startUpstream() {
  const state = { requests: [], doubaoKey: ARK_KEY };
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
    state.requests.push({ method: req.method, path: req.url, auth: req.headers.authorization || '', body });
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const isArk = req.url.startsWith('/ark/v3/');
    const keyOk = req.headers.authorization === `Bearer ${isArk ? state.doubaoKey : DS_KEY}`;
    if (req.method === 'GET' && req.url === '/deepseek/models') {
      if (!keyOk) return send(401, { error: { message: `bad key ${req.headers.authorization}` } });
      return send(200, { data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] });
    }
    if (req.method === 'GET' && req.url === '/ark/v3/models') {
      if (!keyOk) return send(401, { error: { message: `bad key ${req.headers.authorization}` } });
      return send(200, { data: doubaoCatalog });
    }
    if (req.method === 'POST' && (req.url === '/ark/v3/chat/completions' || req.url === '/deepseek/chat/completions')) {
      if (!keyOk) return send(401, { error: { message: `bad key ${req.headers.authorization}` } });
      const expected = isArk ? 'doubao-seed-1-6-250615' : 'deepseek-chat';
      if (body?.model !== expected) return send(400, { error: { message: `unexpected upstream model ${body?.model}` } });
      return send(200, {
        id: `chatcmpl-${isArk ? 'ark' : 'ds'}`, object: 'chat.completion', created: 1767000000, model: body.model,
        choices: [{ index: 0, message: { role: 'assistant', content: isArk ? '来自模拟方舟豆包的真实协议响应' : '来自模拟 DeepSeek 的响应' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
      });
    }
    return send(404, { error: { message: 'not found' } });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { server, state, base: `http://127.0.0.1:${server.address().port}`, deepseekUrl: `http://127.0.0.1:${server.address().port}/deepseek`, arkUrl: `http://127.0.0.1:${server.address().port}/ark/v3` };
}

test('供应商模型发现、豆包接入与安全切换（纯 mock 上游）', async (t) => {
  const catalog = catalogFromUpstreamResponse({ data: doubaoCatalog });
  assert.deepEqual(catalog.map(m => [m.id, m.capability]), [
    ['doubao-embedding-text-240715', 'other'], ['doubao-tts-1.0', 'audio'], ['doubao-seedream-4-0-250828', 'image'],
    ['other-seed-paint', 'image'], ['doubao-seedance-1-0-pro-250528', 'video'], ['doubao-seed-1-6-vision-250815', 'chat'],
    ['doubao-seed-1-6-250615', 'chat'], ['unrelated-chat', 'chat'],
  ]);
  assert.deepEqual(suggestModelMapping(catalog, 'doubao'), {
    'kaka-chat': 'doubao-seed-1-6-250615', 'kaka-image': 'doubao-seedream-4-0-250828', 'kaka-video': 'doubao-seedance-1-0-pro-250528', 'kaka-voice': 'doubao-tts-1.0',
  });
  assert.deepEqual(suggestModelMapping([{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }], 'deepseek'), { 'kaka-chat': 'deepseek-chat', 'kaka-image': '', 'kaka-video': '', 'kaka-voice': '' });
  assert.equal(classifyModel({ id: 'gpt-image-1', output_modalities: ['image'] }), 'image');
  assert.equal(classifyModel({ id: 'doubao-embedding', output_modalities: ['embedding'] }), 'other');
  const cross = normalizeThinkingOptions({ model: 'kaka-chat', messages: [], thinking: { type: 'enabled' }, reasoning_effort: 'high' }, 'doubao-seed-1-6-250615', 'doubao');
  assert.deepEqual(cross, { model: 'doubao-seed-1-6-250615', messages: [] });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-provider-switch-'));
  const upstream = await startUpstream();
  const db = openDb(path.join(dir, 'unit.sqlite')); const cloudDir = path.join(dir, 'cloud');
  seedDatabase(db, cloudDir); grantSyntheticStudentConsents(db,null,['external_ai']); const app = await buildApp({ db, cloudDir }); const base = await app.listen({ port: 0, host: '127.0.0.1' });
  t.after(async () => { await app.close(); db.close(); upstream.server.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.KAKA_AI_ENC_KEY; });
  async function call(route, { method = 'GET', token, body } = {}) {
    const headers = {}; if (token) headers.Authorization = `Bearer ${token}`; if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, text, json };
  }
  async function login(account, password) { const r = await call('/api/auth/login', { method: 'POST', body: { account, password } }); assert.equal(r.status, 200); return r.json; }
  const admin = await login('13800000099', 'KakaDevOnlyFixture!2026'); const student = await login('13800000003', 'student123');
  const api = (route, method, body) => call(route, { method, token: admin.token, body });
  const usages = () => rows(db, 'SELECT * FROM usage_records ORDER BY id DESC');

  await t.test('默认 DeepSeek 选中，同时存在独立未配置的豆包；未知供应商与非法映射拒绝', async () => {
    const initial = await api('/api/admin/ai-provider');
    assert.equal(initial.status, 200); assert.equal(initial.json.data.provider, 'deepseek'); assert.equal(initial.json.data.selected_provider, 'deepseek');
    assert.deepEqual(initial.json.data.provider_options, [{ value: 'deepseek', label: 'DeepSeek' }, { value: 'doubao', label: '豆包' }]);
    const ark = initial.json.data.providers.find(p => p.provider === 'doubao');
    assert.ok(ark); assert.equal(ark.label, '豆包'); assert.equal(ark.base_url, 'https://ark.cn-beijing.volces.com/api/v3'); assert.equal(ark.key_configured, false); assert.equal(ark.active, false); assert.equal(ark.upstream_model, '');
    assert.equal(initial.text.includes('api_key_enc'), false);
    assert.equal((await api('/api/admin/ai-provider/discover', 'POST', { provider: 'unknown' })).status, 400);
    const badMap = await api('/api/admin/ai-provider', 'PUT', { provider: 'doubao', base_url: upstream.arkUrl, model_mapping: { 'kaka-chat': '../../bad' } });
    assert.equal(badMap.status, 400); assert.equal(badMap.json.error.code, 'invalid_model_mapping');
  });

  await t.test('输入 Key 自动发现豆包模型、按元数据分类并建议四类映射；不落库不记录 Key', async () => {
    const before = upstream.state.requests.length;
    const d = await api('/api/admin/ai-provider/discover', 'POST', { provider: 'doubao', base_url: upstream.arkUrl, api_key: ARK_KEY });
    assert.equal(d.status, 200, d.text); assert.equal(d.json.data.ok, true); assert.equal(d.json.data.key_source, 'request');
    assert.deepEqual(d.json.data.model_mapping, { 'kaka-chat': 'doubao-seed-1-6-250615', 'kaka-image': 'doubao-seedream-4-0-250828', 'kaka-video': 'doubao-seedance-1-0-pro-250528', 'kaka-voice': 'doubao-tts-1.0' });
    assert.equal(d.json.data.model_catalog.find(m => m.id === 'doubao-seedream-4-0-250828').capability, 'image');
    assert.equal(d.text.includes(ARK_KEY), false);
    assert.equal(upstream.state.requests.length, before + 1); assert.equal(upstream.state.requests.at(-1).path, '/ark/v3/models'); assert.equal(upstream.state.requests.at(-1).auth, `Bearer ${ARK_KEY}`);
    const saved = row(db, "SELECT * FROM ai_providers WHERE provider='doubao'");
    assert.equal(saved.api_key_enc, null); assert.equal(saved.last_test_status, null); assert.equal(saved.available_models_json, '[]'); assert.equal(saved.upstream_model, '');
    assert.equal(row(db, "SELECT provider FROM ai_models WHERE name='kaka-chat'").provider, 'deepseek');
  });

  await t.test('错误 Key 只返回脱敏失败，不落库；空 Key 仅复用同地址已存 Key', async () => {
    upstream.state.doubaoKey = 'ark-other-valid-secret-9911';
    try {
      const bad = await api('/api/admin/ai-provider/discover', 'POST', { provider: 'doubao', base_url: upstream.arkUrl, api_key: ARK_KEY });
      assert.equal(bad.status, 200); assert.equal(bad.json.data.ok, false); assert.equal(bad.text.includes(ARK_KEY), false); assert.equal(bad.text.includes('ark-other-valid-secret'), false);
    } finally { upstream.state.doubaoKey = ARK_KEY; }
    const before = upstream.state.requests.length;
    const missing = await api('/api/admin/ai-provider/discover', 'POST', { provider: 'doubao', base_url: upstream.arkUrl });
    assert.equal(missing.status, 400); assert.equal(missing.json.error.code, 'api_key_required'); assert.equal(upstream.state.requests.length, before);
  });

  await t.test('DeepSeek 独立保存 Key、发现目录、启用真实模式，原字段兼容', async () => {
    const d = await discoverProviderModels(db, { provider: 'deepseek', base_url: upstream.deepseekUrl, api_key: DS_KEY });
    assert.equal(d.ok, true); assert.deepEqual(d.model_mapping, { 'kaka-chat': 'deepseek-chat', 'kaka-image': '', 'kaka-video': '', 'kaka-voice': '' });
    const saved = await api('/api/admin/ai-provider', 'PUT', { provider: 'deepseek', base_url: upstream.deepseekUrl, upstream_model: 'deepseek-chat', api_key: DS_KEY, enabled: true, allow_demo_fallback: false });
    assert.equal(saved.status, 200, saved.text); assert.equal(saved.json.data.provider, 'deepseek'); assert.equal(saved.json.data.active, true); assert.equal(saved.text.includes(DS_KEY), false);
    const ds = row(db, "SELECT * FROM ai_providers WHERE provider='deepseek'"); assert.ok(ds.api_key_enc.startsWith('v1:')); assert.equal(ds.api_key_enc.includes(DS_KEY), false);
    for (const n of ['kaka-chat', 'kaka-image', 'kaka-video', 'kaka-voice']) { const m = row(db, 'SELECT * FROM ai_models WHERE name=?', [n]); assert.equal(m.provider, 'deepseek'); assert.equal(m.base_url, upstream.deepseekUrl); }
    assert.equal(row(db, "SELECT upstream_model FROM ai_models WHERE name='kaka-image'").upstream_model, null);
    const code=row(db, "SELECT * FROM ai_models WHERE name='kaka-code'"); assert.equal(code.provider,'deepseek'); assert.equal(code.enabled,0); assert.equal(code.upstream_model,null); assert.equal(code.modality,'code'); assert.equal(code.id,2);
    const before = upstream.state.requests.length;
    const reused = await api('/api/admin/ai-provider/discover', 'POST', { provider: 'deepseek', base_url: upstream.deepseekUrl });
    assert.equal(reused.status, 200); assert.equal(reused.json.data.ok, true); assert.equal(reused.json.data.key_source, 'saved'); assert.equal(upstream.state.requests.at(-1).path, '/deepseek/models');
    const wrongBase = await api('/api/admin/ai-provider/discover', 'POST', { provider: 'deepseek', base_url: upstream.arkUrl });
    assert.equal(wrongBase.status, 400); assert.equal(wrongBase.json.error.code, 'api_key_required'); assert.equal(upstream.state.requests.length, before + 1);
    assert.equal(runtimeConfigForClient(db).mode, 'deepseek');
  });

  await t.test('保存豆包为当前供应商：Key 独立加密、四槽模型同步、仅对话模型进入运行时', async () => {
    const mapping = { 'kaka-chat': 'doubao-seed-1-6-250615', 'kaka-image': 'doubao-seedream-4-0-250828', 'kaka-video': 'doubao-seedance-1-0-pro-250528', 'kaka-voice': 'doubao-tts-1.0' };
    const saved = await api('/api/admin/ai-provider', 'PUT', { provider: 'doubao', base_url: upstream.arkUrl, default_model: 'kaka-chat', api_key: ARK_KEY, enabled: true, allow_demo_fallback: false, model_catalog: catalog, model_mapping: mapping });
    assert.equal(saved.status, 200, saved.text); assert.equal(saved.json.data.provider, 'doubao'); assert.equal(saved.json.data.label, '豆包'); assert.equal(saved.json.data.active, true); assert.equal(saved.json.data.mode, 'doubao');
    assert.equal(saved.json.data.upstream_model, 'doubao-seed-1-6-250615'); assert.deepEqual(saved.json.data.model_mapping, mapping);
    assert.equal(saved.text.includes(ARK_KEY), false); assert.equal(saved.text.includes('api_key_enc'), false); assert.equal(JSON.stringify(saved.json).includes(DS_KEY), false);
    assert.equal(saved.json.data.providers.find(p => p.provider === 'deepseek').key_configured, true);
    const ark = row(db, "SELECT * FROM ai_providers WHERE provider='doubao'"); assert.ok(ark.api_key_enc.startsWith('v1:')); assert.equal(ark.api_key_enc.includes(ARK_KEY), false);
    for (const [name, upstreamModel] of Object.entries(mapping)) { const m = row(db, 'SELECT * FROM ai_models WHERE name=?', [name]); assert.equal(m.provider, 'doubao'); assert.equal(m.base_url, upstream.arkUrl); assert.equal(m.upstream_model, upstreamModel); }
    const chat = row(db, "SELECT * FROM ai_models WHERE name='kaka-chat'"); assert.equal(chat.enabled, 1); assert.equal(chat.input_price, 1); assert.equal(chat.output_price, 2); assert.equal(chat.modality, 'chat');
    const code=row(db, "SELECT * FROM ai_models WHERE name='kaka-code'"); assert.equal(code.provider,'deepseek'); assert.equal(code.enabled,0); assert.equal(code.upstream_model,null); assert.equal(code.modality,'code'); assert.equal(code.id,2);
    assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key='ai.mode'").value_json, '"doubao"'); assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key='ai.provider'").value_json, '"doubao"');
    const cfg = runtimeConfigForClient(db); assert.equal(cfg.mode, 'doubao'); assert.equal(cfg.provider, 'doubao'); assert.equal(cfg.provider_label, '豆包'); assert.deepEqual(cfg.models.map(m => m.id), ['kaka-chat']);
    assert.equal(cfg.models[0].upstream_model, mapping['kaka-chat']); assert.equal(cfg.models[0].supports_thinking, false); assert.deepEqual(cfg.models[0].reasoning_efforts, []); assert.equal(JSON.stringify(cfg).includes(ARK_KEY), false);
    const rt = getActiveRuntime(db); assert.equal(rt.provider, 'doubao'); assert.equal(rt.label, '豆包'); assert.equal(rt.apiKey, ARK_KEY); assert.equal(rt.upstreamModel, mapping['kaka-chat']); assert.equal(rt.models.length, 1);
    const health = await call('/api/health'); assert.equal(health.json.ai_mode, 'doubao');
    const config = await call('/api/org/ai/runtime-config', { token: student.token }); assert.equal(config.json.data.mode, 'doubao'); assert.equal(config.text.includes(ARK_KEY), false); assert.equal(config.text.includes(upstream.arkUrl), false);
  });

  await t.test('Hermes 用豆包实际模型名走方舟代理：剥离 DeepSeek 思考字段、按豆包 source 记 2 积分', async () => {
    const before = rows(db, 'SELECT balance_points FROM orgs WHERE id=?', [student.user.org_id])[0].balance_points;
    const count = usages().length;
    const reply = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { model: 'doubao-seed-1-6-250615', messages: [{ role: 'user', content: '豆包测试' }], stream: false, max_tokens: 123, thinking: { type: 'enabled' }, reasoning_effort: 'high' } });
    assert.equal(reply.status, 200, reply.text); assert.equal(reply.json.choices[0].message.content, '来自模拟方舟豆包的真实协议响应');
    const sent = upstream.state.requests.at(-1); assert.equal(sent.path, '/ark/v3/chat/completions'); assert.equal(sent.auth, `Bearer ${ARK_KEY}`); assert.equal(sent.body.model, 'doubao-seed-1-6-250615'); assert.equal(sent.body.max_tokens, 123);
    assert.equal('thinking' in sent.body, false); assert.equal('reasoning_effort' in sent.body, false); assert.equal(reply.json.kaka_usage.points, 2);
    const log = usages()[0]; assert.equal(log.source, 'doubao'); assert.equal(log.model, 'kaka-chat'); assert.equal(log.points, 2); assert.equal(log.input_tokens, 1000); assert.equal(log.output_tokens, 500);
    const detail = JSON.parse(log.detail); assert.equal(detail.real_provider, 'doubao'); assert.equal(detail.provider_label, '豆包'); assert.equal(detail.upstream_model, 'doubao-seed-1-6-250615'); assert.ok(detail.cost_basis.includes('豆包'));
    assert.equal(Number(rows(db, 'SELECT balance_points FROM orgs WHERE id=?', [student.user.org_id])[0].balance_points), Number(before) - 2); assert.equal(usages().length, count + 1);
    const direct = await call('/api/org/ai/chat', { method: 'POST', token: student.token, body: { model: 'kaka-chat', messages: [{ role: 'user', content: '直接接口' }] } });
    assert.equal(direct.status, 200, direct.text); assert.equal(direct.json.data.real_provider, 'doubao'); assert.equal(direct.json.data.model, 'kaka-chat'); assert.equal(usages()[0].source, 'doubao');
    const alias = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { model: 'kaka-chat', messages: [{ role: 'user', content: '别名' }], stream: false } });
    assert.equal(alias.status, 200, alias.text); assert.equal(upstream.state.requests.at(-1).body.model, 'doubao-seed-1-6-250615');
  });

  await t.test('切回 DeepSeek 恢复原 Key、地址与模型映射；豆包配置保留但不再生效', async () => {
    const back = await api('/api/admin/ai-provider', 'PUT', { provider: 'deepseek', enabled: true });
    assert.equal(back.status, 200, back.text); assert.equal(back.json.data.provider, 'deepseek'); assert.equal(back.json.data.active, true); assert.equal(back.json.data.mode, 'deepseek'); assert.equal(back.json.data.upstream_model, 'deepseek-chat');
    const ds = await api('/api/admin/ai-provider'); const ark = ds.json.data.providers.find(p => p.provider === 'doubao');
    assert.equal(ark.key_configured, true); assert.equal(ark.upstream_model, 'doubao-seed-1-6-250615'); assert.deepEqual(ark.model_mapping, { 'kaka-chat': 'doubao-seed-1-6-250615', 'kaka-image': 'doubao-seedream-4-0-250828', 'kaka-video': 'doubao-seedance-1-0-pro-250528', 'kaka-voice': 'doubao-tts-1.0' });
    assert.equal(ds.text.includes(DS_KEY), false); assert.equal(ds.text.includes(ARK_KEY), false);
    for (const [name, upstreamModel] of Object.entries({ 'kaka-chat': 'deepseek-chat', 'kaka-image': '', 'kaka-video': '', 'kaka-voice': '' })) { const m = row(db, 'SELECT * FROM ai_models WHERE name=?', [name]); assert.equal(m.provider, 'deepseek'); assert.equal(m.base_url, upstream.deepseekUrl); assert.equal(m.upstream_model || '', upstreamModel); }
    assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key='ai.mode'").value_json, '"deepseek"'); assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key='ai.provider'").value_json, '"deepseek"');
    assert.equal(runtimeConfigForClient(db).mode, 'deepseek'); assert.equal(getActiveRuntime(db).apiKey, DS_KEY); assert.equal(getActiveRuntime(db).upstreamModel, 'deepseek-chat');
    const reply = await call('/api/org/ai/hermes/v1/chat/completions', { method: 'POST', token: student.token, body: { model: 'deepseek-chat', messages: [{ role: 'user', content: '切回' }], stream: false } });
    assert.equal(reply.status, 200, reply.text); assert.equal(upstream.state.requests.at(-1).path, '/deepseek/chat/completions'); assert.equal(usages()[0].source, 'deepseek');
  });
});
