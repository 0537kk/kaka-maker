// 咔咔本机离线引擎单元验收：品牌元数据、stdio 事件协议、模板生成与改背景。
// 运行：cd desktop && npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = path.resolve(HERE, '../../engine/kaka/kaka_engine.py');
const brand = JSON.parse(fs.readFileSync(path.resolve(HERE, '../brand.json'), 'utf8'));
const PY = process.env.KAKA_PYTHON || 'python3';
const run = (args) => spawnSync(PY, [ENGINE, ...args], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8', KAKA_BRAND: '咔咔创客' } });
const chat = (instruction, projectDir) => {
  const r = spawnSync(PY, [ENGINE, '--stdio'], { input: JSON.stringify({ cmd: 'chat', task_id: 'unit-1', instruction, project_dir: projectDir }) + '\n', encoding: 'utf8', timeout: 20000, env: { ...process.env, PYTHONIOENCODING: 'utf-8', KAKA_BRAND: '咔咔创客' } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return { type: 'raw', raw: line }; } });
};

test('引擎版本与品牌状态', () => {
  const ver = run(['--version']);
  assert.equal(ver.status, 0, ver.stderr);
  assert.match(ver.stdout, /0\.18\.21-kaka\.2/);
  const st = run(['--status']);
  assert.equal(st.status, 0, st.stderr);
  const info = JSON.parse(st.stdout);
  assert.equal(info.brand, '咔咔创客');
  assert.equal(info.persona, brand.persona);
  assert.equal(info.share_site, false);
  assert.deepEqual(info.templates.sort(), ['cat', 'catch', 'fireworks', 'home', 'paint', 'snake', 'snow']);
  assert.ok(info.soul_lines >= 100);
  assert.ok(info.soul_first_line.startsWith(`你叫${brand.persona}，`));
});

test('本地对话与桌面助手同名，询问身份不会创建作品', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-persona-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const events = chat('你是谁？', dir);
  assert.equal(events[0].persona, brand.persona);
  assert.ok(events.find(e => e.type === 'done').reply.includes(`我是${brand.persona}`));
  assert.deepEqual(fs.readdirSync(dir), []);
  const local = spawnSync(PY, ['-c', `
import hermes_local_model as model
print(model.choose([{"role": "user", "content": "你叫什么名字？"}],
                   {"tools": [{"function": {"name": "write_file"}}]})["text"])
`], {cwd: path.dirname(ENGINE), encoding:'utf8', env:{...process.env, PYTHONIOENCODING:'utf-8'}});
  assert.equal(local.status, 0, local.stderr);
  assert.ok(local.stdout.includes(`我是${brand.persona}`));
});

test('stdio 对话生成贪吃蛇并真实写入项目目录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-engine-unit-'));
  try {
    const events = chat('做一个贪吃蛇大冒险游戏，名字叫「单元测试小蛇」', dir);
    assert.equal(events[0].type, 'ready');
    assert.ok(events.some((e) => e.type === 'status'));
    const fileEvt = events.find((e) => e.type === 'file');
    assert.equal(fileEvt.path, 'index.html');
    assert.ok(events.some((e) => e.type === 'chunk'));
    const done = events.find((e) => e.type === 'done');
    assert.ok(done.reply.includes('小蛇'));
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.match(html, /单元测试小蛇/);
    assert.match(html, /<canvas id="game" width="600" height="600">/);
    assert.match(html, /最高分/);
    assert.match(html, /<script>/);
    assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('.kaka-tmp')).length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('已有项目按指令更换背景色（只改主题，不覆盖作品）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-engine-bg-'));
  try {
    chat('做一个接星星的小游戏，名字叫「单元测试接星星」', dir);
    const before = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    const events = chat('把背景换成蓝色，想要清新的感觉', dir);
    const done = events.find((e) => e.type === 'done');
    assert.ok(done && done.reply);
    const after = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.notEqual(after, before);
    assert.match(after, /--bg:\s*#0f2350/i);
    assert.match(after, /单元测试接星星/);
    assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('.kaka-tmp')).length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('空指令给出引导回复且不写文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-engine-empty-'));
  try {
    const events = chat('', dir);
    const done = events.find((e) => e.type === 'done');
    assert.ok(done && done.reply.length > 0);
    assert.equal(events.filter((e) => e.type === 'chunk').map((e) => e.text).join(''), done.reply);
    assert.equal(fs.existsSync(path.join(dir, 'index.html')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
