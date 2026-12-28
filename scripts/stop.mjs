#!/usr/bin/env node
// 停止由 scripts/start.mjs 启动的云端 API（只处理本项目 .run/cloud.pid）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pidFile = path.join(ROOT, '.run', 'cloud.pid');
if (!fs.existsSync(pidFile)) { console.log('未找到 .run/cloud.pid（云端可能未通过 scripts/start.mjs 启动）'); process.exit(0); }
const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
try { process.kill(pid, 'SIGTERM'); console.log(`已发送停止信号：pid=${pid}`); } catch (e) { console.log(`进程 ${pid} 不存在或已退出（${e.code || e.message}）`); }
fs.rmSync(pidFile, { force: true });
