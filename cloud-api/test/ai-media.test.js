import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';
// 四个模型行各自真实接入：图片同步、视频异步预扣/退款、SeedAudio 同步；只用本地模拟上游。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openDb, row, rows } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { seedDatabase } from '../src/seed.js';

const ARK_KEY = 'ark-test-only-media-NEVER-REAL-91cc';
process.env.KAKA_AI_ENC_KEY = 'kaka-media-binding-unit-test-master-key-only';
const catalog = [
  { id: 'doubao-seed-1-6-250615', domain: 'LLM', output_modalities: ['text'] },
  { id: 'doubao-seedream-4-0-250828', domain: 'Image', output_modalities: ['image'] },
  { id: 'doubao-seedance-1-0-pro-250528', domain: 'Video', output_modalities: ['video'] },
  { id: 'doubao-tts-1.0', domain: 'Audio', output_modalities: ['audio'] },
];
const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]).toString('base64');
const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]).toString('base64');
const MP3_B64 = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00kaka-test-audio').toString('base64');

async function startArk() {
  const state = { requests: [], polls: 0 };
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
    state.requests.push({ method: req.method, path: req.url, auth: req.headers.authorization || '', body });
    const send = (status, payload) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload)); };
    if (req.headers.authorization !== `Bearer ${ARK_KEY}`) return send(401, { error: { message: `bad key ${req.headers.authorization}` } });
    if (req.method === 'GET' && req.url === '/ark/v3/models') return send(200, { data: catalog });
    if (req.method === 'POST' && req.url === '/ark/v3/images/generations') {
      if (body?.model !== 'doubao-seedream-4-0-250828') return send(400, { error: { message: `unexpected image model ${body?.model}` } });
      if (String(body.prompt).includes('FAIL_IMAGE')) return send(503, { error: { message: `upstream unavailable ${ARK_KEY}` } });
      if (String(body.prompt).includes('JPEG_IMAGE')) return send(200, { data: [{ b64_json: JPEG_B64 }], usage: { generated_images: 1 } });
      return send(200, { data: [{ b64_json: PNG_B64 }], usage: { generated_images: 1 } });
    }
    if (req.method === 'POST' && req.url === '/ark/v3/contents/generations/tasks') {
      if (body?.model !== 'doubao-seedance-1-0-pro-250528') return send(400, { error: { message: `unexpected video model ${body?.model}` } });
      if (body?.content?.[0]?.type !== 'text') return send(400, { error: { message: 'missing content' } });
      return send(200, { id: String(body?.content?.[0]?.text).includes('FAIL_VIDEO') ? 'task-fail' : 'task-ok' });
    }
    if (req.method === 'GET' && req.url === '/ark/v3/contents/generations/tasks/task-fail') {
      return send(200, { id: 'task-fail', status: 'failed', error: { code: 'VideoFailed', message: 'mock failed' } });
    }
    if (req.method === 'GET' && req.url === '/ark/v3/contents/generations/tasks/task-ok') {
      state.polls += 1;
      if (state.polls === 1) return send(200, { id: 'task-ok', status: 'running' });
      return send(200, { id: 'task-ok', status: 'succeeded', content: { video_url: 'https://example.test/kaka-result.mp4' }, usage: { completion_tokens: 321 } });
    }
    if (req.method === 'POST' && req.url === '/ark/v3/contents/generations') {
      if (body?.model !== 'doubao-tts-1.0') return send(400, { error: { message: `unexpected audio model ${body?.model}` } });
      return send(200, { content: { audios: [{ url: `data:audio/mpeg;base64,${MP3_B64}` }] }, usage: { duration_ms: 1000 } });
    }
    return send(404, { error: { message: 'not found' } });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { server, state, base: `http://127.0.0.1:${server.address().port}/ark/v3` };
}

test('kaka 四个模型行分别绑定真实供应商；图片、视频、音频调用、计费与失败退款（模拟上游）', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-media-binding-'));
  const ark = await startArk();
  const db = openDb(path.join(dir, 'unit.sqlite')); const cloudDir = path.join(dir, 'cloud');
  seedDatabase(db, cloudDir); grantSyntheticStudentConsents(db,null,['external_ai']); const app = await buildApp({ db, cloudDir }); const base = await app.listen({ port: 0, host: '127.0.0.1' });
  t.after(async () => { await app.close(); db.close(); ark.server.close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.KAKA_AI_ENC_KEY; });
  async function call(route, { method = 'GET', token, body } = {}) {
    const headers = {}; if (token) headers.Authorization = `Bearer ${token}`; if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, text, json };
  }
  async function login(account, password) { const r = await call('/api/auth/login', { method: 'POST', body: { account, password } }); assert.equal(r.status, 200, r.text); return r.json; }
  const admin = await login('13800000099', 'KakaDevOnlyFixture!2026'); const teacher = await login('13800000002', 'teacher123');
  const asAdmin = (route, method, body) => call(route, { method, token: admin.token, body });
  const asTeacher = (route, method, body) => call(route, { method, token: teacher.token, body });
  const balance = () => Number(row(db, 'SELECT balance_points FROM orgs WHERE id = 1').balance_points);
  const usages = () => rows(db, 'SELECT * FROM usage_records ORDER BY id DESC');
  const idFor = (name) => row(db, 'SELECT id FROM ai_models WHERE name = ?', [name]).id;

  await t.test('kaka-chat/image/video/voice 行有独立 integration 配置；豆包一次识别后补全尚未映射的同行，不碰 DeepSeek Chat', async () => {
    const beforeChat = row(db, "SELECT * FROM ai_models WHERE name = 'kaka-chat'");
    assert.equal(beforeChat.provider, 'deepseek');
    const beforeCount = usages().length;
    const discovered = await asAdmin('/api/admin/ai-provider/discover', 'POST', { provider: 'doubao', base_url: ark.base, api_key: ARK_KEY });
    assert.equal(discovered.status, 200, discovered.text);
    assert.deepEqual(discovered.json.data.model_mapping, { 'kaka-chat': 'doubao-seed-1-6-250615', 'kaka-image': 'doubao-seedream-4-0-250828', 'kaka-video': 'doubao-seedance-1-0-pro-250528', 'kaka-voice': 'doubao-tts-1.0' });
    assert.equal(usages().length, beforeCount);
    const img = await asAdmin(`/api/admin/ai-models/${idFor('kaka-image')}/integration`, 'PUT', { provider: 'doubao', base_url: ark.base, api_key: ARK_KEY, upstream_model: 'doubao-seedream-4-0-250828', enabled: true, auto_fill: true, model_catalog: discovered.json.data.model_catalog });
    assert.equal(img.status, 200, img.text);
    assert.deepEqual(img.json.data.auto_filled.map(x => x.name).sort(), ['kaka-video', 'kaka-voice']);
    assert.equal(img.json.data.model.provider, 'doubao'); assert.equal(img.json.data.model.upstream_model, 'doubao-seedream-4-0-250828');
    assert.equal(Object.values(img.json.data.model).includes(ARK_KEY), false); assert.equal(img.text.includes('api_key_enc'), false);
    assert.equal(row(db, "SELECT provider FROM ai_models WHERE name = 'kaka-chat'").provider, 'deepseek');
    for (const [name, provider, upstream] of [['kaka-image', 'doubao', 'doubao-seedream-4-0-250828'], ['kaka-video', 'doubao', 'doubao-seedance-1-0-pro-250528'], ['kaka-voice', 'doubao', 'doubao-tts-1.0']]) {
      const m = row(db, 'SELECT * FROM ai_models WHERE name = ?', [name]); assert.equal(m.provider, provider); assert.equal(m.upstream_model, upstream); assert.equal(m.enabled, 1); assert.equal(m.base_url, ark.base);
    }
    const p = row(db, "SELECT * FROM ai_providers WHERE provider = 'doubao'"); assert.ok(p.api_key_enc && p.api_key_enc !== ARK_KEY); assert.equal(p.key_last4, ARK_KEY.slice(-4));
    assert.equal(row(db, "SELECT value_json FROM platform_settings WHERE key = 'ai.provider'"), undefined);
    // 已选定的媒体行不会被另一次 auto_fill 覆盖，手动仍可独立修改。
    const chosen = await asAdmin(`/api/admin/ai-models/${idFor('kaka-image')}/integration`, 'PUT', { provider: 'doubao', base_url: ark.base, upstream_model: 'other-seedream-custom', enabled: true, auto_fill: false });
    assert.equal(chosen.status, 200, chosen.text); assert.equal(row(db, 'SELECT upstream_model FROM ai_models WHERE name = ?', ['kaka-image']).upstream_model, 'other-seedream-custom');
    const restore = await asAdmin(`/api/admin/ai-models/${idFor('kaka-image')}/integration`, 'PUT', { provider: 'doubao', base_url: ark.base, upstream_model: 'doubao-seedream-4-0-250828', enabled: true });
    assert.equal(restore.status, 200, restore.text);
    const bad = await asAdmin(`/api/admin/ai-models/${idFor('kaka-image')}/integration`, 'PUT', { provider: 'deepseek', enabled: true });
    assert.equal(bad.status, 400); assert.equal(bad.json.error.code, 'unsupported_provider_modality');
    const noModel = await asAdmin(`/api/admin/ai-models/${idFor('kaka-video')}/integration`, 'PUT', { provider: 'doubao', upstream_model: '', enabled: true });
    assert.equal(noModel.status, 400); assert.equal(noModel.json.error.code, 'model_required');
  });

  await t.test('kaka-image 真正 POST /images/generations，成功按次 8 分，返回的 PNG 数据与账本一致', async () => {
    const b0 = balance(); const u0 = usages().length; const r0 = ark.state.requests.length;
    const r = await asTeacher('/api/org/ai/image-generate', 'POST', { prompt: '橘猫宇航员', model: 'kaka-image' });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.data.url, `data:image/png;base64,${PNG_B64}`); assert.equal(r.json.data.points, 8); assert.equal(r.json.data.provider, 'doubao'); assert.equal(r.json.data.provider_label, '豆包'); assert.equal(r.json.data.upstream_model, 'doubao-seedream-4-0-250828'); assert.equal(r.json.data.demo_notice, null); assert.equal(r.json.data.balance_points, b0 - 8); assert.equal(balance(), b0 - 8); assert.equal(usages().length, u0 + 1);
    const req = ark.state.requests[r0]; assert.equal(req.path, '/ark/v3/images/generations'); assert.equal(req.auth, `Bearer ${ARK_KEY}`); assert.deepEqual(req.body, { model: 'doubao-seedream-4-0-250828', prompt: '橘猫宇航员', response_format: 'b64_json', sequential_image_generation: 'disabled', watermark: false });
    const u = usages()[0]; assert.equal(u.model, 'kaka-image'); assert.equal(u.modality, 'image'); assert.equal(u.points, 8); assert.equal(u.source, 'doubao'); assert.equal(u.org_id, 1); const d = JSON.parse(u.detail); assert.equal(d.upstream_model, 'doubao-seedream-4-0-250828'); assert.equal(d.provider_label, '豆包'); assert.match(d.cost_basis, /豆包/);
  });

  await t.test('图片上游失败不扣积分且错误不回显 Key；不存在的占位/错误能力被拒绝', async () => {
    const b0 = balance(); const u0 = usages().length; const r0 = ark.state.requests.length;
    const r = await asTeacher('/api/org/ai/image-generate', 'POST', { prompt: 'FAIL_IMAGE', model: 'kaka-image' });
    assert.equal(r.status, 502); assert.equal(r.text.includes(ARK_KEY), false); assert.equal(r.json.error.code, 'upstream_error'); assert.equal(balance(), b0); assert.equal(usages().length, u0);
    const req = ark.state.requests[r0]; assert.equal(req.body.model, 'doubao-seedream-4-0-250828');
    const empty = await asTeacher('/api/org/ai/image-generate', 'POST', { prompt: '  ', model: 'kaka-image' }); assert.equal(empty.status, 400); assert.equal(balance(), b0);
    const wrongKind = await asTeacher('/api/org/ai/video-generate', 'POST', { prompt: 'x', model: 'kaka-image' }); assert.equal(wrongKind.status, 400); assert.equal(balance(), b0);
  });

  await t.test('Seedream 返回 JPEG 的 b64_json 时按真实魔数标记 image/jpeg，不误标成 PNG', async () => {
    const r0 = ark.state.requests.length;
    const r = await asTeacher('/api/org/ai/image-generate', 'POST', { prompt: 'JPEG_IMAGE 清晨的向日葵', model: 'kaka-image' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data.url, `data:image/jpeg;base64,${JPEG_B64}`);
    assert.equal(ark.state.requests[r0].body.model, 'doubao-seedream-4-0-250828');
    assert.equal(usages()[0].model, 'kaka-image');
  });

  await t.test('kaka-video POST 创建异步任务并预扣 50，轮询只查不重复扣，成功后返回成片 URL', async () => {
    const b0 = balance(); const u0 = usages().length; const r0 = ark.state.requests.length;
    const created = await asTeacher('/api/org/ai/video-generate', 'POST', { prompt: '海浪灯塔', model: 'kaka-video' });
    assert.equal(created.status, 200, created.text); assert.equal(created.json.data.status, 'queued'); assert.equal(created.json.data.points, 50); assert.equal(created.json.data.balance_points, b0 - 50); assert.equal(balance(), b0 - 50); assert.equal(usages().length, u0 + 1); assert.ok(created.json.data.task_id > 0);
    const creq = ark.state.requests[r0]; assert.equal(creq.method, 'POST'); assert.equal(creq.path, '/ark/v3/contents/generations/tasks'); assert.deepEqual(creq.body, { model: 'doubao-seedance-1-0-pro-250528', content: [{ type: 'text', text: '海浪灯塔' }] });
    let u = usages()[0]; assert.equal(u.model, 'kaka-video'); assert.equal(u.modality, 'video'); assert.equal(u.points, 50); assert.equal(u.source, 'doubao');
    const taskId = created.json.data.task_id;
    const running = await asTeacher(`/api/org/ai/video-generate/${taskId}`);
    assert.equal(running.status, 200, running.text); assert.equal(running.json.data.status, 'running'); assert.equal(running.json.data.points, 50); assert.equal(balance(), b0 - 50); assert.equal(usages().length, u0 + 1);
    const done = await asTeacher(`/api/org/ai/video-generate/${taskId}`);
    assert.equal(done.status, 200, done.text); assert.equal(done.json.data.status, 'succeeded'); assert.equal(done.json.data.url, 'https://example.test/kaka-result.mp4'); assert.equal(done.json.data.upstream_model, 'doubao-seedance-1-0-pro-250528'); assert.equal(done.json.data.provider_label, '豆包'); assert.equal(balance(), b0 - 50); assert.equal(usages().length, u0 + 1);
    const getReq = ark.state.requests.at(-1); assert.equal(getReq.method, 'GET'); assert.equal(getReq.path, '/ark/v3/contents/generations/tasks/task-ok');
  });

  await t.test('异步视频 failed：仅退一次 50 分，usage 标记 points=0/refunded，重复查询不重复退款', async () => {
    const b0 = balance(); const u0 = usages().length;
    const created = await asTeacher('/api/org/ai/video-generate', 'POST', { prompt: 'FAIL_VIDEO', model: 'kaka-video' });
    assert.equal(created.status, 200, created.text); assert.equal(balance(), b0 - 50); assert.equal(usages().length, u0 + 1);
    const failed = await asTeacher(`/api/org/ai/video-generate/${created.json.data.task_id}`);
    assert.equal(failed.status, 200, failed.text); assert.equal(failed.json.data.status, 'failed'); assert.equal(failed.json.data.refunded, true); assert.equal(failed.json.data.points, 0); assert.equal(failed.json.data.balance_points, b0); assert.equal(balance(), b0);
    const u = usages()[0]; assert.equal(u.points, 0); const d = JSON.parse(u.detail); assert.equal(d.refunded, true); assert.equal(d.refund_points, 50); assert.equal(d.refund_reason, 'failed');
    const again = await asTeacher(`/api/org/ai/video-generate/${created.json.data.task_id}`); assert.equal(again.status, 200); assert.equal(again.json.data.refunded, true); assert.equal(balance(), b0); assert.equal(usages().length, u0 + 1);
    assert.equal(rows(db, "SELECT * FROM point_ledger WHERE kind = 'ai_usage_refund'").length, 1);
  });

  await t.test('kaka-voice POST /contents/generations 真实文生音频，按次 4 分，返回可保存音频 URL', async () => {
    const b0 = balance(); const u0 = usages().length; const r0 = ark.state.requests.length;
    const r = await asTeacher('/api/org/ai/audio-generate', 'POST', { prompt: '欢迎来到我的创作空间', model: 'kaka-voice' });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.data.url, `data:audio/mpeg;base64,${MP3_B64}`); assert.equal(r.json.data.points, 4); assert.equal(r.json.data.balance_points, b0 - 4); assert.equal(r.json.data.provider_label, '豆包'); assert.equal(r.json.data.upstream_model, 'doubao-tts-1.0'); assert.equal(balance(), b0 - 4); assert.equal(usages().length, u0 + 1);
    const req = ark.state.requests[r0]; assert.equal(req.path, '/ark/v3/contents/generations'); assert.deepEqual(req.body, { model: 'doubao-tts-1.0', content: [{ type: 'text', text: '欢迎来到我的创作空间' }] });
    const u = usages()[0]; assert.equal(u.model, 'kaka-voice'); assert.equal(u.modality, 'audio'); assert.equal(u.points, 4); assert.equal(u.source, 'doubao');
  });
});
