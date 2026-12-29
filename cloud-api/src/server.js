// 启动入口：node src/server.js；只有开发/演示环境可自动导入演示数据。
import { buildApp, VERSION } from './app.js';
import { openDb, DATA_DIR, CLOUD_DIR } from './db.js';
import { assertAuthConfig } from './auth.js';
import { trustedProxyConfig } from './ops-config.js';
import { prepareInitialUsers } from './bootstrap.js';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
let db, app;
try {
  assertAuthConfig();
  trustedProxyConfig(); // validate ingress before migration or initialization
  db = openDb();
  const initialized = prepareInitialUsers(db, CLOUD_DIR);
  if (initialized.seeded) {
    console.log('[kaka-cloud] 首次启动：已写入演示数据。演示账号：');
    for (const a of initialized.accounts) console.log(`   ${a.role}  ${a.phone} / ${a.password}  ${a.org || ''}`);
  } else if (initialized.bootstrapped) console.log('[kaka-cloud] 已安全初始化平台总管理员；请从部署环境移除初始密码变量。');
  app = await buildApp({ db });
  await app.listen({ port: PORT, host: HOST });
  console.log(`[kaka-cloud] v${VERSION} 已启动：http://${HOST}:${PORT}  (数据目录 ${DATA_DIR})`);
  console.log(`[kaka-cloud] 管理后台：http://${HOST}:${PORT}/admin/  （根地址会自动跳转到这里）`);
} catch (err) {
  console.error('[kaka-cloud] 启动失败：', err.message);
  try { await app?.close(); db?.close(); } catch {}
  process.exit(1);
}
const shutdown = async () => { try { await app.close(); db.close(); } catch {} process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
