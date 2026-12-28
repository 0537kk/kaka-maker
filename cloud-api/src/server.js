// 启动入口：node src/server.js（首次启动自动写入演示种子数据）
import { buildApp, VERSION } from './app.js';
import { openDb, row, DATA_DIR, CLOUD_DIR } from './db.js';
import { seedDatabase } from './seed.js';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';

const db = openDb();
let seeded = false;
if (Number(row(db, 'SELECT COUNT(*) AS n FROM users').n) === 0) {
  const res = seedDatabase(db, CLOUD_DIR);
  seeded = res.seeded;
  if (seeded) {
    console.log('[kaka-cloud] 首次启动：已写入演示数据。演示账号：');
    for (const a of res.accounts) console.log(`   ${a.role}  ${a.phone} / ${a.password}  ${a.org || ''}`);
  }
}
const app = await buildApp({ db });
try {
  await app.listen({ port: PORT, host: HOST });
  console.log(`[kaka-cloud] v${VERSION} 已启动：http://${HOST}:${PORT}  (数据目录 ${DATA_DIR})`);
  console.log(`[kaka-cloud] 管理后台：http://${HOST}:${PORT}/admin/  （根地址会自动跳转到这里）`);
  console.log('[kaka-cloud] AI 为离线演示模型；支付为模拟通道。');
} catch (err) {
  console.error('[kaka-cloud] 启动失败：', err.message);
  process.exit(1);
}

const shutdown = async () => { try { await app.close(); db.close(); } catch {} process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
