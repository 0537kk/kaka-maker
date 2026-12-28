#!/usr/bin/env node
// 启动云端 API + 管理后台静态站（默认 127.0.0.1:8787）；已有健康实例时复用。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLOUD = path.join(ROOT, 'cloud-api');
const RUN = path.join(ROOT, '.run');
const PID_FILE = path.join(RUN, 'cloud.pid');
const LOG_FILE = path.join(RUN, 'cloud.log');
const PORT = Number(process.env.PORT || 8787);
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(RUN, { recursive: true });
const healthy = async () => { try { const r = await fetch(`${BASE}/api/health`); return r.ok; } catch { return false; } };
if (await healthy()) { console.log(`咔咔创客云端已在运行：${BASE}`); printInfo(); process.exit(0); }
if (!fs.existsSync(path.join(CLOUD, 'node_modules', 'fastify'))) { console.error('缺少云端依赖，请先执行：cd cloud-api && npm install'); process.exit(1); }
if (!fs.existsSync(path.join(ROOT, 'admin-web', 'dist', 'index.html'))) console.warn('提示：admin-web/dist 不存在，管理后台页面需先执行 cd admin-web && npm run build');
const out = fs.openSync(LOG_FILE, 'a');
const child = spawn(process.execPath, ['src/server.js'], { cwd: CLOUD, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' }, detached: true, stdio: ['ignore', out, out] });
child.unref();
fs.writeFileSync(PID_FILE, String(child.pid));
let ok = false;
for (let i = 0; i < 80 && !ok; i += 1) { await new Promise((r) => setTimeout(r, 200)); ok = await healthy(); }
if (!ok) { console.error(`云端启动失败，请查看日志：${LOG_FILE}`); try { process.kill(child.pid, 'SIGTERM'); } catch { /* ignore */ } process.exit(1); }
console.log(`咔咔创客云端已启动：pid=${child.pid} · ${BASE}`); printInfo();
function printInfo() {
  console.log(`管理后台（平台端）：${BASE}/admin（未登录会跳到 ${BASE}/login）`);
  console.log(`管理后台（机构端）：${BASE}/login  →  登录机构管理员后进入 /org`);
  console.log('复刻要求指定账号：平台超级管理员 13287210621 / ke123456（本地自建账号）');
  console.log('演示账号：平台管理员 13800000000 / kaka123456');
  console.log('          机构管理员 13800000001 / org123456（咔咔创客演示机构）');
  console.log('          机构管理员 13800000010 / org123456（滨江少年创客中心）');
  console.log('          老师 13800000002 / teacher123 · 学员 13800000003、13800000004 / student123');
  console.log('桌面端：cd desktop && npm start（开发）或打开 releases/mac-arm64/咔咔创客.app');
}
